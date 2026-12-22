package handler

import (
	"context"
	"net/http"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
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
		releaseExecution, acquired := h.aiProviderExecutions.acquireExecution(binding.AIProviderID)
		if !acquired {
			return nil, nil, job.ErrJobNotRunnable
		}
		runner.holdPreparedExecution(releaseExecution)
		opts.AIProviderBinding = binding
	}
	runner.priorTitle, runner.messageRequest = j.Title, &req
	return runner, opts, nil
}
