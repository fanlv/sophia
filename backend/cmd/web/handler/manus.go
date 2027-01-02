package handler

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/pkg/workdir"
	"github.com/fanlv/sophia/backend/services/agent"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/session"
	"github.com/fanlv/sophia/backend/types/agui"
	"github.com/fanlv/sophia/backend/types/model"
)

// An empty name means Manus did not provide a device name for this session.
func (h *Handler) manusEnvironment(s *model.Session) *string {
	if s == nil || firstNonEmptyString(s.AIProviderID, s.Type) != "manus" {
		return nil
	}
	name := h.manusEnvironmentName(s)
	return &name
}

func (h *Handler) manusEnvironmentName(s *model.Session) string {
	if s.ManusEnvironment != "" {
		return s.ManusEnvironment
	}
	// Older sessions saved only the adapter's opaque mode ID.
	if s.ACPMode == model.ManusSandboxMode {
		return model.ManusSandboxName
	}
	if s.ACPMode == "" || h.settingsService == nil || h.sessionEnvironment(s) != model.LocalEnvironmentID {
		return ""
	}
	provider, ok := catalog.FindBuiltinByID("manus")
	if !ok {
		return ""
	}
	entry, ok := probe.CachedAIProviderValidation("manus", catalog.BindingForBuiltin(provider).Revision, h.settingsService.GetACPEnvVersion("manus"))
	if ok && entry.Modes != nil {
		for _, mode := range entry.Modes.AvailableModes {
			if mode.Id == s.ACPMode {
				return model.ManusEnvironmentName(mode.Name)
			}
		}
	}
	return ""
}

func (h *Handler) reportManusEnvironment(ctx context.Context, s *model.Session, ss session.Service, name string) {
	if name == "" {
		name = h.manusEnvironmentName(s)
	} else if err := ss.UpdateManusEnvironment(s.ID, name); err != nil {
		logger.Warnf(ctx, "[manus] save execution environment: sessionId=%s err=%v", s.ID, err)
	}
	h.jobService.Publish(s.JobID, &model.CustomEvent{
		BaseEvent: model.BaseEvent{Type: model.EventTypeCustom, JobID: s.JobID, SessionID: s.ID, Timestamp: time.Now().UnixMilli()},
		Name:      model.CustomNameManusEnvironment,
		Value:     map[string]string{"manusEnvironment": name, "acpMode": s.ACPMode},
	})
}

func (h *Handler) manusTurn(ctx context.Context, s *model.Session, ss session.Service, handler agui.EventHandler, projectID string) *pkgacp.ManusTurn {
	// Send only invalidations over the existing stream. The decision ID and
	// command never enter a shared stream, a public snapshot or job history.
	changed := func() {
		if graph, ok := handler.(interface{ ManusChanged() }); ok {
			graph.ManusChanged()
			return
		}
		h.jobService.Publish(s.JobID, &model.CustomEvent{
			BaseEvent: model.BaseEvent{Type: model.EventTypeCustom, JobID: s.JobID, SessionID: s.ID, Timestamp: time.Now().UnixMilli()},
			Name:      "manus_changed", Value: map[string]any{},
		})
	}
	turn := &pkgacp.ManusTurn{Interactive: true, ProjectID: projectID}
	if graph, ok := handler.(interface{ ManusOutputNames() []string }); ok {
		turn.Outputs = graph.ManusOutputNames()
	}
	turn.Plan = func(entries []model.ManusPlanEntry) error {
		if err := ss.UpdateManusPlan(s.ID, entries); err != nil {
			return err
		}
		changed()
		return nil
	}
	turn.Confirm = func(call context.Context, card model.ManusConfirmation) (model.ManusDecision, error) {
		return h.manusConfirmations.Wait(call, ctx, s.ID, card, changed)
	}
	return turn
}

func (h *Handler) manusSession(c *app.RequestContext, write bool) (*model.Session, session.Service) {
	job, ok := h.jobService.Get(c.Param("jobId"))
	sid := c.Param("sessionId")
	if !ok || !h.canOwnSession(c, job, sid) {
		httputil.NotFound(c, "session not found")
		return nil, nil
	}
	ss, err := h.getOrCreateSessionService(job.AgentID, job.ID)
	if err != nil {
		httputil.InternalError(c, err.Error())
		return nil, nil
	}
	s, ok := ss.Get(sid)
	if !ok || s.JobID != job.ID {
		httputil.NotFound(c, "session not found")
		return nil, nil
	}
	principal, _ := CurrentPrincipal(c)
	if auth.IsChatOnly(principal) {
		if _, err := h.chatJobEnvironment(principal, job); err != nil {
			c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: err.Error()})
			return nil, nil
		}
	} else if write && !h.requireEnvironment(c, h.sessionEnvironment(s), environments.Execute) {
		return nil, nil
	}
	return s, ss
}

func (h *Handler) ManusState(_ context.Context, c *app.RequestContext) {
	s, ss := h.manusSession(c, false)
	if s == nil {
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"plan": ss.ManusPlan(s.ID), "pending": h.manusConfirmations.Current(s.ID)})
}

func (h *Handler) ManusConfirm(_ context.Context, c *app.RequestContext) {
	s, _ := h.manusSession(c, true)
	if s == nil {
		return
	}
	var d model.ManusDecision
	if err := c.BindJSON(&d); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if err := h.manusConfirmations.Resolve(s.ID, d); err != nil {
		httputil.Conflict(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) ManusProjects(ctx context.Context, c *app.RequestContext) {
	env := model.ExecutionEnvironmentID(strings.TrimSpace(c.Query("environmentId")))
	if env == "" {
		env = model.LocalEnvironmentID
	}
	if !h.requireEnvironment(c, env, environments.Execute) {
		return
	}
	ctx, cancel := context.WithTimeout(h.withExecutionEnvironment(h.withEnvironmentPrincipal(ctx, c), env), 20*time.Second)
	defer cancel()
	dir := agent.DefaultWorkdir()
	if env != model.LocalEnvironmentID {
		input := strings.TrimSpace(c.Query("workdir"))
		if input == "" {
			input = "$HOME"
		}
		var err error
		dir, err = h.agents.ResolveDirectory(ctx, env, input, workdir.IsTemplate(input))
		if err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}
	}
	binding, found, err := h.aiProviderCatalog.ResolveBinding(ctx, "manus", "")
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	if !found {
		httputil.NotFound(c, "Manus provider not found")
		return
	}
	release, ok := h.aiProviderExecutions.acquireExecution(providerExecutionKey(env, "manus"))
	if !ok {
		httputil.Conflict(c, "Manus provider maintenance in progress")
		return
	}
	defer release()
	if err := registerAIProviderRuntimeBinding(binding); err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	conn, err := pkgacp.NewProbeConn(ctx, binding.RuntimeKey, dir)
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	defer conn.Close()
	projects, err := conn.ManusProjects(ctx)
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"projects": projects})
}
