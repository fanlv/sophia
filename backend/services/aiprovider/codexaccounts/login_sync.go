package codexaccounts

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

var ErrLoginSyncUnavailable = errors.New("Codex file login is unavailable for sync")

// SyncedLogin contains account files for transfer between paired environments.
type SyncedLogin struct {
	AuthJSON   string  `json:"auth_json"`
	ConfigTOML *string `json:"config_toml,omitempty"`
	Name       string  `json:"name,omitempty"`
	Note       string  `json:"note,omitempty"`
}

// CurrentFileLogin reads the active native login without refreshing it or
// returning configuration or Keychain data. The result stays on the server
// side of the login sync operation.
func (s *Service) CurrentFileLogin() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.loginSyncState(); err != nil {
		return "", err
	}
	files, _, err := s.currentSyncFiles()
	if err != nil {
		return "", err
	}
	return *files.Auth, nil
}

// SyncedLogins takes a snapshot of the saved accounts and includes a portable
// current login if it is not already represented by a saved account.
func (s *Service) SyncedLogins() ([]SyncedLogin, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	state, err := s.loginSyncState()
	if err != nil {
		return nil, err
	}
	files, identity, liveErr := s.currentSyncFiles()
	if liveErr == nil {
		// Use any newer credentials in auth.json without writing to the source.
		s.reconcile(state, files)
	} else if len(state.Accounts) == 0 {
		return nil, liveErr
	}
	logins := make([]SyncedLogin, 0, len(state.Accounts)+1)
	currentSaved := false
	for _, account := range state.Accounts {
		logins = append(logins, SyncedLogin{
			AuthJSON: account.Auth, ConfigTOML: account.Config, Name: account.Info.Name, Note: account.Info.Note,
		})
		managed := state.ActiveHome == files.Home && account.Info.ID == state.ActiveID && account.Identity == identity
		if liveErr == nil && (managed || account.Auth == *files.Auth) {
			currentSaved = true
		}
	}
	if liveErr == nil && !currentSaved {
		logins = append(logins, SyncedLogin{AuthJSON: *files.Auth})
	}
	return logins, nil
}

func (s *Service) loginSyncState() (*repository.CodexAccountStore, error) {
	state, err := s.repo.Load()
	if err != nil {
		return nil, err
	}
	if state.Pending != nil || s.resetInProgress {
		return nil, fmt.Errorf("%w: another Codex account operation is in progress", ErrConflict)
	}
	return state, nil
}

func (s *Service) currentSyncFiles() (repository.CodexAccountFiles, string, error) {
	home, env, err := s.home()
	if err != nil {
		return repository.CodexAccountFiles{}, "", err
	}
	files, err := s.repo.ReadFiles(home)
	if err != nil {
		return files, "", err
	}
	if err := applicationConflict(files.Config, env); err != nil {
		return files, "", fmt.Errorf("%w: %v", ErrLoginSyncUnavailable, err)
	}
	if files.Auth == nil {
		return files, "", fmt.Errorf("%w: auth.json is missing", ErrLoginSyncUnavailable)
	}
	if err := checkSyncedLoginSize(*files.Auth); err != nil {
		return files, "", err
	}
	_, identity, err := describeSyncedLogin(SyncedLogin{AuthJSON: *files.Auth})
	return files, identity, err
}

func (s *Service) SaveSyncedLogin(ctx context.Context, auth string, sourceName string) error {
	if err := checkSyncedLoginSize(auth); err != nil {
		return err
	}
	return s.SaveSyncedLogins(ctx, []SyncedLogin{{AuthJSON: auth}}, sourceName)
}

// SaveSyncedLogins imports one snapshot into the account library atomically.
func (s *Service) SaveSyncedLogins(ctx context.Context, logins []SyncedLogin, sourceName string) error {
	if len(logins) == 0 {
		return fmt.Errorf("%w: no Codex accounts to import", ErrLoginSyncUnavailable)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	state, err := s.loginSyncState()
	if err != nil {
		return err
	}
	previousCount := len(state.Accounts)
	for i, login := range logins {
		info, identity, err := describeSyncedLogin(login)
		if err != nil {
			return fmt.Errorf("Codex account %d: %w", i+1, err)
		}
		name := strings.TrimSpace(login.Name)
		if name == "" && sourceName != "" {
			name = strings.TrimSpace(info.Email)
			if name == "" {
				name = "Codex"
			}
			name += " · " + sourceName
		}
		candidate := repository.StoredCodexAccount{
			Auth: login.AuthJSON, Config: login.ConfigTOML, Identity: identity,
			Info: accountMetadata(model.CodexAccount{ID: uuid.NewString(), CreatedAt: time.Now().UnixMilli()}, info, name, login.Note),
		}
		if duplicateAccountFiles(state.Accounts, candidate) == nil {
			state.Accounts = append(state.Accounts, candidate)
		}
	}
	if len(state.Accounts) == previousCount {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	state.Revision++
	appendOperation(state, model.CodexAccountOperation{ID: uuid.NewString(), Action: "import", Status: "completed"})
	return s.repo.Save(state)
}

func checkSyncedLoginSize(auth string) error {
	if len(auth) == 0 || len(auth) > model.MaxAIProviderLoginSyncSize {
		return fmt.Errorf("%w: auth.json must be nonempty and no larger than %d KiB", ErrLoginSyncUnavailable, model.MaxAIProviderLoginSyncSize>>10)
	}
	return nil
}

func describeSyncedLogin(login SyncedLogin) (model.CodexAccount, string, error) {
	info, identity, err := describe(login.AuthJSON, login.ConfigTOML)
	if err != nil {
		// Format errors in native files can include untrusted field values.
		files := "auth.json"
		if login.ConfigTOML != nil {
			files += " or config.toml"
		}
		return model.CodexAccount{}, "", fmt.Errorf("%w: invalid %s for Codex login", ErrLoginSyncUnavailable, files)
	}
	return info, identity, nil
}
