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

func (s Service) Export(ctx context.Context, provider string) (string, error) {
	switch provider {
	case "codex":
		return s.Codex.CurrentFileLogin()
	case "codebuddy":
		return s.Accounts.CodeBuddyLoginExport()
	case "opencode":
		return s.Accounts.OpenCodeLoginExport(ctx)
	default:
		return "", fmt.Errorf("%w: %q does not support login sync", accounts.ErrInvalid, provider)
	}
}

func (s Service) Import(ctx context.Context, provider, login, sourceName string) error {
	switch provider {
	case "codex":
		return s.Codex.SaveSyncedLogin(ctx, login, sourceName)
	case "codebuddy", "claude", "grok", "opencode":
		return s.Accounts.ImportLoginFile(ctx, provider, login)
	default:
		return fmt.Errorf("%w: %q does not support login sync", accounts.ErrInvalid, provider)
	}
}

// ChangesCurrentLogin identifies imports that modify the credentials an
// existing provider runtime uses. Other imports create a saved account.
func ChangesCurrentLogin(provider string) bool {
	return provider == "codebuddy" || provider == "grok" || provider == "opencode"
}
