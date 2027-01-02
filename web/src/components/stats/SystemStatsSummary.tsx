import { Cpu, HardDrive, MemoryStick, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useSystemStats } from '../../hooks/useSystemStats';
import { systemDisks, type SystemCapacityStats } from '../../types/systemStats';
import { formatBytes } from '../../utils/bytes';
import { copyToClipboard } from '../../utils/clipboard';
import { showToast } from '../../utils/toast';
import { PanelDialog } from '../PanelDialog';
import { RefreshButton } from '../RefreshButton';
import './SystemStatsSummary.css';

interface ResourceMetric {
  label: string;
  icon: LucideIcon;
  usage?: number;
  path?: string;
  detail?: string;
  trailingDetail?: string;
}

function usageTone(usage = 0) {
  return usage >= 90 ? 'pct-hi' : usage >= 75 ? 'pct-mid' : 'pct-lo';
}

export function SystemStatsSummary({ environmentId }: { environmentId: string | null }) {
  const { t, i18n } = useTranslation();
  const { data, errors, loading, refresh } = useSystemStats(environmentId);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const locale = i18n.resolvedLanguage || i18n.language;
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const wholePercent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const unavailable = t(loading && !data ? 'stats.system.loading' : 'stats.system.unavailable');
  const usageLabel = (usage?: number) => usage == null ? undefined : percent.format(usage / 100);
  const bytes = (value: number) => formatBytes(value, locale);
  const title = t('stats.system.title');
  const diskLabel = t('stats.system.disk');
  const errorDetail = errors.join('\n\n');

  const capacityMetric = (label: string, icon: LucideIcon, stats?: SystemCapacityStats | null, usageUnavailable = false): ResourceMetric => {
    if (!stats) return { label, icon };
    if (usageUnavailable) return { label, icon, detail: stats.totalBytes > 0 ? bytes(stats.totalBytes) : undefined };
    return {
      label, icon, usage: stats.usagePercent,
      detail: t('stats.system.capacity', { used: bytes(stats.usedBytes), total: bytes(stats.totalBytes) }),
      trailingDetail: t('stats.system.available', { value: bytes(stats.availableBytes) }),
    };
  };

  const cpu: ResourceMetric = {
    label: t('stats.system.cpu'), icon: Cpu, usage: data?.cpu?.usagePercent,
    detail: data?.cpu?.model,
    trailingDetail: data?.cpu ? t('stats.system.cores', { count: data.cpu.logicalCores }) : undefined,
  };
  const memory = capacityMetric(t('stats.system.memory'), MemoryStick, data?.memory);
  const disk = capacityMetric(diskLabel, HardDrive, data?.disk, data?.disk?.usageUnavailable);
  const diskAvailable = data?.disk && !data.disk.usageUnavailable
    ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(data.disk.availableBytes / 1_000_000_000)}G`
    : undefined;
  const summary = [cpu, memory].map(metric => ({
    ...metric,
    caption: metric.usage == null ? undefined : wholePercent.format(metric.usage / 100),
  }));
  summary.push({ ...disk, caption: diskAvailable });
  const accessibilityDescription = summary.map(metric =>
    [metric.label, usageLabel(metric.usage) ?? unavailable, metric.detail, metric.trailingDetail].filter(Boolean).join(' '));
  if (errorDetail) accessibilityDescription.push(t('stats.system.fetchError'));

  const volumes = systemDisks(data).map(volume => {
    const name = volume.path === data?.disk?.path ? diskLabel : volume.name || (
      volume.path === data?.dataDisk?.path ? t('stats.system.dataDisk') : diskLabel
    );
    return {
      key: volume.path,
      metric: {
        ...capacityMetric(name === volume.path ? diskLabel : name, HardDrive, volume, volume.usageUnavailable),
        path: volume.path || undefined,
      },
    };
  });
  const cards = [
    { key: 'cpu', metric: cpu },
    { key: 'memory', metric: memory },
    ...(volumes.length ? volumes : [{ key: 'disk', metric: disk }]),
  ];
  const machineDescription = [data?.hostname, environmentId !== null && t('stats.system.updateInterval')].filter(Boolean).join(' · ');

  return (
    <>
      <button
        type="button"
        className="system-stats-summary"
        aria-label={title}
        aria-description={accessibilityDescription.join(' · ')}
        aria-haspopup="dialog"
        aria-expanded={detailsOpen}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setDetailsOpen(true);
        }}
      >
        {summary.map(({ label, icon: Icon, usage, caption }) => (
          <span className="system-stats-summary-metric" key={label} aria-hidden="true">
            <Icon strokeWidth={1.7} />
            <span>{caption ?? '—'}</span>
            <meter className="system-stats-meter" max={100} value={Math.max(0, Math.min(100, usage ?? 0))}
              data-tone={usageTone(usage)} />
          </span>
        ))}
        {errorDetail && <span className="usage-inline-error" aria-hidden="true">!</span>}
      </button>
      {detailsOpen && createPortal(
        <PanelDialog title={title} onClose={() => setDetailsOpen(false)} className="system-stats-panel">
          <div className="system-stats-context">
            {environmentId !== null && <span className="system-stats-environment">
              {t(environmentId === 'local' ? 'executionEnvironments.local' : 'executionEnvironments.title')}
            </span>}
            <span className="system-stats-host">{machineDescription}</span>
            <RefreshButton label={t('stats.system.refresh')} loading={loading} aria-disabled={loading || environmentId === null}
              onClick={() => { if (!loading && environmentId !== null) refresh(); }} />
          </div>
          <div className="system-stats-cards" aria-busy={loading && !data}>
            {cards.map(({ key, metric: { label, icon: Icon, usage, path, detail, trailingDetail } }) => (
              <section className="system-stats-metric" key={key}>
                <div className="system-stats-metric-heading">
                  <Icon aria-hidden="true" />
                  <div className="system-stats-metric-label">
                    <h3>{label}</h3>
                    {path && <p className="system-stats-metric-path">{path}</p>}
                  </div>
                  <strong>{usageLabel(usage) ?? '—'}</strong>
                </div>
                {usage != null && <meter className="system-stats-meter" aria-label={path ? `${label} · ${path}` : label} max={100}
                  value={Math.max(0, Math.min(100, usage))} data-tone={usageTone(usage)} />}
                <div className="system-stats-metric-detail">
                  {detail && <span>{detail}</span>}
                  {(trailingDetail || usage == null) && <span>{trailingDetail || unavailable}</span>}
                </div>
              </section>
            ))}
            {errorDetail && <details className="system-stats-error">
              <summary>{t('stats.system.fetchError')}</summary>
              <pre>{errorDetail}</pre>
              <button type="button" className="timer-button" onClick={() => {
                void copyToClipboard(errorDetail)
                  .then(() => showToast(t('common.copySuccess')))
                  .catch(() => showToast(t('common.copyFailed')));
              }}>{t('common.copy')}</button>
            </details>}
          </div>
        </PanelDialog>, document.body,
      )}
    </>
  );
}
