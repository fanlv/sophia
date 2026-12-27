package handler

import (
	"context"
	"errors"
	"fmt"
	"time"

	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/pkg/strutil"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/aiprovider/acp"
	"github.com/fanlv/sophia/backend/services/aiprovider/handoff"
	aiproviderinstall "github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/session"
	"github.com/fanlv/sophia/backend/types/agui"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/consts"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) tryUpdateSessionTitleFromUserContent(ctx context.Context, s *model.Session, content string) {
	if s.Title != consts.DefaultSessionTitle && s.Title != "" {
		return
	}

	title := strutil.TruncateRunes(content, 30)
	ss, ok := h.lookupSessionService(s.ID)
	if !ok {
		// Reload failed too — title update is best-effort but we still log so
		// eviction-induced lost updates are observable rather than silent.
		logger.Warnf(ctx, "[session] update title skipped, session not found after reload: sessionId=%s", s.ID)
		return
	}
	if err := ss.UpdateTitle(s.ID, title); err != nil {
		logger.Errorf(ctx, "Failed to update session title: %v", err)
	}
}

// runACPInternal executes the ACP AI Provider for a Job turn.
func (h *Handler) runACPInternal(ctx context.Context, s *model.Session, userMessages []*chatmessage.Message, handler agui.EventHandler, releasePreparedExecution func()) (runErr error) {
	environmentID := h.sessionEnvironment(s)
	ctx = h.withExecutionEnvironment(ctx, environmentID)
	var codexState *model.CodexAccountResponse
	var remoteCodex daemon.TurnAccount
	defer func() {
		// The Job may hold a separate lease from session preparation.
		releasePreparedExecution()
		if codexState != nil && h.checkCodexAutomaticSwitch(ctx, codexState, runErr) ||
			remoteCodex.AutoSwitch && h.checkRemoteCodexAutomaticSwitch(ctx, environmentID, remoteCodex, runErr) {
			runErr = fmt.Errorf("%w\nSophia switched to another saved Codex account for subsequent messages.", runErr)
		}
	}()
	ss, err := h.getOrCreateSessionService(s.AgentID, s.JobID)
	if err != nil {
		return fmt.Errorf("get session service: %w", err)
	}
	var instructions string
	if h.agents != nil {
		agentID, instructionsAsset := s.NodeAgentID, s.NodeAgentInstructionsAsset
		if job, ok := h.jobService.Get(s.JobID); ok {
			if agentID == "" {
				agentID, instructionsAsset = job.Agent.ID, job.AgentInstructionsAsset
			}
		}
		instructions, err = h.agents.Instructions(agentID, instructionsAsset)
		if err != nil {
			loadErr := fmt.Errorf("load Agent %q AGENTS.md for job %q: %w", agentID, s.JobID, err)
			return errors.Join(loadErr, h.acpAIProviderService.PersistPendingMessages(ctx, ss, s.AgentID, s.JobID, s.ID, userMessages))
		}
	}
	var convention model.ProjectConventionSnapshot
	if s.ProjectConvention != nil {
		convention = *s.ProjectConvention
	} else if j, ok := h.jobService.Get(s.JobID); ok {
		convention = j.ProjectConvention
	}
	if convention.ID != "" && h.projectConventions != nil {
		if err := h.validateJobConvention(ctx, environmentID, convention); err != nil {
			return errors.Join(err, h.acpAIProviderService.PersistPendingMessages(ctx, ss, s.AgentID, s.JobID, s.ID, userMessages))
		}
		var body string
		if convention.FileDirectory == "" {
			body, err = h.projectConventions.Body(&convention)
		}
		if err != nil {
			return errors.Join(err, h.acpAIProviderService.PersistPendingMessages(ctx, ss, s.AgentID, s.JobID, s.ID, userMessages))
		}
		if body != "" {
			instructions = "## Shared project conventions\n\n" + body + "\n\n" + instructions
		}
	}
	var conversationHandoff acp.Handoff
	if environmentID != model.LocalEnvironmentID {
		conversationHandoff.TransformPrompt = func(ctx context.Context, prompt string, messages []*chatmessage.Message) (string, error) {
			return h.stagePromptAttachments(ctx, environmentID, s.JobID, prompt, messages)
		}
	}
	if s.CarryConversationContext {
		conversationHandoff.LoadPrompt = func(ctx context.Context) (string, error) {
			job, ok := h.jobService.Get(s.JobID)
			if !ok {
				return "", fmt.Errorf("load AI Provider handoff: job %q not found", s.JobID)
			}
			return handoff.LoadPrompt(ctx, h.transcriptStore, job, s.ID, userMessages)
		}
		conversationHandoff.RecordPrompt = func(ctx context.Context, messageID, prompt string) error {
			if !h.handoffPromptDebugEnabled(ctx) {
				return nil
			}
			if err := repository.SaveHandoffPrompt(s.JobID, s.ID, messageID, prompt); err != nil {
				return err
			}
			h.jobService.Publish(s.JobID, &model.CustomEvent{
				BaseEvent: model.BaseEvent{Type: model.EventTypeCustom, JobID: s.JobID, SessionID: s.ID, Timestamp: time.Now().UnixMilli()},
				Name:      model.CustomNameHandoffPrompt,
				Value:     map[string]any{"handoffPrompt": model.HandoffPromptReference{SessionID: s.ID, MessageID: messageID}},
			})
			return nil
		}
	}
	releaseExecution, err := h.acquireSessionExecution(ctx, s)
	if err != nil {
		return err
	}
	defer releaseExecution()
	binding, err := h.ensureSessionAIProviderBinding(ctx, ss, s)
	if err != nil {
		return err
	}
	if err := registerAIProviderRuntimeBinding(binding); err != nil {
		return fmt.Errorf(
			"register AIProviderID %q revision %q runtime failed: %w",
			binding.AIProviderID,
			binding.Revision,
			err,
		)
	}
	if environmentID == model.LocalEnvironmentID {
		if binding.AIProviderID == "codex" {
			if current := h.saveCodexCredentials(ctx); current != nil {
				conversationHandoff.ProviderAccountID = current.Current.ManagedID
				if conversationHandoff.ProviderAccountID == "" && current.Current.Account != nil {
					conversationHandoff.ProviderAccountID = current.Current.Account.AccountID
				}
			}
			defer func() { codexState = h.saveCodexCredentials(ctx) }()
		} else if h.aiProviderAccounts != nil {
			conversationHandoff.ProviderAccountID = h.aiProviderAccounts.ActiveProfileID(binding.AIProviderID)
		}
	} else {
		var account daemon.TurnAccount
		accountCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		_ = h.environments.Call(accountCtx, environmentID, daemon.Request{Operation: daemon.OpProviderAccount, Provider: binding.AIProviderID}, &account)
		cancel()
		conversationHandoff.ProviderAccountID = account.ID
		if binding.AIProviderID == "codex" {
			remoteCodex = account
		}
	}

	// Transient phase reporter: surfaces the "silent" preparation window
	// (subprocess launch / reconnect / history replay / waiting for the
	// first token) to the UI loading label. PublishTransient so it never
	// enters the event buffer and vanishes on refresh — a phase is a
	// current-status hint, not history to replay.
	report := func(phase, detail string) {
		h.jobService.PublishTransient(s.JobID, &model.CustomEvent{
			BaseEvent: model.BaseEvent{
				Type:      model.EventTypeCustom,
				SessionID: s.ID,
				JobID:     s.JobID,
				Timestamp: time.Now().UnixMilli(),
			},
			Name:  model.CustomNameAIProviderPhase,
			Value: model.AIProviderPhaseValue{Phase: phase, Detail: detail},
		})
	}

	// Only announce "starting" when a fresh AI Provider will actually be built: a
	// cache hit reuses a live subprocess and skips cold start, so "启动中"
	// would be misleading. Get takes a lease; release it right away since
	// GetOrCreate below takes its own.
	if lease, ok := h.acpAIProviderService.Get(s.AgentID, s.JobID, s.ID); ok {
		lease.Release()
	} else {
		report(model.AIProviderPhaseStarting, "")
	}

	lease, err := h.acpAIProviderService.GetOrCreate(ctx, ss, s.AgentID, s.JobID, s.ID, binding.RuntimeKey, s.Workdir)
	if err != nil {
		initErr := fmt.Errorf("initialize ACP AI Provider: %w", err)
		// ACPAIProvider.Run normally persists the user turn before prompting, but a
		// constructor failure happens before Run exists. Preserve the input here
		// so refresh/retry cannot make the user's failed turn disappear. The
		// service owns repository access to keep the handler at orchestration level.
		if persistErr := h.acpAIProviderService.PersistPendingMessages(ctx, ss, s.AgentID, s.JobID, s.ID, userMessages); persistErr != nil {
			return errors.Join(initErr, persistErr)
		}
		return initErr
	}
	// Hold the lease for the full Run so the cache cannot close the
	// AI Provider under us via concurrent eviction or Delete.
	defer lease.Release()

	runErr = lease.Value.Run(ctx, userMessages, handler, s.JobID, binding.AIProviderID, instructions, conversationHandoff, report)
	if runErr != nil && environmentID != model.LocalEnvironmentID && ctx.Err() == nil && !lease.Value.ConnectionAlive() {
		return fmt.Errorf("%w on environment %q; review the previous run before retrying: %v", model.ErrExecutionUnconfirmed, environmentID, runErr)
	}
	return runErr
}

