import { useState } from 'react';
import type { AIProviderInfo } from '../types';

// A Manus device belongs to a new task and is independent of the host
// running the ACP adapter. Keep the selection scoped to that host.
export function useManusDevice(provider: AIProviderInfo | null | undefined, scope: string) {
  const [selection, setSelection] = useState<{ scope: string; value: string }>();
  const modes = provider?.modes;
  if ((provider?.ai_provider_id || provider?.type) !== 'manus' || !modes?.availableModes?.length) return;
  // The adapter labels Desktop choices as "Desktop · device · path".
  const separator = ' · ';
  const desktopPrefix = `Desktop${separator}`;
  const cloudPrefix = `Cloud Computer${separator}`;
  const options = modes.availableModes.map(({ id, name }) => {
    if (name.startsWith(desktopPrefix)) {
      const device = name.slice(desktopPrefix.length);
      const divider = device.indexOf(separator);
      const host = divider < 0 ? device : device.slice(0, divider);
      const folder = divider < 0 ? undefined : device.slice(divider + separator.length).split(/[\\/]/).filter(Boolean).at(-1);
      return { value: id, label: folder ? `${host} • ${folder}` : host, title: name };
    }
    return { value: id, label: name.startsWith(cloudPrefix) ? name.slice(cloudPrefix.length) : name, title: name };
  });
  const value = selection?.scope === scope && options.some(option => option.value === selection.value)
    ? selection.value : modes.currentModeId;
  return { value, options, select: (value: string) => setSelection({ scope, value }) };
}
