import { useCallback, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../auth';
import { SidebarContext, type SidebarToolActions } from '../contexts/Sidebar';
import { useIsMobile } from '../hooks/useIsMobile';
import type { JobListCache } from '../hooks/useJobList';
import { sessionFavoriteKey, type SessionFavorites } from '../hooks/useSessionFavorites';
import { jobListEntryUrl, type AgentView } from '../utils/appRoute';
import { ConfirmDialog } from './ConfirmDialog';
import { ConnectionIndicator, SidebarBuildTime } from './ConnectionIndicator';
import { ErrorDisclosure } from './ErrorDisclosure';
import { RefreshButton } from './RefreshButton';
import { SidebarButton, SidebarIcon, SidebarTools } from './SidebarControls';
import { SophiaLogo } from './SophiaLogo';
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
  logoUrl: string;
  activeView?: AgentView;
  isGroupChat: boolean;
  onOpenGroupChat?: () => void;
  availableViews: AgentView[];
  onOpenView: (view: AgentView) => void;
  onReturnToConversation?: () => void;
  onOpenSettings: () => void;
  settingsOpen: boolean;
  sessionFavorites?: SessionFavorites;
  onOpenFavorite: (jobId: string, agentId?: string, sessionId?: string) => void;
}

const viewLabels = {
  graph: 'chat.headerActions.graph',
  timers: 'timers.title',
  stats: 'stats.topbarTooltip',
} satisfies Record<AgentView, string>;

const viewOrder: AgentView[] = ['graph', 'timers', 'stats'];

function loadCollapsedPreference(): boolean | null {
  try {
    const stored = localStorage.getItem(COLLAPSED_STORAGE_KEY);
    if (stored !== null) return stored === 'true';
  } catch { /* storage unavailable */ }
  return null;
}

