import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { ChatSessionCard } from '../hooks/useChatSessionCards';
import { AgentAvatar } from './AgentAvatar';
import { DurationBadge } from './DurationBadge';
import { PanelDialog } from './PanelDialog';
import './RecordList.css';
import './RunningChatSessions.css';

function scrollPreview(preview: HTMLDivElement | null, direction: -1 | 1) {
  const firstCard = preview?.firstElementChild;
  const nextCard = firstCard?.nextElementSibling;
  if (preview && firstCard && nextCard) {
    const step = nextCard.getBoundingClientRect().left - firstCard.getBoundingClientRect().left;
    preview.scrollBy({ left: direction * step });
  }
}

export function RunningChatSessions({ cards, stale, onSelect, onConfirm }: {
  cards: ChatSessionCard[];
  stale: boolean;
  onSelect: (card: ChatSessionCard) => void;
  onConfirm: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);
  const hasBrowsedPreview = useRef(false);
  const [{ canScrollBack, canScrollForward }, setScrollEdges] = useState({ canScrollBack: false, canScrollForward: false });
  const hasOverflow = cards.length > 1 && (canScrollBack || canScrollForward);
  const title = cards.some(card => card.ended) ? t('groupChat.runningSessions.activity') : stale
    ? t('groupChat.runningSessions.staleCount', { count: cards.length }) : t('groupChat.runningSessions.title');

  useEffect(() => {
    const preview = previewRef.current;
    if (!preview) return;

    const updateScrollEdges = () => {
      const offset = Math.abs(preview.scrollLeft);
      const canScrollBack = offset > 1;
      const canScrollForward = offset + preview.clientWidth < preview.scrollWidth - 1;
      setScrollEdges(previous => previous.canScrollBack === canScrollBack && previous.canScrollForward === canScrollForward
        ? previous : { canScrollBack, canScrollForward });
    };
    const observer = new ResizeObserver(updateScrollEdges);
    observer.observe(preview);
    preview.addEventListener('scroll', updateScrollEdges, { passive: true });
    return () => {
      observer.disconnect();
      preview.removeEventListener('scroll', updateScrollEdges);
    };
  }, [cards.length]);

  useEffect(() => {
    const preview = previewRef.current;
    if (!preview || !hasOverflow || showAll || stale || hasBrowsedPreview.current) return;

    const timer = window.setTimeout(() => {
      if (document.hidden || hasBrowsedPreview.current || preview.parentElement?.matches(':hover, :focus-within') ||
          window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      hasBrowsedPreview.current = true;
      scrollPreview(preview, 1);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [hasOverflow, showAll, stale]);

  const stopAutoPreview = () => { hasBrowsedPreview.current = true; };

  const sessionCard = (card: ChatSessionCard, preview: boolean) => {
    const { session, ended } = card;
    const agentName = session.agent.name || t('groupChat.runningSessions.agent');
    const sessionTitle = session.title.trim() || t('groupChat.runningSessions.untitled');
    const pending = session.status === 'pending';
    const confirmLabel = t('groupChat.runningSessions.confirm', { title: sessionTitle });
    return (
      <div className="running-chat-card" key={card.id}>
        <button className="running-chat-session" type="button"
          data-session-id={session.sessionId} title={preview ? `${agentName} · ${sessionTitle}` : sessionTitle}
          onClick={() => {
            setShowAll(false);
            onSelect(card);
          }}>
          <AgentAvatar name={agentName} avatarUrl={session.agent.avatarUrl} color={session.agent.color} size={24} />
          <span className="running-chat-session-details">
            <span className="running-chat-session-title">{sessionTitle}</span>
            {(preview || pending || ended) && (
              <span className="running-chat-session-meta">
                {preview && <span className="running-chat-session-agent">{agentName}</span>}
                {ended ? <span className="running-chat-session-ended">{t('groupChat.runningSessions.ended')}</span>
                  : pending ? <span className="running-chat-session-pending">{t('groupChat.runningSessions.pending')}</span>
                    : <DurationBadge startedAt={session.startedAt} />}
              </span>
            )}
          </span>
        </button>
        {ended && (
          <button type="button" className="group-chat-button running-chat-confirm" aria-label={confirmLabel} title={confirmLabel}
            onClick={() => onConfirm(card.id)}>
            <Check size={16} aria-hidden="true" />
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      {cards.length > 0 && (
        <section className="running-chat-sessions" aria-label={title} data-testid="running-chat-sessions"
          onFocus={stopAutoPreview} onPointerDown={stopAutoPreview}>
          <div className="running-chat-preview" ref={previewRef} onWheel={stopAutoPreview}>
            {cards.map(card => sessionCard(card, true))}
          </div>
          <div className="running-chat-actions">
            {hasOverflow && ([-1, 1] as const).map(direction => {
              const enabled = direction === -1 ? canScrollBack : canScrollForward;
              const label = t(direction === -1 ? 'groupChat.runningSessions.previous' : 'groupChat.runningSessions.next');
              return (
                <button type="button" className="group-chat-button running-chat-scroll" key={direction}
                  data-direction={direction} aria-label={label} title={label} aria-disabled={!enabled}
                  onClick={() => {
                    stopAutoPreview();
                    if (enabled) scrollPreview(previewRef.current, direction);
                  }}>
                  <span className="dropdown-chevron" aria-hidden="true" />
                </button>
              );
            })}
            <button type="button" className="group-chat-button running-chat-all" aria-haspopup="dialog"
              onClick={() => setShowAll(true)}>
              {hasOverflow ? t('groupChat.runningSessions.viewAllCount', { count: cards.length }) : t('groupChat.runningSessions.viewAll')}
            </button>
          </div>
        </section>
      )}
      {showAll && createPortal(
        <PanelDialog title={title} onClose={() => setShowAll(false)}
          className="running-chat-dialog" testId="running-chat-sessions-list">
          {cards.length > 0 ? (
            <div className="running-chat-list-scroll">
              <ul className="record-list-surface running-chat-list" role="list">
                {cards.map(card => <li key={card.id}>{sessionCard(card, false)}</li>)}
              </ul>
            </div>
          ) : (
            <p className="running-chat-empty" role="status">{t('groupChat.runningSessions.empty')}</p>
          )}
        </PanelDialog>, document.body,
      )}
    </>
  );
}
