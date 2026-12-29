package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/fileserver"
	fsmodel "github.com/fanlv/sophia/backend/pkg/fileserver/model"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) FileShareCreate(ctx context.Context, c *app.RequestContext) {
	var req struct {
		Path string `json:"path"`
		fileExecutionTarget
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request")
		return
	}
	req.Path = strings.TrimSpace(req.Path)
	if req.Path == "" {
		httputil.BadRequest(c, "path is required")
		return
	}
	if !filepath.IsAbs(req.Path) {
		httputil.BadRequest(c, "path must be absolute")
		return
	}
	req.Path = filepath.Clean(req.Path)
	environmentID, ok := h.fileEnvironment(c, req.fileExecutionTarget, environments.Share)
	if !ok {
		return
	}
	target := model.FileShareTarget{Path: req.Path}
	if environmentID != model.LocalEnvironmentID {
		var info daemon.FileInfo
		if err := h.environments.Call(ctx, environmentID, daemon.Request{Operation: daemon.OpStat, Path: req.Path}, &info); err != nil {
			writeRemoteFileError(c, err)
			return
		}
		if info.Dir {
			httputil.BadRequest(c, "path must be a regular file")
			return
		}
		target.EnvironmentID = environmentID
	} else if !isPathInAllowedRegion(req.Path) {
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "access denied: path is outside allowed directories"})
		return
	}

	share, err := h.fileShareService.Create(target)
	if err != nil {
		c.JSON(http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "token": share.Token, "path": share.Path})
}

func (h *Handler) FileShareDelete(_ context.Context, c *app.RequestContext) {
	var req struct {
		Token string `json:"token"`
		Path  string `json:"path"`
		fileExecutionTarget
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request")
		return
	}

	token := strings.TrimSpace(req.Token)
	if token == "" {
		path := strings.TrimSpace(req.Path)
		if path == "" {
			httputil.BadRequest(c, "token or path is required")
			return
		}
		id, ok := h.fileEnvironment(c, req.fileExecutionTarget, environments.Share)
		if !ok {
			return
		}
		share, ok := h.fileShareService.GetByTarget(shareTarget(path, id))
		if !ok {
			c.JSON(http.StatusOK, map[string]any{"code": 0, "ok": true})
			return
		}
		token = share.Token
	}
	if share, ok := h.fileShareService.Get(token); ok {
		if share.PushMessage.ID != "" {
			httputil.NotFound(c, "file share not found")
			return
		}
		if !h.requireEnvironment(c, share.EnvironmentID, environments.Share) {
			return
		}
	}

	if err := h.fileShareService.Delete(token); err != nil {
		c.JSON(http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "ok": true})
}

func (h *Handler) FileShareGet(_ context.Context, c *app.RequestContext) {
	path := strings.TrimSpace(string(c.Query("path")))
	if path == "" {
		c.JSON(http.StatusOK, map[string]any{"code": 0, "shared": false})
		return
	}
	id, ok := h.fileEnvironment(c, fileExecutionTarget{}, environments.Share)
	if !ok {
		return
	}
	share, ok := h.fileShareService.GetByTarget(shareTarget(path, id))
	if !ok {
		c.JSON(http.StatusOK, map[string]any{"code": 0, "shared": false})
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "shared": true, "token": share.Token})
}

func shareTarget(path, id string) model.FileShareTarget {
	target := model.FileShareTarget{Path: filepath.Clean(path)}
	if model.ExecutionEnvironmentID(id) != model.LocalEnvironmentID {
		target.EnvironmentID = id
	}
	return target
}

func (h *Handler) fileShareForPreview(c *app.RequestContext) (*model.FileShare, bool) {
	c.Header("Cache-Control", "no-store")
	token := strings.TrimSpace(string(c.Query("fileShareToken")))
	if token == "" {
		c.JSON(http.StatusForbidden, map[string]string{"error": "fileShareToken is required"})
		return nil, false
	}

	share, ok := h.fileShareService.Get(token)
	if !ok {
		c.JSON(http.StatusForbidden, map[string]string{"error": "invalid file share token"})
	}
	return share, ok
}

