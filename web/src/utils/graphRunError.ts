import type { GraphRuntimeError } from '../types';

export function formatGraphRunError(runtimeError?: GraphRuntimeError, ...messages: Array<string | null | undefined>) {
  const errorMessages = [...new Set([runtimeError?.message, ...messages].filter((message): message is string => !!message))];
  const detail = [
    ...errorMessages,
    runtimeError?.nodeTitle && `Node: ${runtimeError.nodeTitle}`,
    runtimeError?.nodeId && `Node ID: ${runtimeError.nodeId}`,
    runtimeError?.exitCode != null ? `Exit code: ${runtimeError.exitCode}` : undefined,
    runtimeError?.stdout && `stdout:\n${runtimeError.stdout}`,
    runtimeError?.stderr && `stderr:\n${runtimeError.stderr}`,
    runtimeError?.modelOutput && `model output:\n${runtimeError.modelOutput}`,
    ...Object.entries(runtimeError?.details ?? {}).map(([key, value]) => `${key}: ${value}`),
  ].filter(Boolean).join('\n\n');
  return { detail, preview: errorMessages[0] };
}
