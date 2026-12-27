package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/conventionfile"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/conventions"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

var conventionErrors = append(slices.Clone(environmentErrors),
	httputil.ErrorMapping{Err: conventions.ErrConflict, Status: http.StatusConflict},
	httputil.ErrorMapping{Err: conventionfile.ErrConflict, Status: http.StatusConflict},
	httputil.ErrorMapping{Err: daemon.ErrFileConflict, Status: http.StatusConflict},
	httputil.ErrorMapping{Err: daemon.ErrPathPermission, Status: http.StatusForbidden},
	httputil.ErrorMapping{Err: conventions.ErrInvalid, Status: http.StatusBadRequest},
	httputil.ErrorMapping{Err: conventions.ErrNotFound, Status: http.StatusNotFound},
	httputil.ErrorMapping{Err: errEnvironmentForbidden, Status: http.StatusForbidden},
)

func (h *Handler) ProjectConventionsList(ctx context.Context, c *app.RequestContext) {
	docs, links, err := h.projectConventions.List()
	if err != nil {
		httputil.MapError(c, err, conventionErrors)
		return
	}
	ctx = h.withEnvironmentPrincipal(ctx, c)
	principal, _ := CurrentPrincipal(c)
	links = slices.DeleteFunc(links, func(link model.ProjectConventionLink) bool {
		return !h.authService.HasPermission(principal, auth.PermissionFileRead) ||
			h.checkEnvironment(ctx, link.EnvironmentID, environments.FileRead) != nil
	})
	c.Header("Cache-Control", "no-store")
	for i := range links {
		links[i].Owner, links[i].BlockDigest = "", ""
	}
	c.JSON(http.StatusOK, map[string]any{"conventions": docs, "links": links})
}

func (h *Handler) ProjectConventionPublish(_ context.Context, c *app.RequestContext) {
	var req struct {
		Name            string `json:"name"`
		Body            string `json:"body"`
		ExpectedVersion uint64 `json:"expectedVersion"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	h.projectConventionFilesMu.Lock()
	defer h.projectConventionFilesMu.Unlock()
	value, err := h.projectConventions.Publish(c.Param("id"), req.Name, req.Body, req.ExpectedVersion)
	if errors.Is(err, conventions.ErrConflict) && value.ID != "" {
		c.JSON(http.StatusConflict, map[string]any{"error": err.Error(), "current": value})
		return
	}
	if err != nil {
		httputil.MapError(c, err, conventionErrors)
		return
	}
	c.JSON(http.StatusOK, value)
}

func (h *Handler) ProjectConventionLink(ctx context.Context, c *app.RequestContext) {
	var req struct {
		EnvironmentID string `json:"environmentId"`
		Directory     string `json:"directory"`
		Remove        bool   `json:"remove,omitempty"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	id := model.ExecutionEnvironmentID(req.EnvironmentID)
	if !h.requireEnvironment(c, id, environments.FileRead) {
		return
	}
	dir := filepath.Clean(strings.TrimSpace(req.Directory))
	if !conventionBindingPath(dir) {
		httputil.BadRequest(c, "a project directory must be absolute")
		return
	}
	canonical := dir
	if !req.Remove {
		var err error
		canonical, err = h.conventionDirectory(ctx, id, dir)
		if err != nil {
			httputil.MapError(c, err, conventionErrors)
			return
		}
	}
	link := model.ProjectConventionLink{ConventionID: c.Param("id"), EnvironmentID: id, Directory: canonical, Path: dir}
	h.projectConventionFilesMu.Lock()
	defer h.projectConventionFilesMu.Unlock()
	if err := h.projectConventions.SetLink(link, req.Remove); err != nil {
		httputil.MapError(c, err, conventionErrors)
		return
	}
	c.JSON(http.StatusOK, link)
}

func (h *Handler) ProjectConventionTarget(ctx context.Context, c *app.RequestContext) {
	id, ok := h.fileEnvironment(c, fileExecutionTarget{}, environments.FileRead)
	if !ok {
		return
	}
	dir := c.Query("workdir")
	var adopted model.ProjectConventionSnapshot
	if jobID := c.Query("jobId"); jobID != "" {
		principal, _ := CurrentPrincipal(c)
		if !h.authService.HasPermission(principal, auth.PermissionJobRead) {
			c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "job.read is required"})
			return
		}
		j, found := h.jobService.Get(jobID)
		if !found || j.Deleted {
			httputil.NotFound(c, "job not found")
			return
		}
		target := h.jobTarget(j, "")
		dir = target.workdir
		adopted = target.convention
	}
	current, err := h.resolveProjectConvention(ctx, id, dir)
	if err != nil {
		httputil.MapError(c, err, conventionErrors)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, map[string]any{"current": current, "adopted": adopted})
}

func (h *Handler) resolveProjectConvention(ctx context.Context, id, dir string) (model.ProjectConventionSnapshot, error) {
	if h.projectConventions == nil || dir == "" {
		return model.ProjectConventionSnapshot{}, nil
	}
	id = model.ExecutionEnvironmentID(id)
	hasLinks, err := h.projectConventions.HasLinks(id)
	if err != nil || !hasLinks {
		return model.ProjectConventionSnapshot{}, err
	}
	canonical, err := h.conventionDirectory(ctx, id, dir)
	if err != nil {
		return model.ProjectConventionSnapshot{}, err
	}
	current, err := h.projectConventions.Resolve(id, canonical)
	if current == nil || err != nil {
		return model.ProjectConventionSnapshot{}, err
	}
	return *current, nil
}

func (h *Handler) conventionDirectory(ctx context.Context, id, dir string) (string, error) {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		if !isPathInAllowedRegion(dir) {
			return "", fmt.Errorf("%w: %s", errEnvironmentForbidden, dir)
		}
		if err := validateWorkdir(dir); err != nil {
			return "", err
		}
		return filepath.EvalSymlinks(dir)
	}
	var info daemon.FileInfo
	if err := h.environments.Call(ctx, id, daemon.Request{Operation: daemon.OpStat, Path: dir}, &info); err != nil {
		return "", err
	}
	if !info.Dir || info.RealPath == "" {
		return "", fmt.Errorf("%w: could not resolve execution directory %q", conventions.ErrInvalid, dir)
	}
	return info.RealPath, nil
}
