package accounts

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/usage"
	"github.com/fanlv/sophia/backend/types/model"
)

const (
	hourSeconds = 3600
	weekSeconds = 7 * 24 * hourSeconds
)

func (s *Service) SubscriptionUsage(ctx context.Context, provider string) (model.AIProviderAccountUsageResponse, error) {
	entry, ok := catalog.FindAccountEntry(provider)
	if !ok || entry.CredentialKind == "" {
		return model.AIProviderAccountUsageResponse{}, fmt.Errorf("%w: %q does not have a subscription credential", ErrInvalid, provider)
	}
	state := s.snapshot(provider)
	response := model.AIProviderAccountUsageResponse{
		Windows:   []model.AIProviderAccountUsageWindow{},
		CheckedAt: time.Now().UnixMilli(),
	}
	if provider == "manus" {
		return s.manusUsage(ctx, state, response)
	}
	if state.Secret == "" && provider != "opencode" {
		return response, fmt.Errorf("%w: configure the %s subscription credential first", ErrInvalid, entry.Name)
	}
	proxy := httputil.AIProviderProxyFromEnv(s.EnvironmentFor(provider, model.ProxyUsage))
	client := proxy.Client()
	client.Timeout = 15 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	defer client.CloseIdleConnections()

	read := func(endpoint, header, authorization string, result any) error {
		return readSubscriptionUsage(ctx, client, endpoint, header, authorization, result)
	}
	var err error
	switch provider {
	case "deepseek":
		err = read("https://api.deepseek.com/user/balance", "Authorization", "Bearer "+state.Secret, &struct {
			Balances *[]model.AIProviderAccountBalance `json:"balance_infos"`
		}{Balances: &response.Balances})
	case "opencode":
		err = s.openCodeGoUsage(ctx, client, state, &response)
	case "minimax":
		err = readMiniMaxPlan(read, state.Secret, state.Region, &response)
	case "glm-coding-plan":
		err = readGLMPlan(read, state.Secret, state.Region, &response)
	}
	if err != nil {
		return response, err
	}
	if s.snapshot(provider).Revision != state.Revision {
		return response, fmt.Errorf("%w while reading %s usage; refresh again", ErrConflict, entry.Name)
	}
	return response, nil
}

type subscriptionReader func(endpoint, header, authorization string, result any) error

func readSubscriptionUsage(ctx context.Context, client *http.Client, endpoint, header, authorization string, result any) error {
	headers := http.Header{"Accept": {"application/json"}}
	headers.Set(header, authorization)
	raw, err := fetchUsageBody(ctx, client, endpoint, headers)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, result); err != nil {
		return fmt.Errorf("parse %s response: %w", endpoint, err)
	}
	return nil
}

func fetchUsageBody(ctx context.Context, client *http.Client, endpoint string, headers http.Header) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	request.Header = headers
	httpResponse, err := client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("GET %s: %w", endpoint, err)
	}
	defer httpResponse.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(httpResponse.Body, (1<<20)+1))
	if err != nil {
		return nil, fmt.Errorf("read %s response: %w", endpoint, err)
	}
	if len(raw) > 1<<20 {
		return nil, fmt.Errorf("read %s response: response exceeds 1 MiB", endpoint)
	}
	if httpResponse.StatusCode < 200 || httpResponse.StatusCode >= 300 {
		return nil, fmt.Errorf("GET %s returned HTTP %d", endpoint, httpResponse.StatusCode)
	}
	return raw, nil
}

func readMiniMaxPlan(read subscriptionReader, key, region string, response *model.AIProviderAccountUsageResponse) error {
	origin := "https://www.minimax.io"
	if region == "china" {
		origin = "https://www.minimaxi.com"
	}
	var report struct {
		Status struct {
			Code    int    `json:"status_code"`
			Message string `json:"status_msg"`
		} `json:"base_resp"`
		Models []struct {
			Name                string   `json:"model_name"`
			Remaining           *float64 `json:"current_interval_remaining_percent"`
			WeeklyRemaining     *float64 `json:"current_weekly_remaining_percent"`
			EndTime             int64    `json:"end_time"`
			WeeklyRemainingTime int64    `json:"weekly_remains_time"`
		} `json:"model_remains"`
	}
	if err := read(origin+"/v1/token_plan/remains", "Authorization", "Bearer "+key, &report); err != nil {
		return err
	}
	if report.Status.Code != 0 {
		return fmt.Errorf("MiniMax returned %d: %s", report.Status.Code, strings.ReplaceAll(report.Status.Message, key, "[redacted credential]"))
	}
	for _, modelQuota := range report.Models {
		if modelQuota.Remaining != nil {
			response.AddWindow(modelQuota.Name, &model.UsageWindow{
				UsedPercent: percent(100 - *modelQuota.Remaining), LimitWindowSeconds: 5 * hourSeconds,
				ResetAt: secondsTimestamp(modelQuota.EndTime),
			})
		}
		if modelQuota.WeeklyRemaining != nil {
			resetAt := int64(0)
			if modelQuota.WeeklyRemainingTime > 0 {
				resetAt = time.Now().Add(time.Duration(modelQuota.WeeklyRemainingTime) * time.Millisecond).Unix()
			}
			response.AddWindow(modelQuota.Name, &model.UsageWindow{
				UsedPercent: percent(100 - *modelQuota.WeeklyRemaining), LimitWindowSeconds: weekSeconds, ResetAt: resetAt,
			})
		}
	}
	if len(response.Windows) == 0 {
		return fmt.Errorf("MiniMax Token Plan returned no usage windows")
	}
	response.Identity.Plan = "MiniMax Token Plan"
	return nil
}

