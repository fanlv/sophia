package handler

import (
	"context"
	"net/http"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	aiproviderinstall "github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) AIProviderList(ctx context.Context, c *app.RequestContext) {
	if id := string(c.Query("environmentId")); id != "" && id != model.LocalEnvironmentID {
		h.remoteAIProviderList(ctx, c, id)
		return
	}
	_, err := h.acpProbeCache.LoadPersisted(ctx)
	// Every list request attempts a live refresh. It never delays this response;
	// concurrent requests coalesce into the refresh already in flight.
	h.acpProbeCache.RefreshAsync(h.rootCtx)
	if err != nil {
		logger.Errorf(ctx, "[AI Provider.list] load persisted ACP cache failed: %v", err)
		httputil.InternalError(c, err.Error())
		return
	}

	aiProviderList := make([]model.AIProviderInfo, 0)
	for _, a := range probe.InstalledACPAIProviders() {
		binding := catalog.BindingForBuiltin(a)
		envVersion := h.settingsService.GetACPEnvVersion(a.AIProviderID)
		validation, matched := probe.CachedAIProviderValidation(a.AIProviderID, binding.Revision, envVersion)
		availability := "pending_validation"
		available := false
		if matched {
			if validation.Refreshing && validation.RefreshedAt == 0 {
				availability = "validating"
			} else if validation.Success {
				availability = "available"
				available = true
			} else {
				availability = validation.Availability()
			}
		}
		capabilities := []string{"acp"}
			if a.SupportsHeadlessPrint {
				capabilities = append(capabilities, "headless_print")
			}
			models := validation.Models
			if a.AIProviderID == "manus" {
				models = model.MergeManusModels(models, h.aiProviderAccounts.CachedManusModels())
			}
			info := model.AIProviderInfo{
				AIProviderID:  a.AIProviderID,
				Revision:      binding.Revision,
				Type:          a.AIProviderID,
				EnvKey:        probe.ACPAIProviderEnvKey(a.Command),
				ModelID:       "",
				DisplayName:   a.DisplayName,
				IconURL:       IconCacheURL(a.IconURL),
				Availability:  availability,
				Available:     available,
				Refreshing:    validation.Refreshing,
				Error:         validation.Error,
				Capabilities:  capabilities,
				Models:        models,
				Modes:         validation.Modes,
				ThoughtLevels: validation.ThoughtLevels,
			}
		aiProviderList = append(aiProviderList, info)
	}
	customAIProviders, customErr := h.aiProviderCatalog.Custom(ctx)
	if customErr != nil {
		httputil.InternalErrorLog(ctx, c, "aiProvider.list.custom", customErr)
		return
	}
	checker := aiproviderinstall.Checker{}
	for _, aiProvider := range customAIProviders {
		if aiProvider.Lifecycle != model.AIProviderLifecycleActive {
			continue
		}
		binding, bindErr := catalog.BindingForCustom(aiProvider, aiProvider.CurrentRevision)
		if bindErr != nil {
			logger.Errorf(ctx, "[AI Provider.list] resolve custom AI Provider binding failed: aiProviderId=%s err=%v", aiProvider.AIProviderID, bindErr)
			continue
		}
		installed := checker.Check(aiproviderinstall.Definition{
			Bin:        binding.Definition.Bin,
			ACPProgram: binding.Definition.ACPProgram,
		})
		if !installed.Installed {
			continue
		}
		envVersion := h.settingsService.GetACPEnvVersion(aiProvider.AIProviderID)
		validation, matched := probe.CachedAIProviderValidation(aiProvider.AIProviderID, binding.Revision, envVersion)
		availability := "pending_validation"
		available := false
		if matched {
			if validation.Refreshing && validation.RefreshedAt == 0 {
				availability = "validating"
			} else if validation.Success {
				availability = "available"
				available = true
			} else {
				availability = validation.Availability()
			}
		}
		if !matched {
			h.validateBindingAsyncWithExecution(ctx, binding, envVersion)
		}
		capabilities := []string{"acp"}
		if aiProvider.SupportsHeadlessPrint {
			capabilities = append(capabilities, "headless_print")
		}
		aiProviderList = append(aiProviderList, model.AIProviderInfo{
			AIProviderID:  aiProvider.AIProviderID,
			Revision:      binding.Revision,
			Type:          aiProvider.AIProviderID,
			EnvKey:        aiProvider.AIProviderID,
			DisplayName:   aiProvider.DisplayName,
			IconURL:       IconCacheURL(aiProvider.IconURL),
			Availability:  availability,
			Available:     available,
			Refreshing:    validation.Refreshing,
			Error:         validation.Error,
			Capabilities:  capabilities,
			Models:        validation.Models,
			Modes:         validation.Modes,
			ThoughtLevels: validation.ThoughtLevels,
		})
	}

	workdir, err := defaultBrowseRoot()
	if err != nil {
		// LOCAL_MEMORY is required at boot, so allowedRoots() normally
		// seeds a usable directory; if we still end up here, log loudly
		// — an empty Workdir in the response silently blanks the
		// DirPicker and is otherwise hard to trace back.
		logger.Warnf(ctx, "[AI Provider.list] defaultBrowseRoot failed (workdir will be empty in response): %v", err)
	}
	principal, isAuthenticated := CurrentPrincipal(c)
	// The public share route has no login principal but still needs the saved
	// AI Provider metadata to render history. It is always read-only, so JobEnable
	// stays false. Private callers receive execution capability from RBAC.
	jobEnable := isAuthenticated && h.authService.HasPermission(principal, auth.PermissionJobExecute)
	c.JSON(http.StatusOK, model.AIProviderListResponse{
		Code:           0,
		AIProviderList: aiProviderList,
		Workdir:        workdir,
		JobEnable:      jobEnable,
	})
}

