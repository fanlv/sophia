import { useCallback, useEffect, useMemo, useState } from 'react';
import { MessageRoleEnum, type Message } from '../types';
import type { MessageReplyTarget, SessionMessageTarget } from '../types/message';
import { mergeMessages } from '../utils/mergeMessages';
import type { LoadedHistoryPage } from './useJobChat';

type SessionPageLoader = (id: string, beforeCursor?: string) => Promise<LoadedHistoryPage>;

interface SessionView {
  id: string;
  history?: LoadedHistoryPage;
  error?: string;
}

// The session endpoint spans all visits to the same session. The Job's SSE
// stream supplies live changes and new turns, without a second subscription.
function sessionMessages(id: string, history: Message[], jobMessages: Message[]) {
  const live = jobMessages.filter(message => message.sessionId === id);
  const byId = new Map(live.map((message, index) => [message.id, index]));
  let tail = 0;
  const result = history.map(message => {
    const index = byId.get(message.id);
    if (index === undefined) return message;
    tail = Math.max(tail, index + 1);
    const current = live[index];
    return current.roundHeadPinned || message.content.length > current.content.length ? message : current;
  });
  const pinned = live.filter(message => message.roundHeadPinned && !history.some(row => row.id === message.id));
  return [...pinned, ...result, ...live.slice(tail).filter(message => !message.roundHeadPinned)].map(message =>
    message.role === MessageRoleEnum.USER && (message.providerHandoff || message.environmentHandoff)
      ? { ...message, providerHandoff: undefined, environmentHandoff: undefined }
      : message);
}

export function useSessionView(
  timeline: string[], messages: Message[], loadPage: SessionPageLoader,
  reportError: (detail: string) => void, messageTarget?: SessionMessageTarget,
) {
  const ids = useMemo(() => [...new Set(timeline)], [timeline]);
  const [view, setView] = useState<SessionView>();
  const [reply, setReply] = useState<MessageReplyTarget>();
  const id = view?.id;
  const select = useCallback((next?: string) => {
    setReply(undefined);
    setView(next ? { id: next } : undefined);
  }, []);

  // Search opens a message in the Job timeline, even within the same Job.
  useEffect(() => { select(); }, [messageTarget, select]);

  useEffect(() => {
    if (!view || view.history || view.error) return;
    let cancelled = false;
    void loadPage(view.id).then(history => {
      if (!cancelled) setView(current => current === view ? { id: view.id, history } : current);
    }, error => {
      if (!cancelled) setView(current => current === view
        ? { id: view.id, error: error instanceof Error ? error.message : String(error) } : current);
    });
    return () => { cancelled = true; };
  }, [loadPage, view]);

  const visible = useMemo(() => view?.history
    ? sessionMessages(view.id, view.history.messages, messages)
    : view ? [] : messages, [messages, view]);

  const loadEarlier = useCallback(async (minimumTurns: number, pageLimit = 8, signal?: AbortSignal) => {
    if (!view?.history) return 0;
    const known = new Set(visible.filter(row => !row.roundHeadPinned).map(row => row.id));
    let history = view.history;
    let turns = 0;
    let added = 0;
    for (let i = 0; i < pageLimit && history.page.hasMoreBefore && history.page.beforeCursor; i++) {
      const cursor = history.page.beforeCursor;
      let page: LoadedHistoryPage;
      try {
        page = await loadPage(view.id, cursor);
      } catch (error) {
        if (signal?.aborted) return 0;
        reportError(error instanceof Error ? error.message : String(error));
        if (!added) throw error;
        break;
      }
      if (signal?.aborted) return 0;
      for (const message of page.messages) {
        if (known.has(message.id)) continue;
        known.add(message.id);
        added++;
        if (message.role === MessageRoleEnum.USER) turns++;
      }
      history = {
        ...page, messages: mergeMessages(history.messages, page.messages),
        page: page.page.beforeCursor === cursor ? { hasMoreBefore: false } : page.page,
      };
      if (turns >= minimumTurns) break;
    }
    setView(current => current === view ? { id: view.id, history } : current);
    return added;
  }, [loadPage, reportError, view, visible]);

  return {
    ids, id, select, messages: visible, loadEarlier, error: view?.error,
    reply, setReply, resumeSessionId: reply?.sessionId ?? id,
    pending: !!view && !view.history,
    loading: !!view && !view.history && !view.error,
    hasMore: !!view?.history?.page.hasMoreBefore && !!view.history.page.beforeCursor,
  };
}
