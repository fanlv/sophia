import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ExecutionEnvironment } from '../api/executionEnvironments';
import type { ScheduleInfo } from '../types';
import { modelDisplayName } from '../utils/aiProviderDisplay';
import { cronToHuman, timerDate } from '../utils/timers';
import { ClockIcon } from './ComposerIcons';
import { ExecutionEnvironmentLabel } from './ExecutionEnvironmentPicker';

const iconPaths = {
  history: 'M3 12a9 9 0 1 1 2.6 6.4M3 5v7h7m2-4v4l3 2',
  graph: 'M12 2v4m0 4v4m-6 4v-3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v3M10 6h4v4h-4zM4 18h4v4H4zm12 0h4v4h-4z',
  prompt: 'M5 6l6 6-6 6m8 0h6',
  plus: 'M12 5v14m-7-7h14',
  chevron: 'm9 6 6 6-6 6',
  calendar: 'M8 3v4m8-4v4M4 11h16M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  filter: 'M4 6h16M7 12h10m-7 6h4',
  play: 'm8 5 11 7-11 7V5Z',
  open: 'M13 5h6v6m0-6-8 8m7 1v5H5V6h5',
  check: 'm5 12 4 4L19 6',
  warning: 'M12 9v4m0 4h.01M10.3 4.5 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.5a2 2 0 0 0-3.4 0Z',
  close: 'm6 6 12 12M18 6 6 18',
};

export function TimerIcon({ name, className = 'timer-icon' }: {
  name: 'clock' | keyof typeof iconPaths;
  className?: string;
}) {
  if (name === 'clock') return <ClockIcon className={className} />;
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={iconPaths[name]} />
    </svg>
  );
}

export function TimerStatus({ value }: { value?: string }) {
  const { t } = useTranslation();
  if (!value) return <span className="timer-muted">—</span>;
  return <span className="record-list-status" data-status={value}>{t(`timers.status.${value}`, { defaultValue: value })}</span>;
}

export function TimerTime({ value, zone, stacked }: { value?: string | number; zone?: string; stacked?: boolean }) {
  const { i18n } = useTranslation();
  if (!value) return <span className="timer-muted">—</span>;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <span>{value}</span>;
  const locale = i18n.resolvedLanguage;
  const text = timerDate(value, zone, locale, stacked ? { timeStyle: 'short' } : undefined);
  const day = stacked ? timerDate(value, zone, locale, { dateStyle: 'medium' }) : undefined;
  return (
    <time className="timer-time" dateTime={date.toISOString()}>
      {text}{day && day !== text && <span className="timer-meta timer-date"> {day}</span>}
    </time>
  );
}

export function TimerSchedule({ timer }: { timer: ScheduleInfo }) {
  const { t } = useTranslation();
  if (timer.runAt) return <TimerTime value={timer.runAt} zone={timer.timeZone} />;
  const schedule = cronToHuman(timer.cronExpr, t);
  return schedule && schedule === timer.cronExpr ? <code>{schedule}</code> : <span>{schedule || '—'}</span>;
}

export function TimerField({ label, children, wide }: { label: string; children?: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'timer-field-wide' : undefined}>
      <dt>{label}</dt>
      <dd>{children ?? <span className="timer-muted">—</span>}</dd>
    </div>
  );
}

export function TimerConfiguration({ timer, agentName, workflowName, environment }: {
  timer: ScheduleInfo;
  agentName?: string;
  workflowName?: string;
  environment?: ExecutionEnvironment;
}) {
  const { t } = useTranslation();
  const prompt = timer.kind === 'prompt';
  const cron = timer.runAt ? '' : timer.cronExpr;
  const readableCron = cron && cronToHuman(cron, t) !== cron;
  const modelName = modelDisplayName(timer.modelId);

  return (
    <dl className="timer-details">
      {prompt && <TimerField label={t('timers.target')} wide>{timer.prompt || undefined}</TimerField>}
      {!prompt && <TimerField label={t('timers.graph')}>{workflowName || timer.graphWorkflowId || undefined}</TimerField>}
      {(!cron || readableCron) && <TimerField label={t('timers.plan')}><TimerSchedule timer={timer} /></TimerField>}
      {cron && <TimerField label={t('timers.cron')}><code>{cron}</code></TimerField>}
      <TimerField label={t('timers.zone')}>{timer.timeZone || undefined}</TimerField>
      <TimerField label={t('timers.agent')}>{agentName || timer.agentId || undefined}</TimerField>
      {timer.environmentId && <TimerField label={t('executionEnvironments.title')}>
        <ExecutionEnvironmentLabel id={timer.environmentId} environment={environment} />
      </TimerField>}
      {timer.providerRevision && <TimerField label={t('timers.providerRevision')}><code>{timer.providerRevision}</code></TimerField>}
      {timer.workflowVersion && <TimerField label={t('timers.version')}><code>{timer.workflowVersion}</code></TimerField>}
      {timer.aiProviderId && <TimerField label={t('timers.aiProvider')}>{timer.aiProviderId}</TimerField>}
      {modelName && <TimerField label={t('timers.model')}>{modelName}</TimerField>}
      <TimerField label={t('timers.maxRuns')}>{timer.runAt ? 1 : timer.maxRuns || '∞'}</TimerField>
      <TimerField label={t('timers.concurrent')}>{timer.maxConcurrent || 1}</TimerField>
      {prompt && <TimerField label={t('timers.timeout')}>{timer.timeout || '∞'}</TimerField>}
      {timer.endDate && <TimerField label={t('timers.endDate')}>{timer.endDate}</TimerField>}
      {timer.workdir && <TimerField label={t('timers.workdir')} wide><code>{timer.workdir}</code></TimerField>}
    </dl>
  );
}
