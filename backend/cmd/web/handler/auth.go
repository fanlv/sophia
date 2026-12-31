package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) AuthStatus() (auth.State, string) { return h.authService.Status() }

func (h *Handler) AuthInit(ctx context.Context, c *app.RequestContext) {
	var req model.InitAdminRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	token, principal, err := h.authService.Initialize(req)
	if err != nil {
		writeAuthError(c, err)
		return
	}
	claimSingleUserJobs(ctx, h.jobService, h.authService)
	setSessionCookie(c, token, principal.SessionCreatedAt)
	c.Set("authPrincipal", principal)
	c.JSON(http.StatusOK, principal)
}

func (h *Handler) AuthLogin(_ context.Context, c *app.RequestContext) {
	c.Header("Cache-Control", "no-store")
	var req model.LoginRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	token, principal, challenge, err := h.authService.Login(req, c.ClientIP(), httputil.RequestAllowsTOTP(c))
	if err != nil {
		writeAuthError(c, err)
		return
	}
	if challenge != nil {
		c.JSON(http.StatusPreconditionRequired, struct {
			model.TOTPChallenge
			Message string `json:"msg"`
		}{TOTPChallenge: *challenge, Message: "enter the six-digit authenticator code"})
		return
	}
	setSessionCookie(c, token, principal.SessionCreatedAt)
	c.Set("authPrincipal", principal)
	c.JSON(http.StatusOK, principal)
}

func (h *Handler) AuthLogout(_ context.Context, c *app.RequestContext) {
	if err := h.authService.Logout(string(c.Cookie(auth.CookieName))); err != nil {
		httputil.InternalError(c, err.Error())
		return
	}
	clearSessionCookie(c)
	c.JSON(http.StatusOK, map[string]any{"code": 0})
}

func (h *Handler) AuthMe(_ context.Context, c *app.RequestContext) {
	principal, ok := CurrentPrincipal(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, httputil.ErrResponse{Code: -1, Msg: auth.ErrUnauthorized.Error()})
		return
	}
	// Refresh the Secure attribute for existing sessions while keeping their original expiry.
	if httputil.RequestIsHTTPS(c) {
		setSessionCookie(c, string(c.Cookie(auth.CookieName)), principal.SessionCreatedAt)
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, principal)
}

func (h *Handler) AuthUpdateProfile(_ context.Context, c *app.RequestContext) {
	principal, ok := CurrentPrincipal(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, httputil.ErrResponse{Code: -1, Msg: auth.ErrUnauthorized.Error()})
		return
	}
	var req model.UpdateProfileRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	user, err := h.authService.UpdateProfile(principal.User.ID, req.DisplayName, principal.User.ID)
	if err != nil {
		logger.Warnf(context.Background(), "[auth.audit] actor=%s action=user.profile-update target=%s result=failure err=%v", principal.User.ID, principal.User.ID, err)
		writeAuthError(c, err)
		return
	}
	logger.Infof(context.Background(), "[auth.audit] actor=%s action=user.profile-update target=%s result=success", principal.User.ID, principal.User.ID)
	c.JSON(http.StatusOK, map[string]any{"user": user})
}

func (h *Handler) AuthChangePassword(_ context.Context, c *app.RequestContext) {
	principal, ok := CurrentPrincipal(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, httputil.ErrResponse{Code: -1, Msg: auth.ErrUnauthorized.Error()})
		return
	}
	var req model.ChangePasswordRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	token, next, err := h.authService.ChangePassword(principal.User.ID, req.CurrentPassword, req.NewPassword)
	if err != nil {
		logger.Warnf(context.Background(), "[auth.audit] actor=%s action=user.change-password target=%s result=failure err=%v", principal.User.ID, principal.User.ID, err)
		writeAuthError(c, err)
		return
	}
	setSessionCookie(c, token, next.SessionCreatedAt)
	logger.Infof(context.Background(), "[auth.audit] actor=%s action=user.change-password target=%s result=success", principal.User.ID, principal.User.ID)
	c.JSON(http.StatusOK, next)
}

