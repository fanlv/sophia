import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../auth';
import { useConnectionStatus } from '../contexts/ConnectionStatus';
import type { JobListCache } from '../hooks/useJobList';
import type { TerminalTarget } from '../types/terminal';
import { AgentInstructionsEditor } from './AgentInstructionsEditor';
import { BackButton } from './BackButton';
import { ConnectionIndicator } from './ConnectionIndicator';
import { FileBrowser } from './FileBrowser';
import { SidebarTools } from './SidebarControls';
import { TerminalDialog } from './TerminalDialog';
import './JobChat.css';
import './HomeHeader.css';

interface HomeHeaderProps {
  agentTitle?: string;
  agentPicker?: {
    onOpen: () => void;
    panelId?: string;
    disabled: boolean;
  };
  workdir?: string;
  homeFileBrowserRoot?: string | null;
  instructionsWorkdir?: string;
  terminalTarget?: TerminalTarget;
  refreshKey?: number;
  jobListCache?: JobListCache;
  viewTitle?: string;
  onBack?: () => void;
  backLabel?: string;
  onOpenTaskList?: () => void;
}

async function fetchUserAvatar(): Promise<string> {
  try {
    const res = await fetch('/api/v1/config/settings/get');
    const data = await res.json().catch(() => null);
    if (data?.code === 0 && data.settings) return data.settings.avatar_url || '';
  } catch (err) {
    console.error('Failed to fetch user settings:', err);
  }
  return '';
}

export function HomeHeader({
  agentTitle,
  agentPicker,
  workdir = '',
  homeFileBrowserRoot,
  instructionsWorkdir = workdir,
  terminalTarget,
  refreshKey,
  jobListCache,
  viewTitle,
  onBack,
  backLabel,
  onOpenTaskList,
}: HomeHeaderProps) {
  const principal = useAuthPrincipal();
  const canReadConfig = principal?.permissions.includes('config.read') ?? false;
  const canReadFiles = principal?.permissions.includes('file.read') ?? false;
  const canWriteFiles = principal?.permissions.includes('file.write') ?? false;
  const canOpenTerminal = principal?.permissions.includes('terminal.open') ?? false;
  const { buildTime } = useConnectionStatus();
  const { t, i18n } = useTranslation();
  const [userAvatarUrl, setUserAvatarUrl] = useState('');
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
  const [instructionsTarget, setInstructionsTarget] = useState('');
  const [openedTerminal, setOpenedTerminal] = useState<TerminalTarget | null>(null);
  const terminalAgentId = terminalTarget?.agentId;
  const terminalJobId = terminalTarget?.jobId;
  const isHome = !viewTitle;
  const fileBrowserStorageKey = homeFileBrowserRoot !== undefined && principal
    ? `quartet:lastHomeFileDirectory:${principal.user.id}`
    : undefined;

  useEffect(() => setOpenedTerminal(null), [terminalAgentId, terminalJobId]);

  useEffect(() => {
    if (!isHome || !canReadConfig) {
      setUserAvatarUrl('');
      return;
    }
    let cancelled = false;
    void fetchUserAvatar().then(avatarUrl => {
      if (!cancelled) setUserAvatarUrl(avatarUrl);
    });
    return () => { cancelled = true; };
  }, [canReadConfig, isHome, refreshKey]);

  const localizedBuildTime = useMemo(() => {
    if (!buildTime || buildTime === 'unknown') return { full: '', compact: '' };
    const parsed = new Date(buildTime);
    if (Number.isNaN(parsed.getTime())) return { full: buildTime, compact: buildTime };
    const locale = i18n.resolvedLanguage || i18n.language;
    return {
      full: new Intl.DateTimeFormat(locale, {
        dateStyle: 'short',
        timeStyle: 'medium',
      }).format(parsed),
      compact: new Intl.DateTimeFormat(locale, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(parsed),
    };
  }, [buildTime, i18n.language, i18n.resolvedLanguage]);

  return (
    <>
      <header className="chatbot-header home-header" data-testid={isHome ? 'home-header' : 'home-navigation'}>
        <div className="header-left">
          {onBack && <BackButton label={backLabel ?? t('chat.headerActions.home')} onClick={onBack} />}
          {isHome && userAvatarUrl && (
            <img src={userAvatarUrl} alt="" className="header-user-avatar" referrerPolicy="no-referrer" />
          )}
          <h1 className={isHome ? 'home-header-title home-header-title--agent' : 'home-header-title'} title={agentTitle}>
            {agentPicker ? (
              <button
                type="button"
                className="home-header-agent-button"
                onClick={agentPicker.onOpen}
                disabled={agentPicker.disabled}
                aria-expanded={!!agentPicker.panelId}
                aria-controls={agentPicker.panelId}
                title={t('groupChat.selectAgent')}
              >
                <span>{agentTitle || 'Sophia'}</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            ) : viewTitle || agentTitle || 'Sophia'}
          </h1>
          <ConnectionIndicator cache={jobListCache} />
        </div>
        {isHome && localizedBuildTime.full && (
          <span className="home-build-time" title={`${t('home.buildTime')}: ${buildTime}`} data-testid="home-build-time">
            <span className="home-build-time-full">{t('home.buildTimeValue', { time: localizedBuildTime.full })}</span>
            <span className="home-build-time-compact">{localizedBuildTime.compact}</span>
          </span>
        )}
      </header>

      <SidebarTools
        onOpenTaskList={onOpenTaskList}
        onOpenTerminal={canOpenTerminal && terminalTarget ? () => setOpenedTerminal(terminalTarget) : undefined}
        files={canReadFiles ? {
          onClick: () => setFileBrowserOpen(open => !open),
          open: fileBrowserOpen,
          disabled: homeFileBrowserRoot === null,
          title: t('fileBrowser.browseDirectory'),
        } : undefined}
        instructions={canWriteFiles ? {
          onClick: () => setInstructionsTarget(instructionsWorkdir),
          open: !!instructionsTarget,
          disabled: !instructionsWorkdir,
          title: t(instructionsWorkdir ? 'chat.headerActions.instructions' : 'settings.agent.noWorkdir'),
        } : undefined}
      />

      {canOpenTerminal && openedTerminal &&
        openedTerminal.agentId === terminalAgentId && openedTerminal.jobId === terminalJobId && (
          <TerminalDialog target={openedTerminal} workdir={openedTerminal.workdir} onClose={() => setOpenedTerminal(null)} />
        )}
      {canReadFiles && fileBrowserOpen && homeFileBrowserRoot !== null && createPortal(
        <FileBrowser
          rootPath={homeFileBrowserRoot ?? workdir}
          directoryStorageKey={fileBrowserStorageKey}
          onClose={() => setFileBrowserOpen(false)}
        />,
        document.body,
      )}
      {canWriteFiles && instructionsTarget && createPortal(
        <AgentInstructionsEditor
          workdir={instructionsTarget}
          file={isHome ? 'AGENTS.md' : undefined}
          onClose={() => setInstructionsTarget('')}
        />,
        document.body,
      )}
    </>
  );
}
