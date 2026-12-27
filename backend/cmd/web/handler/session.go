package handler

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/tokenizer"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

const (
	defaultMessagePageSize = 80
	maxMessagePageSize     = 200
)

type messagePageCursor struct {
	BeforeOffset      int64  `json:"beforeOffset"`
	BoundaryEndOffset int64  `json:"boundaryEndOffset"`
	BoundaryHash      string `json:"boundaryHash"`
}

func (cursor messagePageCursor) valid() bool {
	return cursor.BeforeOffset > 0 && cursor.BoundaryEndOffset > cursor.BeforeOffset && cursor.BoundaryHash != ""
}

type jobMessageCursor struct {
	JobID     string             `json:"jobId"`
	SessionID string             `json:"sessionId"`
	Page      *messagePageCursor `json:"page,omitempty"`
}

func messagePageLimit(c *app.RequestContext) (int, error) {
	raw := strings.TrimSpace(c.Query("limit"))
	if raw == "" {
		return defaultMessagePageSize, nil
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit <= 0 || limit > maxMessagePageSize {
		return 0, fmt.Errorf("limit must be an integer between 1 and %d", maxMessagePageSize)
	}
	return limit, nil
}

func decodeMessageCursor(raw string, dest any) bool {
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	return err == nil && json.Unmarshal(decoded, dest) == nil
}

func newMessagePageInfo(c *app.RequestContext, cursor any) (*model.MessagePageInfo, bool) {
	page := &model.MessagePageInfo{}
	if cursor != nil {
		data, err := json.Marshal(cursor)
		if err != nil {
			httputil.InternalError(c, err.Error())
			return nil, false
		}
		page.HasMoreBefore = true
		page.BeforeCursor = base64.RawURLEncoding.EncodeToString(data)
	}
	return page, true
}

func (h *Handler) readMessagePage(
	ctx context.Context, c *app.RequestContext, j *model.Job, sessionID string, cursor messagePageCursor, limit int,
) (*repository.MessagePage, bool) {
	page, err := h.transcriptStore.LoadPage(
		ctx, j.AgentID, j.ID, sessionID,
		cursor.BeforeOffset, cursor.BoundaryEndOffset, cursor.BoundaryHash, limit,
	)
	if err != nil {
		if errors.Is(err, repository.ErrMessagePageChanged) {
			httputil.Conflict(c, err.Error())
		} else {
			httputil.InternalError(c, err.Error())
		}
		return nil, false
	}
	return page, true
}

func cursorBeforePage(page *repository.MessagePage) messagePageCursor {
	return messagePageCursor{
		BeforeOffset: page.StartOffset, BoundaryEndOffset: page.BoundaryEndOffset, BoundaryHash: page.BoundaryHash,
	}
}

// JobMessages pages backward through the interactive Job in session creation order.
// Each response contains rows from one session so their provider and tool metadata
// stay together. The cursor moves to the preceding session at a transcript boundary.
func (h *Handler) JobMessages(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	j, ok := getPublicJob(c)
	if !ok {
		j, ok = h.jobService.Get(c.Param("jobId"))
	}
	if !ok {
		httputil.NotFound(c, "job not found")
		return
	}
	if j.Mode == model.JobModeGraph {
		httputil.BadRequest(c, "graph job history requires a node session")
		return
	}
	limit, err := messagePageLimit(c)
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	sessionIDs := slices.DeleteFunc(slices.Clone(j.SessionIDs), func(id string) bool { return id == "" })
	sessionIndex := len(sessionIDs) - 1
	var transcriptCursor messagePageCursor
	if raw := strings.TrimSpace(c.Query("before")); raw != "" {
		var cursor jobMessageCursor
		if !decodeMessageCursor(raw, &cursor) || cursor.JobID != j.ID || cursor.SessionID == "" ||
			(cursor.Page != nil && !cursor.Page.valid()) {
			httputil.BadRequest(c, "invalid job message page cursor")
			return
		}
		sessionIndex = slices.Index(sessionIDs, cursor.SessionID)
		if sessionIndex < 0 {
			httputil.BadRequest(c, "invalid job message page cursor")
			return
		}
		if cursor.Page != nil {
			transcriptCursor = *cursor.Page
		}
	}
	if sessionIndex < 0 {
		h.writeMessageHistory(ctx, c, model.GetMessagesResponse{
			Messages: []model.HistoryMessage{},
			Page:     &model.MessagePageInfo{},
		})
		return
	}

	sessions, err := h.getOrCreateSessionService(j.AgentID, j.ID)
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	sessionID := sessionIDs[sessionIndex]
	s, found := sessions.Get(sessionID)
	page, ok := h.readMessagePage(ctx, c, j, sessionID, transcriptCursor, limit)
	if !ok {
		return
	}
	var next any
	if page.HasMore {
		cursor := cursorBeforePage(page)
		next = jobMessageCursor{JobID: j.ID, SessionID: sessionID, Page: &cursor}
	} else if sessionIndex > 0 {
		next = jobMessageCursor{JobID: j.ID, SessionID: sessionIDs[sessionIndex-1]}
	}
	pageInfo, ok := newMessagePageInfo(c, next)
	if !ok {
		return
	}
	response := model.GetMessagesResponse{
		SessionID: sessionID,
		Messages:  h.projectMessageHistory(ctx, c, j.ID, sessionID, s, page.Messages, page.Offsets),
		Page:      pageInfo,
	}
	if found {
		response.ModelID = s.ModelID
		response.Type = firstNonEmptyString(s.AIProviderID, s.Type)
		response.Workdir = s.Workdir
		response.ACPMode = s.ACPMode
		response.ACPThoughtLevel = s.ACPThoughtLevel
		if !page.HasMore && sessionIndex > 0 {
			if previous, exists := sessions.Get(sessionIDs[sessionIndex-1]); exists {
				handoff := h.providerHandoff(ctx, previous, s)
				var environmentHandoff *model.ExecutionEnvironmentHandoff
				if _, public := getPublicJob(c); !public {
					environmentHandoff = model.NewExecutionEnvironmentHandoff(h.sessionEnvironment(previous), h.sessionEnvironment(s))
				}
				if handoff != nil || environmentHandoff != nil {
					for i := range response.Messages {
						if response.Messages[i].Role == model.MessageRoleUser {
							response.Messages[i].ProviderHandoff = handoff
							response.Messages[i].EnvironmentHandoff = environmentHandoff
							break
						}
					}
				}
			}
		}
	}
	h.writeMessageHistory(ctx, c, response)
}

func (h *Handler) GetSessionMessages(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	sessionID := c.Param("sessionId")
	if sessionID == "" {
		httputil.BadRequest(c, "sessionId is required")
		return
	}

	s, _, ok := h.getSessionByID(sessionID)
	if !ok {
		// Session service may have been evicted from memory (idle timeout or
		// job completion). Try to find the owning job and reload from disk.
		s, ok = h.reloadSessionByID(sessionID)
		if !ok {
			httputil.NotFound(c, "session not found")
			return
		}
	}

	j, jok := h.jobService.Get(s.JobID)
	if !jok {
		httputil.NotFound(c, "job not found for session")
		return
	}

	// The UI opts into reverse pagination with paged=true. Keeping the legacy
	// no-query behaviour full-history avoids changing internal/debug callers in
	// the same release while both shipped clients move to the paged contract.
	paged := strings.EqualFold(strings.TrimSpace(string(c.Query("paged"))), "true")
	var chatMessages []*chatmessage.Message
	var sourceOffsets []int64
	var pageInfo *model.MessagePageInfo
	if paged {
		limit, err := messagePageLimit(c)
		if err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}

		var cursor messagePageCursor
		if raw := strings.TrimSpace(string(c.Query("before"))); raw != "" {
			if !decodeMessageCursor(raw, &cursor) || !cursor.valid() {
				httputil.BadRequest(c, "invalid message page cursor")
				return
			}
		}
		page, ok := h.readMessagePage(ctx, c, j, sessionID, cursor, limit)
		if !ok {
			return
		}
		chatMessages = page.Messages
		sourceOffsets = page.Offsets
		var next any
		if page.HasMore {
			next = cursorBeforePage(page)
		}
		pageInfo, ok = newMessagePageInfo(c, next)
		if !ok {
			return
		}
	} else {
		var err error
		chatMessages, err = h.transcriptStore.Load(ctx, j.AgentID, s.JobID, sessionID)
		if err != nil {
			httputil.InternalError(c, err.Error())
			return
		}
	}

	var tokenUsage *model.TokenUsage
	if !paged {
		tokens := tokenizer.MessagesTokenCounter(ctx, chatMessages)
		tokenUsage = &model.TokenUsage{TotalTokens: tokens, Estimated: true}
	}

	h.writeMessageHistory(ctx, c, model.GetMessagesResponse{
		ModelID:         s.ModelID,
		Type:            s.Type,
		Messages:        h.projectMessageHistory(ctx, c, j.ID, sessionID, s, chatMessages, sourceOffsets),
		TokenUsage:      tokenUsage,
		Workdir:         s.Workdir,
		ACPMode:         s.ACPMode,
		ACPThoughtLevel: s.ACPThoughtLevel,
		Page:            pageInfo,
	})
}

