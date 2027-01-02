package job

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/pkg/safe"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
)

const messageQueueLimit = 100

var ErrQueueEnvironmentWaiting = errors.New("waiting for execution environment")

func (s *serviceImpl) SetMessageQueueDispatcher(fn MessageQueueDispatcher, quotaRecovered func(environmentID, accountKey string, waitedAt int64) bool) {
	s.messageQueueDispatcherMu.Lock()
	s.messageQueueDispatcher = fn
	s.messageQueueQuotaRecovered = quotaRecovered
	s.messageQueueDispatcherMu.Unlock()
	if fn == nil {
		return
	}
	s.reconcileInterruptedMessageQueueItems()
	for _, current := range s.List() {
		if current.Mode == model.JobModeInteractive && len(current.MessageQueue) > 0 && !current.MessageQueuePaused {
			s.requestMessageQueueDispatch(current.ID)
		}
	}
}

func (s *serviceImpl) reconcileInterruptedMessageQueueItems() {
	for _, current := range s.List() {
		if current.Mode != model.JobModeInteractive || len(current.MessageQueue) == 0 || current.MessageQueue[0].State != model.QueuedMessageStateProcessing {
			continue
		}
		lock := s.persistLock(current.ID)
		lock.Lock()
		s.mu.Lock()
		job := s.jobs[current.ID]
		if job == nil || len(job.MessageQueue) == 0 || job.MessageQueue[0].State != model.QueuedMessageStateProcessing {
			s.mu.Unlock()
			lock.Unlock()
			continue
		}
		previous := job.DeepCopy()
		interruptedID := job.MessageQueue[0].ID
		job.MessageQueue = append([]model.QueuedJobMessage(nil), job.MessageQueue[1:]...)
		job.MessageQueueVersion++
		if receipt, ok := job.ClientMessageReceipts[interruptedID]; ok && receipt.State == model.ClientMessageStateProcessing {
			receipt.State = model.ClientMessageStateInterrupted
			receipt.FinishedAt = s.nowMillis()
			receipt.Error = "interrupted: process restarted while running"
			job.ClientMessageReceipts[interruptedID] = receipt
		}
		if job.ActiveClientMessageID == interruptedID {
			job.ActiveClientMessageID = ""
		}
		s.mu.Unlock()
		if err := s.saveJobWithRetryUnderPersistLock(context.Background(), job, "message_queue_recover_interrupted"); err != nil {
			s.mu.Lock()
			restoreMessageQueueState(job, previous)
			s.mu.Unlock()
			logger.Errorf(context.Background(), "[job.queue] recover interrupted item failed: jobId=%s messageId=%s err=%v", current.ID, interruptedID, err)
		}
		lock.Unlock()
	}
}

