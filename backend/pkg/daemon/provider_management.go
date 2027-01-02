package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/aiprovider/accounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/authentication"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	aiproviderinstall "github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/aiprovider/runtimeenv"
	"github.com/fanlv/sophia/backend/services/aiprovider/usage"
	"github.com/fanlv/sophia/backend/services/aiprovider/versioncheck"
	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/fanlv/sophia/backend/services/skills"
	"github.com/fanlv/sophia/backend/services/systemstats"
	"github.com/fanlv/sophia/backend/types/consts"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

type ProviderChange struct {
	Action       string                          `json:"action"`
	ID           string                          `json:"id,omitempty"`
	Profile      string                          `json:"profile,omitempty"`
	Environment  *map[string]string              `json:"environment,omitempty"`
	ManagedProxy *bool                           `json:"managedProxy,omitempty"`
	Proxy        *string                         `json:"proxy,omitempty"`
	Codex        model.CodexAccountMutation      `json:"codex,omitempty"`
	Account      model.AIProviderAccountMutation `json:"account,omitempty"`
	Force        bool                            `json:"force,omitempty"`
}

type ProviderManagement struct {
	EnvironmentKeys []string                         `json:"environmentKeys,omitempty"`
	ManagedProxy    bool                             `json:"managedProxy,omitempty"`
	ProxyConfigured bool                             `json:"proxyConfigured"`
	Codex           *model.CodexAccountResponse      `json:"codex,omitempty"`
	Account         *model.AIProviderAccountResponse `json:"account,omitempty"`
	Login           *model.CodexAccountLogin         `json:"login,omitempty"`
	Install         *model.AIProviderInstallResult   `json:"install,omitempty"`
}

type providerState struct {
	root       context.Context
	catalog    *catalog.Service
	probe      *probe.CacheService
	auth       *authentication.Service
	versions   *versioncheck.Service
	generation map[string]int64
	mu         sync.RWMutex
	file       string
	config     map[string]repository.DaemonProviderConfig
	accounts   *accounts.Service
	codex      *codexaccounts.Service
	usage      usage.Service
	proxy      *aiproviderproxy.Service
}

func NewRunner(ctx context.Context, stateDir string) (Runner, error) {
	sshPort, err := configuredSSHPort()
	if err != nil {
		return Runner{}, err
	}
	state := &providerState{
		root: ctx, file: filepath.Join(stateDir, "providers.json"), catalog: catalog.NewBuiltinService(),
		generation: make(map[string]int64),
	}
	state.config, err = repository.ReadDaemonProviderConfig(state.file)
	if err != nil {
		return Runner{}, fmt.Errorf("load local daemon Provider configuration: %w", err)
	}
	state.accounts, err = accounts.NewServiceAt(filepath.Join(stateDir, "accounts"), state.environment)
	if err != nil {
		return Runner{}, err
	}
	state.proxy = aiproviderproxy.NewAt(ctx, filepath.Join(stateDir, "proxy"))
	state.accounts.SetProxyRouting(state.proxy.ApplyProviderRoute)
	// Match the local installer. Keep configured proxies, but leave saved
	// account credentials out of downloaded install and upgrade scripts.
	state.probe = probe.NewMemoryCacheService(state.proxy.ProviderEnv(model.ProxyRelease,
		aiproviderinstall.ReleaseEnv(state.environment, state.proxy.Summary)))
	state.versions = versioncheck.NewService(state.catalog, state.proxy.ProviderEnv(model.ProxyRelease,
		aiproviderinstall.ReleaseEnv(state.GetACPEnvVars, state.proxy.Summary)))
	state.auth = authentication.NewService(ctx, state.catalog, state, state.probe, func(id string) (func(), bool) {
		_, release, err := acp.TrackRuntimeOperation(ctx, id)
		return release, err == nil
	}, state.proxy.ProviderEnv(model.ProxyLogin, state.GetACPEnvVars))
	state.codex, err = codexaccounts.NewService(codexaccounts.Options{
		Root:           ctx,
		RepositoryFile: filepath.Join(stateDir, "codex-accounts.json"),
		Environment:    func() map[string]string { return state.accounts.Environment("codex") },
		ProxyRoute:     state.proxy.ApplyProviderRoute,
		Acquire: func(ctx context.Context, force bool) (func(), error) {
			return state.beginMaintenance(ctx, "codex", force)
		},
		Invalidate: func(context.Context) error {
			state.invalidate("codex")
			return nil
		},
	})
	if err != nil {
		return Runner{}, err
	}
	if err := state.codex.Initialize(ctx); err != nil {
		return Runner{}, fmt.Errorf("recover local Codex account: %w", err)
	}
	state.usage = usage.NewService(state.proxy.ProviderEnv(model.ProxyUsage, state.GetACPEnvVars), state.catalog)
	acp.SetEnvProvider(func(id string) []acp.EnvVar {
		return providerProcessEnv(id, state.proxy.ApplyProviderRoute(id, model.ProxyModel, state.GetACPEnvVars(id)))
	})
	probe.SetEnvVersionProvider(state.GetACPEnvVersion)
	return Runner{StateDir: stateDir, sshPort: sshPort, providersState: state, skills: skills.NewService(ctx), stats: systemstats.NewService(ctx, stateDir)}, nil
}

