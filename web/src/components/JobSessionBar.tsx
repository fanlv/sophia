import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Layers, LoaderCircle, Reply } from 'lucide-react';
import { AIProviderIdentityIcon } from './AIProviderIdentityIcon';
import type { IconShareInfo } from '../utils/url';
import './JobSessionBar.css';

interface SessionIdentity {
  displayName?: string;
  iconUrl?: string;
  modelName?: string;
}

interface JobSessionBarProps {
  ids: string[];
  selected?: string;
  runningId?: string;
  onSelect: (id?: string) => void;
  resolveProvider: (id: string) => SessionIdentity;
  loadLabel: (id: string) => Promise<void>;
  shareInfo?: IconShareInfo;
  disabled?: boolean;
}

function SessionButton({ id, selected, runningId, onSelect, resolveProvider, loadLabel, shareInfo, disabled }:
  Omit<JobSessionBarProps, 'ids'> & { id: string }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  const [label, setLabel] = useState<{ error?: string }>();
  const provider = resolveProvider(id);
  const active = id === selected;
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, provider.displayName]);

  // Unvisited sessions may be many Job history pages away. Read only enough
  // to identify each visible tab. The short ID remains usable on failure.
  useEffect(() => {
    const button = ref.current;
    if (!button || provider.displayName || active || label) return;
    let cancelled = false;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void loadLabel(id).then(() => {
        if (!cancelled) setLabel({});
      }, error => {
        if (!cancelled) setLabel({ error: String(error) });
      });
    });
    observer.observe(button);
    return () => { cancelled = true; observer.disconnect(); };
  }, [id, active, loadLabel, provider.displayName, label]);

  const name = provider.displayName || 'Session';
  const title = [provider.displayName, provider.modelName, t('chat.sessionIdTooltip', { id }),
    !provider.displayName && label?.error].filter(Boolean).join('\n');
  return <button type="button" className="job-session-option" ref={ref} data-session-id={id}
    aria-pressed={active} disabled={disabled} onClick={() => onSelect(id)} title={title}>
    <span className="job-session-label">
      {runningId === id
        ? <LoaderCircle className="job-session-running" size={16} aria-label={t('graph.status.running')} />
        : <AIProviderIdentityIcon iconUrl={provider.iconUrl} displayName={name} shareInfo={shareInfo} />}
      <span className="job-session-name">{name}</span>
      <span className="job-session-id">{id.slice(-6)}</span>
    </span>
  </button>;
}

export function JobSessionBar({ ids, ...props }: JobSessionBarProps) {
  const { t } = useTranslation();
  if (ids.length < 2) return null;
  return <div className="job-session-bar" role="group" aria-label={t('chat.sessionView')} data-testid="job-session-bar">
    <button type="button" className="job-session-option" aria-pressed={!props.selected}
      disabled={props.disabled} onClick={() => props.onSelect()}>
      <span className="job-session-label"><Layers size={15} aria-hidden />{t('chat.allSessions')}</span>
    </button>
    <div className="job-session-options">
      {ids.map(id => <SessionButton key={id} id={id} {...props} />)}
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