func (s *serviceImpl) SubmitMessage(ctx context.Context, jobID string, message model.QueuedJobMessage) (SubmitMessageResult, error) {
	var result SubmitMessageResult
	if message.ID == "" {
		return result, fmt.Errorf("clientMessageId is required")
	}
	if len(message.Messages) == 0 {
		return result, ErrEmptyMessage
	}
	opts := queuedMessageOptions(message)
	payloadHash, err := clientMessagePayloadHash(opts)
	if err != nil {
		return result, err
	}

	lock := s.persistLock(jobID)
	lock.Lock()
	s.mu.Lock()
	job, ok := s.jobs[jobID]
	if !ok {
		s.mu.Unlock()
		lock.Unlock()
		return result, ErrJobNotFound
	}
	if job.Deleted {
		s.mu.Unlock()
		lock.Unlock()
		return result, ErrJobDeleted
	}
	if job.Mode != model.JobModeInteractive {
		s.mu.Unlock()
		lock.Unlock()
		return result, ErrJobNotRunnable
	}
	if _, exists := job.CommandReceipts[message.ID]; exists {
		s.mu.Unlock()
		lock.Unlock()
		return result, fmt.Errorf("%w: %q was used for a slash command", ErrClientMessageIDConflict, message.ID)
	}
	if receipt, exists := job.ClientMessageReceipts[message.ID]; exists {
		if receipt.PayloadHash != payloadHash {
			s.mu.Unlock()
			lock.Unlock()
			return result, fmt.Errorf("%w: %q", ErrClientMessageIDConflict, message.ID)
		}
		result.Disposition = SubmitMessageDuplicate
		if receipt.State == model.ClientMessageStateDeleted {
			result.Disposition = SubmitMessageDeleted
		}
		result.Receipt = newMessageReceipt(message.ID, receipt)
		result.Queue = messageQueueSnapshotLocked(job)
		s.mu.Unlock()
		lock.Unlock()
		return result, nil
	}
	waitingCount := 0
	for i := range job.MessageQueue {
		if job.MessageQueue[i].State != model.QueuedMessageStateProcessing {
			waitingCount++
		}
	}
	if waitingCount >= messageQueueLimit {
		s.mu.Unlock()
		lock.Unlock()
		return result, ErrMessageQueueFull
	}

	previous := job.DeepCopy()
	now := s.nowMillis()
	message.State = model.QueuedMessageStateQueued
	message.Error = ""
	if message.CreatedAt == 0 {
		message.CreatedAt = now
	}
	message.UpdatedAt = now
	job.MessageQueue = append(job.MessageQueue, message)
	job.MessageQueueVersion++
	if job.ClientMessageReceipts == nil {
		job.ClientMessageReceipts = make(map[string]model.ClientMessageReceipt)
	}
	receipt := model.ClientMessageReceipt{
		State: model.ClientMessageStateQueued, PayloadHash: payloadHash, AcceptedAt: now,
	}
	job.ClientMessageReceipts[message.ID] = receipt
	job.UpdatedAt = time.Now()
	result = SubmitMessageResult{
		Disposition: SubmitMessageQueued,
		Receipt:     newMessageReceipt(message.ID, receipt),
		Queue:       messageQueueSnapshotLocked(job),
	}
	s.mu.Unlock()
	err = s.saveJobWithRetryUnderPersistLock(ctx, job, "message_queue_submit")
	if err != nil {
		s.mu.Lock()
		restoreMessageQueueState(job, previous)
		s.mu.Unlock()
		lock.Unlock()
		return SubmitMessageResult{}, err
	}
	lock.Unlock()

	s.publishMessageQueueChanged(jobID)
	s.requestMessageQueueDispatch(jobID)
	if snapshot, snapshotErr := s.MessageQueue(jobID); snapshotErr == nil {
		result.Queue = snapshot
	}
	if current, found, _ := s.GetMessageReceipt(jobID, message.ID); found {
		result.Receipt = current
		switch current.State {
		case model.ClientMessageStateProcessing, model.ClientMessageStateCompleted, model.ClientMessageStateFailed, model.ClientMessageStateStopped, model.ClientMessageStateInterrupted:
			result.Disposition = SubmitMessageStarted
		case model.ClientMessageStateDeleted:
			result.Disposition = SubmitMessageDeleted
		default:
			result.Disposition = SubmitMessageQueued
		}
	}
	return result, nil
}

func (s *serviceImpl) MessageQueue(jobID string) (model.MessageQueueSnapshot, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	job, ok := s.jobs[jobID]
	if !ok {
		return model.MessageQueueSnapshot{}, ErrJobNotFound
	}
	if job.Deleted {
		return model.MessageQueueSnapshot{}, ErrJobDeleted
	}
	return messageQueueSnapshotLocked(job), nil
}

func (s *serviceImpl) ListHomeQueuedMessages(scope ViewScope) []model.HomeQueuedMessage {
	items := make([]model.HomeQueuedMessage, 0)
	s.mu.RLock()
	for _, current := range s.jobs {
		if current.Deleted || !scope.Allows(current) {
			continue
		}
		for _, item := range current.MessageQueue {
			if !item.WaitForIdle || item.State == model.QueuedMessageStateProcessing {
				continue
			}
			message := item.DeepCopy()
			message.QuotaAccountKey = ""
			items = append(items, model.HomeQueuedMessage{
				JobID: current.ID, Message: message,
				Paused: current.MessageQueuePaused, PauseReason: current.MessageQueuePauseReason,
			})
		}
	}
	s.mu.RUnlock()
	slices.SortFunc(items, func(a, b model.HomeQueuedMessage) int {
		return cmp.Or(cmp.Compare(a.Message.CreatedAt, b.Message.CreatedAt), cmp.Compare(a.JobID, b.JobID), cmp.Compare(a.Message.ID, b.Message.ID))
	})
	return items
}

