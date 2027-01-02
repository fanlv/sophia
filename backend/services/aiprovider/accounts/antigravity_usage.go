package accounts

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/types/model"
)

var agyVersionPattern = regexp.MustCompile(`\d+\.\d+\.\d+`)

func (s *Service) AntigravityUsage(ctx context.Context) (model.AIProviderAccountUsageResponse, error) {
	result := model.AIProviderAccountUsageResponse{Windows: []model.AIProviderAccountUsageWindow{}}
	program, err := executil.LookPath("agy")
	if err != nil {
		return result, fmt.Errorf("%w: install the Antigravity CLI on the server: %v", ErrInvalid, err)
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	env := s.EnvironmentFor("agy", model.ProxyUsage)
	output, err := runUsageCommand(ctx, program, env, "--version")
	if err != nil {
		return result, fmt.Errorf("agy --version: %w", err)
	}
	var major, minor, patch int
	if _, err := fmt.Sscanf(agyVersionPattern.FindString(string(output)), "%d.%d.%d", &major, &minor, &patch); err != nil ||
		major == 0 || major == 1 && (minor < 5 || minor == 5 && patch < 22) {
		return result, fmt.Errorf("Antigravity CLI 1.5.22 or later is required to read usage")
	}
	out, err := runUsageCommand(ctx, program, env, "usage", "--json")
	if err != nil {
		return result, fmt.Errorf("agy usage --json: %w; sign in to agy CLI and check that it is version 1.5.22 or later", err)
	}
	for _, line := range bytes.Split(out, []byte{'\n'}) {
		var reply struct {
			Status  string
			Command struct {
				Name string
				Data struct {
					Groups []struct {
						Name    string
						Buckets []struct {
							Name      string
							Window    string
							Remaining *float64  `json:"remaining_fraction"`
							ResetAt   time.Time `json:"reset_time"`
							Disabled  bool
						}
					}
				}
			}
		}
		if err := json.Unmarshal(line, &reply); err != nil || reply.Status != "SUCCESS" || reply.Command.Name != "usage" {
			continue
		}
		now := time.Now()
		for _, group := range reply.Command.Data.Groups {
			for _, bucket := range group.Buckets {
				if bucket.Disabled || bucket.Remaining == nil {
					continue
				}
				label := group.Name
				if len(group.Buckets) > 1 && bucket.Name != "" {
					label = strings.TrimSpace(strings.TrimSpace(label) + " · " + bucket.Name)
				}
				window := model.UsageWindow{UsedPercent: min(100, max(0, (1-*bucket.Remaining)*100))}
				switch bucket.Window {
				case "weekly":
					window.LimitWindowSeconds = weekSeconds
				case "5h":
					window.LimitWindowSeconds = 5 * hourSeconds
				}
				if bucket.ResetAt.Unix() > 0 {
					window.ResetAt = bucket.ResetAt.Unix()
					window.ResetAfterSeconds = max(0, int64(bucket.ResetAt.Sub(now).Seconds()))
				}
				result.AddWindow(label, &window)
			}
		}
		if len(result.Windows) == 0 {
			return result, fmt.Errorf("agy did not report any metered usage for the current CLI account")
		}
		result.CheckedAt = now.UnixMilli()
		return result, nil
	}
	return result, fmt.Errorf("agy returned no usable JSON usage report")
}

func runUsageCommand(ctx context.Context, program string, env map[string]string, args ...string) ([]byte, error) {
	command := executil.CommandContext(ctx, program, args...)
	command.Env = executil.AIProviderEnv(command, env)
	command.WaitDelay = time.Second
	return command.Output()
}
