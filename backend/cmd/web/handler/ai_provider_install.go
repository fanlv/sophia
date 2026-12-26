package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	aiproviderinstall "github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/types/model"
)

// AIProviderInstallCandidates lists built-in AI Providers that are not installed and not
// deprecated, with their preset install method and instructions. Manual-only
// entries are included (the UI shows their guide instead of an install
// button).
func (h *Handler) AIProviderInstallCandidates(ctx context.Context, c *app.RequestContext) {
	checker := aiproviderinstall.Checker{}
	platform := aiproviderinstall.CurrentPlatform()
	candidates := make([]model.AIProviderInstallCandidate, 0)
	for _, a := range probe.KnownACPAIProviders {
		if a.Deprecated {
			continue
		}
		status := checker.Check(aiproviderinstall.Definition{Bin: a.Bin, ACPProgram: a.ACPProgram})
		if status.Installed {
			continue
		}
		candidates = append(candidates, model.AIProviderInstallCandidate{
			AIProviderID:    a.AIProviderID,
			Bin:             a.Bin,
			ACPProgram:      a.ACPProgram,
			Command:         a.Command,
			DisplayName:     a.DisplayName,
			IconURL:         IconCacheURL(a.IconURL),
			InstallMethod:   string(a.Install.Method),
			InstallCommands: a.Install.StepDisplays(platform),
			Instructions:    a.Install.Instructions,
			AutoInstallable: a.Install.AutoInstallable(platform),
		})
	}
	c.JSON(http.StatusOK, model.AIProviderInstallCandidatesResponse{Code: 0, Candidates: candidates})
}

// AIProviderInstall runs the preset install flow for one built-in AI Provider. The
// request only carries an AIProviderID; the executed commands always come from the
// catalog. The executed steps' full output, the install recheck, and the ACP
// validation result are returned verbatim in the result payload.
func (h *Handler) AIProviderInstall(ctx context.Context, c *app.RequestContext) {
	var req model.AIProviderInstallRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	if req.AIProviderID == "" {
		httputil.BadRequest(c, "ai_provider_id is required")
		return
	}
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderInstall(ctx, c, env, req.AIProviderID, "install", req.Component, false)
		return
	}
	release, ok := h.acquireAIProviderSettingWrite(c, req.AIProviderID)
	if !ok {
		return
	}
	defer release()
	if h.aiProviderAuthentication != nil && req.Component != "cli" {
		if err := h.aiProviderAuthentication.CancelAIProvider(ctx, req.AIProviderID); err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
	}

	result, err := h.acpProbeCache.InstallBuiltinComponent(ctx, req.AIProviderID, req.Component)
	if err != nil {
		switch {
		case errors.Is(err, probe.ErrUnknownAIProviderID):
			httputil.BadRequest(c, err.Error())
		case errors.Is(err, probe.ErrAIProviderDeprecated), errors.Is(err, probe.ErrManualInstallOnly):
			httputil.BadRequest(c, err.Error())
		case errors.Is(err, aiproviderinstall.ErrInstallInFlight):
			httputil.Conflict(c, err.Error())
		default:
			httputil.InternalErrorLog(ctx, c, "aiProvider.install", err)
		}
		return
	}
	h.aiProviderVersions.Invalidate()
	c.JSON(http.StatusOK, model.AIProviderInstallResponse{Code: 0, Result: result})
}

func (h *Handler) AIProviderUninstallPreview(ctx context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	aiProviderID := c.Param("aiProviderId")
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteUninstallPreview(ctx, c, env, aiProviderID, c.Query("component"))
		return
	}
	steps, err := h.acpProbeCache.UninstallPlan(ctx, aiProviderID, c.Query("component"))
	response := model.AIProviderUninstallPreview{Commands: []string{}, BlockingJobIDs: []string{}}
	if errors.Is(err, probe.ErrNotUninstallable) {
		response.ManualReason = err.Error()
		c.JSON(http.StatusOK, response)
		return
	}
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	for _, step := range steps {
		response.Commands = append(response.Commands, step.Display)
	}
	if len(steps) > 0 && c.Query("component") != "cli" {
		blocking, err := h.blockingJobsForAIProviderInEnvironment(ctx, aiProviderID, model.LocalEnvironmentID)
		if err != nil {
			httputil.InternalErrorLog(ctx, c, "aiProvider.uninstall.preview", err)
			return
		}
		response.BlockingJobIDs = append(response.BlockingJobIDs, blocking...)
	}
	c.JSON(http.StatusOK, response)
}

