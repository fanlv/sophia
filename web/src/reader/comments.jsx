import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, MessageSquare, MessageSquarePlus, MessageSquareText, Pencil, ScrollText, Trash2, X } from 'lucide-react';
import { Dialog, IconButton } from './controls.jsx';
import {
  countNewlines,
  extractLineText,
  formatLineLabel,
  narrowLineRange,
  resolveCodeBlockFirstLine,
  splitFileLines,
} from './comments-core.js';

const allowEdit = () => true;

function elementOf(node) {
  if (!node) return null;
  return node.nodeType === 1 ? node : node.parentElement;
}

function textBeforePoint(container, targetNode, targetOffset) {
  try {
    const r = document.createRange();
    r.setStart(container, 0);
    r.setEnd(targetNode, targetOffset);
    return r.toString();
  } catch {
    return '';
  }
}

function textAfterPoint(container, targetNode, targetOffset) {
  try {
    const r = document.createRange();
    r.setStart(targetNode, targetOffset);
    r.selectNodeContents(container);
    r.setStart(targetNode, targetOffset);
    return r.toString();
  } catch {
    return '';
  }
}

function resolveDirectContainerLine(node, offset, article, rawLines, isEnd) {
  const el = elementOf(node);
  if (!el || !article.contains(el)) return null;

  const rawLiteral = el.closest('.literal[data-literal-raw="1"]');
  if (rawLiteral && article.contains(rawLiteral)) {
    const before = textBeforePoint(rawLiteral, node, offset);
    let line = 1 + countNewlines(before);
    if (isEnd && before.endsWith('\n') && line > 1) line -= 1;
    return {
      container: rawLiteral,
      line: Math.max(1, Math.min(rawLines.length, line)),
      exact: true,
    };
  }

  const frontPre = el.closest('.front pre[data-front-start]');
  if (frontPre && article.contains(frontPre)) {
    const base = Number(frontPre.dataset.frontStart) || 2;
    const maxLine = Number(frontPre.dataset.lineEnd) || rawLines.length;
    const before = textBeforePoint(frontPre, node, offset);
    let line = base + countNewlines(before);
    if (isEnd && before.endsWith('\n') && line > base) line -= 1;
    return {
      container: frontPre,
      line: Math.max(base, Math.min(maxLine, line)),
      exact: true,
    };
  }

  const codeEl = el.closest('.code-block pre code');
  const codeBlock = codeEl?.closest('.code-block[data-line-start]');
  if (codeEl && codeBlock && article.contains(codeBlock)) {
    const bStart = Number(codeBlock.dataset.lineStart) || 1;
    const bEnd = Number(codeBlock.dataset.lineEnd) || bStart;
    const firstLine = resolveCodeBlockFirstLine(rawLines, bStart);
    const before = textBeforePoint(codeEl, node, offset);
    let line = firstLine + countNewlines(before);
    if (isEnd && before.endsWith('\n') && line > firstLine) line -= 1;
    return {
      container: codeEl,
      line: Math.max(bStart, Math.min(bEnd, line)),
      exact: true,
    };
  }

  const lineEl = el.closest('[data-line-start]');
  if (lineEl && article.contains(lineEl)) {
    const bStart = Number(lineEl.dataset.lineStart) || 1;
    const bEnd = Number(lineEl.dataset.lineEnd) || bStart;
    return { container: lineEl, bStart, bEnd, exact: false };
  }
  return null;
}

function getRangeRect(range) {
  const rects = [...range.getClientRects()].filter(r => r.width > 0 || r.height > 0);
  if (rects.length) return rects[0];
  const rect = range.getBoundingClientRect();
  return (rect.width > 0 || rect.height > 0) ? rect : null;
}

function resolveSelectionAnchor(range, article, rawLines) {
  const rawQuote = range.toString();
  const quote = rawQuote.replace(/\r/g, '').trim();
  if (!quote) return null;

  const startInfo = resolveDirectContainerLine(range.startContainer, range.startOffset, article, rawLines, false);
  const endInfo = resolveDirectContainerLine(range.endContainer, range.endOffset, article, rawLines, true);
  if (!startInfo && !endInfo) return null;

  let startLine = 1;
  let endLine = 1;
  let contextBefore = '';
  let contextAfter = '';

  if (startInfo?.exact && endInfo?.exact && startInfo.container === endInfo.container) {
    startLine = startInfo.line;
    endLine = endInfo.line;
    contextBefore = textBeforePoint(startInfo.container, range.startContainer, range.startOffset).slice(-32);
    contextAfter = textAfterPoint(endInfo.container, range.endContainer, range.endOffset).slice(0, 32);
  } else if (startInfo && endInfo && !startInfo.exact && !endInfo.exact && startInfo.container === endInfo.container) {
    const container = startInfo.container;
    const beforeText = textBeforePoint(container, range.startContainer, range.startOffset);
    const afterText = textAfterPoint(container, range.endContainer, range.endOffset);
    contextBefore = beforeText.slice(-32);
    contextAfter = afterText.slice(0, 32);
    const total = beforeText.length + rawQuote.length + afterText.length;
    const ratioHint = total > 0 ? beforeText.length / total : null;
    const narrowed = narrowLineRange(rawLines, startInfo.bStart, startInfo.bEnd, quote, {
      contextBefore,
      contextAfter,
      ratioHint,
    });
    startLine = narrowed.startLine;
    endLine = narrowed.endLine;
  } else {
    if (startInfo) {
      if (startInfo.exact) {
        startLine = startInfo.line;
        contextBefore = textBeforePoint(startInfo.container, range.startContainer, range.startOffset).slice(-32);
      } else {
        const beforeText = textBeforePoint(startInfo.container, range.startContainer, range.startOffset);
        const partial = textAfterPoint(startInfo.container, range.startContainer, range.startOffset).trim();
        contextBefore = beforeText.slice(-32);
        const total = beforeText.length + partial.length;
        const narrowed = narrowLineRange(rawLines, startInfo.bStart, startInfo.bEnd, partial || quote, {
          contextBefore,
          ratioHint: total > 0 ? beforeText.length / total : null,
        });
        startLine = narrowed.startLine;
      }
    }
    if (endInfo) {
      if (endInfo.exact) {
        endLine = endInfo.line;
        contextAfter = textAfterPoint(endInfo.container, range.endContainer, range.endOffset).slice(0, 32);
      } else {
        const partial = textBeforePoint(endInfo.container, range.endContainer, range.endOffset).trim();
        const afterText = textAfterPoint(endInfo.container, range.endContainer, range.endOffset);
        contextAfter = afterText.slice(0, 32);
        const total = partial.length + afterText.length;
        const narrowed = narrowLineRange(rawLines, endInfo.bStart, endInfo.bEnd, partial || quote, {
          contextAfter,
          ratioHint: total > 0 ? Math.max(0, (partial.length - 12) / total) : null,
        });
        endLine = narrowed.endLine;
      }
    } else {
      endLine = startLine;
    }
    if (!startInfo) startLine = endLine;
  }

  if (endLine < startLine) [startLine, endLine] = [endLine, startLine];
  startLine = Math.max(1, Math.min(rawLines.length, startLine));
  endLine = Math.max(startLine, Math.min(rawLines.length, endLine));

  const rect = getRangeRect(range);
  if (!rect) return null;

  return {
    kind: 'selection',
    startLine,
    endLine,
    quote: quote.slice(0, 1200),
    lineText: extractLineText(rawLines, startLine, endLine, 800),
    contextBefore,
    contextAfter,
    rect,
  };
}

