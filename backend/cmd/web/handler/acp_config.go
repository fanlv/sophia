package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

// SetACPConfig applies an ACP live-config switch (model / mode / thought_level)
// and returns the refreshed selector lists. With a sessionId it switches on
// that session's live ACP AI Provider and persists the new selection to the session;
// without one it updates and refreshes the Home selector cache for aiProviderType.
func (h *Handler) SetACPConfig(ctx context.Context, c *app.RequestContext) {
	var req model.SetACPConfigRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, err.Error())
		return
	}
	switch req.Target {
	case model.ACPConfigTargetModel, model.ACPConfigTargetMode, model.ACPConfigTargetThoughtLevel:
	default:
		httputil.BadRequest(c, fmt.Sprintf("invalid target %q", req.Target))
		return
	}

	var (
		state *model.ACPConfigState
		err   error
	)
	if req.SessionID != "" {
		session, found := h.lookupSession(req.SessionID)
		if !found {
			httputil.NotFound(c, "session not found")
			return
		}
		current, found := h.jobService.Get(session.JobID)
		if !found || !h.canOwnSession(c, current, session.ID) {
			httputil.NotFound(c, "session not found")
			return
		}
		state, err = h.setACPConfigForSession(h.withEnvironmentPrincipal(ctx, c), &req)
	} else if id := model.ExecutionEnvironmentID(req.EnvironmentID); id != model.LocalEnvironmentID {
		if !h.requireEnvironment(c, id, environments.Execute) {
			return
		}
		var remote model.ACPConfigState
		data, encodeErr := json.Marshal(req)
		if encodeErr != nil {
			httputil.InternalError(c, encodeErr.Error())
			return
		}
		err = h.environments.RunCommand(ctx, id, daemon.Request{Operation: daemon.OpProviderPreview, Provider: req.AIProviderType, Data: data}, &remote)
		state = &remote
	} else {
		state, err = h.setACPConfigPreview(ctx, &req)
	}
	if err != nil {
		if errors.Is(err, errEnvironmentForbidden) {
			c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: err.Error()})
			return
		}
		httputil.MapError(c, err, environmentErrors)
		return
	}

	c.JSON(http.StatusOK, model.SetACPConfigResponse{ACPConfigState: *state})
}

// setACPConfigForSession applies the switch on the session's live ACP AI Provider
// and persists the new selection so the next Run re-applies it after
// reconnect / restart.
func (h *Handler) setACPConfigForSession(ctx context.Context, req *model.SetACPConfigRequest) (*model.ACPConfigState, error) {
	s, ok := h.lookupSession(req.SessionID)
	if !ok {
		return nil, fmt.Errorf("session not found: %s", req.SessionID)
	}
	environmentID := h.sessionEnvironment(s)
	if err := h.checkEnvironment(ctx, environmentID, environments.Execute); err != nil {
		return nil, err
	}
	ctx = h.withExecutionEnvironment(ctx, environmentID)
	ss, err := h.getOrCreateSessionService(s.AgentID, s.JobID)
	if err != nil {
		return nil, fmt.Errorf("get session service: %w", err)
	}
	releaseExecution, err := h.acquireSessionExecution(ctx, s)
	if err != nil {
		return nil, err
	}
	defer releaseExecution()
	binding, err := h.ensureSessionAIProviderBinding(ctx, ss, s)
	if err != nil {
		return nil, err
	}
	modelID := s.ModelID
	var value string
	switch req.Target {
	case model.ACPConfigTargetModel:
		modelID, value = req.Model, req.Model
	case model.ACPConfigTargetMode:
		value = req.Mode
	case model.ACPConfigTargetThoughtLevel:
		value = req.ThoughtLevel
	default:
		return nil, fmt.Errorf("invalid target %q", req.Target)
	}
	state, err := h.acpAIProviderService.SetConfig(ctx, ss, s.AgentID, s.JobID, s.ID, binding.RuntimeKey, s.Workdir, req.Target, value)
		if err != nil {
			return nil, err
		}
		effectiveModelID := modelID
		cacheModelID := effectiveModelID
		if model.IsManusRuntimeKey(binding.RuntimeKey) {
			cacheModelID = model.ManusACPModelID(effectiveModelID)
			if cacheModelID == "" && req.Target == model.ACPConfigTargetThoughtLevel && state.Models != nil {
				cacheModelID = state.Models.CurrentModelId
			}
		} else if req.Target == model.ACPConfigTargetThoughtLevel && state.Models != nil {
			cacheModelID = state.Models.CurrentModelId
		}
		if environmentID == model.LocalEnvironmentID {
			probe.CacheACPConfigState(binding.RuntimeKey, req.Target, cacheModelID, req.Mode, req.ThoughtLevel, state)
		}
		return h.decorateManusACPConfigState(ctx, environmentID, binding.RuntimeKey, effectiveModelID, state), nil
	}

