import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { environmentRequest, listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { useAuthPrincipal } from '../../auth';
import { useDiscardConfirmation } from '../../contexts/Confirmation';
import { ExecutionEnvironmentScope } from '../ExecutionEnvironmentPicker';

interface Provider {
  id: string;
  name: string;
  installed: boolean;
  error?: string;
}

interface Management {
  environmentKeys?: string[];
  proxyConfigured: boolean;
  managedProxy?: boolean;
}

export function EnvironmentScopedProviders({ children }: {
  children: (environment: ExecutionEnvironment | undefined) => ReactNode;
}) {
  const [entries, setEntries] = useState<ExecutionEnvironment[]>([]);
  const [environmentId, setEnvironmentId] = useState('local');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then(setEntries).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  }, []);
  const targets = entries.filter(entry => entry.status !== 'revoked');
  return <>
    <ExecutionEnvironmentScope environments={targets} value={environmentId} onChange={setEnvironmentId} />
    {error && <pre className="settings-error" role="alert">{error}</pre>}
    {children(targets.find(entry => entry.id === environmentId && entry.id !== 'local'))}
  </>;
}

export function RemoteProviderSettings({ environmentId, view }: { environmentId: string; view: 'env' | 'proxy' }) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const confirm = useDiscardConfirmation();
  const canManage = principal?.permissions.includes('ai-provider.manage') ?? false;
  const [inventory, setInventory] = useState<Provider[]>([]);
  const [selection, setSelection] = useState('');
  const [status, setStatus] = useState<Management>();
  const [settings, setSettings] = useState('');
  const [proxy, setProxy] = useState('');
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const active = inventory.find(item => item.id === selection);
  const prefix = `/${encodeURIComponent(environmentId)}/providers`;
  const route = `${prefix}/${encodeURIComponent(selection)}`;
  async function refresh(signal?: AbortSignal) {
    const data = await environmentRequest<{ providers: Provider[] }>(prefix, { signal });
    if (signal?.aborted) return;
    setInventory(data.providers);
    setSelection(current => current || data.providers.find(item => item.installed)?.id || data.providers.find(item => item.id === 'codex')?.id || '');
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  // The component is keyed by environment.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefix]);

  async function manage(body: object, signal?: AbortSignal) {
    return environmentRequest<Management>(route, { method: 'POST', body: JSON.stringify(body), signal });
  }

  useEffect(() => {
    if (!canManage || !selection) return;
    const controller = new AbortController();
    void manage({ action: 'info' }, controller.signal).then(data => {
      if (!controller.signal.aborted) {
        setStatus(data);
      }
    }).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage, selection, route]);

  async function operate(body: object) {
    setBusy(true);
    setError('');
    try {
      await manage(body);
      setStatus(await manage({ action: 'info' }));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function mutate(body: object) {
    if (!await confirm(t('remoteProviders.confirm', { provider: active?.name ?? selection }))) return;
    await operate({ ...body, force });
  }

  return <section className="settings-section">
    <h3>{t('remoteProviders.title')}</h3>
    {error && <pre className="settings-error" role="alert">{error}</pre>}
    <div className="form-section">
      <label htmlFor="remote-provider">{t('groupChat.provider')}</label>
      <select id="remote-provider" className="form-control" value={selection} disabled={busy}
        onChange={event => { setSelection(event.target.value); setStatus(undefined); setError(''); setSettings(''); setProxy(''); }}>
        {inventory.map(item => <option key={item.id} value={item.id}>{item.name}{item.installed ? ' ✓' : ''}</option>)}
      </select>
      {active?.error && !active.installed && <p>{active.error}</p>}
      {canManage && active && <label>
        <input type="checkbox" checked={force} onChange={event => setForce(event.target.checked)} /> {t('remoteProviders.force')}
      </label>}
    </div>
    {canManage && active && status && <div className="form-section">
      {view === 'env' ? <>
        {status.environmentKeys?.length ? <p><code>{status.environmentKeys.join(', ')}</code></p> : null}
        <label htmlFor="remote-provider-env">{t('remoteProviders.replaceVariables')}</label>
        <textarea id="remote-provider-env" className="form-control" rows={6} value={settings} disabled={busy}
          onChange={event => setSettings(event.target.value)} />
        <button className="timer-button timer-button-primary" type="button" disabled={busy || !settings.trim()}
          onClick={() => {
            try {
              const environment = JSON.parse(settings) as Record<string, string>;
              if (!environment || Array.isArray(environment) || typeof environment !== 'object') throw new Error(t('remoteProviders.replaceVariables'));
              void mutate({ action: 'config', environment });
            } catch (reason) { setError(String(reason)); }
          }}>{t('common.save')}</button>
      </> : <>
        <p>{t(status.proxyConfigured ? 'remoteProviders.proxyConfigured' : 'remoteProviders.proxyUnset')}</p>
        <label>
          <input type="checkbox" disabled={busy} checked={status.managedProxy ?? false}
            onChange={event => void mutate({ action: 'config', managedProxy: event.target.checked })} />
          {t('remoteProviders.useMihomo')}
        </label>
        <label htmlFor="remote-provider-proxy">{t('remoteProviders.proxyURL')}</label>
        <input id="remote-provider-proxy" className="form-control" type="password" autoComplete="off" value={proxy}
          onChange={event => setProxy(event.target.value)} disabled={busy} />
        <button className="timer-button timer-button-primary" type="button" disabled={busy}
          onClick={() => void mutate({ action: 'config', proxy })}>{t('common.save')}</button>
      </>}
    </div>}
  </section>;
}
