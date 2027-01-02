package handler

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/graph"
	"github.com/fanlv/sophia/backend/services/job"
	"github.com/fanlv/sophia/backend/services/schedule"
	"github.com/fanlv/sophia/backend/types/consts"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) StartTimers(ctx context.Context) error {
	timers, err := schedule.NewTimerManager(schedule.TimerJobs{
		Resolve: h.resolveTimerTarget, Validate: h.validateTimerTarget, Find: h.jobService.Get, List: h.jobService.List,
		ID: timerJobID, Prepare: h.prepareTimerJob, Launch: h.launchTimerJob,
		RefreshRunDefaults: h.refreshTimerRunDefaults,
	})
	if err != nil {
		return err
	}
	h.timers = timers
	timers.Start(ctx)
	return nil
}

func timerJobID(executionID string) string {
	return job.IdempotentJobID("timer:" + executionID)
}

func (h *Handler) resolveTimerTarget(ctx context.Context, task *model.ScheduledTask) (*model.TimerTarget, error) {
	target := &model.TimerTarget{Task: *task}
	t := &target.Task
	if t.Kind == model.TimerGraph {
		workflow, err := h.graphService.GetWorkflow(ctx, t.GraphWorkflowID)
		if err != nil {
			return nil, fmt.Errorf("load workflow %s: %w", t.GraphWorkflowID, err)
		}
		target.Workflow = workflow
		if prompt, found := graph.FirstSessionPrompt(workflow.Config); found {
			if agentID := strings.TrimSpace(prompt.Config.AgentID); agentID != "" {
				t.AgentID = agentID
				t.Workdir = strings.TrimSpace(workflow.Config.Workdir)
			}
		}
	}
	if t.AgentID == "" {
		id, err := h.agentService.MainAgentID()
		if err != nil {
			return nil, err
		}
		t.AgentID = id
	}
	entry, err := h.agents.Get(t.AgentID)
	if err != nil {
		return nil, err
	}
	ws := entry.Summary()
	t.EnvironmentID = ws.EnvironmentID
	target.AgentBindingVersion = ws.BindingVersion
	target.AgentInstructionsAsset = entry.Config.InstructionsAsset
	target.AgentRoot, err = h.agents.ResolveWorkdir(ctx, t.EnvironmentID, entry.Directory)
	if err != nil {
		return nil, err
	}
	if t.Workdir == "" {
		t.Workdir = target.AgentRoot
	}
	if err := timerDirectoryWithinBinding(t.EnvironmentID, t.Workdir, target.AgentRoot); err != nil {
		return nil, err
	}
	if workflow := target.Workflow; workflow != nil {
		target.WorkflowAIProviders, err = h.timerWorkflowProviders(ctx, workflow.Config, t.EnvironmentID, nil)
		if err != nil {
			return nil, err
		}
		return target, nil
	}
	if t.AIProviderID == "" {
		t.AIProviderID = ws.DefaultAIProvider
	}
	if t.ModelID == "" && t.AIProviderID == ws.DefaultAIProvider {
		t.ModelID = ws.DefaultModel
	}
	if t.AIProviderID == ws.DefaultAIProvider {
		target.ACPMode = entry.Config.DefaultACPMode
	}
	if t.AIProviderID == "" || t.ModelID == "" {
		return nil, fmt.Errorf("timer requires an AI Provider and model or usable agent defaults")
	}
	binding, found, err := h.aiProviderCatalog.ResolveBinding(ctx, t.AIProviderID, "")
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, fmt.Errorf("AI Provider %s not found", t.AIProviderID)
	}
	if t.EnvironmentID == model.LocalEnvironmentID {
		if err := h.validateInteractiveExecutionAIProvider(ctx, binding.AIProviderID, binding.Revision); err != nil {
			return nil, err
		}
	}
	t.AIProviderID, target.AIProviderRevision = binding.AIProviderID, binding.Revision
	return target, nil
}

