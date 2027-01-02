import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useJobChat, type JobSnapshotIdentity } from '../hooks/useJobChat';
import { useChatExecutionEnvironments } from '../hooks/useChatExecutionEnvironments';
import { useAgentWorkdirs } from '../hooks/useAgentWorkdirs';
import { useManusDevice } from '../hooks/useManusDevice';
import { useTaskList } from '../hooks/useTaskList';
import type { RunningChatSession } from '../hooks/useChatSessionCards';
import { MessageList, type MessageListHandle, type TimelineViewState } from './MessageList';
import { JobSessionBar, SessionDestination } from './JobSessionBar';
import { MessageReplyPreview } from './MessageItem';
import { TimelineBackToBottom } from './TimelineBackToBottom';
import { ChatLoadingSkeleton } from './LoadingSkeleton';
import { ManusPanel } from './ManusPanel';
import { ChatInput } from './ChatInput';
import { ChatProviderCatalogStatus } from './ChatComposer';
import { ChatExecutionEnvironmentPicker } from './ChatExecutionEnvironmentPicker';
import { JobAgentControl } from './JobAgentControl';
import { StepOutline } from './StepOutline';
import { FileBrowser } from './FileBrowser';
import { AgentInstructionsEditor } from './AgentInstructionsEditor';
import { FormDialog } from './FormDialog';
import { AIProviderIdentityIcon } from './AIProviderIdentityIcon';
import { AgentAvatar } from './AgentAvatar';
import { BackButton } from './BackButton';
import { ErrorDisclosure } from './ErrorDisclosure';
import { SidebarToolRegistration } from './SidebarControls';
import { SophiaLogo } from './SophiaLogo';
import { TaskListDialog } from './TaskListDialog';
import { TerminalDialog } from './TerminalDialog';
import { MessageRoleEnum, MessageStatusEnum, type AIProviderInfo, type UserMessage, type FileAttachment, type AgentSummary } from '../types';
import { ServerClockProvider } from '../contexts/ServerClock';
import { registerAgentColors } from '../utils/agent';
import { flashChatBackground } from '../utils/chatTimelineScroll';
import { aiProviderConfigurationLabels, ensureAIProviderDisplays, invalidateAIProviderDisplays, modelDisplayName, peekAIProviderDisplay, useAIProviderDisplayVersion } from '../utils/aiProviderDisplay';
import { relinkACPThoughtLevels, setACPConfig, type ACPConfigState, type ACPConfigTarget } from '../utils/acpConfig';
import { findMessagePresetAIProvider, hasMessagePresetConfiguration, previewMessagePresetConfiguration, supportsMessagePresetModel, type MessagePreset } from '../utils/messagePresets';
import { useAuthPrincipal } from '../auth';
import { fetchChatAIProviderCatalog } from '../api/aiProviders';
import type { TerminalTarget } from '../types/terminal';
import type { SessionMessageTarget } from '../types/message';
import './JobChat.css';

const GraphRunProgress = lazy(() =>
  import('./GraphRunProgress').then((module) => ({ default: module.GraphRunProgress })),
);

// Must match the backend limit in backend/cmd/web/handler/job.go (jobTitleMaxLen).
const JOB_TITLE_MAX_LEN = 200;

function matchesAIProviderReference(aiProvider: AIProviderInfo, reference: string): boolean {
  const resolvedId = peekAIProviderDisplay(reference)?.aiProviderId;
  return aiProvider.type === reference || aiProvider.ai_provider_id === reference
    || (!!resolvedId && aiProvider.ai_provider_id === resolvedId);
}

function matchesAIProviderModel(aiProvider: AIProviderInfo, modelId: string): boolean {
  return aiProvider.model_id === modelId || !!aiProvider.models?.availableModels.some((model) => model.modelId === modelId);
}

interface JobChatProps {
  existingJobId: string;
  initialMessage?: string | null;
  initialMessageClientId?: string;
  initialImageUrls?: string[];
  initialFileAttachments?: FileAttachment[];
  initialWorkdir?: string;
  initialEnvironmentId?: string;
  initialSessionId?: string;
  messageTarget?: SessionMessageTarget;
  homeSession?: RunningChatSession;
  initialModelId?: string;
  initialAIProviderType?: string;
  initialAcpThoughtLevel?: string;
  environmentRefreshKey?: number;
  agentId?: string;
  agentTitle?: string;
  shareToken?: string;
  isReadonly?: boolean;
  onBack?: () => void;
  onJobLoaded?: (jobId: string, job: JobSnapshotIdentity) => boolean | void;
  onInitialMessageAccepted?: (clientMessageId: string) => void;
  onSelectJob?: (jobId: string, agentId?: string) => void;
  onDeleteJob?: (jobId: string) => void;
  onStartNewChat?: () => void;
  /** Open another agent's home from the agent picker. */
  onSwitchAgentChat?: (ws: AgentSummary) => void;
  /** Fired when the existing Job 404s on /job/:id (deleted or never
   *  existed). Lets the parent clear the stale jobId from URL + state and
   *  route the user back to the agent home. */
  onJobNotFound?: (jobId: string, detail: string) => void;
}

