export interface ExecutionEnvironment {
  id: string;
  name: string;
  hostname?: string;
  os?: string;
  arch?: string;
  user?: string;
  version?: string;
  status: 'online' | 'offline' | 'disabled' | 'revoked';
  lastSeen?: number;
  roots?: string[];
  capabilities?: string[];
}

export async function environmentRequest<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/execution-environments${endpoint}`, {
    ...init,
    ...(init?.body ? { headers: { 'Content-Type': 'application/json' } } : {}),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`${init?.method || 'GET'} ${endpoint} HTTP ${response.status}\n${await response.text()}`);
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
