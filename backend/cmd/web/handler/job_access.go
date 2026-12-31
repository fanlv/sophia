package handler

import (
	"context"
	"crypto/subtle"
	"fmt"
	"net/http"
	"slices"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/job"
	"github.com/fanlv/sophia/backend/types/model"
)

func jobViewScope(c *app.RequestContext) job.ViewScope {
	principal, _ := CurrentPrincipal(c)
	return job.ViewScope{OwnerID: currentUserID(c), ChatOnly: auth.IsChatOnly(principal)}
}

func (h *Handler) RequireJobOwner(ctx context.Context, c *app.RequestContext) {
	if current, ok := h.jobService.Get(c.Param("jobId")); !ok || !jobViewScope(c).Allows(current) {
		httputil.NotFound(c, "job not found")
		c.Abort()
		return
	}
	c.Next(ctx)
}

func (h *Handler) RequireAccountSettings(ctx context.Context, c *app.RequestContext) {
	if principal, _ := CurrentPrincipal(c); auth.IsChatOnly(principal) {
		c.AbortWithStatusJSON(http.StatusForbidden, map[string]string{"error": "account settings are unavailable for Chat Only"})
		return
	}
	c.Next(ctx)
}

func (h *Handler) canOwnSession(c *app.RequestContext, current *model.Job, sessionID string) bool {
	if shared, ok := getPublicJob(c); ok {
		return current.ID == shared.ID && !current.Deleted && current.HasSession(sessionID)
	}
	return jobViewScope(c).Allows(current) && !current.Deleted && current.HasSession(sessionID)
}

func chatAgentAllowed(principal *model.AuthPrincipal, agentID string) bool {
	return auth.IsChatOnly(principal) && slices.Contains(principal.User.ChatAgentIDs, agentID)
}

func (h *Handler) chatJobEnvironment(principal *model.AuthPrincipal, current *model.Job) (string, error) {
	if !chatAgentAllowed(principal, current.AgentID) || current.Mode != model.JobModeInteractive ||
		current.ScheduleID != "" || current.OwnerID != principal.User.ID || h.agents == nil {
		return "", fmt.Errorf("%w: the Agent is not assigned to this chat account", errEnvironmentForbidden)
	}
	entry, err := h.agents.Get(current.AgentID)
	if err != nil {
		return "", fmt.Errorf("%w: %v", errEnvironmentForbidden, err)
	}
	target := h.jobTarget(current, "")
	if target.environmentID != model.ExecutionEnvironmentID(entry.Directory.EnvironmentID) ||
		current.AgentBindingVersion != entry.Directory.Version || target.workdir != current.Workdir {
		return "", fmt.Errorf("%w: the Agent execution binding changed; start a new chat", errEnvironmentForbidden)
	}
	return target.environmentID, nil
}

func (h *Handler) canReadJobStream(original *model.AuthPrincipal, current, shared *model.Job) bool {
	if shared != nil {
		latest, ok := h.jobService.Get(shared.ID)
		return ok && !latest.Deleted && latest.OwnerID != "" && latest.ShareToken != "" &&
			subtle.ConstantTimeCompare([]byte(shared.ShareToken), []byte(latest.ShareToken)) == 1
	}
	if original == nil || current == nil || current.Deleted {
		return false
	}
	principal, err := h.authService.ActiveSessionPrincipal(original.SessionHash)
	if err != nil || principal.User.MustChangePassword || principal.User.ID != current.OwnerID {
		return false
	}
	if auth.IsChatOnly(principal) {
		return current.Mode == model.JobModeInteractive && current.ScheduleID == ""
	}
	return h.authService.HasPermission(principal, auth.PermissionJobRead)
}

func (h *Handler) stopUnauthorizedJobs(ctx context.Context, ownerID string) {
	principal, _ := h.authService.UserPrincipal(ownerID)
	if h.authService.HasPermission(principal, auth.PermissionJobExecute) {
		return
	}
	queue, _ := h.jobService.(job.MessageQueueService)
	for _, current := range h.jobService.List() {
		if current.OwnerID != ownerID || current.Status != model.JobStatusRunning && len(current.MessageQueue) == 0 {
			continue
		}
		if auth.IsChatOnly(principal) {
			if _, err := h.chatJobEnvironment(principal, current); err == nil {
				continue
			}
		}
		if queue != nil && current.Mode == model.JobModeInteractive {
			if _, err := queue.PauseMessageQueueForStop(ctx, current.ID); err != nil {
				logger.Warnf(ctx, "[job] pause revoked job %s: %v", current.ID, err)
			}
			for _, pending := range current.MessageQueue {
				if pending.State != model.QueuedMessageStateProcessing {
					if _, err := queue.DeleteQueuedMessage(ctx, current.ID, pending.ID); err != nil {
						logger.Warnf(ctx, "[job] remove revoked queued message in %s: %v", current.ID, err)
					}
				}
			}
		}
		h.jobService.Stop(current.ID)
		if current.GraphRunID != "" && h.graphService != nil {
			_, err := h.graphService.StopRun(ctx, current.GraphRunID, "job owner lost execution permission")
			if err != nil {
				logger.Debugf(ctx, "[job] stop revoked graph job %s: %v", current.ID, err)
			}
		}
	}
}

func claimSingleUserJobs(ctx context.Context, jobs job.Service, service *auth.Service) {
	users := service.ListUsers()
	if len(users) != 1 || users[0].Status != auth.UserStatusActive || !slices.Contains(users[0].RoleIDs, auth.AdminRoleID) {
		return
	}
	for _, current := range jobs.List() {
		if current.OwnerID == "" {
			if _, err := jobs.ClaimLegacyJob(current.ID, users[0].ID); err != nil {
				logger.Errorf(ctx, "[job] assign legacy job %s to sole administrator: %v", current.ID, err)
			}
		}
	}
}

func (h *Handler) LegacyJobs(_ context.Context, c *app.RequestContext) {
	type record struct {
		ID        string `json:"id"`
		Title     string `json:"title"`
		UpdatedAt int64  `json:"updatedAt"`
	}
	items := make([]record, 0)
	for _, current := range h.jobService.List() {
		if current.OwnerID == "" {
			items = append(items, record{ID: current.ID, Title: current.Title, UpdatedAt: current.UpdatedAt.UnixMilli()})
		}
	}
	slices.SortFunc(items, func(a, b record) int {
		switch {
		case a.UpdatedAt > b.UpdatedAt:
			return -1
		case a.UpdatedAt < b.UpdatedAt:
			return 1
		default:
			return 0
		}
	})
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"jobs": items})
}

func (h *Handler) ClaimLegacyJobs(ctx context.Context, c *app.RequestContext) {
	var req struct {
		OwnerID string   `json:"ownerId"`
		JobIDs  []string `json:"jobIds"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if len(req.JobIDs) == 0 {
		httputil.BadRequest(c, "select at least one conversation")
		return
	}
	if !h.lockUserData(c, req.OwnerID) {
		return
	}
	defer h.userDataMu.RUnlock()
	for _, id := range req.JobIDs {
		claimed, err := h.jobService.ClaimLegacyJob(id, req.OwnerID)
		if err != nil {
			httputil.InternalError(c, fmt.Sprintf("assign conversation %s: %v", id, err))
			return
		}
		if claimed {
			logger.Infof(ctx, "[auth.audit] actor=%s action=job.claim-legacy target=%s owner=%s", currentUserID(c), id, req.OwnerID)
		}
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0})
}
