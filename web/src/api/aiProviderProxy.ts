import { readAPIResponse } from './response';
import { aiProviderEnvironmentPath } from './executionEnvironments';

export interface AIProviderProxySummary {
  status: 'uninstalled' | 'disabled' | 'starting' | 'ready' | 'maintenance' | 'error';
  enabled: boolean;
  address?: string;
  node_name?: string;
  error?: string;
}

export interface AIProviderProxyBinding extends AIProviderProxySummary {
  bound: boolean;
  bypass_all: boolean;
}

export interface ProxyNode {
  id: string;
  name: string;
  protocol: string;
  selected: boolean;
  test?: { delay_ms: number; error?: string; at: string };
}

export interface ProxySubscription {
  id: string;
  name: string;
  updated_at: string;
  quota?: {
    remaining_bytes: number;
    total_bytes: number;
    expires_at?: number;
    updated_at: string;
  };
  nodes: ProxyNode[];
  changes: { added: number; updated: number; removed: number };
  issues?: string[];
  error?: string;
}

export interface AIProviderProxyStatus extends AIProviderProxySummary {
  version?: string;
  available_version?: string;
  selection_outdated: boolean;
  subscriptions: ProxySubscription[];
  operation?: {
    id: string; kind: string; phase: string; completed: number; total: number;
    error?: string;
  };
}

export interface ProxyAction {
  kind: 'install' | 'check-update' | 'update' | 'uninstall' | 'add' | 'refresh' | 'test' | 'select' | 'start' | 'stop';
  name?: string;
  url?: string;
  subscription_id?: string;
  node_id?: string;
}

const systemProxyPath = (id?: string) => id ? `/api/v1/execution-environments/${encodeURIComponent(id)}/proxy` : '/api/v1/system/ai-provider-proxy';
const bindingPath = (aiProviderID: string, environmentId?: string) =>
  aiProviderEnvironmentPath(`/${encodeURIComponent(aiProviderID)}/proxy`, environmentId);

export async function fetchAIProviderProxy(signal: AbortSignal, environmentId?: string) {
  return readAPIResponse<AIProviderProxyStatus>(await fetch(systemProxyPath(environmentId), { signal, cache: 'no-cache' }));
}

export async function startProxyOperation(action: ProxyAction, signal: AbortSignal, environmentId?: string) {
  return readAPIResponse<AIProviderProxyStatus>(await fetch(systemProxyPath(environmentId) + '/operations', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action), signal,
  }));
}

export async function deleteProxySubscription(id: string, signal: AbortSignal, environmentId?: string) {
  return readAPIResponse<AIProviderProxyStatus>(await fetch(systemProxyPath(environmentId) + '/subscriptions/' + encodeURIComponent(id), {
    method: 'DELETE', signal,
  }));
}

export async function fetchProxyBinding(aiProviderID: string, signal: AbortSignal, environmentId?: string) {
  return readAPIResponse<AIProviderProxyBinding>(await fetch(bindingPath(aiProviderID, environmentId), { signal, cache: 'no-store' }));
}

export async function saveProxyBinding(aiProviderID: string, bound: boolean, signal: AbortSignal, environmentId?: string) {
  return readAPIResponse<{ warning?: string }>(await fetch(bindingPath(aiProviderID, environmentId), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bound }), signal,
  }));
}
