package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/skills"
	"github.com/fanlv/sophia/backend/types/model"
)

// resolveSkillScope maps the request's scope selection onto a skills service
// scope. Project scope is resolved through the agent record rather than the
// backend's own working directory: ACP AI Providers run with the agent workdir as
// their cwd, so that directory is the only one whose project skills an AI Provider can
// actually load.
func (h *Handler) resolveSkillScope(ctx context.Context, global bool, environmentID, agentID, jobID string) (skills.Scope, error) {
	if global {
		return skills.Scope{Global: true}, nil
	}
	if jobID != "" && h.jobService != nil {
		j, ok := h.jobService.Get(jobID)
		if !ok || j.Deleted {
			return skills.Scope{}, fmt.Errorf("job %q not found", jobID)
		}
		return skills.Scope{Dir: j.Workdir}, nil
	}
	agentID = strings.TrimSpace(agentID)
	if agentID == "" {
		return skills.Scope{}, fmt.Errorf("agentId is required for project-scope skill operations")
	}
	ws, ok := h.agentService.Find(agentID)
	if !ok || ws == nil {
		return skills.Scope{}, fmt.Errorf("agent not found: %s", agentID)
	}
	dir := ws.Workdir
	if ws.WorkdirTemplate != "" {
		if model.ExecutionEnvironmentID(ws.EnvironmentID) != environmentID {
			return skills.Scope{}, fmt.Errorf("Agent %q changed its execution environment; reopen the project skills", agentID)
		}
		var err error
		dir, err = h.agents.ResolveDirectory(ctx, environmentID, ws.WorkdirTemplate, true)
		if err != nil {
			return skills.Scope{}, err
		}
	}
	if strings.TrimSpace(dir) == "" {
		return skills.Scope{}, fmt.Errorf("agent %s has no workdir configured", agentID)
	}
	return skills.Scope{Dir: dir}, nil
}

// SkillList returns installed skills for one scope from cache.
func (h *Handler) SkillList(ctx context.Context, c *app.RequestContext) {
	global, agentID, jobID := c.Query("global") == "true", c.Query("agentId"), c.Query("jobId")
	id, scope, ok := h.authorizeSkillScope(ctx, c, global, fileExecutionTarget{AgentID: agentID, JobID: jobID}, environments.FileRead)
	if !ok {
		return
	}
	if id != model.LocalEnvironmentID {
		data, _ := json.Marshal(daemon.SkillsRequest{Action: "list", Global: scope.Global})
		var result model.SkillListResponse
		if err := h.environments.Call(ctx, id, daemon.Request{Operation: daemon.OpSkills, Path: scope.Dir, Data: data}, &result); err != nil {
			httputil.MapError(c, err, environmentErrors)
			return
		}
		c.JSON(http.StatusOK, result)
		return
	}
	items, ready, errText := h.skillsService.List(scope)
	c.JSON(http.StatusOK, model.SkillListResponse{Code: 0, Skills: items, Ready: ready, Error: errText})
}

func (h *Handler) authorizeSkillScope(ctx context.Context, c *app.RequestContext, global bool, target fileExecutionTarget, permission string) (string, skills.Scope, bool) {
	if firstNonEmptyString(target.JobID, c.Query("jobId")) != "" {
		p, _ := CurrentPrincipal(c)
		if !h.authService.HasPermission(p, auth.PermissionJobRead) {
			c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "job.read is required"})
			return "", skills.Scope{}, false
		}
	}
	id, ok := h.fileEnvironment(c, target, permission)
	if !ok {
		return "", skills.Scope{}, false
	}
	scope, err := h.resolveSkillScope(h.withEnvironmentPrincipal(ctx, c), global, id, target.AgentID, target.JobID)
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return "", skills.Scope{}, false
	}
	return id, scope, true
}

func (h *Handler) mutateRemoteSkills(ctx context.Context, c *app.RequestContext, id string, scope skills.Scope, request daemon.SkillsRequest) {
	data, err := json.Marshal(request)
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	var result model.SkillCommandResponse
	if err := h.environments.RunCommand(ctx, id, daemon.Request{Operation: daemon.OpSkills, Path: scope.Dir, Data: data}, &result); err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	if result.Code != 0 {
		c.JSON(http.StatusInternalServerError, result)
		return
	}
	c.JSON(http.StatusOK, result)
}

