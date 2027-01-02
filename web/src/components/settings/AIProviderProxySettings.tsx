import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  deleteProxySubscription, fetchAIProviderProxy, fetchProxyBinding, fetchProxyCatalog, fetchProxyRoutes,
  proxyModes, saveProxyBinding, saveProxyRoute, startProxyOperation,
} from '../../api/aiProviderProxy';
import type { AIProviderProxyBinding, AIProviderProxyStatus, ProxyAction, ProxyMode, ProxyNode, ProxyPurpose, ProxyRoute, ProxySubscription } from '../../api/aiProviderProxy';
import { useAuthPrincipal } from '../../auth';
import { formatCompactCapacity } from '../../utils/bytes';
import { FormDialog } from '../FormDialog';
import { RefreshIcon } from '../RefreshButton';
import { TimerIcon } from '../TimerPresentation';
import './AIProviderProxySettings.css';

const translation = { keyPrefix: 'settings.proxy' };
type Operation = NonNullable<AIProviderProxyStatus['operation']>;
type Mutation = ProxyAction['kind'] | 'delete';
type Dialog =
  | { kind: 'uninstall' }
  | { kind: 'delete'; id: string; name: string }
  | { kind: 'details'; error: string };

function isActive(operation?: Operation) {
  return !!operation && operation.phase !== 'done' && operation.phase !== 'failed';
}

function delayOrder(node: ProxyNode) {
  if (!node.test) return Number.MAX_SAFE_INTEGER - 1;
  return node.test.error ? Number.MAX_SAFE_INTEGER : node.test.delay_ms;
}

function latencyTone(test: ProxyNode['test']) {
  if (!test) return 'neutral';
  if (test.error) return 'red';
  if (test.delay_ms < 200) return 'green';
  return test.delay_ms < 500 ? 'amber' : 'orange';
}

const coreTone = {
  ready: 'green', starting: 'amber', maintenance: 'amber', error: 'red', disabled: 'neutral', uninstalled: 'neutral',
};

function ProxyActionsMenu({ name, disabled, children }: { name: string; disabled?: boolean; children: ReactNode }) {
  const { t } = useTranslation(undefined, translation);
  const id = useId();
  const label = t('actionsFor', { name });
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    if (!trigger.current || !menu.current) {
      setOpen(false);
      return;
    }
    const button = trigger.current.getBoundingClientRect();
    const panel = menu.current;
    const inset = 8;
    const gap = 4;
    const below = window.innerHeight - button.bottom - gap - inset;
    const above = button.top - gap - inset;
    const opensAbove = panel.offsetHeight > below && above > below;
    panel.style.maxHeight = `${opensAbove ? above : below}px`;
    panel.style.left = `${Math.max(inset, button.right - panel.offsetWidth)}px`;
    panel.style.top = `${opensAbove ? button.top - gap - panel.offsetHeight : button.bottom + gap}px`;

    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnMove = (event: Event) => {
      if (event.target instanceof Node && panel.contains(event.target)) return;
      if (panel.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
      setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePress);
    window.addEventListener('scroll', closeOnMove, true);
    window.addEventListener('resize', closeOnMove);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePress);
      window.removeEventListener('scroll', closeOnMove, true);
      window.removeEventListener('resize', closeOnMove);
    };
  }, [open, disabled]);

  const expanded = open && !disabled;
  const close = () => {
    trigger.current?.focus({ preventScroll: true });
    setOpen(false);
  };

  return (
    <div className="ai-provider-proxy-overflow" ref={root}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (expanded && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}>
      <button type="button" className="ai-provider-proxy-more" ref={trigger} aria-label={label} title={label} disabled={disabled}
        aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">⋯</span>
      </button>
      {expanded && (
        <div id={id} className="ai-provider-proxy-menu" ref={menu} role="group" aria-label={label}
          onClick={event => {
            if ((event.target as Element).closest('button')) close();
          }}>
          {children}
        </div>
      )}
    </div>
  );
}

