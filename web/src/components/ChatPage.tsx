import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useConnectionStatus } from '../contexts/ConnectionStatus';
import { useAuthPrincipal } from '../auth';
import type { ChatExecutionTarget } from '../api/executionEnvironments';
import './ChatPage.css';
import './JobChat.css';
import './ChatInput.css';

import { AgentAvatar } from './AgentAvatar';
import { type AIProviderInfo, type FileAttachment, type AgentSummary } from '../types';
import { FileMention } from './FileMention';
import { ComposerBackdrop, SlashFloater } from './SlashCompletion';
import { fileMentionPrompt } from '../utils/fileMentions';
import { slashCompletionKeyDown, useSlashCompletion } from '../utils/slashCompletion';
import { DurationBadge } from './DurationBadge';
import { TokenUsageBadge } from './TokenUsageBadge';
import { AIProviderUsageCard } from './AIProviderUsageCard';
import { SystemStatsRings } from './stats/SystemStatsRings';
import { AIProviderPicker, ModelPicker, ThoughtLevelPicker } from './AIProviderModelPicker';
import { ChatExecutionEnvironmentPicker } from './ChatExecutionEnvironmentPicker';
import { AttachmentIcon, SendIcon } from './ComposerIcons';
import { HomeHeader } from './HomeHeader';
import { TaskListDialog } from './TaskListDialog';
import { MessagePresetHistoryMenu } from './MessagePresetHistoryMenu';
import { appendLocalSentMessage, composerDraftFromHistory, type SentMessageHistoryItem } from '../utils/sentMessageHistory';
import { copyToClipboard } from '../utils/clipboard';
import { findMessagePresetAIProvider, hasMessagePresetConfiguration, previewMessagePresetConfiguration, supportsMessagePresetModel, type MessagePreset } from '../utils/messagePresets';
import { useIsMobile } from '../hooks/useIsMobile';
import { useGitBranch } from '../hooks/useGitBranch';
import { uploadChatAttachment, usePendingAttachments, type UploadedAttachment } from '../hooks/usePendingAttachments';
import { PendingAttachmentPreviews, UploadedFilePreviews, UploadedImagePreviews } from './AttachmentPreviews';
import { useTaskList } from '../hooks/useTaskList';
import { agentColor, loadAgentPrefs, migrateAgentPrefsToServer, registerAgentColors, loadLastAIProviderType, LAST_AI_PROVIDER_TYPE_KEY } from '../utils/agent';
import { relinkACPThoughtLevels, setACPConfig, type ACPConfigState, type ACPConfigTarget } from '../utils/acpConfig';
import { isImeComposing } from '../utils/keyboard';
import { showToast } from '../utils/toast';
import { fetchAvailableAIProviderList } from '../api/aiProviders';
import { useLocalComposerDraft } from '../hooks/useLocalComposerDraft';
import { useComposerMention } from '../hooks/useComposerMention';
import { useAutosizeTextarea } from '../hooks/useAutosizeTextarea';
import { useAttachmentDrop } from '../hooks/useAttachmentDrop';
import { useChatExecutionEnvironments } from '../hooks/useChatExecutionEnvironments';
import { useAgentWorkdirs } from '../hooks/useAgentWorkdirs';
import { useSentMessageHistoryNavigation } from '../hooks/useSentMessageHistoryNavigation';

interface ChatPageProps {
  onStartChat: (message: string, modelId: string, type: string, imageUrls?: string[], fileAttachments?: FileAttachment[], acpThoughtLevel?: string, target?: ChatExecutionTarget) => Promise<boolean>;
  isInitializing?: boolean;
  refreshKey?: number;
  agent?: AgentSummary;
  // Switch the current agent from the home page (clicking the Agent
  // tag or picking from the filter dropdown). The page itself doesn't build a
  // new Job — it just updates the URL + currentAgent state via the parent.
  onSelectAgent?: (ws: AgentSummary) => void;
  onSelectJob?: (jobId: string, agentId?: string) => void;
  onOpenAIProviderSettings?: () => void;
}

async function fetchAIProviderList(environmentId?: string): Promise<{ aiProviders: AIProviderInfo[]; workdir: string; jobEnable: boolean }> {
  return fetchAvailableAIProviderList(environmentId);
}

function withSelectedModel(aiProvider: AIProviderInfo, modelId?: string): AIProviderInfo {
  if (!modelId || !aiProvider.models || aiProvider.models.currentModelId === modelId) return aiProvider;
  return { ...aiProvider, models: { ...aiProvider.models, currentModelId: modelId } };
}