func (h *Handler) UserList(_ context.Context, c *app.RequestContext) {
	c.JSON(http.StatusOK, map[string]any{"users": h.authService.ListUsers()})
}
func (h *Handler) UserGet(_ context.Context, c *app.RequestContext) {
	user, err := h.authService.GetUser(c.Param("userId"))
	if err != nil {
		writeAuthError(c, err)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"user": user})
}
func (h *Handler) UserCreate(_ context.Context, c *app.RequestContext) {
	var req model.CreateUserRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	if !h.validateAssignedAgents(c, req.ChatAgentIDs) {
		return
	}
	user, err := h.authService.CreateUser(req, currentUserID(c))
	if err != nil {
		logger.Warnf(context.Background(), "[auth.audit] actor=%s action=user.create target=%q result=failure err=%v", currentUserID(c), req.Username, err)
		writeAuthError(c, err)
		return
	}
	logger.Infof(context.Background(), "[auth.audit] actor=%s action=user.create target=%s result=success", currentUserID(c), user.ID)
	c.JSON(http.StatusCreated, map[string]any{"user": user})
}
func (h *Handler) UserUpdate(ctx context.Context, c *app.RequestContext) {
	var req model.UpdateUserRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	if len(req.ChatAgentIDs) != 0 {
		previous, err := h.authService.GetUser(c.Param("userId"))
		if err != nil {
			writeAuthError(c, err)
			return
		}
		added := slices.DeleteFunc(slices.Clone(req.ChatAgentIDs), func(id string) bool {
			return slices.Contains(previous.ChatAgentIDs, id)
		})
		if !h.validateAssignedAgents(c, added) {
			return
		}
	}
	user, err := h.authService.UpdateUser(c.Param("userId"), req, currentUserID(c))
	if err != nil {
		logger.Warnf(context.Background(), "[auth.audit] actor=%s action=user.update target=%s result=failure err=%v", currentUserID(c), c.Param("userId"), err)
		writeAuthError(c, err)
		return
	}
	logger.Infof(context.Background(), "[auth.audit] actor=%s action=user.update target=%s result=success", currentUserID(c), user.ID)
	if req.Status != nil || req.RoleIDs != nil || req.ChatAgentIDs != nil {
		h.stopUnauthorizedJobs(ctx, user.ID)
	}
	c.JSON(http.StatusOK, map[string]any{"user": user})
}

func (h *Handler) validateAssignedAgents(c *app.RequestContext, ids []string) bool {
	if len(ids) > 0 && h.agents == nil {
		httputil.InternalError(c, "Agent service is unavailable")
		return false
	}
	for _, id := range ids {
		if _, err := h.agents.Get(id); err != nil {
			httputil.BadRequest(c, err.Error())
			return false
		}
	}
	return true
}
func (h *Handler) UserDelete(ctx context.Context, c *app.RequestContext) {
	var req model.DeleteAuthRecordRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	h.userDataMu.Lock()
	defer h.userDataMu.Unlock()
	actor, id := currentUserID(c), c.Param("userId")
	if !h.authService.IsUserActive(actor) {
		writeAuthError(c, auth.ErrUnauthorized)
		return
	}
	err := h.authService.DeleteUser(id, req.Version, func() error {
		if err := h.taskPush.DeleteUserData(id); err != nil {
			return err
		}
		if err := h.fileShareService.DeleteUserPushShares(id); err != nil {
			return fmt.Errorf("delete user push message shares: %w", err)
		}
		if err := h.fileCommentsService.ClearAuthor(id); err != nil {
			return fmt.Errorf("clear file comment attribution: %w", err)
		}
		if err := h.sessionFavorites.DeleteUserData(id); err != nil {
			return fmt.Errorf("delete session favorites: %w", err)
		}
		if err := h.homeChatConfirmations.DeleteUserData(id); err != nil {
			return fmt.Errorf("delete home chat confirmations: %w", err)
		}
		if err := h.readerLibrary.DeleteUserData(id); err != nil {
			return fmt.Errorf("delete Reader data: %w", err)
		}
		return nil
	})
	if err != nil {
		logger.Warnf(ctx, "[auth.audit] actor=%s action=user.delete target=%s result=failure err=%v", actor, id, err)
		writeAuthError(c, err)
		return
	}
	if actor == id {
		clearSessionCookie(c)
	}
	h.stopUnauthorizedJobs(ctx, id)
	logger.Infof(ctx, "[auth.audit] actor=%s action=user.delete result=success", actor)
	c.JSON(http.StatusOK, map[string]int{"code": 0})
}

// lockUserData rechecks the account while synchronized with deletion. A
// request that authenticated before deletion may reach its writer afterwards.
func (h *Handler) lockUserData(c *app.RequestContext, userID string) bool {
	h.userDataMu.RLock()
	if h.authService.IsUserActive(userID) {
		return true
	}
	h.userDataMu.RUnlock()
	writeAuthError(c, auth.ErrUnauthorized)
	return false
}

