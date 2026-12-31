package catalog

import "github.com/fanlv/sophia/backend/types/model"

// AccountDirectory is ordered like Orca's AI Provider Accounts settings. Usage
// subscriptions without an ACP runtime are separate from the execution catalog.
func AccountDirectory() []model.AIProviderAccountEntry {
	return []model.AIProviderAccountEntry{
		{ID: "codex", Name: "Codex", HasRuntime: true, Profiles: "codex", LoginSync: true, LoginImportFile: "auth.json", Usage: true, Website: "https://chatgpt.com/codex"},
		{ID: "claude", Name: "Claude", HasRuntime: true, Profiles: "isolated", LoginImportFile: ".credentials.json", Usage: true, Website: "https://code.claude.com/docs/en/cli-reference"},
		{ID: "codebuddy", Name: "CodeBuddy", HasRuntime: true, LoginSync: true, LoginImportFile: "Tencent-Cloud.coding-copilot.info", Website: "https://www.codebuddy.cn/"},
		{ID: "agy", Name: "Antigravity", HasRuntime: true, Profiles: "shared", Usage: true, Website: "https://antigravity.google/"},
		{ID: "gemini", Name: "Gemini CLI (legacy)", HasRuntime: true, Website: "https://geminicli.com/docs/get-started/authentication/"},
		{ID: "grok", Name: "Grok", HasRuntime: true, LoginImportFile: "auth.json", Usage: true, Website: "https://docs.x.ai/"},
		{ID: "opencode", Name: "OpenCode", HasRuntime: true, Profiles: "isolated", LoginSync: true, LoginImportFile: "opencode-auth.json", Usage: true, CredentialKind: "cookie", Website: "https://opencode.ai/go"},
		{ID: "devin", Name: "Devin", HasRuntime: true, Profiles: "isolated", Website: "https://docs.devin.ai/cli"},
		{ID: "minimax", Name: "MiniMax", Usage: true, CredentialKind: "api_key", Regions: []string{"international", "china"}, Website: "https://platform.minimax.io/subscribe/token-plan"},
		{ID: "cursor-agent", Name: "Cursor", HasRuntime: true, Usage: true, Website: "https://cursor.com/docs/cli/overview"},
		{ID: "copilot", Name: "GitHub Copilot", HasRuntime: true, Usage: true, Website: "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli"},
		{ID: "glm-coding-plan", Name: "GLM Coding Plan", Usage: true, CredentialKind: "api_key", Regions: []string{"international", "china"}, Website: "https://docs.z.ai/devpack/overview"},
		{ID: "deepseek", Name: "DeepSeek API", HasRuntime: true, Usage: true, CredentialKind: "api_key", Website: "https://api-docs.deepseek.com/api/get-user-balance/"},
		{ID: "manus", Name: "Manus", HasRuntime: true, Usage: true, CredentialKind: "api_key", Website: "https://open.manus.im/docs/v2/authentication"},
	}
}

func FindAccountEntry(id string) (model.AIProviderAccountEntry, bool) {
	for _, entry := range AccountDirectory() {
		if entry.ID == id {
			return entry, true
		}
	}
	return model.AIProviderAccountEntry{}, false
}
