import { Fragment, useCallback, useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { GraphRunStatusResponse, ScheduleInfo, TimerJobReference } from '../types';
import { formatGraphRunError } from '../utils/graphRunError';
import { timerExecutionTimestamp, timerFetch } from '../utils/timers';
import { ErrorDisclosure } from './ErrorDisclosure';
import { TimerField, TimerIcon, TimerSchedule, TimerStatus, TimerTime } from './TimerPresentation';
import './RecordList.css';

export interface TimerExecution {
  id: string;
  scheduleId: string;
  name: string;
  kind: string;
  agentId?: string;
  environmentId?: string;
  trigger: string;
  status: string;
  jobId?: string;
  error?: string;
  detailsError?: string;
  triggeredAt?: string;
  startedAt?: string;
  finishedAt?: string;
  configuration?: { timeZone?: string };
}

const columns = {
  plans: ['name', 'nextRun', 'plan', 'state', 'lastStatus'],
  executions: ['name', 'triggered', 'started', 'finished', 'state', 'job'],
};

export function TimerRecords({ view, showColumns = true, showJobColumn = false, children }: {
  view: keyof typeof columns;
  showColumns?: boolean;
  showJobColumn?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="timer-records record-list-surface" data-view={view} data-job-column={showJobColumn || undefined}>
      {showColumns && (
        <div className="timer-columns record-list-columns record-list-grid" aria-hidden="true">
          {columns[view].filter(column => column !== 'job' || showJobColumn).map(column => <span key={column}>{t(`timers.${column}`)}</span>)}
        </div>
      )}
      {children}
    </div>
  );
}

function RecordTitle({ title, meta, icon, labelId }: { title: string; meta?: string; icon: 'graph' | 'prompt'; labelId?: string }) {
  return (
    <span className="timer-record-title" id={labelId} aria-hidden={labelId ? true : undefined}>
      <span className="record-list-icon" data-kind={icon}><TimerIcon name={icon} /></span>
      <span className="timer-record-text">
        <strong>{title}</strong>
        {meta && <span className="timer-meta">{meta}</span>}
      </span>
    </span>
  );
}

function RecordCell({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <span className={`timer-cell ${className}`}>
      <span className="timer-cell-label">{label}</span>
      {children}
    </span>
  );
}

export function TimerPlanRow({ timer, agentName, workflowName, canReadJobs, expanded, onToggle, actions }: {
  timer: ScheduleInfo;
  agentName?: string;
  workflowName?: string;
  canReadJobs: boolean;
  expanded: boolean;
  onToggle: () => void;
  actions: ReactNode;
}) {
  const { t } = useTranslation();
  const kind = timer.kind || 'graph';
  const planState = timer.planState === 'ended' ? 'ended' : timer.enabled ? 'enabled' : 'disabled';
  const titleId = useId();
  const detailId = `${titleId}-details`;
  const latestJob = canReadJobs ? timer.latestJob : undefined;

  return (
    <article className="timer-record">
      <div className="timer-entry timer-plan-row record-list-row record-list-grid">
        <button type="button" className="record-list-row-target" aria-labelledby={titleId} aria-controls={expanded ? detailId : undefined} aria-expanded={expanded} onClick={onToggle} />
        <RecordTitle title={timer.name} meta={[t(`timers.${kind}`), agentName].filter(Boolean).join(' · ')} icon={kind} labelId={titleId} />
        <div className="timer-plan-facts">
          <RecordCell label={t('timers.nextRun')} className="timer-next-run"><TimerTime value={timer.nextRunAt} zone={timer.timeZone} stacked /></RecordCell>
          <RecordCell label={t('timers.plan')}>
            <TimerSchedule timer={timer} />
            <span className="timer-meta">{[t(timer.runAt ? 'timers.single' : 'timers.repeat'), timer.timeZone].filter(Boolean).join(' · ')}</span>
          </RecordCell>
        </div>
        <RecordCell label={t('timers.state')} className="timer-plan-state"><TimerStatus value={planState} /></RecordCell>
        <RecordCell label={t('timers.lastStatus')} className="timer-plan-result">
          <span className="timer-latest-result">
            <TimerStatus value={timer.lastStatus} />
            {latestJob && (
              <a
                className="timer-button timer-job-action"
                href={timerJobHref(latestJob, timer.id)}
                target="_blank"
                rel="noopener noreferrer"
                title={t('timers.openLatestJob')}
                aria-label={t('timers.openLatestJobForSchedule', { name: timer.name })}
                data-testid={`schedule-latest-job-${timer.id}`}
              >
                {t('timers.job')}<TimerIcon name="open" />
              </a>
            )}
          </span>
        </RecordCell>
        <TimerIcon name="chevron" className="timer-row-chevron record-list-chevron" />
      </div>
      {expanded && (
        <div className="timer-record-panel" id={detailId}>
          <div className="timer-actions timer-actions-split">{actions}</div>
          <dl className="timer-details timer-plan-details">
            {kind === 'prompt' ? (
              <TimerField label={t('timers.prompt')} wide>{timer.prompt || undefined}</TimerField>
            ) : (
              <TimerField label={t('timers.graph')}>{workflowName || timer.graphWorkflowId || undefined}</TimerField>
            )}
            {timer.cronExpr && <TimerField label={t('timers.cron')}><code>{timer.cronExpr}</code></TimerField>}
            <TimerField label={t('timers.runCount')}>{timer.runCount} / {timer.runAt ? 1 : timer.maxRuns || '∞'}</TimerField>
            <TimerField label={t('timers.concurrent')}>{timer.maxConcurrent || 1}</TimerField>
            {kind === 'prompt' && <TimerField label={t('timers.timeout')}>{timer.timeout || '∞'}</TimerField>}
            {timer.endDate && <TimerField label={t('timers.endDate')}>{timer.endDate}</TimerField>}
          </dl>
          <dl className="timer-details timer-plan-metadata">
            <TimerField label={t('timers.identifier')}><code>{timer.id}</code></TimerField>
            <TimerField label={t('timers.created')}><TimerTime value={timer.createdAt} zone={timer.timeZone} /></TimerField>
            <TimerField label={t('timers.updated')}><TimerTime value={timer.updatedAt} zone={timer.timeZone} /></TimerField>
          </dl>
          {timer.stateReason && <p className="timer-feedback">{timer.stateReason}</p>}
          {timer.lastTriggerError && <ErrorDisclosure title={t('timers.triggerFailed')}
            detail={timer.lastTriggerError} preview={timer.lastTriggerError} />}
        </div>
      )}
    </article>
  );
}

function timerJobHref({ jobId, executionId, agentId }: TimerJobReference, scheduleId: string) {
  const query = new URLSearchParams({ jobId, timerScheduleId: scheduleId, timerExecutionId: executionId, timerTab: 'executions' });
  if (agentId) query.set('agentId', agentId);
  return `/?${query}`;
}

function TimerJobAction({ record }: { record: TimerExecution }) {
  const { t } = useTranslation();
  if (!record.jobId || record.detailsError) {
    return <span className="timer-muted" aria-label={record.detailsError || t('timers.jobNotCreated')}>—</span>;
  }

  const href = timerJobHref({ jobId: record.jobId, executionId: record.id, agentId: record.agentId }, record.scheduleId);
  return <a className="timer-button timer-job-action" href={href} target="_blank" rel="noopener noreferrer">{t('timers.job')}<TimerIcon name="open" /></a>;
}

export function TimerExecutionRows({ records, timers, agentName, canReadJobs }: {
  records: TimerExecution[];
  timers: ScheduleInfo[];
  agentName: (id?: string) => string | undefined;
  canReadJobs: boolean;
}) {
  const { i18n } = useTranslation();
  const dayFormatter = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'full', timeZone: 'UTC' });
  const timerZones = new Map(timers.map(timer => [timer.id, timer.timeZone]));
  let previousDay: string | undefined;

  return records.map(record => {
    const zone = record.configuration?.timeZone || timerZones.get(record.scheduleId);
    const trigger = timerExecutionTimestamp(record.triggeredAt, zone);
    const day = trigger?.day;
    const startsDay = day && day !== previousDay;
    previousDay = day;
    return (
      <Fragment key={record.id}>
        {startsDay && (
          <h2 className="timer-execution-day">
            <TimerIcon name="calendar" />
            <time dateTime={day}>{dayFormatter.format(new Date(`${day}T00:00:00Z`))}</time>
          </h2>
        )}
        <TimerExecutionRow record={record} agentName={agentName(record.agentId)} zone={zone} trigger={trigger} canReadJobs={canReadJobs} />
      </Fragment>
    );
  });
}

