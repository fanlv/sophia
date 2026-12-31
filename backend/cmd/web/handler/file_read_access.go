package handler

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/fileserver"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	typepath "github.com/fanlv/sophia/backend/types/path"
)

func systemTempRoots() []string {
	if runtime.GOOS == "darwin" {
		return []string{"/tmp", "/private/tmp"}
	}
	if filepath.IsAbs("/tmp") {
		return []string{"/tmp"}
	}
	return nil
}

// fileReaderForPath grants the system temporary directory only to authenticated
// read endpoints. The ordinary allowlist also controls writes and public shares.
func fileReaderForPath(path string, allowSystemTemp bool) fileserver.FileReader {
	if allowSystemTemp {
		for _, root := range systemTempRoots() {
			relative, err := filepath.Rel(root, path)
			if err != nil || !filepath.IsLocal(relative) {
				continue
			}
			if isPrivateFilePath(path) || !hasPathPrefix(path, root) {
				return nil
			}
			return fileserver.NewRootFileReader(root)
		}
	}
	if isPathInAllowedRegion(path) {
		return fileserver.GetFileManager()
	}
	return nil
}

func userUploadsDir(userID string) (string, error) {
	dir, err := typepath.UploadsDir()
	if err != nil {
		return "", err
	}
	if userID == "" || userID == "system" {
		return dir, nil
	}
	return filepath.Join(dir, "users", userID), nil
}

// The raw Job and upload trees are private. A preview can read only a
// session artifact in its authorized Job or an attachment linked to it.
func (h *Handler) conversationFileReader(ctx context.Context, c *app.RequestContext, path, jobID string, shared bool) fileserver.FileReader {
	uploads, _ := typepath.UploadsDir()
	if uploads != "" && hasPathPrefix(path, uploads) {
		if !shared {
			if dir, err := userUploadsDir(currentUserID(c)); err == nil && dir != uploads && hasPathPrefix(path, dir) {
				return fileserver.NewRootFileReader(dir)
			}
		}
		if current, ok := h.fileJob(c, jobID); ok && h.jobReferencesUpload(ctx, current, path) {
			return fileserver.NewRootFileReader(uploads)
		}
		return nil
	}
	if jobs, err := typepath.JobsDir(); err == nil && hasPathPrefix(path, jobs) {
		if current, ok := h.fileJob(c, jobID); ok {
			root := typepath.LocalSessionsDir(current.ID)
			if hasPathPrefix(path, root) {
				return fileserver.NewRootFileReader(root)
			}
		}
		return nil
	}
	return fileReaderForPath(path, !shared)
}

// Output attachments are kept with the transcript on the Sophia host,
// including when the ACP process ran on a remote daemon. The ordinary
// conversationFileReader still authorizes the job and enforces its root.
func (h *Handler) localSessionAttachment(c *app.RequestContext, jobID, path string) bool {
	job, ok := h.fileJob(c, jobID)
	if !ok {
		return false
	}
	root := typepath.LocalSessionsDir(job.ID)
	rel, err := filepath.Rel(root, path)
	if err != nil || !filepath.IsLocal(rel) {
		return false
	}
	parts := strings.Split(filepath.ToSlash(rel), "/")
	return len(parts) == 4 && parts[1] == "attachments" && hasPathPrefix(path, root)
}

func filePathForbidden(c *app.RequestContext) {
	c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "access denied: path is outside allowed directories"})
}

func reportFileReadError(ctx context.Context, c *app.RequestContext, op string, err error) {
	switch {
	case errors.Is(err, os.ErrNotExist):
		httputil.NotFound(c, err.Error())
	case errors.Is(err, os.ErrPermission):
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, fileserver.ErrUnsupportedFileMode):
		httputil.BadRequest(c, err.Error())
	default:
		httputil.InternalErrorLog(ctx, c, op, err)
	}
}