func (s *serviceImpl) DeleteQueuedMessage(ctx context.Context, jobID, clientMessageID string) (model.MessageQueueSnapshot, error) {
	lock := s.persistLock(jobID)
	lock.Lock()
	defer lock.Unlock()

	s.mu.Lock()
	job, ok := s.jobs[jobID]
	if !ok {
		s.mu.Unlock()
		return model.MessageQueueSnapshot{}, ErrJobNotFound
	}
	if job.Deleted {
		s.mu.Unlock()
		return model.MessageQueueSnapshot{}, ErrJobDeleted
	}
	index := -1
	for i := range job.MessageQueue {
		if job.MessageQueue[i].ID == clientMessageID {
			index = i
			break
		}
	}
	if index < 0 {
		receipt, exists := job.ClientMessageReceipts[clientMessageID]
		if exists && receipt.State == model.ClientMessageStateDeleted {
			snapshot := messageQueueSnapshotLocked(job)
			s.mu.Unlock()
			return snapshot, nil
		}
		s.mu.Unlock()
		if exists {
			return model.MessageQueueSnapshot{}, ErrQueuedMessageClaimed
		}
		return model.MessageQueueSnapshot{}, ErrQueuedMessageNotFound
	}
	if job.MessageQueue[index].State == model.QueuedMessageStateProcessing {
		s.mu.Unlock()
		return model.MessageQueueSnapshot{}, ErrQueuedMessageClaimed
	}

	previous := job.DeepCopy()
	item := job.MessageQueue[index]
	nextQueue := make([]model.QueuedJobMessage, 0, len(job.MessageQueue)-1)
	nextQueue = append(nextQueue, job.MessageQueue[:index]...)
	nextQueue = append(nextQueue, job.MessageQueue[index+1:]...)
	job.MessageQueue = nextQueue
	job.MessageQueueVersion++
	receipt := job.ClientMessageReceipts[clientMessageID]
	receipt.State = model.ClientMessageStateDeleted
	receipt.FinishedAt = s.nowMillis()
	job.ClientMessageReceipts[clientMessageID] = receipt
	if job.Status != model.JobStatusRunning && firstWaitingQueueIndex(job.MessageQueue) < 0 {
		job.MessageQueuePaused = false
		job.MessageQueuePauseReason = ""
	} else if index == 0 && item.State == model.QueuedMessageStateBlocked && job.MessageQueuePauseReason == model.MessageQueuePauseBlocked {
		job.MessageQueuePaused = false
		job.MessageQueuePauseReason = ""
	}
	// Deleting the last waiting message can release a finished turn's push.
	if job.Mode == model.JobModeInteractive && isTerminalJobStatus(job.Status) {
		completeTaskPushLocked(job, job.LastRunOutcome, job.FinishedAt)
	}
	job.UpdatedAt = time.Now()
	snapshot := messageQueueSnapshotLocked(job)
	s.mu.Unlock()
	if err := s.saveJobWithRetryUnderPersistLock(ctx, job, "message_queue_delete"); err != nil {
		s.mu.Lock()
		restoreMessageQueueState(job, previous)
		job.ActiveTaskPush = previous.ActiveTaskPush
		job.TaskPushResults = previous.TaskPushResults
		s.mu.Unlock()
		return model.MessageQueueSnapshot{}, err
	}
	s.publishMessageQueueChanged(jobID)
	if !snapshot.Paused {
		s.requestMessageQueueDispatch(jobID)
	}
	return snapshot, nil
}

func (s *serviceImpl) ContinueMessageQueue(ctx context.Context, jobID string) (model.MessageQueueSnapshot, error) {
	return s.continueMessageQueue(ctx, jobID, "")
}

