import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobAgentIdentity } from '../types';

export interface RunningChatSession {
  jobId: string;
  agentId: string;
  mode?: 'interactive' | 'graph';
  status?: 'running' | 'pending';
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

function readSessionCards(key: string | undefined): SessionCardsSnapshot | undefined {
  if (!key) return;
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as SessionCardsSnapshot | null;
    if (Array.isArray(value?.cards)) return value;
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
      const cards = sessions.filter(session => !deleted.has(session.jobId)).map(session => ({
        id: `${session.jobId}:${session.status === 'pending' ? 'pending' : session.startedAt}`,
        session,
        ended: false,
      }));
      const active = new Set(cards.map(card => card.id));
      // Keep ended cards in their previous slots, and preserve the server's order for active cards.
      previous.cards.forEach((card, index) => {
        if (card.session.status !== 'pending' && !active.has(card.id) && !deleted.has(card.session.jobId)) {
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
