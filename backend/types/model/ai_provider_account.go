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
	SessionJWTConfigured bool                      `json:"session_jwt_configured,omitempty"`
	SessionJWTExpiresAt  int64                     `json:"session_jwt_expires_at,omitempty"`
	ManusModels          []ManusModelCandidate     `json:"manus_models,omitempty"`
	ManusModelsCheckedAt int64                     `json:"manus_models_checked_at,omitempty"`
}

type AIProviderAccountMutation struct {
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

type ManusCreditChange struct {
	TaskID    string `json:"task_id,omitempty"`
	Title     string `json:"title,omitempty"`
	Type      string `json:"type"`
	Credits   int64  `json:"credits"`
	CreatedAt int64  `json:"created_at"`
}

type ManusInternalCost struct {
	Month        string   `json:"month"`
	DayCostUSD   *float64 `json:"day_cost_usd,omitempty"`
	WeekCostUSD  *float64 `json:"week_cost_usd,omitempty"`
	MonthCostUSD *float64 `json:"month_cost_usd,omitempty"`
}

type ManusAccountUsage struct {
	UserID       string              `json:"user_id,omitempty"`
	Changes      []ManusCreditChange `json:"changes,omitempty"`
	InternalCost *ManusInternalCost  `json:"internal_cost,omitempty"`
	Warning      string              `json:"warning,omitempty"`
}

type AIProviderAccountUsageResponse struct {
	Manus       *ManusAccountUsage             `json:"manus,omitempty"`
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

type ManusModelCandidate struct {
	ID                  string   `json:"id"`
	DisplayName         string   `json:"display_name"`
	SpeedModes          []string `json:"speed_modes,omitempty"`
	SubModelSelectable  bool     `json:"sub_model_selectable"`
	CodingScore         *float64 `json:"coding_score,omitempty"`
	CodingTier          string   `json:"coding_tier,omitempty"`
	InputPrice          *float64 `json:"input_price,omitempty"`
	OutputPrice         *float64 `json:"output_price,omitempty"`
	FastMultiplier      *float64 `json:"fast_multiplier,omitempty"`
	UltrafastMultiplier *float64 `json:"ultrafast_multiplier,omitempty"`
	ContextTokens       *int64   `json:"context_tokens,omitempty"`
	Source              string   `json:"source,omitempty"`
}

type AIProviderAccountModelsResponse struct {
	Code      int                   `json:"code"`
	Models    []ManusModelCandidate `json:"models"`
	CheckedAt int64                 `json:"checked_at"`
}
