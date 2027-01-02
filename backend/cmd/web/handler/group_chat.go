package handler

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/job"
	"github.com/fanlv/sophia/backend/services/session"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

type groupChatMessage struct {
	model.HistoryMessage
	JobID            string                 `json:"jobId"`
	SessionID        string                 `json:"sessionId"`
	AgentID          string                 `json:"agentId"`
	EnvironmentID    string                 `json:"environmentId,omitempty"`
	Workdir          string                 `json:"workdir"`
	Title            string                 `json:"title"`
	Agent            model.JobAgentIdentity `json:"agent"`
	AIProviderID     string                 `json:"aiProviderId,omitempty"`
	ManusEnvironment *string                `json:"manusEnvironment,omitempty"`
	ModelID          string                 `json:"modelId,omitempty"`
	ThoughtLevel     string                 `json:"thoughtLevel,omitempty"`
	QuestionID       string                 `json:"questionId,omitempty"`
	Question         string                 `json:"question,omitempty"`
	ReplyTo          string                 `json:"replyTo,omitempty"`
	Quote            string                 `json:"quote,omitempty"`
	State            string                 `json:"state,omitempty"`
	Error            string                 `json:"error,omitempty"`
	Timestamp        int64                  `json:"timestamp"`
	Activity         []groupChatActivity    `json:"activity,omitempty"`
	References       []string               `json:"references,omitempty"`
	Replying         bool                   `json:"replying,omitempty"`
	TokenUsage       *model.TokenUsage      `json:"tokenUsage,omitempty"`

	ReplyToSessionID string `json:"replyToSessionId,omitempty"`
}

type groupChatPage struct {
	Messages        []groupChatMessage         `json:"messages"`
	LocatedMessage  *groupChatMessage          `json:"locatedMessage,omitempty"`
	NextCursor      string                     `json:"nextCursor"`
	Revision        string                     `json:"revision"`
	Unchanged       bool                       `json:"unchanged,omitempty"`
	RunningSessions []model.RunningChatSession `json:"runningSessions,omitempty"`
	EndedSessions   []model.RunningChatSession `json:"endedSessions,omitempty"`
	HomeQueue       *[]model.HomeQueuedMessage `json:"homeQueue,omitempty"`
	ServerTime      int64                      `json:"serverTime"`
	JobVersions     map[string]string          `json:"jobVersions,omitempty"`
	JobChanges      map[string]groupChatChange `json:"jobChanges,omitempty"`
	DeletedJobs     []string                   `json:"deletedJobs,omitempty"`
}

type groupChatRowKey struct {
	SessionID string `json:"sessionId"`
	ID        string `json:"id"`
}

type groupChatChange struct {
	Replace bool              `json:"replace,omitempty"`
	Removed []groupChatRowKey `json:"removed,omitempty"`
}

type groupChatSnapshotKey struct {
	jobID, revision string
	handoffPrompts  bool
}

// Keep fingerprints from recent responses. On eviction or restart a job is
// sent as a complete snapshot, so clients can pick up from any revision.
type groupChatSnapshots struct {
	mu    sync.Mutex
	items map[groupChatSnapshotKey]map[groupChatRowKey][sha256.Size]byte
	order []groupChatSnapshotKey
	rows  int
}

func (s *groupChatSnapshots) lookup(key groupChatSnapshotKey) map[groupChatRowKey][sha256.Size]byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.items[key]
}

func (s *groupChatSnapshots) remember(key groupChatSnapshotKey, rows map[groupChatRowKey][sha256.Size]byte) {
	const maxSnapshots, maxRows = 160, 32_000
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.items[key] != nil || len(rows) > maxRows {
		return
	}
	for len(s.order) >= maxSnapshots || s.rows+len(rows) > maxRows {
		oldest := s.order[0]
		s.order = s.order[1:]
		s.rows -= len(s.items[oldest])
		delete(s.items, oldest)
	}
	if s.items == nil {
		s.items = make(map[groupChatSnapshotKey]map[groupChatRowKey][sha256.Size]byte)
	}
	s.items[key] = rows
	s.order = append(s.order, key)
	s.rows += len(rows)
}

