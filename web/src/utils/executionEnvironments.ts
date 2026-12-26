import type { ExecutionEnvironment } from '../api/executionEnvironments';

const platformNames = new Map([['darwin', 'macOS'], ['linux', 'Linux'], ['windows', 'Windows']]);

export function environmentDeviceSummary(environment: ExecutionEnvironment) {
  const os = environment.os && (platformNames.get(environment.os) ?? environment.os);
  return [environment.hostname, [os, environment.arch].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
}
