package model

import (
	"fmt"
	"strconv"
	"strings"
)

const (
	ManusSandboxMode = "sandbox"
	ManusSandboxName = "Manus Sandbox"

	ManusModelGroupProfile = "manus_profile"
	ManusModelGroupCustom  = "manus_custom"
	// ManusCustomACPProfile is the underlying ACP model profile selected on
	// manus-acp whenever the user picks a custom Manus model ID so Max
	// reasoning-effort (thought_level) options remain available alongside
	// main_model_id.
	ManusCustomACPProfile = "max"
	maxManusModelIDLen    = 128
)

// IsManusBuiltinProfile reports whether id is one of the built-in Manus
// agent profiles advertised directly by manus-acp.
func IsManusBuiltinProfile(id string) bool {
	switch strings.TrimSpace(id) {
	case "standard", "lite", "max", "flex":
		return true
	default:
		return false
	}
}

// IsManusCustomModel reports whether id is a non-empty Manus model ID outside
// the built-in ACP profiles.
func IsManusCustomModel(id string) bool {
	id = strings.TrimSpace(id)
	return id != "" && !IsManusBuiltinProfile(id)
}

// ValidateManusModelID checks the shared Manus OpenAPI / manus-acp constraints
// for a model ID before it is persisted or sent over ACP.
func ValidateManusModelID(id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil
	}
	if len(id) > maxManusModelIDLen {
		return fmt.Errorf("Manus model ID must be at most %d characters", maxManusModelIDLen)
	}
	if strings.ContainsAny(id, "\r\n\x00") {
		return fmt.Errorf("Manus model ID contains invalid control characters")
	}
	return nil
}

// ManusACPModelID maps a Sophia-selected Manus model ID to the ACP profile ID
// understood by manus-acp's session/set_model and config_option APIs.
func ManusACPModelID(id string) string {
	id = strings.TrimSpace(id)
	if IsManusCustomModel(id) {
		return ManusCustomACPProfile
	}
	return id
}

// IsManusRuntimeKey reports whether a runtime/provider key identifies the
// Manus ACP runtime (including probe, preview and environment-scoped keys).
func IsManusRuntimeKey(key string) bool {
	key = strings.TrimSpace(key)
	if key == "" {
		return false
	}
	if _, after, ok := strings.Cut(key, ":"); ok {
		key = after
	}
	if before, _, ok := strings.Cut(key, "@"); ok {
		key = before
	}
	return key == "manus" || key == "manus-acp"
}

// MergeManusModels returns a cloned SessionModelState that appends cached
// custom Manus model candidates after the built-in ACP profiles. When cached
// contains no valid custom candidates, models keep their original ungrouped
// representation so callers without fetched models stay unchanged.
func MergeManusModels(in *SessionModelState, cached []ManusModelCandidate) *SessionModelState {
	if in == nil {
		return nil
	}
	out := &SessionModelState{
		CurrentModelId:  in.CurrentModelId,
		AvailableModels: make([]ModelInfoACP, len(in.AvailableModels)),
	}
	seen := make(map[string]struct{}, len(in.AvailableModels)+len(cached))
	for i, m := range in.AvailableModels {
		out.AvailableModels[i] = cloneModelInfoACP(m)
		if id := strings.TrimSpace(m.ModelId); id != "" {
			seen[id] = struct{}{}
		}
	}

	custom := make([]ModelInfoACP, 0, len(cached))
	for _, candidate := range cached {
		id := strings.TrimSpace(candidate.ID)
		if id == "" || IsManusBuiltinProfile(id) || ValidateManusModelID(id) != nil {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		name := strings.TrimSpace(candidate.DisplayName)
		if name == "" {
			name = id
		}
		custom = append(custom, ModelInfoACP{
			ModelId:     id,
			Name:        name,
			Description: formatManusCandidateDescription(id, name, candidate),
			Group:       ManusModelGroupCustom,
		})
	}
	if len(custom) == 0 {
		return out
	}
	for i := range out.AvailableModels {
		if out.AvailableModels[i].Group == "" {
			out.AvailableModels[i].Group = ManusModelGroupProfile
		}
	}
	out.AvailableModels = append(out.AvailableModels, custom...)
	return out
}

func cloneModelInfoACP(m ModelInfoACP) ModelInfoACP {
	if m.Description != nil {
		desc := *m.Description
		m.Description = &desc
	}
	return m
}

func formatManusCandidateDescription(id, name string, c ManusModelCandidate) *string {
	parts := make([]string, 0, 4)
	tier := strings.TrimSpace(c.CodingTier)
	// Keep the rating visible before long model IDs in single-line pickers.
	if c.CodingScore != nil {
		if tier != "" {
			parts = append(parts, tier)
		}
		parts = append(parts, strconv.FormatFloat(*c.CodingScore, 'f', -1, 64))
	}
	if id != name {
		parts = append(parts, id)
	}
	if c.ContextTokens != nil && *c.ContextTokens > 0 {
		if formatted := formatManusContextTokens(*c.ContextTokens); formatted != "" {
			parts = append(parts, formatted)
		}
	}
	if c.CodingScore == nil && tier != "" {
		parts = append(parts, tier)
	}
	if len(parts) == 0 {
		return nil
	}
	desc := strings.Join(parts, " · ")
	return &desc
}

func formatManusContextTokens(tokens int64) string {
	if tokens <= 0 {
		return ""
	}
	if tokens >= 1_000_000 {
		return strings.TrimSuffix(fmt.Sprintf("%.1f", float64(tokens)/1_000_000), ".0") + "M"
	}
	if tokens >= 1_000 {
		return strings.TrimSuffix(fmt.Sprintf("%.1f", float64(tokens)/1_000), ".0") + "K"
	}
	return strconv.FormatInt(tokens, 10)
}

// ManusEnvironmentName shortens device names advertised by manus-acp.
func ManusEnvironmentName(name string) string {
	if device, ok := strings.CutPrefix(name, "Desktop · "); ok {
		host, directory, _ := strings.Cut(device, " · ")
		directory = strings.TrimRight(directory, `/\`)
		folder := directory[strings.LastIndexAny(directory, `/\`)+1:]
		if folder != "" {
			return host + " • " + folder
		}
		return host
	}
	if host, ok := strings.CutPrefix(name, "Cloud Computer · "); ok {
		return host
	}
	if strings.HasPrefix(name, "Manus · ") && strings.HasSuffix(name, " (unavailable)") {
		return ""
	}
	return name
}

type ManusPlanEntry struct {
	Content string `json:"content"`
	Status  string `json:"status"`
}

type ManusProject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ManusConfirmation struct {
	ID          string   `json:"id"`
	Kind        string   `json:"kind"`
	Description string   `json:"description,omitempty"`
	Command     string   `json:"command,omitempty"`
	Directory   string   `json:"directory,omitempty"`
	URL         string   `json:"url"`
	Options     []string `json:"options,omitempty"`
	Multiple    bool     `json:"multiple,omitempty"`
}

type ManusDecision struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	Text   string `json:"text,omitempty"`
}