func (h *Handler) UserResetPassword(_ context.Context, c *app.RequestContext) {
	var req model.ResetPasswordRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	user, err := h.authService.ResetPassword(c.Param("userId"), req.Version, req.Password, currentUserID(c))
	if err != nil {
		logger.Warnf(context.Background(), "[auth.audit] actor=%s action=user.reset-password target=%s result=failure err=%v", currentUserID(c), c.Param("userId"), err)
		writeAuthError(c, err)
		return
	}
	logger.Infof(context.Background(), "[auth.audit] actor=%s action=user.reset-password target=%s result=success", currentUserID(c), user.ID)
	c.JSON(http.StatusOK, map[string]any{"user": user})
}
func (h *Handler) PermissionList(_ context.Context, c *app.RequestContext) {
	c.JSON(http.StatusOK, map[string]any{"permissions": h.authService.Permissions()})
}
func (h *Handler) RoleList(_ context.Context, c *app.RequestContext) {
	c.JSON(http.StatusOK, map[string]any{"roles": h.authService.ListRoles()})
}
func (h *Handler) RoleGet(_ context.Context, c *app.RequestContext) {
	role, err := h.authService.GetRole(c.Param("roleId"))
	if err != nil {
		writeAuthError(c, err)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"role": role})
}
func (h *Handler) RoleCreate(_ context.Context, c *app.RequestContext) {
	var req model.CreateRoleRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	role, err := h.authService.CreateRole(req, currentUserID(c))
	if err != nil {
		logger.Warnf(context.Background(), "[auth.audit] actor=%s action=role.create target=%q result=failure err=%v", currentUserID(c), req.Name, err)
		writeAuthError(c, err)
		return
	}
	logger.Infof(context.Background(), "[auth.audit] actor=%s action=role.create target=%s result=success", currentUserID(c), role.ID)
	c.JSON(http.StatusCreated, map[string]any{"role": role})
}
func (h *Handler) RoleUpdate(_ context.Context, c *app.RequestContext) {
	var req model.UpdateRoleRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	role, err := h.authService.UpdateRole(c.Param("roleId"), req, currentUserID(c))
	if err != nil {
		logger.Warnf(context.Background(), "[auth.audit] actor=%s action=role.update target=%s result=failure err=%v", currentUserID(c), c.Param("roleId"), err)
		writeAuthError(c, err)
		return
	}
	logger.Infof(context.Background(), "[auth.audit] actor=%s action=role.update target=%s result=success", currentUserID(c), role.ID)
	c.JSON(http.StatusOK, map[string]any{"role": role})
}
func (h *Handler) RoleDelete(_ context.Context, c *app.RequestContext) {
	roleID := c.Param("roleId")
	var req model.DeleteAuthRecordRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	if err := h.authService.DeleteRole(roleID, req.Version); err != nil {
		logger.Warnf(context.Background(), "[auth.audit] actor=%s action=role.delete target=%s result=failure err=%v", currentUserID(c), roleID, err)
		writeAuthError(c, err)
		return
	}
	logger.Infof(context.Background(), "[auth.audit] actor=%s action=role.delete target=%s result=success", currentUserID(c), roleID)
	c.JSON(http.StatusOK, map[string]any{"code": 0})
}

func CurrentPrincipal(c *app.RequestContext) (*model.AuthPrincipal, bool) {
	value, ok := c.Get("authPrincipal")
	if !ok {
		return nil, false
	}
	principal, ok := value.(*model.AuthPrincipal)
	return principal, ok
}
func currentUserID(c *app.RequestContext) string {
	principal, _ := CurrentPrincipal(c)
	if principal == nil {
		return "system"
	}
	return principal.User.ID
}
func setSessionCookie(c *app.RequestContext, token string, createdAt time.Time) {
	maxAge := int(time.Until(createdAt.Add(auth.PersistentCookieMaxAge)) / time.Second)
	if maxAge > 0 {
		c.Header("Cache-Control", "no-store")
		c.SetCookie(auth.CookieName, token, maxAge, "/", "", protocol.CookieSameSiteStrictMode, httputil.RequestIsHTTPS(c), true)
	}
}
func clearSessionCookie(c *app.RequestContext) {
	c.SetCookie(auth.CookieName, "", -1, "/", "", protocol.CookieSameSiteStrictMode, httputil.RequestIsHTTPS(c), true)
}
func writeAuthError(c *app.RequestContext, err error) {
	switch {
	case errors.Is(err, auth.ErrUnauthorized), errors.Is(err, auth.ErrInvalidCredentials):
		c.JSON(http.StatusUnauthorized, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, auth.ErrForbidden), errors.Is(err, auth.ErrUserDisabled):
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, auth.ErrTOTPHTTPS):
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, auth.ErrTOTPClient):
		c.JSON(http.StatusPreconditionRequired, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, auth.ErrTOTPExpired):
		c.JSON(http.StatusGone, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, auth.ErrTOTPUnavailable):
		c.JSON(http.StatusServiceUnavailable, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, auth.ErrConflict):
		httputil.Conflict(c, err.Error())
	case errors.Is(err, auth.ErrRateLimited):
		var retryable interface{ RetryAfter() time.Time }
		if errors.As(err, &retryable) {
			remaining := time.Until(retryable.RetryAfter())
			seconds := max(int64(1), int64((remaining+time.Second-1)/time.Second))
			c.Header("Retry-After", strconv.FormatInt(seconds, 10))
		}
		c.JSON(http.StatusTooManyRequests, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	case errors.Is(err, auth.ErrNotFound):
		httputil.NotFound(c, err.Error())
	case errors.Is(err, auth.ErrUninitialized), errors.Is(err, auth.ErrRecovery):
		c.JSON(http.StatusServiceUnavailable, httputil.ErrResponse{Code: -1, Msg: err.Error()})
	default:
		httputil.BadRequest(c, err.Error())
	}
}
