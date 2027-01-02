import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleCheck, Cpu, KeyRound, LockKeyhole, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useConfirmation } from '../../contexts/Confirmation';
import { notifyManusUsageChanged } from '../../utils/aiProviderUsage';
import { RefreshIcon } from '../RefreshButton';
import { AIProviderActionMenu, AIProviderDirectoryIcon } from './AIProviderDirectoryControls';

export interface AccountProvider {
  id: string;
  name: string;
  has_runtime: boolean;
  profiles?: 'codex' | 'isolated' | 'shared';
  login_sync?: boolean;
  login_import_file?: string;
  usage?: boolean;
  credential_kind?: 'api_key' | 'cookie';
  regions?: string[];
  website?: string;
}

interface SavedAccount {
  id: string;
  name: string;
}

interface Identity {
  email?: string;
  username?: string;
  plan?: string;
  method?: string;
  status?: string;
}

interface Snapshot {
  accounts: SavedAccount[];
  revision: number;
  active_id?: string;
  current: Identity;
  current_error?: string;
  configured: boolean;
  region?: string;
  sign_in_command?: string;
  profile_sign_in_command?: string;
  shared_storage?: boolean;
  system_account_saved?: boolean;
  workspace_id?: string;
  session_jwt_configured?: boolean;
  session_jwt_expires_at?: number;
  manus_models?: ManusModelCandidate[];
  manus_models_checked_at?: number;
}

interface Usage {
  manus?: {
    user_id?: string;
    changes?: Array<{ task_id?: string; title?: string; type: string; created_at: number; credits: number }>;
    internal_cost?: {
      month: string;
      day_cost_usd?: number;
      week_cost_usd?: number;
      month_cost_usd?: number;
    };
    warning?: string;
  };
  identity: Identity;
  windows: Array<{ label?: string; used_percent: number; reset_at: number; limit_window_seconds: number }>;
  balances?: Array<{ currency: string; total_balance: string; granted_balance?: string; topped_up_balance?: string }>;
  spend_limit?: { used?: number; limit?: number; unit?: string };
  claude_extra?: { is_enabled: boolean; monthly_limit?: number; used_credits?: number; currency?: string };
}

interface ManusModelCandidate {
  id: string;
  display_name: string;
  speed_modes?: string[];
  sub_model_selectable: boolean;
  coding_score?: number;
  coding_tier?: string;
  input_price?: number;
  output_price?: number;
  fast_multiplier?: number;
  ultrafast_multiplier?: number;
  context_tokens?: number;
  source?: string;
}

interface ManusModelsResponse {
  models: ManusModelCandidate[];
  checked_at: number;
}

interface Props {
  provider: AccountProvider;
  request: (url: string, init?: RequestInit) => Promise<Record<string, unknown>>;
  environmentId?: string;
  availability?: string;
  refreshKey?: number;
  onConnect?: () => void;
  onChanged?: (affectsRuntime: boolean) => void;
}

