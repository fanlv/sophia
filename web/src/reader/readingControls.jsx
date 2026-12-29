import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

export function useReaderToast() {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const notify = useCallback((text, options) => {
    clearTimeout(timer.current);
    setToast(text ? { text, ...options } : null);
    if (text) timer.current = setTimeout(() => setToast(null), options?.duration || 2400);
  }, []);
  const copyText = useCallback(async (text, label = '路径') => {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      notify(`已复制${label}`);
      return true;
    } catch {
      notify('无法访问剪贴板。');
      return false;
    }
  }, [notify]);
  return { toast, notify, copyText };
}

export function ReaderToast({ toast, notify }) {
  return toast && <div className={'toast' + (toast.onAction ? ' with-action' : '')} role="status">
    <span>{toast.text}</span>
    {toast.onAction && <button type="button" className="toast-action" onClick={() => {
      notify('');
      toast.onAction();
    }}>{toast.actionLabel}</button>}
  </div>;
}

export function SourceStrip({ onReturn, children, disabled }) {
  return <div className="raw-strip">
    <span>原文模式</span>
    {children}
    <button type="button" onClick={onReturn} disabled={disabled}>返回阅读<X/></button>
  </div>;
}

export function handleReadingScrollKey(event, box) {
  if (!box || box.contains(event.target) || event.target.closest('button, input, textarea, a, [contenteditable]')) return;
  const page = box.clientHeight * 0.86;
  const offset = { ' ': page, pagedown: page, pageup: -page, arrowup: -55, arrowdown: 55, home: -box.scrollHeight, end: box.scrollHeight }[event.key.toLowerCase()];
  if (typeof offset !== 'number') return;
  event.preventDefault();
  box.scrollBy(0, offset);
}