func (s *providerState) environment(id string) map[string]string {
	s.mu.RLock()
	config := s.config[id]
	s.mu.RUnlock()
	env := model.EnabledACPEnvVars(providerEnvEntries(config))
	if config.ManagedProxy {
		return aiproviderproxy.ApplyEnv(env, s.proxy.EnvAddress())
	}
	return env
}

func (r Runner) effectiveEnv(id string) map[string]string {
	if r.providersState == nil {
		return nil
	}
	return r.providersState.accounts.EnvironmentFor(id, model.ProxyModel)
}

func (r Runner) providerRuntime(req Request) (acp.RuntimeDefinition, error) {
	def, err := providerDefinition(req)
	if err != nil {
		return def, err
	}
	def.OverrideEnv = true
	def.Env = providerProcessEnv(req.Provider, r.effectiveEnv(req.Provider))
	for key, value := range r.businessEnv {
		def.Env = append(def.Env, acp.EnvVar{Key: key, Value: value})
	}
	if req.Provider == "manus" && r.StateDir != "" {
		def.Env = append(def.Env, acp.EnvVar{Key: consts.EnvKeyManusFileLinkRoot, Value: filepath.Join(r.StateDir, "attachments")})
	}
	return def, nil
}

func providerProcessEnv(id string, configured map[string]string) []acp.EnvVar {
	values := (runtimeenv.Resolver{}).Effective(id, configured)
	env := make([]acp.EnvVar, 0, len(values))
	for key, value := range values {
		env = append(env, acp.EnvVar{Key: key, Value: value})
	}
	return env
}