func (s *groupChatSnapshots) changes(key groupChatSnapshotKey, previous string, rows []groupChatMessage) ([]groupChatMessage, groupChatChange, error) {
	old := key
	old.revision = previous
	prior := s.lookup(old)
	fingerprints := make(map[groupChatRowKey][sha256.Size]byte, len(rows))
	changed := make([]groupChatMessage, 0)
	for _, row := range rows {
		id := groupChatRowKey{SessionID: row.SessionID, ID: row.ID}
		data, err := json.Marshal(row)
		if err != nil {
			return nil, groupChatChange{}, err
		}
		digest := sha256.Sum256(data)
		fingerprints[id] = digest
		if previous, ok := prior[id]; !ok || previous != digest {
			changed = append(changed, row)
		}
	}
	change := groupChatChange{Replace: prior == nil}
	for id := range prior {
		if _, found := fingerprints[id]; !found {
			change.Removed = append(change.Removed, id)
		}
	}
	s.remember(key, fingerprints)
	return changed, change, nil
}

type groupChatQuestionKey struct {
	sessionID string
	messageID string
}

func (h *Handler) GroupChat(ctx context.Context, c *app.RequestContext) {
	if jobID := string(c.Query("completedJobId")); jobID != "" {
		h.groupChatCompletedMessage(ctx, c, jobID)
		return
	}
	if jobID := string(c.Query("runningJobId")); jobID != "" {
		h.groupChatRunningReply(ctx, c, jobID)
		return
	}
	before := string(c.Query("before"))
	scope := jobViewScope(c)
	const pageSize = 20
	var known map[string]string
	if raw := c.Query("knownJobs"); before == "" && raw != "" {
		if len(raw) > 8192 || json.Unmarshal([]byte(raw), &known) != nil || len(known) > pageSize {
			httputil.BadRequest(c, "invalid group chat job versions")
			return
		}
	}
	jobs := h.jobService.ListGroupChatJobs(before, pageSize+1, scope)
	next := ""
	if len(jobs) > pageSize {
		jobs = jobs[:pageSize]
		next = jobs[len(jobs)-1].GroupChatCursor()
	}
	page := groupChatPage{Messages: make([]groupChatMessage, 0), NextCursor: next}
	if known != nil {
		page.JobVersions = make(map[string]string, len(jobs))
	}
	showHandoffPrompts := h.canViewHandoffPrompts(ctx, c)
	type eventRange struct{ start, tail uint64 }
	events := make([]eventRange, len(jobs))
	revision := sha256.New()
	fmt.Fprintf(revision, "%s:%s:%t:%t\n", scope.OwnerID, next, scope.ChatOnly, showHandoffPrompts)
	if before == "" {
		confirmed, err := h.homeChatConfirmations.List(currentUserID(c))
		if err != nil {
			httputil.InternalError(c, err.Error())
			return
		}
		page.RunningSessions, page.EndedSessions = h.jobService.ListHomeChatSessions(confirmed, scope)
		h.populateChatSessionAgents(page.RunningSessions)
		h.populateChatSessionAgents(page.EndedSessions)
		if err := json.NewEncoder(revision).Encode([2][]model.RunningChatSession{page.RunningSessions, page.EndedSessions}); err != nil {
			httputil.InternalError(c, err.Error())
			return
		}
		principal, _ := CurrentPrincipal(c)
		if queue, ok := h.jobService.(job.MessageQueueService); ok && h.authService.HasPermission(principal, auth.PermissionJobExecute) {
			items := queue.ListHomeQueuedMessages(scope)
			page.HomeQueue = &items
			if err := json.NewEncoder(revision).Encode(items); err != nil {
				httputil.InternalError(c, err.Error())
				return
			}
		}
	}
	agentDeleted := make(map[string]bool)
	for i, job := range jobs {
		if h.agents != nil && job.Agent.ID != "" {
			deleted, exists := agentDeleted[job.Agent.ID]
			if !exists {
				if entry, err := h.agents.Read(job.Agent.ID); err == nil {
					deleted = entry.Config.Deleted
					agentDeleted[job.Agent.ID] = deleted
					exists = true
				}
			}
			if exists {
				job.Agent.Deleted = deleted
			}
		}
		events[i] = eventRange{h.jobService.SnapshotSeq(job.ID), h.jobService.BufferStats(job.ID).NextSeq}
		version := fmt.Sprintf("%s:%s:%d:%t:%d:%d:%t\n", job.GroupChatCursor(), job.Status,
			job.MessageQueueVersion, job.Agent.Deleted, events[i].start, events[i].tail, showHandoffPrompts)
		revision.Write([]byte(version))
		if known != nil {
			sum := sha256.Sum256([]byte(version))
			page.JobVersions[job.ID] = hex.EncodeToString(sum[:])
		}
	}
	page.Revision = hex.EncodeToString(revision.Sum(nil))
	c.Header("Cache-Control", "no-store")
	if page.Revision == string(c.Query("revision")) && (known == nil || maps.Equal(known, page.JobVersions)) {
		page.Unchanged = true
		page.RunningSessions = nil
		page.EndedSessions = nil
		page.HomeQueue = nil
		page.JobVersions = nil
		page.ServerTime = time.Now().UnixMilli()
		c.JSON(http.StatusOK, page)
		return
	}
	for id := range known {
		if _, inHead := page.JobVersions[id]; !inHead {
			if job, ok := h.jobService.Get(id); !ok || !scope.Allows(job) || job.Deleted || !job.AppearsInGroupChat() {
				page.DeletedJobs = append(page.DeletedJobs, id)
			}
		}
	}
	for i, job := range jobs {
		version := page.JobVersions[job.ID]
		if known != nil && known[job.ID] == version {
			continue
		}
		// Read the bounded live suffix first. If the turn finishes during the
		// snapshot, the subsequent transcript read already contains the flush.
		run := h.groupChatLiveRun(ctx, job.ID, events[i].start, events[i].tail)
		rows, err := h.groupChatJobMessages(ctx, job, run, showHandoffPrompts)
		if err != nil {
			httputil.InternalError(c, err.Error())
			return
		}
		if known != nil {
			key := groupChatSnapshotKey{job.ID, version, showHandoffPrompts}
			var change groupChatChange
			rows, change, err = h.groupChatSnapshots.changes(key, known[job.ID], rows)
			if err != nil {
				httputil.InternalError(c, err.Error())
				return
			}
			if page.JobChanges == nil {
				page.JobChanges = make(map[string]groupChatChange)
			}
			page.JobChanges[job.ID] = change
		}
		page.Messages = append(page.Messages, rows...)
	}

	slices.SortStableFunc(page.Messages, func(a, b groupChatMessage) int {
		switch {
		case a.Timestamp < b.Timestamp:
			return -1
		case a.Timestamp > b.Timestamp:
			return 1
		case a.Role != b.Role:
			if a.Role == model.MessageRoleUser {
				return -1
			}
			return 1
		default:
			return strings.Compare(a.ID, b.ID)
		}
	})
	page.ServerTime = time.Now().UnixMilli()
	c.JSON(http.StatusOK, page)
}

