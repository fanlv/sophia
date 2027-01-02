package model

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"slices"
	"time"

	"github.com/fanlv/sophia/backend/types/consts"
)

type JobStatus string

const (
	JobStatusPending   JobStatus = "pending"
	JobStatusRunning   JobStatus = "running"
	JobStatusCompleted JobStatus = "completed"
	JobStatusFailed    JobStatus = "failed"
	JobStatusStopped   JobStatus = "stopped"
)

type JobMode string

const (
	JobModeInteractive JobMode = "interactive"
	JobModeGraph       JobMode = "graph"
)

// ClientMessageState records the durable disposition of one idempotent
// interactive message submission. A processing receipt is written before the
// AI Provider goroutine starts. Once written, the same clientMessageId is never
// executed again; callers that intentionally retry a failed/stopped message
// must submit it with a new ID.
type ClientMessageState string

const (
	ClientMessageStateQueued      ClientMessageState = "queued"
	ClientMessageStateBlocked     ClientMessageState = "blocked"
	ClientMessageStateProcessing  ClientMessageState = "processing"
	ClientMessageStateCompleted   ClientMessageState = "completed"
	ClientMessageStateFailed      ClientMessageState = "failed"
	ClientMessageStateStopped     ClientMessageState = "stopped"
	ClientMessageStateInterrupted ClientMessageState = "interrupted"
	ClientMessageStateDeleted     ClientMessageState = "deleted"
)

// ClientMessageReceipt is the persistent idempotency record for a
// clientMessageId. PayloadHash prevents one key from silently being reused for
// a different logical request.
type ClientMessageReceipt struct {
	State       ClientMessageState `json:"state"`
	PayloadHash string             `json:"payloadHash"`
	AcceptedAt  int64              `json:"acceptedAt"`
	FinishedAt  int64              `json:"finishedAt,omitempty"`
	SessionID   string             `json:"sessionId,omitempty"`
	Error       string             `json:"error,omitempty"`
}

type QueuedMessageState string

const (
	QueuedMessageStateQueued     QueuedMessageState = "queued"
	QueuedMessageStateBlocked    QueuedMessageState = "blocked"
	QueuedMessageStateProcessing QueuedMessageState = "processing"
)

const (
	MessageQueuePauseUserStopped = "user_stopped"
	MessageQueuePauseRunFailed   = "run_failed"
	MessageQueuePauseBlocked     = "blocked"
	MessageQueuePauseEnvironment = "environment_waiting"
)

const (
	MessageQueueWaitQuota         = "quota_waiting"
	MessageQueueWaitAccount       = "quota_account_waiting"
	MessageQueueWaitDispatch      = "quota_dispatch_waiting"
	MessageQueueQuotaContinuation = "quota_continuation"
)

type QueuedMessageWait struct {
	Reason      string `json:"reason"`
	NextCheckAt int64  `json:"nextCheckAt"`
	ResetAt     int64  `json:"resetAt,omitempty"`
}

// QueuedJobMessage is a durable, not-yet-started interactive message. It is
// hidden from ordinary Job JSON and exposed only through the queue API.
type QueuedJobMessage struct {
	ID                  string             `json:"id"`
	Messages            []RequestMessage   `json:"messages"`
	SessionID           string             `json:"sessionId,omitempty"`
	ResumeSession       bool               `json:"resumeSession,omitempty"`
	AIProviderType      string             `json:"aiProviderType,omitempty"`
	AIProviderID        string             `json:"aiProviderId,omitempty"`
	AIProviderRevision  string             `json:"aiProviderRevision,omitempty"`
	ModelID             string             `json:"modelId,omitempty"`
	ACPMode             string             `json:"acpMode,omitempty"`
	ACPThoughtLevel     string             `json:"acpThoughtLevel,omitempty"`
	EnvironmentID       string             `json:"environmentId,omitempty"`
	Workdir             string             `json:"workdir,omitempty"`
	TargetEnvironmentID string             `json:"targetEnvironmentId,omitempty"`
	TargetWorkdir       string             `json:"targetWorkdir,omitempty"`
	BypassCommand       bool               `json:"bypassCommand,omitempty"`
	WaitForIdle         bool               `json:"waitForIdle,omitempty"`
	Source              string             `json:"source,omitempty"`
	ActorID             string             `json:"actorId,omitempty"`
	State               QueuedMessageState `json:"state"`
	Error               string             `json:"error,omitempty"`
	Wait                *QueuedMessageWait `json:"wait,omitempty"`
	QuotaAccountKey     string             `json:"quotaAccountKey,omitempty"`
	CreatedAt           int64              `json:"createdAt"`
	UpdatedAt           int64              `json:"updatedAt"`
}

