import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useMessagePresets } from '../hooks/useMessagePresets';
import { projectFileMentions } from '../utils/fileMentions';
import type { MessagePreset } from '../utils/messagePresets';
import type { SentMessageHistoryItem } from '../utils/sentMessageHistory';
import { ChatActivityIcon, ClockIcon } from './ComposerIcons';

interface Props {
  disabled?: boolean;
  isMobile: boolean;
  historyItems: SentMessageHistoryItem[];
  onApplyPreset: (preset: MessagePreset) => void;
  onApplyHistory: (item: SentMessageHistoryItem) => void;
}

function previewText(content: string) {
  const value = projectFileMentions(content).text.replace(/\s+/g, ' ').trim();
  return value.length > 120 ? `${value.slice(0, 120)}…` : value;
}

function MessageOption({ kind, name, detail, content, onSelect, children }: {
  kind: 'preset' | 'command' | 'history';
  name: string;
  detail?: string;
  content: string;
  onSelect: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const description = [detail && `${id}-detail`, children && `${id}-meta`].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      role="option"
      aria-selected={false}
      aria-labelledby={id}
      aria-describedby={description || undefined}
      className="chat-history-item"
      title={content}
      onClick={onSelect}
    >
      <span className={`chat-history-icon${kind === 'history' ? ' chat-history-icon-muted' : ''}`}>
        {kind === 'history'
          ? <ClockIcon className="chat-history-glyph" />
          : <ChatActivityIcon kind={kind === 'command' ? 'command' : 'edit'} className="chat-history-glyph" />}
      </span>
      <span className="chat-history-copy">
        <span className="chat-history-text" id={id}>{name}</span>
        {detail && <span className="chat-history-preview" id={`${id}-detail`}>{detail}</span>}
      </span>
      {children && <span className="chat-history-meta" id={`${id}-meta`}>{children}</span>}
      <ChatActivityIcon kind="chevron" className="chat-history-chevron" />
    </button>
  );
}

