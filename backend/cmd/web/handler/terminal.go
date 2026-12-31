package handler

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/common/adaptor"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/fileserver"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/terminal"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

func (h *Handler) TerminalEnvironments(_ context.Context, c *app.RequestContext) {
	p := h.environmentPrincipal(c)
	result := slices.DeleteFunc(h.environments.List(p.id, p.admin, false), func(environment model.ExecutionEnvironment) bool {
		return !h.environments.Can(environment.ID, p.id, environments.Terminal, p.admin)
	})
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"environments": result})
}

func (h *Handler) TerminalPrepare(ctx context.Context, c *app.RequestContext) {
	var req model.TerminalPrepareRequest
	if err := c.BindAndValidate(&req); err != nil {
		httputil.BadRequest(c, fmt.Sprintf("invalid terminal request: %v", err))
		return
	}
	if !req.TerminalSize.Valid() {
		httputil.BadRequest(c, "terminal size must be between 2 and 512 columns and between 1 and 256 rows")
		return
	}
	if req.JobID != "" {
		if current, ok := h.jobService.Get(req.JobID); !ok || !jobViewScope(c).Allows(current) || current.Deleted {
			httputil.NotFound(c, "job not found")
			return
		}
	}
	location, err := h.terminalLocation(req)
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	environmentID := location.environmentID
	if req.EnvironmentID != "" && req.EnvironmentID != environmentID {
		httputil.Conflict(c, fmt.Sprintf("terminal target is bound to environment %q instead of %q; reopen the terminal", environmentID, req.EnvironmentID))
		return
	}
	if !h.requireEnvironment(c, environmentID, environments.Terminal) {
		return
	}
	dir, scope, err := h.terminalWorkdir(h.withEnvironmentPrincipal(ctx, c), location, req.Workdir != "" && req.AgentID != "")
	if err != nil {
		if environmentID == model.LocalEnvironmentID {
			httputil.BadRequest(c, err.Error())
		} else {
			writeRemoteFileError(c, err)
		}
		return
	}
	principal, _ := CurrentPrincipal(c)
	session := sha256.Sum256(c.Cookie(auth.CookieName))
	id, err := h.terminalService.PrepareForEnvironment(principal.User.ID, session, dir, environmentID, scope, req.TerminalSize)
	if err != nil {
		c.JSON(http.StatusTooManyRequests, httputil.ErrResponse{Code: -1, Msg: err.Error()})
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusCreated, model.TerminalPrepareResponse{ID: id, Workdir: dir, EnvironmentID: environmentID})
}

func (h *Handler) TerminalPrepareSSH(_ context.Context, c *app.RequestContext) {
	var req model.TerminalSSHRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, fmt.Sprintf("invalid SSH relay request: %v", err))
		return
	}
	id := strings.TrimSpace(req.EnvironmentID)
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		httputil.BadRequest(c, "SSH relay requires a paired remote execution environment ID")
		return
	}
	if !h.requireEnvironment(c, id, environments.Terminal) {
		return
	}
	if err := h.environments.ReadySSH(id); err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	principal, _ := CurrentPrincipal(c)
	session := sha256.Sum256(c.Cookie(auth.CookieName))
	ticket, err := h.terminalService.PrepareSSH(principal.User.ID, session, id)
	if err != nil {
		c.JSON(http.StatusTooManyRequests, httputil.ErrResponse{Code: -1, Msg: err.Error()})
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusCreated, model.TerminalPrepareResponse{ID: ticket, EnvironmentID: id})
}

type terminalLocation struct {
	environmentID string
	dir           string
	agentRoot     string
	agentTemplate string
}

func (h *Handler) terminalLocation(req model.TerminalPrepareRequest) (terminalLocation, error) {
	switch {
	case req.JobID != "" && req.AgentID == "" && req.Workdir == "":
		job, ok := h.jobService.Get(req.JobID)
		if !ok || job.Deleted {
			return terminalLocation{}, fmt.Errorf("job %q not found", req.JobID)
		}
		target := h.jobTarget(job, "")
		if target.workdir == "" {
			return terminalLocation{}, fmt.Errorf("Job %q has no recorded working directory", job.ID)
		}
		return terminalLocation{environmentID: target.environmentID, dir: target.workdir}, nil
	case req.JobID == "" && req.AgentID != "":
		agent, ok := h.agentService.Find(req.AgentID)
		if !ok {
			return terminalLocation{}, fmt.Errorf("agent %q not found", req.AgentID)
		}
		dir := firstNonEmptyString(req.Workdir, agent.Workdir)
		if dir == "" {
			return terminalLocation{}, fmt.Errorf("Agent %q has no working directory", req.AgentID)
		}
		return terminalLocation{environmentID: model.ExecutionEnvironmentID(agent.EnvironmentID), dir: dir, agentRoot: agent.Workdir, agentTemplate: agent.WorkdirTemplate}, nil
	case req.JobID == "" && req.AgentID == "" && req.EnvironmentID != "":
		return terminalLocation{environmentID: req.EnvironmentID, dir: req.Workdir}, nil
	default:
		return terminalLocation{}, fmt.Errorf("specify a jobId, an agentId with an optional workdir, or an environmentId")
	}
}