func (message QueuedJobMessage) DeepCopy() QueuedJobMessage {
	copyMessage := message
	if message.Wait != nil {
		wait := *message.Wait
		copyMessage.Wait = &wait
	}
	copyMessage.Messages = slices.Clone(message.Messages)
	for i := range copyMessage.Messages {
		copyMessage.Messages[i].ImageUrls = slices.Clone(message.Messages[i].ImageUrls)
		copyMessage.Messages[i].FileAttachments = slices.Clone(message.Messages[i].FileAttachments)
	}
	return copyMessage
}

type HomeQueuedMessage struct {
	JobID       string           `json:"jobId"`
	Message     QueuedJobMessage `json:"message"`
	Paused      bool             `json:"paused,omitempty"`
	PauseReason string           `json:"pauseReason,omitempty"`
}

type MessageQueueSnapshot struct {
	JobID           string             `json:"jobId"`
	Version         int64              `json:"version"`
	Paused          bool               `json:"paused"`
	PauseReason     string             `json:"pauseReason,omitempty"`
	WillContinue    bool               `json:"willContinue"`
	Active          *QueuedJobMessage  `json:"active,omitempty"`
	ActiveStartedAt int64              `json:"activeStartedAt,omitempty"`
	Items           []QueuedJobMessage `json:"items"`
}

func QueuedMessageEnvironment(j *Job, message QueuedJobMessage) string {
	if message.TargetEnvironmentID != "" {
		return message.TargetEnvironmentID
	}
	return ExecutionEnvironmentID(j.EnvironmentID)
}

// CommandReceipt records a completed slash-command dispatch. Commands use a
// separate receipt type because they execute synchronously and must never leave
// an AI Provider-style processing receipt behind. Event is persisted so retries can
// replay the original response without repeating side effects.
type CommandReceipt struct {
	PayloadHash string                     `json:"payloadHash"`
	Event       *CommandSystemMessageEvent `json:"event"`
}

