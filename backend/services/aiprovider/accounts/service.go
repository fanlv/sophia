package accounts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/path"
	"github.com/google/uuid"
)

var (
	ErrInvalid  = errors.New("invalid AI Provider account request")
	ErrConflict = errors.New("AI Provider accounts changed")
)

type record struct {
	SharedLogins      map[string]json.RawMessage     `json:"shared_logins,omitempty"`
	DefaultLogin      json.RawMessage                `json:"default_login,omitempty"`
	KeychainLogins    map[string]string              `json:"keychain_logins,omitempty"`
	KeychainDefaultID string                         `json:"keychain_default_id,omitempty"`
	Revision          int64                          `json:"revision"`
	Accounts          []model.AIProviderSavedAccount `json:"accounts,omitempty"`
	ActiveID          string                         `json:"active_id,omitempty"`
	Secret            string                         `json:"secret,omitempty"`
	SessionJWT        string                         `json:"session_jwt,omitempty"`
	Region            string                         `json:"region,omitempty"`
	WorkspaceID       string                         `json:"workspace_id,omitempty"`
	ManusModels       []model.ManusModelCandidate    `json:"manus_models,omitempty"`
	ManusModelsAt     int64                          `json:"manus_models_checked_at,omitempty"`
}

type Service struct {
	root       string
	env        func(string) map[string]string
	proxyRoute func(string, model.ProxyPurpose, map[string]string) map[string]string
	mu         sync.RWMutex
	records    map[string]record
}

func (s *Service) SetProxyRouting(route func(string, model.ProxyPurpose, map[string]string) map[string]string) {
	s.proxyRoute = route
}

func (s *Service) EnvironmentFor(id string, purpose model.ProxyPurpose) map[string]string {
	env := s.Environment(id)
	if s.proxyRoute != nil {
		return s.proxyRoute(id, purpose, env)
	}
	return env
}

func NewService(env func(string) map[string]string) (*Service, error) {
	stateDir, err := path.SophiaStateDir()
	if err != nil {
		return nil, err
	}
	return NewServiceAt(filepath.Join(stateDir, "ai-provider-accounts"), env)
}

func NewServiceAt(dir string, env func(string) map[string]string) (*Service, error) {
	s := &Service{
		root: dir,
		env:  env, records: make(map[string]record),
	}
	raw, err := os.ReadFile(s.stateFile())
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read AI Provider accounts: %w", err)
	}
	if err := json.Unmarshal(raw, &s.records); err != nil {
		return nil, fmt.Errorf("parse AI Provider accounts: %w", err)
	}
	if s.records == nil {
		s.records = make(map[string]record)
	}
	s.recoverStagedProfiles()
	return s, nil
}

func (s *Service) recoverStagedProfiles() {
	ctx := context.Background()
	for _, entry := range catalog.AccountDirectory() {
		if entry.Profiles != "isolated" {
			continue
		}
		dir := filepath.Join(s.root, "deleting", entry.ID)
		entries, err := os.ReadDir(dir)
		if err != nil {
			if !errors.Is(err, os.ErrNotExist) {
				logger.Warnf(ctx, "[ai-provider.accounts] read staged profiles: %v", err)
			}
			continue
		}
		for _, staged := range entries {
			id := staged.Name()
			if !validAccountID(id) {
				continue
			}
			path := filepath.Join(dir, id)
			if slices.ContainsFunc(s.records[entry.ID].Accounts, func(account model.AIProviderSavedAccount) bool {
				return account.ID == id
			}) {
				err = os.Rename(path, s.profilePath(entry.ID, id))
			} else {
				err = s.removeStagedProfile(ctx, entry.ID, id, path)
			}
			if err != nil {
				logger.Warnf(ctx, "[ai-provider.accounts] recover staged profile %q: %v", id, err)
			}
		}
	}
}

func (s *Service) stateFile() string {
	return filepath.Join(s.root, "accounts.json")
}

func (s *Service) profilePath(provider, id string) string {
	return filepath.Join(s.root, "profiles", provider, id)
}

func (s *Service) snapshot(id string) record {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.records[id]
}

func (s *Service) ActiveProfileID(provider string) string {
	return s.snapshot(provider).ActiveID
}

