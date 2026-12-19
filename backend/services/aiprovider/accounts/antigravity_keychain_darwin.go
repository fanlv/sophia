//go:build darwin

package accounts

import (
	"bytes"
	"context"
	"errors"
	"fmt"

	"github.com/fanlv/sophia/backend/services/aiprovider/usage"
)

func removeClaudeProfileKeychain(ctx context.Context, configDir string) error {
	return usage.DeleteClaudeProfileKeychain(ctx, configDir)
}

func nativeAgyKeychain() *agyKeychain {
	return &agyKeychain{
		read: func(ctx context.Context, id string) ([]byte, error) {
			raw, err := usage.ReadAntigravityKeychainLogin(ctx, id)
			if errors.Is(err, usage.ErrAntigravityKeychainItemNotFound) {
				return nil, nil
			}
			return raw, err
		},
		write: func(ctx context.Context, id string, data []byte) error {
			if len(data) == 0 {
				return usage.DeleteAntigravityKeychainLogin(ctx, id)
			}
			if err := usage.WriteAntigravityKeychainLogin(ctx, id, data); err != nil {
				return err
			}
			got, err := usage.ReadAntigravityKeychainLogin(ctx, id)
			if err != nil {
				return err
			}
			if !bytes.Equal(got, data) {
				return fmt.Errorf("Antigravity login in macOS Keychain did not match after writing")
			}
			return nil
		},
	}
}