func (s *serviceImpl) continueMessageQueue(ctx context.Context, jobID, onlyReason string) (model.MessageQueueSnapshot, error) {
	lock := s.persistLock(jobID)
	lock.Lock()
	s.mu.Lock()
	job, ok := s.jobs[jobID]
	if !ok {
		s.mu.Unlock()
		lock.Unlock()
		return model.MessageQueueSnapshot{}, ErrJobNotFound
	}
	if job.Deleted {
		s.mu.Unlock()
		lock.Unlock()
		return model.MessageQueueSnapshot{}, ErrJobDeleted
	}
	firstWaiting := firstWaitingQueueIndex(job.MessageQueue)
	if firstWaiting >= 0 && job.MessageQueue[firstWaiting].State == model.QueuedMessageStateBlocked {
		detail := job.MessageQueue[firstWaiting].Error
		s.mu.Unlock()
		lock.Unlock()
		return model.MessageQueueSnapshot{}, fmt.Errorf("%w: %s", ErrMessageQueueBlocked, detail)
	}
	if !job.MessageQueuePaused || onlyReason != "" && onlyReason != job.MessageQueuePauseReason {
		snapshot := messageQueueSnapshotLocked(job)
		s.mu.Unlock()
		lock.Unlock()
		s.requestMessageQueueDispatch(jobID)
		return snapshot, nil
	}
	previous := job.DeepCopy()
	job.MessageQueuePaused = false
	job.MessageQueuePauseReason = ""
	job.MessageQueueVersion++
	job.UpdatedAt = time.Now()
	snapshot := messageQueueSnapshotLocked(job)
	s.mu.Unlock()
	if err := s.saveJobWithRetryUnderPersistLock(ctx, job, "message_queue_continue"); err != nil {
		s.mu.Lock()
		restoreMessageQueueState(job, previous)
		s.mu.Unlock()
		lock.Unlock()
		return model.MessageQueueSnapshot{}, err
	}
	lock.Unlock()
	s.publishMessageQueueChanged(jobID)
	s.requestMessageQueueDispatch(jobID)
	return snapshot, nil
}

func (s *serviceImpl) PauseMessageQueueForStop(ctx context.Context, jobID string) (bool, error) {
	lock := s.persistLock(jobID)
	lock.Lock()
	s.mu.Lock()
	job, ok := s.jobs[jobID]
	if !ok {
		s.mu.Unlock()
		lock.Unlock()
		return false, ErrJobNotFound
	}
	if job.Deleted {
		s.mu.Unlock()
		lock.Unlock()
		return false, ErrJobDeleted
	}
	// Serialize the stop barrier with SubmitMessage. An idle Job with no
	// accepted work needs no persistent pause; if a submission won this lock
	// first, its running/queued state is visible here and is paused.
	if job.Status != model.JobStatusRunning && len(job.MessageQueue) == 0 {
		s.mu.Unlock()
		lock.Unlock()
		return false, nil
	}
	if job.MessageQueuePaused && job.MessageQueuePauseReason == model.MessageQueuePauseUserStopped {
		s.mu.Unlock()
		lock.Unlock()
		return true, nil
	}
	previous := job.DeepCopy()
	job.MessageQueuePaused = true
	job.MessageQueuePauseReason = model.MessageQueuePauseUserStopped
	job.MessageQueueVersion++
	job.UpdatedAt = time.Now()
	s.mu.Unlock()
	if err := s.saveJobWithRetryUnderPersistLock(ctx, job, "message_queue_pause"); err != nil {
		s.mu.Lock()
		restoreMessageQueueState(job, previous)
		s.mu.Unlock()
		lock.Unlock()
		return false, err
	}
	lock.Unlock()
	s.publishMessageQueueChanged(jobID)
	return true, nil
}

func pauseMessageQueueAfterFailureLocked(job *model.Job) bool {
	if job.Mode != model.JobModeInteractive || firstWaitingQueueIndex(job.MessageQueue) < 0 {
		return false
	}
	// An environment wait can resume automatically. A failed run needs confirmation.
	if job.MessageQueuePaused && job.MessageQueuePauseReason != model.MessageQueuePauseEnvironment {
		return false
	}
	job.MessageQueuePaused = true
	job.MessageQueuePauseReason = model.MessageQueuePauseRunFailed
	job.MessageQueueVersion++
	return true
}

