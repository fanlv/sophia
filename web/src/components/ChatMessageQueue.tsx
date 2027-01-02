import { useLayoutEffect, useRef, useState } from 'react';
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

export function QueuedMessagePreview({ text }: { text: string }) {
  const previewRef = useRef<HTMLSpanElement>(null);
  const sourceRef = useRef<HTMLSpanElement>(null);
  const dotsRef = useRef<HTMLSpanElement>(null);
  const [shortened, setShortened] = useState<string>();
  const line = text.replace(/\s+/g, ' ').trim();

  useLayoutEffect(() => {
    const preview = previewRef.current;
    const source = sourceRef.current;
    const dots = dotsRef.current;
    const content = source?.firstChild;
    if (!preview || !source || !dots || !content) return;

    const measure = () => {
      const width = preview.getBoundingClientRect().width;
      if (source.getBoundingClientRect().width <= width) {
        setShortened(undefined);
        return;
      }

      const available = width - dots.getBoundingClientRect().width;
      const segments = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter().segment(line) : undefined;
      const range = document.createRange();
      range.setStart(content, 0);
      let lower = 0;
      let upper = line.length;
      while (lower < upper) {
        const offset = Math.ceil((lower + upper) / 2) - 1;
        const segment = segments?.containing(offset);
        const start = segment?.index ?? offset;
        const end = start + (segment?.segment.length ?? 1);
        range.setEnd(content, end);
        if (range.getBoundingClientRect().width <= available) lower = end;
        else upper = start;
      }
      setShortened(line.slice(0, lower).trimEnd());
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(preview);
    observer.observe(source);
    observer.observe(dots);
    return () => observer.disconnect();
  }, [line]);

  return (
    <span className="chat-queued-text" ref={previewRef}>
      <span className="chat-queued-text-source" ref={sourceRef}>{line}</span>
      <span className="chat-queued-text-display" aria-hidden="true" data-shortened={shortened !== undefined}>
        {shortened}<span ref={dotsRef}>....</span>
      </span>
    </span>
  );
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
            const { id, jobId, content, imageUrls, fileAttachments, aiProviderType, modelId, acpThoughtLevel, state, error } = message;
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
              preview && attachments,
              message.statusLabel,
            ].filter(Boolean).join(' · ');
            const deleting = deletingIds.has(key);
            return (
              <li key={key} className={`chat-queued-item${state === 'blocked' ? ' blocked' : ''}`}
                title={error || label} data-testid="chat-queued-item" data-queued-id={id}>
                <span className="chat-queued-index" aria-hidden="true">{index + 1}</span>
                <div className="chat-queued-preview">
                  <QueuedMessagePreview text={label} />
                  <span className="chat-queued-details" title={details}>{details}</span>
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
