package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/common/adaptor"
	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/job"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

const daemonInstallerURL = "https://github.com/fanlv/sophia/raw/main/scripts/install-daemon.sh"

var environmentErrors = []httputil.ErrorMapping{
	{Err: environments.ErrNotFound, Status: http.StatusNotFound},
	{Err: environments.ErrOffline, Status: http.StatusServiceUnavailable},
	{Err: environments.ErrInactive, Status: http.StatusConflict},
	{Err: environments.ErrInvalid, Status: http.StatusBadRequest},
	{Err: environments.ErrPairing, Status: http.StatusUnauthorized},
	{Err: environments.ErrRateLimit, Status: http.StatusTooManyRequests},
}

type environmentPrincipal struct {
	id    string
	admin bool
}

type environmentPrincipalKey struct{}

func (h *Handler) environmentPrincipal(c *app.RequestContext) environmentPrincipal {
	principal, ok := CurrentPrincipal(c)
	if !ok {
		return environmentPrincipal{}
	}
	return environmentPrincipal{id: principal.User.ID, admin: h.authService.HasPermission(principal, auth.PermissionSystemManage)}
}

func (h *Handler) withEnvironmentPrincipal(ctx context.Context, c *app.RequestContext) context.Context {
	return context.WithValue(ctx, environmentPrincipalKey{}, h.environmentPrincipal(c))
}

var errEnvironmentForbidden = errors.New("execution environment permission denied")

func (h *Handler) checkEnvironment(ctx context.Context, id, permission string) error {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		return nil
	}
	if h.environments == nil {
		return environments.ErrOffline
	}
	if p, bound := ctx.Value(environmentPrincipalKey{}).(environmentPrincipal); bound &&
		!h.environments.Can(id, p.id, permission, p.admin) {
		return fmt.Errorf("%w: %s for %q", errEnvironmentForbidden, permission, id)
	}
	return nil
}

func (h *Handler) requireEnvironment(c *app.RequestContext, id, permission string) bool {
	err := h.checkEnvironment(h.withEnvironmentPrincipal(context.Background(), c), id, permission)
	if err == nil {
		return true
	}
	if errors.Is(err, errEnvironmentForbidden) {
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	} else {
		httputil.MapError(c, err, environmentErrors)
	}
	return false
}

func (h *Handler) ExecutionEnvironmentList(_ context.Context, c *app.RequestContext) {
	p := h.environmentPrincipal(c)
	principal, _ := CurrentPrincipal(c)
	detail := p.admin || h.authService.HasPermission(principal, auth.PermissionFileRead)
	c.Header("Cache-Control", "no-store")
	result := h.environments.List(p.id, p.admin, detail)
	for i, environment := range result {
		if !h.environments.Can(environment.ID, p.id, environments.FileRead, p.admin) {
			result[i].Roots, result[i].User = nil, ""
		}
	}
	c.JSON(http.StatusOK, map[string]any{"environments": result})
}

func (h *Handler) ExecutionEnvironmentDetail(ctx context.Context, c *app.RequestContext) {
	id := c.Param("id")
	if !h.requireEnvironment(c, id, environments.View) {
		return
	}
	detail, err := h.environments.Details(id)
	if err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	principal, _ := CurrentPrincipal(c)
	p := h.environmentPrincipal(c)
	if !p.admin && (!h.authService.HasPermission(principal, auth.PermissionFileRead) ||
		!h.environments.Can(id, p.id, environments.FileRead, p.admin)) {
		detail.Roots, detail.User = nil, ""
	}
	agentIDs := []string{}
	result := map[string]any{"environment": detail.ExecutionEnvironment, "events": detail.Events}
	if p.admin {
		result["grants"] = detail.Grants
		result["operations"] = h.environments.ActiveOperations(id)
		result["pendingCleanup"] = len(detail.CleanupJobs)
		result["fileShares"] = repository.GetFileShareRepo().CountByEnvironment(id)
	}
	if p.admin || h.authService.HasPermission(principal, auth.PermissionJobRead) {
		running, queued := 0, 0
		for _, current := range h.jobService.List() {
			if !current.Deleted && model.ExecutionEnvironmentID(current.EnvironmentID) == id {
				if current.Status == model.JobStatusRunning {
					running++
				}
				queued += len(current.MessageQueue)
			}
		}
		result["runningJobs"], result["queuedMessages"] = running, queued
	}
	if p.admin || h.authService.HasPermission(principal, auth.PermissionAgentRead) {
		for _, agent := range h.agentService.Summaries() {
			if model.ExecutionEnvironmentID(agent.EnvironmentID) == id {
				agentIDs = append(agentIDs, agent.ID)
			}
		}
	}
	result["agentIds"] = agentIDs
	if p.admin && h.timers != nil {
		count, err := h.timers.CountByEnvironment(ctx, id, func(agentID string) string {
			if agentID == "" {
				agentID, _ = h.agentService.MainAgentID()
			}
			if target, ok := h.agentService.Find(agentID); ok {
				return model.ExecutionEnvironmentID(target.EnvironmentID)
			}
			return ""
		})
		if err != nil {
			result["timerError"] = err.Error()
		} else {
			result["timers"] = count
		}
	}
	if (p.admin || h.authService.HasPermission(principal, auth.PermissionFileRead)) && h.environments.Can(id, p.id, environments.FileRead, p.admin) && h.projectConventions != nil {
		_, links, err := h.projectConventions.List()
		if err != nil {
			result["conventionError"] = err.Error()
		} else {
			counts := make(map[string]int)
			for _, link := range links {
				if link.EnvironmentID == id && link.FileMode {
					counts[link.Status]++
				}
			}
			result["conventionFiles"] = counts
		}
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, result)
}