func (s *serviceImpl) clearEmptyMessageQueuePause(ctx context.Context, jobID string) {
	lock := s.persistLock(jobID)
	lock.Lock()
	defer lock.Unlock()
	s.mu.Lock()
	job, ok := s.jobs[jobID]
	if !ok || !job.MessageQueuePaused || len(job.MessageQueue) > 0 {
		s.mu.Unlock()
		return
	}
	previous := job.DeepCopy()
	job.MessageQueuePaused = false
	job.MessageQueuePauseReason = ""
	job.MessageQueueVersion++
	job.UpdatedAt = time.Now()
	s.mu.Unlock()
	if err := s.saveJobWithRetryUnderPersistLock(ctx, job, "message_queue_clear_empty_pause"); err != nil {
		s.mu.Lock()
		restoreMessageQueueState(job, previous)
		s.mu.Unlock()
		logger.Errorf(ctx, "[job.queue] clear empty pause failed: jobId=%s err=%v", jobID, err)
		return
	}
	s.publishMessageQueueChanged(jobID)
}

func (s *serviceImpl) requestMessageQueueDispatch(jobID string) {
	if !s.claimMessageQueueDispatch(jobID) {
		return
	}

	safe.Go(context.Background(), func() {
		if !s.dispatchMessageQueueHead(jobID) {
			s.finishMessageQueueDispatch(jobID)
		}
	})
}

func (s *serviceImpl) claimMessageQueueDispatch(jobID string) bool {
	s.messageQueueDispatchMu.Lock()
	defer s.messageQueueDispatchMu.Unlock()
	if s.stopping {
		return false
	}
	if s.messageQueueDispatching == nil {
		s.messageQueueDispatching = make(map[string]bool)
	}
	if s.messageQueueDispatching[jobID] {
		return false
	}
	s.messageQueueDispatching[jobID] = true
	return true
}

func (s *serviceImpl) finishMessageQueueDispatch(jobID string) {
	s.messageQueueDispatchMu.Lock()
	delete(s.messageQueueDispatching, jobID)
	s.messageQueueDispatchMu.Unlock()

	s.messageQueueDispatcherMu.RLock()
	hasDispatcher := s.messageQueueDispatcher != nil
	s.messageQueueDispatcherMu.RUnlock()
	if !hasDispatcher {
		return
	}
	s.mu.RLock()
	ready := s.dispatchableMessageQueueHeadLocked(s.jobs[jobID], s.nowMillis()) >= 0
	s.mu.RUnlock()
	s.doneMu.Lock()
	_, previousRunStillExiting := s.dones[jobID]
	s.doneMu.Unlock()
	ready = ready && !previousRunStillExiting
	if ready {
		s.requestMessageQueueDispatch(jobID)
	}
}

func (s *serviceImpl) dispatchMessageQueueHead(jobID string) bool {
	s.messageQueueDispatcherMu.RLock()
	dispatcher := s.messageQueueDispatcher
	s.messageQueueDispatcherMu.RUnlock()
	if dispatcher == nil {
		return false
	}

	s.mu.RLock()
	job := s.jobs[jobID]
	firstWaiting := s.dispatchableMessageQueueHeadLocked(job, s.nowMillis())
	if firstWaiting < 0 {
		s.mu.RUnlock()
		return false
	}
	item := job.MessageQueue[firstWaiting].DeepCopy()
	s.mu.RUnlock()
	s.doneMu.Lock()
	_, previousRunStillExiting := s.dones[jobID]
	s.doneMu.Unlock()
	if previousRunStillExiting {
		return false
	}

	runner, opts, err := dispatcher(context.Background(), jobID, item)
	if err == nil {
		var result SendMessageResult
		result, err = s.SendMessage(context.Background(), jobID, runner, opts)
		if err == nil {
			return result.Started()
		}
		if errors.Is(err, ErrJobRunning) || errors.Is(err, ErrMessageQueueBlocked) {
			return false
		}
	}
	if err := s.updateQueueHeadAfterDispatchError(jobID, item.ID, err); err != nil {
		// Hold the dispatch claim until the retry so an unwritable store
		// cannot make an eligible queue spin continuously.
		time.AfterFunc(5*time.Second, func() { s.finishMessageQueueDispatch(jobID) })
		return true
	}
	return false
}

