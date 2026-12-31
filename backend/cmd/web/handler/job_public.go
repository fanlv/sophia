package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/fileserver"
	fsmodel "github.com/fanlv/sophia/backend/pkg/fileserver/model"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
	typepath "github.com/fanlv/sophia/backend/types/path"
)

// getPublicJob extracts the validated job from context (set by shareTokenMiddleware).
func getPublicJob(c *app.RequestContext) (*model.Job, bool) {
	v, ok := c.Get("publicJob")
	if !ok {
		return nil, false
	}
	j, ok := v.(*model.Job)
	return j, ok
}

// PublicGetSessionMessages serves session messages for a shared job.
// It validates that the requested sessionId belongs to the shared job.
func (h *Handler) PublicGetSessionMessages(ctx context.Context, c *app.RequestContext) {
	job, ok := getPublicJob(c)
	if !ok {
		c.JSON(http.StatusForbidden, map[string]string{"error": "invalid share context"})
		return
	}

	sessionID := c.Param("sessionId")
	if sessionID == "" {
		httputil.BadRequest(c, "sessionId is required")
		return
	}

	// Verify sessionId belongs to this job (interactive or graph node session).
	if !job.HasSession(sessionID) {
		c.JSON(http.StatusForbidden, map[string]string{"error": "session does not belong to this job"})
		return
	}

	// Delegate to the normal handler
	h.GetSessionMessages(ctx, c)
}

// PublicServeFile serves files in a shared Job's session directory and the
// uploads referenced in its transcript.
func (h *Handler) PublicServeFile(ctx context.Context, c *app.RequestContext) {
	job, ok := getPublicJob(c)
	if !ok {
		c.JSON(http.StatusForbidden, map[string]string{"error": "invalid share context"})
		return
	}

	filePath := strings.TrimSpace(string(c.Query("path")))
	if filePath == "" {
		httputil.BadRequest(c, "path is required")
		return
	}
	if !filepath.IsAbs(filePath) {
		httputil.BadRequest(c, "path must be absolute")
		return
	}
	filePath = filepath.Clean(filePath)

	// Resolve symlinks through the shared FileManager so the check runs
	// against the same filesystem view as actual reads.
	sb := fileserver.GetFileManager()
	realPath := filePath
	if r, err := sb.FileEvalSymlinks(&fsmodel.FileEvalSymlinksRequest{Path: filePath}); err == nil {
		realPath = r.ResolvedPath
	}

	// Check allowed directories: job's session dir + global uploads dir.
	allowed := false

	// 1. Job's session directory
	sessDir := typepath.LocalSessionsDir(job.ID)
	realSessDir := sessDir
	if r, err := sb.FileEvalSymlinks(&fsmodel.FileEvalSymlinksRequest{Path: filepath.Clean(sessDir)}); err == nil {
		realSessDir = r.ResolvedPath
	}
	if realPath == realSessDir || strings.HasPrefix(realPath, realSessDir+string(filepath.Separator)) {
		allowed = true
	}

	// 2. Global uploads directory (user-uploaded attachments)
	if !allowed {
		if uploadsDir, err := typepath.UploadsDir(); err == nil {
			realUploadsDir := uploadsDir
			if r, err2 := sb.FileEvalSymlinks(&fsmodel.FileEvalSymlinksRequest{Path: filepath.Clean(uploadsDir)}); err2 == nil {
				realUploadsDir = r.ResolvedPath
			}
			if strings.HasPrefix(realPath, realUploadsDir+string(filepath.Separator)) {
				allowed = h.jobReferencesUpload(ctx, job, filePath)
			}
		}
	}

	if !allowed {
		logger.Debugf(ctx, "[public-serve-file] access denied: path=%s jobId=%s (file is outside the shared Job)", filePath, job.ID)
		c.JSON(http.StatusForbidden, map[string]string{"error": "access denied: path is outside job directory"})
		return
	}

	h.serveFile(ctx, c, filePath, true)
}

func (h *Handler) jobReferencesUpload(ctx context.Context, job *model.Job, path string) bool {
	if h.transcriptStore == nil {
		return false
	}
	uploads, _ := typepath.UploadsDir()
	if uploads != "" && hasPathPrefix(path, filepath.Join(uploads, "users")) {
		ownerDir, err := userUploadsDir(job.OwnerID)
		if err != nil || ownerDir == uploads || !hasPathPrefix(path, ownerDir) {
			return false
		}
	}
	same := func(candidate string) bool { return filepath.IsAbs(candidate) && filepath.Clean(candidate) == path }
	for _, id := range jobAllSessionIDs(job) {
		messages, err := h.transcriptStore.Load(ctx, job.AgentID, job.ID, id)
		if err != nil {
			continue
		}
		for _, message := range messages {
			if message == nil {
				continue
			}
			var files []model.FileAttachment
			if data, err := json.Marshal(message.Extra[msgextra.KeyFileAttachments]); err == nil && json.Unmarshal(data, &files) == nil {
				for _, file := range files {
					if same(file.Path) {
						return true
					}
				}
			}
			var images []string
			if data, err := json.Marshal(message.Extra[msgextra.KeyInputImagePaths]); err == nil && json.Unmarshal(data, &images) == nil {
				for _, image := range images {
					if same(image) {
						return true
					}
				}
			}
			if message.Role != chatmessage.Assistant {
				continue
			}
			parts, _ := splitMediaReplyParts(message.Content)
			for _, part := range parts {
				if same(part.media.Path) {
					return true
				}
			}
		}
	}
	return false
}
