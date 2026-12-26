//go:build darwin

package usage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"golang.org/x/text/unicode/norm"
)

const claudeKeychainService = "Claude Code-credentials"

func readClaudeCodeCredentials(ctx context.Context, configDir string) (claudeCodeCredentials, string, error) {
	var credentials claudeCodeCredentials
	service := claudeKeychainServiceForConfig(configDir)
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	cmd := executil.CommandContext(
		cctx, "/usr/bin/security", "find-generic-password", "-s", service, "-w",
	)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		detail := strings.TrimSpace(stderr.String())
		if strings.Contains(strings.ToLower(detail), "specified item could not be found") {
			file, path, fileErr := readClaudeCredentialFile(configDir)
			if !errors.Is(fileErr, os.ErrNotExist) {
				return file, path, fileErr
			}
		}
		if detail != "" {
			return credentials, "macOS Keychain", fmt.Errorf(
				"read Claude Code OAuth credentials from macOS Keychain service %q failed: %w (stderr: %s)",
				service, err, detail,
			)
		}
		return credentials, "macOS Keychain", fmt.Errorf(
			"read Claude Code OAuth credentials from macOS Keychain service %q failed: %w",
			service, err,
		)
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(string(out))), &credentials); err != nil {
		return credentials, "macOS Keychain", fmt.Errorf(
			"parse Claude Code OAuth credentials from macOS Keychain service %q failed: %w",
			service, err,
		)
	}
	return credentials, "macOS Keychain", nil
}

func DeleteClaudeProfileKeychain(ctx context.Context, configDir string) error {
	if configDir == "" {
		return fmt.Errorf("Claude profile directory is required")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	service := claudeKeychainServiceForConfig(configDir)
	command := executil.CommandContext(ctx, "/usr/bin/security", "delete-generic-password", "-s", service)
	out, err := command.CombinedOutput()
	if err != nil && !strings.Contains(strings.ToLower(string(out)), "specified item could not be found") {
		return fmt.Errorf("delete Claude Code Keychain service %q: %w (%s)", service, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func claudeKeychainServiceForConfig(configDir string) string {
	if configDir == "" {
		return claudeKeychainService
	}
	// Claude scopes its Keychain service to the selected config directory.
	key := sha256.Sum256([]byte(norm.NFC.String(configDir)))
	return fmt.Sprintf("%s-%x", claudeKeychainService, key[:4])
}
