import { LoaderCircle, RotateCw } from 'lucide-react';
import { useLayoutEffect, useRef, type ComponentProps, type ComponentPropsWithoutRef, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useAutosizeTextarea } from '../hooks/useAutosizeTextarea';
import type { ComposerMentionRange } from '../utils/fileMentions';
import { AIProviderUsageCard } from './AIProviderUsageCard';
import { AttachmentIcon, SendIcon } from './ComposerIcons';
import { MessagePresetHistoryMenu } from './MessagePresetHistoryMenu';
import { ComposerBackdrop } from './SlashCompletion';
import { SystemStatsSummary } from './stats/SystemStatsSummary';
import { UsageErrorTip } from './UsageRing';
import './ChatInput.css';

interface ChatComposerEditorProps extends ComponentPropsWithoutRef<'textarea'> {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  mentions: ComposerMentionRange[];
  composing: boolean;
  skillNameSet?: ReadonlySet<string>;
}

export function ChatComposerEditor({ textareaRef, value, mentions, composing, skillNameSet, ...props }: ChatComposerEditorProps) {
  const backdropRef = useRef<HTMLDivElement>(null);
  useAutosizeTextarea(textareaRef, value);

  return (
    <div className={`chat-input-editor${composing ? ' composing' : ''}`}>
      <ComposerBackdrop input={value} mentions={mentions} skillNameSet={skillNameSet} backdropRef={backdropRef} />
      <textarea
        {...props}
        ref={textareaRef}
        className="chat-input chat-composer-input"
        rows={1}
        value={value}
        onScroll={(event) => {
          if (backdropRef.current) backdropRef.current.scrollTop = event.currentTarget.scrollTop;
        }}
      />
    </div>
  );
}

export function ChatProviderCatalogStatus({ error, onRetry }: { error?: string; onRetry: () => void }) {
  const { t } = useTranslation();
  if (error === undefined) {
    return (
      <span className="model-tag chat-provider-catalog-status" role="status">
        <LoaderCircle className="chat-provider-catalog-spinner" size={14} aria-hidden="true" />
        <span>{t('chat.loadingProviderCatalog')}</span>
      </span>
    );
  }
  return (
    <div className="chat-provider-catalog-status">
      <button type="button" className="model-tag chat-provider-catalog-retry" onClick={onRetry}>
        <RotateCw size={14} aria-hidden="true" />
        <span>{t('chat.retryProviderCatalog')}</span>
      </button>
      <UsageErrorTip message={error} label={t('settings.aiProviders.viewDiagnostics')} />
    </div>
  );
}

interface ChatComposerToolbarProps {
  environment?: ReactNode;
  configuration: ReactNode;
  configurationPending?: boolean;
  history: ComponentProps<typeof MessagePresetHistoryMenu>;
  attachmentLabel?: string;
  attachmentsDisabled: boolean;
  onSelectAttachments?: (files: FileList | null) => void | Promise<void>;
  actions?: ReactNode;
  canReadStats: boolean;
  statsEnvironmentId: string | null;
  usage: ComponentProps<typeof AIProviderUsageCard>;
  send?: { label: string; disabled: boolean; onClick?: () => void; testId?: string };
}

export function ChatComposerToolbar({
  environment, configuration, configurationPending, history, attachmentLabel, attachmentsDisabled,
  onSelectAttachments, actions, canReadStats, statsEnvironmentId, usage, send,
}: ChatComposerToolbarProps) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const actionRow = useRef<HTMLDivElement>(null);
  const uploadLabel = attachmentLabel ?? t('groupChat.attachment');

  useLayoutEffect(() => {
    const row = actionRow.current;
    if (!row) return;

    const updateLayout = () => {
      // Measure the full labels at their natural widths in either layout.
      row.toggleAttribute('data-measuring', true);
      const widths = Array.from(row.children, control => control.getBoundingClientRect().width).filter(width => width > 0);
      row.removeAttribute('data-measuring');
      const occupied = widths.reduce((total, width) => total + width, 0);
      const minimumGap = 4;
      row.style.setProperty('--composer-action-count', String(Math.max(1, widths.length)));
      row.toggleAttribute('data-compact-resources', row.clientWidth - occupied < (widths.length - 1) * minimumGap);
    };

    updateLayout();
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(updateLayout);
    resize?.observe(row);
    const content = new MutationObserver(updateLayout);
    content.observe(row, { childList: true, characterData: true, subtree: true });
    document.fonts?.addEventListener('loadingdone', updateLayout);
    return () => {
      resize?.disconnect();
      content.disconnect();
      document.fonts?.removeEventListener('loadingdone', updateLayout);
    };
  }, []);

  return (
    <div className="chat-input-footer chat-composer-toolbar" data-testid="chat-input-footer">
      <div className="chat-input-actions" ref={actionRow}>
        {environment}
        {canReadStats && <SystemStatsSummary environmentId={statsEnvironmentId} />}
        <MessagePresetHistoryMenu {...history} />
        {onSelectAttachments && (
          <>
            <input
              ref={input}
              type="file"
              hidden
              multiple
              disabled={attachmentsDisabled}
              onChange={(event) => {
                void onSelectAttachments(event.currentTarget.files);
                event.currentTarget.value = '';
              }}
            />
            <button
              className="chat-btn upload-btn"
              type="button"
              disabled={attachmentsDisabled}
              aria-label={uploadLabel}
              title={uploadLabel}
              onClick={() => input.current?.click()}
            >
              <AttachmentIcon />
            </button>
          </>
        )}
        {actions}
        {send && (
          <button
            className="chat-btn send-btn"
            type={send.onClick ? 'button' : 'submit'}
            onClick={send.onClick}
            disabled={send.disabled}
            aria-label={send.label}
            title={send.label}
            data-testid={send.testId}
          >
            <SendIcon />
          </button>
        )}
      </div>
      <div className="chat-input-options" aria-busy={configurationPending}>
        {configuration}
        <AIProviderUsageCard {...usage} />
      </div>
    </div>
  );
}
