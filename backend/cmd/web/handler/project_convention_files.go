package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/conventionfile"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/conventions"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

type conventionFileRequest struct {
	EnvironmentID   string `json:"environmentId"`
	Directory       string `json:"directory"`
	Remove          bool   `json:"remove,omitempty"`
	ExpectedVersion uint64 `json:"expectedVersion"`
	Preview         string `json:"preview,omitempty"`
}

func (h *Handler) ProjectConventionFilePreview(ctx context.Context, c *app.RequestContext) {
	h.projectConventionFile(ctx, c, false)
}

func (h *Handler) ProjectConventionFileMode(ctx context.Context, c *app.RequestContext) {
	h.projectConventionFile(ctx, c, true)
}

func (h *Handler) projectConventionFile(ctx context.Context, c *app.RequestContext, apply bool) {
	var req conventionFileRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	id := model.ExecutionEnvironmentID(req.EnvironmentID)
	if !h.requireEnvironment(c, id, environments.FileRead) || !h.requireEnvironment(c, id, environments.FileWrite) {
		return
	}
	if apply && req.Preview == "" {
		httputil.BadRequest(c, "a current file preview is required")
		return
	}
	h.projectConventionFilesMu.Lock()
	defer h.projectConventionFilesMu.Unlock()
	link, version, err := h.findConventionFile(c.Param("id"), id, filepath.Clean(req.Directory))
	if err != nil {
		httputil.MapError(c, err, conventionErrors)
		return
	}
	if version.Number != req.ExpectedVersion {
		httputil.Conflict(c, fmt.Sprintf("project convention version is now %d; refresh the file preview", version.Number))
		return
	}
	change := conventionfile.Change{ID: link.ConventionID, Version: version.Number, Body: version.Body,
		Directory: link.Directory, Remove: req.Remove, Apply: apply, Preview: req.Preview}
	result, err := h.conventionFile(ctx, link.EnvironmentID, conventionPath(link), change)
	if err != nil {
		httputil.MapError(c, err, conventionErrors)
		return
	}
	if !apply {
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, result)
		return
	}
	if req.Remove {
		link.FileMode = false
		link.FileBranch, link.BlockDigest, link.Status, link.Owner, link.Error = "", "", "", "", ""
		link.Applied = 0
	} else {
		link.FileMode = true
		link.FileBranch, link.BlockDigest, link.Owner = result.Branch, result.Block, h.environmentPrincipal(c).id
		link.Applied, link.Status, link.Error = version.Number, "synced", ""
	}
	if err := h.projectConventions.SaveFileState(link); err != nil {
		httputil.MapError(c, err, conventionErrors)
		return
	}
	c.JSON(http.StatusOK, link)
}

func (h *Handler) findConventionFile(id, environmentID, directory string) (model.ProjectConventionLink, model.ProjectConventionVersion, error) {
	docs, links, err := h.projectConventions.List()
	if err != nil {
		return model.ProjectConventionLink{}, model.ProjectConventionVersion{}, err
	}
	for _, link := range links {
		if link.ConventionID != id || link.EnvironmentID != environmentID ||
			(directory != link.Directory && directory != link.Path) {
			continue
		}
		for _, doc := range docs {
			if doc.ID == id && len(doc.Versions) > 0 {
				return link, doc.Versions[len(doc.Versions)-1], nil
			}
		}
	}
	return model.ProjectConventionLink{}, model.ProjectConventionVersion{}, conventions.ErrNotFound
}

func conventionPath(link model.ProjectConventionLink) string {
	if link.Path != "" {
		return link.Path
	}
	return link.Directory
}

func (h *Handler) conventionFile(ctx context.Context, environmentID, path string, change conventionfile.Change) (conventionfile.Preview, error) {
	if model.ExecutionEnvironmentID(environmentID) == model.LocalEnvironmentID {
		if !isPathInAllowedRegion(filepath.Join(path, conventionfile.Name)) {
			return conventionfile.Preview{}, errEnvironmentForbidden
		}
		return conventionfile.Process(ctx, path, change)
	}
	if h.environments == nil {
		return conventionfile.Preview{}, environments.ErrOffline
	}
	data, err := json.Marshal(change)
	if err != nil {
		return conventionfile.Preview{}, err
	}
	var result conventionfile.Preview
	err = h.environments.Call(ctx, environmentID, daemon.Request{Operation: daemon.OpConventionFile, Path: path, Data: data}, &result)
	return result, err
}

