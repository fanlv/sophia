import { useRef, type ComponentProps, type ComponentPropsWithoutRef, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useAutosizeTextarea } from '../hooks/useAutosizeTextarea';
import type { ComposerMentionRange } from '../utils/fileMentions';
import { AIProviderUsageCard } from './AIProviderUsageCard';
import { SendIcon } from './ComposerIcons';
import { MessagePresetHistoryMenu } from './MessagePresetHistoryMenu';
import { ComposerBackdrop } from './SlashCompletion';
import { SystemStatsRings } from './stats/SystemStatsRings';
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

interface ChatComposerToolbarProps {
  configuration: ReactNode;
  history: ComponentProps<typeof MessagePresetHistoryMenu>;
  attachmentsDisabled: boolean;
  onSelectAttachments: (files: FileList | null) => void | Promise<void>;
  actions?: ReactNode;
  canReadStats: boolean;
  usage: Omit<ComponentProps<typeof AIProviderUsageCard>, 'children'>;
  send?: { label: string; disabled: boolean; onClick?: () => void; testId?: string };
}

export function ChatComposerToolbar({ configuration, history, attachmentsDisabled, onSelectAttachments, actions, canReadStats, usage, send }: ChatComposerToolbarProps) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const attachmentLabel = t('groupChat.attachment');

  return (
    <div className="chat-input-footer chat-composer-toolbar" data-testid="chat-input-footer">
      <div className="chat-input-options">{configuration}</div>
      <div className="chat-input-actions">
        <MessagePresetHistoryMenu {...history} />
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
          aria-label={attachmentLabel}
          title={attachmentLabel}
          onClick={() => input.current?.click()}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="m21.4 11.6-8.9 8.9a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />
          </svg>
        </button>
        {actions}
      </div>
      {canReadStats && <SystemStatsRings />}
      <AIProviderUsageCard {...usage}>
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
      </AIProviderUsageCard>
    </div>
  );
}