func timerDirectoryWithinBinding(id, dir, root string) error {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		if err := validateWorkdir(dir); err != nil {
			return err
		}
		return ensureWorkdirWithinAgent(dir, root)
	}
	rel, err := filepath.Rel(root, dir)
	if err != nil || !filepath.IsAbs(dir) || !filepath.IsAbs(root) || !filepath.IsLocal(rel) {
		return fmt.Errorf("timer working directory %q is outside Agent directory %q", dir, root)
	}
	return nil
}

func (h *Handler) timerExecutionContext(ctx context.Context, id, actor string, kind string) (context.Context, error) {
	if actor == "" && model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		return ctx, nil
	}
	if actor == "" {
		return ctx, fmt.Errorf("remote timer needs a confirmed execution environment approval")
	}
	principal, err := h.authService.UserPrincipal(actor)
	if err != nil {
		return ctx, fmt.Errorf("timer operator %q: %w", actor, err)
	}
	permission := auth.PermissionJobExecute
	if kind == model.TimerGraph {
		permission = auth.PermissionWorkflowExecute
	}
	if !h.authService.HasPermission(principal, permission) {
		return ctx, fmt.Errorf("%w: %s", errEnvironmentForbidden, permission)
	}
	ctx = context.WithValue(ctx, environmentPrincipalKey{}, environmentPrincipal{
		id: actor, admin: h.authService.HasPermission(principal, auth.PermissionSystemManage),
	})
	return ctx, h.checkEnvironment(ctx, id, environments.Execute)
}

func (h *Handler) validateTimerTarget(ctx context.Context, target *model.TimerTarget) error {
	t := target.Task
	if model.ExecutionEnvironmentID(t.EnvironmentID) != model.LocalEnvironmentID {
		var err error
		ctx, err = h.timerExecutionContext(ctx, t.EnvironmentID, model.TaskPushActor(ctx), t.Kind)
		if err != nil {
			return err
		}
		if err := h.validateExecutionScope(ctx, t.EnvironmentID, target.AgentRoot, t.Workdir); err != nil {
			return err
		}
		if target.Workflow == nil {
			return h.validateAgentDefaultsForEnvironment(ctx, t.EnvironmentID, t.AIProviderID, t.ModelID)
		}
	}
	if workflow := target.Workflow; workflow != nil {
		cfg := workflow.Config
		cfg.Workdir = target.Task.Workdir
		if errs := h.graphService.ValidateConfig(ctx, &cfg); len(errs) != 0 {
			return fmt.Errorf("invalid workflow %s: %s", workflow.ID, formatGraphValidationErrors(errs))
		}
		return nil
	}
	if err := h.validateInteractiveExecutionAIProvider(ctx, t.AIProviderID, target.AIProviderRevision); err != nil {
		return err
	}
	envVersion := h.settingsService.GetACPEnvVersion(t.AIProviderID)
		if validation, ok := probe.CachedAIProviderValidation(t.AIProviderID, target.AIProviderRevision, envVersion); ok && validation.Models != nil {
			models := validation.Models
			if t.AIProviderID == "manus" {
				models = model.MergeManusModels(models, h.aiProviderAccounts.CachedManusModels())
			}
			for _, item := range models.AvailableModels {
				if item.ModelId == t.ModelID {
					return nil
				}
			}
			if len(models.AvailableModels) > 0 {
				return fmt.Errorf("model %s is unavailable for AI Provider %s", t.ModelID, t.AIProviderID)
			}
		}
	return nil
}

