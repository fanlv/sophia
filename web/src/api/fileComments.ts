import type { FileCommentAnchor } from '../utils/fileCommentAnchor';
import { requestPreviewJSON } from './fileShare';

export interface FileComment extends FileCommentAnchor {
  id: string;
  content: string;
  authorId: string;
  authorName: string;
  createdAt: string;
}

export type FileCommentChange =
  | { method: 'POST'; id: string; anchor: FileCommentAnchor; content: string }
  | { method: 'PATCH'; id: string; content: string }
  | { method: 'DELETE'; id: string | null };

export async function requestFileComments(path: string, signal: AbortSignal, change?: FileCommentChange, environmentId?: string, jobId?: string): Promise<FileComment[]> {
  const id = change && change.method !== 'POST' && change.id !== null ? `/${encodeURIComponent(change.id)}` : '';
  const params = new URLSearchParams({ path });
  if (environmentId) params.set('environmentId', environmentId);
  if (jobId) params.set('jobId', jobId);
  const endpoint = `/api/v1/file-comments${id}?${params}`;
  const body = change?.method === 'POST' ? { ...change.anchor, id: change.id, content: change.content }
    : change?.method === 'PATCH' ? { content: change.content } : undefined;
  const result = await requestPreviewJSON<{ comments: FileComment[] }>(endpoint, {
    signal,
    method: change?.method ?? 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return result.comments;
}

export function newFileCommentId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
}
