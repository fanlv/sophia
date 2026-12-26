import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { ExecutionEnvironmentLabel, ExecutionEnvironmentPicker } from '../ExecutionEnvironmentPicker';
import { applyConventionFile, getConventionTarget, linkConvention, listProjectConventions, previewConventionFile, publishConvention, type ConventionFileChange, type ConventionFilePreview, type ConventionLink, type ConventionSnapshot, type ProjectConvention } from '../../api/projectConventions';
import { useAuthPrincipal } from '../../auth';
import { useDiscardConfirmation } from '../../contexts/Confirmation';

interface Props {
  workdir?: string;
  environmentId?: string;
  jobId?: string;
}

export function ProjectConventionsSettings({ workdir, environmentId, jobId }: Props) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const confirm = useDiscardConfirmation();
  const canWrite = principal?.permissions.includes('config.write');
  const canRead = principal?.permissions.includes('config.read');
  const canLink = canWrite && principal?.permissions.includes('file.read');
  const canWriteFile = canLink && principal?.permissions.includes('file.write');
  const [docs, setDocs] = useState<ProjectConvention[]>([]);
  const [links, setLinks] = useState<ConventionLink[]>([]);
  const [environments, setEnvironments] = useState<ExecutionEnvironment[]>([]);
  const [selection, setSelection] = useState('');
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [expected, setExpected] = useState(0);
  const [conflict, setConflict] = useState<ProjectConvention>();
  const [fileReview, setFileReview] = useState<{ id: string; change: ConventionFileChange; preview: ConventionFilePreview }>();
  const [target, setTarget] = useState<{ adopted: ConventionSnapshot; current: ConventionSnapshot }>();
  const [linkEnvironment, setLinkEnvironment] = useState(environmentId || 'local');
  const [directory, setDirectory] = useState(workdir || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = docs.find(doc => doc.id === selection);
  const latest = selected?.versions.at(-1);
  const hasFileLinks = links.some(link => link.fileMode);
  const dirty = name !== (selected?.name ?? '') || body !== (latest?.body ?? '');

  function edit(doc?: ProjectConvention) {
    setSelection(doc?.id ?? '');
    setName(doc?.name ?? '');
    setBody(doc?.versions.at(-1)?.body ?? '');
    setExpected(doc?.versions.at(-1)?.number ?? 0);
    setConflict(undefined);
  }

  useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      try {
        const target = workdir ? await getConventionTarget(workdir, environmentId, jobId, abort.signal) : undefined;
        if (abort.signal.aborted) return;
        setTarget(target);
        if (!canRead) return;
        const [catalog, usage] = await Promise.all([
          listProjectConventions(abort.signal),
          listExecutionEnvironments(abort.signal),
        ]);
        if (abort.signal.aborted) return;
        setDocs(catalog.conventions);
        setLinks(catalog.links);
        setEnvironments(usage);
        edit(catalog.conventions.find(doc => doc.id === target?.current.id) ?? catalog.conventions[0]);
      } catch (reason) {
        if (!abort.signal.aborted) setError(String(reason));
      }
    };
    void load();
    return () => abort.abort();
  }, [canRead, environmentId, jobId, workdir]);

  useEffect(() => {
    if (!canRead || !hasFileLinks) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void listProjectConventions(controller.signal).then(({ links }) => {
        if (!controller.signal.aborted) setLinks(links);
      }).catch(reason => {
        if (!controller.signal.aborted) setError(String(reason));
      });
    }, 4000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [canRead, hasFileLinks]);

  async function operation(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  function publish() {
    return operation(async () => {
      const result = await publishConvention(selection, { name, body, expectedVersion: expected });
      if (result.saved) {
        const saved = result.saved;
        setDocs(previous => [...previous.filter(doc => doc.id !== saved.id), saved]);
        edit(saved);
      } else {
        setConflict(result.conflict);
        setError(result.error || t('common.saveFailed'));
      }
    });
  }

  function changeLink(id: string, environment: string, path: string, remove = false) {
    return operation(async () => {
      await linkConvention(id, environment, path, remove);
      const updated = await listProjectConventions();
      setLinks(updated.links);
    });
  }

  function previewFile(link: ConventionLink, remove: boolean) {
    if (!latest) return;
    return operation(async () => {
      const change: ConventionFileChange = {
        environmentId: link.environmentId, directory: link.directory, remove, expectedVersion: latest.number,
      };
      const preview = await previewConventionFile(link.conventionId, change);
      setFileReview({ id: link.conventionId, change: { ...change, preview: preview.token }, preview });
    });
  }

  function applyFile() {
    if (!fileReview) return;
    return operation(async () => {
      await applyConventionFile(fileReview.id, fileReview.change);
      setFileReview(undefined);
      setLinks((await listProjectConventions()).links);
    });
  }

  const environmentFor = (id: string) => environments.find(environment => environment.id === id);

  return <section className="settings-section">
    {!workdir && <h3>{t('projectConventions.title')}</h3>}
    {workdir && <p><ExecutionEnvironmentLabel id={environmentId || 'local'} environment={environmentFor(environmentId || 'local')} /> · <code>{workdir}</code></p>}
    {target && <p>
      {jobId && <span>{t('projectConventions.adopted', { version: target.adopted.version || '—' })} · </span>}
      {t('projectConventions.current', { version: target.current.version || '—' })}
    </p>}
    {error && <pre className="settings-error" role="alert">{error}</pre>}
    {canRead && <div className="form-section">
      <select className="form-control" aria-label={t('projectConventions.title')} value={selection} disabled={busy}
        onChange={async event => {
          const id = event.target.value;
          if (!dirty || await confirm(t('filePreview.discardChangesDetail'))) edit(docs.find(doc => doc.id === id));
        }}>
        <option value="">{t('projectConventions.create')}</option>
        {docs.map(doc => <option key={doc.id} value={doc.id}>{doc.name}</option>)}
      </select>
      <label htmlFor="project-convention-name">{t('executionEnvironments.name')}</label>
      <input id="project-convention-name" className="form-control" value={name} readOnly={!canWrite} disabled={busy} onChange={event => setName(event.target.value)} />
      <label htmlFor="project-convention-body">Markdown</label>
      <textarea id="project-convention-body" className="form-control" rows={12} value={body} readOnly={!canWrite} disabled={busy}
        onChange={event => setBody(event.target.value)} />
      {selected && <select aria-label={t('projectConventions.history')} className="form-control" value="" disabled={busy}
        onChange={async event => {
          const version = selected.versions.find(version => version.number === Number(event.target.value));
          if (version && (!dirty || await confirm(t('filePreview.discardChangesDetail')))) setBody(version.body);
        }}>
        <option value="">{t('projectConventions.history')}</option>
        {selected.versions.map(version => <option key={version.number} value={version.number}>v{version.number} · {new Date(version.created).toLocaleString()}</option>)}
      </select>}
      {conflict && <div className="form-section">
        <p>{t('projectConventions.conflict', { version: conflict.versions.at(-1)?.number })}</p>
        <pre style={{ whiteSpace: 'pre-wrap' }}>{conflict.versions.at(-1)?.body}</pre>
        <button className="timer-button" type="button" onClick={() => {
          setExpected(conflict.versions.at(-1)?.number ?? 0);
          setConflict(undefined);
        }}>{t('projectConventions.reviewed')}</button>
      </div>}
      {canWrite && <button className="timer-button timer-button-primary" type="button" onClick={() => void publish()}
        disabled={busy || !dirty || !name.trim() || !!conflict}>{t('projectConventions.publish')}</button>}
      {selected && links.filter(link => link.conventionId === selected.id).map(link => (
        <div key={`${link.environmentId}:${link.directory}`}>
          <ExecutionEnvironmentLabel id={link.environmentId} environment={environmentFor(link.environmentId)} /> · <code>{link.path || link.directory}</code>
          {link.fileMode && <p>
            {t(`projectConventions.sync.${(link.appliedVersion ?? 0) < (latest?.number ?? 0) && link.status === 'synced' ? 'waiting' : link.status || 'waiting'}`)}
            {link.appliedVersion ? ` · v${link.appliedVersion}` : ''}
            {link.fileBranch ? ` · ${link.fileBranch}` : ''}
          </p>}
          {link.error && <pre className="settings-error" role="status">{link.error}</pre>}
          {canWriteFile && <button type="button" className="timer-button" disabled={busy}
            onClick={() => void previewFile(link, false)}>{t('projectConventions.previewFile')}</button>}
          {canWriteFile && link.fileMode && <button type="button" className="timer-button" disabled={busy}
            onClick={() => void previewFile(link, true)}>{t('projectConventions.sessionMode')}</button>}
          {canLink && <button type="button" className="timer-button" disabled={busy}
            onClick={() => void changeLink(selected.id, link.environmentId, link.directory, true)}>{t('projectConventions.unlink')}</button>}
        </div>
      ))}
      {fileReview && <div className="form-section">
        <p><ExecutionEnvironmentLabel id={fileReview.change.environmentId} environment={environmentFor(fileReview.change.environmentId)} />
          {' · '}<code>{fileReview.preview.directory}/AGENTS.md</code> · {fileReview.preview.branch}</p>
        <label htmlFor="convention-before">{t('projectConventions.before')}</label>
        <textarea id="convention-before" className="form-control" rows={6} readOnly value={fileReview.preview.before ?? ''} />
        <label htmlFor="convention-after">{t('projectConventions.after')}</label>
        <textarea id="convention-after" className="form-control" rows={6} readOnly value={fileReview.preview.after ?? ''} />
        <button className="timer-button timer-button-primary" type="button" disabled={busy} onClick={() => void applyFile()}>
          {t('projectConventions.applyFile')}
        </button>
        <button className="timer-button" type="button" disabled={busy} onClick={() => setFileReview(undefined)}>{t('common.cancel')}</button>
      </div>}
      {selected && canLink && <div className="form-section">
        <div className="form-field">
          <label htmlFor="project-convention-environment">{t('executionEnvironments.title')}</label>
          <ExecutionEnvironmentPicker id="project-convention-environment" environments={environments.filter(env => env.status !== 'revoked')}
            value={linkEnvironment} disabled={busy} onChange={value => { setLinkEnvironment(value); setDirectory(''); }} />
        </div>
        <label htmlFor="project-convention-directory">{t('projectConventions.directory')}</label>
        <input id="project-convention-directory" className="form-control" value={directory} disabled={busy} onChange={event => setDirectory(event.target.value)} />
        <button className="timer-button" type="button" onClick={() => void changeLink(selected.id, linkEnvironment, directory)}
          disabled={busy || !directory.startsWith('/')}>{t('projectConventions.link')}</button>
      </div>}
    </div>}
  </section>;
}
