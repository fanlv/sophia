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
	if j, ok := h.jobService.Get(c.Param("jobId")); ok {
		for _, message := range j.MessageQueue {
			if message.ID == c.Param("messageId") && !h.requireEnvironment(c, model.QueuedMessageEnvironment(j, message), environments.Execute) {
				return
			}
		}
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
	if j, ok := h.jobService.Get(c.Param("jobId")); ok {
		for _, message := range j.MessageQueue {
			if message.State == model.QueuedMessageStateProcessing {
				continue
			}
			if !h.requireEnvironment(c, model.QueuedMessageEnvironment(j, message), environments.Execute) {
				return
			}
			break
		}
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
	environmentID := model.QueuedMessageEnvironment(j, item)
	workdir := firstNonEmptyString(item.TargetWorkdir, j.Workdir)
	if item.ActorID != "" || environmentID != model.LocalEnvironmentID {
		principal, err := h.authService.UserPrincipal(item.ActorID)
		if err != nil {
			return nil, nil, fmt.Errorf("%w: execute on %q: %w", errEnvironmentForbidden, environmentID, err)
		}
		if !h.authService.HasPermission(principal, auth.PermissionJobExecute) ||
			!h.environments.Can(environmentID, item.ActorID, environments.Execute, h.authService.HasPermission(principal, auth.PermissionSystemManage)) {
			return nil, nil, fmt.Errorf("%w: execute on %q", errEnvironmentForbidden, environmentID)
		}
	}
	if environmentID != model.LocalEnvironmentID {
		if err := h.environments.Ready(environmentID); err != nil {
			if errors.Is(err, environments.ErrOffline) || errors.Is(err, environments.ErrInactive) {
				return nil, nil, fmt.Errorf("%w: %w", job.ErrQueueEnvironmentWaiting, err)
			}
			return nil, nil, err
		}
	}
	current := h.jobTarget(j, "")
	target := jobExecutionTarget{environmentID: environmentID, workdir: workdir}
	if err := h.validateJobTargetChange(ctx, current, target); err != nil {
		if errors.Is(err, environments.ErrOffline) || errors.Is(err, environments.ErrInactive) {
			return nil, nil, fmt.Errorf("%w: %w", job.ErrQueueEnvironmentWaiting, err)
		}
		return nil, nil, err
	}
	ctx = h.withExecutionEnvironment(ctx, environmentID)
	req := model.JobMessageRequest{
		Messages: item.Messages, ModelID: item.ModelID, AIProviderType: item.AIProviderType,
		SessionID: item.SessionID, ClientMessageID: item.ID, ACPMode: item.ACPMode,
		ACPThoughtLevel: item.ACPThoughtLevel, BypassCommand: item.BypassCommand,
		EnvironmentID: item.EnvironmentID, Workdir: item.Workdir,
	}
	opts, err := h.prepareJobMessage(&req)
	if err != nil {
		return nil, nil, err
	}
	opts.FromMessageQueue = true
	opts.ActorID = item.ActorID
	if j.AppearsInGroupChat() && item.CreatedAt > 0 {
		for _, message := range opts.Messages {
			message.Extra[msgextra.KeyStartedAt] = item.CreatedAt
		}
	}

	runner := newJobRunner(h, j)
	runner.environmentID, runner.workdir = environmentID, workdir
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
		opts.SessionID, binding, err = h.resolveJobMessageTarget(ctx, j, &req, current.sameLocation(target))
		if err != nil {
			return nil, nil, err
		}
	}
	if binding != nil {
		if item.Source == model.MessageQueueQuotaContinuation {
			sessionID, err := runner.ResolveInteractiveSession(ctx, j.ID, item.SessionID, binding)
			if err != nil {
				return nil, nil, err
			}
			if sessionID == "" {
				return nil, nil, fmt.Errorf("cannot continue Codex session %q in its original execution environment", item.SessionID)
			}
			opts.SessionID = sessionID
			opts.QuotaContinuation = true
		}
		releaseExecution, acquired := h.aiProviderExecutions.acquireExecution(providerExecutionKey(environmentID, binding.AIProviderID))
		if !acquired {
			if item.QuotaAccountKey != "" {
				return nil, nil, queueQuotaWait(item, model.MessageQueueWaitDispatch, queueDispatchInterval, nil)
			}
			return nil, nil, job.ErrJobNotRunnable
		}
		runner.holdPreparedExecution(releaseExecution)
		opts.AIProviderBinding = binding
		if binding.AIProviderID == "codex" {
			accountKey, releaseQuota, err := h.prepareCodexQueueQuota(ctx, environmentID, item)
			if err != nil {
				runner.ReleasePreparedExecution()
				return nil, nil, err
			}
			if releaseQuota != nil {
				runner.holdPreparedExecution(func() {
					releaseQuota()
					releaseExecution()
				})
			}
			runner.codexQuotaAccountKey, opts.QuotaAccountKey = accountKey, accountKey
		}
	}
	runner.priorTitle, runner.messageRequest = j.Title, &req
	return runner, opts, nil
}

func (h *Handler) resumeWaitingMessageQueues(ctx context.Context, queue interface {
	ResumeWaitingMessageQueues(context.Context, func(string) bool)
}) {
	ticker := time.NewTicker(queueDispatchInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			queue.ResumeWaitingMessageQueues(ctx, func(id string) bool { return h.environments.Ready(id) == nil })
			if err := h.environments.CleanPendingJobs(ctx); err != nil && ctx.Err() == nil {
				logger.Warnf(ctx, "[execution-environments] clean staged Job files: %v", err)
			}
		}
	}
}
