import { useEffect, useRef, type ReactNode } from 'react';

const iconPaths = {
  account: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  accounts: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M22 21v-2a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8',
  check: 'm5 12 4 4L19 6',
  chevron: 'm6 9 6 6 6-6',
  download: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
  external: 'M13 5h6v6M19 5l-8 8M18 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  plus: 'M12 5v14M5 12h14',
  quota: 'M4 18h16M7 14v-3m5 3V6m5 8V9',
  upgrade: 'M12 20V5m-5 5 5-5 5 5',
};

export function AIProviderDirectoryIcon({ name }: { name: keyof typeof iconPaths }) {
  return (
    <svg className="ai-provider-directory-icon" width="16" height="16" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth={name === 'more' ? '3' : '1.8'}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={iconPaths[name]} />
    </svg>
  );
}

export function AIProviderActionMenu({ label, children }: { label: string; children: ReactNode }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);

  useEffect(() => {
    const element = menu.current;
    if (!element) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (element.open && event.target instanceof Node && !element.contains(event.target)) element.open = false;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !element.open) return;
      event.preventDefault();
      event.stopPropagation();
      element.open = false;
      trigger.current?.focus({ preventScroll: true });
    };
    const document = element.ownerDocument;
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, []);

  return (
    <details ref={menu} className="ai-provider-action-menu" onToggle={(event) => {
      const details = event.currentTarget;
      if (!details.open) return;
      const rect = details.getBoundingClientRect();
      const boundary = details.closest('.settings-content')?.getBoundingClientRect();
      const below = (boundary?.bottom ?? window.innerHeight) - rect.bottom;
      const above = rect.top - (boundary?.top ?? 0);
      details.toggleAttribute('data-opens-up', below < (details.lastElementChild?.clientHeight ?? 0) && above > below);
    }}>
      <summary ref={trigger} className="ai-provider-quiet-button icon-only" aria-label={label} title={label}>
        <AIProviderDirectoryIcon name="more" />
      </summary>
      <div className="ai-provider-action-menu-items" role="group" aria-label={label} onClick={(event) => {
        if (!(event.target instanceof Element) || !event.target.closest('button:not(:disabled), a[href]')) return;
        if (menu.current) menu.current.open = false;
        trigger.current?.focus({ preventScroll: true });
      }}>
        {children}
      </div>
    </details>
  );
}
