package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"syscall"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/fileserver"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/reader"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) readerContext(ctx context.Context, c *app.RequestContext) (reader.Browser, repository.ReaderScope, bool) {
	c.Header("Cache-Control", "no-store")
	id := model.ExecutionEnvironmentID(c.Query("environmentId"))
	scope := repository.ReaderScope{UserID: currentUserID(c), EnvironmentID: id}
	if !h.requireEnvironment(c, id, environments.FileRead) {
		return reader.Browser{}, scope, false
	}
	browser := reader.Browser{FS: readerWorkspace{environmentID: id, environments: h.environments}}
	if id == model.LocalEnvironmentID {
		browser.Home, _ = os.UserHomeDir()
		browser.Base, _ = defaultBrowseRoot()
		return browser, scope, true
	}
	details, err := h.environments.Details(id)
	if err != nil {
		writeReaderError(ctx, c, err)
		return browser, scope, false
	}
	if len(details.Roots) > 0 {
		browser.Base = details.Roots[0]
	}
	return browser, scope, true
}

func writeReaderError(ctx context.Context, c *app.RequestContext, err error) {
	var status int
	switch {
	case errors.Is(err, os.ErrNotExist):
		status = http.StatusNotFound
	case errors.Is(err, os.ErrPermission), errors.Is(err, daemon.ErrPathPermission):
		status = http.StatusForbidden
	case errors.Is(err, reader.ErrInvalid), errors.Is(err, fileserver.ErrUnsupportedFileMode), errors.Is(err, syscall.ENOTDIR):
		status = http.StatusBadRequest
	case errors.Is(err, reader.ErrUnsupported):
		status = http.StatusUnsupportedMediaType
	case errors.Is(err, reader.ErrTooLarge):
		status = http.StatusRequestEntityTooLarge
	case errors.Is(err, reader.ErrConflict):
		status = http.StatusConflict
	case errors.Is(err, context.DeadlineExceeded):
		status = http.StatusGatewayTimeout
	case errors.Is(err, environments.ErrOffline), errors.Is(err, environments.ErrInactive), errors.Is(err, environments.ErrNotFound):
		httputil.MapError(c, err, environmentErrors)
		return
	default:
		httputil.InternalErrorLog(ctx, c, "Reader", err)
		return
	}
	c.JSON(status, httputil.ErrResponse{Code: -1, Msg: err.Error()})
}

func bindReaderJSON(c *app.RequestContext, value any, maxBytes int) bool {
	if len(c.Request.Body()) > maxBytes {
		c.JSON(http.StatusRequestEntityTooLarge, httputil.ErrResponse{Code: -1, Msg: "请求内容过长。"})
		return false
	}
	if err := c.BindJSON(value); err != nil {
		httputil.BadRequest(c, err.Error())
		return false
	}
	return true
}

func (h *Handler) ReaderLibrary(ctx context.Context, c *app.RequestContext) {
	browser, scope, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	method := string(c.Method())
	if method != http.MethodGet {
		if !h.lockUserData(c, scope.UserID) {
			return
		}
		defer h.userDataMu.RUnlock()
	}
	var roots []model.ReaderRoot
	var err error
	switch method {
	case http.MethodGet:
		roots, err = h.readerLibrary.Roots(scope)
	case http.MethodPost:
		var req struct {
			Path string `json:"path"`
		}
		if !bindReaderJSON(c, &req, 8192) {
			return
		}
		var entry reader.Entry
		entry, err = browser.Resolve(ctx, req.Path)
		if err == nil {
			roots, err = h.readerLibrary.AddRoot(scope, entry)
		}
	case http.MethodDelete:
		roots, err = h.readerLibrary.RemoveRoot(scope, c.Query("root"))
	}
	readerResponse(ctx, c, map[string]any{"roots": roots, "home": browser.Home}, err)
}

func (h *Handler) ReaderOpenedDirs(ctx context.Context, c *app.RequestContext) {
	browser, scope, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	method := string(c.Method())
	if method != http.MethodGet {
		if !h.lockUserData(c, scope.UserID) {
			return
		}
		defer h.userDataMu.RUnlock()
	}
	var result struct {
		OpenedDirs []string `json:"openedDirs"`
		Path       string   `json:"path,omitempty"`
	}
	var err error
	switch method {
	case http.MethodGet:
		result.OpenedDirs, err = h.readerLibrary.OpenedDirs(scope)
	case http.MethodPost:
		var req struct {
			Path     string `json:"path"`
			Replaces string `json:"replaces"`
		}
		if !bindReaderJSON(c, &req, 16384) {
			return
		}
		name, pathErr := reader.AbsolutePath(req.Path)
		if pathErr != nil {
			writeReaderError(ctx, c, pathErr)
			return
		}
		entry, statErr := browser.FS.Stat(ctx, name)
		if statErr != nil {
			writeReaderError(ctx, c, statErr)
			return
		}
		result.Path = entry.Path
		result.OpenedDirs, err = h.readerLibrary.OpenDirectory(scope, entry, req.Replaces)
	case http.MethodPut:
		var req struct {
			Paths []string `json:"paths"`
		}
		if !bindReaderJSON(c, &req, 1<<20) {
			return
		}
		result.OpenedDirs, err = h.readerLibrary.ImportOpenedDirs(scope, req.Paths)
	case http.MethodDelete:
		result.OpenedDirs, err = h.readerLibrary.RemoveOpenedDir(scope, c.Query("path"))
	}
	readerResponse(ctx, c, result, err)
}

