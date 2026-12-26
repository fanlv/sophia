package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/job"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

func (h *Handler) JobMessageQueue(_ context.Context, c *app.RequestContext) {
	queueService, ok := h.jobService.(job.MessageQueueService)
	if !ok {
		httputil.InternalError(c, "message queue service is unavailable")
		return
	}
	snapshot, err := queueService.MessageQueue(c.Param("jobId"))
	if err != nil {
		httputil.MapError(c, err, jobErrMappings)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"code": 0, "queue": snapshot})
}

func (h *Handler) JobMessageQueueDelete(ctx context.Context, c *app.RequestContext) {
	if job, ok := h.jobService.Get(c.Param("jobId")); ok && !h.requireEnvironment(c, job.EnvironmentID, environments.Execute) {
		return
	}
	queueService, ok := h.jobService.(job.MessageQueueService)
	if !ok {
		httputil.InternalError(c, "message queue service is unavailable")
		return
	}
	snapshot, err := queueService.DeleteQueuedMessage(ctx, c.Param("jobId"), c.Param("messageId"))
	if err != nil {
		httputil.MapError(c, err, jobErrMappings)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "queue": snapshot})
}

func (h *Handler) JobMessageQueueContinue(ctx context.Context, c *app.RequestContext) {
	if job, ok := h.jobService.Get(c.Param("jobId")); ok && !h.requireEnvironment(c, job.EnvironmentID, environments.Execute) {
		return
	}
	queueService, ok := h.jobService.(job.MessageQueueService)
	if !ok {
		httputil.InternalError(c, "message queue service is unavailable")
		return
	}
	snapshot, err := queueService.ContinueMessageQueue(ctx, c.Param("jobId"))
	if err != nil {
		httputil.MapError(c, err, jobErrMappings)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "queue": snapshot})
}

func (h *Handler) prepareQueuedJobDispatch(ctx context.Context, jobID string, item model.QueuedJobMessage) (job.JobRunner, *job.SendMessageOptions, error) {
	j, ok := h.jobService.Get(jobID)
	if !ok {
		return nil, nil, job.ErrJobNotFound
	}
	if environmentID := model.ExecutionEnvironmentID(j.EnvironmentID); environmentID != model.LocalEnvironmentID {
		principal, err := h.authService.UserPrincipal(item.ActorID)
		if err != nil || !h.authService.HasPermission(principal, auth.PermissionJobExecute) ||
			!h.environments.Can(environmentID, item.ActorID, environments.Execute, h.authService.HasPermission(principal, auth.PermissionSystemManage)) {
			return nil, nil, fmt.Errorf("%w: execute on %q", errEnvironmentForbidden, environmentID)
		}
		if err := h.environments.Ready(environmentID); err != nil {
			if errors.Is(err, environments.ErrOffline) || errors.Is(err, environments.ErrInactive) {
				return nil, nil, fmt.Errorf("%w: %w", job.ErrQueueEnvironmentWaiting, err)
			}
			return nil, nil, err
		}
		ctx = h.withExecutionEnvironment(ctx, environmentID)
	}
	req := model.JobMessageRequest{
		Messages: item.Messages, ModelID: item.ModelID, AIProviderType: item.AIProviderType,
		SessionID: item.SessionID, ClientMessageID: item.ID, ACPMode: item.ACPMode,
		ACPThoughtLevel: item.ACPThoughtLevel, BypassCommand: item.BypassCommand,
	}
	opts, err := h.prepareJobMessage(&req)
	if err != nil {
		return nil, nil, err
	}
	opts.FromMessageQueue = true
	opts.ActorID = item.ActorID
	if j.GroupChat && item.CreatedAt > 0 {
		for _, message := range opts.Messages {
			message.Extra[msgextra.KeyStartedAt] = item.CreatedAt
		}
	}

	runner := newJobRunner(h, j)
	var binding *model.AIProviderRuntimeBinding
	if item.AIProviderID != "" && item.AIProviderRevision != "" {
		resolved, found, resolveErr := h.aiProviderCatalog.ResolveBinding(ctx, item.AIProviderID, item.AIProviderRevision)
		if resolveErr != nil {
			return nil, nil, resolveErr
		}
		if !found {
			return nil, nil, job.ErrJobNotRunnable
		}
		if err := h.validateInteractiveExecutionAIProvider(ctx, resolved.AIProviderID, resolved.Revision); err != nil {
			return nil, nil, err
		}
		binding = &resolved
	} else {
		opts.SessionID, binding, err = h.resolveJobMessageTarget(ctx, j, &req)
		if err != nil {
			return nil, nil, err
		}
	}
	if binding != nil {
		releaseExecution, acquired := h.aiProviderExecutions.acquireExecution(providerExecutionKey(j.EnvironmentID, binding.AIProviderID))
		if !acquired {
			return nil, nil, job.ErrJobNotRunnable
		}
		runner.holdPreparedExecution(releaseExecution)
		opts.AIProviderBinding = binding
	}
	runner.priorTitle, runner.messageRequest = j.Title, &req
	return runner, opts, nil
}

func (h *Handler) resumeEnvironmentQueues(ctx context.Context, queue interface {
	ResumeEnvironmentQueues(context.Context, func(string) bool)
}) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			queue.ResumeEnvironmentQueues(ctx, func(id string) bool { return h.environments.Ready(id) == nil })
			if err := h.environments.CleanPendingJobs(ctx); err != nil && ctx.Err() == nil {
				logger.Warnf(ctx, "[execution-environments] clean staged Job files: %v", err)
			}
		}
	}
}
