package main

import (
	"context"
	"net/http"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/route"
	"github.com/fanlv/sophia/backend/cmd/web/handler"
	"github.com/fanlv/sophia/backend/services/auth"
)

func registerRoutes(s *server.Hertz, h *handler.Handler) {
	// Registered outside the protected /api/v1 group so clients can discover
	// but kept under /api/v1/* so it rides the frontend's existing /api
	// proxy path without needing a second proxy rule.
	authService := h.GetAuthService()
	s.GET("/api/v1/health", healthHandler(h))
	s.GET("/api/v1/branding/logo", h.MainAgentLogo)
	s.POST("/api/v1/auth/init", authAuditMiddleware(authService, auth.AuditInitialize), h.AuthInit)
	s.POST("/api/v1/auth/login", authAuditMiddleware(authService, auth.AuditLogin), h.AuthLogin)
	s.POST("/api/v1/auth/login/totp", authAuditMiddleware(authService, auth.AuditLogin), h.AuthLoginTOTP)
	s.POST("/api/v1/auth/login/recover", authAuditMiddleware(authService, auth.AuditTOTPRecovery), h.AuthBeginTOTPRecovery)
	s.POST("/api/v1/auth/login/recover/confirm", authAuditMiddleware(authService, auth.AuditTOTPRecovery), h.AuthConfirmTOTPRecovery)
	s.POST("/api/v1/push/revoke", h.TaskPushRevokeWithToken)
	s.GET("/api/v1/execution/identity", h.DaemonIdentity)
	s.POST("/api/v1/execution/pair", h.DaemonPair)
	s.POST("/api/v1/execution/unpair", h.DaemonUnpair)
	s.GET("/api/v1/execution/connect", h.DaemonConnect)
	s.GET("/api/v1/execution/streams/:requestId", h.DaemonStream)

	api := s.Group("/api/v1", sessionAuthMiddleware(authService))
	permit := func(permission auth.Permission, alternatives ...auth.Permission) app.HandlerFunc {
		return permissionMiddleware(authService, permission, alternatives...)
	}

	api.GET("/auth/me", h.AuthMe)
	api.PUT("/auth/me", h.RequireAccountSettings, h.AuthUpdateProfile)
	api.PUT("/auth/password", h.AuthChangePassword)
	api.POST("/auth/logout", h.AuthLogout)
	api.POST("/auth/totp/enroll", h.RequireAccountSettings, authAuditMiddleware(authService, auth.AuditTOTPEnrollment), h.AuthBeginTOTPEnrollment)
	api.POST("/auth/totp/confirm", h.RequireAccountSettings, authAuditMiddleware(authService, auth.AuditTOTPBinding), h.AuthConfirmTOTPEnrollment)
	api.POST("/auth/totp/disable", h.RequireAccountSettings, authAuditMiddleware(authService, auth.AuditTOTPDisable), h.AuthDisableTOTP)
	api.POST("/auth/totp/recovery-codes", h.RequireAccountSettings, authAuditMiddleware(authService, auth.AuditTOTPRecoveryCodes), h.AuthRegenerateTOTPRecoveryCodes)
	api.GET("/push/registrations/:installationId", permit(auth.PermissionJobRead), h.TaskPushStatus)
	api.PUT("/push/registrations/:installationId", permit(auth.PermissionJobRead), h.TaskPushRegister)
	api.DELETE("/push/registrations/:installationId", h.TaskPushRevoke)
	api.GET("/push/messages", permit(auth.PermissionJobRead), h.PushMessageList)
	api.GET("/push/messages/:messageId", permit(auth.PermissionJobRead), h.PushMessageGet)
	api.PUT("/push/messages/:messageId/read", permit(auth.PermissionJobRead), h.PushMessageMarkRead)
	api.POST("/push/messages", permit(auth.PermissionJobRead), permit(auth.PermissionIMSend), h.PushMessageSend)
	pushShare := api.Group("/push/messages/:messageId/share", permit(auth.PermissionJobRead), permit(auth.PermissionFileShare))
	pushShare.GET("", h.PushMessageShare)
	pushShare.POST("", h.PushMessageShare)
	pushShare.DELETE("", h.PushMessageShare)

	users := api.Group("/users")
	users.GET("", permit(auth.PermissionUsersRead), h.UserList)
	users.POST("", permit(auth.PermissionUsersManage), h.UserCreate)
	users.GET("/:userId", permit(auth.PermissionUsersRead), h.UserGet)
	users.PUT("/:userId", permit(auth.PermissionUsersManage), h.UserUpdate)
	users.DELETE("/:userId", permit(auth.PermissionUsersManage), h.UserDelete)
	users.POST("/:userId/reset-password", permit(auth.PermissionUsersManage), h.UserResetPassword)

	api.GET("/permissions", permit(auth.PermissionRolesRead), h.PermissionList)
	environments := api.Group("/execution-environments")
	environments.GET("", h.RequireAccountSettings, h.ExecutionEnvironmentList)
	environments.POST("/pairing-code", permit(auth.PermissionSystemManage), h.ExecutionEnvironmentCode)
	environments.POST("/copy-attachment", permit(auth.PermissionJobExecute), permit(auth.PermissionFileRead), permit(auth.PermissionFileWrite), h.CopyEnvironmentAttachment)
	environments.GET("/:id", h.RequireAccountSettings, h.ExecutionEnvironmentDetail)
	environments.GET("/:id/metrics", permit(auth.PermissionStatsRead), h.ExecutionEnvironmentMetrics)
	environments.PATCH("/:id", permit(auth.PermissionSystemManage), h.ExecutionEnvironmentUpdate)
	environments.DELETE("/:id", permit(auth.PermissionSystemManage), h.ExecutionEnvironmentRevoke)
	environments.DELETE("/:id/registration", permit(auth.PermissionSystemManage), h.ExecutionEnvironmentDelete)
	environments.GET("/:id/proxy", permit(auth.PermissionSystemManage), h.ExecutionEnvironmentProxy)
	environments.GET("/:id/proxy/routing", permit(auth.PermissionSystemManage), h.AIProviderProxyRouting)
	environments.PUT("/:id/proxy/routing", permit(auth.PermissionSystemManage), h.AIProviderProxyRouting)
	environments.POST("/:id/proxy/operations", permit(auth.PermissionSystemManage), h.ExecutionEnvironmentProxy)
	environments.DELETE("/:id/proxy/subscriptions/:subscriptionId", permit(auth.PermissionSystemManage), h.ExecutionEnvironmentProxy)
	environments.GET("/:id/providers", permit(auth.PermissionAIProviderRead), h.ExecutionEnvironmentProviders)
	environments.POST("/:id/providers/:provider", permit(auth.PermissionAIProviderManage), h.ExecutionEnvironmentProviderManage)
	environmentAIProvider := environments.Group("/:id/ai-provider")
	registerAIProviderSettingsRoutes(environmentAIProvider, h, permit)
	environmentAIProvider.GET("/env", permit(auth.PermissionConfigRead), h.GetExecutionEnvironmentAIProviderEnvVars)
	environmentAIProvider.PUT("/:aiProviderId/env", permit(auth.PermissionConfigWrite), h.SaveAIProviderEnvVars)
	environmentAIProvider.PATCH("/:aiProviderId/env", permit(auth.PermissionConfigWrite), h.PatchAIProviderEnvVar)
	environmentAIProvider.GET("/:aiProviderId/proxy", permit(auth.PermissionConfigRead), h.GetAIProviderProxyBinding)
	environmentAIProvider.PUT("/:aiProviderId/proxy", permit(auth.PermissionConfigWrite), h.SaveAIProviderProxyBinding)
	conventionDirectories := api.Group("/project-conventions/directories", permit(auth.PermissionFileRead))
	conventionDirectories.GET("", h.ProjectConventionDirectories)
	conventionDirectories.POST("", permit(auth.PermissionConfigWrite), h.ProjectConventionDirectories)
	conventionDirectories.DELETE("", permit(auth.PermissionConfigWrite), h.ProjectConventionDirectories)
	conventionDirectories.PATCH("", permit(auth.PermissionConfigWrite), h.MoveProjectConventionDirectory)
	roles := api.Group("/roles")
	roles.GET("", permit(auth.PermissionRolesRead), h.RoleList)
	roles.POST("", permit(auth.PermissionRolesManage), h.RoleCreate)
	roles.GET("/:roleId", permit(auth.PermissionRolesRead), h.RoleGet)
	roles.PUT("/:roleId", permit(auth.PermissionRolesManage), h.RoleUpdate)
	roles.DELETE("/:roleId", permit(auth.PermissionRolesManage), h.RoleDelete)

	// Icon proxy: fetches an arbitrary caller-supplied http(s) URL server-side
	// and caches the bytes on disk. That is a server-side request forgery
	// primitive, so it stays behind auth — an unauthenticated version turns the
	// deployment into an open probe for anything the host can reach (LAN
	// services, cloud metadata endpoints). <img> cannot send a header, so the
	// same-origin browser requests carry the session cookie. Public shares use
	// a separate Job+AI Provider route that never accepts a caller-supplied URL.
	api.GET("/icon", permit(auth.PermissionAIProviderRead), h.IconProxy)

	aiProvider := api.Group("/ai-provider")
	registerAIProviderSettingsRoutes(aiProvider, h, permit)
	aiProvider.GET("/list", permit(auth.PermissionAIProviderRead), h.AIProviderList)
	// Batch display-info resolution for historical AI Provider references (old
	// session serve commands, graph node snapshots). Used by the chat view to
	// render AI Providers that were renamed or deleted since the history was made.
	aiProvider.POST("/display-info/resolve", permit(auth.PermissionAIProviderRead), h.AIProviderDisplayInfoResolve)
	// Live subscription / quota info for the Codex / Claude ACP AI Providers,
	// shown on the Home page. Refetched on every ai-provider-type switch.
	aiProvider.GET("/usage", permit(auth.PermissionAIProviderRead), h.AIProviderUsage)
	// Installed CLI version of a known ACP AI Provider, keyed by its serve command.
	// Backs the composer usage strip for AI Providers without a quota view.
	aiProvider.GET("/version", permit(auth.PermissionAIProviderRead), h.AIProviderVersion)
	// ACP live-config switch: change model / mode / thought_level and get the
	// refreshed selector lists back. Body carries an optional sessionId (live
	// session switch) or aiProviderType (Home session-less preview).
	aiProvider.POST("/config", permit(auth.PermissionJobExecute), h.SetACPConfig)
	aiProvider.POST("/custom", permit(auth.PermissionAIProviderManage), h.CreateCustomAIProvider)
	aiProvider.PUT("/custom/:aiProviderId", permit(auth.PermissionAIProviderManage), h.UpdateCustomAIProvider)
	aiProvider.POST("/custom/:aiProviderId/restore", permit(auth.PermissionAIProviderManage), h.RestoreCustomAIProvider)
	aiProvider.GET("/custom/:aiProviderId/delete-impact", permit(auth.PermissionAIProviderManage), h.CustomAIProviderDeleteImpact)
	aiProvider.POST("/custom/:aiProviderId/delete", permit(auth.PermissionAIProviderManage), h.DeleteCustomAIProvider)

	api.GET("/list-dir", permit(auth.PermissionFileRead), h.ListDir)
	api.POST("/mkdir", permit(auth.PermissionFileWrite), h.MkDir)
	api.POST("/read-file", permit(auth.PermissionFileRead), h.ReadFile)
	api.POST("/write-file", permit(auth.PermissionFileWrite), h.WriteFile)
	api.GET("/serve-file", permit(auth.PermissionFileRead), h.ServeFile)
	api.GET("/file-exists", permit(auth.PermissionFileRead), h.FileExists)
	api.GET("/search-files", permit(auth.PermissionFileRead), h.SearchFiles)
	reader := api.Group("/reader", permit(auth.PermissionFileRead))
	reader.GET("/library", h.ReaderLibrary)
	reader.POST("/library", h.ReaderLibrary)
	reader.DELETE("/library", h.ReaderLibrary)
	reader.GET("/opened-dirs", h.ReaderOpenedDirs)
	reader.POST("/opened-dirs", h.ReaderOpenedDirs)
	reader.PUT("/opened-dirs", h.ReaderOpenedDirs)
	reader.DELETE("/opened-dirs", h.ReaderOpenedDirs)
	reader.GET("/index", h.ReaderIndex)
	reader.GET("/search", h.ReaderSearch)
	reader.POST("/fs/open", h.ReaderOpenPath)
	reader.GET("/fs/list", h.ReaderList)
	reader.GET("/fs/file", h.ReaderFile)
	reader.GET("/image", h.ReaderImage)
	reader.GET("/comments", h.ReaderComments)
	reader.POST("/comments", h.ReaderComments)
	reader.PATCH("/comments", h.ReaderComments)
	reader.DELETE("/comments", h.ReaderComments)
	reader.PUT("/comments", h.ReaderComments)
	fileComments := api.Group("/file-comments", permit(auth.PermissionFileRead))
	fileComments.GET("", h.FileComments)
	fileComments.POST("", permit(auth.PermissionFileWrite), h.FileComments)
	fileComments.PUT("", permit(auth.PermissionFileWrite), h.FileComments)
	fileComments.DELETE("", permit(auth.PermissionFileWrite), h.FileComments)
	fileComments.PATCH("/:commentId", permit(auth.PermissionFileWrite), h.FileComments)
	fileComments.DELETE("/:commentId", permit(auth.PermissionFileWrite), h.FileComments)
	// Current git branch for a directory (composer agent tag).
	api.GET("/git-branch", permit(auth.PermissionFileRead), h.GitBranch)

	api.POST("/upload-file", permit(auth.PermissionFileWrite), h.UploadFile)

	api.GET("/recent-dirs", permit(auth.PermissionRecentDirsRead), h.GetRecentDirs)
	api.POST("/recent-dirs", permit(auth.PermissionRecentDirsWrite), h.AddRecentDir)

	api.POST("/terminal", permit(auth.PermissionTerminalOpen), h.TerminalPrepare)
	api.POST("/terminal/ssh", permit(auth.PermissionTerminalOpen), h.TerminalPrepareSSH)
	api.GET("/terminal/environments", permit(auth.PermissionTerminalOpen), h.TerminalEnvironments)
	api.GET("/terminal/:terminalId", permit(auth.PermissionTerminalOpen), h.TerminalConnect)

	sessions := api.Group("/sessions")
	sessions.GET("/favorites", permit(auth.PermissionJobRead), h.ListSessionFavorites)
	sessions.GET("/search", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.SearchSessionMessages)
	sessions.GET("/:sessionId/messages", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.GetSessionMessages)
	sessions.GET("/:sessionId/handoff-prompt", permit(auth.PermissionJobRead), permit(auth.PermissionConfigRead), h.GetHandoffPrompt)
	sessions.GET("/:sessionId/token-usage", permit(auth.PermissionJobRead), h.GetSessionTokenUsage)

	prompt := api.Group("/prompt")
	prompt.POST("/get", permit(auth.PermissionConfigRead), h.GetPrompt)
	prompt.POST("/save", permit(auth.PermissionConfigWrite), h.SavePrompt)

	config := api.Group("/config")

	settings := config.Group("/settings")
	settings.GET("/get", permit(auth.PermissionConfigRead), h.GetSettings)
	settings.POST("/save", permit(auth.PermissionConfigWrite), h.SaveSettings)
	settings.PATCH("/general", permit(auth.PermissionConfigWrite), h.SaveGeneralSettings)
	settings.GET("/file-link-origin", permit(auth.PermissionFileRead, auth.PermissionSystemManage), h.GetFileLinkOrigin)
	settings.PUT("/language", permit(auth.PermissionConfigWrite), h.SaveLanguage)
	settings.GET("/agent-roles", permit(auth.PermissionConfigRead), h.GetAgentRoles)
	settings.PUT("/agent-roles", permit(auth.PermissionConfigWrite), h.SaveAgentRoles)
	settings.PUT("/ai-provider/:aiProviderId/env", permit(auth.PermissionConfigWrite), h.SaveAIProviderEnvVars)
	settings.PATCH("/ai-provider/:aiProviderId/env", permit(auth.PermissionConfigWrite), h.PatchAIProviderEnvVar)
	settings.GET("/ai-provider/:aiProviderId/proxy", permit(auth.PermissionConfigRead), h.GetAIProviderProxyBinding)
	settings.PUT("/ai-provider/:aiProviderId/proxy", permit(auth.PermissionConfigWrite), h.SaveAIProviderProxyBinding)

	messagePresets := config.Group("/message-presets")
	messagePresets.GET("/global", permit(auth.PermissionConfigRead, auth.PermissionMessagePresetsRead), h.GetMessagePresets)
	messagePresets.PUT("/global", permit(auth.PermissionConfigWrite, auth.PermissionMessagePresetsWrite), h.SaveMessagePresets)
	messagePresets.GET("/effective", permit(auth.PermissionMessagePresetsRead), h.EffectiveMessagePresets)

	// WeChat (iLink) routes — scan-to-login, account management, and
	// first-contact approval. See backend/cmd/web/handler/wechat_login_api.go.
	wx := api.Group("/wechat")
	wx.POST("/login/start", permit(auth.PermissionIMManage), h.WeChatLoginStart)
	wx.GET("/login/status", permit(auth.PermissionIMRead), h.WeChatLoginStatus)
	wx.GET("/accounts", permit(auth.PermissionIMRead), h.WeChatAccounts)
	wx.POST("/logout", permit(auth.PermissionIMManage), h.WeChatLogout)
	wx.GET("/pending", permit(auth.PermissionIMRead), h.WeChatPending)
	wx.POST("/pending/dismiss", permit(auth.PermissionIMManage), h.WeChatPendingDismiss)
	wx.POST("/admin/add", permit(auth.PermissionIMManage), h.WeChatAdminAdd)
	wx.POST("/admin/remove", permit(auth.PermissionIMManage), h.WeChatAdminRemove)
	// Proactive push (scheduled jobs / scripts) — not reply-driven.
	wx.GET("/outbox/status", permit(auth.PermissionIMRead), h.WeChatOutboxStatus)
	wx.POST("/send", permit(auth.PermissionIMSend), h.WeChatSend)
	wx.GET("/outbox/:taskId", permit(auth.PermissionIMRead), h.WeChatOutboxGet)

	// Log viewer routes.
	logs := api.Group("/logs")
	logs.GET("/list", permit(auth.PermissionLogsRead), h.LogsList)
	logs.POST("/clear", permit(auth.PermissionLogsManage), h.LogsClear)
	logs.POST("/level", permit(auth.PermissionLogsManage), h.LogsSetLevel)
	logs.POST("/frontend", permit(auth.PermissionLogsReport), h.LogsFrontendReport)

	// Skill management routes
	skills := api.Group("/skills")
	skills.GET("/list", permit(auth.PermissionSkillsRead), h.SkillList)
	skills.POST("/install-project-tools", permit(auth.PermissionSkillsManage), h.SkillInstallProjectTools)
	skills.POST("/add", permit(auth.PermissionSkillsManage), h.SkillAdd)
	skills.POST("/remove", permit(auth.PermissionSkillsManage), h.SkillRemove)
	// No "check" route on purpose: the skills CLI's `check` verb is an alias of
	// `update`, so a read-looking endpoint would silently upgrade every skill.
	skills.POST("/update", permit(auth.PermissionSkillsManage), h.SkillUpdate)
	skills.GET("/find", permit(auth.PermissionSkillsRead), h.SkillFind)

	// Graph workflow config routes (config management only; runtime execution
	// is owned by a separate module). These config routes stay auth-only; the
	// read-only run status/events for a *shared* graph job are exposed under
	// /api/v1/public/* further below (see the pub group).
	graph := api.Group("/graph")
	graph.POST("/workflow", permit(auth.PermissionWorkflowWrite), h.CreateGraphWorkflow)
	graph.GET("/workflow/list", permit(auth.PermissionWorkflowRead), h.ListGraphWorkflows)
	graph.POST("/workflow/validate", permit(auth.PermissionWorkflowRead), h.ValidateGraphWorkflow)
	graph.GET("/workflow/:workflowId", permit(auth.PermissionWorkflowRead), h.GetGraphWorkflow)
	graph.PUT("/workflow/:workflowId", permit(auth.PermissionWorkflowWrite), h.UpdateGraphWorkflow)
	graph.DELETE("/workflow/:workflowId", permit(auth.PermissionWorkflowWrite), h.DeleteGraphWorkflow)
	graph.POST("/run/start", permit(auth.PermissionWorkflowExecute), h.StartGraphRun)

	// Job routes
	jobGroup := api.Group("/job")
	jobGroup.POST("/create", permit(auth.PermissionJobExecute, auth.PermissionChatUse), h.JobCreate)
	jobGroup.GET("/list", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.JobList)
	jobGroup.GET("/group-chat", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.GroupChat)
	jobGroup.GET("/observations", permit(auth.PermissionJobRead), h.JobObservations)
	jobGroup.GET("/legacy", permit(auth.PermissionSystemManage), h.LegacyJobs)
	jobGroup.POST("/legacy/claim", permit(auth.PermissionSystemManage), h.ClaimLegacyJobs)
	jobResource := jobGroup.Group("/:jobId", h.RequireJobOwner)
	jobResource.GET("", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.JobGet)
	jobResource.DELETE("", permit(auth.PermissionJobManage), h.JobDelete)
	jobResource.PUT("/title", permit(auth.PermissionJobManage), h.JobUpdateTitle)
	jobResource.POST("/title/retry", permit(auth.PermissionJobManage), h.JobRetryTitle)
	jobResource.PUT("/pin", permit(auth.PermissionJobManage), h.JobUpdatePin)
	jobResource.PUT("/home-chat-confirmation", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.ConfirmHomeChatSession)
	jobResource.PUT("/sessions/:sessionId/favorite", permit(auth.PermissionJobRead), h.SetSessionFavorite)
	jobResource.POST("/message", permit(auth.PermissionJobExecute, auth.PermissionChatUse), h.JobMessage)
	jobResource.GET("/message/:messageId", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.JobGetMessageReceipt)
	jobResource.GET("/manus/:sessionId", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.ManusState)
	jobResource.POST("/manus/:sessionId", permit(auth.PermissionJobExecute, auth.PermissionChatUse), h.ManusConfirm)
	jobResource.GET("/message-queue", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.JobMessageQueue)
	jobResource.DELETE("/message-queue/:messageId", permit(auth.PermissionJobExecute, auth.PermissionChatUse), h.JobMessageQueueDelete)
	jobResource.POST("/message-queue/continue", permit(auth.PermissionJobExecute, auth.PermissionChatUse), h.JobMessageQueueContinue)
	jobResource.POST("/stop", permit(auth.PermissionJobExecute, auth.PermissionChatUse), h.JobStop)
	jobResource.GET("/events", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.JobEvents)
	jobResource.GET("/messages", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.JobMessages)
	jobResource.POST("/viewer-state", permit(auth.PermissionJobRead, auth.PermissionChatUse), h.JobViewerState)
	jobResource.GET("/graph-run", permit(auth.PermissionJobRead), h.GetJobGraphRunStatus)
	jobResource.GET("/graph-run/events", permit(auth.PermissionJobRead), h.JobGraphRunEvents)
	jobResource.GET("/graph-run/hooks", permit(auth.PermissionJobRead), h.JobGraphRunHooks)
	jobResource.POST("/graph-run/stop", permit(auth.PermissionJobExecute), h.StopJobGraphRun)
	jobResource.POST("/graph-run/step-stop", permit(auth.PermissionJobExecute), h.StepStopJobGraphRun)
	jobResource.POST("/graph-run/session-stop", permit(auth.PermissionJobExecute), h.SessionStopJobGraphRun)
	jobResource.POST("/graph-run/cancel-stop", permit(auth.PermissionJobExecute), h.CancelStopJobGraphRun)
	jobResource.POST("/graph-run/resume", permit(auth.PermissionJobExecute), h.ResumeJobGraphRun)
	jobResource.POST("/graph-run/continue", permit(auth.PermissionJobExecute), h.ContinueJobGraphRun)
	jobResource.PUT("/graph-run/version", permit(auth.PermissionJobExecute), h.UpdateJobGraphRunVersion)
	jobResource.DELETE("/graph-run", permit(auth.PermissionJobManage), h.DeleteJobGraphRun)

	agents := api.Group("/agent")
	agents.GET("/list", h.AgentList)
	agents.GET("/manus-projects", permit(auth.PermissionConfigWrite), h.ManusProjects)
	agents.GET("/default-workdir", permit(auth.PermissionConfigRead), h.AgentDefaultWorkdir)
	agents.GET("/resolve-workdir", h.AgentResolveWorkdir)
	agents.GET("/:id/avatar", h.AgentAvatar)
	agents.GET("/:id", permit(auth.PermissionConfigRead), h.AgentGet)
	agents.POST("/create", permit(auth.PermissionConfigWrite), h.AgentCreate)
	agents.PATCH("/:id", permit(auth.PermissionConfigWrite), h.AgentUpdate)
	agents.DELETE("/:id", permit(auth.PermissionConfigWrite), h.AgentDelete)
	agents.PUT("/:id/main", permit(auth.PermissionConfigWrite), h.AgentSetMain)
	agents.PUT("/:id/favorite", permit(auth.PermissionConfigWrite), h.AgentFavorite)
	agents.PUT("/order", permit(auth.PermissionConfigWrite), h.AgentReorder)

	// Usage stats routes
	statsGroup := api.Group("/stats")
	statsGroup.GET("/usage", permit(auth.PermissionStatsRead), h.StatsUsage)
	statsGroup.GET("/system", permit(auth.PermissionStatsRead), h.StatsSystem)

	// System operation routes.
	systemGroup := api.Group("/system")
	systemGroup.POST("/restart-web", permit(auth.PermissionSystemManage), h.SystemRestartWeb)
	aiProviderProxy := systemGroup.Group("/ai-provider-proxy", permit(auth.PermissionSystemManage))
	aiProviderProxy.GET("", h.AIProviderProxyStatus)
	aiProviderProxy.GET("/routing", h.AIProviderProxyRouting)
	aiProviderProxy.PUT("/routing", h.AIProviderProxyRouting)
	aiProviderProxy.POST("/operations", h.StartAIProviderProxyOperation)
	aiProviderProxy.DELETE("/subscriptions/:subscriptionId", h.DeleteAIProviderProxySubscription)
	apns := systemGroup.Group("/apns", permit(auth.PermissionSystemManage))
	apns.GET("", h.APNSSettings)
	apns.POST("/keys", h.APNSUploadKey)
	apns.POST("/keys/:keyId/enable", h.APNSEnableKey)
	apns.POST("/keys/:keyId/disable", h.APNSDisableKey)
	apns.POST("/keys/:keyId/test", h.APNSTestKey)
	apns.DELETE("/keys/:keyId", h.APNSDeleteKey)
	systemGroup.GET("/storage", permit(auth.PermissionSystemManage), h.StorageOverview)
	systemGroup.POST("/storage/refresh", permit(auth.PermissionSystemManage), h.StorageRefresh)
	systemGroup.POST("/storage/cleanup", permit(auth.PermissionSystemManage), h.StorageCleanup)
	systemGroup.POST("/storage/history-cleanup/preview", permit(auth.PermissionSystemManage), h.StorageHistoryPreview)
	systemGroup.POST("/storage/history-cleanup", permit(auth.PermissionSystemManage), h.StorageHistoryCleanup)

	// Schedule routes
	schGroup := api.Group("/schedule")
	schGroup.POST("/create", permit(auth.PermissionScheduleWrite), h.ScheduleCreate)
	schGroup.POST("/preview", permit(auth.PermissionScheduleWrite), h.SchedulePreview)
	schGroup.GET("/plan-preview", permit(auth.PermissionScheduleWrite), h.SchedulePlanPreview)
	schGroup.GET("/executions", permit(auth.PermissionScheduleRead), h.ScheduleExecutions)
	schGroup.GET("/sessions", permit(auth.PermissionScheduleRead), permit(auth.PermissionJobRead), h.ScheduleSessions)
	schGroup.POST("/:scheduleId/preview", permit(auth.PermissionScheduleWrite), h.SchedulePreview)
	schGroup.GET("/list", permit(auth.PermissionScheduleRead), h.ScheduleList)
	schGroup.GET("/:scheduleId", permit(auth.PermissionScheduleRead), h.ScheduleGet)
	schGroup.PUT("/:scheduleId", permit(auth.PermissionScheduleWrite), h.ScheduleUpdate)
	schGroup.DELETE("/:scheduleId", permit(auth.PermissionScheduleWrite), h.ScheduleDelete)
	schGroup.POST("/:scheduleId/run", permit(auth.PermissionScheduleExecute), h.ScheduleRun)

	// Share/Unshare routes (auth required)
	jobResource.POST("/share", permit(auth.PermissionJobShare), h.JobShare)
	jobResource.POST("/unshare", permit(auth.PermissionJobShare), h.JobUnshare)

	// File share routes (auth required)
	fileShare := api.Group("/file-share")
	fileShare.POST("/create", permit(auth.PermissionFileShare), h.FileShareCreate)
	fileShare.POST("/delete", permit(auth.PermissionFileShare), h.FileShareDelete)
	fileShare.GET("/get", permit(auth.PermissionFileShare), h.FileShareGet)
	fileShare.GET("/resolve", permit(auth.PermissionFileRead), h.FileShareResolve)

	// Public read-only routes (no auth, validated by shareToken)
	pub := s.Group("/api/v1/public", shareTokenMiddleware(h.GetJobService()))
	pub.GET("/job/:jobId", h.JobGet)
	pub.GET("/job/:jobId/ai-providers/:aiProviderId/icon", h.PublicJobAIProviderIcon)
	pub.GET("/job/:jobId/events", h.JobEvents)
	pub.GET("/job/:jobId/messages", h.JobMessages)
	pub.GET("/sessions/:sessionId/messages", h.PublicGetSessionMessages)
	pub.GET("/serve-file", h.PublicServeFile)
	// Graph jobs store their per-node sessions under GraphSessionIDs, not
	// SessionIDs. The shared chat view derives the session sidebar from the
	// run's instances, so a shared graph job needs these two read-only run
	// endpoints to surface any sessions at all. Only the GET status + GET
	// events stream are exposed; every action/version route stays auth-only.
	pub.GET("/job/:jobId/graph-run", h.GetJobGraphRunStatus)
	pub.GET("/job/:jobId/graph-run/events", h.JobGraphRunEvents)
	pub.GET("/job/:jobId/graph-run/hooks", h.JobGraphRunHooks)
	// Public file preview routes (no auth, validated by fileShareToken)
	filePub := s.Group("/api/v1/public/file-preview")
	filePub.GET("/read-file", h.PublicReadFile)
	filePub.GET("/serve-file", h.PublicServeSharedFile)

	// No-matching-route fallback: serve the front-end static build for non-API
	// paths (with SPA index fallback) and a JSON 404 for unknown /api paths.
	// Registered last so it only catches what the concrete routes above miss.
	registerStaticFallback(s)
}

