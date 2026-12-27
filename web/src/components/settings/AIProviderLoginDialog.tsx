import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { ExecutionEnvironmentPicker } from '../ExecutionEnvironmentPicker';
import { FormDialog } from '../FormDialog';
import type { AccountProvider } from './AIProviderAccountsPanel';

export function AIProviderLoginDialog({ mode, provider, targetId, targetName, request, onClose, onCompleted }: {
  mode: 'file' | 'sync';
  provider: AccountProvider;
  targetId: string;
  targetName: string;
  request: (url: string, init?: RequestInit) => Promise<unknown>;
  onClose: () => void;
  onCompleted: () => void;
}) {
  const { t } = useTranslation();
  const [sources, setSources] = useState<ExecutionEnvironment[] | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sourceFieldId = useId();
  const copy = 'settings.aiProviders.loginSync';
  const importing = mode === 'file';
  const canSubmit = importing ? !!file : !!sourceId;

  useEffect(() => {
    if (importing) return;
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then(environments => {
      if (!controller.signal.aborted) {
        setSources(environments.filter(environment => environment.id !== targetId && environment.status === 'online'));
      }
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => controller.abort();
  }, [importing, targetId]);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await request(`/api/v1/ai-provider/${encodeURIComponent(provider.id)}/account/${importing ? 'import' : 'sync'}`, {
        method: 'POST',
        headers: { 'Content-Type': importing ? 'application/octet-stream' : 'application/json' },
        body: importing ? file : JSON.stringify({ sourceEnvironmentId: sourceId }),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
      return;
    }
    onCompleted();
  };

  const savesAccount = provider.id === 'codex' || provider.id === 'claude';
  const hint = importing
    ? (savesAccount ? 'savedImportHint' : provider.id === 'opencode' ? 'openCodeImportHint' : 'replaceHint')
    : (provider.id === 'codex' ? 'codexHint' : provider.id === 'opencode' ? 'openCodeHint' : 'replaceHint');
  const submitLabel = importing ? (busy ? 'importing' : 'importSubmit') : (busy ? 'syncing' : 'submit');

  return <FormDialog title={t(`${copy}.${importing ? 'importTitle' : 'title'}`, { name: provider.name })} busy={busy} onClose={onClose}
    onSubmit={event => { event.preventDefault(); if (canSubmit && !busy) void submit(); }}
    actions={<>
      <button type="button" className="timer-button" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
      <button type="submit" className="timer-button timer-button-primary" disabled={busy || !canSubmit}>
        {t(`${copy}.${submitLabel}`)}
      </button>
    </>}>
    <div className="form-fields">
      <p>{t(`${copy}.target`, { name: targetName })}</p>
      <p>{t(`${copy}.${hint}`)}</p>
      {importing ? <label>{t(`${copy}.file`, { name: provider.login_import_file })}
        <input type="file" className="form-control" required disabled={busy}
          onChange={event => { setFile(event.target.files?.[0] ?? null); setError(''); }} />
      </label> : sources?.length ? (
        <div className="form-picker-field">
          <label htmlFor={sourceFieldId}>{t(`${copy}.source`)}</label>
          <ExecutionEnvironmentPicker id={sourceFieldId} label={t(`${copy}.source`)} environments={sources}
            value={sourceId} onChange={setSourceId} disabled={busy} placeholder={t(`${copy}.chooseSource`)}
            includeUnlistedLocal={false} />
        </div>
      ) : !error && <p role="status">{t(`${copy}.${sources ? 'noSources' : 'loading'}`)}</p>}
      {error && <pre className="settings-error" role="alert">{error}</pre>}
    </div>
  </FormDialog>;
}
