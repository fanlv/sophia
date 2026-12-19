package accounts

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

const (
	openCodeOrigin       = "https://opencode.ai"
	openCodeWorkspacesID = "def39973159c7f0483d8793a822b8dbb10d067e12c65455fcb4608459ba0234f"
)

var (
	openCodeWorkspaceID  = regexp.MustCompile(`^(org|wrk|wk)_[a-zA-Z0-9]+$`)
	openCodeWorkspaceRef = regexp.MustCompile(`\bid\s*:\s*["']((?:org|wrk|wk)_[a-zA-Z0-9]+)["']`)
)

func validateOpenCodeWorkspace(raw string) (string, error) {
	workspace := strings.TrimSpace(raw)
	if workspace != "" && (len(workspace) > 128 || !openCodeWorkspaceID.MatchString(workspace)) {
		return "", fmt.Errorf("%w: enter an OpenCode workspace ID beginning with org_, wrk_ or wk_", ErrInvalid)
	}
	return workspace, nil
}

func (s *Service) openCodeGoUsage(ctx context.Context, client *http.Client, state record, response *model.AIProviderAccountUsageResponse) error {
	ctx, cancel := context.WithTimeout(ctx, 19*time.Second)
	defer cancel()
	response.Identity.Plan = "OpenCode Go"
	if cookie := openCodeCookieHeader(state.Secret); cookie != "" {
		return readOpenCodeGoConsole(ctx, client, cookie, state.WorkspaceID, response)
	}
	key := state.Secret
	if key == "" {
		var err error
		key, err = savedOpenCodeGoKey(s.Environment("opencode"))
		if err != nil {
			return err
		}
	}
	if key == "" {
		return fmt.Errorf("%w: connect OpenCode Go in the CLI, or enter an API key or console session cookie", ErrInvalid)
	}
	type meter struct {
		Percent  *float64
		ResetsAt time.Time
	}
	var report struct {
		Usage struct{ Rolling, Weekly, Monthly meter }
	}
	headers := http.Header{"Accept": {"application/json"}, "Authorization": {"Bearer " + key}}
	if state.WorkspaceID != "" {
		headers.Set("X-Opencode-Org-Id", state.WorkspaceID)
	}
	raw, err := fetchUsageBody(ctx, client, openCodeOrigin+"/zen/go/v1/usage", headers)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, &report); err != nil {
		return fmt.Errorf("parse OpenCode Go usage: %w", err)
	}
	for i, m := range []meter{report.Usage.Rolling, report.Usage.Weekly, report.Usage.Monthly} {
		if m.Percent != nil {
			addOpenCodeWindow(response, i, *m.Percent, m.ResetsAt)
		}
	}
	if len(response.Windows) == 0 {
		return fmt.Errorf("OpenCode Go returned no usage for this account")
	}
	return nil
}

func savedOpenCodeGoKey(env map[string]string) (string, error) {
	type credential struct{ Type, Key string }
	var auth map[string]credential
	if inline := effectiveValue(env, "OPENCODE_AUTH_CONTENT"); inline != "" {
		_ = json.Unmarshal([]byte(inline), &auth)
	}
	if auth == nil {
		dir, err := envDirectory(env, "XDG_DATA_HOME", ".local/share")
		if err != nil {
			return "", err
		}
		if _, err := readAccountJSON(filepath.Join(dir, "opencode", "auth.json"), &auth); err != nil {
			return "", err
		}
	}
	if goCredential := auth["opencode-go"]; goCredential.Type == "api" {
		return strings.TrimSpace(goCredential.Key), nil
	}
	return "", nil
}

func openCodeCookieHeader(secret string) string {
	var cookies []string
	for _, field := range strings.Split(secret, ";") {
		name, value, ok := strings.Cut(strings.TrimSpace(field), "=")
		if ok && value != "" && slices.Contains([]string{"auth", "__Host-auth", "__Host-console_session"}, name) {
			cookies = append(cookies, name+"="+value)
		}
	}
	return strings.Join(cookies, "; ")
}

