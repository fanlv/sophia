package model

const MaxAIProviderLoginSyncSize = 256 << 10

// AIProviderAccountEntry describes the account capabilities available on this host.
type AIProviderAccountEntry struct {
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	HasRuntime      bool     `json:"has_runtime"`
	Profiles        string   `json:"profiles,omitempty"` // "codex" | "isolated" | "shared"
	LoginSync       bool     `json:"login_sync,omitempty"`
	LoginImportFile string   `json:"login_import_file,omitempty"`
	Usage           bool     `json:"usage,omitempty"`
	CredentialKind  string   `json:"credential_kind,omitempty"` // "api_key" | "cookie"
	Regions         []string `json:"regions,omitempty"`
	Website         string   `json:"website,omitempty"`
}

type AIProviderSavedAccount struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type AIProviderAccountIdentity struct {
	Username string `json:"username,omitempty"`
	Email    string `json:"email,omitempty"`
	Plan     string `json:"plan,omitempty"`
	Method   string `json:"method,omitempty"`
	Status   string `json:"status,omitempty"`
}

type AIProviderAccountResponse struct {
	AutoSwitch           bool                      `json:"auto_switch,omitempty"`
	SharedStorage        bool                      `json:"shared_storage,omitempty"`
	SystemAccountSaved   bool                      `json:"system_account_saved,omitempty"`
	Code                 int                       `json:"code"`
	Revision             int64                     `json:"revision"`
	Accounts             []AIProviderSavedAccount  `json:"accounts"`
	ActiveID             string                    `json:"active_id,omitempty"`
	Current              AIProviderAccountIdentity `json:"current"`
	CurrentError         string                    `json:"current_error,omitempty"`
	SignInCommand        string                    `json:"sign_in_command,omitempty"`
	ProfileSignInCommand string                    `json:"profile_sign_in_command,omitempty"`
	Configured           bool                      `json:"configured"`
	Region               string                    `json:"region,omitempty"`
	WorkspaceID          string                    `json:"workspace_id,omitempty"`
}

type AIProviderAccountMutation struct {
	Enabled     bool   `json:"enabled,omitempty"`
	Action      string `json:"action"`
	Revision    int64  `json:"revision"`
	AccountID   string `json:"account_id,omitempty"`
	Name        string `json:"name,omitempty"`
	Region      string `json:"region,omitempty"`
	Secret      string `json:"secret,omitempty"`
	WorkspaceID string `json:"workspace_id,omitempty"`
}

type AIProviderAccountUsageWindow struct {
	Label string `json:"label,omitempty"`
	UsageWindow
}

type AIProviderAccountBalance struct {
	Currency string `json:"currency"`
	Total    string `json:"total_balance"`
	Granted  string `json:"granted_balance,omitempty"`
	ToppedUp string `json:"topped_up_balance,omitempty"`
}

type AIProviderAccountUsageResponse struct {
	Code        int                            `json:"code"`
	Identity    AIProviderAccountIdentity      `json:"identity"`
	Windows     []AIProviderAccountUsageWindow `json:"windows"`
	Balances    []AIProviderAccountBalance     `json:"balances,omitempty"`
	SpendLimit  *CodexSpendLimit               `json:"spend_limit,omitempty"`
	ClaudeExtra *ClaudeExtraUsage              `json:"claude_extra,omitempty"`
	CheckedAt   int64                          `json:"checked_at"`
}

func (r *AIProviderAccountUsageResponse) AddWindow(label string, window *UsageWindow) {
	if window != nil {
		r.Windows = append(r.Windows, AIProviderAccountUsageWindow{Label: label, UsageWindow: *window})
	}
}
