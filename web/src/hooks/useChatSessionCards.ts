import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobAgentIdentity } from '../types';

export interface RunningChatSession {
  jobId: string;
  agentId: string;
  mode?: 'interactive' | 'graph';
  status?: 'running' | 'pending';
  waitReason?: 'quota_waiting' | 'quota_account_waiting' | 'quota_dispatch_waiting';
  sessionId: string;
  scheduleId?: string;
  title: string;
  agent: JobAgentIdentity;
  startedAt: number;
}

export interface ChatSessionCard {
  id: string;
  session: RunningChatSession;
  ended: boolean;
}

interface SessionCardsSnapshot {
  cards: ChatSessionCard[];
  serverTime?: number;
}

function latestCardPerJob(cards: ChatSessionCard[]): ChatSessionCard[] {
  const byJob = new Map<string, ChatSessionCard>();
  for (const card of cards) {
    const jobId = card.session.jobId;
    const previous = byJob.get(jobId);
    if (previous && (previous.ended === card.ended
      ? previous.session.startedAt >= card.session.startedAt : !previous.ended)) continue;
    byJob.set(jobId, card);
  }
  return [...byJob.values()];
}

function readSessionCards(key: string | undefined): SessionCardsSnapshot | undefined {
  if (!key) return;
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as SessionCardsSnapshot | null;
    if (Array.isArray(value?.cards)) {
      return { ...value, cards: latestCardPerJob(value.cards.filter(card => !card.ended || !card.session.scheduleId)) };
    }
  } catch { /* storage unavailable */ }
}

export function useChatSessionCards(userId: string | undefined) {
  const storageKey = userId ? `sophia:home-session-cards:${userId}` : undefined;
  const [snapshot, setSnapshot] = useState<SessionCardsSnapshot>(() => readSessionCards(storageKey) ?? { cards: [] });
  const current = useRef(snapshot);
  const storageWritable = useRef(true);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== storageKey || !storageWritable.current) return;
      const stored = readSessionCards(storageKey);
      if (stored) {
        current.current = stored;
        setSnapshot(stored);
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [storageKey]);

  const update = useCallback((change: (previous: SessionCardsSnapshot) => SessionCardsSnapshot) => {
    const previous = (storageWritable.current ? readSessionCards(storageKey) : undefined) ?? current.current;
    const next = change(previous);
    current.current = next;
    setSnapshot(next);
    if (storageKey && next !== previous) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
        storageWritable.current = true;
      } catch {
        storageWritable.current = false;
      }
    }
  }, [storageKey]);

  const syncSessionCards = useCallback((sessions: RunningChatSession[], deletedJobs: string[], serverTime?: number) => {
    update(previous => {
      // A slower poll in another tab can return a snapshot from before a card was confirmed.
      if (serverTime !== undefined && previous.serverTime !== undefined && serverTime < previous.serverTime) return previous;
      const deleted = new Set(deletedJobs);
      const cards = latestCardPerJob(sessions.filter(session => !deleted.has(session.jobId)).map(session => ({
        id: `${session.jobId}:${session.status === 'pending' ? 'pending' : session.startedAt}`,
        session,
        ended: false,
      })));
      const activeJobs = new Set(cards.map(card => card.session.jobId));
      // Keep ended cards in their previous slots, and preserve the server's order for active cards.
      previous.cards.forEach((card, index) => {
        const { jobId, status, scheduleId } = card.session;
        if (status !== 'pending' && !scheduleId && !activeJobs.has(jobId) && !deleted.has(jobId)) {
          cards.splice(index, 0, card.ended ? card : { ...card, ended: true });
        }
      });
      return JSON.stringify(cards) === JSON.stringify(previous.cards) ? previous : { cards, serverTime };
    });
  }, [update]);

  const removeSessionCards = useCallback((matches: (card: ChatSessionCard) => boolean) => {
    update(previous => {
      const cards = previous.cards.filter(card => !matches(card));
      return cards.length === previous.cards.length ? previous : { ...previous, cards };
    });
  }, [update]);

  return { sessionCards: snapshot.cards, syncSessionCards, removeSessionCards };
}
