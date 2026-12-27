package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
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
	allCodexAccounts := provider == "codex"
	exportQuery, importQuery := "login-sync-export", "login-sync-import"
	if allCodexAccounts {
		exportQuery, importQuery = daemon.CodexLoginSyncExport, daemon.CodexLoginSyncImport
	}
	var transfer loginsync.Transfer
	if source == model.LocalEnvironmentID {
		service := loginsync.Service{Accounts: h.aiProviderAccounts, Codex: h.codexAccounts}
		transfer, err = service.Export(ctx, provider, allCodexAccounts)
		if err != nil {
			writeLoginSyncError(ctx, c, err)
			return
		}
	} else if !h.callRemoteProviderSettings(ctx, c, source, environments.ProviderManage,
		daemon.Request{Provider: provider, Query: exportQuery}, nil, &transfer) {
		return
	}
	transfer.SourceName = sourceDetails.Name
	h.applyProviderLogin(ctx, c, target, provider, importQuery, transfer)
}

func (h *Handler) ImportAIProviderLogin(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	provider := c.Param("aiProviderId")
	entry, ok := catalog.FindAccountEntry(provider)
	if !ok || entry.LoginImportFile == "" {
		httputil.BadRequest(c, fmt.Sprintf("AI Provider %q does not support login file import", provider))
		return
	}
	target := model.ExecutionEnvironmentID(c.Param("id"))
	if !h.requireEnvironment(c, target, environments.ProviderManage) {
		return
	}
	if err := h.environments.Ready(target); err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	const limit = model.MaxAIProviderLoginSyncSize
	tooLarge := func() {
		c.JSON(http.StatusRequestEntityTooLarge, httputil.ErrResponse{Code: -1, Msg: fmt.Sprintf("login file exceeds %d KiB", limit>>10)})
	}
	if c.Request.Header.ContentLength() > limit {
		tooLarge()
		return
	}
	var data []byte
	if c.Request.IsBodyStream() {
		var err error
		data, err = io.ReadAll(io.LimitReader(c.Request.BodyStream(), limit+1))
		if err != nil {
			httputil.BadRequest(c, fmt.Sprintf("read login file: %v", err))
			return
		}
	} else {
		data = c.Request.Body()
	}
	if len(data) > limit {
		tooLarge()
		return
	}
	if len(data) == 0 {
		httputil.BadRequest(c, "login file is empty")
		return
	}
	h.applyProviderLogin(ctx, c, target, provider, "login-file-import", loginsync.Transfer{Login: string(data)})
}

func (h *Handler) applyProviderLogin(ctx context.Context, c *app.RequestContext, target, provider, operation string, transfer loginsync.Transfer) {
	changesCurrent := loginsync.ChangesCurrentLogin(provider)
	if changesCurrent {
		release, err := h.beginProviderChange(ctx, target, provider, false)
		if err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
		defer release()
	}
	if target == model.LocalEnvironmentID {
		service := loginsync.Service{Accounts: h.aiProviderAccounts, Codex: h.codexAccounts}
		if err := service.Import(ctx, provider, transfer); err != nil {
			writeLoginSyncError(ctx, c, err)
			return
		}
		if changesCurrent {
			h.acpAIProviderService.DeleteByAIProviderIdentifiersInEnvironment(target, probe.ACPAIProviderEnvLookupKeys(provider))
			if err := h.invalidateAIProviderAccount(ctx, provider); err != nil {
				httputil.InternalErrorLog(ctx, c, "AI Provider login imported; refresh ACP validation", err)
				return
			}
		}
	} else {
		var result map[string]int
		if !h.callRemoteProviderSettings(ctx, c, target, environments.ProviderManage,
			daemon.Request{Provider: provider, Query: operation}, transfer, &result) {
			return
		}
		if changesCurrent {
			h.acpAIProviderService.DeleteByAIProviderIdentifiersInEnvironment(target, probe.ACPAIProviderEnvLookupKeys(provider))
		}
	}
	c.JSON(http.StatusOK, map[string]int{"code": 0})
}

func writeLoginSyncError(ctx context.Context, c *app.RequestContext, err error) {
	switch {
	case errors.Is(err, codexaccounts.ErrConflict), errors.Is(err, accounts.ErrConflict):
		httputil.Conflict(c, err.Error())
	case errors.Is(err, accounts.ErrInvalid), errors.Is(err, codexaccounts.ErrLoginSyncUnavailable):
		httputil.BadRequest(c, err.Error())
	default:
		httputil.InternalErrorLog(ctx, c, "transfer AI Provider login", err)
	}
}
