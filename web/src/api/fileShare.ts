function parseLineNumber(value: string | null): number | undefined {
  const line = Number(value);
  return Number.isSafeInteger(line) && line > 0 ? line : undefined;
}

export function filePreviewLines(params = new URLSearchParams(window.location.search)) {
  return { line: parseLineNumber(params.get('line')), endLine: parseLineNumber(params.get('endLine')) };
}

export function buildFileShareUrl(fileShareToken: string, url = new URL(window.location.href)): URL {
  const params = new URLSearchParams({ view: 'file-preview', fileShareToken });
  const { line, endLine } = filePreviewLines(url.searchParams);
  if (line !== undefined) {
    params.set('line', String(line));
    if (endLine !== undefined) params.set('endLine', String(endLine));
  }
  url.search = params.toString();
  return url;
}

export function buildSharedFileServeUrl(fileShareToken: string, asset?: string): string {
  const params = new URLSearchParams({ fileShareToken });
  if (asset) params.set('asset', asset);
  return `/api/v1/public/file-preview/serve-file?${params}`;
}

interface FileShareTarget {
  path: string;
  environmentId?: string;
  jobId?: string;
}

export async function getFileShare({ path, environmentId, jobId }: FileShareTarget, signal?: AbortSignal): Promise<string> {
  const params = new URLSearchParams({ path });
  if (environmentId) params.set('environmentId', environmentId);
  if (jobId) params.set('jobId', jobId);
  const data = await requestPreviewJSON<{ shared?: boolean; token?: string }>(`/api/v1/file-share/get?${params}`, {
    cache: 'no-store', signal,
  });
  return data.shared ? data.token || '' : '';
}

export async function createFileShare(target: FileShareTarget, signal?: AbortSignal): Promise<string> {
  const endpoint = '/api/v1/file-share/create';
  const data = await requestPreviewJSON<{ token?: string }>(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(target),
    signal,
  });
  if (!data.token) throw new Error(`POST ${endpoint} returned no token\n${JSON.stringify(data)}`);
  return data.token;
}

export async function revokeFileShare(token: string, signal?: AbortSignal): Promise<void> {
  await requestPreviewJSON('/api/v1/file-share/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
    signal,
  });
}

export async function getSophiaEntryAddress(signal?: AbortSignal): Promise<string> {
  const { file_link_origin: origin } = await requestPreviewJSON<{ file_link_origin: string }>(
    '/api/v1/config/settings/file-link-origin', { cache: 'no-store', signal },
  );
  return origin;
}

export async function buildConfiguredFileLink(url: URL, signal?: AbortSignal): Promise<string> {
  const origin = await getSophiaEntryAddress(signal);
  if (!origin) return url.href;
  const link = new URL(origin);
  link.pathname = url.pathname;
  link.search = url.search;
  link.hash = url.hash;
  return link.href;
}

export async function requestPreviewJSON<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const request = `${init?.method ?? 'GET'} ${endpoint}`;
  let response: Response;
  try {
    response = await fetch(endpoint, init);
  } catch (reason) {
    throw new Error(`${request}\n${String(reason)}`, { cause: reason });
  }
  const rawBody = await response.text();
  if (!response.ok) {
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
    throw new Error(`${request} returned HTTP ${status}${rawBody ? `\n${rawBody}` : ''}`);
  }
  try {
    return JSON.parse(rawBody);
  } catch (reason) {
    throw new Error(`${request} returned invalid JSON\n${rawBody}`, { cause: reason });
  }
}
