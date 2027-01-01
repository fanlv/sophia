import { useContext, useLayoutEffect, type ButtonHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../auth';
import { SidebarContext, type SidebarToolActions } from '../contexts/Sidebar';
import { readerInboxPath, readerPath } from '../utils/appRoute';

const icons = {
  sophia: <>
    <rect x="4" y="8" width="16" height="12" rx="3" />
    <path d="M12 4v4M9.5 13h.01M14.5 13h.01M10 16h4" />
    <circle cx="12" cy="3" r="1" />
  </>,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  panel: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  back: <path d="M19 12H5m7 7-7-7 7-7" />,
  chat: <path d="M20.5 11.5a7.5 7.5 0 0 1-7.5 7.5H4l1.7-3.3A7.5 7.5 0 0 1 12 4h1a7.5 7.5 0 0 1 7.5 7.5Z" />,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  favorite: <path d="m12 3 2.8 5.7 6.3.9-4.6 4.4 1.1 6.3-5.6-3-5.6 3 1.1-6.3-4.6-4.4 6.3-.9L12 3Z" />,
  graph: <>
    <circle cx="5" cy="12" r="2" />
    <circle cx="12" cy="5" r="2" />
    <circle cx="19" cy="12" r="2" />
    <circle cx="12" cy="19" r="2" />
    <path d="m6.5 10.5 4-4m3 0 4 4m0 3-4 4m-3 0-4-4" />
  </>,
  timers: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  stats: <path d="M18 20V10M12 20V4M6 20v-6" />,
  history: <path d="M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1" />,
  compact: <path d="M10 4h12M10 12h12M10 20h12M2 4l3 2.5L2 9m0 6 3 2.5L2 20" />,
  files: <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />,
  instructions: <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 13h8m-8 4h8" />,
  terminal: <path d="m4 6 6 6-6 6m9 0h7" />,
  reader: <path d="M12 7v14m0-14C9 4 5 4 2 5v14c3-1 7-1 10 2 3-3 7-3 10-2V5c-3-1-7-1-10 2Z" />,
  restart: <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />,
  settings: <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1.51 1 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </>,
};

export function SidebarIcon({ name, size = 18, filled = false }: { name: keyof typeof icons; size?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icons[name]}
    </svg>
  );
}

interface SidebarButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'onClick'> {
  icon: keyof typeof icons;
  label: string;
  onClick?: () => void;
  keepDrawerOpen?: boolean;
}

export function SidebarButton({ icon, label, onClick, title = label, keepDrawerOpen, ...props }: SidebarButtonProps) {
  const sidebar = useContext(SidebarContext);
  return (
    <button
      {...props}
      type="button"
      className="app-sidebar-item"
      title={title}
      aria-label={props['aria-label'] ?? label}
      onClick={() => {
        if (!keepDrawerOpen) sidebar?.closeDrawer();
        onClick?.();
      }}
    >
      <SidebarIcon name={icon} />
      <span className="app-sidebar-label">{label}</span>
    </button>
  );
}

export function SidebarToolRegistration(actions: SidebarToolActions) {
  const setToolActions = useContext(SidebarContext)?.setToolActions;
  useLayoutEffect(() => {
    if (!setToolActions) return;
    setToolActions(actions);
    return () => setToolActions(undefined);
  }, [actions, setToolActions]);
  return null;
}

export function SidebarTools({ onOpenTaskList, onOpenTerminal, files, instructions }: SidebarToolActions) {
  const { t } = useTranslation();
  const sidebar = useContext(SidebarContext);
  const permissions = useAuthPrincipal()?.permissions;
  const canReadJobs = permissions?.includes('job.read');
  const canReadFiles = permissions?.includes('file.read');
  const canOpenTerminal = permissions?.includes('terminal.open');
  if (!(canReadJobs || canReadFiles || canOpenTerminal)) return null;

  return (
    <div className="app-sidebar-tools" role="group" aria-label={t('chat.headerActions.tools')}>
      <div className="app-sidebar-section-label">{t('chat.headerActions.tools')}</div>
      {canReadJobs && (
        <SidebarButton icon="history" label={t('home.jobHistory')} onClick={onOpenTaskList} disabled={!onOpenTaskList}
          aria-haspopup="dialog" data-testid="task-list-button" />
      )}
      {canReadFiles && (
        <SidebarButton icon="files" label={t('chat.headerActions.files')} onClick={files?.onClick}
          title={files?.title} disabled={!files || files.disabled} aria-expanded={files?.open} aria-haspopup="dialog" />
      )}
      {canReadFiles && (
        <SidebarButton icon="instructions" label={t('chat.headerActions.instructions')} onClick={instructions?.onClick}
          title={instructions?.title} disabled={!instructions || instructions.disabled}
          aria-expanded={instructions?.open} aria-haspopup="dialog" />
      )}
      {canOpenTerminal && (
        <SidebarButton icon="terminal" label={t('terminal.title')} onClick={onOpenTerminal}
          title={t(onOpenTerminal ? 'terminal.open' : 'terminal.missingTarget')} disabled={!onOpenTerminal}
          aria-label={t('terminal.open')} aria-haspopup="dialog" />
      )}
      {(canReadFiles || canReadJobs) && (
        <a className="app-sidebar-item" href={canReadFiles ? readerPath : readerInboxPath} target="_blank" rel="noopener noreferrer" title="Reader" aria-label="Reader" onClick={() => sidebar?.closeDrawer()}>
          <SidebarIcon name="reader" />
          <span className="app-sidebar-label">Reader</span>
        </a>
      )}
    </div>
  );
}