func (s *serviceImpl) readyMessageQueueHead(job *model.Job, now int64) int {
	if job == nil || job.Deleted || job.Mode != model.JobModeInteractive ||
		job.Status == model.JobStatusRunning || job.MessageQueuePaused || hasProcessingQueueItem(job.MessageQueue) {
		return -1
	}
	index := firstWaitingQueueIndex(job.MessageQueue)
	if index < 0 {
		return -1
	}
	item := &job.MessageQueue[index]
	if item.State != model.QueuedMessageStateQueued {
		return -1
	}
	if item.Wait == nil || item.Wait.NextCheckAt <= now {
		return index
	}
	if item.QuotaAccountKey == "" ||
		(item.Wait.Reason != model.MessageQueueWaitQuota && item.Wait.Reason != model.MessageQueueWaitAccount) {
		return -1
	}
	// Share a newer quota observation across chats. Dispatch still verifies the account and quota.
	s.messageQueueDispatcherMu.RLock()
	quotaRecovered := s.messageQueueQuotaRecovered
	s.messageQueueDispatcherMu.RUnlock()
	if quotaRecovered == nil || !quotaRecovered(model.QueuedMessageEnvironment(job, *item), item.QuotaAccountKey, item.UpdatedAt) {
		return -1
	}
	return index
}

func (s *serviceImpl) dispatchableMessageQueueHeadLocked(current *model.Job, now int64) int {
	index := s.readyMessageQueueHead(current, now)
	if index >= 0 {
		item := &current.MessageQueue[index]
		if item.WaitForIdle && !s.canStartIdleMessageLocked(current, item, now) {
			return -1
		}
	}
	return index
}

// Call with s.mu held, including when the queue item is claimed. The owner
// must be idle at the point the new run becomes visible to other dispatchers.
func (s *serviceImpl) canStartIdleMessageLocked(current *model.Job, item *model.QueuedJobMessage, now int64) bool {
	s.doneMu.Lock()
	for id := range s.dones {
		if running := s.jobs[id]; running != nil && running.OwnerID == current.OwnerID {
			s.doneMu.Unlock()
			return false
		}
	}
	s.doneMu.Unlock()

	for _, other := range s.jobs {
		if other == current || other.Deleted || other.OwnerID != current.OwnerID {
			continue
		}
		if other.Status == model.JobStatusRunning || other.Status == model.JobStatusPending && other.GraphRunID != "" {
			return false
		}
		if index := s.readyMessageQueueHead(other, now); index >= 0 {
			head := other.MessageQueue[index]
			if !head.WaitForIdle || head.CreatedAt < item.CreatedAt || head.CreatedAt == item.CreatedAt && other.ID < current.ID {
				return false
			}
		}
	}
	return true
}

func (s *serviceImpl) ResumeWaitingMessageQueues(ctx context.Context, ready func(string) bool) {
	s.mu.RLock()
	targets := make(map[string]string)
	var due []string
	now := s.nowMillis()
	for _, current := range s.jobs {
		if current.Deleted || len(current.MessageQueue) == 0 {
			continue
		}
		if current.MessageQueuePauseReason == model.MessageQueuePauseEnvironment {
			if index := firstWaitingQueueIndex(current.MessageQueue); index >= 0 {
				targets[current.ID] = model.QueuedMessageEnvironment(current, current.MessageQueue[index])
			}
		} else if index := s.dispatchableMessageQueueHeadLocked(current, now); index >= 0 {
			item := current.MessageQueue[index]
			if item.Wait != nil || item.WaitForIdle {
				due = append(due, current.ID)
			}
		}
	}
	s.mu.RUnlock()
	for jobID, environmentID := range targets {
		if ctx.Err() != nil {
			return
		}
		if ready(environmentID) {
			_, err := s.continueMessageQueue(ctx, jobID, model.MessageQueuePauseEnvironment)
			if err != nil {
				logger.Warnf(ctx, "[job.queue] resume environment queue jobId=%s: %v", jobID, err)
			}
		}
	}
	for _, jobID := range due {
		if ctx.Err() != nil {
			return
		}
		s.requestMessageQueueDispatch(jobID)
	}
}

