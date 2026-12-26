package handler

import (
	"context"
	"fmt"
	"net/http"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

// AIProviderCatalog returns the complete management directory: ordered built-ins
// followed by persisted custom entries.
func (h *Handler) AIProviderCatalog(ctx context.Context, c *app.RequestContext) {
	if env := remoteProviderEnvironment(c); env != "" {
		var response model.AIProviderCatalogResponse
		if h.callRemoteProviderSettings(ctx, c, env, environments.View, daemon.Request{Query: "catalog"}, nil, &response) {
			for i := range response.AIProviders {
				setCatalogDisplayIcon(&response.AIProviders[i])
			}
			c.JSON(http.StatusOK, response)
		}
		return
	}
	aiProviders, err := h.aiProviderCatalog.ListItems(ctx)
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "aiProvider.catalog", err)
		return
	}
	for index := range aiProviders {
		item := &aiProviders[index]
		setCatalogDisplayIcon(item)
		probe.ProjectCatalogStatus(item, h.settingsService.GetACPEnvVersion(item.AIProviderID))
	}
	c.JSON(http.StatusOK, model.AIProviderCatalogResponse{
		Code:             0,
		AIProviders:      aiProviders,
		AccountProviders: catalog.AccountDirectory(),
	})
}

func (h *Handler) DeletedAIProviderCatalog(ctx context.Context, c *app.RequestContext) {
	if env := remoteProviderEnvironment(c); env != "" {
		if h.requireEnvironment(c, env, environments.View) {
			c.JSON(http.StatusOK, model.AIProviderCatalogResponse{AIProviders: []model.AIProviderCatalogItem{}})
		}
		return
	}
	aiProviders, err := h.aiProviderCatalog.DeletedItems(ctx)
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "aiProvider.catalog.deleted", err)
		return
	}
	for index := range aiProviders {
		setCatalogDisplayIcon(&aiProviders[index])
	}
	c.JSON(http.StatusOK, model.AIProviderCatalogResponse{Code: 0, AIProviders: aiProviders})
}

func (h *Handler) AIProviderCatalogDetail(ctx context.Context, c *app.RequestContext) {
	aiProviderID := c.Param("aiProviderId")
	if aiProviderID == "" {
		httputil.BadRequest(c, "aiProviderId is required")
		return
	}
	if env := remoteProviderEnvironment(c); env != "" {
		var response model.AIProviderCatalogDetailResponse
		req := daemon.Request{Provider: aiProviderID, Query: "catalog-detail"}
		if h.callRemoteProviderSettings(ctx, c, env, environments.View, req, nil, &response) {
			setCatalogDisplayIcon(&response.AIProvider)
			c.JSON(http.StatusOK, response)
		}
		return
	}
	entry, found, err := h.aiProviderCatalog.Find(ctx, aiProviderID)
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "aiProvider.catalog.detail", err)
		return
	}
	if !found {
		httputil.NotFound(c, "AIProviderID "+aiProviderID+" does not exist")
		return
	}
	item, err := h.catalogItemByIDIncludingDeleted(ctx, aiProviderID)
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "aiProvider.catalog.detail-item", err)
		return
	}
	var revisions []model.AIProviderRuntimeRevision
	switch entry.Source {
	case model.AIProviderCatalogSourceBuiltin:
		if entry.Builtin != nil {
			revisions, err = h.aiProviderCatalog.BuiltinRevisions(ctx, entry.Builtin.AIProviderID)
			if err != nil {
				httputil.InternalErrorLog(ctx, c, "aiProvider.catalog.detail-built-in-revisions", err)
				return
			}
		}
	case model.AIProviderCatalogSourceCustom:
		if entry.Custom != nil {
			revisions = append([]model.AIProviderRuntimeRevision(nil), entry.Custom.Revisions...)
		}
	}
	c.JSON(http.StatusOK, model.AIProviderCatalogDetailResponse{
		Code:       0,
		AIProvider: item,
		Revisions:  revisions,
	})
}

func (h *Handler) catalogItemByIDIncludingDeleted(ctx context.Context, aiProviderID string) (model.AIProviderCatalogItem, error) {
	items, err := h.aiProviderCatalog.ListItems(ctx)
	if err != nil {
		return model.AIProviderCatalogItem{}, err
	}
	deleted, err := h.aiProviderCatalog.DeletedItems(ctx)
	if err != nil {
		return model.AIProviderCatalogItem{}, err
	}
	items = append(items, deleted...)
	for _, item := range items {
		if item.AIProviderID == aiProviderID {
			setCatalogDisplayIcon(&item)
			return item, nil
		}
	}
	return model.AIProviderCatalogItem{}, fmt.Errorf("AIProviderID %q is missing from the management projection", aiProviderID)
}

func setCatalogDisplayIcon(item *model.AIProviderCatalogItem) {
	if isRemoteIconURL(item.IconURL) {
		item.DisplayIconURL = IconCacheURL(item.IconURL)
	}
}
