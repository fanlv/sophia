package handler

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"slices"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) ProjectConventionDirectories(ctx context.Context, c *app.RequestContext) {
	var directories []model.ProjectConventionDirectory
	var err error
	method := string(c.Method())
	if method == http.MethodGet {
		directories, err = h.projectConventionDirs.List()
	} else {
		var dir model.ProjectConventionDirectory
		if err := c.BindJSON(&dir); err != nil {
			httputil.BadRequest(c, err.Error())
			return
		}
		dir.EnvironmentID = model.ExecutionEnvironmentID(strings.TrimSpace(dir.EnvironmentID))
		dir.Path = strings.TrimSpace(dir.Path)
		if !filepath.IsAbs(dir.Path) || strings.ContainsRune(dir.Path, 0) {
			httputil.BadRequest(c, "a project directory must be a valid absolute path")
			return
		}
		dir.Path = filepath.Clean(dir.Path)
		if !h.requireEnvironment(c, dir.EnvironmentID, environments.FileRead) {
			return
		}
		directories, err = h.projectConventionDirs.Set(dir, method == http.MethodPost)
	}
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "ProjectConventionDirectories", err)
		return
	}
	h.writeProjectConventionDirectories(c, directories)
}

func (h *Handler) MoveProjectConventionDirectory(ctx context.Context, c *app.RequestContext) {
	var req struct {
		Entry  model.ProjectConventionDirectory `json:"entry"`
		Anchor model.ProjectConventionDirectory `json:"anchor"`
		After  bool                             `json:"after"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	entry, anchor := req.Entry, req.Anchor
	if entry.EnvironmentID == "" || anchor.EnvironmentID == "" || entry == anchor {
		httputil.BadRequest(c, "two distinct project convention entries are required")
		return
	}
	// A path identifies a directory within its environment. An empty path identifies the environment group.
	if (entry.Path == "") != (anchor.Path == "") || (entry.Path != "" && entry.EnvironmentID != anchor.EnvironmentID) {
		httputil.BadRequest(c, "only environment groups or directories within the same environment can be reordered")
		return
	}
	if !h.requireEnvironment(c, entry.EnvironmentID, environments.FileRead) {
		return
	}
	if anchor.EnvironmentID != entry.EnvironmentID && !h.requireEnvironment(c, anchor.EnvironmentID, environments.FileRead) {
		return
	}
	directories, err := h.projectConventionDirs.Move(entry, anchor, req.After)
	if errors.Is(err, repository.ErrProjectConventionOrderChanged) {
		httputil.Conflict(c, err.Error())
		return
	}
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "MoveProjectConventionDirectory", err)
		return
	}
	h.writeProjectConventionDirectories(c, directories)
}

func (h *Handler) writeProjectConventionDirectories(c *app.RequestContext, directories []model.ProjectConventionDirectory) {
	p := h.environmentPrincipal(c)
	available := h.environments.List(p.id, p.admin, false)
	allowed := make(map[string]bool, len(available))
	available = slices.DeleteFunc(available, func(env model.ExecutionEnvironment) bool {
		allowed[env.ID] = h.environments.Can(env.ID, p.id, environments.FileRead, p.admin)
		return !allowed[env.ID]
	})
	for i := range available {
		available[i].CanExecute = h.environments.Can(available[i].ID, p.id, environments.Execute, p.admin)
	}
	visible := make([]model.ProjectConventionDirectory, 0, len(directories))
	for _, dir := range directories {
		if allowed[dir.EnvironmentID] {
			visible = append(visible, dir)
		}
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"directories": visible, "environments": available})
}
