import { environmentQuery } from '../api/executionEnvironments';

// Shared file-reading helpers used by every file viewer surface: the chat
// message viewer, the agent file browser and the standalone preview
// page. Errors carry the full server response — callers surface it verbatim
// instead of collapsing it to "load failed".

export interface FileContent {
  content: string;
  size: number;
  truncated: boolean;
  binary: boolean;
  version?: string;
}

const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg', '.ico', '.avif', '.heic', '.heif']);

export function isImageFile(name: string): boolean {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  return imageExts.has(ext);
}

export function isPdfFile(name: string): boolean {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  return ext === '.pdf';
}

// Mirrors the backend /api/v1/serve-file size cap (10MB): larger files are
// refused there, so they cannot be embedded either.
export const maxEmbeddedFileSize = 10 * 1024 * 1024;

// Mirrors the backend /api/v1/write-file limit for text content.
export const maxEditableFileSize = 1024 * 1024;

export function buildServeFileUrl(path: string, environmentId?: string, jobId?: string): string {
  const scope = environmentQuery(environmentId, jobId).toString();
  return `/api/v1/serve-file?path=${encodeURIComponent(path)}${scope ? '&' + scope : ''}`;
}

// File APIs take literal paths. A Markdown destination or a path pasted
// from a URL can contain percent escapes, including encoded spaces.
export function decodePathTarget(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

// Authenticated save. download=1 streams the file as an attachment with no
// size cap. Headers are checked first so a JSON error is shown in full;
// the body of a successful response is cancelled and the browser then saves
// the file itself, instead of buffering it in the page.
export async function downloadAgentFile(path: string, fileName: string, environmentId?: string, jobId?: string): Promise<void> {
  const name = fileName || 'download';
  const params = environmentQuery(environmentId, jobId);
  params.set('path', path);
  params.set('download', '1');
  params.set('name', name);
  const endpoint = `/api/v1/serve-file?${params.toString()}`;
  const response = await fetch(endpoint);
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
    throw new Error(`GET ${endpoint} returned HTTP ${status}${body ? `\n${body}` : ''}`);
  }
  await response.body?.cancel().catch(() => undefined);
  const anchor = document.createElement('a');
  anchor.href = endpoint;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export function fileNameFromPath(path: string): string {
  return path.split('/').filter(Boolean).pop() || path || '未命名文件';
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// An omitted scope keeps the current URL parameter. An empty value clears it.
export function buildFilePreviewUrl(path: string, jobId?: string, location?: { line?: number; endLine?: number }, environmentId?: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set('view', 'file-preview');
  url.searchParams.set('path', path);
  url.searchParams.delete('fileShareToken');
  if (jobId === '') url.searchParams.delete('jobId');
  else if (jobId) url.searchParams.set('jobId', jobId);
  if (environmentId === '') url.searchParams.delete('environmentId');
  else if (environmentId) url.searchParams.set('environmentId', environmentId);
  url.searchParams.delete('line');
  url.searchParams.delete('endLine');
  if (location?.line !== undefined) {
    url.searchParams.set('line', String(location.line));
    if (location.endLine !== undefined) url.searchParams.set('endLine', String(location.endLine));
  }
  url.hash = '';
  return url.toString();
}

export async function readFile(path: string, jobId?: string, options?: {
  preview?: boolean;
  missingAsEmpty?: boolean;
  signal?: AbortSignal;
  environmentId?: string;
}): Promise<FileContent> {
  const endpoint = '/api/v1/read-file';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, job_id: jobId || '', preview: options?.preview, environmentId: options?.environmentId }),
    signal: options?.signal,
  });
  const rawBody = await response.text();
  if (options?.missingAsEmpty && response.status === 404) {
    return { content: '', size: 0, truncated: false, binary: false };
  }
  if (!response.ok) {
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
    throw new Error(`POST ${endpoint} returned HTTP ${status}${rawBody ? `\n${rawBody}` : ''}`);
  }

  let data: { code?: number; msg?: string; message?: string; content?: string; size?: number; truncated?: boolean; binary?: boolean; version?: string };
  try {
    data = JSON.parse(rawBody);
  } catch (error) {
    throw new Error(`POST ${endpoint} returned invalid JSON\n${rawBody}`, { cause: error });
  }
  if (data.code !== 0) {
    throw new Error(`POST ${endpoint} returned code ${String(data.code)}${rawBody ? `\n${rawBody}` : ''}`);
  }
  return {
    content: data.content ?? '',
    size: data.size ?? 0,
    truncated: !!data.truncated,
    binary: !!data.binary,
    version: data.version,
  };
}

export async function writeFile(path: string, content: string, jobId?: string, options?: { environmentId?: string; version?: string }): Promise<void> {
  const endpoint = '/api/v1/write-file';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, content, job_id: jobId || '', ...options }),
  });
  const rawBody = await response.text();
  if (!response.ok) {
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
    throw new Error(`POST ${endpoint} returned HTTP ${status}${rawBody ? `\n${rawBody}` : ''}`);
  }
  let data: { code?: number };
  try {
    data = JSON.parse(rawBody);
  } catch (error) {
    throw new Error(`POST ${endpoint} returned invalid JSON\n${rawBody}`, { cause: error });
  }
  if (data.code !== 0) {
    throw new Error(`POST ${endpoint} returned code ${String(data.code)}${rawBody ? `\n${rawBody}` : ''}`);
  }
}

// Images are fetched as a blob so the authenticated cookie path is identical
// to the JSON API; the caller owns revoking the returned object URL.
export async function fetchFileAsBlobUrl(path: string, signal?: AbortSignal, environmentId?: string, jobId?: string): Promise<string> {
  const endpoint = buildServeFileUrl(path, environmentId, jobId);
  const res = await fetch(endpoint, { signal });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const status = `${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
    throw new Error(`GET ${endpoint} returned HTTP ${status}${body ? `\n${body}` : ''}`);
  }
  return URL.createObjectURL(await res.blob());
}