func (h *Handler) ReaderIndex(ctx context.Context, c *app.RequestContext) {
	browser, scope, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	root, err := h.readerLibrary.Root(scope, c.Query("root"))
	if err != nil {
		writeReaderError(ctx, c, err)
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	index, err := browser.Scan(ctx, root.Path)
	readerResponse(ctx, c, index, err)
}

func (h *Handler) ReaderSearch(ctx context.Context, c *app.RequestContext) {
	_, scope, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	query := c.Query("q")
	if len(query) > 2048 {
		writeReaderError(ctx, c, fmt.Errorf("%w：搜索关键词过长。", reader.ErrInvalid))
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	workspace := readerWorkspace{environmentID: scope.EnvironmentID, environments: h.environments}
	result, err := h.readerLibrary.Search(ctx, scope, fileserver.SearchOptions{Query: query, ShowHidden: c.Query("hidden") == "1"}, workspace.Search)
	readerResponse(ctx, c, result, err)
}

func (h *Handler) ReaderOpenPath(ctx context.Context, c *app.RequestContext) {
	browser, _, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	var req struct {
		Path       string `json:"path"`
		ShowHidden bool   `json:"showHidden"`
	}
	if !bindReaderJSON(c, &req, 8192) {
		return
	}
	result, err := browser.OpenPath(ctx, req.Path, req.ShowHidden)
	readerResponse(ctx, c, result, err)
}

func (h *Handler) ReaderList(ctx context.Context, c *app.RequestContext) {
	browser, _, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	listing, err := browser.Directory(ctx, c.Query("path"), c.Query("hidden") == "1")
	readerResponse(ctx, c, listing, err)
}

func (h *Handler) readerFilePath(c *app.RequestContext, scope repository.ReaderScope) (name, base string, err error) {
	name = c.Query("path")
	if id := c.Query("root"); id != "" {
		root, err := h.readerLibrary.Root(scope, id)
		if err != nil {
			return "", "", err
		}
		name, err = reader.LibraryPath(root.Path, name)
		return name, root.Path, err
	}
	name, err = reader.AbsolutePath(name)
	return name, "", err
}

func (h *Handler) ReaderFile(ctx context.Context, c *app.RequestContext) {
	browser, scope, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	name, base, err := h.readerFilePath(c, scope)
	if err != nil {
		writeReaderError(ctx, c, err)
		return
	}
	document, err := browser.Read(ctx, name, base)
	readerResponse(ctx, c, document, err)
}

func (h *Handler) ReaderImage(ctx context.Context, c *app.RequestContext) {
	browser, scope, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	name, base, err := h.readerFilePath(c, scope)
	if err != nil {
		writeReaderError(ctx, c, err)
		return
	}
	file, contentType, err := browser.Image(ctx, name, base)
	if err != nil {
		writeReaderError(ctx, c, err)
		return
	}
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Cross-Origin-Resource-Policy", "same-origin")
	if contentType == "image/svg+xml" {
		c.Header("Content-Security-Policy", inlineSVGCSP)
	}
	c.SetContentType(contentType)
	c.SetBodyStream(file, int(file.Size))
}

func (h *Handler) ReaderComments(ctx context.Context, c *app.RequestContext) {
	browser, scope, ok := h.readerContext(ctx, c)
	if !ok {
		return
	}
	method := string(c.Method())
	var req struct {
		Path     string                `json:"path"`
		Comments []model.ReaderComment `json:"comments"`
		model.ReaderComment
	}
	req.Path, req.ID = c.Query("path"), c.Query("id")
	if method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch {
		limit := 256 << 10
		if method == http.MethodPut {
			limit = 32 << 20
		}
		if !bindReaderJSON(c, &req, limit) {
			return
		}
		if method == http.MethodPut && req.Comments == nil {
			httputil.BadRequest(c, "评论列表格式不正确。")
			return
		}
	}
	name, err := reader.AbsolutePath(req.Path)
	if err != nil {
		writeReaderError(ctx, c, err)
		return
	}
	if supported, _ := reader.TextFormat(name); !supported {
		writeReaderError(ctx, c, reader.ErrUnsupported)
		return
	}
	entry, err := browser.FS.Stat(ctx, name)
	if err != nil || entry.Dir {
		if err == nil {
			err = fileserver.ErrUnsupportedFileMode
		}
		writeReaderError(ctx, c, err)
		return
	}
	if method != http.MethodGet {
		if !h.lockUserData(c, scope.UserID) {
			return
		}
		defer h.userDataMu.RUnlock()
	}
	var result reader.CommentResult
	switch method {
	case http.MethodGet:
		result, err = h.readerLibrary.Comments(scope, entry.Path)
	case http.MethodPost:
		result, err = h.readerLibrary.AddComment(scope, entry.Path, req.ReaderComment)
	case http.MethodPatch:
		result, err = h.readerLibrary.EditComment(scope, entry.Path, req.ID, req.Content)
	case http.MethodDelete:
		result, err = h.readerLibrary.RemoveComment(scope, entry.Path, req.ID)
	case http.MethodPut:
		result, err = h.readerLibrary.RestoreComments(scope, entry.Path, req.Comments)
	}
	readerResponse(ctx, c, result, err)
}

func readerResponse(ctx context.Context, c *app.RequestContext, result any, err error) {
	if err != nil {
		writeReaderError(ctx, c, err)
		return
	}
	c.JSON(http.StatusOK, result)
}
