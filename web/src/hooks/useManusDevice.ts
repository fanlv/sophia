import { useState } from 'react';
import type { AIProviderInfo } from '../types';

// A Manus device belongs to a new task and is independent of the host
// running the ACP adapter. Keep the selection scoped to that host.
export function useManusDevice(provider: AIProviderInfo | null | undefined, scope: string) {
  const [selection, setSelection] = useState<{ scope: string; value: string }>();
  const modes = provider?.modes;
  if ((provider?.ai_provider_id || provider?.type) !== 'manus' || !modes?.availableModes?.length) return;
  const options = modes.availableModes.map(mode => ({ value: mode.id, label: mode.name }));
  const value = selection?.scope === scope && options.some(option => option.value === selection.value)
    ? selection.value : modes.currentModeId;
  return { value, options, select: (value: string) => setSelection({ scope, value }) };
}