func (h *Handler) terminalWorkdir(ctx context.Context, location terminalLocation, customDirectory bool) (string, string, error) {
	id, dir, agentRoot := location.environmentID, location.dir, location.agentRoot
	if location.agentTemplate != "" {
		var err error
		agentRoot, err = h.agents.ResolveDirectory(ctx, id, location.agentTemplate, true)
		if err != nil {
			return "", "", err
		}
		if !customDirectory {
			dir = agentRoot
		}
	}
	if dir == "" {
		var err error
		dir, err = h.defaultTerminalWorkdir(id)
		if err != nil {
			return "", "", err
		}
	}
	local := id == model.LocalEnvironmentID
	if (local && !filepath.IsAbs(dir)) || (!local && !path.IsAbs(dir)) {
		return "", "", fmt.Errorf("terminal working directory must be absolute: %q", dir)
	}
	if err := h.validateExecutionDirectory(ctx, id, dir); err != nil {
		return "", "", err
	}
	if !local {
		return dir, firstNonEmptyString(agentRoot, dir), nil
	}
	if customDirectory {
		if !filepath.IsAbs(agentRoot) {
			return "", "", fmt.Errorf("agent working directory must be absolute: %q", agentRoot)
		}
		if err := ensureWorkdirWithinAgent(dir, agentRoot); err != nil {
			return "", "", err
		}
	}
	resolved, err := resolveForContainment(dir)
	return resolved, "", err
}

func (h *Handler) defaultTerminalWorkdir(id string) (string, error) {
	if id == model.LocalEnvironmentID {
		return fileserver.UserHomeDir()
	}
	if err := h.environments.Ready(id); err != nil {
		return "", err
	}
	environment, err := h.environments.Details(id)
	if err != nil {
		return "", err
	}
	if len(environment.Roots) == 0 {
		return "", fmt.Errorf("%w: no roots configured for environment %q", daemon.ErrPathPermission, environment.Name)
	}
	return environment.Roots[0], nil
}

func (h *Handler) TerminalConnect(ctx context.Context, c *app.RequestContext) {
	// The Hertz HTTP adaptor hijacks a connection. An HTTP/2 connection can
	// carry other requests and must never be hijacked for this endpoint.
	if isHTTP2(c) {
		c.JSON(http.StatusUpgradeRequired, httputil.ErrResponse{Code: -1, Msg: "terminal WebSocket requires an HTTP/1.1 upgrade"})
		return
	}
	id := c.Param("terminalId")
	cookie := string(c.Cookie(auth.CookieName))
	session := sha256.Sum256([]byte(cookie))
	authorize := func(environmentID string) error {
		principal, err := h.authService.Authenticate(cookie)
		if err != nil {
			return err
		}
		if principal.User.MustChangePassword || !h.authService.HasPermission(principal, auth.PermissionTerminalOpen) {
			return fmt.Errorf("permission denied: %s is required", auth.PermissionTerminalOpen)
		}
		if environmentID != model.LocalEnvironmentID && !h.environments.Can(environmentID, principal.User.ID, environments.Terminal,
			h.authService.HasPermission(principal, auth.PermissionSystemManage)) {
			return fmt.Errorf("%w: terminal on %q", errEnvironmentForbidden, environmentID)
		}
		return nil
	}
	openRemote := func(ctx context.Context, target terminal.RemoteTarget) (*websocket.Conn, func(), error) {
		request := daemon.Request{Operation: daemon.OpSSH}
		if !target.SSH {
			payload, _ := json.Marshal(target.Size)
			request = daemon.Request{Operation: daemon.OpTerminal, Path: target.Workdir, Scope: target.Scope, Data: payload}
		}
		stream, err := h.environments.Open(ctx, target.EnvironmentID, request, nil)
		if err != nil {
			return nil, nil, err
		}
		return stream.Conn, func() { _ = stream.Close() }, nil
	}
	adaptor.HertzHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The upgrader checks the browser's Origin against Host. The ticket
		// was issued by a CSRF-protected POST and belongs to this login.
		upgrader := websocket.Upgrader{}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			logger.Debugf(ctx, "[terminal] upgrade failed: %v", err)
			return
		}
		h.terminalService.Serve(h.rootCtx, conn, id, session, authorize, openRemote)
	}))(ctx, c)
}
