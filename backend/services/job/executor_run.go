package job

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/pkg/safe"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

// SendMessage starts a turn in an existing job. Interactive jobs take the
// outcome of each turn as their terminal status. Discussion turns on Graph
// jobs restore the workflow status when the turn ends.
func (s *serviceImpl) SendMessage(ctx context.Context, jobID string, runner JobRunner, opts *SendMessageOptions) (SendMessageResult, error) {
	var result SendMessageResult
	if runner == nil {
		return result, fmt.Errorf("job runner is required")
	}
	asyncStarted := false
	if prepared, ok := runner.(PreparedExecutionReleaser); ok {
		defer func() {
			if !asyncStarted {
				prepared.ReleasePreparedExecution()
			}
		}()
	}
	// Validate before modifying any state to avoid leaving the job in Running
	// status if validation fails.
	if len(opts.getMessages()) == 0 {
		return result, ErrEmptyMessage
	}
	payloadHash, err := clientMessagePayloadHash(opts)
	if err != nil {
		return result, err
	}

	// Hold the persist shard across check→flip→persist so a concurrent
	// targeted mutator cannot interleave a stale snapshot over the fresh
	// Running state we set here.
	lock := s.persistLock(jobID)
	lock.Lock()
	locked := true
	defer func() {
		if locked {
			lock.Unlock()
		}
	}()

	s.mu.Lock()
	job, ok := s.jobs[jobID]
	if !ok {
		s.mu.Unlock()
		return result, ErrJobNotFound
	}
	if job.Deleted {
		s.mu.Unlock()
		return result, ErrJobDeleted
	}
	if opts.ClientMessageID != "" {
		if _, exists := job.CommandReceipts[opts.ClientMessageID]; exists {
			s.mu.Unlock()
			return result, fmt.Errorf("%w: %q was used for a slash command", ErrClientMessageIDConflict, opts.ClientMessageID)
		}
		if receipt, exists := job.ClientMessageReceipts[opts.ClientMessageID]; exists {
			if receipt.PayloadHash != payloadHash {
				s.mu.Unlock()
				return result, fmt.Errorf("%w: %q", ErrClientMessageIDConflict, opts.ClientMessageID)
			}
			if receipt.State != model.ClientMessageStateQueued {
				s.mu.Unlock()
				return duplicateSendMessageResult(opts.ClientMessageID, receipt), nil
			}
		}
	}
	_, discussingGraph := s.interactivePriorStatus[jobID]
	if job.Status == model.JobStatusRunning || discussingGraph {
		s.mu.Unlock()
		return result, ErrJobRunning
	}
	runOpts := *opts
	if resolver, ok := runner.(InteractiveSessionResolver); ok && job.Mode == model.JobModeInteractive && !opts.QuotaContinuation {
		targetSessionID := job.LatestSessionID()
		if opts.ResumeSession {
			targetSessionID = opts.IdempotencySessionID
			if targetSessionID == "" || !slices.Contains(job.SessionIDs, targetSessionID) {
				s.mu.Unlock()
				return result, fmt.Errorf("session %q does not belong to job %q", targetSessionID, jobID)
			}
		}
		// The persist lock serializes turns while the resolver reads session
		// metadata. Release the shared Job mutex during that read.
		s.mu.Unlock()
		runOpts.SessionID, err = resolver.ResolveInteractiveSession(ctx, jobID, targetSessionID, opts.AIProviderBinding)
		if err != nil {
			return result, err
		}
		if opts.ResumeSession && runOpts.SessionID != targetSessionID {
			return result, fmt.Errorf("cannot resume session %q with its original execution settings", targetSessionID)
		}
		s.mu.Lock()
	}

	prevRunState := snapshotRunStateLocked(job)
	actorID := opts.ActorID
	queuedClaim := false
	if opts.ClientMessageID != "" {
		if receipt, exists := job.ClientMessageReceipts[opts.ClientMessageID]; exists && receipt.State == model.ClientMessageStateQueued {
			queueIndex := firstWaitingQueueIndex(job.MessageQueue)
			if job.MessageQueuePaused || queueIndex < 0 || job.MessageQueue[queueIndex].ID != opts.ClientMessageID {
				s.mu.Unlock()
				return result, ErrMessageQueueBlocked
			}
			item := &job.MessageQueue[queueIndex]
			if item.WaitForIdle && !s.canStartIdleMessageLocked(job, item, s.nowMillis()) {
				s.mu.Unlock()
				return result, ErrJobRunning
			}
			job.MessageQueue[queueIndex].State = model.QueuedMessageStateProcessing
			job.MessageQueue[queueIndex].UpdatedAt = s.nowMillis()
			job.MessageQueue[queueIndex].Wait = nil
			job.MessageQueue[queueIndex].Error = ""
			actorID = job.MessageQueue[queueIndex].ActorID
			job.MessageQueueVersion++
			queuedClaim = true
		}
	}
	priorStatus := job.Status
	isGraph := job.Mode == model.JobModeGraph
	if job.Mode == model.JobModeInteractive && runOpts.SessionID != "" &&
		runOpts.SessionID != job.LatestSessionID() && slices.Contains(job.SessionIDs, runOpts.SessionID) {
		if len(job.SessionTimeline) == 0 {
			job.SessionTimeline = slices.Clone(job.OrderedSessions())
		}
		job.SessionTimeline = append(job.SessionTimeline, runOpts.SessionID)
	}
	job.Status = model.JobStatusRunning
	job.StartedAt = s.nowMillis()
	job.FinishedAt = 0
	job.TurnDurationPending = true
	job.LastRunOutcome = ""
	if s.taskPushSink != nil {
		job.ActiveTaskPush = model.NewTaskPushEvent(actorID, job.ID, runOpts.SessionID, "")
	}
	if opts.ClientMessageID != "" {
		if job.ClientMessageReceipts == nil {
			job.ClientMessageReceipts = make(map[string]model.ClientMessageReceipt)
		}
		acceptedAt := job.StartedAt
		if queuedReceipt, exists := job.ClientMessageReceipts[opts.ClientMessageID]; exists && queuedReceipt.AcceptedAt > 0 {
			acceptedAt = queuedReceipt.AcceptedAt
		}
		receipt := model.ClientMessageReceipt{
			State:       model.ClientMessageStateProcessing,
			PayloadHash: payloadHash,
			AcceptedAt:  acceptedAt,
			SessionID:   runOpts.SessionID,
		}
		job.ClientMessageReceipts[opts.ClientMessageID] = receipt
		job.ActiveClientMessageID = opts.ClientMessageID
		result = SendMessageResult{
			Disposition: SendMessageStarted,
			Receipt:     newMessageReceipt(opts.ClientMessageID, receipt),
		}
	} else {
		result.Disposition = SendMessageStarted
	}
	startCtx := lifecycleStartContext{
		action:      jobRunActionSendMessage,
		priorStatus: priorStatus,
		scheduleID:  job.ScheduleID,
	}
	// Register cancel/done before releasing s.mu so they exist the instant
	// Status=running is observable: observers read status under s.mu (Get) and
	// only then act on it — a Stop that sees running is guaranteed to find the
	// cancel entry. prepareRunResources takes only the cancel/done mutexes
	// (never s.mu), so calling it here cannot deadlock. It must still precede
	// saveJobWithRetryUnderPersistLock so the persist-window race fix stays
	// intact.
	if queuedClaim {
		// Queue preparation may have spent time reading quota. Serialize
		// registration with StopAll so it also sees a just-admitted turn.
		s.messageQueueDispatchMu.Lock()
		if s.stopping {
			s.messageQueueDispatchMu.Unlock()
			restoreRunStateLocked(job, prevRunState)
			s.mu.Unlock()
			return SendMessageResult{}, ErrMessageQueueBlocked
		}
	}
	res := s.prepareRunResources(job.ID, opts.TimeoutMinutes)
	if queuedClaim {
		s.messageQueueDispatchMu.Unlock()
	}
	s.mu.Unlock()
	if err := s.saveJobWithRetryUnderPersistLock(ctx, job, jobRunActionSendMessageStart); err != nil {
		s.abortRunResources(job.ID, res)
		s.restoreRunStateAfterPersistFailure(ctx, job, prevRunState, jobRunActionSendMessageStart, err)
		return SendMessageResult{}, err
	}
	// SendMessage reuses the existing buffer. If the job already reached a
	// terminal status, MarkTerminal disabled GC; flip it back so the
	// interactive run's events get reclaimed.
	s.bus.resumeGC(job.ID)
	if isGraph {
		s.setInteractivePriorStatus(job.ID, priorStatus)
	}

	logLifecycleStart(ctx, job.ID, startCtx)
	lock.Unlock()
	locked = false

	safe.Go(ctx, func() {
		defer func() {
			s.cleanupDone(job.ID, res.done)
			if opts.FromMessageQueue {
				s.completeClaimedQueueItem(context.Background(), job.ID, opts.ClientMessageID)
				s.clearEmptyMessageQueuePause(context.Background(), job.ID)
				s.finishMessageQueueDispatch(job.ID)
			} else {
				s.clearEmptyMessageQueuePause(context.Background(), job.ID)
				s.requestMessageQueueDispatch(job.ID)
			}
		}()
		s.runInteractive(res.ctx, job, runner, &runOpts, res.entry)
	})
	asyncStarted = true
	if queuedClaim {
		s.publishMessageQueueChanged(job.ID)
	}
	return result, nil
}

