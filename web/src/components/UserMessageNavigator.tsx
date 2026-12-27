import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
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

const MAX_MARKS = 5;
const DRAG_THRESHOLD = 8;

export function UserMessageNavigator({
  entries, timeline, content, onJump, onLoadEarlier, loadingEarlier,
}: UserMessageNavigatorProps) {
  const { t } = useTranslation();
  const [openMode, setOpenMode] = useState<'hover' | 'pinned'>();
  const [currentID, setCurrentID] = useState<string>();
  const [triggerPosition, setTriggerPosition] = useState(0.5);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const triggerDrag = useRef<{ pointerID: number; startX: number; startY: number; position: number; moved: boolean }>(null);
  const previousFirstRow = useRef<HTMLElement | null>(null);
  const lastScrollTop = useRef(0);
  const requestedAtTop = useRef(false);
  const touchStartY = useRef<number | undefined>(undefined);
  const listID = useId();
  const open = openMode !== undefined;
  const currentIndex = entries.findIndex((entry) => entry.id === currentID);
  const activeIndex = currentIndex >= 0 ? currentIndex : entries.length - 1;
  const markCount = Math.max(1, Math.min(MAX_MARKS, entries.length));
  const firstMark = Math.max(0, Math.min(activeIndex - Math.floor(markCount / 2), entries.length - markCount));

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
    lastScrollTop.current = node?.scrollTop ?? 0;
    requestedAtTop.current = false;
  }, [open]);

  useLayoutEffect(() => {
    const node = list.current;
    const first = node?.firstElementChild;
    const previous = previousFirstRow.current;
    if (node && first !== previous) {
      // Keep the reader in place when a page inserts rows above the list.
      if (previous?.parentElement === node) node.scrollTop += previous.offsetTop;
      lastScrollTop.current = node.scrollTop;
      requestedAtTop.current = false;
    }
    previousFirstRow.current = first instanceof HTMLElement ? first : null;
  }, [entries, open]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpenMode(undefined);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setOpenMode(undefined);
      if (root.current?.contains(document.activeElement)) {
        event.preventDefault();
        trigger.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  if (!entries.length && !onLoadEarlier) return null;

  const loadAtTop = () => {
    const node = list.current;
    if (!node || node.scrollTop > 1 || requestedAtTop.current || loadingEarlier || !onLoadEarlier) return;
    requestedAtTop.current = true;
    onLoadEarlier();
  };

  const moveTrigger = (button: HTMLButtonElement, position: number, distance: number) => {
    const travel = (root.current?.clientHeight ?? 0) - button.offsetHeight;
    if (travel > 0) setTriggerPosition(Math.min(1, Math.max(0, position + distance / travel)));
  };

  const startTriggerDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    triggerDrag.current = {
      pointerID: event.pointerId, startX: event.clientX, startY: event.clientY,
      position: triggerPosition, moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const updateTriggerDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = triggerDrag.current;
    if (drag?.pointerID !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const distance = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, distance) < DRAG_THRESHOLD) return;
      drag.moved = true;
      setOpenMode((mode) => mode === 'hover' ? undefined : mode);
    }
    moveTrigger(event.currentTarget, drag.position, distance);
  };

  const label = t('chat.userMessageNavigator.label');
  return (
    <div className="user-message-navigation" data-open={open} ref={root}
      style={{ '--user-message-navigation-position': `${triggerPosition * 100}%` } as CSSProperties}
      onPointerLeave={() => {
        if (!list.current?.contains(document.activeElement)) {
          setOpenMode((mode) => mode === 'hover' ? undefined : mode);
        }
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpenMode(undefined);
      }}
    >
      <button type="button" className="user-message-navigation-trigger" ref={trigger}
        aria-label={label} aria-expanded={open} aria-controls={open ? listID : undefined}
        onPointerDown={startTriggerDrag}
        onPointerMove={updateTriggerDrag}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') setOpenMode((mode) => mode ?? 'hover');
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          const height = event.currentTarget.offsetHeight;
          moveTrigger(event.currentTarget, triggerPosition, event.key === 'ArrowUp' ? -height : height);
        }}
        onClick={(event) => {
          if (event.detail > 0 && triggerDrag.current?.moved) return;
          setOpenMode((mode) => mode === 'pinned' ? undefined : 'pinned');
        }}>
        {Array.from({ length: markCount }, (_, index) => (
          <span key={index} aria-hidden="true" data-current={firstMark + index === activeIndex} />
        ))}
      </button>
      {open && (
        <div className="user-message-navigation-panel" id={listID} role="region" aria-label={label}
          onWheel={(event) => {
            if (event.deltaY < 0) loadAtTop();
          }}
          onTouchStart={(event) => {
            touchStartY.current = event.touches.length === 1 ? event.touches[0].clientY : undefined;
            if (!loadingEarlier) requestedAtTop.current = false;
          }}
          onTouchEnd={(event) => {
            const startY = touchStartY.current;
            const touch = event.changedTouches[0];
            touchStartY.current = undefined;
            if (startY !== undefined && touch && touch.clientY - startY > 16) loadAtTop();
          }}>
          {onLoadEarlier && (
            <button type="button" className="user-message-navigation-earlier" disabled={loadingEarlier}
              onClick={() => {
                requestedAtTop.current = true;
                onLoadEarlier();
              }}>
              {t(loadingEarlier ? 'chat.loadingEarlierMessages' : 'chat.loadEarlierMessages')}
            </button>
          )}
          <div className="user-message-navigation-entries" ref={list} aria-busy={loadingEarlier}
            onScroll={({ currentTarget: node }) => {
              const movedUp = node.scrollTop < lastScrollTop.current;
              lastScrollTop.current = node.scrollTop;
              if (node.scrollTop > 1) requestedAtTop.current = false;
              else if (movedUp) loadAtTop();
            }}>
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
                    setOpenMode(undefined);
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
  );
}
