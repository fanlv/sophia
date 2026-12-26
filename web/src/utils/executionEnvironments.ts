import type { ExecutionEnvironment } from '../api/executionEnvironments';

const platformNames = new Map([['darwin', 'macOS'], ['linux', 'Linux'], ['windows', 'Windows']]);

export function environmentPlatformName(os?: string) {
  return os && (platformNames.get(os) ?? os);
}

export function environmentDeviceSummary(environment: ExecutionEnvironment) {
  const os = environmentPlatformName(environment.os);
  return [environment.hostname, [os, environment.arch].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
}
