import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../../auth';
import { environmentRequest, listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { useDiscardConfirmation } from '../../contexts/Confirmation';
import { RemoteProviderSettings } from './RemoteProviderSettings';
import { copyToClipboard } from '../../utils/clipboard';
import { showToast } from '../../utils/toast';
import { ProjectConventionsSettings } from './ProjectConventionsSettings';

type Details = {
  environment: ExecutionEnvironment;
  grants?: Record<string, string[]>;
  agentIds: string[];
  runningJobs?: number;
  queuedMessages?: number;
  pendingCleanup?: number;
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
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const confirm = useDiscardConfirmation();
  const canManage = principal?.permissions.includes('system.manage');
  const canReadStats = principal?.permissions.includes('stats.read');
  const canReadConventions = principal?.permissions.includes('file.read');
  const connectedServer = window.location.protocol === 'https:' ? window.location.origin : '';
  const [environments, setEnvironments] = useState<ExecutionEnvironment[]>([]);
  const [pairingName, setPairingName] = useState('');
  const [server, setServer] = useState(connectedServer);
  const [pairing, setPairing] = useState<Pairing>();
  const [details, setDetails] = useState<Details>();
  const [showProviders, setShowProviders] = useState(false);
  const [showConventions, setShowConventions] = useState(false);
  const [metrics, setMetrics] = useState<Metrics>();
  const [metricsError, setMetricsError] = useState('');
  const [roots, setRoots] = useState('');
  const [grants, setGrants] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await listExecutionEnvironments(signal);
      if (!signal?.aborted) setEnvironments(result);
    } catch (reason) {
      if (!signal?.aborted) setError(String(reason));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = window.setInterval(() => void refresh(controller.signal), 8000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [refresh]);

  async function operation(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  function createPairing() {
    return operation(async () => {
      setPairing(await environmentRequest<Pairing>('/pairing-code', {
        method: 'POST',
        body: JSON.stringify({ name: pairingName, server, connectedServer }),
      }));
    });
  }

  function copyPairing(value: string) {
    return operation(async () => {
      await copyToClipboard(value);
      showToast(t('common.copySuccess'));
    });
  }

  function open(id: string) {
    return operation(async () => {
      const value = await environmentRequest<Details>(`/${id}`);
      setDetails(value);
      setShowProviders(false);
      setShowConventions(false);
      setMetrics(undefined);
      setMetricsError('');
      if (canReadStats && value.environment.status === 'online') {
        try { setMetrics(await environmentRequest<Metrics>(`/${id}/metrics`)); }
        catch (reason) { setMetricsError(String(reason)); }
      }
      setName(value.environment.name);
      setRoots((value.environment.roots ?? []).join('\n'));
      setGrants(Object.entries(value.grants ?? {}).map(([user, permissions]) => `${user} ${permissions.join(' ')}`).join('\n'));
    });
  }

  async function update(disabled?: boolean) {
    if (!details) return;
    const id = details.environment.id;
    await operation(async () => {
      const access = Object.fromEntries(grants.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
        const [user, ...permissions] = line.split(/\s+/);
        return [user, permissions];
      }));
      const environment = await environmentRequest<ExecutionEnvironment>(`/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(disabled === undefined
          ? { name, roots: roots.split('\n').map(line => line.trim()).filter(Boolean), grants: access }
          : { disabled }),
      });
      setDetails({ ...details, environment });
      await refresh();
    });
  }

  async function revoke() {
    if (!details || !await confirm([t('executionEnvironments.confirmRevoke', { name: details.environment.name }),
      t('executionEnvironments.impact', { running: details.runningJobs ?? 0, queued: details.queuedMessages ?? 0,
        terminals: details.operations?.terminal ?? 0, shares: details.fileShares ?? 0, timers: details.timers ?? 0,
        writes: details.conventionFiles?.waiting ?? 0 }),
    ].join('\n'))) return;
    await operation(async () => {
      await environmentRequest(`/${details.environment.id}`, { method: 'DELETE' });
      setDetails(undefined);
      await refresh();
    });
  }

  const detailId = details?.environment.id;
  const editable = canManage && detailId !== 'local' && details?.environment.status !== 'revoked';
  const installUrl = pairing?.installUrl;
  const installCommand = pairing?.installCommand;
  return (
    <section className="settings-section">
      <h3>{t('executionEnvironments.title')}</h3>
      {error && <pre className="settings-error" role="alert">{error}</pre>}
      {canManage && (
        <div className="form-section">
          <label htmlFor="environment-pair-name">{t('executionEnvironments.name')}</label>
          <input id="environment-pair-name" className="form-control" value={pairingName} onChange={event => setPairingName(event.target.value)} />
          <label htmlFor="environment-pair-server">{t('executionEnvironments.installServer')}</label>
          <input id="environment-pair-server" type="url" className="form-control" placeholder="https://"
            value={server} onChange={event => setServer(event.target.value)} />
          <button type="button" className="timer-button" disabled={busy} onClick={() => void createPairing()}>{t('executionEnvironments.createCode')}</button>
          {pairing && <div>
            {installUrl && installCommand ? <>
              <label htmlFor="environment-install-url">{t('executionEnvironments.installUrl')}</label>
              <input id="environment-install-url" className="form-control" value={installUrl} readOnly />
              <p>{t('executionEnvironments.installHint')}</p>
              <button type="button" className="timer-button timer-button-primary" onClick={() => void copyPairing(installCommand)}>
                {t('executionEnvironments.copyInstallCommand')}
              </button>
              <button type="button" className="timer-button" onClick={() => void copyPairing(installUrl)}>
                {t('executionEnvironments.copyInstallUrl')}
              </button>
            </> : <code>{pairing.code}</code>}
            <button type="button" className="timer-button" onClick={() => void copyPairing(pairing.code)}>{t('executionEnvironments.copyCode')}</button>
            <p>{t('executionEnvironments.expires', { time: new Date(pairing.expiresAt).toLocaleTimeString() })}</p>
          </div>}
        </div>
      )}
      {environments.map(environment => (
        <div className="form-section" key={environment.id}>
          <strong>{environment.id === 'local' ? t('executionEnvironments.local') : environment.name}</strong>
          <p>{[t(`executionEnvironments.status.${environment.status}`), environment.hostname, environment.os, environment.arch,
            environment.user, environment.version].filter(Boolean).join(' · ')}</p>
          {environment.lastSeen && <time dateTime={new Date(environment.lastSeen).toISOString()}>{new Date(environment.lastSeen).toLocaleString()}</time>}
          {detailId !== environment.id && (
            <button type="button" className="timer-button" disabled={busy} onClick={() => void open(environment.id)}>{t('executionEnvironments.details')}</button>
          )}
        </div>
      ))}
      {details && (
        <div className="form-section">
          <h4>{detailId === 'local' ? t('executionEnvironments.local') : details.environment.name}</h4>
          <p>{details.environment.capabilities?.join(' · ')}</p>
          {details.runningJobs !== undefined && <p>{t('executionEnvironments.jobCounts', { running: details.runningJobs, queued: details.queuedMessages ?? 0 })}</p>}
          {details.timers !== undefined && <p>{t('executionEnvironments.timerCount', { count: details.timers })}</p>}
          {details.conventionFiles && Object.entries(details.conventionFiles).map(([status, count]) =>
            <p key={status}>{t(`projectConventions.sync.${status}`, { defaultValue: status })} · {count}</p>)}
          {metrics && <p>{Object.entries({ CPU: metrics.cpu, RAM: metrics.memory, Disk: metrics.disk })
            .flatMap(([label, value]) => value ? [`${label} ${Math.round(value.usagePercent)}%`] : []).join(' · ')}</p>}
          {[metricsError, ...(metrics?.errors ?? []), details.timerError, details.conventionError].filter(Boolean).map((detail, index) =>
            <pre key={index} className="settings-error">{detail}</pre>)}
          {details.agentIds.length > 0 && <p>{t('executionEnvironments.boundAgents', { agents: details.agentIds.join(', ') })}</p>}
          {!!details.events?.length && <details>
            <summary>{t('executionEnvironments.eventsTitle')}</summary>
            <ul>{[...details.events].reverse().map(({ at, kind }, index) => <li key={index}>
              <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString()}</time>
              {' · '}{t(`executionEnvironments.event.${kind}`, { defaultValue: kind })}
            </li>)}</ul>
          </details>}
          {!editable && details.environment.roots?.length ? <pre>{details.environment.roots.join('\n')}</pre> : null}
          {editable && <>
          <label htmlFor="environment-name">{t('executionEnvironments.name')}</label>
          <input id="environment-name" className="form-control" value={name} onChange={event => setName(event.target.value)} />
          <label htmlFor="environment-roots">{t('executionEnvironments.roots')}</label>
          <textarea id="environment-roots" className="form-control" value={roots} onChange={event => setRoots(event.target.value)} />
          <label htmlFor="environment-grants">{t('executionEnvironments.grants')}</label>
          <textarea id="environment-grants" className="form-control" value={grants} onChange={event => setGrants(event.target.value)} />
          <p>{t('executionEnvironments.grantsHint')}</p>
          <button type="button" className="timer-button timer-button-primary" disabled={busy} onClick={() => void update()}>{t('common.save')}</button>
          <button type="button" className="timer-button" disabled={busy} onClick={() => void update(details.environment.status !== 'disabled')}>
            {t(details.environment.status === 'disabled' ? 'executionEnvironments.enable' : 'executionEnvironments.disable')}
          </button>
          <button type="button" className="timer-button timer-button-danger" disabled={busy} onClick={() => void revoke()}>{t('executionEnvironments.revoke')}</button>
          <button type="button" className="timer-button" aria-expanded={showProviders} onClick={() => setShowProviders(value => !value)}>
            {t('remoteProviders.title')}
          </button>
          </>}
          {canReadConventions && <button type="button" className="timer-button" aria-expanded={showConventions} onClick={() => setShowConventions(value => !value)}>
            {t('projectConventions.title')}
          </button>}
          <button type="button" className="timer-button" onClick={() => setDetails(undefined)}>{t('common.close')}</button>
        </div>
      )}
      {showConventions && detailId && <ProjectConventionsSettings key={detailId} environmentId={detailId} />}
      {showProviders && details && <RemoteProviderSettings key={details.environment.id} environmentId={details.environment.id} />}
    </section>
  );
}
