export interface ExecutionEnvironment {
  id: string;
  name: string;
  icon?: string;
  defaultIcon?: string;
  hostname?: string;
  peerIp?: string;
  os?: string;
  arch?: string;
  user?: string;
  version?: string;
  status: 'online' | 'offline' | 'disabled' | 'revoked';
  lastSeen?: number;
  roots?: string[];
  capabilities?: string[];
  canExecute?: boolean;
}

export interface ChatExecutionTarget {
  environmentId: string;
  workdir?: string;
}

export async function environmentRequest<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const url = `/api/v1/execution-environments${endpoint}`;
  const response = await fetch(url, {
    ...init,
    ...(init?.body ? { headers: { 'Content-Type': 'application/json' } } : {}),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`${init?.method || 'GET'} ${url} HTTP ${response.status}\n${await response.text()}`);
  return response.json();
}

export async function listExecutionEnvironments(signal?: AbortSignal): Promise<ExecutionEnvironment[]> {
  const response = await environmentRequest<{ environments: ExecutionEnvironment[] }>('', { signal });
  if (!Array.isArray(response.environments)) throw new Error('GET /api/v1/execution-environments: missing environment list');
  return response.environments;
}

export function environmentQuery(environmentId?: string, jobId?: string): URLSearchParams {
  const params = new URLSearchParams();
  if (environmentId) params.set('environmentId', environmentId);
  if (jobId) params.set('jobId', jobId);
  return params;
}

export function aiProviderSettingsPath(path: string, environmentId?: string) {
  if (!environmentId || environmentId === 'local') return path;
  return path.replace('/api/v1/ai-provider', `/api/v1/execution-environments/${encodeURIComponent(environmentId)}/ai-provider`);
}

export function aiProviderEnvironmentPath(path: string, environmentId?: string) {
  if (!environmentId || environmentId === 'local') return `/api/v1/config/settings/ai-provider${path}`;
  return aiProviderSettingsPath(`/api/v1/ai-provider${path}`, environmentId);
}
