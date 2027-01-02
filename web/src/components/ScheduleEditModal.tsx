import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarClock, ChevronRight, Code, Globe, Pencil, SlidersHorizontal, Workflow } from 'lucide-react';
import type { ScheduleInfo, AgentSummary } from '../types';
import type { GraphWorkflowResponse, GraphWorkflowSummary } from '../types/graph';
import { formatDateTimeInput } from '../utils/time';
import { timerDate, timerFetch } from '../utils/timers';
import type { ExecutionEnvironment } from '../api/executionEnvironments';
import { FormDialog } from './FormDialog';
import { ScheduleDateTimeInput } from './ScheduleDateTimeInput';
import './ScheduleEditModal.css';
import { TimerConfiguration } from './TimerPresentation';

export interface TimerOptions {
  agents: AgentSummary[];
  workflows: Pick<GraphWorkflowSummary, 'id' | 'name' | 'nodeCount'>[];
  environments?: ExecutionEnvironment[];
}

function localInputDate(value?: string, zone?: string) {
  return value ? formatDateTimeInput(new Date(value), zone) : '';
}

const repeatPresets = [
  ['0 * * * *', 'cron.presets.everyHour'],
  ['0 9 * * *', 'cron.presets.everyDay9'],
  ['0 9 * * 1', 'cron.presets.everyMonday9'],
] as const;

interface PlanPreview {
  timeZone: string;
  nextRunAt?: number;
}

type PlanResult = { path: string; preview: PlanPreview } | { path: string; error: string };

function nextRunLabel(timestamp: number, zone: string, locale: string) {
  const runDay = formatDateTimeInput(new Date(timestamp), zone).slice(0, 10);
  const today = formatDateTimeInput(new Date(), zone).slice(0, 10);
  const daysAway = (Date.parse(runDay) - Date.parse(today)) / 86_400_000;
  if (daysAway === 0 || daysAway === 1) {
    const day = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(daysAway, 'day');
    return [day, timerDate(timestamp, zone, locale, { timeStyle: 'short' })].join(' ');
  }
  return timerDate(timestamp, zone, locale);
}

function ScheduleWorkflowConfiguration({ id }: { id: string }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<GraphWorkflowResponse | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    timerFetch<GraphWorkflowResponse>('/api/v1/graph/workflow/' + encodeURIComponent(id), 'GET', undefined, controller.signal)
      .then(response => {
        if (!controller.signal.aborted) setResult(response);
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(String(err));
      });
    return () => controller.abort();
  }, [id]);

  if (error) return <pre className="timer-feedback timer-feedback-error" role="alert">{error}</pre>;
  if (!result) return <p className="timer-workflow-status" role="status">{t('common.loading')}</p>;
  const nodes = result.workflow?.config.nodes ?? [];
  if (!nodes.length) return <p className="timer-workflow-status">{t('timers.noNodes')}</p>;

  return (
    <ul className="timer-workflow-nodes" aria-label={t('timers.workflowConfiguration')}>
      {nodes.map(node => {
        const detail = node.config?.prompt || node.config?.script || node.config?.condition || node.config?.untilCondition;
        return <li key={node.id}><strong>{node.title?.trim() || node.id}</strong>{detail && <p>{detail}</p>}</li>;
      })}
    </ul>
  );
}

interface Props {
  schedule: ScheduleInfo | null;
  options: TimerOptions;
  optionsError: string;
  permissions: string[];
  onSave: (schedule: ScheduleInfo) => void;
  onClose: () => void;
}