func (h *Handler) projectMessageHistory(
	ctx context.Context, c *app.RequestContext, jobID, sessionID string, s *model.Session,
	chatMessages []*chatmessage.Message, sourceOffsets []int64,
) []model.HistoryMessage {
	messages := make([]model.HistoryMessage, 0, len(chatMessages))
	_, isPublic := getPublicJob(c)
	principal, _ := CurrentPrincipal(c)
	canReadAccounts := !isPublic && h.authService != nil && h.authService.HasPermission(principal, auth.PermissionAIProviderManage)
	if canReadAccounts && s != nil {
		p := h.environmentPrincipal(c)
		id := h.sessionEnvironment(s)
		canReadAccounts = id == model.LocalEnvironmentID || h.environments != nil && h.environments.Can(id, p.id, environments.ProviderManage, p.admin)
	}
	for i, msg := range chatMessages {
		if usage := msg.RoundUsage; usage != nil {
			if !isPublic {
				record := *usage
				if !canReadAccounts {
					record.ProviderAccountID = ""
				}
				messages = append(messages, model.HistoryMessage{
					ID: usage.ID, Role: model.MessageRoleAssistant,
					StartedAt: usage.FinishedAt, RoundUsage: &record,
				})
			}
			continue
		}
		fallbackPosition := int64(i)
		if len(sourceOffsets) == len(chatMessages) {
			fallbackPosition = sourceOffsets[i]
		}
		messages = appendHistoryMessage(messages, msg, sessionID, fallbackPosition)
	}
	if !isPublic && s != nil {
		id := h.sessionEnvironment(s)
		for i := range messages {
			messages[i].EnvironmentID, messages[i].Workdir = id, s.Workdir
		}
	}
	if !isPublic && s != nil && s.CarryConversationContext && h.canViewHandoffPrompts(ctx, c) {
		index := handoffPromptIndex(ctx, jobID, sessionID)
		for i := range messages {
			if messages[i].Role == model.MessageRoleUser {
				messages[i].HandoffPrompt = handoffPromptReference(index, sessionID, messages[i].ID)
			}
		}
	}

	return messages
}