async function migrateStoredAIProviderReferences(agentId?: string): Promise<void> {
  try {
    const [listRes, catalogRes, agentRes] = await Promise.all([
      fetch('/api/v1/ai-provider/list'),
      fetch('/api/v1/ai-provider/catalog'),
      fetch('/api/v1/agent/list'),
    ]);
    const [listData, catalogData, agentData] = await Promise.all([listRes.json(), catalogRes.json(), agentRes.json()]);
    const active = (Array.isArray(listData?.ai_provider_list) ? listData.ai_provider_list as AIProviderInfo[] : [])
      .filter((aiProvider) => aiProvider.available === true);
    const items = Array.isArray(catalogData?.aiProviders) ? catalogData.aiProviders as Array<{
      ai_provider_id: string;
      lifecycle?: string;
      deprecated?: boolean;
      definition?: { bin?: string; acp_program?: string; acp_args?: string[] };
      historical_identifiers?: Array<{ value?: string }>;
    }> : [];
    const byIdentifier = new Map<string, string>();
    for (const aiProvider of active) {
      byIdentifier.set(aiProvider.ai_provider_id, aiProvider.ai_provider_id);
      byIdentifier.set(aiProvider.type, aiProvider.ai_provider_id);
    }
    for (const item of items) {
      if (item.lifecycle !== 'active' || item.deprecated) continue;
      byIdentifier.set(item.ai_provider_id, item.ai_provider_id);
      if (item.definition?.bin) byIdentifier.set(item.definition.bin, item.ai_provider_id);
      if (item.definition?.acp_program) {
        const command = [item.definition.acp_program, ...(item.definition.acp_args || [])].join(' ');
        byIdentifier.set(command, item.ai_provider_id);
      }
      for (const historical of item.historical_identifiers || []) {
        if (historical.value) byIdentifier.set(historical.value, item.ai_provider_id);
      }
    }
    const resolve = (value: string) => byIdentifier.get(value);
    const modelBelongsToAIProvider = (aiProviderID: string, modelID: string) => {
      const aiProvider = active.find((candidate) => candidate.ai_provider_id === aiProviderID);
      return !!aiProvider?.models?.availableModels.some((model) => model.modelId === modelID);
    };
    const last = loadLastAIProviderType();
    if (last) {
      const migrated = resolve(last);
      if (migrated) localStorage.setItem(LAST_AI_PROVIDER_TYPE_KEY, migrated);
      else localStorage.removeItem(LAST_AI_PROVIDER_TYPE_KEY);
    }
    const agentIds = new Set<string>();
    if (agentId) agentIds.add(agentId);
    for (const agent of Array.isArray(agentData?.agents) ? agentData.agents : []) {
      if (typeof agent?.id === 'string' && agent.id) agentIds.add(agent.id);
    }
    await Promise.all([...agentIds].map(async (id) => {
      await migrateAgentPrefsToServer(id, resolve, modelBelongsToAIProvider);
    }));
  } catch (err) {
    console.warn('[ai-provider-migration] stored reference migration failed:', err);
  }
}

