import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  aiProviderUsageProvider,
  CODEX_ACCOUNT_CHANGED_EVENT,
  codexAccountStorageKey,
  MANUS_USAGE_CHANGED_EVENT,
  manusUsageStorageKey,
  fetchAIProviderUsage,
  formatQuotaDate,
  formatResetAt,
  formatWindowLabel,
  getCachedUsage,
  prettifyPlan,
  setCachedUsage,
  type AIProviderUsageProvider,
  type CodexUsage,
  type ClaudeUsage,
  type AntigravityUsage,
  type KimiUsage,
  type QoderUsage,
  type CursorUsage,
  type CodeBuddyUsage,
  type ManusUsage,
  type UsageWindow,
} from '../utils/aiProviderUsage';
import { CodexAccountSwitcher } from './CodexAccountSwitcher';
import { RefreshButton } from './RefreshButton';
import { HoverTip, UsageBar, UsageErrorTip, UsageRing } from './UsageRing';
import './AIProviderUsageCard.css';

interface AIProviderUsageCardProps {
  environmentId?: string;
  environmentName?: string;
  aiProviderType?: string;
  displayName?: string;
  refreshKey?: number;
  showPercentages?: boolean;
  canSwitchCodexAccount?: boolean;
}

function pctClass(pct: number): string {
  if (pct >= 80) return 'pct-hi';
  if (pct >= 50) return 'pct-mid';
  return 'pct-lo';
}

