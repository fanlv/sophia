//go:build !darwin

package usage

import "context"

func readClaudeCodeCredentials(_ context.Context, configDir string) (claudeCodeCredentials, string, error) {
	return readClaudeCredentialFile(configDir)
}