func (h *Handler) acquireSessionExecution(
	ctx context.Context,
	s *model.Session,
) (func(), error) {
	if s == nil {
		return nil, fmt.Errorf("cannot acquire AI Provider execution for a nil session")
	}
	aiProviderID := s.AIProviderID
	revision := s.AIProviderRevision
	if aiProviderID == "" {
		binding, found, err := h.aiProviderCatalog.ResolveLegacyBinding(ctx, s.Type)
		if err != nil {
			return nil, fmt.Errorf(
				"resolve session %q AI Provider reference %q before execution failed: %w",
				s.ID,
				s.Type,
				err,
			)
		}
		if !found {
			return nil, fmt.Errorf(
				"session %q AI Provider reference %q cannot be resolved before execution",
				s.ID,
				s.Type,
			)
		}
		aiProviderID = binding.AIProviderID
		revision = binding.Revision
	}
	release, acquired := h.aiProviderExecutions.acquireExecution(providerExecutionKey(h.sessionEnvironment(s), aiProviderID))
	if !acquired {
		return nil, fmt.Errorf(
			"AIProviderID %q revision %q cannot execute: AI Provider deletion or credential update is in progress",
			aiProviderID,
			revision,
		)
	}
	return release, nil
}

func (h *Handler) ensureSessionAIProviderBinding(
	ctx context.Context,
	ss session.Service,
	s *model.Session,
) (model.AIProviderRuntimeBinding, error) {
	if s.AIProviderID != "" && s.AIProviderRevision != "" && s.AIProviderRuntimeKey != "" &&
		s.AIProviderDefinition.ACPProgram != "" {
		entry, found, err := h.aiProviderCatalog.Find(ctx, s.AIProviderID)
		if err != nil {
			return model.AIProviderRuntimeBinding{}, fmt.Errorf(
				"validate AIProviderID %q revision %q failed: %w",
				s.AIProviderID,
				s.AIProviderRevision,
				err,
			)
		}
		if !found {
			return model.AIProviderRuntimeBinding{}, fmt.Errorf(
				"AIProviderID %q revision %q cannot execute: AI Provider does not exist",
				s.AIProviderID,
				s.AIProviderRevision,
			)
		}
		if entry.Source == model.AIProviderCatalogSourceBuiltin && entry.Builtin != nil && entry.Builtin.Deprecated {
			return model.AIProviderRuntimeBinding{}, fmt.Errorf(
				"AIProviderID %q revision %q cannot execute: AI Provider is deprecated",
				s.AIProviderID,
				s.AIProviderRevision,
			)
		}
		if entry.Source == model.AIProviderCatalogSourceCustom &&
			(entry.Custom == nil || entry.Custom.Lifecycle != model.AIProviderLifecycleActive) {
			lifecycle := model.AIProviderLifecycle("")
			if entry.Custom != nil {
				lifecycle = entry.Custom.Lifecycle
			}
			return model.AIProviderRuntimeBinding{}, fmt.Errorf(
				"AIProviderID %q revision %q cannot execute: lifecycle=%q",
				s.AIProviderID,
				s.AIProviderRevision,
				lifecycle,
			)
		}
		binding := model.AIProviderRuntimeBinding{
			AIProviderID: s.AIProviderID,
			Revision:     s.AIProviderRevision,
			RuntimeKey:   s.AIProviderRuntimeKey,
			Definition:   s.AIProviderDefinition,
		}
		if err := registerAIProviderRuntimeBinding(binding); err != nil {
			return model.AIProviderRuntimeBinding{}, err
		}
		if err := h.ensureBindingAvailable(ctx, binding); err != nil {
			return model.AIProviderRuntimeBinding{}, err
		}
		return binding, nil
	}

	binding, found, err := h.aiProviderCatalog.ResolveLegacyBinding(ctx, s.Type)
	if err != nil {
		return model.AIProviderRuntimeBinding{}, fmt.Errorf(
			"migrate session %q AI Provider reference %q failed: %w",
			s.ID,
			s.Type,
			err,
		)
	}
	if !found {
		return model.AIProviderRuntimeBinding{}, fmt.Errorf(
			"session %q AI Provider reference %q cannot be resolved",
			s.ID,
			s.Type,
		)
	}
	entry, entryFound, entryErr := h.aiProviderCatalog.Find(ctx, binding.AIProviderID)
	if entryErr != nil {
		return model.AIProviderRuntimeBinding{}, fmt.Errorf(
			"validate migrated session %q AIProviderID %q failed: %w",
			s.ID,
			binding.AIProviderID,
			entryErr,
		)
	}
	if !entryFound {
		return model.AIProviderRuntimeBinding{}, fmt.Errorf(
			"session %q AIProviderID %q revision %q cannot execute: AI Provider does not exist",
			s.ID,
			binding.AIProviderID,
			binding.Revision,
		)
	}
	if entry.Source == model.AIProviderCatalogSourceBuiltin && entry.Builtin != nil && entry.Builtin.Deprecated {
		return model.AIProviderRuntimeBinding{}, fmt.Errorf(
			"session %q AIProviderID %q revision %q cannot execute: AI Provider is deprecated",
			s.ID,
			binding.AIProviderID,
			binding.Revision,
		)
	}
	if entry.Source == model.AIProviderCatalogSourceCustom &&
		(entry.Custom == nil || entry.Custom.Lifecycle != model.AIProviderLifecycleActive) {
		lifecycle := model.AIProviderLifecycle("")
		if entry.Custom != nil {
			lifecycle = entry.Custom.Lifecycle
		}
		return model.AIProviderRuntimeBinding{}, fmt.Errorf(
			"session %q AIProviderID %q revision %q cannot execute: lifecycle=%q",
			s.ID,
			binding.AIProviderID,
			binding.Revision,
			lifecycle,
		)
	}
	if err := ss.UpdateAIProviderBinding(s.ID, binding); err != nil {
		return model.AIProviderRuntimeBinding{}, fmt.Errorf(
			"persist session %q AIProviderID %q revision %q failed: %w",
			s.ID,
			binding.AIProviderID,
			binding.Revision,
			err,
		)
	}
	if err := registerAIProviderRuntimeBinding(binding); err != nil {
		return model.AIProviderRuntimeBinding{}, err
	}
	if err := h.ensureBindingAvailable(ctx, binding); err != nil {
		return model.AIProviderRuntimeBinding{}, err
	}
	return binding, nil
}

