import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CodexAccountsResponse, CodexLogin } from '../../api/codexAccounts';
import { environmentRequest, listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { useAuthPrincipal } from '../../auth';
import { AIProviderProxySettings } from './AIProviderProxySettings';
import { useDiscardConfirmation } from '../../contexts/Confirmation';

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
  autoSwitch?: boolean;
  accountSettingsRevision?: number;
  codex?: CodexAccountsResponse;
  account?: {
    revision: number;
    active_id?: string;
    current: { email?: string; username?: string };
    accounts: { id: string; name: string }[];
    sign_in_command?: string;
    profile_sign_in_command?: string;
  };
  login?: CodexLogin;
  install?: {
    install_error?: string;
    steps: Array<{ display: string; stdout?: string; stderr?: string; error?: string }>;
  };
}

export function EnvironmentScopedProviders({ children, view }: { children: ReactNode; view: 'manage' | 'env' | 'proxy' }) {
  const { t } = useTranslation();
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
  return <>
    {entries.some(entry => entry.id !== 'local') && <div className="form-section">
      <label htmlFor="provider-execution-environment">{t('executionEnvironments.title')}</label>
      <select id="provider-execution-environment" className="form-control" value={environmentId}
        onChange={event => setEnvironmentId(event.target.value)}>
        <option value="local">{t('executionEnvironments.local')}</option>
        {entries.filter(entry => entry.id !== 'local' && entry.status !== 'revoked').map(entry => (
          <option key={entry.id} value={entry.id}>{entry.name}</option>
        ))}
      </select>
    </div>}
    {error && <pre className="settings-error" role="alert">{error}</pre>}
    {environmentId === 'local' ? children : <div key={environmentId}>
      {view === 'proxy' && <AIProviderProxySettings environmentId={environmentId} />}
      <RemoteProviderSettings environmentId={environmentId} view={view} />
    </div>}
  </>;
}

