package daemon

import (
	"context"
	"encoding/json"
	"errors"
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
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/services/aiprovider/usage"
	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/fanlv/sophia/backend/services/skills"
	"github.com/fanlv/sophia/backend/services/systemstats"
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
	EnvironmentKeys         []string                         `json:"environmentKeys,omitempty"`
	AutoSwitch              bool                             `json:"autoSwitch,omitempty"`
	AccountSettingsRevision int64                            `json:"accountSettingsRevision"`
	ManagedProxy            bool                             `json:"managedProxy,omitempty"`
	ProxyConfigured         bool                             `json:"proxyConfigured"`
	Codex                   *model.CodexAccountResponse      `json:"codex,omitempty"`
	Account                 *model.AIProviderAccountResponse `json:"account,omitempty"`
	Login                   *model.CodexAccountLogin         `json:"login,omitempty"`
	Install                 *model.AIProviderInstallResult   `json:"install,omitempty"`
}

type providerState struct {
	mu       sync.RWMutex
	file     string
	config   map[string]repository.DaemonProviderConfig
	accounts *accounts.Service
	codex    *codexaccounts.Service
	usage    usage.Service
	proxy    *aiproviderproxy.Service
}

func NewRunner(ctx context.Context, stateDir string) (Runner, error) {
	state := &providerState{file: filepath.Join(stateDir, "providers.json")}
	var err error
	state.config, err = repository.ReadDaemonProviderConfig(state.file)
	if err != nil {
		return Runner{}, fmt.Errorf("load local daemon Provider configuration: %w", err)
	}
	state.accounts, err = accounts.NewServiceAt(filepath.Join(stateDir, "accounts"), state.environment)
	if err != nil {
		return Runner{}, err
	}
	state.codex, err = codexaccounts.NewService(codexaccounts.Options{
		Root:           ctx,
		RepositoryFile: filepath.Join(stateDir, "codex-accounts.json"),
		Environment:    func() map[string]string { return state.accounts.Environment("codex") },
		Acquire: func(ctx context.Context, force bool) (func(), error) {
			return acp.BeginRuntimeMaintenance(ctx, "codex", force)
		},
		Invalidate: func(context.Context) error { invalidateProviderCapabilities("codex"); return nil },
	})
	if err != nil {
		return Runner{}, err
	}
	if err := state.codex.Initialize(ctx); err != nil {
		return Runner{}, fmt.Errorf("recover local Codex account: %w", err)
	}
	state.proxy = aiproviderproxy.NewAt(ctx, filepath.Join(stateDir, "proxy"))
	state.usage = usage.NewService(state.accounts.Environment, nil)
	return Runner{StateDir: stateDir, providersState: state, skills: skills.NewService(ctx), stats: systemstats.NewService(ctx)}, nil
}

func (s *providerState) environment(id string) map[string]string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	config := s.config[id]
	env := maps.Clone(config.Environment)
	address := config.Proxy
	if config.ManagedProxy {
		address = s.proxy.EnvAddress()
	}
	if address != "" {
		if env == nil {
			env = make(map[string]string, 6)
		}
		for _, name := range []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"} {
			env[name] = address
		}
	}
	return env
}

func (r Runner) effectiveEnv(id string) map[string]string {
	if r.providersState == nil {
		return nil
	}
	return r.providersState.accounts.Environment(id)
}

func (r Runner) providerRuntime(req Request) (acp.RuntimeDefinition, error) {
	def, err := providerDefinition(req)
	if err != nil {
		return def, err
	}
	def.OverrideEnv = true
	for key, value := range r.effectiveEnv(req.Provider) {
		def.Env = append(def.Env, acp.EnvVar{Key: key, Value: value})
	}
	for key, value := range r.businessEnv {
		def.Env = append(def.Env, acp.EnvVar{Key: key, Value: value})
	}
	return def, nil
}

