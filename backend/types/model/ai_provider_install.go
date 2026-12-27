package model

// AIProviderInstallRequest installs a built-in AI Provider by its catalog AIProviderID. The
// backend only ever runs the preset catalog flow for that AIProviderID — clients
// cannot supply commands.
type AIProviderInstallRequest struct {
	AIProviderID string `json:"ai_provider_id"`
	Component    string `json:"component,omitempty"`
}

type AIProviderUninstallRequest struct {
	Component string `json:"component,omitempty"`
	Force     bool   `json:"force,omitempty"`
}

type AIProviderUninstallPreview struct {
	Code           int      `json:"code"`
	Commands       []string `json:"commands"`
	ManualReason   string   `json:"manual_reason,omitempty"`
	BlockingJobIDs []string `json:"blocking_job_ids"`
}

// AIProviderInstallStepResult is the complete outcome of one executed install
// step. Stdout/Stderr are returned verbatim.
type AIProviderInstallStepResult struct {
	Display    string `json:"display"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	ExitCode   int    `json:"exit_code"`
	TimedOut   bool   `json:"timed_out"`
	Error      string `json:"error,omitempty"`
	DurationMs int64  `json:"duration_ms"`
}

// AIProviderValidationResult is the outcome of the full ACP validation run after a
// successful install recheck.
type AIProviderValidationResult struct {
	OK                     bool   `json:"ok"`
	Error                  string `json:"error,omitempty"`
	AuthenticationRequired bool   `json:"authentication_required,omitempty"`
}

// AIProviderInstallResult carries the full install attempt: every executed step's
// output, the post-install recheck, and the ACP validation result.
type AIProviderInstallResult struct {
	Component    string                        `json:"component,omitempty"`
	AIProviderID string                        `json:"ai_provider_id"`
	Steps        []AIProviderInstallStepResult `json:"steps"`
	// Installed is the unified install recheck after the steps ran. A zero
	// exit status with the binaries still missing from the backend PATH
	// leaves this false.
	Installed    bool                        `json:"installed"`
	InstallError string                      `json:"install_error,omitempty"`
	Validation   *AIProviderValidationResult `json:"validation,omitempty"`
}

type AIProviderInstallResponse struct {
	Code   int                      `json:"code"`
	Result *AIProviderInstallResult `json:"result"`
}