func (h *Handler) FileShareResolve(_ context.Context, c *app.RequestContext) {
	share, ok := h.fileShareForPreview(c)
	if !ok {
		return
	}
	if share.PushMessage.ID != "" {
		c.JSON(http.StatusOK, map[string]bool{"readOnly": true})
		return
	}
	if share.EnvironmentID != "" && share.EnvironmentID != model.LocalEnvironmentID {
		if h.checkEnvironment(h.withEnvironmentPrincipal(context.Background(), c), share.EnvironmentID, environments.FileRead) != nil {
			c.JSON(http.StatusOK, map[string]bool{"readOnly": true})
			return
		}
		c.JSON(http.StatusOK, map[string]string{"path": share.Path, "environmentId": share.EnvironmentID})
		return
	}
	if !isPathInAllowedRegion(share.Path) {
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "access denied: path is outside allowed directories"})
		return
	}
	c.JSON(http.StatusOK, map[string]string{"path": share.Path})
}

func (h *Handler) PublicReadFile(ctx context.Context, c *app.RequestContext) {
	share, ok := h.fileShareForPreview(c)
	if !ok {
		return
	}
	if share.PushMessage.ID != "" {
		file, name, info := h.openSharedPushMessage(ctx, c, share.PushMessage)
		if file == nil {
			return
		}
		defer file.Close()
		writePublicFilePreview(c, name, info.Size(), info.ModTime(), func() (io.ReadCloser, error) {
			return io.NopCloser(file), nil
		})
		return
	}
	if share.EnvironmentID != "" && share.EnvironmentID != model.LocalEnvironmentID {
		var meta daemon.FileInfo
		stream, err := h.environments.Open(ctx, share.EnvironmentID, daemon.Request{
			Operation: daemon.OpRead, Path: share.Path, Scope: filepath.Dir(share.Path), Size: previewReadFileSizeLimit(share.Path),
		}, &meta)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, httputil.ErrResponse{Code: -1, Msg: "the shared source file is unavailable"})
			return
		}
		defer stream.Close()
		writePublicFilePreview(c, filepath.Base(share.Path), meta.Size, meta.ModTime, func() (io.ReadCloser, error) { return stream, nil })
		return
	}
	h.publicReadFileContent(c, share.Path)
}

func (h *Handler) PublicServeSharedFile(ctx context.Context, c *app.RequestContext) {
	share, ok := h.fileShareForPreview(c)
	if !ok {
		return
	}

	asset := strings.TrimSpace(string(c.Query("asset")))
	if asset == "" {
		asset = strings.TrimSpace(string(c.Query("path")))
	}
	c.Header("Referrer-Policy", "no-referrer")
	if share.PushMessage.ID != "" {
		if asset != "" {
			c.JSON(http.StatusForbidden, map[string]string{"error": "this share only contains the push message body"})
			return
		}
		file, name, info := h.openSharedPushMessage(ctx, c, share.PushMessage)
		if file == nil {
			return
		}
		if info.Size() > maxServeFileSize {
			file.Close()
			httputil.BadRequest(c, "file too large")
			return
		}
		streamPreviewFile(c, name, file, info.Size(), false)
		return
	}
	filePath := share.Path
	if share.EnvironmentID != "" && share.EnvironmentID != model.LocalEnvironmentID {
		dir := filepath.Dir(share.Path)
		if asset != "" {
			if !filepath.IsLocal(asset) {
				httputil.BadRequest(c, "shared asset must be relative to the shared file")
				return
			}
			filePath = filepath.Join(dir, asset)
		}
		h.remoteServeFile(ctx, c, share.EnvironmentID, filePath, dir, true)
		return
	}
	if asset != "" {
		sharedDir := filepath.Dir(share.Path)
		filePath = filepath.Clean(asset)
		if !filepath.IsAbs(filePath) {
			filePath = filepath.Join(sharedDir, filePath)
		}
		if filePath != share.Path {
			relative, err := filepath.Rel(sharedDir, filePath)
			if err != nil || !filepath.IsLocal(relative) || !hasPathPrefix(filePath, sharedDir) {
				c.JSON(http.StatusForbidden, map[string]string{"error": "access denied: path is outside shared directory"})
				return
			}
		}
	}

	h.serveFile(ctx, c, filePath, true)
}

