package handler

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/workdir"
	"github.com/fanlv/sophia/backend/services/agent"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

// GitBranch reports the current git branch for a directory so the composer's
// directory row can show it next to the path. Returns an empty branch string
// when the directory is not inside a git repository (or HEAD is detached).
func (h *Handler) GitBranch(ctx context.Context, c *app.RequestContext) {
	dir := strings.TrimSpace(string(c.Query("path")))
	if dir == "" {
		httputil.BadRequest(c, "path is required")
		return
	}
	environmentID, ok := h.fileEnvironment(c, fileExecutionTarget{}, environments.FileRead)
	if !ok {
		return
	}
	branch := ""
	if environmentID == model.LocalEnvironmentID {
		branch = agent.GitBranch(dir)
	} else if err := h.environments.Call(ctx, environmentID, daemon.Request{Operation: daemon.OpGit, Path: dir}, &branch); err != nil {
		writeRemoteFileError(c, err)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "branch": branch})
}

// AgentDefaultWorkdir returns the path the new-agent dialog should
// prefill into its directory picker.
func (h *Handler) AgentDefaultWorkdir(ctx context.Context, c *app.RequestContext) {
	c.JSON(http.StatusOK, map[string]any{
		"code":    0,
		"workdir": agent.DefaultWorkdir(),
	})
}

func (h *Handler) AgentResolveWorkdir(ctx context.Context, c *app.RequestContext) {
	principal, _ := CurrentPrincipal(c)
	agentID := strings.TrimSpace(c.Query("agentId"))
	id := strings.TrimSpace(c.Query("environmentId"))
	input := strings.TrimSpace(c.Query("workdir"))
	if agentID != "" {
		if !h.authService.HasPermission(principal, auth.PermissionJobExecute) {
			c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "job.execute is required"})
			return
		}
		entry, err := h.agents.Get(agentID)
		if err != nil {
			httputil.MapError(c, err, agentErrorMappings)
			return
		}
		if !h.requireEnvironment(c, entry.Directory.EnvironmentID, environments.View) {
			return
		}
		id = firstNonEmptyString(id, entry.Directory.EnvironmentID)
		input = entry.Directory.WorkdirTemplate
	} else if !h.authService.HasPermission(principal, auth.PermissionConfigWrite) {
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "config.write is required"})
		return
	}
	if !workdir.IsTemplate(input) {
		httputil.BadRequest(c, "a working directory with an environment variable is required")
		return
	}
	id = model.ExecutionEnvironmentID(id)
	if !h.requireEnvironment(c, id, environments.Execute) {
		return
	}
	dir, err := h.agents.ResolveDirectory(h.withEnvironmentPrincipal(ctx, c), id, input, true)
	if err != nil {
		writeRemoteFileError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"code": 0, "workdir": dir})
}

func (h *Handler) validateAgentDefaults(ctx context.Context, aiProviderID, modelID string) error {
	if aiProviderID == "" {
		if modelID != "" {
			return fmt.Errorf("defaultModel requires defaultAIProvider")
		}
		return nil
	}
	entry, found, err := h.aiProviderCatalog.Find(ctx, aiProviderID)
	if err != nil {
		return fmt.Errorf("resolve default AIProviderID %q failed: %w", aiProviderID, err)
	}
	if !found {
		return fmt.Errorf("default AIProviderID %q does not exist", aiProviderID)
	}
	switch entry.Source {
	case model.AIProviderCatalogSourceBuiltin:
		if entry.Builtin == nil || entry.Builtin.Deprecated {
			return fmt.Errorf("default AIProviderID %q is not active", aiProviderID)
		}
	case model.AIProviderCatalogSourceCustom:
		if entry.Custom == nil || entry.Custom.Lifecycle != model.AIProviderLifecycleActive {
			return fmt.Errorf("default AIProviderID %q is not active", aiProviderID)
		}
	default:
		return fmt.Errorf("default AIProviderID %q is not active", aiProviderID)
	}
	return nil
}
