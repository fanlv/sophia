import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, List, X } from 'lucide-react';
import { IconButton } from './controls.jsx';
import { useReaderScope } from './data.js';

function slug(label) {
  return label.normalize('NFKC').trim().toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/[\s-]+/g, '-').replace(/^-|-$/g, '');
}

export function useReading(view, key, anchor, notify, { persist = true, sourceLine, documentText } = {}) {
  const { load, save } = useReaderScope();
  const [sections, setSections] = useState([]);
  const [current, setCurrent] = useState(0);
  const [progress, setProgress] = useState(0);
  const jump = useRef(() => {});
  const transientPositions = useRef(new Map());
  useLayoutEffect(() => {
    const box = view.current;
    const article = box?.querySelector('.article');
    if (!article || !key) { setSections([]); setProgress(0); jump.current = () => {}; return; }
    const liveHeadings = () => [...article.querySelectorAll('.prose :is(h1,h2,h3,h4,h5,h6):not(.sr-only)')];
    const headings = liveHeadings();
    const seen = new Set();
    const levels = headings.map(el => +el.tagName[1]);
    const base = levels.reduce((a, b) => Math.min(a, b), 6);
    const rows = headings.map((el, index) => {
      const label = el.textContent.trim();
      const name = slug(label) || 'section';
      let id = name, i = 1;
      while (seen.has(id)) id = `${name}-${i++}`;
      seen.add(id);
      return { label, id, indent: Math.min(3, levels[index] - base) };
    });
    setSections(rows);
    const top = el => el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    let offsets = [];
    let frame, restoreFrame, timer;
    const storageKey = 'scroll.' + key;
    const saved = persist ? load(storageKey, 0) : transientPositions.current.get(key) ?? 0;
    // React may have replaced the article with a loader before cleanup runs.
    // Keep the last observed offset instead of measuring the shrunken container.
    let lastY = saved;
    function measure() { offsets = liveHeadings().map(top); }
    function update() {
      const max = box.scrollHeight - box.clientHeight;
      const y = box.scrollTop;
      const end = max > 0 && y >= max - 2;
      const index = offsets.findIndex(offset => offset > y + 80);
      setCurrent(end || index < 0 ? offsets.length - 1 : Math.max(0, index - 1));
      setProgress(max > 0 ? Math.max(0, Math.min(100, Math.round(100 * y / max))) : 100);
    }
    function target(anchor) {
      const index = rows.findIndex(row => row.id === anchor || row.label === anchor || row.id === slug(anchor));
      const heading = index >= 0 ? liveHeadings()[index] : null;
      if (heading) return top(heading) - 32;
      const other = document.getElementById(anchor);
      if (other && article.contains(other)) return top(other) - 32;
      if (slug(article.querySelector('h1')?.textContent || '') === slug(anchor) || !anchor) return 0;
      return null;
    }
    jump.current = (id, smooth = true) => {
      const y = target(id);
      if (y === null) { notify('没有找到这个章节。'); return false; }
      if (smooth) cancelRestore();
      box.scrollTo({ top: y, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' });
      return true;
    };
    let waiting = [...article.querySelectorAll('img')].filter(img => !img.complete);
    let listeningLayout = article.querySelectorAll('[data-mermaid="pending"]').length > 0;
    const settle = () => {
      const sourceTarget = sourceLine && article.querySelector(`.literal-line[data-line-start="${sourceLine}"]`);
      if (sourceTarget) box.scrollTop = top(sourceTarget) - 32;
      else if (anchor) jump.current(anchor, false);
      else box.scrollTop = saved;
      lastY = box.scrollTop;
      measure(); update();
    };
    function done() {
      waiting = waiting.filter(img => !img.complete);
      const pending = article.querySelectorAll('[data-mermaid="pending"]').length > 0;
      if (!waiting.length && !pending) {
        cancelRestore();
        restoreFrame = requestAnimationFrame(settle);
      }
    }
    function cancelRestore() {
      cancelAnimationFrame(restoreFrame);
      for (const img of waiting) { img.removeEventListener('load', done); img.removeEventListener('error', done); }
      waiting = [];
      if (listeningLayout) { article.removeEventListener('reader:layout', done); listeningLayout = false; }
    }
    for (const img of waiting) { img.addEventListener('load', done); img.addEventListener('error', done); }
    if (listeningLayout) article.addEventListener('reader:layout', done);
    // The outline changes the article's available width when it first appears.
    restoreFrame = requestAnimationFrame(settle);
    const observer = new ResizeObserver(() => { measure(); update(); });
    observer.observe(article); observer.observe(box);
    const savePosition = () => {
      if (persist) save(storageKey, Math.round(lastY));
      else transientPositions.current.set(key, Math.round(lastY));
    };
    function scroll() {
      lastY = box.scrollTop;
      cancelAnimationFrame(frame); frame = requestAnimationFrame(update);
      clearTimeout(timer); timer = setTimeout(savePosition, 180);
    }
    box.addEventListener('scroll', scroll, { passive: true });
    box.addEventListener('wheel', cancelRestore, { passive: true });
    box.addEventListener('touchstart', cancelRestore, { passive: true });
    window.addEventListener('pagehide', savePosition);
    return () => {
      cancelRestore(); observer.disconnect(); cancelAnimationFrame(frame); clearTimeout(timer);
      box.removeEventListener('scroll', scroll); box.removeEventListener('wheel', cancelRestore);
      box.removeEventListener('touchstart', cancelRestore); window.removeEventListener('pagehide', savePosition);
      savePosition();
    };
  }, [key, anchor, load, save, notify, view, persist, sourceLine, documentText]);
  return { sections, current, progress, jump };
}

export function Outline({ sections, current, progress, jump, floating, close, select }) {
  const list = useRef(null);
  useLayoutEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  const go = id => { (select || jump.current)(id); close(); };
  return <aside className={'outline' + (floating ? ' floating' : '')} aria-label="文章大纲">
    <h2><List/>文章大纲{floating && <IconButton label="关闭大纲" onClick={close}><X/></IconButton>}</h2>
    <nav ref={list}>{sections.map(({ id, label, indent }, i) =>
      <button key={id} title={label} aria-current={i === current ? 'location' : undefined} style={{ '--depth': indent }} onClick={() => go(id)}>{label || '无标题'}</button>)}</nav>
    <div className="progress-box">
      <div><span>阅读进度</span><span>{progress}%</span></div>
      <progress aria-label="阅读进度" max="100" value={progress}/>
      <button className="to-top" onClick={() => go('')}><ArrowUp/>回到顶部</button>
    </div>
  </aside>;
}
