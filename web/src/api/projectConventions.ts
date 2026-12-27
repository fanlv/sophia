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

const DIRECTORIES_URL = '/api/v1/project-conventions/directories';

export function projectConventionDirectoryKey({ environmentId, path }: ProjectConventionDirectory): string {
  return `${environmentId}:${path}`;
}

export function listProjectConventionDirectories(signal?: AbortSignal) {
  return requestJSON<ProjectConventionDirectories>(DIRECTORIES_URL, { signal, cache: 'no-store' });
}

export function updateProjectConventionDirectory(directory: ProjectConventionDirectory, method: 'POST' | 'DELETE') {
  return requestJSON<ProjectConventionDirectories>(DIRECTORIES_URL, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(directory),
  });
}
