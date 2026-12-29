import { useCallback, useEffect, useRef, useState } from 'react';
import { formatCommentsSummary, formatLineLabel, sortComments } from './comments-core.js';

const emptyComments = [];

export function readerCommentTransport(api, path) {
  const endpoint = 'comments?' + new URLSearchParams({ path });
  const send = (method, body) => api('comments', { method, body: JSON.stringify({ path, ...body }) });
  return {
    load: signal => api(endpoint, { signal }),
    add: payload => send('POST', payload),
    update: (id, content) => send('PATCH', { id, content }),
    remove: id => api(endpoint + '&' + new URLSearchParams({ id }), { method: 'DELETE' }),
    async clear(backup) {
      const result = await api(endpoint, { method: 'DELETE' });
      return { ...result, restore: () => send('PUT', { comments: backup }) };
    },
  };
}

export function useDocumentComments(transport, { label, text, notify, reloadToken }) {
  const [loaded, setLoaded] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [active, setActive] = useState(null);
  const [summary, setSummary] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const current = useRef(transport);
  current.current = transport;
  const revisions = useRef(new WeakMap());
  const queue = useRef(Promise.resolve());
  const clearing = useRef(false);
  const comments = loaded?.transport === transport ? loaded?.comments ?? emptyComments : emptyComments;

  const apply = useCallback(result => {
    if (current.current === transport) setLoaded({
      transport, comments: sortComments(result.comments || []), undoClearSupported: result.undoClearSupported === true,
    });
  }, [transport]);

  function change(operation) {
    const run = queue.current.then(async () => {
      const version = revisions.current.get(transport) || 0;
      revisions.current.set(transport, version + 1);
      const result = await operation();
      revisions.current.set(transport, version + 2);
      apply(result);
      return result;
    });
    queue.current = run.catch(() => {});
    return run;
  }

  useEffect(() => {
    if (!transport) return;
    const controller = new AbortController();
    setLoadError(null);
    void queue.current.then(async () => {
      if (controller.signal.aborted) return;
      const version = revisions.current.get(transport);
      try {
        const result = await transport.load(controller.signal);
        if (!controller.signal.aborted && version === revisions.current.get(transport)) {
          apply(result);
        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError({ transport, message: error.message });
      }
    });
    return () => controller.abort();
  }, [transport, reloadToken, attempt, apply]);

  const activate = useCallback(id => setActive({ transport, id }), [transport]);

  async function add(payload) {
    const result = await change(() => transport.add(payload));
    if (current.current === transport && result.comment?.id) activate(result.comment.id);
    notify(`已添加评论（${formatLineLabel(payload.startLine, payload.endLine)}）`);
  }

  async function update(id, content) {
    try {
      await change(() => transport.update(id, content));
      notify('已更新评论');
    } catch (error) {
      notify(error.message || '更新评论失败。');
      throw error;
    }
  }

  async function remove(id) {
    try {
      await change(() => transport.remove(id));
      setActive(previous => previous?.transport === transport && previous.id === id ? null : previous);
      notify('已删除评论');
      return true;
    } catch (error) {
      notify(error.message || '删除评论失败。');
      return false;
    }
  }

  async function summarize() {
    if (!comments.length) return;
    const value = formatCommentsSummary(label, comments, text);
    let autoCopied = false;
    try {
      await navigator.clipboard.writeText(value);
      autoCopied = true;
    } catch { /* The dialog supports manual copying. */ }
    if (current.current === transport) setSummary({ transport, text: value, count: comments.length, autoCopied });
    if (autoCopied) notify(`已汇总并复制 ${comments.length} 条评论`);
  }

  async function clear() {
    if (!comments.length || clearing.current) return;
    clearing.current = true;
    const count = comments.length;
    try {
      const result = await change(() => transport.clear(comments));
      if (current.current === transport) {
        activate('');
        setSummary(null);
      }
      notify(`已清空 ${count} 条评论`, result.restore && {
        duration: 6500,
        actionLabel: '撤销',
        onAction: async () => {
          try {
            await change(result.restore);
            notify(`已恢复 ${count} 条评论`);
          } catch (error) {
            notify(error.message || '恢复评论失败。');
          }
        },
      });
    } catch (error) {
      notify(error.message || '清空评论失败。');
    } finally {
      clearing.current = false;
    }
  }

  return {
    comments, activeId: active?.transport === transport ? active?.id || '' : '', activate,
    undoClearSupported: loaded?.transport === transport && loaded?.undoClearSupported,
    loaded: loaded?.transport === transport, error: loadError?.transport === transport ? loadError?.message : '',
    retry: () => setAttempt(value => value + 1), add, update, remove, summarize, clear,
    summary: summary?.transport === transport ? summary : null, closeSummary: () => setSummary(null),
  };
}
