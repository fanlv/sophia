package handler

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/session"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) SearchSessionMessages(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	query := strings.TrimSpace(c.Query("q"))
	if query == "" || utf8.RuneCountInString(query) > session.MaxSearchQueryLength {
		httputil.BadRequest(c, "q must contain 1 to 256 characters")
		return
	}
	var after *session.SearchPosition
	if raw := c.Query("after"); raw != "" {
		var position session.SearchPosition
		if !decodeMessageCursor(raw, &position) || position.JobID == "" || position.SessionID == "" || position.MessageID == "" {
			httputil.BadRequest(c, "invalid search cursor")
			return
		}
		after = &position
	}
	scope := jobViewScope(c)
	jobs := slices.DeleteFunc(h.jobService.List(), func(j *model.Job) bool { return !scope.Allows(j) })
	results, next, err := session.SearchMessages(ctx, h.transcriptStore, jobs, query, after)
	if err != nil {
		if errors.Is(err, session.ErrSearchPositionChanged) || errors.Is(err, repository.ErrMessagePageChanged) {
			httputil.Conflict(c, err.Error())
		} else {
			httputil.InternalError(c, err.Error())
		}
		return
	}
	response := model.SessionMessageSearchResponse{Results: results}
	if next != nil {
		data, err := json.Marshal(next)
		if err != nil {
			httputil.InternalError(c, err.Error())
			return
		}
		response.NextCursor = base64.RawURLEncoding.EncodeToString(data)
	}
	c.JSON(http.StatusOK, response)
}
