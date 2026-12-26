import { useEffect, useState } from 'react';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../api/executionEnvironments';

export function useExecutionEnvironment(id?: string) {
  const [environment, setEnvironment] = useState<ExecutionEnvironment>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then(items => {
      if (controller.signal.aborted) return;
      const entry = items.find(item => item.id === id);
      if (entry) setEnvironment(entry);
    }).catch(() => {});
    return () => controller.abort();
  }, [id]);
  return environment?.id === id ? environment : undefined;
}
