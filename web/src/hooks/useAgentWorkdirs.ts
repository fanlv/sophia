import { useEffect, useState } from 'react';
import { resolveAgentWorkdir } from '../api/agentWorkdir';
import type { AgentSummary } from '../types';

type WorkdirResult = { workdir: string; error?: never } | { workdir?: never; error: string };

export function useAgentWorkdirs(environmentId: string | undefined, agents: (AgentSummary | undefined)[], refreshKey?: number) {
  const key = JSON.stringify(agents.flatMap(agent => agent?.workdirTemplate ? [[agent.id, agent.workdirTemplate]] : []));
  const [resolved, setResolved] = useState<{ key: string; environmentId: string; refreshKey?: number; results: Record<string, WorkdirResult> }>();

  useEffect(() => {
    const entries: [string, string][] = JSON.parse(key);
    if (!environmentId || !entries.length) return;
    const controller = new AbortController();
    void Promise.all(entries.map(async ([agentId]) => {
      try {
        const result = await resolveAgentWorkdir(environmentId, { agentId }, controller.signal);
        return [agentId, result] as const;
      } catch (error) {
        return [agentId, { error: error instanceof Error ? error.message : String(error) }] as const;
      }
    })).then(results => {
      if (!controller.signal.aborted) setResolved({ key, environmentId, refreshKey, results: Object.fromEntries(results) });
    });
    return () => controller.abort();
  }, [environmentId, key, refreshKey]);

  return resolved && resolved.key === key && resolved.environmentId === environmentId && resolved.refreshKey === refreshKey
    ? resolved.results : {};
}