function ownListItemText(li) {
  let out = '';
  for (const child of li.childNodes) {
    if (child.nodeType === 1 && ['UL', 'OL'].includes(child.tagName)) continue;
    out += child.textContent || '';
  }
  return out.replace(/\s+/g, ' ').trim();
}

function resolveBlockAnchor(blockEl, rawLines) {
  let startLine = Number(blockEl.dataset.lineStart) || 1;
  let endLine = Number(blockEl.dataset.lineEnd) || startLine;

  let quote = '';
  if (blockEl.classList.contains('mermaid-block')) {
    quote = 'Mermaid 图表';
  } else if (blockEl.classList.contains('code-block')) {
    quote = (blockEl.querySelector('pre code')?.textContent || '').trim().slice(0, 300);
  } else if (blockEl.tagName === 'LI') {
    const nested = blockEl.querySelector(':scope > ul[data-line-start], :scope > ol[data-line-start]');
    if (nested) {
      const childStart = Number(nested.dataset.lineStart);
      if (childStart > startLine) endLine = Math.max(startLine, childStart - 1);
    }
    quote = ownListItemText(blockEl).slice(0, 300);
  } else if (blockEl.tagName === 'HR') {
    quote = '---';
  } else if (blockEl.classList.contains('literal-line')) {
    quote = (blockEl.textContent || '').replace(/\r?\n$/, '').trim().slice(0, 300);
  } else {
    const text = (blockEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) quote = text.slice(0, 300);
    else {
      const img = blockEl.querySelector('img');
      if (img) quote = img.alt ? `图片：${img.alt}` : '图片';
    }
  }

  startLine = Math.max(1, Math.min(rawLines.length, startLine));
  endLine = Math.max(startLine, Math.min(rawLines.length, endLine));
  const lineText = extractLineText(rawLines, startLine, endLine, 800);
  const rect = blockEl.getBoundingClientRect();

  return {
    kind: 'block',
    startLine,
    endLine,
    quote: quote || lineText.slice(0, 300),
    lineText,
    contextBefore: '',
    contextAfter: '',
    rect,
    blockEl,
  };
}

function elementDepth(el) {
  let d = 0;
  let cur = el;
  while (cur) { d++; cur = cur.parentElement; }
  return d;
}

function getLineElements(article) {
  return [...article.querySelectorAll('[data-comment-block][data-line-start], .front pre[data-line-start]')];
}

export function findBlockForComment(article, comment) {
  if (!article || !comment?.startLine) return null;
  const elements = getLineElements(article);
  if (!elements.length) return article.querySelector('.literal') || article;

  const s = comment.startLine || 1;
  const containing = [];
  for (const el of elements) {
    const a = Number(el.dataset.lineStart) || 1;
    const b = Number(el.dataset.lineEnd) || a;
    if (a <= s && s <= b) containing.push({ el, span: b - a, depth: elementDepth(el) });
  }
  if (containing.length) {
    containing.sort((x, y) => (x.span - y.span) || (y.depth - x.depth));
    return containing[0].el;
  }

  let best = elements[0];
  let bestDist = Infinity;
  for (const el of elements) {
    const a = Number(el.dataset.lineStart) || 1;
    const dist = Math.abs(a - s);
    if (dist < bestDist) {
      bestDist = dist;
      best = el;
    }
  }
  return best;
}

function findOverlappingBlocks(article, comment) {
  const elements = getLineElements(article);
  const s = comment.startLine || 1;
  const e = comment.endLine || s;
  const overlapping = elements.filter(el => {
    const a = Number(el.dataset.lineStart) || 1;
    const b = Number(el.dataset.lineEnd) || a;
    return a <= e && b >= s;
  });
  if (!overlapping.length) {
    const fallback = findBlockForComment(article, comment);
    return fallback ? [fallback] : [];
  }
  // Prefer leaf elements when both parent (e.g. li) and child (e.g. inner p or nested li) overlap
  return overlapping.filter(el => !overlapping.some(other => other !== el && el.contains(other)));
}

function collectTextSegments(roots) {
  const segments = [];
  let full = '';
  for (const root of roots) {
    if (!root) continue;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.code-block > div, .mermaid-head, .mermaid-alert, script, style')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let current;
    while ((current = walker.nextNode())) {
      const start = full.length;
      full += current.nodeValue;
      segments.push({ node: current, start, end: full.length });
    }
  }
  return { full, segments };
}

function offsetToDomPoint(segments, offset, preferEnd = false) {
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (preferEnd ? (offset > seg.start && offset <= seg.end) : (offset >= seg.start && offset < seg.end)) {
      return { node: seg.node, offset: offset - seg.start };
    }
  }
  const last = segments.at(-1);
  return last ? { node: last.node, offset: last.end - last.start } : null;
}

function pickBestOccurrence(haystack, needle, before = '', after = '') {
  const hits = [];
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) break;
    hits.push(idx);
    pos = idx + 1;
  }
  if (!hits.length) return -1;
  if (hits.length === 1 || (!before && !after)) return hits[0];
  let best = hits[0];
  let bestScore = -1;
  for (const idx of hits) {
    let score = 0;
    if (before) {
      const slice = haystack.slice(Math.max(0, idx - before.length), idx);
      for (let i = 1; i <= Math.min(slice.length, before.length); i++) {
        if (slice[slice.length - i] === before[before.length - i]) score++;
        else break;
      }
    }
    if (after) {
      const start = idx + needle.length;
      const slice = haystack.slice(start, start + after.length);
      for (let i = 0; i < Math.min(slice.length, after.length); i++) {
        if (slice[i] === after[i]) score++;
        else break;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = idx;
    }
  }
  return best;
}