// Job represents a single execution unit: an interactive chat or graph run.
//
// # Field ownership model
//
// The in-memory *Job pointer is shared between the handler goroutine and the
// run goroutine. To prevent data races, fields are split by ownership
// and ALL access MUST be protected by service.mu:
//
// Immutable after creation (safe to read without lock):
//
//	ID, AgentID, CreatedAt, ScheduleID, TimeoutMinutes, InitialAIProviderID,
//	InitialACPMode, InitialACPThoughtLevel
//
// Handler-owned (written by handler through targeted service mutators):
//
//	Title, Mode, Workdir, ShareToken, ShareShowAgentName, Deleted, PinnedAt, UpdatedAt
//
// Run-owned (written by the run goroutine):
//
//	Status, StartedAt, FinishedAt, GraphRunID, Progress, SessionIDs, SessionTimeline
//
// Creation-initialized and service-maintained state:
//
//	FirstModelID, ActiveClientMessageID, ClientMessageReceipts, CommandReceipts,
//	CreationClientMessageID, CreationPayloadHash
type Job struct {
	// --- Immutable after creation ---
	ID        string    `json:"id"`
	OwnerID   string    `json:"-"`
	CreatedAt time.Time `json:"createdAt"`
	GroupChat bool      `json:"groupChat,omitempty"`

	// --- Handler-owned ---
	Title      string    `json:"title"`
	UpdatedAt  time.Time `json:"updatedAt"`
	Deleted    bool      `json:"deleted,omitempty"`
	PinnedAt   int64     `json:"pinnedAt,omitempty"` // unix ms; 0 means not pinned
	Mode       JobMode   `json:"mode"`
	Workdir    string    `json:"workdir,omitempty"`
	ShareToken string    `json:"shareToken,omitempty"`
	// ShareShowAgentName controls whether the public share projection may
	// include the agent's display name. It never permits the agent ID
	// or workdir to leave the authenticated API.
	ShareShowAgentName       bool   `json:"shareShowAgentName,omitempty"`
	TitleManuallySet         bool   `json:"titleManuallySet,omitempty"`
	TitleGenerationError     string `json:"titleGenerationError,omitempty"`
	TitleGenerationRetriedAt int64  `json:"titleGenerationRetriedAt,omitempty"` // unix ms of the last failed retry

	// --- Immutable after creation ---
	AgentID                string           `json:"agentId"`
	EnvironmentID          string           `json:"environmentId,omitempty"`
	AgentBindingVersion    uint64           `json:"agentBindingVersion,omitempty"`
	Agent                  JobAgentIdentity `json:"agent,omitzero"`
	AgentInstructionsAsset string           `json:"-"`
	ManusProjectID         string           `json:"-"`
	ScheduleID             string           `json:"scheduleId,omitempty"`
	TimeoutMinutes         int              `json:"timeoutMinutes,omitempty"`
	// Initial* preserves the configuration chosen when an interactive Job is
	// created. A Job has no Session yet at that point, so session metadata cannot
	// recover these values for list rendering or the first send after a client
	// reload. Once a Session exists, its metadata remains authoritative.
	InitialAIProviderID    string `json:"initialAIProviderId,omitempty"`
	InitialACPMode         string `json:"initialAcpMode,omitempty"`
	InitialACPThoughtLevel string `json:"initialAcpThoughtLevel,omitempty"`

	// --- Run-owned ---
	Status     JobStatus `json:"status"`
	StartedAt  int64     `json:"startedAt,omitempty"`  // unix ms; set when execution begins
	FinishedAt int64     `json:"finishedAt,omitempty"` // unix ms; set when terminal state reached
	// TotalTurnDurationMs is the persisted sum of every interactive turn's
	// server-side wall-clock duration. The active turn is excluded until it
	// reaches a terminal state.
	TotalTurnDurationMs int64          `json:"totalTurnDurationMs"`
	GraphRunID          string         `json:"graphRunId,omitempty"`
	GraphStatus         GraphRunStatus `json:"graphStatus,omitempty"`
	SessionIDs          []string       `json:"sessionIds"`
	// SessionTimeline records session switches once an interactive Job returns
	// to a previously used session. Unlike SessionIDs it can contain repeats.
	SessionTimeline []string `json:"sessionTimeline,omitempty"`
	// GraphSessionIDs lists the sessions opened by AI Provider nodes of this job's
	// graph run, kept separate from SessionIDs so they never pollute the
	// interactive conversation order or the session count. It is an authorization
	// whitelist: an interactive message may target any session in here so a
	// user can keep chatting in a finished graph node's session after the run
	// stops. Graph nodes run concurrently, so order here is non-linear and must
	// not be read as an iteration sequence.
	GraphSessionIDs []string     `json:"graphSessionIds,omitempty"`
	Progress        *JobProgress `json:"progress,omitempty"`

	// LastRunOutcome records the result of the most recent conversation turn.
	// In a Graph job this is the discussion outcome, while Status represents
	// the workflow. Clients use LastRunOutcome to recover missed turn events.
	LastRunOutcome RunOutcome `json:"lastRunOutcome,omitempty"`

	HomeChatCompletion HomeChatCompletion `json:"-"`

	// Idempotency metadata is persisted by repository.JobRepo but hidden from
	// ordinary/public Job JSON responses. Message receipts provide durable
	// at-most-once AI Provider execution; command receipts replay synchronous command
	// results; creation fields make downstream actions such as /new retry-safe.
	ActiveClientMessageID   string                          `json:"-"`
	TurnDurationPending     bool                            `json:"-"`
	ClientMessageReceipts   map[string]ClientMessageReceipt `json:"-"`
	CommandReceipts         map[string]CommandReceipt       `json:"-"`
	MessageQueue            []QueuedJobMessage              `json:"-"`
	MessageQueueVersion     int64                           `json:"-"`
	MessageQueuePaused      bool                            `json:"-"`
	MessageQueuePauseReason string                          `json:"-"`
	CreationClientMessageID string                          `json:"-"`
	CreationPayloadHash     string                          `json:"-"`
	ActiveTaskPush          *TaskPushEvent                  `json:"-"`
	TaskPushResults         []TaskPushEvent                 `json:"-"`

	// FirstModelID initially records the model selected for an empty interactive
	// Job, then represents the first non-deleted session's ModelID for listing.
	// Denormalized on the write path so JobList does not
	// need to open every session file (avoids an O(jobs * sessions) I/O hit
	// on the list endpoint). An empty value means "not cached yet" — the
	// lister may lazily fill it and persist.
	FirstModelID string `json:"firstModelId,omitempty"`
}

// HomeChatCompletion identifies the latest finished run shown on the conversation home.
// The version advances on each completion, including when a workflow resumes with the same start time.
type HomeChatCompletion struct {
	Version   int64  `json:"version"`
	StartedAt int64  `json:"startedAt"`
	SessionID string `json:"sessionId,omitempty"`
}

// AppearsInGroupChat includes Prompt timer runs in the shared home timeline.
func (j *Job) AppearsInGroupChat() bool {
	return j.GroupChat || (j.Mode == JobModeInteractive && j.ScheduleID != "")
}

func (j *Job) GroupChatCursor() string {
	return fmt.Sprintf("%019d/%s", j.UpdatedAt.UnixNano(), j.ID)
}

// HasSession checks both interactive and graph node sessions owned by the job.
func (j *Job) HasSession(id string) bool {
	return id != "" && (slices.Contains(j.SessionIDs, id) || slices.Contains(j.GraphSessionIDs, id))
}

func (j *Job) OrderedSessions() []string {
	if len(j.SessionTimeline) != 0 {
		return j.SessionTimeline
	}
	if slices.Contains(j.SessionIDs, "") {
		return slices.DeleteFunc(slices.Clone(j.SessionIDs), func(id string) bool { return id == "" })
	}
	return j.SessionIDs
}

