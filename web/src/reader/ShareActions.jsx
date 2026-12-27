import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Link, RefreshCw, Share2, Unlink } from 'lucide-react';
import { buildConfiguredFileLink, buildFileShareUrl } from '../api/fileShare';
import { copyToClipboard } from '../utils/clipboard';

export function ShareActions({ share }) {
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
    share.lookup(controller.signal).then(value => {
      if (!controller.signal.aborted) setToken(value);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(String(cause));
    });
    return () => controller.abort();
  }, [share, attempt]);

  async function copyShare() {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || pending) return;
    setPending(true);
    setError('');
    setCopied(false);
    try {
      const shareLink = async () => {
        const value = token || await share.create(signal);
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
      await share.revoke(token, signal);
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
    <button type="button" disabled={token === undefined || pending} onClick={copyShare}>
      {copied ? <Check/> : token ? <Link/> : <Share2/>}
      {t(copied ? 'filePreview.copied' : token ? 'filePreview.copyShareLink' : 'filePreview.share')}
    </button>
    {token && <button type="button" disabled={pending} onClick={revokeShare}><Unlink/>{t('filePreview.stopSharing')}</button>}
    {error && <pre className="reader-error" role="alert">{error}</pre>}
    {error && token === undefined && <button type="button" onClick={() => { setError(''); setAttempt(value => value + 1); }}>
      <RefreshCw/>{t('common.retry')}
    </button>}
  </>;
}