func (h *Handler) groupChatRunningReply(ctx context.Context, c *app.RequestContext, jobID string) {
	page := groupChatPage{Messages: make([]groupChatMessage, 0)}
	c.Header("Cache-Control", "no-store")
	job, ok := h.jobService.Get(jobID)
	if ok && jobViewScope(c).Allows(job) && !job.Deleted && job.Mode == model.JobModeInteractive && job.Status == model.JobStatusRunning {
		start, tail := h.jobService.SnapshotSeq(jobID), h.jobService.BufferStats(jobID).NextSeq
		if run := h.groupChatLiveRun(ctx, jobID, start, tail); run != nil {
			job.SessionIDs = []string{run.sessionID}
			rows, err := h.groupChatJobMessages(ctx, job, run, false)
			if err != nil {
				httputil.InternalError(c, err.Error())
				return
			}
			for _, row := range rows {
				if row.SessionID == run.sessionID && row.State == "streaming" {
					page.Messages = append(page.Messages, row)
				}
			}
		}
	}
	page.ServerTime = time.Now().UnixMilli()
	c.JSON(http.StatusOK, page)
}

func (h *Handler) groupChatCompletedMessage(ctx context.Context, c *app.RequestContext, jobID string) {
	c.Header("Cache-Control", "no-store")
	version, err := strconv.ParseInt(c.Query("completionVersion"), 10, 64)
	if err != nil || version <= 0 {
		httputil.BadRequest(c, "a positive completion version is required")
		return
	}
	page := groupChatPage{Messages: make([]groupChatMessage, 0), ServerTime: time.Now().UnixMilli()}
	job, ok := h.jobService.Get(jobID)
	if !ok || !jobViewScope(c).Allows(job) || job.Deleted || !job.AppearsInGroupChat() || job.HomeChatCompletion.Version != version || job.HomeChatCompletion.SessionID == "" {
		c.JSON(http.StatusOK, page)
		return
	}
	job.SessionIDs = []string{job.HomeChatCompletion.SessionID}
	rows, err := h.groupChatJobMessages(ctx, job, nil, h.canViewHandoffPrompts(ctx, c))
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	page.LocatedMessage = completedGroupChatMessage(job, rows)
	c.JSON(http.StatusOK, page)
}

