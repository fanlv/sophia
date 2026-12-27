import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import '../i18n';
import { useAuthPrincipal } from '../auth';
import { listExecutionEnvironments } from '../api/executionEnvironments';
import { AuthGate } from '../components/AuthGate';
import { installAuthFetch } from '../utils/authFetch';
import { readerInboxPath, readerPath } from '../utils/appRoute';
import { createReaderScope, ReaderScope } from './data.js';
import { Reader } from './Reader.jsx';
import './integration.css';

const PushInbox = lazy(() => import('./PushInbox.jsx'));

function ReaderPage({ userId, canReadPush, canShare }) {
  const [environments, setEnvironments] = useState([]);
  const [environmentId, setEnvironmentId] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const scope = useMemo(() => createReaderScope(userId, environmentId), [userId, environmentId]);
  const selection = useMemo(() => createReaderScope(userId, 'selection'), [userId]);

  useEffect(() => {
    const controller = new AbortController();
    listExecutionEnvironments(controller.signal).then(items => {
      if (controller.signal.aborted) return;
      const available = items.filter(item => item.id === 'local' || item.roots?.length);
      const requested = new URLSearchParams(window.location.search).get('environmentId');
      setEnvironments(available);
      setEnvironmentId(requested || selection.load('environment', 'local'));
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [attempt, selection]);

  function selectEnvironment(id) {
    const url = new URL(window.location.href);
    if (id === 'local') url.searchParams.delete('environmentId');
    else url.searchParams.set('environmentId', id);
    url.searchParams.delete('path');
    window.history.replaceState(window.history.state, '', url);
    selection.save('environment', id);
    setEnvironmentId(id);
  }

  if (!environmentId) return <div className="app"><div className="state" role="status">
    {error ? <><p>{error}</p><button className="secondary" onClick={() => { setError(''); setAttempt(value => value + 1); }}>重新读取</button></> : '正在读取…'}
  </div></div>;

  return <ReaderScope.Provider value={scope}>
    <Reader key={environmentId} environments={environments} environmentId={environmentId} onEnvironmentChange={selectEnvironment}
      canReadPush={canReadPush} canShare={canShare}/>
  </ReaderScope.Provider>;
}

function PushPage({ userId, canReadFiles, canShare }) {
  const scope = useMemo(() => createReaderScope(userId, 'push'), [userId]);
  return <ReaderScope.Provider value={scope}>
    <Suspense fallback={<div className="app"><div className="state" role="status">正在读取…</div></div>}>
      <PushInbox canReadFiles={canReadFiles} canShare={canShare}/>
    </Suspense>
  </ReaderScope.Provider>;
}

function AuthenticatedReader() {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const canReadFiles = principal?.permissions.includes('file.read');
  const canReadPush = principal?.permissions.includes('job.read');
  const canShare = principal?.permissions.includes('file.share');
  const wantsPush = new URLSearchParams(window.location.search).get('view') === 'pushMessages';
  const openInbox = canReadPush && !canReadFiles && !wantsPush;
  useEffect(() => {
    if (openInbox) window.location.replace(readerInboxPath);
  }, [openInbox]);

  if (!principal || openInbox) return null;
  const userId = principal.user.id;
  if (canReadPush && wantsPush) {
    return <PushPage key={userId} userId={userId} canReadFiles={canReadFiles} canShare={canShare}/>;
  }
  if (wantsPush) return <div className="app"><div className="state" role="status">
    <p>{t('pushMessages.accessDenied')}</p>
    {canReadFiles && <a href={readerPath}>{t('fileBrowser.files')}</a>}
  </div></div>;
  if (canReadFiles) return <ReaderPage key={userId} userId={userId} canReadPush={canReadPush} canShare={canShare}/>;
  return <div className="app"><div className="state" role="status"><h2>无法打开 Reader</h2><p>当前账号没有阅读权限。</p></div></div>;
}

installAuthFetch();
createRoot(document.getElementById('app')).render(<AuthGate allowPublicShares={false}><AuthenticatedReader/></AuthGate>);
