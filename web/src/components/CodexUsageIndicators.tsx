import { Ticket } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  codexSpendUsed, formatCodexSpendAmount, formatCodexWindowLabel, formatQuotaDate, formatResetAt, formatWindowLabel,
  type CodexSpendLimit, type CodexUsage,
} from '../utils/aiProviderUsage';
import { HoverTip, UsageBar, UsageRing } from './UsageRing';
import './CodexUsageIndicators.css';

type UsageDisplay = 'bar' | 'account';
type CodexUsageIndicatorsProps = { usage: CodexUsage } & (
  | { display: 'composer'; showPercentages: boolean; openAccounts: () => void }
  | { display: UsageDisplay }
);

function percentLabel(percent: number, locale: string | undefined) {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
    .format(Math.max(0, Math.min(100, percent)) / 100);
}

function CodexUsageTrigger({ label, openAccounts, children }: { label: string; openAccounts: () => void; children: ReactNode }) {
  return <button type="button" className="usage-tip-anchor" aria-label={label} aria-haspopup="dialog" onClick={openAccounts}>
    {children}
  </button>;
}

function CodexUsageIndicator({ label, percent, usedLabel, caption, ariaLabel, tip, compact, openAccounts }: {
  label: string;
  percent?: number;
  usedLabel?: string;
  caption?: string;
  ariaLabel: string;
  tip: ReactNode;
  compact?: boolean;
  openAccounts?: () => void;
}) {
  const bar = <UsageBar label={label} value={usedLabel} percent={percent} caption={caption} compact={compact} />;
  return openAccounts ? <CodexUsageTrigger label={ariaLabel} openAccounts={openAccounts}>{bar}</CodexUsageTrigger>
    : <HoverTip tip={tip} ariaLabel={ariaLabel}>{bar}</HoverTip>;
}

export function CodexUsageIndicators(props: CodexUsageIndicatorsProps) {
  const { usage, display } = props;
  const { t, i18n } = useTranslation();
  const hasRateWindow = Boolean(usage.primary_window || usage.secondary_window);
  const showResetCredits = usage.reset_credits > 0 || hasRateWindow;
  const credits = t('settings.codexAccounts.resetCardSummary', { count: usage.reset_credits });
  const expiries = usage.reset_credit_expiries ?? [];
  const openAccounts = display === 'composer' ? props.openAccounts : undefined;

  return <>
    {[usage.primary_window, usage.secondary_window].map((window, index) => {
      if (!window) return null;
      const label = display !== 'bar' && window.limit_window_seconds > 0
        ? formatWindowLabel(window.limit_window_seconds)
        : formatCodexWindowLabel(window.limit_window_seconds, t);
      const amount = percentLabel(window.used_percent, i18n.resolvedLanguage);
      const used = t('aiProviderUsage.usedAmount', { amount });
      const remaining = t('aiProviderUsage.remainingAmount', { amount: percentLabel(100 - window.used_percent, i18n.resolvedLanguage) });
      const reset = window.reset_at > 0 || window.reset_after_seconds > 0
        ? t('aiProviderUsage.resetAt', { time: formatResetAt(window) })
        : undefined;
      const description = [label, used, remaining, reset].filter(Boolean).join(' · ');
      if (display === 'account') return <UsageRing
        key={index}
        percent={window.used_percent}
        tone={window.used_percent >= 100 ? 'pct-hi' : window.used_percent >= 80 ? 'pct-mid' : 'pct-lo'}
        label={`${label} ${amount}`}
        labelOutside
        title={description}
      />;
      return <CodexUsageIndicator
        key={index}
        label={label}
        compact={display === 'composer'}
        percent={window.used_percent}
        usedLabel={display === 'composer' ? (props.showPercentages ? amount : undefined) : remaining}
        caption={display === 'composer' ? undefined : [used, reset].filter(Boolean).join(' · ')}
        ariaLabel={description}
        openAccounts={openAccounts}
        tip={<>
          <span className="usage-tip-line usage-tip-head">{label} · {used}</span>
          {reset && <span className="usage-tip-line">{reset}</span>}
        </>}
      />;
    })}
    {showResetCredits && openAccounts && (
      <CodexUsageTrigger label={credits} openAccounts={openAccounts}>
        <span className="codex-composer-credits">
          <Ticket size={14} aria-hidden="true" />
          {t('settings.codexAccounts.resetCards')} {usage.reset_credits}
        </span>
      </CodexUsageTrigger>
    )}
    {showResetCredits && display === 'account' && (
      <span className="codex-switch-credits">
        {expiries.length > 0 ? <HoverTip ariaLabel={credits} scrollable tip={expiries.map((expiry, index) => (
          <span key={index} className="usage-tip-line">{t('aiProviderUsage.creditExpiry', { time: formatQuotaDate(expiry) })}</span>
        ))}>{credits}</HoverTip> : credits}
      </span>
    )}
    {usage.spend_limit && <CodexSpendIndicator
      spend={usage.spend_limit}
      openAccounts={openAccounts}
    />}
  </>;
}

