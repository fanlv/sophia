import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../../api/executionEnvironments';
import { ExecutionEnvironmentLabel, ExecutionEnvironmentPicker } from '../ExecutionEnvironmentPicker';
import { applyConventionFile, getConventionTarget, linkConvention, listProjectConventions, previewConventionFile, publishConvention, type ConventionFileChange, type ConventionFilePreview, type ConventionLink, type ConventionSnapshot, type ProjectConvention } from '../../api/projectConventions';
import { useAuthPrincipal } from '../../auth';
import { useDiscardConfirmation } from '../../contexts/Confirmation';
import { FileTypeIcon } from '../FileTypeIcon';
import '../FormControls.css';
import '../TimerControls.css';
import './ProjectConventionsSettings.css';

interface Props {
  workdir?: string;
  environmentId?: string;
  jobId?: string;
}

export function ProjectConventionsSettings({ workdir, environmentId, jobId }: Props) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const confirm = useDiscardConfirmation();
  const fieldId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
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
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = docs.find(doc => doc.id === selection);
  const latest = selected?.versions.at(-1);
  const selectedLinks = links.filter(link => link.conventionId === selection);
  const hasFileLinks = links.some(link => link.fileMode);
  const dirty = canWrite && (name !== (selected?.name ?? '') || body !== (latest?.body ?? ''));

  function edit(doc?: ProjectConvention) {
    setSelection(doc?.id ?? '');
    setName(doc?.name ?? '');
    setBody(doc?.versions.at(-1)?.body ?? '');
    setExpected(doc?.versions.at(-1)?.number ?? 0);
    setConflict(undefined);
    setFileReview(undefined);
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
      } finally {
        if (!abort.signal.aborted) setLoading(false);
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

  async function selectConvention(id: string) {
    if (id === selection) return true;
    if (dirty && !await confirm(t('filePreview.discardChangesDetail'))) return false;
    setError('');
    edit(docs.find(doc => doc.id === id));
    return true;
  }

  function publish() {
    return operation(async () => {
      const result = await publishConvention(selection, { name, body, expectedVersion: expected });
      if (result.saved) {
        const saved = result.saved;
        setDocs(previous => selection
          ? previous.map(doc => doc.id === saved.id ? saved : doc)
          : [...previous, saved]);
        edit(saved);
      } else {
        const current = result.conflict;
        if (current) setDocs(previous => previous.map(doc => doc.id === current.id ? current : doc));
        setConflict(current);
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

  return (
    <section className="project-conventions" aria-labelledby={workdir ? undefined : fieldId + '-title'}>
      <header className="project-conventions-header">
        {workdir ? (
          <>
            <ExecutionEnvironmentLabel id={environmentId || 'local'} environment={environmentFor(environmentId || 'local')} />
            <code>{workdir}</code>
            {target && <div className="project-conventions-meta">
              {jobId && <span>{t('projectConventions.adopted', { version: target.adopted.version || '—' })}</span>}
              <span>{t('projectConventions.current', { version: target.current.version || '—' })}</span>
            </div>}
          </>
        ) : (
          <>
            <h3 id={fieldId + '-title'} className="settings-section-title">{t('projectConventions.title')}</h3>
            <p>{t('projectConventions.description')}</p>
          </>
        )}
      </header>

      {error && <pre className="project-conventions-error" role="alert">{error}</pre>}
      {canRead && (loading ? (
        <p className="project-conventions-note" role="status">{t('common.loading')}</p>
      ) : !canWrite && !docs.length ? (
        <p className="project-conventions-note">{t('projectConventions.empty')}</p>
      ) : (
        <div className="project-conventions-workspace">
          <aside className="project-conventions-library" aria-label={t('projectConventions.list')}>
            <div className="project-conventions-library-header">
              <h4>{t('projectConventions.list')}</h4>
              {canWrite && (
                <button type="button" className="timer-button" aria-label={t('projectConventions.create')} disabled={busy}
                  onClick={async () => {
                    if (await selectConvention('')) nameInput.current?.focus();
                  }}>
                  <span aria-hidden="true">+</span> {t('projectConventions.new')}
                </button>
              )}
            </div>
            {docs.length ? (
              <ul className="project-conventions-list">
                {docs.map(doc => (
                  <li key={doc.id}>
                    <button type="button" className="timer-button timer-button-quiet" aria-pressed={selection === doc.id}
                      title={doc.name} disabled={busy} onClick={() => void selectConvention(doc.id)}>
                      <FileTypeIcon name="AGENTS.md" />
                      <span>{doc.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="project-conventions-note">{t('projectConventions.empty')}</p>}
          </aside>

          {!!docs.length && <div className="project-conventions-picker form-field">
            <label htmlFor={fieldId + '-selection'}>{t('projectConventions.list')}</label>
            <select id={fieldId + '-selection'} className="form-control" value={selection} disabled={busy}
              onChange={event => void selectConvention(event.target.value)}>
              {canWrite && <option value="">{t('projectConventions.create')}</option>}
              {docs.map(doc => <option key={doc.id} value={doc.id}>{doc.name}</option>)}
            </select>
          </div>}

          <div className="project-conventions-main">
            <div className="project-conventions-document">
              <header className="project-conventions-document-header">
                <div className="project-conventions-document-title">
                  <FileTypeIcon name="AGENTS.md" boxed />
                  <div>
                    <h4>{selected?.name ?? t('projectConventions.create')}</h4>
                    {latest && <p>{t('projectConventions.publishedVersion', { version: latest.number })}</p>}
                  </div>
                </div>
                {selected && (
                  <select aria-label={t('projectConventions.history')} className="form-control project-conventions-history"
                    value="" disabled={busy} onChange={async event => {
                      const version = selected.versions.find(version => version.number === Number(event.target.value));
                      if (version && (!dirty || await confirm(t('filePreview.discardChangesDetail')))) setBody(version.body);
                    }}>
                    <option value="">{t('projectConventions.history')}</option>
                    {selected.versions.slice().reverse().map(version => (
                      <option key={version.number} value={version.number}>
                        v{version.number} · {new Date(version.created).toLocaleString()}
                      </option>
                    ))}
                  </select>
                )}
              </header>

              {canWrite && <div className="form-field project-conventions-name">
                <label htmlFor={fieldId + '-name'}>{t('projectConventions.name')}</label>
                <input ref={nameInput} id={fieldId + '-name'} className="form-control" value={name}
                  placeholder={t('projectConventions.namePlaceholder')} disabled={busy} onChange={event => setName(event.target.value)} />
              </div>}

              <div className="project-conventions-markdown">
                <label htmlFor={fieldId + '-body'}>Markdown</label>
                <textarea id={fieldId + '-body'} className="form-control" rows={8} value={body} readOnly={!canWrite}
                  disabled={busy} spellCheck={false} placeholder={canWrite ? t('projectConventions.bodyPlaceholder') : undefined}
                  onChange={event => setBody(event.target.value)} />
              </div>

              {conflict && <div className="project-conventions-review">
                <p>{t('projectConventions.conflict', { version: conflict.versions.at(-1)?.number })}</p>
                <pre className="project-conventions-conflict-body">{conflict.versions.at(-1)?.body}</pre>
                <div className="project-conventions-actions">
                  <button className="timer-button" type="button" disabled={busy} onClick={() => {
                    setExpected(conflict.versions.at(-1)?.number ?? 0);
                    setConflict(undefined);
                  }}>{t('projectConventions.reviewed')}</button>
                </div>
              </div>}

              {canWrite && <footer className="project-conventions-actions project-conventions-footer">
                <span role="status">{dirty ? t('projectConventions.unsaved') : ''}</span>
                <button className="timer-button timer-button-primary" type="button" onClick={() => void publish()}
                  disabled={busy || !dirty || !name.trim() || !!conflict}>{t('projectConventions.publish')}</button>
              </footer>}
            </div>

            {selected && (canLink || !!selectedLinks.length) && (
              <section className="project-conventions-links" aria-labelledby={fieldId + '-links'}>
                <h4 id={fieldId + '-links'}>{t('projectConventions.linkedDirectories')}</h4>
                {selectedLinks.length ? (
                  <ul className="project-conventions-link-list">
                    {selectedLinks.map(link => {
                      const status = (link.appliedVersion ?? 0) < (latest?.number ?? 0) && link.status === 'synced'
                        ? 'waiting' : link.status || 'waiting';
                      return (
                        <li key={link.environmentId + ':' + link.directory}>
                          <div className="project-conventions-link">
                            <div>
                              <ExecutionEnvironmentLabel id={link.environmentId} environment={environmentFor(link.environmentId)} />
                              <code>{link.path || link.directory}</code>
                              {link.fileMode && <p className="project-conventions-note">
                                {t('projectConventions.sync.' + status)}
                                {link.appliedVersion ? ' · v' + link.appliedVersion : ''}
                                {link.fileBranch ? ' · ' + link.fileBranch : ''}
                              </p>}
                            </div>
                            <div className="project-conventions-actions">
                              {canWriteFile && <button type="button" className="timer-button" disabled={busy}
                                onClick={() => void previewFile(link, false)}>{t('projectConventions.previewFile')}</button>}
                              {canWriteFile && link.fileMode && <button type="button" className="timer-button" disabled={busy}
                                onClick={() => void previewFile(link, true)}>{t('projectConventions.sessionMode')}</button>}
                              {canLink && <button type="button" className="timer-button timer-button-danger" disabled={busy}
                                onClick={() => void changeLink(selected.id, link.environmentId, link.directory, true)}>
                                {t('projectConventions.unlink')}
                              </button>}
                            </div>
                          </div>
                          {link.error && <pre className="project-conventions-error" role="status">{link.error}</pre>}
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="project-conventions-note">{t('projectConventions.noLinkedDirectories')}</p>}

                {fileReview && (
                  <div className="project-conventions-review">
                    <div className="project-conventions-meta">
                      <ExecutionEnvironmentLabel id={fileReview.change.environmentId}
                        environment={environmentFor(fileReview.change.environmentId)} />
                      <code>{fileReview.preview.directory}/AGENTS.md</code>
                      <span>{fileReview.preview.branch}</span>
                    </div>
                    <div className="form-fields">
                      {(['before', 'after'] as const).map(side => (
                        <div key={side} className="form-field">
                          <label htmlFor={fieldId + '-' + side}>{t('projectConventions.' + side)}</label>
                          <textarea id={fieldId + '-' + side} className="form-control" rows={6} readOnly
                            value={fileReview.preview[side] ?? ''} />
                        </div>
                      ))}
                    </div>
                    <div className="project-conventions-actions">
                      <button className="timer-button" type="button" disabled={busy}
                        onClick={() => setFileReview(undefined)}>{t('common.cancel')}</button>
                      <button className="timer-button timer-button-primary" type="button" disabled={busy}
                        onClick={() => void applyFile()}>{t('projectConventions.applyFile')}</button>
                    </div>
                  </div>
                )}

                {canLink && (
                  <div className="project-conventions-link-fields">
                    <div className="form-field">
                      <label htmlFor={fieldId + '-environment'}>{t('executionEnvironments.title')}</label>
                      <ExecutionEnvironmentPicker id={fieldId + '-environment'}
                        environments={environments.filter(env => env.status !== 'revoked')} value={linkEnvironment} disabled={busy}
                        onChange={value => { setLinkEnvironment(value); setDirectory(''); }} />
                    </div>
                    <div className="form-field">
                      <label htmlFor={fieldId + '-directory'}>{t('projectConventions.directory')}</label>
                      <input id={fieldId + '-directory'} className="form-control" value={directory} disabled={busy}
                        onChange={event => setDirectory(event.target.value)} />
                    </div>
                    <button className="timer-button" type="button" onClick={() => void changeLink(selected.id, linkEnvironment, directory)}
                      disabled={busy || !directory.startsWith('/')}>{t('projectConventions.link')}</button>
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
