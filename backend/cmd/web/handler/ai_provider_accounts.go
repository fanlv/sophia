package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/cloudwego/hertz/pkg/app"
	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/aiprovider/accounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) AIProviderAccountNames(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage, daemon.Request{Query: "account-names"}, nil)
		return
	}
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
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage,
			daemon.Request{Provider: provider, Query: "account-info", Path: c.Query("profile")}, nil)
		return
	}
	if provider == "codex" {
		accountsState, err := h.codexAccounts.List(ctx)
		if err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}
		c.JSON(http.StatusOK, accounts.CodexAccountInfo(accountsState))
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
	if provider == "codex" {
		httputil.BadRequest(c, "use Codex account management to change the active account")
		return
	}
	entry, _ := catalog.FindAccountEntry(provider)
	deleteProfile := req.Action == "delete" && entry.Profiles == "isolated"
	// API keys are read at process startup. Retire idle connections so even
	// an existing conversation resumes with the new key on its next turn.
	retireIdle := deleteProfile || accounts.ChangesRuntimeCredential(entry, req.Action)
	affectsRuntime := req.Action == "select" || retireIdle
	force := provider != "agy" && !retireIdle
	if env := remoteProviderEnvironment(c); env != "" {
		if affectsRuntime {
			release, ok := h.acquireRemoteProviderSettingsWrite(ctx, c, env, provider, force)
			if !ok {
				return
			}
			defer release()
		}
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage, daemon.Request{Provider: provider, Query: "account-mutate"}, req)
		return
	}
	if affectsRuntime {
		if _, exists := catalog.FindBuiltinByID(provider); !exists {
			httputil.BadRequest(c, "unknown AI Provider "+provider)
			return
		}
		release, err := h.aiProviderExecutions.beginMaintenance(provider, force)
		if err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
		defer release()
		if err := h.aiProviderAuthentication.CancelAIProvider(ctx, provider); err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
		if retireIdle {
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
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage,
			daemon.Request{Provider: provider, Query: "account-usage", Path: c.Query("profile")}, nil)
		return
	}
	release, acquired := h.aiProviderExecutions.acquireExecution(provider)
	if !acquired {
		httputil.Conflict(c, "AI Provider account is changing")
		return
	}
	defer release()
	version := h.settingsService.GetACPEnvVersion(provider)
	result, err := h.aiProviderAccounts.Usage(ctx, h.usageService, provider, c.Query("profile"))
	if err == nil && h.settingsService.GetACPEnvVersion(provider) != version {
		err = fmt.Errorf("%w while reading %s usage; refresh again", accounts.ErrConflict, provider)
	}
	if err != nil {
		writeAIProviderAccountError(ctx, c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}

func (h *Handler) AIProviderAccountModels(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	provider := c.Param("aiProviderId")
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage,
			daemon.Request{Provider: provider, Query: "account-models"}, nil)
		return
	}
	release, acquired := h.aiProviderExecutions.acquireExecution(provider)
	if !acquired {
		httputil.Conflict(c, "AI Provider account is changing")
		return
	}
	defer release()
	version := h.settingsService.GetACPEnvVersion(provider)
	result, err := h.aiProviderAccounts.Models(ctx, provider)
	if err == nil && h.settingsService.GetACPEnvVersion(provider) != version {
		err = fmt.Errorf("%w while reading %s models; refresh again", accounts.ErrConflict, provider)
	}
	if err != nil {
		writeAIProviderAccountError(ctx, c, err)
		return
	}
	c.JSON(http.StatusOK, result)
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