func (h *Handler) AIProviderUninstall(ctx context.Context, c *app.RequestContext) {
	aiProviderID := c.Param("aiProviderId")
	var req model.AIProviderUninstallRequest
	if len(c.Request.Body()) > 0 {
		if err := c.BindJSON(&req); err != nil {
			httputil.BadRequest(c, "invalid uninstall request: "+err.Error())
			return
		}
	}
	if env := remoteProviderEnvironment(c); env != "" {
		h.remoteProviderInstall(ctx, c, env, aiProviderID, "uninstall", req.Component, req.Force)
		return
	}
	steps, err := h.acpProbeCache.UninstallPlan(ctx, aiProviderID, req.Component)
	if err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if len(steps) == 0 {
		c.JSON(http.StatusOK, model.AIProviderInstallResponse{Code: 0, Result: &model.AIProviderInstallResult{
			AIProviderID: aiProviderID, Component: req.Component, Steps: []model.AIProviderInstallStepResult{},
		}})
		return
	}
	if req.Component == "cli" {
		release, ok := h.acquireAIProviderSettingWrite(c, aiProviderID)
		if !ok {
			return
		}
		defer release()
		h.uninstallAIProviderComponent(ctx, c, aiProviderID, req.Component)
		return
	}
	release, err := h.aiProviderExecutions.beginMaintenance(aiProviderID, req.Force)
	if err != nil {
		httputil.Conflict(c, err.Error())
		return
	}
	defer release()
	if h.aiProviderAuthentication != nil {
		if err := h.aiProviderAuthentication.CancelAIProvider(ctx, aiProviderID); err != nil {
			httputil.Conflict(c, err.Error())
			return
		}
	}
	blocking, err := h.blockingJobsForAIProviderInEnvironment(ctx, aiProviderID, model.LocalEnvironmentID)
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "aiProvider.uninstall.jobs", err)
		return
	}
	if len(blocking) > 0 {
		if !req.Force {
			httputil.Conflict(c, fmt.Sprintf("AI Provider %q is in use by jobs: %s", aiProviderID, strings.Join(blocking, ", ")))
			return
		}
		results, stopErrors := h.stopJobsForAIProviderRemoval(ctx, blocking, "AI Provider uninstall")
		if len(stopErrors) > 0 {
			httputil.Conflict(c, strings.Join(formatAIProviderDeleteStopResults(results), "\n"))
			return
		}
	}
	releaseRuntime, err := pkgacp.BeginRuntimeMaintenance(ctx, aiProviderID, req.Force)
	if err != nil {
		httputil.Conflict(c, err.Error())
		return
	}
	defer releaseRuntime()

	h.uninstallAIProviderComponent(ctx, c, aiProviderID, req.Component)
}

func (h *Handler) uninstallAIProviderComponent(ctx context.Context, c *app.RequestContext, aiProviderID, component string) {
	result, err := h.acpProbeCache.UninstallBuiltinComponent(ctx, aiProviderID, component)
	if err != nil {
		switch {
		case errors.Is(err, probe.ErrUnknownAIProviderID), errors.Is(err, probe.ErrNotUninstallable):
			httputil.BadRequest(c, err.Error())
		case errors.Is(err, aiproviderinstall.ErrInstallInFlight):
			httputil.Conflict(c, err.Error())
		default:
			httputil.InternalErrorLog(ctx, c, "aiProvider.uninstall", err)
		}
		return
	}
	h.aiProviderVersions.Invalidate()
	c.JSON(http.StatusOK, model.AIProviderInstallResponse{Code: 0, Result: result})
}
