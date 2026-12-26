import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PanelDialog } from './PanelDialog';
import { AIProviderInstallSettings } from './settings/AIProviderInstallSettings';
import { useTranslation } from 'react-i18next';
import {
  aiProviderUsageProvider,
  CODEX_ACCOUNT_CHANGED_EVENT,
  CODEX_ACCOUNT_STORAGE_KEY,
  codexPlanLabel,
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
  type UsageWindow,
} from '../utils/aiProviderUsage';
import { CodexUsageIndicators } from './CodexUsageIndicators';
import { CodexAccountSwitcher } from './CodexAccountSwitcher';
import { RefreshButton } from './RefreshButton';
import { HoverTip, UsageErrorTip, UsageRing } from './UsageRing';
import './AIProviderUsageCard.css';

interface AIProviderUsageCardProps {
  environmentId?: string;
  aiProviderType?: string;
  displayName?: string;
  refreshKey?: number;
  showPercentages?: boolean;
  canSwitchCodexAccount?: boolean;
  children: ReactNode;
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

function UsageErrorIndicator({ message }: { message: string }) {
  const { t } = useTranslation();
  return <UsageErrorTip message={message} label={t('aiProviderUsage.error')} />;
}

interface AntigravityWindow {
  label: string;
  value: UsageWindow;
  withDate?: boolean;
}

/** Antigravity exposes two independent quota pools. A named, two-row meter is
 *  easier to scan than four adjacent rings: the model, window, percentage and
 *  pressure are all visible without opening the tooltip. */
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

/** Horizontal percent pill for one named quota lane. Cursor labels its lanes
 *  with words (plan total / Auto / API / Grok Bot) instead of the short window
 *  durations the rings were built for, and a word does not fit inside a 20px
 *  ring. The pill shows the lane name and its percentage directly — the used
 *  share tints the pill from the left — so nothing needs hovering to be read;
 *  the reset time still lives in the shared tooltip. */
function UsageLanePill({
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

function CodexQuotaDetails({ value, showPercentages, canSwitchAccount }: {
  value: CodexUsage | null; showPercentages: boolean; canSwitchAccount: boolean;
}) {
  const { t } = useTranslation();
  const planLabel = codexPlanLabel(value?.plan_type, t);
  const email = value?.email?.trim();
  const plan = planLabel || t('aiProviderUsage.codexAccount');
  const planChip = <span className="usage-inline-plan">{plan}</span>;

  return (
    <>
      {canSwitchAccount ? <CodexAccountSwitcher plan={plan} email={email} />
        : email ? <HoverTip tip={email}>{planChip}</HoverTip> : planLabel && planChip}
      {value && !value.primary_window && !value.secondary_window && !value.spend_limit && (
        <span className="usage-lane-label">{t('aiProviderUsage.codexUsageUnavailable')}</span>
      )}
      {value && <CodexUsageIndicators usage={value} showPercentages={showPercentages} />}
    </>
  );
}

/** Compact quota strip shown in chat composer footers for supported AI Providers. */
export function AIProviderUsageCard({
  aiProviderType, displayName, environmentId, refreshKey, showPercentages = false, canSwitchCodexAccount = false, children,
}: AIProviderUsageCardProps) {
  const provider = aiProviderUsageProvider(aiProviderType, displayName);
  if (!provider) return children;
  return <AIProviderQuotaCard key={environmentId || 'local'} provider={provider} environmentId={environmentId}
    refreshKey={refreshKey} showPercentages={showPercentages} canSwitchCodexAccount={canSwitchCodexAccount}>
    {children}
  </AIProviderQuotaCard>;
}

/** Full quota view for supported AI Providers with rate-limit rings and plan details.
 *
 *  Switching aiProvider type keeps the previously-fetched plan info on screen (from
 *  a localStorage cache that also survives page reloads) and refreshes it
 *  asynchronously — the new data swaps in only once its request returns, so
 *  there is no loading flash. A failed refresh keeps the last cached data and
 *  exposes the full error through a compact warning control. */
function AIProviderQuotaCard({ provider, environmentId, refreshKey, showPercentages, canSwitchCodexAccount, children }: {
  provider: AIProviderUsageProvider;
  environmentId?: string;
  refreshKey?: number;
  showPercentages: boolean;
  canSwitchCodexAccount: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const [remoteAccountsOpen, setRemoteAccountsOpen] = useState(false);
  const local = !environmentId || environmentId === 'local';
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
    if (provider !== 'codex' || !local) return;
    const refresh = () => { setCodex(null); load('codex'); };
    const onStorage = (event: StorageEvent) => { if (event.key === CODEX_ACCOUNT_STORAGE_KEY) refresh(); };
    window.addEventListener(CODEX_ACCOUNT_CHANGED_EVENT, refresh);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CODEX_ACCOUNT_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', onStorage);
    };
  }, [provider, load, local]);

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
                : cursor;
  return (
    <div className="ai-provider-usage-inline" data-testid="ai-provider-usage-card" data-provider={provider}>
      {provider === 'codex' && <CodexQuotaDetails value={codex} showPercentages={showPercentages}
        canSwitchAccount={local && canSwitchCodexAccount} />}
      {provider === 'codex' && !local && canSwitchCodexAccount && environmentId && <>
        <button type="button" className="usage-inline-plan" onClick={() => setRemoteAccountsOpen(true)}>
          {t('remoteProviders.codexAccounts')}
        </button>
        {remoteAccountsOpen && createPortal(
          <PanelDialog title={t('remoteProviders.codexAccounts')} onClose={() => { setRemoteAccountsOpen(false); load('codex'); }}>
            <AIProviderInstallSettings key={environmentId} environmentId={environmentId} initialProvider="codex" />
          </PanelDialog>, document.body)}
      </>}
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
      ) : provider === 'codebuddy' && codebuddy ? (
        <>
          <HoverTip
            tip={
              <>
                <span className="usage-tip-line usage-tip-head">
                  {t('aiProviderUsage.codebuddyUsed', {
                    used: codebuddy.cost != null ? `¥${formatCNY(codebuddy.cost)}` : codebuddy.cost_text,
                    total: codebuddy.quota != null ? `¥${formatCNY(codebuddy.quota)}` : codebuddy.quota_text,
                  })}
                </span>
                {codebuddy.quota == null && (
                  <span className="usage-tip-line">{t('aiProviderUsage.codebuddyQuotaUnavailable')}</span>
                )}
                {codebuddy.username && <span className="usage-tip-line">{codebuddy.username}</span>}
              </>
            }
          >
            <span className="usage-inline-metric usage-codebuddy" data-testid="codebuddy-usage">
              <b className={codebuddy.used_percent != null ? pctClass(codebuddy.used_percent) : ''}>
                {codebuddy.cost != null ? `¥${formatCNY(codebuddy.cost)}` : codebuddy.cost_text}
              </b>
              <span className="usage-qoder-total">
                / {codebuddy.quota != null ? `¥${formatCNY(codebuddy.quota)}` : codebuddy.quota_text}
              </span>
            </span>
          </HoverTip>
        </>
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
              <UsageLanePill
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
      <div className="chat-input-send-actions">
        <UsageRefreshButton loading={loading} onClick={() => load(provider)} />
        {children}
      </div>
    </div>
  );
}
