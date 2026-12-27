import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Check, FileWarning, Link, LoaderCircle, RefreshCw, Share2, Unlink, X } from 'lucide-react';
import { buildConfiguredFileLink, buildFileShareUrl } from '../api/fileShare';
import { loadPushMessage, loadPushMessages, markPushMessageRead, requestPushMessageShare } from '../api/pushMessages';
import { readerInboxPath } from '../utils/appRoute';
import { copyToClipboard } from '../utils/clipboard';
import { Article } from './article.jsx';
import { IconButton } from './controls.jsx';
import { useMatches, useStored } from './data.js';
import { ThemeContext } from './mermaid.jsx';
import { Outline, useReading } from './outline.jsx';
import { ReaderSources, SidebarFrame } from './sidebar.jsx';
import { defaultPrefs, Toolbar } from './toolbar.jsx';

const filters = ['all', 'unread', 'read'];
const emptyLabels = { all: 'empty', unread: 'emptyUnread', read: 'emptyRead' };
const messageVersion = ({ id, createdAt }) => `${id}:${createdAt}`;
const messageIdInURL = () => new URLSearchParams(window.location.search).get('messageId') || '';

function PushShareActions({ message }) {
  const { t } = useTranslation();
  const [token, setToken] = useState();
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const request = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    requestPushMessageShare(message, 'GET', controller.signal).then(value => {
      if (!controller.signal.aborted) setToken(value);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(String(cause));
    });
    return () => controller.abort();
  }, [message, attempt]);

  async function share() {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || pending) return;
    setPending(true);
    setError('');
    setCopied(false);
    try {
      const shareLink = async () => {
        const value = token || await requestPushMessageShare(message, 'POST', signal);
        signal.throwIfAborted();
        setToken(value);
        return buildConfiguredFileLink(buildFileShareUrl(value, new URL('/', window.location.origin)), signal);
      };
      await copyToClipboard(shareLink());
      if (!signal.aborted) setCopied(true);
    } catch (cause) {
      if (!signal.aborted) setError(String(cause));
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  async function revokeShare() {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || pending) return;
    setPending(true);
    setError('');
    try {
      await requestPushMessageShare(message, 'DELETE', signal);
      if (!signal.aborted) {
        setToken('');
        setCopied(false);
      }
    } catch (cause) {
      if (!signal.aborted) setError(String(cause));
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  return <>
    <button type="button" disabled={token === undefined || pending} onClick={share}>
      {copied ? <Check/> : token ? <Link/> : <Share2/>}
      {t(copied ? 'filePreview.copied' : token ? 'filePreview.copyShareLink' : 'filePreview.share')}
    </button>
    {token && <button type="button" disabled={pending} onClick={revokeShare}><Unlink/>{t('filePreview.stopSharing')}</button>}
    {error && <pre className="reader-push-error" role="alert">{error}</pre>}
    {error && token === undefined && <button type="button" onClick={() => { setError(''); setAttempt(value => value + 1); }}>
      <RefreshCw/>{t('common.retry')}
    </button>}
  </>;
}

export default function PushInbox({ canReadFiles, canShare }) {
  const { t, i18n } = useTranslation();
  const mobile = useMatches('(max-width: 820px)');
  const compact = useMatches('(max-width: 1120px)');
  const [prefs, setPrefs] = useStored('prefs', defaultPrefs);
  const [filter, setFilter] = useStored('filter', 'unread');
  const [page, setPage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [listRevision, setListRevision] = useState(0);
  const listRequest = useRef(null);
  const [selectedId, setSelectedId] = useState(messageIdInURL);
  const [detail, setDetail] = useState(null);
  const [detailRevision, setDetailRevision] = useState(0);
  const [receipts, setReceipts] = useState({});
  const [marking, setMarking] = useState(false);
  const [markError, setMarkError] = useState(null);
  const [source, setSource] = useState(false);
  const [focus, setFocus] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [draw, setDraw] = useState(() => messageIdInURL() ? '' : 'sidebar');
  const [toast, setToast] = useState('');
  const toastTimer = useRef(null);
  const view = useRef(null);
  const list = useRef(null);
  const sidebar = !focus && (mobile ? draw === 'sidebar' : !collapsed);
  const floating = compact || focus;
  const message = selectedId === detail?.id ? detail.message : undefined;
  const detailError = selectedId === detail?.id ? detail.error : '';
  const read = item => Boolean(item.readAt || receipts[messageVersion(item)]);
  const summary = message || page?.messages.find(item => item.id === selectedId);
  const data = useMemo(() => message && ({
    text: message.content, size: new TextEncoder().encode(message.content).length, modified: message.createdAt,
  }), [message]);
  const notify = useCallback(text => {
    clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = setTimeout(() => setToast(''), 2400);
  }, []);
  const reading = useReading(view, message ? 'push:' + messageVersion(message) + (source ? ':source' : '') : '', '', notify);
  const jump = reading.jump;
  const navigate = useCallback((_, anchor) => jump.current(anchor), [jump]);

  const fetchList = useCallback(async cursor => {
    listRequest.current?.abort();
    const request = new AbortController();
    listRequest.current = request;
    setLoading(true);
    setListError('');
    try {
      const next = await loadPushMessages(cursor, filter, request.signal);
      if (request.signal.aborted) return;
      setPage(previous => ({
        ...next, messages: cursor ? [...(previous?.messages ?? []), ...next.messages] : next.messages,
      }));
    } catch (cause) {
      if (!request.signal.aborted) setListError(String(cause));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void fetchList();
    return () => listRequest.current?.abort();
  }, [fetchList, listRevision]);

  useEffect(() => {
    if (!selectedId) return;
    const request = new AbortController();
    loadPushMessage(selectedId, request.signal).then(value => {
      if (request.signal.aborted) return;
      setDetail({ id: selectedId, message: value });
      if (value.readAt) {
        const key = messageVersion(value);
        setReceipts(previous => previous[key] ? previous : { ...previous, [key]: value.readAt });
      }
    }).catch(cause => {
      if (!request.signal.aborted) setDetail({ id: selectedId, error: String(cause) });
    });
    return () => request.abort();
  }, [selectedId, detailRevision]);

  useEffect(() => {
    document.title = (summary?.title || t('pushMessages.title')) + ' · Reader';
  }, [summary?.title, t]);

  useEffect(() => {
    const historyChanged = () => {
      const id = messageIdInURL();
      setSelectedId(id);
      setSource(false);
      setDraw(id ? '' : 'sidebar');
    };
    window.addEventListener('popstate', historyChanged);
    return () => {
      window.removeEventListener('popstate', historyChanged);
      clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    if (selectedId) view.current?.focus({ preventScroll: true });
  }, [selectedId]);

  function selectFilter(next) {
    if (filter === next) return;
    listRequest.current?.abort();
    setPage(null);
    setListError('');
    setLoading(true);
    setFilter(next);
    list.current?.scrollTo({ top: 0 });
  }

  function openMessage(id) {
    if (selectedId !== id) {
      const url = new URL(readerInboxPath, window.location.origin);
      url.searchParams.set('messageId', id);
      window.history.pushState(null, '', url);
      setSelectedId(id);
      setSource(false);
    }
    setDraw('');
  }

  function reloadMessage() {
    setDetail(null);
    setDetailRevision(value => value + 1);
  }

  async function markRead() {
    if (!message || read(message) || marking) return;
    setMarking(true);
    setMarkError(null);
    try {
      const readAt = await markPushMessageRead(message);
      setReceipts(previous => ({ ...previous, [messageVersion(message)]: readAt }));
      setListRevision(value => value + 1);
    } catch (cause) {
      setMarkError({ id: message.id, error: String(cause) });
    } finally {
      setMarking(false);
    }
  }

  function perform(action) {
    switch (action) {
      case 'sidebar': setFocus(false); setCollapsed(false); if (mobile) setDraw('sidebar'); break;
      case 'outline': setDraw('outline'); break;
      case 'focus': setFocus(value => !value); setDraw(''); break;
      case 'source': setSource(value => !value); setDraw(''); break;
      case 'print': setTimeout(() => window.print(), 50); break;
      case 'reload': void fetchList(); if (selectedId) reloadMessage(); break;
    }
  }

  useEffect(() => {
    function escape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (draw && (mobile || draw === 'outline')) setDraw('');
      else if (source) setSource(false);
      else if (focus) setFocus(false);
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [draw, focus, mobile, source]);

  const visible = (page?.messages ?? []).filter(item => filter === 'all' || (filter === 'read') === read(item));
  const formatDate = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'short', timeStyle: 'short' });
  const headingCount = source ? 0 : reading.sections.length;
  const showOutline = headingCount > 0 && (!floating || draw === 'outline');
  const title = summary?.title ?? t('pushMessages.title');
  const filename = !summary || /\.(?:md|markdown)$/i.test(title) ? title : title + '.md';
  return <div className={`app reader-push ${sidebar && !mobile ? 'with-side' : ''} ${focus ? 'focused' : ''}`}
    data-theme={prefs.theme} data-font={prefs.font}
    style={{ '--text-size': prefs.size + 'px', '--leading': prefs.line, '--measure': prefs.width + 'px' }}>
    <a href="#reading" className="skip">跳到正文</a>
    {(mobile && sidebar || showOutline && floating) && <button className="scrim" aria-label="关闭面板" onClick={() => setDraw('')}/>}
    <SidebarFrame label={t('pushMessages.inbox')} mobile={mobile} visible={sidebar}
      hide={() => mobile ? setDraw('') : setCollapsed(true)}>
      <div className="library-nav">
        {canReadFiles && <ReaderSources active="push"/>}
        <div className="reader-push-filter-row">
          <div className="reader-push-filters" role="group" aria-label={t('pushMessages.statusFilter')}>
            {filters.map(status => <button key={status} type="button" aria-pressed={status === filter}
              onClick={() => selectFilter(status)}>{t('pushMessages.' + status)}</button>)}
          </div>
          <IconButton label={t('pushMessages.refresh')} onClick={() => void fetchList()} disabled={loading}>
            <RefreshCw className={loading ? 'spin' : ''}/>
          </IconButton>
        </div>
      </div>
      <nav className="tree reader-push-list" aria-label={t('pushMessages.titleList')} ref={list}>
        {visible.map(item => {
          const isRead = read(item);
          return <button className="file-name reader-push-title" type="button" key={messageVersion(item)}
            aria-current={item.id === selectedId ? 'page' : undefined} data-unread={!isRead || undefined}
            title={item.title} onClick={() => openMessage(item.id)}>
            <span className="reader-push-label"><strong>{item.title}</strong><time dateTime={new Date(item.createdAt).toISOString()}>
              {formatDate.format(item.createdAt)}
            </time></span>
            <span className="reader-push-status">{t(isRead ? 'pushMessages.read' : 'pushMessages.unread')}</span>
          </button>;
        })}
        {loading && <p className="tree-note" role="status">{t('common.loading')}</p>}
        {listError && <pre className="reader-push-error" role="alert">{listError}</pre>}
        {!loading && !listError && !visible.length && !page?.nextCursor && <p className="tree-note tree-empty">{t('pushMessages.' + emptyLabels[filter])}</p>}
        {page?.nextCursor && <button type="button" className="more-files" disabled={loading}
          onClick={() => void fetchList(page.nextCursor)}>{t('pushMessages.loadMore')}</button>}
      </nav>
    </SidebarFrame>
    <div className="workspace">
      <Toolbar fileTools={false} title={filename} documentReady={!!message}
        source={source} focus={focus} prefs={prefs} adjust={patch => setPrefs(previous => ({ ...previous, ...patch }))}
        perform={perform} showSidebar={sidebar} hasToc={headingCount > 0} showOutline={floating}
        refreshLabel={t('pushMessages.refresh')} menuActions={canShare && message && <PushShareActions key={messageVersion(message)} message={message}/>}
        actions={message && (read(message)
          ? <span className="reader-push-receipt" role="status" aria-label={t('pushMessages.read')}><Check/><span>{t('pushMessages.read')}</span></span>
          : <IconButton className="reader-push-mark" label={t('pushMessages.markRead')} disabled={marking}
              onClick={() => void markRead()}><Check/><span>{t('pushMessages.markRead')}</span></IconButton>)}/>
      {source && <div className="raw-strip"><span>{t('pushMessages.markdownSource')}</span>
        <button type="button" onClick={() => setSource(false)}>{t('pushMessages.returnToReading')}<X/></button>
      </div>}
      {markError?.id === selectedId && <pre className="reader-push-error reader-push-mark-error" role="alert">{markError.error}</pre>}
      <div className={'body-layout' + (showOutline && !floating ? ' with-outline' : '')}>
        <main id="reading" tabIndex={0} aria-label="阅读区" ref={view}>
          <ThemeContext.Provider value={prefs.theme}>
            {data ? <Article key={messageVersion(message)} documentTitle={message.title} data={data} source={source} navigate={navigate} notify={notify}/>
              : detailError ? <div className="state"><FileWarning/><pre className="reader-push-error" role="alert">{detailError}</pre>
                  <button type="button" className="secondary" onClick={reloadMessage}>{t('common.retry')}</button></div>
              : selectedId ? <div className="state" role="status"><LoaderCircle className="spin"/>{t('common.loading')}</div>
              : <div className="state"><Bell/><p>{t('pushMessages.select')}</p></div>}
          </ThemeContext.Provider>
        </main>
        {showOutline && <Outline {...reading} floating={floating} close={() => setDraw('')}/>}
      </div>
    </div>
    {toast && <div className="toast" role="status">{toast}</div>}
  </div>;
}
