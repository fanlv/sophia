package job

import (
	"context"
	"errors"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

const MessageQueueQuotaPollInterval = 5 * time.Minute

// ConfirmedCodexQuotaError keeps the prompt error after a fresh quota check
// confirms exhaustion on the account that ran the turn.
type ConfirmedCodexQuotaError struct {
	Cause   error
	ResetAt int64
}

func (e *ConfirmedCodexQuotaError) Error() string { return e.Cause.Error() }
func (e *ConfirmedCodexQuotaError) Unwrap() error { return e.Cause }

// MessageQueueWaitError defers a message without blocking the queue permanently.
// When returned after a turn is claimed, the prompt must not have been submitted.
type MessageQueueWaitError struct {
	Wait       model.QueuedMessageWait
	AccountKey string
	Cause      error
}

func (e *MessageQueueWaitError) Error() string {
	if e.Cause != nil {
		return e.Cause.Error()
	}
	switch e.Wait.Reason {
	case model.MessageQueueWaitAccount:
		return "waiting for the original Codex account"
	case model.MessageQueueWaitDispatch:
		return "waiting to dispatch the queued Codex message"
	default:
		return "waiting for Codex subscription quota"
	}
}

func (e *MessageQueueWaitError) Unwrap() error { return e.Cause }

func setQueuedMessageWait(item *model.QueuedJobMessage, wait *MessageQueueWaitError, now int64) {
	timing := wait.Wait
	item.Wait = &timing
	if wait.AccountKey != "" {
		item.QuotaAccountKey = wait.AccountKey
	}
	item.Error = ""
	if wait.Cause != nil {
		item.Error = wait.Cause.Error()
	}
	item.UpdatedAt = now
}

func (s *serviceImpl) failInteractiveTurn(ctx context.Context, job *model.Job, opts *SendMessageOptions, sessionID string, err error) terminalSnapshot {
	if ctx.Err() != nil || !opts.FromMessageQueue {
		return s.failJob(ctx, job, err.Error())
	}
	var wait *MessageQueueWaitError
	if errors.As(err, &wait) {
		return s.failJobWithQueueUpdate(ctx, job, err.Error(), func() bool {
			return s.deferClaimedMessageLocked(job, opts.ClientMessageID, wait)
		})
	}
	var quotaErr *ConfirmedCodexQuotaError
	if opts.QuotaAccountKey != "" && !errors.Is(err, model.ErrExecutionUnconfirmed) && errors.As(err, &quotaErr) {
		return s.failJobWithQueueUpdate(ctx, job, err.Error(), func() bool {
			return s.queueQuotaContinuationLocked(ctx, job, opts.ClientMessageID, sessionID, opts.QuotaAccountKey, quotaErr.ResetAt, err)
		})
	}
	return s.failJob(ctx, job, err.Error())
}

func (s *serviceImpl) deferClaimedMessageLocked(job *model.Job, messageID string, wait *MessageQueueWaitError) bool {
	index := claimedQueueIndex(job, messageID)
	if index < 0 || job.Deleted || job.ActiveClientMessageID != messageID {
		return false
	}
	item := &job.MessageQueue[index]
	item.State = model.QueuedMessageStateQueued
	setQueuedMessageWait(item, wait, s.nowMillis())
	receipt := job.ClientMessageReceipts[messageID]
	receipt.State = model.ClientMessageStateQueued
	job.ClientMessageReceipts[messageID] = receipt
	job.ActiveClientMessageID = ""
	job.MessageQueueVersion++
	return true
}

func (s *serviceImpl) queueQuotaContinuationLocked(ctx context.Context, job *model.Job, messageID, sessionID, accountKey string, resetAt int64, cause error) bool {
	index := claimedQueueIndex(job, messageID)
	if index < 0 || job.Deleted || job.ActiveClientMessageID != messageID || sessionID == "" {
		return false
	}
	// Replace the claimed item as part of the same save that records its
	// failure. The original receipt stays terminal and the successor owns its
	// own message ID, even when a continuation itself encounters the limit.
	item := job.MessageQueue[index]
	now := s.nowMillis()
	item.ID = uuid.NewString()
	item.Messages = []model.RequestMessage{{ID: item.ID, Role: "user", Type: "text", Content: "继续", Timestamp: now}}
	item.SessionID = sessionID
	item.Source = model.MessageQueueQuotaContinuation
	item.BypassCommand = true
	item.WaitForIdle = false
	item.State = model.QueuedMessageStateQueued
	item.CreatedAt = now
	setQueuedMessageWait(&item, &MessageQueueWaitError{
		Wait: model.QueuedMessageWait{
			Reason: model.MessageQueueWaitQuota, NextCheckAt: now + MessageQueueQuotaPollInterval.Milliseconds(), ResetAt: resetAt,
		},
		AccountKey: accountKey,
		Cause:      cause,
	}, now)
	hash, err := clientMessagePayloadHash(queuedMessageOptions(item))
	if err != nil {
		logger.Errorf(ctx, "[job.queue] hash Codex continuation for %s: %v", job.ID, err)
		return false
	}
	job.MessageQueue[index] = item
	job.ClientMessageReceipts[item.ID] = model.ClientMessageReceipt{
		State: model.ClientMessageStateQueued, PayloadHash: hash, AcceptedAt: now, SessionID: sessionID,
	}
	job.MessageQueueVersion++
	return true
}
