package model

type AgentRole string

const (
	AgentRoleTitleGeneration AgentRole = "titleGeneration"
	AgentRoleGroupReply      AgentRole = "groupReply"
	AgentRoleIMSession       AgentRole = "imSession"
)

// AgentRoles stores Agent IDs. In an update, an omitted role is kept and an
// empty ID clears the role.
type AgentRoles map[AgentRole]string

type AgentRoleSettingsResponse struct {
	Code        int         `json:"code"`
	AgentIDs    AgentRoles  `json:"agentIds"`
	LegacyRoles []AgentRole `json:"legacyRoles,omitempty"`
}

// AIProviderRoleConfig carries the resolved one-shot CLI options. Older
// installations also store these options directly on the role.
type AIProviderRoleConfig struct {
	AIProviderID    string `json:"ai_provider_id"`
	ModelID         string `json:"model_id,omitempty"`
	ACPThoughtLevel string `json:"acp_thought_level,omitempty"`
}

// IMSessionAIProviderConfig retains the options saved before IM roles used Agents.
type IMSessionAIProviderConfig struct {
	AIProviderID    string `json:"ai_provider_id"`
	ModelID         string `json:"model_id,omitempty"`
	ACPMode         string `json:"acp_mode,omitempty"`
	ACPThoughtLevel string `json:"acp_thought_level,omitempty"`
}
