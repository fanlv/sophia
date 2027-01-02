import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Layers, LoaderCircle, Pause, Reply, Terminal, X } from 'lucide-react';
import type { GraphSessionEntry } from '../hooks/useJobChat';
import { AIProviderIdentityIcon } from './AIProviderIdentityIcon';
import { formatDuration } from './DurationBadge';
import type { IconShareInfo } from '../utils/url';
import './JobSessionBar.css';

interface SessionIdentity {
  displayName?: string;
  iconUrl?: string;
  modelName?: string;
  isShell?: boolean;
}

interface SessionSelectionProps {
  selected?: string;
  resolveProvider: (id: string) => SessionIdentity;
  loadLabel: (id: string) => Promise<void>;
  shareInfo?: IconShareInfo;
  disabled?: boolean;
}

type JobSessionBarProps = SessionSelectionProps & (
  | { ids: string[]; runningId?: string; onSelect: (id?: string) => void; graphSessions?: never; graphStatus?: never }
  | { graphSessions: GraphSessionEntry[]; graphStatus: string; onSelect: (id: string) => void; ids?: never; runningId?: never }
);

interface GraphSessionGroup {
  isShell: boolean;
  status: GraphSessionEntry['status'];
  rounds: number;
  durationMs: number;
}

const graphSessionStatuses = {
  completed: { priority: 0, icon: Check, label: 'graph.status.completed' },
  interrupted: { priority: 1, icon: Pause, label: 'graph.runInspector.instanceStatus.interrupted' },
  failed: { priority: 2, icon: X, label: 'graph.status.failed' },
  running: { priority: 3, icon: LoaderCircle, label: 'graph.status.running' },
} as const;

function SessionButton({ id, selected, runningId, graphSession, onSelect, resolveProvider, loadLabel, shareInfo, disabled }:
  SessionSelectionProps & { id: string; onSelect: (id: string) => void; runningId?: string; graphSession?: GraphSessionGroup }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  const status = graphSession?.status;
  const [label, setLabel] = useState<{ status?: GraphSessionEntry['status']; error?: string }>();
  const provider = resolveProvider(id);
  const isShell = graphSession?.isShell || provider.isShell;
  const name = isShell ? 'Shell' : provider.displayName || 'Session';
  const active = id === selected;
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, name]);

  // Unvisited sessions may be many Job history pages away. Read only enough
  // to identify each visible tab. The short ID remains usable on failure.
  useEffect(() => {
    const button = ref.current;
    if (!button || isShell || provider.displayName || active || (label && label.status === status)) return;
    let cancelled = false;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void loadLabel(id).then(() => {
        if (!cancelled) setLabel({ status });
      }, error => {
        if (!cancelled) setLabel({ status, error: String(error) });
      });
    });
    observer.observe(button);
    return () => { cancelled = true; observer.disconnect(); };
  }, [id, active, isShell, loadLabel, provider.displayName, label, status]);

  const statusInfo = status ? graphSessionStatuses[status] : undefined;
  const StatusIcon = statusInfo?.icon;
  const statusLabel = statusInfo && t(statusInfo.label);
  const detail = graphSession && [
    statusLabel,
    t('graph.sessionBar.rounds', { count: graphSession.rounds }),
    graphSession.durationMs > 0 && t('graph.sessionBar.duration', { value: formatDuration(graphSession.durationMs) }),
  ].filter(Boolean).join(' · ');
  const title = [isShell ? name : provider.displayName, provider.modelName, t('chat.sessionIdTooltip', { id }), detail,
    !isShell && !provider.displayName && label?.error].filter(Boolean).join('\n');
  return <button type="button" className="job-session-option" ref={ref} data-session-id={id}
    data-testid={graphSession && 'graph-session-item'} data-session-status={status}
    aria-pressed={active} disabled={disabled} onClick={() => onSelect(id)} title={title}>
    <span className="job-session-label">
      {isShell ? <Terminal size={16} aria-hidden /> : runningId === id
        ? <LoaderCircle className="job-session-running" size={16} aria-label={t('graph.status.running')} />
        : <AIProviderIdentityIcon iconUrl={provider.iconUrl} displayName={name} shareInfo={shareInfo} />}
      <span className="job-session-name">{name}</span>
      <span className="job-session-id">{id.slice(-6)}</span>
      {StatusIcon && <StatusIcon className="graph-session-status" size={13} strokeWidth={2.25}
        role="img" aria-label={statusLabel} />}
    </span>
  </button>;
}

export function JobSessionBar(props: JobSessionBarProps) {
  const { t } = useTranslation();
  const { ids, graphSessions, graphStatus, ...selection } = props;
  const groups = useMemo(() => {
    const byId = new Map<string, GraphSessionGroup>();
    for (const { sessionId, isShell, status, durationMs = 0 } of graphSessions ?? []) {
      const group = byId.get(sessionId);
      if (!group) {
        byId.set(sessionId, { isShell, status, rounds: 1, durationMs });
        continue;
      }
      group.isShell &&= isShell;
      group.rounds += 1;
      group.durationMs += durationMs;
      if (graphSessionStatuses[status].priority > graphSessionStatuses[group.status].priority) {
        group.status = status;
      }
    }
    return byId;
  }, [graphSessions]);
  if (ids && ids.length < 2) return null;

  const sessionIds = ids ?? [...groups.keys()];
  return <div className="job-session-bar" role="group" aria-label={t(graphSessions ? 'graph.sessionBar.label' : 'chat.sessionView')}
    data-testid={graphSessions ? 'graph-session-bar' : 'job-session-bar'}>
    {props.ids && <button type="button" className="job-session-option" aria-pressed={!selection.selected}
      disabled={selection.disabled} onClick={() => props.onSelect()}>
      <span className="job-session-label"><Layers size={15} aria-hidden />{t('chat.allSessions')}</span>
    </button>}
    <div className="job-session-options">
      {sessionIds.map(id => <SessionButton key={id} id={id} graphSession={groups.get(id)} {...selection} />)}
      {graphSessions && sessionIds.length === 0 && <span className="graph-session-empty" role="status">
        {t(graphStatus === 'running' || graphStatus === 'pending' ? 'graph.sessionBar.waiting' : 'graph.sessionBar.empty')}
      </span>}
    </div>
  </div>;
}

export function SessionDestination({ id, name }: { id: string; name?: string }) {
  const { t } = useTranslation();
  return <span className="job-session-destination" title={t('chat.sessionIdTooltip', { id })}>
    <Reply size={14} aria-hidden />
    <span className="job-session-name">{t('chat.replyInSession', { name: name || 'Session' })}</span>
    <span className="job-session-id">{id.slice(-6)}</span>
  </span>;
}
