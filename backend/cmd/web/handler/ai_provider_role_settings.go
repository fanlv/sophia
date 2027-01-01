package handler

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) GetAgentRoles(_ context.Context, c *app.RequestContext) {
	settings, err := h.settingsService.GetSettings()
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, agentRoleSettingsResponse(settings))
}

func (h *Handler) SaveAgentRoles(ctx context.Context, c *app.RequestContext) {
	var req struct {
		AgentIDs model.AgentRoles `json:"agentIds"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	for role, agentID := range req.AgentIDs {
		switch role {
		case model.AgentRoleTitleGeneration, model.AgentRoleGroupReply, model.AgentRoleIMSession:
		default:
			httputil.BadRequest(c, fmt.Sprintf("unknown Agent role %q", role))
			return
		}
		agentID = strings.TrimSpace(agentID)
		req.AgentIDs[role] = agentID
		if agentID == "" {
			continue
		}
		entry, err := h.agents.Get(agentID)
		if err != nil {
			httputil.MapError(c, err, agentErrorMappings)
			return
		}
		if !h.requireEnvironment(c, entry.Directory.EnvironmentID, environments.Execute) {
			return
		}
		if entry.Config.DefaultAIProvider == "" {
			httputil.BadRequest(c, fmt.Sprintf("set a default AI Provider for Agent %q", entry.Config.Name))
			return
		}
		if _, err := h.resolveRoleAIProvider(ctx, entry.Config.DefaultAIProvider, role != model.AgentRoleIMSession); err != nil {
			httputil.BadRequest(c, fmt.Sprintf("Agent %q cannot be assigned to %s: %v", entry.Config.Name, role, err))
			return
		}
	}
	settings, err := h.settingsService.SaveAgentRoles(req.AgentIDs)
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, agentRoleSettingsResponse(settings))
}

func agentRoleSettingsResponse(settings *model.Settings) model.AgentRoleSettingsResponse {
	response := model.AgentRoleSettingsResponse{AgentIDs: settings.AgentRoles}
	if response.AgentIDs == nil {
		response.AgentIDs = model.AgentRoles{}
	}
	if cfg := settings.TitleGenerationAIProvider; cfg != nil && cfg.AIProviderID != "" {
		response.LegacyRoles = append(response.LegacyRoles, model.AgentRoleTitleGeneration)
	}
	if cfg := settings.GroupReplyAIProvider; cfg != nil && cfg.AIProviderID != "" {
		response.LegacyRoles = append(response.LegacyRoles, model.AgentRoleGroupReply)
	}
	if cfg := settings.IMSessionAIProvider; cfg != nil && cfg.AIProviderID != "" {
		response.LegacyRoles = append(response.LegacyRoles, model.AgentRoleIMSession)
	}
	return response
}

func (h *Handler) SaveAIProviderEnvVars(ctx context.Context, c *app.RequestContext) {
	var req model.AIProviderEnvSaveRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	h.updateAIProviderEnvVars(ctx, c, "save-environment", req, func(id string) (int64, bool, error) {
		return h.settingsService.SaveACPEnvVars(id, req.Entries)
	})
}

func (h *Handler) PatchAIProviderEnvVar(ctx context.Context, c *app.RequestContext) {
	var req model.AIProviderEnvPatchRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	h.updateAIProviderEnvVars(ctx, c, "patch-environment", req, func(id string) (int64, bool, error) {
		return h.settingsService.PatchACPEnvVar(id, req)
	})
}

func (h *Handler) updateAIProviderEnvVars(ctx context.Context, c *app.RequestContext, query string, input any, save func(string) (int64, bool, error)) {
	aiProviderID := strings.TrimSpace(c.Param("aiProviderId"))
	if aiProviderID == "" {
		httputil.BadRequest(c, "aiProviderId is required")
		return
	}
	if env := remoteProviderEnvironment(c); env != "" {
		h.saveRemoteProviderEnvironment(ctx, c, env, aiProviderID, query, input)
		return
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
	version, changed, err := save(aiProviderID)
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	h.writeAIProviderEnvSaveResult(ctx, c, aiProviderID, version, changed)
}

func (h *Handler) writeAIProviderEnvSaveResult(ctx context.Context, c *app.RequestContext, aiProviderID string, version int64, changed bool) {
	if changed {
		h.acpAIProviderService.DeleteByAIProviderIdentifiers(probe.ACPAIProviderEnvLookupKeys(aiProviderID))
		response := map[string]any{"code": 0, "version": version, "changed": true}
		if err := h.acpProbeCache.InvalidateAIProviderAndPersist(ctx, aiProviderID); err != nil {
			response["warning"] = fmt.Sprintf(
				"environment was saved, but persisting the invalidated ACP validation cache failed: %v",
				err,
			)
		}
		if binding, found, resolveErr := h.aiProviderCatalog.ResolveBinding(ctx, aiProviderID, ""); resolveErr != nil {
			appendAIProviderSettingWarning(response, fmt.Sprintf(
				"environment was saved, but resolving the current AI Provider binding for asynchronous validation failed: %v",
				resolveErr,
			))
		} else if found {
			if !h.validateBindingAsyncWithExecution(ctx, binding, version) {
				appendAIProviderSettingWarning(response, fmt.Sprintf(
					"environment was saved, but AIProviderID %q entered deletion before asynchronous validation could start",
					aiProviderID,
				))
			}
		} else {
			appendAIProviderSettingWarning(response, fmt.Sprintf(
				"environment was saved, but AIProviderID %q has no current runtime binding to validate",
				aiProviderID,
			))
		}
		c.JSON(http.StatusOK, response)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "version": version, "changed": false})
}

func appendAIProviderSettingWarning(response map[string]any, warning string) {
	if warning == "" {
		return
	}
	if previous, ok := response["warning"].(string); ok && previous != "" {
		response["warning"] = previous + "\n" + warning
		return
	}
	response["warning"] = warning
}

func (h *Handler) acquireAIProviderSettingWrite(c *app.RequestContext, aiProviderID string) (func(), bool) {
	if aiProviderID == "" {
		return func() {}, true
	}
	release, ok := h.aiProviderExecutions.acquireManagement(aiProviderID)
	if !ok {
		httputil.Conflict(c, "AIProviderID "+aiProviderID+" is deleting or updating credentials/configuration; settings update was rejected")
		return nil, false
	}
	return release, true
}
