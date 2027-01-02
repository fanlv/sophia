package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"

	"github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/services/skills"
	"github.com/fanlv/sophia/backend/services/systemstats"
	"github.com/fanlv/sophia/backend/services/terminal"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

// Runner owns host-side operations for an execution environment.
type Runner struct {
	StateDir       string
	sshPort        uint16
	businessEnv    map[string]string
	providersState *providerState
	skills         *skills.Service
	stats          *systemstats.Service
}

type ProviderInfo struct {
	ID            string                          `json:"id"`
	Name          string                          `json:"name"`
	Installed     bool                            `json:"installed"`
	Error         string                          `json:"error,omitempty"`
	Models        *model.SessionModelState        `json:"models,omitempty"`
	Modes         *model.SessionModeState         `json:"modes,omitempty"`
	ThoughtLevels *model.SessionThoughtLevelState `json:"thoughtLevels,omitempty"`
}

func (r Runner) Serve(ctx context.Context, req Request, conn *websocket.Conn) error {
	switch req.Operation {
	case OpSkills:
		return r.serveSkills(ctx, req, conn)
	case OpCleanupJob:
		return WriteReply(conn, nil, r.cleanupJob(req.Path))
	case OpSystemStats:
		if r.stats == nil {
			return WriteReply(conn, nil, fmt.Errorf("daemon system metrics are unavailable"))
		}
		stats, err := r.stats.GetDeviceStats(ctx)
		return WriteReply(conn, stats, err)
	case OpStat, OpList, OpMkdir, OpSearch, OpRead, OpWrite, OpGit:
		return r.workspaceRequest(ctx, req, conn)
	case OpReaderSearch:
		return r.readerSearch(ctx, req, conn)
	case OpResolveWorkdir:
		dir, err := r.resolveWorkdir(req)
		return WriteReply(conn, dir, err)
	case OpShell, OpHook, OpShellWithProxy, OpHookWithProxy:
		return r.runScript(ctx, req, conn)
	case OpProviders:
		return WriteReply(conn, r.providers(ctx, req.Query == "capabilities"), nil)
	case OpProviderProxy:
		return r.manageProxy(ctx, req, conn)
	case OpProviderAccount:
		return r.providerAccount(ctx, req, conn)
	case OpProviderSettings:
		return r.serveProviderSettings(ctx, req, conn)
	case OpProviderManage:
		return r.manageProvider(ctx, req, conn)
	case OpGenerateText, OpProviderUsage, OpProviderVersion, OpProviderPreview:
		return r.providerRequest(ctx, req, conn)
	case OpStageAttachment:
		return r.stageAttachment(req, conn)
	case OpSSH:
		return r.serveSSH(ctx, conn)
	case OpTerminal:
		dir, err := r.executionDirectory(req)
		if err != nil {
			return WriteReply(conn, nil, err)
		}
		ready := func(err error) error { return WriteReply(conn, nil, err) }
		var size model.TerminalSize
		if err := json.Unmarshal(req.Data, &size); err != nil || !size.Valid() {
			return ready(fmt.Errorf("invalid terminal size"))
		}
		return terminal.ServePTY(ctx, conn, dir, size, ready, func() error { return ctx.Err() }, r.businessEnvironment()...)
	default:
		return WriteReply(conn, nil, fmt.Errorf("unsupported daemon operation %q", req.Operation))
	}
}

func (r Runner) executionDirectory(req Request) (string, error) {
	w, err := r.requestWorkspace(req)
	if err != nil {
		return "", err
	}
	defer w.root.Close()
	return w.directory()
}

func providerDefinition(req Request) (acp.RuntimeDefinition, error) {
	provider, found := catalog.FindBuiltinByID(req.Provider)
	if !found {
		return acp.RuntimeDefinition{}, fmt.Errorf("AI Provider %q is unavailable on this daemon", req.Provider)
	}
	def := provider.RuntimeDefinition()
	if req.Program != "" && (req.Program != def.ACPProgram || !slices.Equal(req.Args, def.ACPArgs)) {
		return acp.RuntimeDefinition{}, fmt.Errorf("AI Provider %q runtime differs from the daemon version", req.Provider)
	}
	if !filepath.IsLocal(def.ACPProgram) {
		return acp.RuntimeDefinition{}, fmt.Errorf("invalid AI Provider program %q", def.ACPProgram)
	}
	return acp.RuntimeDefinition{Program: def.ACPProgram, Args: def.ACPArgs, EnvKey: provider.AIProviderID}, nil
}

func (r Runner) providers(ctx context.Context, capabilities bool) []ProviderInfo {
	var result []ProviderInfo
	for _, provider := range catalog.BuiltinSnapshot() {
		def := provider.RuntimeDefinition()
		check := (install.Checker{}).Check(install.Definition{Bin: def.Bin, ACPProgram: def.ACPProgram})
		result = append(result, ProviderInfo{ID: provider.AIProviderID, Name: provider.DisplayName,
			Installed: check.Installed, Error: check.Error})
	}
	if capabilities {
		r.probeProviders(ctx, result)
		if r.providersState != nil && r.providersState.accounts != nil {
			cached := r.providersState.accounts.CachedManusModels()
			for i := range result {
				if result[i].ID == "manus" {
					result[i].Models = model.MergeManusModels(result[i].Models, cached)
				}
			}
		}
	}
	return result
}
