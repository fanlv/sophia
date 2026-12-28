import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  groupProjectConventionDirectories, listProjectConventionDirectories, projectConventionDirectoryKey,
  type ProjectConventionDirectories,
} from '../api/projectConventions';
import { useAuthPrincipal } from '../auth';
import { useSystemReaderAppearance } from '../hooks/useReaderPreferences';
import { readFile, writeFile } from '../utils/file';
import { ConfirmDialog } from './ConfirmDialog';
import { FileTypeIcon } from './FileTypeIcon';
import { PanelDialog } from './PanelDialog';
import './FormControls.css';
import './AgentInstructionsEditor.css';

interface AgentInstructionsEditorProps {
  file?: InstructionsFile;
  onClose: () => void;
}

type InstructionsFile = 'AGENTS.local.md' | 'AGENTS.md';
type DiscardIntent = { kind: 'file'; file: InstructionsFile }
  | { kind: 'directory'; key: string } | { kind: 'close' };

const INSTRUCTIONS_FILES: InstructionsFile[] = ['AGENTS.local.md', 'AGENTS.md'];
const FileMarkdown = lazy(() => import('./FileMarkdown').then(({ FileMarkdown }) => ({ default: FileMarkdown })));

export function AgentInstructionsEditor({ file, onClose }: AgentInstructionsEditorProps) {
  const { t } = useTranslation();
  const canWrite = useAuthPrincipal()?.permissions.includes('file.write') ?? false;
  const appearance = useSystemReaderAppearance();
  const [catalog, setCatalog] = useState<ProjectConventionDirectories>();
  const [directoryLoadError, setDirectoryLoadError] = useState('');
  const [directoryKey, setDirectoryKey] = useState('');
  const [selectedFile, setSelectedFile] = useState<InstructionsFile>();
  const target = file ?? selectedFile ?? 'AGENTS.md';
  const directoryGroups = catalog ? groupProjectConventionDirectories(catalog).map(group => ({
    ...group,
    label: group.environmentId === 'local' ? t('executionEnvironments.local') : group.environment?.name || group.environmentId,
  })) : [];
  const selectedDirectory = catalog?.directories.find(item => projectConventionDirectoryKey(item) === directoryKey) ?? catalog?.directories[0];
  const selectedKey = selectedDirectory ? projectConventionDirectoryKey(selectedDirectory) : '';
  const directory = selectedDirectory?.path.replace(/\/+$/, '') ?? '';
  const filePath = selectedDirectory ? `${directory}/${target}` : '';
  const environmentId = selectedDirectory?.environmentId;
  const selectedEnvironmentName = directoryGroups.find(group => group.environmentId === environmentId)?.label;
  const [content, setContent] = useState('');
  const [showSource, setShowSource] = useState(false);
  const [version, setVersion] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [discardIntent, setDiscardIntent] = useState<DiscardIntent | null>(null);
  // lastSavedAt records the wall-clock time of the most recent successful
  // write. It persists across typing so that a user who keeps editing after
  // a Save still sees confirmation that their earlier click went through —
  // otherwise a slow network + a single keystroke would silently swallow
  // the "Saved" state and leave them unsure whether to click Save again.
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const contentRef = useRef('');
  const lineCount = useMemo(() => content ? content.split('\n').length : 0, [content]);

  useEffect(() => {
    const controller = new AbortController();
    void listProjectConventionDirectories(controller.signal).then(result => {
      if (!controller.signal.aborted) setCatalog(result);
    }).catch(error => {
      if (!controller.signal.aborted) setDirectoryLoadError(error instanceof Error ? error.message : String(error));
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!filePath) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      setLoading(true);
      setShowSource(false);
      setLoadError('');
      setDirty(false);
      setSaveError('');
      setLastSavedAt(null);
      try {
        const data = await readFile(filePath, undefined, { missingAsEmpty: true, signal, environmentId });
        if (signal.aborted) return;
        if (data.binary || data.truncated) throw new Error(data.content);
        contentRef.current = data.content;
        setContent(data.content);
        setVersion(data.version);
      } catch (reason) {
        if (!signal.aborted) {
          setLoadError(reason instanceof Error ? reason.message : String(reason));
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [filePath, environmentId]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    contentRef.current = next;
    setContent(next);
    setDirty(true);
    // Clear a prior error so the user can retry, but DON'T touch
    // lastSavedAt — keeping it lets the status line keep showing
    // "Saved at HH:MM:SS · unsaved changes" instead of going blank.
    setSaveError('');
  }, []);

  const handleSave = useCallback(async () => {
    // Snapshot the content we're about to persist. If the user types during
    // the async write, `content` state will diverge from `saved` and we must
    // NOT clear the dirty flag — otherwise the "Save" button disables and
    // the latest keystrokes look persisted when they aren't.
    const saved = content;
    setSaving(true);
    setSaveError('');
    try {
      await writeFile(filePath, saved, undefined, { environmentId, version });
      if (environmentId && environmentId !== 'local') {
        const updated = await readFile(filePath, undefined, { environmentId });
        setVersion(updated.content === saved ? updated.version : undefined);
      }
      // Record the successful save independently of the post-save draft
      // state. If the user typed during the await, the status line still
      // shows "Saved at HH:MM:SS · unsaved changes" so they can tell the
      // earlier click went through and know they have new edits to save.
      setLastSavedAt(Date.now());
      if (contentRef.current === saved) {
        setDirty(false);
      }
    } catch (reason) {
      setSaveError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }, [filePath, content, environmentId, version]);

  const changeTarget = (next: InstructionsFile) => {
    setLoading(true);
    setSelectedFile(next);
  };

  const handleTargetChange = (next: InstructionsFile) => {
    if (next === target) return;
    if (dirty) setDiscardIntent({ kind: 'file', file: next });
    else changeTarget(next);
  };

  const changeDirectory = (key: string) => {
    setLoading(true);
    setDirectoryKey(key);
    setSelectedFile(undefined);
  };

  const handleDirectoryChange = (key: string) => {
    if (key === selectedKey) return;
    if (dirty) setDiscardIntent({ kind: 'directory', key });
    else changeDirectory(key);
  };

  const requestClose = () => {
    if (dirty) setDiscardIntent({ kind: 'close' });
    else onClose();
  };

  return (
    <>
      <PanelDialog title={t('chat.headerActions.instructions')} onClose={requestClose} insetOnMobile className="instructions-editor-dialog">
        {selectedDirectory && (
          <div className="instructions-editor-header">
            <label className="form-field instructions-editor-directory">
              <span>{t('chat.projectInstructions.directory')}</span>
              <select className="form-control" value={selectedKey} disabled={saving}
                title={`${selectedEnvironmentName} · ${selectedDirectory.path}`} onChange={event => handleDirectoryChange(event.target.value)}>
                {directoryGroups.map(group => (
                  <optgroup key={group.environmentId} label={group.label}>
                    {group.directories.map(item => {
                      const key = projectConventionDirectoryKey(item);
                      return <option key={key} value={key}>{item.path}</option>;
                    })}
                  </optgroup>
                ))}
              </select>
            </label>
            {!file && (
              <div className="instructions-editor-tabs">
                {INSTRUCTIONS_FILES.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    className="instructions-editor-tab"
                    aria-pressed={target === opt}
                    onClick={() => handleTargetChange(opt)}
                    disabled={saving || loading}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {directoryLoadError && <div className="instructions-editor-error" role="alert">
          {t('common.loadFailed')}{'\n'}{directoryLoadError}
        </div>}
        {!selectedDirectory && !directoryLoadError && (
          <div className="instructions-editor-loading" role="status">
            {t(catalog ? 'settings.projectConventions.empty' : 'common.loading')}
          </div>
        )}
        {selectedDirectory && (
          <>
            <div className="instructions-editor-document" aria-busy={loading}>
              <div className="instructions-editor-file" title={filePath}>
                <FileTypeIcon name={target} boxed />
                <div className="instructions-editor-file-label">
                  <span className="instructions-editor-filename">{target}</span>
                  <span className="instructions-editor-filepath">{selectedEnvironmentName} · {directory || '/'}</span>
                </div>
                {!loading && !loadError && (
                  <div className="instructions-editor-tabs instructions-editor-view-modes" role="group" aria-label={t('filePreview.viewMode')}>
                    <button type="button" className="instructions-editor-tab" aria-pressed={!showSource} onClick={() => setShowSource(false)}>
                      {t('filePreview.preview')}
                    </button>
                    <button type="button" className="instructions-editor-tab" aria-pressed={showSource} onClick={() => setShowSource(true)}>
                      {t('chat.projectInstructions.source')}
                    </button>
                  </div>
                )}
              </div>
              {loading ? (
                <div className="instructions-editor-loading" role="status">{t('common.loading')}</div>
              ) : loadError ? (
                <div className="instructions-editor-load-error" role="alert">
                  {t('common.loadFailed')}{'\n'}{loadError}
                </div>
              ) : showSource ? (
                <textarea
                  className="instructions-editor-textarea"
                  aria-label={target}
                  value={content}
                  placeholder={t('chat.projectInstructions.emptyFile')}
                  readOnly={!canWrite}
                  onChange={handleChange}
                  spellCheck={false}
                />
              ) : (
                <article className="instructions-editor-preview markdown-reader-theme reader-markdown"
                  data-appearance={appearance} aria-label={target} tabIndex={0}>
                  {content.trim() ? (
                    <Suspense fallback={<div className="instructions-editor-loading" role="status">{t('common.loading')}</div>}>
                      <FileMarkdown path={filePath} appearance={appearance} environmentId={environmentId}>{content}</FileMarkdown>
                    </Suspense>
                  ) : <p className="instructions-editor-loading">{t('chat.projectInstructions.emptyFile')}</p>}
                </article>
              )}
            </div>
            {saveError && (
              <div className="instructions-editor-error" role="alert">
                {t('common.saveFailed')}{'\n'}{saveError}
              </div>
            )}
            {(!loading && !loadError || canWrite) && (
              <footer className="instructions-editor-footer">
                <div className="instructions-editor-meta">
                  {!loading && !loadError && <span>{t('filePreview.lines', { count: lineCount })}</span>}
                  <span className="instructions-editor-status" data-dirty={dirty && !saving || undefined} role="status">
                    {saving ? t('common.saving') : (
                      <>
                        {lastSavedAt !== null && `${t('filePreview.saved')} ${new Date(lastSavedAt).toLocaleTimeString()}`}
                        {dirty && `${lastSavedAt !== null ? ' · ' : ''}${t('filePreview.unsaved')}`}
                      </>
                    )}
                  </span>
                </div>
                {canWrite && (
                  <button
                    type="button"
                    className="instructions-editor-save-btn"
                    onClick={handleSave}
                    disabled={loading || !!loadError || saving || !dirty}
                  >
                    {t(saving ? 'common.saving' : 'common.save')}
                  </button>
                )}
              </footer>
            )}
          </>
        )}
      </PanelDialog>
      {discardIntent && (
        <ConfirmDialog
          title={t('filePreview.discardChanges')}
          message={t('filePreview.discardChangesDetail')}
          confirmLabel={t('settings.agent.discard')}
          destructive
          onClose={() => setDiscardIntent(null)}
          onConfirm={() => {
            if (discardIntent.kind === 'close') {
              // Dismiss the native dialog before the panel restores focus to its trigger.
              flushSync(() => setDiscardIntent(null));
              onClose();
            } else {
              setDiscardIntent(null);
              if (discardIntent.kind === 'directory') changeDirectory(discardIntent.key);
              else changeTarget(discardIntent.file);
            }
          }}
        />
      )}
    </>
  );
}
