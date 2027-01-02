package handler

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/fanlv/sophia/backend/services/config"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func migrateProxyRouting(settings config.SettingsService, proxy *aiproviderproxy.Service) error {
	current, err := settings.GetSettings()
	if err != nil {
		return err
	}
	if current == nil {
		return proxy.MigrateRouting(nil, true)
	}
	legacy := make(map[string]aiproviderproxy.LegacyProviderProxy, len(current.ACPEnvVars)+len(current.ACPProxyBindings))
	for provider, entries := range current.ACPEnvVars {
		legacy[provider] = aiproviderproxy.LegacyProviderProxy{Env: model.EnabledACPEnvVars(entries)}
	}
	for provider, bound := range current.ACPProxyBindings {
		id := probe.ACPAIProviderEnvKey(provider)
		item := legacy[id]
		item.Bound = bound
		legacy[id] = item
	}
	return proxy.MigrateRouting(legacy, true)
}

func (h *Handler) AIProviderProxyRouting(ctx context.Context, c *app.RequestContext) {
	environmentID := model.ExecutionEnvironmentID(c.Param("id"))
	provider := strings.TrimSpace(c.Query("provider"))
	remote := environmentID != model.LocalEnvironmentID
	if remote && !h.requireEnvironment(c, environmentID, environments.ProviderManage) {
		return
	}
	saving := string(c.Method()) == http.MethodPut
	var input model.ProxyRoutingRequest
	if saving {
		if err := c.BindJSON(&input); err != nil {
			httputil.BadRequest(c, "invalid proxy routing request: "+err.Error())
			return
		}
		if !input.Mode.Valid() {
			httputil.BadRequest(c, "proxy mode must be sophia or direct")
			return
		}
		if provider != "" && input.Purpose == model.ProxyModel {
			release, err := h.beginProviderChange(ctx, environmentID, provider, false)
			if err != nil {
				httputil.Conflict(c, err.Error())
				return
			}
			defer release()
		}
	}
	c.Header("Cache-Control", "no-store")
	if remote {
		req := daemon.Request{Operation: daemon.OpProviderProxy, Query: daemon.ProxyRoutingQuery, Provider: provider}
		if saving {
			req.Query = daemon.SaveProxyRoutingQuery
			req.Data, _ = json.Marshal(input)
		}
		var routes []model.ProxyRoute
		if err := h.environments.Call(ctx, environmentID, req, &routes); err != nil {
			if strings.Contains(err.Error(), "unknown managed proxy operation") {
				httputil.Conflict(c, "update this execution environment's Sophia daemon to use proxy or direct routing: "+err.Error())
				return
			}
			httputil.MapError(c, err, append(slices.Clone(environmentErrors),
				httputil.ErrorMapping{Err: daemon.ErrFileConflict, Status: http.StatusConflict}))
			return
		}
		if slices.ContainsFunc(routes, func(route model.ProxyRoute) bool { return !route.Mode.Valid() }) {
			httputil.Conflict(c, "update this execution environment's Sophia daemon to use proxy or direct routing")
			return
		}
		if saving && input.Purpose == model.ProxyModel {
			h.acpAIProviderService.DeleteByAIProviderIdentifiersInEnvironment(environmentID, probe.ACPAIProviderEnvLookupKeys(provider))
		}
		c.JSON(http.StatusOK, model.ProxyRoutingResponse{Routes: routes})
		return
	}
	if provider != "" {
		_, found, err := h.aiProviderCatalog.ResolveBinding(ctx, provider, "")
		if err != nil {
			httputil.InternalError(c, err.Error())
			return
		}
		if !found {
			httputil.NotFound(c, "AI provider does not exist")
			return
		}
	}
	if saving {
		changed, err := h.aiProviderProxy.SetRoute(provider, true, input)
		if err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}
		if changed {
			switch input.Purpose {
			case model.ProxyModel:
				h.acpAIProviderService.DeleteByAIProviderIdentifiers(probe.ACPAIProviderEnvLookupKeys(provider))
				h.acpProbeCache.InvalidateAIProvider(provider)
			case model.ProxyRelease:
				h.aiProviderVersions.Invalidate()
			case model.ProxyLark:
				if h.larkManager != nil {
					h.larkManager.Reconnect()
				}
			}
		}
	}
	c.JSON(http.StatusOK, model.ProxyRoutingResponse{Routes: h.aiProviderProxy.Routing(provider, true)})
}

