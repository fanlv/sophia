//go:build !darwin

package usage

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

func readClaudeCodeCredentials(_ context.Context, configDir string) (claudeCodeCredentials, string, error) {
	var credentials claudeCodeCredentials
	if configDir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return credentials, "Claude Code credentials file", fmt.Errorf("get home dir failed: %w", err)
		}
		configDir = filepath.Join(home, ".claude")
	}
	credentialsPath := filepath.Join(configDir, ".credentials.json")
	raw, err := os.ReadFile(credentialsPath)
	if err != nil {
		return credentials, credentialsPath, fmt.Errorf("read %s failed: %w", credentialsPath, err)
	}
	if err := json.Unmarshal(raw, &credentials); err != nil {
		return credentials, credentialsPath, fmt.Errorf("parse %s failed: %w", credentialsPath, err)
	}
	return credentials, credentialsPath, nil
}