func (j *Job) LatestSessionID() string {
	sessions := j.OrderedSessions()
	if len(sessions) == 0 {
		return ""
	}
	return sessions[len(sessions)-1]
}

// SessionOverrides carries optional AI Provider/model overrides for session creation.
// Zero/empty values mean "use job-level defaults".
type SessionOverrides struct {
	EnvironmentID              string
	NodeAgentID                string
	NodeAgentInstructionsAsset string
	NodeManusProjectID         string
	AIProviderType             string
	AIProviderBinding          *AIProviderRuntimeBinding
	ModelID                    string
	ACPMode                    string
	ACPThoughtLevel            string
	CarryConversationContext   bool
}

// JobProgress stores durable diagnostics for a Job run.
// When adding new slice/map/pointer fields, update Job.DeepCopy accordingly.
type JobProgress struct {
	// LastError is the most recent failure reason. Persisted so refreshes still
	// surface it.
	LastError string `json:"lastError,omitempty"`
	// PersistWarnings records best-effort persistence failures without clobbering
	// LastError. Persistence warnings describe disk/state divergence, while
	// LastError remains reserved for the user-visible run failure reason.
	PersistWarnings []string `json:"persistWarnings,omitempty"`
}

func NewJob(workdir, agentID string) *Job {
	return &Job{
		ID:            newJobID(),
		Title:         consts.DefaultJobTitle,
		CreatedAt:     time.Now(),
		UpdatedAt:     time.Now(),
		Status:        JobStatusPending,
		Mode:          JobModeInteractive,
		AgentID:       agentID,
		EnvironmentID: LocalEnvironmentID,
		Workdir:       workdir,
	}
}

// DeepCopy returns a deep copy of the Job, safe for use across goroutines.
// When adding new slice/map/pointer fields to Job, update this method accordingly.
func (j *Job) DeepCopy() *Job {
	cp := *j
	if j.ActiveTaskPush != nil {
		active := *j.ActiveTaskPush
		cp.ActiveTaskPush = &active
	}
	cp.TaskPushResults = slices.Clone(j.TaskPushResults)
	cp.SessionTimeline = slices.Clone(j.SessionTimeline)

	// SessionIDs
	if len(j.SessionIDs) > 0 {
		cp.SessionIDs = make([]string, len(j.SessionIDs))
		copy(cp.SessionIDs, j.SessionIDs)
	}

	// GraphSessionIDs
	if len(j.GraphSessionIDs) > 0 {
		cp.GraphSessionIDs = make([]string, len(j.GraphSessionIDs))
		copy(cp.GraphSessionIDs, j.GraphSessionIDs)
	}

	// Progress
	if j.Progress != nil {
		pCopy := *j.Progress
		if len(j.Progress.PersistWarnings) > 0 {
			pCopy.PersistWarnings = make([]string, len(j.Progress.PersistWarnings))
			copy(pCopy.PersistWarnings, j.Progress.PersistWarnings)
		}
		cp.Progress = &pCopy
	}

	// ClientMessageReceipts
	if len(j.ClientMessageReceipts) > 0 {
		cp.ClientMessageReceipts = make(map[string]ClientMessageReceipt, len(j.ClientMessageReceipts))
		for id, receipt := range j.ClientMessageReceipts {
			cp.ClientMessageReceipts[id] = receipt
		}
	}
	if len(j.CommandReceipts) > 0 {
		cp.CommandReceipts = make(map[string]CommandReceipt, len(j.CommandReceipts))
		for id, receipt := range j.CommandReceipts {
			copyReceipt := receipt
			if receipt.Event != nil {
				copyEvent := *receipt.Event
				if receipt.Event.External != nil {
					copyEvent.External = make(map[string]any, len(receipt.Event.External))
					for key, value := range receipt.Event.External {
						copyEvent.External[key] = value
					}
				}
				if receipt.Event.Action != nil {
					copyAction := *receipt.Event.Action
					copyEvent.Action = &copyAction
				}
				copyReceipt.Event = &copyEvent
			}
			cp.CommandReceipts[id] = copyReceipt
		}
	}
	if len(j.MessageQueue) > 0 {
		cp.MessageQueue = make([]QueuedJobMessage, len(j.MessageQueue))
		for i := range j.MessageQueue {
			cp.MessageQueue[i] = j.MessageQueue[i].DeepCopy()
		}
	}

	return &cp
}

func newJobID() string {
	t := time.Now()
	var buf [4]byte
	rand.Read(buf[:])
	return fmt.Sprintf("job-%s-%06d-%s", t.Format("20060102-150405"), t.Nanosecond()/1000, hex.EncodeToString(buf[:]))
}
