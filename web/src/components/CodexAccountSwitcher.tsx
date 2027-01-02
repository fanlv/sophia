import { Check, ChevronRight, CircleUserRound, KeyRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { fetchCodexAccounts, mutateCodexAccount, type CodexAccount, type CodexAccountsResponse } from '../api/codexAccounts';
import { useCodexAccountUsage } from '../hooks/useCodexAccountUsage';
import { codexPlanLabel, notifyCodexAccountChanged, notifyCodexUsageChanged, type CodexUsage } from '../utils/aiProviderUsage';
import { CodexUsageIndicators } from './CodexUsageIndicators';
import { FormDialog } from './FormDialog';
import { HoverTip } from './UsageRing';

export function CodexAccountSwitcher({ usage, showPercentages, canSwitch, environmentId, environmentName }: {
  usage: CodexUsage | null;
  showPercentages: boolean;
  canSwitch: boolean;
  environmentId: string;
  environmentName?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = t('settings.codexAccounts.switchTitle');
  const plan = codexPlanLabel(usage?.plan_type, t);
  const unavailable = t('aiProviderUsage.codexUsageUnavailable');
  const hasUsageDetails = usage && (usage.primary_window || usage.secondary_window || usage.spend_limit);
  const email = usage?.email?.trim();
  const dialog = { open, onOpen: () => setOpen(true) };

  return <>
    {(canSwitch || plan || email || (usage?.reset_credits ?? 0) > 0) && <HoverTip
      className="usage-inline-switch"
      ariaLabel={plan ? `${plan} · ${label}` : label}
      dialog={dialog}
      tip={<>
        {email && <span className="usage-tip-line">{email}</span>}
        {hasUsageDetails ? <CodexUsageIndicators usage={usage} display="summary" /> : <span className="usage-tip-line">{unavailable}</span>}
      </>}
    >
      <span className="usage-inline-plan">
        {plan || t('aiProviderUsage.codexAccount')}
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="m3 4.5 3 3 3-3" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </HoverTip>}
    {usage && !hasUsageDetails && (
      <span className="usage-lane-label">{unavailable}</span>
    )}
    {usage && <CodexUsageIndicators usage={usage} display="composer" showPercentages={showPercentages} spendDialog={dialog} />}
    {open && createPortal(
      <CodexAccountSwitchDialog environmentId={environmentId} environmentName={environmentName}
        canSwitch={canSwitch} usage={usage} onClose={() => setOpen(false)} />,
      document.body,
    )}
  </>;
}

function CodexSwitchAccountCard({ account, revision, environmentId, current, currentUsage, blockedReason, switching, onRetry, onActivate }: {
  account?: CodexAccount;
  revision?: string;
  environmentId: string;
  current?: boolean;
  currentUsage?: CodexUsage | null;
  blockedReason?: string;
  switching: boolean;
  onRetry?: () => void;
  onActivate?: () => void;
}) {
  const { t } = useTranslation();
  const apiKey = account?.auth_type === 'api_key';
  const { snapshot, loading, error } = useCodexAccountUsage(
    current ? undefined : account?.id, account?.auth_type === 'chatgpt' && !blockedReason ? revision : undefined, 0, environmentId,
  );
  const usage = snapshot?.usage ?? currentUsage;
  const failure = blockedReason || error;
  const email = account?.email?.trim() || usage?.email?.trim();
  const name = account?.name.trim() || email || t(apiKey ? 'settings.codexAccounts.apiKey' : 'aiProviderUsage.codexAccount');
  const plan = apiKey ? t('settings.codexAccounts.apiKey') : codexPlanLabel(usage?.plan_type, t);
  const Icon = apiKey ? KeyRound : CircleUserRound;
  const identity = <>
    <span className="codex-switch-account-icon" aria-hidden="true"><Icon size={18} /></span>
    <span className="codex-switch-identity">
      <strong>{name}</strong>
      {email && email !== name && <small>{email}</small>}
    </span>
    {plan && <span className="codex-switch-plan">{plan}</span>}
    {current && <Check className="codex-switch-check" size={16} aria-hidden="true" />}
    {onActivate && <ChevronRight className="codex-switch-chevron" size={16} aria-hidden="true" />}
  </>;

  return <div className="codex-switch-account" data-current={current || undefined}>
    {onActivate
      ? <button type="button" className="codex-switch-option" disabled={switching} onClick={onActivate}
          aria-description={t('settings.codexAccounts.activate')}>{identity}</button>
      : <div className="codex-switch-option" aria-current={current || undefined}>{identity}</div>}
    <div className="codex-switch-usage">
      {failure ? <details className="codex-switch-usage-error">
        <summary>{t(blockedReason ? 'settings.codexAccounts.usageBlocked' : 'settings.codexAccounts.usageError')}</summary>
        <pre className="codex-switch-error">{failure}</pre>
        {onRetry && <button type="button" className="timer-button" disabled={switching} onClick={onRetry}>
          {t('settings.codexAccounts.retry')}
        </button>}
      </details> : loading ? <span role="status">{t('aiProviderUsage.loading')}</span>
        : apiKey ? <span>{t('settings.codexAccounts.usageAPIKey')}</span>
        : usage && (usage.primary_window || usage.secondary_window || usage.spend_limit || usage.reset_credits > 0)
          ? <CodexUsageIndicators usage={usage} display="account" />
          : <span>{t('aiProviderUsage.codexUsageUnavailable')}</span>}
    </div>
  </div>;
}

function CodexAccountSwitchDialog({ environmentId, environmentName, canSwitch, usage, onClose }: {
  environmentId: string;
  environmentName?: string;
  canSwitch: boolean;
  usage: CodexUsage | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<CodexAccountsResponse | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [switching, setSwitching] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    if (!canSwitch) return;
    const controller = new AbortController();
    fetchCodexAccounts(controller.signal, environmentId).then(
      result => {
        if (controller.signal.aborted) return;
        setSnapshot(result);
        if (attempt > 0) notifyCodexUsageChanged(environmentId);
      },
      reason => { if (!controller.signal.aborted) setError(String(reason)); },
    );
    return () => controller.abort();
  }, [attempt, canSwitch, environmentId]);

  const current = snapshot?.current.account;
  const alternatives = snapshot?.accounts.filter(account => account.id !== snapshot.current.managed_id) ?? [];
  const label = (key: string) => t('settings.codexAccounts.' + key);
  const location = environmentId === 'local' ? t('executionEnvironments.local') : environmentName;
  const currentTitle = [location, label('currentAccount')].filter(Boolean).join(' · ');

  const retry = () => {
    if (pending.current) return;
    setSnapshot(null);
    setError('');
    setAttempt(value => value + 1);
  };

  const activate = async (accountId: string) => {
    if (!canSwitch || !snapshot || pending.current) return;
    pending.current = true;
    setSwitching(true);
    setError('');
    try {
      const result = await mutateCodexAccount(snapshot, 'activate', accountId, {}, undefined, environmentId);
      notifyCodexAccountChanged(environmentId);
      if (result.warning) {
        setSnapshot(result);
        setError(result.warning);
      } else {
        onClose();
      }
    } catch (reason) {
      // Reload the current revisions before another switch, including after a lost response.
      setSnapshot(null);
      setError(String(reason));
    } finally {
      pending.current = false;
      setSwitching(false);
    }
  };

  return (
    <FormDialog
      title={label('switchTitle')}
      className="codex-switch-dialog"
      busy={switching}
      onClose={onClose}
      onSubmit={event => { event.preventDefault(); event.stopPropagation(); }}
      actions={error && !snapshot && (
        <button type="button" className="timer-button" onClick={retry}>{label('retry')}</button>
      )}
    >
      {error && <pre className="codex-switch-error" role="alert">{error}</pre>}
      {switching && <p className="form-dialog-message" role="status">{label('switchingAccount')}</p>}
      {canSwitch && !snapshot && !error && <p className="form-dialog-message" role="status">{label('loadingAccounts')}</p>}
      <div className="codex-switch-sections">
        {((canSwitch && current) || !canSwitch) && <section>
          <h3>{currentTitle}</h3>
          <CodexSwitchAccountCard account={canSwitch ? current : undefined} current environmentId={environmentId}
            revision={snapshot?.live_revision} currentUsage={canSwitch ? undefined : usage} blockedReason={snapshot?.current.blocked_reason}
            switching={switching} onRetry={canSwitch ? retry : undefined} />
        </section>}
        {canSwitch && snapshot && alternatives.length > 0 && <section>
          <h3>{label('otherAccounts')}</h3>
          <ul className="codex-switch-list" role="list">
            {alternatives.map(account => <li key={account.id}>
              <CodexSwitchAccountCard account={account} revision={snapshot.revision} environmentId={environmentId}
                switching={switching} onRetry={retry} onActivate={() => { void activate(account.id); }} />
            </li>)}
          </ul>
        </section>}
        {canSwitch && snapshot && alternatives.length === 0 && <p className="form-dialog-message">
          {label(current ? 'noOtherAccounts' : 'emptyTitle')}
        </p>}
      </div>
    </FormDialog>
  );
}
