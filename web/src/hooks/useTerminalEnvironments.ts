import { useEffect, useState } from 'react';
import type { ExecutionEnvironment } from '../api/executionEnvironments';

const endpoint = '/api/v1/terminal/environments';

export function useTerminalEnvironments() {
  const [environments, setEnvironments] = useState<ExecutionEnvironment[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try {
        const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) {
          throw new Error(`GET ${response.url} · HTTP ${response.status} ${response.statusText}\n${await response.text()}`);
        }
        const result = await response.json() as { environments: ExecutionEnvironment[] };
        if (!Array.isArray(result.environments)) throw new Error(`GET ${endpoint}: missing environment list`);
        if (controller.signal.aborted) return;
        setEnvironments(result.environments);
        setError('');
      } catch (reason) {
        if (!controller.signal.aborted) setError(String(reason));
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 15_000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  return { environments, error };
}
