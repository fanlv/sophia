import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Circle, CircleDot, ShieldCheck } from 'lucide-react';
import { requestJSON } from '../api/requestJSON';
import './ManusPanel.css';

type Confirmation = {
  id: string;
  kind: 'question' | 'terminalExecute' | 'apiHighCreditNotice' | 'external';
  description?: string;
  command?: string;
  directory?: string;
  options?: string[];
  multiple?: boolean;
  url: string;
};
type Snapshot = {
  plan?: { content: string; status: string }[] | null;
  pending?: Confirmation | null;
};

export function ManusPanel({ jobId, sessionId, revision, canRespond }: {
  jobId: string; sessionId: string; revision: number; canRespond: boolean;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<Snapshot>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const url = `/api/v1/job/${encodeURIComponent(jobId)}/manus/${encodeURIComponent(sessionId)}`;
  useEffect(() => {
    const controller = new AbortController();
    void requestJSON<Snapshot>(url, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setState(data);
      setError('');
    }).catch(e => { if (!controller.signal.aborted) setError(String(e)); });
    return () => controller.abort();
  }, [url, revision, retry]);

  const steps = state?.plan || [];
  const current = steps.find(s => s.status === 'in_progress');
  const done = steps.filter(s => s.status === 'completed').length;
  if (!steps.length && !state?.pending && !error) return null;
  return (
    <section className="manus-panel" aria-label="Manus">
      {error && <div role="alert"><pre>{error}</pre>
        <button type="button" onClick={() => setRetry(n => n + 1)}>{t('common.retry')}</button></div>}
      {steps.length > 0 && <details>
        <summary>{t('manus.plan')} · {done}/{steps.length}
          <progress value={done} max={steps.length} />
          {current && <span>{current.content}</span>}
        </summary>
        <ol>
          {steps.map((s, i) => {
            const Icon = s.status === 'completed' ? CheckCircle2 : s.status === 'in_progress' ? CircleDot : Circle;
            return <li key={i} data-status={s.status}><Icon size={15} aria-hidden />{s.content}</li>;
          })}
        </ol>
      </details>}
      {state?.pending && <ManusConfirmation key={state.pending.id} card={state.pending} canRespond={canRespond}
        url={url} refresh={() => setRetry(n => n + 1)} />}
    </section>
  );
}

function ManusConfirmation({ card, canRespond, url, refresh }: {
  card: Confirmation; canRespond: boolean; url: string; refresh: () => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<number[]>([]);
  const [freeText, setFreeText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const answer = [...selected.map(i => card.options?.[i]), freeText.trim()].filter(Boolean).join('\n');
  const submit = async (action: string) => {
    if (busy || !canRespond) return;
    setBusy(true);
    setError('');
    try {
      await requestJSON(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: card.id, action, text: action === 'answer' ? answer : undefined }),
      });
      refresh();
    } catch (err) {
      setError(String(err));
      setBusy(false);
      refresh();
    }
  };
  return (
    <div className="manus-confirm" role="group" aria-live="polite">
      <strong><ShieldCheck size={17} />{t(`manus.${card.kind}`)}</strong>
      {card.description && <p>{card.description}</p>}
      {card.command && <pre dir="ltr">{card.directory && `${card.directory}\n`}{card.command}</pre>}
      {card.kind === 'apiHighCreditNotice' && <p>{t('manus.creditWarning')}</p>}
      {canRespond && card.kind === 'question' && <>
        {card.options?.map((option, i) => (
          <label key={i}><input type={card.multiple ? 'checkbox' : 'radio'} name={card.id} disabled={busy}
            checked={selected.includes(i)} onChange={() => setSelected(old =>
              !card.multiple ? [i] : old.includes(i) ? old.filter(n => n !== i) : [...old, i])} />
            {option}</label>
        ))}
        <textarea className="form-control" rows={2} disabled={busy} placeholder={t('manus.freeText')}
          value={freeText} onChange={e => setFreeText(e.target.value)} />
      </>}
      <div className="manus-actions">
        {card.url.startsWith('https://manus.im/app/') && <a href={card.url} target="_blank" rel="noreferrer">{t('manus.open')}</a>}
        {canRespond && (card.kind === 'question' ?
          <button className="timer-button timer-button-primary" disabled={busy || !answer} type="button"
            onClick={() => void submit('answer')}>{t('manus.answer')}</button> :
          card.kind === 'external' ?
            <button className="timer-button" disabled={busy} type="button" onClick={() => void submit('sync')}>{t('manus.sync')}</button> :
            card.command && <>
              <button className="timer-button" disabled={busy} type="button" onClick={() => void submit('reject')}>{t('manus.reject')}</button>
              <button className="timer-button timer-button-primary" disabled={busy} type="button"
                onClick={() => void submit('accept')}>{t('manus.accept')}</button>
            </>)}
      </div>
      {error && <pre role="alert">{error}</pre>}
    </div>
  );
}
