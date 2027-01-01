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

type SessionConfirmation = { card: ChatSessionCard; index: number; saved?: boolean };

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
  onConfirm: (cards: ChatSessionCard[], signal: AbortSignal) => Promise<{ saved: Set<string>; error: string }>;
}) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const [confirmations, setConfirmations] = useState<SessionConfirmation[]>([]);
  const [confirmationError, setConfirmationError] = useState('');
  const confirmationScope = useRef<{ controller: AbortController; timers: Set<number> } | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const hasBrowsedPreview = useRef(false);
  const [{ canScrollBack, canScrollForward }, setScrollEdges] = useState({ canScrollBack: false, canScrollForward: false });
  const confirmationById = new Map(confirmations.map(item => [item.card.id, item]));
  const visibleCards = [...cards];
  const visibleJobIds = new Set(cards.map(card => card.session.jobId));
  for (const { card, index } of [...confirmations].sort((a, b) => a.index - b.index)) {
    if (visibleJobIds.has(card.session.jobId)) continue;
    visibleCards.splice(index, 0, card);
    visibleJobIds.add(card.session.jobId);
  }
  const groups = {
    running: [] as SessionConfirmation[],
    pending: [] as SessionConfirmation[],
    ended: [] as SessionConfirmation[],
  };
  visibleCards.forEach((card, index) => {
    const status = card.ended ? 'ended' : card.session.status === 'pending' ? 'pending' : 'running';
    groups[status].push({ card, index });
  });
  const hasEndedCards = groups.ended.length > 0;
  const confirmableCards = groups.ended.filter(({ card }) =>
    card.session.completionVersion && !confirmationById.has(card.id));
  const cardCount = visibleCards.length;
  const hasOverflow = cardCount > 1 && (canScrollBack || canScrollForward);
  const title = hasEndedCards ? t('groupChat.runningSessions.activity') : t('groupChat.runningSessions.title');
  const summary = stale ? t('groupChat.runningSessions.staleCount', { count: groups.running.length })
    : groups.running.length ? t('groupChat.runningSessions.runningCount', { count: groups.running.length })
      : groups.pending.length ? t('groupChat.runningSessions.pendingCount', { count: groups.pending.length })
        : t('groupChat.runningSessions.endedCount', { count: groups.ended.length });

  useEffect(() => {
    const controller = new AbortController();
    const timers = new Set<number>();
    confirmationScope.current = { controller, timers };
    return () => {
      confirmationScope.current = null;
      controller.abort();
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

  const hideCards = async (items: SessionConfirmation[]) => {
    const scope = confirmationScope.current;
    if (!scope || items.length === 0) return;
    stopAutoPreview();
    setConfirmationError('');
    setConfirmations(previous => [...previous, ...items]);
    const { signal } = scope.controller;
    const { saved, error } = await onConfirm(items.map(item => item.card), signal);
    if (signal.aborted) return;
    const submitted = new Set(items.map(item => item.card.id));
    setConfirmations(previous => previous.flatMap(item => {
      if (!submitted.has(item.card.id)) return [item];
      return saved.has(item.card.id) ? [{ ...item, saved: true }] : [];
    }));
    if (error) setConfirmationError(error);
    if (saved.size === 0) return;
    const timer = window.setTimeout(() => {
      scope.timers.delete(timer);
      setConfirmations(previous => previous.filter(item => !saved.has(item.card.id)));
    }, 380);
    scope.timers.add(timer);
  };

  const sessionCard = (card: ChatSessionCard, index: number, preview: boolean) => {
    const { session, ended } = card;
    const confirmation = confirmationById.get(card.id);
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
            <span className="running-chat-session-meta">
              <span className="running-chat-session-agent">{agentName}</span>
              {ended ? <span className="running-chat-session-ended">{t('groupChat.runningSessions.ended')}</span>
                : pending ? <span className="running-chat-session-pending">{t(pendingLabel || 'groupChat.runningSessions.pending')}</span>
                  : <><span>{t('groupChat.runningSessions.running')}</span><DurationBadge startedAt={session.startedAt} /></>}
            </span>
          </span>
        </button>
        {ended && (
          <label className="group-chat-button running-chat-confirm" title={confirmLabel}>
            <input type="checkbox" aria-label={confirmLabel} checked={!!confirmation} disabled={!!confirmation || !session.completionVersion}
              onChange={event => { if (event.target.checked) void hideCards([{ card, index }]); }} />
            <span className="running-chat-confirm-label">{t('groupChat.runningSessions.markRead')}</span>
            {hiding && <EyeOff size={16} className="running-chat-hidden-icon" aria-hidden="true" />}
          </label>
        )}
      </div>
    );
  };

  const errorAlert = confirmationError && (
    <div className="group-chat-error running-chat-confirmation-error" role="alert">
      <pre className="group-chat-error-detail">{confirmationError}</pre>
      <button className="chat-btn upload-btn" type="button" aria-label={t('common.close')} onClick={() => setConfirmationError('')}>×</button>
    </div>
  );

  return (
    <>
      {cardCount > 0 && (
        <section className="running-chat-sessions" aria-label={title} data-testid="running-chat-sessions" data-multiple={cardCount > 1 || stale || undefined}
          onFocus={stopAutoPreview} onPointerDown={stopAutoPreview}>
          {(cardCount > 1 || stale) && <strong className="running-chat-summary">{summary}</strong>}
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
              {cardCount > 1 ? t('groupChat.runningSessions.viewAllCount', { count: cardCount }) : t('groupChat.runningSessions.viewAll')}
            </button>
          </div>
        </section>
      )}
      {!showAll && errorAlert}
      {showAll && createPortal(
        <PanelDialog title={title} onClose={() => setShowAll(false)}
          className="running-chat-dialog" testId="running-chat-sessions-list"
          headerActions={hasEndedCards && (
            <button type="button" className="group-chat-button running-chat-confirm-all" disabled={confirmableCards.length === 0}
              onClick={() => void hideCards(confirmableCards)}>
              {t('groupChat.runningSessions.confirmAll')}
            </button>
          )}>
          {errorAlert}
          {cardCount > 0 ? (
            <div className="running-chat-list-scroll">
              {(['running', 'pending', 'ended'] as const).map(status => groups[status].length > 0 && (
                <section key={status}>
                  <h3>{t(`groupChat.runningSessions.${status}`)} · {groups[status].length}</h3>
                  <ul className="record-list-surface running-chat-list" role="list">
                    {groups[status].map(({ card, index }) => <li key={card.id}>{sessionCard(card, index, false)}</li>)}
                  </ul>
                </section>
              ))}
              {hasEndedCards && <p className="running-chat-note">{t('groupChat.runningSessions.markReadHint')}</p>}
            </div>
          ) : (
            <p className="running-chat-empty" role="status">{t('groupChat.runningSessions.empty')}</p>
          )}
        </PanelDialog>, document.body,
      )}
    </>
  );
}
