import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../../auth';
import { environmentRequest, listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { getSophiaEntryAddress } from '../../api/fileShare';
import { useConfirmation } from '../../contexts/Confirmation';
import type { SystemDiskStats, SystemStats } from '../../types/systemStats';
import { formatBytes } from '../../utils/bytes';
import { copyToClipboard } from '../../utils/clipboard';
import { showToast } from '../../utils/toast';
import { environmentDeviceSummary, environmentPlatformName } from '../../utils/executionEnvironments';
import { ChoicePicker } from '../ChoicePicker';
import { ExecutionEnvironmentIcon, ExecutionEnvironmentStatus } from '../ExecutionEnvironmentPicker';
import { FormDialog } from '../FormDialog';
import { RefreshButton } from '../RefreshButton';
import { TimerIcon } from '../TimerPresentation';
import './ExecutionEnvironmentSettings.css';

type Details = {
  environment: ExecutionEnvironment;
  grants?: Record<string, string[]>;
  agentIds: string[];
  runningJobs?: number;
  queuedMessages?: number;
  timers?: number;
  fileShares?: number;
  operations?: Record<string, number>;
  conventionFiles?: Record<string, number>;
  timerError?: string;
  conventionError?: string;
  events?: { at: number; kind: string }[];
};
type Pairing = {
  code: string;
  expiresAt: number;
  installUrl?: string;
  installCommand?: string;
};

export function ExecutionEnvironmentSettings() {
  const { t, i18n } = useTranslation();
  const canManage = useAuthPrincipal()?.permissions.includes('system.manage');
  const [environments, setEnvironments] = useState<ExecutionEnvironment[]>();
  const [pairingOpen, setPairingOpen] = useState(false);
  const [expandedId, setExpandedId] = useState('');
  const [metricsRevision, setMetricsRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const listId = useId();

  const refresh = useCallback(async (background = false) => {
    if (background && request.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;

    try {
      if (!background) setRefreshing(true);
      const result = await listExecutionEnvironments(controller.signal);
      if (controller.signal.aborted) return;
      setEnvironments(result);
      setError('');
    } catch (reason) {
      if (!controller.signal.aborted) setError(String(reason));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh(true);
    const timer = window.setInterval(() => void refresh(true), 8000);
    return () => {
      window.clearInterval(timer);
      const pending = request.current;
      request.current = null;
      pending?.abort();
    };
  }, [refresh]);

  function onDeleted(id: string) {
    setEnvironments(current => current?.filter(environment => environment.id !== id));
    setExpandedId(current => current === id ? '' : current);
    void refresh();
  }

  return (
    <section className="execution-environments-page">
      <header className="execution-environments-header">
        <div>
          <h3 className="settings-section-title">{t('executionEnvironments.title')}</h3>
          {!!environments?.length && <p>{t('executionEnvironments.onlineSummary', {
            devices: environments.length, online: environments.filter(environment => environment.status === 'online').length,
          })}</p>}
        </div>
        <div className="execution-environment-actions">
          <RefreshButton label={t('executionEnvironments.refresh')} loading={refreshing} disabled={refreshing}
            onClick={() => { setMetricsRevision(current => current + 1); void refresh(); }} />
          {canManage && <button type="button" className="timer-button timer-button-primary" onClick={() => setPairingOpen(true)}>
            <TimerIcon name="plus" />{t('executionEnvironments.add')}
          </button>}
        </div>
      </header>

      {error && <pre className="settings-error" role="alert">{error}</pre>}
      {environments?.length ? (
        <ul className="execution-environment-list">
          {environments.map((environment, index) => {
            const expanded = expandedId === environment.id;
            const name = environment.id === 'local' ? t('executionEnvironments.local') : environment.name || environment.id;
            const deviceSummary = environmentDeviceSummary(environment);
            const lastSeen = environment.lastSeen ? new Date(environment.lastSeen) : undefined;
            const rowId = `${listId}-${index}`;
            return (
              <li key={environment.id} className="execution-environment-list-item">
                <button className="execution-environment-row" type="button" id={rowId}
                  aria-expanded={expanded} aria-controls={expanded ? `${rowId}-details` : undefined}
                  onClick={() => setExpandedId(expanded ? '' : environment.id)}>
                  <span className="execution-environment-row-icon"><ExecutionEnvironmentIcon id={environment.id} environment={environment} /></span>
                  <span className="execution-environment-row-info">
                    <span className="execution-environment-row-title">
                      <strong>{name}</strong>
                      <ExecutionEnvironmentStatus status={environment.status} />
                    </span>
                    {deviceSummary && <span className="execution-environment-device">{deviceSummary}</span>}
                    {environment.id !== 'local' && environment.version && (
                      <span className="execution-environment-version">{t('executionEnvironments.version')} {environment.version}</span>
                    )}
                  </span>
                  {lastSeen && <span className="execution-environment-seen">
                    <span>{t('executionEnvironments.lastSeen')}</span>
                    <time dateTime={lastSeen.toISOString()}>{lastSeen.toLocaleString(i18n.resolvedLanguage)}</time>
                  </span>}
                  <TimerIcon name="chevron" className="execution-environment-row-chevron" />
                </button>
                {expanded && <div className="execution-environment-details" role="region" id={`${rowId}-details`} aria-labelledby={rowId}>
                  <EnvironmentDetails environment={environment} metricsRevision={metricsRevision} onChanged={refresh}
                    onRevoked={() => setExpandedId(current => current === environment.id ? '' : current)}
                    onDeleted={() => onDeleted(environment.id)} />
                </div>}
              </li>
            );
          })}
        </ul>
      ) : !error && (
        <p className="execution-environment-empty" role="status">
          {t(environments ? 'executionEnvironments.empty' : 'common.loading')}
        </p>
      )}
      {pairingOpen && <PairEnvironmentDialog onClose={() => { setPairingOpen(false); void refresh(true); }} />}
    </section>
  );
}

function PairEnvironmentDialog({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const connectedServer = window.location.protocol === 'https:' ? window.location.origin : '';
  const [defaultServer, setDefaultServer] = useState<string>();
  const [serverOverride, setServerOverride] = useState<string>();
  const [pairing, setPairing] = useState<Pairing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const serverInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getSophiaEntryAddress(controller.signal).then(address => {
      if (controller.signal.aborted) return;
      setDefaultServer(address.startsWith('https://') ? address : connectedServer);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      setDefaultServer(connectedServer);
      setError(String(reason));
    });
    return () => controller.abort();
  }, [connectedServer]);

  async function createPairing() {
    if (defaultServer === undefined) return;
    setBusy(true);
    setError('');
    try {
      setPairing(await environmentRequest<Pairing>('/pairing-code', {
        method: 'POST',
        body: JSON.stringify({ server: serverOverride ?? defaultServer, connectedServer }),
      }));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function copyPairing(value: string) {
    try {
      await copyToClipboard(value);
      showToast(t('common.copySuccess'));
    } catch (reason) {
      setError(String(reason));
    }
  }

  const command = pairing?.installCommand;
  const url = pairing?.installUrl;
  return (
    <FormDialog title={t('executionEnvironments.add')} busy={busy} onClose={onClose} initialFocus={serverInput}
      onSubmit={event => { event.preventDefault(); if (!busy) void createPairing(); }}
      actions={<button type="submit" className="timer-button timer-button-primary" disabled={busy || defaultServer === undefined}>
        {t('executionEnvironments.createCode')}
      </button>}>
      <div className="form-fields execution-environment-pair-fields">
        <label>
          {t('executionEnvironments.installServer')}
          <input ref={serverInput} id="environment-pair-server" type="url" className="form-control" placeholder="https://"
            value={serverOverride ?? defaultServer ?? ''} onChange={event => setServerOverride(event.target.value)} autoComplete="off" />
        </label>
      </div>
      {error && <pre className="settings-error" role="alert">{error}</pre>}
      {pairing && <div className="execution-environment-pair-result">
        <div className="execution-environment-pair-result-heading">
          <strong>{t('executionEnvironments.pairingCode')}</strong>
          <span>{t('executionEnvironments.expires', { time: new Date(pairing.expiresAt).toLocaleTimeString(i18n.resolvedLanguage) })}</span>
        </div>
        <code className="execution-environment-code">{pairing.code}</code>
        {url && command && <>
          <label className="form-field" htmlFor="environment-install-url">
            {t('executionEnvironments.installUrl')}
            <input id="environment-install-url" className="form-control" value={url} readOnly />
          </label>
          <p>{t('executionEnvironments.installHint')}</p>
        </>}
        <div className="execution-environment-actions">
          {url && command && <>
            <button type="button" className="timer-button" onClick={() => void copyPairing(command)}>{t('executionEnvironments.copyInstallCommand')}</button>
            <button type="button" className="timer-button" onClick={() => void copyPairing(url)}>{t('executionEnvironments.copyInstallUrl')}</button>
          </>}
          <button type="button" className="timer-button" onClick={() => void copyPairing(pairing.code)}>{t('executionEnvironments.copyCode')}</button>
        </div>
      </div>}
    </FormDialog>
  );
}

function EnvironmentFact({ label, children }: { label: string; children?: ReactNode }) {
  if (children === undefined || children === null || children === '') return null;
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

function EnvironmentDetails({ environment: { id, status, peerIp }, metricsRevision, onChanged, onRevoked, onDeleted }: {
  environment: ExecutionEnvironment;
  metricsRevision: number;
  onChanged: () => Promise<void>;
  onRevoked: () => void;
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation();
  const principal = useAuthPrincipal();
  const confirm = useConfirmation();
  const canManage = principal?.permissions.includes('system.manage');
  const canReadStats = principal?.permissions.includes('stats.read');
  const [details, setDetails] = useState<Details>();
  const [roots, setRoots] = useState('');
  const [grants, setGrants] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const iconFieldId = useId();
  const path = `/${encodeURIComponent(id)}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void environmentRequest<Details>(path, { signal }).then(value => {
      if (signal.aborted) return;
      setDetails(value);
      setName(value.environment.name);
      setRoots((value.environment.roots ?? []).join('\n'));
      setGrants(Object.entries(value.grants ?? {}).map(([user, permissions]) => `${user} ${permissions.join(' ')}`).join('\n'));
    }).catch(reason => {
      if (!signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  }, [path]);

  async function operation(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function patch(values: object) {
    if (busy || !details) return;
    await operation(async () => {
      const environment = await environmentRequest<ExecutionEnvironment>(path, {
        method: 'PATCH',
        body: JSON.stringify(values),
      });
      setDetails({ ...details, environment });
      await onChanged();
    });
  }

  async function save() {
    const access = Object.fromEntries(grants.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
      const [user, ...permissions] = line.split(/\s+/);
      return [user, permissions];
    }));
    await patch({ name, roots: roots.split('\n').map(line => line.trim()).filter(Boolean), grants: access });
  }

  async function remove(deleteRegistration: boolean) {
    if (!details || busy) return;
    const name = details.environment.name;
    const impact = {
      running: details.runningJobs ?? 0, queued: details.queuedMessages ?? 0,
      terminals: details.operations?.terminal ?? 0, shares: details.fileShares ?? 0, timers: details.timers ?? 0,
      writes: details.conventionFiles?.waiting ?? 0,
    };
    const message = [
      t(deleteRegistration ? 'executionEnvironments.deleteMessage' : 'executionEnvironments.revokeMessage'),
      deleteRegistration && details.agentIds.length > 0 && t('executionEnvironments.rebindAgents', { agents: details.agentIds.join(', ') }),
      Object.values(impact).some(count => count > 0) && t('executionEnvironments.impact', impact),
    ].filter(Boolean).join('\n');
    if (!await confirm({
      title: t(deleteRegistration ? 'executionEnvironments.confirmDelete' : 'executionEnvironments.confirmRevoke', { name }),
      message,
      confirmLabel: t(deleteRegistration ? 'executionEnvironments.delete' : 'executionEnvironments.revoke'),
      destructive: true,
    })) return;
    await operation(async () => {
      if (deleteRegistration) {
        await environmentRequest(`${path}/registration`, { method: 'DELETE' });
        onDeleted();
        return;
      }
      await environmentRequest(path, { method: 'DELETE' });
      onRevoked();
      await onChanged();
    });
  }

  if (!details) return error
    ? <pre className="settings-error" role="alert">{error}</pre>
    : <p className="execution-environment-detail-loading" role="status">{t('common.loading')}</p>;

  const { environment } = details;
  const canDelete = canManage && id !== 'local';
  const canEditIcon = canManage && status !== 'revoked' && environment.status !== 'revoked';
  const editable = canDelete && canEditIcon;
  const disabled = status === 'disabled';
  const icon = environment.icon || '';
  const iconOptions = [
    { value: '', label: t('executionEnvironments.automaticIcon') },
    { value: 'mac-mini', label: 'Mac mini' },
    { value: 'macbook-pro', label: 'MacBook Pro' },
    { value: 'linux', label: 'Linux' },
  ].map(option => ({ ...option, leading: <ExecutionEnvironmentIcon id={id} environment={environment} choice={option.value} /> }));

  return (
    <>
      {error && <pre className="settings-error" role="alert">{error}</pre>}
      <EnvironmentHardware environment={environment} metricsPath={canReadStats && status === 'online' ? `${path}/metrics` : undefined}
        revision={metricsRevision} />
      <dl className="execution-environment-facts">
        <EnvironmentFact label={t('executionEnvironments.peerIp')}>{peerIp ?? environment.peerIp}</EnvironmentFact>
        <EnvironmentFact label={t('executionEnvironments.user')}>{environment.user}</EnvironmentFact>
        {id !== 'local' && <EnvironmentFact label={t('executionEnvironments.version')}>{environment.version}</EnvironmentFact>}
        <EnvironmentFact label={t('executionEnvironments.runningJobs')}>{details.runningJobs}</EnvironmentFact>
        <EnvironmentFact label={t('executionEnvironments.queuedMessages')}>{details.queuedMessages}</EnvironmentFact>
        <EnvironmentFact label={t('executionEnvironments.timers')}>{details.timers}</EnvironmentFact>
        {Object.entries(details.conventionFiles ?? {}).map(([state, count]) => <EnvironmentFact key={state}
          label={t(`projectConventions.sync.${state}`, { defaultValue: state })}>{count}</EnvironmentFact>)}
      </dl>
      {[details.timerError, details.conventionError].filter(Boolean).map((message, index) =>
        <pre key={index} className="settings-error">{message}</pre>)}
      {details.agentIds.length > 0 && <p>{t('executionEnvironments.boundAgents', { agents: details.agentIds.join(', ') })}</p>}
      {!!environment.capabilities?.length && <p>{environment.capabilities.join(' · ')}</p>}
      {!!details.events?.length && <details className="execution-environment-events">
        <summary>{t('executionEnvironments.eventsTitle')}</summary>
        <ul>{[...details.events].reverse().map(({ at, kind }, index) => <li key={index}>
          <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString(i18n.resolvedLanguage)}</time>
          {' · '}{t(`executionEnvironments.event.${kind}`, { defaultValue: kind })}
        </li>)}</ul>
      </details>}
      {!editable && !!environment.roots?.length && <pre>{environment.roots.join('\n')}</pre>}
      {canEditIcon && <div className="execution-environment-detail-form">
        <div className="form-field form-picker-field">
          <label htmlFor={iconFieldId}>{t('executionEnvironments.icon')}</label>
          <ChoicePicker id={iconFieldId} label={t('executionEnvironments.icon')} value={icon} options={iconOptions}
            className="execution-environment-picker" disabled={busy} preferBelow
            leading={<ExecutionEnvironmentIcon id={id} environment={environment} />}
            onChange={value => { if (value !== icon) void patch({ icon: value }); }} />
        </div>
      </div>}
      {editable && <div className="execution-environment-detail-form">
        <label className="form-field" htmlFor="environment-name">
          {t('executionEnvironments.name')}
          <input id="environment-name" className="form-control" value={name} onChange={event => setName(event.target.value)} />
        </label>
        <div className="form-fields">
          <label htmlFor="environment-roots">
            {t('executionEnvironments.roots')}
            <textarea id="environment-roots" className="form-control" rows={3} value={roots} onChange={event => setRoots(event.target.value)} />
          </label>
          <label htmlFor="environment-grants">
            {t('executionEnvironments.grants')}
            <textarea id="environment-grants" className="form-control" rows={3} value={grants} onChange={event => setGrants(event.target.value)} />
          </label>
        </div>
        <p>{t('executionEnvironments.grantsHint')}</p>
        <div className="execution-environment-actions">
          <button type="button" className="timer-button timer-button-primary" disabled={busy} onClick={() => void save()}>{t('common.save')}</button>
          <button type="button" className="timer-button" disabled={busy} onClick={() => void patch({ disabled: !disabled })}>
            {t(disabled ? 'executionEnvironments.enable' : 'executionEnvironments.disable')}
          </button>
        </div>
      </div>}
      {canDelete && <details className="execution-environment-management">
        <summary>{t('executionEnvironments.manage')}</summary>
        <div className="execution-environment-actions">
          {editable && <button type="button" className="timer-button timer-button-danger" disabled={busy} onClick={() => void remove(false)}>
            {t('executionEnvironments.revoke')}
          </button>}
          <button type="button" className="timer-button timer-button-danger" disabled={busy} onClick={() => void remove(true)}>
            {t('executionEnvironments.delete')}
          </button>
        </div>
      </details>}
    </>
  );
}

function EnvironmentHardware({ environment, metricsPath, revision }: {
  environment: ExecutionEnvironment;
  metricsPath?: string;
  revision: number;
}) {
  const { t, i18n } = useTranslation();
  const [metrics, setMetrics] = useState<SystemStats>();
  const [error, setError] = useState('');

  useEffect(() => {
    setMetrics(undefined);
    setError('');
    if (!metricsPath) return;
    const controller = new AbortController();
    const { signal } = controller;
    void environmentRequest<SystemStats>(metricsPath, { signal }).then(result => {
      if (!signal.aborted) setMetrics(result);
    }).catch(reason => {
      if (!signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  }, [metricsPath, revision]);

  const locale = i18n.resolvedLanguage ?? i18n.language;
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const system = [metrics?.platform || environmentPlatformName(environment.os), metrics?.platformVersion, environment.arch].filter(Boolean).join(' ');
  const describeDisk = (disk?: SystemDiskStats | null) => [
    disk?.solidState == null ? '' : (disk.solidState ? 'SSD' : 'HDD'), disk?.filesystem,
  ].filter(Boolean).join(' · ');
  const capacities = [
    [t('stats.system.memory'), metrics?.memory, ''],
    [t('executionEnvironments.systemDisk'), metrics?.disk, describeDisk(metrics?.disk)],
    [t('stats.system.dataDisk'), metrics?.dataDisk, describeDisk(metrics?.dataDisk)],
  ] as const;

  return <>
    <dl className="execution-environment-facts execution-environment-hardware">
      {(system || metrics?.kernelVersion) && <EnvironmentFact label={t('executionEnvironments.operatingSystem')}>
        {system && <span>{system}</span>}
        {metrics?.kernelVersion && <small>{t('executionEnvironments.kernelVersion', { version: metrics.kernelVersion })}</small>}
      </EnvironmentFact>}
      {metrics?.cpu && <EnvironmentFact label="CPU">
        {metrics.cpu.model && <span>{metrics.cpu.model}</span>}
        <small>{t('stats.system.cores', { count: metrics.cpu.logicalCores })} · {percent.format(metrics.cpu.usagePercent / 100)}</small>
      </EnvironmentFact>}
      {capacities.map(([label, value, description]) => value && <EnvironmentFact key={label} label={label}>
        <span>{t('stats.system.capacity', { used: formatBytes(value.usedBytes, locale), total: formatBytes(value.totalBytes, locale) })}</span>
        <small>{t('stats.system.available', { value: formatBytes(value.availableBytes, locale) })} · {percent.format(value.usagePercent / 100)}</small>
        {description && <small>{description}</small>}
      </EnvironmentFact>)}
    </dl>
    {metricsPath && !metrics && !error && <p role="status">{t('stats.system.loading')}</p>}
    {[error, ...(metrics?.errors ?? [])].filter(Boolean).map((message, index) => <pre key={index} className="settings-error">{message}</pre>)}
  </>;
}
