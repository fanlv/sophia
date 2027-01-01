import { useCallback, useEffect, useRef, useState, KeyboardEvent } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AIProviderInfo, FileAttachment } from '../types';
import type { MessageReplyTarget } from '../types/message';
import { ChatComposerEditor, ChatComposerToolbar } from './ChatComposer';
import { FileMention } from './FileMention';
import { SlashFloater } from './SlashCompletion';
import { fileMentionPrompt } from '../utils/fileMentions';
import { slashCompletionKeyDown, useSlashCompletion } from '../utils/slashCompletion';
import { isKnownCommand, isReadOnlyCommand } from '../utils/commands';
import { copyToClipboard } from '../utils/clipboard';
import { useIsMobile } from '../hooks/useIsMobile';
import { uploadChatAttachment, usePendingAttachments, type UploadedAttachment } from '../hooks/usePendingAttachments';
import { PendingAttachmentPreviews, UploadedFilePreviews, UploadedImagePreviews } from './AttachmentPreviews';
import { isImeComposing } from '../utils/keyboard';
import { showToast } from '../utils/toast';
import { ChatModelConfigurationPicker } from './AIProviderModelPicker';
import type { MessagePreset } from '../utils/messagePresets';
import { DurationBadge } from './DurationBadge';
import { ClockIcon } from './ComposerIcons';
import { appendLocalSentMessage, composerDraftFromHistory, type SentMessageHistoryItem } from '../utils/sentMessageHistory';
import { useLocalComposerDraft } from '../hooks/useLocalComposerDraft';
import { useComposerMention } from '../hooks/useComposerMention';
import { useAttachmentDrop } from '../hooks/useAttachmentDrop';
import { useSentMessageHistoryNavigation } from '../hooks/useSentMessageHistoryNavigation';
import type { QueuedMessage } from '../hooks/useJobChat';
import { formatMessageTime } from '../utils/time';

interface ChatInputProps {
  onSend: (message: string, imageUrls?: string[], fileAttachments?: FileAttachment[]) => void;
  onStop?: () => void;
  reply?: MessageReplyTarget;
  replyPreview?: ReactNode;
  resumeSessionId?: string;
  sessionDestination?: ReactNode;
  providerCatalogStatus?: ReactNode;
  onUploadingChange?: (uploading: boolean) => void;
  isLoading: boolean;
  disabled?: boolean;
  sendDisabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  configurationPending?: boolean;
  configurationUpdating?: boolean;
  configurationError?: string | null;
  loadingThoughtLevels?: boolean;
  aiProviders?: AIProviderInfo[];
  selectedAIProviderIndex?: number;
  aiProviderLabel?: string;
  onSelectAIProvider?: (index: number) => void;
  onSelectModel?: (modelId: string) => void;
  onSelectThoughtLevel?: (thoughtLevelId: string) => void;
  onApplyPreset?: (preset: MessagePreset) => void;
  /** Override model ID display (per-session, takes priority over AI Provider.models.currentModelId) */
  overrideModelId?: string | null;
  /** Override thought-level ID display (per-session, takes priority over AI Provider.thoughtLevels.currentThoughtLevelId) */
  overrideThoughtLevelId?: string | null;
  usageAIProviderType?: string;
  usageRefreshKey?: number;
  canSwitchCodexAccount?: boolean;
  canReadStats?: boolean;
  /** Graph mode: accumulated duration in ms from all completed sessions.
   *  When provided (together with {@link totalDurationRunningStartedAts}),
   *  the footer badge shows the aggregate across the whole Graph run instead
   *  of a single run's elapsed — matching the Sessions sidebar header. */
  totalDurationBaseMs?: number;
  /** Graph mode: startedAt timestamps of currently-running session entries.
   *  Each value contributes a live delta on top of {@link totalDurationBaseMs}. */
  totalDurationRunningStartedAts?: number[];
  workdir?: string;
  environmentId?: string;
  environmentName?: string;
  environmentPicker?: ReactNode;
  jobId?: string;
  agentId?: string;
  canReadFiles?: boolean;
  jobEnable?: boolean;
  /** Pending messages waiting to be sent after the current run finishes (interactive mode). */
  queuedMessages?: QueuedMessage[];
  /** Cancel a specific queued message by id. */
  onCancelQueuedMessage?: (id: string) => void | Promise<void>;
  messageQueuePaused?: boolean;
  messageQueuePauseReason?: string;
  onContinueMessageQueue?: () => void | Promise<void>;
  /** If true, allow composing & sending while isLoading is true — the send will be queued. */
  canQueueWhileRunning?: boolean;
  /** localStorage key scope for the unsubmitted text and attachment draft. */
  localDraftKey?: string;
}

