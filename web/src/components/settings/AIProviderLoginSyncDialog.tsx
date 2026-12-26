import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { FormDialog } from '../FormDialog';
import type { AccountProvider } from './AIProviderAccountsPanel';

export function AIProviderLoginSyncDialog({ provider, targetId, targetName, request, onClose, onSynced }: {
  provider: AccountProvider;
  targetId: string;
  targetName: string;
  request: (url: string, init?: RequestInit) => Promise<unknown>;
  onClose: () => void;
  onSynced: () => void;
}) {
  const { t } = useTranslation();
  const [sources, setSources] = useState<ExecutionEnvironment[] | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const copy = 'settings.aiProviders.loginSync';

  useEffect(() => {
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then(environments => {
      if (!controller.signal.aborted) {
        setSources(environments.filter(environment => environment.id !== targetId && environment.status === 'online'));
      }
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => controller.abort();
  }, [targetId]);

  const sync = async () => {
    setBusy(true);
    setError('');
    try {
      await request(`/api/v1/ai-provider/${encodeURIComponent(provider.id)}/account/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceEnvironmentId: sourceId }),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
      return;
    }
    onSynced();
  };

  return <FormDialog title={t(`${copy}.title`, { name: provider.name })} busy={busy} onClose={onClose}
    onSubmit={event => { event.preventDefault(); if (sourceId && !busy) void sync(); }}
    actions={<>
      <button type="button" className="timer-button" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
      <button type="submit" className="timer-button timer-button-primary" disabled={busy || !sourceId}>
        {t(`${copy}.${busy ? 'syncing' : 'submit'}`)}
      </button>
    </>}>
    <div className="form-fields">
      <p>{t(`${copy}.target`, { name: targetName })}</p>
      <p>{t(`${copy}.${provider.id === 'codex' ? 'codexHint' : 'openCodeHint'}`)}</p>
      {sources?.length ? <label>{t(`${copy}.source`)}
        <select className="form-control" value={sourceId} required disabled={busy} onChange={event => setSourceId(event.target.value)}>
          <option value="" disabled>{t(`${copy}.chooseSource`)}</option>
          {sources.map(source => <option key={source.id} value={source.id}>
            {source.id === 'local' ? t('executionEnvironments.local') : source.name}
          </option>)}
        </select>
      </label> : !error && <p role="status">{t(`${copy}.${sources ? 'noSources' : 'loading'}`)}</p>}
      {error && <pre className="settings-error" role="alert">{error}</pre>}
    </div>
  </FormDialog>;
}