func completedGroupChatMessage(job *model.Job, rows []groupChatMessage) *groupChatMessage {
	completion := job.HomeChatCompletion
	var questionID string
	var finishedAt int64
	for id, receipt := range job.ClientMessageReceipts {
		if receipt.SessionID != completion.SessionID || receipt.FinishedAt < completion.StartedAt ||
			receipt.FinishedAt > completion.Version || receipt.FinishedAt <= finishedAt {
			continue
		}
		switch receipt.State {
		case model.ClientMessageStateCompleted, model.ClientMessageStateFailed, model.ClientMessageStateStopped, model.ClientMessageStateInterrupted:
			questionID, finishedAt = id, receipt.FinishedAt
		}
	}
	var question, reply *groupChatMessage
	for i := range rows {
		row := &rows[i]
		if row.SessionID != completion.SessionID {
			continue
		}
		switch row.Role {
		case model.MessageRoleAssistant:
			if questionID != "" && row.QuestionID == questionID {
				return row
			}
			// Older turns and runs without a client receipt still carry reply timing.
			if startedAt := firstChatTime(row.StartedAt, row.Timestamp); startedAt >= completion.StartedAt && startedAt <= completion.Version {
				reply = row
			}
		case model.MessageRoleUser:
			if row.ID == questionID || (questionID == "" && row.Timestamp <= completion.Version &&
				(row.State == "" || row.State == "failed")) {
				question = row
			}
		}
	}
	if reply != nil {
		return reply
	}
	return question
}

func (h *Handler) populateChatSessionAgents(sessions []model.RunningChatSession) {
	for i := range sessions {
		run := &sessions[i]
		if h.agents != nil && run.Agent.Name == "" {
			if agent, err := h.agents.Read(run.AgentID); err == nil {
				run.Agent = agent.Identity()
			}
		}
	}
}

