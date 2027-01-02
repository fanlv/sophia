package accounts

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/types/model"
)

func (s *Service) OpenCodeLoginExport(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	cmd, err := s.openCodeLoginCommand(ctx, "export")
	if err != nil {
		return "", err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	if err := cmd.Start(); err != nil {
		return "", fmt.Errorf("start OpenCode auth export: %w", err)
	}
	data, readErr := io.ReadAll(io.LimitReader(stdout, model.MaxAIProviderLoginSyncSize+1))
	tooLarge := len(data) > model.MaxAIProviderLoginSyncSize
	if readErr != nil || tooLarge {
		cancel()
	}
	waitErr := cmd.Wait()
	if tooLarge {
		return "", fmt.Errorf("%w: OpenCode login export exceeds %d KiB", ErrInvalid, model.MaxAIProviderLoginSyncSize>>10)
	}
	if readErr != nil {
		return "", fmt.Errorf("read OpenCode auth export: %w", readErr)
	}
	if waitErr != nil {
		return "", fmt.Errorf("%w: OpenCode auth export failed (%v). This requires an OpenCode 2 CLI with auth export support", ErrInvalid, waitErr)
	}
	if err := validateOpenCodeLogin(string(data)); err != nil {
		return "", err
	}
	return string(data), nil
}

func (s *Service) OpenCodeLoginImport(ctx context.Context, login string) error {
	if err := validateOpenCodeLogin(login); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	cmd, err := s.openCodeLoginCommand(ctx, "import")
	if err != nil {
		return err
	}
	cmd.Stdin = strings.NewReader(login)
	// The CLI may include input in parse errors, so discard its diagnostics.
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%w: OpenCode auth import failed (%v). Check that the target CLI supports auth import before retrying", ErrInvalid, err)
	}
	return nil
}

func (s *Service) openCodeLoginCommand(ctx context.Context, action string) (*exec.Cmd, error) {
	program, err := executil.LookPath("opencode")
	if err != nil {
		return nil, fmt.Errorf("%w: find OpenCode CLI: %v", ErrInvalid, err)
	}
	env := s.EnvironmentFor("opencode", model.ProxyLogin)
	if effectiveValue(env, "OPENCODE_DB") == ":memory:" {
		return nil, fmt.Errorf("%w: OpenCode uses an in-memory database", ErrInvalid)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	cmd := executil.CommandContext(ctx, program, "auth", action, "--standalone")
	cmd.Dir = home
	cmd.Env = executil.AIProviderEnv(cmd, env)
	executil.ConfigureProcessTreeCancellation(cmd)
	return cmd, nil
}

func validateOpenCodeLogin(login string) error {
	if len(login) > model.MaxAIProviderLoginSyncSize {
		return fmt.Errorf("%w: OpenCode login export exceeds %d KiB", ErrInvalid, model.MaxAIProviderLoginSyncSize>>10)
	}
	var entries []json.RawMessage
	if err := json.Unmarshal([]byte(login), &entries); err != nil {
		return fmt.Errorf("%w: OpenCode did not return a valid auth export", ErrInvalid)
	}
	if len(entries) == 0 {
		return fmt.Errorf("%w: no saved OpenCode credentials in the source environment's active profile", ErrInvalid)
	}
	return nil
}
