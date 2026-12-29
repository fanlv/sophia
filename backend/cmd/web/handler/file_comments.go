package handler

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/filecomments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) FileComments(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	principal, ok := CurrentPrincipal(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	path, ok := h.fileCommentTarget(ctx, c)
	if !ok {
		return
	}

	var req struct {
		model.FileCommentAnchor
		ID        string `json:"id"`
		Content   string `json:"content"`
		UndoToken string `json:"undoToken"`
	}
	method := string(c.Method())
	if method == http.MethodPost || method == http.MethodPatch || method == http.MethodPut {
		if err := c.BindJSON(&req); err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}
	}
	var comments []model.FileComment
	var err error
	var undoToken string
	switch method {
	case http.MethodGet:
		comments, err = h.fileCommentsService.List(path)
	case http.MethodPost:
		if !h.lockUserData(c, principal.User.ID) {
			return
		}
		defer h.userDataMu.RUnlock()
		comments, err = h.fileCommentsService.Create(path, req.ID, req.Content, req.FileCommentAnchor, principal.User)
	case http.MethodPatch:
		comments, err = h.fileCommentsService.Change(path, c.Param("commentId"), principal.User.ID, &req.Content)
	case http.MethodPut:
		if !h.lockUserData(c, principal.User.ID) {
			return
		}
		defer h.userDataMu.RUnlock()
		canDeleteOthers := h.authService.HasPermission(principal, auth.PermissionSystemManage)
		comments, err = h.fileCommentsService.Restore(path, principal.User.ID, req.UndoToken, canDeleteOthers)
	case http.MethodDelete:
		if id := c.Param("commentId"); id != "" {
			comments, err = h.fileCommentsService.Change(path, id, principal.User.ID, nil)
		} else {
			canDeleteOthers := h.authService.HasPermission(principal, auth.PermissionSystemManage)
			comments, undoToken, err = h.fileCommentsService.DeleteAll(path, principal.User.ID, canDeleteOthers, c.Query("undo") == "1")
		}
	}
	switch {
	case errors.Is(err, filecomments.ErrInvalid):
		httputil.BadRequest(c, err.Error())
	case errors.Is(err, filecomments.ErrNotFound):
		httputil.NotFound(c, err.Error())
	case errors.Is(err, filecomments.ErrForbidden):
		c.JSON(http.StatusForbidden, map[string]string{"error": err.Error()})
	case errors.Is(err, filecomments.ErrConflict):
		c.JSON(http.StatusConflict, map[string]string{"error": err.Error()})
	case err != nil:
		httputil.InternalErrorLog(ctx, c, "FileComments", err)
	default:
		if comments == nil {
			comments = []model.FileComment{}
		}
		response := map[string]any{"comments": comments, "undoClearSupported": true}
		if undoToken != "" {
			response["undoToken"] = undoToken
		}
		c.JSON(http.StatusOK, response)
	}
}

func (h *Handler) fileCommentTarget(ctx context.Context, c *app.RequestContext) (string, bool) {
	permission := environments.FileRead
	if string(c.Method()) != http.MethodGet {
		permission = environments.FileWrite
	}
	environmentID, ok := h.fileEnvironment(c, fileExecutionTarget{}, permission)
	if !ok {
		return "", false
	}
	if environmentID == model.LocalEnvironmentID {
		return fileCommentPath(ctx, c)
	}
	path := strings.TrimSpace(string(c.Query("path")))
	var meta daemon.FileInfo
	if err := h.environments.Call(ctx, environmentID, daemon.Request{Operation: daemon.OpStat, Path: path}, &meta); err != nil {
		writeRemoteFileError(c, err)
		return "", false
	}
	if meta.Dir {
		httputil.BadRequest(c, "path must be a regular file")
		return "", false
	}
	return environmentID + ":" + filepath.Clean(path), true
}

func fileCommentPath(ctx context.Context, c *app.RequestContext) (string, bool) {
	path := strings.TrimSpace(string(c.Query("path")))
	if !filepath.IsAbs(path) {
		httputil.BadRequest(c, "path must be absolute")
		return "", false
	}
	path = filepath.Clean(path)
	if fileReaderForPath(path, true) == nil {
		filePathForbidden(c)
		return "", false
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		reportFileReadError(ctx, c, "FileComments/resolve", err)
		return "", false
	}
	if fileReaderForPath(resolved, true) == nil {
		filePathForbidden(c)
		return "", false
	}
	info, err := os.Stat(resolved)
	if err != nil {
		reportFileReadError(ctx, c, "FileComments/stat", err)
		return "", false
	}
	if !info.Mode().IsRegular() {
		httputil.BadRequest(c, "path must be a regular file")
		return "", false
	}
	return resolved, true
}