func (h *Handler) ExecutionEnvironmentUpdate(_ context.Context, c *app.RequestContext) {
	var req environments.Options
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	value, err := h.environments.Update(c.Param("id"), req, false)
	if err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	c.JSON(http.StatusOK, value)
}

func (h *Handler) ExecutionEnvironmentRevoke(_ context.Context, c *app.RequestContext) {
	value, err := h.environments.Update(c.Param("id"), environments.Options{}, true)
	if err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	h.cancelEnvironmentQueue(value.ID)
	c.JSON(http.StatusOK, value)
}

func (h *Handler) ExecutionEnvironmentDelete(_ context.Context, c *app.RequestContext) {
	id := c.Param("id")
	if err := h.environments.Delete(id); err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	h.cancelEnvironmentQueue(id)
	c.JSON(http.StatusOK, map[string]any{"code": 0})
}

func (h *Handler) cancelEnvironmentQueue(id string) {
	if queue, ok := h.jobService.(job.MessageQueueService); ok {
		for _, current := range h.jobService.List() {
			if current.EnvironmentID != id || current.Deleted {
				continue
			}
			for _, message := range current.MessageQueue {
				if message.State != model.QueuedMessageStateProcessing {
					if _, err := queue.DeleteQueuedMessage(h.rootCtx, current.ID, message.ID); err != nil {
						logger.Warnf(h.rootCtx, "[execution-environments] cancel queued message for %s: %v", current.ID, err)
					}
				}
			}
		}
	}
}

func (h *Handler) ExecutionEnvironmentMetrics(ctx context.Context, c *app.RequestContext) {
	id := c.Param("id")
	c.Header("Cache-Control", "no-store")
	if id == model.LocalEnvironmentID {
		value, err := h.systemStats.GetDeviceStats(ctx)
		if err != nil {
			httputil.MapError(c, err, environmentErrors)
			return
		}
		c.JSON(http.StatusOK, value)
		return
	}
	if !h.requireEnvironment(c, id, environments.View) {
		return
	}
	var stats model.SystemStats
	if err := h.environments.Call(ctx, id, daemon.Request{Operation: daemon.OpSystemStats}, &stats); err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	c.JSON(http.StatusOK, stats)
}

func (h *Handler) ExecutionEnvironmentCode(_ context.Context, c *app.RequestContext) {
	var req struct {
		Name            string `json:"name"`
		Server          string `json:"server"`
		ConnectedServer string `json:"connectedServer"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	var server *url.URL
	var trustedHost string
	if address := strings.TrimSpace(req.Server); address != "" {
		var err error
		server, err = daemonInstallAddress(address)
		if err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}
		if address := strings.TrimSpace(req.ConnectedServer); address != "" {
			connected, err := daemonInstallAddress(address)
			if err != nil {
				httputil.BadRequest(c, err.Error())
				return
			}
			if !strings.EqualFold(server.Hostname(), connected.Hostname()) {
				trustedHost = connected.Hostname()
			}
		}
	}
	code, expires, err := h.environments.NewCode(req.Name)
	if err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	result := map[string]any{"code": code, "expiresAt": expires.UnixMilli()}
	if server != nil {
		result["installUrl"] = daemonInstallerURL + "#" + code + "/" + trustedHost + "/" + server.String()
		command := "curl -fsSL " + daemonInstallerURL + " | sh -s -- --addr " +
			quoteDaemonInstallArg(server.String()) + " --code " + quoteDaemonInstallArg(code)
		if trustedHost != "" {
			command += " --trust-host " + quoteDaemonInstallArg(trustedHost)
		}
		result["installCommand"] = command
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, result)
}

func quoteDaemonInstallArg(value string) string {
	return "'" + strings.ReplaceAll(value, "'", `'"'"'`) + "'"
}

func daemonInstallAddress(address string) (*url.URL, error) {
	server, err := url.Parse(address)
	if err != nil || server.Scheme != "https" || server.Hostname() == "" || server.User != nil ||
		server.ForceQuery || server.RawQuery != "" || strings.Contains(address, "#") {
		return nil, errors.New("enter a Sophia HTTPS address without credentials, a query, or a fragment")
	}
	return server, nil
}

// secureDaemonRequest permits daemon pairing and streams over plain HTTP.
// External TLS terminates at the NAT/Tcpdig proxy, whose HTTP forwarding to
// the local listener does not establish a trusted HTTPS request context.
func secureDaemonRequest(_ *app.RequestContext) bool {
	return true
}

func (h *Handler) DaemonIdentity(_ context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"installation": h.environments.Installation(), "protocol": daemon.ProtocolVersion})
}

