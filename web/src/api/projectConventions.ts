import type { ExecutionEnvironment } from './executionEnvironments';
import { requestJSON } from './requestJSON';

export interface ProjectConventionDirectory {
  environmentId: string;
  path: string;
}

export interface ProjectConventionDirectories {
  directories: ProjectConventionDirectory[];
  environments: ExecutionEnvironment[];
}

export type ProjectConventionOrderEntry = { environmentId: string; path?: string };

const DIRECTORIES_URL = '/api/v1/project-conventions/directories';

export function projectConventionDirectoryKey({ environmentId, path }: ProjectConventionDirectory): string {
  return `${environmentId}:${path}`;
}

export function groupProjectConventionDirectories({ directories, environments }: ProjectConventionDirectories) {
  const groups = new Map<string, ProjectConventionDirectory[]>();
  for (const directory of directories) {
    const group = groups.get(directory.environmentId);
    if (group) group.push(directory);
    else groups.set(directory.environmentId, [directory]);
  }
  return Array.from(groups, ([environmentId, directories]) => ({
    environmentId, directories, environment: environments.find(item => item.id === environmentId),
  }));
}

export function listProjectConventionDirectories(signal?: AbortSignal) {
  return requestJSON<ProjectConventionDirectories>(DIRECTORIES_URL, { signal, cache: 'no-store' });
}

export function moveProjectConventionDirectory(entry: ProjectConventionOrderEntry, anchor: ProjectConventionOrderEntry, after: boolean) {
  return requestJSON<ProjectConventionDirectories>(DIRECTORIES_URL, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry, anchor, after }),
  });
}

export function updateProjectConventionDirectory(directory: ProjectConventionDirectory, method: 'POST' | 'DELETE') {
  return requestJSON<ProjectConventionDirectories>(DIRECTORIES_URL, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(directory),
  });
}
