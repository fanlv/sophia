package main

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/fanlv/sophia/backend/types/model"
)

const (
	configSettingsPath      = "/config/settings"
	settingsReadPath        = configSettingsPath + "/get"
	generalSettingsPath     = configSettingsPath + "/general"
	localProviderConfig     = configSettingsPath + "/ai-provider"
	executionEnvironmentURL = "/execution-environments"
	remoteProviderConfig    = executionEnvironmentURL + "/{env}/ai-provider"
)

var providerEnvSettingsRoute = settingsRoute{
	path:   localProviderConfig + "/{provider}/env",
	remote: remoteProviderConfig + "/{provider}/env",
}

var settingsSections = []settingsSection{
	{
		name: "profile", description: "Current account's profile and display name",
		read: settingsRoute{path: "/auth/me"},
		update: settingsUpdate{
			method: http.MethodPut, input: newSettingsInput[model.UpdateProfileRequest], fields: "displayName",
		},
	},
	{
		name: "general", description: "Instance avatar, file link origin, and handoff prompt debugging",
		read: settingsRoute{path: settingsReadPath},
		update: settingsUpdate{
			method: http.MethodPatch, route: settingsRoute{path: generalSettingsPath}, input: newSettingsInput[generalSettingsUpdate],
			fields: "avatar_url, file_link_origin, or debug_handoff_prompts",
		},
	},
	{
		name: "language", description: "Instance's Web interface language",
		read: settingsRoute{path: settingsReadPath},
		update: settingsUpdate{
			method: http.MethodPut, route: settingsRoute{path: configSettingsPath + "/language"},
			input: newSettingsInput[languageSettingsUpdate], fields: `language ("zh" or "en")`,
		},
	},
	{
		name: "shell-notifications", description: "Job and workflow completion hook and live-viewer behavior",
		read: settingsRoute{path: settingsReadPath},
		update: settingsUpdate{
			method: http.MethodPatch, route: settingsRoute{path: generalSettingsPath}, input: newSettingsInput[shellSettingsUpdate],
			fields: "end_hook_script or end_hook_skip_when_watched",
		},
	},
	{
		name: "agent", description: "Agent defaults, instructions, and execution environment binding",
		scope: settingsAgent, read: settingsRoute{path: "/agent{idPath}"},
		update: settingsUpdate{
			method: http.MethodPatch, input: newSettingsInput[model.AgentSettingsRequest],
			fields: "expectedVersion plus Agent fields such as title, environmentId, workdir, defaultAIProvider, or defaultModel",
		},
	},
	{
		name: "agent-roles", description: "Agents assigned to title generation, group replies, and IM sessions",
		read: settingsRoute{path: configSettingsPath + "/agent-roles"},
		update: settingsUpdate{
			method: http.MethodPut, input: newSettingsInput[agentRoleSettingsUpdate],
			fields: "agentIds with titleGeneration, groupReply, or imSession",
		},
	},
	{
		name: "message-presets", description: "Global message presets and their revision",
		read: settingsRoute{path: "/config/message-presets/global"},
		update: settingsUpdate{
			method: http.MethodPut, input: newSettingsInput[model.SaveMessagePresetsRequest],
			fields: "revision and the complete messages array from config.messages",
		},
	},
	{
		name: "prompt", description: "Group chat prompt and shared SOUL, USER, and MEMORY documents",
		scope: settingsPrompt, read: settingsRoute{path: "/prompt/get"},
		update: settingsUpdate{
			method: http.MethodPost, route: settingsRoute{path: "/prompt/save"},
			input: newSettingsInput[promptSettingsUpdate], fields: "prompt with the complete text",
		},
	},
	{
		name: "environment", description: "Execution environment details, display settings, roots, and grants",
		scope: settingsEnvironment, read: settingsRoute{path: executionEnvironmentURL + "{idPath}"},
		update: settingsUpdate{
			method: http.MethodPatch, input: newSettingsInput[environmentSettingsUpdate],
			fields: "name, icon, disabled, roots, or grants (the local environment accepts icon only)",
		},
	},
	{
		name: "provider-catalog", description: "AI Provider IDs and availability in an execution environment",
		scope: settingsProviderCatalog, read: settingsRoute{path: "/ai-provider/catalog", remote: remoteProviderConfig + "/catalog"},
	},
	{
		name: "provider-env", description: "AI Provider environment variables (reads show names and enabled states)",
		scope: settingsProvider, read: settingsRoute{path: settingsReadPath, remote: remoteProviderConfig + "/env"},
		update: settingsUpdate{
			method: http.MethodPut, input: newSettingsInput[model.AIProviderEnvSaveRequest],
			route:  providerEnvSettingsRoute,
			fields: "the complete entries array of key, value, and enabled objects ([] clears the list)",
		},
		patch: settingsUpdate{
			method: http.MethodPatch, route: providerEnvSettingsRoute, input: newSettingsInput[model.AIProviderEnvPatchRequest],
			fields: "key with value, enabled, or remove=true",
		},
	},
	{
		name: "provider-proxy", description: "Set all outbound proxy routes for an AI Provider",
		scope: settingsProvider, read: settingsRoute{path: localProviderConfig + "/{provider}/proxy", remote: remoteProviderConfig + "/{provider}/proxy"},
		update: settingsUpdate{
			method: http.MethodPut, input: newSettingsInput[model.AIProviderProxyBindingRequest], fields: "bound (true or false)",
		},
	},
	{
		name: "project-conventions", description: "Directories pinned in Project Conventions",
		read: settingsRoute{path: "/project-conventions/directories"},
	},
	{
		name: "apns", description: "APNs configuration status, key metadata, and registered devices",
		read: settingsRoute{path: "/system/apns"},
	},
	{
		name: "storage", description: "Server storage locations and usage overview",
		read: settingsRoute{path: "/system/storage"},
	},
	{
		name: "log-level", description: "Runtime logging threshold",
		read: settingsRoute{path: "/logs/list?limit=1"},
		update: settingsUpdate{
			method: http.MethodPost, route: settingsRoute{path: "/logs/level"},
			input: newSettingsInput[logLevelSettingsUpdate], fields: `level ("debug", "info", "warn", or "error")`,
		},
	},
}