export function AIProviderAccountsPanel({ provider, request, environmentId, availability, refreshKey, onConnect, onChanged }: Props) {
  const { t } = useTranslation();
  const confirm = useConfirmation();
  const base = '/api/v1/ai-provider/' + encodeURIComponent(provider.id) + '/account';
  const isManus = provider.id === 'manus';
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [usageAccount, setUsageAccount] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [usageError, setUsageError] = useState('');
  const [manusModels, setManusModels] = useState<ManusModelCandidate[] | null>(null);
  const [manusModelsCheckedAt, setManusModelsCheckedAt] = useState(0);
  const [manusModelsError, setManusModelsError] = useState('');
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState<{ account?: SavedAccount; name: string } | null>(null);
  const [secret, setSecret] = useState('');
  const [sessionJwt, setSessionJwt] = useState('');
  const [didSaveManusKey, setDidSaveManusKey] = useState(false);
  const [didSaveManusJwt, setDidSaveManusJwt] = useState(false);
  const [region, setRegion] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [profileCommand, setProfileCommand] = useState<{ name: string; command: string } | null>(null);
  const [copied, setCopied] = useState('');
  const lastSnapshot = useRef<Snapshot | null>(null);
  const accountRequest = useRef(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++accountRequest.current;
    const next = await request(base, { signal }) as unknown as Snapshot;
    if (!Array.isArray(next.accounts) || !next.current || typeof next.revision !== 'number') {
      throw new Error(JSON.stringify(next, null, 2));
    }
    if (!signal?.aborted && sequence === accountRequest.current) {
      const previous = lastSnapshot.current;
      if (previous && (previous.active_id !== next.active_id || previous.revision !== next.revision
        || previous.current.email !== next.current.email || previous.current.username !== next.current.username)) {
        setUsage(null);
        setUsageAccount('');
        setUsageError('');
        setManusModelsError('');
        setDidSaveManusKey(false);
        setDidSaveManusJwt(false);
      }
      if (isManus) {
        if (next.manus_models_checked_at) {
          setManusModels(next.manus_models ?? []);
          setManusModelsCheckedAt(next.manus_models_checked_at);
        } else if (Array.isArray(next.manus_models) && next.manus_models.length > 0) {
          setManusModels(next.manus_models);
          setManusModelsCheckedAt(0);
        } else {
          setManusModels(null);
          setManusModelsCheckedAt(0);
        }
      }
      lastSnapshot.current = next;
      setSnapshot(next);
      setRegion(next.region || provider.regions?.[0] || '');
      setWorkspace(next.workspace_id || '');
    }
  }, [base, isManus, provider.regions, request]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(String(err instanceof Error ? err.message : err));
    });
    return () => controller.abort();
  }, [load, availability, refreshKey]);

  const refreshUsage = async (account?: SavedAccount) => {
    setBusy('usage');
    setUsage(null);
    setUsageAccount(account?.name || '');
    setUsageError('');
    try {
      const query = account ? '?profile=' + encodeURIComponent(account.id) : '';
      const data = await request(base + '/usage' + query) as unknown as Usage;
      if (!Array.isArray(data.windows) || !data.identity) throw new Error(JSON.stringify(data, null, 2));
      setUsage(data);
    } catch (err) {
      setUsage(null);
      setUsageError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const refreshManusModels = async () => {
    setBusy('models');
    setManusModelsError('');
    try {
      const data = await request(base + '/models') as unknown as ManusModelsResponse;
      if (!Array.isArray(data.models)) throw new Error(JSON.stringify(data, null, 2));
      setManusModels(data.models);
      setManusModelsCheckedAt(data.checked_at || Date.now());
      onChanged?.(false);
    } catch (err) {
      setManusModelsError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const refreshAccount = async () => {
    setError('');
    setBusy('account');
    try {
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const mutate = async (action: string, body: Record<string, unknown> = {}) => {
    if (!snapshot || busy) return;
    setBusy(action);
    setError('');
    setDidSaveManusKey(false);
    setDidSaveManusJwt(false);
    try {
      await request(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, revision: snapshot.revision, ...body }),
      });
      setForm(null);
      if (action === 'save_session_jwt' || action === 'clear_session_jwt') {
        setSessionJwt('');
      } else {
        setSecret('');
      }
      setProfileCommand(null);
      setUsage(null);
      setUsageAccount('');
      setUsageError('');
      setManusModelsError('');
      await load();
      setDidSaveManusKey(isManus && action === 'save_credential' && lastSnapshot.current?.configured === true);
      setDidSaveManusJwt(isManus && action === 'save_session_jwt' && lastSnapshot.current?.session_jwt_configured === true);
      if (isManus && (action === 'save_session_jwt' || action === 'clear_session_jwt')) {
        notifyManusUsageChanged(environmentId || 'local');
      }
      const deletedActiveProfile = action === 'delete' && provider.profiles === 'isolated' && body.account_id === snapshot.active_id;
      const changedRuntimeKey = provider.has_runtime && provider.credential_kind === 'api_key'
        && (action === 'save_credential' || action === 'clear_credential');
      onChanged?.(action === 'select' || deletedActiveProfile || changedRuntimeKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const showSignIn = async (account: SavedAccount) => {
    setBusy('profile');
    setError('');
    try {
      const data = await request(base + '?profile=' + encodeURIComponent(account.id)) as unknown as Snapshot;
      if (data.profile_sign_in_command) {
        setProfileCommand({ name: account.name, command: data.profile_sign_in_command });
      }
      if (data.current_error) setError(data.current_error);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const copy = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(command);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const command = (text: string) => (
    <div className="ai-provider-account-command">
      <code>{text}</code>
      <button type="button" className="ai-provider-quiet-button" onClick={() => void copy(text)}>
        {t(copied === text ? 'settings.aiProviders.accounts.copied' : 'settings.aiProviders.accounts.copy')}
      </button>
    </div>
  );

  const identity = snapshot?.current;
  const currentUsageIdentity = usageAccount ? undefined : usage?.identity;
  const accountName = identity?.email || identity?.username || currentUsageIdentity?.email || currentUsageIdentity?.username;
  const signedOut = identity?.status === 'signed_out' || (!identity?.status && availability === 'needs_authentication');
  const connected = identity?.status === 'connected' || accountName || (!signedOut && availability === 'available');
  const shared = provider.profiles === 'shared';
  const editableProfiles = provider.profiles === 'isolated' || shared && snapshot?.shared_storage;
  const filterProfiles = (snapshot?.accounts.length ?? 0) > 4;
  const profileRows = snapshot?.accounts.filter((account) =>
    !filterProfiles || account.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const showUnavailableUsage = !!provider.credential_kind && !snapshot?.configured && provider.id !== 'opencode';
  const identityState = t(signedOut ? 'settings.aiProviders.accounts.signedOut' : connected ? 'settings.aiProviders.accounts.connected'
    : snapshot?.configured ? 'settings.aiProviders.accounts.credentialSaved' : 'settings.aiProviders.accounts.systemAccount');
  const accountLabel = accountName || identityState;
  const identityDetails = [identity?.plan || currentUsageIdentity?.plan, identity?.method].filter(Boolean).join(' · ');
  const refreshLabel = t('settings.aiProviders.accounts.refresh');
  const refreshUsageLabel = t('settings.aiProviders.accounts.refreshUsage');
  const connectsLabel = t(signedOut ? 'settings.aiProviders.auth.login' : 'settings.aiProviders.auth.manage');
  const accountError = error || snapshot?.current_error;
  const errorOutput = accountError && <pre className="ai-provider-install-output error" role="alert">{accountError}</pre>;
  const formatApproxUsd = (value: number) =>
    `≈ ${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)}`;
  const formatContextTokens = (tokens: number) => {
    if (tokens >= 1_000_000) {
      const millions = tokens / 1_000_000;
      return `${Number.isInteger(millions) ? millions : Number(millions.toFixed(1))}M`;
    }
    if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
    return String(tokens);
  };
  const formatModelPrice = (value: number) => `$${Number(value.toFixed(2))}`;
  const formatSpeedBadge = (model: ManusModelCandidate, mode: string) => {
    if (mode === 'ultrafast') {
      return model.ultrafast_multiplier ? `Ultra Fast ${Number(model.ultrafast_multiplier.toFixed(2))}x` : 'Ultra Fast';
    }
    if (mode === 'fast') {
      return model.fast_multiplier ? `Fast ${Number(model.fast_multiplier.toFixed(2))}x` : 'Fast';
    }
    return mode;
  };
  const usageSection = (usage || usageError) && (
    <div className="ai-provider-account-section ai-provider-account-usage-section">
      {usageAccount && <strong>{t('settings.aiProviders.accounts.profileUsage', { name: usageAccount })}</strong>}
      {usageError && <pre className="ai-provider-install-output error" role="alert">{usageError}</pre>}
      {!!usage?.windows.length && (
        <div className="ai-provider-account-meters">
          {usage.windows.map((window, index) => {
            const hours = window.limit_window_seconds / 3600;
            const period = hours >= 24 && hours % 24 === 0
              ? t('settings.aiProviders.accounts.days', { count: hours / 24 })
              : hours ? t('settings.aiProviders.accounts.hours', { count: hours }) : '';
            const label = [window.label, period].filter(Boolean).join(' · ') || t('settings.aiProviders.accounts.usage');
            return (
              <div key={index} className="ai-provider-account-usage">
                <span>{label}</span>
                <strong>{Math.round(window.used_percent)}%</strong>
                <progress value={window.used_percent} max={100} aria-label={label} />
                {window.reset_at > 0 && <small>{t('settings.aiProviders.accounts.resetsAt', {
                  time: new Date(window.reset_at * 1000).toLocaleString(),
                })}</small>}
              </div>
            );
          })}
        </div>
      )}
      {usage?.balances?.map(balance => (
        <p key={balance.currency}>{t('settings.aiProviders.accounts.balance', {
          value: isManus ? Number(balance.total_balance).toLocaleString() + ' ' + t('chat.credits') : balance.total_balance + ' ' + balance.currency,
        })}</p>
      ))}
      {usage?.manus?.internal_cost && (
        <div className="manus-internal-cost">
          <span className="manus-internal-cost-title">
            {t('settings.aiProviders.manus.internalCostTitle', { month: usage.manus.internal_cost.month })}
          </span>
          <div className="manus-internal-cost-grid">
            {[
              { key: 'day', label: t('settings.aiProviders.manus.today'), value: usage.manus.internal_cost.day_cost_usd },
              { key: 'week', label: t('settings.aiProviders.manus.thisWeek'), value: usage.manus.internal_cost.week_cost_usd },
              { key: 'month', label: t('settings.aiProviders.manus.thisMonth'), value: usage.manus.internal_cost.month_cost_usd },
            ].map(item => (
              <div className="manus-internal-cost-item" key={item.key}>
                <span>{item.label}</span>
                <strong data-empty={item.value === undefined}>
                  {item.value === undefined ? t('settings.aiProviders.manus.noData') : formatApproxUsd(item.value)}
                </strong>
              </div>
            ))}
          </div>
        </div>
      )}
      {isManus && accountName && <p className="ai-provider-account-note">{accountName}</p>}
      {usage?.manus?.user_id && <p className="ai-provider-account-note">Manus ID · {usage.manus.user_id}</p>}
      {usage?.manus?.warning && <pre role="alert" className="ai-provider-install-output error">{usage.manus.warning}</pre>}
      {!!usage?.manus?.changes?.length && (
        <details className="manus-credit-history">
          <summary>{t('settings.aiProviders.manus.history')}</summary>
          {usage.manus.changes.map((item, index) => (
            <div className="ai-provider-account-usage" key={index}>
              <span>{item.title || item.type}</span>
              <strong>{item.credits.toLocaleString(undefined, { signDisplay: 'exceptZero' })}</strong>
              <small>{new Date(item.created_at * 1000).toLocaleString()}</small>
            </div>
          ))}
        </details>
      )}
      {usage?.spend_limit?.used !== undefined && (
        <p>{t('settings.aiProviders.accounts.spend', {
          value: [usage.spend_limit.used, usage.spend_limit.limit].filter(value => value !== undefined).join(' / '),
          unit: usage.spend_limit.unit || '',
        })}</p>
      )}
      {usage?.claude_extra?.is_enabled && (
        <p>{t('settings.aiProviders.accounts.spend', {
          value: [usage.claude_extra.used_credits, usage.claude_extra.monthly_limit].filter(value => value !== undefined).join(' / '),
          unit: usage.claude_extra.currency || '',
        })}</p>
      )}
    </div>
  );

  if (isManus) {
    const configured = snapshot?.configured === true;
    const jwtConfigured = snapshot?.session_jwt_configured === true;
    const jwtExpiresAt = snapshot?.session_jwt_expires_at ?? 0;
    const jwtExpired = jwtConfigured && jwtExpiresAt > 0 && jwtExpiresAt * 1000 <= Date.now();
    const jwtExpiryDate = jwtExpiresAt > 0 ? new Date(jwtExpiresAt * 1000).toLocaleDateString() : '';
    const jwtDaysLeft = jwtExpiresAt > 0 ? Math.max(1, Math.ceil((jwtExpiresAt * 1000 - Date.now()) / 86_400_000)) : 0;
    const jwtSubtitle = !jwtConfigured
      ? t('settings.aiProviders.manus.jwtHint')
      : jwtExpired
        ? t('settings.aiProviders.manus.jwtExpired', { date: jwtExpiryDate })
        : jwtExpiresAt > 0
          ? t('settings.aiProviders.manus.jwtExpires', { date: jwtExpiryDate, days: jwtDaysLeft })
          : t('settings.aiProviders.manus.jwtScope');
    const status = snapshot ? t(configured ? 'settings.aiProviders.manus.saved' : 'settings.aiProviders.manus.missing')
      : error ? t('common.loadFailed') : t('settings.aiProviders.manus.checking');
    const clearLabel = t('settings.aiProviders.manus.clear');
    const clearJwtLabel = t('settings.aiProviders.manus.jwtClear');
    const canViewUsage = provider.usage && (configured || jwtConfigured);
    return (
      <section className="ai-provider-account-panel manus-key-settings" aria-label={t('settings.aiProviders.manus.title')}>
        <div className="manus-key-card">
          <div className="manus-key-status">
            <span className="manus-key-icon" data-configured={configured}><KeyRound aria-hidden="true" /></span>
            <div className="ai-provider-account-identity-copy" aria-busy={!snapshot && !error}>
              <strong role="status">{status}</strong>
              <span>{t('settings.aiProviders.manus.scope')}</span>
            </div>
            <div className="manus-key-status-actions">
              {canViewUsage && (
                <button type="button" className="ai-provider-quiet-button" disabled={!!busy} onClick={() => void refreshUsage()}>
                  <AIProviderDirectoryIcon name="quota" />{t('settings.aiProviders.accounts.viewUsage')}
                </button>
              )}
              {(busy === 'account' || busy === 'usage') && (
                <span className="ai-provider-check-spinner" role="status" aria-label={t('common.loading')} />
              )}
              <AIProviderActionMenu label={t('settings.aiProviders.manus.actions')}>
                <button type="button" disabled={!!busy} onClick={() => void refreshAccount()}>
                  <RefreshIcon />{t('settings.aiProviders.manus.refresh')}
                </button>
                {provider.usage && (
                  <button type="button" disabled={!!busy} onClick={() => void refreshUsage()}>
                    <AIProviderDirectoryIcon name="quota" />{t('settings.aiProviders.accounts.viewUsage')}
                  </button>
                )}
                {configured && (
                  <button type="button" className="ai-provider-destructive-action" disabled={!!busy} onClick={async () => {
                    if (await confirm({ title: t('settings.aiProviders.manus.remove'), confirmLabel: clearLabel, destructive: true })) {
                      void mutate('clear_credential');
                    }
                  }}>{clearLabel}</button>
                )}
              </AIProviderActionMenu>
            </div>
          </div>
          {errorOutput}
          {snapshot && (
            <form className="manus-key-form" onSubmit={event => {
              event.preventDefault();
              if (secret.trim()) void mutate('save_credential', { secret, region, workspace_id: workspace });
            }}>
              <label>
                <span className="settings-label">{t(configured ? 'settings.aiProviders.manus.replaceLabel' : 'settings.aiProviders.manus.addLabel')}</span>
                <span className="manus-key-input">
                  <LockKeyhole aria-hidden="true" />
                  <input className="settings-input" type="password" autoComplete="off" value={secret}
                    placeholder={t(configured ? 'settings.aiProviders.manus.replace' : 'settings.aiProviders.manus.placeholder')}
                    disabled={!!busy} autoCapitalize="none" spellCheck={false} onChange={event => {
                      setSecret(event.target.value);
                      setDidSaveManusKey(false);
                    }} />
                </span>
              </label>
              <button className="settings-btn settings-btn-primary" disabled={!!busy || !secret.trim()}>
                {t(busy === 'save_credential' ? 'common.saving' : 'settings.aiProviders.manus.save')}
              </button>
              {didSaveManusKey && !accountError && (
                <p className="manus-key-feedback" role="status">
                  <CircleCheck aria-hidden="true" />{t('settings.aiProviders.manus.saveDone')}
                </p>
              )}
            </form>
          )}
        </div>
        {snapshot && (
          <div className="manus-key-card">
            <div className="manus-key-status">
              <span className="manus-key-icon" data-configured={jwtConfigured && !jwtExpired} data-expired={jwtExpired}>
                <ShieldCheck aria-hidden="true" />
              </span>
              <div className="ai-provider-account-identity-copy">
                <strong role="status">{t(jwtConfigured ? 'settings.aiProviders.manus.jwtSaved' : 'settings.aiProviders.manus.jwtMissing')}</strong>
                <span className={jwtExpired ? 'manus-key-expiry-expired' : undefined}>{jwtSubtitle}</span>
              </div>
              {jwtConfigured && (
                <div className="manus-key-status-actions">
                  <AIProviderActionMenu label={t('settings.aiProviders.manus.jwtActions')}>
                    {provider.usage && (
                      <button type="button" disabled={!!busy} onClick={() => void refreshUsage()}>
                        <AIProviderDirectoryIcon name="quota" />{t('settings.aiProviders.accounts.viewUsage')}
                      </button>
                    )}
                    <button type="button" disabled={!!busy} onClick={() => void refreshManusModels()}>
                      <RefreshIcon />{t('settings.aiProviders.manus.modelsFetch')}
                    </button>
                    <button type="button" className="ai-provider-destructive-action" disabled={!!busy} onClick={async () => {
                      if (await confirm({ title: t('settings.aiProviders.manus.jwtRemove'), confirmLabel: clearJwtLabel, destructive: true })) {
                        void mutate('clear_session_jwt');
                      }
                    }}>{clearJwtLabel}</button>
                  </AIProviderActionMenu>
                </div>
              )}
            </div>
            <form className="manus-key-form" onSubmit={event => {
              event.preventDefault();
              if (sessionJwt.trim()) void mutate('save_session_jwt', { secret: sessionJwt });
            }}>
              <label>
                <span className="settings-label">{t(jwtConfigured ? 'settings.aiProviders.manus.jwtReplaceLabel' : 'settings.aiProviders.manus.jwtAddLabel')}</span>
                <span className="manus-key-input">
                  <LockKeyhole aria-hidden="true" />
                  <input className="settings-input" type="password" autoComplete="off" value={sessionJwt}
                    placeholder={t(jwtConfigured ? 'settings.aiProviders.manus.jwtReplace' : 'settings.aiProviders.manus.jwtPlaceholder')}
                    disabled={!!busy} autoCapitalize="none" spellCheck={false} onChange={event => {
                      setSessionJwt(event.target.value);
                      setDidSaveManusJwt(false);
                    }} />
                </span>
              </label>
              <button className="settings-btn settings-btn-primary" disabled={!!busy || !sessionJwt.trim()}>
                {t(busy === 'save_session_jwt' ? 'common.saving' : 'settings.aiProviders.manus.jwtSave')}
              </button>
              {didSaveManusJwt && !accountError && (
                <p className="manus-key-feedback" role="status">
                  <CircleCheck aria-hidden="true" />{t('settings.aiProviders.manus.jwtSaveDone')}
                </p>
              )}
            </form>
          </div>
        )}
        {snapshot && (
          <div className="manus-key-card manus-models-card">
            <div className="manus-key-status">
              <span className="manus-key-icon" data-configured={!!manusModels?.length}>
                <Cpu aria-hidden="true" />
              </span>
              <div className="ai-provider-account-identity-copy">
                <strong>{t('settings.aiProviders.manus.modelsTitle')}</strong>
                <span>
                  {manusModels !== null
                    ? manusModels.length > 0
                      ? [
                        t('settings.aiProviders.manus.modelsLoadedCount', { count: manusModels.length }),
                        manusModelsCheckedAt > 0
                          ? t('settings.aiProviders.manus.modelsUpdatedAt', { time: new Date(manusModelsCheckedAt).toLocaleString() })
                          : '',
                      ].filter(Boolean).join(' · ')
                      : t('settings.aiProviders.manus.modelsEmptyTitle')
                    : !jwtConfigured
                      ? t('settings.aiProviders.manus.modelsNeedJwt')
                      : t('settings.aiProviders.manus.modelsHint')}
                </span>
              </div>
              <div className="manus-key-status-actions">
                <button type="button" className="ai-provider-quiet-button" disabled={!!busy || !jwtConfigured}
                  onClick={() => void refreshManusModels()}>
                  {busy === 'models'
                    ? <span className="ai-provider-check-spinner" role="status" aria-label={t('common.loading')} />
                    : <RefreshIcon />}
                  {t(manusModels ? 'settings.aiProviders.manus.modelsRefresh' : 'settings.aiProviders.manus.modelsFetch')}
                </button>
              </div>
            </div>
            {manusModelsError && <pre className="ai-provider-install-output error" role="alert">{manusModelsError}</pre>}
            {manusModels !== null && (
              <div className="manus-models-body">
                {manusModels.length === 0 ? (
                  <p className="ai-provider-account-note">{t('settings.aiProviders.manus.modelsEmptyHint')}</p>
                ) : (
                  <div className="manus-models-list" role="list">
                    {manusModels.map(item => {
                      const tierScore = [item.coding_tier, item.coding_score !== undefined ? String(item.coding_score) : '']
                        .filter(Boolean).join(' · ');
                      const priceText = item.input_price !== undefined && item.output_price !== undefined
                        ? `${formatModelPrice(item.input_price)} / ${formatModelPrice(item.output_price)}`
                        : '';
                      return (
                        <div className="manus-model-row" role="listitem" key={item.id}>
                          <div className="manus-model-head">
                            <strong>{item.display_name}</strong>
                            <div className="manus-model-badges">
                              {tierScore && <span className="manus-model-badge" data-tone="accent">{tierScore}</span>}
                              {item.sub_model_selectable && (
                                <span className="manus-model-badge">{t('settings.aiProviders.manus.modelSubagent')}</span>
                              )}
                              {item.speed_modes?.map(mode => (
                                <span className="manus-model-badge" key={mode}>{formatSpeedBadge(item, mode)}</span>
                              ))}
                            </div>
                          </div>
                          <div className="manus-model-foot">
                            <button type="button" className="manus-model-id" onClick={() => void copy(item.id)}>
                              <code>{item.id}</code>
                              <span>{t(copied === item.id ? 'settings.aiProviders.accounts.copied' : 'settings.aiProviders.accounts.copy')}</span>
                            </button>
                            <div className="manus-model-meta">
                              {item.context_tokens !== undefined && item.context_tokens > 0 && (
                                <span>{t('settings.aiProviders.manus.modelContext', { value: formatContextTokens(item.context_tokens) })}</span>
                              )}
                              {priceText && <span>{priceText}</span>}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {usageSection && <div className="manus-key-card">{usageSection}</div>}
        <div className="manus-key-help">
          <a className="manus-key-help-row" href="https://manus.im/app#settings/developers" target="_blank" rel="noopener noreferrer">
            {t('settings.aiProviders.manus.create')}<AIProviderDirectoryIcon name="external" />
          </a>
          <details>
            <summary className="manus-key-help-row">
              {t('settings.aiProviders.manus.precedence')}<AIProviderDirectoryIcon name="chevron" />
            </summary>
            <p className="ai-provider-account-note">{t('settings.aiProviders.manus.override')}</p>
          </details>
          <details>
            <summary className="manus-key-help-row">
              {t('settings.aiProviders.manus.jwtGuideTitle')}<AIProviderDirectoryIcon name="chevron" />
            </summary>
            <p className="ai-provider-account-note">{t('settings.aiProviders.manus.jwtGuideBody')}</p>
          </details>
        </div>
      </section>
    );
  }

  return (
    <section className="ai-provider-account-panel" aria-label={t('settings.aiProviders.accounts.title')}>
      <div className="ai-provider-account-identity">
        <span className="ai-provider-account-avatar" data-connected={!!connected && !signedOut}>
          <AIProviderDirectoryIcon name="account" />
        </span>
        <div className="ai-provider-account-identity-copy" aria-busy={!snapshot && !error}>
          <strong role="status">{snapshot ? accountLabel : error ? t('settings.aiProviders.accounts.title') : t('common.loading')}</strong>
          {snapshot && (identityDetails || accountName) && <span>{identityDetails || identityState}</span>}
        </div>
        <div className="ai-provider-install-actions">
          {onConnect && (
            <button type="button" className={`ai-provider-quiet-button${signedOut ? '' : ' icon-only'}`}
              aria-label={connectsLabel} title={connectsLabel} disabled={!!busy} onClick={onConnect}>
              {signedOut ? connectsLabel : <AIProviderDirectoryIcon name="account" />}
            </button>
          )}
          {provider.usage && (
            <button type="button" className="ai-provider-quiet-button icon-only" disabled={!!busy || showUnavailableUsage}
              aria-label={refreshUsageLabel} title={refreshUsageLabel} onClick={() => void refreshUsage()}>
              {busy === 'usage' ? <span className="ai-provider-check-spinner" aria-hidden="true" /> : <AIProviderDirectoryIcon name="quota" />}
            </button>
          )}
          <button type="button" className="ai-provider-quiet-button icon-only" disabled={!!busy} onClick={() => void refreshAccount()}
            aria-label={refreshLabel} title={refreshLabel}>
            {busy === 'account' ? <span className="ai-provider-check-spinner" aria-hidden="true" /> : <RefreshIcon />}
          </button>
        </div>
      </div>
      {errorOutput}
      {snapshot && (
        <>
          {!usageAccount && usageSection}
          {provider.id === 'agy' && <p className="ai-provider-account-note">{t('settings.aiProviders.auth.antigravity')}</p>}
          {shared && !snapshot.shared_storage && <p className="ai-provider-account-note">{t('settings.aiProviders.accounts.agyStorage')}</p>}
          {editableProfiles && (
            <div className="ai-provider-account-section">
              <div className="ai-provider-account-panel-head">
                <strong>{t('settings.aiProviders.accounts.saved')}</strong>
                <button type="button" className="ai-provider-quiet-button" disabled={!!busy || shared && !!snapshot.active_id}
                  onClick={() => setForm({ name: '' })}>
                  <AIProviderDirectoryIcon name="plus" />
                  {t(shared ? 'settings.aiProviders.accounts.saveCurrent' : 'settings.aiProviders.accounts.add')}
                </button>
              </div>
              {shared && <p className="ai-provider-account-note">{t('settings.aiProviders.accounts.agySaveHint')}</p>}
              {snapshot.active_id && (!shared || snapshot.system_account_saved) && (
                <button type="button" className="ai-provider-quiet-button" disabled={!!busy}
                  onClick={() => void mutate('select')}>{t('settings.aiProviders.accounts.useSystem')}</button>
              )}
              {filterProfiles && (
                <input type="search" className="settings-input ai-provider-account-filter" aria-label={t('settings.aiProviders.accounts.search')}
                  placeholder={t('settings.aiProviders.accounts.search')} value={filter} onChange={event => setFilter(event.target.value)} />
              )}
              {profileRows?.map(account => (
                <div className="ai-provider-account-row" key={account.id} data-current={snapshot.active_id === account.id}>
                  <span className="ai-provider-account-row-name">
                    <strong>{account.name}</strong>
                    {snapshot.active_id === account.id && <span className="ai-provider-current-account">
                      <AIProviderDirectoryIcon name="check" />{t('settings.aiProviders.accounts.active')}
                    </span>}
                  </span>
                  <div className="ai-provider-install-actions">
                    {snapshot.active_id !== account.id && (
                      <button type="button" className="ai-provider-quiet-button" disabled={!!busy}
                        onClick={() => void mutate('select', { account_id: account.id })}>{t('settings.aiProviders.accounts.select')}</button>
                    )}
                    {provider.id === 'claude' && (
                      <button type="button" className="ai-provider-quiet-button" disabled={!!busy}
                        onClick={() => void refreshUsage(account)}>{t('settings.aiProviders.accounts.viewUsage')}</button>
                    )}
                    <AIProviderActionMenu label={t('settings.aiProviders.accounts.accountActions', { name: account.name })}>
                      {!shared && (
                        <button type="button" disabled={!!busy}
                          onClick={() => void showSignIn(account)}>{t('settings.aiProviders.accounts.signInCommand')}</button>
                      )}
                      <button type="button" disabled={!!busy} onClick={() => setForm({ account, name: account.name })}>
                        {t('common.edit')}
                      </button>
                      <button type="button" className="ai-provider-destructive-action" disabled={!!busy} onClick={async () => {
                        if (await confirm({
                          title: t('common.delete'),
                          message: t(shared ? 'settings.aiProviders.accounts.removeSavedLogin' : 'settings.aiProviders.accounts.deleteConfirm', { name: account.name }),
                          confirmLabel: t('common.delete'),
                          destructive: true,
                        })) {
                          void mutate('delete', { account_id: account.id });
                        }
                      }}>{t('common.delete')}</button>
                    </AIProviderActionMenu>
                  </div>
                </div>
              ))}
              {form && (
                <form className="ai-provider-account-row" onSubmit={event => {
                  event.preventDefault();
                  void mutate(form.account ? 'rename' : 'add', { account_id: form.account?.id, name: form.name.trim() });
                }}>
                  <input className="settings-input" aria-label={t('settings.aiProviders.accounts.name')} autoFocus
                    placeholder={t('settings.aiProviders.accounts.name')} value={form.name}
                    onChange={event => setForm({ ...form, name: event.target.value })} />
                  <button className="settings-btn settings-btn-primary" disabled={!!busy || !form.name.trim()}>{t('common.save')}</button>
                  <button type="button" className="ai-provider-quiet-button" onClick={() => setForm(null)}>{t('common.cancel')}</button>
                </form>
              )}
              {profileCommand && (
                <div>
                  <p>{t('settings.aiProviders.accounts.signInOnServer', { name: profileCommand.name })}</p>
                  {command(profileCommand.command)}
                </div>
              )}
            </div>
          )}
          {snapshot.sign_in_command && (
            <details className="ai-provider-account-command-disclosure">
              <summary>{t('settings.aiProviders.accounts.signInCommand')}<AIProviderDirectoryIcon name="chevron" /></summary>
              {command(snapshot.sign_in_command)}
            </details>
          )}
          {provider.credential_kind && (
            <form className="ai-provider-credential-form" onSubmit={event => {
              event.preventDefault();
              if (secret.trim()) {
                void mutate('save_credential', { secret, region, workspace_id: workspace });
              } else if (provider.id === 'opencode') {
                void mutate('set_workspace', { workspace_id: workspace });
              }
            }}>
              {provider.regions && (
                <label className="settings-form-group">
                  <span className="settings-label">{t('settings.aiProviders.accounts.region')}</span>
                  <select className="settings-input" value={region} onChange={event => setRegion(event.target.value)}>
                    {provider.regions.map(site => <option key={site} value={site}>{t('settings.aiProviders.accounts.regions.' + site)}</option>)}
                  </select>
                </label>
              )}
              <label className="settings-form-group">
                <span className="settings-label">{t('settings.aiProviders.accounts.' + provider.credential_kind)}</span>
                <input className="settings-input" type="password" autoComplete="off" value={secret}
                  disabled={!!busy} autoCapitalize="none" spellCheck={false}
                  onChange={event => setSecret(event.target.value)} />
              </label>
              {provider.id === 'opencode' && (
                <label className="settings-form-group">
                  <span className="settings-label">{t('settings.aiProviders.accounts.workspace')}</span>
                  <input className="settings-input" placeholder="wrk_…" value={workspace}
                    onChange={event => setWorkspace(event.target.value)} />
                </label>
              )}
              <div className="ai-provider-install-actions">
                <button className="settings-btn settings-btn-primary"
                  disabled={!!busy || !secret.trim() && (provider.id !== 'opencode' || workspace.trim() === (snapshot.workspace_id || ''))}>
                  {t('common.save')}
                </button>
                {snapshot.configured && (
                  <button type="button" className="ai-provider-quiet-button ai-provider-destructive-action" disabled={!!busy}
                    onClick={async () => {
                      if (await confirm({
                        title: t('settings.aiProviders.accounts.clearCredential'),
                        confirmLabel: t('common.delete'),
                        destructive: true,
                      })) void mutate('clear_credential');
                    }}>{t('common.delete')}</button>
                )}
              </div>
            </form>
          )}
          {usageAccount && usageSection}
          {provider.website && (
            <a className="ai-provider-account-website" href={provider.website} target="_blank" rel="noopener noreferrer">
              {t('settings.aiProviders.accounts.providerWebsite')}<AIProviderDirectoryIcon name="external" />
            </a>
          )}
        </>
      )}
    </section>
  );
}