func (r Runner) manageProvider(ctx context.Context, req Request, conn *websocket.Conn) error {
	state := r.providersState
	if state == nil {
		return WriteReply(conn, nil, fmt.Errorf("Provider management is unavailable"))
	}
	provider, ok := catalog.FindBuiltinByID(req.Provider)
	if !ok || provider.Deprecated {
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
			result.AutoSwitch, result.AccountSettingsRevision = s.accounts.CodexAutoSwitchSetting()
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
	case "account", "config", "install", "upgrade", "uninstall":
		if req.Action == "account" && req.Account.Action == "auto_switch" {
			return result, s.accounts.Mutate(ctx, id, req.Account)
		}
		release, err := acp.BeginRuntimeMaintenance(ctx, id, req.Force)
		if err != nil {
			return result, fmt.Errorf("%w: %v", ErrFileConflict, err)
		}
		defer release()
		defer invalidateProviderCapabilities(id)
		switch req.Action {
		case "account":
			return result, s.accounts.Mutate(ctx, id, req.Account)
		case "config":
			return result, s.updateConfig(id, req.Environment, req.Proxy, req.ManagedProxy)
		default:
			result.Install, err = s.installProvider(ctx, provider, req.Action)
			return result, err
		}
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
		if *managed {
			current.Proxy = ""
		}
	}
	next := maps.Clone(s.config)
	next[id] = current
	if err := repository.WriteDaemonProviderConfig(s.file, next); err != nil {
		return err
	}
	s.config = next
	return nil
}

func (s *providerState) installProvider(ctx context.Context, provider catalog.BuiltinAIProvider, action string) (*model.AIProviderInstallResult, error) {
	spec, id, platform := provider.Install, provider.AIProviderID, install.CurrentPlatform()
	env := s.accounts.Environment(id)
	checker := install.Checker{}
	def := install.Definition{Bin: provider.Bin, ACPProgram: provider.ACPProgram}
	current := checker.Check(def)
	var steps []install.InstallStep
	var err error
	switch action {
	case "install":
		steps = spec.StepsForInstall(platform)
	case "upgrade":
		target, err := checker.UpgradeTarget(current, provider.CLIExecutableEnv, env)
		if err != nil {
			return nil, err
		}
		steps, err = spec.UpgradePlan(ctx, platform, target, env)
		if err != nil {
			return nil, err
		}
	case "uninstall":
		steps, err = spec.UninstallPlan(ctx, platform, current, "", env)
		if err != nil {
			return nil, err
		}
	}
	if len(steps) == 0 && (action != "uninstall" || current.Installed) {
		return nil, fmt.Errorf("automatic %s is unavailable for %s: %s", action, id, spec.Instructions)
	}
	release, err := install.BeginOperation()
	if err != nil {
		return nil, err
	}
	defer release()
	result := &model.AIProviderInstallResult{AIProviderID: id, Steps: []model.AIProviderInstallStepResult{}}
	for _, step := range install.RunSteps(ctx, steps, env) {
		result.Steps = append(result.Steps, model.AIProviderInstallStepResult{
			Display: step.Display, Stdout: step.Stdout, Stderr: step.Stderr, ExitCode: step.ExitCode,
			TimedOut: step.TimedOut, Error: step.Error, DurationMs: step.DurationMs,
		})
		if step.ExitCode != 0 || step.TimedOut || step.Error != "" {
			result.InstallError = fmt.Sprintf("%s returned exit code %d: %s", step.Display, step.ExitCode, step.Error)
		}
	}
	after := checker.Check(def)
	result.Installed = after.Installed
	if result.InstallError == "" && (action == "uninstall") == result.Installed {
		result.InstallError = fmt.Sprintf("%s did not reach the expected installation state: %s", action, after.Error)
	}
	return result, errors.Join(ctx.Err())
}

func invalidateProviderCapabilities(id string) {
	providerCapabilityMu.Lock()
	delete(providerCapabilities, id)
	providerCapabilityMu.Unlock()
}
