package accounts

import (
	"fmt"
	"net/url"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/types/model"
)

type copilotLogin struct {
	Login string
	Host  string
}

func (user copilotLogin) identity() model.AIProviderAccountIdentity {
	if user.Login == "" {
		return model.AIProviderAccountIdentity{}
	}
	return model.AIProviderAccountIdentity{Username: user.Login, Method: "GitHub", Status: "connected"}
}

func currentCopilotLogin(env map[string]string) (copilotLogin, error) {
	dir, err := envDirectory(env, "COPILOT_HOME", ".copilot")
	if err != nil {
		return copilotLogin{}, err
	}
	paths := []string{filepath.Join(dir, "config.json")}
	if xdg := effectiveValue(env, "XDG_CONFIG_HOME"); runtime.GOOS == "linux" &&
		effectiveValue(env, "COPILOT_HOME") == "" && filepath.IsAbs(xdg) {
		paths = append(paths, filepath.Join(xdg, "copilot", "config.json"))
	}
	for _, configPath := range paths {
		var config struct {
			LastLoggedInUser copilotLogin
			LoggedInUsers    []copilotLogin
			LegacyUsers      []copilotLogin `json:"logged_in_users"`
		}
		if _, err := readAccountJSON(configPath, &config); err != nil {
			return copilotLogin{}, err
		}
		if config.LastLoggedInUser.Login != "" {
			return config.LastLoggedInUser, nil
		}
		for _, users := range [][]copilotLogin{config.LoggedInUsers, config.LegacyUsers} {
			if len(users) == 1 && users[0].Login != "" {
				return users[0], nil
			}
		}
	}
	return copilotLogin{}, nil
}

type copilotQuota struct {
	Entitlement      *float64
	Remaining        *float64
	PercentRemaining *float64 `json:"percent_remaining"`
	Unlimited        bool
	HasQuota         *bool `json:"has_quota"`
}

type copilotUsageCache struct {
	Login     string
	Plan      string `json:"copilot_plan"`
	SKU       string `json:"access_type_sku"`
	ResetUTC  string `json:"quota_reset_date_utc"`
	ResetDate string `json:"quota_reset_date"`
	Endpoints struct{ API string }
	Quotas    map[string]copilotQuota `json:"quota_snapshots"`
}

func (s *Service) CopilotUsage() (model.AIProviderAccountUsageResponse, error) {
	const cacheFile = "copilot-user-cache.json"
	env := s.Environment("copilot")
	now := time.Now()
	result := model.AIProviderAccountUsageResponse{Windows: []model.AIProviderAccountUsageWindow{}}
	user, err := currentCopilotLogin(env)
	if err != nil {
		return result, err
	}
	if user.Login == "" {
		return result, fmt.Errorf("%w: sign in to GitHub Copilot CLI on the server and refresh its usage", ErrInvalid)
	}

	paths := []string{}
	if home := effectiveValue(env, "COPILOT_HOME"); filepath.IsAbs(home) {
		paths = append(paths, filepath.Join(home, cacheFile))
	}
	cacheVar, fallback := "XDG_CACHE_HOME", ".cache"
	switch runtime.GOOS {
	case "darwin":
		cacheVar, fallback = "", "Library/Caches"
	case "windows":
		cacheVar, fallback = "LOCALAPPDATA", "AppData/Local"
	}
	if dir, err := envDirectory(env, cacheVar, fallback); err == nil {
		paths = append(paths, filepath.Join(dir, "copilot", cacheFile))
	}
	var best copilotUsageCache
	var bestTime, bestReset time.Time
	for _, path := range paths {
		var cache struct {
			CopilotUserCache map[string]struct {
				RetrievedAt time.Time
				Response    copilotUsageCache
			}
		}
		if _, err := readAccountJSON(path, &cache); err != nil {
			return result, err
		}
		for _, entry := range cache.CopilotUserCache {
			reset := entry.Response.resetAt()
			if !strings.EqualFold(entry.Response.Login, user.Login) || !entry.Response.matchesHost(user.Host) ||
				!entry.RetrievedAt.After(bestTime) || now.Sub(entry.RetrievedAt) > 7*24*time.Hour ||
				entry.RetrievedAt.After(now.Add(5*time.Minute)) || !reset.IsZero() && !reset.After(now) {
				continue
			}
			best, bestTime, bestReset = entry.Response, entry.RetrievedAt, reset
		}
	}
	if bestTime.IsZero() {
		return result, fmt.Errorf("GitHub Copilot CLI has no fresh usage cache for %s; open the CLI and check its usage on the server first", user.Login)
	}
	result.CheckedAt = bestTime.UnixMilli()
	result.Identity = user.identity()
	result.Identity.Plan = best.Plan
	if best.SKU == "free_limited_copilot" {
		result.Identity.Plan = "Free"
	}
	for _, entry := range []struct{ id, label string }{
		{"premium_interactions", "AI credits"}, {"chat", "Chat"}, {"completions", "Completions"},
	} {
		if quota, ok := best.Quotas[entry.id]; ok {
			if used, ok := quota.usedPercent(entry.id == "premium_interactions"); ok {
				window := model.UsageWindow{UsedPercent: used, LimitWindowSeconds: 30 * 24 * hourSeconds}
				if !bestReset.IsZero() {
					window.ResetAt = bestReset.Unix()
					window.ResetAfterSeconds = int64(bestReset.Sub(now).Seconds())
				}
				result.AddWindow(entry.label, &window)
			}
		}
	}
	if len(result.Windows) == 0 {
		return result, fmt.Errorf("GitHub Copilot CLI did not report a quota for %s", user.Login)
	}
	return result, nil
}

func (usage copilotUsageCache) resetAt() time.Time {
	for _, value := range []string{usage.ResetUTC, usage.ResetDate} {
		for _, layout := range []string{time.RFC3339Nano, time.DateOnly} {
			if parsed, err := time.Parse(layout, value); err == nil {
				return parsed
			}
		}
	}
	return time.Time{}
}

func (usage copilotUsageCache) matchesHost(expected string) bool {
	hostname := func(value string) string {
		value = strings.TrimSpace(value)
		if !strings.Contains(value, "://") {
			value = "https://" + value
		}
		if parsed, err := url.Parse(value); err == nil {
			return strings.ToLower(parsed.Hostname())
		}
		return ""
	}
	host := hostname(expected)
	api := hostname(usage.Endpoints.API)
	if host == "" {
		host = "github.com"
	}
	if usage.Endpoints.API == "" {
		return host == "github.com"
	}
	return api == host || strings.HasSuffix(api, "."+host) ||
		host == "github.com" && (api == "githubcopilot.com" || strings.HasSuffix(api, ".githubcopilot.com"))
}

func (q copilotQuota) usedPercent(premium bool) (float64, bool) {
	if q.Unlimited {
		if premium && q.HasQuota != nil && !*q.HasQuota {
			return 100, true
		}
		return 0, true
	}
	if q.Entitlement != nil && *q.Entitlement == 0 {
		return 0, false
	}
	if q.PercentRemaining != nil {
		return min(100, max(0, 100-*q.PercentRemaining)), true
	}
	if q.Entitlement != nil && *q.Entitlement > 0 && q.Remaining != nil {
		return min(100, max(0, 100*(1 - *q.Remaining / *q.Entitlement))), true
	}
	return 0, false
}