function ProxyCardHeading({ title, status, tone, version, icon }: {
  title: string; status?: string; tone?: string; version?: string; icon: ReactNode;
}) {
  return (
    <div className="ai-provider-proxy-heading">
      <span className="ai-provider-proxy-heading-icon">{icon}</span>
      <div className="ai-provider-proxy-identity">
        <h3 className="settings-section-title">{title}</h3>
        {(status || version) && (
          <div className="ai-provider-proxy-meta">
            {status && <span className="ai-provider-proxy-state" data-tone={tone}>{status}</span>}
            {version && <span className="ai-provider-proxy-version">{version}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

function ProxyOperationStatus({ operation, pending }: {
  operation?: Operation; pending?: Mutation;
}) {
  const { t } = useTranslation(undefined, translation);
  const kind = operation?.kind ?? pending;
  const phase = operation?.phase ?? 'working';
  const active = isActive(operation) || pending !== undefined;
  const total = operation?.total ?? 0;
  const completed = operation?.completed ?? 0;
  let label = t('phase.' + phase);
  if (kind === 'test' && active) label = t('phase.testing');
  if (kind === 'test' && phase === 'done') label = t('testComplete');
  if (kind === 'refresh' && phase === 'working') label = t('phase.refreshing');
  if (kind === 'add' && active) label = t('adding');
  return (
    <div className="ai-provider-proxy-progress" data-active={active} data-failed={phase === 'failed'}>
      <div className="ai-provider-proxy-progress-label" role="status">
        <span className="ai-provider-proxy-progress-title">
          {phase === 'done' && <TimerIcon name="check" />}
          {label}
        </span>
        {total > 0 && <span className="ai-provider-proxy-progress-amount">{completed} / {total}</span>}
      </div>
      {active && (
        <progress aria-label={label} max={total || undefined} value={total ? completed : undefined} />
      )}
    </div>
  );
}

function SubscriptionGroup({
  subscription, sortByDelay, ready, installed, busy, canDelete, onAction, onDialog,
}: {
  subscription: ProxySubscription;
  sortByDelay: boolean;
  ready: boolean;
  installed: boolean;
  busy: boolean;
  canDelete: boolean;
  onAction: (action: ProxyAction) => void;
  onDialog: (dialog: Dialog) => void;
}) {
  const { t, i18n } = useTranslation(undefined, translation);
  const [expanded, setExpanded] = useState(true);
  const listID = useId();
  const { id, name, nodes, changes, quota } = subscription;
  const locale = i18n.resolvedLanguage || i18n.language;
  const expiry = quota?.expires_at;
  let expiryLabel = t('quota.expiryUnknown');
  if (expiry === 0) {
    expiryLabel = t('quota.noExpiry');
  } else if (expiry !== undefined) {
    expiryLabel = t('quota.expires', { date: new Date(expiry * 1000).toLocaleDateString(locale) });
  }
  const visibleNodes = expanded && sortByDelay ? [...nodes].sort((a, b) => delayOrder(a) - delayOrder(b)) : nodes;
  return (
    <section className="ai-provider-proxy-subscription" aria-label={name}>
      <div className="ai-provider-proxy-subscription-header">
        <button type="button" className="ai-provider-proxy-disclosure" aria-expanded={expanded} aria-controls={listID}
          onClick={() => setExpanded(!expanded)}>
          <span className="ai-provider-proxy-chevron" aria-hidden="true" />
          <span>
            <strong>{name}</strong>
            <span className="ai-provider-proxy-muted">
              {t('nodeCount', { count: nodes.length })} · {new Date(subscription.updated_at).toLocaleString(locale)}
            </span>
          </span>
        </button>
        <ProxyActionsMenu name={name} disabled={busy && !canDelete}>
          <button type="button" disabled={busy || !installed || nodes.length === 0}
            onClick={() => onAction({ kind: 'test', subscription_id: id })}>{t('testGroup')}</button>
          <button type="button" disabled={busy} onClick={() => onAction({ kind: 'refresh', subscription_id: id })}>
            <span>{t('refresh')}</span><RefreshIcon />
          </button>
          <button type="button" data-destructive disabled={!canDelete}
            onClick={() => onDialog({ kind: 'delete', id, name })}>{t('deleteSubscription')}</button>
        </ProxyActionsMenu>
      </div>
      <div className="ai-provider-proxy-subscription-quota ai-provider-proxy-muted">
        {quota ? (
          <>
            <strong>{t('quota.remaining', { amount: formatCompactCapacity(quota.remaining_bytes, quota.total_bytes, locale) })}</strong>
            <span>{expiryLabel}</span>
            {quota.updated_at !== subscription.updated_at && (
              <span>{t('quota.updated', { date: new Date(quota.updated_at).toLocaleString(locale) })}</span>
            )}
          </>
        ) : t('quota.unavailable')}
      </div>
      {subscription.error && <pre className="ai-provider-proxy-error ai-provider-proxy-subscription-error" role="alert">{subscription.error}</pre>}
      <div id={listID} hidden={!expanded}>
        {expanded && <>
          {(changes.added > 0 || changes.updated > 0 || changes.removed > 0 || !!subscription.issues?.length) && (
            <div className="ai-provider-proxy-subscription-meta ai-provider-proxy-muted">
              {(changes.added > 0 || changes.updated > 0 || changes.removed > 0) && <div>{t('changes', changes)}</div>}
              {!!subscription.issues?.length && (
                <details>
                  <summary>{t('importIssues', { count: subscription.issues.length })}</summary>
                  <pre className="ai-provider-proxy-detail">{subscription.issues.join('\n')}</pre>
                </details>
              )}
            </div>
          )}
          {nodes.length === 0 ? <p className="ai-provider-proxy-subscription-meta ai-provider-proxy-muted">{t('noNodes')}</p> : (
            <ul className="ai-provider-proxy-nodes">
              {visibleNodes.map(node => {
                const current = node.selected && ready;
                const test = node.test;
                const failure = test?.error;
                return (
                  <li key={node.id} className="ai-provider-proxy-node" data-selected={node.selected || undefined}>
                    <div className="ai-provider-proxy-node-name">
                      <strong>{node.name}</strong>
                      <div className="ai-provider-proxy-meta">
                        <span>{node.protocol}</span>
                        {node.selected && <span className="ai-provider-proxy-current">{t(current ? 'inUse' : 'selected')}</span>}
                      </div>
                    </div>
                    <div className="ai-provider-proxy-node-controls">
                      {failure ? (
                        <button type="button" className="ai-provider-proxy-latency ai-provider-proxy-latency-error" data-tone="red"
                          title={t('testError')} onClick={() => onDialog({ kind: 'details', error: failure })}>
                          {t('testFailed')}
                          <span className="ai-provider-proxy-chevron" aria-hidden="true" />
                        </button>
                      ) : (
                        <span className="ai-provider-proxy-latency" data-tone={latencyTone(test)}>
                          {test ? t('delay', { ms: test.delay_ms }) : t('untested')}
                        </span>
                      )}
                      {installed && (
                        <ProxyActionsMenu name={node.name} disabled={busy}>
                          {!current && <button type="button" onClick={() => onAction({ kind: 'select', node_id: node.id })}>
                            {t('select')}
                          </button>}
                          <button type="button" onClick={() => onAction({ kind: 'test', node_id: node.id })}>
                            {t('test')}
                          </button>
                        </ProxyActionsMenu>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>}
      </div>
    </section>
  );
}

function ProxyRouteList({ environmentId, provider, refreshKey }: {
  environmentId?: string; provider?: string; refreshKey: string;
}) {
  const { t } = useTranslation(undefined, translation);
  const [routes, setRoutes] = useState<ProxyRoute[]>();
  const [saving, setSaving] = useState<ProxyPurpose>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    read.current = controller;
    if (!write.current) {
      void fetchProxyRoutes(controller.signal, environmentId, provider).then(next => {
        if (!controller.signal.aborted) {
          setRoutes(next);
          setError('');
        }
      }).catch(cause => {
        if (!controller.signal.aborted) setError(String(cause));
      });
    }
    return () => controller.abort();
  }, [environmentId, provider, refreshKey, retry]);
  useEffect(() => () => write.current?.abort(), []);

  const change = async (purpose: ProxyPurpose, mode: ProxyMode) => {
    if (write.current) return;
    read.current?.abort();
    const controller = new AbortController();
    write.current = controller;
    setSaving(purpose);
    setError('');
    try {
      const next = await saveProxyRoute(purpose, mode, controller.signal, environmentId, provider);
      if (!controller.signal.aborted) setRoutes(next);
    } catch (cause) {
      if (!controller.signal.aborted) setError(String(cause));
    } finally {
      write.current = null;
      if (!controller.signal.aborted) setSaving(undefined);
    }
  };

  return (
    <div className="ai-provider-proxy-routes" aria-busy={Boolean(saving) || (!routes && !error)}>
      {!routes && !error && <span role="status" className="ai-provider-proxy-muted">{t('loading')}</span>}
      {routes?.map(route => (
        <div key={route.purpose} className="ai-provider-proxy-route">
          <label>
            <span>{t(`purpose.${route.purpose}`)}</span>
            <select className="settings-input" value={route.mode} disabled={Boolean(saving)}
              onChange={event => void change(route.purpose, event.target.value as ProxyMode)}>
              {proxyModes.map(mode => <option key={mode} value={mode}>{t(`mode.${mode}`)}</option>)}
            </select>
          </label>
          <span className="ai-provider-proxy-muted">{t('effective', { route: t(`mode.${route.effective}`) })}</span>
          {route.error && <pre className="ai-provider-proxy-error" role="alert">{route.error}</pre>}
        </div>
      ))}
      {error && <div>
        <pre className="ai-provider-proxy-error" role="alert">{error}</pre>
        <button type="button" className="settings-btn" onClick={() => setRetry(value => value + 1)}>{t('retry')}</button>
      </div>}
    </div>
  );
}

function ProxyRoutingSettings({ environmentId, status }: { environmentId?: string; status?: AIProviderProxyStatus }) {
  const { t } = useTranslation(undefined, translation);
  const permissions = useAuthPrincipal()?.permissions;
  const canSeeProviders = Boolean(permissions?.includes('ai-provider.read'));
  const canReadBinding = Boolean(permissions?.includes('config.read'));
  const canWriteBinding = Boolean(permissions?.includes('config.write'));
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof fetchProxyCatalog>>>();
  const [provider, setProvider] = useState('');
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [retry, setRetry] = useState(0);
  const refreshKey = `${status?.status ?? ''}/${status?.address ?? ''}/${refresh}`;

  useEffect(() => {
    if (!canSeeProviders) return;
    const controller = new AbortController();
    void fetchProxyCatalog(controller.signal, environmentId).then(items => {
      if (controller.signal.aborted) return;
      setCatalog(items);
      setError('');
      setProvider(previous => items.some(item => item.ai_provider_id === previous) ? previous :
        (items.find(item => item.installed) ?? items[0])?.ai_provider_id ?? '');
    }).catch(cause => {
      if (!controller.signal.aborted) setError(String(cause));
    });
    return () => controller.abort();
  }, [canSeeProviders, environmentId, retry]);

  return (
    <section className="ai-provider-proxy-card">
      <h3 className="settings-section-title">{t('routing')}</h3>
      {canSeeProviders && <div className="ai-provider-proxy-card-body">
        <label className="ai-provider-proxy-provider">
          <span>{t('provider')}</span>
          <select className="settings-input" value={provider} disabled={!catalog?.length}
            onChange={event => setProvider(event.target.value)}>
            {catalog?.map(item => <option key={item.ai_provider_id} value={item.ai_provider_id}>{item.display_name}</option>)}
          </select>
        </label>
        {!catalog && !error && <span className="ai-provider-proxy-muted" role="status">{t('loading')}</span>}
        {error && <div>
          <pre className="ai-provider-proxy-error" role="alert">{error}</pre>
          <button type="button" className="settings-btn" onClick={() => setRetry(value => value + 1)}>{t('retry')}</button>
        </div>}
        {provider && <>
          {canReadBinding && <AIProviderProxyBindingControl key={`binding-${provider}`} aiProviderID={provider} environmentId={environmentId}
            canWrite={canWriteBinding} onChanged={() => setRefresh(value => value + 1)} label={t('providerDefault')} />}
          <ProxyRouteList key={provider} environmentId={environmentId} provider={provider} refreshKey={refreshKey} />
        </>}
      </div>}
      <div className="ai-provider-proxy-card-body">
        <h4 className="settings-section-title">{t(environmentId ? 'scripts' : 'integrationsAndScripts')}</h4>
        <ProxyRouteList environmentId={environmentId} refreshKey={refreshKey} />
      </div>
    </section>
  );
}

export function AIProviderProxySettings({ environmentId }: { environmentId?: string }) {
  const { t } = useTranslation(undefined, translation);
  const [status, setStatus] = useState<AIProviderProxyStatus>();
  const [pending, setPending] = useState<Mutation>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState<{ kind: Mutation; detail: string }>();
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [url, setURL] = useState('');
  const [sortByDelay, setSortByDelay] = useState(true);
  const [dialog, setDialog] = useState<Dialog>();
  const formID = useId();
  const request = useRef<{ controller: AbortController; mutation?: Mutation } | null>(null);
  const importOperation = useRef<string | undefined>(undefined);
  const operation = status?.operation;
  const active = isActive(operation);
  const busy = pending !== undefined || active;
  const adding = pending === 'add' || (active && operation?.kind === 'add');

  const closeImport = useCallback(() => {
    setShowForm(false);
    setName('');
    setURL('');
    importOperation.current = undefined;
  }, []);

  const run = useCallback(async (
    load: (signal: AbortSignal) => Promise<AIProviderProxyStatus>, mutation?: Mutation,
  ) => {
    if (request.current && (!mutation || request.current.mutation)) return;
    request.current?.controller.abort();
    const controller = new AbortController();
    request.current = { controller, mutation };
    if (mutation) {
      setPending(mutation);
      setActionError(undefined);
    }
    try {
      const next = await load(controller.signal);
      if (controller.signal.aborted) return;
      setStatus(next);
      setLoadError('');
      if (mutation === 'add') importOperation.current = next.operation?.id;
      if (importOperation.current && (next.operation?.id !== importOperation.current || !isActive(next.operation))) {
        if (next.operation?.id === importOperation.current && next.operation.phase === 'done') closeImport();
        importOperation.current = undefined;
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (mutation) setActionError({ kind: mutation, detail: String(cause) });
      else setLoadError(String(cause));
    } finally {
      if (request.current?.controller === controller) {
        request.current = null;
        if (mutation) setPending(undefined);
      }
    }
  }, [closeImport]);

  const loadStatus = useCallback((signal: AbortSignal) => fetchAIProviderProxy(signal, environmentId), [environmentId]);

  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === 'visible') void run(loadStatus);
    };
    poll();
    const timer = window.setInterval(poll, active ? 700 : 3500);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [run, active, loadStatus]);

  useEffect(() => () => {
    request.current?.controller.abort();
    request.current = null;
  }, []);

  const act = (action: ProxyAction) => void run(signal => startProxyOperation(action, signal, environmentId), action.kind);
  const installed = Boolean(status?.version);
  const hasNodes = status?.subscriptions.some(subscription => subscription.nodes.length > 0);
  const canStart = status && status.status !== 'ready' &&
    installed && status.node_name && !status.selection_outdated;
  const canDelete = !pending && (!active || operation?.kind === 'test' || operation?.kind === 'refresh');
  const progressOperation = !pending || (pending === 'delete' && active) ? operation : undefined;
  const errors = new Set([loadError, status?.error, operation?.error, actionError?.detail]
    .filter((detail): detail is string => Boolean(detail)));
  const formErrors = new Set([
    operation?.kind === 'add' && operation.error, actionError?.kind === 'add' && actionError.detail,
  ].filter((detail): detail is string => Boolean(detail)));
  if (showForm) for (const detail of formErrors) errors.delete(detail);
  const dialogTitle = dialog && t(dialog.kind === 'details' ? 'testError' : dialog.kind === 'delete' ?
    'deleteSubscription' : 'uninstall');
  const progress = (progressOperation || pending) && <ProxyOperationStatus operation={progressOperation} pending={pending} />;

  return (
    <div className="ai-provider-proxy-settings">
      {busy && progress}
      <section className="ai-provider-proxy-card">
        <div className="ai-provider-proxy-card-header">
          <ProxyCardHeading title="Mihomo"
            status={status && t('status.' + status.status)} tone={status && coreTone[status.status]}
            version={status?.version}
            icon={<TimerIcon name="graph" />} />
          {status && (
            <div className="ai-provider-proxy-actions">
              {status.enabled ? (
                <button type="button" disabled={busy} onClick={() => act({ kind: 'stop' })}>{t('stop')}</button>
              ) : !installed || canStart ? (
                <button type="button" className="ai-provider-proxy-primary" disabled={busy}
                  onClick={() => act({ kind: installed ? 'start' : 'install' })}>{t(installed ? 'start' : 'install')}</button>
              ) : null}
              {(installed || status.enabled) && (
                <ProxyActionsMenu name="Mihomo" disabled={busy}>
                  {status.enabled && canStart && <button type="button" onClick={() => act({ kind: 'start' })}>{t('start')}</button>}
                  {installed ? <>
                    {status.available_version && (
                      <button type="button" onClick={() => act({ kind: 'update' })}>
                        {t('update', { version: status.available_version })}
                      </button>
                    )}
                    <button type="button" onClick={() => act({ kind: 'check-update' })}>{t('checkUpdate')}</button>
                    <button type="button" data-destructive onClick={() => setDialog({ kind: 'uninstall' })}>{t('uninstall')}</button>
                  </> : (
                    <button type="button" onClick={() => act({ kind: 'install' })}>{t('install')}</button>
                  )}
                </ProxyActionsMenu>
              )}
            </div>
          )}
        </div>
        {(status?.node_name || status?.address) && (
          <dl className="ai-provider-proxy-card-body ai-provider-proxy-facts">
            {status.node_name && <div><dt>{t('currentNode')}</dt><dd>{status.node_name}</dd></div>}
            {status.address && <div><dt>{t('address')}</dt><dd><code>{status.address}</code></dd></div>}
          </dl>
        )}
        {installed && status?.available_version && (
          <p className="ai-provider-proxy-update">{t('updateAvailable', { version: status.available_version })}</p>
        )}
        {status?.selection_outdated && <p className="ai-provider-proxy-warning">{t('selectionOutdated')}</p>}
        {[...errors].map(detail => (
          <pre className="ai-provider-proxy-error" key={detail} role="alert">{detail}</pre>
        ))}
        {!status && !loadError && <p className="ai-provider-proxy-muted" role="status">{t('loading')}</p>}
        {!status && loadError && (
          <div className="ai-provider-proxy-actions">
            <button type="button" onClick={() => void run(loadStatus)}>{t('retry')}</button>
          </div>
        )}
      </section>
      {!busy && progress}
      <ProxyRoutingSettings environmentId={environmentId} status={status} />
      {status && (
        <section className="ai-provider-proxy-subscriptions">
          <div className="ai-provider-proxy-toolbar">
            <h3 className="settings-section-title">{t('subscriptions')}</h3>
            <div className="ai-provider-proxy-actions">
              <button type="button" className="ai-provider-proxy-primary"
                aria-expanded={showForm} aria-controls={formID} disabled={busy}
                onClick={() => showForm ? closeImport() : setShowForm(true)}>
                <TimerIcon name="plus" />{t('add')}
              </button>
              {status.subscriptions.length > 0 && (
                <ProxyActionsMenu name={t('subscriptions')} disabled={busy && !hasNodes}>
                  <button type="button" disabled={busy || !installed || !hasNodes} onClick={() => act({ kind: 'test' })}>
                    {t('testAll')}
                  </button>
                  <button type="button" disabled={busy} onClick={() => act({ kind: 'refresh' })}>
                    <span>{t('refreshAll')}</span><RefreshIcon />
                  </button>
                  <button type="button" aria-pressed={sortByDelay} disabled={!hasNodes} onClick={() => setSortByDelay(!sortByDelay)}>
                    {t('sort')}{sortByDelay && <TimerIcon name="check" />}
                  </button>
                </ProxyActionsMenu>
              )}
            </div>
          </div>
          <div id={formID} hidden={!showForm}>
            {showForm && (
              <form className="ai-provider-proxy-form" onSubmit={event => {
                event.preventDefault();
                if (!busy && name.trim() && url.trim()) act({ kind: 'add', name: name.trim(), url: url.trim() });
              }}>
                <label>{t('name')}
                  <input className="settings-input" autoFocus required maxLength={160} value={name} disabled={busy}
                    onChange={event => setName(event.target.value)} />
                </label>
                <label>{t('url')}
                  <input className="settings-input" type="password" autoComplete="off" required value={url} disabled={busy}
                    onChange={event => setURL(event.target.value)} />
                </label>
                <div className="ai-provider-proxy-actions">
                  <button type="button" disabled={adding} onClick={closeImport}>{t('common.cancel', { keyPrefix: '' })}</button>
                  <button type="submit" className="ai-provider-proxy-primary" disabled={busy || !name.trim() || !url.trim()}>
                    {adding ? t('adding') : t('import')}
                  </button>
                </div>
                {[...formErrors].map(detail => <pre className="ai-provider-proxy-error" role="alert" key={detail}>{detail}</pre>)}
              </form>
            )}
          </div>
          {!status.subscriptions.length && <p className="ai-provider-proxy-empty ai-provider-proxy-muted">{t('empty')}</p>}
          {status.subscriptions.map(subscription => (
            <SubscriptionGroup key={subscription.id} subscription={subscription} sortByDelay={sortByDelay}
              ready={status.status === 'ready'} installed={installed} busy={busy} canDelete={canDelete}
              onAction={act} onDialog={setDialog} />
          ))}
        </section>
      )}
      {dialog && (
        <FormDialog compact={dialog.kind === 'details'} confirmation={dialog.kind !== 'details' ? 'danger' : undefined}
          title={dialogTitle ?? ''}
          onClose={() => setDialog(undefined)}
          onSubmit={event => {
            event.preventDefault();
            if (dialog.kind === 'delete' && canDelete) {
              void run(signal => deleteProxySubscription(dialog.id, signal, environmentId), 'delete');
            } else if (dialog.kind === 'uninstall' && !busy) {
              act({ kind: dialog.kind });
            } else {
              return;
            }
            setDialog(undefined);
          }}
          actions={<>
            <button type="button" className="timer-button" onClick={() => setDialog(undefined)}>
              {t(dialog.kind === 'details' ? 'common.close' : 'common.cancel', { keyPrefix: '' })}
            </button>
            {dialog.kind !== 'details' && (
              <button type="submit" className="timer-button timer-button-destructive"
                disabled={dialog.kind === 'delete' ? !canDelete : busy}>
                {dialogTitle}
              </button>
            )}
          </>}
        >
          {dialog.kind === 'details' ? (
            <pre className="ai-provider-proxy-detail">{dialog.error}</pre>
          ) : (
            <p className="form-dialog-message">
              {dialog.kind === 'delete' ? t('deleteConfirm', { name: dialog.name }) : t('uninstallConfirm')}
            </p>
          )}
        </FormDialog>
      )}
    </div>
  );
}

function useAIProviderProxyBinding(
  aiProviderID: string,
  environmentId?: string,
  onChanged?: (bound: boolean) => void,
) {
  const [binding, setBinding] = useState<AIProviderProxyBinding>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const request = useRef<AbortController | null>(null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const reload = useCallback(async (bound?: boolean) => {
    if (request.current && bound === undefined) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (bound !== undefined) {
      setWorking(true);
      setError('');
      setWarning('');
    }
    try {
      const saved = bound === undefined ? undefined : await saveProxyBinding(aiProviderID, bound, controller.signal, environmentId);
      const result = await fetchProxyBinding(aiProviderID, controller.signal, environmentId);
      if (!controller.signal.aborted) {
        setBinding(result);
        setError('');
        if (saved) {
          setWarning(saved.warning ?? '');
          onChangedRef.current?.(result.bound);
        }
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (bound !== undefined) setWorking(false);
      }
    }
  }, [aiProviderID, environmentId]);

  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void reload();
    }, 3500);
    return () => {
      window.clearInterval(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [reload]);

  return { binding, working, error, warning, reload };
}

export function AIProviderProxyBindingControl({ aiProviderID, canWrite, environmentId, onChanged, label }: {
  aiProviderID: string;
  canWrite: boolean;
  environmentId?: string;
  onChanged?: () => void;
  label?: string;
}) {
  const { t } = useTranslation(undefined, translation);
  const headingId = useId();
  const { binding, working, error, warning, reload } = useAIProviderProxyBinding(aiProviderID, environmentId, onChanged);

  return (
    <section className="settings-section ai-provider-proxy-binding" aria-labelledby={headingId}>
      <div className="ai-provider-proxy-row">
        <div>
          <h3 id={headingId}>{label ?? t('binding')}</h3>
          <p className="ai-provider-proxy-muted">
            {binding ? t('status.' + binding.status) : t(error ? 'status.error' : 'loading')}
            {binding?.node_name && ' · ' + binding.node_name}
          </p>
        </div>
        {binding && canWrite && (
          <div className="ai-provider-proxy-actions">
            <button type="button" disabled={working || (!binding.bound && binding.status !== 'ready')}
              onClick={() => void reload(!binding.bound)}>
              {t(binding.bound ? 'unbind' : 'bind')}
            </button>
          </div>
        )}
      </div>
      {binding?.bound && binding.address && (
        <pre className="ai-provider-proxy-values">{'http_proxy=' + binding.address + '\nhttps_proxy=' + binding.address}</pre>
      )}
      {binding?.bound && <p className="ai-provider-proxy-muted">{t('manual')}</p>}
      {binding?.bypass_all && <p role="status">{t('bypassAll')}</p>}
      {warning && <pre className="ai-provider-proxy-error" role="alert">{warning}</pre>}
      {binding?.error && <pre className="ai-provider-proxy-error" role="alert">{binding.error}</pre>}
      {error && <pre className="ai-provider-proxy-error" role="alert">{error}</pre>}
    </section>
  );
}

export function AIProviderProxyBindingCheckbox({
  aiProviderID,
  canWrite,
  environmentId,
  readyHint,
  enabledHint,
  unavailableHint,
  stoppedHint,
  onChanged,
}: {
  aiProviderID: string;
  canWrite: boolean;
  environmentId?: string;
  readyHint: string;
  enabledHint: string;
  unavailableHint: string;
  stoppedHint: string;
  onChanged?: (bound: boolean) => void;
}) {
  const { t } = useTranslation(undefined, translation);
  const { binding, working, error, warning, reload } = useAIProviderProxyBinding(aiProviderID, environmentId, onChanged);
  const bound = binding?.bound === true;
  const ready = binding?.status === 'ready';
  const toggleDisabled = !canWrite || working || !binding || (!bound && !ready);
  const statusText = binding
    ? t('status.' + binding.status) + (binding.node_name ? ' · ' + binding.node_name : '')
    : t(error ? 'status.error' : 'loading');
  const hint = binding
    ? bound
      ? (ready ? enabledHint : stoppedHint)
      : (ready ? readyHint : unavailableHint)
    : '';

  return (
    <div className="manus-key-card manus-proxy-card">
      <div className="manus-key-status">
        <span className="manus-key-icon" data-configured={bound && ready} data-expired={bound && !ready}>
          <Globe aria-hidden="true" />
        </span>
        <div className="ai-provider-account-identity-copy" aria-busy={!binding && !error}>
          <strong role="status">{t('binding')}</strong>
          <span className={bound && !ready ? 'manus-key-expiry-expired' : undefined}>{statusText}</span>
        </div>
        <div className="manus-key-status-actions">
          {working && (
            <span className="ai-provider-check-spinner" role="status" aria-label={t('common.loading', { keyPrefix: '' })} />
          )}
          <label className="manus-proxy-toggle" data-disabled={toggleDisabled}>
            <input
              type="checkbox"
              checked={bound}
              disabled={toggleDisabled}
              onChange={event => void reload(event.target.checked)}
            />
            <span>{t('bind')}</span>
          </label>
        </div>
      </div>
      {(bound && binding?.address || hint || binding?.bypass_all || warning || binding?.error || error) && (
        <div className="manus-proxy-body">
          {bound && binding?.address && (
            <pre className="ai-provider-proxy-values">{'http_proxy=' + binding.address + '\nhttps_proxy=' + binding.address}</pre>
          )}
          {hint && <p className="ai-provider-account-note">{hint}</p>}
          {binding?.bypass_all && <p className="ai-provider-account-note" role="status">{t('bypassAll')}</p>}
          {warning && <pre className="ai-provider-install-output error" role="alert">{warning}</pre>}
          {binding?.error && <pre className="ai-provider-install-output error" role="alert">{binding.error}</pre>}
          {error && <pre className="ai-provider-install-output error" role="alert">{error}</pre>}
        </div>
      )}
    </div>
  );
}
