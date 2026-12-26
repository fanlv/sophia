import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { readFile, writeFile } from '../utils/file';
import { ConfirmDialog } from './ConfirmDialog';
import { FileTypeIcon } from './FileTypeIcon';
import { ProjectConventionsSettings } from './settings/ProjectConventionsSettings';
import { PanelDialog } from './PanelDialog';
import './AgentInstructionsEditor.css';

interface AgentInstructionsEditorProps {
  workdir: string;
  jobId?: string;
  environmentId?: string;
  file?: InstructionsFile;
  onClose: () => void;
}

type InstructionsFile = 'AGENTS.local.md' | 'AGENTS.md';

const INSTRUCTIONS_FILES: InstructionsFile[] = ['AGENTS.local.md', 'AGENTS.md'];

export function AgentInstructionsEditor({ workdir, jobId, environmentId, file, onClose }: AgentInstructionsEditorProps) {
  const { t } = useTranslation();
  const [showShared, setShowShared] = useState(false);
  const [selectedFile, setSelectedFile] = useState<InstructionsFile>();
  const [defaultFile, setDefaultFile] = useState<InstructionsFile>('AGENTS.md');
  const requestedFile = file ?? selectedFile;
  const target = requestedFile ?? defaultFile;
  const directory = workdir.replace(/\/$/, '');
  const filePath = `${directory}/${target}`;
  const [content, setContent] = useState('');
  const [version, setVersion] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [discardIntent, setDiscardIntent] = useState<InstructionsFile | 'close' | null>(null);
  // lastSavedAt records the wall-clock time of the most recent successful
  // write. It persists across typing so that a user who keeps editing after
  // a Save still sees confirmation that their earlier click went through —
  // otherwise a slow network + a single keystroke would silently swallow
  // the "Saved" state and leave them unsure whether to click Save again.
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const contentRef = useRef('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const read = (name: InstructionsFile) => readFile(`${directory}/${name}`, jobId, { missingAsEmpty: true, signal, environmentId });
    const load = async () => {
      let name = requestedFile ?? 'AGENTS.local.md';
      setLoading(true);
      setLoadError('');
      setDirty(false);
      setSaveError('');
      setLastSavedAt(null);
      try {
        let data = await read(name);
        if (signal.aborted) return;
        if (!requestedFile && !data.content.trim()) {
          name = 'AGENTS.md';
          data = await read(name);
        }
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
        if (!signal.aborted) {
          setDefaultFile(name);
          setLoading(false);
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [directory, environmentId, jobId, requestedFile]);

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
      await writeFile(filePath, saved, jobId, { environmentId, version });
      if (environmentId && environmentId !== 'local') {
        const updated = await readFile(filePath, jobId, { environmentId });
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
  }, [filePath, content, environmentId, jobId, version]);

  const changeTarget = (next: InstructionsFile) => {
    setLoading(true);
    setSelectedFile(next);
  };

  const handleTargetChange = (next: InstructionsFile) => {
    if (next === target) return;
    if (dirty) setDiscardIntent(next);
    else changeTarget(next);
  };

  const requestClose = () => {
    if (showShared) { setShowShared(false); return; }
    if (dirty) setDiscardIntent('close');
    else onClose();
  };

  return (
    <>
      <PanelDialog title={t('chat.headerActions.instructions')} onClose={requestClose} insetOnMobile>
        <div className="instructions-editor-header">
          {file ? (
            <div className="instructions-editor-file">
              <FileTypeIcon name={target} boxed />
              <span>{filePath}</span>
            </div>
          ) : (
            <div className="instructions-editor-target-tabs">
              <button type="button" className="instructions-editor-target-tab" aria-pressed={showShared}
                disabled={saving || loading} onClick={() => {
                  setShowShared(true);
                }}>{t('projectConventions.title')}</button>
              {INSTRUCTIONS_FILES.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className="instructions-editor-target-tab"
                  aria-pressed={!showShared && target === opt}
                  onClick={() => { setShowShared(false); handleTargetChange(opt); }}
                  disabled={saving || loading}
                >
                  {opt}
                </button>
              ))}
            </div>
          )}
        </div>
        {showShared ? <ProjectConventionsSettings workdir={workdir} jobId={jobId} environmentId={environmentId} /> : loading ? (
          <div className="instructions-editor-loading" role="status">{t('common.loading')}</div>
        ) : loadError ? (
          <div className="instructions-editor-load-error" role="alert">
            {t('common.loadFailed')}{'\n'}{loadError}
          </div>
        ) : (
          <textarea
            className="instructions-editor-textarea"
            aria-label={target}
            value={content}
            onChange={handleChange}
            spellCheck={false}
          />
        )}
        {!showShared && saveError && (
          <div className="instructions-editor-error" role="alert">
            {t('common.saveFailed')}{'\n'}{saveError}
          </div>
        )}
        {!showShared && <footer className="instructions-editor-footer">
          <div className="instructions-editor-status" role="status">
            {saving ? t('common.saving') : (
              <>
                {lastSavedAt !== null && `${t('filePreview.saved')} ${new Date(lastSavedAt).toLocaleTimeString()}`}
                {dirty && `${lastSavedAt !== null ? ' · ' : ''}${t('filePreview.unsaved')}`}
              </>
            )}
          </div>
          <button
            type="button"
            className="instructions-editor-save-btn"
            onClick={handleSave}
            disabled={loading || !!loadError || saving || !dirty}
          >
            {t(saving ? 'common.saving' : 'common.save')}
          </button>
        </footer>}
      </PanelDialog>
      {discardIntent && (
        <ConfirmDialog
          title={t('filePreview.discardChanges')}
          message={t('filePreview.discardChangesDetail')}
          confirmLabel={t('settings.agent.discard')}
          destructive
          onClose={() => setDiscardIntent(null)}
          onConfirm={() => {
            if (discardIntent === 'close') {
              // Dismiss the native dialog before the panel restores focus to its trigger.
              flushSync(() => setDiscardIntent(null));
              onClose();
            } else {
              setDiscardIntent(null);
              changeTarget(discardIntent);
            }
          }}
        />
      )}
    </>
  );
}
