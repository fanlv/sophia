import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useGitBranch } from '../hooks/useGitBranch';
import type { AgentSummary, JobAgentIdentity } from '../types';
import { agentColor } from '../utils/agent';
import { copyToClipboard } from '../utils/clipboard';
import { showToast } from '../utils/toast';
import { AgentAvatar } from './AgentAvatar';

interface JobAgentControlProps {
  agent?: JobAgentIdentity | null;
  agentId?: string;
  name: string;
  workdir: string;
  environmentId?: string;
  jobId?: string;
  canReadFiles: boolean;
  agents: AgentSummary[];
  onSwitchAgent?: (agent: AgentSummary) => void;
}

export function JobAgentControl({ agent, agentId, name, workdir, environmentId, jobId, canReadFiles, agents, onSwitchAgent }: JobAgentControlProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const gitBranch = useGitBranch(workdir, canReadFiles, environmentId, jobId);
  const canSwitchAgent = !!onSwitchAgent && agents.length > 0;
  const label = agent?.deleted ? `${name} · ${t('settings.agent.deletedBadge')}` : name;

  useLayoutEffect(() => {
    const anchor = trigger.current;
    const menu = panel.current;
    if (!open || !anchor || !menu) return;

    const positionMenu = () => {
      const bounds = anchor.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(bounds.left, window.innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${bounds.bottom + 4}px`;
      menu.style.maxHeight = `${Math.min(320, window.innerHeight - bounds.bottom - 12)}px`;
    };
    const closeOnOutside = (event: Event) => {
      if (event.target instanceof Node && !anchor.contains(event.target) && !menu.contains(event.target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      anchor.focus();
    };

    positionMenu();
    (menu.querySelector<HTMLButtonElement>('button.active') ?? menu.querySelector('button'))?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('focusin', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    window.addEventListener('resize', positionMenu);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('focusin', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('resize', positionMenu);
    };
  }, [open]);

  const identity = (
    <>
      <AgentAvatar name={name} avatarUrl={agent?.avatarUrl} color={agent?.color || agentColor(agentId)} size={26} />
      <span className="header-agent-name">{label}</span>
    </>
  );
  if (!canSwitchAgent && !workdir) return <span className="header-agent-identity" title={label}>{identity}</span>;

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="header-agent-identity header-agent-button"
        data-testid="job-agent-control"
        data-agent-id={agentId || ''}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={canSwitchAgent ? t('chat.switchAgent') : workdir}
        onClick={() => setOpen(!open)}
      >
        {identity}
        <span className="dropdown-chevron" aria-hidden="true" />
      </button>
      {open && createPortal(
        <div ref={panel} id={panelId} className="workdir-switch-dropdown job-agent-panel" data-testid="agent-switch-dropdown">
          {workdir && (
            <div className="job-agent-workdir">
              <code className="job-agent-path">{workdir}</code>
              {gitBranch && <span className="workdir-branch" title={`git: ${gitBranch}`}>
                <span className="workdir-branch-name">{gitBranch}</span>
              </span>}
              <button type="button" className="workdir-copy" aria-label={t('chat.copyWorkdir')} title={t('chat.copyWorkdir')}
                onClick={() => void copyToClipboard(workdir).then(() => showToast(t('chat.copiedPath') + workdir)).catch(() => showToast(t('chat.copyFailed')))}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                </svg>
              </button>
            </div>
          )}
          {canSwitchAgent && agents.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`workdir-switch-item${item.id === agentId ? ' active' : ''}`}
              data-testid="agent-switch-item"
              data-agent-id={item.id}
              aria-current={item.id === agentId || undefined}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                if (item.id !== agentId) onSwitchAgent?.(item);
              }}
              title={item.workdir}
            >
              <span className="workdir-switch-item-color" style={{ backgroundColor: agentColor(item) }} />
              <span className="workdir-switch-item-title">{item.title || item.id}</span>
              <span className="workdir-switch-item-path">{item.workdir}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