func (r Runner) manageProvider(ctx context.Context, req Request, conn *websocket.Conn) error {
	state := r.providersState
	if state == nil {
		return WriteReply(conn, nil, fmt.Errorf("Provider management is unavailable"))
	}
	provider, ok := catalog.FindBuiltinByID(req.Provider)
	if !ok {
		return WriteReply(conn, nil, fmt.Errorf("unknown AI Provider %q", req.Provider))
	}
	var change ProviderChange
	if err := json.Unmarshal(req.Data, &change); err != nil {
		return WriteReply(conn, nil, err)
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	if err := startCommand(conn, cancel); err != nil {
		return err
	}
	result, err := state.change(ctx, provider, change)
	return WriteReply(conn, result, err)
}

func (s *providerState) change(ctx context.Context, provider catalog.BuiltinAIProvider, req ProviderChange) (ProviderManagement, error) {
	id := provider.AIProviderID
	var result ProviderManagement
	switch req.Action {
	case "info":
		env := s.environment(id)
		result.EnvironmentKeys = slices.Sorted(maps.Keys(env))
		result.ProxyConfigured = env["HTTPS_PROXY"] != ""
		s.mu.RLock()
		result.ManagedProxy = s.config[id].ManagedProxy
		s.mu.RUnlock()
		if id == "codex" {
			var err error
			result.Codex, err = s.codex.List(ctx)
			return result, err
		}
		if _, ok := catalog.FindAccountEntry(id); ok {
			value, err := s.accounts.Info(ctx, id, req.Profile)
			result.Account = &value
			return result, err
		}
		return result, nil
	case "codex-login", "codex-login-status", "codex-login-cancel", "codex-capture", "codex-activate", "codex-delete", "codex-restore":
		if id != "codex" {
			return result, fmt.Errorf("operation %q requires the Codex Provider", req.Action)
		}
		switch req.Action {
		case "codex-login":
			login, err := s.codex.Login(req.Codex)
			result.Login = &login
			return result, err
		case "codex-login-status":
			login, err := s.codex.ReadLogin(req.ID)
			result.Login = &login
			return result, err
		case "codex-login-cancel":
			return result, s.codex.CancelLogin(req.ID)
		default:
			var err error
			result.Codex, err = s.codex.Mutate(ctx, strings.TrimPrefix(req.Action, "codex-"), req.ID, req.Codex)
			return result, err
		}
	case "install", "upgrade", "uninstall":
		var err error
		result.Install, err = s.installProvider(ctx, id, "", req.Action, req.Force)
		return result, err
	case "account":
		return result, s.mutateAccount(ctx, id, req.Account, req.Force)
	case "config":
		release, err := s.beginMaintenance(ctx, id, req.Force)
		if err != nil {
			return result, err
		}
		defer release()
		if err := s.updateConfig(id, req.Environment, req.Proxy, req.ManagedProxy); err != nil {
			return result, err
		}
		s.invalidate(id)
		s.versions.Invalidate()
		return result, nil
	default:
		return result, fmt.Errorf("unknown Provider operation %q", req.Action)
	}
}

var environmentName = regexp.MustCompile(`^[A-Za-z_][A-Za-z_0-9]*$`)

func (s *providerState) updateConfig(id string, environment *map[string]string, proxy *string, managed *bool) error {
	if environment == nil && proxy == nil && managed == nil {
		return fmt.Errorf("provide Provider environment variables or a proxy URL")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.config[id]
	if environment != nil {
		if len(*environment) > 128 {
			return fmt.Errorf("at most 128 environment variables may be set")
		}
		for key, value := range *environment {
			if !environmentName.MatchString(key) || len(key) > 128 || len(value) > 8192 || strings.ContainsRune(value, 0) {
				return fmt.Errorf("invalid Provider environment variable %q", key)
			}
		}
		current.Environment = *environment
		current.EnvironmentEntries = nil
	}
	if proxy != nil {
		if *proxy != "" {
			parsed, err := url.Parse(*proxy)
			if err != nil || parsed.Hostname() == "" || !slices.Contains([]string{"http", "https", "socks5", "socks5h"}, parsed.Scheme) {
				return fmt.Errorf("invalid proxy URL for the execution environment")
			}
		}
		current.Proxy = *proxy
		current.ManagedProxy = false
	}
	if managed != nil {
		if *managed && s.proxy.Summary().Status != "ready" {
			return fmt.Errorf("start Mihomo in the execution environment before applying it to a Provider")
		}
		current.ManagedProxy = *managed
	}
	return s.persistProviderConfigLocked(id, current)
}

func (s *providerState) persistProviderConfigLocked(id string, config repository.DaemonProviderConfig) error {
	next := maps.Clone(s.config)
	next[id] = config
	if err := repository.WriteDaemonProviderConfig(s.file, next); err != nil {
		return err
	}
	s.config = next
	return nil
}

func (s *providerState) GetACPEnvVars(id string) map[string]string {
	return s.accounts.Environment(id)
}

func (s *providerState) GetACPEnvVersion(id string) int64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.generation[id]
}

func (s *providerState) invalidate(id string) {
	s.mu.Lock()
	s.generation[id]++
	s.mu.Unlock()
	s.invalidateProbes(id)
}

func (s *providerState) invalidateProbes(id string) {
	s.probe.InvalidateAIProvider(id)
	invalidateProviderCapabilities(id)
}

func (s *providerState) beginMaintenance(ctx context.Context, id string, force bool) (func(), error) {
	if force {
		if err := s.auth.CancelAIProvider(ctx, id); err != nil {
			return nil, fmt.Errorf("%w: %v", ErrFileConflict, err)
		}
	}
	release, err := acp.BeginRuntimeMaintenance(ctx, id, force)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrFileConflict, err)
	}
	return release, nil
}

func (s *providerState) installProvider(ctx context.Context, id, component, action string, force bool) (*model.AIProviderInstallResult, error) {
	defer s.versions.Invalidate()
	return s.probe.ChangeBuiltinInstallation(ctx, id, component, action, func() (func(), error) {
		release, err := s.beginMaintenance(ctx, id, force)
		if err != nil {
			return nil, err
		}
		if component != "cli" {
			s.invalidate(id)
		}
		return release, nil
	})
}

func invalidateProviderCapabilities(id string) {
	providerCapabilityMu.Lock()
	delete(providerCapabilities, id)
	providerCapabilityMu.Unlock()
}