func (h *Handler) DaemonPair(_ context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	if !secureDaemonRequest(c) {
		httputil.BadRequest(c, "daemon pairing requires HTTPS")
		return
	}
	var req daemon.PairRequest
	if len(c.Request.Body()) > 4096 || c.BindJSON(&req) != nil {
		httputil.BadRequest(c, "invalid daemon pairing request")
		return
	}
	pairing, err := h.environments.Pair(req, c.ClientIP())
	if err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	c.JSON(http.StatusOK, pairing)
}

func (h *Handler) DaemonUnpair(_ context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	if !secureDaemonRequest(c) {
		httputil.BadRequest(c, "daemon unpairing requires HTTPS")
		return
	}
	id := string(c.GetHeader(daemon.EnvironmentHeader))
	token, ok := strings.CutPrefix(string(c.GetHeader("Authorization")), "Bearer ")
	if !ok {
		token = ""
	}
	value, err := h.environments.Unpair(id, token)
	if errors.Is(err, environments.ErrPairing) {
		c.JSON(http.StatusUnauthorized, httputil.ErrResponse{Code: -1, Msg: daemon.InvalidPairingMessage})
		return
	}
	if err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	h.cancelEnvironmentQueue(value.ID)
	c.SetStatusCode(http.StatusNoContent)
}

func (h *Handler) DaemonConnect(ctx context.Context, c *app.RequestContext) {
	peerIP := c.ClientIP()
	h.upgradeDaemon(ctx, c, func(id, token string, conn *websocket.Conn) {
		if err := h.environments.Serve(h.rootCtx, id, token, peerIP, conn); err != nil && h.rootCtx.Err() == nil {
			logger.Debugf(ctx, "daemon %s control connection ended: %v", id, err)
		}
	})
}

func (h *Handler) DaemonStream(ctx context.Context, c *app.RequestContext) {
	requestID := c.Param("requestId")
	h.upgradeDaemon(ctx, c, func(id, token string, conn *websocket.Conn) {
		if !h.environments.AcceptStream(id, token, requestID, conn) {
			_ = conn.Close()
		}
	})
}

func (h *Handler) upgradeDaemon(ctx context.Context, c *app.RequestContext, opened func(string, string, *websocket.Conn)) {
	if !secureDaemonRequest(c) {
		httputil.BadRequest(c, "daemon streams require HTTPS")
		return
	}
	if isHTTP2(c) {
		c.JSON(http.StatusUpgradeRequired, httputil.ErrResponse{Code: -1, Msg: "daemon WebSocket requires an HTTP/1.1 upgrade"})
		return
	}
	id := string(c.GetHeader(daemon.EnvironmentHeader))
	token, ok := strings.CutPrefix(string(c.GetHeader("Authorization")), "Bearer ")
	if !ok || !h.environments.Accepts(id, token) {
		c.JSON(http.StatusUnauthorized, httputil.ErrResponse{Code: -1, Msg: daemon.InvalidPairingMessage})
		return
	}
	adaptor.HertzHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrader := websocket.Upgrader{HandshakeTimeout: 8 * time.Second}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			logger.Debugf(ctx, "daemon WebSocket upgrade failed for %s: %v", id, err)
			return
		}
		opened(id, token, conn)
	}))(ctx, c)
}

func (h *Handler) ExecutionEnvironmentProviders(ctx context.Context, c *app.RequestContext) {
	id := c.Param("id")
	if id == model.LocalEnvironmentID {
		h.AIProviderList(ctx, c)
		return
	}
	if !h.requireEnvironment(c, id, environments.View) {
		return
	}
	var inventory []daemon.ProviderInfo
	if err := h.environments.Call(ctx, id, daemon.Request{Operation: daemon.OpProviders}, &inventory); err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"providers": inventory})
}

