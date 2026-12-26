import { useEffect, useState, type ReactNode } from 'react';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { ExecutionEnvironmentScope } from '../ExecutionEnvironmentPicker';

export function EnvironmentScopedProviders({ children }: {
  children: (environment: ExecutionEnvironment | undefined) => ReactNode;
}) {
  const [entries, setEntries] = useState<ExecutionEnvironment[]>([]);
  const [environmentId, setEnvironmentId] = useState('local');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then(setEntries).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  }, []);
  const targets = entries.filter(entry => entry.status !== 'revoked');
  return <>
    <ExecutionEnvironmentScope environments={targets} value={environmentId} onChange={setEnvironmentId} />
    {error && <pre className="settings-error" role="alert">{error}</pre>}
    {children(targets.find(entry => entry.id === environmentId && entry.id !== 'local'))}
  </>;
}
