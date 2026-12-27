package ios

import (
	"strings"
	"testing"
)

func TestAgentEditorUsesVersionedPatchWithoutPreflightGet(t *testing.T) {
	models := iosSource(t, "Sophia/Core/Models/APIModels.swift")
	client := iosSource(t, "Sophia/Core/Networking/APIClient.swift")
	editor := iosSource(t, "Sophia/Features/Settings/AgentSettingsView.swift")

	if !strings.Contains(models, "var version: UInt64") || !strings.Contains(models, "let expectedVersion: UInt64?") {
		t.Fatal("agent editor must use the server's version")
	}
	updateStart := strings.Index(client, "func saveAgent(")
	updateEnd := strings.Index(client, "func setAgentFavorite(")
	if updateStart < 0 || updateEnd <= updateStart {
		t.Fatal("cannot locate saveAgent implementation")
	}
	updateBody := client[updateStart:updateEnd]
	if !strings.Contains(updateBody, `method: id == nil ? "POST" : "PATCH"`) {
		t.Fatal("agent editor must PATCH existing agents")
	}
	if strings.Count(updateBody, "await request(") != 1 {
		t.Fatal("saving an agent must use a single request")
	}
	for _, contract := range []string{
		"expectedVersion: agent?.version",
		"defaultAIProvider: defaultAIProviderID",
		"defaultModel: defaultModelID",
		"onSaved(saved.summary)",
		"agents[index] = saved",
		"model.applyAgentSnapshot(agents)",
	} {
		if !strings.Contains(editor, contract) {
			t.Fatalf("agent editor missing %q", contract)
		}
	}
}
