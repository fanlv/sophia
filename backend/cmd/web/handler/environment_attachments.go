package handler

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
	typepath "github.com/fanlv/sophia/backend/types/path"
)

const maxStagedAttachmentSize = 64 << 20

func (h *Handler) stagePromptAttachments(ctx context.Context, id, jobID, prompt string,
	messages []*chatmessage.Message, staged map[string]string, historical bool,
) (string, error) {
	var replacements []string
	for _, message := range messages {
		if message == nil {
			continue
		}
		var files []model.FileAttachment
		if value := message.Extra[msgextra.KeyFileAttachments]; value != nil {
			data, err := json.Marshal(value)
			if err != nil {
				return "", err
			}
			if err := json.Unmarshal(data, &files); err != nil {
				return "", err
			}
		}
		var images []string
		if value := message.Extra[msgextra.KeyInputImagePaths]; value != nil {
			data, err := json.Marshal(value)
			if err != nil {
				return "", err
			}
			if err := json.Unmarshal(data, &images); err != nil {
				return "", err
			}
		}
		paths := make([]string, 0, len(files)+len(images))
		for _, file := range files {
			paths = append(paths, file.Path)
		}
		for _, path := range images {
			if filepath.IsAbs(path) {
				paths = append(paths, path)
			}
		}
		for _, path := range paths {
			fileRef := fmt.Sprintf("path=%q", path)
			imageRef := "![image](" + path + ")"
			if !strings.Contains(prompt, fileRef) && !strings.Contains(prompt, imageRef) {
				continue
			}
			target, ok := staged[path]
			if !ok || (target == "" && !historical) {
				var err error
				target, err = h.stagePromptAttachment(ctx, id, jobID, path)
				if err != nil {
					err = fmt.Errorf("stage attachment %q on %s: %w", filepath.Base(path), id, err)
					// Old uploads may have been removed while their messages remain.
					if !historical || ctx.Err() != nil {
						return "", err
					}
					logger.Warnf(ctx, "handoff history: %v", err)
					target = ""
				}
				staged[path] = target
			}
			if target == "" {
				replacements = append(replacements, fileRef, "(file unavailable in this execution environment)",
					imageRef, "[image unavailable in this execution environment]")
				continue
			}
			replacements = append(replacements, fileRef, fmt.Sprintf("path=%q", target),
				imageRef, "![image]("+target+")")
		}
	}
	if len(replacements) == 0 {
		return prompt, nil
	}
	return strings.NewReplacer(replacements...).Replace(prompt), nil
}

