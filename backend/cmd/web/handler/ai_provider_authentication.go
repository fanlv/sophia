package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/authentication"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) AIProviderAuthenticationInfo(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage,
			daemon.Request{Provider: c.Param("aiProviderId"), Query: "auth-info"}, nil)
		return
	}
	info, err := h.aiProviderAuthentication.Info(ctx, c.Param("aiProviderId"))
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, info)
}

func (h *Handler) StartAIProviderAuthentication(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	var request model.AIProviderAuthRequest
	if err := c.BindJSON(&request); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage,
			daemon.Request{Provider: c.Param("aiProviderId"), Query: "auth-start"}, request)
		return
	}
	attempt, err := h.aiProviderAuthentication.Start(ctx, c.Param("aiProviderId"), request)
	if err != nil {
		if errors.Is(err, authentication.ErrInProgress) {
			httputil.Conflict(c, err.Error())
		} else {
			httputil.BadRequest(c, err.Error())
		}
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "attempt": attempt})
}

func (h *Handler) AIProviderAuthenticationAttempt(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage,
			daemon.Request{Provider: c.Param("aiProviderId"), Query: "auth-status", Path: c.Param("attemptId")}, nil)
		return
	}
	attempt, err := h.aiProviderAuthentication.Read(c.Param("aiProviderId"), c.Param("attemptId"))
	if err != nil {
		httputil.NotFound(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "attempt": attempt})
}

func (h *Handler) CancelAIProviderAuthentication(ctx context.Context, c *app.RequestContext) {
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage,
			daemon.Request{Provider: c.Param("aiProviderId"), Query: "auth-cancel", Path: c.Param("attemptId")}, nil)
		return
	}
	if err := h.aiProviderAuthentication.Cancel(c.Param("aiProviderId"), c.Param("attemptId")); err != nil {
		httputil.NotFound(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0})
}