func (h *Handler) remoteAIProviderList(ctx context.Context, c *app.RequestContext, id string) {
	if !h.requireEnvironment(c, id, environments.View) {
		return
	}
	var inventory []daemon.ProviderInfo
	if err := h.environments.Call(ctx, id, daemon.Request{Operation: daemon.OpProviders, Query: "capabilities"}, &inventory); err != nil {
		httputil.MapError(c, err, environmentErrors)
		return
	}
	items := make([]model.AIProviderInfo, 0, len(inventory))
	for _, info := range inventory {
		builtin, found := catalog.FindBuiltinByID(info.ID)
		if !found || !info.Installed {
			continue
		}
			items = append(items, model.AIProviderInfo{AIProviderID: info.ID, Type: info.ID, DisplayName: info.Name,
				Revision: catalog.BindingForBuiltin(builtin).Revision, Available: info.Error == "", Error: info.Error, Capabilities: []string{"acp"},
				IconURL: IconCacheURL(builtin.IconURL), Models: info.Models, Modes: info.Modes, ThoughtLevels: info.ThoughtLevels})
		}
		principal, _ := CurrentPrincipal(c)
	p := h.environmentPrincipal(c)
	canExecute := h.authService.HasPermission(principal, auth.PermissionJobExecute) && h.environments.Can(id, p.id, environments.Execute, p.admin)
	c.JSON(http.StatusOK, model.AIProviderListResponse{AIProviderList: items, JobEnable: canExecute})
}

func (h *Handler) refreshCustomAIProviderValidations(ctx context.Context) {
	customAIProviders, err := h.aiProviderCatalog.Custom(ctx)
	if err != nil {
		logger.Errorf(ctx, "[AI Provider.list] load custom AI Providers for refresh failed: %v", err)
		return
	}
	checker := aiproviderinstall.Checker{}
	for _, aiProvider := range customAIProviders {
		if aiProvider.Lifecycle != model.AIProviderLifecycleActive {
			continue
		}
		binding, err := catalog.BindingForCustom(aiProvider, aiProvider.CurrentRevision)
		if err != nil {
			logger.Errorf(ctx, "[AI Provider.list] resolve custom AI Provider for refresh failed: aiProviderId=%s err=%v", aiProvider.AIProviderID, err)
			continue
		}
		if installed := checker.Check(aiproviderinstall.Definition{
			Bin:        binding.Definition.Bin,
			ACPProgram: binding.Definition.ACPProgram,
		}); !installed.Installed {
			continue
		}
		h.validateBindingAsyncWithExecution(
			ctx,
			binding,
			h.settingsService.GetACPEnvVersion(aiProvider.AIProviderID),
		)
	}
}

func (h *Handler) validateBindingAsyncWithExecution(
	ctx context.Context,
	binding model.AIProviderRuntimeBinding,
	envVersion int64,
) bool {
	if ctx.Err() != nil {
		return false
	}
	release, acquired := h.aiProviderExecutions.acquireExecution(binding.AIProviderID)
	if !acquired {
		return false
	}
	h.acpProbeCache.ValidateBindingAsync(h.rootCtx, binding, envVersion, release)
	return true
}