func (h *Handler) AIProviderProxyStatus(_ context.Context, c *app.RequestContext) {
	status := h.aiProviderProxy.Status()
	data, err := json.Marshal(status)
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	etag := fmt.Sprintf(`W/"%x"`, sha256.Sum256(data))
	c.Header("Cache-Control", "private, no-cache")
	c.Header("ETag", etag)
	if string(c.GetHeader("If-None-Match")) == etag {
		c.SetStatusCode(http.StatusNotModified)
		return
	}
	c.Data(http.StatusOK, "application/json", data)
}

func (h *Handler) StartAIProviderProxyOperation(_ context.Context, c *app.RequestContext) {
	var action aiproviderproxy.Action
	if err := c.BindJSON(&action); err != nil {
		// The request may include a subscription URL with a bearer token.
		httputil.BadRequest(c, "invalid proxy operation request body")
		return
	}
	if err := h.aiProviderProxy.Start(action); err != nil {
		if errors.Is(err, aiproviderproxy.ErrBusy) {
			httputil.Conflict(c, err.Error())
		} else {
			httputil.BadRequest(c, err.Error())
		}
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusAccepted, h.aiProviderProxy.Status())
}

func (h *Handler) DeleteAIProviderProxySubscription(_ context.Context, c *app.RequestContext) {
	if err := h.aiProviderProxy.Delete(c.Param("subscriptionId")); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, h.aiProviderProxy.Status())
}

func (h *Handler) GetAIProviderProxyBinding(ctx context.Context, c *app.RequestContext) {
	aiProviderID := probe.ACPAIProviderEnvKey(c.Param("aiProviderId"))
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderSettings(ctx, c, env, environments.ProviderManage, daemon.Request{Provider: aiProviderID, Query: "proxy-binding"}, nil)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, h.aiProviderProxy.ProviderBinding(aiProviderID))
}

func (h *Handler) SaveAIProviderProxyBinding(ctx context.Context, c *app.RequestContext) {
	aiProviderID := strings.TrimSpace(c.Param("aiProviderId"))
	var request model.AIProviderProxyBindingRequest
	if err := c.BindJSON(&request); err != nil || request.Bound == nil {
		httputil.BadRequest(c, "bound must be a boolean")
		return
	}
	if env := remoteProviderEnvironment(c); env != "" {
		h.saveRemoteProviderEnvironment(ctx, c, env, aiProviderID, "save-proxy-binding", request)
		return
	}
	if *request.Bound {
		summary := h.aiProviderProxy.Summary()
		if summary.Status != "ready" {
			message := "start the Sophia proxy before applying it to an AI Provider"
			if summary.Error != "" {
				message += ": " + summary.Error
			}
			httputil.Conflict(c, message)
			return
		}
	}
	releaseManagement, err := customAIProviderManagement.reserve("save-environment", aiProviderID, nil)
	if err != nil {
		httputil.Conflict(c, err.Error())
		return
	}
	defer releaseManagement()
	release, ok := h.acquireAIProviderSettingWrite(c, aiProviderID)
	if !ok {
		return
	}
	defer release()
	_, found, err := h.aiProviderCatalog.ResolveBinding(ctx, aiProviderID, "")
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	if !found {
		httputil.NotFound(c, "AI provider does not exist")
		return
	}
	changed, err := h.aiProviderProxy.SetProviderProxy(aiProviderID, *request.Bound)
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if changed {
		h.aiProviderVersions.Invalidate()
	}
	h.writeAIProviderEnvSaveResult(ctx, c, aiProviderID, h.settingsService.GetACPEnvVersion(aiProviderID), changed)
}