func (h *Handler) writeMessageHistory(ctx context.Context, c *app.RequestContext, resp model.GetMessagesResponse) {
	// Public share responses carry the minimal display projection of the
	// AI Provider this session references so the read-only share page can render
	// renamed / deleted AI Providers without any catalog access of its own.
	if publicJob, isPublic := getPublicJob(c); isPublic {
		refs := []string{resp.Type}
		for _, message := range resp.Messages {
			if handoff := message.ProviderHandoff; handoff != nil {
				refs = append(refs, handoff.FromAIProviderID, handoff.ToAIProviderID)
			}
		}
		c.JSON(http.StatusOK, model.PublicGetMessagesResponse{
			SessionID:   resp.SessionID,
			Type:        resp.Type,
			Messages:    resp.Messages,
			AIProviders: h.resolvePublicAIProviders(ctx, refs, publicJob.ID),
			Page:        resp.Page,
		})
		return
	}
	c.JSON(http.StatusOK, resp)
}

// appendHistoryMessage projects a stored transcript record into the rows used
// by the Session view. The group feed uses the same attachment and tool metadata.
func appendHistoryMessage(messages []model.HistoryMessage, msg *chatmessage.Message, sessionID string, fallbackPosition int64) []model.HistoryMessage {
	if msg.Role == chatmessage.System {
		return messages
	}

	content := msg.Content
	var imageUrls []string
	var fileAttachments []model.FileAttachment

	// Extract text content and image URLs from UserInputMultiContent (multimodal user input)
	if len(msg.UserInputMultiContent) > 0 {
		var textParts []string
		for _, part := range msg.UserInputMultiContent {
			switch part.Type {
			case chatmessage.TextPart:
				if part.Text != "" {
					textParts = append(textParts, part.Text)
				}
			case chatmessage.ImagePart:
				if part.Image != nil {
					if lp, ok := part.Image.Extra[msgextra.KeyLocalPath].(string); ok && lp != "" {
						imageUrls = append(imageUrls, lp)
					} else if part.Image.URL != nil && *part.Image.URL != "" {
						imageUrls = append(imageUrls, *part.Image.URL)
					} else if part.Image.Base64Data != nil && *part.Image.Base64Data != "" {
						mimeType := part.Image.MIMEType
						if mimeType == "" {
							mimeType = "image/png"
						}
						imageUrls = append(imageUrls, fmt.Sprintf("data:%s;base64,%s", mimeType, *part.Image.Base64Data))
					}
				}
			case chatmessage.FilePart:
				if part.File != nil {
					path := ""
					if lp, ok := part.File.Extra[msgextra.KeyLocalPath].(string); ok {
						path = lp
					} else if part.File.URL != nil {
						path = *part.File.URL
					}
					if path != "" {
						fileAttachments = append(fileAttachments, model.FileAttachment{
							Path: path, Name: part.File.Name, MIMEType: part.File.MIMEType,
							Size: toInt64(part.File.Extra[msgextra.KeyFileSize]),
						})
					}
				}
			}
		}
		if len(textParts) > 0 {
			content = strings.Join(textParts, "\n")
		}
	} else if msg.Role == chatmessage.User {
		content, imageUrls = extractHistoryLocalImageURLs(content)
	}
	if msg.Extra != nil {
		if rawAttachments, ok := msg.Extra[msgextra.KeyFileAttachments]; ok {
			fileAttachments = decodeHistoryFileAttachments(rawAttachments)
		}
		if original, ok := msg.Extra[msgextra.KeyOriginalUserContent].(string); ok {
			content = original
		} else {
			content = stripAttachmentPromptPrefix(content, fileAttachments)
		}
	}

	historyMsg := model.HistoryMessage{
		ID:               msg.TranscriptID(sessionID, fallbackPosition),
		Role:             model.MessageRole(msg.Role),
		Content:          content,
		ReasoningContent: msg.ReasoningContent,
		ImageUrls:        imageUrls,
		FileAttachments:  fileAttachments,
	}

	// Duration timestamps from Extra
	if msg.Extra != nil {
		if v, ok := msg.Extra[msgextra.KeyStartedAt]; ok {
			historyMsg.StartedAt = toInt64(v)
		}
		if v, ok := msg.Extra[msgextra.KeyFinishedAt]; ok {
			historyMsg.FinishedAt = toInt64(v)
		}
		if v, ok := msg.Extra[msgextra.KeyThoughtStartedAt]; ok {
			historyMsg.ThoughtStartedAt = toInt64(v)
		}
		if v, ok := msg.Extra[msgextra.KeyThoughtFinishedAt]; ok {
			historyMsg.ThoughtFinishedAt = toInt64(v)
		}
	}

	// If the message has a separate thought SSE ID, emit the thought as
	// its own history entry so the frontend can correlate both SSE
	// messages (thought + content) with their history counterparts.
	// The thought entry carries the thinking time window so the UI can
	// render the duration badge on history replay.
	if msg.Extra != nil {
		if tid, ok := msg.Extra[msgextra.KeyThoughtMsgID].(string); ok && tid != "" && msg.ReasoningContent != "" {
			thoughtMsg := model.HistoryMessage{
				ID:                tid,
				Role:              model.MessageRole(msg.Role),
				ReasoningContent:  msg.ReasoningContent,
				IsThinking:        true,
				StartedAt:         historyMsg.ThoughtStartedAt,
				ThoughtStartedAt:  historyMsg.ThoughtStartedAt,
				ThoughtFinishedAt: historyMsg.ThoughtFinishedAt,
			}
			messages = append(messages, thoughtMsg)
			// Remove reasoning from the main entry since it's now separate.
			historyMsg.ReasoningContent = ""
		}
	}

	if msg.Extra != nil {
		if v, ok := msg.Extra[msgextra.KeyShellOutput]; ok {
			if b, ok := v.(bool); ok && b {
				historyMsg.IsShellOutput = true
			}
		}
	}

	if msg.ToolCallID != "" {
		historyMsg.ToolCallID = msg.ToolCallID
		// The round builder prefixes failed tool results with
		// msgextra.FailedPrefix on disk so the LLM sees the failure in
		// subsequent rounds. Surface that as a structured flag here
		// so the frontend can render the error badge without parsing
		// the content itself. Placeholder messages (distinct prefix
		// "[placeholder]") are NOT failed; they get their own
		// Placeholder flag below.
		if strings.HasPrefix(content, msgextra.FailedPrefix) {
			historyMsg.Failed = true
		}

		// Placeholder tool results were synthesised by the round
		// builder when a round flushed without a real tool result —
		// typically because the run was cancelled / interrupted, or
		// because a later message superseded an incomplete round.
		// The client would otherwise paint these as green
		// "Completed" bubbles on reload (content doesn't match
		// "[failed]", and the post-load sweep forces every
		// Processing tool to Success), contradicting what the user
		// last saw before the interruption. Surface the placeholder
		// flag + reason so the UI can render them with a distinct
		// "incomplete" state.
		if msg.Extra != nil {
			if v, ok := msg.Extra[msgextra.KeyPlaceholderToolResult]; ok {
				if b, ok := v.(bool); ok && b {
					historyMsg.Placeholder = true
					historyMsg.PlaceholderReason = strings.TrimSpace(
						strings.TrimPrefix(content, msgextra.PlaceholderPrefix),
					)
				}
			}
		}
	}

	if len(msg.ToolCalls) > 0 {
		historyMsg.ToolCalls = make([]model.ToolCallInfo, len(msg.ToolCalls))
		for j, tc := range msg.ToolCalls {
			historyMsg.ToolCalls[j] = model.ToolCallInfo{
				ID:        tc.ID,
				Name:      tc.Function.Name,
				Arguments: tc.Function.Arguments,
			}
		}
	}

	return append(messages, historyMsg)
}