// Credit counts come back as floats (300.0); show whole numbers cleanly and keep
// at most one decimal for fractional pools.
function formatCredits(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

// CNY amounts from the Token 看板 API: whole amounts stay clean (¥1400),
// fractional ones keep two decimals (625.7965 -> ¥625.80).
function formatCNY(n: number): string {
  return Number.isInteger(n)
    ? n.toLocaleString()
    : n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatUSD(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function CodeBuddyBalance({ usage }: { usage: CodeBuddyUsage }) {
  const { t, i18n } = useTranslation();
  const used = usage.cost != null ? `¥${formatCNY(usage.cost)}` : usage.cost_text?.trim();
  const total = usage.quota != null ? `¥${formatCNY(usage.quota)}` : usage.quota_text?.trim();
  const amount = [used, total].filter(Boolean).join(' / ');
  const percent = usage.used_percent == null ? null
    : new Intl.NumberFormat(i18n.resolvedLanguage, { style: 'percent', maximumFractionDigits: 1 }).format(usage.used_percent / 100);
  return (
    <HoverTip tip={<>
      <span className="usage-tip-line usage-tip-head">{t('aiProviderUsage.codebuddyUsed', { used, total: total || '—' })}</span>
      {usage.quota == null && <span className="usage-tip-line">{t('aiProviderUsage.codebuddyQuotaUnavailable')}</span>}
      {usage.username && <span className="usage-tip-line">{usage.username}</span>}
    </>}>
      <span className="usage-balance" data-testid="codebuddy-usage">
        <UsageBar label={t('aiProviderUsage.monthToDate')} value={[amount, percent].filter(Boolean).join(' · ')}
          percent={usage.used_percent ?? undefined} />
      </span>
    </HoverTip>
  );
}

function ManusSpendSummary({ usage }: { usage: ManusUsage }) {
  const { t } = useTranslation();
  const cost = usage.internal_cost;
  if (!cost) return null;
  const monthValue = cost.month_cost_usd != null ? formatUSD(cost.month_cost_usd) : '—';
  const items = [
    { key: 'day', label: t('aiProviderUsage.manusToday'), value: cost.day_cost_usd },
    { key: 'week', label: t('aiProviderUsage.manusThisWeek'), value: cost.week_cost_usd },
    { key: 'month', label: t('aiProviderUsage.manusThisMonth'), value: cost.month_cost_usd },
  ];
  return (
    <HoverTip
      ariaLabel={`${t('aiProviderUsage.manusThisMonth')} ${monthValue}`}
      tip={
        <>
          <span className="usage-tip-line usage-tip-head">
            {cost.month
              ? t('aiProviderUsage.manusSpendTitle', { month: cost.month })
              : t('aiProviderUsage.manusSpendHeading')}
          </span>
          {items.map((item) => (
            <span key={item.key} className="usage-tip-line usage-tip-kv">
              <span>{item.label}</span>
              <strong>{item.value != null ? formatUSD(item.value) : t('aiProviderUsage.manusNoData')}</strong>
            </span>
          ))}
          {usage.email && <span className="usage-tip-line usage-tip-meta">{usage.email}</span>}
        </>
      }
    >
      <span className="usage-manus-spend" data-testid="manus-usage">
        <span className="usage-manus-label">{t('aiProviderUsage.manusThisMonth')}</span>
        <strong className="usage-manus-value">{monthValue}</strong>
      </span>
    </HoverTip>
  );
}

function UsageErrorIndicator({ message }: { message: string }) {
  const { t } = useTranslation();
  return <UsageErrorTip message={message} label={t('aiProviderUsage.error')} />;
}

interface AntigravityWindow {
  label: string;
  value: UsageWindow;
  withDate?: boolean;
}

function AntigravityQuotaGroup({
  name,
  windows,
  ringTitle,
}: {
  name: string;
  windows: AntigravityWindow[];
  ringTitle: (label: string, value: UsageWindow, withDate?: boolean) => ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <HoverTip
      tip={
        <>
          <span className="usage-tip-line usage-tip-head">
            {name} · {t('aiProviderUsage.used')}
          </span>
          {windows.map((window) => (
            <span key={window.label} className="usage-tip-line">
              {ringTitle(`${name} ${window.label}`, window.value, window.withDate)}
            </span>
          ))}
        </>
      }
    >
      <span
        className="usage-provider-quota"
        aria-label={`${name} ${t('aiProviderUsage.used')}, ${windows
          .map((window) => `${window.label} ${Math.round(window.value.used_percent)}%`)
          .join(', ')}`}
      >
        <span className="usage-provider-quota-head">
          <strong>{name}</strong>
          <span>{t('aiProviderUsage.used')}</span>
        </span>
        {windows.map((window) => {
          const percent = Math.max(0, Math.min(100, window.value.used_percent));
          const tier = pctClass(percent);
          return (
            <span key={window.label} className="usage-window-row">
              <span className="usage-window-period">{window.label}</span>
              <strong className={tier}>{Math.round(percent)}%</strong>
              <span className="usage-window-bar" aria-hidden="true">
                <span className={`usage-window-fill ${tier}`} style={{ width: `${percent}%` }} />
              </span>
            </span>
          );
        })}
      </span>
    </HoverTip>
  );
}

function UsageLane({
  label,
  usedPercent,
  tip,
  emphasis,
}: {
  label: string;
  usedPercent?: number;
  tip: ReactNode;
  emphasis?: boolean;
}) {
  const { t } = useTranslation();
  const percent = usedPercent == null ? undefined : Math.max(0, Math.min(100, usedPercent));
  const tier = percent == null ? '' : pctClass(percent);
  const percentLabel = percent == null ? '' : `${Math.round(percent)}%`;

  return (
    <HoverTip tip={tip} ariaLabel={percentLabel ? `${label} · ${t('aiProviderUsage.used')} ${percentLabel}` : label}>
      <span className={`usage-lane ${tier}${emphasis ? ' is-total' : ''}`}>
        {percent != null && percent > 0 && (
          <span className={`usage-lane-fill ${tier}`} style={{ width: `${percent}%` }} aria-hidden="true" />
        )}
        <span className="usage-lane-label">{label}</span>
        {percentLabel && <strong className={`usage-lane-value ${tier}`}>{percentLabel}</strong>}
      </span>
    </HoverTip>
  );
}

function UsageRefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  return <RefreshButton label={t('aiProviderUsage.refresh')} compact loading={loading} disabled={loading} onClick={onClick} />;
}

/** Compact quota strip shown in chat composer footers for supported AI Providers. */
export function AIProviderUsageCard({
  aiProviderType, displayName, environmentId, environmentName, refreshKey, showPercentages = true, canSwitchCodexAccount = false,
}: AIProviderUsageCardProps) {
  const provider = aiProviderUsageProvider(aiProviderType, displayName);
  if (!provider) return null;
  const scope = environmentId || 'local';
  return <AIProviderQuotaCard key={scope} provider={provider} environmentId={scope} environmentName={environmentName}
    refreshKey={refreshKey} showPercentages={showPercentages} canSwitchCodexAccount={canSwitchCodexAccount} />;
}

/** Full quota view for supported AI Providers with rate-limit rings and plan details.
 *
 *  Switching aiProvider type keeps the previously-fetched plan info on screen (from
 *  a localStorage cache that also survives page reloads) and refreshes it
 *  asynchronously — the new data swaps in only once its request returns, so
 *  there is no loading flash. A failed refresh keeps the last cached data and
 *  exposes the full error through a compact warning control. */
function AIProviderQuotaCard({ provider, environmentId, environmentName, refreshKey, showPercentages, canSwitchCodexAccount }: {
  provider: AIProviderUsageProvider;
  environmentId: string;
  environmentName?: string;
  refreshKey?: number;
  showPercentages: boolean;
  canSwitchCodexAccount: boolean;
}) {
  const { t } = useTranslation();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const local = environmentId === 'local';
  const [codex, setCodex] = useState<CodexUsage | null>(
    () => local ? getCachedUsage('codex') as CodexUsage | null : null,
  );
  const [claude, setClaude] = useState<ClaudeUsage | null>(
    () => local ? getCachedUsage('claude') as ClaudeUsage | null : null,
  );
  const [antigravity, setAntigravity] = useState<AntigravityUsage | null>(
    () => local ? getCachedUsage('antigravity') as AntigravityUsage | null : null,
  );
  const [kimi, setKimi] = useState<KimiUsage | null>(
    () => local ? getCachedUsage('kimi') as KimiUsage | null : null,
  );
  const [qoder, setQoder] = useState<QoderUsage | null>(
    () => local ? getCachedUsage('qoder') as QoderUsage | null : null,
  );
  const [cursor, setCursor] = useState<CursorUsage | null>(
    () => local ? getCachedUsage('cursor') as CursorUsage | null : null,
  );
  const [codebuddy, setCodebuddy] = useState<CodeBuddyUsage | null>(
    () => local ? getCachedUsage('codebuddy') as CodeBuddyUsage | null : null,
  );
  const [manus, setManus] = useState<ManusUsage | null>(
    () => local ? getCachedUsage('manus') as ManusUsage | null : null,
  );

  const load = useCallback((p: AIProviderUsageProvider) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError(null);
    fetchAIProviderUsage(p, signal, environmentId)
      .then((data) => {
        if (signal.aborted) return;
        if (local) setCachedUsage(p, data);
        if (p === 'codex') setCodex(data.codex ?? null);
        else if (p === 'claude') setClaude(data.claude ?? null);
        else if (p === 'antigravity') setAntigravity(data.antigravity ?? null);
        else if (p === 'kimi') setKimi(data.kimi ?? null);
        else if (p === 'qoder') setQoder(data.qoder ?? null);
        else if (p === 'cursor') setCursor(data.cursor ?? null);
        else if (p === 'codebuddy') setCodebuddy(data.codebuddy ?? null);
        else if (p === 'manus') setManus(data.manus ?? null);
      })
      .catch((reason: unknown) => {
        if (signal.aborted) return;
        // Preserve the last successful snapshot, but do not hide the live
        // refresh failure. The warning exposes the complete server message.
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
  }, [environmentId, local]);

  useEffect(() => {
    load(provider);
    return () => requestRef.current?.abort();
  }, [provider, load, refreshKey]);

  useEffect(() => {
    if (provider !== 'codex') return;
    const refresh = () => { setCodex(null); load('codex'); };
    const onAccountChanged = (event: Event) => {
      if ((event as CustomEvent<string>).detail === environmentId) refresh();
    };
    const storageKey = codexAccountStorageKey(environmentId);
    const onStorage = (event: StorageEvent) => { if (event.key === storageKey) refresh(); };
    window.addEventListener(CODEX_ACCOUNT_CHANGED_EVENT, onAccountChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CODEX_ACCOUNT_CHANGED_EVENT, onAccountChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, [provider, load, environmentId]);

  useEffect(() => {
    if (provider !== 'manus') return;
    const refresh = () => { setManus(null); load('manus'); };
    const onUsageChanged = (event: Event) => {
      if ((event as CustomEvent<string>).detail === environmentId) refresh();
    };
    const storageKey = manusUsageStorageKey(environmentId);
    const onStorage = (event: StorageEvent) => { if (event.key === storageKey) refresh(); };
    window.addEventListener(MANUS_USAGE_CHANGED_EVENT, onUsageChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(MANUS_USAGE_CHANGED_EVENT, onUsageChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, [provider, load, environmentId]);

  const ringTitle = (label: string, w: UsageWindow, withDate?: boolean) => {
    const usage = `${label} · ${t('aiProviderUsage.usedAmount', { amount: `${Math.round(w.used_percent)}%` })}`;
    if (w.reset_at <= 0 && w.reset_after_seconds <= 0) return usage;
    return `${usage} · ${t('aiProviderUsage.resetAt', { time: formatResetAt(w, withDate) })}`;
  };

  const current =
    provider === 'codex'
      ? codex
      : provider === 'claude'
        ? claude
        : provider === 'antigravity'
          ? antigravity
          : provider === 'qoder'
            ? qoder
            : provider === 'kimi'
              ? kimi
              : provider === 'codebuddy'
                ? codebuddy
                : provider === 'manus'
                  ? manus
                  : cursor;
  // Optional quota providers return no snapshot when their credential isn't configured.
  const showsUsage = (provider !== 'codebuddy' || codebuddy?.cost != null || !!codebuddy?.cost_text?.trim())
    && (provider !== 'manus' || !!manus?.internal_cost);
  if (!showsUsage && !error) return null;
  const readings = (
    <>
      {provider === 'codex' && (
        <CodexAccountSwitcher
          key={String(canSwitchCodexAccount)}
          usage={codex}
          showPercentages={showPercentages}
          canSwitch={canSwitchCodexAccount}
          environmentId={environmentId}
          environmentName={environmentName}
        />
      )}
      {loading && !current ? (
        <span className="usage-spin" aria-label={t('aiProviderUsage.loading')} />
      ) : provider === 'claude' && claude ? (
        <>
          {claude.plan_type && <span className="usage-inline-plan">{prettifyPlan(claude.plan_type)}</span>}
          {[
            { label: '5h', window: claude.five_hour },
            { label: '7d', window: claude.seven_day },
            { label: 'Opus', window: claude.seven_day_opus },
            ...(claude.weekly_scoped ?? []).map((window) => ({ label: window.label, window })),
          ].map(({ label, window }, index) => {
            if (!window) return null;
            return (
              <UsageRing
                key={`${label}-${index}`}
                percent={window.used_percent}
                caption={showPercentages ? `${Math.round(window.used_percent)}%` : undefined}
                label={label}
                labelOutside
                title={ringTitle(label, window)}
              />
            );
          })}
          {claude.extra_usage?.is_enabled && (
            <HoverTip
              tip={t('aiProviderUsage.claudeExtraUsage', {
                used: formatCredits(claude.extra_usage.used_credits ?? 0),
                limit: claude.extra_usage.monthly_limit == null
                  ? '—'
                  : formatCredits(claude.extra_usage.monthly_limit),
                currency: claude.extra_usage.currency || 'USD',
              })}
            >
              <span className="usage-inline-metric">
                <b>{formatCredits(claude.extra_usage.used_credits ?? 0)}</b>
                <span>{claude.extra_usage.currency || 'USD'}</span>
              </span>
            </HoverTip>
          )}
        </>
      ) : provider === 'antigravity' && antigravity ? (
        <>
          {/* A single quota group belongs to Gemini, even in the Claude fields. */}
          {(antigravity.claude_5h || antigravity.claude_weekly) && (
            <AntigravityQuotaGroup
              name={antigravity.gemini_5h || antigravity.gemini_weekly ? 'Claude' : 'Gemini'}
              windows={[
                ...(antigravity.claude_5h
                  ? [{ label: '5h', value: antigravity.claude_5h }]
                  : []),
                ...(antigravity.claude_weekly
                  ? [{ label: '7d', value: antigravity.claude_weekly, withDate: true }]
                  : []),
              ]}
              ringTitle={ringTitle}
            />
          )}
          {(antigravity.gemini_5h || antigravity.gemini_weekly) && (
            <AntigravityQuotaGroup
              name="Gemini"
              windows={[
                ...(antigravity.gemini_5h
                  ? [{ label: '5h', value: antigravity.gemini_5h }]
                  : []),
                ...(antigravity.gemini_weekly
                  ? [{ label: '7d', value: antigravity.gemini_weekly, withDate: true }]
                  : []),
              ]}
              ringTitle={ringTitle}
            />
          )}
        </>
      ) : provider === 'qoder' && qoder ? (
        <>
          <HoverTip
            tip={
              <>
                <span className="usage-tip-line usage-tip-head">
                  {t('aiProviderUsage.qoderUsed', { used: formatCredits(qoder.used), total: formatCredits(qoder.total) })}
                </span>
                {prettifyPlan(qoder.plan_type) && (
                  <span className="usage-tip-line">{prettifyPlan(qoder.plan_type)}</span>
                )}
                {qoder.expires_at ? (
                  <span className="usage-tip-line">
                    {t('aiProviderUsage.qoderExpires', { time: formatQuotaDate(qoder.expires_at) })}
                  </span>
                ) : null}
                {qoder.quota_exceeded && (
                  <span className="usage-tip-line">{t('aiProviderUsage.qoderExceeded')}</span>
                )}
              </>
            }
          >
            <span className="usage-inline-metric usage-qoder">
              <svg
                className="usage-metric-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v10M15 9.3c0-1.3-1.3-2-3-2s-3 .7-3 2c0 2.6 6 1.6 6 4.2 0 1.3-1.3 2-3 2s-3-.7-3-2" />
              </svg>
              <b className={qoder.quota_exceeded ? 'pct-hi' : pctClass(qoder.used_percent)}>
                {formatCredits(qoder.used)}
              </b>
              <span className="usage-qoder-total">/ {formatCredits(qoder.total)}</span>
              <span className="usage-qoder-bar" aria-hidden="true">
                <span
                  className={`usage-qoder-fill ${qoder.quota_exceeded ? 'pct-hi' : pctClass(qoder.used_percent)}`}
                  style={{ width: `${Math.max(0, Math.min(100, qoder.used_percent))}%` }}
                />
              </span>
            </span>
          </HoverTip>
        </>
      ) : provider === 'codebuddy' && codebuddy && showsUsage ? (
        <CodeBuddyBalance usage={codebuddy} />
      ) : provider === 'manus' && manus && showsUsage ? (
        <ManusSpendSummary usage={manus} />
      ) : provider === 'kimi' && kimi ? (
        <>
          {[kimi.weekly, kimi.five_hour].map((window, index) => {
            if (!window) return null;
            const label = formatWindowLabel(window.limit_window_seconds);
            return (
              <UsageRing
                key={index}
                percent={window.used_percent}
                caption={showPercentages ? `${Math.round(window.used_percent)}%` : undefined}
                label={label}
                labelOutside
                title={ringTitle(label, window)}
              />
            );
          })}
          {kimi.total && (
            <UsageRing
              percent={kimi.total.used_percent}
              caption={showPercentages ? `${Math.round(kimi.total.used_percent)}%` : undefined}
              label="Σ"
              labelOutside
              ariaLabel={ringTitle(t('aiProviderUsage.kimiTotal'), kimi.total)}
              title={
                <>
                  <span className="usage-tip-line usage-tip-head">
                    {ringTitle(t('aiProviderUsage.kimiTotal'), kimi.total)}
                  </span>
                  {kimi.parallel_limit ? (
                    <span className="usage-tip-line">
                      {t('aiProviderUsage.kimiParallel', { count: kimi.parallel_limit })}
                    </span>
                  ) : null}
                </>
              }
            />
          )}
        </>
      ) : provider === 'cursor' && cursor ? (
        <>
          {prettifyPlan(cursor.membership_type) && (
            <span className="usage-inline-plan">{prettifyPlan(cursor.membership_type)}</span>
          )}
          {[
            // The plan total leads the row and carries the emphasis; Auto and
            // API are the lanes that add up to it.
            { label: t('aiProviderUsage.cursorTotal'), value: cursor.primary_window, withDate: true, emphasis: true },
            { label: 'Auto', value: cursor.secondary_window, withDate: true },
            { label: 'API', value: cursor.tertiary_window, withDate: true },
            // Grok Bot periods are not monthly; let the date prefix follow the
            // window length like the other providers.
            { label: 'Grok', value: cursor.grok_bot_window },
          ].map(({ label, value, withDate, emphasis }) => {
            if (!value) return null;
            return (
              <UsageLane
                key={label}
                label={label}
                usedPercent={value.used_percent}
                emphasis={emphasis}
                tip={ringTitle(label, value, withDate)}
              />
            );
          })}
        </>
      ) : null}

      {error && <UsageErrorIndicator message={error} />}
    </>
  );
  return (
    <div className="ai-provider-usage-inline" data-testid="ai-provider-usage-card" data-provider={provider}>
      <div className="usage-readings">{readings}</div>
      {showsUsage ? <UsageRefreshButton loading={loading} onClick={() => load(provider)} />
        : <button type="button" className="usage-retry" onClick={() => load(provider)}>{t('common.retry')}</button>}
    </div>
  );
}