func (h *Handler) prepareTimerJob(ctx context.Context, entry *model.TimerEntry) (*model.Job, error) {
	t := &entry.Target.Task
	ownerID := firstNonEmptyString(entry.ActorID, h.authService.SystemOperatorID())
	if ownerID == "" {
		return nil, fmt.Errorf("timer has no authorized owner")
	}
	id := timerJobID(entry.ID)
	if existing, ok := h.jobService.Get(id); ok {
		if existing.OwnerID != ownerID || existing.Deleted || existing.ScheduleID != entry.ScheduleID || existing.CreationClientMessageID != entry.ID {
			return nil, fmt.Errorf("Job %s cannot be reused for execution %s", id, entry.ID)
		}
		return existing, nil
	}
	if err := h.validateTimerTarget(model.WithTaskPushActor(ctx, ownerID), entry.Target); err != nil {
		return nil, err
	}
	agent, found := h.agentService.Find(t.AgentID)
	if !found {
		return nil, fmt.Errorf("Agent %q not found", t.AgentID)
	}
	root := entry.Target.AgentRoot
	if root == "" {
		if model.ExecutionEnvironmentID(agent.EnvironmentID) != model.LocalEnvironmentID {
			return nil, fmt.Errorf("timer has no saved working directory binding for Agent %q", t.AgentID)
		}
		root = agent.Workdir
	}
	if err := timerDirectoryWithinBinding(t.EnvironmentID, t.Workdir, root); err != nil {
		return nil, err
	}
	if entry.Target.Workflow != nil {
		if _, err := h.graphService.GetWorkflow(ctx, t.GraphWorkflowID); err != nil {
			return nil, fmt.Errorf("load workflow %s: %w", t.GraphWorkflowID, err)
		}
	}
	j := model.NewJob(t.Workdir, t.AgentID)
	j.OwnerID = ownerID
	j.EnvironmentID = model.ExecutionEnvironmentID(t.EnvironmentID)
	j.AgentBindingVersion = entry.Target.AgentBindingVersion
	j.AgentInstructionsAsset = entry.Target.AgentInstructionsAsset
	if h.agents != nil {
		if agent, err := h.agents.Get(t.AgentID); err == nil {
			j.Agent = agent.Identity()
		}
	}
	j.ID, j.ScheduleID, j.CreationClientMessageID, j.CreationPayloadHash = id, entry.ScheduleID, entry.ID, entry.ID
	j.Title = consts.ScheduleJobTitlePrefix + t.Name
	j.InitialAIProviderID, j.FirstModelID, j.InitialACPMode = t.AIProviderID, t.ModelID, entry.Target.ACPMode
	if t.Kind == model.TimerGraph {
		j.Mode = model.JobModeGraph
	}
	j, _, err := h.jobService.CreateIdempotent(j)
	return j, err
}

func (h *Handler) launchTimerJob(ctx context.Context, entry *model.TimerEntry, j *model.Job) error {
	t := &entry.Target.Task
	if j.OwnerID == "" || j.OwnerID != firstNonEmptyString(entry.ActorID, h.authService.SystemOperatorID()) {
		return fmt.Errorf("timer Job has no matching owner")
	}
	ctx, err := h.timerExecutionContext(ctx, j.EnvironmentID, j.OwnerID, t.Kind)
	if err != nil {
		return err
	}
	ctx = h.withExecutionEnvironment(ctx, j.EnvironmentID)
	if t.Kind == model.TimerGraph {
		if j.GraphRunID != "" {
			return nil
		}
		_, err := h.graphService.StartRun(model.WithTaskPushActor(ctx, j.OwnerID), &model.StartGraphRunRequest{
			JobID: j.ID, AgentID: j.AgentID, Workdir: j.Workdir, ScheduledWorkflow: entry.Target.Workflow, ApprovedAIProviders: entry.Target.WorkflowAIProviders,
			EnvironmentID: j.EnvironmentID, AgentBindingVersion: j.AgentBindingVersion,
		}, newJobRunner(h, j), h.jobService)
		if err != nil {
			if failErr := h.jobService.FailGraphJob(ctx, j.ID, err.Error()); failErr != nil {
				return fmt.Errorf("launch workflow: %w (Job failure could not be saved: %v)", err, failErr)
			}
		}
		return err
	}
	binding, found, err := h.aiProviderCatalog.ResolveBinding(ctx, t.AIProviderID, entry.Target.AIProviderRevision)
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("AI Provider %s revision %s not found", t.AIProviderID, entry.Target.AIProviderRevision)
	}
	if err := h.ensureBindingAvailable(ctx, binding); err != nil {
		return err
	}
	release, acquired := h.aiProviderExecutions.acquireExecution(providerExecutionKey(j.EnvironmentID, binding.AIProviderID))
	if !acquired {
		return fmt.Errorf("AI Provider %s is being deleted", binding.AIProviderID)
	}
	runner := newJobRunner(h, j)
	runner.holdPreparedExecution(release)
	opts, err := h.prepareJobMessage(&model.JobMessageRequest{
		Messages:       []model.RequestMessage{{Type: "text", Role: "user", Content: t.Prompt}},
		AIProviderType: binding.AIProviderID, ModelID: t.ModelID, ACPMode: entry.Target.ACPMode, ClientMessageID: entry.ID, BypassCommand: true,
	})
	if err != nil {
		runner.ReleasePreparedExecution()
		return err
	}
	opts.AIProviderBinding = &binding
	opts.TimeoutMinutes = t.Timeout
	opts.ActorID = j.OwnerID
	_, err = h.jobService.SendMessage(ctx, j.ID, runner, opts)
	return err
}