func (h *Handler) openSharedPushMessage(ctx context.Context, c *app.RequestContext, target model.PushMessageShareTarget) (*os.File, string, os.FileInfo) {
	file, title, err := h.taskPush.OpenSharedMessage(target)
	if errors.Is(err, os.ErrNotExist) {
		httputil.NotFound(c, "push message not found")
		return nil, "", nil
	}
	if err == nil {
		info, statErr := file.Stat()
		if statErr == nil {
			ext := filepath.Ext(strings.ToLower(title))
			if ext != ".md" && ext != ".markdown" {
				title += ".md"
			}
			return file, title, info
		}
		file.Close()
		err = statErr
	}
	logger.Errorf(ctx, "[open shared push message] %v", err)
	httputil.InternalError(c, "could not read shared push message")
	return nil, "", nil
}

func (h *Handler) publicReadFileContent(c *app.RequestContext, filePath string) {
	if isPrivateFilePath(filePath) {
		c.JSON(http.StatusForbidden, map[string]string{"error": "access denied: path is outside allowed directories"})
		return
	}
	sb := fileserver.GetFileManager()
	stat, err := sb.FileStat(&fsmodel.FileStatRequest{Path: filePath})
	if err != nil {
		c.JSON(http.StatusInternalServerError, map[string]string{"error": "stat failed"})
		return
	}
	if !stat.Exists {
		c.JSON(http.StatusNotFound, map[string]string{"error": "file not found"})
		return
	}
	if stat.IsDir {
		c.JSON(http.StatusBadRequest, map[string]string{"error": "path is a directory"})
		return
	}
	writePublicFilePreview(c, filepath.Base(filePath), stat.Size, time.Unix(stat.ModTimeUnix, 0), func() (io.ReadCloser, error) {
		return sb.FileDownload(filePath)
	})
}

func writePublicFilePreview(c *app.RequestContext, name string, size int64, modified time.Time, open func() (io.ReadCloser, error)) {
	response := map[string]any{"code": 0, "name": name, "size": size}
	if !modified.IsZero() {
		response["modified"] = modified.UnixMilli()
	}
	readLimit := previewReadFileSizeLimit(name)
	if size > readLimit {
		response["content"] = fmt.Sprintf("[File too large to display inline: %d bytes, max %d.]", size, readLimit)
		response["truncated"] = true
		response["tooLarge"] = true
		c.JSON(http.StatusOK, response)
		return
	}

	reader, err := open()
	if err != nil {
		c.JSON(http.StatusInternalServerError, map[string]string{"error": "read failed"})
		return
	}
	defer reader.Close()

	data, err := io.ReadAll(io.LimitReader(reader, readLimit+1))
	if err != nil {
		c.JSON(http.StatusInternalServerError, map[string]string{"error": "read failed"})
		return
	}
	if int64(len(data)) > readLimit {
		response["content"] = fmt.Sprintf("[File too large to display inline: >%d bytes.]", readLimit)
		response["truncated"] = true
		response["tooLarge"] = true
		c.JSON(http.StatusOK, response)
		return
	}

	n := len(data)
	sample := data[:min(n, binaryDetectSampleSize)]
	sampleOrigLen := len(sample)
	for len(sample) > 0 && !utf8.Valid(sample) {
		sample = sample[:len(sample)-1]
	}
	if (sampleOrigLen > 0 && len(sample) == 0) || !utf8.Valid(sample) || strings.ContainsRune(string(sample), 0) {
		response["content"] = "[Binary file — cannot display]"
		response["binary"] = true
		c.JSON(http.StatusOK, response)
		return
	}

	response["content"] = string(data)
	response["truncated"] = false
	c.JSON(http.StatusOK, response)
}