function CodexSpendIndicator({ spend, openAccounts }: { spend: CodexSpendLimit; openAccounts?: () => void }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const used = codexSpendUsed(spend);
  const percent = spend.used_percent ?? (used != null && spend.limit != null && spend.limit > 0
    ? used / spend.limit * 100
    : spend.reached ? 100 : undefined);
  const percentText = percent == null ? undefined : percentLabel(percent, locale);
  const remaining = spend.remaining ?? (spend.limit != null && used != null ? Math.max(0, spend.limit - used) : undefined);
  const remainingLine = remaining == null ? undefined
    : t('aiProviderUsage.remainingAmount', { amount: formatCodexSpendAmount(remaining, spend.unit, locale, t) });
  const spending = t('settings.codexAccounts.spend');

  function spendAmounts(wholeUnits = false) {
    const amount = (value: number, unit: string | undefined) => formatCodexSpendAmount(value, unit, locale, t, wholeUnits);
    const cap = spend.limit == null ? undefined : amount(spend.limit, spend.unit);
    const numeratorUnit = cap && spend.unit?.trim().toLowerCase() !== 'usd' ? undefined : spend.unit;
    const usedAmount = used == null ? undefined : amount(used, numeratorUnit);
    const ratio = usedAmount && cap ? `${usedAmount} / ${cap}` : undefined;
    const usedLine = usedAmount && t('aiProviderUsage.usedAmount', { amount: ratio ?? usedAmount });
    const capLine = !usedAmount && cap ? t('aiProviderUsage.codexSpendCap', { amount: cap }) : undefined;
    return { usedLine, capLine, caption: ratio ?? usedLine ?? capLine };
  }

  const amounts = spendAmounts();
  const { usedLine, capLine } = amounts;
  const percentLine = percentText && t('aiProviderUsage.usedAmount', { amount: percentText });
  const title = t(spend.reached ? 'aiProviderUsage.codexSpendReached' : 'aiProviderUsage.codexSpendLimit');
  const unavailable = !percentLine && !usedLine && !capLine && !remainingLine ? t('aiProviderUsage.codexUsageUnavailable') : undefined;
  const value = [percentLine, usedLine ?? capLine].filter(Boolean).join(' · ') || unavailable;
  const reset = spend.reset_at != null && spend.reset_at > 0
    ? t('aiProviderUsage.resetAt', { time: formatQuotaDate(spend.reset_at) }) : undefined;
  const summary = spendAmounts(true).caption;
  const compactUsage = [summary, percentText].filter(Boolean).join(' · ') || remainingLine || unavailable;
  const caption = [amounts.caption ?? unavailable, remainingLine && percentLine, reset].filter(Boolean).join(' · ');

  return <CodexUsageIndicator
    label={spend.reached ? title : spending}
    percent={percent}
    usedLabel={openAccounts ? compactUsage : remainingLine ?? percentLine}
    ariaLabel={[title, value, remainingLine, reset].filter(Boolean).join(' · ')}
    caption={openAccounts ? undefined : caption}
    openAccounts={openAccounts}
    tip={<>
      <span className="usage-tip-line usage-tip-head">{title}</span>
      {remainingLine && <span className="usage-tip-line">{remainingLine}</span>}
      {percentLine && <span className="usage-tip-line">{percentLine}</span>}
      {usedLine && <span className="usage-tip-line">{usedLine}</span>}
      {capLine && <span className="usage-tip-line">{capLine}</span>}
      {unavailable && <span className="usage-tip-line">{unavailable}</span>}
      {reset && <span className="usage-tip-line">{reset}</span>}
    </>}
  />;
}