func (h *Handler) resumeTimerGraph(ctx context.Context, j *model.Job, resume func() error) error {
	if h.timers == nil {
		return resume()
	}
	return h.timers.Resume(ctx, j, resume)
}

func (h *Handler) refreshTimerRunDefaults(ctx context.Context, target *model.TimerTarget) error {
	if target.Workflow == nil {
		return nil
	}
	snapshots, err := h.timerWorkflowProviders(ctx, target.Workflow.Config, target.Task.EnvironmentID, target.WorkflowAIProviders)
	if err != nil {
		return err
	}
	target.WorkflowAIProviders = snapshots
	return nil
}

func (h *Handler) timerWorkflowProviders(ctx context.Context, cfg model.GraphConfig, environmentID string, approved map[string]model.GraphAIProviderSnapshot) (map[string]model.GraphAIProviderSnapshot, error) {
	snapshots := make(map[string]model.GraphAIProviderSnapshot)
	agents := make(map[string]model.AgentConfig)
	for _, node := range cfg.Nodes {
		if (node.Type != model.GraphNodeTypePrompt && node.Type != model.GraphNodeTypeClarify) ||
			node.Config.SessionStrategy == model.GraphSessionStrategyInherit {
			continue
		}
		saved, pinned := approved[node.ID]
		item := saved
		if !pinned {
			item = model.GraphAIProviderSnapshot{
				AIProviderType: node.Config.AIProviderType, ModelID: node.Config.ModelID,
				ACPMode: node.Config.ACPMode, ACPThoughtLevel: node.Config.ACPThoughtLevel,
			}
		}
		if agentID := strings.TrimSpace(node.Config.AgentID); agentID != "" {
			agent, ok := agents[agentID]
			if !ok {
				entry, err := h.agents.Get(agentID)
				if err != nil {
					return nil, fmt.Errorf("workflow node %q: %w", node.ID, err)
				}
				if model.ExecutionEnvironmentID(entry.Directory.EnvironmentID) != model.ExecutionEnvironmentID(environmentID) {
					return nil, fmt.Errorf("workflow node %q uses Agent %q in a different execution environment", node.ID, entry.Config.Name)
				}
				agent = entry.Config
				agents[agentID] = agent
			}
			item.AgentID = agent.ID
			if !pinned {
				item.AgentInstructionsAsset = agent.InstructionsAsset
			}
			item.AIProviderType, item.ModelID, item.ACPMode, item.ACPThoughtLevel = agent.DefaultAIProvider, agent.DefaultModel, agent.DefaultACPMode, agent.DefaultThoughtLevel
		}
		if !pinned || item.AIProviderType != saved.AIProviderType {
			binding, found, err := h.aiProviderCatalog.ResolveBinding(ctx, item.AIProviderType, "")
			if err != nil {
				return nil, fmt.Errorf("workflow node %q: %w", node.ID, err)
			}
			if !found {
				return nil, fmt.Errorf("workflow node %q: AI Provider %q not found", node.ID, item.AIProviderType)
			}
			item.AIProviderID, item.Revision = binding.AIProviderID, binding.Revision
			item.RuntimeKey, item.Definition = binding.RuntimeKey, binding.Definition
		}
		snapshots[node.ID] = item
	}
	return snapshots, nil
}