func readGLMPlan(read subscriptionReader, key, region string, response *model.AIProviderAccountUsageResponse) error {
	origin := "https://api.z.ai"
	if region == "china" {
		origin = "https://open.bigmodel.cn"
	}
	var report struct {
		Code int
		Msg  string
		Data struct {
			Level  string
			Limits []struct {
				Type                                string
				Unit                                int64
				Number                              int64
				Usage                               float64
				CurrentValue, Remaining, Percentage *float64
				NextResetTime                       int64
			}
		}
	}
	if err := read(origin+"/api/monitor/usage/quota/limit", "Authorization", key, &report); err != nil {
		return err
	}
	if report.Code != 0 && report.Code != 200 {
		return fmt.Errorf("GLM Coding Plan returned %d: %s", report.Code, strings.ReplaceAll(report.Msg, key, "[redacted credential]"))
	}
	multipliers := map[int64]int64{1: 24 * hourSeconds, 3: hourSeconds, 5: 60, 6: weekSeconds}
	for _, limit := range report.Data.Limits {
		var label string
		var seconds int64
		switch limit.Type {
		case "TOKENS_LIMIT", "CREDIT_LIMIT":
			seconds = multipliers[limit.Unit] * limit.Number
		case "TIME_LIMIT":
			label, seconds = "MCP", 30*24*hourSeconds
		default:
			continue
		}
		var used float64
		switch {
		case limit.Usage > 0 && limit.CurrentValue != nil:
			used = 100 * *limit.CurrentValue / limit.Usage
		case limit.Usage > 0 && limit.Remaining != nil:
			used = 100 * (limit.Usage - *limit.Remaining) / limit.Usage
		case limit.Percentage != nil:
			used = *limit.Percentage
		default:
			continue
		}
		response.AddWindow(label, &model.UsageWindow{
			UsedPercent: percent(used), LimitWindowSeconds: seconds,
			ResetAt: secondsTimestamp(limit.NextResetTime),
		})
	}
	if len(response.Windows) == 0 {
		return fmt.Errorf("GLM Coding Plan returned no usage windows")
	}
	response.Identity.Plan = report.Data.Level
	return nil
}

func percent(value float64) float64 {
	return min(100, max(0, value))
}

func unixOrZero(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.Unix()
}

func secondsTimestamp(value int64) int64 {
	if value > 10_000_000_000 {
		return value / 1000
	}
	return value
}

// Usage reads quota and identity information on the host that holds the credentials.
func (s *Service) Usage(ctx context.Context, runtime usage.Service, provider, profile string) (model.AIProviderAccountUsageResponse, error) {
	var result model.AIProviderAccountUsageResponse
	var err error
	if profile != "" && provider != "claude" {
		return result, fmt.Errorf("%w: usage by saved profile is available for Claude", ErrInvalid)
	}
	switch provider {
	case "codex", "claude", "cursor-agent":
		result, err = s.runtimeUsage(ctx, runtime, provider, profile)
	case "agy":
		result, err = s.AntigravityUsage(ctx)
	case "copilot":
		result, err = s.CopilotUsage()
	case "grok":
		result, err = s.GrokUsage(ctx)
	default:
		result, err = s.SubscriptionUsage(ctx, provider)
	}
	return result, err
}

func (s *Service) runtimeUsage(ctx context.Context, runtime usage.Service, provider, profile string) (model.AIProviderAccountUsageResponse, error) {
	result := model.AIProviderAccountUsageResponse{
		Windows: []model.AIProviderAccountUsageWindow{}, CheckedAt: time.Now().UnixMilli(),
	}
	switch provider {
	case "codex":
		snapshot, err := runtime.CodexUsage(ctx)
		if err != nil {
			return result, err
		}
		result.Identity.Email, result.Identity.Plan = snapshot.Email, snapshot.PlanType
		result.SpendLimit = snapshot.SpendLimit
		result.AddWindow("", snapshot.PrimaryWindow)
		result.AddWindow("", snapshot.SecondaryWindow)
	case "claude":
		var snapshot *model.ClaudeUsage
		var err error
		if profile == "" {
			snapshot, err = runtime.ClaudeUsage(ctx)
		} else {
			dir, lookupErr := s.SavedClaudeProfileDirectory(profile)
			if lookupErr != nil {
				return result, lookupErr
			}
			snapshot, err = runtime.ClaudeUsageForProfile(ctx, dir)
		}
		if err != nil {
			return result, err
		}
		result.Identity.Plan = snapshot.PlanType
		result.ClaudeExtra = snapshot.ExtraUsage
		result.AddWindow("", snapshot.FiveHour)
		result.AddWindow("", snapshot.SevenDay)
		result.AddWindow("Opus", snapshot.SevenDayOpus)
		for _, scoped := range snapshot.WeeklyScoped {
			result.AddWindow(scoped.Label, &scoped.UsageWindow)
		}
	case "cursor-agent":
		snapshot, err := runtime.CursorUsage(ctx)
		if err != nil {
			return result, err
		}
		result.Identity.Plan = snapshot.MembershipType
		result.AddWindow("Total", snapshot.PrimaryWindow)
		result.AddWindow("Auto", snapshot.SecondaryWindow)
		result.AddWindow("API", snapshot.TertiaryWindow)
		result.AddWindow("Grok Bot", snapshot.GrokBotWindow)
	}
	result.Identity.Plan = strings.TrimSpace(result.Identity.Plan)
	return result, nil
}
