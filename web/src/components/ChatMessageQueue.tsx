import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { QueuedMessage } from '../hooks/useJobChat';
import type { AIProviderInfo } from '../types';
import { aiProviderConfigurationLabels } from '../utils/aiProviderDisplay';
import { copyToClipboard } from '../utils/clipboard';
import { projectFileMentions } from '../utils/fileMentions';
import { formatMessageTime } from '../utils/time';
import { showToast } from '../utils/toast';
import { ClockIcon } from './ComposerIcons';
import './ChatInput.css';

export interface ChatQueuedRow extends QueuedMessage {
  jobId?: string;
  targetEnvironmentId?: string;
  statusLabel?: string;
}

interface Props {
  messages?: ChatQueuedRow[];
  label: string;
  blocked?: boolean;
  wait?: QueuedMessage['wait'];
  testId?: string;
  providerFor: (message: ChatQueuedRow) => AIProviderInfo | undefined;
  onContinue?: () => void | Promise<void>;
  onCancel?: (message: ChatQueuedRow) => void | Promise<void>;
}

export function ChatMessageQueue({ messages, label, blocked, wait, testId = 'chat-queued-list', providerFor, onContinue, onCancel }: Props) {
  const { t } = useTranslation();
  const [deletingIds, setDeletingIds] = useState(new Set<string>());

  return (
    <div className="chat-queued-panel" data-testid={testId}>
      <div className={`chat-queued-header${blocked ? ' blocked' : ''}`}>
        <div className={`chat-queued-status${wait ? ' waiting' : ''}`}>
          <ClockIcon className="chat-queued-clock" />
          <span>{label}</span>
          {wait && wait.reason !== 'quota_dispatch_waiting' && (
            <div className="chat-queued-times">
              <span aria-hidden="true">·</span>
              <span>{t('chat.queueNextCheck', { time: formatMessageTime(wait.nextCheckAt) })}</span>
              {!!wait.resetAt && <>
                <span aria-hidden="true">·</span>
                <span>{t('chat.queueQuotaResetAt', { time: formatMessageTime(wait.resetAt) })}</span>
              </>}
            </div>
          )}
        </div>
        {onContinue && <button type="button" onClick={() => { void Promise.resolve(onContinue()).catch(() => {}); }}>
          {t('chat.continueQueue')}
        </button>}
      </div>
      {!!messages?.length && (
        <ol className="chat-queued-list" role="list" aria-label={t('chat.waitingToSend')}>
          {messages.map((message, index) => {
            const { id, jobId, content, imageUrls, fileAttachments, aiProviderType, modelId, acpThoughtLevel, resumeSessionId, state, error } = message;
            const key = jobId ? `${jobId}:${id}` : id;
            const attachments = [
              imageUrls?.length ? t('chat.imagesCount', { count: imageUrls.length }) : '',
              fileAttachments?.length ? t('chat.filesCount', { count: fileAttachments.length }) : '',
            ].filter(Boolean).join(' · ');
            const text = projectFileMentions(content).text.trim();
            const preview = attachments && (text === '[image]' || text === '[file]') ? '' : text;
            const label = preview || attachments || t('chat.waitingToSend');
            const provider = providerFor(message);
            const { modelName, thoughtLevelName } = aiProviderConfigurationLabels(provider, modelId, acpThoughtLevel);
            const details = [
              provider?.display_name || aiProviderType,
              modelName || t('chat.queueDefaultModel'),
              thoughtLevelName || t('chat.queueDefaultThoughtLevel'),
              resumeSessionId && `sid: ${resumeSessionId.slice(-6)}`,
              preview && attachments,
              message.statusLabel,
            ].filter(Boolean).join(' · ');
            const deleting = deletingIds.has(key);
            return (
              <li key={key} className={`chat-queued-item${state === 'blocked' ? ' blocked' : ''}`}
                title={error || label} data-testid="chat-queued-item" data-queued-id={id}>
                <span className="chat-queued-index" aria-hidden="true">{index + 1}</span>
                <div className="chat-queued-preview">
                  <span className="chat-queued-text">{label}</span>
                  <span className="chat-queued-attachments" title={details}>{details}</span>
                </div>
                {error && <button type="button" className="chat-queued-action chat-queued-error" title={error} aria-label={error}
                  onClick={() => { void copyToClipboard(error); showToast(t('common.copySuccess')); }}>!</button>}
                {onCancel && <button type="button" className="chat-queued-action" disabled={deleting}
                  title={t('chat.cancelQueue')} aria-label={t('chat.cancelQueue')} onClick={() => {
                    setDeletingIds(previous => new Set(previous).add(key));
                    void Promise.resolve(onCancel(message)).catch(() => {}).finally(() => {
                      setDeletingIds(previous => { const next = new Set(previous); next.delete(key); return next; });
                    });
                  }}>{deleting ? '…' : '×'}</button>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
