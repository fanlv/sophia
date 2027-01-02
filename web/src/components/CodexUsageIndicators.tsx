import { useTranslation } from 'react-i18next';
import {
  codexSpendUsed, formatCodexSpendAmount, formatCodexWindowLabel, formatQuotaDate, formatResetAt, formatWindowLabel, isCodexEnterprisePlan,
  type CodexSpendLimit, type CodexUsage,
} from '../utils/aiProviderUsage';
import { HoverTip, UsageBar, UsageRingGraphic, type UsageTipDialog } from './UsageRing';
import './CodexUsageIndicators.css';

type UsageDisplay = 'bar' | 'account' | 'summary';
type CodexUsageIndicatorsProps = { usage: CodexUsage } & (
  | { display: 'composer'; showPercentages: boolean; spendDialog: UsageTipDialog }
  | { display: UsageDisplay }
);

function percentLabel(percent: number, locale: string | undefined) {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
    .format(Math.max(0, Math.min(100, percent)) / 100);
}

export function CodexUsageIndicators(props: CodexUsageIndicatorsProps) {
  const { usage, display } = props;
  const { t, i18n } = useTranslation();
  const accountView = display === 'account';
  const hasWindows = Boolean(usage.primary_window || usage.secondary_window);
  const showResetCredits = accountView && (usage.reset_credits > 0 || hasWindows);
  const credits = t('settings.codexAccounts.resetCardSummary', { count: usage.reset_credits });
  const expiries = usage.reset_credit_expiries ?? [];
  const showQuotaProgress = !isCodexEnterprisePlan(usage.plan_type);

  const windows = [usage.primary_window, usage.secondary_window].map((window, index) => {
    if (!window) return null;
    const label = display !== 'bar' && window.limit_window_seconds > 0
      ? formatWindowLabel(window.limit_window_seconds)
      : formatCodexWindowLabel(window.limit_window_seconds, t);
    const amount = showQuotaProgress ? percentLabel(window.used_percent, i18n.resolvedLanguage) : undefined;
    const used = amount && t('aiProviderUsage.usedAmount', { amount });
    const remaining = showQuotaProgress
      ? t('aiProviderUsage.remainingAmount', { amount: percentLabel(100 - window.used_percent, i18n.resolvedLanguage) })
      : undefined;
    const reset = window.reset_at > 0 || window.reset_after_seconds > 0
      ? t('aiProviderUsage.resetAt', { time: formatResetAt(window) })
      : undefined;
    const description = [label, used, remaining, reset].filter(Boolean).join(' · ');
    if (display === 'summary') return <span key={index} className="usage-tip-line">{description}</span>;
    if (display === 'bar') return <HoverTip key={index} ariaLabel={description} tip={<>
        <span className="usage-tip-line usage-tip-head">{label}{used && ` · ${used}`}</span>
        {reset && <span className="usage-tip-line">{reset}</span>}
      </>}>
      <UsageBar label={label} value={remaining} percent={window.used_percent} caption={[used, reset].filter(Boolean).join(' · ')} />
    </HoverTip>;
    const accountTone = window.used_percent >= 100 ? 'pct-hi' : window.used_percent >= 80 ? 'pct-mid' : 'pct-lo';
    const labelInRing = display === 'composer' && label.length <= 3;
    const showAmount = display !== 'composer' || props.showPercentages;
    const indicator = amount ? <UsageRingGraphic percent={window.used_percent}
      tone={accountView ? accountTone : undefined}
      label={labelInRing || !showAmount ? label : `${label} ${amount}`}
      labelOutside={!labelInRing}
      caption={labelInRing && showAmount ? amount : undefined} />
      : <span className="usage-lane-label codex-window-label">{label}</span>;
    return <HoverTip key={index} ariaLabel={description} tip={description}
      className={accountView ? 'codex-switch-metric codex-switch-window' : undefined}>
      {indicator}
      {accountView && reset && <span className="codex-window-reset">{reset}</span>}
    </HoverTip>;
  });

  return <>
    {accountView && hasWindows ? <div className="codex-switch-windows">{windows}</div> : windows}
    {usage.spend_limit && <CodexSpendIndicator
      spend={usage.spend_limit}
      showPercentage={showQuotaProgress}
      display={display}
      dialog={display === 'composer' ? props.spendDialog : undefined}
    />}
    {showResetCredits && (
      <span className="codex-switch-credits">
        {expiries.length > 0 ? <HoverTip ariaLabel={credits} scrollable tip={expiries.map((expiry, index) => (
          <span key={index} className="usage-tip-line">{t('aiProviderUsage.creditExpiry', { time: formatQuotaDate(expiry) })}</span>
        ))}>{credits}</HoverTip> : credits}
      </span>
    )}
  </>;
}

function CodexSpendIndicator({ spend, showPercentage, display, dialog }: {
  spend: CodexSpendLimit; showPercentage: boolean; display: UsageDisplay | 'composer';
  dialog?: UsageTipDialog;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const used = codexSpendUsed(spend);
  const percent = spend.used_percent ?? (used != null && spend.limit != null && spend.limit > 0
    ? used / spend.limit * 100
    : spend.reached ? 100 : undefined);
  const percentText = showPercentage && percent != null ? percentLabel(percent, locale) : undefined;
  const remaining = spend.remaining ?? (spend.limit != null && used != null ? Math.max(0, spend.limit - used) : undefined);
  const remainingLine = remaining == null ? undefined
    : t('aiProviderUsage.remainingAmount', { amount: formatCodexSpendAmount(remaining, spend.unit, locale, t) });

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
  const compact = display === 'composer';
  const summary = (compact ? spendAmounts(true) : amounts).caption || unavailable || (compact && remainingLine);
  const ariaLabel = [title, value, remainingLine, reset].filter(Boolean).join(' · ');
  const tip = <>
    <span className="usage-tip-line usage-tip-head">{title}</span>
    {remainingLine && <span className="usage-tip-line">{remainingLine}</span>}
    {percentLine && <span className="usage-tip-line">{percentLine}</span>}
    {usedLine && <span className="usage-tip-line">{usedLine}</span>}
    {capLine && <span className="usage-tip-line">{capLine}</span>}
    {unavailable && <span className="usage-tip-line">{unavailable}</span>}
    {reset && <span className="usage-tip-line">{reset}</span>}
  </>;
  if (display === 'summary') return tip;

  const content = <span className="codex-spending">
    {spend.reached && <span>{title}</span>}
    {summary && <strong>{summary}</strong>}
    {percentText && <UsageRingGraphic labelOutside label={percentText} percent={percent} />}
    {!compact && (remainingLine || reset) && (
      <span className="codex-spending-details">{[remainingLine, reset].filter(Boolean).join(' · ')}</span>
    )}
  </span>;
  return <HoverTip ariaLabel={ariaLabel} tip={tip} dialog={dialog}
    className={display === 'account' ? 'codex-switch-metric' : undefined}>{content}</HoverTip>;
}
