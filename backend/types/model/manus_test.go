package model

import (
	"strings"
	"testing"
)

func TestManusModelHelpers(t *testing.T) {
	for _, builtin := range []string{"standard", "lite", "max", "flex", " max "} {
		if !IsManusBuiltinProfile(builtin) {
			t.Errorf("IsManusBuiltinProfile(%q) = false, want true", builtin)
		}
		if IsManusCustomModel(builtin) {
			t.Errorf("IsManusCustomModel(%q) = true, want false", builtin)
		}
		if got := ManusACPModelID(builtin); got != strings.TrimSpace(builtin) {
			t.Errorf("ManusACPModelID(%q) = %q, want %q", builtin, got, strings.TrimSpace(builtin))
		}
	}

	if IsManusCustomModel("") || IsManusCustomModel("   ") {
		t.Error("blank model ID must not be treated as custom Manus model")
	}
	if !IsManusCustomModel("claude-sonnet-4-6") {
		t.Error("claude-sonnet-4-6 should be treated as custom Manus model")
	}
	if got := ManusACPModelID(" claude-sonnet-4-6 "); got != ManusCustomACPProfile {
		t.Errorf("ManusACPModelID(custom) = %q, want %q", got, ManusCustomACPProfile)
	}

	if err := ValidateManusModelID(""); err != nil {
		t.Errorf("ValidateManusModelID(empty) unexpected err: %v", err)
	}
	if err := ValidateManusModelID("claude-sonnet-4-6"); err != nil {
		t.Errorf("ValidateManusModelID(valid) unexpected err: %v", err)
	}
	if err := ValidateManusModelID(strings.Repeat("a", maxManusModelIDLen+1)); err == nil {
		t.Error("ValidateManusModelID(>128 chars) expected error")
	}
	for _, bad := range []string{"foo\nbar", "foo\rbar", "foo\x00bar"} {
		if err := ValidateManusModelID(bad); err == nil {
			t.Errorf("ValidateManusModelID(%q) expected error for control character", bad)
		}
	}

	for _, key := range []string{"manus", "manus-acp", "probe:manus", "preview:manus@env-1", "manus@remote"} {
		if !IsManusRuntimeKey(key) {
			t.Errorf("IsManusRuntimeKey(%q) = false, want true", key)
		}
	}
	for _, key := range []string{"", "claude", "codex", "probe:codex@env-1"} {
		if IsManusRuntimeKey(key) {
			t.Errorf("IsManusRuntimeKey(%q) = true, want false", key)
		}
	}
}

func TestMergeManusModels(t *testing.T) {
	if MergeManusModels(nil, []ManusModelCandidate{{ID: "claude-sonnet-4-6"}}) != nil {
		t.Fatal("MergeManusModels(nil, ...) = non-nil, want nil")
	}

	profileDesc := "Auto-routed Manus Max"
	base := &SessionModelState{
		CurrentModelId: "max",
		AvailableModels: []ModelInfoACP{
			{ModelId: "max", Name: "Max", Description: &profileDesc},
			{ModelId: "standard", Name: "Standard"},
		},
	}

	// Without custom candidates, output keeps ungrouped models and clones descriptions.
	ungrouped := MergeManusModels(base, []ManusModelCandidate{{ID: "max"}, {ID: "   "}})
	if len(ungrouped.AvailableModels) != 2 {
		t.Fatalf("ungrouped len = %d, want 2", len(ungrouped.AvailableModels))
	}
	if ungrouped.AvailableModels[0].Group != "" || ungrouped.AvailableModels[1].Group != "" {
		t.Fatalf("expected empty groups when no custom models exist: %+v", ungrouped.AvailableModels)
	}
	if ungrouped.AvailableModels[0].Description == base.AvailableModels[0].Description {
		t.Fatal("expected cloned Description pointer")
	}

	ctx200k := int64(200_000)
	ctx1m := int64(1_000_000)
	merged := MergeManusModels(base, []ManusModelCandidate{
		{ID: "standard", DisplayName: "Ignored Builtin"},
		{ID: "bad\nid", DisplayName: "Ignored Control"},
		{ID: "claude-sonnet-4-6", DisplayName: "Claude Sonnet 4.6", ContextTokens: &ctx200k, CodingTier: "S+"},
		{ID: "claude-sonnet-4-6", DisplayName: "Duplicate"},
		{ID: "gpt-5.4", ContextTokens: &ctx1m},
	})

	if base.AvailableModels[0].Group != "" {
		t.Fatal("MergeManusModels mutated input AvailableModels")
	}
	if merged.CurrentModelId != "max" {
		t.Fatalf("CurrentModelId = %q, want max", merged.CurrentModelId)
	}
	if len(merged.AvailableModels) != 4 {
		t.Fatalf("merged len = %d, want 4 (%+v)", len(merged.AvailableModels), merged.AvailableModels)
	}

	if merged.AvailableModels[0].Group != ManusModelGroupProfile || merged.AvailableModels[1].Group != ManusModelGroupProfile {
		t.Fatalf("built-in profiles should be tagged %q: %+v", ManusModelGroupProfile, merged.AvailableModels[:2])
	}

	sonnet := merged.AvailableModels[2]
	if sonnet.ModelId != "claude-sonnet-4-6" || sonnet.Name != "Claude Sonnet 4.6" || sonnet.Group != ManusModelGroupCustom {
		t.Fatalf("unexpected custom model entry: %+v", sonnet)
	}
	if sonnet.Description == nil || *sonnet.Description != "claude-sonnet-4-6 · 200K · S+" {
		t.Fatalf("sonnet description = %v, want claude-sonnet-4-6 · 200K · S+", sonnet.Description)
	}

	gpt := merged.AvailableModels[3]
	if gpt.ModelId != "gpt-5.4" || gpt.Name != "gpt-5.4" || gpt.Group != ManusModelGroupCustom {
		t.Fatalf("unexpected fallback-name custom model entry: %+v", gpt)
	}
	if gpt.Description == nil || *gpt.Description != "1M" {
		t.Fatalf("gpt description = %v, want 1M", gpt.Description)
	}
}