export function ScheduleEditModal({ schedule, options, optionsError, permissions, onSave, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const [kind, setKind] = useState(schedule?.kind ?? 'graph');
  const [name, setName] = useState(schedule?.name ?? '');
  const [workflow, setWorkflow] = useState(schedule?.graphWorkflowId ?? '');
  const [prompt, setPrompt] = useState(schedule?.prompt ?? '');
  const [agent, setAgent] = useState(schedule?.kind === 'prompt' ? schedule.agentId ?? '' : '');
  const [single, setSingle] = useState(Boolean(schedule?.runAt));
  const [cron, setCron] = useState(schedule?.cronExpr || '0 9 * * *');
  const [customCron, setCustomCron] = useState(Boolean(schedule?.cronExpr && !repeatPresets.some(([rule]) => rule === schedule.cronExpr)));
  const [runAt, setRunAt] = useState(() => localInputDate(schedule?.runAt, schedule?.timeZone));
  const [zone, setZone] = useState(schedule?.timeZone ?? '');
  const [endDate, setEndDate] = useState(schedule?.endDate ?? '');
  const [maxRuns, setMaxRuns] = useState(schedule?.maxRuns ?? 0);
  const [maxConcurrent, setMaxConcurrent] = useState(schedule?.maxConcurrent ?? 1);
  const [timeout, setTimeout] = useState(schedule?.timeout ?? 0);
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [showsWorkflowConfiguration, setShowsWorkflowConfiguration] = useState(false);
  const [planResult, setPlanResult] = useState<PlanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<{ preview: ScheduleInfo; body: object; path: string } | null>(null);
  const canEnable = permissions.includes(kind === 'prompt' ? 'job.execute' : 'workflow.execute');
  const selectedWorkflow = options.workflows.find(item => item.id === workflow);
  const availableAgent = options.agents.some(item => item.id === agent);
  const starts = enabled && (canEnable || Boolean(schedule?.enabled));
  const scheduledTime = schedule?.runAt && runAt === localInputDate(schedule.runAt, schedule.timeZone) && zone === schedule.timeZone
    ? schedule.runAt
    : runAt;
  const planParams = new URLSearchParams({
    cronExpr: single ? '' : cron,
    runAt: single ? scheduledTime : '',
    timeZone: zone,
    endDate: single ? '' : endDate,
  });
  const planPath = (single ? scheduledTime : cron.trim()) ? '/api/v1/schedule/plan-preview?' + planParams.toString() : null;
  const currentPlan = planResult?.path === planPath ? planResult : null;
  const planPreview = currentPlan && 'preview' in currentPlan ? currentPlan.preview : null;
  const limitReached = !single && maxRuns > 0 && (schedule?.runCount ?? 0) >= maxRuns;

  useEffect(() => {
    if (!planPath) return;
    const controller = new AbortController();
    let timer: number;
    const loadPlan = async () => {
      try {
        const preview = await timerFetch<PlanPreview>(planPath, 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setPlanResult({ path: planPath, preview });
        if (preview.nextRunAt !== undefined) {
          const delay = Math.max(1_000, preview.nextRunAt - Date.now());
          timer = window.setTimeout(loadPlan, Math.min(delay, 2_147_483_647));
        }
      } catch (err) {
        if (!controller.signal.aborted) setPlanResult({ path: planPath, error: String(err) });
      }
    };
    timer = window.setTimeout(loadPlan, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [planPath]);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const base = '/api/v1/schedule';
    const path = schedule ? `${base}/${schedule.id}` : `${base}/create`;
    const prompts = kind === 'prompt';
    const sameWorkflow = schedule && schedule.kind !== 'prompt' && schedule.graphWorkflowId === workflow;
    const body = {
      name, kind,
      graphWorkflowId: prompts ? '' : workflow,
      prompt: prompts ? prompt : '',
      ...(prompts && { agentId: agent }),
      // Clear old overrides on edit. An existing workflow without a node Agent may still use its saved binding.
      ...(schedule && (prompts || !sameWorkflow) && {
        workdir: '', aiProviderId: '', modelId: '', ...(!prompts && { agentId: '' }),
      }),
      cronExpr: single ? '' : cron,
      runAt: single ? scheduledTime : '',
      timeZone: zone, endDate: single ? '' : endDate, maxRuns: single ? 0 : maxRuns,
      maxConcurrent, timeout, enabled: schedule?.enabled && !canEnable ? undefined : starts,
    };
    try {
      if (!confirmation && starts && canEnable) {
        const preview = await timerFetch<ScheduleInfo>(schedule ? `${path}/preview` : `${base}/preview`, 'POST', body);
        setConfirmation({ preview, body, path });
        return;
      }
      const requestPath = confirmation?.path ?? path;
      const request = confirmation ? { ...confirmation.body, expectedApproval: confirmation.preview.approvalPreview } : body;
      const saved = schedule
        ? await timerFetch<ScheduleInfo>(requestPath, 'PUT', request)
        : (await timerFetch<{ schedule: ScheduleInfo }>(requestPath, 'POST', request)).schedule;
      onSave(saved);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const preview = confirmation?.preview;

  return (
    <FormDialog
      title={t(preview ? 'timers.confirm' : schedule ? 'timers.editTimer' : 'timers.add')}
      className="timer-editor-dialog"
      confirmation={preview ? 'default' : undefined}
      busy={busy}
      onClose={onClose}
      onSubmit={save}
      actions={
        <>
          {!preview && (
            <label className="timer-enable">
              <input type="checkbox" checked={canEnable ? enabled : Boolean(schedule?.enabled)} disabled={busy || !canEnable} onChange={event => setEnabled(event.target.checked)} />
              {t('timers.enabled')}
            </label>
          )}
          <div className="timer-editor-actions">
            {preview ? (
              <button type="button" className="timer-button" onClick={() => { setError(''); setConfirmation(null); }} disabled={busy}>{t('timers.edit')}</button>
            ) : (
              <button type="button" className="timer-button timer-button-quiet" onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
            )}
            <button className="timer-button timer-button-primary" type="submit" disabled={busy}>
              {t(busy ? 'common.saving' : preview
                ? schedule?.enabled ? 'timers.save' : 'timers.confirmEnable'
                : starts && canEnable ? 'timers.confirm' : 'timers.save')}
            </button>
          </div>
        </>
      }
    >
      {error && <pre role="alert" className="timer-feedback timer-feedback-error">{error}</pre>}
      {optionsError && <pre role="alert" className="timer-feedback timer-feedback-error" data-testid="schedule-graph-workflow-warnings">{optionsError}</pre>}
      {preview ? (
        <>
          <h3 className="timer-preview-title">{preview.name}</h3>
          <TimerConfiguration
            timer={preview}
            environment={options.environments?.find(item => item.id === preview.environmentId)}
            agentName={options.agents.find(item => item.id === preview.agentId)?.title}
            workflowName={options.workflows.find(item => item.id === preview.graphWorkflowId)?.name}
          />
        </>
      ) : (
        <div className="timer-editor-sections">
          <fieldset className="timer-editor-fields" disabled={busy}>
            <label className="timer-editor-name">
              <Pencil aria-hidden="true" />
              <input className="form-control" required aria-label={t('timers.name')} placeholder={t('timers.name')}
                value={name} onChange={event => setName(event.target.value)} />
            </label>
            <div className="segmented-control timer-editor-tabs" role="group" aria-label={t('timers.kind')}>
              <button type="button" className="segmented-control-option" aria-pressed={kind === 'graph'}
                onClick={() => setKind('graph')}>{t('timers.graph')}</button>
              <button type="button" className="segmented-control-option" aria-pressed={kind === 'prompt'}
                onClick={() => setKind('prompt')}>{t('timers.prompt')}</button>
            </div>
            {kind === 'graph' ? (
              <div className="timer-editor-card">
                <label className="timer-editor-row">
                  <span><Workflow aria-hidden="true" />{t('timers.workflowTemplate')}</span>
                  <select className="form-control" required value={workflow} onChange={event => {
                    setWorkflow(event.target.value);
                    setShowsWorkflowConfiguration(false);
                  }}>
                    <option value="">{t('timers.selectWorkflow')}</option>
                    {workflow && !selectedWorkflow && <option value={workflow}>{workflow}</option>}
                    {options.workflows.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
                <button type="button" className="timer-editor-row timer-workflow-toggle"
                  aria-expanded={showsWorkflowConfiguration} disabled={!workflow || !permissions.includes('workflow.read')}
                  onClick={() => setShowsWorkflowConfiguration(show => !show)}>
                  <span><SlidersHorizontal aria-hidden="true" />{t('timers.workflowConfiguration')}</span>
                  <span className="timer-workflow-count">
                    {selectedWorkflow ? t('timers.nodeCount', { count: selectedWorkflow.nodeCount }) : '—'}
                    <ChevronRight aria-hidden="true" />
                  </span>
                </button>
                {showsWorkflowConfiguration && <ScheduleWorkflowConfiguration key={workflow} id={workflow} />}
              </div>
            ) : (
              <div className="timer-editor-card">
                <label className="timer-editor-row">
                  <span>{t('timers.agent')}</span>
                  <select className="form-control" required value={agent} onChange={event => setAgent(event.target.value)}>
                    <option value="">{t('timers.selectAgent')}</option>
                    {agent && !availableAgent && <option value={agent}>{agent}</option>}
                    {options.agents.map(item => <option key={item.id} value={item.id}>{item.title || item.id}</option>)}
                  </select>
                </label>
                <label className="timer-editor-prompt">
                  <textarea className="form-control" required rows={3} aria-label={t('timers.prompt')}
                    placeholder={t('timers.prompt')} value={prompt} onChange={event => setPrompt(event.target.value)} />
                </label>
              </div>
            )}
          </fieldset>

          <fieldset className="timer-editor-fields timer-form-section" disabled={busy}>
            <legend>{t('timers.plan')}</legend>
            <div className="segmented-control timer-editor-tabs" role="group" aria-label={t('timers.scheduleType')}>
              <button type="button" className="segmented-control-option" aria-pressed={!single}
                onClick={() => setSingle(false)}>{t('timers.repeat')}</button>
              <button type="button" className="segmented-control-option" aria-pressed={single}
                onClick={() => setSingle(true)}>{t('timers.single')}</button>
            </div>
            <div className="timer-editor-card">
              {single ? (
                <div className="timer-editor-datetime">
                  <ScheduleDateTimeInput value={runAt} timeZone={zone || planPreview?.timeZone || ''} onChange={setRunAt} />
                </div>
              ) : (
                <label className="timer-editor-row">
                  <span><CalendarClock aria-hidden="true" />{t('timers.frequency')}</span>
                  <select className="form-control" value={customCron ? '' : cron} onChange={event => {
                    setCustomCron(!event.target.value);
                    if (event.target.value) setCron(event.target.value);
                  }}>
                    {repeatPresets.map(([rule, label]) => <option key={rule} value={rule}>{t(label)}</option>)}
                    <option value="">{t('cron.tabs.custom')}</option>
                  </select>
                </label>
              )}
              {!single && customCron && (
                <label className="timer-editor-row">
                  <span><Code aria-hidden="true" />{t('timers.cron')}</span>
                  <input className="form-control timer-code-input" required value={cron}
                    onChange={event => setCron(event.target.value)} placeholder="0 9 * * *" spellCheck={false} />
                </label>
              )}
              <label className="timer-editor-row">
                <span><Globe aria-hidden="true" />{t('timers.zone')}</span>
                <input className="form-control" value={zone} onChange={event => setZone(event.target.value)}
                  placeholder={planPreview?.timeZone ?? t('timers.backendDefault')} spellCheck={false} />
              </label>
            </div>
          </fieldset>

          {currentPlan && 'error' in currentPlan && <pre className="timer-feedback timer-feedback-error" role="alert">{currentPlan.error}</pre>}
          {planPreview && (
            <p className="timer-plan-notice" role="status">
              {planPreview.nextRunAt === undefined || limitReached ? t('timers.noFutureRun') : t(
                starts ? 'timers.nextRunAt' : 'timers.nextRunWhenEnabled',
                { time: nextRunLabel(planPreview.nextRunAt, planPreview.timeZone, i18n.language) },
              )}
            </p>
          )}

          <details className="timer-editor-advanced">
            <summary>{t('timers.limits')}</summary>
            <fieldset className="timer-form-section form-fields timer-limit-fields" disabled={busy}>
              {!single && (
                <>
                  <label>
                    {t('timers.endDate')}
                    <input className="form-control" type="date" value={endDate} onChange={event => setEndDate(event.target.value)} />
                  </label>
                  <label>
                    {t('timers.maxRuns')}
                    <input className="form-control" type="number" min="0" value={maxRuns} onChange={event => setMaxRuns(event.target.valueAsNumber || 0)} />
                  </label>
                </>
              )}
              <label>
                {t('timers.concurrent')}
                <input className="form-control" type="number" min="1" value={maxConcurrent} onChange={event => setMaxConcurrent(event.target.valueAsNumber || 1)} />
              </label>
              {kind === 'prompt' && (
                <label>
                  {t('timers.timeout')}
                  <input className="form-control" type="number" min="0" value={timeout} onChange={event => setTimeout(event.target.valueAsNumber || 0)} />
                </label>
              )}
            </fieldset>
          </details>
        </div>
      )}
    </FormDialog>
  );
}
