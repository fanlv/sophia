package handler

import (
	"context"
	"net"
	"net/http"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/types/model"
)

func bindTOTPRequest[T any](c *app.RequestContext, req *T) bool {
	c.Header("Cache-Control", "no-store")
	if !httputil.RequestAllowsTOTP(c) {
		writeAuthError(c, auth.ErrTOTPHTTPS)
		return false
	}
	if err := c.BindJSON(req); err != nil {
		httputil.BadRequest(c, "invalid verification request")
		return false
	}
	return true
}

func totpIssuer(c *app.RequestContext) string {
	host := string(c.Host())
	if hostname, _, err := net.SplitHostPort(host); err == nil {
		host = hostname
	}
	host = strings.ReplaceAll(strings.Trim(host, "[]"), ":", "-")
	if host == "" {
		return "Sophia"
	}
	return "Sophia (" + host + ")"
}

func (h *Handler) AuthLoginTOTP(_ context.Context, c *app.RequestContext) {
	var req model.TOTPVerification
	if !bindTOTPRequest(c, &req) {
		return
	}
	token, principal, err := h.authService.FinishTOTPLogin(req, c.ClientIP())
	if err != nil {
		writeAuthError(c, err)
		return
	}
	setSessionCookie(c, token, principal.SessionCreatedAt)
	c.Set("authPrincipal", principal)
	c.JSON(http.StatusOK, principal)
}

func (h *Handler) AuthBeginTOTPRecovery(_ context.Context, c *app.RequestContext) {
	var req model.TOTPVerification
	if !bindTOTPRequest(c, &req) {
		return
	}
	enrollment, err := h.authService.BeginTOTPRecovery(req, c.ClientIP(), totpIssuer(c))
	if err != nil {
		writeAuthError(c, err)
		return
	}
	c.JSON(http.StatusOK, enrollment)
}

func (h *Handler) AuthConfirmTOTPRecovery(_ context.Context, c *app.RequestContext) {
	h.confirmTOTPEnrollment(c, "")
}

func (h *Handler) AuthBeginTOTPEnrollment(_ context.Context, c *app.RequestContext) {
	var req model.TOTPManageRequest
	if !bindTOTPRequest(c, &req) {
		return
	}
	principal, _ := CurrentPrincipal(c)
	enrollment, err := h.authService.BeginTOTPEnrollment(principal.SessionHash, req, c.ClientIP(), totpIssuer(c))
	if err != nil {
		writeAuthError(c, err)
		return
	}
	c.JSON(http.StatusOK, enrollment)
}

func (h *Handler) AuthConfirmTOTPEnrollment(_ context.Context, c *app.RequestContext) {
	principal, _ := CurrentPrincipal(c)
	h.confirmTOTPEnrollment(c, principal.SessionHash)
}

func (h *Handler) confirmTOTPEnrollment(c *app.RequestContext, sessionHash string) {
	var req model.TOTPVerification
	if !bindTOTPRequest(c, &req) {
		return
	}
	token, result, err := h.authService.ConfirmTOTPEnrollment(sessionHash, req, c.ClientIP())
	if err != nil {
		writeAuthError(c, err)
		return
	}
	setSessionCookie(c, token, result.Principal.SessionCreatedAt)
	c.Set("authPrincipal", result.Principal)
	c.JSON(http.StatusOK, result)
}

func (h *Handler) AuthDisableTOTP(_ context.Context, c *app.RequestContext) {
	var req model.TOTPManageRequest
	if !bindTOTPRequest(c, &req) {
		return
	}
	principal, _ := CurrentPrincipal(c)
	token, result, err := h.authService.DisableTOTP(principal.SessionHash, req, c.ClientIP())
	if err != nil {
		writeAuthError(c, err)
		return
	}
	setSessionCookie(c, token, result.Principal.SessionCreatedAt)
	c.Set("authPrincipal", result.Principal)
	c.JSON(http.StatusOK, result)
}

func (h *Handler) AuthRegenerateTOTPRecoveryCodes(_ context.Context, c *app.RequestContext) {
	var req model.TOTPManageRequest
	if !bindTOTPRequest(c, &req) {
		return
	}
	principal, _ := CurrentPrincipal(c)
	codes, err := h.authService.RegenerateTOTPRecoveryCodes(principal.SessionHash, req, c.ClientIP())
	if err != nil {
		writeAuthError(c, err)
		return
	}
	c.JSON(http.StatusOK, model.TOTPChangeResponse{Principal: principal, RecoveryCodes: codes})
}