function buildTextRange(roots, quote, contextBefore = '', contextAfter = '') {
  if (!quote) return null;
  const { full, segments } = collectTextSegments(roots);
  if (!full || !segments.length) return null;

  let startIdx = pickBestOccurrence(full, quote, contextBefore, contextAfter);
  let endIdx = startIdx >= 0 ? startIdx + quote.length : -1;

  if (startIdx < 0) {
    // Fallback: match with whitespace removed while keeping original char positions
    let compact = '';
    const map = [];
    for (let i = 0; i < full.length; i++) {
      if (!/\s/.test(full[i])) {
        compact += full[i];
        map.push(i);
      }
    }
    const needle = quote.replace(/\s+/g, '');
    const before = contextBefore.replace(/\s+/g, '').slice(-16);
    const after = contextAfter.replace(/\s+/g, '').slice(0, 16);
    if (needle) {
      const hit = pickBestOccurrence(compact, needle, before, after);
      if (hit >= 0) {
        startIdx = map[hit];
        endIdx = map[hit + needle.length - 1] + 1;
      }
    }
  }

  if (startIdx < 0 || endIdx <= startIdx) return null;
  const startPt = offsetToDomPoint(segments, startIdx, false);
  const endPt = offsetToDomPoint(segments, endIdx, true);
  if (!startPt || !endPt) return null;

  try {
    const range = document.createRange();
    range.setStart(startPt.node, startPt.offset);
    range.setEnd(endPt.node, endPt.offset);
    return range;
  } catch {
    return null;
  }
}

function CommentComposer({ anchor, mobile, onSubmit, onCancel }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const boxRef = useRef(null);
  const areaRef = useRef(null);

  useEffect(() => {
    areaRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onCancel();
      }
    }
    function onPointerDown(e) {
      if (busy) return;
      if (boxRef.current && !boxRef.current.contains(e.target)) onCancel();
    }
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [busy, onCancel]);

  const style = useMemo(() => {
    if (mobile) return undefined;
    const width = Math.min(360, window.innerWidth - 28);
    const approxHeight = 250;
    const rect = anchor.rect;
    let top = rect.bottom + 10;
    if (top + approxHeight > window.innerHeight - 16) {
      top = Math.max(72, rect.top - approxHeight - 10);
    }
    let left = rect.left;
    if (left + width > window.innerWidth - 16) left = window.innerWidth - width - 16;
    if (left < 16) left = 16;
    return { top: `${Math.round(top)}px`, left: `${Math.round(left)}px`, width: `${Math.round(width)}px` };
  }, [anchor, mobile]);

  async function submit(e) {
    e?.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit({
        startLine: anchor.startLine,
        endLine: anchor.endLine,
        quote: anchor.quote,
        lineText: anchor.lineText,
        kind: anchor.kind,
        contextBefore: anchor.contextBefore,
        contextAfter: anchor.contextAfter,
        content: trimmed,
      });
    } catch (err) {
      setError(err.message || '保存评论失败。');
      setBusy(false);
    }
  }

  return <>
    {mobile && <div className="comment-composer-backdrop" onClick={() => !busy && onCancel()}/>}
    <div ref={boxRef} className={'comment-composer' + (mobile ? ' mobile' : '')} style={style} role="dialog" aria-label="添加评论">
      <div className="composer-head">
        <span className="composer-title">
          <MessageSquarePlus/>
          <span>添加评论</span>
          <span className="line-chip">{formatLineLabel(anchor.startLine, anchor.endLine)}</span>
        </span>
        <IconButton label="取消评论" disabled={busy} onClick={onCancel}><X/></IconButton>
      </div>
      {(anchor.quote || anchor.lineText) && (
        <div className="composer-quote" title={anchor.quote || anchor.lineText}>
          {anchor.quote || anchor.lineText}
        </div>
      )}
      <form onSubmit={submit}>
        <textarea
          ref={areaRef}
          rows={3}
          placeholder="写下你的评论…"
          value={text}
          disabled={busy}
          onChange={e => { setText(e.target.value); if (error) setError(''); }}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
        />
        {error && <p className="composer-error" role="alert">{error}</p>}
        <div className="composer-foot">
          <span className="composer-hint">⌘/Ctrl + Enter 提交</span>
          <div className="composer-actions">
            <button type="button" className="secondary" disabled={busy} onClick={onCancel}>取消</button>
            <button type="submit" className="primary" disabled={busy || !text.trim()}>保存评论</button>
          </div>
        </div>
      </form>
    </div>
  </>;
}

function computePopoverLayout(rect, anchorKind, measuredHeight) {
  const width = Math.min(360, window.innerWidth - 28);
  const height = measuredHeight || 268;
  const gap = 12;
  const minTop = 72;
  const maxBottom = window.innerHeight - 16;
  const spaceBelow = maxBottom - (rect.bottom + gap);
  const spaceAbove = (rect.top - gap) - minTop;
  const placement = (spaceBelow >= height || spaceBelow >= spaceAbove) ? 'bottom' : 'top';
  let top = placement === 'bottom' ? rect.bottom + gap : rect.top - gap - height;
  top = Math.max(minTop, Math.min(Math.max(minTop, maxBottom - height), top));

  const targetX = rect.left + (rect.width || 0) / 2;
  const preferredLeft = anchorKind === 'pin' ? targetX - 36 : targetX - width / 2;
  const left = Math.max(16, Math.min(window.innerWidth - width - 16, preferredLeft));
  const arrowX = Math.max(20, Math.min(width - 20, targetX - left));

  return {
    placement,
    style: {
      top: `${Math.round(top)}px`,
      left: `${Math.round(left)}px`,
      width: `${Math.round(width)}px`,
      '--arrow-x': `${Math.round(arrowX)}px`,
    },
  };
}