func (h *Handler) stagePromptAttachment(ctx context.Context, id, jobID, path string) (string, error) {
	file, err := openUploadedAttachment(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil {
		return "", err
	}
	if !stat.Mode().IsRegular() || stat.Size() > maxStagedAttachmentSize {
		return "", fmt.Errorf("attachment must be a regular file of at most 64 MiB")
	}
	hash := sha256.New()
	if _, err := io.CopyN(hash, file, stat.Size()); err != nil {
		return "", err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	version := fmt.Sprintf("%x", hash.Sum(nil))
	name := version + filepath.Ext(path)
	var target string
	stream, err := h.environments.Open(ctx, id, daemon.Request{
		Operation: daemon.OpStageAttachment, Path: name, Query: jobID, Size: stat.Size(), Version: version,
	}, &target)
	if err != nil {
		return "", err
	}
	defer stream.Close()
	stop := context.AfterFunc(ctx, func() { _ = stream.Close() })
	defer stop()
	if _, err := io.CopyN(stream, file, stat.Size()); err != nil {
		return "", err
	}
	var reply daemon.Reply
	if err := stream.Conn.ReadJSON(&reply); err != nil {
		return "", err
	}
	return target, reply.Err()
}

func openUploadedAttachment(path string) (*os.File, error) {
	for _, directory := range []func() (string, error){typepath.UploadsDir, typepath.PersistentIMMediaDir} {
		rootPath, err := directory()
		if err != nil {
			return nil, err
		}
		rel, err := filepath.Rel(rootPath, path)
		if err != nil || rel == "." || !filepath.IsLocal(rel) {
			continue
		}
		root, err := os.OpenRoot(rootPath)
		if err != nil {
			return nil, err
		}
		defer root.Close()
		if !isPathAllowedForServe(path) {
			return nil, fmt.Errorf("attachment is outside the authorized directories")
		}
		return root.Open(rel)
	}
	return nil, fmt.Errorf("remote attachment must be uploaded to Sophia first")
}

// CopyEnvironmentAttachment snapshots an authorized source into Sophia's usual
// upload store. Only a confirmed destination can request the copy.
func (h *Handler) CopyEnvironmentAttachment(ctx context.Context, c *app.RequestContext) {
	var req struct {
		SourceEnvironmentID string  `json:"sourceEnvironmentId"`
		Path                string  `json:"path"`
		JobID               string  `json:"jobId,omitempty"`
		EnvironmentID       string  `json:"environmentId,omitempty"`
		AgentID             string  `json:"agentId,omitempty"`
		BindingVersion      *uint64 `json:"bindingVersion,omitempty"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	path := filepath.Clean(req.Path)
	if !filepath.IsAbs(path) || path == "/" || (req.JobID == "") == (req.AgentID == "") {
		httputil.BadRequest(c, "an absolute source path and one destination Job or Agent are required")
		return
	}
	target := ""
	if req.JobID != "" {
		j, ok := h.jobService.Get(req.JobID)
		if !ok || j.Deleted {
			httputil.NotFound(c, "destination Job not found")
			return
		}
		target = firstNonEmptyString(req.EnvironmentID, h.jobTarget(j, "").environmentID)
	} else {
		agent, ok := h.agentService.Find(req.AgentID)
		if !ok {
			httputil.NotFound(c, "destination Agent not found")
			return
		}
		if req.BindingVersion == nil || *req.BindingVersion != agent.BindingVersion {
			httputil.Conflict(c, "destination Agent binding changed; confirm its current execution environment")
			return
		}
		target = agent.EnvironmentID
	}
	source := model.ExecutionEnvironmentID(req.SourceEnvironmentID)
	if !h.requireEnvironment(c, target, environments.Execute) || !h.requireEnvironment(c, source, environments.FileRead) {
		return
	}
	value, err := h.copyEnvironmentAttachment(ctx, source, path)
	if err != nil {
		writeRemoteFileError(c, err)
		return
	}
	c.JSON(http.StatusOK, value)
}

func (h *Handler) copyEnvironmentAttachment(ctx context.Context, source, path string) (model.FileAttachment, error) {
	var reader io.ReadCloser
	var size int64
	if model.ExecutionEnvironmentID(source) == model.LocalEnvironmentID {
		if !isPathAllowedForServe(path) {
			return model.FileAttachment{}, daemon.ErrPathPermission
		}
		file, err := os.Open(path)
		if err != nil {
			return model.FileAttachment{}, err
		}
		defer file.Close()
		stat, err := file.Stat()
		if err != nil {
			return model.FileAttachment{}, err
		}
		if !stat.Mode().IsRegular() {
			return model.FileAttachment{}, fmt.Errorf("source is not a regular file")
		}
		reader, size = file, stat.Size()
	} else {
		var meta daemon.FileInfo
		stream, err := h.environments.Open(ctx, source, daemon.Request{Operation: daemon.OpRead, Path: path, Size: maxStagedAttachmentSize}, &meta)
		if err != nil {
			return model.FileAttachment{}, err
		}
		defer stream.Close()
		stop := context.AfterFunc(ctx, func() { _ = stream.Close() })
		defer stop()
		reader, size = stream, meta.Size
	}
	if size < 0 || size > maxStagedAttachmentSize {
		return model.FileAttachment{}, fmt.Errorf("source exceeds the 64 MiB attachment limit")
	}
	dir, err := typepath.UploadsDir()
	if err != nil {
		return model.FileAttachment{}, err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return model.FileAttachment{}, err
	}
	temp, err := os.CreateTemp(dir, ".attachment-")
	if err != nil {
		return model.FileAttachment{}, err
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	// Contents are immutable once exposed as an attachment. Retries of the
	// same snapshot get the same storage path.
	digest := sha256.New()
	if _, err := io.CopyN(io.MultiWriter(temp, digest), reader, size); err != nil {
		return model.FileAttachment{}, err
	}
	if err := temp.Close(); err != nil {
		return model.FileAttachment{}, err
	}
	name := filepath.Base(path)
	extension := filepath.Ext(name)
	destination := filepath.Join(dir, fmt.Sprintf("copied-%x%s", digest.Sum(nil), extension))
	if err := os.Rename(temp.Name(), destination); err != nil {
		return model.FileAttachment{}, err
	}
	return model.FileAttachment{
		Path: destination, Name: name, Size: size, MIMEType: mime.TypeByExtension(extension),
	}, nil
}
