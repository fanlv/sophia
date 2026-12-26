import { useEffect, useState } from 'react';
import type { SystemStats } from '../types/systemStats';

export function useSystemStats(environmentId: string | null) {
  const endpoint = environmentId === null ? null : environmentId === 'local'
    ? '/api/v1/stats/system'
    : `/api/v1/execution-environments/${encodeURIComponent(environmentId)}/metrics`;
  const [result, setResult] = useState<{ endpoint: string; data: SystemStats | null; error: string }>();
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!endpoint) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (document.hidden || pending || controller.signal.aborted) return;
      pending = true;
      setLoading(true);
      try {
        const response = await fetch(endpoint, { signal: controller.signal, cache: 'no-store' });
        const body = await response.text();
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText}\n\n${body}`);
        }
        let sample: SystemStats;
        try {
          sample = JSON.parse(body) as SystemStats;
        } catch (cause) {
          throw new Error(`HTTP ${response.status} ${response.statusText}\n\n${body}\n\n${String(cause)}`);
        }
        if (!controller.signal.aborted) {
          setResult({ endpoint, data: sample, error: '' });
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          const detail = cause instanceof Error ? cause.message : String(cause);
          setResult(previous => ({
            endpoint,
            data: previous?.endpoint === endpoint ? previous.data : null,
            error: `GET ${new URL(endpoint, window.location.href).href}\n${detail}`,
          }));
        }
      } finally {
        pending = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    const onVisible = () => { if (!document.hidden) void refresh(); };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 5_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [endpoint, revision]);

  const current = result?.endpoint === endpoint ? result : undefined;
  const data = current?.data ?? null;
  return {
    data,
    errors: [current?.error ?? '', ...(data?.errors ?? [])].filter(Boolean),
    loading: endpoint !== null && (loading || current === undefined),
    refresh: () => setRevision((value) => value + 1),
  };
}
