import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowDown, Check, ChevronRight, CornerDownLeft, File, FileText, FolderOpen, History, LoaderCircle, Search, Star, X } from 'lucide-react';
import { DIRECT_PREFIX, formatPath, isDirectKey, isPlain, looksLikePath, makeDirectFile, query, useReaderScope } from './data.js';

export function IconButton({ label, children, className = '', ...rest }) {
  return <button type="button" className={`icon-btn ${className}`} title={label} aria-label={label} {...rest}>{children}</button>;
}
export function DocIcon({ name }) {
  return isPlain(name) ? <FileText className="plain-icon"/> : <File className="md-icon"/>;
}
export function Dialog({ label, className = '', close, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const element = ref.current;
    element.showModal();
    element.querySelector('[data-first]')?.focus();
    return () => element.close();
  }, []);
  return <dialog ref={ref} aria-label={label} className={className}
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="dialog-inner">{children}</div>
  </dialog>;
}

export function DirectoryDialog({ root, close, change }) {
  const { api } = useReaderScope();
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listing, setListing] = useState(null);
  const title = root ? '移除目录' : '添加目录';
  async function browse(directory) {
    setBusy(true); setError('');
    try {
      const result = await api('fs/list?' + new URLSearchParams({ path: directory }));
      setListing(result);
      setPath(result.dir);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  async function submit() {
    setBusy(true); setError('');
    try {
      const catalog = root
        ? await api('library?' + query(root.id), { method: 'DELETE' })
        : await api('library', { method: 'POST', body: JSON.stringify({ path }) });
      change(catalog, root ? null : catalog.roots[0].id);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <Dialog label={title} className="dir-dialog" close={() => !busy && close()}>
    <div className="dialog-heading"><h2>{title}</h2><IconButton label="关闭" disabled={busy} onClick={close}><X/></IconButton></div>
    <form onSubmit={e => { e.preventDefault(); if (!busy) submit(); }}>
      {root ? <><p>从文库中移除「{root.name}」？磁盘中的目录和文件都会保留。</p><code className="path-preview">{root.path}</code></> : <>
        <p>选择当前环境中的文件夹，阅读其中及子目录下的 Markdown 和文本文件。原文件只读。</p>
        <label htmlFor="directory">目录路径</label>
        <div className="path-entry"><input id="directory" data-first value={path} placeholder="~/Documents/Notes" autoComplete="off" autoCapitalize="none" spellCheck="false" disabled={busy} onChange={e => { setPath(e.target.value); setError(''); }}/>
          <button type="button" className="secondary" disabled={busy} onClick={() => listing ? setListing(null) : browse(path)}><FolderOpen/>{listing ? '收起浏览' : '浏览…'}</button>
        </div>
        {listing && <div className="reader-directory-picker">
          <code className="path-preview">{listing.dir}</code>
          <div className="find-list" aria-label="选择目录">
            {listing.parent && <button type="button" disabled={busy} onClick={() => browse(listing.parent)}><ArrowUp/><span>上一级</span></button>}
            {listing.dirs.map(dir => <button key={dir.path} type="button" disabled={busy} onClick={() => browse(dir.path)}><FolderOpen/><span>{dir.name}</span></button>)}
          </div>
        </div>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      <footer><button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>
        <button className={root ? 'danger' : 'primary'} disabled={busy || (!root && !path.trim())}>{busy && <LoaderCircle className="spin"/>}{title}</button>
      </footer>
    </form>
  </Dialog>;
}

const views = {
  recent: { icon: History, title: '最近阅读', empty: '还没有阅读记录' },
  stars: { icon: Star, title: '我的收藏', empty: '点文章右上角的星标，把文件收藏到这里。' },
  search: { icon: Search, title: '搜索文件', empty: '文库里还没有文件' },
};
export function Finder({ mode, files, recent, stars, open, openPath, close, active, home }) {
  const [term, setTerm] = useState('');
  const [selected, setSelected] = useState(0);
  const [pathBusy, setPathBusy] = useState(false);
  const [pathError, setPathError] = useState('');
  const { title, empty, icon: Icon } = views[mode];
  const keys = mode === 'recent' ? recent : mode === 'stars' ? stars : files.keys();
  const filter = term.toLowerCase().trim().split(/\s+/);
  const matches = [];
  if (mode === 'search' && openPath && looksLikePath(term)) {
    matches.push({ key: '__direct_open__', directInput: term.trim(), name: '打开路径', subtitle: term.trim() });
  }
  for (const key of keys) {
    const file = files.get(key) || (isDirectKey(key) ? makeDirectFile(key.slice(DIRECT_PREFIX.length)) : null);
    if (!file) continue;
    const text = (file.direct ? file.fullPath : file.root.name + '/' + file.path).toLowerCase();
    if (filter.every(t => text.includes(t))) matches.push(file);
    if (matches.length >= 200) break;
  }
  const list = useRef(null);
  useEffect(() => { list.current?.children[selected]?.scrollIntoView({ block: 'nearest' }); }, [selected, term]);
  async function activate(item) {
    if (!item || pathBusy) return;
    if (item.directInput) {
      setPathBusy(true); setPathError('');
      const err = await openPath(item.directInput);
      setPathBusy(false);
      if (err) setPathError(err);
      return;
    }
    open(item.key);
  }
  const move = e => {
    if (e.nativeEvent.isComposing || !matches.length) return;
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      setSelected((selected + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
    } else if (e.key === 'Enter' && matches[selected]) { e.preventDefault(); activate(matches[selected]); }
  };
  return <Dialog label={title} className="finder" close={close}>
    <div className="find-bar"><Icon/><input data-first aria-label={title} placeholder={mode === 'search' ? '输入文件名，或粘贴本地文件路径…' : title + ' · 输入关键词筛选'} value={term} onChange={e => { setTerm(e.target.value); setSelected(0); setPathError(''); }} onKeyDown={move}/><button onClick={close} className="esc">Esc</button></div>
    {pathError && <p className="find-error" role="alert">{pathError}</p>}
    <div className="find-list" ref={list}>
      {matches.map((file, i) => <button key={file.key} className={i === selected ? 'chosen' : ''} onClick={() => activate(file)} onMouseMove={() => setSelected(i)}>
        {file.directInput ? (pathBusy ? <LoaderCircle className="spin"/> : <FolderOpen/>) : <DocIcon name={file.name}/>}
        <span><strong>{file.name}</strong><small dir="auto">{file.directInput ? file.subtitle : file.direct ? formatPath(file.dir, home) : `${file.root.name} / ${file.path}`}</small></span>
        {file.key === active ? <Check/> : <ChevronRight/>}
      </button>)}
      {!matches.length && <p>{term ? '没有匹配的文件，试试其他关键词。' : empty}</p>}
    </div>
    <footer><span>{title}{matches.length >= 200 ? ' · 前 200 项' : ''}</span><span><ArrowUp/><ArrowDown/>选择<CornerDownLeft/>打开</span></footer>
  </Dialog>;
}