// setACPConfigPreview runs a Home (session-less) cache selection. Cache hits
// return immediately and refresh asynchronously; misses probe synchronously.
func (h *Handler) setACPConfigPreview(ctx context.Context, req *model.SetACPConfigRequest) (*model.ACPConfigState, error) {
	if req.AIProviderType == "" {
		return nil, fmt.Errorf("aiProviderType is required for a session-less config switch")
	}
	resolved, found, err := h.aiProviderCatalog.Resolve(ctx, req.AIProviderType)
	if err != nil {
		return nil, fmt.Errorf("resolve AI Provider %q for config preview failed: %w", req.AIProviderType, err)
	}
	if !found {
		return nil, fmt.Errorf("resolve AI Provider %q for config preview failed: AI Provider does not exist", req.AIProviderType)
	}
	if resolved.Lifecycle != model.AIProviderLifecycleActive {
		return nil, fmt.Errorf(
			"AIProviderID %q revision %q cannot preview ACP config: lifecycle=%q",
			resolved.AIProviderID,
			resolved.Revision,
			resolved.Lifecycle,
		)
	}
	releaseExecution, acquired := h.aiProviderExecutions.acquireExecution(resolved.AIProviderID)
	if !acquired {
		return nil, fmt.Errorf(
			"AIProviderID %q revision %q cannot preview ACP config: AI Provider deletion is in progress",
			resolved.AIProviderID,
			resolved.Revision,
		)
	}
	binding := model.AIProviderRuntimeBinding{
		AIProviderID: resolved.AIProviderID,
		Revision:     resolved.Revision,
		RuntimeKey:   resolved.RuntimeKey,
		Definition:   resolved.Definition,
	}
	if err := h.ensureBindingAvailable(ctx, binding); err != nil {
		releaseExecution()
		return nil, err
	}
	sel := probe.PreviewSelection{
			Model:        req.Model,
			Mode:         req.Mode,
			ThoughtLevel: req.ThoughtLevel,
		}
		if model.IsManusRuntimeKey(binding.RuntimeKey) {
			if err := model.ValidateManusModelID(req.Model); err != nil {
				releaseExecution()
				return nil, err
			}
			sel.Model = model.ManusACPModelID(req.Model)
		}
		switch req.Target {
		case model.ACPConfigTargetModel:
			sel.Target = probe.PreviewTargetModel
		case model.ACPConfigTargetMode:
			sel.Target = probe.PreviewTargetMode
		case model.ACPConfigTargetThoughtLevel:
			sel.Target = probe.PreviewTargetThoughtLevel
		}
		state, err := probe.PreviewSetConfig(ctx, h.rootCtx, binding.RuntimeKey, sel, releaseExecution)
		if err != nil {
			return nil, err
		}
		return h.decorateManusACPConfigState(ctx, model.LocalEnvironmentID, binding.RuntimeKey, req.Model, state), nil
	}

func (h *Handler) cachedManusModels(ctx context.Context, environmentID string) []model.ManusModelCandidate {
	if id := model.ExecutionEnvironmentID(environmentID); id != model.LocalEnvironmentID {
		if h.environments == nil {
			return nil
		}
		var info model.AIProviderAccountResponse
		if err := h.environments.Call(ctx, id, daemon.Request{
			Operation: daemon.OpProviderSettings,
			Provider:  "manus",
			Query:     "account-info",
		}, &info); err != nil {
			return nil
		}
		return info.ManusModels
	}
	return h.aiProviderAccounts.CachedManusModels()
}

func (h *Handler) decorateManusACPConfigState(
	ctx context.Context, environmentID, runtimeKey, effectiveModelID string, state *model.ACPConfigState,
) *model.ACPConfigState {
	if state == nil || state.Models == nil || !model.IsManusRuntimeKey(runtimeKey) {
		return state
	}
	out := *state
	out.Models = model.MergeManusModels(state.Models, h.cachedManusModels(ctx, environmentID))
	if model.IsManusCustomModel(effectiveModelID) {
		out.Models.CurrentModelId = strings.TrimSpace(effectiveModelID)
	}
	return &out
}
