import { useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../auth';
import { SidebarContext } from '../contexts/Sidebar';
import type { JobListCache } from '../hooks/useJobList';
import type { AgentSummary } from '../types';
import type { TerminalTarget } from '../types/terminal';
import { AgentAvatar } from './AgentAvatar';
import { AgentInstructionsEditor } from './AgentInstructionsEditor';
import { FileBrowser } from './FileBrowser';
import { SidebarToolRegistration } from './SidebarControls';
import { TerminalDialog } from './TerminalDialog';
import './JobChat.css';
import './HomeHeader.css';

interface HomeHeaderProps {
  agentTitle?: string;
  agentAvatarUrl?: string;
  agents?: readonly AgentSummary[];
  showTitle?: boolean;
  workdir?: string;
  homeFileBrowserRoot?: string | null;
  instructionsWorkdir?: string;
  environmentId?: string;
  terminalTarget?: TerminalTarget;
  refreshKey?: number;
  jobListCache?: JobListCache;
  viewTitle?: string;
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
  agentAvatarUrl,
  agents,
  showTitle = true,
  workdir = '',
  homeFileBrowserRoot,
  instructionsWorkdir = workdir,
  environmentId,
  terminalTarget,
  refreshKey,
  jobListCache,
  viewTitle,
  onOpenTaskList,
}: HomeHeaderProps) {
  const principal = useAuthPrincipal();
  const canReadConfig = principal?.permissions.includes('config.read') ?? false;
  const canReadFiles = principal?.permissions.includes('file.read') ?? false;
  const hasInstructionsDirectory = !!instructionsWorkdir.trim() || !!agents?.some(agent => agent.workdir.trim());
  const canOpenTerminal = principal?.permissions.includes('terminal.open') ?? false;
  const setJobListCache = useContext(SidebarContext)?.setJobListCache;
  const { status: cacheStatus, lastError: cacheError } = jobListCache ?? {};
  const { t } = useTranslation();
  const [userAvatarUrl, setUserAvatarUrl] = useState('');
  const [fileTarget, setFileTarget] = useState<{ path: string; environmentId?: string; jobId?: string }>();
  const [instructionsTarget, setInstructionsTarget] = useState<{ path: string; environmentId?: string; jobId?: string }>();
  const [openedTerminal, setOpenedTerminal] = useState<TerminalTarget | null>(null);
  const terminalJobId = terminalTarget?.jobId;
  const isHome = !viewTitle;
  const showUserAvatar = showTitle && isHome && !agentAvatarUrl && canReadConfig;

  useEffect(() => {
    if (!setJobListCache || !cacheStatus) return;
    setJobListCache({ status: cacheStatus, lastError: cacheError ?? null });
    return () => setJobListCache(undefined);
  }, [setJobListCache, cacheStatus, cacheError]);

  useEffect(() => {
    if (!showUserAvatar) {
      setUserAvatarUrl('');
      return;
    }
    let cancelled = false;
    void fetchUserAvatar().then(avatarUrl => {
      if (!cancelled) setUserAvatarUrl(avatarUrl);
    });
    return () => { cancelled = true; };
  }, [showUserAvatar, refreshKey]);

  return (
    <>
      {showTitle && (
        <header
          className={`chatbot-header home-header${isHome ? '' : ' home-header--view'}`}
          data-testid={isHome ? 'home-header' : 'home-navigation'}
        >
          <div className="header-left">
            {isHome && agentAvatarUrl ? (
              <AgentAvatar name={agentTitle || ''} avatarUrl={agentAvatarUrl} size={26} />
            ) : showUserAvatar && userAvatarUrl && (
              <img src={userAvatarUrl} alt="" className="header-user-avatar" referrerPolicy="no-referrer" />
            )}
            <h1 className={isHome ? 'home-header-title home-header-title--agent' : 'home-header-title'} title={agentTitle}>
              {viewTitle || agentTitle || 'Sophia'}
            </h1>
          </div>
        </header>
      )}

      <SidebarToolRegistration
        onOpenTaskList={onOpenTaskList}
        onOpenTerminal={canOpenTerminal && terminalTarget ? () => {
          const terminalEnvironmentId = terminalTarget.environmentId || environmentId;
          setOpenedTerminal(terminalEnvironmentId ? { ...terminalTarget, environmentId: terminalEnvironmentId } : terminalTarget);
        } : undefined}
        files={canReadFiles ? {
          onClick: () => setFileTarget(target => target ? undefined : { path: homeFileBrowserRoot ?? workdir, environmentId, jobId: terminalJobId }),
          open: !!fileTarget,
          disabled: homeFileBrowserRoot === null,
          title: t('fileBrowser.browseDirectory'),
        } : undefined}
        instructions={canReadFiles ? {
          onClick: () => setInstructionsTarget({ path: instructionsWorkdir, environmentId, jobId: terminalJobId }),
          open: !!instructionsTarget,
          disabled: !hasInstructionsDirectory,
          title: t(hasInstructionsDirectory ? 'chat.headerActions.instructions' : 'settings.agent.noWorkdir'),
        } : undefined}
      />

      {canOpenTerminal && openedTerminal && (
          <TerminalDialog target={openedTerminal} workdir={openedTerminal.workdir} onClose={() => setOpenedTerminal(null)} />
        )}
      {canReadFiles && fileTarget && createPortal(
        <FileBrowser
          rootPath={fileTarget.path}
          environmentId={fileTarget.environmentId}
          jobId={fileTarget.jobId}
          remembersHomeDirectory={homeFileBrowserRoot !== undefined && !fileTarget.jobId}
          onClose={() => setFileTarget(undefined)}
        />,
        document.body,
      )}
      {canReadFiles && instructionsTarget && createPortal(
        <AgentInstructionsEditor
          workdir={instructionsTarget.path}
          agents={agents}
          environmentId={instructionsTarget.environmentId}
          jobId={instructionsTarget.jobId}
          file={isHome ? 'AGENTS.md' : undefined}
          onClose={() => setInstructionsTarget(undefined)}
        />,
        document.body,
      )}
    </>
  );
}
