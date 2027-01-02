package handler

import (
	"context"
	"encoding/json"
	"fmt"

	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/aiprovider/textgen"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) resolveRoleAIProvider(ctx context.Context, id string, headless bool) (catalog.ResolvedAIProvider, error) {
	resolved, found, err := h.aiProviderCatalog.Resolve(ctx, id)
	if err != nil {
		return resolved, fmt.Errorf("resolve AI Provider %q: %w", id, err)
	}
	if !found {
		return resolved, fmt.Errorf("AI Provider %q does not exist", id)
	}
	if resolved.Lifecycle != model.AIProviderLifecycleActive {
		return resolved, fmt.Errorf("AI Provider %q lifecycle is %q, want %q", resolved.AIProviderID, resolved.Lifecycle, model.AIProviderLifecycleActive)
	}
	if headless && !resolved.SupportsHeadlessPrint {
		return resolved, fmt.Errorf("AI Provider %q does not support one-shot text generation", resolved.AIProviderID)
	}
	return resolved, nil
}

func (h *Handler) generateRoleText(ctx context.Context, agentID string, legacy *model.AIProviderRoleConfig, prompt, content string) (string, error) {
	if agentID == "" {
		if legacy == nil || legacy.AIProviderID == "" {
			return "", fmt.Errorf("no Agent is configured for this role")
		}
		return h.generateText(ctx, *legacy, prompt, content)
	}
	entry, err := h.agents.Get(agentID)
	if err != nil {
		return "", fmt.Errorf("load role Agent %q: %w", agentID, err)
	}
	if entry.Config.DefaultAIProvider == "" {
		return "", fmt.Errorf("set a default AI Provider for Agent %q", entry.Config.Name)
	}
	environmentID := model.ExecutionEnvironmentID(entry.Directory.EnvironmentID)
	ctx = h.withExecutionEnvironment(ctx, environmentID)
	text, err := h.generateText(ctx, model.AIProviderRoleConfig{
		AIProviderID:    entry.Config.DefaultAIProvider,
		ModelID:         entry.Config.DefaultModel,
		ACPThoughtLevel: entry.Config.DefaultThoughtLevel,
	}, prompt, content)
	if err != nil {
		return "", fmt.Errorf("Agent %q on environment %q: %w", entry.Config.Name, environmentID, err)
	}
	return text, nil
}

func (h *Handler) generateText(ctx context.Context, role model.AIProviderRoleConfig, prompt, content string) (string, error) {
	environmentID := executionEnvironment(ctx)
	if err := h.checkEnvironment(ctx, environmentID, environments.Execute); err != nil {
		return "", err
	}
	resolved, err := h.resolveRoleAIProvider(ctx, role.AIProviderID, true)
	if err != nil {
		return "", err
	}
	binding := model.AIProviderRuntimeBinding{
		AIProviderID: resolved.AIProviderID,
		Revision:     resolved.Revision,
		RuntimeKey:   resolved.RuntimeKey,
		Definition:   resolved.Definition,
	}
	releaseExecution, ok := h.aiProviderExecutions.acquireExecution(providerExecutionKey(environmentID, binding.AIProviderID))
	if !ok {
		return "", fmt.Errorf("one-shot AIProviderID %q cannot execute: AI Provider deletion or credential update is in progress", binding.AIProviderID)
	}
	defer releaseExecution()
	if err := h.ensureBindingAvailable(ctx, binding); err != nil {
		return "", err
	}

	role.AIProviderID = binding.AIProviderID
	if environmentID != model.LocalEnvironmentID {
		data, err := json.Marshal(daemon.GenerateTextInput{Role: role, Prompt: prompt, Content: content})
		if err != nil {
			return "", err
		}
		var text string
		err = h.environments.RunCommand(ctx, environmentID, daemon.Request{
			Operation: daemon.OpGenerateText, Provider: role.AIProviderID, Data: data,
		}, &text)
		return text, err
	}
	switch role.AIProviderID {
	case "codex":
		trackedCtx, release, err := pkgacp.TrackRuntimeOperation(ctx, role.AIProviderID)
		if err != nil {
			return "", err
		}
		// Account switching waits for the CLI to exit while holding the
		// account store lock. Release the operation before reading the store.
		defer h.saveCodexCredentials(ctx)
		defer release()
		ctx = trackedCtx
	case "opencode":
		// OpenCode 2 identifies a reasoning variant together with its model.
		if role.ModelID == "" && role.ACPThoughtLevel != "" && role.ACPThoughtLevel != "default" {
			envVersion := h.settingsService.GetACPEnvVersion(binding.AIProviderID)
			if entry, ok := probe.CachedAIProviderValidation(binding.AIProviderID, binding.Revision, envVersion); ok && entry.Models != nil {
				role.ModelID = entry.Models.CurrentModelId
			}
		}
	}

	if prompt == "" {
		prompt = content
	} else if content != "" {
		prompt += "\n\n" + content
	}
	env := h.aiProviderProxy.ApplyProviderRoute(role.AIProviderID, model.ProxyModel, h.settingsService.GetACPEnvVars(role.AIProviderID))
	return (textgen.Generator{}).Generate(ctx, role, resolved.Bin, prompt, env)
}
