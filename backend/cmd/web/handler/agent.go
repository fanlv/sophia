package handler

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/agent"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

var agentErrorMappings = []httputil.ErrorMapping{
	{Err: agent.ErrNotFound, Status: http.StatusNotFound},
	{Err: agent.ErrConflict, Status: http.StatusConflict},
	{Err: agent.ErrInvalid, Status: http.StatusBadRequest},
	{Err: os.ErrNotExist, Status: http.StatusNotFound},
}

func (h *Handler) AgentList(_ context.Context, c *app.RequestContext) {
	principal, _ := CurrentPrincipal(c)
	if !h.authService.HasPermission(principal, auth.PermissionConfigRead) &&
		!h.authService.HasPermission(principal, auth.PermissionAgentRead) &&
		!h.authService.HasPermission(principal, auth.PermissionJobExecute) &&
		!h.authService.HasPermission(principal, auth.PermissionWorkflowRead) {
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "Agent list requires Agent, configuration, task execution, or workflow access"})
		return
	}
	h.writeAgentList(c)
}

func (h *Handler) writeAgentList(c *app.RequestContext) {
	entries, warnings := h.agents.List()
	principal, _ := CurrentPrincipal(c)
	if !h.authService.HasPermission(principal, auth.PermissionConfigRead) {
		warnings = nil
	}
	infos := make([]model.AgentSummary, 0, len(entries))
	for _, entry := range entries {
		if h.checkEnvironment(h.withEnvironmentPrincipal(context.Background(), c), entry.Directory.EnvironmentID, environments.View) != nil {
			continue
		}
		infos = append(infos, entry.Summary())
	}
	c.JSON(http.StatusOK, model.ListAgentsResponse{Agents: infos, Warnings: warnings})
}

func (h *Handler) AgentGet(_ context.Context, c *app.RequestContext) {
	entry, err := h.agents.Get(c.Param("id"))
	if err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	h.writeAgentSettings(c, entry)
}

func (h *Handler) writeAgentSettings(c *app.RequestContext, entry agent.Entry) {
	if !h.requireEnvironment(c, entry.Directory.EnvironmentID, environments.View) {
		return
	}
	instructions, err := h.agents.Instructions(entry.Config.ID, entry.Config.InstructionsAsset)
	if err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	c.JSON(http.StatusOK, model.AgentSettingsResponse{
		AgentSummary: entry.Summary(),
		Instructions: instructions,
	})
}

func (h *Handler) AgentCreate(ctx context.Context, c *app.RequestContext) {
	var req model.AgentSettingsRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	h.saveAgent(ctx, c, "", req)
}

func (h *Handler) AgentUpdate(ctx context.Context, c *app.RequestContext) {
	var req model.AgentSettingsRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if req.ExpectedVersion == 0 {
		httputil.BadRequest(c, "expectedVersion is required")
		return
	}
	h.saveAgent(ctx, c, c.Param("id"), req)
}

func (h *Handler) saveAgent(ctx context.Context, c *app.RequestContext, id string, req model.AgentSettingsRequest) {
	var current agent.Entry
	if id != "" {
		var err error
		current, err = h.agents.Get(id)
		if err != nil {
			httputil.MapError(c, err, agentErrorMappings)
			return
		}
	}
	provider := current.Config.DefaultAIProvider
	modelID := current.Config.DefaultModel
	environmentID := model.ExecutionEnvironmentID(current.Directory.EnvironmentID)
	if req.EnvironmentID != nil {
		environmentID = model.ExecutionEnvironmentID(strings.TrimSpace(*req.EnvironmentID))
	}
	if !h.requireEnvironment(c, environmentID, environments.Execute) {
		return
	}
	if req.DefaultAIProvider != nil && strings.TrimSpace(*req.DefaultAIProvider) != provider {
		provider = strings.TrimSpace(*req.DefaultAIProvider)
		modelID = ""
	}
	if req.DefaultModel != nil {
		modelID = strings.TrimSpace(*req.DefaultModel)
	}
	if provider != current.Config.DefaultAIProvider || modelID != current.Config.DefaultModel || environmentID != model.ExecutionEnvironmentID(current.Directory.EnvironmentID) {
		release, acquired := h.acquireAIProviderSettingWrite(c, provider)
		if !acquired {
			return
		}
		defer release()
		if err := h.validateAgentDefaultsForEnvironment(ctx, environmentID, provider, modelID); err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}
	}

	var next agent.Entry
	var err error
	if id == "" {
		next, err = h.agents.Create(req)
	} else {
		next, err = h.agents.Update(id, req)
	}
	if err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	h.writeAgentSettings(c, next)
}

