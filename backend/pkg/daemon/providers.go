package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/aiprovider/textgen"
	"github.com/fanlv/sophia/backend/services/aiprovider/usage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

type GenerateTextInput struct {
	Role    model.AIProviderRoleConfig
	Prompt  string
	Content string
}

var providerUsage = usage.NewService(nil, nil, nil)

type cachedCapabilities struct {
	at   time.Time
	info ProviderInfo
}

var (
	providerCapabilityMu sync.Mutex
	providerCapabilities = make(map[string]cachedCapabilities)
)

func (r Runner) probeProviders(ctx context.Context, result []ProviderInfo) {
	providerCapabilityMu.Lock()
	defer providerCapabilityMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	dir := filepath.Join(r.StateDir, "provider-probe")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return
	}
	var wg sync.WaitGroup
	changed := make([]bool, len(result))
	for i := range result {
		info := &result[i]
		if !info.Installed {
			delete(providerCapabilities, info.ID)
			continue
		}
		if cached, ok := providerCapabilities[info.ID]; ok && time.Since(cached.at) < time.Minute {
			*info = cached.info
			continue
		}
		changed[i] = true
		wg.Go(func() {
			def, err := r.providerRuntime(Request{Provider: info.ID})
			key := "daemon-probe:" + info.ID
			if err == nil {
				err = acp.RegisterAIProviderRuntime(key, def)
			}
			if err == nil {
				info.Models, info.ThoughtLevels, err = probe.DiscoverSession(ctx, key, dir)
			}
			if err != nil {
				info.Error = err.Error()
			}
		})
	}
	wg.Wait()
	for i, info := range result {
		if changed[i] {
			providerCapabilities[info.ID] = cachedCapabilities{at: time.Now(), info: info}
		}
	}
}

func (r Runner) providerRequest(ctx context.Context, req Request, conn *websocket.Conn) error {
	providerID := req.Provider
	if req.Operation == OpProviderUsage {
		switch providerID {
		case "antigravity":
			providerID = "agy"
		case "qoder":
			providerID = "qoderclicn"
		}
	}
	provider, ok := catalog.ResolveBuiltin(providerID)
	if !ok {
		return WriteReply(conn, nil, fmt.Errorf("unknown AI Provider %q", req.Provider))
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	if err := startCommand(conn, cancel); err != nil {
		return err
	}
	usageService := providerUsage
	if r.providersState != nil {
		usageService = r.providersState.usage
	}
	ctx, release, err := acp.TrackRuntimeOperation(ctx, provider.AIProviderID)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	defer release()
	switch req.Operation {
	case OpProviderPreview:
		var selection model.SetACPConfigRequest
			if err := json.Unmarshal(req.Data, &selection); err != nil {
				return WriteReply(conn, nil, err)
			}
			requestedModel := selection.Model
			if provider.AIProviderID == "manus" {
				if err := model.ValidateManusModelID(requestedModel); err != nil {
					return WriteReply(conn, nil, err)
				}
				selection.Model = model.ManusACPModelID(requestedModel)
			}
			def, err := r.providerRuntime(Request{Provider: provider.AIProviderID})
		if err != nil {
			return WriteReply(conn, nil, err)
		}
		key := "daemon-preview:" + provider.AIProviderID
		if err := acp.RegisterAIProviderRuntime(key, def); err != nil {
			return WriteReply(conn, nil, err)
		}
		if err := os.MkdirAll(r.StateDir, 0700); err != nil {
			return WriteReply(conn, nil, err)
		}
		dir, err := os.MkdirTemp(r.StateDir, "preview-")
		if err != nil {
			return WriteReply(conn, nil, err)
		}
		defer os.RemoveAll(dir)
			state, err := probe.PreviewSessionConfiguration(ctx, key, dir, selection)
			if err == nil && provider.AIProviderID == "manus" && state != nil && state.Models != nil {
				out := *state
				var cached []model.ManusModelCandidate
				if r.providersState != nil && r.providersState.accounts != nil {
					cached = r.providersState.accounts.CachedManusModels()
				}
				out.Models = model.MergeManusModels(state.Models, cached)
				if model.IsManusCustomModel(requestedModel) {
					out.Models.CurrentModelId = strings.TrimSpace(requestedModel)
				}
				state = &out
			}
			return WriteReply(conn, state, err)
	case OpProviderVersion:
		version, err := usageService.AIProviderVersion(ctx, provider.AIProviderID)
		return WriteReply(conn, version, err)
	case OpProviderUsage:
		response := model.AIProviderUsageResponse{Type: req.Provider}
		var err error
		switch req.Provider {
		case "codex":
			response.Codex, err = usageService.CodexUsage(ctx)
		case "claude":
			response.Claude, err = usageService.ClaudeUsage(ctx)
		case "antigravity":
			response.Antigravity, err = usageService.AntigravityUsage(ctx)
		case "kimi":
			response.Kimi, err = usageService.KimiUsage(ctx)
		case "qoder":
			response.Qoder, err = usageService.QoderUsage(ctx)
		case "cursor":
			response.Cursor, err = usageService.CursorUsage(ctx)
		case "codebuddy":
			response.CodeBuddy, err = usageService.CodeBuddyUsage(ctx)
		case "manus":
			response.Manus, err = usageService.ManusUsage(ctx)
		default:
			err = fmt.Errorf("usage is unavailable for AI Provider %q", provider.AIProviderID)
		}
		return WriteReply(conn, response, err)
	case OpGenerateText:
		var input GenerateTextInput
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return WriteReply(conn, nil, err)
		}
		if input.Role.AIProviderID != provider.AIProviderID || !provider.SupportsHeadlessPrint {
			return WriteReply(conn, nil, fmt.Errorf("headless generation is unavailable for %q", req.Provider))
		}
		prompt := strings.TrimSpace(input.Prompt + "\n\n" + input.Content)
		text, err := (textgen.Generator{}).Generate(ctx, input.Role, provider.Bin, prompt, r.effectiveEnv(provider.AIProviderID))
		return WriteReply(conn, text, err)
	default:
		return WriteReply(conn, nil, fmt.Errorf("unknown AI Provider operation %q", req.Operation))
	}
}