func (h *Handler) validateJobConvention(ctx context.Context, environmentID string, snapshot model.ProjectConventionSnapshot) error {
	if snapshot.FileDirectory == "" {
		return nil
	}
	body, err := h.projectConventions.Body(&snapshot)
	if err != nil {
		return err
	}
	change := conventionfile.Change{
		ID: snapshot.ID, Version: snapshot.Version, Body: body,
		Directory: snapshot.FileDirectory, Inspect: true,
	}
	state, err := h.conventionFile(ctx, environmentID, snapshot.FilePath, change)
	if err != nil {
		return err
	}
	if state.Branch != snapshot.FileBranch || state.Block != state.DesiredBlock {
		return fmt.Errorf("%w: this Job requires %s version %d on branch %q in %s; review the current file or start a Job with the current version",
			conventionfile.ErrConflict, conventionfile.Name, snapshot.Version, snapshot.FileBranch, snapshot.FileDirectory)
	}
	return nil
}

func (h *Handler) projectConventionFileWorker(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := h.syncProjectConventionFiles(ctx); err != nil && ctx.Err() == nil {
				logger.Warnf(ctx, "[project-conventions] sync files: %v", err)
			}
		}
	}
}

func (h *Handler) syncProjectConventionFiles(ctx context.Context) error {
	docs, links, err := h.projectConventions.List()
	if err != nil {
		return err
	}
	versions := make(map[string]uint64, len(docs))
	for _, doc := range docs {
		if len(doc.Versions) > 0 {
			versions[doc.ID] = doc.Versions[len(doc.Versions)-1].Number
		}
	}
	for _, link := range links {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !link.FileMode || link.Applied >= versions[link.ConventionID] || link.Status == "conflict" || link.Status == "canceled" {
			continue
		}
		if err := h.syncProjectConventionFile(ctx, link); err != nil && !errors.Is(err, conventions.ErrNotFound) {
			logger.Warnf(ctx, "[project-conventions] save sync status for %s: %v", link.EnvironmentID, err)
		}
	}
	return nil
}

func (h *Handler) syncProjectConventionFile(ctx context.Context, requested model.ProjectConventionLink) error {
	h.projectConventionFilesMu.Lock()
	defer h.projectConventionFilesMu.Unlock()
	link, version, err := h.findConventionFile(requested.ConventionID, requested.EnvironmentID, requested.Directory)
	if err != nil || !link.FileMode || link.Applied >= version.Number || link.Status == "conflict" || link.Status == "canceled" {
		return err
	}
	link.Status, link.Error = "synced", ""
	if authErr := h.canSyncConventionFile(link); authErr != nil {
		link.Status, link.Error = "canceled", authErr.Error()
		return h.projectConventions.SaveFileState(link)
	}
	state, syncErr := h.conventionFile(ctx, link.EnvironmentID, conventionPath(link), conventionfile.Change{
		ID: link.ConventionID, Version: version.Number, Body: version.Body,
		Directory: link.Directory, Apply: true, Branch: link.FileBranch, Block: link.BlockDigest,
	})
	switch {
	case syncErr == nil:
		link.Applied, link.BlockDigest = version.Number, state.Block
	case errors.Is(syncErr, conventionfile.ErrConflict), errors.Is(syncErr, daemon.ErrFileConflict):
		link.Status = "conflict"
	case errors.Is(syncErr, environments.ErrOffline), errors.Is(syncErr, environments.ErrInactive), errors.Is(syncErr, context.DeadlineExceeded):
		link.Status = "waiting"
	default:
		link.Status = "failed"
	}
	if syncErr != nil {
		link.Error = syncErr.Error()
	}
	return h.projectConventions.SaveFileState(link)
}

func (h *Handler) canSyncConventionFile(link model.ProjectConventionLink) error {
	principal, err := h.authService.UserPrincipal(link.Owner)
	if err != nil || !h.authService.HasPermission(principal, auth.PermissionFileWrite) {
		return fmt.Errorf("%w: file.write is required for the approver", errEnvironmentForbidden)
	}
	id := model.ExecutionEnvironmentID(link.EnvironmentID)
	if id != model.LocalEnvironmentID {
		record, err := h.environments.Details(id)
		if err != nil {
			return err
		}
		if record.Status == "revoked" {
			return fmt.Errorf("execution environment %q has been revoked", id)
		}
		admin := h.authService.HasPermission(principal, auth.PermissionSystemManage)
		if !h.environments.Can(id, link.Owner, environments.FileWrite, admin) {
			return fmt.Errorf("%w: file.write on %q", errEnvironmentForbidden, id)
		}
	}
	return nil
}

func conventionFileStateError(err error) bool {
	return errors.Is(err, conventionfile.ErrConflict) || errors.Is(err, daemon.ErrFileConflict)
}

func conventionBindingPath(path string) bool {
	return filepath.IsAbs(path) && !strings.ContainsRune(path, '\x00')
}
