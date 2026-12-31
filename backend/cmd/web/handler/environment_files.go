package handler

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

type fileExecutionTarget struct {
	EnvironmentID string `json:"environmentId,omitempty"`
	AgentID       string `json:"agentId,omitempty"`
	JobID         string `json:"jobId,omitempty"`
}

func (h *Handler) fileJob(c *app.RequestContext, id string) (*model.Job, bool) {
	if shared, ok := getPublicJob(c); ok {
		return shared, true
	}
	if id == "" || h.jobService == nil {
		return nil, false
	}
	current, ok := h.jobService.Get(id)
	return current, ok && !current.Deleted && jobViewScope(c).Allows(current)
}

func (h *Handler) fileEnvironment(c *app.RequestContext, target fileExecutionTarget, permission string) (string, bool) {
	id := firstNonEmptyString(target.EnvironmentID, string(c.Query("environmentId")))
	jobID := firstNonEmptyString(target.JobID, string(c.Query("jobId")))
	agentID := firstNonEmptyString(target.AgentID, string(c.Query("agentId")))
	var bound string
	switch {
	case jobID != "":
		if job, ok := h.fileJob(c, jobID); ok {
			bound = h.jobTarget(job, "").environmentID
			if id != "" && id != bound && job.Mode == model.JobModeInteractive {
				for _, sessionID := range job.SessionIDs {
					if h.jobTarget(job, sessionID).environmentID == id {
						bound = id
						break
					}
				}
			}
		} else {
			httputil.NotFound(c, "file Job not found")
			return "", false
		}
	case agentID != "":
		if h.agentService != nil {
			if agent, ok := h.agentService.Find(agentID); ok {
				bound = model.ExecutionEnvironmentID(agent.EnvironmentID)
			}
		}
		if bound == "" && id != "" && id != model.LocalEnvironmentID {
			httputil.NotFound(c, "file Agent not found")
			return "", false
		}
	}
	if id != "" && bound != "" && id != bound {
		httputil.Conflict(c, "file target has a different execution environment; reopen it from the original task")
		return "", false
	}
	id = model.ExecutionEnvironmentID(firstNonEmptyString(id, bound))
	return id, h.requireEnvironment(c, id, permission)
}

func writeRemoteFileError(c *app.RequestContext, err error) {
	switch {
	case errors.Is(err, os.ErrNotExist):
		httputil.NotFound(c, err.Error())
	case errors.Is(err, daemon.ErrPathPermission):
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, daemon.ErrFileConflict):
		httputil.Conflict(c, err.Error())
	case errors.Is(err, environments.ErrOffline), errors.Is(err, environments.ErrInactive), errors.Is(err, environments.ErrNotFound):
		httputil.MapError(c, err, environmentErrors)
	default:
		httputil.BadRequest(c, err.Error())
	}
}

func (h *Handler) remoteReadFile(ctx context.Context, c *app.RequestContext, environmentID, path string, preview bool) {
	limit := int64(maxReadFileSize)
	if preview {
		limit = previewReadFileSizeLimit(path)
	}
	var meta daemon.FileInfo
	stream, err := h.environments.Open(ctx, environmentID, daemon.Request{Operation: daemon.OpRead, Path: path, Size: limit}, &meta)
	if err != nil {
		writeRemoteFileError(c, err)
		return
	}
	defer stream.Close()
	if meta.Size > limit {
		c.JSON(http.StatusOK, map[string]any{
			"code": 0, "size": meta.Size, "tooLarge": true, "truncated": true, "version": meta.Version,
			"content": fmt.Sprintf("[File too large to display inline: %d bytes, max %d. Use the download API.]", meta.Size, limit),
		})
		return
	}
	data, err := io.ReadAll(io.LimitReader(stream, limit+1))
	if err != nil {
		writeRemoteFileError(c, err)
		return
	}
	if int64(len(data)) != meta.Size {
		httputil.InternalError(c, "remote file stream ended before its declared size")
		return
	}
	writeFileReadResponse(c, data, meta.Size, meta.ModTime, meta.Version)
}

func (h *Handler) remoteServeFile(ctx context.Context, c *app.RequestContext, environmentID, path, scope string, public bool) {
	var meta daemon.FileInfo
	forceDownload := !public && strings.TrimSpace(string(c.Query("download"))) == "1"
	var limit int64
	if !forceDownload {
		limit = maxServeFileSize
	}
	stream, err := h.environments.Open(ctx, environmentID, daemon.Request{
		Operation: daemon.OpRead, Path: path, Size: limit, Scope: scope,
	}, &meta)
	if err != nil {
		if public {
			c.JSON(http.StatusServiceUnavailable, httputil.ErrResponse{Code: -1, Msg: "the shared source file is unavailable"})
		} else {
			writeRemoteFileError(c, err)
		}
		return
	}
	if !forceDownload && meta.Size > maxServeFileSize {
		_ = stream.Close()
		httputil.BadRequest(c, "file too large")
		return
	}
	streamPreviewFile(c, path, stream, meta.Size, forceDownload)
}