func readOpenCodeGoConsole(ctx context.Context, client *http.Client, cookie, workspace string, response *model.AIProviderAccountUsageResponse) error {
	workspaces := []string{workspace}
	if workspace == "" {
		headers := http.Header{"Accept": {"text/javascript, application/json"}, "Cookie": {cookie}, "Origin": {openCodeOrigin}}
		headers.Set("Referer", openCodeOrigin+"/")
		headers.Set("X-Server-Id", openCodeWorkspacesID)
		headers.Set("X-Server-Instance", "server-fn:"+uuid.NewString())
		raw, err := fetchUsageBody(ctx, client, openCodeOrigin+"/_server?id="+openCodeWorkspacesID, headers)
		if err != nil {
			return fmt.Errorf("discover OpenCode Go workspaces: %w", err)
		}
		workspaces = nil
		for _, match := range openCodeWorkspaceRef.FindAllStringSubmatch(string(raw), 25) {
			if !slices.Contains(workspaces, match[1]) {
				workspaces = append(workspaces, match[1])
			}
		}
	}
	var lastErr error
	for _, candidate := range workspaces {
		if err := readOpenCodeWorkspace(ctx, client, cookie, candidate, response); err != nil {
			lastErr = err
			continue
		}
		response.Identity.Username = candidate
		return nil
	}
	if lastErr != nil {
		return lastErr
	}
	return fmt.Errorf("no OpenCode Go workspace was found; provide a workspace ID and the console session cookie")
}

func readOpenCodeWorkspace(ctx context.Context, client *http.Client, cookie, workspace string, response *model.AIProviderAccountUsageResponse) error {
	type meter struct {
		Used     json.Number `json:"usedMicroCents"`
		Limit    json.Number `json:"limitMicroCents"`
		ResetsAt time.Time
	}
	var report struct {
		Access struct {
			Meters struct{ FiveHour, Week, Month meter }
		}
	}
	headers := http.Header{"Accept": {"application/json"}, "Cookie": {cookie}, "Origin": {openCodeOrigin}}
	headers.Set("X-Org-Id", workspace)
	headers.Set("Referer", openCodeOrigin+"/console/"+workspace+"/go")
	raw, err := fetchUsageBody(ctx, client, openCodeOrigin+"/console/api/go/status", headers)
	if err != nil {
		return fmt.Errorf("OpenCode Go workspace %s usage: %w", workspace, err)
	}
	if err := json.Unmarshal(raw, &report); err != nil {
		return fmt.Errorf("parse OpenCode Go workspace %s usage: %w", workspace, err)
	}
	for i, m := range []meter{report.Access.Meters.FiveHour, report.Access.Meters.Week, report.Access.Meters.Month} {
		used, usedErr := m.Used.Float64()
		limit, limitErr := m.Limit.Float64()
		if usedErr == nil && limitErr == nil && limit > 0 {
			addOpenCodeWindow(response, i, 100*used/limit, m.ResetsAt)
		}
	}
	headers.Set("Referer", openCodeOrigin+"/console/"+workspace+"/billing")
	billingCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	if body, err := fetchUsageBody(billingCtx, client, openCodeOrigin+"/console/api/billing/status", headers); err == nil {
		var billing struct {
			BillingMode, Mode string
			BalanceMicroCents json.Number
		}
		if json.Unmarshal(body, &billing) == nil && billing.BillingMode == "prepaid" && billing.Mode == "pay-as-you-go" {
			if amount, err := billing.BalanceMicroCents.Int64(); err == nil {
				value := strconv.FormatFloat(float64(amount)/100_000_000, 'f', 2, 64)
				response.Balances = append(response.Balances, model.AIProviderAccountBalance{Currency: "USD", Total: value})
			}
		}
	}
	if len(response.Windows) == 0 && len(response.Balances) == 0 {
		return fmt.Errorf("OpenCode Go workspace %s returned no subscription usage or prepaid balance", workspace)
	}
	return nil
}

func addOpenCodeWindow(response *model.AIProviderAccountUsageResponse, index int, used float64, resetsAt time.Time) {
	periods := [...]int64{5 * hourSeconds, weekSeconds, 30 * 24 * hourSeconds}
	response.AddWindow("", &model.UsageWindow{
		UsedPercent: percent(used), LimitWindowSeconds: periods[index], ResetAt: unixOrZero(resetsAt),
	})
}