func (s *serviceImpl) updateQueueHeadAfterDispatchError(jobID, clientMessageID string, cause error) error {
	lock := s.persistLock(jobID)
	lock.Lock()
	defer lock.Unlock()
	s.mu.Lock()
	job := s.jobs[jobID]
	firstWaiting := -1
	if job != nil {
		firstWaiting = firstWaitingQueueIndex(job.MessageQueue)
	}
	if job == nil || job.Deleted || job.MessageQueuePaused || firstWaiting < 0 || job.MessageQueue[firstWaiting].ID != clientMessageID {
		s.mu.Unlock()
		return nil
	}
	previous := job.DeepCopy()
	item := &job.MessageQueue[firstWaiting]
	job.MessageQueueVersion++
	var wait *MessageQueueWaitError
	switch {
	case errors.As(cause, &wait):
		setQueuedMessageWait(item, wait, s.nowMillis())
	case errors.Is(cause, ErrQueueEnvironmentWaiting):
		item.Error = cause.Error()
		item.UpdatedAt = s.nowMillis()
		job.MessageQueuePaused = true
		job.MessageQueuePauseReason = model.MessageQueuePauseEnvironment
	default:
		item.Error = cause.Error()
		item.UpdatedAt = s.nowMillis()
		item.Wait = nil
		job.MessageQueuePaused = true
		job.MessageQueuePauseReason = model.MessageQueuePauseBlocked
		item.State = model.QueuedMessageStateBlocked
		if receipt, ok := job.ClientMessageReceipts[clientMessageID]; ok {
			receipt.State = model.ClientMessageStateBlocked
			receipt.Error = cause.Error()
			job.ClientMessageReceipts[clientMessageID] = receipt
		}
	}
	s.mu.Unlock()
	if err := s.saveJobWithRetryUnderPersistLock(context.Background(), job, "message_queue_block"); err != nil {
		s.mu.Lock()
		restoreMessageQueueState(job, previous)
		s.mu.Unlock()
		logger.Errorf(context.Background(), "[job.queue] persist blocked item failed: jobId=%s messageId=%s err=%v", jobID, clientMessageID, err)
		return err
	}
	s.publishMessageQueueChanged(jobID)
	return nil
}

func (s *serviceImpl) completeClaimedQueueItem(ctx context.Context, jobID, clientMessageID string) {
	lock := s.persistLock(jobID)
	lock.Lock()
	defer lock.Unlock()
	s.mu.Lock()
	job := s.jobs[jobID]
	if job == nil {
		s.mu.Unlock()
		return
	}
	index := claimedQueueIndex(job, clientMessageID)
	if index < 0 {
		s.mu.Unlock()
		return
	}
	previous := job.DeepCopy()
	nextQueue := make([]model.QueuedJobMessage, 0, len(job.MessageQueue)-1)
	nextQueue = append(nextQueue, job.MessageQueue[:index]...)
	nextQueue = append(nextQueue, job.MessageQueue[index+1:]...)
	job.MessageQueue = nextQueue
	job.MessageQueueVersion++
	job.UpdatedAt = time.Now()
	s.mu.Unlock()
	if err := s.saveJobWithRetryUnderPersistLock(ctx, job, "message_queue_complete"); err != nil {
		s.mu.Lock()
		restoreMessageQueueState(job, previous)
		s.mu.Unlock()
		logger.Errorf(ctx, "[job.queue] remove completed item failed: jobId=%s messageId=%s err=%v", jobID, clientMessageID, err)
		return
	}
	s.publishMessageQueueChanged(jobID)
}

