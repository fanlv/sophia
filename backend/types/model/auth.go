package model

import "time"

type AuthSystem struct {
	SchemaVersion int       `json:"schemaVersion"`
	Initialized   bool      `json:"initialized"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

type User struct {
	ID                 string       `json:"id"`
	Username           string       `json:"username"`
	DisplayName        string       `json:"displayName"`
	PasswordHash       string       `json:"passwordHash"`
	RoleIDs            []string     `json:"roleIds"`
	ChatAgentIDs       []string     `json:"chatAgentIds,omitempty"`
	Status             string       `json:"status"`
	MustChangePassword bool         `json:"mustChangePassword"`
	TOTP               *TOTPBinding `json:"totp,omitempty"`
	SessionGeneration  uint64       `json:"sessionGeneration,omitempty"`
	Version            int64        `json:"version"`
	CreatedAt          time.Time    `json:"createdAt"`
	UpdatedAt          time.Time    `json:"updatedAt"`
	CreatedBy          string       `json:"createdBy"`
	UpdatedBy          string       `json:"updatedBy"`
}

type Role struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description,omitempty"`
	Permissions []string  `json:"permissions"`
	BuiltIn     bool      `json:"builtIn"`
	Version     int64     `json:"version"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
	CreatedBy   string    `json:"createdBy"`
	UpdatedBy   string    `json:"updatedBy"`
}

type AuthSession struct {
	TokenHash  string    `json:"tokenHash"`
	UserID     string    `json:"userId"`
	CSRFToken  string    `json:"csrfToken"`
	CreatedAt  time.Time `json:"createdAt"`
	Generation uint64    `json:"generation,omitempty"`
}

type TOTPBinding struct {
	EncryptedSecret []byte   `json:"encryptedSecret"`
	LastUsedStep    int64    `json:"lastUsedStep"`
	RecoveryHashes  []string `json:"recoveryHashes"`
}

type TOTPRecoveryGrant struct {
	UserID    string    `json:"userId"`
	Version   int64     `json:"version"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// AuthAuditEvent contains server-observed authentication and session activity.
type AuthAuditEvent struct {
	At        time.Time `json:"at"`
	Action    string    `json:"action"`
	SourceIP  string    `json:"sourceIp"`
	HTTPS     bool      `json:"https"`
	UserID    string    `json:"userId,omitempty"`
	SessionID string    `json:"sessionId,omitempty"`
	Method    string    `json:"method"`
	Route     string    `json:"route"`
	Status    int       `json:"status,omitempty"`
}

type UserView struct {
	ID                 string    `json:"id"`
	Username           string    `json:"username"`
	DisplayName        string    `json:"displayName"`
	RoleIDs            []string  `json:"roleIds"`
	ChatAgentIDs       []string  `json:"chatAgentIds,omitempty"`
	Status             string    `json:"status"`
	MustChangePassword bool      `json:"mustChangePassword"`
	TOTPEnabled        bool      `json:"totpEnabled"`
	Version            int64     `json:"version"`
	CreatedAt          time.Time `json:"createdAt"`
	UpdatedAt          time.Time `json:"updatedAt"`
	CreatedBy          string    `json:"createdBy"`
	UpdatedBy          string    `json:"updatedBy"`
}

type PermissionInfo struct {
	ID          string `json:"id"`
	Description string `json:"description"`
}

type AuthPrincipal struct {
	User             UserView  `json:"user"`
	Permissions      []string  `json:"permissions"`
	CSRFToken        string    `json:"csrfToken"`
	SessionHash      string    `json:"-"`
	SessionCreatedAt time.Time `json:"-"`
}

type InitAdminRequest struct {
	Username        string `json:"username"`
	DisplayName     string `json:"displayName"`
	Password        string `json:"password"`
	ConfirmPassword string `json:"confirmPassword"`
}

type LoginRequest struct {
	Username   string `json:"username"`
	Password   string `json:"password"`
	LoginNonce string `json:"loginNonce,omitempty"`
}

type TOTPChallenge struct {
	Challenge string    `json:"challenge"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type TOTPVerification struct {
	Challenge  string `json:"challenge"`
	LoginNonce string `json:"loginNonce,omitempty"`
	Code       string `json:"code"`
}

type TOTPEnrollment struct {
	TOTPChallenge
	Secret string `json:"secret"`
	QRPNG  []byte `json:"qrPng"`
}

type TOTPManageRequest struct {
	CurrentPassword string `json:"currentPassword"`
	Code            string `json:"code,omitempty"`
}

type TOTPChangeResponse struct {
	Principal     *AuthPrincipal `json:"principal"`
	RecoveryCodes []string       `json:"recoveryCodes,omitempty"`
}

type UpdateProfileRequest struct {
	DisplayName string `json:"displayName"`
}

type ChangePasswordRequest struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

type CreateUserRequest struct {
	Username     string   `json:"username"`
	DisplayName  string   `json:"displayName"`
	Password     string   `json:"password"`
	RoleIDs      []string `json:"roleIds"`
	ChatAgentIDs []string `json:"chatAgentIds,omitempty"`
}

type UpdateUserRequest struct {
	Version      int64    `json:"version"`
	Username     *string  `json:"username,omitempty"`
	DisplayName  *string  `json:"displayName,omitempty"`
	RoleIDs      []string `json:"roleIds,omitempty"`
	ChatAgentIDs []string `json:"chatAgentIds,omitempty"`
	Status       *string  `json:"status,omitempty"`
}

type ResetPasswordRequest struct {
	Version  int64  `json:"version"`
	Password string `json:"password"`
}

type DeleteAuthRecordRequest struct {
	Version int64 `json:"version"`
}

type CreateRoleRequest struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Permissions []string `json:"permissions"`
}

type UpdateRoleRequest struct {
	Version     int64    `json:"version"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Permissions []string `json:"permissions"`
}
