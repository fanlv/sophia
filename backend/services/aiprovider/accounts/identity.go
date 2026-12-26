package accounts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/services/aiprovider/runtimeenv"
	"github.com/fanlv/sophia/backend/types/model"
)

func devinProfileVariable() string {
	if runtime.GOOS == "windows" {
		return "APPDATA"
	}
	return "XDG_DATA_HOME"
}

func effectiveValue(env map[string]string, key string) string {
	if value, configured := env[key]; configured {
		return value
	}
	return os.Getenv(key)
}

func envDirectory(env map[string]string, key string, fallback string) (string, error) {
	if value := effectiveValue(env, key); value != "" {
		return value, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, filepath.FromSlash(fallback)), nil
}

func currentIdentity(ctx context.Context, provider string, env map[string]string) (model.AIProviderAccountIdentity, error) {
	switch provider {
	case "claude":
		return claudeIdentity(ctx, env)
	case "codebuddy":
		path, err := codeBuddyLoginPath(env)
		if err != nil {
			return model.AIProviderAccountIdentity{}, err
		}
		data, err := readLoginFile(path)
		if errors.Is(err, os.ErrNotExist) {
			return model.AIProviderAccountIdentity{Status: "signed_out"}, nil
		}
		if err != nil {
			return model.AIProviderAccountIdentity{}, err
		}
		login, err := parseCodeBuddyLogin(data)
		if err != nil {
			return model.AIProviderAccountIdentity{}, err
		}
		return model.AIProviderAccountIdentity{Username: login.Account.Nickname, Status: "connected"}, nil
	case "agy":
		return loginStatus(ctx, env, "agy", "login", "--status")
	case "cursor-agent":
		return loginStatus(ctx, env, "cursor-agent", "status")
	case "grok":
		root, err := envDirectory(env, "GROK_HOME", ".grok")
		if err != nil {
			return model.AIProviderAccountIdentity{}, err
		}
		type login struct {
			Email   string
			UserID  string `json:"user_id"`
			Expires string `json:"expires_at"`
		}
		var stored map[string]login
		return identityFromFile(filepath.Join(root, "auth.json"), &stored, func() model.AIProviderAccountIdentity {
			keys := make([]string, 0, len(stored))
			for key := range stored {
				keys = append(keys, key)
			}
			slices.Sort(keys)
			for _, prefix := range []string{"https://auth.x.ai", "cursor::session", ""} {
				for _, key := range keys {
					entry := stored[key]
					expiry, _ := time.Parse(time.RFC3339Nano, entry.Expires)
					if strings.HasPrefix(key, prefix) && (expiry.IsZero() || expiry.After(time.Now())) &&
						(entry.Email != "" || entry.UserID != "") {
						return model.AIProviderAccountIdentity{Email: entry.Email, Username: entry.UserID}
					}
				}
			}
			return model.AIProviderAccountIdentity{}
		})
	case "opencode":
		dir, err := envDirectory(env, "XDG_DATA_HOME", ".local/share")
		if err != nil {
			return model.AIProviderAccountIdentity{}, err
		}
		var providers map[string]struct{ Type string }
		return identityFromFile(filepath.Join(dir, "opencode", "auth.json"), &providers, func() model.AIProviderAccountIdentity {
			names := make([]string, 0, len(providers))
			for name := range providers {
				names = append(names, name)
			}
			slices.Sort(names)
			if len(names) == 0 {
				return model.AIProviderAccountIdentity{}
			}
			return model.AIProviderAccountIdentity{Status: "connected", Method: strings.Join(names, ", ")}
		})
	case "gemini":
		root, err := envDirectory(env, "GEMINI_CLI_HOME", "")
		if err != nil {
			return model.AIProviderAccountIdentity{}, err
		}
		var accounts struct{ Active string }
		return identityFromFile(filepath.Join(root, ".gemini", "google_accounts.json"), &accounts, func() model.AIProviderAccountIdentity {
			return model.AIProviderAccountIdentity{Email: accounts.Active, Method: "Google"}
		})
	case "copilot":
		user, err := currentCopilotLogin(env)
		return user.identity(), err
	}
	return model.AIProviderAccountIdentity{}, nil
}

var accountEmail = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)

func loginStatus(ctx context.Context, env map[string]string, program string, args ...string) (model.AIProviderAccountIdentity, error) {
	if _, err := executil.LookPath(program); errors.Is(err, exec.ErrNotFound) {
		return model.AIProviderAccountIdentity{}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	cmd := executil.CommandContext(ctx, program, args...)
	cmd.Env = executil.AIProviderEnv(cmd, env)
	cmd.WaitDelay = time.Second
	out, err := cmd.CombinedOutput()
	lower := strings.ToLower(string(out))
	signedOut := strings.Contains(lower, "not logged in") || strings.Contains(lower, "not signed in")
	if signedOut && err == nil {
		return model.AIProviderAccountIdentity{Status: "signed_out"}, nil
	}
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == 1 && signedOut {
			return model.AIProviderAccountIdentity{Status: "signed_out"}, nil
		}
		return model.AIProviderAccountIdentity{}, fmt.Errorf("%s login status: %w", program, err)
	}
	identity := model.AIProviderAccountIdentity{Email: accountEmail.FindString(string(out))}
	if identity.Email != "" || strings.Contains(lower, "logged in") ||
		strings.Contains(lower, "signed in") || strings.Contains(lower, "login successful") {
		identity.Status = "connected"
	}
	return identity, nil
}

func claudeIdentity(ctx context.Context, env map[string]string) (model.AIProviderAccountIdentity, error) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	env = (runtimeenv.Resolver{}).Effective("claude", env)
	program := effectiveValue(env, "CLAUDE_CODE_EXECUTABLE")
	if program == "" {
		program = "claude"
	}
	cmd := executil.CommandContext(ctx, program, "auth", "status")
	cmd.Env = executil.AIProviderEnv(cmd, env)
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err != nil && !errors.Is(err, exec.ErrNotFound) {
		var exitErr *exec.ExitError
		if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
			return model.AIProviderAccountIdentity{}, fmt.Errorf("claude auth status: %w", err)
		}
	} else if err != nil {
		return model.AIProviderAccountIdentity{}, nil
	}
	var status struct {
		LoggedIn         bool
		Email            string
		AuthMethod       string
		SubscriptionType string
	}
	if err := json.Unmarshal(out, &status); err != nil {
		return model.AIProviderAccountIdentity{}, fmt.Errorf("read Claude sign-in status: %w", err)
	}
	if !status.LoggedIn {
		return model.AIProviderAccountIdentity{Status: "signed_out"}, nil
	}
	return model.AIProviderAccountIdentity{
		Status: "connected", Email: status.Email, Method: status.AuthMethod, Plan: status.SubscriptionType,
	}, nil
}

func identityFromFile(filename string, data any, identity func() model.AIProviderAccountIdentity) (model.AIProviderAccountIdentity, error) {
	found, err := readAccountJSON(filename, data)
	if err != nil || !found {
		return model.AIProviderAccountIdentity{}, err
	}
	value := identity()
	if strings.TrimSpace(value.Username) != "" || strings.TrimSpace(value.Email) != "" {
		value.Status = "connected"
	} else if value.Status != "connected" {
		value.Method = ""
	}
	return value, nil
}

func readAccountJSON(filename string, data any) (bool, error) {
	handle, err := os.Open(filename)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read account information: %w", err)
	}
	defer handle.Close()
	if err := json.NewDecoder(io.LimitReader(handle, 1<<20)).Decode(data); err != nil {
		return false, fmt.Errorf("parse account information from %q: %w", filename, err)
	}
	return true, nil
}
