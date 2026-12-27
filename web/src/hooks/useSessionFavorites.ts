import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { requestJSON } from '../api/requestJSON';

interface SessionFavoriteRef {
  jobId: string;
  sessionId: string;
}

interface SessionFavorite extends SessionFavoriteRef {
  title: string;
  agentId: string;
  agentName: string;
  mode: string;
}

interface Snapshot {
  userId: string;
  items?: SessionFavorite[];
  error?: string;
}

export function sessionFavoriteKey({ jobId, sessionId }: SessionFavoriteRef) {
  return `${jobId}/${sessionId}`;
}

export type SessionFavorites = ReturnType<typeof useSessionFavorites>;

export function useSessionFavorites(userId?: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [refreshingFor, setRefreshingFor] = useState<string>();
  const [updatingFor, setUpdatingFor] = useState<string>();
  const reading = useRef<AbortController | null>(null);
  const writing = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (!userId || writing.current) return;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setRefreshingFor(userId);
    try {
      const { favorites } = await requestJSON<{ favorites: SessionFavorite[] }>('/api/v1/sessions/favorites', {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setSnapshot({ userId, items: favorites });
    } catch (err) {
      if (!controller.signal.aborted) {
        setSnapshot(current => ({ userId, items: current?.userId === userId ? current.items : undefined, error: String(err) }));
      }
    } finally {
      if (reading.current === controller) {
        reading.current = null;
        setRefreshingFor(undefined);
      }
    }
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const onFocus = () => { void refresh(); };
    onFocus();
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      reading.current?.abort();
      reading.current = null;
      writing.current?.abort();
      writing.current = null;
    };
  }, [refresh, userId]);

  const setFavorite = useCallback(async ({ jobId, sessionId }: SessionFavoriteRef, favorite: boolean) => {
    if (!userId || writing.current) return;
    reading.current?.abort();
    const controller = new AbortController();
    writing.current = controller;
    setUpdatingFor(userId);
    try {
      const path = `/api/v1/job/${encodeURIComponent(jobId)}/sessions/${encodeURIComponent(sessionId)}/favorite`;
      const { favorites } = await requestJSON<{ favorites: SessionFavorite[] }>(path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ favorite }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setSnapshot({ userId, items: favorites });
    } catch (err) {
      if (!controller.signal.aborted) throw err;
    } finally {
      if (writing.current === controller) writing.current = null;
      if (!writing.current) setUpdatingFor(undefined);
    }
  }, [userId]);

  const current = snapshot?.userId === userId ? snapshot : undefined;
  const items = current?.items;
  const keys = useMemo(() => new Set(items?.map(sessionFavoriteKey)), [items]);
  return {
    items,
    keys,
    error: current?.error,
    refreshing: !!userId && refreshingFor === userId,
    updating: !!userId && updatingFor === userId,
    refresh,
    setFavorite,
  };
}
