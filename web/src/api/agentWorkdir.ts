import { requestJSON } from './requestJSON';

export function isWorkdirTemplate(value: string): boolean {
  return /\$\$|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/.test(value);
}

export function resolveAgentWorkdir(environmentId: string, input: { agentId: string } | { workdir: string }, signal?: AbortSignal) {
  const query = new URLSearchParams({ environmentId, ...input });
  return requestJSON<{ workdir: string }>(`/api/v1/agent/resolve-workdir?${query}`, { signal, cache: 'no-store' });
}
