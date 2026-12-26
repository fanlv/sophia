import { requestPreviewJSON } from './fileShare';
import { environmentQuery } from './executionEnvironments';

export interface ConventionVersion {
  number: number;
  body: string;
  created: number;
}

export interface ProjectConvention {
  id: string;
  name: string;
  versions: ConventionVersion[];
}

export interface ConventionLink {
  conventionId: string;
  environmentId: string;
  directory: string;
  path?: string;
  fileMode?: boolean;
  fileBranch?: string;
  appliedVersion?: number;
  status?: string;
  error?: string;
}

export interface ConventionSnapshot {
  id?: string;
  version?: number;
}

export function getConventionTarget(workdir: string, environmentId?: string, jobId?: string, signal?: AbortSignal) {
  const params = environmentQuery(environmentId, jobId);
  params.set('workdir', workdir);
  return requestPreviewJSON<{ current: ConventionSnapshot; adopted: ConventionSnapshot }>(
    `/api/v1/project-conventions/target?${params}`, { signal },
  );
}

export function listProjectConventions(signal?: AbortSignal) {
  return requestPreviewJSON<{ conventions: ProjectConvention[]; links: ConventionLink[] }>(
    '/api/v1/project-conventions', { signal },
  );
}

export async function publishConvention(id: string, changes: { name: string; body: string; expectedVersion: number }) {
  const endpoint = '/api/v1/project-conventions' + (id ? `/${encodeURIComponent(id)}` : '');
  const res = await fetch(endpoint, {
    method: id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes),
  });
  const text = await res.text();
  if (res.status === 409) {
    const payload = JSON.parse(text) as { error: string; current?: ProjectConvention };
    return { conflict: payload.current, error: payload.error };
  }
  if (!res.ok) throw new Error(`${endpoint} HTTP ${res.status}\n${text}`);
  return { saved: JSON.parse(text) as ProjectConvention };
}

export function linkConvention(id: string, environmentId: string, directory: string, remove = false) {
  return requestPreviewJSON<ConventionLink>(`/api/v1/project-conventions/${encodeURIComponent(id)}/link`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ environmentId, directory, remove }),
  });
}

export interface ConventionFileChange {
  environmentId: string;
  directory: string;
  remove: boolean;
  expectedVersion: number;
  preview?: string;
}

export interface ConventionFilePreview {
  directory: string;
  branch: string;
  token: string;
  before?: string;
  after?: string;
}

export function previewConventionFile(id: string, change: ConventionFileChange) {
  return requestPreviewJSON<ConventionFilePreview>(`/api/v1/project-conventions/${encodeURIComponent(id)}/file-preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
  });
}

export function applyConventionFile(id: string, change: ConventionFileChange) {
  return requestPreviewJSON<ConventionLink>(`/api/v1/project-conventions/${encodeURIComponent(id)}/file-mode`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
  });
}