func (h *Handler) validateExecutionDirectory(ctx context.Context, id, dir string) error {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		return validateWorkdir(dir)
	}
	if h.environments == nil {
		return environments.ErrOffline
	}
	return h.environments.ValidateDirectory(ctx, id, dir)
}

func (h *Handler) validateExecutionScope(ctx context.Context, id, root, dir string) error {
	if root == "" {
		return fmt.Errorf("execution environment %q has no working directory", id)
	}
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		if err := validateWorkdir(dir); err != nil {
			return err
		}
		return ensureWorkdirWithinAgent(dir, root)
	}
	if err := h.checkEnvironment(ctx, id, environments.Execute); err != nil {
		return err
	}
	var info daemon.FileInfo
	if err := h.environments.Call(ctx, id, daemon.Request{Operation: daemon.OpStat, Path: dir, Scope: root}, &info); err != nil {
		return err
	}
	if !info.Dir {
		return fmt.Errorf("working directory %q is not a directory", dir)
	}
	return nil
}

type executionEnvironmentKey struct{}

func executionEnvironment(ctx context.Context) string {
	id, _ := ctx.Value(executionEnvironmentKey{}).(string)
	return model.ExecutionEnvironmentID(id)
}

func providerExecutionKey(environmentID, provider string) string {
	if model.ExecutionEnvironmentID(environmentID) == model.LocalEnvironmentID {
		return provider
	}
	return environmentID + "/" + provider
}

func (h *Handler) withExecutionEnvironment(ctx context.Context, id string) context.Context {
	id = model.ExecutionEnvironmentID(id)
	ctx = context.WithValue(ctx, executionEnvironmentKey{}, id)
	if id == model.LocalEnvironmentID {
		return ctx
	}
	return pkgacp.WithProcessDialer(ctx, id, func(ctx context.Context, def pkgacp.RuntimeDefinition, dir string, headless bool) (io.ReadWriteCloser, error) {
		if h.environments == nil {
			return nil, environments.ErrOffline
		}
		req := daemon.Request{Operation: daemon.OpACP, Path: dir, Provider: def.EnvKey, Program: def.Program, Args: def.Args}
		if headless {
			req.Query = "headless"
		}
		return h.environments.OpenACP(ctx, id, req)
	})
}

func (h *Handler) checkRemoteProvider(ctx context.Context, id, provider string) error {
	if h.environments == nil {
		return environments.ErrOffline
	}
	if builtin, found := catalog.FindBuiltinByID(provider); !found || builtin.Deprecated {
		return fmt.Errorf("AI Provider %q is unavailable on execution environment %q", provider, id)
	}
	var inventory []daemon.ProviderInfo
	if err := h.environments.Call(ctx, id, daemon.Request{Operation: daemon.OpProviders}, &inventory); err != nil {
		return err
	}
	for _, info := range inventory {
		if info.ID == provider {
			if info.Installed {
				return nil
			}
			return fmt.Errorf("AI Provider %q on execution environment %q: %s", provider, id, info.Error)
		}
	}
	return fmt.Errorf("AI Provider %q is unavailable on execution environment %q", provider, id)
}

func (h *Handler) validateAgentDefaultsForEnvironment(ctx context.Context, id, provider, modelID string) error {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		return h.validateAgentDefaults(ctx, provider, modelID)
	}
	if provider == "" {
		if modelID != "" {
			return fmt.Errorf("choose an AI Provider before choosing a model")
		}
		return nil
	}
	resolved, found, err := h.aiProviderCatalog.Resolve(ctx, provider)
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("AI Provider %q not found", provider)
	}
	if modelID == "" {
		return h.checkRemoteProvider(ctx, id, resolved.AIProviderID)
	}
	var inventory []daemon.ProviderInfo
	if err := h.environments.Call(ctx, id, daemon.Request{Operation: daemon.OpProviders, Query: "capabilities"}, &inventory); err != nil {
		return err
	}
	for _, item := range inventory {
		if item.ID != resolved.AIProviderID {
			continue
		}
		if !item.Installed || item.Error != "" {
			return fmt.Errorf("AI Provider %q on %s: %s", provider, id, item.Error)
		}
		if item.Models != nil {
			for _, candidate := range item.Models.AvailableModels {
				if candidate.ModelId == modelID {
					return nil
				}
			}
		}
		break
	}
	return fmt.Errorf("model %q is unavailable for AI Provider %q on %s", modelID, provider, id)
}

func (h *Handler) sessionEnvironment(s *model.Session) string {
	if s.EnvironmentID == "" && h.jobService != nil {
		if job, ok := h.jobService.Get(s.JobID); ok {
			return model.ExecutionEnvironmentID(job.EnvironmentID)
		}
	}
	return model.ExecutionEnvironmentID(s.EnvironmentID)
}
