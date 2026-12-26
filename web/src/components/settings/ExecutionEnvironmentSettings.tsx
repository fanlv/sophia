import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../../auth';
import { environmentRequest, listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { useDiscardConfirmation } from '../../contexts/Confirmation';
import { copyToClipboard } from '../../utils/clipboard';
import { showToast } from '../../utils/toast';
import { environmentDeviceSummary } from '../../utils/executionEnvironments';
import { ExecutionEnvironmentIcon, ExecutionEnvironmentStatus } from '../ExecutionEnvironmentPicker';
import { FormDialog } from '../FormDialog';
import { RefreshButton } from '../RefreshButton';
import { TimerIcon } from '../TimerPresentation';
import { AIProviderInstallSettings } from './AIProviderInstallSettings';
import { ProjectConventionsSettings } from './ProjectConventionsSettings';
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
type Metrics = {
  cpu?: { usagePercent: number };
  memory?: { usagePercent: number };
  disk?: { usagePercent: number };
  errors?: string[];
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
            onClick={() => void refresh()} />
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
            const deviceSummary = [
              environmentDeviceSummary(environment),
              environment.peerIp && `${t('executionEnvironments.peerIp')} ${environment.peerIp}`,
            ].filter(Boolean).join(' · ');
            const lastSeen = environment.lastSeen ? new Date(environment.lastSeen) : undefined;
            const rowId = `${listId}-${index}`;
            return (
              <li key={environment.id} className="execution-environment-list-item">
                <button className="execution-environment-row" type="button" id={rowId}
                  aria-expanded={expanded} aria-controls={expanded ? `${rowId}-details` : undefined}
                  onClick={() => setExpandedId(expanded ? '' : environment.id)}>
                  <span className="execution-environment-row-icon"><ExecutionEnvironmentIcon id={environment.id} /></span>
                  <span className="execution-environment-row-info">
                    <span className="execution-environment-row-title">
                      <strong>{name}</strong>
                      <ExecutionEnvironmentStatus status={environment.status} />
                    </span>
                    {deviceSummary && <span className="execution-environment-device">{deviceSummary}</span>}
                  </span>
                  {lastSeen && <span className="execution-environment-seen">
                    <span>{t('executionEnvironments.lastSeen')}</span>
                    <time dateTime={lastSeen.toISOString()}>{lastSeen.toLocaleString(i18n.resolvedLanguage)}</time>
                  </span>}
                  <TimerIcon name="chevron" className="execution-environment-row-chevron" />
                </button>
                {expanded && <div className="execution-environment-details" role="region" id={`${rowId}-details`} aria-labelledby={rowId}>
                  <EnvironmentDetails environment={environment} onChanged={refresh} onRevoked={() => setExpandedId(current => current === environment.id ? '' : current)} />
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
  const [server, setServer] = useState(connectedServer);
  const [pairing, setPairing] = useState<Pairing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const serverInput = useRef<HTMLInputElement>(null);

  async function createPairing() {
    setBusy(true);
    setError('');
    try {
      setPairing(await environmentRequest<Pairing>('/pairing-code', {
        method: 'POST',
        body: JSON.stringify({ server, connectedServer }),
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
      actions={<button type="submit" className="timer-button timer-button-primary" disabled={busy}>
        {t('executionEnvironments.createCode')}
      </button>}>
      <div className="form-fields execution-environment-pair-fields">
        <label>
          {t('executionEnvironments.installServer')}
          <input ref={serverInput} id="environment-pair-server" type="url" className="form-control" placeholder="https://"
            value={server} onChange={event => setServer(event.target.value)} autoComplete="off" />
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

function EnvironmentDetails({ environment: { id, status, peerIp }, onChanged, onRevoked }: {
  environment: ExecutionEnvironment;
  onChanged: () => Promise<void>;
  onRevoked: () => void;
}) {
  const { t, i18n } = useTranslation();
  const principal = useAuthPrincipal();
  const confirm = useDiscardConfirmation();
  const canManage = principal?.permissions.includes('system.manage');
  const canReadStats = principal?.permissions.includes('stats.read');
  const canReadConventions = principal?.permissions.includes('file.read');
  const [details, setDetails] = useState<Details>();
  const [metrics, setMetrics] = useState<Metrics>();
  const [metricsError, setMetricsError] = useState('');
  const [showProviders, setShowProviders] = useState(false);
  const [showConventions, setShowConventions] = useState(false);
  const [roots, setRoots] = useState('');
  const [grants, setGrants] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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

      if (canReadStats && value.environment.status === 'online') {
        void environmentRequest<Metrics>(`${path}/metrics`, { signal }).then(result => {
          if (!signal.aborted) setMetrics(result);
        }).catch(reason => {
          if (!signal.aborted) setMetricsError(String(reason));
        });
      }
    }).catch(reason => {
      if (!signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  }, [path, canReadStats]);

  async function operation(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  async function update(disabled?: boolean) {
    if (!details) return;
    await operation(async () => {
      const access = Object.fromEntries(grants.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
        const [user, ...permissions] = line.split(/\s+/);
        return [user, permissions];
      }));
      const environment = await environmentRequest<ExecutionEnvironment>(path, {
        method: 'PATCH',
        body: JSON.stringify(disabled === undefined
          ? { name, roots: roots.split('\n').map(line => line.trim()).filter(Boolean), grants: access }
          : { disabled }),
      });
      setDetails({ ...details, environment });
      await onChanged();
    });
  }

  async function revoke() {
    if (!details || !await confirm([t('executionEnvironments.confirmRevoke', { name: details.environment.name }),
      t('executionEnvironments.impact', { running: details.runningJobs ?? 0, queued: details.queuedMessages ?? 0,
        terminals: details.operations?.terminal ?? 0, shares: details.fileShares ?? 0, timers: details.timers ?? 0,
        writes: details.conventionFiles?.waiting ?? 0 }),
    ].join('\n'))) return;
    await operation(async () => {
      await environmentRequest(path, { method: 'DELETE' });
      onRevoked();
      await onChanged();
    });
  }

  if (!details) return error
    ? <pre className="settings-error" role="alert">{error}</pre>
    : <p className="execution-environment-detail-loading" role="status">{t('common.loading')}</p>;

  const { environment } = details;
  const editable = canManage && id !== 'local' && status !== 'revoked' && environment.status !== 'revoked';
  const disabled = status === 'disabled';
  const reports = [
    ['CPU', metrics?.cpu],
    [t('executionEnvironments.memory'), metrics?.memory],
    [t('executionEnvironments.disk'), metrics?.disk],
  ] as const;

  return (
    <>
      {error && <pre className="settings-error" role="alert">{error}</pre>}
      <dl className="execution-environment-facts">
        <EnvironmentFact label={t('executionEnvironments.peerIp')}>{peerIp ?? environment.peerIp}</EnvironmentFact>
        <EnvironmentFact label={t('executionEnvironments.user')}>{environment.user}</EnvironmentFact>
        <EnvironmentFact label={t('executionEnvironments.version')}>{environment.version}</EnvironmentFact>
        <EnvironmentFact label={t('executionEnvironments.runningJobs')}>{details.runningJobs}</EnvironmentFact>
        <EnvironmentFact label={t('executionEnvironments.queuedMessages')}>{details.queuedMessages}</EnvironmentFact>
        <EnvironmentFact label={t('executionEnvironments.timers')}>{details.timers}</EnvironmentFact>
        {reports.map(([label, value]) => value && <EnvironmentFact key={label} label={label}>
          {Math.round(value.usagePercent)}%
        </EnvironmentFact>)}
        {Object.entries(details.conventionFiles ?? {}).map(([state, count]) => <EnvironmentFact key={state}
          label={t(`projectConventions.sync.${state}`, { defaultValue: state })}>{count}</EnvironmentFact>)}
      </dl>
      {[metricsError, ...(metrics?.errors ?? []), details.timerError, details.conventionError].filter(Boolean).map((message, index) =>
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
          <button type="button" className="timer-button timer-button-primary" disabled={busy} onClick={() => void update()}>{t('common.save')}</button>
          <button type="button" className="timer-button" disabled={busy} onClick={() => void update(!disabled)}>
            {t(disabled ? 'executionEnvironments.enable' : 'executionEnvironments.disable')}
          </button>
          <button type="button" className="timer-button timer-button-danger" disabled={busy} onClick={() => void revoke()}>{t('executionEnvironments.revoke')}</button>
        </div>
      </div>}
      {(editable || canReadConventions) && <div className="execution-environment-actions">
        {editable && <button type="button" className="timer-button" aria-expanded={showProviders} onClick={() => setShowProviders(value => !value)}>
          {t('remoteProviders.title')}
        </button>}
        {canReadConventions && <button type="button" className="timer-button" aria-expanded={showConventions} onClick={() => setShowConventions(value => !value)}>
          {t('projectConventions.title')}
        </button>}
      </div>}
      {canReadConventions && showConventions && <ProjectConventionsSettings environmentId={id} />}
      {editable && showProviders && <AIProviderInstallSettings environmentId={id} environmentName={environment.name} />}
    </>
  );
}