type ExecutionTimestamp = ReturnType<typeof timerExecutionTimestamp>;

function ExecutionTime({ value, timestamp, day }: { value?: string; timestamp: ExecutionTimestamp; day?: string }) {
  if (!timestamp) return value ? <span>{value}</span> : <span className="timer-muted">—</span>;
  return (
    <time className="timer-time" dateTime={timestamp.dateTime} title={timestamp.label} aria-label={timestamp.label}>
      {timestamp.day === day ? timestamp.clock : timestamp.label}
    </time>
  );
}

function TimerGraphError({ jobId }: { jobId: string }) {
  const { t } = useTranslation();
  const loadDetail = useCallback(async (signal: AbortSignal) => {
    const { run, progress } = await timerFetch<GraphRunStatusResponse>(
      `/api/v1/job/${encodeURIComponent(jobId)}/graph-run`, 'GET', undefined, signal,
    );
    const { detail } = formatGraphRunError(run?.lastError, progress?.lastError, run?.progress?.lastError);
    return detail || t('timers.noErrorDetails');
  }, [jobId, t]);
  return <ErrorDisclosure className="timer-execution-error" title={t('timers.viewError')} loadDetail={loadDetail} />;
}

function TimerExecutionRow({ record, agentName, zone, trigger, canReadJobs }: {
  record: TimerExecution;
  agentName?: string;
  zone?: string;
  trigger: ExecutionTimestamp;
  canReadJobs: boolean;
}) {
  const { t } = useTranslation();
  const meta = [
    t(`timers.${record.kind}`, { defaultValue: record.kind }),
    t(`timers.${record.trigger}`, { defaultValue: record.trigger }),
    agentName,
  ].filter(Boolean).join(' · ');
  const errors = [record.error, record.detailsError].filter(Boolean).join('\n\n');

  return (
    <article className="timer-record" data-testid={`timer-execution-${record.id}`}>
      <div className="timer-entry timer-execution-row record-list-row record-list-grid">
        <RecordTitle title={record.name} meta={meta} icon={record.kind === 'prompt' ? 'prompt' : 'graph'} />
        <div className="timer-execution-times">
          <RecordCell label={t('timers.triggered')} className="timer-execution-trigger">
            <ExecutionTime value={record.triggeredAt} timestamp={trigger} day={trigger?.day} />
          </RecordCell>
          <RecordCell label={t('timers.started')}>
            <ExecutionTime value={record.startedAt} timestamp={timerExecutionTimestamp(record.startedAt, zone)} day={trigger?.day} />
          </RecordCell>
          <RecordCell label={t('timers.finished')}>
            <ExecutionTime value={record.finishedAt} timestamp={timerExecutionTimestamp(record.finishedAt, zone)} day={trigger?.day} />
          </RecordCell>
        </div>
        <div className="timer-execution-result">
          <RecordCell label={t('timers.state')}><TimerStatus value={record.status} /></RecordCell>
          {canReadJobs && <TimerJobAction record={record} />}
        </div>
        {errors ? (
          <ErrorDisclosure className="timer-execution-error" title={t(record.error ? 'timers.executionError' : 'timers.detailsError')}
            detail={errors} preview={record.error || record.detailsError} />
        ) : (
          canReadJobs && record.jobId && record.kind === 'graph' && (record.status === 'failed' || record.status === 'timedOut')
            && <TimerGraphError key={record.jobId} jobId={record.jobId} />
        )}
      </div>
    </article>
  );
}