func (h *Handler) ConfirmHomeChatSession(_ context.Context, c *app.RequestContext) {
	var req struct {
		Version int64 `json:"version"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if req.Version <= 0 {
		httputil.BadRequest(c, "a positive completion version is required")
		return
	}
	jobID := c.Param("jobId")
	job, ok := h.jobService.Get(jobID)
	if !ok || job.Deleted {
		httputil.NotFound(c, "job not found")
		return
	}
	if req.Version > job.HomeChatCompletion.Version {
		httputil.BadRequest(c, "home chat completion version does not exist")
		return
	}
	userID := currentUserID(c)
	if !h.lockUserData(c, userID) {
		return
	}
	defer h.userDataMu.RUnlock()
	if err := h.homeChatConfirmations.Confirm(userID, jobID, req.Version); err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, map[string]int{"code": 0})
}

func (h *Handler) groupChatJobMessages(ctx context.Context, job *model.Job, run *groupChatRun, showHandoffPrompts bool) ([]groupChatMessage, error) {
	agent := job.Agent
	if h.agents != nil && agent.ID == "" {
		if entry, err := h.agents.Read(job.AgentID); err == nil {
			agent = entry.Identity()
			agent.Deleted = entry.Config.Deleted
		}
	}
	base := groupChatMessage{JobID: job.ID, AgentID: job.AgentID, Workdir: job.Workdir, Title: job.Title, Agent: agent, EnvironmentID: model.ExecutionEnvironmentID(job.EnvironmentID)}
	bases := make(map[string]groupChatMessage)
	sessionIDs := job.SessionIDs
	if run != nil && !slices.Contains(sessionIDs, run.sessionID) {
		sessionIDs = append(slices.Clone(sessionIDs), run.sessionID)
	}
	var rows []groupChatMessage
	var rounds []*groupChatRound
	userIndex := make(map[groupChatQuestionKey]int)
	roundByQuestion := make(map[groupChatQuestionKey]*groupChatRound)
	latestQuestion := make(map[string]string)
	createdAt := job.CreatedAt.UnixMilli()
	var jobSessions session.Service
	if len(sessionIDs) > 0 {
		jobSessions, _ = h.getOrCreateSessionService(job.AgentID, job.ID)
	}
	for _, sessionID := range sessionIDs {
		sessionBase := base
		sessionBase.SessionID = sessionID
		var promptIndex repository.HandoffPromptIndex
		var session *model.Session
		if jobSessions != nil {
			session, _ = jobSessions.Get(sessionID)
		}
		if session != nil {
			sessionBase.Workdir = firstNonEmptyString(session.Workdir, base.Workdir)
			sessionBase.EnvironmentID = firstNonEmptyString(session.EnvironmentID, base.EnvironmentID)
			sessionBase.AIProviderID = firstNonEmptyString(session.AIProviderID, session.Type)
			sessionBase.ManusEnvironment = h.manusEnvironment(session)
			sessionBase.ModelID = session.ModelID
			sessionBase.ThoughtLevel = session.ACPThoughtLevel
			if showHandoffPrompts && session.CarryConversationContext {
				promptIndex = handoffPromptIndex(ctx, job.ID, sessionID)
			}
		}
		bases[sessionID] = sessionBase

		// A job page contains complete turns. A raw-row limit can bisect
		// one long tool-heavy turn and discard the user message that owns it.
		history, err := h.transcriptStore.Load(ctx, job.AgentID, job.ID, sessionID)
		if err != nil {
			return nil, fmt.Errorf("read group chat session %s: %w", sessionID, err)
		}
		var round *groupChatRound
		var projected []model.HistoryMessage
		for i, stored := range history {
			if stored.RoundUsage != nil {
				if round != nil {
					usage := *stored.RoundUsage
					usage.ProviderAccountID = ""
					round.row.RoundUsage = &usage
				}
				continue
			}
			projected = appendHistoryMessage(projected[:0], stored, sessionID, int64(i))
			if stored.Role == chatmessage.User {
				row := sessionBase
				row.HistoryMessage = projected[len(projected)-1]
				row.HandoffPrompt = handoffPromptReference(promptIndex, sessionID, row.ID)
				row.Timestamp = row.StartedAt
				if row.Timestamp <= 0 {
					row.Timestamp = createdAt
				}
				row.ReplyTo, _ = stored.Extra[msgextra.KeyReplyTo].(string)
				row.ReplyToSessionID, _ = stored.Extra[msgextra.KeyReplyToSessionID].(string)
				row.Quote, _ = stored.Extra[msgextra.KeyQuote].(string)
				key := groupChatQuestionKey{sessionID, row.ID}
				if _, exists := userIndex[key]; !exists {
					userIndex[key] = len(rows)
					rows = append(rows, row)
				}
				round = newGroupChatRound(sessionBase, row)
				rounds = append(rounds, round)
				roundByQuestion[key] = round
				latestQuestion[sessionID] = row.ID
				continue
			}
			if len(projected) == 0 {
				continue
			}
			if round == nil {
				round = newGroupChatRound(sessionBase, groupChatMessage{Timestamp: createdAt})
				rounds = append(rounds, round)
			}
			for _, msg := range projected {
				round.addHistory(msg)
			}
		}
	}

	activeQuestion := ""
	for _, item := range job.MessageQueue {
		if item.WaitForIdle && item.State != model.QueuedMessageStateProcessing {
			continue
		}
		targetEnvironment := model.QueuedMessageEnvironment(job, item)
		targetWorkdir := firstNonEmptyString(item.TargetWorkdir, base.Workdir)
		sessionID := job.ClientMessageReceipts[item.ID].SessionID
		if run != nil && item.ID == run.questionID {
			sessionID = run.sessionID
		}
		if sessionID == "" && len(sessionIDs) > 0 {
			latest := bases[sessionIDs[len(sessionIDs)-1]]
			if latest.EnvironmentID == targetEnvironment && latest.Workdir == targetWorkdir &&
				(item.AIProviderID == "" || latest.AIProviderID == item.AIProviderID) {
				sessionID = latest.SessionID
			}
		}
		if item.State == model.QueuedMessageStateProcessing && run != nil && sessionID == run.sessionID {
			activeQuestion = item.ID
		}
		state := string(item.State)
		if item.State == model.QueuedMessageStateQueued {
			switch {
			case job.MessageQueuePauseReason == model.MessageQueuePauseEnvironment:
				state = model.MessageQueuePauseEnvironment
			case job.MessageQueuePaused && (item.Wait != nil || item.Error == "" || job.MessageQueuePauseReason == model.MessageQueuePauseRunFailed):
				state = "paused"
			case item.Wait != nil && !job.MessageQueuePaused:
				state = item.Wait.Reason
			}
		}
		for i, input := range item.Messages {
			id := item.ID
			if i > 0 {
				id = fmt.Sprintf("%s:%d", id, i)
			}
			key := groupChatQuestionKey{sessionID, id}
			if pos, ok := userIndex[key]; ok {
				rows[pos].State, rows[pos].Error = state, item.Error
				continue
			}
			row, found := bases[sessionID]
			if !found {
				row = base
				row.SessionID = sessionID
			}
			row.EnvironmentID, row.Workdir = targetEnvironment, targetWorkdir
			row.ID, row.Role, row.Content = id, model.MessageRoleUser, input.Content
			row.Timestamp, row.StartedAt = item.CreatedAt, item.CreatedAt
			row.ReplyTo, row.Quote = input.ReplyTo, input.Quote
			if input.ReplyTo != "" {
				row.ReplyToSessionID = firstNonEmptyString(input.ReplyToSessionID, item.SessionID)
			}
			if item.AIProviderID != "" {
				row.AIProviderID = item.AIProviderID
			}
			if item.ModelID != "" {
				row.ModelID = item.ModelID
			}
			if item.ACPThoughtLevel != "" {
				row.ThoughtLevel = item.ACPThoughtLevel
			}
			row.FileAttachments, row.ImageUrls = input.FileAttachments, input.ImageUrls
			row.State, row.Error = state, item.Error
			userIndex[key] = len(rows)
			rows = append(rows, row)
		}
	}
	if job.Progress != nil && job.Progress.LastError != "" && job.Status == model.JobStatusFailed {
		for i := len(rows) - 1; i >= 0; i-- {
			if rows[i].State == "" {
				rows[i].State, rows[i].Error = "failed", job.Progress.LastError
				break
			}
		}
	}

	if run != nil {
		questionID := firstNonEmptyString(run.questionID, activeQuestion, latestQuestion[run.sessionID])
		key := groupChatQuestionKey{run.sessionID, questionID}
		round := roundByQuestion[key]
		if round == nil {
			question := groupChatMessage{Timestamp: createdAt}
			if idx, ok := userIndex[key]; ok {
				question = rows[idx]
			}
			round = newGroupChatRound(bases[run.sessionID], question)
			rounds = append(rounds, round)
		}
		round.mergeRun(run)
	}
	for _, round := range rounds {
		if row, ok := round.reply(); ok {
			rows = append(rows, row)
		}
	}
	return rows, nil
}

var groupChatFileLink = regexp.MustCompile(`\[([#@](?:\\.|[^\[\]\\\n])*)\]\(file://[^\s()]+\)`)

func chatExcerpt(content string) string {
	content = groupChatFileLink.ReplaceAllString(content, "$1")
	runes := []rune(content)
	if len(runes) > 180 {
		return string(runes[:180]) + "…"
	}
	return content
}