func clientMessagePayloadHash(opts *SendMessageOptions) (string, error) {
	if opts == nil || opts.ClientMessageID == "" {
		return "", nil
	}
	payload := struct {
		SessionID       string                     `json:"sessionId,omitempty"`
		ResumeSession   bool                       `json:"resumeSession,omitempty"`
		Messages        []clientMessagePayloadPart `json:"messages"`
		AIProviderType  string                     `json:"aiProviderType,omitempty"`
		ModelID         string                     `json:"modelId,omitempty"`
		ACPMode         string                     `json:"acpMode,omitempty"`
		ACPThoughtLevel string                     `json:"acpThoughtLevel,omitempty"`
		EnvironmentID   string                     `json:"environmentId,omitempty"`
		Workdir         string                     `json:"workdir,omitempty"`
		WaitForIdle     bool                       `json:"waitForIdle,omitempty"`
	}{
		SessionID:       opts.IdempotencySessionID,
		ResumeSession:   opts.ResumeSession,
		AIProviderType:  opts.AIProviderType,
		ModelID:         opts.ModelID,
		ACPMode:         opts.ACPMode,
		ACPThoughtLevel: opts.ACPThoughtLevel,
		EnvironmentID:   opts.EnvironmentID,
		Workdir:         opts.Workdir,
		WaitForIdle:     opts.WaitForIdle,
	}
	for _, message := range opts.Messages {
		if message == nil {
			payload.Messages = append(payload.Messages, clientMessagePayloadPart{})
			continue
		}
		replyTo, _ := message.Extra[msgextra.KeyReplyTo].(string)
		replyToSessionID, _ := message.Extra[msgextra.KeyReplyToSessionID].(string)
		payload.Messages = append(payload.Messages, clientMessagePayloadPart{
			Role:                  message.Role,
			Content:               message.Content,
			MultiContent:          message.MultiContent,
			UserInputMultiContent: message.UserInputMultiContent,
			ReplyTo:               replyTo,
			ReplyToSessionID:      replyToSessionID,
		})
	}
	data, err := model.MarshalProviderFingerprint(payload)
	if err != nil {
		return "", fmt.Errorf("hash clientMessageId payload: %w", err)
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}

type clientMessagePayloadPart struct {
	Role                  chatmessage.Role        `json:"role"`
	Content               string                  `json:"content,omitempty"`
	MultiContent          []json.RawMessage       `json:"multiContent,omitempty"`
	UserInputMultiContent []chatmessage.InputPart `json:"userInputMultiContent,omitempty"`
	ReplyTo               string                  `json:"replyTo,omitempty"`
	ReplyToSessionID      string                  `json:"replyToSessionId,omitempty"`
}

func newMessageReceipt(clientMessageID string, receipt model.ClientMessageReceipt) MessageReceipt {
	return MessageReceipt{
		ClientMessageID: clientMessageID,
		State:           receipt.State,
		AcceptedAt:      receipt.AcceptedAt,
		FinishedAt:      receipt.FinishedAt,
		SessionID:       receipt.SessionID,
		Error:           receipt.Error,
	}
}

func duplicateSendMessageResult(clientMessageID string, receipt model.ClientMessageReceipt) SendMessageResult {
	return SendMessageResult{
		Disposition: SendMessageDuplicate,
		Receipt:     newMessageReceipt(clientMessageID, receipt),
	}
}

// runInteractive executes one turn in an existing or newly created session.
func (s *serviceImpl) runInteractive(ctx context.Context, job *model.Job, runner JobRunner, opts *SendMessageOptions, cancelEntry *cancelEntry) {
	if prepared, ok := runner.(PreparedExecutionReleaser); ok {
		defer prepared.ReleasePreparedExecution()
	}
	defer s.clearCancel(job.ID, cancelEntry)
	var round interactiveRound
	defer func() {
		if resolver, ok := runner.(SessionLocationResolver); ok {
			round.environmentID, round.workdir = resolver.SessionLocation(round.sessionID)
		}
		s.fireEndHook(ctx, job, round)
	}()
	defer s.recoverRunPanic(ctx, job, jobRunSourceInteractive, &round.terminal)

	logger.Debugf(ctx, "[interactive] start: jobId=%s", job.ID)
	if preparer, ok := runner.(AcceptedMessagePreparer); ok {
		if err := preparer.PrepareAcceptedMessage(ctx, job.ID, opts.SessionID); err != nil {
			logger.Errorf(ctx, "[interactive] prepare accepted message failed: jobId=%s err=%v", job.ID, err)
			round.terminal = s.failJob(ctx, job, err.Error())
			return
		}
	}

	// Publish JOB_STARTED so other SSE subscribers (e.g. another tab watching
	// this job) see the run re-enter Running. SendMessage already persisted
	// Status=running + StartedAt before reaching here, so the §1.4 "state
	// before publish" contract holds.
	s.publishJobStarted(job)

	sessionID := opts.SessionID
	if sessionID == "" {
		config := model.SessionOverrides{
			AIProviderType:    opts.AIProviderType,
			AIProviderBinding: opts.AIProviderBinding,
			ModelID:           opts.ModelID,
			ACPMode:           opts.ACPMode,
			ACPThoughtLevel:   opts.ACPThoughtLevel,
		}
		s.mu.RLock()
		if job.Mode == model.JobModeInteractive {
			config.CarryConversationContext = len(job.SessionIDs) > 0 && (opts.AIProviderBinding != nil || opts.AIProviderType != "")
			if len(job.SessionIDs) == 0 && opts.AIProviderType == "" {
				config.AIProviderType = job.InitialAIProviderID
				config.ModelID = cmp.Or(opts.ModelID, job.FirstModelID)
				config.ACPMode = cmp.Or(opts.ACPMode, job.InitialACPMode)
				config.ACPThoughtLevel = cmp.Or(opts.ACPThoughtLevel, job.InitialACPThoughtLevel)
			} else if len(job.SessionIDs) == 0 && opts.AIProviderType == job.InitialAIProviderID {
				// The composer repeats the provider on the first message. Keep
				// the mode chosen at job creation (e.g. Manus execution device).
				config.ACPMode = cmp.Or(opts.ACPMode, job.InitialACPMode)
			}
		}
		s.mu.RUnlock()
		sid, err := s.initAndAttachSession(ctx, job, runner, &config)
		if err != nil {
			logger.Errorf(ctx, "[interactive] init session failed: jobId=%s err=%v", job.ID, err)
			// Interactive runs never write Progress.Results — failJob persists
			// the error on Progress.LastError and publishes JOB_FAILED.
			round.terminal = s.failJob(ctx, job, err.Error())
			return
		}
		sessionID = sid
	}
	round.sessionID = sessionID

	// Extract the user message text so executeAIProviderTurn can publish RUN_STARTED /
	// RunOutcome for the round.
	msg := opts.Messages[0].Content
	if msg == "" && len(opts.Messages[0].UserInputMultiContent) > 0 {
		for _, part := range opts.Messages[0].UserInputMultiContent {
			if part.Text != "" {
				msg = part.Text
				break
			}
		}
	}

	assistantText, err := s.executeAIProviderTurn(ctx, job, runner, msg, sessionID, opts)
	round.assistantText = assistantText
	switch {
	case ctx.Err() != nil && (err == nil || isInterruptedRun(err)):
		round.terminal = s.stopJob(ctx, job)
	case err != nil:
		round.terminal = s.failInteractiveTurn(ctx, job, opts, sessionID, err)
	default:
		round.terminal = s.finishJob(ctx, job)
	}
}

func (s *serviceImpl) publishJobStarted(job *model.Job) {
	s.mu.RLock()
	startedAt := job.StartedAt
	s.mu.RUnlock()
	s.Publish(job.ID, &model.JobStartedEvent{
		BaseEvent: model.BaseEvent{Type: model.EventTypeJobStarted, JobID: job.ID, Timestamp: startedAt},
	})
}

func (s *serviceImpl) initAndAttachSession(ctx context.Context, job *model.Job, runner JobRunner, overrides *model.SessionOverrides) (string, error) {
	sid, err := runner.InitSession(ctx, job.ID, overrides)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	firstSession := len(job.SessionIDs) == 0
	job.SessionIDs = append(job.SessionIDs, sid)
	if job.Mode == model.JobModeInteractive && len(job.SessionTimeline) > 0 {
		job.SessionTimeline = append(job.SessionTimeline, sid)
	}
	if receipt, ok := job.ClientMessageReceipts[job.ActiveClientMessageID]; ok {
		receipt.SessionID = sid
		job.ClientMessageReceipts[job.ActiveClientMessageID] = receipt
	}
	if firstSession && job.FirstModelID == "" && overrides != nil && overrides.ModelID != "" {
		job.FirstModelID = overrides.ModelID
	}
	s.mu.Unlock()
	if err := s.saveJobWithRetry(ctx, job, jobPersistActionAttachSession); err != nil {
		s.recordPersistWarning(ctx, job, jobPersistActionAttachSession, err)
	}
	return sid, nil
}

// ensureProgress guarantees job.Progress is non-nil so other code paths can
// dereference it without per-call nil guards.
//
// Callers must invoke this only at the boundary where a *model.Job enters
// s.jobs (load on startup, Create) — runtime paths assume the invariant.
func ensureProgress(job *model.Job) {
	if job == nil || job.Progress != nil {
		return
	}
	job.Progress = &model.JobProgress{}
}