function CommentPopover({
  popover,
  comments,
  mobile,
  canEdit,
  onSwitchComment,
  onUpdate,
  onDelete,
  onClose,
  onOutsidePointerDown,
}) {
  const group = useMemo(() => {
    const byId = new Map(comments.map(c => [c.id, c]));
    return popover.groupIds.map(id => byId.get(id)).filter(Boolean);
  }, [comments, popover.groupIds]);

  const current = useMemo(
    () => group.find(c => c.id === popover.commentId) || group[0] || null,
    [group, popover.commentId],
  );
  const editable = current && canEdit(current);

  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [layout, setLayout] = useState(() => (
    mobile ? { placement: 'bottom', style: undefined } : computePopoverLayout(popover.rect, popover.anchorKind, 0)
  ));
  const boxRef = useRef(null);
  const areaRef = useRef(null);
  const outsideHandlerRef = useRef(onOutsidePointerDown);
  outsideHandlerRef.current = onOutsidePointerDown;

  useEffect(() => {
    if (!current) onClose();
  }, [current, onClose]);

  useEffect(() => {
    if (!current) return;
    setError('');
    const el = areaRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    try { el.setSelectionRange(len, len); } catch { /* ignore */ }
  }, [current?.id]);

  useLayoutEffect(() => {
    if (mobile) {
      setLayout({ placement: 'bottom', style: undefined });
      return;
    }
    const updateLayout = () => {
      const measured = boxRef.current?.getBoundingClientRect().height || 0;
      setLayout(computePopoverLayout(popover.rect, popover.anchorKind, measured));
    };
    updateLayout();
    window.addEventListener('resize', updateLayout);
    return () => window.removeEventListener('resize', updateLayout);
  }, [mobile, popover.rect, popover.anchorKind, current?.id, group.length, error]);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onClose();
      }
    }
    function onPointerDown(e) {
      if (busy) return;
      if (boxRef.current && !boxRef.current.contains(e.target)) {
        outsideHandlerRef.current(e);
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [busy, onClose]);

  if (!current) return null;

  const draft = Object.prototype.hasOwnProperty.call(drafts, current.id) ? drafts[current.id] : current.content;
  const preview = (current.quote || current.lineText || '').replace(/\s+/g, ' ').trim();
  const lineLabels = group.map(item => formatLineLabel(item.startLine, item.endLine));
  const hasDistinctLines = new Set(lineLabels).size > 1;
  const rows = Math.min(8, Math.max(3, draft.split('\n').length));

  async function submit(e) {
    e?.preventDefault();
    const trimmed = draft.trim();
    if (!editable || !trimmed || busy) return;
    if (trimmed === current.content) {
      onClose();
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onUpdate(current.id, trimmed);
      onClose();
    } catch (err) {
      setError(err.message || '保存评论失败。');
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!editable || busy) return;
    setBusy(true);
    setError('');
    const idx = group.findIndex(c => c.id === current.id);
    const remaining = group.filter(c => c.id !== current.id);
    const nextTarget = remaining[Math.min(idx, remaining.length - 1)] || null;
    try {
      const ok = await onDelete(current.id);
      if (!ok) {
        setError('删除评论失败。');
        setBusy(false);
        return;
      }
      setDrafts(prev => {
        if (!Object.prototype.hasOwnProperty.call(prev, current.id)) return prev;
        const next = { ...prev };
        delete next[current.id];
        return next;
      });
      if (nextTarget) {
        setBusy(false);
        onSwitchComment(nextTarget.id, remaining.map(c => c.id));
      } else {
        onClose();
      }
    } catch (err) {
      setError(err.message || '删除评论失败。');
      setBusy(false);
    }
  }

  return <>
    {mobile && <div className="comment-composer-backdrop" onClick={() => !busy && onClose()}/>}
    <div
      ref={boxRef}
      className={'comment-popover' + (mobile ? ' mobile' : '')}
      data-placement={mobile ? undefined : layout.placement}
      style={layout.style}
      role="dialog"
      aria-label={editable ? '编辑评论' : '查看评论'}
    >
      <div className="composer-head">
        <span className="composer-title">
          <MessageSquare/>
          <span>{editable ? '编辑评论' : '查看评论'}</span>
          <span className="line-chip">{formatLineLabel(current.startLine, current.endLine)}</span>
        </span>
        <div className="popover-head-actions">
          {editable && <IconButton label="删除评论" className="delete-comment-btn" disabled={busy} onClick={handleDelete}>
            <Trash2/>
          </IconButton>}
          <IconButton label="关闭评论气泡" disabled={busy} onClick={onClose}>
            <X/>
          </IconButton>
        </div>
      </div>
      {group.length > 1 && (
        <div className="popover-tabs" role="tablist" aria-label="切换该位置评论">
          {group.map((item, idx) => {
            const snippet = (item.quote || item.lineText || '').replace(/\s+/g, ' ').trim();
            const detail = hasDistinctLines
              ? lineLabels[idx]
              : (item.kind === 'selection' && snippet ? snippet : '');
            const tabTitle = `${lineLabels[idx]}${snippet ? ` · ${snippet}` : ''}`;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === current.id}
                className={'popover-tab' + (item.id === current.id ? ' active' : '')}
                title={tabTitle}
                disabled={busy}
                onClick={() => onSwitchComment(item.id)}
              >
                <span className="popover-tab-index">#{idx + 1}</span>
                {detail && <span className="popover-tab-detail">{detail}</span>}
              </button>
            );
          })}
        </div>
      )}
      {preview && (
        <div className="composer-quote" title={preview}>
          {preview}
        </div>
      )}
      {current.authorName && <p className="comment-author">{current.authorName}</p>}
      {editable ? <form onSubmit={submit}>
        <textarea
          ref={areaRef}
          rows={rows}
          placeholder="写下你的评论…"
          value={draft}
          disabled={busy}
          onChange={e => {
            const val = e.target.value;
            setDrafts(prev => ({ ...prev, [current.id]: val }));
            if (error) setError('');
          }}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
        />
        {error && <p className="composer-error" role="alert">{error}</p>}
        <div className="composer-foot">
          <span className="composer-hint">⌘/Ctrl + Enter 保存</span>
          <div className="composer-actions">
            <button type="button" className="secondary" disabled={busy} onClick={onClose}>取消</button>
            <button type="submit" className="primary" disabled={busy || !draft.trim()}>保存</button>
          </div>
        </div>
      </form> : <p className="comment-card-body">{current.content}</p>}
    </div>
  </>;
}

