import { useEffect, useState } from 'react';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../api/executionEnvironments';

export function useChatExecutionEnvironments(enabled: boolean, refreshKey?: number) {
  const [environments, setEnvironments] = useState<ExecutionEnvironment[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then(list => {
      if (controller.signal.aborted) return;
      setEnvironments(list);
      setError('');
    }).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  }, [enabled, refreshKey]);
  return { environments, error };
}
