import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildSharedFileServeUrl } from '../api/fileShare';
import { newFileCommentId, requestFileCommentResult } from '../api/fileComments';
import { buildFilePreviewUrl, buildServeFileUrl } from '../utils/file';
import { Article } from './article.jsx';
import { ArticleCommentsOverlay, CommentSummaryDialog, CommentsPanel } from './comments.jsx';
import { createReaderScope, makeDirectFile, ReaderScope, useMatches, useStored } from './data.js';
import { ThemeContext } from './mermaid.jsx';
import { Outline, useReading } from './outline.jsx';
import { handleReadingScrollKey, ReaderToast, SourceStrip, useReaderToast } from './readingControls.jsx';
import { defaultPrefs, Toolbar } from './toolbar.jsx';
import { useDocumentComments } from './useDocumentComments.js';
import './app.css';

function previewCommentTransport(path, environmentId, jobId) {
  async function request(change, signal) {
    const result = await requestFileCommentResult(path, signal, change, environmentId, jobId);
    return { ...result, comments: result.comments.map(comment => ({ ...comment, createdAt: Date.parse(comment.createdAt) })) };
  }
  return {
    load: signal => request(undefined, signal),
    async add({ content, ...anchor }) {
      const id = newFileCommentId();
      const result = await request({ method: 'POST', id, anchor, content });
      return { ...result, comment: result.comments.find(comment => comment.id.replaceAll('-', '') === id) };
    },
    update: (id, content) => request({ method: 'PATCH', id, content }),
    remove: id => request({ method: 'DELETE', id }),
    async clear() {
      const result = await request({ method: 'DELETE', id: null, undo: true });
      const { undoToken } = result;
      return { ...result, restore: undoToken ? () => request({ method: 'PUT', undoToken }) : null };
    },
  };
}

function currentAnchor() {
  const hash = window.location.hash.slice(1);
  try { return decodeURIComponent(hash); } catch { return hash; }
}

export default function SingleFileReader(props) {
  const scope = useMemo(() => createReaderScope(props.userId || 'guest', props.environmentId || 'local'), [props.userId, props.environmentId]);
  return <ReaderScope.Provider value={scope}><SingleDocument {...props}/></ReaderScope.Provider>;
}

