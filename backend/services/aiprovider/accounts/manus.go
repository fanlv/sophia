package accounts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/types/model"
)

// Read on the execution host, using the same credential selection and proxy
// environment as ACP. Neither the key nor a key file's contents go in argv.
func (s *Service) manusUsage(ctx context.Context, revision int64, result model.AIProviderAccountUsageResponse) (model.AIProviderAccountUsageResponse, error) {
	env := s.Environment("manus")
	if effectiveValue(env, "MANUS_API_KEY_FILE") == "" && effectiveValue(env, "MANUS_API_KEY") == "" {
		return result, fmt.Errorf("%w: configure the Manus API key first", ErrInvalid)
	}
	bin, err := executil.LookPath("manus-acp")
	if err != nil {
		return result, fmt.Errorf("find manus-acp for account usage: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	read := func(out any, args ...string) error {
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = executil.AIProviderEnv(cmd, env)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		data, err := cmd.Output()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			msg := strings.TrimSpace(stderr.String())
			if key := effectiveValue(env, "MANUS_API_KEY"); key != "" {
				msg = strings.ReplaceAll(msg, key, "[redacted]")
			}
			if strings.Contains(msg, "flag provided but not defined") {
				return fmt.Errorf("upgrade manus-acp to use %s", args[0])
			}
			return fmt.Errorf("manus-acp %s: %w %s", args[0], err, msg)
		}
		if err := json.Unmarshal(data, out); err != nil {
			return fmt.Errorf("decode manus-acp %s: %w", args[0], err)
		}
		return nil
	}
	var user struct {
		ID    string `json:"user_id"`
		Name  string `json:"name"`
		Email string `json:"email"`
	}
	var wallet struct {
		Total *int64 `json:"total_credits"`
	}
	var history struct {
		Data []model.ManusCreditChange `json:"data"`
	}
	var userErr, walletErr, historyErr error
	var wg sync.WaitGroup
	wg.Go(func() { userErr = read(&user, "--account") })
	wg.Go(func() { walletErr = read(&wallet, "--usage") })
	wg.Go(func() { historyErr = read(&history, "--usage-history", "--limit", "10") })
	wg.Wait()
	if s.snapshot("manus").Revision != revision {
		return result, fmt.Errorf("%w while reading Manus usage, refresh again", ErrConflict)
	}
	if walletErr == nil && wallet.Total == nil {
		walletErr = errors.New("Manus did not return total_credits")
	}
	if walletErr != nil && userErr != nil && historyErr != nil {
		return result, walletErr
	}
	result.Manus = &model.ManusAccountUsage{}
	if userErr == nil {
		result.Identity.Username, result.Identity.Email = user.Name, user.Email
		result.Manus.UserID = user.ID
	}
	if walletErr == nil {
		result.Balances = []model.AIProviderAccountBalance{{Currency: "credits", Total: strconv.FormatInt(*wallet.Total, 10)}}
	}
	if historyErr == nil {
		result.Manus.Changes = history.Data
	}
	if err := errors.Join(userErr, walletErr, historyErr); err != nil {
		result.Manus.Warning = err.Error()
	}
	return result, nil
}