export function JobChat(props: JobChatProps) {
  const { existingJobId, initialMessage, initialMessageClientId, initialImageUrls, initialFileAttachments, initialWorkdir, initialEnvironmentId, initialSessionId, initialModelId, initialAIProviderType, initialAcpThoughtLevel, agentId, agentTitle, shareToken, isReadonly, onBack, onJobLoaded, onInitialMessageAccepted, onSelectJob, onDeleteJob, onStartNewChat, onSwitchAgentChat, onJobNotFound } = props;
  const { messageTarget, homeSession } = props;
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const canOpenTaskList = !isReadonly && !!onSelectJob && (principal?.permissions.includes('job.read') ?? false);
  const taskList = useTaskList(canOpenTaskList);
  const canExecuteJobs = !isReadonly && (principal?.permissions.includes('job.execute') ?? false);
  const canManageJobs = !isReadonly && (principal?.permissions.includes('job.manage') ?? false);
  const canShareJobs = !isReadonly && (principal?.permissions.includes('job.share') ?? false);
  const canReadAIProviders = !isReadonly && (principal?.permissions.includes('ai-provider.read') ?? false);
  const canReadConfig = !isReadonly && (principal?.permissions.includes('config.read') ?? false);
  const canReadFiles = !isReadonly && (principal?.permissions.includes('file.read') ?? false);
  const canReadAgents = !isReadonly && (principal?.permissions.includes('agent.read') ?? false);
  const canReadStats = !isReadonly && (principal?.permissions.includes('stats.read') ?? false);
  const canOpenTerminal = !isReadonly && !!existingJobId && (principal?.permissions.includes('terminal.open') ?? false);
  const [terminalTarget, setTerminalTarget] = useState<TerminalTarget>();

  // The home page already has the complete user message before this page
  // mounts. Seed it into chat state immediately instead of making the bubble
  // wait for job hydration, AI Provider refresh and SSE readiness.
  const [initialUserMessage] = useState<UserMessage | undefined>(() => {
    if (!initialMessage) return undefined;
    const id = initialMessageClientId
      ?? crypto.randomUUID?.()
      ?? `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    return {
      id,
      role: MessageRoleEnum.USER,
      content: initialMessage,
      createdAt: Date.now(),
      status: MessageStatusEnum.Finished,
      clientMessageId: id,
      pending: true,
      deliveryStatus: 'sending',
      imageUrls: initialImageUrls?.length ? initialImageUrls : undefined,
      fileAttachments: initialFileAttachments?.length ? initialFileAttachments : undefined,
    };
  });

  const {
    jobId,
    jobTitle,
    jobAgent,
    setJobTitle,
    jobShareToken: initialShareToken,
    jobShareShowAgentName: initialShareShowAgentName,
    publicAgentName,
    messages,
    allMessages,
    sessionView,
    loadSessionLabel,
    timelineRunning,
    latestSessionId,
    isLoading,
    isLoadingHistory,
    hasMoreEarlierMessages,
    backendPhase,
    manusRevision,
    error,
    titleGenerationError,
    clearTitleGenerationError,
    sessionModelId: latestSessionModelId,
    sessionType,
    jobInitialAIProviderId,
    jobInitialACPMode,
    sessionACPThoughtLevel: latestSessionACPThoughtLevel,
    roundStartedAt,
    roundFinishedAt,
    lastJobFinishedAt,
    sessionWorkdir,
    jobEnvironmentId: loadedEnvironmentId,
    isGraph,
    graphRunId,
    graphRunStatusSnapshot,
    graphStreamError,
    applyGraphRunStatusSnapshot,
    graphSessionStatus,
    graphSessions,
    activeSessionId,
    timelineSessionId,
    setActiveSessionId,
    graphSessionLoadError,
    retryGraphSessionLoad,
    endedSessionIds,
    loadedSessionIds,
    sendMessage,
    queueMessage,
    cancelQueuedMessage,
    queuedMessages,
    messageQueueLoaded,
    messageQueuePaused,
    messageQueuePauseReason,
    continueMessageQueue,
    stopGeneration,
    clearMessages,
    loadEarlierMessages,
    eventsReady,
    getSessionMeta,
    getServerNow,
  } = useJobChat({
    existingJobId, initialSessionId, messageTarget,
    shareToken, initialUserMessage, onJobLoaded, onJobNotFound,
  });

  const [aiProviders, setAIProviders] = useState<AIProviderInfo[]>([]);
  const [draftAIProviderId, setDraftAIProviderId] = useState<string | null>(null);
  const [providerCatalogRetry, retryProviderCatalog] = useState(0);
  const [providerCatalogResult, setProviderCatalogResult] = useState<{ request: object; error?: string }>();
  const [workdir, setWorkdir] = useState(initialWorkdir || '');
  const jobEnvironmentId = loadedEnvironmentId || initialEnvironmentId;
  const [draftEnvironment, setDraftEnvironment] = useState<string>();
  const [allAgents, setAllAgents] = useState<AgentSummary[]>([]);
  const agent = allAgents.find(item => item.id === (jobAgent?.id || agentId));
  const defaultEnvironmentId = agent ? agent.environmentId || 'local' : jobEnvironmentId || 'local';
  const composerEnvironmentId = draftEnvironment ?? jobEnvironmentId;
  const changingEnvironment = composerEnvironmentId !== jobEnvironmentId;
  const dynamicOverride = changingEnvironment && !!agent?.workdirTemplate;
  const resolvedWorkdirs = useAgentWorkdirs(dynamicOverride && canExecuteJobs ? composerEnvironmentId : undefined, [agent], props.environmentRefreshKey);
  const resolvedWorkdir = agent ? resolvedWorkdirs[agent.id] : undefined;
  const composerWorkdir = dynamicOverride
    ? resolvedWorkdir?.workdir ?? ''
    : (changingEnvironment && composerEnvironmentId === defaultEnvironmentId ? agent?.workdir : undefined) || workdir;
  const missingDynamicWorkdir = dynamicOverride && !composerWorkdir;
  const providerEnvironment = composerEnvironmentId || 'local';
  const providerCatalogRequest = useMemo(() => ({
    environmentId: composerEnvironmentId, jobId: existingJobId, retry: providerCatalogRetry,
  }), [composerEnvironmentId, existingJobId, providerCatalogRetry]);
  const currentProviderCatalog = providerCatalogResult?.request === providerCatalogRequest ? providerCatalogResult : undefined;
  const providerCatalogError = currentProviderCatalog?.error;
  const aiProviderListLoaded = !!currentProviderCatalog && providerCatalogError === undefined;
  const providerCatalogUnavailable = canReadAIProviders && !aiProviderListLoaded;
  const { environments, error: environmentError } = useChatExecutionEnvironments(!isReadonly && !!principal, props.environmentRefreshKey);
  const [hasUserSelected, setHasUserSelected] = useState(false);
  const [hasUserSelectedThoughtLevel, setHasUserSelectedThoughtLevel] = useState(false);
  const [acpConfigError, setAcpConfigError] = useState<string | null>(null);
  const [changingACPConfiguration, setChangingACPConfiguration] = useState(false);
  const [initialAIProviderRefreshPending, setInitialAIProviderRefreshPending] = useState(false);
  const linkedModelsByProvider = useRef(new Map<string, string>());
  const [jobEnable, setJobEnable] = useState(false);

  useAIProviderDisplayVersion();
  const availableAIProviders = useMemo(() => aiProviders.filter((a) => a.available !== false), [aiProviders]);
  const activeGraphSessionMeta = isGraph && activeSessionId ? getSessionMeta(activeSessionId) : null;
  const sessionModelId = isGraph ? activeGraphSessionMeta?.modelId ?? null : latestSessionModelId;
  const sessionACPThoughtLevel = isGraph ? activeGraphSessionMeta?.acpThoughtLevel ?? null : latestSessionACPThoughtLevel;
  // A recorded provider takes precedence because model IDs may be shared across providers.
  const activeAIProviderReference = isGraph
    ? activeGraphSessionMeta?.type
    : sessionType || jobInitialAIProviderId || initialAIProviderType;
  const canChooseAIProvider = canExecuteJobs && !isGraph;
  const draftMatchesSession = !changingEnvironment && !!draftAIProviderId && !!sessionType
    && (draftAIProviderId === sessionType || aiProviders.some((provider) =>
      provider.ai_provider_id === draftAIProviderId && matchesAIProviderReference(provider, sessionType)));
  const draftAIProvider = canChooseAIProvider && !draftMatchesSession ? draftAIProviderId : null;
  const selectedAIProviderIndex = (() => {
    if (!aiProviderListLoaded) return -1;
    if (draftAIProvider) {
      return aiProviders.findIndex((a) => matchesAIProviderReference(a, draftAIProvider));
    }
    if (changingEnvironment) {
      const preferred = availableAIProviders.find(provider =>
        (activeAIProviderReference && matchesAIProviderReference(provider, activeAIProviderReference)) ||
        (agent?.defaultAIProvider && matchesAIProviderReference(provider, agent.defaultAIProvider)));
      const available = preferred ?? availableAIProviders[0];
      return available ? aiProviders.indexOf(available) : -1;
    }
    if (activeAIProviderReference) {
      return aiProviders.findIndex((a) => matchesAIProviderReference(a, activeAIProviderReference));
    }
    const legacyModelId = sessionModelId || initialModelId;
    const legacyAIProvider = (legacyModelId && availableAIProviders.find((a) => matchesAIProviderModel(a, legacyModelId)))
      || (isGraph ? undefined : availableAIProviders[0]);
    return legacyAIProvider ? aiProviders.indexOf(legacyAIProvider) : -1;
  })();
  const selectedAIProvider = aiProviders[selectedAIProviderIndex] ?? null;
  const canSwitchAIProvider = canChooseAIProvider && !isLoadingHistory && availableAIProviders.some((a) => a !== selectedAIProvider);
  const usesSessionConfiguration = !changingEnvironment && (!draftAIProvider || (!!selectedAIProvider && !!activeAIProviderReference
    && matchesAIProviderReference(selectedAIProvider, activeAIProviderReference)));
  const aiProviderSendDisabled = !selectedAIProvider || selectedAIProvider.available === false;
  const latestSessionMeta = latestSessionId ? getSessionMeta(latestSessionId) : null;
  const agentDefaultManusMode = selectedAIProvider && agent?.defaultAIProvider &&
    matchesAIProviderReference(selectedAIProvider, agent.defaultAIProvider)
    ? agent.defaultAcpMode : undefined;
  const manusDevice = useManusDevice(
    canChooseAIProvider && !aiProviderSendDisabled ? selectedAIProvider : null,
    JSON.stringify([existingJobId, providerEnvironment]),
    usesSessionConfiguration ? {
      modeId: latestSessionId ? latestSessionMeta?.acpMode : jobInitialACPMode,
      name: latestSessionMeta?.manusEnvironment,
    } : (agentDefaultManusMode ? { defaultModeId: agentDefaultManusMode } : undefined),
  );
  const outgoingManusMode = usesSessionConfiguration ? manusDevice?.draftModeId : (manusDevice?.value ?? agentDefaultManusMode);
  const usageAIProviderType = canReadAIProviders && aiProviderListLoaded
    ? selectedAIProvider?.type ?? activeAIProviderReference ?? undefined : undefined;
  const aiProviderEffectiveModelId = selectedAIProvider ? (selectedAIProvider.models?.currentModelId || selectedAIProvider.model_id) : null;
  const effectiveModelId = hasUserSelected || !usesSessionConfiguration
    ? aiProviderEffectiveModelId
    : sessionModelId ?? aiProviderEffectiveModelId;
  const selectedThoughtLevelId = selectedAIProvider?.thoughtLevels?.currentThoughtLevelId;
  const effectiveThoughtLevelId = hasUserSelectedThoughtLevel || !usesSessionConfiguration
    ? selectedThoughtLevelId
    : sessionACPThoughtLevel ?? selectedThoughtLevelId;
  const linkedModelKey = `${providerEnvironment}::${selectedAIProvider?.type}`;
  const canLinkThoughtLevels = canExecuteJobs && !aiProviderSendDisabled && (!isLoadingHistory || !!initialMessage)
    && !!selectedAIProvider?.models?.availableModels.some(model => model.modelId === effectiveModelId);
  const loadingThoughtLevels = canLinkThoughtLevels && (initialAIProviderRefreshPending
    || (!changingACPConfiguration && linkedModelsByProvider.current.get(linkedModelKey) !== effectiveModelId));
  const configurationPending = changingACPConfiguration || loadingThoughtLevels
    || (canChooseAIProvider && (isLoadingHistory || !aiProviderListLoaded));

  const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
  const [instructionsEditorOpen, setInstructionsEditorOpen] = useState(false);
  // Step outline panel (right side): lists thinking / tool-call / assistant
  // steps with per-step duration; clicking a row scrolls the bubble into view.
  const [outlineOpen, setOutlineOpen] = useState(false);
  // Agents list for the Agent-tag dropdown in the footer. Fetched once
  // when the chat page mounts (outside readonly share mode). Kept in state so
  // newly-created agents show up after a Settings-dialog refresh.
  useEffect(() => {
    if (!canReadAgents) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/v1/agent/list');
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        const list = (data?.agents || []) as AgentSummary[];
        registerAgentColors(list);
        setAllAgents(list);
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, [canReadAgents]);
  // Patch the agents list on the fly when Settings edits / deletes a
  // agent. Avoids stale titles in the footer dropdown.
  useEffect(() => {
    if (isReadonly) return;
    const onUpdated = (e: Event) => {
      const ws = (e as CustomEvent).detail as AgentSummary | null;
      if (!ws?.id) return;
      registerAgentColors([ws]);
      setAllAgents((prev) => {
        const idx = prev.findIndex((w) => w.id === ws.id);
        if (idx < 0) return [...prev, ws];
        const next = prev.slice();
        next[idx] = { ...next[idx], ...ws };
        return next;
      });
    };
    const onDeleted = (e: Event) => {
      const detail = (e as CustomEvent).detail as { id?: string } | null;
      if (!detail?.id) return;
      setAllAgents((prev) => prev.filter((w) => w.id !== detail.id));
    };
    window.addEventListener('quartet:agent-updated', onUpdated);
    window.addEventListener('quartet:agent-deleted', onDeleted);
    return () => {
      window.removeEventListener('quartet:agent-updated', onUpdated);
      window.removeEventListener('quartet:agent-deleted', onDeleted);
    };
  }, [isReadonly]);
  const [userAvatarUrl, setUserAvatarUrl] = useState('');
  const [jobShareToken, setJobShareToken] = useState<string | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const [shareSettingsOpen, setShareSettingsOpen] = useState(false);
  const [shareShowAgentName, setShareShowAgentName] = useState(false);
  const [shareSettingsSaving, setShareSettingsSaving] = useState(false);
  const [shareSettingsError, setShareSettingsError] = useState<string | null>(null);
  const shareDescriptionId = useId();
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editingTitleValue, setEditingTitleValue] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const [titleEditError, setTitleEditError] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const initialMessageSent = useRef(false);
  const [initialDispatchPending, setInitialDispatchPending] = useState(!!initialMessage);
  // Failure exit for the home-page first-message handoff: when the AI Provider list
  // can never yield a selected AI Provider (fetch failed / no AI Providers configured) the
  // dispatch effect below can never run, so surface the cause and release the
  // composer instead of leaving it disabled forever. Stored as an i18n key +
  // params so the banner re-translates on language switch.
  const [aiProviderListError, setAIProviderListError] = useState<{ key: string; params?: Record<string, string> } | null>(null);

  // Sync share token from loaded job data
  useEffect(() => {
    if (initialShareToken) setJobShareToken(initialShareToken);
  }, [initialShareToken]);
  useEffect(() => {
    setShareShowAgentName(initialShareShowAgentName);
  }, [initialShareShowAgentName]);

  // Update document title based on job title or first user message
  useEffect(() => {
    if (jobTitle) {
      const short = jobTitle.length > 50 ? jobTitle.slice(0, 50) + '...' : jobTitle;
      document.title = `${short} - Sophia`;
    } else {
      const firstUserMsg = allMessages.find((m) => m.role === 'user');
      if (firstUserMsg?.content) {
        const text = firstUserMsg.content.trim();
        const short = text.length > 50 ? text.slice(0, 50) + '...' : text;
        document.title = `${short} - Sophia`;
      } else {
        document.title = 'Chat - Sophia';
      }
    }
  }, [allMessages, jobTitle]);

  useEffect(() => {
    if (!canReadConfig) return;
    fetch('/api/v1/config/settings/get')
      .then((res) => res.json())
      .then((data) => {
        if (data?.code === 0 && data.settings?.avatar_url) {
          setUserAvatarUrl(data.settings.avatar_url);
        }
      })
      .catch(() => {});
  }, [canReadConfig]);

  useEffect(() => {
    if (!canReadAIProviders) {
      setAIProviders([]);
      setProviderCatalogResult(undefined);
      setJobEnable(false);
      setInitialAIProviderRefreshPending(false);
      return;
    }
    if (!providerCatalogRequest.environmentId && providerCatalogRequest.jobId) return;
    const controller = new AbortController();
    void fetchChatAIProviderCatalog(providerCatalogRequest.environmentId, controller.signal).then(({ aiProviders: list, jobEnable: je }) => {
      if (controller.signal.aborted) return;
      setProviderCatalogResult({ request: providerCatalogRequest });
      setInitialAIProviderRefreshPending(false);
      if (initialMessage && !list.some((a) => a.available !== false) && !initialMessageSent.current) {
        setInitialDispatchPending(false);
        setAIProviderListError({ key: 'chat.noAIProvidersAvailable' });
      } else {
        setAIProviderListError(null);
      }
      // Apply the model and thought level selected on the home page.
      let finalList = list;
      if (initialModelId || initialAcpThoughtLevel) {
        finalList = list.map((aiProvider) => {
          // Identify the target AI Provider by type when a specific ACP AI Provider is
          // known (model id can collide across ACP AI Providers); otherwise fall back
          // to model id.
          const isTarget = initialAIProviderType
            ? matchesAIProviderReference(aiProvider, initialAIProviderType)
            : !!initialModelId && matchesAIProviderModel(aiProvider, initialModelId);
          if (!isTarget) return aiProvider;
          let updated = aiProvider;
          if (initialModelId && updated.models && updated.models.availableModels.some((m) => m.modelId === initialModelId) && updated.models.currentModelId !== initialModelId) {
            updated = { ...updated, models: { ...updated.models, currentModelId: initialModelId } };
          }
          if (initialAcpThoughtLevel && updated.thoughtLevels && updated.thoughtLevels.currentThoughtLevelId !== initialAcpThoughtLevel) {
            updated = { ...updated, thoughtLevels: { ...updated.thoughtLevels, currentThoughtLevelId: initialAcpThoughtLevel } };
          }
          return updated;
        });
      }

      linkedModelsByProvider.current.clear();
      setAIProviders(finalList);
      setJobEnable(je);
      if (!initialMessage || initialMessageSent.current) return;

      const selected = initialAIProviderType
        ? finalList.find((a) => matchesAIProviderReference(a, initialAIProviderType))
        : finalList.find((a) => a.available !== false && !!initialModelId && matchesAIProviderModel(a, initialModelId))
          ?? finalList.find((a) => a.available !== false);
      const selectedModelId = selected?.models?.currentModelId;
      if (!selected || selected.available === false || !selectedModelId || providerEnvironment !== 'local') return;

      linkedModelsByProvider.current.set(`${providerEnvironment}::${selected.type}`, selectedModelId);
      setInitialAIProviderRefreshPending(true);
      void relinkACPThoughtLevels(selected.type, selectedModelId).then((state) => {
        if (controller.signal.aborted) return;
        let thoughtLevels = state;
        if (initialAcpThoughtLevel && thoughtLevels.availableThoughtLevels.some((level) => level.id === initialAcpThoughtLevel)) {
          thoughtLevels = { ...thoughtLevels, currentThoughtLevelId: initialAcpThoughtLevel };
        }
        setAIProviders((prev) => prev.map((aiProvider) =>
          aiProvider.type === selected.type && aiProvider.models?.currentModelId === selectedModelId
            ? { ...aiProvider, thoughtLevels }
            : aiProvider
        ));
      }).catch((err) => {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setAcpConfigError(msg);
        setAIProviders(current => current.map(provider => provider.type === selected.type
          ? { ...provider, thoughtLevels: undefined } : provider));
        console.error('[JobChat] refresh initial ACP thought levels failed:', err);
      }).finally(() => {
        if (!controller.signal.aborted) setInitialAIProviderRefreshPending(false);
      });
    }).catch(error => {
      if (controller.signal.aborted) return;
      const detail = error instanceof Error ? error.message : String(error);
      setProviderCatalogResult({ request: providerCatalogRequest, error: detail });
      setAIProviders([]);
      setJobEnable(false);
      setInitialAIProviderRefreshPending(false);
      if (initialMessage && !initialMessageSent.current) {
        setInitialDispatchPending(false);
        setAIProviderListError({ key: 'chat.loadAIProvidersFailed', params: { error: detail } });
      }
    });
    return () => controller.abort();
  }, [canReadAIProviders, initialMessage, initialAIProviderType, initialModelId, initialAcpThoughtLevel, providerCatalogRequest, providerEnvironment]);

  useEffect(() => {
    if (sessionWorkdir) setWorkdir(sessionWorkdir);
  }, [sessionWorkdir]);

  useEffect(() => {
    if (!sessionModelId && !sessionACPThoughtLevel) return;
    if (aiProviderSendDisabled || !usesSessionConfiguration) return;

    setAIProviders((prev) => prev.map((aiProvider, idx) => {
      if (idx !== selectedAIProviderIndex) return aiProvider;

      let updated = aiProvider;
      if (!hasUserSelected && sessionModelId && updated.models && updated.models.availableModels.some((m) => m.modelId === sessionModelId) && updated.models.currentModelId !== sessionModelId) {
        updated = { ...updated, models: { ...updated.models, currentModelId: sessionModelId } };
      }
      if (!hasUserSelectedThoughtLevel && sessionACPThoughtLevel && updated.thoughtLevels && updated.thoughtLevels.currentThoughtLevelId !== sessionACPThoughtLevel) {
        updated = { ...updated, thoughtLevels: { ...updated.thoughtLevels, currentThoughtLevelId: sessionACPThoughtLevel } };
      }
      return updated;
    }));
  }, [sessionModelId, sessionACPThoughtLevel, activeAIProviderReference, aiProviderSendDisabled, selectedAIProviderIndex, hasUserSelected, hasUserSelectedThoughtLevel, usesSessionConfiguration]);

  const headerTitle = jobTitle || allMessages.find((message) => message.role === 'user')?.content?.trim() || 'Sophia';

  // Existing jobs learn their real AI Provider/model from session history after the
  // AI Provider list has already loaded. Refresh that concrete pair once as soon as
  // it becomes selected so ChatInput never combines a restored model with the
  // probe cache's thought-level list from another model.
  useEffect(() => {
    const modelId = effectiveModelId;
    if (!canLinkThoughtLevels || !modelId || !selectedAIProvider || changingACPConfiguration
      || linkedModelsByProvider.current.get(linkedModelKey) === modelId) return;

    let cancelled = false;
    void relinkACPThoughtLevels(selectedAIProvider.type, modelId, composerEnvironmentId).then((state) => {
      if (cancelled) return;
      linkedModelsByProvider.current.set(linkedModelKey, modelId);
      const preferred = hasUserSelectedThoughtLevel
        ? selectedAIProvider.thoughtLevels?.currentThoughtLevelId
        : usesSessionConfiguration ? sessionACPThoughtLevel || initialAcpThoughtLevel : undefined;
      const thoughtLevels = preferred && state.availableThoughtLevels.some((level) => level.id === preferred)
        ? { ...state, currentThoughtLevelId: preferred }
        : state;
      setAIProviders((prev) => prev.map((aiProvider) =>
        aiProvider.type === selectedAIProvider.type
          ? {
              ...aiProvider,
              models: aiProvider.models ? { ...aiProvider.models, currentModelId: modelId } : aiProvider.models,
              thoughtLevels,
            }
          : aiProvider
      ));
    }).catch((err) => {
      if (cancelled) return;
      linkedModelsByProvider.current.set(linkedModelKey, modelId);
      setAIProviders(current => current.map(provider => provider.type === selectedAIProvider.type
        ? { ...provider, thoughtLevels: undefined } : provider));
      const msg = err instanceof Error ? err.message : String(err);
      setAcpConfigError(current => current ?? msg);
      console.error('[JobChat] refresh restored ACP thought levels failed:', err);
    });
    return () => {
      cancelled = true;
    };
  }, [
    effectiveModelId,
    hasUserSelectedThoughtLevel,
    initialAcpThoughtLevel,
    composerEnvironmentId,
    linkedModelKey,
    canLinkThoughtLevels,
    changingACPConfiguration,
    selectedAIProvider,
    sessionACPThoughtLevel,
    usesSessionConfiguration,
  ]);

  // History must keep rendering after an AI Provider is renamed or deleted, so when
  // the current AI Provider list cannot resolve the session's reference (type /
  // legacy serve command) we consult the retained catalog records through the
  // aiProviderDisplay cache: deleted custom AI 提供商 render with a「（已删除）」
  // suffix and unresolvable references render as「未知 AI 提供商」. In share mode
  // the cache is primed by the public responses' AI Providers maps; privately the
  // batch resolve endpoint fills it (see the effect below).
  const resolveAIProviderForSession = useCallback((sessionId = timelineSessionId): {
    iconUrl?: string;
    displayName?: string;
    deleted?: boolean;
    unknown?: boolean;
    modelName?: string;
    thoughtLevelName?: string;
    isShell?: boolean;
  } => {
    const meta = sessionId ? getSessionMeta(sessionId) : null;
    const currentId = isGraph ? timelineSessionId : latestSessionId;
    const isCurrentSession = !currentId || sessionId === currentId;
    const useInitialConfiguration = !meta && isCurrentSession && !isGraph && !isReadonly && usesSessionConfiguration;
    const modelId = (useInitialConfiguration ? effectiveModelId || initialModelId : meta?.modelId)?.trim() || undefined;
    const thoughtLevelId = (useInitialConfiguration
      ? (hasUserSelectedThoughtLevel ? selectedThoughtLevelId : sessionACPThoughtLevel || initialAcpThoughtLevel || selectedThoughtLevelId)
      : meta?.acpThoughtLevel)?.trim() || undefined;
    const ref = meta?.type || (isCurrentSession ? activeAIProviderReference : null);
    if (ref === 'shell') return { displayName: 'Shell', isShell: true };
    // Very old sessions only recorded a model ID.
    const matched = ref
      ? aiProviders.find((a) => matchesAIProviderReference(a, ref))
      : (modelId ? aiProviders.find((a) => matchesAIProviderModel(a, modelId)) : undefined)
        ?? (isCurrentSession ? selectedAIProvider : undefined);
    const configuration = aiProviderConfigurationLabels(matched, modelId, thoughtLevelId);
    if (matched) {
      return { iconUrl: matched.icon_url, displayName: matched.display_name, ...configuration };
    }
    if (ref) {
      const info = peekAIProviderDisplay(ref);
      if (info) {
        return {
          iconUrl: info.iconUrl || undefined,
          displayName: info.deleted ? t('chat.aiProviderDeletedName', { name: info.displayName }) : info.displayName,
          deleted: info.deleted,
          ...configuration,
        };
      }
      if (info === null) {
        return { displayName: t('chat.unknownAIProvider'), unknown: true, ...configuration };
      }
      return { displayName: ref, ...configuration };
    }
    return configuration;
  }, [
    timelineSessionId, latestSessionId, getSessionMeta, isGraph, isReadonly, effectiveModelId, initialModelId, hasUserSelectedThoughtLevel,
    selectedThoughtLevelId, sessionACPThoughtLevel, initialAcpThoughtLevel, activeAIProviderReference, aiProviders, selectedAIProvider, t, usesSessionConfiguration,
  ]);
  const publicAIProviderIdentity = isReadonly ? resolveAIProviderForSession(activeSessionId || undefined) : null;

  const loadGraphSessionLabel = useCallback(async (id: string) => {
    await loadSessionLabel(id);
    const ref = getSessionMeta(id)?.type;
    if (canReadAIProviders && ref && ref !== 'shell' && !aiProviders.some((provider) => matchesAIProviderReference(provider, ref))) {
      ensureAIProviderDisplays([ref]);
    }
  }, [loadSessionLabel, getSessionMeta, canReadAIProviders, aiProviders]);

  const resolveHandoffProvider = (reference: string) => {
    const provider = aiProviders.find((item) => matchesAIProviderReference(item, reference));
    if (provider) return { displayName: provider.display_name, iconUrl: provider.icon_url };
    const info = peekAIProviderDisplay(reference);
    return {
      displayName: info?.displayName || t('chat.unknownAIProvider'),
      iconUrl: info?.iconUrl,
    };
  };
  useEffect(() => {
    if (draftMatchesSession) setDraftAIProviderId(null);
  }, [draftMatchesSession]);

  useEffect(() => {
    if (shareToken) return;
    const refresh = (event: Event) => {
      const aiProviderID = (event as CustomEvent<{ aiProviderId?: string }>).detail?.aiProviderId;
      invalidateAIProviderDisplays(aiProviderID ? [aiProviderID] : undefined);
      ensureAIProviderDisplays([activeAIProviderReference], true);
    };
    window.addEventListener('quartet:ai-provider-catalog-changed', refresh);
    return () => window.removeEventListener('quartet:ai-provider-catalog-changed', refresh);
  }, [activeAIProviderReference, shareToken]);

  // Schedule resolution for every historical AI Provider reference visible on this
  // page that the current AI Provider list cannot resolve. Share mode never calls
  // the private endpoint — its cache is primed by the public payloads.
  //
  // Not forced: this effect re-runs on every `messages` change (i.e. every SSE
  // delta), and forcing would re-POST each time — whose completion notifies
  // the display cache, re-renders, and runs the effect again. The
  // catalog-changed handler above is the path that must bypass the cache, and
  // it already invalidates the affected ids before asking.
  useEffect(() => {
    if (shareToken) return;
    const listed = new Set(aiProviders.flatMap((a) => [a.type, a.ai_provider_id]));
    const refs: string[] = [];
    if (activeAIProviderReference && !listed.has(activeAIProviderReference)) refs.push(activeAIProviderReference);
    for (const message of messages) {
      if (message.role === MessageRoleEnum.USER && message.providerHandoff) {
        const { fromAIProviderId, toAIProviderId } = message.providerHandoff;
        if (!listed.has(fromAIProviderId)) refs.push(fromAIProviderId);
        if (!listed.has(toAIProviderId)) refs.push(toAIProviderId);
      }
      if (!message.sessionId) continue;
      const type = getSessionMeta(message.sessionId)?.type;
      if (type && !listed.has(type)) refs.push(type);
    }
    ensureAIProviderDisplays(refs);
  }, [shareToken, aiProviders, activeAIProviderReference, messages, getSessionMeta]);

  const activeAIProviderInfo = peekAIProviderDisplay(activeAIProviderReference);
  const activeAIProviderBlock: 'deleted' | 'unknown' | null = (() => {
    if (isReadonly || changingEnvironment || selectedAIProvider || !activeAIProviderReference || activeAIProviderReference === 'shell') return null;
    if (activeAIProviderInfo?.deleted) return 'deleted';
    return activeAIProviderInfo === null ? 'unknown' : null;
  })();
  const activeAIProviderBlockHint = activeAIProviderBlock && !canSwitchAIProvider
    ? t(activeAIProviderBlock === 'deleted' ? 'chat.aiProviderDeletedHint' : 'chat.aiProviderUnknownHint')
    : undefined;
  const aiProviderUnavailable = aiProviderListLoaded && aiProviderSendDisabled
    && (!isGraph || (!!activeAIProviderReference && activeAIProviderReference !== 'shell'));
  const activeAIProviderName = selectedAIProvider?.display_name || activeAIProviderInfo?.displayName || activeAIProviderReference;
  const aiProviderLabel = activeAIProviderBlock === 'deleted'
    ? t('chat.aiProviderDeletedName', { name: activeAIProviderName })
    : activeAIProviderBlock === 'unknown'
      ? t('chat.unknownAIProvider')
      : aiProviderUnavailable
        ? (activeAIProviderName ? t('chat.aiProviderUnavailableName', { name: activeAIProviderName }) : t('chat.aiProviderUnavailable'))
        : undefined;

  const handleSelectAIProvider = (index: number) => {
    const provider = aiProviders[index];
    if (!provider || provider.available === false || provider === selectedAIProvider) return;
    setDraftAIProviderId(!changingEnvironment && activeAIProviderReference && matchesAIProviderReference(provider, activeAIProviderReference)
      ? null : provider.ai_provider_id || provider.type);
    setHasUserSelected(false);
    setHasUserSelectedThoughtLevel(false);
    setAcpConfigError(null);
  };

  const handleApplyPreset = async (preset: MessagePreset) => {
    if (!hasMessagePresetConfiguration(preset) || changingACPConfiguration) return;
    const currentProviderId = selectedAIProvider?.ai_provider_id || selectedAIProvider?.type || draftAIProvider ||
      (changingEnvironment ? undefined : activeAIProviderInfo?.aiProviderId || activeAIProviderReference);
    if (currentProviderId === 'manus') return;
    const provider = preset.aiProviderId
      ? findMessagePresetAIProvider(availableAIProviders, preset.aiProviderId)
      : selectedAIProvider;
    if (!provider || provider.available === false) {
      setAcpConfigError(t('chat.presetProviderUnavailable', { id: preset.aiProviderId || t('groupChat.provider') }));
      return;
    }
    if (preset.modelId && !supportsMessagePresetModel(provider, preset.modelId)) {
      setAcpConfigError(t('chat.presetModelUnavailable', { id: modelDisplayName(preset.modelId), provider: provider.display_name || provider.type }));
      return;
    }
    const previousModel = effectiveModelId || '';
    const modelId = preset.modelId || (supportsMessagePresetModel(provider, previousModel) ? previousModel : '') ||
      provider.models?.currentModelId || provider.model_id || provider.models?.availableModels[0]?.modelId || '';
    if (preset.thoughtLevel && !modelId) {
      setAcpConfigError(t('chat.presetThoughtLevelNeedsModel', { id: preset.thoughtLevel }));
      return;
    }
    setAcpConfigError(null);
    if (provider === selectedAIProvider && modelId === previousModel && !preset.thoughtLevel) return;

    setChangingACPConfiguration(true);
    try {
      const configuration = await previewMessagePresetConfiguration(provider, modelId, preset.thoughtLevel, effectiveThoughtLevelId, composerEnvironmentId);
      const providerId = provider.ai_provider_id || provider.type;
      if (modelId) linkedModelsByProvider.current.set(`${providerEnvironment}::${provider.type}`, modelId);
      setAIProviders((prev) => prev.map(item =>
        (item.ai_provider_id || item.type) === providerId ? { ...item, ...configuration } : item
      ));
      setDraftAIProviderId(providerId);
      setHasUserSelected(true);
      setHasUserSelectedThoughtLevel(true);
    } catch (error) {
      setAcpConfigError(error instanceof Error ? error.message : String(error));
    } finally {
      setChangingACPConfiguration(false);
    }
  };

  const configurationSessionId = usesSessionConfiguration && !isLoading ? (isGraph ? timelineSessionId : latestSessionId) : undefined;

  // applyACPConfig pushes a live-config switch to the backend and merges the
  // refreshed selector lists back into the selected AI Provider. When a session is
  // active it switches on that session (and the backend persists it); before a
  // session exists (interactive job not yet sent) it falls back to a Home
  // preview against aiProviderType so the lists still refresh.
  const applyACPConfig = async (
    target: ACPConfigTarget,
    change: { model?: string; thoughtLevel?: string },
  ) => {
    const aiProvider = aiProviders[selectedAIProviderIndex];
    if (!aiProvider || aiProvider.available === false || changingACPConfiguration) return;
    setChangingACPConfiguration(true);
    setAcpConfigError(null);
    try {
      const state: ACPConfigState = await setACPConfig({
        target,
        sessionId: configurationSessionId,
        environmentId: composerEnvironmentId,
        aiProviderType: configurationSessionId ? undefined : aiProvider.type,
        model: change.model ?? aiProvider.models?.currentModelId,
        thoughtLevel: target === 'model' ? undefined : change.thoughtLevel ?? aiProvider.thoughtLevels?.currentThoughtLevelId,
      });
      if (target === 'model' && change.model) {
        linkedModelsByProvider.current.set(linkedModelKey, state.models?.currentModelId || change.model);
        setHasUserSelected(true);
      }
      setHasUserSelectedThoughtLevel(true);
      setAIProviders((prev) => prev.map((a, i) =>
        i === selectedAIProviderIndex
          ? {
              ...a,
              models: state.models ?? (a.models && change.model ? { ...a.models, currentModelId: change.model } : a.models),
              thoughtLevels: state.thoughtLevels ?? (a.thoughtLevels && change.thoughtLevel
                ? { ...a.thoughtLevels, currentThoughtLevelId: change.thoughtLevel } : undefined),
            }
          : a
      ));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAcpConfigError(msg);
      console.error(`[JobChat] set ACP ${target} failed:`, err);
    } finally {
      setChangingACPConfiguration(false);
    }
  };

  const handleSelectModel = (modelId: string) => {
    if (modelId !== effectiveModelId) void applyACPConfig('model', { model: modelId });
  };

  const handleSelectThoughtLevel = (thoughtLevelId: string) => {
    if (!loadingThoughtLevels && thoughtLevelId !== effectiveThoughtLevelId) {
      void applyACPConfig('thoughtLevel', { thoughtLevel: thoughtLevelId });
    }
  };

  const latestGraphSessionId = graphSessions.length > 0 ? graphSessions[graphSessions.length - 1].sessionId : null;
  const shouldFollowMessageListBottom = !isGraph || !activeSessionId || activeSessionId === latestGraphSessionId;
  const messageListScrollContextKey = isGraph
    ? `graph:${existingJobId}:${activeSessionId ?? 'none'}`
    : `chat:${existingJobId}:${sessionView.id ?? 'all'}`;

  useEffect(() => {
    if (isGraph && !isLoadingHistory && messageTarget) {
      setActiveSessionId(messageTarget.sessionId, false);
    }
  }, [isGraph, isLoadingHistory, messageTarget, setActiveSessionId]);

  // Include finished Graph sessions and the elapsed time of live sessions.
  const graphAggregateDuration = useMemo(() => {
    if (!isGraph) return null;
    let baseMs = 0;
    const runningStartedAts: number[] = [];
    for (const s of graphSessions) {
      if (s.durationMs != null) baseMs += s.durationMs;
      if (s.status === 'running' && s.startedAt != null) {
        runningStartedAts.push(s.startedAt);
      }
    }
    return { baseMs, runningStartedAts };
  }, [isGraph, graphSessions]);

  // Commands for the timeline (snap to bottom, leave browsing); the mode
  // itself is not read through this ref. Scrolling only re-renders
  // MessageList, so a ref read during JobChat's render would keep showing
  // whatever was true the last time JobChat happened to re-render — which on
  // an idle conversation is never.
  const messageListControlsRef = useRef<MessageListHandle | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const revealedHomeSession = useRef<RunningChatSession>(undefined);
  // Pushed up from MessageList whenever the mode changes, so the floating
  // button is driven by real state on both edges: appearing when the user
  // scrolls away from the bottom, disappearing when the list returns to it.
  const [timelineView, setTimelineView] = useState<TimelineViewState>({ browsing: false, hasPending: false });
  const { id: focusedSessionId, select: selectSession, reply, setReply, resumeSessionId, pending: sessionPending } = sessionView;
  useEffect(() => {
    if (!homeSession || revealedHomeSession.current === homeSession || isLoadingHistory || sessionPending) return;
    const pending = homeSession.status === 'pending';
    if (pending && !isGraph && !messageQueueLoaded) return;
    revealedHomeSession.current = homeSession;
    const chat = chatRef.current;
    if (!isGraph && !pending && messageListControlsRef.current?.focusRecentMessage(homeSession.sessionId)) return;
    const queued = pending ? chat?.querySelector<HTMLElement>('.chat-queued-item') : undefined;
    const target = queued ?? chat?.querySelector<HTMLElement>('header.job-chat-header');
    if (target) {
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      flashChatBackground(target);
    }
  }, [homeSession, isGraph, isLoadingHistory, messageQueueLoaded, sessionPending]);
  const [uploading, setUploading] = useState(false);
  const sessionSwitchDisabled = initialDispatchPending || uploading || changingACPConfiguration;
  const switchSession = useCallback((id?: string) => {
    if (id === focusedSessionId) return;
    setTimelineView({ browsing: false, hasPending: false });
    selectSession(id);
  }, [focusedSessionId, selectSession]);
  const switchGraphSession = (id: string) => {
    setActiveSessionId(id);
    const url = new URL(window.location.href);
    url.searchParams.set('sessionId', id);
    window.history.replaceState(window.history.state, '', url.toString());
  };
  const replySession = resumeSessionId ? getSessionMeta(resumeSessionId) : null;
  const handleTimelineViewChange = useCallback((next: TimelineViewState) => {
    setTimelineView((prev) => (
      prev.browsing === next.browsing && prev.hasPending === next.hasPending ? prev : next
    ));
  }, []);

  const handleSendMessage = useCallback(
    (content: string, imageUrls?: string[], fileAttachments?: FileAttachment[]) => {
      if (!canExecuteJobs || sessionPending) return;
      if (resumeSessionId) {
        messageListControlsRef.current?.forceFollowAndScrollToBottom();
        if (isLoading) queueMessage({ content, imageUrls, fileAttachments, reply, resumeSessionId });
        else void sendMessage(content, undefined, undefined, imageUrls, fileAttachments, undefined, undefined, { reply, resumeSessionId });
        setReply(undefined);
        return;
      }
      if (!jobEnable || configurationPending || missingDynamicWorkdir || !selectedAIProvider || selectedAIProvider.available === false) return;
      const aiProviderType = canChooseAIProvider ? selectedAIProvider.ai_provider_id || selectedAIProvider.type : selectedAIProvider.type;
      const executionTarget = canChooseAIProvider && composerEnvironmentId
        ? { environmentId: composerEnvironmentId, workdir: composerWorkdir || undefined } : undefined;
      // Sending is an explicit "take me to the newest content" gesture: even
      // mid-stream queueing must snap the timeline back to the bottom and
      // leave browsing mode before the optimistic message lands.
      messageListControlsRef.current?.forceFollowAndScrollToBottom();
      // Interactive turns can queue behind the running turn.
      if (!isGraph && isLoading) {
        queueMessage({
          content,
          imageUrls,
          fileAttachments,
          modelId: effectiveModelId,
          aiProviderType,
          acpMode: outgoingManusMode,
          acpThoughtLevel: effectiveThoughtLevelId,
          executionTarget,
        });
        return;
      }
      sendMessage(content, effectiveModelId, isGraph ? activeSessionId : null, imageUrls, fileAttachments, aiProviderType, effectiveThoughtLevelId, {
        executionTarget, acpMode: outgoingManusMode,
      });
    },
    [canChooseAIProvider, canExecuteJobs, jobEnable, configurationPending, missingDynamicWorkdir, sendMessage, queueMessage,
      isLoading, effectiveModelId, effectiveThoughtLevelId, isGraph, activeSessionId, selectedAIProvider, composerEnvironmentId,
      composerWorkdir, outgoingManusMode, reply, setReply, resumeSessionId, sessionPending]
  );

  // Send initial message — only after SSE connection is ready
  useEffect(() => {
    if (!initialMessage || initialMessageSent.current || changingEnvironment) return;
    // A hook-level error (SSE connect failure, history load failure, …) blocks
    // the dispatch below and never clears itself. The error banner already
    // shows the cause, so release the composer here instead of leaving it
    // disabled forever; if the error later clears this effect re-runs and the
    // dispatch can still proceed.
    if (error) {
      setInitialDispatchPending(false);
      return;
    }
    if (aiProviderListLoaded && aiProviderSendDisabled) {
      setInitialDispatchPending(false);
      return;
    }
    if (!eventsReady) return;
    if (initialAIProviderRefreshPending) return;
    if (isLoadingHistory) return;

    // Interactive mode: send first message (wait for AI Providers to load so aiProviderType is available).
    // bypassCommand=true: the home page builds a Job then hands off to us —
    // if the user typed `/help` on the home page, it must become a normal
    // first message here, not a command dispatch. Commands only apply to
    // messages the user types INSIDE an existing chat.
    if (canExecuteJobs && jobEnable && selectedAIProvider && !aiProviderSendDisabled) {
      initialMessageSent.current = true;
      sendMessage(initialMessage, effectiveModelId, null, initialImageUrls, initialFileAttachments, selectedAIProvider.type, selectedAIProvider.thoughtLevels?.currentThoughtLevelId, {
        bypassCommand: true,
        optimisticMessageId: initialUserMessage?.id,
        onAccepted: onInitialMessageAccepted,
      }).catch((err) => {
        console.error('Failed to send initial message:', err);
      }).finally(() => setInitialDispatchPending(false));
    }
  }, [aiProviderListLoaded, aiProviderSendDisabled, canExecuteJobs, changingEnvironment, jobEnable, effectiveModelId, error, eventsReady, initialAIProviderRefreshPending, initialMessage, initialImageUrls, initialFileAttachments, initialUserMessage, isLoadingHistory, onInitialMessageAccepted, sendMessage, selectedAIProvider]);

  const handleNewChat = () => {
    clearMessages();
    if (onBack) onBack();
  };

  const handleShare = useCallback(() => {
    if (!existingJobId) return;
    setShareSettingsOpen(true);
    setShareSettingsError(null);
  }, [existingJobId]);

  const saveShareSettings = useCallback(async () => {
    if (!existingJobId) return;
    setShareSettingsSaving(true);
    setShareSettingsError(null);
    try {
      const res = await fetch(`/api/v1/job/${existingJobId}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ showAgentName: shareShowAgentName }),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`POST /api/v1/job/${existingJobId}/share returned HTTP ${res.status}${body ? `\n${body}` : ''}`);
      }
      const data = await res.json();
      const token = typeof data.shareToken === 'string' ? data.shareToken.trim() : '';
      if (!token) throw new Error(`POST /api/v1/job/${existingJobId}/share returned an empty shareToken`);
      setJobShareToken(token);
      setShareShowAgentName(data.showAgentName === true);
      // Build share URL
      const url = new URL(window.location.href);
      url.searchParams.set('shareToken', token);
      url.searchParams.delete('sessionId');
      url.searchParams.delete('messageId');
      url.searchParams.delete('agentId');
      await navigator.clipboard.writeText(url.toString());
      setShareSettingsOpen(false);
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2000);
    } catch (err) {
      console.error('Failed to share job:', err);
      setShareSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setShareSettingsSaving(false);
    }
  }, [existingJobId, shareShowAgentName]);

  const handleCopyShareLink = useCallback(async () => {
    if (!jobShareToken) return;
    const url = new URL(window.location.href);
    url.searchParams.set('shareToken', jobShareToken);
    url.searchParams.delete('sessionId');
    url.searchParams.delete('messageId');
    url.searchParams.delete('agentId');
    await navigator.clipboard.writeText(url.toString());
    setShareCopied(true);
    setTimeout(() => setShareCopied(false), 2000);
  }, [jobShareToken]);

  const handleUnshare = useCallback(async () => {
    if (!existingJobId) return;
    try {
      const res = await fetch(`/api/v1/job/${existingJobId}/unshare`, { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setJobShareToken(null);
      setShareShowAgentName(false);
    } catch (err) {
      console.error('Failed to unshare job:', err);
    }
  }, [existingJobId]);

  // Title editing: user-initiated rename. Complements the async title
  // auto-generation path — once a user has edited manually we still accept
  // future server-side auto updates the same way, there's no lock-in.
  const startEditTitle = useCallback(() => {
    if (!existingJobId || isReadonly) return;
    setEditingTitleValue(jobTitle || '');
    setTitleEditError(null);
    setIsEditingTitle(true);
  }, [existingJobId, isReadonly, jobTitle]);

  const cancelEditTitle = useCallback(() => {
    setIsEditingTitle(false);
    setEditingTitleValue('');
    setTitleEditError(null);
    setSavingTitle(false);
  }, []);

  const saveEditTitle = useCallback(async () => {
    if (!existingJobId) return;
    const trimmed = editingTitleValue.trim();
    if (!trimmed) {
      setTitleEditError(t('chat.titleEmpty'));
      return;
    }
    if ([...trimmed].length > JOB_TITLE_MAX_LEN) {
      setTitleEditError(t('chat.titleTooLong', { max: JOB_TITLE_MAX_LEN }));
      return;
    }
    if (trimmed === (jobTitle || '').trim()) {
      cancelEditTitle();
      return;
    }
    setSavingTitle(true);
    setTitleEditError(null);
    try {
      const res = await fetch(`/api/v1/job/${existingJobId}/title`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: trimmed }),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(body || `HTTP ${res.status}`);
      }
      const data = await res.json().catch(() => ({}));
      const next = typeof data?.title === 'string' && data.title ? data.title : trimmed;
      setJobTitle(next);
      clearTitleGenerationError();
      setIsEditingTitle(false);
      setEditingTitleValue('');
    } catch (err) {
      setTitleEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingTitle(false);
    }
  }, [existingJobId, editingTitleValue, jobTitle, t, cancelEditTitle, setJobTitle, clearTitleGenerationError]);

  useEffect(() => {
    if (!isEditingTitle) return;
    // Autofocus + select-all matches the doc ("auto-focuses and selects the
    // original content") so the user can immediately overwrite or extend.
    const el = titleInputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, [isEditingTitle]);

  // Abort any in-flight edit if we navigate to a different job.
  useEffect(() => {
    setIsEditingTitle(false);
    setEditingTitleValue('');
    setTitleEditError(null);
    setSavingTitle(false);
  }, [existingJobId]);

  const handleJumpToStep = useCallback((messageId: string, thinking: boolean) => {
    messageListControlsRef.current?.jumpToMessage(messageId, thinking);
  }, []);

  return (
    <ServerClockProvider getServerNow={getServerNow}>
    <div ref={chatRef} className="chatbot-container" data-testid="job-chat" data-job-id={jobId || existingJobId || ''} data-job-mode={isGraph ? 'graph' : 'interactive'} data-loading={isLoading ? 'true' : 'false'}>
      <header className={isReadonly ? 'chatbot-header' : 'chatbot-header job-chat-header'} data-testid="job-chat-header">
        <div className="header-left">
          {!isReadonly && (
            <BackButton label={t('chat.headerActions.home')} onClick={handleNewChat} />
          )}
          <span className="header-logo">
            {!isReadonly && (jobAgent || agentId || workdir) ? (
              <JobAgentControl
                agent={jobAgent}
                agentId={jobAgent?.id || agentId}
                name={jobAgent?.name || agentTitle || agentId || '—'}
                workdir={workdir}
                environmentId={jobEnvironmentId}
                jobId={jobId || existingJobId}
                canReadFiles={canReadFiles}
                agents={allAgents}
                onSwitchAgent={canExecuteJobs && !initialDispatchPending ? onSwitchAgentChat : undefined}
              />
            ) : jobAgent ? (
              <span className="header-agent-identity" title={jobAgent.name}>
                <AgentAvatar name={jobAgent.name} avatarUrl={jobAgent.avatarUrl} color={jobAgent.color} size={26} />
                <span className="header-agent-name">{jobAgent.name}{jobAgent.deleted ? ` · ${t('settings.agent.deletedBadge')}` : ''}</span>
              </span>
            ) : userAvatarUrl ? (
              <img src={userAvatarUrl} alt="" className="header-user-avatar" referrerPolicy="no-referrer" />
            ) : (
              <SophiaLogo className="header-user-avatar" />
            )}
            {' '}
            {isEditingTitle ? (
              <span className="header-title-edit">
                <input
                  ref={titleInputRef}
                  className={`header-title-input${titleEditError ? ' has-error' : ''}`}
                  data-testid="job-title-input"
                  value={editingTitleValue}
                  onChange={(e) => {
                    setEditingTitleValue(e.target.value);
                    if (titleEditError) setTitleEditError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void saveEditTitle();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelEditTitle();
                    }
                  }}
                  disabled={savingTitle}
                  maxLength={JOB_TITLE_MAX_LEN * 4}
                  aria-label={t('chat.renameTitle')}
                  aria-invalid={!!titleEditError}
                />
                <button
                  type="button"
                  className="header-title-action save"
                  onClick={() => void saveEditTitle()}
                  disabled={savingTitle || !editingTitleValue.trim()}
                  title={t('chat.titleSave')}
                  data-testid="job-title-save-button"
                >
                  {savingTitle ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="9" strokeDasharray="40 20" />
                    </svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <path d="M20 6L9 17l-5-5" />
                    </svg>
                  )}
                </button>
                <button
                  type="button"
                  className="header-title-action cancel"
                  onClick={cancelEditTitle}
                  disabled={savingTitle}
                  title={t('chat.titleCancel')}
                  data-testid="job-title-cancel-button"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
                {titleEditError && <span role="alert" className="header-title-error" data-testid="job-title-error">{titleEditError}</span>}
              </span>
            ) : (
              <>
                <span className="header-logo-text" title={headerTitle}>{headerTitle}</span>
                {canManageJobs && existingJobId && (
                  <button
                    type="button"
                    className="header-edit-title-btn"
                    onClick={startEditTitle}
                    title={t('chat.renameTitle')}
                    aria-label={t('chat.renameTitle')}
                    data-testid="job-title-edit-button"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4 12.5-12.5z" />
                    </svg>
                  </button>
                )}
              </>
            )}
          </span>
        </div>
        <div className="header-nav" role="group" aria-label={t('chat.headerActions.conversationActions')}>
          {!isReadonly && (
            <>
              {canExecuteJobs && onStartNewChat && <button
                className="header-filebrowser-btn"
                onClick={onStartNewChat}
                title="New Chat"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>}
              <button
                className={`header-filebrowser-btn ${outlineOpen ? 'active' : ''}`}
                onClick={() => setOutlineOpen((v) => !v)}
                title={t('chat.outline.title')}
                data-testid="step-outline-toggle"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              </button>
              {/* Share button */}
              {canShareJobs && (jobShareToken ? (
                <>
                  <button
                    className="header-filebrowser-btn"
                    onClick={handleShare}
                    title={t('chat.publicShare.settings')}
                    aria-label={t('chat.publicShare.settings')}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="3" />
                      <path d="M19.4 15a1.7 1.7 0 00.34 1.88l.06.06-2.12 2.12-.06-.06a1.7 1.7 0 00-1.88-.34 1.7 1.7 0 00-1.03 1.55V20h-3v-.09a1.7 1.7 0 00-1.03-1.55 1.7 1.7 0 00-1.88.34l-.06.06-2.12-2.12.06-.06A1.7 1.7 0 007 14.7a1.7 1.7 0 00-1.55-1.03H5v-3h.45A1.7 1.7 0 007 9.64a1.7 1.7 0 00-.34-1.88L6.6 7.7l2.12-2.12.06.06a1.7 1.7 0 001.88.34A1.7 1.7 0 0011.7 4.4V4h3v.4a1.7 1.7 0 001.03 1.55 1.7 1.7 0 001.88-.34l.06-.06 2.12 2.12-.06.06a1.7 1.7 0 00-.34 1.88 1.7 1.7 0 001.55 1.03H21v3h-.06A1.7 1.7 0 0019.4 15z" />
                    </svg>
                  </button>
                  <button
                    className="header-filebrowser-btn"
                    onClick={handleCopyShareLink}
                    title={shareCopied ? t('common.copySuccess') : t('chat.headerActions.copyShareLink')}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={shareCopied ? '#22c55e' : 'currentColor'} strokeWidth="2">
                      {shareCopied ? (
                        <path d="M20 6L9 17l-5-5" />
                      ) : (
                        <>
                          <circle cx="18" cy="5" r="3" />
                          <circle cx="6" cy="12" r="3" />
                          <circle cx="18" cy="19" r="3" />
                          <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                          <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
                        </>
                      )}
                    </svg>
                  </button>
                  <button
                    className="header-filebrowser-btn"
                    onClick={handleUnshare}
                    title={t('chat.headerActions.stopSharing')}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </>
              ) : (
                <button
                  className="header-filebrowser-btn"
                  onClick={handleShare}
                  title={shareCopied ? t('common.copySuccess') : t('chat.headerActions.share')}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={shareCopied ? '#22c55e' : 'currentColor'} strokeWidth="2">
                    {shareCopied ? (
                      <path d="M20 6L9 17l-5-5" />
                    ) : (
                      <>
                        <circle cx="18" cy="5" r="3" />
                        <circle cx="6" cy="12" r="3" />
                        <circle cx="18" cy="19" r="3" />
                        <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                        <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
                      </>
                    )}
                  </svg>
                </button>
              ))}
            </>
          )}
          {isReadonly && (
            <button
              className={`header-filebrowser-btn ${outlineOpen ? 'active' : ''}`}
              onClick={() => setOutlineOpen((v) => !v)}
              title={t('chat.outline.title')}
              data-testid="step-outline-toggle"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="8" y1="6" x2="21" y2="6" />
                <line x1="8" y1="12" x2="21" y2="12" />
                <line x1="8" y1="18" x2="21" y2="18" />
                <line x1="3" y1="6" x2="3.01" y2="6" />
                <line x1="3" y1="12" x2="3.01" y2="12" />
                <line x1="3" y1="18" x2="3.01" y2="18" />
              </svg>
            </button>
          )}
        </div>
      </header>

      {!isReadonly && (
        <SidebarToolRegistration
          onOpenTaskList={canOpenTaskList ? taskList.open : undefined}
          onOpenTerminal={canOpenTerminal ? () => setTerminalTarget({ jobId: existingJobId, environmentId: jobEnvironmentId }) : undefined}
          files={canReadFiles ? {
            onClick: () => setFileBrowserOpen(open => !open),
            open: fileBrowserOpen,
          } : undefined}
          instructions={canReadFiles ? {
            onClick: () => setInstructionsEditorOpen(open => !open),
            open: instructionsEditorOpen,
          } : undefined}
        />
      )}

      {taskList.isOpen && (
        <TaskListDialog
          taskList={taskList}
          agents={allAgents}
          aiProviders={aiProviders}
          currentJobId={existingJobId}
          onSelectJob={onSelectJob}
          onDeleteJob={onDeleteJob}
        />
      )}

      {error && (
        <div className="job-chat-error" data-testid="job-error-banner" role="alert">
          <ErrorDisclosure title={t('chat.conversationError')} detail={error} preview={error} />
          <button type="button" onClick={() => { window.location.href = '/'; }}>{t('chat.returnToHome')}</button>
        </div>
      )}
      {titleGenerationError && (
        <div className="job-chat-error" data-testid="title-generation-error" role="alert">
          <ErrorDisclosure title={t('chat.titleGenerationFailed')} detail={titleGenerationError} preview={titleGenerationError} />
          <button type="button" onClick={clearTitleGenerationError} aria-label={t('common.close')}>×</button>
        </div>
      )}

      {isGraph && (
        <Suspense fallback={
          <div className="jobchat-graph-loading jobchat-loading-text" role="status">
            {t('common.loading')}
          </div>
        }>
          <GraphRunProgress
            jobId={existingJobId}
            runId={graphRunId}
            snapshot={graphRunStatusSnapshot}
            streamError={graphStreamError}
            onSnapshot={applyGraphRunStatusSnapshot}
            readOnly={!canExecuteJobs}
            shareToken={shareToken}
            aiProviders={availableAIProviders}
            canEdit={canExecuteJobs}
            executionBlocked={!!activeAIProviderBlock}
            executionBlockedHint={activeAIProviderBlockHint}
            getSessionAIProviderReference={(sessionId) => getSessionMeta(sessionId)?.type || null}
          />
        </Suspense>
      )}

      {isLoadingHistory && !initialUserMessage && (
        <div className="chatbot-body">
          <div className="chatbot-main">
            <ChatLoadingSkeleton label={t('chat.syncingConversation')} />
          </div>
        </div>
      )}

      {(!isLoadingHistory || initialUserMessage) && (
      <div className={`chatbot-body ${isGraph ? 'graph-layout' : ''}`} data-testid="job-chat-body">
        <div className="chatbot-main">
          {isGraph ? (
            <JobSessionBar graphSessions={graphSessions} graphStatus={graphRunStatusSnapshot?.run?.status ?? graphSessionStatus}
              selected={activeSessionId ?? undefined} onSelect={switchGraphSession}
              resolveProvider={resolveAIProviderForSession} loadLabel={loadGraphSessionLabel}
              shareInfo={shareToken ? { shareToken } : undefined} />
          ) : (
            <JobSessionBar ids={sessionView.ids} selected={focusedSessionId} onSelect={switchSession}
              runningId={isLoading ? latestSessionId : undefined}
              resolveProvider={resolveAIProviderForSession} loadLabel={loadSessionLabel}
              shareInfo={shareToken ? { shareToken } : undefined} disabled={sessionSwitchDisabled} />
          )}
          {/*
            The timeline viewport is the button's positioning context: anchored
            to the message list itself, the floating button always sits right
            above the composer, whatever height the composer currently has.
          */}
          <div className="timeline-viewport">
          {sessionView.error || (isGraph && activeSessionId && graphSessionLoadError) ? (
            <div className="graph-session-load-error" role="alert">
              <ErrorDisclosure title={t('chat.sessionLoadFailed')} detail={sessionView.error || graphSessionLoadError || ''}
                preview={sessionView.error || graphSessionLoadError || undefined} />
              <button type="button" onClick={isGraph ? retryGraphSessionLoad : () => selectSession(focusedSessionId)}>{t('common.retry')}</button>
            </div>
          ) : sessionView.loading || (isGraph && activeSessionId && !loadedSessionIds.has(activeSessionId)) ? (
            <ChatLoadingSkeleton label={t('chat.loadingSessionMessages')} />
          ) : (
          <MessageList
            messages={messages}
            isLoading={timelineRunning || initialDispatchPending}
            loadingLabel={backendPhase ? t(`chat.preparationPhase.${backendPhase}`) : undefined}
            onSendMessage={canExecuteJobs && (resumeSessionId || !aiProviderSendDisabled) ? handleSendMessage : undefined}
            onSelectSession={!sessionSwitchDisabled && !focusedSessionId && sessionView.ids.length > 1 ? switchSession : undefined}
            focusedSession={!!focusedSessionId}
            onReply={canExecuteJobs && !isGraph && !initialDispatchPending ? setReply : undefined}
            resolveAIProviderForSession={resolveAIProviderForSession}
            resolveHandoffProvider={resolveHandoffProvider}
            executionEnvironments={isReadonly ? undefined : environments}
            resolveSessionLocation={getSessionMeta}
            agent={jobAgent}
            jobId={jobId || undefined}
            environmentId={focusedSessionId ? replySession?.environmentId : jobEnvironmentId}
            workdir={focusedSessionId ? replySession?.workdir : workdir || undefined}
            shareToken={shareToken}
            followBottom={shouldFollowMessageListBottom}
            timelineSessionId={timelineSessionId}
            activeRoundStartedAt={!isGraph && isLoading && roundFinishedAt == null ? roundStartedAt : undefined}
            scrollContextKey={messageListScrollContextKey}
            hasMoreEarlier={hasMoreEarlierMessages}
            onNeedEarlier={loadEarlierMessages}
            messageTarget={!focusedSessionId && (!isGraph || activeSessionId === messageTarget?.sessionId) ? messageTarget : undefined}
            controlsRef={messageListControlsRef}
            onTimelineViewChange={handleTimelineViewChange}
          />
          )}
          {timelineView.browsing && (
            <TimelineBackToBottom hasPending={timelineView.hasPending}
              onClick={() => messageListControlsRef.current?.forceFollowAndScrollToBottom()} />
          )}
          </div>
          {!isReadonly && !shareToken && jobId && timelineSessionId &&
            (getSessionMeta(timelineSessionId)?.type ?? (focusedSessionId ? undefined : sessionType)) === 'manus' && (
              <ManusPanel key={`${jobId}/${timelineSessionId}`} jobId={jobId} sessionId={timelineSessionId}
                revision={manusRevision} canRespond={canExecuteJobs} />
            )}
          {acpConfigError && (
            <div className="acp-config-error" data-testid="acp-config-error" role="alert">
              <span>{acpConfigError}</span>
              <button type="button" onClick={() => setAcpConfigError(null)} aria-label="dismiss">×</button>
            </div>
          )}
          {aiProviderListError && (
            <div className="acp-config-error" data-testid="ai-provider-list-error" role="alert">
              <span>{t(aiProviderListError.key, aiProviderListError.params)}</span>
              <button type="button" onClick={() => setAIProviderListError(null)} aria-label="dismiss">×</button>
            </div>
          )}
          {!resumeSessionId && aiProviderUnavailable && selectedAIProvider?.error && (
            <details className="acp-config-error">
              <summary>{t('settings.aiProviders.viewDiagnostics')}</summary>
              <div style={{ whiteSpace: 'pre-wrap' }}>{selectedAIProvider.error}</div>
            </details>
          )}
          {isReadonly ? (
            <div className="public-share-footer" data-testid="public-share-footer">
              <span className="public-share-ai-provider">
                <AIProviderIdentityIcon
                  iconUrl={publicAIProviderIdentity?.iconUrl}
                  displayName={publicAIProviderIdentity?.displayName}
                  shareInfo={shareToken ? { shareToken } : null}
                  className="public-share-ai-provider-icon"
                />
                <span>{publicAIProviderIdentity?.displayName || t('chat.unknownAIProvider')}</span>
              </span>
              <span className="public-share-divider" aria-hidden />
              <span className="public-share-status">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <circle cx="12" cy="12" r="9" />
                  <path d="M8 12h8M12 8v8" />
                </svg>
                {t('chat.publicShare.readOnly')}
              </span>
              <span className="public-share-divider" aria-hidden />
              <span className="public-share-source">
                {publicAgentName
                  ? t('chat.publicShare.fromAgent', { name: publicAgentName })
                  : t('chat.publicShare.sharedConversation')}
              </span>
            </div>
          ) : <ChatInput
            key={focusedSessionId ?? ''}
            onSend={handleSendMessage}
            onUploadingChange={setUploading}
            reply={reply}
            resumeSessionId={resumeSessionId}
            sessionDestination={!focusedSessionId && reply && sessionView.ids.length > 1
              ? <SessionDestination id={reply.sessionId} name={resolveAIProviderForSession(reply.sessionId).displayName} />
              : undefined}
            replyPreview={reply && <MessageReplyPreview
              agent={jobAgent ?? { name: agent?.title || agentTitle || '', avatarUrl: agent?.avatarUrl, color: agent?.color }}
              title={jobTitle} workdir={replySession?.workdir} quote={reply.quote} onCancel={() => setReply(undefined)} />}
            onStop={canExecuteJobs && timelineRunning ? stopGeneration : undefined}
            isLoading={isLoading}
            // NOTE: deliberately NOT disabled on transient SSE disconnect
            // (!connected). A DOM-disabled textarea blurs itself (killing any
            // in-progress IME composition) and silently eats clicks until the
            // health poll / SSE retry flips connected back — the user just sees
            // "click does nothing". The send path already waits for the event
            // stream (ensureEventStreamReady, 15s timeout) and surfaces errors,
            // so the composer stays editable and only the run is gated.
            disabled={initialDispatchPending || sessionPending || (!resumeSessionId && !!activeAIProviderBlockHint) || (isGraph && !(activeSessionId && endedSessionIds.has(activeSessionId)))}
            sendDisabled={!resumeSessionId && (aiProviderSendDisabled || configurationPending || missingDynamicWorkdir)}
            configurationPending={!resumeSessionId && configurationPending}
            configurationUpdating={changingACPConfiguration}
            configurationError={acpConfigError}
            loadingThoughtLevels={loadingThoughtLevels}
            readOnly={!canExecuteJobs}
            placeholder={resumeSessionId ? undefined : activeAIProviderBlockHint ?? (isGraph && !(activeSessionId && endedSessionIds.has(activeSessionId)) ? 'Graph workflow run' : !canExecuteJobs ? 'Read-only mode' : undefined)}
            localDraftKey={principal ? `user:${encodeURIComponent(principal.user.id)}:job:${encodeURIComponent(jobId || existingJobId)}${focusedSessionId ? `:session:${encodeURIComponent(focusedSessionId)}` : ''}` : undefined}
            usageAIProviderType={resumeSessionId ? undefined : usageAIProviderType}
            usageRefreshKey={lastJobFinishedAt}
            canSwitchCodexAccount={canChooseAIProvider && principal?.permissions.includes('ai-provider.manage')}
            canReadStats={canReadStats}
            totalDurationBaseMs={graphAggregateDuration?.baseMs}
            totalDurationRunningStartedAts={graphAggregateDuration?.runningStartedAts}
            aiProviders={resumeSessionId ? undefined : aiProviders}
            manusDevice={manusDevice}
            providerCatalogStatus={!resumeSessionId && providerCatalogUnavailable ? (
              <ChatProviderCatalogStatus error={providerCatalogError} onRetry={() => retryProviderCatalog(attempt => attempt + 1)} />
            ) : undefined}
            selectedAIProviderIndex={selectedAIProviderIndex}
            aiProviderLabel={aiProviderLabel}
            onSelectAIProvider={canSwitchAIProvider ? handleSelectAIProvider : undefined}
            workdir={resumeSessionId ? replySession?.workdir : composerWorkdir}
            environmentId={resumeSessionId ? replySession?.environmentId : composerEnvironmentId}
            environmentName={environments.find(environment => environment.id === composerEnvironmentId)?.name}
            jobId={changingEnvironment && !resumeSessionId ? undefined : jobId || existingJobId}
            environmentPicker={canChooseAIProvider && !resumeSessionId ? <>
              <ChatExecutionEnvironmentPicker environments={environments} value={providerEnvironment}
                disabled={initialDispatchPending || sessionPending || changingACPConfiguration}
                onChange={id => {
                  setDraftEnvironment(id);
                  setDraftAIProviderId(null);
                  setHasUserSelected(false);
                  setHasUserSelectedThoughtLevel(false);
                  setAcpConfigError(null);
                }} />
              {environmentError && <span role="alert" title={environmentError}>{environmentError}</span>}
              {dynamicOverride && resolvedWorkdir?.error && <span role="alert">{resolvedWorkdir.error}</span>}
            </> : undefined}
            canReadFiles={canReadFiles}
            agentId={changingEnvironment ? undefined : agentId}
            jobEnable={!!resumeSessionId || providerCatalogUnavailable || jobEnable}
            queuedMessages={canExecuteJobs ? queuedMessages : undefined}
            onCancelQueuedMessage={canExecuteJobs ? (id) => cancelQueuedMessage(id).catch((err) => {
                console.error('[messageQueue] delete failed:', err);
              }) : undefined}
            messageQueuePaused={messageQueuePaused}
            messageQueuePauseReason={messageQueuePauseReason || undefined}
            onContinueMessageQueue={canExecuteJobs ? () => {
              void continueMessageQueue().catch((err) => {
                console.error('[messageQueue] continue failed:', err);
              });
            } : undefined}
            canQueueWhileRunning={!isGraph && canExecuteJobs}
            onSelectModel={!isLoadingHistory && !aiProviderSendDisabled && selectedAIProvider?.models ? handleSelectModel : undefined}
            onSelectThoughtLevel={!aiProviderSendDisabled && selectedAIProvider?.thoughtLevels ? handleSelectThoughtLevel : undefined}
            onApplyPreset={canChooseAIProvider && !resumeSessionId ? handleApplyPreset : undefined}
            overrideModelId={effectiveModelId}
            overrideThoughtLevelId={effectiveThoughtLevelId}
          />}
        </div>

        {outlineOpen && (
          <>
            <div className="step-outline-overlay" onClick={() => setOutlineOpen(false)} />
            <StepOutline
              messages={messages}
              onJump={handleJumpToStep}
              onClose={() => setOutlineOpen(false)}
            />
          </>
        )}

        {canOpenTerminal && terminalTarget && (
          <TerminalDialog target={terminalTarget} workdir={workdir} onClose={() => setTerminalTarget(undefined)} />
        )}
        {canReadFiles && fileBrowserOpen && createPortal(
          <FileBrowser
            rootPath={workdir}
            environmentId={jobEnvironmentId}
            jobId={jobId || undefined}
            onClose={() => setFileBrowserOpen(false)}
          />,
          document.body
        )}

        {canReadFiles && instructionsEditorOpen && createPortal(
          <AgentInstructionsEditor
            onClose={() => setInstructionsEditorOpen(false)}
          />,
          document.body
        )}

        {shareSettingsOpen && (
          <FormDialog
            title={t('chat.publicShare.dialogTitle')}
            descriptionId={shareDescriptionId}
            busy={shareSettingsSaving}
            compact
            onClose={() => setShareSettingsOpen(false)}
            onSubmit={(event) => {
              event.preventDefault();
              if (!shareSettingsSaving) void saveShareSettings();
            }}
            actions={
              <>
                <button type="button" className="timer-button timer-button-quiet" onClick={() => setShareSettingsOpen(false)} disabled={shareSettingsSaving}>{t('common.cancel')}</button>
                <button type="submit" className="timer-button timer-button-primary" disabled={shareSettingsSaving}>
                  {shareSettingsSaving ? t('common.saving') : jobShareToken ? t('chat.publicShare.saveAndCopy') : t('chat.publicShare.createAndCopy')}
                </button>
              </>
            }
          >
            <p id={shareDescriptionId} className="share-settings-description form-dialog-message">{t('chat.publicShare.dialogDescription')}</p>
            <label className="share-settings-option">
              <input
                type="checkbox"
                checked={shareShowAgentName}
                onChange={(event) => setShareShowAgentName(event.target.checked)}
                disabled={shareSettingsSaving}
              />
              <span>
                <strong>{t('chat.publicShare.showAgentName')}</strong>
                <small>{t('chat.publicShare.showAgentNameHint')}</small>
              </span>
            </label>
            <div className="share-settings-privacy">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <rect x="5" y="10" width="14" height="10" rx="2" />
                <path d="M8 10V7a4 4 0 018 0v3" />
              </svg>
              {t('chat.publicShare.pathNeverShared')}
            </div>
            {shareSettingsError && <pre className="timer-feedback timer-feedback-error" role="alert">{shareSettingsError}</pre>}
          </FormDialog>
        )}
      </div>
      )}
    </div>
    </ServerClockProvider>
  );
}