// SkillInstallProjectTools installs the sophia-cli binary and every skill
// shipped by the current Sophia checkout through the skills service.
func (h *Handler) SkillInstallProjectTools(ctx context.Context, c *app.RequestContext) {
	result, err := h.skillsService.InstallProjectTools(ctx)
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "skills.install-project-tools", err)
		return
	}
	c.JSON(http.StatusOK, model.ProjectToolsInstallResponse{Code: 0, Result: result})
}

// SkillAdd installs a skill package.
func (h *Handler) SkillAdd(ctx context.Context, c *app.RequestContext) {
	var req model.SkillAddRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	id, scope, ok := h.authorizeSkillScope(ctx, c, req.Global, fileExecutionTarget{
		EnvironmentID: req.EnvironmentID, AgentID: req.AgentID, JobID: req.JobID,
	}, environments.FileWrite)
	if !ok {
		return
	}
	if id != model.LocalEnvironmentID {
		h.mutateRemoteSkills(ctx, c, id, scope, daemon.SkillsRequest{Action: "add", Global: scope.Global, Add: req})
		return
	}

	output, err := h.skillsService.Add(ctx, req, scope)
	if err != nil {
		h.respondSkillCommandError(ctx, c, "skills.add", output, err)
		return
	}
	c.JSON(http.StatusOK, model.SkillCommandResponse{Code: 0, Output: output})
}

// SkillRemove uninstalls a skill.
func (h *Handler) SkillRemove(ctx context.Context, c *app.RequestContext) {
	var req model.SkillRemoveRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	id, scope, ok := h.authorizeSkillScope(ctx, c, req.Global, fileExecutionTarget{
		EnvironmentID: req.EnvironmentID, AgentID: req.AgentID, JobID: req.JobID,
	}, environments.FileWrite)
	if !ok {
		return
	}
	if id != model.LocalEnvironmentID {
		h.mutateRemoteSkills(ctx, c, id, scope, daemon.SkillsRequest{Action: "remove", Global: scope.Global, Name: req.Name})
		return
	}

	output, err := h.skillsService.Remove(ctx, req.Name, scope)
	if err != nil {
		h.respondSkillCommandError(ctx, c, "skills.remove", output, err)
		return
	}
	c.JSON(http.StatusOK, model.SkillCommandResponse{Code: 0, Output: output})
}

// SkillUpdate upgrades every installed skill in one scope to its latest version.
//
// There is deliberately no "check for updates" endpoint: the skills CLI's
// `check` verb is an alias of `update`, so a check-shaped endpoint would write
// while pretending to only read.
func (h *Handler) SkillUpdate(ctx context.Context, c *app.RequestContext) {
	var req model.SkillUpdateRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	id, scope, ok := h.authorizeSkillScope(ctx, c, req.Global, fileExecutionTarget{
		EnvironmentID: req.EnvironmentID, AgentID: req.AgentID, JobID: req.JobID,
	}, environments.FileWrite)
	if !ok {
		return
	}
	if id != model.LocalEnvironmentID {
		h.mutateRemoteSkills(ctx, c, id, scope, daemon.SkillsRequest{Action: "update", Global: scope.Global})
		return
	}

	output, err := h.skillsService.Update(ctx, scope)
	if err != nil {
		h.respondSkillCommandError(ctx, c, "skills.update", output, err)
		return
	}
	c.JSON(http.StatusOK, model.SkillCommandResponse{Code: 0, Output: output})
}

// SkillFind searches the public skills registry.
func (h *Handler) SkillFind(ctx context.Context, c *app.RequestContext) {
	results, err := h.skillsService.Find(ctx, string(c.Query("query")))
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "skills.find", err)
		return
	}
	c.JSON(http.StatusOK, model.SkillFindResponse{Code: 0, Results: results})
}

// respondSkillCommandError reports the full CLI failure text: the message the
// UI shows and the raw command output are both preserved.
func (h *Handler) respondSkillCommandError(ctx context.Context, c *app.RequestContext, op, output string, err error) {
	logger.Errorf(ctx, "[%s] %v", op, err)
	c.JSON(http.StatusInternalServerError, model.SkillCommandResponse{Code: -1, Msg: err.Error(), Output: output})
}