export function ArticleCommentsOverlay({
  viewRef,
  filePath,
  data,
  source,
  mobile,
  comments,
  activeCommentId,
  commentsPanelOpen,
  onAddComment,
  onUpdateComment,
  onDeleteComment,
  onActiveCommentChange,
  jumpRef,
  canAdd = true,
  canEdit = allowEdit,
  addDocumentRef,
}) {
  const [selectionAnchor, setSelectionAnchor] = useState(null);
  const [hoverInfo, setHoverInfo] = useState(null);
  const [composer, setComposer] = useState(null);
  const [popover, setPopover] = useState(null);
  const [pins, setPins] = useState([]);

  useEffect(() => {
    if (!addDocumentRef || !canAdd) return;
    addDocumentRef.current = rect => {
      setPopover(null);
      popoverRef.current = null;
      setComposer({ kind: 'document', startLine: 0, endLine: 0, rect });
    };
    return () => { addDocumentRef.current = null; };
  }, [addDocumentRef, canAdd]);

  const rawLines = useMemo(() => splitFileLines(data?.text || ''), [data?.text]);
  const rawLinesRef = useRef(rawLines);
  rawLinesRef.current = rawLines;

  const blockGroupsRef = useRef(new Map());
  const blockCommentsRef = useRef(new Map());
  const commentRangesRef = useRef(new Map());
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const activeCommentIdRef = useRef(activeCommentId);
  activeCommentIdRef.current = activeCommentId;
  const commentsPanelOpenRef = useRef(commentsPanelOpen);
  commentsPanelOpenRef.current = commentsPanelOpen;
  const hoverBlockRef = useRef(null);
  const pointerDownInReading = useRef(false);
  const composerRef = useRef(composer);
  composerRef.current = composer;
  const popoverRef = useRef(popover);
  popoverRef.current = popover;
  const selectionRef = useRef(selectionAnchor);
  selectionRef.current = selectionAnchor;
  const skipPinClickRef = useRef('');
  const dismissedPopoverRef = useRef(null);
  const popoverSessionRef = useRef(0);

  const openPopover = useCallback(({ commentId, groupIds, rect, anchorKind, pinKey = '' }) => {
    if (!commentId || !groupIds?.length || !rect) return;
    const next = {
      session: ++popoverSessionRef.current,
      commentId,
      groupIds,
      rect: {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width ?? Math.max(0, rect.right - rect.left),
        height: rect.height ?? Math.max(0, rect.bottom - rect.top),
      },
      anchorKind,
      pinKey,
    };
    popoverRef.current = next;
    setSelectionAnchor(null);
    setHoverInfo(null);
    setComposer(null);
    hoverBlockRef.current = null;
    setPopover(next);
    onActiveCommentChange?.(commentId);
  }, [onActiveCommentChange]);

  const closePopover = useCallback(() => {
    popoverRef.current = null;
    setPopover(null);
    if (!commentsPanelOpenRef.current) onActiveCommentChange?.('');
  }, [onActiveCommentChange]);

  const switchPopoverComment = useCallback((commentId, nextGroupIds = null) => {
    setPopover(prev => {
      if (!prev) return null;
      const next = { ...prev, commentId, ...(nextGroupIds ? { groupIds: nextGroupIds } : {}) };
      popoverRef.current = next;
      return next;
    });
    onActiveCommentChange?.(commentId);
  }, [onActiveCommentChange]);

  const handlePopoverOutsidePointerDown = useCallback(e => {
    const currentPopover = popoverRef.current;
    if (!currentPopover) return;
    const scheduleCleanup = cleanup => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        document.removeEventListener('pointerup', finish, true);
        document.removeEventListener('pointercancel', finish, true);
        setTimeout(cleanup, 0);
      };
      document.addEventListener('pointerup', finish, true);
      document.addEventListener('pointercancel', finish, true);
    };
    const pinEl = e.target.closest?.('.comment-pin');
    if (pinEl) {
      const clickedKey = pinEl.dataset.pinKey || '';
      if (currentPopover.pinKey && clickedKey === currentPopover.pinKey) {
        skipPinClickRef.current = clickedKey;
        scheduleCleanup(() => {
          if (skipPinClickRef.current === clickedKey) skipPinClickRef.current = '';
        });
        closePopover();
      }
      return;
    }
    const dismissed = { commentId: currentPopover.commentId, groupIds: currentPopover.groupIds };
    dismissedPopoverRef.current = dismissed;
    scheduleCleanup(() => {
      if (dismissedPopoverRef.current === dismissed) dismissedPopoverRef.current = null;
    });
    closePopover();
  }, [closePopover]);

  // Reset transient overlays when switching document or reading/source mode
  useEffect(() => {
    setSelectionAnchor(null);
    setHoverInfo(null);
    setComposer(null);
    popoverRef.current = null;
    setPopover(null);
    hoverBlockRef.current = null;
  }, [filePath, source]);

  const computePinPositions = useCallback(() => {
    const box = viewRef.current;
    const article = box?.querySelector('.article');
    if (!box || !article) {
      setPins([]);
      return;
    }
    const boxRect = box.getBoundingClientRect();
    const articleRect = article.getBoundingClientRect();
    const useLeftGutter = articleRect.left - boxRect.left >= 46 && articleRect.left >= 48;
    const pinX = useLeftGutter ? articleRect.left - 12 : Math.max(boxRect.left + 44, articleRect.right - 4);
    const nextPins = [];
    for (const [el, group] of blockGroupsRef.current.entries()) {
      if (!article.contains(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const top = rect.top + Math.min(2, Math.max(0, (Math.min(rect.height, 28) - 24) / 2));
      if (top < boxRect.top + 2 || top > boxRect.bottom - 26) continue;
      nextPins.push({
        key: group[0].id,
        ids: group.map(c => c.id),
        firstId: group[0].id,
        count: group.length,
        active: group.some(c => c.id === activeCommentId),
        label: `${formatLineLabel(group[0].startLine, group[0].endLine)} · ${group.length} 条评论`,
        top: Math.round(top),
        left: Math.round(pinX),
        el,
      });
    }
    setPins(nextPins);
  }, [viewRef, activeCommentId]);

  const computeHoverPos = useCallback(blockEl => {
    const box = viewRef.current;
    const article = box?.querySelector('.article');
    if (!box || !article || !blockEl || !article.contains(blockEl)) {
      setHoverInfo(null);
      return;
    }
    const boxRect = box.getBoundingClientRect();
    const articleRect = article.getBoundingClientRect();
    const rect = blockEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) { setHoverInfo(null); return; }
    const top = rect.top + Math.min(2, Math.max(0, (Math.min(rect.height, 28) - 24) / 2));
    if (top < boxRect.top + 2 || top > boxRect.bottom - 26) { setHoverInfo(null); return; }

    const hasPin = blockGroupsRef.current.has(blockEl);
    const leftGutterSpace = articleRect.left - boxRect.left;
    let left;
    let adjustedTop = top;
    if (leftGutterSpace >= 46 && articleRect.left >= 48) {
      if (hasPin && leftGutterSpace >= 82 && articleRect.left >= 84) {
        left = articleRect.left - 54;
      } else if (hasPin) {
        left = articleRect.left - 12;
        adjustedTop = Math.min(boxRect.bottom - 28, top + 27);
      } else {
        left = articleRect.left - 12;
      }
    } else {
      left = Math.max(boxRect.left + 32, articleRect.right - (hasPin ? 48 : 4));
    }

    const startLine = Number(blockEl.dataset.lineStart) || 1;
    const endLine = Number(blockEl.dataset.lineEnd) || startLine;
    setHoverInfo({
      el: blockEl,
      top: Math.round(adjustedTop),
      left: Math.round(left),
      label: `在${formatLineLabel(startLine, endLine)}添加评论`,
    });
  }, [viewRef]);

  // Synchronize DOM highlights (CSS.highlights + data-commented) and margin pins
  useLayoutEffect(() => {
    const box = viewRef.current;
    const article = box?.querySelector('.article');
    if (!article || !data || data.error) {
      blockGroupsRef.current = new Map();
      blockCommentsRef.current = new Map();
      commentRangesRef.current = new Map();
      setPins([]);
      if (typeof CSS !== 'undefined' && CSS.highlights) {
        CSS.highlights.delete('reader-comment');
        CSS.highlights.delete('reader-comment-active');
      }
      return;
    }

    const marked = [];
    const groups = new Map();
    const blockComments = new Map();
    const ranges = new Map();
    const normalRanges = [];
    const activeRanges = [];

    const attachBlockComment = (el, comment) => {
      const list = blockComments.get(el) || [];
      if (!list.some(c => c.id === comment.id)) list.push(comment);
      blockComments.set(el, list);
    };

    for (const comment of comments) {
      if (!comment.startLine) continue;
      const primary = findBlockForComment(article, comment);
      if (primary) {
        const list = groups.get(primary) || [];
        list.push(comment);
        groups.set(primary, list);
        attachBlockComment(primary, comment);
      }
      const overlapping = findOverlappingBlocks(article, comment);
      for (const el of overlapping) {
        el.dataset.commented = '1';
        if (comment.id === activeCommentId) el.dataset.commentActive = '1';
        marked.push(el);
        attachBlockComment(el, comment);
      }
      if (comment.kind === 'selection' && comment.quote) {
        const roots = overlapping.length ? overlapping : (primary ? [primary] : [article]);
        const range = buildTextRange(roots, comment.quote, comment.contextBefore, comment.contextAfter);
        if (range) {
          ranges.set(comment.id, range);
          if (comment.id === activeCommentId) activeRanges.push(range);
          else normalRanges.push(range);
        }
      }
    }

    blockGroupsRef.current = groups;
    blockCommentsRef.current = blockComments;
    commentRangesRef.current = ranges;

    if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined') {
      if (normalRanges.length) CSS.highlights.set('reader-comment', new Highlight(...normalRanges));
      else CSS.highlights.delete('reader-comment');
      if (activeRanges.length) CSS.highlights.set('reader-comment-active', new Highlight(...activeRanges));
      else CSS.highlights.delete('reader-comment-active');
    }

    computePinPositions();

    return () => {
      for (const el of marked) {
        delete el.dataset.commented;
        delete el.dataset.commentActive;
      }
      if (typeof CSS !== 'undefined' && CSS.highlights) {
        CSS.highlights.delete('reader-comment');
        CSS.highlights.delete('reader-comment-active');
      }
    };
  }, [viewRef, filePath, data, source, comments, activeCommentId, computePinPositions]);

  // Keep pins & hover button aligned on scroll, resize, and async Mermaid layout changes
  useEffect(() => {
    const box = viewRef.current;
    if (!box) return;
    let raf = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        computePinPositions();
        if (hoverBlockRef.current && !composerRef.current && !popoverRef.current && !selectionRef.current) {
          computeHoverPos(hoverBlockRef.current);
        }
      });
    };
    const onScroll = () => {
      if (selectionRef.current) setSelectionAnchor(null);
      schedule();
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    box.addEventListener('reader:layout', schedule);
    window.addEventListener('resize', schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(box);
    const article = box.querySelector('.article');
    if (article) observer.observe(article);
    return () => {
      cancelAnimationFrame(raf);
      box.removeEventListener('scroll', onScroll);
      box.removeEventListener('reader:layout', schedule);
      window.removeEventListener('resize', schedule);
      observer.disconnect();
    };
  }, [viewRef, filePath, data, source, computePinPositions, computeHoverPos]);

  // Expose jump-to-comment handler
  useEffect(() => {
    if (!jumpRef) return;
    jumpRef.current = comment => {
      const box = viewRef.current;
      const article = box?.querySelector('.article');
      if (!box || !article || !comment) return;
      const target = findBlockForComment(article, comment);
      if (!target) return;
      const top = target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      const desired = Math.max(0, top - Math.round(box.clientHeight * 0.28));
      box.scrollTo({
        top: desired,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
      target.classList.remove('comment-pulse');
      // Force reflow to restart animation on repeated jumps
      void target.offsetWidth;
      target.classList.add('comment-pulse');
      setTimeout(() => target.classList.remove('comment-pulse'), 1400);
    };
  }, [jumpRef, viewRef]);

  // Selection detection + hover gutter + click-on-highlight
  useEffect(() => {
    const box = viewRef.current;
    if (!box || !data || data.error) return;

    function updateSelection() {
      if (!canAdd || composerRef.current || popoverRef.current) return;
      const article = box.querySelector('.article');
      if (!article) { setSelectionAnchor(null); return; }
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        setSelectionAnchor(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const startEl = elementOf(range.startContainer);
      const endEl = elementOf(range.endContainer);
      if (!startEl || !endEl || !article.contains(startEl) || !article.contains(endEl)) {
        setSelectionAnchor(null);
        return;
      }
      if (startEl.closest('.meta, .code-block > div, .mermaid-head, button, input, textarea')) {
        setSelectionAnchor(null);
        return;
      }
      const anchor = resolveSelectionAnchor(range, article, rawLinesRef.current);
      if (!anchor) {
        setSelectionAnchor(null);
        return;
      }
      const boxRect = box.getBoundingClientRect();
      const centerX = anchor.rect.left + anchor.rect.width / 2;
      const clampedX = Math.max(boxRect.left + 84, Math.min(boxRect.right - 84, centerX));
      const aboveTop = anchor.rect.top - 42;
      const top = aboveTop >= boxRect.top + 6 ? aboveTop : Math.min(boxRect.bottom - 40, anchor.rect.bottom + 8);
      setHoverInfo(null);
      setSelectionAnchor({ ...anchor, barTop: Math.round(top), barLeft: Math.round(clampedX) });
    }

    function onPointerDown(e) {
      if (box.contains(e.target)) pointerDownInReading.current = true;
    }
    function onPointerUp() {
      if (!pointerDownInReading.current) return;
      pointerDownInReading.current = false;
      requestAnimationFrame(updateSelection);
    }
    function onKeyUp(e) {
      if (e.shiftKey || ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a'].includes(e.key)) {
        requestAnimationFrame(updateSelection);
      }
    }
    function onSelectionChange() {
      if (pointerDownInReading.current || composerRef.current || popoverRef.current) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) setSelectionAnchor(null);
      else {
        clearTimeout(selTimer);
        selTimer = setTimeout(updateSelection, 80);
      }
    }
    let selTimer = null;
    function onPointerMove(e) {
      if (!canAdd || e.pointerType === 'touch' || composerRef.current || popoverRef.current || selectionRef.current) return;
      const article = box.querySelector('.article');
      if (!article) return;
      const blockEl = e.target.closest?.('[data-comment-block]');
      if (!blockEl || !article.contains(blockEl)) return;
      if (hoverBlockRef.current === blockEl) return;
      hoverBlockRef.current = blockEl;
      computeHoverPos(blockEl);
    }
    function onPointerLeave(e) {
      const related = e.relatedTarget;
      if (related && related.closest?.('.comment-hover-trigger, .comment-pin')) return;
      hoverBlockRef.current = null;
      setHoverInfo(null);
    }
    function onClick(e) {
      if (composerRef.current) return;
      if (e.target.closest?.('dialog, a, button, input, textarea, summary, .code-block > div, .mermaid-head')) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const dismissed = dismissedPopoverRef.current;
      dismissedPopoverRef.current = null;

      const article = box.querySelector('.article');
      const commentedEl = e.target.closest?.('[data-commented="1"]');
      const blockList = (commentedEl && article?.contains(commentedEl))
        ? (blockCommentsRef.current.get(commentedEl) || [])
        : [];

      for (const [id, range] of commentRangesRef.current.entries()) {
        for (const rect of range.getClientRects()) {
          if (e.clientX >= rect.left - 2 && e.clientX <= rect.right + 2 && e.clientY >= rect.top - 2 && e.clientY <= rect.bottom + 2) {
            if (dismissed && dismissed.commentId === id) return;
            const groupIds = blockList.some(c => c.id === id)
              ? blockList.map(c => c.id)
              : [id];
            openPopover({ commentId: id, groupIds, rect, anchorKind: 'selection' });
            return;
          }
        }
      }

      if (blockList.length) {
        if (dismissed && blockList.some(c => dismissed.groupIds.includes(c.id))) return;
        const groupIds = blockList.map(c => c.id);
        const currentActive = activeCommentIdRef.current;
        const chosenId = groupIds.includes(currentActive) ? currentActive : groupIds[0];
        const blockRect = commentedEl.getBoundingClientRect();
        let rect;
        if (blockRect.height <= 96) {
          const cx = Math.max(blockRect.left + 16, Math.min(blockRect.right - 16, e.clientX));
          rect = { top: blockRect.top, bottom: blockRect.bottom, left: cx, right: cx, width: 0, height: blockRect.height };
        } else {
          rect = { top: e.clientY - 12, bottom: e.clientY + 12, left: e.clientX - 12, right: e.clientX + 12, width: 24, height: 24 };
        }
        openPopover({ commentId: chosenId, groupIds, rect, anchorKind: 'block' });
      }
    }

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('selectionchange', onSelectionChange);
    box.addEventListener('pointermove', onPointerMove);
    box.addEventListener('pointerleave', onPointerLeave);
    box.addEventListener('click', onClick);
    return () => {
      clearTimeout(selTimer);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('selectionchange', onSelectionChange);
      box.removeEventListener('pointermove', onPointerMove);
      box.removeEventListener('pointerleave', onPointerLeave);
      box.removeEventListener('click', onClick);
    };
  }, [viewRef, filePath, data, source, computeHoverPos, openPopover, canAdd]);

  function startSelectionComment() {
    if (!selectionAnchor) return;
    const target = selectionAnchor;
    setSelectionAnchor(null);
    setHoverInfo(null);
    popoverRef.current = null;
    setPopover(null);
    setComposer(target);
  }

  function startBlockComment() {
    if (!hoverInfo?.el) return;
    const anchor = resolveBlockAnchor(hoverInfo.el, rawLinesRef.current);
    setSelectionAnchor(null);
    setHoverInfo(null);
    popoverRef.current = null;
    setPopover(null);
    hoverBlockRef.current = null;
    setComposer(anchor);
  }

  function handlePinClick(pin, e) {
    if (skipPinClickRef.current === pin.key) {
      skipPinClickRef.current = '';
      return;
    }
    if (popoverRef.current?.pinKey === pin.key) {
      closePopover();
      return;
    }
    const currentActive = activeCommentIdRef.current;
    const chosenId = pin.ids.includes(currentActive) ? currentActive : pin.firstId;
    openPopover({
      commentId: chosenId,
      groupIds: pin.ids,
      rect: e.currentTarget.getBoundingClientRect(),
      anchorKind: 'pin',
      pinKey: pin.key,
    });
  }

  async function handleSubmit(payload) {
    await onAddComment(payload);
    setComposer(null);
    try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
  }

  return <div className="comment-overlay-layer">
    {pins.map(pin => (
      <button
        key={pin.key}
        type="button"
        className={'comment-pin' + (pin.active ? ' active' : '')}
        data-pin-key={pin.key}
        style={{ top: `${pin.top}px`, left: `${pin.left}px` }}
        title={pin.label}
        aria-label={pin.label}
        onClick={e => handlePinClick(pin, e)}
      >
        <MessageSquare/>
        <span>{pin.count}</span>
      </button>
    ))}
    {canAdd && hoverInfo && !composer && !popover && !selectionAnchor && (
      <button
        type="button"
        className="comment-hover-trigger"
        style={{ top: `${hoverInfo.top}px`, left: `${hoverInfo.left}px` }}
        title={hoverInfo.label}
        aria-label={hoverInfo.label}
        onClick={startBlockComment}
        onPointerLeave={e => {
          const related = e.relatedTarget;
          if (!related || !viewRef.current?.contains(related)) {
            hoverBlockRef.current = null;
            setHoverInfo(null);
          }
        }}
      >
        <MessageSquarePlus/>
      </button>
    )}
    {canAdd && selectionAnchor && !composer && !popover && (
      <button
        type="button"
        className="comment-selection-bar"
        style={{ top: `${selectionAnchor.barTop}px`, left: `${selectionAnchor.barLeft}px` }}
        onMouseDown={e => e.preventDefault()}
        onClick={startSelectionComment}
      >
        <MessageSquarePlus/>
        <span>评论 · {formatLineLabel(selectionAnchor.startLine, selectionAnchor.endLine)}</span>
      </button>
    )}
    {canAdd && composer && (
      <CommentComposer
        anchor={composer}
        mobile={mobile}
        onSubmit={handleSubmit}
        onCancel={() => setComposer(null)}
      />
    )}
    {popover && (
      <CommentPopover
        key={popover.session}
        popover={popover}
        comments={comments}
        mobile={mobile}
        onSwitchComment={switchPopoverComment}
        canEdit={canEdit}
        onUpdate={onUpdateComment}
        onDelete={onDeleteComment}
        onClose={closePopover}
        onOutsidePointerDown={handlePopoverOutsidePointerDown}
      />
    )}
  </div>;
}

function CommentCard({ comment, index, active, editable, onJump, onUpdate, onDelete }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.content);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editRef = useRef(null);

  useEffect(() => {
    if (editing) editRef.current?.focus();
  }, [editing]);

  async function saveEdit(e) {
    e?.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || busy) return;
    if (trimmed === comment.content) { setEditing(false); return; }
    setBusy(true);
    setError('');
    try {
      await onUpdate(comment.id, trimmed);
      setEditing(false);
    } catch (reason) {
      setError(reason.message || '保存评论失败。');
    } finally {
      setBusy(false);
    }
  }

  const preview = (comment.quote || comment.lineText || '').replace(/\s+/g, ' ').trim();

  return <article
    className={'comment-card' + (active ? ' active' : '')}
    data-comment-id={comment.id}
    onClick={e => {
      if (editing || e.target.closest('button, textarea, form')) return;
      onJump(comment);
    }}
  >
    <div className="comment-card-head">
      <button type="button" className="comment-line-btn" onClick={() => onJump(comment)} title="跳转到原文位置" disabled={!comment.startLine}>
        <span className="comment-index">#{index + 1}</span>
        <span>{formatLineLabel(comment.startLine, comment.endLine)}</span>
      </button>
      {editable && <div className="comment-card-actions">
        {!editing && (
          <IconButton label="编辑评论" onClick={() => { setDraft(comment.content); setEditing(true); }}>
            <Pencil/>
          </IconButton>
        )}
        <IconButton label="删除评论" className="delete-comment-btn" disabled={busy} onClick={() => onDelete(comment.id)}>
          <Trash2/>
        </IconButton>
      </div>}
    </div>
    {preview && <div className="comment-card-quote" title={preview}>{preview}</div>}
    {comment.authorName && <p className="comment-author">{comment.authorName}</p>}
    {editing && editable ? (
      <form className="comment-edit-form" onSubmit={saveEdit}>
        <textarea
          ref={editRef}
          rows={3}
          value={draft}
          disabled={busy}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              saveEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
            }
          }}
        />
        {error && <p className="composer-error" role="alert">{error}</p>}
        <div className="comment-edit-actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(false)}>取消</button>
          <button type="submit" className="primary" disabled={busy || !draft.trim()}>保存</button>
        </div>
      </form>
    ) : (
      <p className="comment-card-body">{comment.content}</p>
    )}
  </article>;
}

