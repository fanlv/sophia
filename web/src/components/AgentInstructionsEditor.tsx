import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../auth';
import type { AgentSummary } from '../types';
import { readFile, writeFile } from '../utils/file';
import { ConfirmDialog } from './ConfirmDialog';
import { FileTypeIcon } from './FileTypeIcon';
import { ProjectConventionsSettings } from './settings/ProjectConventionsSettings';
import { PanelDialog } from './PanelDialog';
import './FormControls.css';
import './AgentInstructionsEditor.css';

interface AgentInstructionsEditorProps {
  workdir: string;
  agents?: readonly AgentSummary[];
  jobId?: string;
  environmentId?: string;
  file?: InstructionsFile;
  onClose: () => void;
}

type InstructionsFile = 'AGENTS.local.md' | 'AGENTS.md';
type DiscardIntent = { kind: 'file'; file: InstructionsFile } | { kind: 'agent'; agent?: AgentSummary } | { kind: 'close' };

const INSTRUCTIONS_FILES: InstructionsFile[] = ['AGENTS.local.md', 'AGENTS.md'];

export function AgentInstructionsEditor({
  workdir: currentWorkdir, agents = [], jobId: currentJobId, environmentId: currentEnvironmentId, file, onClose,
}: AgentInstructionsEditorProps) {
  const { t } = useTranslation();
  const canWrite = useAuthPrincipal()?.permissions.includes('file.write') ?? false;
  const [showShared, setShowShared] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState<AgentSummary>();
  const [selectedFile, setSelectedFile] = useState<InstructionsFile>();
  const [defaultFile, setDefaultFile] = useState<InstructionsFile>('AGENTS.md');
  const requestedFile = file ?? selectedFile ?? (selectedAgent ? 'AGENTS.md' : undefined);
  const target = requestedFile ?? defaultFile;
  const workdir = (selectedAgent?.workdir ?? currentWorkdir).trim();
  const environmentId = selectedAgent ? selectedAgent.environmentId || 'local' : currentEnvironmentId;
  const jobId = selectedAgent ? undefined : currentJobId;
  const directory = workdir.replace(/\/+$/, '');
  const filePath = `${directory}/${target}`;
  const agentOptions = agents.filter(agent => agent.workdir.trim() || agent.id === selectedAgent?.id);
  if (selectedAgent && !agentOptions.some(agent => agent.id === selectedAgent.id)) agentOptions.push(selectedAgent);
  const [content, setContent] = useState('');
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
  const showDirectoryPicker = !showShared && agentOptions.length > 0;
  const showTargetTabs = !file && !!workdir;

  useEffect(() => {
    if (!workdir) return;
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
  }, [directory, environmentId, jobId, requestedFile, selectedAgent, workdir]);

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
    if (dirty) setDiscardIntent({ kind: 'file', file: next });
    else changeTarget(next);
  };

  const changeAgent = (next?: AgentSummary) => {
    setLoading(true);
    setSelectedAgent(next);
    setSelectedFile(undefined);
  };

  const handleAgentChange = (id: string) => {
    const next = agentOptions.find(agent => agent.id === id);
    if (dirty) setDiscardIntent({ kind: 'agent', agent: next });
    else changeAgent(next);
  };

  const requestClose = () => {
    if (showShared) { setShowShared(false); return; }
    if (dirty) setDiscardIntent({ kind: 'close' });
    else onClose();
  };

  return (
    <>
      <PanelDialog title={t('chat.headerActions.instructions')} onClose={requestClose} insetOnMobile className="instructions-editor-dialog">
        {(showDirectoryPicker || showTargetTabs) && (
          <div className="instructions-editor-header">
            {showDirectoryPicker && (
              <label className="form-field instructions-editor-directory">
                <span>{t('chat.projectInstructions.directory')}</span>
                <select className="form-control" value={selectedAgent?.id ?? ''} disabled={saving}
                  onChange={event => handleAgentChange(event.target.value)}>
                  <option value="" disabled={!currentWorkdir.trim()}>
                    {t(currentWorkdir.trim() ? 'chat.projectInstructions.currentDirectory' : 'chat.projectInstructions.chooseAgent')}
                  </option>
                  {agentOptions.map(agent => (
                    <option key={agent.id} value={agent.id}>{agent.title.trim() || agent.id}</option>
                  ))}
                </select>
              </label>
            )}
            {showTargetTabs && (
              <div className="instructions-editor-target-tabs">
                <button type="button" className="instructions-editor-target-tab" aria-pressed={showShared}
                  disabled={saving || loading} onClick={() => setShowShared(true)}>{t('projectConventions.title')}</button>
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
        )}
        {showShared ? <ProjectConventionsSettings workdir={workdir} jobId={jobId} environmentId={environmentId} /> : workdir && (
          <>
            <div className="instructions-editor-document" aria-busy={loading}>
              <div className="instructions-editor-file" title={filePath}>
                <FileTypeIcon name={target} boxed />
                <div className="instructions-editor-file-label">
                  <span className="instructions-editor-filename">{target}</span>
                  <span className="instructions-editor-filepath">{directory || '/'}</span>
                </div>
              </div>
              {loading ? (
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
                  placeholder={t('chat.projectInstructions.emptyFile')}
                  readOnly={!canWrite}
                  onChange={handleChange}
                  spellCheck={false}
                />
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
              if (discardIntent.kind === 'agent') changeAgent(discardIntent.agent);
              else changeTarget(discardIntent.file);
            }
          }}
        />
      )}
    </>
  );
}