export function ChatPage({ onStartChat, isInitializing, refreshKey, agent, onSelectAgent, onSelectJob, onOpenAIProviderSettings }: ChatPageProps) {
  const { id: agentId, workdir: agentWorkdir, environmentId: agentEnvironmentId = 'local', title: agentTitle } = agent ?? {};
  const principal = useAuthPrincipal();
  const canReadJobs = principal?.permissions.includes('job.read') ?? false;
  const canExecuteJobs = principal?.permissions.includes('job.execute') ?? false;
  const canReadAIProviders = principal?.permissions.includes('ai-provider.read') ?? false;
  const canReadFiles = principal?.permissions.includes('file.read') ?? false;
  const canWriteFiles = principal?.permissions.includes('file.write') ?? false;
  const canReadStats = principal?.permissions.includes('stats.read') ?? false;
  const { connected } = useConnectionStatus();
  const { t } = useTranslation();
  const [environmentSelection, setEnvironmentSelection] = useState('');
  const [selectedDirectory, setSelectedDirectory] = useState<{ agentId?: string; workdir: string }>();
  const environmentId = environmentSelection || agentEnvironmentId;
  const newLocation = environmentId !== agentEnvironmentId;
  const { environments, error: environmentError } = useChatExecutionEnvironments(canExecuteJobs && connected, refreshKey);
  const localDraftStorageKey = principal
    ? `quartet:composer_draft:home:${encodeURIComponent(principal.user.id)}:${encodeURIComponent(agentId || 'default')}`
    : null;
  const [composerDraft, setComposerDraft, clearComposerDraft] = useLocalComposerDraft(localDraftStorageKey, {
    // Each agent still keeps its own draft. Switching onto a agent with
    // nothing stored must not blank text the user already typed.
    keepDraftWhenStoredEmpty: true,
  });
  const input = composerDraft.text;
  const pickedImageUrls = composerDraft.imageUrls;
  const pickedFileAttachments = composerDraft.fileAttachments;
  const setInput = useCallback((text: string) => {
    setComposerDraft((current) => ({ ...current, text }));
  }, [setComposerDraft]);
  const setPickedImageUrls = useCallback((update: string[] | ((current: string[]) => string[])) => {
    setComposerDraft((current) => ({
      ...current,
      imageUrls: typeof update === 'function' ? update(current.imageUrls) : update,
    }));
  }, [setComposerDraft]);
  const setPickedFileAttachments = useCallback((update: FileAttachment[] | ((current: FileAttachment[]) => FileAttachment[])) => {
    setComposerDraft((current) => ({
      ...current,
      fileAttachments: typeof update === 'function' ? update(current.fileAttachments) : update,
    }));
  }, [setComposerDraft]);
  const [aiProviders, setAIProviders] = useState<AIProviderInfo[]>([]);
  const [aiProvidersLoaded, setAIProvidersLoaded] = useState(false);
  const [acpConfigError, setAcpConfigError] = useState<string | null>(null);
  const [applyingPresetConfiguration, setApplyingPresetConfiguration] = useState(false);
  const configurationRequest = useRef(0);
  const [workdir, setWorkdir] = useState('');
  const [jobEnable, setJobEnable] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleAttachmentUploaded = useCallback((attachment: UploadedAttachment) => {
    if (attachment.isImage) {
      setPickedImageUrls((current) => current.includes(attachment.path) ? current : [...current, attachment.path]);
      return;
    }
    const { isImage: _isImage, ...fileAttachment } = attachment;
    setPickedFileAttachments((current) => current.some((file) => file.path === fileAttachment.path)
      ? current
      : [...current, fileAttachment]);
  }, [setPickedFileAttachments, setPickedImageUrls]);
  const { pendingAttachments, addAttachments, removeAttachment, clearAttachments } = usePendingAttachments(
    uploadChatAttachment,
    handleAttachmentUploaded,
  );
  const isMobile = useIsMobile();
  const { items: historyItems, keyDown: historyKeyDown, reset: resetHistoryNavigation } = useSentMessageHistoryNavigation({
    hasDraft: input.length > 0 || pendingAttachments.length > 0 || pickedImageUrls.length > 0 || pickedFileAttachments.length > 0,
    onRecall: applyHistoryItem,
    onRestore: clearComposerDraft,
  });

  useEffect(() => {
    clearAttachments();
    resetHistoryNavigation();
  }, [localDraftStorageKey, clearAttachments, resetHistoryNavigation]);

  const [allAgents, setAllAgents] = useState<AgentSummary[]>([]);
  useEffect(() => {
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
  }, [refreshKey]);
  // Keep the agent list in sync with edits made in the Settings panel
  // without relying on the refreshKey round-trip (Settings modal only bumps
  // the key through onSettingsChanged for general settings).
  useEffect(() => {
    const onUpdated = (e: Event) => {
      const ws = (e as CustomEvent).detail as AgentSummary | null;
      if (!ws?.id) return;
      registerAgentColors([ws]);
      setAllAgents((prev) => {
        const idx = prev.findIndex((w) => w.id === ws.id);
        if (idx < 0) return [...prev, ws];
        const next = prev.slice();
        next[idx] = ws;
        return next;
      });
    };
    const onDeleted = (e: Event) => {
      const detail = (e as CustomEvent).detail as { id?: string } | null;
      if (!detail?.id) return;
      setAllAgents((prev) => prev.filter((w) => w.id !== detail.id));
    };
    const onListUpdated = (e: Event) => {
      const list = (e as CustomEvent).detail as AgentSummary[] | null;
      if (!Array.isArray(list)) return;
      registerAgentColors(list);
      setAllAgents(list);
    };
    window.addEventListener('quartet:agent-updated', onUpdated);
    window.addEventListener('quartet:agent-deleted', onDeleted);
    window.addEventListener('quartet:agent-list-updated', onListUpdated);
    return () => {
      window.removeEventListener('quartet:agent-updated', onUpdated);
      window.removeEventListener('quartet:agent-deleted', onDeleted);
      window.removeEventListener('quartet:agent-list-updated', onListUpdated);
    };
  }, []);

  // Footer agent-tag switcher state. Mirrors the chat-page ChatInput
  // behavior so the "Agent(name) : path" row in the home compose area is
  // itself a clickable switcher (not just a viewer).
  const [wsSwitchOpen, setWsSwitchOpen] = useState(false);
  const wsSwitchRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!wsSwitchOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (!wsSwitchRef.current?.contains(e.target as Node)) setWsSwitchOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [wsSwitchOpen]);
  const canSwitchAgentInFooter = !!(onSelectAgent && allAgents.length > 0);
  const activeAgent = allAgents.find((item) => item.id === agentId) ?? agent;
  const avatarUrl = activeAgent?.avatarUrl;
  const chosenWorkdir = newLocation && selectedDirectory?.agentId === agentId ? selectedDirectory?.workdir : undefined;
  const dynamicOverride = newLocation && !chosenWorkdir && !!activeAgent?.workdirTemplate;
  const resolvedWorkdirs = useAgentWorkdirs(dynamicOverride && canExecuteJobs && connected ? environmentId : undefined, [activeAgent], refreshKey);
  const resolvedWorkdir = agentId ? resolvedWorkdirs[agentId] : undefined;
  const composerWorkdir = chosenWorkdir ?? (dynamicOverride ? resolvedWorkdir?.workdir ?? '' : workdir);
  const workdirError = dynamicOverride ? resolvedWorkdir?.error : !newLocation ? activeAgent?.workdirError : undefined;
  const missingAgentDir = !!activeAgent && !composerWorkdir;
  // Current git branch of the home compose workdir, shown in the agent tag.
  const gitBranch = useGitBranch(composerWorkdir, canReadFiles, environmentId);

  const composerLocked = isInitializing || !jobEnable || !connected;
  const fileMention = useComposerMention({
    source: input,
    setSource: setInput,
    textareaRef,
    workdir: canReadFiles && !composerLocked ? composerWorkdir : undefined,
    environmentId,
  });
  useAutosizeTextarea(textareaRef, fileMention.text);

  // Slash ("/") completion on the home page: skills only (built-in commands
  // like /agent operate on an existing chat), plus the skill-name chip
  // highlight backdrop. Shared with ChatInput — see SlashCompletion.tsx.
  const {
    slashPrefix,
    slashItems,
    slashActiveIdx,
    setSlashActiveIdx,
    updateSlash,
    applySlashItem,
    closeSlash,
    skillNameSet,
    imeComposing,
    compositionHandlers,
  } = useSlashCompletion({ setInput, textareaRef, includeCommands: false, agentId: newLocation ? undefined : agentId, environmentId, workdir: composerWorkdir });
  const backdropRef = useRef<HTMLDivElement>(null);
  const handleImageSelect = useCallback(async (files: FileList | null) => {
    await addAttachments(files);
  }, [addAttachments]);
  const homeAttachmentDropDisabled = !canWriteFiles || composerLocked;
  const { isDraggingAttachment, attachmentDropHandlers } = useAttachmentDrop(
    addAttachments,
    homeAttachmentDropDisabled,
  );

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    if (!canWriteFiles) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        const file = items[i].getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      const dt = new DataTransfer();
      imageFiles.forEach((f) => dt.items.add(f));
      handleImageSelect(dt.files);
    }
  }, [canWriteFiles, handleImageSelect]);

  const loadedAIProviderRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!canExecuteJobs || !canReadAIProviders) {
      loadedAIProviderRequest.current = null;
      ++configurationRequest.current;
      setApplyingPresetConfiguration(false);
      setAIProviders([]);
      setAIProvidersLoaded(true);
      setJobEnable(false);
      return;
    }
    const request = JSON.stringify([agentId, agentWorkdir, environmentId, refreshKey]);
    if (!connected || loadedAIProviderRequest.current === request) return;
    let cancelled = false;
    const configuration = ++configurationRequest.current;
    setApplyingPresetConfiguration(false);
    setAIProvidersLoaded(false);
    void migrateStoredAIProviderReferences(agentId)
      .then(() => fetchAIProviderList(environmentId))
      .then(({ aiProviders: list, workdir: wd, jobEnable: je }) => {
        if (cancelled) return;
        loadedAIProviderRequest.current = request;
        setJobEnable(je);
        setAcpConfigError(null);

        // Job creation fills in an active agent's workdir while its record is loading.
        setWorkdir(agentId ? (agentWorkdir || '') : wd);
        if (list.length === 0) {
          setAIProviders(list);
          setAIProvidersLoaded(true);
          return;
        }

        const prefs = loadAgentPrefs(agentId);
        const savedType = loadLastAIProviderType();

        const pickIdx = (id: string | undefined | null) => {
          if (!id) return -1;
          return list.findIndex((a) => a.type === id || a.ai_provider_id === id);
        };

        const defaultIdx = pickIdx(prefs.defaultAIProvider);
        let idx = defaultIdx;
        if (idx < 0 && !agentId) idx = pickIdx(savedType);
        if (idx < 0) idx = 0;

        const provider = list[idx];
        const models = provider.models?.availableModels ?? [];
        const agentDefaults = idx === defaultIdx ? prefs : undefined;
        const agentModel = models.find(model => model.modelId === agentDefaults?.defaultModel);
        const selected = withSelectedModel(provider, (agentModel ?? models[0])?.modelId);
        const selectedModelId = selected.models?.currentModelId;
        setAIProviders(list.map((item, index) => index === idx ? selected : item));
        setSelectedIndex(idx);
        if (selectedModelId) {
          void relinkACPThoughtLevels(selected.type, selectedModelId, environmentId).then((state) => {
            if (cancelled || configuration !== configurationRequest.current) return;
            const preferred = agentDefaults?.defaultThoughtLevel;
            const thoughtLevels = preferred && state.availableThoughtLevels.some(level => level.id === preferred)
              ? { ...state, currentThoughtLevelId: preferred }
              : state;
            setAIProviders((prev) => prev.map((aiProvider, aiProviderIndex) =>
              aiProviderIndex === idx && aiProvider.type === selected.type && aiProvider.models?.currentModelId === selectedModelId
                ? { ...aiProvider, thoughtLevels }
                : aiProvider
            ));
          }).catch((err) => {
            if (cancelled || configuration !== configurationRequest.current) return;
            const msg = err instanceof Error ? err.message : String(err);
            setAcpConfigError(msg);
            console.error('[ChatPage] refresh initial ACP thought levels failed:', err);
          });
        }
        setAIProvidersLoaded(true);
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setAIProviders([]);
        setJobEnable(false);
        setAcpConfigError(message);
        setAIProvidersLoaded(true);
        console.error('Failed to fetch AI Provider list:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [canExecuteJobs, canReadAIProviders, connected, refreshKey, agentWorkdir, agentId, environmentId]);

  const selectedAIProvider = aiProvidersLoaded ? aiProviders[selectedIndex] ?? null : null;

  const handleSelectAIProvider = (id: string) => {
    const idx = aiProviders.findIndex(aiProvider => (aiProvider.ai_provider_id || aiProvider.type) === id);
    if (idx === -1) return;
    const request = ++configurationRequest.current;
    const aiProvider = aiProviders[idx];
    setSelectedIndex(idx);
    const selected = withSelectedModel(aiProvider, aiProvider.models?.availableModels?.[0]?.modelId);
    setAIProviders((prev) => prev.map((a, i) => i === idx ? selected : a));
    localStorage.setItem(LAST_AI_PROVIDER_TYPE_KEY, aiProvider.type);
    const selectedModelId = selected.models?.currentModelId;
    if (!selectedModelId) return;

    setAcpConfigError(null);
    void relinkACPThoughtLevels(selected.type, selectedModelId, environmentId).then((thoughtLevels) => {
      if (request !== configurationRequest.current) return;
      setAIProviders((prev) => prev.map((a, i) =>
        i === idx && a.type === selected.type && a.models?.currentModelId === selectedModelId
          ? { ...a, thoughtLevels }
          : a
      ));
    }).catch((err) => {
      if (request !== configurationRequest.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setAcpConfigError(msg);
      console.error('[ChatPage] refresh selected ACP thought levels failed:', err);
    });
  };

  const applyPresetConfiguration = async (preset: MessagePreset) => {
    if (!hasMessagePresetConfiguration(preset)) return;
    const provider = preset.aiProviderId ? findMessagePresetAIProvider(aiProviders, preset.aiProviderId) : selectedAIProvider;
    if (!provider) {
      setAcpConfigError(t('chat.presetProviderUnavailable', { id: preset.aiProviderId || t('groupChat.provider') }));
      return;
    }
    if (preset.modelId && !supportsMessagePresetModel(provider, preset.modelId)) {
      setAcpConfigError(t('chat.presetModelUnavailable', { id: preset.modelId, provider: provider.display_name || provider.type }));
      return;
    }
    const previousModel = selectedAIProvider?.models?.currentModelId || selectedAIProvider?.model_id || '';
    const previousThought = selectedAIProvider?.thoughtLevels?.currentThoughtLevelId;
    const nextModel = preset.modelId || (supportsMessagePresetModel(provider, previousModel) ? previousModel : '') ||
      provider.models?.availableModels?.[0]?.modelId || provider.models?.currentModelId || provider.model_id;
    if (preset.thoughtLevel && !nextModel) {
      setAcpConfigError(t('chat.presetThoughtLevelNeedsModel', { id: preset.thoughtLevel }));
      return;
    }
    if (provider === selectedAIProvider && nextModel === previousModel && !preset.thoughtLevel) return;

    const index = aiProviders.indexOf(provider);
    const request = ++configurationRequest.current;
    setAcpConfigError(null);
    setApplyingPresetConfiguration(true);
    try {
      const configuration = await previewMessagePresetConfiguration(provider, nextModel, preset.thoughtLevel, previousThought, environmentId);
      if (request !== configurationRequest.current) return;
      setAIProviders(current => current.map((item, idx) => idx === index ? { ...item, ...configuration } : item));
      setSelectedIndex(index);
    } catch (error) {
      if (request === configurationRequest.current) setAcpConfigError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === configurationRequest.current) setApplyingPresetConfiguration(false);
    }
  };

  // A model switch fetches its thought levels without carrying over the previous selection.
  const applyACPConfig = useCallback(
    async (
      target: ACPConfigTarget,
      idx: number,
      change: { model?: string; thoughtLevel?: string },
      rollback: () => void,
    ) => {
      const aiProvider = aiProviders[idx];
      if (!aiProvider) return;
      const request = ++configurationRequest.current;
      setAcpConfigError(null);
      try {
        const state: ACPConfigState = await setACPConfig({
          target,
          aiProviderType: aiProvider.type,
          environmentId,
          model: change.model ?? aiProvider.models?.currentModelId,
          thoughtLevel: target === 'model' ? undefined : change.thoughtLevel ?? aiProvider.thoughtLevels?.currentThoughtLevelId,
        });
        if (request !== configurationRequest.current) return;
        setAIProviders((prev) => prev.map((a, i) =>
          i === idx
            ? {
                ...a,
                models: state.models ?? a.models,
                thoughtLevels: target === 'model' ? state.thoughtLevels : state.thoughtLevels ?? a.thoughtLevels,
              }
            : a
        ));
      } catch (err) {
        if (request !== configurationRequest.current) return;
        rollback();
        const msg = err instanceof Error ? err.message : String(err);
        setAcpConfigError(msg);
        console.error(`[ChatPage] set ACP ${target} failed:`, err);
      }
    },
    [aiProviders, environmentId],
  );

  const handleSelectModel = useCallback((modelId: string) => {
    const aiProvider = aiProviders[selectedIndex];
    if (!aiProvider?.models) return;
    const prevModelId = aiProvider.models.currentModelId;
    if (modelId === prevModelId) return;
    // Optimistic: reflect the pick immediately, then push it to a throwaway
    // ACP session and merge back the refreshed (linked) lists. Roll back on
    // failure so the dropdown never shows a selection the AI Provider rejected.
    setAIProviders((prev) => prev.map((a, idx) =>
      idx === selectedIndex && a.models
        ? { ...a, models: { ...a.models, currentModelId: modelId } }
        : a
    ));
    void applyACPConfig('model', selectedIndex, { model: modelId }, () => {
      setAIProviders((prev) => prev.map((a, idx) =>
        idx === selectedIndex && a.models
          ? { ...a, models: { ...a.models, currentModelId: prevModelId } }
          : a
      ));
    });
  }, [aiProviders, selectedIndex, applyACPConfig]);

  const handleSelectThoughtLevel = useCallback((thoughtLevelId: string) => {
    const aiProvider = aiProviders[selectedIndex];
    if (!aiProvider?.thoughtLevels) return;
    const prevLevelId = aiProvider.thoughtLevels.currentThoughtLevelId;
    if (thoughtLevelId === prevLevelId) return;
    setAIProviders((prev) => prev.map((a, idx) =>
      idx === selectedIndex && a.thoughtLevels
        ? { ...a, thoughtLevels: { ...a.thoughtLevels, currentThoughtLevelId: thoughtLevelId } }
        : a
    ));
    void applyACPConfig('thoughtLevel', selectedIndex, { thoughtLevel: thoughtLevelId }, () => {
      setAIProviders((prev) => prev.map((a, idx) =>
        idx === selectedIndex && a.thoughtLevels
          ? { ...a, thoughtLevels: { ...a.thoughtLevels, currentThoughtLevelId: prevLevelId } }
          : a
      ));
    });
  }, [aiProviders, selectedIndex, applyACPConfig]);

  const submittingRef = useRef(false);
  const handleSubmit = async () => {
    const hasContent = input.trim() || pendingAttachments.length > 0 || pickedImageUrls.length > 0 || pickedFileAttachments.length > 0;
    const allUploaded = pendingAttachments.every((attachment) => attachment.uploaded && !attachment.uploading);
    if (!hasContent || isInitializing || applyingPresetConfiguration || !selectedAIProvider || !jobEnable || missingAgentDir || submittingRef.current) return;
    if (fileMention.mentions.some(mention => mention.kind === 'file' && (mention.environmentId || 'local') !== environmentId)) {
      setAcpConfigError(t('executionEnvironments.foreignReference'));
      return;
    }
    if (pendingAttachments.length > 0 && !allUploaded) {
      const failedUpload = pendingAttachments.find((attachment) => attachment.error)?.error;
      if (failedUpload) showToast(t('chat.attachmentUploadFailed', { error: failedUpload }));
      return;
    }

    const uploaded = pendingAttachments.map((attachment) => attachment.uploaded).filter((attachment): attachment is UploadedAttachment => !!attachment);
    const imageUrls = [...pickedImageUrls, ...uploaded.filter((attachment) => attachment.isImage).map((attachment) => attachment.path)];
    const fileAttachments = [
      ...pickedFileAttachments,
      ...uploaded.filter((attachment) => !attachment.isImage).map(({ isImage: _isImage, ...attachment }) => attachment),
    ];
    const contentToSend = fileMentionPrompt(input, fileMention.mentions).trim() || (fileAttachments.length > 0 ? '[file]' : '[image]');

    submittingRef.current = true;
    try {
      const accepted = await onStartChat(
        contentToSend,
        selectedAIProvider.models?.currentModelId || selectedAIProvider.model_id,
        selectedAIProvider.type,
        imageUrls.length > 0 ? imageUrls : undefined,
        fileAttachments.length > 0 ? fileAttachments : undefined,
        selectedAIProvider.thoughtLevels?.currentThoughtLevelId,
        environmentSelection ? { environmentId, workdir: newLocation ? composerWorkdir : undefined } : undefined,
      );
      if (!accepted) return;
    } finally {
      submittingRef.current = false;
    }

    appendLocalSentMessage({
      content: input.trim() || contentToSend,
      imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
      fileAttachments: fileAttachments.length > 0 ? fileAttachments : undefined,
    });

    clearComposerDraft();
    clearAttachments();
    fileMention.close();
    closeSlash();
    resetHistoryNavigation();
  };

  const handleRemovePickedImage = useCallback((url: string) => {
    setPickedImageUrls((prev) => prev.filter((u) => u !== url));
  }, [setPickedImageUrls]);

  const handleRemovePickedFile = useCallback((path: string) => {
    setPickedFileAttachments((previous) => previous.filter((file) => file.path !== path));
  }, [setPickedFileAttachments]);

  function applyHistoryItem(item: SentMessageHistoryItem) {
    setComposerDraft(composerDraftFromHistory(item));
    clearAttachments();
    fileMention.close();
    closeSlash();
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  }

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const { value, selectionStart } = e.currentTarget;
    const mentionActive = fileMention.update(value, selectionStart, (e.nativeEvent as InputEvent).inputType);
    // Any manual edits exit history navigation.
    resetHistoryNavigation();
    updateSlash(value, mentionActive);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Ignore Enter during IME composition (CJK input methods)
    if (isImeComposing(e)) return;
    // Slash completion navigation takes priority over plain Enter.
    if (slashCompletionKeyDown(e, slashItems, slashActiveIdx, setSlashActiveIdx, applySlashItem, closeSlash)) {
      return;
    }
    if (fileMention.keyDown(e)) return;

    if (slashPrefix == null && !fileMention.open && historyKeyDown(e)) return;

    if (e.key === 'Enter') {
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        const { selectionStart, selectionEnd } = e.currentTarget;
        fileMention.replace(selectionStart, selectionEnd, '\n');
      } else if (!e.shiftKey) {
        e.preventDefault();
        handleSubmit();
      }
    }
  };

  const taskList = useTaskList(canReadJobs, { prefetch: true, refreshKey });
  return (
    <div className="home-page" data-testid="home-page">
      <HomeHeader
        agentTitle={agentTitle}
        agentAvatarUrl={avatarUrl}
        workdir={composerWorkdir}
        terminalTarget={newLocation ? dynamicOverride && !composerWorkdir ? undefined : { environmentId, workdir: composerWorkdir || undefined }
          : agentId ? { agentId, workdir: composerWorkdir || undefined } : undefined}
        environmentId={environmentId}
        refreshKey={refreshKey}
        jobListCache={taskList.cache}
        onOpenTaskList={canReadJobs ? taskList.open : undefined}
      />

      {taskList.isOpen && (
        <TaskListDialog
          taskList={taskList}
          agents={allAgents}
          aiProviders={aiProviders}
          onSelectJob={onSelectJob}
        />
      )}

      <div className="home-input-container">
      {connected && (acpConfigError || environmentError || workdirError) && (
        <div className="acp-config-error" data-testid="acp-config-error" role="alert">
          <span>{acpConfigError || environmentError || workdirError}</span>
          {acpConfigError && <button type="button" onClick={() => setAcpConfigError(null)} aria-label="dismiss">×</button>}
        </div>
      )}
      <div
        className={`chat-input-wrapper${isDraggingAttachment ? ' attachment-drag-active' : ''}`}
        {...attachmentDropHandlers}
      >
          {isDraggingAttachment && (
            <div className="attachment-drop-overlay" data-testid="attachment-drop-overlay">
              {t('chat.dropAttachment')}
            </div>
          )}
          {fileMention.open && (
            <FileMention
              listId={fileMention.listId}
              keyword={fileMention.open.keyword}
              workdir={fileMention.open.workdir}
              environmentId={environmentId}
              onSelect={fileMention.select}
              onClose={fileMention.close}
              activeIndex={fileMention.activeIndex}
              onActiveIndexChange={fileMention.setActiveIndex}
            />
          )}
          <PendingAttachmentPreviews attachments={pendingAttachments} onRemove={removeAttachment} />
          <UploadedImagePreviews imageUrls={pickedImageUrls} onRemove={handleRemovePickedImage} />
          <UploadedFilePreviews attachments={pickedFileAttachments} onRemove={handleRemovePickedFile} />
          <SlashFloater items={slashItems} activeIdx={slashActiveIdx} onPick={applySlashItem} onActiveIdxChange={setSlashActiveIdx} />
          <div className={`chat-input-editor${imeComposing ? ' composing' : ''}`}>
            <ComposerBackdrop
              input={fileMention.text}
              mentions={fileMention.mentions}
              skillNameSet={skillNameSet}
              backdropRef={backdropRef}
            />
            <textarea
              ref={textareaRef}
              className="chat-input"
              value={fileMention.text}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              {...fileMention.textareaProps}
              {...compositionHandlers}
              onScroll={(e) => {
                if (backdropRef.current) {
                  backdropRef.current.scrollTop = e.currentTarget.scrollTop;
                }
              }}
              onBlur={() => {
                // On iOS Chrome, force scroll reset after keyboard dismiss
                // to prevent residual viewport offset
                const resetScroll = () => {
                  window.scrollTo(0, 0);
                  document.body.scrollTop = 0;
                  document.documentElement.scrollTop = 0;
                };
                resetScroll();
                setTimeout(resetScroll, 50);
                setTimeout(resetScroll, 150);
              }}
              placeholder="Ask anything (Press Shift + Enter for a new line)"
              disabled={composerLocked}
              rows={1}
            />
          </div>
          {canWriteFiles && <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => { handleImageSelect(e.target.files); e.target.value = ''; }}
          />}
          <div className="chat-input-footer">
            <div className="chat-input-options" aria-busy={applyingPresetConfiguration}>
              {canExecuteJobs && <ChatExecutionEnvironmentPicker environments={environments} value={environmentSelection}
                defaultEnvironmentId={agentEnvironmentId} disabled={isInitializing || applyingPresetConfiguration}
                onChange={id => {
                  if ((id || agentEnvironmentId) !== environmentId) {
                    loadedAIProviderRequest.current = null;
                    setAIProvidersLoaded(false);
                  }
                  setEnvironmentSelection(id);
                  setSelectedDirectory(undefined);
                  fileMention.close();
                  closeSlash();
                }}
                folder={newLocation && canReadFiles ? {
                  environmentId, workdir: composerWorkdir, onChange: workdir => setSelectedDirectory({ agentId, workdir }),
                } : undefined} />}
              {!aiProvidersLoaded ? (
                <div className="chat-model-selector">
                  <div className="model-tag disabled home-ai-provider-loading" aria-live="polite">
                    <span>{t('home.loadingAIProviders')}</span>
                  </div>
                </div>
              ) : aiProviders.length === 0 ? (
                <div className="chat-model-selector">
                  <button
                    type="button"
                    className="model-tag home-ai-provider-empty-trigger"
                    onClick={onOpenAIProviderSettings}
                    title={t('home.aiProviderSetupHint')}
                    aria-label={t('home.aiProviderSetupHint')}
                    data-testid="install-ai-provider-entry"
                  >
                    <svg className="home-ai-provider-empty-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M12 8v8M8 12h8" />
                    </svg>
                    <span>{t('home.aiProviderSetupNeeded')}</span>
                    <span className="home-ai-provider-empty-action">
                      {t('home.aiProviderSetupAction')}
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </span>
                  </button>
                </div>
              ) : (
                <AIProviderPicker
                  label={t('sidebar.selectAIProvider')}
                  value={selectedAIProvider?.ai_provider_id || selectedAIProvider?.type || ''}
                  aiProviders={aiProviders}
                  disabled={applyingPresetConfiguration}
                  onChange={handleSelectAIProvider}
                />
              )}
              {selectedAIProvider?.models?.availableModels?.length ? (
                <ModelPicker
                  label={t('chat.selectModel')}
                  value={selectedAIProvider.models.currentModelId}
                  models={selectedAIProvider.models.availableModels}
                  disabled={applyingPresetConfiguration}
                  onChange={handleSelectModel}
                />
              ) : null}
              {!!selectedAIProvider?.thoughtLevels?.availableThoughtLevels?.length && (
                <ThoughtLevelPicker
                  label={t('groupChat.thoughtLevel')}
                  value={selectedAIProvider.thoughtLevels.currentThoughtLevelId}
                  levels={selectedAIProvider.thoughtLevels.availableThoughtLevels}
                  includeDefault={false}
                  disabled={applyingPresetConfiguration}
                  onChange={handleSelectThoughtLevel}
                />
              )}
              <DurationBadge variant="total" showIcon showZero />
              <TokenUsageBadge totalTokens={0} estimated />
            </div>
            {canReadStats && <SystemStatsRings environmentId={agentId ? environmentId || 'local' : null} />}
            <AIProviderUsageCard
              environmentId={environmentId}
              aiProviderType={selectedAIProvider?.type}
              displayName={selectedAIProvider?.display_name}
              canSwitchCodexAccount={principal?.permissions.includes('ai-provider.manage')}
              actions={<>
              <MessagePresetHistoryMenu
                disabled={!jobEnable || isInitializing || !aiProvidersLoaded || applyingPresetConfiguration}
                isMobile={isMobile}
                historyItems={historyItems}
                onApplyPreset={(preset) => {
                  const { content } = preset;
                  setComposerDraft((current) => ({
                    ...current,
                    text: current.text ? `${current.text}\n\n${content}` : content,
                  }));
                  fileMention.close();
                  closeSlash();
                  resetHistoryNavigation();
                  void applyPresetConfiguration(preset);
                  requestAnimationFrame(() => {
                    textareaRef.current?.focus();
                    if (textareaRef.current) textareaRef.current.selectionStart = textareaRef.current.selectionEnd = textareaRef.current.value.length;
                  });
                }}
                onApplyHistory={(item) => {
                  resetHistoryNavigation();
                  applyHistoryItem(item);
                }}
              />
              {canWriteFiles && <button
                className="chat-btn upload-btn"
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isInitializing || !jobEnable || !connected}
                aria-label={t('chat.uploadAttachment')}
                title={t('chat.uploadAttachment')}
              >
                <AttachmentIcon />
              </button>}
              </>}
              send={<button
                className="chat-btn send-btn"
                onClick={handleSubmit}
                disabled={(!input.trim() && pendingAttachments.length === 0 && pickedImageUrls.length === 0 && pickedFileAttachments.length === 0) || isInitializing || applyingPresetConfiguration || !selectedAIProvider || !jobEnable || !connected || missingAgentDir || pendingAttachments.some((attachment) => attachment.uploading)}
                aria-label={t('chat.sendMessage')}
                data-testid="home-send-button"
              >
                <SendIcon />
              </button>}
            />
          </div>
          {selectedAIProvider && (
            <div
              ref={wsSwitchRef}
              className={`workdir-row ${canSwitchAgentInFooter ? 'switchable' : ''}`}
              data-testid="agent-footer"
              title={
                canSwitchAgentInFooter
                  ? '切换Agent'
                  : `${agentTitle || agentId || ''} : ${composerWorkdir}`
              }
              onClick={canSwitchAgentInFooter ? () => setWsSwitchOpen((v) => !v) : undefined}
            >
              {agentId && (
                <span
                  className="workdir-ws-strip"
                  style={{ backgroundColor: agentColor(agentId) }}
                  aria-hidden
                />
              )}
              <AgentAvatar name={agentTitle || agentId || ''} avatarUrl={avatarUrl} color={agentColor(agentId)} size={20} />
              <span className="workdir-label">{agentTitle || agentId || '—'}</span>
              <span className="workdir-path-branch">
                <code className="workdir-path">
                  {composerWorkdir || (missingAgentDir ? t('settings.agent.noWorkdir') : '—')}
                </code>
                {gitBranch && (
                  <span className="workdir-branch" title={`git: ${gitBranch}`}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <circle cx="6" cy="6" r="2.5" />
                      <circle cx="6" cy="18" r="2.5" />
                      <circle cx="18" cy="7" r="2.5" />
                      <path d="M6 8.5v7" />
                      <path d="M18 9.5c0 3-3 3.5-6 4.5" />
                    </svg>
                    <span className="workdir-branch-name">{gitBranch}</span>
                  </span>
                )}
              </span>
              {canSwitchAgentInFooter && (
                <span className="dropdown-chevron workdir-switch-caret" data-open={wsSwitchOpen} aria-hidden="true" />
              )}
              <button className="workdir-copy" onClick={(e) => { e.stopPropagation(); copyToClipboard(composerWorkdir); }} title="Copy path">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                </svg>
              </button>
              {canSwitchAgentInFooter && wsSwitchOpen && wsSwitchRef.current && createPortal(
                (() => {
                  const rect = wsSwitchRef.current.getBoundingClientRect();
                  return (
                    <div
                      className="workdir-switch-dropdown"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        position: 'fixed',
                        left: rect.left,
                        bottom: window.innerHeight - rect.top + 4,
                        zIndex: 9999,
                      }}
                    >
                      {allAgents.map((ws) => (
                        <div
                          key={ws.id}
                          className={`workdir-switch-item ${ws.id === agentId ? 'active' : ''}`}
                          onClick={() => {
                            setWsSwitchOpen(false);
                            if (ws.id !== agentId) onSelectAgent?.(ws);
                          }}
                          title={ws.workdir}
                        >
                          <AgentAvatar name={ws.title || ws.id} avatarUrl={ws.avatarUrl} color={agentColor(ws)} size={22} />
                          <span className="workdir-switch-item-title">{ws.title || ws.id}</span>
                          <span className="workdir-switch-item-path">{ws.workdir || t('settings.agent.noWorkdir')}</span>
                        </div>
                      ))}
                    </div>
                  );
                })(),
                document.body
              )}
            </div>
          )}
        </div>
      </div>


    </div>
  );
}