export function CommentsPanel({
  comments,
  activeCommentId,
  floating,
  close,
  onJump,
  onUpdate,
  onDelete,
  onSummarize,
  onClearAll,
  canAdd = true,
  canEdit = allowEdit,
  loading,
  error,
  onRetry,
  onAddDocument,
}) {
  const listRef = useRef(null);

  useEffect(() => {
    if (!activeCommentId || !listRef.current) return;
    const card = listRef.current.querySelector(`[data-comment-id="${CSS.escape(activeCommentId)}"]`);
    card?.scrollIntoView({ block: 'nearest' });
  }, [activeCommentId]);

  return <aside className={'comments-panel' + (floating ? ' floating' : '')} aria-label="文档评论">
    <div className="comments-panel-head">
      <h2>
        <MessageSquareText/>
        <span>文档评论</span>
        {comments.length > 0 && <span className="panel-count">{comments.length}</span>}
      </h2>
      <div>
        {onAddDocument && <IconButton label="添加全文评论" onClick={event => onAddDocument(event.currentTarget.getBoundingClientRect())}><MessageSquarePlus/></IconButton>}
        <IconButton label="关闭评论面板" onClick={close}><X/></IconButton>
      </div>
    </div>
    <div className="comments-panel-actions">
      <button type="button" className="primary comments-summary-btn" disabled={!comments.length} onClick={onSummarize}>
        <ScrollText/>
        <span>一键汇总</span>
      </button>
      <button type="button" className="secondary comments-clear-btn" disabled={!comments.length || !onClearAll} onClick={onClearAll}>
        <Trash2/>
        <span>一键清空</span>
      </button>
    </div>
    <div className="comments-list" ref={listRef}>
      {error ? <div className="comments-empty" role="alert"><pre>{error}</pre><button type="button" className="secondary" onClick={onRetry}>重试</button></div>
        : loading ? <div className="comments-empty" role="status">正在读取…</div>
        : comments.length ? (
        comments.map((comment, idx) => (
          <CommentCard
            key={comment.id}
            comment={comment}
            index={idx}
            active={comment.id === activeCommentId}
            editable={canEdit(comment)}
            onJump={onJump}
            onUpdate={onUpdate}
            onDelete={onDelete}
          />
        ))
      ) : (
        <div className="comments-empty">
          <MessageSquarePlus/>
          <p>当前文档还没有评论</p>
          {canAdd && <small>选中文档任意文字即可评论，或将鼠标移到任意段落、代码或文本行左侧点击评论图标。</small>}
        </div>
      )}
    </div>
  </aside>;
}

