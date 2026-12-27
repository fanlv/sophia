// Package loginsync supports transfer of provider-managed, portable logins
// between Sophia execution environments.
package loginsync

import (
	"context"
	"fmt"

	"github.com/fanlv/sophia/backend/services/aiprovider/accounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
)

type Service struct {
	Accounts *accounts.Service
	Codex    *codexaccounts.Service
}

// Transfer stays on the backend and paired daemon connections. Clients only
// receive the result of the import.
type Transfer struct {
	Login         string                      `json:"login,omitempty"`
	SourceName    string                      `json:"sourceName,omitempty"`
	CodexAccounts []codexaccounts.SyncedLogin `json:"codexAccounts,omitempty"`
}

func (s Service) Export(ctx context.Context, provider string, allCodexAccounts bool) (Transfer, error) {
	switch provider {
	case "codex":
		if allCodexAccounts {
			logins, err := s.Codex.SyncedLogins()
			return Transfer{CodexAccounts: logins}, err
		}
		login, err := s.Codex.CurrentFileLogin()
		return Transfer{Login: login}, err
	case "codebuddy":
		login, err := s.Accounts.CodeBuddyLoginExport()
		return Transfer{Login: login}, err
	case "opencode":
		login, err := s.Accounts.OpenCodeLoginExport(ctx)
		return Transfer{Login: login}, err
	default:
		return Transfer{}, fmt.Errorf("%w: %q does not support login sync", accounts.ErrInvalid, provider)
	}
}

func (s Service) Import(ctx context.Context, provider string, transfer Transfer) error {
	switch provider {
	case "codex":
		if transfer.CodexAccounts != nil {
			return s.Codex.SaveSyncedLogins(ctx, transfer.CodexAccounts, transfer.SourceName)
		}
		return s.Codex.SaveSyncedLogin(ctx, transfer.Login, transfer.SourceName)
	case "codebuddy", "claude", "grok", "opencode":
		return s.Accounts.ImportLoginFile(ctx, provider, transfer.Login)
	default:
		return fmt.Errorf("%w: %q does not support login sync", accounts.ErrInvalid, provider)
	}
}

// ChangesCurrentLogin identifies imports that modify the credentials an
// existing provider runtime uses. Other imports create a saved account.
func ChangesCurrentLogin(provider string) bool {
	return provider == "codebuddy" || provider == "grok" || provider == "opencode"
}
