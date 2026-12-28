import { ArrowDown, ArrowUp, CircleMinus, Folder } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  groupProjectConventionDirectories, listProjectConventionDirectories, moveProjectConventionDirectory,
  projectConventionDirectoryKey, updateProjectConventionDirectory,
  type ProjectConventionDirectories, type ProjectConventionDirectory, type ProjectConventionOrderEntry,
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

  async function save(change: () => Promise<ProjectConventionDirectories>, clearPath = false) {
    if (saving) return;
    setSaving(true);
    setSaveError('');
    try {
      setCatalog(await change());
      if (clearPath) setPath('');
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  function update(directory: ProjectConventionDirectory, method: 'POST' | 'DELETE') {
    section.current?.focus({ preventScroll: true });
    void save(() => updateProjectConventionDirectory(directory, method), method === 'POST');
  }

  function addDirectory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (path.trim() && !saving) update({ environmentId, path: path.trim() }, 'POST');
  }

  if (loadError) return <>
    <pre className="settings-message error" role="alert">{loadError}</pre>
    <button type="button" className="settings-btn" onClick={() => { setLoadError(''); setRetry(value => value + 1); }}>
      {t('common.retry')}
    </button>
  </>;
  if (!catalog) return <p role="status">{t('common.loading')}</p>;

  const directoryGroups = groupProjectConventionDirectories(catalog);
  const environmentEntries = directoryGroups.map(group => ({ environmentId: group.environmentId }));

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
      {directoryGroups.length ? (
        <div className="project-convention-directories">
          {directoryGroups.map(({ environmentId: id, environment, directories }, index) => (
            <section key={id}>
              <div className="project-convention-environment">
                <h3><ExecutionEnvironmentLabel id={id} environment={environment} /></h3>
                {canWrite && environmentEntries.length > 1 && <div className="project-convention-actions">
                  <OrderButtons name={id === 'local' ? t('executionEnvironments.local') : environment?.name || id}
                    previous={environmentEntries[index - 1]} next={environmentEntries[index + 1]} saving={saving}
                    onMove={(anchor, after) => void save(() => moveProjectConventionDirectory(environmentEntries[index], anchor, after))} />
                </div>}
              </div>
              <ul className="project-convention-directory-list">
                {directories.map((directory, directoryIndex) => (
                  <li key={projectConventionDirectoryKey(directory)}>
                    <Folder size={14} aria-hidden="true" />
                    <code>{directory.path}</code>
                    {canWrite && <div className="project-convention-actions">
                      {directories.length > 1 && <OrderButtons name={directory.path}
                        previous={directories[directoryIndex - 1]} next={directories[directoryIndex + 1]} saving={saving}
                        onMove={(anchor, after) => void save(() => moveProjectConventionDirectory(directory, anchor, after))} />}
                      <button type="button" className="timer-button timer-button-icon timer-button-danger" disabled={saving}
                        aria-label={`${t('settings.projectConventions.remove')} ${directory.path}`}
                        title={t('settings.projectConventions.remove')}
                        onClick={() => update(directory, 'DELETE')}>
                        <CircleMinus className="timer-icon" aria-hidden="true" />
                      </button>
                    </div>}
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

function OrderButtons({ name, previous, next, saving, onMove }: {
  name: string;
  previous?: ProjectConventionOrderEntry;
  next?: ProjectConventionOrderEntry;
  saving: boolean;
  onMove: (anchor: ProjectConventionOrderEntry, after: boolean) => void;
}) {
  const { t } = useTranslation();
  return [
    { action: 'moveUp', icon: ArrowUp, anchor: previous, after: false },
    { action: 'moveDown', icon: ArrowDown, anchor: next, after: true },
  ].map(({ action, icon: Icon, anchor, after }) => (
    <button key={action} type="button" className="timer-button timer-button-icon timer-button-quiet"
      aria-label={t(`settings.projectConventions.${action}`, { name })} title={t(`settings.projectConventions.${action}`, { name })}
      disabled={!anchor} aria-disabled={saving || undefined}
      onClick={() => { if (anchor && !saving) onMove(anchor, after); }}>
      <Icon className="timer-icon" aria-hidden="true" />
    </button>
  ));
}
