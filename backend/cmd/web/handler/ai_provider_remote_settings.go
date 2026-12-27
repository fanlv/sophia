package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func remoteProviderEnvironment(c *app.RequestContext) string {
	id := model.ExecutionEnvironmentID(c.Param("id"))
	if id == model.LocalEnvironmentID {
		return ""
	}
	return id
}

func (h *Handler) callRemoteProviderSettings(ctx context.Context, c *app.RequestContext, id, permission string, req daemon.Request, input, out any) bool {
	if !h.requireEnvironment(c, id, permission) {
		return false
	}
	req.Operation = daemon.OpProviderSettings
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			httputil.BadRequest(c, err.Error())
			return false
		}
		req.Data = data
	}
	timeout := 90 * time.Second
	switch req.Query {
	case "install", "upgrade", "uninstall":
		timeout = 15 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if err := h.environments.RunCommand(ctx, id, req, out); err != nil {
		message := err.Error()
		if strings.HasSuffix(message, `unsupported daemon operation "provider-settings"`) || strings.HasSuffix(message, fmt.Sprintf("unknown Provider settings operation %q", req.Query)) {
			httputil.Conflict(c, fmt.Sprintf("Update the Sophia daemon on execution environment %q to manage AI Provider settings. %v", id, err))
			return false
		}
		httputil.MapError(c, fmt.Errorf("AI Provider %s on execution environment %q: %w", req.Query, id, err), append(slices.Clone(environmentErrors),
			httputil.ErrorMapping{Err: daemon.ErrFileConflict, Status: http.StatusConflict},
			httputil.ErrorMapping{Err: daemon.ErrInvalidProviderRequest, Status: http.StatusBadRequest},
			httputil.ErrorMapping{Err: os.ErrNotExist, Status: http.StatusNotFound},
		))
		return false
	}
	c.Header("Cache-Control", "no-store")
	return true
}

func (h *Handler) GetExecutionEnvironmentAIProviderEnvVars(ctx context.Context, c *app.RequestContext) {
	id := remoteProviderEnvironment(c)
	if id == "" {
		httputil.BadRequest(c, "use the embedded host's AI Provider settings")
		return
	}
	h.remoteProviderSettings(ctx, c, id, environments.ProviderManage, daemon.Request{Query: "environment"}, nil)
}

func (h *Handler) saveRemoteProviderEnvironment(ctx context.Context, c *app.RequestContext, env, provider, query string, input any) {
	if !h.requireEnvironment(c, env, environments.ProviderManage) {
		return
	}
	key := providerExecutionKey(env, provider)
	release, err := customAIProviderManagement.reserve("save-environment", key, nil)
	if err != nil {
		httputil.Conflict(c, err.Error())
		return
	}
	defer release()
	releaseWrite, ok := h.acquireAIProviderSettingWrite(c, key)
	if !ok {
		return
	}
	defer releaseWrite()
	var result model.AIProviderEnvSaveResponse
	req := daemon.Request{Provider: provider, Query: query}
	if h.callRemoteProviderSettings(ctx, c, env, environments.ProviderManage, req, input, &result) {
		if result.Changed {
			h.acpAIProviderService.DeleteByAIProviderIdentifiersInEnvironment(env, probe.ACPAIProviderEnvLookupKeys(provider))
		}
		c.JSON(http.StatusOK, result)
	}
}

func (h *Handler) remoteProviderSettings(ctx context.Context, c *app.RequestContext, env, permission string, req daemon.Request, input any) {
	var response json.RawMessage
	if h.callRemoteProviderSettings(ctx, c, env, permission, req, input, &response) {
		c.Data(http.StatusOK, "application/json; charset=utf-8", response)
	}
}

func (h *Handler) acquireRemoteProviderSettingsWrite(ctx context.Context, c *app.RequestContext, env, provider string, force bool) (func(), bool) {
	if !h.requireEnvironment(c, env, environments.ProviderManage) {
		return nil, false
	}
	release, err := h.beginProviderChange(ctx, env, provider, force)
	if err != nil {
		httputil.Conflict(c, err.Error())
		return nil, false
	}
	return release, true
}

func (h *Handler) remoteProviderInstall(ctx context.Context, c *app.RequestContext, env, provider, action, component string, force bool) {
	release, ok := h.acquireRemoteProviderSettingsWrite(ctx, c, env, provider, force)
	if !ok {
		return
	}
	defer release()
	if action == "uninstall" && component != "cli" {
		blocking, err := h.blockingJobsForAIProviderInEnvironment(ctx, provider, env)
		if err != nil {
			httputil.InternalErrorLog(ctx, c, "remote AI Provider uninstall jobs", err)
			return
		}
		if len(blocking) > 0 {
			if !force {
				httputil.Conflict(c, fmt.Sprintf("AI Provider %q is in use by jobs on %q: %s", provider, env, strings.Join(blocking, ", ")))
				return
			}
			results, stopErrors := h.stopJobsForAIProviderRemoval(ctx, blocking, "AI Provider uninstall")
			if len(stopErrors) > 0 {
				httputil.Conflict(c, strings.Join(formatAIProviderDeleteStopResults(results), "\n"))
				return
			}
		}
	}
	h.remoteProviderSettings(ctx, c, env, environments.ProviderManage, daemon.Request{Provider: provider, Query: action},
		model.AIProviderUninstallRequest{Component: component, Force: force})
}

func (h *Handler) remoteUninstallPreview(ctx context.Context, c *app.RequestContext, env, provider, component string) {
	var response model.AIProviderUninstallPreview
	req := daemon.Request{Provider: provider, Query: "uninstall-preview", Path: component}
	if !h.callRemoteProviderSettings(ctx, c, env, environments.ProviderManage, req, nil, &response) {
		return
	}
	if len(response.Commands) > 0 && component != "cli" {
		blocking, err := h.blockingJobsForAIProviderInEnvironment(ctx, provider, env)
		if err != nil {
			httputil.InternalErrorLog(ctx, c, "remote AI Provider uninstall preview", err)
			return
		}
		response.BlockingJobIDs = append(response.BlockingJobIDs, blocking...)
	}
	c.JSON(http.StatusOK, response)
}
