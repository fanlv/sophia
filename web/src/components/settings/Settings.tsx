import { lazy, Suspense, useState, useEffect, useId, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { setAuthPrincipal, useAuthPrincipal } from '../../auth';
import { useConfirmation, useDiscardConfirmation } from '../../contexts/Confirmation';
import { PanelDialog } from '../PanelDialog';
import { SettingsSubTabs } from './SettingsSubTabs';
import '../FormControls.css';
import '../TimerControls.css';
import './Settings.css';

const SettingsPanel = lazy(() =>
  import('./SettingsPanel').then((module) => ({ default: module.SettingsPanel })),
);

interface SettingsCategory {
  key: string;
  labelKey: string;
  icon: string;
  tabs: readonly { key: string; labelKey: string; anyPermissions?: readonly string[] }[];
}

const categoryDefs = [
  {
    key: 'account',
    labelKey: 'settings.categories.account',
    icon: '👤',
    tabs: [
      { key: 'account', labelKey: 'settings.tabs.account' },
      { key: 'general', labelKey: 'settings.general.sectionTitle', anyPermissions: ['config.write'] },
      { key: 'users', labelKey: 'settings.tabs.users', anyPermissions: ['users.read'] },
      { key: 'roles', labelKey: 'settings.tabs.roles', anyPermissions: ['roles.read'] },
    ],
  },
  {
    key: 'ui',
    labelKey: 'settings.categories.ui',
    icon: '🎨',
    tabs: [
      { key: 'ui', labelKey: 'settings.categories.ui' },
    ],
  },
  {
    key: 'notifications',
    labelKey: 'settings.categories.notifications',
    icon: '🔔',
    tabs: [
      { key: 'apns', labelKey: 'settings.tabs.apns', anyPermissions: ['system.manage'] },
      { key: 'lark', labelKey: 'settings.tabs.lark', anyPermissions: ['config.write'] },
      { key: 'wechat', labelKey: 'settings.tabs.wechat', anyPermissions: ['im.manage'] },
      { key: 'shell-notifications', labelKey: 'settings.tabs.shellNotifications', anyPermissions: ['config.write'] },
    ],
  },
  {
    key: 'aiProviders',
    labelKey: 'settings.categories.aiProviders',
    icon: '📦',
    tabs: [
      { key: 'aiProviders', labelKey: 'settings.aiProviders.directory.title', anyPermissions: ['ai-provider.manage'] },
      { key: 'manus-api-key', labelKey: 'settings.tabs.manus', anyPermissions: ['ai-provider.manage'] },
      { key: 'ai-provider-env', labelKey: 'settings.aiProviderManagement.tabs.env', anyPermissions: ['config.read'] },
      { key: 'ai-provider-roles', labelKey: 'settings.aiProviderManagement.tabs.roles', anyPermissions: ['config.read'] },
    ],
  },
  {
    key: 'agent',
    labelKey: 'settings.categories.agent',
    icon: '🗂️',
    tabs: [
      { key: 'agent', labelKey: 'settings.tabs.agent', anyPermissions: ['config.read'] },
      { key: 'project-conventions', labelKey: 'chat.headerActions.instructions', anyPermissions: ['file.read'] },
      { key: 'message-presets', labelKey: 'settings.tabs.messagePresets', anyPermissions: ['config.read', 'message-presets.read'] },
      { key: 'skill', labelKey: 'settings.tabs.skill', anyPermissions: ['skills.read'] },
      { key: 'prompt', labelKey: 'settings.tabs.prompt', anyPermissions: ['config.write'] },
    ],
  },
  {
    key: 'execution-environments',
    labelKey: 'executionEnvironments.title',
    icon: '🖥️',
    tabs: [
      { key: 'execution-environments', labelKey: 'executionEnvironments.title', anyPermissions: ['agent.read', 'config.read', 'system.manage'] },
    ],
  },
  {
    key: 'system',
    labelKey: 'settings.categories.system',
    icon: '⚙️',
    tabs: [
      { key: 'proxy', labelKey: 'settings.proxy.title', anyPermissions: ['system.manage'] },
      { key: 'proxy-routing', labelKey: 'settings.proxy.routingTab', anyPermissions: ['system.manage'] },
      { key: 'storage', labelKey: 'settings.tabs.storage', anyPermissions: ['system.manage'] },
      { key: 'logs', labelKey: 'settings.tabs.logs', anyPermissions: ['logs.manage'] },
    ],
  },
] as const satisfies readonly SettingsCategory[];

export type SettingsTab = (typeof categoryDefs)[number]['tabs'][number]['key'];

interface SettingsProps {
  onClose?: () => void;
  onSettingsChanged?: () => void;
  initialTab?: SettingsTab;
  /** Active agent, used by the Skill tab to scope project-level skills to
   *  the directory aiProviders actually run in. */
  agentId?: string;
}

export function Settings({ onClose, onSettingsChanged, initialTab = 'general', agentId }: SettingsProps) {
  const { t } = useTranslation();
  const discard = useDiscardConfirmation();
  const confirm = useConfirmation();
  const principal = useAuthPrincipal();
  const visibleCategories = useMemo(
    () => categoryDefs.map((category) => ({
      ...category,
      hasSubTabs: category.tabs.length > 1,
      tabs: category.tabs.filter((tab) =>
        !('anyPermissions' in tab) || tab.anyPermissions.some((permission) => principal?.permissions.includes(permission)),
      ),
    })).filter((category) => category.tabs.length > 0),
    [principal],
  );
  const [requestedTab, setRequestedTab] = useState(initialTab);
  const requestedCategory = categoryDefs.find((category) => category.tabs.some((tab) => tab.key === requestedTab));
  const activeCategory = visibleCategories.find((category) => category.key === requestedCategory?.key) ?? visibleCategories[0];
  const activeTab = activeCategory.tabs.find((tab) => tab.key === requestedTab)?.key ?? activeCategory.tabs[0].key;
  const [messagePresetsDirty, setMessagePresetsDirty] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);
  const activeCategoryRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const confirmLeavingTab = async () =>
    activeTab !== 'message-presets' || !messagePresetsDirty || await discard(t('settings.messagePresets.discardConfirm'));

  const requestClose = async () => {
    if (await confirmLeavingTab()) onClose?.();
  };

  const logout = async () => {
    if (accountBusy || !(await confirmLeavingTab())) return;
    if (!(await confirm({
      title: t('auth.logoutTitle'),
      message: t('auth.logoutMessage'),
      confirmLabel: t('auth.logout'),
      destructive: true,
    }))) return;
    setAccountBusy(true);
    setLogoutError('');
    const endpoint = '/api/v1/auth/logout';
    try {
      const response = await fetch(endpoint, { method: 'POST' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}\n${await response.text()}`);
      }
      setAuthPrincipal(null);
      window.location.reload();
    } catch (error) {
      setLogoutError(`POST ${endpoint}\n${error instanceof Error ? error.message : String(error)}`);
      setAccountBusy(false);
    }
  };

  const selectTab = async (tab: SettingsTab) => {
    if (tab !== activeTab && await confirmLeavingTab()) setRequestedTab(tab);
  };

  useEffect(() => {
    if (requestedTab !== activeTab) setRequestedTab(activeTab);
  }, [requestedTab, activeTab]);

  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
    activeCategoryRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    document.getElementById(`${panelId}-${activeTab}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab, panelId]);

  const body = (
    <div className="settings-body">
      <nav className="settings-nav" aria-label={t('settings.title')}>
        {visibleCategories.map((category) => (
          <button
            type="button"
            key={category.key}
            id={`${panelId}-nav-${category.key}`}
            ref={activeCategory.key === category.key ? activeCategoryRef : undefined}
            className={`settings-nav-item ${activeCategory.key === category.key ? 'active' : ''}`}
            onClick={() => {
              if (activeCategory.key !== category.key) selectTab(category.tabs[0].key);
            }}
            aria-current={activeCategory.key === category.key ? 'page' : undefined}
            data-testid="settings-tab"
            data-settings-tab={category.key}
          >
            <span className="settings-nav-icon" aria-hidden="true">{category.icon}</span>
            <span>{t(category.labelKey)}</span>
          </button>
        ))}
      </nav>

      <div className="settings-main">
        {activeCategory.hasSubTabs && (
          <SettingsSubTabs
            activeTab={activeTab}
            ariaLabel={t(activeCategory.labelKey)}
            onSelect={selectTab}
            panelId={panelId}
            tabs={activeCategory.tabs.map((tab) => ({ key: tab.key, label: t(tab.labelKey) }))}
          />
        )}
        <div
          className="settings-content"
          ref={contentRef}
          id={panelId}
          role={activeCategory.hasSubTabs ? 'tabpanel' : 'region'}
          aria-labelledby={activeCategory.hasSubTabs ? `${panelId}-${activeTab}` : `${panelId}-nav-${activeCategory.key}`}
          tabIndex={0}
          data-testid="settings-content"
          data-active-tab={activeTab}
        >
          <Suspense fallback={<div className="settings-content-loading" role="status">{t('common.loading')}</div>}>
            <SettingsPanel
              activeTab={activeTab}
              agentId={agentId}
              accountBusy={accountBusy}
              onAccountBusyChange={setAccountBusy}
              onSettingsChanged={onSettingsChanged}
              onMessagePresetsDirtyChange={setMessagePresetsDirty}
            />
          </Suspense>
        </div>
        {principal && activeTab !== 'message-presets' && (
          <footer className="settings-footer">
            {logoutError && <pre className="settings-logout-error" role="alert">{logoutError}</pre>}
            <button type="button" className="settings-btn settings-btn-danger" disabled={accountBusy} onClick={() => void logout()}>
              {t('auth.logout')}
            </button>
          </footer>
        )}
      </div>
    </div>
  );

  return onClose ? (
    <PanelDialog title={t('settings.title')} onClose={requestClose} testId="settings" className="settings-dialog">
      {body}
    </PanelDialog>
  ) : (
    <main className="panel-dialog settings-dialog settings-page" data-testid="settings-modal">
      <header className="panel-dialog-header">
        <h1 className="panel-dialog-title">{t('settings.title')}</h1>
      </header>
      {body}
    </main>
  );
}