// CachedManusModels returns a deep copy of the last fetched Manus custom model
// candidates persisted on this execution host.
func (s *Service) CachedManusModels() []model.ManusModelCandidate {
	if s == nil {
		return nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneManusModelCandidates(s.records["manus"].ManusModels)
}

func (s *Service) SavedAccountNames() map[string][]string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	names := make(map[string][]string)
	for provider, state := range s.records {
		for _, account := range state.Accounts {
			names[provider] = append(names[provider], account.Name)
		}
	}
	return names
}

func (s *Service) SavedClaudeProfileDirectory(id string) (string, error) {
	state := s.snapshot("claude")
	if !validAccountID(id) || !slices.ContainsFunc(state.Accounts, func(account model.AIProviderSavedAccount) bool {
		return account.ID == id
	}) {
		return "", fmt.Errorf("%w: Claude account %q could not be found", ErrInvalid, id)
	}
	return s.profilePath("claude", id), nil
}

func (s *Service) Environment(id string) map[string]string {
	env := s.env(id)
	entry, exists := catalog.FindAccountEntry(id)
	if !exists {
		if builtin, ok := catalog.ResolveBuiltin(id); ok {
			id = builtin.AIProviderID
			entry, exists = catalog.FindAccountEntry(id)
		}
	}
	if !exists {
		return env
	}
	state := s.snapshot(id)
	if entry.Profiles == "isolated" && state.ActiveID != "" {
		return s.profileEnvironment(id, state.ActiveID, env)
	}
	var key string
	switch id {
	case "deepseek":
		key = "DEEPSEEK_API_KEY"
	case "manus":
		if effectiveValue(env, "MANUS_API_KEY_FILE") != "" {
			return env
		}
		key = "MANUS_API_KEY"
	}
	if key != "" && state.Secret != "" && effectiveValue(env, key) == "" {
		out := make(map[string]string, len(env)+1)
		maps.Copy(out, env)
		out[key] = state.Secret
		return out
	}
	return env
}

// ChangesRuntimeCredential reports whether a credential change affects the ACP runtime.
func ChangesRuntimeCredential(entry model.AIProviderAccountEntry, action string) bool {
	return entry.HasRuntime && entry.CredentialKind == "api_key" && (action == "save_credential" || action == "clear_credential")
}

func (s *Service) profileEnvironment(provider, id string, env map[string]string) map[string]string {
	result := make(map[string]string, len(env)+1)
	for key, value := range env {
		result[key] = value
	}
	dir := s.profilePath(provider, id)
	switch provider {
	case "claude":
		result["CLAUDE_CONFIG_DIR"] = dir
	case "opencode":
		result["XDG_DATA_HOME"] = dir
		result["XDG_STATE_HOME"] = dir
	case "devin":
		result[devinProfileVariable()] = dir
	}
	return result
}