func healthHandler(h *handler.Handler) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		// The endpoint stays unauthenticated so clients can select the init, login,
		// recovery, or ready flow without probing any business service.
		state, stateError := h.AuthStatus()
		c.JSON(http.StatusOK, map[string]any{
			"status":          "ok",
			"time":            time.Now().Format(time.RFC3339),
			"buildTime":       buildTime,
			"buildCommitTime": buildCommitTime,
			"instanceId":      serverInstanceID,
			"authState":       state,
			"authError":       stateError,
		})
	}
}

// The remote directory has its own path, so an older server cannot interpret a
// remote mutation as a request to run it on the embedded host.
func registerAIProviderSettingsRoutes(aiProvider *route.RouterGroup, h *handler.Handler, permit func(auth.Permission, ...auth.Permission) app.HandlerFunc) {
	codexAccounts := aiProvider.Group("/codex/accounts", permit(auth.PermissionAIProviderManage))
	codexAccounts.GET("", h.CodexAccountList)
	codexAccounts.GET("/current/usage", h.CodexAccountUsage)
	codexAccounts.GET("/:accountId/usage", h.CodexAccountUsage)
	codexAccounts.POST("/current/reset", h.CodexAccountReset)
	codexAccounts.POST("/login", h.CodexAccountLogin)
	codexAccounts.GET("/login/:loginId", h.CodexAccountLoginState)
	codexAccounts.POST("/login/:loginId/cancel", h.CodexAccountLoginCancel)
	codexAccounts.POST("/actions/:action", h.CodexAccountMutate)
	codexAccounts.POST("/:accountId/:action", h.CodexAccountMutate)
	codexAccounts.PUT("/:accountId", h.CodexAccountMutate)
	codexAccounts.DELETE("/:accountId", h.CodexAccountMutate)
	aiProvider.GET("/catalog", permit(auth.PermissionAIProviderRead), h.AIProviderCatalog)
	aiProvider.GET("/catalog/deleted", permit(auth.PermissionAIProviderRead), h.DeletedAIProviderCatalog)
	aiProvider.GET("/catalog/:aiProviderId", permit(auth.PermissionAIProviderRead), h.AIProviderCatalogDetail)
	aiProvider.GET("/versions", permit(auth.PermissionAIProviderRead), h.AIProviderVersionCheck)
	aiProvider.POST("/:aiProviderId/upgrade", permit(auth.PermissionAIProviderManage), h.AIProviderUpgrade)
	aiProvider.POST("/install", permit(auth.PermissionAIProviderManage), h.AIProviderInstall)
	aiProvider.GET("/:aiProviderId/uninstall/preview", permit(auth.PermissionAIProviderManage), h.AIProviderUninstallPreview)
	aiProvider.POST("/:aiProviderId/uninstall", permit(auth.PermissionAIProviderManage), h.AIProviderUninstall)
	aiProvider.POST("/:aiProviderId/revalidate", permit(auth.PermissionAIProviderManage), h.RevalidateAIProvider)
	aiProvider.GET("/account-names", permit(auth.PermissionAIProviderManage), h.AIProviderAccountNames)
	aiProvider.GET("/:aiProviderId/account", permit(auth.PermissionAIProviderManage), h.AIProviderAccountInfo)
	aiProvider.POST("/:aiProviderId/account", permit(auth.PermissionAIProviderManage), h.AIProviderAccountMutate)
	aiProvider.POST("/:aiProviderId/account/import", permit(auth.PermissionAIProviderManage), h.ImportAIProviderLogin)
	aiProvider.POST("/:aiProviderId/account/sync", permit(auth.PermissionAIProviderManage), permit(auth.PermissionSystemManage), h.SyncAIProviderLogin)
	aiProvider.GET("/:aiProviderId/account/usage", permit(auth.PermissionAIProviderManage), h.AIProviderAccountUsage)
	aiProvider.GET("/:aiProviderId/account/models", permit(auth.PermissionAIProviderManage), h.AIProviderAccountModels)
	aiProvider.GET("/:aiProviderId/authentication", permit(auth.PermissionAIProviderManage), h.AIProviderAuthenticationInfo)
	aiProvider.POST("/:aiProviderId/authentication", permit(auth.PermissionAIProviderManage), h.StartAIProviderAuthentication)
	aiProvider.GET("/:aiProviderId/authentication/:attemptId", permit(auth.PermissionAIProviderManage), h.AIProviderAuthenticationAttempt)
	aiProvider.POST("/:aiProviderId/authentication/:attemptId/cancel", permit(auth.PermissionAIProviderManage), h.CancelAIProviderAuthentication)
}