export function MessagePresetHistoryMenu({
  disabled = false,
  isMobile,
  historyItems,
  onApplyPreset,
  onApplyHistory,
}: Props) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const presets = useMessagePresets(!disabled, open);

  useLayoutEffect(() => {
    if (!open || isMobile) return;
    const anchor = rootRef.current;
    const menu = menuRef.current;
    const scroll = scrollRef.current;
    if (!anchor || !menu || !scroll) return;

    const composer = anchor.closest('.chat-input-wrapper');
    const viewport = window.visualViewport;
    const gap = 8;
    const margin = 8;
    const maxHeight = 360;

    const positionMenu = () => {
      const trigger = anchor.getBoundingClientRect();
      const composerBounds = composer?.getBoundingClientRect();
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportRight = viewportLeft + (viewport?.width ?? window.innerWidth);
      const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);

      // Keep the menu inside the composer column when a sidebar narrows the chat.
      const left = Math.max(viewportLeft, composerBounds?.left ?? viewportLeft) + margin;
      const right = Math.min(viewportRight, composerBounds?.right ?? viewportRight) - margin;
      menu.style.setProperty('--chat-history-available-width', `${Math.max(0, right - left)}px`);

      const above = trigger.top - viewportTop - gap - margin;
      const below = viewportBottom - trigger.bottom - gap - margin;
      const fullHeight = menu.offsetHeight + scroll.scrollHeight - scroll.clientHeight;
      const openAbove = above >= Math.min(maxHeight, fullHeight) || above >= below;
      menu.style.maxHeight = `${Math.max(0, Math.min(maxHeight, openAbove ? above : below))}px`;
      const { width, height } = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(left, Math.min(trigger.right, right) - width)}px`;
      menu.style.top = `${openAbove ? trigger.top - gap - height : trigger.bottom + gap}px`;
    };

    positionMenu();
    const observer = new ResizeObserver(positionMenu);
    observer.observe(menu);
    observer.observe(composer ?? anchor);
    window.addEventListener('resize', positionMenu);
    viewport?.addEventListener('resize', positionMenu);
    viewport?.addEventListener('scroll', positionMenu);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', positionMenu);
      viewport?.removeEventListener('resize', positionMenu);
      viewport?.removeEventListener('scroll', positionMenu);
    };
  }, [open, isMobile]);

  useEffect(() => {
    if (!open || isMobile) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    return () => document.removeEventListener('pointerdown', closeOnOutsideClick);
  }, [open, isMobile]);

  const selectPreset = (preset: MessagePreset) => {
    setOpen(false);
    onApplyPreset(preset);
  };

  const label = t('chat.presetsAndHistory');
  const dateFormat = open && historyItems.length > 0
    ? new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' })
    : undefined;
  const content = open && (
    <div ref={menuRef} className={`chat-history-dropdown${isMobile ? ' chat-history-dropdown-mobile' : ''}`}>
      <div className="chat-history-header" id={`${id}-label`}>
        <ClockIcon className="chat-history-header-icon" />
        {label}
      </div>
      <div ref={scrollRef} className="chat-history-scroll">
        {presets.loading && <div role="status" className="chat-history-empty">{t('common.loading')}</div>}
        {presets.errors.map((error) => <div className="chat-history-error" key={error}>{error}</div>)}
        {!presets.loading && presets.errors.length === 0 && presets.messages.length === 0 && historyItems.length === 0 && (
          <div className="chat-history-empty">{t('chat.noPresetsOrHistory')}</div>
        )}
        <div id={id} className="chat-history-groups" role="listbox" aria-labelledby={`${id}-label`}>
          {presets.messages.length > 0 && (
            <div role="group" aria-labelledby={`${id}-presets`}>
              <div id={`${id}-presets`} className="chat-history-group-title">{t('chat.configuredMessages')}</div>
              <div className="chat-history-rows">
                {presets.messages.map((item) => {
                  const name = item.name?.trim();
                  const preview = previewText(item.content);
                  const isCommand = item.content.trimStart().startsWith('/');
                  return (
                    <MessageOption
                      key={item.id}
                      kind={isCommand ? 'command' : 'preset'}
                      name={name || preview || t('chat.presetEmpty')}
                      detail={name && name !== preview ? preview : undefined}
                      content={item.content}
                      onSelect={() => selectPreset(item)}
                    >
                      {isCommand && <span className="chat-history-badge">{t('chat.commandText')}</span>}
                    </MessageOption>
                  );
                })}
              </div>
            </div>
          )}
          {historyItems.length > 0 && (
            <div role="group" aria-labelledby={`${id}-history`}>
              <div id={`${id}-history`} className="chat-history-group-title">{t('chat.recentSent')}</div>
              <div className="chat-history-rows">
                {historyItems.map((item) => {
                  const date = new Date(item.ts);
                  const imageCount = item.imageUrls?.length || 0;
                  const fileCount = item.fileAttachments?.length || 0;
                  return (
                    <MessageOption
                      key={item.id}
                      kind="history"
                      name={previewText(item.content) || t('chat.presetEmpty')}
                      detail={Number.isFinite(date.getTime()) ? dateFormat?.format(date) : undefined}
                      content={item.content}
                      onSelect={() => { onApplyHistory(item); setOpen(false); }}
                    >
                      {(imageCount > 0 || fileCount > 0) && <>
                        {imageCount > 0 && <span className="chat-history-badge">🖼️ {imageCount}</span>}
                        {fileCount > 0 && <span className="chat-history-badge">📎 {fileCount}</span>}
                      </>}
                    </MessageOption>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="chat-history-trigger"
      ref={rootRef}
      onKeyDown={(event) => {
        if (!open || event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="chat-btn history-btn"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        title={label}
        aria-label={label}
      >
        <ClockIcon className="chat-history-trigger-icon" />
        <span>{label}</span>
      </button>
      {open && (isMobile ? createPortal(
        <div className="mobile-dropdown-overlay" onClick={(event) => {
          if (event.target === event.currentTarget) setOpen(false);
        }}>
          <div className="mobile-dropdown-sheet chat-history-sheet">{content}</div>
        </div>, document.body
      ) : content)}
    </div>
  );
}