// Setting a saved account changes the environment only for processes launched
// after the mutation. The saved profiles never own a CLI installation.
func (s *Service) Mutate(ctx context.Context, provider string, req model.AIProviderAccountMutation) error {
	entry, ok := catalog.FindAccountEntry(provider)
	if !ok || entry.Profiles == "codex" {
		return fmt.Errorf("%w: unknown managed account provider %q", ErrInvalid, provider)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.records[provider]
	if req.Revision != next.Revision {
		return fmt.Errorf("%w for %q; refresh before saving", ErrConflict, provider)
	}
	next.Accounts = slices.Clone(next.Accounts)
	var created, removed string
	var rollbackShared func() error
	switch req.Action {
	case "save_credential":
		secret := strings.TrimSpace(req.Secret)
		if entry.CredentialKind == "" || secret == "" || len(secret) > 8192 || strings.ContainsAny(secret, "\r\n\x00") {
			return fmt.Errorf("%w: enter a valid credential for %s", ErrInvalid, entry.Name)
		}
		region, err := normalizeRegion(entry, req.Region)
		if err != nil {
			return err
		}
		next.Secret, next.Region = secret, region
		if provider == "opencode" {
			workspace, err := validateOpenCodeWorkspace(req.WorkspaceID)
			if err != nil {
				return err
			}
			next.WorkspaceID = workspace
		}
	case "set_workspace":
		if provider != "opencode" {
			return fmt.Errorf("%w: %s does not use an OpenCode Go workspace", ErrInvalid, entry.Name)
		}
		workspace, err := validateOpenCodeWorkspace(req.WorkspaceID)
		if err != nil {
			return err
		}
		next.WorkspaceID = workspace
	case "clear_credential":
		if entry.CredentialKind == "" {
			return fmt.Errorf("%w: %s does not use a saved subscription credential", ErrInvalid, entry.Name)
		}
		next.Secret, next.Region, next.WorkspaceID = "", "", ""
	case "save_session_jwt":
		if provider != "manus" {
			return fmt.Errorf("%w: %s does not use a session JWT", ErrInvalid, entry.Name)
		}
		token, _, err := parseManusSessionJWT(req.Secret)
		if err != nil {
			return err
		}
		next.SessionJWT = token
	case "clear_session_jwt":
		if provider != "manus" {
			return fmt.Errorf("%w: %s does not use a session JWT", ErrInvalid, entry.Name)
		}
		next.SessionJWT = ""
	case "add", "rename", "select", "delete":
		if utf8.RuneCountInString(req.Name) > 100 {
			return fmt.Errorf("%w: account names can contain up to 100 characters", ErrInvalid)
		}
		if entry.Profiles == "shared" {
			var err error
			env := s.env(provider)
			if supportsAgyFileAccounts(env) {
				rollbackShared, err = mutateAgyAccount(&next, env, req)
			} else if keychain := nativeAgyKeychain(); keychain != nil {
				rollbackShared, err = mutateAgyKeychainAccount(ctx, keychain, &next, req)
			} else {
				err = fmt.Errorf("%w: Antigravity saved accounts require the agy CLI's file credential mode on this server", ErrInvalid)
			}
			if err != nil {
				return err
			}
			break
		}
		if entry.Profiles != "isolated" {
			return fmt.Errorf("%w: %s uses the server's login", ErrInvalid, entry.Name)
		}
		index := slices.IndexFunc(next.Accounts, func(profile model.AIProviderSavedAccount) bool {
			return profile.ID == req.AccountID
		})
		name := strings.TrimSpace(req.Name)
		if (req.Action == "add" || req.Action == "rename") && name == "" {
			return fmt.Errorf("%w: enter an account name", ErrInvalid)
		}
		if index < 0 && req.Action == "delete" && validAccountID(req.AccountID) {
			pending := filepath.Join(s.root, "deleting", provider, req.AccountID)
			if _, err := os.Lstat(pending); err == nil {
				return s.removeStagedProfile(ctx, provider, req.AccountID, pending)
			}
		}
		if index < 0 && req.Action != "add" && !(req.Action == "select" && req.AccountID == "") {
			return fmt.Errorf("%w: account %q could not be found", ErrInvalid, req.AccountID)
		}
		if index >= 0 && !validAccountID(req.AccountID) {
			return fmt.Errorf("%w: unsupported account ID", ErrInvalid)
		}
		switch req.Action {
		case "add":
			id := uuid.NewString()
			created = s.profilePath(provider, id)
			if err := os.MkdirAll(created, 0700); err != nil {
				return fmt.Errorf("create %s account directory: %w", entry.Name, err)
			}
			next.Accounts = append(next.Accounts, model.AIProviderSavedAccount{ID: id, Name: name})
		case "rename":
			next.Accounts[index].Name = name
		case "select":
			next.ActiveID = req.AccountID
		case "delete":
			if next.ActiveID == req.AccountID {
				next.ActiveID = ""
			}
			removed = s.profilePath(provider, req.AccountID)
			next.Accounts = slices.Delete(next.Accounts, index, index+1)
		}
	default:
		return fmt.Errorf("%w: unknown account action %q", ErrInvalid, req.Action)
	}

	var archived string
	if removed != "" {
		// Stage the scoped profile so a failed registry write can restore it.
		archiveDir := filepath.Join(s.root, "deleting", provider)
		if err := os.MkdirAll(archiveDir, 0700); err != nil {
			return fmt.Errorf("archive account profile: %w", err)
		}
		archived = filepath.Join(archiveDir, req.AccountID)
		if err := os.Rename(removed, archived); errors.Is(err, os.ErrNotExist) {
			archived = ""
		} else if err != nil {
			return fmt.Errorf("archive account profile: %w", err)
		}
	}
	next.Revision++
	if err := s.saveRecord(provider, next); err != nil {
		if rollbackShared != nil {
			err = errors.Join(err, rollbackShared())
		}
		if created != "" {
			err = errors.Join(err, os.Remove(created))
		}
		if archived != "" {
			err = errors.Join(err, os.Rename(archived, removed))
		}
		return err
	}
	if archived != "" {
		return s.removeStagedProfile(ctx, provider, req.AccountID, archived)
	}
	return nil
}

// saveRecord persists an account change while the caller holds s.mu.
func (s *Service) saveRecord(provider string, next record) error {
	old, hadRecord := s.records[provider]
	s.records[provider] = next
	if err := s.save(); err != nil {
		if hadRecord {
			s.records[provider] = old
		} else {
			delete(s.records, provider)
		}
		return err
	}
	return nil
}

func validAccountID(value string) bool {
	id, err := uuid.Parse(value)
	return err == nil && id.String() == value
}

func (s *Service) removeStagedProfile(ctx context.Context, provider, id, staged string) error {
	if provider == "claude" {
		if err := removeClaudeProfileKeychain(ctx, s.profilePath(provider, id)); err != nil {
			return fmt.Errorf("remove the saved Claude Keychain login for account %q: %w", id, err)
		}
	}
	if err := os.RemoveAll(staged); err != nil {
		return fmt.Errorf("remove the staged AI Provider profile for account %q: %w", id, err)
	}
	return nil
}
func (s *Service) save() error {
	if err := os.MkdirAll(s.root, 0700); err != nil {
		return fmt.Errorf("create AI Provider accounts directory: %w", err)
	}
	raw, err := json.Marshal(s.records)
	if err != nil {
		return fmt.Errorf("encode AI Provider accounts: %w", err)
	}
	if err := repository.AtomicWriteFile(s.stateFile(), raw, 0600); err != nil {
		return fmt.Errorf("save AI Provider accounts: %w", err)
	}
	return nil
}

func normalizeRegion(entry model.AIProviderAccountEntry, region string) (string, error) {
	if len(entry.Regions) == 0 {
		return "", nil
	}
	if region == "" {
		return entry.Regions[0], nil
	}
	if !slices.Contains(entry.Regions, region) {
		return "", fmt.Errorf("%w: region %q is unavailable for %s", ErrInvalid, region, entry.Name)
	}
	return region, nil
}

func (s *Service) Info(ctx context.Context, provider, profileID string) (model.AIProviderAccountResponse, error) {
	entry, ok := catalog.FindAccountEntry(provider)
	if !ok {
		return model.AIProviderAccountResponse{}, fmt.Errorf("%w: unknown provider %q", ErrInvalid, provider)
	}
	state := s.snapshot(provider)
	region, err := normalizeRegion(entry, state.Region)
	if err != nil {
		return model.AIProviderAccountResponse{}, err
	}
	response := model.AIProviderAccountResponse{
		Revision: state.Revision, Accounts: append([]model.AIProviderSavedAccount{}, state.Accounts...),
		ActiveID: state.ActiveID, Region: region, Configured: state.Secret != "", WorkspaceID: state.WorkspaceID,
	}
		if provider == "manus" && state.SessionJWT != "" {
			response.SessionJWTConfigured = true
			if _, claims, err := parseManusSessionJWT(state.SessionJWT); err == nil && claims.ExpiresAt > 0 {
				response.SessionJWTExpiresAt = claims.ExpiresAt
			}
		}
		if provider == "manus" {
			if len(state.ManusModels) > 0 {
				response.ManusModels = cloneManusModelCandidates(state.ManusModels)
			}
			response.ManusModelsCheckedAt = state.ManusModelsAt
		}
		if profileID != "" && !slices.ContainsFunc(state.Accounts, func(profile model.AIProviderSavedAccount) bool {
		return profile.ID == profileID
	}) {
		return response, fmt.Errorf("%w: account %q could not be found", ErrInvalid, profileID)
	}

	if entry.HasRuntime {
		env := s.Environment(provider)
		var signInEnv map[string]string
		if entry.Profiles == "isolated" {
			if profileID != "" {
				env = s.profileEnvironment(provider, profileID, s.env(provider))
				response.ProfileSignInCommand = signInCommand(provider, s.profileEnvironment(provider, profileID, nil))
			}
			if state.ActiveID != "" {
				signInEnv = s.profileEnvironment(provider, state.ActiveID, nil)
			}
		}
		if entry.Profiles == "shared" {
			response.ActiveID = ""
			fileStorage := supportsAgyFileAccounts(env)
			keychain := nativeAgyKeychain()
			response.SharedStorage = fileStorage || keychain != nil
			response.Accounts = slices.DeleteFunc(response.Accounts, func(account model.AIProviderSavedAccount) bool {
				if fileStorage {
					return len(state.SharedLogins[account.ID]) == 0
				}
				return keychain == nil || state.KeychainLogins[account.ID] == ""
			})
			if fileStorage {
				response.SystemAccountSaved = len(state.DefaultLogin) > 0
				signInEnv = map[string]string{agyFileTokenStorage: "1"}
				if home := effectiveValue(env, "GEMINI_CLI_HOME"); home != "" {
					signInEnv["GEMINI_CLI_HOME"] = home
				}
				if raw, err := readAgyLogin(env); err == nil {
					response.ActiveID = activeAgyAccount(state, raw)
				} else {
					response.CurrentError = err.Error()
				}
			} else if keychain != nil {
				response.SystemAccountSaved = state.KeychainDefaultID != ""
				if len(response.Accounts) > 0 {
					if raw, err := keychain.read(ctx, ""); err == nil {
						response.ActiveID = activeAgyKeychainAccount(state, raw)
					} else {
						response.CurrentError = err.Error()
					}
				}
			}
		}
		response.SignInCommand = signInCommand(provider, signInEnv)
		if s.proxyRoute != nil {
			env = s.proxyRoute(provider, model.ProxyLogin, env)
		}
		identity, err := currentIdentity(ctx, provider, env)
		if err != nil {
			response.CurrentError = err.Error()
		}
		response.Current = identity
	}
	if s.snapshot(provider).Revision != state.Revision {
		return response, fmt.Errorf("%w for %q; refresh account information", ErrConflict, provider)
	}
	if response.Configured && response.Current.Status == "" {
		response.Current.Status = "configured"
	}
	return response, nil
}

func signInCommand(provider string, env map[string]string) string {
	commands := map[string][]string{
		"claude":       {"claude", "auth", "login"},
		"codebuddy":    {"codebuddy"},
		"agy":          {"agy", "login", "--no-browser"},
		"gemini":       {"gemini"},
		"grok":         {"grok", "login", "--device-auth"},
		"opencode":     {"opencode", "auth", "login"},
		"devin":        {"devin", "auth", "login", "--force-manual-token-flow"},
		"cursor-agent": {"cursor-agent", "login"},
		"copilot":      {"copilot", "login", "--device-code"},
		"deepseek":     {"dsh", "web"},
	}
	args := commands[provider]
	if len(args) == 0 {
		return ""
	}
	return executil.ShellCommand(args[0], args[1:], env)
}

func CodexAccountInfo(accounts *model.CodexAccountResponse) model.AIProviderAccountResponse {
	response := model.AIProviderAccountResponse{
		ActiveID: accounts.Current.ManagedID, Configured: accounts.Current.HasAuth,
		Current:  model.AIProviderAccountIdentity{Status: accounts.Current.Status},
		Accounts: []model.AIProviderSavedAccount{},
	}
	if account := accounts.Current.Account; account != nil {
		response.Current.Email, response.Current.Username, response.Current.Method = account.Email, account.Name, account.AuthType
	}
	for _, account := range accounts.Accounts {
		response.Accounts = append(response.Accounts, model.AIProviderSavedAccount{ID: account.ID, Name: account.Name})
	}
	return response
}
