import type { SessionMessageTarget } from '../types/message';
import { requestJSON } from './requestJSON';

export interface SessionMessageMatch extends SessionMessageTarget {
  jobId: string;
  jobTitle: string;
  agentId: string;
  agentName?: string;
  role: 'user' | 'assistant';
  startedAt?: number;
  before: string;
  match: string;
  after: string;
}

export interface SessionSearchResponse {
  results: SessionMessageMatch[];
  nextCursor?: string;
}

export function searchSessionMessages(query: string, signal: AbortSignal, cursor?: string): Promise<SessionSearchResponse> {
  const params = new URLSearchParams({ q: query });
  if (cursor) params.set('after', cursor);
  return requestJSON<SessionSearchResponse>(`/api/v1/sessions/search?${params}`, { signal });
}