type generalSettingsUpdate struct {
	AvatarURL           *string `json:"avatar_url,omitempty"`
	FileLinkOrigin      *string `json:"file_link_origin,omitempty"`
	DebugHandoffPrompts *bool   `json:"debug_handoff_prompts,omitempty"`
}

type shellSettingsUpdate struct {
	EndHookScript          *string `json:"end_hook_script,omitempty"`
	EndHookSkipWhenWatched *bool   `json:"end_hook_skip_when_watched,omitempty"`
}

type languageSettingsUpdate struct {
	Language string `json:"language"`
}

type agentRoleSettingsUpdate struct {
	AgentIDs model.AgentRoles `json:"agentIds"`
}

type promptSettingsUpdate struct {
	Prompt string `json:"prompt"`
}

type environmentSettingsUpdate struct {
	Name     *string              `json:"name,omitempty"`
	Icon     *string              `json:"icon,omitempty"`
	Disabled *bool                `json:"disabled,omitempty"`
	Roots    *[]string            `json:"roots,omitempty"`
	Grants   *map[string][]string `json:"grants,omitempty"`
}

type logLevelSettingsUpdate struct {
	Level string `json:"level"`
}

func printSettingsRead(section string, target settingsTarget, raw []byte) error {
	switch section {
	case "general", "language", "shell-notifications", "provider-env":
		return printInstanceSettings(section, target, raw)
	case "profile":
		// The auth response includes a CSRF token alongside the account profile.
		var response struct {
			User *model.UserView `json:"user"`
		}
		if err := json.Unmarshal(raw, &response); err != nil {
			return fmt.Errorf("decode account profile: %w", err)
		}
		if response.User == nil {
			return fmt.Errorf("account profile response is missing user")
		}
		return printJSON(response)
	case "log-level":
		var level logLevelSettingsUpdate
		if err := json.Unmarshal(raw, &level); err != nil {
			return fmt.Errorf("decode log level: %w", err)
		}
		if level.Level == "" {
			return fmt.Errorf("log level response is missing level")
		}
		return printJSON(level)
	default:
		return printRawJSON(raw)
	}
}

func printInstanceSettings(section string, target settingsTarget, raw []byte) error {
	// The instance settings response also contains credentials. Decode the
	// fields used by these commands and keep the response body out of parse errors.
	type variable struct {
		Key     string `json:"key"`
		Enabled bool   `json:"enabled"`
	}
	var response struct {
		Settings *struct {
			AvatarURL              string                `json:"avatar_url"`
			FileLinkOrigin         string                `json:"file_link_origin"`
			DebugHandoffPrompts    bool                  `json:"debug_handoff_prompts"`
			Language               string                `json:"language"`
			EndHookScript          string                `json:"end_hook_script"`
			EndHookSkipWhenWatched *bool                 `json:"end_hook_skip_when_watched"`
			ACPEnvVars             map[string][]variable `json:"acp_env_vars"`
		} `json:"settings"`
	}
	if err := json.Unmarshal(raw, &response); err != nil {
		return fmt.Errorf("decode %s settings: %w", section, err)
	}
	s := response.Settings
	if s == nil {
		return fmt.Errorf("%s response is missing settings", section)
	}
	switch section {
	case "general":
		return printJSON(map[string]any{
			"avatar_url":            s.AvatarURL,
			"file_link_origin":      s.FileLinkOrigin,
			"debug_handoff_prompts": s.DebugHandoffPrompts,
		})
	case "language":
		return printJSON(languageSettingsUpdate{Language: s.Language})
	case "shell-notifications":
		return printJSON(map[string]any{
			"end_hook_script":            s.EndHookScript,
			"end_hook_skip_when_watched": s.EndHookSkipWhenWatched == nil || *s.EndHookSkipWhenWatched,
		})
	case "provider-env":
		entries := s.ACPEnvVars[target.provider]
		if entries == nil {
			entries = []variable{}
		}
		return printJSON(map[string]any{"provider": target.provider, "environment": target.env, "entries": entries})
	default:
		return fmt.Errorf("unknown instance settings section %q", section)
	}
}