export function RemoteProviderSettings({ environmentId, view = 'manage', initialProvider }: {
  environmentId: string;
  view?: 'manage' | 'env' | 'proxy';
  initialProvider?: string;
}) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const confirm = useDiscardConfirmation();
  const canManage = principal?.permissions.includes('ai-provider.manage') ?? false;
  const [inventory, setInventory] = useState<Provider[]>([]);
  const [selection, setSelection] = useState(initialProvider ?? '');
  const [status, setStatus] = useState<Management>();
  const [login, setLogin] = useState<CodexLogin>();
  const [result, setResult] = useState<Management['install']>();
  const [name, setName] = useState('');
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
        setLogin(data.codex?.active_login);
      }
    }).catch(reason => {
      if (!controller.signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage, selection, route]);

  useEffect(() => {
    if (!login || login.status !== 'running' || selection !== 'codex') return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void manage({ action: 'codex-login-status', id: login.id }, controller.signal).then(data => {
        if (!controller.signal.aborted) {
          setLogin(data.login);
          if (data.login?.status === 'saved') void manage({ action: 'info' }, controller.signal).then(setStatus).catch(() => {});
        }
      }).catch(reason => {
        if (!controller.signal.aborted) setError(String(reason));
      });
    }, 1800);
    return () => { window.clearInterval(timer); controller.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [login?.id, login?.status, selection, route]);

  async function operate(body: object) {
    setBusy(true);
    setError('');
    try {
      const response = await manage(body);
      if (response.login) setLogin(response.login);
      if (response.install) {
        setResult(response.install);
        await refresh();
      }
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

  const codex = status?.codex;
  const claude = selection === 'claude' ? status?.account : undefined;
  return <section className="settings-section">
    <h3>{t('remoteProviders.title')}</h3>
    {error && <pre className="settings-error" role="alert">{error}</pre>}
    <div className="form-section">
      <label htmlFor="remote-provider">{t('groupChat.provider')}</label>
      <select id="remote-provider" className="form-control" value={selection} disabled={busy}
        onChange={event => { setSelection(event.target.value); setStatus(undefined); setError(''); setResult(undefined); setSettings(''); setProxy(''); setLogin(undefined); }}>
        {inventory.map(item => <option key={item.id} value={item.id}>{item.name}{item.installed ? ' ✓' : ''}</option>)}
      </select>
      {active?.error && !active.installed && <p>{active.error}</p>}
      {canManage && active && <label>
        <input type="checkbox" checked={force} onChange={event => setForce(event.target.checked)} /> {t('remoteProviders.force')}
      </label>}
      {canManage && active && view === 'manage' && <div>
        {(active.installed ? ['upgrade', 'uninstall'] : ['install']).map(action => (
          <button key={action} className="timer-button" type="button" disabled={busy}
            onClick={() => void mutate({ action })}>{t(`remoteProviders.${action}`)}</button>
        ))}
      </div>}
      {result && <pre className={result.install_error ? 'settings-error' : undefined}>
        {[result.install_error, ...result.steps.map(step => [step.display, step.stdout, step.stderr, step.error].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n')}
      </pre>}
    </div>
    {canManage && codex && view === 'manage' && <div className="form-section">
      <p>{codex.current.account?.email || codex.current.account?.name || codex.current.status}</p>
      <label>
        <input type="checkbox" checked={status?.autoSwitch ?? false} disabled={busy || status?.accountSettingsRevision == null}
          onChange={event => void operate({ action: 'account', account: { action: 'auto_switch', revision: status?.accountSettingsRevision, enabled: event.target.checked } })} />
        {t('remoteProviders.autoSwitch')}
      </label>
      {codex.accounts.map(account => <div key={account.id}>
        <span>{account.name}{account.id === codex.current.managed_id ? ' ✓' : ''}</span>
        <button className="timer-button" type="button" disabled={busy || account.id === codex.current.managed_id}
          onClick={() => void mutate({
            action: 'codex-activate', id: account.id,
            codex: { revision: codex.revision, live_revision: codex.live_revision, operation_id: crypto.randomUUID(), force },
          })}>{t('remoteProviders.activate')}</button>
      </div>)}
      <label htmlFor="remote-codex-profile">{t('remoteProviders.profileName')}</label>
      <input id="remote-codex-profile" className="form-control" value={name} disabled={busy} onChange={event => setName(event.target.value)} />
      <button className="timer-button" type="button" disabled={busy || !name.trim() || login?.status === 'running'}
        onClick={() => void operate({ action: 'codex-login', codex: { operation_id: crypto.randomUUID(), name } })}>
        {t('remoteProviders.deviceLogin')}
      </button>
      {login && <pre>{[login.output, login.error].filter(Boolean).join('\n')}</pre>}
      {login?.status === 'running' && <button className="timer-button" type="button" disabled={busy}
        onClick={() => void operate({ action: 'codex-login-cancel', id: login.id })}>{t('common.cancel')}</button>}
    </div>}
    {canManage && claude && view === 'manage' && <div className="form-section">
      {claude.current.email || claude.current.username}
      {claude.sign_in_command && <pre>{claude.sign_in_command}</pre>}
      {claude.accounts.map(account => <div key={account.id}>
        <span>{account.name}{account.id === claude.active_id ? ' ✓' : ''}</span>
        <button className="timer-button" type="button" disabled={busy || account.id === claude.active_id}
          onClick={() => void mutate({ action: 'account', account: { action: 'select', account_id: account.id, revision: claude.revision } })}>
          {t('remoteProviders.activate')}
        </button>
      </div>)}
      <label htmlFor="remote-claude-profile">{t('remoteProviders.profileName')}</label>
      <input id="remote-claude-profile" className="form-control" value={name} disabled={busy} onChange={event => setName(event.target.value)} />
      <button className="timer-button" type="button" disabled={busy || !name.trim()}
        onClick={() => void operate({ action: 'account', account: { action: 'add', name, revision: claude.revision } })}>
        {t('remoteProviders.newProfile')}
      </button>
      {claude.profile_sign_in_command && <pre>{claude.profile_sign_in_command}</pre>}
    </div>}
    {canManage && active && status && view !== 'manage' && <div className="form-section">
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
