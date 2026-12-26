package codexaccounts

import (
	"context"
	"errors"
	"fmt"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

var ErrLoginSyncUnavailable = errors.New("Codex file login is unavailable for sync")

// CurrentFileLogin reads the active native login without refreshing it or
// returning configuration or Keychain data. The result stays on the server
// side of the login sync operation.
func (s *Service) CurrentFileLogin() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	state, err := s.repo.Load()
	if err != nil {
		return "", err
	}
	if state.Pending != nil || s.resetInProgress {
		return "", fmt.Errorf("%w: another Codex account operation is in progress", ErrConflict)
	}
	home, env, err := s.home()
	if err != nil {
		return "", err
	}
	files, err := s.repo.ReadFiles(home)
	if err != nil {
		return "", err
	}
	if err := applicationConflict(files.Config, env); err != nil {
		return "", fmt.Errorf("%w: %v", ErrLoginSyncUnavailable, err)
	}
	if files.Auth == nil {
		return "", fmt.Errorf("%w: auth.json is missing", ErrLoginSyncUnavailable)
	}
	if _, err := describeSyncedLogin(*files.Auth); err != nil {
		return "", err
	}
	return *files.Auth, nil
}

// SaveSyncedLogin imports into the account library. Activation remains an
// explicit account switch so it can check the destination's runtime and config.
func (s *Service) SaveSyncedLogin(ctx context.Context, auth string, sourceName string) error {
	info, err := describeSyncedLogin(auth)
	if err != nil {
		return err
	}
	current, err := s.List(ctx)
	if err != nil {
		return err
	}
	name := ""
	if sourceName != "" {
		name = info.Email
		if name == "" {
			name = "Codex"
		}
		name += " · " + sourceName
	}
	_, err = s.Mutate(ctx, "import", "", model.CodexAccountMutation{
		OperationID: uuid.NewString(), Revision: current.Revision, LiveRevision: current.LiveRevision,
		AuthJSON: &auth, Name: name,
	})
	if errors.Is(err, errDuplicateAccountFiles) {
		return nil
	}
	return err
}

func describeSyncedLogin(auth string) (model.CodexAccount, error) {
	if len(auth) == 0 || len(auth) > model.MaxAIProviderLoginSyncSize {
		return model.CodexAccount{}, fmt.Errorf("%w: auth.json must be nonempty and no larger than %d KiB", ErrLoginSyncUnavailable, model.MaxAIProviderLoginSyncSize>>10)
	}
	info, _, err := describe(auth, nil)
	if err != nil {
		// Format errors in native files can include untrusted field values.
		return model.CodexAccount{}, fmt.Errorf("%w: auth.json does not contain a supported Codex login", ErrLoginSyncUnavailable)
	}
	return info, nil
}