func claimedQueueIndex(job *model.Job, messageID string) int {
	for i := range job.MessageQueue {
		if job.MessageQueue[i].ID == messageID && job.MessageQueue[i].State == model.QueuedMessageStateProcessing {
			return i
		}
	}
	return -1
}

func queuedMessageOptions(message model.QueuedJobMessage) *SendMessageOptions {
	messages := make([]*chatmessage.Message, 0, len(message.Messages))
	for _, input := range message.Messages {
		messages = append(messages, input.ChatMessage())
	}
	var binding *model.AIProviderRuntimeBinding
	if message.AIProviderID != "" && message.AIProviderRevision != "" {
		binding = &model.AIProviderRuntimeBinding{AIProviderID: message.AIProviderID, Revision: message.AIProviderRevision}
	}
	return &SendMessageOptions{
		SessionID: message.SessionID, IdempotencySessionID: message.SessionID, ClientMessageID: message.ID,
		ResumeSession: message.ResumeSession,
		Messages:      messages, AIProviderType: message.AIProviderType, AIProviderBinding: binding, ModelID: message.ModelID,
		EnvironmentID: message.EnvironmentID, Workdir: message.Workdir,
		ACPMode: message.ACPMode, ACPThoughtLevel: message.ACPThoughtLevel, FromMessageQueue: true, WaitForIdle: message.WaitForIdle,
	}
}

func firstWaitingQueueIndex(items []model.QueuedJobMessage) int {
	for i := range items {
		if items[i].State != model.QueuedMessageStateProcessing {
			return i
		}
	}
	return -1
}

func hasProcessingQueueItem(items []model.QueuedJobMessage) bool {
	for i := range items {
		if items[i].State == model.QueuedMessageStateProcessing {
			return true
		}
	}
	return false
}

func messageQueueSnapshotLocked(job *model.Job) model.MessageQueueSnapshot {
	copyJob := job.DeepCopy()
	items := make([]model.QueuedJobMessage, 0, len(copyJob.MessageQueue))
	var active *model.QueuedJobMessage
	for i := range copyJob.MessageQueue {
		item := copyJob.MessageQueue[i]
		item.QuotaAccountKey = ""
		if item.State == model.QueuedMessageStateProcessing {
			activeItem := item
			if receipt := copyJob.ClientMessageReceipts[item.ID]; receipt.SessionID != "" {
				activeItem.SessionID = receipt.SessionID
			}
			active = &activeItem
			continue
		}
		items = append(items, item)
	}
	if items == nil {
		items = []model.QueuedJobMessage{}
	}
	var activeStartedAt int64
	if active != nil {
		activeStartedAt = job.StartedAt
	}
	return model.MessageQueueSnapshot{
		JobID: job.ID, Version: job.MessageQueueVersion, Paused: job.MessageQueuePaused, PauseReason: job.MessageQueuePauseReason,
		WillContinue: job.Status == model.JobStatusRunning || (!job.MessageQueuePaused && len(items) > 0 && items[0].Wait == nil && !items[0].WaitForIdle), Active: active, Items: items,
		ActiveStartedAt: activeStartedAt,
	}
}

func restoreMessageQueueState(job, previous *model.Job) {
	job.MessageQueue = previous.MessageQueue
	job.MessageQueueVersion = previous.MessageQueueVersion
	job.MessageQueuePaused = previous.MessageQueuePaused
	job.MessageQueuePauseReason = previous.MessageQueuePauseReason
	job.ClientMessageReceipts = previous.ClientMessageReceipts
	job.ActiveClientMessageID = previous.ActiveClientMessageID
	job.UpdatedAt = previous.UpdatedAt
}

func (s *serviceImpl) publishMessageQueueChanged(jobID string) {
	snapshot, err := s.MessageQueue(jobID)
	if err != nil {
		return
	}
	s.Publish(jobID, &model.CustomEvent{
		BaseEvent: model.BaseEvent{Type: model.EventTypeCustom, JobID: jobID, Timestamp: s.nowMillis()},
		Name:      "message_queue_changed",
		Value:     map[string]any{"jobId": snapshot.JobID, "version": snapshot.Version},
	})
}
