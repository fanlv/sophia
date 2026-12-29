import type { FileCommentAnchor } from '../utils/fileCommentAnchor';
import { requestPreviewJSON } from './fileShare';

interface FileCommentContext extends FileCommentAnchor {
  kind?: string;
  lineText?: string;
  contextBefore?: string;
  contextAfter?: string;
}

export interface FileComment extends FileCommentContext {
  id: string;
  content: string;
  authorId: string;
  authorName: string;
  createdAt: string;
}

export type FileCommentChange =
  | { method: 'POST'; id: string; anchor: FileCommentContext; content: string }
  | { method: 'PATCH'; id: string; content: string }
  | { method: 'DELETE'; id: string | null; undo?: boolean }
  | { method: 'PUT'; undoToken: string };

export async function requestFileComments(path: string, signal: AbortSignal, change?: FileCommentChange, environmentId?: string, jobId?: string): Promise<FileComment[]> {
  const result = await requestFileCommentResult(path, signal, change, environmentId, jobId);
  return result.comments;
}

export async function requestFileCommentResult(path: string, signal?: AbortSignal, change?: FileCommentChange, environmentId?: string, jobId?: string) {
  const id = (change?.method === 'PATCH' || change?.method === 'DELETE') && change.id !== null ? `/${encodeURIComponent(change.id)}` : '';
  const params = new URLSearchParams({ path });
  if (environmentId) params.set('environmentId', environmentId);
  if (jobId) params.set('jobId', jobId);
  if (change?.method === 'DELETE' && change.undo) params.set('undo', '1');
  const endpoint = `/api/v1/file-comments${id}?${params}`;
  const body = change?.method === 'POST' ? { ...change.anchor, id: change.id, content: change.content }
    : change?.method === 'PATCH' ? { content: change.content }
    : change?.method === 'PUT' ? { undoToken: change.undoToken } : undefined;
  return requestPreviewJSON<{ comments: FileComment[]; undoClearSupported?: boolean; undoToken?: string }>(endpoint, {
    signal,
    method: change?.method ?? 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

export function newFileCommentId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
}
