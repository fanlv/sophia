import { useSyncExternalStore } from 'react';

export type ReaderAppearance = 'light' | 'paper' | 'dark';

const darkModeQuery = '(prefers-color-scheme: dark)';

function systemAppearance(): ReaderAppearance {
  const applicationTheme = document.documentElement.dataset.theme;
  if (applicationTheme === 'light' || applicationTheme === 'dark') return applicationTheme;
  return window.matchMedia?.(darkModeQuery).matches ? 'dark' : 'light';
}

function watchSystemAppearance(onChange: () => void) {
  const media = window.matchMedia?.(darkModeQuery);
  media?.addEventListener('change', onChange);
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => {
    media?.removeEventListener('change', onChange);
    observer.disconnect();
  };
}

export function useSystemReaderAppearance() {
  return useSyncExternalStore(watchSystemAppearance, systemAppearance);
}
