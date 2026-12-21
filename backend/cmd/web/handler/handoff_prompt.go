package handler

import (
	"context"
	"errors"
	"net/http"
	"os"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) providerHandoff(ctx context.Context, from, to *model.Session) *model.AIProviderHandoff {
	reference := func(s *model.Session) string {
		if s == nil {
			return ""
		}
		if s.AIProviderID != "" {
			return s.AIProviderID
		}
		if s.Type != "" && h.aiProviderCatalog != nil {
			if entry, found, err := h.aiProviderCatalog.Resolve(ctx, s.Type); err == nil && found {
				return entry.AIProviderID
			}
		}
		return s.Type
	}
	fromID, toID := reference(from), reference(to)
	if fromID == "" || toID == "" || fromID == toID {
		return nil
	}
	return &model.AIProviderHandoff{FromAIProviderID: fromID, ToAIProviderID: toID}
}

func (h *Handler) handoffPromptDebugEnabled(ctx context.Context) bool {
	if h.settingsService == nil {
		return false
	}
	settings, err := h.settingsService.GetSettings()
	if err != nil {
		logger.Warnf(ctx, "load handoff prompt setting: %v", err)
		return false
	}
	return settings != nil && settings.DebugHandoffPrompts
}

func (h *Handler) canViewHandoffPrompts(ctx context.Context, c *app.RequestContext) bool {
	principal, ok := CurrentPrincipal(c)
	return ok && h.authService.HasPermission(principal, auth.PermissionConfigRead) && h.handoffPromptDebugEnabled(ctx)
}

func handoffPromptIndex(ctx context.Context, jobID, sessionID string) repository.HandoffPromptIndex {
	index, err := repository.ListHandoffPrompts(jobID, sessionID)
	if err != nil {
		logger.Warnf(ctx, "list handoff prompts for session %q: %v", sessionID, err)
	}
	return index
}

func handoffPromptReference(index repository.HandoffPromptIndex, sessionID, messageID string) *model.HandoffPromptReference {
	if !index.Contains(messageID) {
		return nil
	}
	return &model.HandoffPromptReference{SessionID: sessionID, MessageID: messageID}
}

func (h *Handler) GetHandoffPrompt(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	messageID := string(c.Query("messageId"))
	if messageID == "" {
		httputil.BadRequest(c, "messageId is required")
		return
	}
	if !h.handoffPromptDebugEnabled(ctx) {
		httputil.NotFound(c, "handoff prompt debugging is disabled")
		return
	}
	s, ok := h.lookupSession(c.Param("sessionId"))
	if !ok || s.Deleted || !s.CarryConversationContext {
		httputil.NotFound(c, "handoff prompt not found")
		return
	}
	j, ok := h.jobService.Get(s.JobID)
	if !ok || j.Deleted || !sessionBelongsToJob(j, s.ID) {
		httputil.NotFound(c, "handoff prompt not found")
		return
	}
	prompt, err := repository.LoadHandoffPrompt(j.ID, s.ID, messageID)
	if errors.Is(err, os.ErrNotExist) {
		httputil.NotFound(c, "handoff prompt not found")
		return
	}
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "prompt": prompt})
}
