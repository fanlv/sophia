import { useCallback, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../auth';
import { SidebarContext, type SidebarToolActions } from '../contexts/Sidebar';
import { useIsMobile } from '../hooks/useIsMobile';
import type { JobListCache } from '../hooks/useJobList';
import type { AgentView } from '../utils/appRoute';
import { ConfirmDialog } from './ConfirmDialog';
import { ConnectionIndicator, SidebarBuildTime } from './ConnectionIndicator';
import { SidebarButton, SidebarIcon, SidebarTools } from './SidebarControls';
import './AppSidebar.css';

const COLLAPSED_STORAGE_KEY = 'sophia:web-sidebar-collapsed';
const WEB_RESTART_POLL_INTERVAL_MS = 500;
const WEB_RESTART_PROBE_TIMEOUT_MS = 3000;
const WEB_RESTART_TIMEOUT_MS = 180_000;

interface WebHealthProbe {
  ok: boolean;
  instanceId: string;
}

async function probeWebHealth(): Promise<WebHealthProbe> {
  try {
    const probeUrl = `/api/v1/health?restartProbe=${Date.now()}`;
    const res = await fetch(probeUrl, {
      cache: 'no-store',
      signal: AbortSignal.timeout(WEB_RESTART_PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, instanceId: '' };

    const body = await res.json().catch(() => null);
    return {
      ok: true,
      instanceId: typeof body?.instanceId === 'string' ? body.instanceId : '',
    };
  } catch {
    return { ok: false, instanceId: '' };
  }
}

async function waitForWebRestart(previousHealth: WebHealthProbe): Promise<boolean> {
  const deadline = Date.now() + WEB_RESTART_TIMEOUT_MS;
  let sawUnavailable = false;

  while (Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, WEB_RESTART_POLL_INTERVAL_MS));
    const currentHealth = await probeWebHealth();
    if (!currentHealth.ok) {
      sawUnavailable = true;
      continue;
    }

    const instanceChanged = !!previousHealth.instanceId
      && !!currentHealth.instanceId
      && currentHealth.instanceId !== previousHealth.instanceId;
    const instanceAdded = previousHealth.ok
      && !previousHealth.instanceId
      && !!currentHealth.instanceId;
    if (instanceChanged || instanceAdded || sawUnavailable) return true;
  }

  return false;
}

function useWebRestart() {
  const { t } = useTranslation();
  const [restarting, setRestarting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const handleRestart = async () => {
    if (restarting) return;
    setConfirmOpen(false);
    setRestarting(true);
    try {
      const previousHealth = await probeWebHealth();
      const res = await fetch('/api/v1/system/restart-web', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.code !== 0) {
        throw new Error(data?.msg || `HTTP ${res.status}`);
      }
      if (!(await waitForWebRestart(previousHealth))) {
        throw new Error(t('system.restartWebTimeout', {
          logPath: data?.log_path || '/tmp/sophia-web-restart.log',
        }));
      }
      window.location.reload();
    } catch (err) {
      console.error('Failed to restart web services:', err);
      setRestarting(false);
      window.alert(t('system.restartWebFailed', { message: err instanceof Error ? err.message : String(err) }));
    }
  };

  return { restarting, confirmOpen, setConfirmOpen, handleRestart };
}

interface AppSidebarProps {
  children: ReactNode;
  activeView?: AgentView;
  isGroupChat: boolean;
  onOpenGroupChat?: () => void;
  availableViews: AgentView[];
  onOpenView: (view: AgentView) => void;
  onReturnToConversation?: () => void;
  onOpenSettings: () => void;
  settingsOpen: boolean;
}

const viewLabels = {
  graph: 'chat.headerActions.graph',
  timers: 'timers.title',
  pushMessages: 'pushMessages.title',
  stats: 'stats.topbarTooltip',
} satisfies Record<AgentView, string>;

const viewOrder: AgentView[] = ['graph', 'timers', 'pushMessages', 'stats'];

function loadCollapsedPreference(): boolean | null {
  try {
    const stored = localStorage.getItem(COLLAPSED_STORAGE_KEY);
    if (stored !== null) return stored === 'true';
  } catch { /* storage unavailable */ }
  return null;
}

function NavigationDrawer({ children, drawer, menuButton, onClose }: {
  children: ReactNode;
  drawer: RefObject<HTMLDialogElement | null>;
  menuButton: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const pressedBackdrop = useRef(false);
  const label = t('chat.headerActions.openNavigation');

  return (
    <>
      <button
        ref={menuButton}
        type="button"
        className="app-sidebar-icon-button app-sidebar-menu"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-controls={drawerId}
        aria-expanded={open}
        onClick={() => {
          drawer.current?.showModal();
          setOpen(true);
        }}
      >
        <SidebarIcon name="menu" />
      </button>
      <dialog
        id={drawerId}
        ref={drawer}
        className="app-sidebar-drawer"
        aria-label={t('chat.headerActions.navigation')}
        data-testid="app-sidebar"
        onKeyDown={event => {
          if (event.key === 'Escape') event.stopPropagation();
        }}
        onCancel={event => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          onClose();
        }}
        onClose={() => setOpen(!!drawer.current?.open)}
        onPointerDown={event => { pressedBackdrop.current = event.target === event.currentTarget; }}
        onClick={event => {
          if (pressedBackdrop.current && event.target === event.currentTarget) onClose();
          pressedBackdrop.current = false;
        }}
      >
        {children}
      </dialog>
    </>
  );
}

export function AppSidebar({
  children, activeView, isGroupChat, onOpenGroupChat, availableViews, onOpenView, onReturnToConversation,
  onOpenSettings, settingsOpen,
}: AppSidebarProps) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const canManageSystem = principal?.permissions.includes('system.manage') ?? false;
  const isDrawer = useIsMobile(960);
  const compactViewport = useIsMobile(1120);
  const [collapsedPreference, setCollapsedPreference] = useState(loadCollapsedPreference);
  const [toolActions, setToolActions] = useState<SidebarToolActions>();
  const [jobListCache, setJobListCache] = useState<JobListCache>();
  const drawer = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const restart = useWebRestart();
  const collapsed = !isDrawer && (collapsedPreference ?? compactViewport);
  const navigationLabel = t('chat.headerActions.navigation');
  const closeDrawer = useCallback(() => {
    if (drawer.current?.open) {
      drawer.current.close();
      menuButton.current?.focus({ preventScroll: true });
    }
  }, []);
  const sidebar = useMemo(() => ({ closeDrawer, setToolActions, setJobListCache }), [closeDrawer]);

  const toggleCollapsed = () => {
    setCollapsedPreference(!collapsed);
    try { localStorage.setItem(COLLAPSED_STORAGE_KEY, String(!collapsed)); } catch { /* storage unavailable */ }
  };

  const toggleLabel = t(isDrawer ? 'chat.headerActions.closeNavigation'
    : collapsed ? 'chat.headerActions.expandNavigation' : 'chat.headerActions.collapseNavigation');
  const content = (
    <div className="app-sidebar-inner" data-collapsed={collapsed || undefined}>
      <div className="app-sidebar-header">
        <div className="app-sidebar-brand">
          <span className="app-sidebar-mark"><SidebarIcon name="sophia" /></span>
          <span>Sophia</span>
        </div>
        <button type="button" className="app-sidebar-icon-button" aria-label={toggleLabel} title={toggleLabel}
          onClick={isDrawer ? closeDrawer : toggleCollapsed}>
          <SidebarIcon name={isDrawer ? 'close' : 'panel'} />
        </button>
      </div>
      <div className="app-sidebar-scroll">
        <nav className="app-sidebar-pages" aria-label={navigationLabel}>
          {onOpenGroupChat && (
            <SidebarButton icon="chat" label={t('groupChat.title')} onClick={onOpenGroupChat}
              aria-current={isGroupChat ? 'page' : undefined} />
          )}
          {viewOrder.filter(view => availableViews.includes(view)).map(view => (
            <SidebarButton key={view} icon={view} label={t(viewLabels[view])}
              onClick={() => onOpenView(view)} aria-current={activeView === view ? 'page' : undefined} />
          ))}
        </nav>
        <SidebarTools {...toolActions} />
        {onReturnToConversation && (
          <div className="app-sidebar-return">
            <SidebarButton icon="back" label={t('chat.headerActions.backToChat')} onClick={onReturnToConversation} />
          </div>
        )}
      </div>
      <SidebarBuildTime />
      <div className="app-sidebar-footer">
        <ConnectionIndicator cache={jobListCache} />
        {canManageSystem && (
          <SidebarButton icon="restart" label={t(restart.restarting ? 'system.restartWebRunning' : 'system.restartWeb')}
            onClick={() => restart.setConfirmOpen(true)} disabled={restart.restarting}
            aria-busy={restart.restarting} aria-haspopup="dialog" />
        )}
        <SidebarButton icon="settings" label={t('chat.headerActions.settings')} onClick={onOpenSettings}
          aria-haspopup="dialog" aria-expanded={settingsOpen} data-testid="settings-open-button" />
      </div>
    </div>
  );

  return (
    <SidebarContext.Provider value={sidebar}>
      <div className={`app-layout${isDrawer ? ' app-layout--navigation-drawer' : ''}`}>
        {isDrawer ? (
          <NavigationDrawer drawer={drawer} menuButton={menuButton} onClose={closeDrawer}>{content}</NavigationDrawer>
        ) : (
          <aside className="app-sidebar" data-collapsed={collapsed || undefined} data-testid="app-sidebar">
            {content}
          </aside>
        )}
        {children}
        {canManageSystem && restart.confirmOpen && (
          <ConfirmDialog
            className="restart-web-dialog"
            title={t('system.restartWebConfirmTitle')}
            message={
              <>
                <p>{t('system.restartWebConfirmMessage')}</p>
                <p className="restart-web-dialog-notice">{t('system.restartWebConnectionNotice')}</p>
              </>
            }
            cancelLabel={t('system.restartWebCancel')}
            confirmLabel={t('system.restartWebConfirm')}
            onClose={() => restart.setConfirmOpen(false)}
            onConfirm={restart.handleRestart}
          />
        )}
      </div>
    </SidebarContext.Provider>
  );
}
