import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { FileAttachment } from '../types';
import { projectComposerMentions } from '../utils/fileMentions';
import { formatMessageTime } from '../utils/time';
import './UserMessageNavigator.css';

export interface UserMessageLink {
  id: string;
  content: string;
  createdAt?: number;
  imageUrls?: string[];
  fileAttachments?: FileAttachment[];
}

interface UserMessageNavigatorProps {
  entries: UserMessageLink[];
  timeline: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  onJump: (id: string) => void;
  onLoadEarlier?: () => void;
  loadingEarlier: boolean;
}

const AUTO_COLLAPSE_DELAY = 5_000;

export function UserMessageNavigator({
  entries, timeline, content, onJump, onLoadEarlier, loadingEarlier,
}: UserMessageNavigatorProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<'closed' | 'open' | 'closing'>('closed');
  const [currentID, setCurrentID] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const idleTimer = useRef<number>(undefined);
  const listID = useId();
  const available = entries.length > 0 || onLoadEarlier !== undefined;
  const open = state === 'open';
  const currentIndex = entries.findIndex((entry) => entry.id === currentID);
  const activeIndex = currentIndex >= 0 ? currentIndex : entries.length - 1;

  const close = useCallback((restoreFocus = false) => {
    setState((current) => current === 'open' ? 'closing' : current);
    if (restoreFocus && root.current?.contains(document.activeElement)) {
      trigger.current?.focus({ preventScroll: true });
    }
  }, []);

  const restartIdleTimer = useCallback(() => {
    window.clearTimeout(idleTimer.current);
    if (open && !loadingEarlier && !root.current?.querySelector(':focus-visible')) {
      idleTimer.current = window.setTimeout(() => close(true), AUTO_COLLAPSE_DELAY);
    }
  }, [close, loadingEarlier, open]);

  useLayoutEffect(() => {
    const node = timeline.current;
    if (!node) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const anchors = node.querySelectorAll<HTMLElement>('[data-user-message-id]');
      if (!anchors.length || !node.clientHeight) return;
      const viewport = node.getBoundingClientRect();
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused.dataset.userMessageId && node.contains(focused)) {
        const bounds = focused.getBoundingClientRect();
        if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) {
          setCurrentID(focused.dataset.userMessageId);
          return;
        }
      }
      const atBottom = node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
      let current = anchors[atBottom ? anchors.length - 1 : 0];
      if (!atBottom) {
        for (const anchor of anchors) {
          if (anchor.getBoundingClientRect().top > viewport.top + 28) break;
          current = anchor;
        }
      }
      setCurrentID(current.dataset.userMessageId);
    };
    const scheduleMeasure = () => { if (!frame) frame = window.requestAnimationFrame(measure); };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(scheduleMeasure);
    observer?.observe(node);
    if (content.current) observer?.observe(content.current);
    node.addEventListener('scroll', scheduleMeasure, { passive: true });
    node.addEventListener('focusin', scheduleMeasure);
    scheduleMeasure();
    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      node.removeEventListener('scroll', scheduleMeasure);
      node.removeEventListener('focusin', scheduleMeasure);
    };
  }, [content, entries.length, timeline]);

  useLayoutEffect(() => {
    if (!open) return;
    const node = list.current;
    const selected = node?.querySelector<HTMLElement>('[aria-current="true"]');
    if (node && selected) {
      node.scrollTop = selected.offsetTop - (node.clientHeight - selected.offsetHeight) / 2;
    }
  }, [open]);

  useEffect(() => {
    if (!open || !available) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (root.current?.contains(document.activeElement)) event.preventDefault();
      close(true);
    };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [available, close, open]);

  useEffect(() => {
    restartIdleTimer();
    return () => window.clearTimeout(idleTimer.current);
  }, [restartIdleTimer]);

  if (!available) return null;

  const label = t('chat.userMessageNavigator.label');
  return (
    <div className="user-message-navigation" data-open={open} ref={root}
      onPointerMove={restartIdleTimer}
      onFocus={restartIdleTimer}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <div className="user-message-navigation-drawer" onTransitionEnd={(event) => {
        if (state === 'closing' && event.target === event.currentTarget && event.propertyName === 'transform') {
          setState('closed');
        }
      }}>
        <button type="button" className="user-message-navigation-trigger" ref={trigger}
          aria-label={open ? t('common.close') : label} aria-expanded={open} aria-controls={open ? listID : undefined}
          onClick={() => setState(open ? 'closing' : 'open')}>
          <span aria-hidden="true" />
        </button>
        {state !== 'closed' && (
          <div className="user-message-navigation-panel" id={listID} role="region" aria-label={label} inert={!open}>
            {onLoadEarlier && (
              <button type="button" className="user-message-navigation-earlier" disabled={loadingEarlier}
                onClick={() => {
                  if (list.current) list.current.scrollTop = 0;
                  restartIdleTimer();
                  onLoadEarlier();
                }}>
                {t(loadingEarlier ? 'chat.loadingEarlierMessages' : 'chat.loadEarlierMessages')}
              </button>
            )}
            <div className="user-message-navigation-entries" ref={list} onScroll={restartIdleTimer}>
              {entries.map((entry, index) => {
                const hasImages = !!entry.imageUrls?.length;
                const file = entry.fileAttachments?.[0];
                const attachmentOnly = (entry.content === '[image]' && hasImages) || (entry.content === '[file]' && file);
                const preview = attachmentOnly ? '' : projectComposerMentions(entry.content, true).text.replace(/\s+/g, ' ').trim();
                const attachmentLabel = hasImages ? 'chat.userMessageNavigator.image' : 'chat.fileAttachment';
                const title = preview || file?.name || t(hasImages || file ? attachmentLabel : 'chat.userMessageNavigator.message');
                const time = formatMessageTime(entry.createdAt);
                return (
                  <button type="button" className="user-message-navigation-entry" key={entry.id}
                    aria-current={index === activeIndex ? true : undefined} title={title}
                    onClick={() => {
                      close(true);
                      onJump(entry.id);
                    }}>
                    <span>{title}</span>
                    {time && <time>{time}</time>}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