export function CommentSummaryDialog({ summary, count, autoCopied, close, onCopy, onClearAll }) {
  const [copied, setCopied] = useState(!!autoCopied);
  const timerRef = useRef(null);
  const areaRef = useRef(null);

  useEffect(() => () => clearTimeout(timerRef.current), []);
  useEffect(() => {
    setCopied(!!autoCopied);
    if (autoCopied) {
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2600);
    }
  }, [autoCopied, summary]);

  async function handleCopy() {
    if (await onCopy(summary)) {
      clearTimeout(timerRef.current);
      setCopied(true);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    }
  }

  return <Dialog label="评论汇总" className="comment-summary-dialog" close={close}>
    <div className="dialog-heading">
      <h2>评论汇总<span className="summary-count">共 {count} 条</span></h2>
      <IconButton label="关闭评论汇总" onClick={close}><X/></IconButton>
    </div>
    <p className="summary-note">
      {autoCopied ? '已自动汇总并复制到剪贴板，可直接粘贴发送。' : '已按文档行号顺序汇总全部评论，可点击下方按钮复制。'}
    </p>
    <textarea
      ref={areaRef}
      className="summary-textarea"
      readOnly
      value={summary}
    />
    <footer className="summary-footer">
      {onClearAll && <button type="button" className="secondary summary-clear-btn" onClick={onClearAll}>
        <Trash2/>
        <span>清空全部评论</span>
      </button>}
      <div className="summary-footer-right">
        <button type="button" className="secondary" onClick={close}>关闭</button>
        <button type="button" data-first className="primary" onClick={handleCopy}>
          {copied ? <Check/> : <Copy/>}
          <span>{copied ? '已复制' : '复制汇总文本'}</span>
        </button>
      </div>
    </footer>
  </Dialog>;
}
