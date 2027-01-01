import { Ticket } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  codexSpendUsed, formatCodexSpendAmount, formatCodexWindowLabel, formatQuotaDate, formatResetAt, formatWindowLabel,
  type CodexSpendLimit, type CodexUsage,
} from '../utils/aiProviderUsage';
import { HoverTip, UsageRing } from './UsageRing';
import './CodexUsageIndicators.css';

type UsageDisplay = 'ring' | 'bar' | 'overview';

function percentLabel(percent: number, locale: string | undefined) {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
    .format(Math.max(0, Math.min(100, percent)) / 100);
}

function CodexUsageIndicator({ display, label, ringLabel, fitRingLabel, percent, usedLabel, caption, ariaLabel, tip }: {
  display: UsageDisplay | 'compact';
  label: string;
  ringLabel: string;
  fitRingLabel?: boolean;
  percent?: number;
  usedLabel?: string;
  caption?: string;
  ariaLabel: string;
  tip: ReactNode;
}) {
  if (display === 'ring') {
    return <UsageRing label={ringLabel} labelOutside={!fitRingLabel} fitLabel={fitRingLabel}
      percent={percent} caption={caption} ariaLabel={ariaLabel} title={tip} scrollable />;
  }

  const used = percent == null ? undefined : Math.max(0, Math.min(100, percent));
  const bar = (
    <span className="codex-quota-bar">
      <span className="codex-quota-caption">
        <span>{label}</span>
        {usedLabel && <strong>{usedLabel}</strong>}
      </span>
      {used != null && <meter max={100} value={used} aria-hidden="true"
        data-tone={used >= 80 ? 'danger' : used >= 50 ? 'warning' : undefined} />}
      {caption && <span className="codex-quota-amount">{caption}</span>}
    </span>
  );
  return display === 'overview' ? bar : <HoverTip tip={tip} ariaLabel={ariaLabel} scrollable={display === 'compact'}>{bar}</HoverTip>;
}

export function CodexUsageIndicators({ usage, display = 'ring', showPercentages = false }: {
  usage: CodexUsage; display?: UsageDisplay; showPercentages?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const hasRateWindow = Boolean(usage.primary_window || usage.secondary_window);
  const showResetCredits = usage.reset_credits > 0 || hasRateWindow;
  const credits = t('settings.codexAccounts.resetCardSummary', { count: usage.reset_credits });
  const overview = display === 'ring' ? (
    <span className="codex-composer-overview">
      <strong>{t('aiProviderUsage.codexUsage')}</strong>
      <CodexUsageIndicators usage={usage} display="overview" />
    </span>
  ) : null;

  return <>
    {[usage.primary_window, usage.secondary_window].map((window, index) => {
      if (!window) return null;
      const ringLabel = window.limit_window_seconds > 0 ? formatWindowLabel(window.limit_window_seconds) : '—';
      const label = display !== 'ring' || window.limit_window_seconds <= 0
        ? formatCodexWindowLabel(window.limit_window_seconds, t)
        : ringLabel;
      const amount = percentLabel(window.used_percent, i18n.resolvedLanguage);
      const used = t('aiProviderUsage.usedAmount', { amount });
      const reset = window.reset_at > 0 || window.reset_after_seconds > 0
        ? t('aiProviderUsage.resetAt', { time: formatResetAt(window) })
        : undefined;
      return <CodexUsageIndicator
        key={index}
        display={display}
        label={label}
        ringLabel={ringLabel}
        percent={window.used_percent}
        usedLabel={used}
        caption={display === 'ring' ? (showPercentages ? amount : undefined) : reset}
        ariaLabel={`${label} · ${used}`}
        tip={overview ?? <>
          <span className="usage-tip-line usage-tip-head">{label} · {used}</span>
          {reset && <span className="usage-tip-line">{reset}</span>}
        </>}
      />;
    })}
    {showResetCredits && display === 'ring' && (
      <HoverTip tip={overview} ariaLabel={credits} scrollable>
        <span className="codex-composer-credits">
          <Ticket size={14} aria-hidden="true" />
          {t('settings.codexAccounts.resetCards')} {usage.reset_credits}
        </span>
      </HoverTip>
    )}
    {showResetCredits && display === 'overview' && (
      <span>
        <span className="usage-tip-line">{credits}</span>
        {(usage.reset_credit_expiries ?? []).map((expiry, index) => (
          <span key={index} className="usage-tip-line">
            {t('aiProviderUsage.creditExpiry', { time: formatQuotaDate(expiry) })}
          </span>
        ))}
      </span>
    )}
    {usage.spend_limit && <CodexSpendIndicator
      spend={usage.spend_limit}
      display={display === 'ring' && !showResetCredits ? 'compact' : display}
      overview={overview}
    />}
  </>;
}

function CodexSpendIndicator({ spend, display, overview }: { spend: CodexSpendLimit; display: UsageDisplay | 'compact'; overview: ReactNode }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const used = codexSpendUsed(spend);
  const percent = spend.used_percent ?? (used != null && spend.limit != null && spend.limit > 0
    ? used / spend.limit * 100
    : spend.reached ? 100 : undefined);
  const percentText = percent == null ? undefined : percentLabel(percent, locale);
  const ringLabel = percent == null ? '—' : percentLabel(Math.round(percent), locale);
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
  const unavailable = !percentLine && !usedLine ? t('aiProviderUsage.codexUsageUnavailable') : undefined;
  const value = [percentLine, usedLine ?? capLine].filter(Boolean).join(' · ') || unavailable;
  const reset = spend.reset_at != null && spend.reset_at > 0
    ? t('aiProviderUsage.resetAt', { time: formatQuotaDate(spend.reset_at) }) : undefined;
  const summary = spendAmounts(true).caption;
  const compactUsage = [summary, percentText].filter(Boolean).join(' · ') || unavailable;
  const caption = display === 'ring' ? summary ?? spending
    : [amounts.caption ?? unavailable, reset].filter(Boolean).join(' · ');

  return <CodexUsageIndicator
    display={display}
    label={spend.reached ? title : spending}
    ringLabel={ringLabel}
    fitRingLabel
    percent={percent}
    usedLabel={display === 'compact' ? compactUsage : percentLine}
    ariaLabel={[title, value].filter(Boolean).join(' · ')}
    caption={display === 'compact' ? undefined : caption}
    tip={overview ?? <>
      <span className="usage-tip-line usage-tip-head">{title}</span>
      {percentLine && <span className="usage-tip-line">{percentLine}</span>}
      {usedLine && <span className="usage-tip-line">{usedLine}</span>}
      {capLine && <span className="usage-tip-line">{capLine}</span>}
      {unavailable && <span className="usage-tip-line">{unavailable}</span>}
      {reset && <span className="usage-tip-line">{reset}</span>}
    </>}
  />;
}
