import { useState } from 'react';
import type { AIProviderInfo } from '../types';

export function formatManusDeviceOptions(modes: AIProviderInfo['modes']) {
  if (!modes?.availableModes?.length) return [];
  // The adapter labels Desktop choices as "Desktop · device · path".
  const separator = ' · ';
  const desktopPrefix = `Desktop${separator}`;
  const cloudPrefix = `Cloud Computer${separator}`;
  return modes.availableModes.map(({ id, name }) => {
    if (name.startsWith(desktopPrefix)) {
      const device = name.slice(desktopPrefix.length);
      const divider = device.indexOf(separator);
      const host = divider < 0 ? device : device.slice(0, divider);
      const folder = divider < 0 ? undefined : device.slice(divider + separator.length).split(/[\\/]/).filter(Boolean).at(-1);
      return { value: id, label: folder ? `${host} • ${folder}` : host, title: name };
    }
    return { value: id, label: name.startsWith(cloudPrefix) ? name.slice(cloudPrefix.length) : name, title: name };
  });
}

// Keep the selection scoped to the composer and the host running the ACP adapter.
export function useManusDevice(
  provider: AIProviderInfo | null | undefined,
  scope: string,
  current?: { modeId?: string; name?: string; defaultModeId?: string },
) {
  const [selection, setSelection] = useState<{ scope: string; value: string }>();
  const modes = provider?.modes;
  if ((provider?.ai_provider_id || provider?.type) !== 'manus' || !modes?.availableModes?.length) return;
  const options = formatManusDeviceOptions(modes);
  const draftModeId = selection?.scope === scope && options.some(option => option.value === selection.value)
    ? selection.value : undefined;
  let currentModeId = current?.modeId || undefined;
  if (!currentModeId && current?.name) {
    const matchingOptions = options.filter(option => option.label === current.name);
    currentModeId = matchingOptions.length === 1 ? matchingOptions[0].value : '';
  }
  const defaultModeId = current?.defaultModeId && options.some(option => option.value === current.defaultModeId)
    ? current.defaultModeId : undefined;
  const value = draftModeId ?? currentModeId ?? defaultModeId ?? modes.currentModeId;
  return {
    value, options, currentName: current?.name, draftModeId,
    select: (nextModeId: string) => {
      if (nextModeId !== value) setSelection({ scope, value: nextModeId });
    },
  };
}