export function ChatInput({
  onSend,
  onStop,
  reply,
  replyPreview,
  resumeSessionId,
  sessionDestination,
  providerCatalogStatus,
  onUploadingChange,
  isLoading,
  disabled = false,
  sendDisabled = false,
  readOnly = false,
  placeholder,
  configurationPending = false,
  configurationUpdating = false,
  configurationError,
  loadingThoughtLevels,
  aiProviders,
  selectedAIProviderIndex,
  aiProviderLabel,
  onSelectAIProvider,
  onSelectModel,
  onSelectThoughtLevel,
  onApplyPreset,
  overrideModelId,
  overrideThoughtLevelId,
  usageAIProviderType,
  usageRefreshKey,
  canSwitchCodexAccount = false,
  canReadStats = false,
  totalDurationBaseMs,
  totalDurationRunningStartedAts,
  workdir,
  environmentId,
  environmentName,
  environmentPicker,
  jobId,
  agentId,
  canReadFiles = true,
  jobEnable = true,
  queuedMessages,
  onCancelQueuedMessage,
  messageQueuePaused = false,
  messageQueuePauseReason,
  onContinueMessageQueue,
  canQueueWhileRunning = false,
  localDraftKey,
}: ChatInputProps) {
  const { t } = useTranslation();
  const localDraftStorageKey = localDraftKey ? `quartet:composer_draft:${localDraftKey}` : null;
  const [composerDraft, setComposerDraft, clearComposerDraft] = useLocalComposerDraft(localDraftStorageKey);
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
  const isMobile = useIsMobile();
  const isTabletLayout = useIsMobile(1024);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!reply) return;
    const input = textareaRef.current;
    input?.focus({ preventScroll: true });
    if (input) input.setSelectionRange(input.value.length, input.value.length);
  }, [reply]);
  const [tabletBottomGap, setTabletBottomGap] = useState(0);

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
  const uploading = pendingAttachments.some(attachment => attachment.uploading);
  useEffect(() => {
    onUploadingChange?.(uploading);
  }, [onUploadingChange, uploading]);

  const { items: historyItems, keyDown: historyKeyDown, reset: resetHistoryNavigation } = useSentMessageHistoryNavigation({
    hasDraft: input.length > 0 || pendingAttachments.length > 0 || pickedImageUrls.length > 0 || pickedFileAttachments.length > 0,
    onRecall: applyHistoryItem,
    onRestore: clearComposerDraft,
  });
  const [deletingQueuedIds, setDeletingQueuedIds] = useState<Set<string>>(new Set());

  // Slash ("/") completion: grouped floater of built-in commands + installed
  // skills (chat page only). Shared implementation with the home-page input —
  // see SlashCompletion.tsx.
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
  } = useSlashCompletion({ setInput, textareaRef, agentId, environmentId, jobId, workdir });
  const interactionDisabled = disabled || readOnly || !jobEnable;
  const controlsDisabled = readOnly || !jobEnable;
  // When the current run is in flight but we're in interactive mode, the user can still
  // compose and submit: the submission is queued and auto-sent when the run finishes.
  const canQueue = canQueueWhileRunning && !interactionDisabled;
  const composerLocked = interactionDisabled || (isLoading && !canQueue);
  const fileMention = useComposerMention({
    source: input,
    setSource: setInput,
    textareaRef,
    workdir: canReadFiles && !composerLocked ? workdir : undefined,
    environmentId,
  });
  const queuedCount = queuedMessages?.length ?? 0;
  const hasQueued = queuedCount > 0 || messageQueuePaused;
  const queueBlocked = messageQueuePauseReason === 'blocked';
  const environmentWaiting = messageQueuePauseReason === 'environment_waiting';
  const queueWait = messageQueuePaused ? undefined : queuedMessages?.[0]?.wait;
  const queueWaitLabel = queueWait?.reason === 'quota_account_waiting'
    ? 'chat.queueWaitAccount'
    : queueWait?.reason === 'quota_waiting' ? 'chat.queueWaitQuota' : 'chat.waitingToSend';
  const queuePauseLabel = messageQueuePauseReason === 'run_failed'
    ? 'chat.queueRunFailed'
    : queueBlocked ? 'chat.queueBlocked' : environmentWaiting ? 'chat.queueWaitEnvironment' : 'chat.queuePaused';
  const { isDraggingAttachment, attachmentDropHandlers } = useAttachmentDrop(addAttachments, composerLocked);

  useEffect(() => {
    if (!interactionDisabled) return;
    closeSlash();
  }, [interactionDisabled, closeSlash]);

  useEffect(() => {
    clearAttachments();
    resetHistoryNavigation();
  }, [localDraftStorageKey, clearAttachments, resetHistoryNavigation]);

  useEffect(() => {
    if (!isTabletLayout) {
      setTabletBottomGap(0);
      return;
    }

    const viewport = window.visualViewport;
    if (!viewport) {
      setTabletBottomGap(0);
      return;
    }

    let wasKeyboardVisible = false;

    const updateBottomGap = () => {
      const keyboardOffset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      const isKeyboardVisible = keyboardOffset > 0;
      setTabletBottomGap(isKeyboardVisible ? 6 : 0);

      // Reset scroll position when keyboard hides to fix iOS viewport shift
      if (wasKeyboardVisible && !isKeyboardVisible) {
        const resetScroll = () => {
          window.scrollTo(0, 0);
          document.body.scrollTop = 0;
          document.documentElement.scrollTop = 0;
        };
        resetScroll();
        setTimeout(resetScroll, 50);
        setTimeout(resetScroll, 150);
      }

      wasKeyboardVisible = isKeyboardVisible;
    };

    updateBottomGap();
    viewport.addEventListener('resize', updateBottomGap);
    viewport.addEventListener('scroll', updateBottomGap);
    window.addEventListener('orientationchange', updateBottomGap);

    return () => {
      viewport.removeEventListener('resize', updateBottomGap);
      viewport.removeEventListener('scroll', updateBottomGap);
      window.removeEventListener('orientationchange', updateBottomGap);
    };
  }, [isTabletLayout]);

  const handleSend = () => {
    const hasContent = input.trim() || pickedImageUrls.length > 0 || pendingAttachments.length > 0 || pickedFileAttachments.length > 0;
    const allUploaded = pendingAttachments.every((attachment) => attachment.uploaded && !attachment.uploading);
    if (!hasContent || interactionDisabled || sendDisabled) return;
    if (fileMention.mentions.some(mention => mention.kind === 'file' && (mention.environmentId || 'local') !== (environmentId || 'local'))) {
      showToast(t('executionEnvironments.foreignReference'));
      return;
    }
    if (isLoading && !canQueue) return;
    if (isLoading && !resumeSessionId && isKnownCommand(input) && !isReadOnlyCommand(input)) {
      showToast(t('chat.commandUnavailableWhileRunning'));
      return;
    }
    if (!allUploaded) {
      const failedUpload = pendingAttachments.find((attachment) => attachment.error)?.error;
      if (failedUpload) {
        showToast(t('chat.attachmentUploadFailed', { error: failedUpload }));
      }
      return;
    }

    const imageUrls = [...pickedImageUrls];
    const uploadedFiles = pendingAttachments
      .map((attachment) => attachment.uploaded)
      .filter((attachment): attachment is UploadedAttachment => !!attachment);
    const imageAttachments = uploadedFiles.filter((attachment) => attachment.isImage);
    const fileAttachments = [
      ...pickedFileAttachments,
      ...uploadedFiles.filter((attachment) => !attachment.isImage).map(({ isImage: _isImage, ...attachment }) => attachment),
    ];
    imageUrls.push(...imageAttachments.map((attachment) => attachment.path));
    const contentToSend = fileMentionPrompt(input, fileMention.mentions).trim() || (fileAttachments.length > 0 ? '[file]' : '[image]');

    // Record locally on send click, regardless of server result.
    appendLocalSentMessage({
      content: input.trim() || contentToSend,
      imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
      fileAttachments: fileAttachments.length > 0 ? fileAttachments : undefined,
    });

    if (fileAttachments.length > 0) {
      onSend(contentToSend, imageUrls.length > 0 ? imageUrls : undefined, fileAttachments);
    } else {
      onSend(contentToSend, imageUrls.length > 0 ? imageUrls : undefined);
    }
    clearComposerDraft();
    clearAttachments();
    fileMention.close();
    closeSlash();
    resetHistoryNavigation();
  };

  const handleAttachmentSelect = useCallback(async (files: FileList | null) => {
    if (composerLocked || !files?.length) return;
    resetHistoryNavigation();
    await addAttachments(files);
  }, [addAttachments, composerLocked, resetHistoryNavigation]);

  const handleRemovePickedFile = useCallback((path: string) => {
    if (interactionDisabled) return;
    setPickedFileAttachments((previous) => previous.filter((file) => file.path !== path));
  }, [interactionDisabled, setPickedFileAttachments]);

  const handleRemovePickedImage = useCallback((url: string) => {
    if (interactionDisabled) return;
    setPickedImageUrls((prev) => prev.filter((u) => u !== url));
  }, [interactionDisabled, setPickedImageUrls]);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    void handleAttachmentSelect(e.clipboardData?.files ?? null);
  }, [handleAttachmentSelect]);

  function applyHistoryItem(item: SentMessageHistoryItem) {
    setComposerDraft(composerDraftFromHistory(item));
    clearAttachments();
    fileMention.close();
    closeSlash();
    fileMention.focusAtEnd();
  }

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (interactionDisabled) return;
    const { value, selectionStart } = e.currentTarget;
    const mentionActive = fileMention.update(value, selectionStart, (e.nativeEvent as InputEvent).inputType);
    // Any manual edits exit history navigation.
    resetHistoryNavigation();
    updateSlash(value, mentionActive);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (interactionDisabled) return;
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
        handleSend();
      }
    }
  };

  const selectedAIProvider = aiProviders && selectedAIProviderIndex != null ? aiProviders[selectedAIProviderIndex] ?? null : null;
  // Effective model and thought level IDs: prefer per-session override over ai-provider-level value
  const effectiveModelId = overrideModelId ?? selectedAIProvider?.models?.currentModelId;
  const effectiveThoughtLevelId = overrideThoughtLevelId ?? selectedAIProvider?.thoughtLevels?.currentThoughtLevelId;
  const containerStyle = isTabletLayout
    ? ({ '--tablet-bottom-gap': `${tabletBottomGap}px` } as CSSProperties)
    : undefined;

  return (
    <div
      className="chat-input-container"
      style={containerStyle}
      data-testid="chat-input-container"
      data-loading={isLoading ? 'true' : 'false'}
      data-readonly={readOnly ? 'true' : 'false'}
      {...attachmentDropHandlers}
    >
      {hasQueued && (
        <div className="chat-queued-panel" data-testid="chat-queued-list">
          <div className={`chat-queued-header${messageQueuePaused && queueBlocked ? ' blocked' : ''}`}>
            <div className={`chat-queued-status${queueWait ? ' waiting' : ''}`}>
              <ClockIcon className="chat-queued-clock" />
              <span>{messageQueuePaused
                ? t(queuePauseLabel)
                : queueWait ? t(queueWaitLabel) : t('chat.queuedCount', { count: queuedCount })}</span>
              {queueWait && queueWait.reason !== 'quota_dispatch_waiting' && (
                <div className="chat-queued-times">
                  <span aria-hidden="true">·</span>
                  <span>{t('chat.queueNextCheck', { time: formatMessageTime(queueWait.nextCheckAt) })}</span>
                  {!!queueWait.resetAt && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{t('chat.queueQuotaResetAt', { time: formatMessageTime(queueWait.resetAt) })}</span>
                    </>
                  )}
                </div>
              )}
            </div>
            {messageQueuePaused && !queueBlocked && !environmentWaiting && onContinueMessageQueue && (
              <button
                type="button"
                onClick={() => { void Promise.resolve(onContinueMessageQueue()).catch(() => {}); }}
              >{t('chat.continueQueue')}</button>
            )}
          </div>
          {queuedCount > 0 && (
            <ol className="chat-queued-list" role="list" aria-label={t('chat.waitingToSend')}>
              {queuedMessages?.map(({ id, content, imageUrls, fileAttachments, aiProviderType, resumeSessionId, state, error }, index) => {
                const imageCount = imageUrls?.length ?? 0;
                const fileCount = fileAttachments?.length ?? 0;
                const attachments = [
                  imageCount > 0 ? t('chat.imagesCount', { count: imageCount }) : '',
                  fileCount > 0 ? t('chat.filesCount', { count: fileCount }) : '',
                ].filter(Boolean).join(' · ');
                const text = content.trim();
                const preview = attachments && (text === '[image]' || text === '[file]') ? '' : text;
                const label = preview || attachments || t('chat.waitingToSend');
                const providerName = aiProviderType && (aiProviders?.find((provider) =>
                  provider.ai_provider_id === aiProviderType || provider.type === aiProviderType
                )?.display_name || aiProviderType);
                const details = [providerName, resumeSessionId && `sid: ${resumeSessionId.slice(-6)}`, preview && attachments].filter(Boolean).join(' · ');
                const deleting = deletingQueuedIds.has(id);
                return (
                  <li
                    key={id}
                    className={`chat-queued-item${state === 'blocked' ? ' blocked' : ''}`}
                    title={error || label}
                    data-testid="chat-queued-item"
                    data-queued-id={id}
                  >
                    <span className="chat-queued-index" aria-hidden="true">{index + 1}</span>
                    <div className="chat-queued-preview">
                      <span className="chat-queued-text">{label}</span>
                      {details && <span className="chat-queued-attachments">{details}</span>}
                    </div>
                    {error && (
                      <button
                        type="button"
                        className="chat-queued-action chat-queued-error"
                        title={error}
                        aria-label={error}
                        onClick={() => { void copyToClipboard(error); showToast(t('common.copySuccess')); }}
                      >!</button>
                    )}
                    {onCancelQueuedMessage && (
                      <button
                        type="button"
                        className="chat-queued-action"
                        disabled={deleting}
                        onClick={() => {
                          setDeletingQueuedIds((prev) => new Set(prev).add(id));
                          void Promise.resolve(onCancelQueuedMessage(id)).catch(() => {
                            // The owner surfaces the full server error. Consume the
                            // rejection here so a failed delete is not reported as an
                            // unhandled browser promise.
                          }).finally(() => {
                            setDeletingQueuedIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
                          });
                        }}
                        title={t('chat.cancelQueue')}
                        aria-label={t('chat.cancelQueue')}
                      >{deleting ? '…' : '×'}</button>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
      <div
        className={`chat-input-wrapper${isDraggingAttachment ? ' attachment-drag-active' : ''}`}
      >
        {replyPreview}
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
            jobId={jobId}
            onSelect={fileMention.select}
            onClose={fileMention.close}
            activeIndex={fileMention.activeIndex}
            onActiveIndexChange={fileMention.setActiveIndex}
          />
        )}
        <UploadedImagePreviews imageUrls={pickedImageUrls} onRemove={handleRemovePickedImage} />
        <UploadedFilePreviews attachments={pickedFileAttachments} onRemove={handleRemovePickedFile} />
        <PendingAttachmentPreviews attachments={pendingAttachments} onRemove={removeAttachment} />
        <SlashFloater items={slashItems} activeIdx={slashActiveIdx} onPick={applySlashItem} onActiveIdxChange={setSlashActiveIdx} />
        <ChatComposerEditor
          {...fileMention.textareaProps}
          {...compositionHandlers}
          textareaRef={textareaRef}
          data-testid="chat-input"
          value={fileMention.text}
          mentions={fileMention.mentions}
          skillNameSet={skillNameSet}
          composing={imeComposing}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={() => {
            // Reset the iOS browser's scroll position after the keyboard closes.
            const resetScroll = () => {
              window.scrollTo(0, 0);
              document.body.scrollTop = 0;
              document.documentElement.scrollTop = 0;
            };
            resetScroll();
            setTimeout(resetScroll, 50);
            setTimeout(resetScroll, 150);
          }}
          aria-label={t('groupChat.message')}
          placeholder={placeholder ?? t(canReadFiles && workdir ? 'groupChat.messagePlaceholder' : 'groupChat.message')}
          disabled={composerLocked}
        />
        <ChatComposerToolbar
          environment={environmentPicker}
          configuration={<>
            {sessionDestination}
            {providerCatalogStatus ?? (aiProviders && (
              <ChatModelConfigurationPicker
                providerId={selectedAIProvider?.ai_provider_id || selectedAIProvider?.type || ''}
                providerLabel={aiProviderLabel}
                modelId={effectiveModelId ?? undefined}
                models={selectedAIProvider?.models?.availableModels}
                thoughtLevelId={effectiveThoughtLevelId ?? undefined}
                levels={!selectedAIProvider?.models || selectedAIProvider.models.currentModelId === effectiveModelId
                  ? selectedAIProvider?.thoughtLevels?.availableThoughtLevels : undefined}
                aiProviders={onSelectAIProvider ? aiProviders.filter((provider) => provider.available !== false) : aiProviders}
                disabled={controlsDisabled}
                updating={configurationUpdating}
                loadingThoughtLevels={loadingThoughtLevels}
                error={configurationError}
                onSelectProvider={!interactionDisabled && onSelectAIProvider ? id => {
                  const index = aiProviders.findIndex(aiProvider => (aiProvider.ai_provider_id || aiProvider.type) === id);
                  if (index >= 0) onSelectAIProvider(index);
                } : undefined}
                onSelectModel={onSelectModel}
                onSelectThoughtLevel={interactionDisabled ? undefined : onSelectThoughtLevel}
              />
            ))}
            {(totalDurationBaseMs != null || !!totalDurationRunningStartedAts?.length) && (
              <DurationBadge startedAt={totalDurationRunningStartedAts} baseMs={totalDurationBaseMs ?? 0} variant="total" showIcon showZero />
            )}
          </>}
          history={{
            disabled: interactionDisabled || configurationPending,
            isMobile,
            historyItems,
            onApplyPreset: (preset) => {
              setComposerDraft((current) => ({
                ...current,
                text: current.text ? `${current.text}\n\n${preset.content}` : preset.content,
              }));
              fileMention.close();
              closeSlash();
              resetHistoryNavigation();
              onApplyPreset?.(preset);
              fileMention.focusAtEnd();
            },
            onApplyHistory: (item) => {
              resetHistoryNavigation();
              applyHistoryItem(item);
            },
          }}
          attachmentsDisabled={composerLocked}
          onSelectAttachments={handleAttachmentSelect}
          actions={isLoading && onStop && (
            <button type="button" className="chat-btn stop-btn" onClick={onStop} disabled={controlsDisabled || !onStop}
              title={hasQueued ? t('chat.stopAndPauseQueue') : t('chat.stopGeneration')} data-testid="chat-stop-button">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </button>
          )}
          canReadStats={canReadStats}
          statsEnvironmentId={environmentId || null}
          usage={{
            aiProviderType: usageAIProviderType, environmentId, environmentName,
            displayName: selectedAIProvider?.display_name,
            refreshKey: usageRefreshKey,
            canSwitchCodexAccount,
          }}
          send={isLoading && !canQueue ? undefined : {
            label: t(isLoading ? 'chat.queueSend' : 'groupChat.send'),
            onClick: handleSend,
            testId: 'chat-send-button',
            disabled: composerLocked || sendDisabled ||
              (!input.trim() && pendingAttachments.length === 0 && pickedImageUrls.length === 0 && pickedFileAttachments.length === 0) ||
              uploading,
          }}
        />
      </div>
    </div>
  );
}
