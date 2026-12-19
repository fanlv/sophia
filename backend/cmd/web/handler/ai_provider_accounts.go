package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/aiprovider/accounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) AIProviderAccountNames(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	names := h.aiProviderAccounts.SavedAccountNames()
	if codex, err := h.codexAccounts.List(ctx); err == nil {
		for _, account := range codex.Accounts {
			names["codex"] = append(names["codex"], account.Name)
		}
	} else {
		logger.Warnf(ctx, "Read saved Codex account names: %v", err)
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "names": names})
}

func (h *Handler) AIProviderAccountInfo(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	provider := c.Param("aiProviderId")
	if provider == "codex" {
		accounts, err := h.codexAccounts.List(ctx)
		if err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}
		automatic, revision := h.aiProviderAccounts.CodexAutoSwitchSetting()
		response := model.AIProviderAccountResponse{
			AutoSwitch: automatic, Revision: revision,
			ActiveID: accounts.Current.ManagedID, Configured: accounts.Current.HasAuth,
			Current:  model.AIProviderAccountIdentity{Status: accounts.Current.Status},
			Accounts: []model.AIProviderSavedAccount{},
		}
		if account := accounts.Current.Account; account != nil {
			response.Current.Email, response.Current.Username, response.Current.Method = account.Email, account.Name, account.AuthType
		}
		for _, account := range accounts.Accounts {
			response.Accounts = append(response.Accounts, model.AIProviderSavedAccount{ID: account.ID, Name: account.Name})
		}
		c.JSON(http.StatusOK, response)
		return
	}
	response, err := h.aiProviderAccounts.Info(ctx, provider, c.Query("profile"))
	if err != nil {
		writeAIProviderAccountError(ctx, c, err)
		return
	}
	c.JSON(http.StatusOK, response)
}

func (h *Handler) AIProviderAccountMutate(ctx context.Context, c *app.RequestContext) {
	var req model.AIProviderAccountMutation
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid account request: "+err.Error())
		return
	}
	provider := c.Param("aiProviderId")
	entry, _ := catalog.FindAccountEntry(provider)
	deleteProfile := req.Action == "delete" && entry.Profiles == "isolated"
	affectsRuntime := req.Action == "select" || deleteProfile ||
		provider == "deepseek" && (req.Action == "save_credential" || req.Action == "clear_credential")
	if affectsRuntime {
		if _, exists := catalog.FindBuiltinByID(provider); !exists {
			httputil.BadRequest(c, "unknown AI Provider "+provider)
			return
		}
		release, err := h.aiProviderExecutions.beginMaintenance(provider, provider != "agy" && !deleteProfile)
		if err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
		defer release()
		if err := h.aiProviderAuthentication.CancelAIProvider(ctx, provider); err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
		if deleteProfile {
			releaseRuntime, err := pkgacp.BeginRuntimeMaintenance(ctx, provider, false)
			if err != nil {
				httputil.Conflict(c, err.Error())
				return
			}
			defer releaseRuntime()
		}
	}
	if err := h.aiProviderAccounts.Mutate(ctx, provider, req); err != nil {
		writeAIProviderAccountError(ctx, c, err)
		return
	}
	if affectsRuntime {
		if err := h.invalidateAIProviderAccount(ctx, provider); err != nil {
			httputil.InternalErrorLog(ctx, c, "AI Provider account changed; refresh ACP validation", err)
			return
		}
	}
	c.JSON(http.StatusOK, map[string]int{"code": 0})
}

func (h *Handler) invalidateAIProviderAccount(ctx context.Context, provider string) error {
	settings, err := h.settingsService.GetSettings()
	if err != nil {
		return err
	}
	if _, err := h.settingsService.StageACPEnvVars(provider, settings.ACPEnvVars[provider]); err != nil {
		return err
	}
	return h.acpProbeCache.InvalidateAIProviderAndPersist(ctx, provider)
}

func (h *Handler) AIProviderAccountUsage(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	provider := c.Param("aiProviderId")
	release, acquired := h.aiProviderExecutions.acquireExecution(provider)
	if !acquired {
		httputil.Conflict(c, "AI Provider account is changing")
		return
	}
	defer release()
	var result model.AIProviderAccountUsageResponse
	var err error
	profile := c.Query("profile")
	if profile != "" && provider != "claude" {
		httputil.BadRequest(c, "usage by saved profile is available for Claude")
		return
	}
	switch provider {
	case "codex", "claude", "cursor-agent":
		result, err = h.runtimeAccountUsage(ctx, provider, profile)
	case "agy":
		result, err = h.aiProviderAccounts.AntigravityUsage(ctx)
	case "copilot":
		result, err = h.aiProviderAccounts.CopilotUsage()
	case "grok":
		result, err = h.aiProviderAccounts.GrokUsage(ctx)
	default:
		result, err = h.aiProviderAccounts.SubscriptionUsage(ctx, provider)
	}
	if err != nil {
		writeAIProviderAccountError(ctx, c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

func (h *Handler) runtimeAccountUsage(ctx context.Context, provider, profile string) (model.AIProviderAccountUsageResponse, error) {
	result := model.AIProviderAccountUsageResponse{
		Windows: []model.AIProviderAccountUsageWindow{}, CheckedAt: time.Now().UnixMilli(),
	}
	version := h.settingsService.GetACPEnvVersion(provider)
	switch provider {
	case "codex":
		snapshot, err := h.usageService.CodexUsage(ctx)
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
			snapshot, err = h.usageService.ClaudeUsage(ctx)
		} else {
			dir, lookupErr := h.aiProviderAccounts.SavedClaudeProfileDirectory(profile)
			if lookupErr != nil {
				return result, lookupErr
			}
			snapshot, err = h.usageService.ClaudeUsageForProfile(ctx, dir)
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
		snapshot, err := h.usageService.CursorUsage(ctx)
		if err != nil {
			return result, err
		}
		result.Identity.Plan = snapshot.MembershipType
		result.AddWindow("Total", snapshot.PrimaryWindow)
		result.AddWindow("Auto", snapshot.SecondaryWindow)
		result.AddWindow("API", snapshot.TertiaryWindow)
		result.AddWindow("Grok Bot", snapshot.GrokBotWindow)
	}
	if h.settingsService.GetACPEnvVersion(provider) != version {
		return result, fmt.Errorf("%w while reading %s usage; refresh again", accounts.ErrConflict, provider)
	}
	result.Identity.Plan = strings.TrimSpace(result.Identity.Plan)
	return result, nil
}

func writeAIProviderAccountError(ctx context.Context, c *app.RequestContext, err error) {
	switch {
	case errors.Is(err, accounts.ErrInvalid):
		httputil.BadRequest(c, err.Error())
	case errors.Is(err, accounts.ErrConflict):
		httputil.Conflict(c, err.Error())
	default:
		httputil.InternalErrorLog(ctx, c, "AI Provider accounts", err)
	}
}