// GetSessionTokenUsage keeps the full-history token scan off the paged message
// critical path. Clients request it after the latest page is already visible.
func (h *Handler) GetSessionTokenUsage(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	sessionID := c.Param("sessionId")
	if sessionID == "" {
		httputil.BadRequest(c, "sessionId is required")
		return
	}
	s, _, ok := h.getSessionByID(sessionID)
	if !ok {
		s, ok = h.reloadSessionByID(sessionID)
		if !ok {
			httputil.NotFound(c, "session not found")
			return
		}
	}
	j, ok := h.jobService.Get(s.JobID)
	if !ok {
		httputil.NotFound(c, "job not found for session")
		return
	}
	chatMessages, err := h.transcriptStore.Load(ctx, j.AgentID, s.JobID, sessionID)
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, model.SessionTokenUsageResponse{
		TokenUsage: model.TokenUsage{
			TotalTokens: tokenizer.MessagesTokenCounter(ctx, chatMessages),
			Estimated:   true,
		},
	})
}

func decodeHistoryFileAttachments(value any) []model.FileAttachment {
	if value == nil {
		return nil
	}
	data, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var attachments []model.FileAttachment
	if err := json.Unmarshal(data, &attachments); err != nil {
		return nil
	}
	return attachments
}

func stripAttachmentPromptPrefix(content string, attachments []model.FileAttachment) string {
	if content == "" || len(attachments) == 0 {
		return content
	}
	remaining := content
	for _, attachment := range attachments {
		line := model.RequestMessage{FileAttachments: []model.FileAttachment{attachment}}.FileAttachmentPromptPrefix()
		if !strings.HasPrefix(remaining, line) {
			return content
		}
		remaining = strings.TrimPrefix(remaining, line)
	}
	return remaining
}

