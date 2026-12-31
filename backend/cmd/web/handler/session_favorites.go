package handler

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/session"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) ListSessionFavorites(_ context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	favorites, err := h.sessionFavorites.List(currentUserID(c))
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	scope := jobViewScope(c)
	favorites = slices.DeleteFunc(favorites, func(favorite model.SessionFavorite) bool {
		current, ok := h.jobService.Get(favorite.JobID)
		return !ok || !scope.Allows(current)
	})
	c.JSON(http.StatusOK, model.SessionFavoritesResponse{Favorites: favorites})
}

func (h *Handler) SetSessionFavorite(_ context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	var req struct {
		Favorite *bool `json:"favorite"`
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	if req.Favorite == nil {
		httputil.BadRequest(c, "favorite is required")
		return
	}
	userID := currentUserID(c)
	if !h.lockUserData(c, userID) {
		return
	}
	defer h.userDataMu.RUnlock()
	ref := model.SessionFavoriteRef{JobID: c.Param("jobId"), SessionID: c.Param("sessionId")}
	favorites, err := h.sessionFavorites.Set(userID, ref, *req.Favorite)
	if errors.Is(err, session.ErrFavoriteSessionNotFound) {
		httputil.NotFound(c, err.Error())
		return
	}
	if err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	scope := jobViewScope(c)
	favorites = slices.DeleteFunc(favorites, func(favorite model.SessionFavorite) bool {
		current, ok := h.jobService.Get(favorite.JobID)
		return !ok || !scope.Allows(current)
	})
	c.JSON(http.StatusOK, model.SessionFavoritesResponse{Favorites: favorites})
}
