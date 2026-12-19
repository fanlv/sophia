//go:build darwin

package usage

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/google/uuid"
)

const (
	antigravityKeychainService = "gemini"
	antigravityKeychainAccount = "antigravity"
	antigravityKeychainSource  = "macOS Keychain (service gemini, account antigravity)"
	antigravityKeychainBase64  = "go-keyring-base64:"
	antigravityKeychainHex     = "go-keyring-encoded:"
	sophiaAntigravityKeychain  = "com.fanlv.sophia.antigravity-accounts"
)

var ErrAntigravityKeychainItemNotFound = errors.New("Antigravity login is absent from macOS Keychain")

func loadAntigravityOAuth(ctx context.Context) (*antigravityOAuthCredentials, error) {
	creds, keychainErr := readAntigravityKeychainOAuth(ctx)
	if keychainErr == nil {
		return creds, nil
	}
	creds, fileErr := readAntigravityOAuthFile()
	if fileErr == nil {
		return creds, nil
	}
	return nil, fmt.Errorf("load agy OAuth credentials failed: %v; %w (run `agy` and sign in if no saved login is available)", keychainErr, fileErr)
}

func readAntigravityKeychainOAuth(ctx context.Context) (*antigravityOAuthCredentials, error) {
	data, err := ReadAntigravityKeychainLogin(ctx, "")
	if err != nil {
		return nil, err
	}
	return parseAntigravityOAuth(data, antigravityKeychainSource, writeAntigravityKeychainOAuth)
}

// ReadAntigravityKeychainLogin uses the usual Keychain access controls for
// both agy's active login and the saved accounts owned by Sophia.
func ReadAntigravityKeychainLogin(ctx context.Context, savedID string) ([]byte, error) {
	service, account, err := antigravityKeychainItem(savedID)
	if err != nil {
		return nil, err
	}
	data, err := antigravityKeychainCommand(ctx, "", "find-generic-password",
		"-s", service, "-a", account, "-w")
	if err != nil {
		return nil, err
	}
	encoded := strings.TrimSpace(string(data))
	switch {
	case strings.HasPrefix(encoded, antigravityKeychainBase64):
		data, err = base64.StdEncoding.DecodeString(strings.TrimPrefix(encoded, antigravityKeychainBase64))
	case strings.HasPrefix(encoded, antigravityKeychainHex):
		data, err = hex.DecodeString(strings.TrimPrefix(encoded, antigravityKeychainHex))
	default:
		data = []byte(encoded)
	}
	if err != nil {
		return nil, fmt.Errorf("decode agy OAuth credentials from %s failed: %w", antigravityKeychainSource, err)
	}
	return data, nil
}

func writeAntigravityKeychainOAuth(ctx context.Context, data []byte) error {
	return WriteAntigravityKeychainLogin(ctx, "", data)
}

func WriteAntigravityKeychainLogin(ctx context.Context, savedID string, data []byte) error {
	service, account, err := antigravityKeychainItem(savedID)
	if err != nil {
		return err
	}
	// Match go-keyring's encoding and send the secret over stdin so it never
	// appears in the security process's command line.
	encoded := antigravityKeychainBase64 + base64.StdEncoding.EncodeToString(data)
	command := fmt.Sprintf("add-generic-password -U -s %s -a %s -w %s\n",
		service, account, encoded)
	if len(command) > 4096 {
		return fmt.Errorf("agy OAuth keychain update exceeds security's 4096-byte command limit (%d bytes)", len(command))
	}
	_, err = antigravityKeychainCommand(ctx, command, "-q", "-i")
	return err
}

func DeleteAntigravityKeychainLogin(ctx context.Context, savedID string) error {
	service, account, err := antigravityKeychainItem(savedID)
	if err != nil {
		return err
	}
	_, err = antigravityKeychainCommand(ctx, "", "delete-generic-password", "-s", service, "-a", account)
	if errors.Is(err, ErrAntigravityKeychainItemNotFound) {
		return nil
	}
	return err
}

func antigravityKeychainItem(savedID string) (service, account string, err error) {
	if savedID == "" {
		return antigravityKeychainService, antigravityKeychainAccount, nil
	}
	id, err := uuid.Parse(savedID)
	if err != nil || id.String() != savedID {
		return "", "", fmt.Errorf("invalid saved Antigravity account ID")
	}
	return sophiaAntigravityKeychain, id.String(), nil
}

func antigravityKeychainCommand(ctx context.Context, input string, args ...string) ([]byte, error) {
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := executil.CommandContext(cctx, "/usr/bin/security", args...)
	cmd.Stdin = strings.NewReader(input)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		if input != "" {
			return nil, fmt.Errorf("write Antigravity login in macOS Keychain: %w", err)
		}
		detail := strings.TrimSpace(stderr.String())
		if strings.Contains(strings.ToLower(detail), "specified item could not be found") {
			return nil, ErrAntigravityKeychainItemNotFound
		}
		return nil, fmt.Errorf("access Antigravity login in macOS Keychain: %w (stderr: %s)", err, detail)
	}
	return out, nil
}
