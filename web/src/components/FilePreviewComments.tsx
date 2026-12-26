import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { newFileCommentId, requestFileComments, type FileComment } from '../api/fileComments';
import type { ReaderAppearance } from '../hooks/useReaderPreferences';
import { copyToClipboard } from '../utils/clipboard';
import { fileCommentBlock, fileCommentQuote, findCommentBlock, readCommentBlock, selectionCommentAnchor, type FileCommentAnchor } from '../utils/fileCommentAnchor';
import { FormDialog } from './FormDialog';
import { ReaderIcon } from './ReaderControls';
import './FilePreviewComments.css';

type CommentEditor =
  | { method: 'POST' | 'PATCH'; id: string; anchor: FileCommentAnchor; content: string }
  | { method: 'DELETE'; id: string | null };

function commentLocation(anchor: FileCommentAnchor, t: ReturnType<typeof useTranslation>['t']): string {
  if (!anchor.startLine) return t('fileComments.wholeFile');
  if (!anchor.endLine || anchor.endLine === anchor.startLine) return t('fileComments.line', { line: anchor.startLine });
  return t('fileComments.lineRange', { start: anchor.startLine, end: anchor.endLine });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function CommentAnchorButton({ stageRef, lines, onAdd }: {
  stageRef: RefObject<HTMLElement | null>;
  lines: readonly string[];
  onAdd: (anchor: FileCommentAnchor) => void;
}) {
  const { t } = useTranslation();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<{ anchor: FileCommentAnchor; left: number; top: number; selection: boolean } | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let hovered: Element | null = null;
    let frame = 0;

    const measure = () => {
      frame = 0;
      const selection = document.getSelection();
      const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
      const anchor = range && selectionCommentAnchor(stage, range, lines);
      const viewport = stage.getBoundingClientRect();
      if (anchor && range) {
        const rect = Array.from(range.getClientRects()).find(rect => rect.width > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom);
        if (rect) {
          setTarget({ anchor, selection: true,
            left: Math.max(viewport.left + 6, Math.min(rect.left, viewport.right - 120)),
            top: rect.top - viewport.top > 44 ? rect.top - 42 : Math.min(rect.bottom + 4, viewport.bottom - 44),
          });
          return;
        }
      }
      const rect = hovered?.isConnected ? hovered.getBoundingClientRect() : null;
      if (hovered && rect && rect.bottom > viewport.top && rect.top < viewport.bottom - 32) {
        const { startLine, endLine } = readCommentBlock(hovered);
        const quote = fileCommentQuote(lines.slice(startLine - 1, endLine).join('\n'));
        setTarget({ anchor: { startLine, endLine, quote }, selection: false,
          left: Math.max(viewport.left + 2, rect.left - 36), top: Math.max(viewport.top, rect.top),
        });
      } else {
        setTarget(null);
      }
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(measure); };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || !(event.target instanceof Element) || buttonRef.current?.contains(event.target)) return;
      const block = event.target.closest(fileCommentBlock);
      const next = block && stage.contains(block) ? block : null;
      if (hovered === next) return;
      if (!next && hovered && stage.contains(event.target)) {
        const rect = hovered.getBoundingClientRect();
        if (event.clientX >= rect.left - 38 && event.clientX <= rect.left && event.clientY >= rect.top && event.clientY <= rect.top + 32) return;
      }
      hovered = next;
      schedule();
    };

    document.addEventListener('selectionchange', schedule);
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    stage.addEventListener('scroll', schedule, { capture: true, passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(stage);
    schedule();
    return () => {
      document.removeEventListener('selectionchange', schedule);
      document.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('scroll', schedule, true);
      resize.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [stageRef, lines]);

  if (!target) return null;
  const label = t(target.selection ? 'fileComments.commentSelection' : 'fileComments.commentBlock', {
    location: commentLocation(target.anchor, t),
  });
  return (
    <button
      ref={buttonRef} type="button"
      className={`reader-button file-comment-anchor${target.selection ? ' is-selection' : ''}`}
      style={{ left: target.left, top: target.top }}
      aria-label={label} title={label}
      tabIndex={target.selection ? 0 : -1}
      onPointerDown={event => event.preventDefault()}
      onClick={() => {
        document.getSelection()?.removeAllRanges();
        onAdd(target.anchor);
        setTarget(null);
      }}
    >
      <ReaderIcon name="comment" />
      {target.selection && <span>{t('fileComments.comment')}</span>}
    </button>
  );
}

export function FilePreviewComments({ id, path, environmentId, jobId, userId, canWrite, canDeleteOthers, open, anchored, readingAppearance, stageRef, lines, active, onOpen, onClose, onCount, onJump, onClearActive }: {
  id: string;
  path: string;
  environmentId?: string;
  jobId?: string;
  userId: string;
  canWrite: boolean;
  canDeleteOthers: boolean;
  open: boolean;
  anchored: boolean;
  readingAppearance?: ReaderAppearance;
  stageRef: RefObject<HTMLElement | null>;
  lines: readonly string[];
  active?: string;
  onOpen: () => void;
  onClose: () => void;
  onCount: (count: number) => void;
  onJump: (comment: FileComment) => void;
  onClearActive: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [comments, setComments] = useState<FileComment[] | null>(null);
  const [retry, setRetry] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [editor, setEditor] = useState<CommentEditor | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const requestLifetime = useRef<AbortController | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const editorOpen = editor !== null;

  useEffect(() => {
    const request = new AbortController();
    requestLifetime.current = request;
    setLoadError('');
    void requestFileComments(path, request.signal, undefined, environmentId, jobId).then(result => {
      if (!request.signal.aborted) setComments(result);
    }).catch((error: unknown) => {
      if (!request.signal.aborted) setLoadError(errorText(error));
    });
    return () => request.abort();
  }, [path, retry, environmentId, jobId]);

  useEffect(() => {
    onCount(comments?.length ?? 0);
    return () => onCount(0);
  }, [comments, onCount]);

  useLayoutEffect(() => {
    if (open && !editorOpen) closeButton.current?.focus({ preventScroll: true });
  }, [open, editorOpen]);

  useLayoutEffect(() => {
    if (!readingAppearance || !comments?.length) return;
    const article = stageRef.current?.querySelector('.reader-markdown');
    if (!article) return;
    const marked = new Set<HTMLElement>();
    for (const comment of comments) {
      if (!comment.startLine) continue;
      const block = findCommentBlock(article, comment.startLine);
      if (!block) continue;
      marked.add(block);
      block.setAttribute('data-commented', '');
      if (active === comment.id) block.setAttribute('data-active-comment', '');
    }
    return () => marked.forEach(block => {
      block.removeAttribute('data-commented');
      block.removeAttribute('data-active-comment');
    });
  }, [active, comments, lines, readingAppearance, stageRef]);

  const ordered = useMemo(() => [...(comments ?? [])].sort((a, b) =>
    (a.startLine ?? 0) - (b.startLine ?? 0) || (a.endLine ?? 0) - (b.endLine ?? 0)
    || a.createdAt.localeCompare(b.createdAt)), [comments]);
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' }), [i18n.resolvedLanguage]);
  const canAdd = canWrite && comments !== null && !loadError;
  const canDeleteAll = canAdd && ordered.length > 0
    && (canDeleteOthers || ordered.every(comment => comment.authorId === userId));

  const begin = (next: CommentEditor) => {
    setActionError('');
    onOpen();
    setEditor(next);
  };
  const add = (anchor: FileCommentAnchor = {}) => begin({ method: 'POST', id: newFileCommentId(), anchor, content: '' });

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const request = requestLifetime.current;
    if (!editor || !canWrite || !request || saving || (editor.method !== 'DELETE' && !editor.content.trim())) return;
    setSaving(true);
    setActionError('');
    try {
      const result = await requestFileComments(path, request.signal, editor, environmentId, jobId);
      if (!request.signal.aborted) {
        setComments(result);
        if (active && !result.some(comment => comment.id === active)) onClearActive();
        setEditor(null);
      }
    } catch (error: unknown) {
      if (!request.signal.aborted) setActionError(errorText(error));
    } finally {
      if (!request.signal.aborted) setSaving(false);
    }
  };

  const copySummary = async () => {
    setActionError('');
    const summary = ordered.map(comment => [
      `${commentLocation(comment, t)} · ${comment.authorName || t('fileComments.deletedAuthor')}`,
      ...(comment.quote ? comment.quote.split('\n').map(line => `> ${line}`) : []),
      comment.content,
    ].join('\n')).join('\n\n');
    try {
      await copyToClipboard(`${path}\n\n${summary}`, stageRef.current?.closest<HTMLElement>('.file-preview-page') ?? document.body);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (error: unknown) {
      setActionError(errorText(error));
    }
  };

  const deleting = editor?.method === 'DELETE';
  const deletingAll = deleting && editor.id === null;
  return (
    <>
      {open && (
        <aside id={id} className="file-comments-panel" aria-label={t('fileComments.title')}>
          <header className="file-comments-heading">
            <h2>{t('fileComments.title')}</h2>
            {!!ordered.length && (
              <button type="button" className="reader-button" aria-label={t('fileComments.copySummary')}
                title={t(copied ? 'common.copySuccess' : 'fileComments.copySummary')} onClick={() => void copySummary()}>
                <ReaderIcon name={copied ? 'check' : 'clipboard'} />
              </button>
            )}
            <button ref={closeButton} type="button" className="reader-button" aria-label={t('common.close')} onClick={onClose}>
              <ReaderIcon name="close" />
            </button>
          </header>
          {canAdd && (
            <div className="file-comments-toolbar">
              <button type="button" className="reader-button" onClick={() => add()}>
                <ReaderIcon name="comment" />{t('fileComments.add')}
              </button>
              {canDeleteAll && (
                <button type="button" className="reader-button file-comments-delete-all" onClick={() => begin({ method: 'DELETE', id: null })}>
                  {t('fileComments.deleteAll')}
                </button>
              )}
            </div>
          )}
          {loadError ? (
            <div className="file-comments-state" role="alert">
              <pre>{loadError}</pre>
              <button type="button" className="reader-button" onClick={() => setRetry(value => value + 1)}>{t('common.retry')}</button>
            </div>
          ) : !comments || !ordered.length ? (
            <p className="file-comments-state" role="status">{t(comments ? 'fileComments.empty' : 'common.loading')}</p>
          ) : (
            <ol className="file-comments-list">
              {ordered.map(comment => (
                <li key={comment.id} className={active === comment.id ? 'is-active' : undefined}>
                  <div className="file-comment-byline">
                    {comment.startLine ? (
                      <button type="button" className="reader-button" aria-current={active === comment.id ? 'location' : undefined}
                        onClick={() => onJump(comment)}>{commentLocation(comment, t)}</button>
                    ) : <span>{commentLocation(comment, t)}</span>}
                    <span>{comment.authorName || t('fileComments.deletedAuthor')}</span>
                    <time dateTime={comment.createdAt}>{timeFormat.format(new Date(comment.createdAt))}</time>
                  </div>
                  {comment.quote && <blockquote>{comment.quote}</blockquote>}
                  <p>{comment.content}</p>
                  {canWrite && comment.authorId === userId && (
                    <div className="file-comment-actions">
                      <button type="button" className="reader-button" onClick={() => begin({ method: 'PATCH', id: comment.id, anchor: comment, content: comment.content })}>{t('common.edit')}</button>
                      <button type="button" className="reader-button" onClick={() => begin({ method: 'DELETE', id: comment.id })}>{t('common.delete')}</button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {actionError && !editor && <pre className="file-comment-error" role="alert">{actionError}</pre>}
        </aside>
      )}
      {anchored && canAdd && !editor && <CommentAnchorButton stageRef={stageRef} lines={lines} onAdd={add} />}
      {editor && canWrite && (
        <FormDialog title={t(deletingAll ? 'fileComments.deleteAll' : deleting ? 'fileComments.delete' : editor.method === 'PATCH' ? 'fileComments.edit' : 'fileComments.add')}
          initialFocus={deleting ? undefined : textarea} compact={!deleting}
          confirmation={deleting ? 'danger' : undefined} busy={saving}
          onClose={() => { setEditor(null); setActionError(''); }}
          onSubmit={event => void save(event)}
          actions={<>
            <button type="button" className="timer-button" disabled={saving} onClick={() => { setEditor(null); setActionError(''); }}>{t('common.cancel')}</button>
            <button type="submit" className={`timer-button ${deleting ? 'timer-button-destructive' : 'timer-button-primary'}`}
              disabled={saving || (!deleting && !editor.content.trim())}>{t(deletingAll ? 'fileComments.deleteAll' : deleting ? 'common.delete' : 'common.save')}</button>
          </>}
        >
          {deleting ? <p className="form-dialog-message">{t(deletingAll ? 'fileComments.deleteAllPrompt' : 'fileComments.deletePrompt')}</p> : (
            <div className="file-comment-form">
              <span>{commentLocation(editor.anchor, t)}</span>
              {editor.anchor.quote && <blockquote>{editor.anchor.quote}</blockquote>}
              <textarea ref={textarea} value={editor.content} maxLength={4000} rows={4} disabled={saving}
                aria-label={t('fileComments.comment')} placeholder={t('fileComments.placeholder')}
                onChange={event => setEditor({ ...editor, content: event.target.value })}
                onKeyDown={event => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }} />
            </div>
          )}
          {actionError && <pre className="file-comment-error" role="alert">{actionError}</pre>}
        </FormDialog>
      )}
    </>
  );
}