func registerAIProviderRuntimeBinding(binding model.AIProviderRuntimeBinding) error {
	if err := pkgacp.RegisterAIProviderRuntime(binding.RuntimeKey, pkgacp.RuntimeDefinition{
		Program: binding.Definition.ACPProgram,
		Args:    binding.Definition.ACPArgs,
		EnvKey:  binding.AIProviderID,
	}); err != nil {
		return fmt.Errorf(
			"register AIProviderID %q revision %q runtime failed: %w",
			binding.AIProviderID,
			binding.Revision,
			err,
		)
	}
	return nil
}

func (h *Handler) ensureBindingAvailable(ctx context.Context, binding model.AIProviderRuntimeBinding) error {
	if environmentID := executionEnvironment(ctx); environmentID != model.LocalEnvironmentID {
		return h.checkRemoteProvider(ctx, environmentID, binding.AIProviderID)
	}
	installed := (aiproviderinstall.Checker{}).Check(aiproviderinstall.Definition{
		Bin:        binding.Definition.Bin,
		ACPProgram: binding.Definition.ACPProgram,
	})
	if !installed.Installed {
		return fmt.Errorf(
			"AIProviderID %q revision %q is not installed: %s",
			binding.AIProviderID,
			binding.Revision,
			installed.Error,
		)
	}
	envVersion := h.settingsService.GetACPEnvVersion(binding.AIProviderID)
	if cached, matched := probe.CachedAIProviderValidation(binding.AIProviderID, binding.Revision, envVersion); matched {
		if cached.Success {
			if h.acpProbeCache.PersistPending() {
				if err := h.acpProbeCache.PersistNow(ctx); err != nil {
					return fmt.Errorf(
						"AIProviderID %q revision %q is available in memory but its ACP validation cache still cannot be persisted: %w",
						binding.AIProviderID,
						binding.Revision,
						err,
					)
				}
			}
			return nil
		}
		return fmt.Errorf(
			"AIProviderID %q revision %q is unavailable: %s",
			binding.AIProviderID,
			binding.Revision,
			cached.Error,
		)
	}
	result, err := probe.ValidateBinding(ctx, binding, envVersion, nil)
	persistErr := h.acpProbeCache.PersistNow(ctx)
	if err != nil {
		if persistErr != nil {
			err = errors.Join(err, fmt.Errorf("persist ACP validation result failed: %w", persistErr))
		}
		return fmt.Errorf(
			"AIProviderID %q revision %q validation failed: %w",
			binding.AIProviderID,
			binding.Revision,
			err,
		)
	}
	if !result.Success {
		return fmt.Errorf(
			"AIProviderID %q revision %q validation failed: %s",
			binding.AIProviderID,
			binding.Revision,
			result.Error,
		)
	}
	if persistErr != nil {
		return fmt.Errorf(
			"AIProviderID %q revision %q validation succeeded but persisting the result failed: %w",
			binding.AIProviderID,
			binding.Revision,
			persistErr,
		)
	}
	return nil
}
