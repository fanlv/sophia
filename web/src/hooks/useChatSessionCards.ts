import { useCallback, useEffect, useState } from 'react';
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
  completionVersion?: number;
}

export interface ChatSessionCard {
  id: string;
  session: RunningChatSession;
  ended: boolean;
}

function latestCardPerJob(cards: ChatSessionCard[]): ChatSessionCard[] {
  const byJob = new Map<string, ChatSessionCard>();
  for (const card of cards) {
    const jobId = card.session.jobId;
    const previous = byJob.get(jobId);
    if (previous && (previous.ended === card.ended
      ? (previous.session.completionVersion ?? previous.session.startedAt) >=
        (card.session.completionVersion ?? card.session.startedAt)
      : !previous.ended)) continue;
    byJob.set(jobId, card);
  }
  return [...byJob.values()];
}

function readSessionCards(key: string | undefined): ChatSessionCard[] {
  if (!key) return [];
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as { cards: ChatSessionCard[] } | null;
    if (Array.isArray(value?.cards)) {
      return latestCardPerJob(value.cards.filter(card => !card.ended || card.session.completionVersion));
    }
  } catch { /* storage unavailable */ }
  return [];
}

export function useChatSessionCards(userId: string | undefined) {
  const storageKey = userId ? `sophia:home-session-cards:${userId}` : undefined;
  const [sessionCards, setSessionCards] = useState(() => readSessionCards(storageKey));

  useEffect(() => {
    if (!storageKey) return;
    try { localStorage.setItem(storageKey, JSON.stringify({ cards: sessionCards })); } catch { /* storage unavailable */ }
  }, [sessionCards, storageKey]);

  const syncSessionCards = useCallback((running: RunningChatSession[], ended: RunningChatSession[]) => {
    const cards = [...running, ...ended].map(session => ({
      id: session.completionVersion
        ? `${session.jobId}:ended:${session.completionVersion}`
        : `${session.jobId}:${session.status === 'pending' ? 'pending' : session.startedAt}`,
      session,
      ended: !!session.completionVersion,
    }));
    setSessionCards(previous => JSON.stringify(cards) === JSON.stringify(previous) ? previous : cards);
  }, []);

  const removeSessionCards = useCallback((matches: (card: ChatSessionCard) => boolean) => {
    setSessionCards(previous => {
      const cards = previous.filter(card => !matches(card));
      return cards.length === previous.length ? previous : cards;
    });
  }, []);

  return { sessionCards, syncSessionCards, removeSessionCards };
}