function SingleDocument({ name, path, data, userId, environmentId, jobId, shareToken, commentsEnabled, canWriteComments, canDeleteOthers,
  source, wrapSource, line, endLine, saving, editor, sourceActions, actions, menuActions, notices, onSourceChange, onOpenFile, onReload,
}) {
  const view = useRef(null);
  const jumpComment = useRef(null);
  const addDocument = useRef(null);
  const [prefs, setPrefs] = useStored('prefs', defaultPrefs);
  const [stars, setStars] = useStored('stars', []);
  const [anchor, setAnchor] = useState(currentAnchor);
  const [focus, setFocus] = useState(false);
  const [draw, setDraw] = useState('');
  const [commentsOpen, setCommentsOpen] = useState(false);
  const mobile = useMatches('(max-width: 820px)');
  const compact = useMatches('(max-width: 1120px)');
  const floating = compact || focus;
  const { toast, notify, copyText } = useReaderToast();
  const file = useMemo(() => makeDirectFile(path || '/' + name), [path, name]);
  const article = useMemo(() => ({ text: data.content, size: data.size, modified: data.modified }), [data]);
  const reading = useReading(view, editor ? '' : file.key + (source ? ':source' : ''), source ? '' : anchor, notify,
    { persist: !!path, sourceLine: source && !editor ? line : undefined, documentText: article.text });
  const sourceRange = useMemo(() => source && line ? { start: line, end: Math.max(line, endLine || line) } : undefined, [source, line, endLine]);
  const showComments = commentsEnabled && !editor && (floating ? draw === 'comments' : commentsOpen);
  const showOutline = reading.sections.length > 0 && !source && (floating ? draw === 'outline' : !showComments);
  const transport = useMemo(() => commentsEnabled ? previewCommentTransport(path, environmentId, jobId) : null,
    [commentsEnabled, path, environmentId, jobId]);
  const documentComments = useDocumentComments(transport, { label: path, text: article.text, notify });
  const { comments, activeId, summary } = documentComments;
  const canAdd = canWriteComments && documentComments.loaded && !documentComments.error;
  const canEdit = comment => canAdd && comment.authorId === userId;
  const clear = canAdd && documentComments.undoClearSupported && (canDeleteOthers || comments.every(canEdit)) ? documentComments.clear : undefined;
  const star = stars.includes(file.key);

  useEffect(() => { setDraw(''); }, [compact, mobile]);

  const jumpToHeading = useCallback(id => {
    if (!reading.jump.current(id)) return;
    const url = new URL(window.location.href);
    url.hash = id || '';
    window.history.replaceState(window.history.state, '', url);
  }, [reading.jump]);

  const resolveLink = useCallback((target, href) => {
    if (target.path === file.fullPath) {
      return { href: '#' + encodeURIComponent(target.anchor), open: () => jumpToHeading(target.anchor) };
    }
    if (!onOpenFile || href.startsWith('#')) return null;
    const url = new URL(buildFilePreviewUrl(target.path, jobId, undefined, environmentId));
    url.hash = target.anchor;
    return { href: url.href, open: () => onOpenFile(target.path, target.anchor) };
  }, [file, environmentId, jobId, jumpToHeading, onOpenFile]);

  const resolveImage = useCallback((src, target) => {
    if (!target) return '';
    return shareToken ? buildSharedFileServeUrl(shareToken, decodeURIComponent(src.split(/[?#]/, 1)[0]))
      : buildServeFileUrl(target.path, environmentId, jobId);
  }, [shareToken, environmentId, jobId]);

  const changeSource = useCallback(next => {
    if (saving) return;
    if (!next) setAnchor('');
    setDraw('');
    onSourceChange(next);
  }, [saving, onSourceChange]);

  function perform(action) {
    switch (action) {
      case 'source': changeSource(!source); break;
      case 'focus': setFocus(value => !value); setDraw(''); break;
      case 'outline': setDraw('outline'); break;
      case 'comments':
        if (floating) setDraw(value => value === 'comments' ? '' : 'comments');
        else setCommentsOpen(value => !value);
        break;
      case 'summarize-comments': void documentComments.summarize(); break;
      case 'clear-comments': if (clear) void clear(); break;
      case 'star':
        setStars(value => star ? value.filter(key => key !== file.key) : [file.key, ...value]);
        notify(star ? '已取消收藏' : '已加入我的收藏');
        break;
      case 'copy': void copyText(path, '文件路径'); break;
      case 'print': setTimeout(() => window.print(), 50); break;
      case 'reload': onReload(); break;
    }
  }

  useEffect(() => {
    function onKey(event) {
      if (event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape') {
        if (event.target.closest('input, textarea, [contenteditable]')) event.target.blur();
        else if (draw) setDraw('');
        else if (source && !editor && !saving) changeSource(false);
        else setFocus(false);
      } else if (!event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        handleReadingScrollKey(event, view.current);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draw, editor, changeSource, saving, source]);

  function goToComment(comment) {
    if (!comment.startLine) return;
    documentComments.activate(comment.id);
    if (floating) setDraw('');
    jumpComment.current?.(comment);
  }

  return <div className={'app reader-app single-file-reader' + (focus ? ' focused' : '')} data-theme={prefs.theme} data-font={prefs.font}
    style={{ '--text-size': prefs.size + 'px', '--leading': prefs.line, '--measure': prefs.width + 'px' }}>
    <a href="#reading" className="skip" onClick={event => { event.preventDefault(); view.current?.focus(); }}>跳到正文</a>
    {draw && <button type="button" className="scrim" aria-label="关闭面板" onClick={() => setDraw('')}/>}
    <div className="workspace">
      <Toolbar file={path ? file : undefined} fileTools={!!path} title={name} documentReady sidebarAvailable={false} showHistory={false}
        source={source} star={star} focus={focus} prefs={prefs} adjust={patch => setPrefs(value => ({ ...value, ...patch }))}
        perform={perform} copyDocPath={() => copyText(path, '文件路径')} hasToc={!source && reading.sections.length > 0} showOutline={floating}
        commentCount={comments.length} commentsOpen={showComments} commentsEnabled={commentsEnabled && !editor} canClearComments={!!clear}
        canChangeSource={!saving} actions={actions} menuActions={menuActions} refreshLabel="重新读取"/>
      {source && <SourceStrip onReturn={() => changeSource(false)} disabled={saving}>{sourceActions}</SourceStrip>}
      {notices}
      <div className={'body-layout outline-start' + (showComments && !floating ? ' with-comments' : showOutline && !floating ? ' with-outline' : '')}>
        <main id="reading" tabIndex={0} aria-label="阅读区" ref={view}>
          {editor || <ThemeContext.Provider value={prefs.theme}>
            <Article file={file} data={article} source={source} notify={notify} resolveImage={resolveImage} resolveLink={resolveLink}
              sourceRange={sourceRange} wrapSource={wrapSource}/>
          </ThemeContext.Provider>}
        </main>
        {commentsEnabled && !editor && <ArticleCommentsOverlay
          viewRef={view} filePath={path} data={article} source={source} mobile={mobile} comments={comments} activeCommentId={activeId}
          commentsPanelOpen={showComments} onAddComment={documentComments.add} onUpdateComment={documentComments.update}
          onDeleteComment={documentComments.remove} onActiveCommentChange={documentComments.activate} jumpRef={jumpComment}
          canAdd={canAdd} canEdit={canEdit} addDocumentRef={addDocument}/>}
        {showOutline && <Outline {...reading} select={jumpToHeading} floating={floating} close={() => setDraw('')}/>}
        {showComments && <CommentsPanel comments={comments} activeCommentId={activeId} floating={floating}
          close={() => floating ? setDraw('') : setCommentsOpen(false)} onJump={goToComment}
          onUpdate={documentComments.update} onDelete={documentComments.remove} onSummarize={documentComments.summarize} onClearAll={clear}
          canAdd={canAdd} canEdit={canEdit} onAddDocument={canAdd ? rect => addDocument.current?.(rect) : undefined}
          loading={!documentComments.loaded} error={documentComments.error} onRetry={documentComments.retry}/>}
      </div>
    </div>
    {summary && <CommentSummaryDialog summary={summary.text} count={summary.count} autoCopied={summary.autoCopied}
      close={documentComments.closeSummary} onCopy={text => copyText(text, '评论汇总')} onClearAll={clear}/>}
    <ReaderToast toast={toast} notify={notify}/>
  </div>;
}
