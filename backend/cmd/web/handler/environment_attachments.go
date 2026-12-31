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
	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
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

// promptAttachments lives for one turn. The stored user messages remain unchanged,
// including the original paths used for history and idempotency checks.
type promptAttachments struct {
	handler     *Handler
	environment string
	jobID       string
	manus       bool
	staged      map[string]string
}

// Queued messages may have made a JSON round trip since the upload.
func attachmentFields(message *chatmessage.Message) (model.RequestMessage, error) {
	var fields model.RequestMessage
	for key, dst := range map[string]any{
		msgextra.KeyFileAttachments: &fields.FileAttachments,
		msgextra.KeyInputImagePaths: &fields.ImageUrls,
	} {
		if value := message.Extra[key]; value != nil {
			data, err := json.Marshal(value)
			if err != nil {
				return fields, err
			}
			if err := json.Unmarshal(data, dst); err != nil {
				return fields, err
			}
		}
	}
	return fields, nil
}

func (p *promptAttachments) prepare(ctx context.Context, messages []*chatmessage.Message, conn *pkgacp.Conn) ([]*chatmessage.Message, []pkgacp.PromptFile, error) {
	// Older Manus adapters cannot open file links outside the session cwd.
	embed := p.manus && !conn.SupportsPromptExtension("io.github.fanlv.manus-acp/fileLinks")
	local := p.environment == model.LocalEnvironmentID
	current := append([]*chatmessage.Message(nil), messages...)
	var files []pkgacp.PromptFile
	var embeddedBytes int64
	for i, message := range messages {
		if message == nil || message.Role != chatmessage.User || len(message.Extra) == 0 {
			continue
		}
		fields, err := attachmentFields(message)
		if err != nil {
			return nil, nil, err
		}
		prefix := fields.AIProviderContent()
		if prefix == "" {
			continue
		}
		// Strip only Sophia's own generated prefix, never a path in user text.
		text, ok := strings.CutPrefix(message.Text(), prefix)
		if !ok {
			return nil, nil, fmt.Errorf("the attachment references do not match the current message")
		}
		var kept model.RequestMessage
		var attachments []model.FileAttachment
		uploads, _ := typepath.UploadsDir()
		for _, path := range fields.ImageUrls {
			// Image URLs may contain legacy text references. Only promote
			// local images from the upload store to directly readable links.
			if !filepath.IsAbs(path) || (local && !p.manus && (uploads == "" || !hasPathPrefix(path, uploads))) {
				kept.ImageUrls = append(kept.ImageUrls, path)
				continue
			}
			attachments = append(attachments, model.FileAttachment{Path: path, Name: filepath.Base(path)})
		}
		attachments = append(attachments, fields.FileAttachments...)
		for _, file := range attachments {
			if err := ctx.Err(); err != nil {
				return nil, nil, err
			}
			if file.Name == "" {
				file.Name = filepath.Base(file.Path)
			}
			if file.MIMEType == "" {
				file.MIMEType = mime.TypeByExtension(filepath.Ext(file.Name))
				if file.MIMEType == "" {
					file.MIMEType = "application/octet-stream"
				}
			}
			block := pkgacp.PromptFile{FileAttachment: file}
			switch {
			case !local && !embed:
				block.Path, err = p.stage(ctx, file.Path)
			case p.manus:
				// Embedded files go directly over ACP, even for remote sessions.
				err = prepareManusUpload(&block, embed, embeddedBytes)
				embeddedBytes += int64(len(block.Data))
			}
			if err != nil {
				return nil, nil, fmt.Errorf("prepare attachment %q: %w", file.Name, err)
			}
			files = append(files, block)
		}
		copy := *message
		copy.Content = kept.AIProviderContent() + text
		current[i] = &copy
	}
	return current, files, nil
}

// Only explicitly uploaded files may be forwarded to Manus.
func prepareManusUpload(file *pkgacp.PromptFile, embed bool, used int64) error {
	f, err := openUploadedAttachment(file.Path)
	if err != nil {
		return err
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil {
		return err
	}
	if !stat.Mode().IsRegular() {
		return fmt.Errorf("attachment must be a regular file")
	}
	file.Size = stat.Size()
	if !embed {
		return nil
	}
	// Leave room for base64 encoding and the prompt in the 64 MiB ACP frame.
	if file.Size <= 0 || file.Size > 20<<20 || used+file.Size > 40<<20 {
		return fmt.Errorf("inline Manus attachments require nonempty files up to 20 MiB each and 40 MiB per message. Upgrade manus-acp and the remote daemon for larger files")
	}
	file.Data = make([]byte, file.Size)
	_, err = io.ReadFull(f, file.Data)
	return err
}

func (p *promptAttachments) stage(ctx context.Context, path string) (string, error) {
	if target, ok := p.staged[path]; ok {
		return target, nil
	}
	target, err := p.handler.stagePromptAttachment(ctx, p.environment, p.jobID, path)
	if err == nil {
		p.staged[path] = target
	}
	return target, err
}

// history is used only for quoting earlier turns. Do not upload old files to
// Manus just because a user changed providers.
func (p *promptAttachments) history(ctx context.Context, text string, message *chatmessage.Message, historical bool) (string, error) {
	if !historical || (!p.manus && p.environment == model.LocalEnvironmentID) {
		return text, nil
	}
	fields, err := attachmentFields(message)
	if err != nil {
		return "", err
	}
	prefix := fields.AIProviderContent()
	body, ok := strings.CutPrefix(text, prefix)
	if prefix == "" || !ok {
		return text, nil
	}
	var out strings.Builder
	write := func(file model.FileAttachment) error {
		if !p.manus {
			target, err := p.stage(ctx, file.Path)
			if err == nil {
				file.Path = target
				out.WriteString(model.RequestMessage{FileAttachments: []model.FileAttachment{file}}.FileAttachmentPromptPrefix())
				return nil
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			logger.Warnf(ctx, "handoff history: %v", err)
		}
		fmt.Fprintf(&out, "Earlier attachment %q (not included)\n", file.Name)
		return nil
	}
	for _, image := range fields.ImageUrls {
		if !filepath.IsAbs(image) {
			fmt.Fprintf(&out, "![image](%s)\n", image)
		} else if err := write(model.FileAttachment{Path: image, Name: filepath.Base(image)}); err != nil {
			return "", err
		}
	}
	for _, file := range fields.FileAttachments {
		if err := write(file); err != nil {
			return "", err
		}
	}
	return out.String() + body, nil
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
		// Reject FIFOs before open, which could otherwise block indefinitely.
		info, err := root.Stat(rel)
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("attachment must be a regular file")
		}
		return root.Open(rel)
	}
	return nil, fmt.Errorf("attachment must be uploaded to Sophia first")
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
		if !ok || !jobViewScope(c).Allows(j) || j.Deleted {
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
	value, err := h.copyEnvironmentAttachment(ctx, source, path, currentUserID(c))
	if err != nil {
		writeRemoteFileError(c, err)
		return
	}
	c.JSON(http.StatusOK, value)
}

func (h *Handler) copyEnvironmentAttachment(ctx context.Context, source, path, ownerID string) (model.FileAttachment, error) {
	var reader io.ReadCloser
	var size int64
	if model.ExecutionEnvironmentID(source) == model.LocalEnvironmentID {
		userDir, _ := userUploadsDir(ownerID)
		if !isPathAllowedForServe(path) && (ownerID == "" || ownerID == "system" || userDir == "" || !hasPathPrefix(path, userDir)) {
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
	dir, err := userUploadsDir(ownerID)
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