func (h *Handler) AgentDelete(_ context.Context, c *app.RequestContext) {
	if err := h.agents.Delete(c.Param("id")); err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "status": "ok"})
}

func (h *Handler) AgentSetMain(_ context.Context, c *app.RequestContext) {
	if err := h.agents.SetMain(c.Param("id")); err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	h.writeAgentList(c)
}

func (h *Handler) AgentFavorite(_ context.Context, c *app.RequestContext) {
	var req model.UpdateAgentFavoriteRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if _, err := h.agents.SetFavorite(c.Param("id"), req.Favorite); err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	h.writeAgentList(c)
}

func (h *Handler) AgentReorder(_ context.Context, c *app.RequestContext) {
	var req struct {
		AgentIDs []string `json:"agentIds"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if err := h.agents.Reorder(req.AgentIDs); err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	h.writeAgentList(c)
}

func (h *Handler) AgentRegenerateColors(_ context.Context, c *app.RequestContext) {
	if err := h.agents.RegenerateColors(); err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	h.writeAgentList(c)
}

const defaultLogo = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
<rect width="32" height="32" rx="8" fill="#d4e9de"/>
<g transform="translate(4 4)" fill="none" stroke="#155c41" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
<rect x="4" y="8" width="16" height="12" rx="3"/>
<path d="M12 4v4M9.5 13h.01M14.5 13h.01M10 16h4"/>
<circle cx="12" cy="3" r="1"/>
</g>
</svg>`

const versionedAgentImageCacheControl = "private, max-age=31536000, immutable"

// MainAgentLogo serves the instance's branding before sign-in. The service
// resolves the current selection and its current avatar from local settings.
func (h *Handler) MainAgentLogo(ctx context.Context, c *app.RequestContext) {
	data, contentType, err := h.agents.MainAvatar()
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		logger.Warnf(ctx, "read main Agent logo: %v", err)
	}
	hasAvatar := err == nil && len(data) > 0
	if !hasAvatar {
		data, contentType = []byte(defaultLogo), "image/svg+xml"
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	version := string(c.Query("v"))
	cacheControl := "no-store"
	switch {
	case err != nil:
	case hasAvatar && version == digest:
		cacheControl = versionedAgentImageCacheControl
	case version == "" || (!hasAvatar && version == "default"):
		cacheControl = "private, max-age=60"
	}
	writeAgentImage(c, data, contentType, digest, cacheControl)
}

func (h *Handler) AgentAvatar(_ context.Context, c *app.RequestContext) {
	principal, _ := CurrentPrincipal(c)
	if !h.authService.HasPermission(principal, auth.PermissionJobRead) &&
		!h.authService.HasPermission(principal, auth.PermissionAgentRead) &&
		!h.authService.HasPermission(principal, auth.PermissionConfigRead) &&
		!h.authService.HasPermission(principal, auth.PermissionWorkflowRead) {
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "Agent avatar requires access to tasks, configuration, or workflows"})
		return
	}
	asset := string(c.Query("asset"))
	data, contentType, err := h.agents.Avatar(c.Param("id"), asset)
	if err != nil {
		httputil.MapError(c, err, agentErrorMappings)
		return
	}
	// The asset digest in the URL changes whenever the image bytes change.
	c.Response.Header.Add("Vary", "Cookie")
	writeAgentImage(c, data, contentType, asset, versionedAgentImageCacheControl)
}

func writeAgentImage(c *app.RequestContext, data []byte, contentType, digest, cacheControl string) {
	etag := `"` + digest + `"`
	c.Header("Cache-Control", cacheControl)
	c.Header("ETag", etag)
	c.Header("X-Content-Type-Options", "nosniff")
	for candidate := range strings.SplitSeq(string(c.GetHeader("If-None-Match")), ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || strings.TrimPrefix(candidate, "W/") == etag {
			c.SetStatusCode(http.StatusNotModified)
			return
		}
	}
	c.Data(http.StatusOK, contentType, data)
}
