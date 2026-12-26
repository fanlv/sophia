package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/accounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/loginsync"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) SyncAIProviderLogin(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	provider := c.Param("aiProviderId")
	entry, ok := catalog.FindAccountEntry(provider)
	if !ok || !entry.LoginSync {
		httputil.BadRequest(c, fmt.Sprintf("AI Provider %q does not support login sync", provider))
		return
	}
	var input struct {
		SourceEnvironmentID string `json:"sourceEnvironmentId"`
	}
	if len(c.Request.Body()) > 4096 || c.BindJSON(&input) != nil {
		httputil.BadRequest(c, "invalid login sync request")
		return
	}
	source, target := input.SourceEnvironmentID, model.ExecutionEnvironmentID(c.Param("id"))
	if source == "" || source == target {
		httputil.BadRequest(c, "choose a different source execution environment")
		return
	}
	if !h.requireEnvironment(c, source, environments.ProviderManage) || !h.requireEnvironment(c, target, environments.ProviderManage) {
		return
	}
	if err := h.environments.Ready(target); err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	sourceDetails, err := h.environments.Details(source)
	if err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}

	ctx, cancel := context.WithTimeout(ctx, 85*time.Second)
	defer cancel()
	service := loginsync.Service{Accounts: h.aiProviderAccounts, Codex: h.codexAccounts}
	var transfer daemon.ProviderLoginTransfer
	if source == model.LocalEnvironmentID {
		transfer.Login, err = service.Export(ctx, provider)
		if err != nil {
			writeLoginSyncError(ctx, c, err)
			return
		}
	} else if !h.callRemoteProviderSettings(ctx, c, source, environments.ProviderManage,
		daemon.Request{Provider: provider, Query: "login-sync-export"}, nil, &transfer) {
		return
	}
	transfer.SourceName = sourceDetails.Name

	if provider == "opencode" {
		release, err := h.beginProviderChange(ctx, target, provider, false)
		if err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
		defer release()
		defer h.acpAIProviderService.DeleteByAIProviderIdentifiersInEnvironment(target, probe.ACPAIProviderEnvLookupKeys(provider))
	}
	if target == model.LocalEnvironmentID {
		err = service.Import(ctx, provider, transfer.Login, transfer.SourceName)
		if provider == "opencode" {
			err = errors.Join(err, h.invalidateAIProviderAccount(ctx, provider))
		}
		if err != nil {
			writeLoginSyncError(ctx, c, err)
			return
		}
	} else {
		var result map[string]int
		if !h.callRemoteProviderSettings(ctx, c, target, environments.ProviderManage,
			daemon.Request{Provider: provider, Query: "login-sync-import"}, transfer, &result) {
			return
		}
	}
	c.JSON(http.StatusOK, map[string]int{"code": 0})
}

func writeLoginSyncError(ctx context.Context, c *app.RequestContext, err error) {
	switch {
	case errors.Is(err, codexaccounts.ErrConflict):
		httputil.Conflict(c, err.Error())
	case errors.Is(err, accounts.ErrInvalid), errors.Is(err, codexaccounts.ErrLoginSyncUnavailable):
		httputil.BadRequest(c, err.Error())
	default:
		httputil.InternalErrorLog(ctx, c, "sync AI Provider login", err)
	}
}
