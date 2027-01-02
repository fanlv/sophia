import { ChevronDown, ChevronRight, Paperclip, Play, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../auth';
import { fetchAIProviderList, fetchChatAIProviderCatalog } from '../api/aiProviders';
import { deleteJob } from '../api/jobs';
import { requestJSON } from '../api/requestJSON';
import { useConfirmation } from '../contexts/Confirmation';
import { useConnectionStatus } from '../contexts/ConnectionStatus';
import { ServerClockProvider } from '../contexts/ServerClock';
import { useACPThoughtLevels } from '../hooks/useACPThoughtLevels';
import { useAttachmentDrop } from '../hooks/useAttachmentDrop';
import type { ChatSessionCard, RunningChatSession } from '../hooks/useChatSessionCards';
import { useChatExecutionEnvironments } from '../hooks/useChatExecutionEnvironments';
import { useAgentWorkdirs } from '../hooks/useAgentWorkdirs';
import { useComposerMention } from '../hooks/useComposerMention';
import { groupChatRowID, useGroupChatTimeline, type GroupChatPage, type GroupChatReadOptions } from '../hooks/useGroupChatTimeline';
import { useIsMobile } from '../hooks/useIsMobile';
import { useMessageListScrollbarGutter } from '../hooks/useMessageListScrollbarGutter';
import { usePendingAttachments, uploadChatAttachment } from '../hooks/usePendingAttachments';
import { useSentMessageHistoryNavigation } from '../hooks/useSentMessageHistoryNavigation';
import { sessionFavoriteKey, type SessionFavorites } from '../hooks/useSessionFavorites';
import { useTaskList } from '../hooks/useTaskList';
import { MessageRoleEnum, MessageStatusEnum, type AIProviderInfo, type AgentSummary, type FileAttachment, type SessionThoughtLevelState } from '../types';
import { aiProviderConfigurationLabels, modelDisplayName } from '../utils/aiProviderDisplay';
import { jobListEntryUrl } from '../utils/appRoute';
import { createAgentMention, fileMentionPrompt, projectComposerMentions, projectFileMentions, removeAgentMentions } from '../utils/fileMentions';
import { isImeComposing } from '../utils/keyboard';
import { findMessagePresetAIProvider, hasMessagePresetConfiguration, supportsMessagePresetModel, type MessagePreset } from '../utils/messagePresets';
import { appendLocalSentMessage, composerDraftFromHistory, type SentMessageHistoryItem } from '../utils/sentMessageHistory';
import { findMainAgent } from '../utils/agent';
import { formatMessageTime } from '../utils/time';
import { AgentAvatar } from './AgentAvatar';
import { ChatModelConfigurationPicker } from './AIProviderModelPicker';
import { useManusDevice } from '../hooks/useManusDevice';
import { PendingAttachmentPreviews, UploadedFilePreviews, UploadedImagePreviews } from './AttachmentPreviews';
import { ChatComposerEditor, ChatComposerToolbar, ChatProviderCatalogStatus } from './ChatComposer';
import { ChatMessageQueue, type ChatQueuedRow } from './ChatMessageQueue';
import { ChatExecutionEnvironmentPicker } from './ChatExecutionEnvironmentPicker';
import { DeleteJobDialog } from './DeleteJobDialog';
import { ErrorDisclosure } from './ErrorDisclosure';
import { ReplyExecutionEnvironment } from './ExecutionEnvironmentPicker';
import { FileMention } from './FileMention';
import { MentionPicker } from './MentionPicker';
import { GroupChatReply, type GroupMessage } from './GroupChatReply';
import { GroupChatSendButton } from './GroupChatSendButton';
import { HomeHeader } from './HomeHeader';
import { MessageItem, MessageReplyButton, MessageReplyPreview } from './MessageItem';
import { ChatLoadingSkeleton } from './LoadingSkeleton';
import { RunningChatSessions } from './RunningChatSessions';
import { SidebarIcon } from './SidebarControls';
import { SophiaLogo } from './SophiaLogo';
import { TaskListDialog } from './TaskListDialog';
import { TimelineBackToBottom } from './TimelineBackToBottom';
import { UserMessageNavigator } from './UserMessageNavigator';
import './MessageList.css';
import './GroupChatHome.css';

const post = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

function sendPost<T>(url: string, body: unknown) {
  return requestJSON<T>(url, { ...post(body), signal: AbortSignal.timeout(60_000) });
}

function groupPage({ before, revision, session, knownJobs, signal }: GroupChatReadOptions) {
  const params = new URLSearchParams();
  if (before) params.set('before', before);
  if (revision) params.set('revision', revision);
  if (session?.completionVersion) {
    params.set('completedJobId', session.jobId);
    params.set('completionVersion', String(session.completionVersion));
  } else if (session) {
    params.set('runningJobId', session.jobId);
  }
  if (knownJobs) params.set('knownJobs', JSON.stringify(knownJobs));
  return requestJSON<GroupChatPage>(`/api/v1/job/group-chat?${params}`, { signal });
}

const emptyProviders: AIProviderInfo[] = [];
const providerID = (provider: AIProviderInfo) => provider.ai_provider_id || provider.type;
const compactMessagesKey = 'sophia:home-compact-messages';

function readCompactMessages() {
  try { return localStorage.getItem(compactMessagesKey) === 'true'; } catch { return false; }
}

function messageExcerpt(row: Pick<GroupMessage, 'content' | 'role' | 'imageUrls' | 'fileAttachments'>) {
  const source = row.content.trim();
  if ((source === '[image]' && row.imageUrls?.length) || (source === '[file]' && row.fileAttachments?.length)) return '';
  const text = projectComposerMentions(source.slice(0, 4096), row.role === MessageRoleEnum.USER).text
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)[\s\S]*?(?:^ {0,3}\1[ \t]*\r?$|(?![\s\S]))/gm, ' ')
    .replace(/^[ \t]*\|[^\n]*\|[ \t]*\r?$/gm, ' ')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*|[-+*][ \t]+|\d+\.[ \t]+)/gm, '')
    .replace(/(\*\*|__|~~|`)([^\n]+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = Array.from(text);
  return characters.length > 160 ? characters.slice(0, 160).join('') + '…' : text;
}

function CompactMessageExcerpt({ text, row }: { text: string; row?: GroupMessage }) {
  const { t } = useTranslation();
  const attachments = (row?.imageUrls?.length ?? 0) + (row?.fileAttachments?.length ?? 0);
  return <>
    {text && <span className="group-chat-preview-text">{text}</span>}
    {attachments > 0 && <span className="group-chat-preview-attachments" role="img"
      aria-label={t('groupChat.compact.attachments', { count: attachments })}>
      <Paperclip size={13} aria-hidden="true" /> {attachments}
    </span>}
  </>;
}

interface ConfigurationChoices {
  primaryId: string;
  aiProviderId?: string;
  modelId?: string;
  thoughtLevel?: string;
}

function agentConfiguration(agent: AgentSummary | undefined, providers: AIProviderInfo[], choices?: ConfigurationChoices,
  linkedLevels?: SessionThoughtLevelState | null) {
  const defaultProvider = providers.find(item => agent?.defaultAIProvider === providerID(item) || agent?.defaultAIProvider === item.type);
  const provider = providers.find(item => providerID(item) === choices?.aiProviderId) || defaultProvider || providers[0];
  const models = provider?.models?.availableModels ?? [];
  const defaultModel = provider === defaultProvider ? agent?.defaultModel : undefined;
  const modelId = choices?.modelId || (models.some(model => model.modelId === defaultModel) ? defaultModel : '') ||
    provider?.models?.currentModelId || provider?.model_id || '';
  const levelState = linkedLevels === undefined ? provider?.thoughtLevels : linkedLevels;
  const levels = levelState?.availableThoughtLevels ?? [];
  const defaultLevel = provider === defaultProvider && !choices?.modelId ? agent?.defaultThoughtLevel : undefined;
  const thoughtLevel = choices?.thoughtLevel ?? ((levels.some(level => level.id === defaultLevel) ? defaultLevel : '') ||
    levelState?.currentThoughtLevelId || '');
  return { provider, models, modelId, thoughtLevel };
}

interface SendIntent {
  key: string;
  id: string;
  timestamp: number;
  accepted: boolean;
  copiedFiles?: Map<string, FileAttachment>;
}

type LocalMessage = GroupMessage & { deliveryStatus: 'sending' | 'sent' };

const queueWaitLabels: Record<string, string> = {
  quota_waiting: 'chat.queueWaitQuota',
  quota_account_waiting: 'chat.queueWaitAccount',
  quota_dispatch_waiting: 'chat.waitingToSend',
  environment_waiting: 'chat.queueWaitEnvironment',
};

export function GroupChatHome({ active, onOpenConversation, onOpenSessionJob, refreshKey, logoUrl, sessionFavorites }: {
  active: boolean;
  onOpenConversation: (jobId: string, agentId?: string, sessionId?: string) => void;
  onOpenSessionJob: (session: RunningChatSession) => void;
  refreshKey?: number;
  logoUrl?: string;
  sessionFavorites: SessionFavorites;
}) {
  const { t } = useTranslation();
  const confirm = useConfirmation();
  const principal = useAuthPrincipal();
  const { status: connectionStatus } = useConnectionStatus();
  const isMobile = useIsMobile();
  const canRead = principal?.permissions.includes('job.read') ?? false;
  const canExecute = principal?.permissions.includes('job.execute') ?? false;
  const canManageJobs = principal?.permissions.includes('job.manage') ?? false;
  const canReadFiles = principal?.permissions.includes('file.read') ?? false;
  const canReadAgents = principal?.permissions.includes('agent.read') ?? false;
  const canReadStats = principal?.permissions.includes('stats.read') ?? false;
  const canReadAIProviders = principal?.permissions.includes('ai-provider.read') ?? false;
  const { items: favorites, keys: favoriteKeys, updating: updatingFavorite, setFavorite, refresh: refreshFavorites } = sessionFavorites;
  const attachments = usePendingAttachments(uploadChatAttachment);
  const taskList = useTaskList(canRead && active, { refreshKey });
  const [agentList, setAgentList] = useState<{ agents: AgentSummary[]; refreshKey?: number }>();
  const [providerLists, setProviderLists] = useState<Record<string, Awaited<ReturnType<typeof fetchAIProviderList>>>>({});
  const [providerCatalogRetry, retryProviderCatalog] = useState(0);
  const [providerCatalogResult, setProviderCatalogResult] = useState<{ request: string; error?: string }>();
  const [draft, setDraft] = useState('');
  const [restoredAttachments, setRestoredAttachments] = useState<Pick<SentMessageHistoryItem, 'imageUrls' | 'fileAttachments'>>({});
  const [reply, setReply] = useState<GroupMessage>();
  const [homeEnvironment, setHomeEnvironment] = useState('');
  const [replyEnvironment, setReplyEnvironment] = useState('');
  const { environments, error: environmentError } = useChatExecutionEnvironments(active && (canRead || canExecute), refreshKey);
  const [choicesByAgent, setChoicesByAgent] = useState<Record<string, ConfigurationChoices>>({});
  const [toolAgentId, setToolAgentId] = useState('');
  function setConfigurationChoices(choices: ConfigurationChoices) {
    setChoicesByAgent(current => ({ ...current, [choices.primaryId]: choices }));
  }
  const [replyConfigurationChoices, setReplyConfigurationChoices] = useState<{
    replyId: string; aiProviderId?: string; modelId?: string; thoughtLevel?: string;
  }>();
  const [composing, setComposing] = useState(false);
  const [error, setError] = useState('');
  const [jobToDelete, setJobToDelete] = useState<GroupMessage>();
  const [deletingJob, setDeletingJob] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sending, setSending] = useState(false);
  const [localMessages, setLocalMessages] = useState<LocalMessage[]>([]);
  const [compactMessages, setCompactMessages] = useState(readCompactMessages);
  const [expandedMessage, setExpandedMessage] = useState<string>();
  const intents = useRef(new Map<string, SendIntent>());
  const submitting = useRef(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const forgetRemovedMessages = useCallback((removed: (row: GroupMessage) => boolean) => {
    setReply(current => current && removed(current) ? undefined : current);
    setJobToDelete(current => current && removed(current) ? undefined : current);
  }, []);
  const {
    timeline, content, rows, visibleRows, head, hasEarlier, hasEarlierPage, loadError, earlierFailure, loadingEarlier, showEarlierButton,
    showBackToBottom, hasPendingUpdates, getServerNow, refresh, onScroll, follow, beginBrowsing, preserveLayoutPosition,
    jumpToRow, jumpToSessionMessage, loadEarlier, cached, sessionCards, removeSessionCards,
  } = useGroupChatTimeline(active, canRead, groupPage, compactMessages ? 'compact:' + (expandedMessage ?? '') : 'full',
    principal?.user.id, forgetRemovedMessages);
  const homeQueue = head?.homeQueue;
  const toggleMessageDetails = useCallback((turnId: string, id: string) => {
    const expanding = expandedMessage !== turnId;
    preserveLayoutPosition({ id, reveal: expanding });
    setExpandedMessage(expanding ? turnId : undefined);
  }, [expandedMessage, preserveLayoutPosition]);

  function toggleCompactMessages() {
    const next = !compactMessages;
    preserveLayoutPosition();
    setExpandedMessage(undefined);
    setCompactMessages(next);
    try { localStorage.setItem(compactMessagesKey, String(next)); } catch { /* storage unavailable */ }
  }
  const confirmedIds = useMemo(() => new Set(rows.flatMap(row =>
    row.role === MessageRoleEnum.USER ? [row.id] : [])), [rows]);
  const timelineRows = useMemo<(GroupMessage | LocalMessage)[]>(() => [
    ...visibleRows.filter(row => row.role === MessageRoleEnum.USER || row.state === 'streaming' ||
      row.content.trim() !== '' || (row.activity?.length ?? 0) > 0 || !!row.error),
    ...localMessages.filter(row => !confirmedIds.has(row.id)),
  ], [visibleRows, localMessages, confirmedIds]);
  const userMessages = useMemo(() => rows.filter((row) => row.role === MessageRoleEnum.USER).map((row) => ({
    id: groupChatRowID(row), content: row.content, createdAt: row.timestamp,
    imageUrls: row.imageUrls, fileAttachments: row.fileAttachments,
  })), [rows]);

  useEffect(() => {
    setLocalMessages(current => current.some(row => confirmedIds.has(row.id))
      ? current.filter(row => !confirmedIds.has(row.id)) : current);
  }, [confirmedIds]);

  const agents = agentList?.agents ?? [];
  const mainAgent = findMainAgent(agents);
  const projection = useMemo(() => projectComposerMentions(draft, !reply), [draft, reply]);
  const mentionedIds = reply ? [] : [...new Set(projection.mentions.flatMap(item => item.kind === 'agent' ? [item.agentId] : []))];
  const needsToolAgent = mentionedIds.length > 1;
  const primaryId = (needsToolAgent ? mentionedIds.find(id => id === toolAgentId) : mentionedIds[0]) ?? '';
  const target = primaryId ? agents.find(agent => agent.id === primaryId) : needsToolAgent ? undefined : mainAgent;
  const defaultEnvironmentId = (reply ? reply.environmentId : target?.environmentId) || 'local';
  const environmentSelection = reply ? replyEnvironment : homeEnvironment;
  const targetEnvironmentId = environmentSelection || defaultEnvironmentId;
  const providerCatalogRequest = JSON.stringify([targetEnvironmentId, refreshKey, providerCatalogRetry]);
  const currentProviderCatalog = providerCatalogResult?.request === providerCatalogRequest ? providerCatalogResult : undefined;
  const providerCatalogPending = active && canReadAIProviders && !currentProviderCatalog;
  const providerCatalogError = currentProviderCatalog?.error;
  const providerCatalogUnavailable = providerCatalogPending || providerCatalogError !== undefined;
  const newLocation = targetEnvironmentId !== defaultEnvironmentId;
  const destinationAgents = reply ? [] : mentionedIds.length ? agents.filter(agent => mentionedIds.includes(agent.id)) : target ? [target] : [];
  const replyAgent = reply && agents.find(agent => agent.id === reply.agentId);
  const workdirAgents = reply ? (newLocation && replyAgent ? [replyAgent] : []) : destinationAgents.filter(agent =>
    homeEnvironment && homeEnvironment !== (agent.environmentId || 'local'));
  const resolvedWorkdirs = useAgentWorkdirs(active && canExecute && environmentSelection ? targetEnvironmentId : undefined, workdirAgents, refreshKey);
  const unresolvedWorkdir = workdirAgents.some(agent => agent.workdirTemplate && !resolvedWorkdirs[agent.id]?.workdir);
  const directoryForAgent = (agent: AgentSummary, environmentId: string) => {
    if (environmentId === (agent.environmentId || 'local')) return agent.workdir;
    return agent.workdirTemplate ? resolvedWorkdirs[agent.id]?.workdir ?? '' : agent.workdir;
  };
  const workdirErrors = reply
    ? [newLocation && replyAgent ? resolvedWorkdirs[replyAgent.id]?.error : undefined]
    : destinationAgents.map(agent => homeEnvironment && homeEnvironment !== (agent.environmentId || 'local')
      ? resolvedWorkdirs[agent.id]?.error : agent.workdirError);
  const statsAgent = mentionedIds.length ? agents.find(agent => agent.id === mentionedIds[0]) : mainAgent;
  const statsEnvironmentId = reply || environmentSelection ? targetEnvironmentId : statsAgent ? statsAgent.environmentId || 'local' : null;
  const providerCatalog = providerCatalogUnavailable ? emptyProviders : providerLists[targetEnvironmentId]?.aiProviders ?? emptyProviders;
  const providers = providerCatalog.filter(item => item.available !== false);
  const withoutAgents = removeAgentMentions(draft, projection);
  const fileReferences = projectFileMentions(withoutAgents).mentions.filter(mention => mention.kind === 'file');
  const messageContent = fileMentionPrompt(withoutAgents, fileReferences).trim();
  const replyDirectory = newLocation && replyAgent?.workdirTemplate ? resolvedWorkdirs[replyAgent.id]?.workdir ?? '' : reply?.workdir;
  const workdir = reply ? replyDirectory ?? '' : target ? directoryForAgent(target, targetEnvironmentId) : '';
  const needsResolvedWorkdir = newLocation && !!(reply ? replyAgent?.workdirTemplate : target?.workdirTemplate);
  const terminalTarget = newLocation || reply ? needsResolvedWorkdir && !workdir ? undefined : { environmentId: targetEnvironmentId, workdir: workdir || undefined }
    : target && { agentId: target.id };
  const restoredImages = restoredAttachments.imageUrls ?? [];
  const restoredFiles = restoredAttachments.fileAttachments ?? [];
  const hasAttachments = attachments.pendingAttachments.length > 0 || restoredImages.length > 0 || restoredFiles.length > 0;
  const { items: historyItems, keyDown: historyKeyDown, reset: resetHistoryNavigation } = useSentMessageHistoryNavigation({
    hasDraft: draft.length > 0 || hasAttachments,
    onRecall: applyHistoryItem,
    onRestore: clearDraft,
  });
  const { isDraggingAttachment, attachmentDropHandlers } = useAttachmentDrop(addAttachments, !active || !canExecute || sending);
  const composer = useComposerMention({
    source: draft,
    setSource: text => {
      resetHistoryNavigation();
      setDraft(text);
    },
    textareaRef: textarea,
    workdir: canReadFiles && !sending ? workdir : '',
    environmentId: targetEnvironmentId,
    includeAgents: !reply, allowAgentSearch: !reply && !sending,
  });
  const choices = choicesByAgent[primaryId];
  const { provider, models, modelId } = agentConfiguration(target, providers, choices);
  const defaultManusMode = target && provider &&
    (target.defaultAIProvider === providerID(provider) || target.defaultAIProvider === provider.type)
    ? target.defaultAcpMode : undefined;
  const manusDevice = useManusDevice(
    reply ? undefined : provider,
    JSON.stringify([primaryId, targetEnvironmentId]),
    defaultManusMode ? { defaultModeId: defaultManusMode } : undefined,
  );
  const activeReplyChoices = reply && replyConfigurationChoices?.replyId === reply.id ? replyConfigurationChoices : undefined;
  const originalReplyProvider = reply && providerCatalog.find(item =>
    providerID(item) === reply.aiProviderId || item.type === reply.aiProviderId);
  const originalReplyProviderId = originalReplyProvider ? providerID(originalReplyProvider) : reply?.aiProviderId;
  const targetReplyProvider = originalReplyProvider && originalReplyProvider.available !== false ? originalReplyProvider : providers[0];
  const requestedReplyProvider = activeReplyChoices?.aiProviderId ||
    (newLocation && reply && targetReplyProvider ? providerID(targetReplyProvider) : undefined);
  const replyProviderOverride = !newLocation && requestedReplyProvider === originalReplyProviderId ? undefined : requestedReplyProvider;
  const awaitingProviderCatalog = providerCatalogUnavailable && (reply ? newLocation || !!replyProviderOverride
    : destinationAgents.some(agent => (homeEnvironment || agent.environmentId || 'local') === targetEnvironmentId));
  const replyProviderId = replyProviderOverride ?? originalReplyProviderId;
  const quotaProvider = replyProviderOverride
    ? providerCatalog.find(item => providerID(item) === replyProviderOverride)
    : reply ? originalReplyProvider : provider;
  const quotaProviderType = quotaProvider?.type ?? replyProviderId;
  const replyModels = quotaProvider?.models?.availableModels ?? [];
  const replyModelId = activeReplyChoices?.modelId ?? ((!newLocation && !replyProviderOverride && reply?.modelId) ||
    quotaProvider?.models?.currentModelId || quotaProvider?.model_id || '');
  const activeModelId = reply ? replyModelId : modelId;
  const cachedLevels = !quotaProvider?.models || quotaProvider.models.currentModelId === activeModelId
    ? quotaProvider?.thoughtLevels ?? null : null;
  const canLinkThoughtLevels = active && canExecute && (!!reply || !!target) && quotaProvider?.available !== false
    && !!quotaProvider?.models?.availableModels.some(model => model.modelId === activeModelId);
  const linked = useACPThoughtLevels(quotaProvider?.type ?? '', activeModelId, canLinkThoughtLevels, cachedLevels, targetEnvironmentId);
  const levelState = linked.state ?? cachedLevels;
  const levels = levelState?.availableThoughtLevels ?? [];
  const { thoughtLevel } = agentConfiguration(target, providers, choices, levelState);
  const replyThoughtLevel = activeReplyChoices?.thoughtLevel ?? (
    !newLocation && !replyProviderOverride && !activeReplyChoices?.modelId ? reply?.thoughtLevel : undefined
  ) ?? levelState?.currentThoughtLevelId ?? '';

  useLayoutEffect(() => {
    resetHistoryNavigation();
  }, [active, canExecute, resetHistoryNavigation]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    if (canExecute || canReadAgents) {
      void requestJSON<{ agents: AgentSummary[] }>('/api/v1/agent/list')
        .then(({ agents }) => { if (!cancelled) setAgentList({ agents, refreshKey }); })
        .catch(err => {
          if (!cancelled) {
            setAgentList(current => current ?? { agents: [] });
            setError(String(err));
          }
        });
    }
    return () => { cancelled = true; };
  }, [active, canExecute, canReadAgents, refreshKey]);

  useEffect(() => {
    if (!active || !canReadAIProviders) return;
    const controller = new AbortController();
    setProviderCatalogResult(undefined);
    void fetchChatAIProviderCatalog(targetEnvironmentId, controller.signal).then(list => {
      if (controller.signal.aborted) return;
      setProviderLists(current => ({ ...current, [targetEnvironmentId]: list }));
      setProviderCatalogResult({ request: providerCatalogRequest });
    }).catch(error => {
      if (controller.signal.aborted) return;
      setProviderCatalogResult({ request: providerCatalogRequest, error: error instanceof Error ? error.message : String(error) });
    });
    return () => controller.abort();
  }, [active, canReadAIProviders, providerCatalogRequest, targetEnvironmentId]);

  useEffect(() => {
    if (!active || !canReadAIProviders) return;
    const ids = new Set(['local', ...(agentList?.agents ?? []).map(agent => agent.environmentId || 'local')]);
    ids.delete(targetEnvironmentId);
    const controller = new AbortController();
    for (const id of ids) {
      void fetchAIProviderList(id, controller.signal)
        .then(value => { if (!controller.signal.aborted) setProviderLists(previous => ({ ...previous, [id]: value })); })
        .catch(() => {
          if (!controller.signal.aborted) {
            setProviderLists(previous => ({ ...previous, [id]: { aiProviders: [], workdir: '', jobEnable: false } }));
          }
        });
    }
    return () => controller.abort();
  }, [active, agentList, canReadAIProviders, refreshKey, targetEnvironmentId]);

  const quotaProviderId = quotaProvider ? providerID(quotaProvider) : quotaProviderType;
  const usageRefreshKey = head?.messages.reduce<number | undefined>((last, row) => {
    const matchesProvider = row.aiProviderId && (row.aiProviderId === quotaProviderId || row.aiProviderId === quotaProviderType);
    return matchesProvider && row.role === MessageRoleEnum.ASSISTANT && row.finishedAt
      ? Math.max(last ?? 0, row.finishedAt)
      : last;
  }, undefined);
  const isConnecting = connectionStatus === 'connecting';
  const isLoadingTimeline = isConnecting || (canRead && !head);
  const showTimelineStatus = active && !timelineRows.length && !hasEarlier && !loadError;
  useMessageListScrollbarGutter(timeline, active);

  const resetTarget = useCallback(() => {
    setReply(undefined);
    setReplyEnvironment('');
    setReplyConfigurationChoices(undefined);
    setChoicesByAgent({});
    setToolAgentId('');
  }, []);

  function selectEnvironment(id: string) {
    composer.close();
    setError('');
    if (reply) {
      setReplyEnvironment(id);
      setReplyConfigurationChoices(undefined);
    } else {
      setHomeEnvironment(id);
      setChoicesByAgent({});
    }
  }

  const startReply = useCallback((row: GroupMessage) => {
    resetTarget();
    setDraft(source => removeAgentMentions(source, projectComposerMentions(source, true)));
    setReply(row);
    textarea.current?.focus();
  }, [resetTarget]);

  function applyComposerText(text: string) {
    setDraft(text);
    composer.close();
    composer.focusAtEnd();
  }

  function applyHistoryItem(item: SentMessageHistoryItem) {
    const { text, imageUrls, fileAttachments } = composerDraftFromHistory(item);
    attachments.clearAttachments();
    setRestoredAttachments({ imageUrls, fileAttachments });
    applyComposerText(text);
  }

  function applyPreset(preset: MessagePreset) {
    const text = draft ? draft + '\n\n' + preset.content : preset.content;
    resetHistoryNavigation();
    applyComposerText(text);

    const currentProviderId = quotaProvider ? providerID(quotaProvider) : replyProviderId;
    if (currentProviderId === 'manus') return;
    const firstMention = reply ? undefined : projectComposerMentions(text, true).mentions.find(item => item.kind === 'agent');
    const nextPrimaryId = firstMention?.agentId ?? '';
    const hasConfiguration = hasMessagePresetConfiguration(preset);
    if (!hasConfiguration && nextPrimaryId === primaryId) return;
    const nextAgent = nextPrimaryId ? agents.find(agent => agent.id === nextPrimaryId) : mainAgent;
    const nextEnvironmentId = homeEnvironment || nextAgent?.environmentId || 'local';
    const nextCatalog = reply || nextEnvironmentId === targetEnvironmentId ? providers
      : (providerLists[nextEnvironmentId]?.aiProviders ?? emptyProviders).filter(item => item.available !== false);
    const next = agentConfiguration(nextAgent, nextCatalog, choicesByAgent[nextPrimaryId]);
    const currentProvider = reply ? quotaProvider : next.provider;
    const currentModel = reply ? replyModelId : next.modelId;
    const currentThought = reply ? replyThoughtLevel : next.thoughtLevel;
    const selected = preset.aiProviderId ? findMessagePresetAIProvider(nextCatalog, preset.aiProviderId) : currentProvider;
    if (!selected || selected.available === false) {
      if (hasConfiguration) setError(t('chat.presetProviderUnavailable', { id: preset.aiProviderId || t('groupChat.provider') }));
      return;
    }
    if (preset.modelId && !supportsMessagePresetModel(selected, preset.modelId)) {
      setError(t('chat.presetModelUnavailable', { id: modelDisplayName(preset.modelId), provider: selected.display_name || providerID(selected) }));
      return;
    }
    const nextModel = preset.modelId || (supportsMessagePresetModel(selected, currentModel) ? currentModel : undefined);
    const sameModel = selected === currentProvider && (nextModel ?? '') === currentModel;
    const keepThought = sameModel || selected.thoughtLevels?.availableThoughtLevels.some(level => level.id === currentThought);
    const nextChoices = {
      aiProviderId: providerID(selected),
      modelId: nextModel,
      thoughtLevel: preset.thoughtLevel || (keepThought ? currentThought : undefined),
    };
    if (reply) {
      setReplyConfigurationChoices({ replyId: reply.id, ...nextChoices });
    } else {
      setConfigurationChoices({ primaryId: nextPrimaryId, ...nextChoices });
    }
    if (hasConfiguration) setError('');
  }

  function clearDraft() {
    setDraft('');
    setRestoredAttachments({});
  }

  function addAttachments(files: FileList | null) {
    if (!files?.length) return;
    resetHistoryNavigation();
    return attachments.addAttachments(files);
  }

  async function cancelHomeQueueMessage({ id, jobId }: ChatQueuedRow) {
    if (!jobId) return;
    setError('');
    try {
      await requestJSON(`/api/v1/job/${encodeURIComponent(jobId)}/message-queue/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
      setError(String(err));
    } finally {
      await refresh();
    }
  }

  async function send(waitForIdle = false) {
    if (submitting.current || !canExecute || linked.loading || unresolvedWorkdir || attachments.pendingAttachments.some(item => item.uploading || item.error)) return;
    if (waitForIdle && !homeQueue) return;
    if (awaitingProviderCatalog) return;
    if (!messageContent && !hasAttachments) return;
    if (replyProviderOverride && (!quotaProvider || quotaProvider.available === false)) {
      setError(quotaProvider?.error || t('chat.aiProviderUnavailableName', { name: replyProviderOverride }));
      return;
    }
    if (reply && newLocation && (!replyProviderOverride || !workdir)) {
      setError(t('groupChat.unavailableAgent'));
      return;
    }
    if (!reply && !target && !mentionedIds.length) {
      setError(t('groupChat.selectMainAgent'));
      return;
    }
    const destinations = reply
      ? [{
        id: reply.agentId, agent: reply.agent, workdir, environmentId: targetEnvironmentId, jobId: reply.jobId,
        sessionId: replyProviderOverride || newLocation ? undefined : reply.sessionId,
      }]
      : (mentionedIds.length ? mentionedIds : [target?.id ?? '']).map(id => {
        const agent = agents.find(item => item.id === id);
        const agentEnvironment = agent?.environmentId || 'local';
        const environmentId = homeEnvironment || agentEnvironment;
        const directory = agent ? directoryForAgent(agent, environmentId) : '';
        const list = providerLists[environmentId];
        const catalog = list?.aiProviders ?? emptyProviders;
        const enabled = list?.jobEnable;
        const config = id === target?.id ? { provider, modelId, thoughtLevel }
          : agentConfiguration(agent, catalog.filter(item => item.available !== false), choicesByAgent[mentionedIds.length ? id : '']);
        const defaultAgentMode = agent && config.provider &&
          (agent.defaultAIProvider === providerID(config.provider) || agent.defaultAIProvider === config.provider.type)
          ? agent.defaultAcpMode : undefined;
        const create = agent && directory && config.provider && enabled ? {
          groupChat: true, agentId: id, mode: 'interactive', bindingVersion: agent.bindingVersion, aiProviderType: providerID(config.provider),
          modelId: config.modelId, acpThoughtLevel: config.thoughtLevel,
          acpMode: id === target?.id ? (manusDevice?.value ?? defaultAgentMode) : defaultAgentMode,
          environmentId: homeEnvironment || undefined,
          workdir: environmentId !== agentEnvironment ? directory : undefined,
        } : undefined;
        return {
          id, agent: { id, name: agent?.title || id, avatarUrl: agent?.avatarUrl, color: agent?.color },
          workdir: directory, environmentId, create,
        };
      });
    const unavailable = destinations.filter(destination => !('jobId' in destination) && !destination.create);
    if (unavailable.length) {
      setError(unavailable.map(({ agent }) => agent.name + '\n' + t('groupChat.unavailableAgent')).join('\n\n'));
      return;
    }
    const requiresCopy = (file: typeof fileReferences[number], destination: typeof destinations[number]) =>
      (file.environmentId || 'local') !== destination.environmentId ||
      !destination.workdir || !file.path.startsWith(destination.workdir.replace(/\/$/, '') + '/');
    const copyTargets = destinations.filter(destination => fileReferences.some(file => requiresCopy(file, destination)));
    if (copyTargets.length && (!canReadFiles || !principal?.permissions.includes('file.write'))) {
      setError(t('executionEnvironments.foreignReference'));
      return;
    }

    const uploaded = attachments.pendingAttachments.flatMap(item => item.uploaded ? [item.uploaded] : []);
    const imageUrls = [...restoredImages, ...uploaded.filter(item => item.isImage).map(item => item.path)];
    const fileAttachments = [
      ...restoredFiles,
      ...uploaded.filter(item => !item.isImage).map(({ path, name, size, mimeType }) => ({ path, name, size, mimeType })),
    ];
    const quote = reply ? [...projectFileMentions(reply.content).text].slice(0, 500).join('') : undefined;
    const message = {
      content: messageContent, imageUrls, fileAttachments, replyTo: reply?.id,
      replyToSessionId: replyProviderOverride || newLocation ? reply?.sessionId : undefined, quote, type: 'text', role: 'user',
    };

    submitting.current = true;
    setSending(true);
    composer.close();
    setError('');
    setSendError('');
    try {
      if (copyTargets.length > 0 && !await confirm({
        title: t('executionEnvironments.copyReferencesTitle'),
        message: t('executionEnvironments.confirmCopyReferences', {
          agents: copyTargets.map(({ agent }) => agent.name).join(', '),
        }),
        confirmLabel: t('executionEnvironments.copyAndSend'),
      })) return;
      const deliveries = destinations.map(destination => {
        const create = 'create' in destination ? destination.create : undefined;
        const existingJob = 'jobId' in destination ? destination.jobId : undefined;
        const sessionId = 'sessionId' in destination ? destination.sessionId : undefined;
        const execution = {
          sessionId,
          aiProviderType: create?.aiProviderType ?? replyProviderOverride,
          modelId: create?.modelId ?? (reply ? replyModelId || undefined : undefined),
          acpThoughtLevel: create?.acpThoughtLevel ?? (reply ? replyThoughtLevel || undefined : undefined),
          environmentId: reply ? destination.environmentId : undefined,
          workdir: reply ? destination.workdir || undefined : undefined,
        };
        const address = JSON.stringify([destination.id, existingJob, sessionId]);
        const copied = fileReferences.filter(file => requiresCopy(file, destination));
        const content = fileMentionPrompt(withoutAgents, fileReferences, file => requiresCopy(file, destination)).trim();
        const key = JSON.stringify([create, message, execution, copied.map(item => [item.environmentId, item.path]), waitForIdle]);
        let intent = intents.current.get(address);
        if (intent?.key !== key) {
          const timestamp = Date.now();
          const id = crypto.randomUUID?.() ?? (timestamp + '-' + Math.random().toString(36).slice(2));
          intent = { key, id, timestamp, accepted: false };
          intents.current.set(address, intent);
        }
        return { destination, create, existingJob, execution, intent, copied, content };
      });
      const pending = deliveries.filter(({ intent }) => !intent.accepted);
      if (!waitForIdle) {
        const previews: LocalMessage[] = pending.map(({ destination, existingJob, execution, intent, content }) => ({
          ...message, content, role: MessageRoleEnum.USER, deliveryStatus: 'sending',
          id: intent.id, timestamp: intent.timestamp, jobId: existingJob ?? '', sessionId: reply?.sessionId ?? '',
          agent: destination.agent, agentId: destination.id, workdir: destination.workdir, environmentId: destination.environmentId, title: reply?.title ?? '',
          aiProviderId: execution.aiProviderType ?? reply?.aiProviderId,
          modelId: execution.modelId ?? reply?.modelId,
          thoughtLevel: execution.acpThoughtLevel ?? reply?.thoughtLevel,
        }));
        follow();
        setLocalMessages(current => [...current, ...previews.filter(row => !confirmedIds.has(row.id))]);
      }

      const results = await Promise.allSettled(pending.map(async ({ create, existingJob, execution, intent, copied, content }) => {
        const { id, timestamp } = intent;
        try {
          const jobId = existingJob || (await sendPost<{ jobId: string }>('/api/v1/job/create', { ...create, clientMessageId: id }))?.jobId;
          if (!jobId) throw new Error('POST /api/v1/job/create returned an empty jobId');
          const files = [...message.fileAttachments];
          if (copied.length > 0) {
            const snapshots = intent.copiedFiles ??= new Map();
            const used = new Set<string>();
            for (const reference of copied) {
              const sourceEnvironmentId = reference.environmentId || 'local';
              const key = JSON.stringify([sourceEnvironmentId, reference.path]);
              if (used.has(key)) continue;
              used.add(key);
              let file = snapshots.get(key);
              if (!file) {
                file = await sendPost<FileAttachment>('/api/v1/execution-environments/copy-attachment', {
                  sourceEnvironmentId, path: reference.path, jobId, environmentId: execution.environmentId,
                });
                snapshots.set(key, file);
              }
              files.push(file);
            }
          }
          const endpoint = '/api/v1/job/' + encodeURIComponent(jobId) + '/message';
          const receipt = await sendPost<{ clientMessageId?: string; messageState?: string }>(endpoint, {
            ...execution, messages: [{ ...message, content, fileAttachments: files, id, timestamp }],
            clientMessageId: id, bypassCommand: true, waitForIdle: waitForIdle || undefined,
          });
          if (receipt?.clientMessageId !== id || receipt.messageState === 'deleted') {
            throw new Error('POST ' + endpoint + '\n' + JSON.stringify(receipt));
          }
          intent.accepted = true;
          if (!waitForIdle) setLocalMessages(current => current.map(row => row.id === id ? { ...row, deliveryStatus: 'sent' } : row));
        } catch (error) {
          if (!waitForIdle) setLocalMessages(current => current.filter(row => row.id !== id));
          throw error;
        }
      }));
      if (results.some(result => result.status === 'fulfilled') && pending.length === deliveries.length) {
        appendLocalSentMessage({ content: message.content, imageUrls, fileAttachments });
      }
      const errors = results.flatMap((result, index) => result.status === 'rejected'
        ? [pending[index].destination.agent.name + '\n' + String(result.reason)] : []);
      if (errors.length) {
        setSendError(errors.join('\n\n'));
      } else {
        intents.current.clear();
        resetHistoryNavigation();
        clearDraft();
        resetTarget();
        attachments.clearAttachments();
      }
      void refresh();
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  const reveal = useCallback((row: GroupMessage, id: string) => {
    const sessionId = row.replyToSessionId ?? row.sessionId;
    const match = rows.find(item => item.jobId === row.jobId && item.sessionId === sessionId &&
      (item.id === id || item.references?.includes(id)));
    if (match) jumpToRow(match);
    else onOpenConversation(row.jobId, row.agentId);
  }, [jumpToRow, onOpenConversation, rows]);

  async function openSessionCard({ session, ended }: ChatSessionCard) {
    setError('');
    const opensConversation = session.mode === 'graph' || (ended ? !session.sessionId : session.status === 'pending' || !!session.scheduleId);
    if (opensConversation) {
      onOpenSessionJob(session);
      return;
    }
    try {
      if (await jumpToSessionMessage(session) === false) onOpenSessionJob(session);
    } catch (err) {
      setError(String(err));
    }
  }

  async function confirmSessionCards(cards: ChatSessionCard[], signal: AbortSignal) {
    const saved = new Set<string>();
    const errors: string[] = [];
    const batchSize = 6;
    for (let offset = 0; offset < cards.length && !signal.aborted; offset += batchSize) {
      const batch = cards.slice(offset, offset + batchSize);
      const results = await Promise.allSettled(batch.map(({ session }) =>
        requestJSON(`/api/v1/job/${encodeURIComponent(session.jobId)}/home-chat-confirmation`, {
          ...post({ version: session.completionVersion }), method: 'PUT',
          signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
        })));
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') saved.add(batch[index].id);
        else errors.push(String(result.reason));
      });
    }
    if (!signal.aborted) {
      removeSessionCards(card => saved.has(card.id));
      void refresh();
    }
    return { saved, error: errors.join('\n\n') };
  }

  const handleJobDeleted = (jobId: string) => {
    const messageIds = new Set(rows.filter(row => row.jobId === jobId && row.role === MessageRoleEnum.USER).map(row => row.id));
    setLocalMessages(current => current.filter(row => row.jobId !== jobId && !messageIds.has(row.id)));
    void refreshFavorites();
  };

  async function confirmJobDeletion() {
    if (!jobToDelete || deletingJob) return;
    const { jobId } = jobToDelete;
    setJobToDelete(undefined);
    setDeletingJob(true);
    setError('');
    try {
      await deleteJob(jobId);
      taskList.removeJob(jobId);
      handleJobDeleted(jobId);
    } catch (err) {
      setError(String(err));
    } finally {
      setDeletingJob(false);
    }
  }

  useEffect(() => {
    if (!active || !canManageJobs) setJobToDelete(undefined);
  }, [active, canManageJobs]);

  const messageRows = useMemo(() => {
    function renderMessage(row: GroupMessage, nested = false) {
      const id = groupChatRowID(row);
      const assistant = row.role === MessageRoleEnum.ASSISTANT;
      const local = 'deliveryStatus' in row;
      const queueWaitLabel = row.state ? queueWaitLabels[row.state] : undefined;
      const jobTitle = row.title?.trim() || t('groupChat.runningSessions.untitled');
      const replyProvider = providerCatalog.find(item => providerID(item) === row.aiProviderId || item.type === row.aiProviderId);
      const providerName = replyProvider?.display_name || row.aiProviderId;
      const { modelName, thoughtLevelName } = aiProviderConfigurationLabels(replyProvider, row.modelId, row.thoughtLevel);
      const configuration = [providerName, modelName, thoughtLevelName].filter(Boolean).join(' · ');
      const replyEnvironmentId = row.environmentId || 'local';
      const reference = row.replyTo;
      const isFavorite = favoriteKeys.has(sessionFavoriteKey(row));
      const favoriteLabel = t(isFavorite ? 'sessionFavorites.remove' : 'sessionFavorites.add');
      const continueLabel = t('groupChat.continue');
      const executionAction = canExecute && (
        row.state === 'processing' || row.state === 'streaming' ? (
          <button type="button" className="message-action-btn"
            title={t('groupChat.stop')} aria-label={t('groupChat.stop')} onClick={() => {
              void requestJSON(`/api/v1/job/${encodeURIComponent(row.jobId)}/stop`, post({}))
                .then(() => refresh()).catch(err => setError(String(err)));
            }}>
            <svg className="group-chat-stop-icon" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="2" />
            </svg>
          </button>
        ) : (row.state === 'paused' || row.state === 'blocked') && (
          <button type="button" className={assistant ? 'message-action-btn' : 'group-chat-button'}
            title={continueLabel} aria-label={continueLabel} onClick={() => {
              void requestJSON(`/api/v1/job/${encodeURIComponent(row.jobId)}/message-queue/continue`, post({}))
                .then(() => refresh()).catch(err => setError(String(err)));
            }}>{assistant ? <Play size={14} fill="currentColor" aria-hidden="true" /> : continueLabel}</button>
        )
      );
      const footerActions = <>
        {!local && row.sessionId && canExecute && <MessageReplyButton disabled={sending} onClick={() => startReply(row)} />}
        {!local && row.jobId && (row.sessionId || queueWaitLabel) && <a className="message-action-btn"
          href={jobListEntryUrl(row.jobId).href} target="_blank" rel="noopener noreferrer"
          title={jobTitle} aria-label={t('groupChat.open')}>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M13 4h7v7m0-7-9 9M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
          </svg>
        </a>}
        {!local && row.sessionId && canRead && <button type="button" className="message-action-btn group-chat-favorite"
          disabled={!favorites || updatingFavorite} aria-pressed={isFavorite} aria-label={favoriteLabel} title={favoriteLabel}
          onClick={() => { void setFavorite(row, !isFavorite).catch(err => setError(String(err))); }}>
          <SidebarIcon name="favorite" size={14} filled={isFavorite} />
        </button>}
        {executionAction}
        {!local && row.jobId && canManageJobs && <button type="button" className="message-action-btn group-chat-delete"
          disabled={deletingJob} title={t('sidebar.deleteJob')} aria-label={t('sidebar.deleteJob')} onClick={() => setJobToDelete(row)}>
          <Trash2 size={14} aria-hidden="true" />
        </button>}
      </>;
      return (
        <article className={assistant ? 'group-chat-message' : 'group-chat-message user'} key={id}
          id={nested ? undefined : id} data-job-id={nested || local ? undefined : row.jobId}
          data-user-message-id={nested || assistant || local ? undefined : id} tabIndex={nested ? undefined : -1}>
          <div className={assistant ? 'group-chat-message-meta assistant-reply-provider' : 'group-chat-message-meta'}>
            <AgentAvatar name={row.agent.name} avatarUrl={row.agent.avatarUrl} color={row.agent.color} size={22} />
            {assistant ? (
              <span className="group-chat-reply-label">
                {row.agent.name && `${row.agent.name} · `}
                <ReplyExecutionEnvironment id={replyEnvironmentId}
                  manusEnvironment={row.manusEnvironment ?? (row.aiProviderId === 'manus' ? '' : undefined)}
                  environment={environments.find(environment => environment.id === replyEnvironmentId)} />
                {configuration && ` · ${configuration}`}
              </span>
            ) : <strong>@{row.agent.name}</strong>}
            {row.agent.deleted && <span>{t('settings.agent.deletedBadge')}</span>}
            {!assistant && row.state && <span className="group-chat-message-state" data-state={row.state}>
              {queueWaitLabel ? t(queueWaitLabel) : t(`groupChat.state.${row.state}`, { defaultValue: row.state })}
            </span>}
          </div>
          <div className="group-chat-job-title" title={jobTitle}>{jobTitle}</div>
          {!assistant && reference && <button type="button" className="group-chat-reference" onClick={() => reveal(row, reference)}>
            {projectFileMentions(row.quote || t('groupChat.quoted')).text}
          </button>}
          {assistant ? (
            <GroupChatReply row={row} footerActions={footerActions} onBrowse={beginBrowsing} />
          ) : (
            <MessageItem message={{ ...row, role: MessageRoleEnum.USER, createdAt: row.timestamp, status: MessageStatusEnum.Finished }}
              jobId={row.jobId || undefined} workdir={row.workdir} environmentId={row.environmentId} footerActions={local ? undefined : footerActions} />
          )}
          {row.error && <ErrorDisclosure title={t('groupChat.executionFailed')} detail={row.error} preview={row.error} />}
        </article>
      );
    }

    if (!compactMessages) return timelineRows.map(row => renderMessage(row));

    const turns = new Map<string, GroupMessage[]>();
    for (const row of timelineRows) {
      const turnId = row.role === MessageRoleEnum.ASSISTANT && row.questionId
        ? groupChatRowID({ ...row, id: row.questionId }) : groupChatRowID(row);
      const turn = turns.get(turnId);
      if (turn) turn.push(row);
      else turns.set(turnId, [row]);
    }

    return Array.from(turns, ([turnId, turn]) => {
      const prompt = turn.find(row => row.role === MessageRoleEnum.USER);
      const reply = turn.find(row => row.role === MessageRoleEnum.ASSISTANT);
      const first = prompt ?? turn[0];
      const row = reply ?? first;
      const local = 'deliveryStatus' in first;
      const id = groupChatRowID(first);
      const replyId = prompt && reply ? groupChatRowID(reply) : undefined;
      const expanded = expandedMessage === turnId;
      const title = row.title?.trim() || t('groupChat.runningSessions.untitled');
      const time = formatMessageTime(first.timestamp);
      const environmentId = row.environmentId || 'local';
      const catalog = providerLists[environmentId]?.aiProviders ?? emptyProviders;
      const provider = catalog.find(item => providerID(item) === row.aiProviderId || item.type === row.aiProviderId);
      const { modelName, thoughtLevelName } = aiProviderConfigurationLabels(provider, row.modelId, row.thoughtLevel);
      const executionEnvironment = environmentId === 'local'
        ? t('executionEnvironments.local') : environments.find(item => item.id === environmentId)?.name;
      const environment = row.manusEnvironment ?? (row.aiProviderId === 'manus' ? '' : executionEnvironment);
      const metadata = [row.agent.name, environment || t('executionEnvironments.unknown'),
        provider?.display_name || row.aiProviderId, modelName, thoughtLevelName].filter(Boolean).join(' · ');
      const state = row.state ?? prompt?.state;
      const queueWaitLabel = state ? queueWaitLabels[state] : undefined;
      const failed = state === 'failed' || (!queueWaitLabel && turn.some(message => !!message.error));
      const running = state === 'processing' || state === 'streaming';
      const sendingLocally = local && first.deliveryStatus === 'sending';
      let status = local ? '' : t('groupChat.runningSessions.ended');
      let badgeState = state;
      if (failed) {
        status = t('groupChat.state.failed');
        badgeState = 'failed';
      } else if (running || sendingLocally) {
        status = t(sendingLocally ? 'chat.messageSending' : 'groupChat.runningSessions.running');
        badgeState = 'streaming';
      } else if (queueWaitLabel || state === 'queued' || state === 'pending') {
        status = t(queueWaitLabel ?? 'groupChat.runningSessions.pending');
        badgeState = 'pending';
      } else if (state) {
        status = t(`groupChat.state.${state}`, { defaultValue: state });
      }
      const promptText = expanded ? '' : messageExcerpt(prompt ?? { role: MessageRoleEnum.USER, content: reply?.question ?? '' });
      const replyText = !expanded && reply ? messageExcerpt(reply) : '';
      const showPrompt = !expanded && !!(promptText || prompt?.imageUrls?.length || prompt?.fileAttachments?.length);
      const showReply = !expanded && !!(replyText || reply?.imageUrls?.length || reply?.fileAttachments?.length);

      return <article className="group-chat-turn" id={id} key={turnId} tabIndex={-1}
        data-job-id={local ? undefined : first.jobId} data-reply-row-id={replyId}
        data-user-message-id={prompt && !local ? id : undefined}>
        <button type="button" className="group-chat-preview" aria-expanded={expanded} onClick={() => toggleMessageDetails(turnId, id)}>
          <span className="group-chat-preview-header">
            <AgentAvatar name={row.agent.name} avatarUrl={row.agent.avatarUrl} color={row.agent.color} size={24} />
            <strong className="group-chat-preview-title" title={title}>{title}</strong>
            {time && <time dateTime={new Date(first.timestamp).toISOString()}>{time}</time>}
          </span>
          {showPrompt && <span className="group-chat-preview-prompt"><CompactMessageExcerpt text={promptText} row={prompt} /></span>}
          <span className="group-chat-preview-response">
            {showReply ? <CompactMessageExcerpt text={replyText} row={reply} /> :
              <span>{t(expanded ? 'groupChat.compact.collapse' : 'groupChat.compact.open')}</span>}
            {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          </span>
          {!expanded && <span className="group-chat-preview-footer">
            <span>{metadata}</span>
            {status && <span className="group-chat-message-state" data-state={badgeState}>{status}</span>}
          </span>}
        </button>
        {expanded && <div className="group-chat-turn-details">{turn.map(message => renderMessage(message, true))}</div>}
      </article>;
    });
  }, [beginBrowsing, canExecute, canManageJobs, canRead, compactMessages, deletingJob, environments, expandedMessage, favoriteKeys, favorites,
    providerCatalog, providerLists, refresh, reveal, sending, setFavorite, startReply, t, timelineRows, toggleMessageDetails,
    updatingFavorite]);

  const mentionKeyword = composer.open?.kind === 'agent' ? composer.open.keyword.toLocaleLowerCase() : undefined;
  const matchingAgents = mentionKeyword === undefined ? [] : agents.filter(agent =>
    !mentionedIds.includes(agent.id) && agent.title.toLocaleLowerCase().includes(mentionKeyword));
  const sendDisabled = sending || linked.loading || unresolvedWorkdir || (!messageContent && !hasAttachments) || (newLocation && !provider && !replyProviderOverride) ||
    awaitingProviderCatalog ||
    attachments.pendingAttachments.some(item => item.uploading || item.error);
  if (!active) return null;
  return (
    <section className="group-chat-home" aria-label={t('groupChat.title')} data-testid="group-chat-home">
      <HomeHeader
        showTitle={false}
        homeFileBrowserRoot={needsToolAgent && !target ? null : agentList || reply || (!canExecute && !canReadAgents) ? workdir : null}
        environmentId={targetEnvironmentId}
        terminalTarget={terminalTarget}
        compactView={canRead || canExecute ? { pressed: compactMessages, onClick: toggleCompactMessages } : undefined}
        onOpenTaskList={canRead ? taskList.open : undefined}
      />
      {canRead && (
        <ServerClockProvider getServerNow={getServerNow}>
          <RunningChatSessions cards={sessionCards} stale={!!loadError || !head || !!cached}
            onSelect={card => void openSessionCard(card)}
            onConfirm={confirmSessionCards} />
        </ServerClockProvider>
      )}
      <div className="chatbot-main">
        <div className="group-chat-timeline-region">
          <div className="message-list group-chat-timeline" ref={timeline} onScroll={onScroll}
            role="region" aria-label={t('groupChat.message')} tabIndex={0}>
            <div className={compactMessages ? 'group-chat-rows group-chat-rows--compact' : 'group-chat-rows'} ref={content}>
              {messageRows}
            </div>
          </div>
          {active && canRead && <UserMessageNavigator entries={userMessages} timeline={timeline} content={content}
            loadingEarlier={loadingEarlier} onLoadEarlier={hasEarlierPage ? () => { void loadEarlier('navigator'); } : undefined}
            onJump={(id) => {
              const row = rows.find((item) => groupChatRowID(item) === id);
              if (row) jumpToRow(row);
            }} />}
          {showTimelineStatus && (isLoadingTimeline ? (
            <ChatLoadingSkeleton className="group-chat-loading" label={t(isConnecting ? 'connection.connecting' : 'groupChat.loading')} />
          ) : (
            <div className="group-chat-placeholder">
              <div className="group-chat-placeholder-card">
                <SophiaLogo className="group-chat-placeholder-mark" src={logoUrl} />
                <div className="group-chat-placeholder-copy">
                  <h2>{t(canExecute ? 'groupChat.empty' : 'groupChat.noMessages')}</h2>
                  {canRead && !canExecute && <p>{t('groupChat.autoUpdate')}</p>}
                </div>
              </div>
            </div>
          ))}
          {showBackToBottom && <TimelineBackToBottom hasPending={hasPendingUpdates} onClick={() => {
            follow();
            timeline.current?.focus({ preventScroll: true });
          }} />}
          {(loadingEarlier || showEarlierButton) && (
            <div className="group-chat-history-layer">
              {loadingEarlier ? (
                <div className="group-chat-history-progress" role="status" data-testid="group-chat-loading-earlier">
                  {t('chat.loadingEarlierMessages')}
                </div>
              ) : (
                <button type="button" className="group-chat-button group-chat-history-button"
                  onClick={() => void loadEarlier('manual')}>{t('groupChat.older')}</button>
              )}
            </div>
          )}
        </div>
        <div className="chat-input-container group-chat-dock">
          {(loadError || earlierFailure) && <div className="group-chat-error-notice" role="alert">
            <ErrorDisclosure title={t('groupChat.historyLoadFailed')}
              detail={[loadError, earlierFailure?.error].filter(Boolean).join('\n\n')} />
          </div>}
          {sendError && <div className="group-chat-error-notice" role="alert">
            <ErrorDisclosure title={t('groupChat.sendUnconfirmed')} preview={t('groupChat.draftRetained')} detail={sendError} />
            <button className="chat-btn upload-btn" type="button" aria-label={t('common.close')} onClick={() => setSendError('')}>×</button>
          </div>}
          {error && <div className="group-chat-error" role="alert">
            <pre className="group-chat-error-detail">{error}</pre>
            <button className="chat-btn upload-btn" type="button" aria-label={t('common.close')} onClick={() => setError('')}>×</button>
          </div>}
          {canExecute && !!homeQueue?.length && <ChatMessageQueue
            testId="group-chat-queued-list"
            label={t('chat.queuedCount', { count: homeQueue.length })}
            messages={homeQueue.map(({ jobId, message, paused, pauseReason }) => ({
              id: message.id, jobId, state: message.state, error: message.error, targetEnvironmentId: message.targetEnvironmentId,
              content: message.messages?.map(input => input.content).filter(Boolean).join('\n') ?? '',
              imageUrls: message.messages?.flatMap(input => input.imageUrls ?? []),
              fileAttachments: message.messages?.flatMap(input => input.fileAttachments ?? []),
              aiProviderType: message.aiProviderId || message.aiProviderType,
              modelId: message.modelId, acpThoughtLevel: message.acpThoughtLevel,
              statusLabel: t(paused ? (pauseReason === 'environment_waiting' ? 'chat.queueWaitEnvironment' : 'chat.queuePaused')
                : queueWaitLabels[message.wait?.reason ?? ''] || 'chat.queueWaitingForIdle'),
            }))}
            providerFor={message => (providerLists[message.targetEnvironmentId ?? 'local']?.aiProviders ?? providerCatalog)
              .find(provider => providerID(provider) === message.aiProviderType || provider.type === message.aiProviderType)}
            onCancel={cancelHomeQueueMessage}
          />}
          {canExecute && <form
            className={`group-chat-composer chat-input-wrapper${isDraggingAttachment ? ' attachment-drag-active' : ''}`}
            onSubmit={event => { event.preventDefault(); void send(); }}
            {...attachmentDropHandlers}
          >
            {isDraggingAttachment && (
              <div className="attachment-drop-overlay" data-testid="attachment-drop-overlay">
                {t('chat.dropAttachment')}
              </div>
            )}
            {reply && <MessageReplyPreview agent={reply.agent} title={reply.title} workdir={workdir}
              quote={projectFileMentions(reply.content).text} disabled={sending} onCancel={resetTarget} />}
            {needsToolAgent && (
              <label className="group-chat-target">
                <span>{t('executionEnvironments.toolAgent')}</span>
                <select value={primaryId} className="form-control" disabled={sending}
                  onChange={event => { setToolAgentId(event.target.value); composer.close(); }}>
                  <option value="">{t('executionEnvironments.selectToolAgent')}</option>
                  {mentionedIds.map(id => <option key={id} value={id}>{agents.find(agent => agent.id === id)?.title || id}</option>)}
                </select>
              </label>
            )}
            {composer.open?.kind === 'file' && (target || reply) && <FileMention listId={composer.listId} keyword={composer.open.keyword} workdir={composer.open.workdir} environmentId={targetEnvironmentId}
              activeIndex={composer.activeIndex} onActiveIndexChange={composer.setActiveIndex} onClose={composer.close} onSelect={composer.select} />}
            {composer.open?.kind === 'agent' && <MentionPicker listId={composer.listId} trigger="@" title={t('groupChat.mentionAgent')}
              activeIndex={composer.activeIndex} onActiveIndexChange={composer.setActiveIndex} onClose={composer.close}
              options={matchingAgents.map(agent => ({
                id: agent.id,
                name: agent.title,
                description: agent.workdir,
                icon: <AgentAvatar name={agent.title} size={28} avatarUrl={agent.avatarUrl} color={agent.color} />,
                onSelect: () => composer.selectMention(createAgentMention(agent.id, agent.title)),
              }))}
              status={t('groupChat.noMatchingAgents')} />}
            <UploadedImagePreviews imageUrls={restoredImages} onRemove={path => {
              resetHistoryNavigation();
              setRestoredAttachments(current => ({ ...current, imageUrls: current.imageUrls?.filter(image => image !== path) }));
            }} />
            <UploadedFilePreviews attachments={restoredFiles} onRemove={path => {
              resetHistoryNavigation();
              setRestoredAttachments(current => ({ ...current, fileAttachments: current.fileAttachments?.filter(file => file.path !== path) }));
            }} />
            <PendingAttachmentPreviews attachments={attachments.pendingAttachments} onRemove={attachments.removeAttachment} />
            {attachments.pendingAttachments.filter(item => item.error).map(item => <pre className="group-chat-error-detail" role="alert" key={item.id}>{item.error}</pre>)}
            <ChatComposerEditor
              {...composer.textareaProps}
              textareaRef={textarea}
              value={composer.text}
              mentions={composer.mentions}
              composing={composing}
              disabled={sending}
              aria-label={t('groupChat.message')}
              placeholder={t(reply ? 'groupChat.messagePlaceholder' : mentionedIds.length ? 'groupChat.mentionPlaceholder' : 'groupChat.placeholder')}
              onChange={event => {
                const { value, selectionStart } = event.currentTarget;
                composer.update(value, selectionStart, (event.nativeEvent as InputEvent).inputType);
              }}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onPaste={event => { void addAttachments(event.clipboardData.files); }}
              onKeyDown={event => {
                if (isImeComposing(event) || composer.keyDown(event)) return;
                if (!composer.open && historyKeyDown(event)) return;
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            {environmentError && <pre className="group-chat-error-detail" role="alert">{environmentError}</pre>}
            {linked.error && <pre className="group-chat-error-detail" role="alert">{linked.error}</pre>}
            {[...new Set(workdirErrors.filter(Boolean))].map(error => <pre className="group-chat-error-detail" role="alert" key={error}>{error}</pre>)}
            <ChatComposerToolbar
              environment={<ChatExecutionEnvironmentPicker environments={environments} value={environmentSelection}
                defaultEnvironmentId={defaultEnvironmentId} reply={!!reply} disabled={sending} onChange={selectEnvironment} />}
              configuration={<>
                {providerCatalogUnavailable ? (
                  <ChatProviderCatalogStatus error={providerCatalogError} onRetry={() => retryProviderCatalog(attempt => attempt + 1)} />
                ) : (reply || (target && provider)) && (
                  <ChatModelConfigurationPicker
                    device={manusDevice}
                    aiProviders={providers}
                    providerId={reply ? replyProviderId ?? '' : provider ? providerID(provider) : ''}
                    providerLabel={quotaProvider?.display_name}
                    modelId={activeModelId}
                    models={reply ? replyModels : models}
                    thoughtLevelId={reply ? replyThoughtLevel : thoughtLevel}
                    levels={levels}
                    includeDefaultThoughtLevel
                    loadingThoughtLevels={linked.loading}
                    error={linked.error}
                    disabled={sending}
                    onSelectProvider={id => {
                      if (reply) setReplyConfigurationChoices({ replyId: reply.id, aiProviderId: id });
                      else setConfigurationChoices({ primaryId, aiProviderId: id });
                    }}
                    onSelectModel={id => {
                      if (reply) setReplyConfigurationChoices({ replyId: reply.id, aiProviderId: activeReplyChoices?.aiProviderId, modelId: id });
                      else setConfigurationChoices({ primaryId, aiProviderId: choices?.aiProviderId, modelId: id });
                    }}
                    onSelectThoughtLevel={id => {
                      if (reply) setReplyConfigurationChoices({ ...activeReplyChoices, replyId: reply.id, thoughtLevel: id });
                      else setConfigurationChoices({ ...choices, primaryId, thoughtLevel: id });
                    }}
                  />
                )}
              </>}
              history={{
                disabled: sending,
                isMobile,
                historyItems,
                onApplyPreset: applyPreset,
                onApplyHistory: (item) => {
                  resetHistoryNavigation();
                  applyHistoryItem(item);
                },
              }}
              attachmentsDisabled={sending}
              onSelectAttachments={addAttachments}
              canReadStats={canReadStats && active}
              statsEnvironmentId={statsEnvironmentId}
              usage={{
                aiProviderType: canReadAIProviders && !providerCatalogUnavailable ? quotaProviderType : undefined,
                environmentId: targetEnvironmentId,
                environmentName: environments.find(environment => environment.id === targetEnvironmentId)?.name,
                displayName: quotaProvider?.display_name,
                refreshKey: usageRefreshKey,
                canSwitchCodexAccount: principal?.permissions.includes('ai-provider.manage'),
              }}
              actions={<GroupChatSendButton disabled={sendDisabled} onQueue={active && homeQueue ? () => void send(true) : undefined} />}
            />
          </form>}
        </div>
      </div>
      {taskList.isOpen && <TaskListDialog taskList={taskList} agents={agents} aiProviders={providers}
        onSelectJob={onOpenConversation} onDeleteJob={handleJobDeleted} />}
      {active && canManageJobs && jobToDelete && <DeleteJobDialog jobTitle={jobToDelete.title}
        onClose={() => setJobToDelete(undefined)} onConfirm={confirmJobDeletion} />}
    </section>
  );
}
