import { EyeOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { ChatSessionCard } from '../hooks/useChatSessionCards';
import { AgentAvatar } from './AgentAvatar';
import { DurationBadge } from './DurationBadge';
import { PanelDialog } from './PanelDialog';
import './RecordList.css';
import './RunningChatSessions.css';

const pendingLabels = {
  quota_waiting: 'groupChat.runningSessions.quotaWaiting',
  quota_account_waiting: 'groupChat.runningSessions.quotaAccountWaiting',
  quota_dispatch_waiting: 'groupChat.runningSessions.quotaDispatchWaiting',
} as const;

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
  onConfirm: (card: ChatSessionCard) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const [confirmations, setConfirmations] = useState<{ card: ChatSessionCard; index: number; saved: boolean }[]>([]);
  const hideTimers = useRef<Set<number> | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const hasBrowsedPreview = useRef(false);
  const [{ canScrollBack, canScrollForward }, setScrollEdges] = useState({ canScrollBack: false, canScrollForward: false });
  const visibleCards = [...cards];
  for (const { card, index } of [...confirmations].sort((a, b) => a.index - b.index)) {
    if (!visibleCards.some(current => current.session.jobId === card.session.jobId)) visibleCards.splice(index, 0, card);
  }
  const cardCount = visibleCards.length;
  const hasOverflow = cardCount > 1 && (canScrollBack || canScrollForward);
  const title = visibleCards.some(card => card.ended) ? t('groupChat.runningSessions.activity') : stale
    ? t('groupChat.runningSessions.staleCount', { count: cardCount }) : t('groupChat.runningSessions.title');

  useEffect(() => {
    const timers = new Set<number>();
    hideTimers.current = timers;
    return () => {
      hideTimers.current = null;
      timers.forEach(timer => window.clearTimeout(timer));
    };
  }, []);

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
  }, [cardCount]);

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

  const hideCard = async (card: ChatSessionCard, index: number) => {
    stopAutoPreview();
    setConfirmations(previous => [...previous, { card, index, saved: false }]);
    const saved = await onConfirm(card);
    const timers = hideTimers.current;
    if (!timers) return;
    const clearConfirmation = () => setConfirmations(previous => previous.filter(item => item.card.id !== card.id));
    if (!saved) {
      clearConfirmation();
      return;
    }
    setConfirmations(previous => previous.map(item => item.card.id === card.id ? { ...item, saved } : item));
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      clearConfirmation();
    }, 380);
    timers.add(timer);
  };

  const sessionCard = (card: ChatSessionCard, index: number, preview: boolean) => {
    const { session, ended } = card;
    const confirmation = ended ? confirmations.find(item => item.card.id === card.id) : undefined;
    const hiding = confirmation?.saved === true;
    const agentName = session.agent.name || t('groupChat.runningSessions.agent');
    const sessionTitle = session.title.trim() || t('groupChat.runningSessions.untitled');
    const pending = session.status === 'pending';
    const pendingLabel = session.waitReason && pendingLabels[session.waitReason];
    const confirmLabel = t('groupChat.runningSessions.confirm', { title: sessionTitle });
    return (
      <div className="running-chat-card" key={card.id} data-hiding={hiding || undefined}>
        <button className="running-chat-session" type="button" disabled={!!confirmation}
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
                  : pending ? <span className="running-chat-session-pending">{t(pendingLabel || 'groupChat.runningSessions.pending')}</span>
                    : <DurationBadge startedAt={session.startedAt} />}
              </span>
            )}
          </span>
        </button>
        {ended && (
          <label className="group-chat-button running-chat-confirm" title={confirmLabel}>
            <input type="checkbox" aria-label={confirmLabel} checked={!!confirmation} disabled={!!confirmation}
              onChange={event => { if (event.target.checked) void hideCard(card, index); }} />
            {hiding && <EyeOff size={16} className="running-chat-hidden-icon" aria-hidden="true" />}
          </label>
        )}
      </div>
    );
  };

  return (
    <>
      {cardCount > 0 && (
        <section className="running-chat-sessions" aria-label={title} data-testid="running-chat-sessions"
          onFocus={stopAutoPreview} onPointerDown={stopAutoPreview}>
          <div className="running-chat-preview" ref={previewRef} onWheel={stopAutoPreview}>
            {visibleCards.map((card, index) => sessionCard(card, index, true))}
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
              {hasOverflow ? t('groupChat.runningSessions.viewAllCount', { count: cardCount }) : t('groupChat.runningSessions.viewAll')}
            </button>
          </div>
        </section>
      )}
      {showAll && createPortal(
        <PanelDialog title={title} onClose={() => setShowAll(false)}
          className="running-chat-dialog" testId="running-chat-sessions-list">
          {cardCount > 0 ? (
            <div className="running-chat-list-scroll">
              <ul className="record-list-surface running-chat-list" role="list">
                {visibleCards.map((card, index) => <li key={card.id}>{sessionCard(card, index, false)}</li>)}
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
