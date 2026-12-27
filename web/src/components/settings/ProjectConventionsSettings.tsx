import { CircleMinus, Folder } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  listProjectConventionDirectories, projectConventionDirectoryKey, updateProjectConventionDirectory,
  type ProjectConventionDirectories, type ProjectConventionDirectory,
} from '../../api/projectConventions';
import { useAuthPrincipal } from '../../auth';
import { ExecutionEnvironmentLabel, ExecutionEnvironmentPicker } from '../ExecutionEnvironmentPicker';
import './ProjectConventionsSettings.css';

export function ProjectConventionsSettings() {
  const { t } = useTranslation();
  const canWrite = useAuthPrincipal()?.permissions.includes('config.write');
  const fieldId = useId();
  const section = useRef<HTMLElement>(null);
  const [catalog, setCatalog] = useState<ProjectConventionDirectories>();
  const [environmentId, setEnvironmentId] = useState('local');
  const [path, setPath] = useState('');
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void listProjectConventionDirectories(controller.signal).then(result => {
      if (!controller.signal.aborted) setCatalog(result);
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : String(error));
    });
    return () => controller.abort();
  }, [retry]);

  async function update(directory: ProjectConventionDirectory, method: 'POST' | 'DELETE') {
    section.current?.focus({ preventScroll: true });
    setSaving(true);
    setSaveError('');
    try {
      setCatalog(await updateProjectConventionDirectory(directory, method));
      if (method === 'POST') setPath('');
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  function addDirectory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (path.trim() && !saving) void update({ environmentId, path: path.trim() }, 'POST');
  }

  if (loadError) return <>
    <pre className="settings-message error" role="alert">{loadError}</pre>
    <button type="button" className="settings-btn" onClick={() => { setLoadError(''); setRetry(value => value + 1); }}>
      {t('common.retry')}
    </button>
  </>;
  if (!catalog) return <p role="status">{t('common.loading')}</p>;

  const directoryGroups = new Map<string, ProjectConventionDirectory[]>();
  for (const directory of catalog.directories) {
    const group = directoryGroups.get(directory.environmentId);
    if (group) group.push(directory);
    else directoryGroups.set(directory.environmentId, [directory]);
  }

  return (
    <section ref={section} tabIndex={-1} aria-label={t('chat.headerActions.instructions')}>
      {canWrite && (
        <form className="project-convention-fields" onSubmit={addDirectory}>
          <div className="form-picker-field">
            <label htmlFor={`${fieldId}-environment`}>{t('executionEnvironments.title')}</label>
            <ExecutionEnvironmentPicker id={`${fieldId}-environment`} environments={catalog.environments}
              value={environmentId} onChange={setEnvironmentId} disabled={saving} />
          </div>
          <div className="form-field project-convention-path-field">
            <label htmlFor={`${fieldId}-path`}>{t('settings.projectConventions.path')}</label>
            <input id={`${fieldId}-path`} className="form-control" value={path} placeholder="/path/to/project"
              required spellCheck={false} autoComplete="off" disabled={saving} onChange={event => setPath(event.target.value)} />
          </div>
          <button type="submit" className="settings-btn settings-btn-primary" disabled={saving || !path.trim()}>
            {t('settings.projectConventions.addDirectory')}
          </button>
        </form>
      )}
      {saveError && <pre className="settings-message error" role="alert">{saveError}</pre>}
      {directoryGroups.size ? (
        <div className="project-convention-directories">
          {Array.from(directoryGroups, ([id, directories]) => (
            <section key={id}>
              <h3 className="project-convention-environment">
                <ExecutionEnvironmentLabel id={id} environment={catalog.environments.find(environment => environment.id === id)} />
              </h3>
              <ul className="project-convention-directory-list">
                {directories.map(directory => (
                  <li key={projectConventionDirectoryKey(directory)}>
                    <Folder size={14} aria-hidden="true" />
                    <code>{directory.path}</code>
                    {canWrite && <button type="button" className="timer-button timer-button-icon timer-button-danger" disabled={saving}
                      aria-label={`${t('settings.projectConventions.remove')} ${directory.path}`}
                      title={t('settings.projectConventions.remove')}
                      onClick={() => void update(directory, 'DELETE')}>
                      <CircleMinus className="timer-icon" aria-hidden="true" />
                    </button>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : <p className="project-convention-empty">{t('settings.projectConventions.empty')}</p>}
    </section>
  );
}
