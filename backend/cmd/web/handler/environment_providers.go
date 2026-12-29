package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) ExecutionEnvironmentProviderManage(ctx context.Context, c *app.RequestContext) {
	env, provider := c.Param("id"), c.Param("provider")
	if env == model.LocalEnvironmentID {
		httputil.BadRequest(c, "use the embedded host's AI Provider settings")
		return
	}
	if !h.requireEnvironment(c, env, environments.ProviderManage) {
		return
	}
	var change daemon.ProviderChange
	if len(c.Request.Body()) > 256<<10 {
		httputil.BadRequest(c, "AI Provider changes exceed 256 KiB")
		return
	}
	if err := c.BindJSON(&change); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if _, ok := catalog.FindBuiltinByID(provider); !ok {
		httputil.BadRequest(c, fmt.Sprintf("unknown AI Provider %q", provider))
		return
	}
	switch change.Action {
	case "codex-activate", "codex-restore", "account", "config", "install", "upgrade", "uninstall":
		if provider == "codex" && change.Action == "account" {
			httputil.BadRequest(c, "use Codex account management to change the active account")
			return
		}
		release, err := h.beginProviderChange(ctx, env, provider, change.Force || change.Codex.Force)
		if err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
		defer release()
	}
	body, err := json.Marshal(change)
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	var result daemon.ProviderManagement
	err = h.environments.RunCommand(ctx, env, daemon.Request{Operation: daemon.OpProviderManage, Provider: provider, Data: body}, &result)
	if err != nil {
		httputil.MapError(c, err, append(slices.Clone(environmentErrors),
			httputil.ErrorMapping{Err: daemon.ErrFileConflict, Status: http.StatusConflict},
		))
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, result)
}

func (h *Handler) beginProviderChange(ctx context.Context, id, provider string, force bool) (func(), error) {
	key := providerExecutionKey(id, provider)
	releaseGate, err := h.aiProviderExecutions.beginMaintenance(key, force)
	if err != nil {
		return nil, err
	}
	releaseRuntime, err := pkgacp.BeginRuntimeMaintenance(ctx, key, force)
	if err != nil {
		releaseGate()
		return nil, err
	}
	return func() { releaseRuntime(); releaseGate() }, nil
}

func (h *Handler) ExecutionEnvironmentProxy(ctx context.Context, c *app.RequestContext) {
	id := c.Param("id")
	if id == model.LocalEnvironmentID {
		httputil.BadRequest(c, "use the embedded host's proxy settings")
		return
	}
	if !h.requireEnvironment(c, id, environments.ProviderManage) {
		return
	}
	req := daemon.Request{Operation: daemon.OpProviderProxy, Query: "status"}
	switch string(c.Method()) {
	case http.MethodPost:
		if !json.Valid(c.Request.Body()) || len(c.Request.Body()) > 64<<10 {
			httputil.BadRequest(c, "invalid proxy operation request body")
			return
		}
		req.Query, req.Data = "start", c.Request.Body()
	case http.MethodDelete:
		req.Query, req.Path = "delete", c.Param("subscriptionId")
	}
	var status model.AIProviderProxyStatus
	if err := h.environments.Call(ctx, id, req, &status); err != nil {
		httputil.MapError(c, err, append(slices.Clone(environmentErrors),
			httputil.ErrorMapping{Err: daemon.ErrFileConflict, Status: http.StatusConflict}))
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, status)
}
