package model

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// ACPEnvVarEntry is one persisted environment-variable setting for an ACP
// AI Provider. It lives in the shared model layer because both the HTTP API and the
// settings service exchange this value; repository only owns its persistence.
type ACPEnvVarEntry struct {
	Key     string `json:"key"`
	Value   string `json:"value"`
	Enabled bool   `json:"enabled"`
}

func NormalizeACPEnvEntries(entries []ACPEnvVarEntry) []ACPEnvVarEntry {
	var result []ACPEnvVarEntry
	seen := make(map[string]bool, len(entries))
	for _, entry := range entries {
		entry.Key = strings.TrimSpace(entry.Key)
		if entry.Key != "" && !seen[entry.Key] {
			result = append(result, entry)
			seen[entry.Key] = true
		}
	}
	return result
}

func EnabledACPEnvVars(entries []ACPEnvVarEntry) map[string]string {
	result := make(map[string]string)
	for _, entry := range entries {
		if entry.Enabled && entry.Key != "" {
			result[entry.Key] = entry.Value
		}
	}
	return result
}

type AIProviderEnvSaveRequest struct {
	Entries []ACPEnvVarEntry `json:"entries"`
}

type AIProviderEnvPatchRequest struct {
	Key     string  `json:"key"`
	Value   *string `json:"value,omitempty"`
	Enabled *bool   `json:"enabled,omitempty"`
	Remove  bool    `json:"remove,omitempty"`
}

// Apply edits one variable in a normalized list without changing the input slice.
func (p AIProviderEnvPatchRequest) Apply(entries []ACPEnvVarEntry) ([]ACPEnvVarEntry, error) {
	key := strings.TrimSpace(p.Key)
	if key == "" || strings.ContainsAny(key, "=\x00") {
		return nil, fmt.Errorf("key must be a valid environment variable name")
	}
	index := slices.IndexFunc(entries, func(entry ACPEnvVarEntry) bool { return entry.Key == key })
	if p.Remove {
		if p.Value != nil || p.Enabled != nil {
			return nil, fmt.Errorf("remove cannot be combined with value or enabled")
		}
		if index < 0 {
			return entries, nil
		}
		return slices.Delete(slices.Clone(entries), index, index+1), nil
	}
	if p.Value == nil && p.Enabled == nil {
		return nil, fmt.Errorf("provide value, enabled, or remove")
	}
	if p.Value != nil && strings.ContainsRune(*p.Value, 0) {
		return nil, fmt.Errorf("environment variable %q contains a null byte", key)
	}
	if index < 0 && p.Value == nil {
		return nil, fmt.Errorf("value is required to create environment variable %q", key)
	}
	next := slices.Clone(entries)
	if index < 0 {
		index = len(next)
		next = append(next, ACPEnvVarEntry{Key: key, Enabled: true})
	}
	if p.Value != nil {
		next[index].Value = *p.Value
	}
	if p.Enabled != nil {
		next[index].Enabled = *p.Enabled
	}
	return next, nil
}

type AIProviderEnvSaveResponse struct {
	Code    int   `json:"code"`
	Version int64 `json:"version"`
	Changed bool  `json:"changed"`
}

type AIProviderEnvironmentSettingsResponse struct {
	Code     int `json:"code"`
	Settings struct {
		ACPEnvVars map[string][]ACPEnvVarEntry `json:"acp_env_vars"`
	} `json:"settings"`
}

// Settings is the shared settings contract used by the API and config service.
// The repository persists this model but does not own its schema.
type Settings struct {
	Username  string `json:"username"`
	AvatarURL string `json:"avatar_url"`

	FileLinkOrigin      string `json:"file_link_origin,omitempty"`
	DebugHandoffPrompts bool   `json:"debug_handoff_prompts,omitempty"`

	// Language is the interface language preference ("zh" or "en"). It is
	// persisted so every client that reaches this instance shares one choice
	// instead of each browser origin keeping its own.
	Language string `json:"language,omitempty"`

	AgentRoles                AgentRoles                  `json:"agent_roles,omitempty"`
	TitleGenerationAIProvider *AIProviderRoleConfig       `json:"title_generation_ai_provider,omitempty"`
	GroupReplyAIProvider      *AIProviderRoleConfig       `json:"group_reply_ai_provider,omitempty"`
	IMSessionAIProvider       *IMSessionAIProviderConfig  `json:"im_session_ai_provider,omitempty"`
	ACPEnvVars                map[string][]ACPEnvVarEntry `json:"acp_env_vars,omitempty"`
	ACPEnvVersions            map[string]int64            `json:"acp_env_versions,omitempty"`
	ACPProxyBindings          map[string]bool             `json:"acp_proxy_bindings,omitempty"`
	LarkAppID                 string                      `json:"lark_app_id,omitempty"`
	LarkAppSecret             string                      `json:"lark_app_secret,omitempty"`
	LarkIMAdminSenderID       string                      `json:"lark_im_admin_sender_id,omitempty"`
	LarkIMSophiaSenderID      string                      `json:"lark_im_sophia_sender_id,omitempty"`
	IMAgentID                 string                      `json:"im_agent_id,omitempty"`
	WeChatAdminIDs            []string                    `json:"wechat_admin_ids,omitempty"`
	EndHookScript             string                      `json:"end_hook_script,omitempty"`
	EndHookSkipWhenWatched    *bool                       `json:"end_hook_skip_when_watched,omitempty"`
}

// GeneralSettingsUpdate changes only the provided fields.
type GeneralSettingsUpdate struct {
	AvatarURL              *string `json:"avatar_url,omitempty"`
	EndHookScript          *string `json:"end_hook_script,omitempty"`
	EndHookSkipWhenWatched *bool   `json:"end_hook_skip_when_watched,omitempty"`
	FileLinkOrigin         *string `json:"file_link_origin,omitempty"`
	DebugHandoffPrompts    *bool   `json:"debug_handoff_prompts,omitempty"`
}

// EndHookSkipsWatchedJob reports whether an interactive end hook should stay
// quiet while the Job has a visible live viewer. Missing config keeps the
// historical default of suppressing the hook.
func (s *Settings) EndHookSkipsWatchedJob() bool {
	if s == nil || s.EndHookSkipWhenWatched == nil {
		return true
	}
	return *s.EndHookSkipWhenWatched
}

// UnmarshalJSON adopts the legacy graph_end_hook_script key when the current
// end_hook_script is absent.
func (s *Settings) UnmarshalJSON(data []byte) error {
	type alias Settings
	var raw struct {
		alias
		LegacyGraphEndHookScript string `json:"graph_end_hook_script,omitempty"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*s = Settings(raw.alias)
	if s.EndHookScript == "" {
		s.EndHookScript = raw.LegacyGraphEndHookScript
	}
	return nil
}