function NavigationDrawer({ children, drawer, menuButton, onOpen, onClose }: {
  children: ReactNode;
  drawer: RefObject<HTMLDialogElement | null>;
  menuButton: RefObject<HTMLButtonElement | null>;
  onOpen?: () => void;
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
          onOpen?.();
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

function SidebarFavorites({ collapsed, expandSidebar, closeDrawer, favorites, onOpenFavorite }: {
  collapsed: boolean;
  expandSidebar: () => void;
  closeDrawer: () => void;
  favorites: SessionFavorites;
  onOpenFavorite: AppSidebarProps['onOpenFavorite'];
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const [actionError, setActionError] = useState('');
  const listId = useId();
  const visible = expanded && !collapsed;
  const label = t('sessionFavorites.title');
  const removeLabel = t('sessionFavorites.remove');
  const error = actionError || favorites.error;
  const items = favorites.items;

  return (
    <section className="app-sidebar-favorites" aria-label={label}>
      <SidebarButton icon="favorite" label={label} keepDrawerOpen aria-expanded={visible} aria-controls={listId}
        onClick={() => {
          if (collapsed) expandSidebar();
          setExpanded(!visible);
          if (!visible) void favorites.refresh();
        }} />
      <div id={listId} hidden={!visible}>
        {error && <div className="app-sidebar-favorites-error" role="alert">
          <ErrorDisclosure title={t(actionError ? 'sessionFavorites.updateFailed' : 'sessionFavorites.loadFailed')} detail={error} />
          <RefreshButton label={t('common.retry')} showLabel compact loading={favorites.refreshing}
            disabled={favorites.refreshing || favorites.updating}
            onClick={async () => {
              await favorites.refresh();
              setActionError(current => current === actionError ? '' : current);
            }} />
        </div>}
        {items?.length ? (
          <ul className="app-sidebar-favorites-list">
            {items.map(favorite => {
              const title = favorite.title.trim() || t('groupChat.runningSessions.untitled');
              const sessionId = favorite.mode === 'graph' ? favorite.sessionId : undefined;
              return (
                <li key={sessionFavoriteKey(favorite)} className="app-sidebar-favorite">
                  <a className="app-sidebar-favorite-link" href={jobListEntryUrl(favorite.jobId, sessionId).href}
                    title={[title, favorite.agentName].filter(Boolean).join(' · ')}
                    onClick={event => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      closeDrawer();
                      onOpenFavorite(favorite.jobId, favorite.agentId, sessionId);
                    }}>{title}</a>
                  <button type="button" className="app-sidebar-icon-button app-sidebar-favorite-remove"
                    title={removeLabel} aria-label={t('sessionFavorites.removeNamed', { title })} disabled={favorites.updating}
                    onClick={() => {
                      setActionError('');
                      void favorites.setFavorite(favorite, false).catch(err => setActionError(String(err)));
                    }}>
                    <SidebarIcon name="favorite" size={14} filled />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : !error && <p className="app-sidebar-favorites-status" role="status">
          {t(items ? 'sessionFavorites.empty' : 'common.loading')}
        </p>}
      </div>
    </section>
  );
}

export function AppSidebar({
  children, logoUrl, activeView, isGroupChat, onOpenGroupChat, availableViews, onOpenView, onReturnToConversation,
  onOpenSettings, settingsOpen, sessionFavorites, onOpenFavorite,
}: AppSidebarProps) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const canManageSystem = principal?.permissions.includes('system.manage') ?? false;
  const isDrawer = useIsMobile(960);
  const compactViewport = useIsMobile(1120);
  const [collapsedPreference, setCollapsedPreference] = useState(loadCollapsedPreference);
  const [toolActions, setToolActions] = useState<SidebarToolActions>();
  const [jobListCache, setActiveJobListCache] = useState<JobListCache>();
  const [lastSuccessfulSyncAt, setLastSuccessfulSyncAt] = useState<number | null>(null);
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
  const setJobListCache = useCallback((cache: JobListCache | undefined) => {
    setActiveJobListCache(cache);
    const syncedAt = cache?.lastSuccessfulSyncAt;
    if (syncedAt != null) {
      setLastSuccessfulSyncAt(previous => Math.max(previous ?? syncedAt, syncedAt));
    }
  }, []);
  const sidebar = useMemo(() => ({ closeDrawer, setToolActions, setJobListCache }), [closeDrawer, setJobListCache]);

  const toggleCollapsed = () => {
    setCollapsedPreference(!collapsed);
    try { localStorage.setItem(COLLAPSED_STORAGE_KEY, String(!collapsed)); } catch { /* storage unavailable */ }
  };

  const toggleLabel = t(isDrawer ? 'chat.headerActions.closeNavigation'
    : collapsed ? 'chat.headerActions.expandNavigation' : 'chat.headerActions.collapseNavigation');
  const compactView = isGroupChat ? toolActions?.compactView : undefined;
  const compactViewLabel = t('groupChat.compact.toggle');
  const settingsLabel = t('chat.headerActions.settings');
  const showsMobileSettings = isDrawer && isGroupChat;
  const content = (
    <div className="app-sidebar-inner" data-collapsed={collapsed || undefined}>
      <div className="app-sidebar-header">
        <div className="app-sidebar-brand">
          <SophiaLogo className="app-sidebar-mark" src={logoUrl} />
          <span>Sophia</span>
        </div>
        <button type="button" className="app-sidebar-icon-button" aria-label={toggleLabel} title={toggleLabel}
          onClick={isDrawer ? closeDrawer : toggleCollapsed}>
          <SidebarIcon name={isDrawer ? 'close' : 'panel'} />
        </button>
      </div>
      <div className="app-sidebar-scroll">
        <nav className="app-sidebar-pages" aria-label={navigationLabel}>
          {(onOpenGroupChat || compactView) && <div className="app-sidebar-home-controls">
            {onOpenGroupChat && <SidebarButton icon="chat" label={t('groupChat.title')} onClick={onOpenGroupChat}
              aria-current={isGroupChat ? 'page' : undefined} />}
            {compactView && (
              <button type="button" className="app-sidebar-icon-button app-sidebar-compact-view"
                aria-label={compactViewLabel} title={compactViewLabel} aria-pressed={compactView.pressed}
                onClick={() => {
                  compactView.onClick();
                  closeDrawer();
                }}>
                <SidebarIcon name="compact" />
              </button>
            )}
          </div>}
          {viewOrder.filter(view => availableViews.includes(view)).map(view => (
            <SidebarButton key={view} icon={view} label={t(viewLabels[view])}
              onClick={() => onOpenView(view)} aria-current={activeView === view ? 'page' : undefined} />
          ))}
        </nav>
        <SidebarTools {...toolActions} />
        {sessionFavorites && <SidebarFavorites collapsed={collapsed} expandSidebar={toggleCollapsed}
          closeDrawer={closeDrawer} favorites={sessionFavorites} onOpenFavorite={onOpenFavorite} />}
        {onReturnToConversation && (
          <div className="app-sidebar-return">
            <SidebarButton icon="back" label={t('chat.headerActions.backToChat')} onClick={onReturnToConversation} />
          </div>
        )}
      </div>
      <SidebarBuildTime />
      <div className="app-sidebar-footer">
        <ConnectionIndicator cache={jobListCache} lastSuccessfulSyncAt={lastSuccessfulSyncAt} />
        {canManageSystem && (
          <SidebarButton icon="restart" label={t(restart.restarting ? 'system.restartWebRunning' : 'system.restartWeb')}
            onClick={() => restart.setConfirmOpen(true)} disabled={restart.restarting}
            aria-busy={restart.restarting} aria-haspopup="dialog" />
        )}
        {!showsMobileSettings && (
          <SidebarButton icon="settings" label={settingsLabel} onClick={onOpenSettings}
            aria-haspopup="dialog" aria-expanded={settingsOpen} data-testid="settings-open-button" />
        )}
      </div>
    </div>
  );

  return (
    <SidebarContext.Provider value={sidebar}>
      <div className={`app-layout${isDrawer ? ' app-layout--navigation-drawer' : ''}`}>
        {isDrawer ? (
          <NavigationDrawer drawer={drawer} menuButton={menuButton} onClose={closeDrawer} onOpen={sessionFavorites?.refresh}>
            {content}
          </NavigationDrawer>
        ) : (
          <aside className="app-sidebar" data-collapsed={collapsed || undefined} data-testid="app-sidebar">
            {content}
          </aside>
        )}
        {showsMobileSettings && (
          <button type="button" className="app-sidebar-icon-button app-sidebar-mobile-settings" aria-label={settingsLabel} title={settingsLabel}
            aria-haspopup="dialog" aria-expanded={settingsOpen} data-testid="settings-open-button" onClick={onOpenSettings}>
            <SidebarIcon name="settings" />
          </button>
        )}
        {children}
        {canManageSystem && restart.confirmOpen && (
          <ConfirmDialog
            title={t('system.restartWebConfirmTitle')}
            message={t('system.restartWebConfirmMessage')}
            notice={t('system.restartWebConnectionNotice')}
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