// extractHistoryLocalImageURLs reconstructs imageUrls from the leading markdown
// image lines Sophia prepends to persisted user messages. Parsing whole prefix
// lines (instead of stopping at the first ')') preserves valid POSIX paths that
// contain parentheses and avoids stripping user-authored inline markdown later
// in the message. Remote / placeholder / relative tags remain visible text.
func extractHistoryLocalImageURLs(content string) (string, []string) {
	if content == "" {
		return "", nil
	}

	lines := strings.Split(content, "\n")
	cleanedLines := make([]string, 0, len(lines))
	imageUrls := make([]string, 0)
	readingImagePrefix := true
	const prefix = "![image]("
	for _, line := range lines {
		if readingImagePrefix && strings.HasPrefix(line, prefix) && strings.HasSuffix(line, ")") {
			path := line[len(prefix) : len(line)-1]
			if filepath.IsAbs(path) {
				imageUrls = append(imageUrls, path)
				continue
			}
		}

		readingImagePrefix = false
		cleanedLines = append(cleanedLines, line)
	}

	return strings.Join(cleanedLines, "\n"), imageUrls
}

// toInt64 extracts an int64 from a value that may be stored as float64
// (JSON round-trip via map[string]any) or as int64 (in-memory).
func toInt64(v any) int64 {
	switch n := v.(type) {
	case int64:
		return n
	case float64:
		return int64(n)
	case int:
		return int64(n)
	default:
		return 0
	}
}
