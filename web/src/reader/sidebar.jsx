import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUp, Check, ChevronRight, ChevronsDownUp, Copy, Ellipsis, Eye, EyeOff, Folder, FolderOpen, FolderUp, History, LoaderCircle, LocateFixed, MinusCircle, Monitor, PanelLeft, Plus, RefreshCw, Search, Star, X } from 'lucide-react';
import { readerInboxPath, readerPath } from '../utils/appRoute';
import { DocIcon, IconButton } from './controls.jsx';
import { ancestors, directKey, disambiguateDirs, fileDirPath, fileFullPath, formatPath, isPathInside, parentDirOf, pathBaseName, pathSegments, useStored } from './data.js';
import readerIcon from './reader.svg';

const PAGE_SIZE = 160;
const MIN_SIDEBAR_WIDTH = 224;
const MAX_SIDEBAR_WIDTH = 640;
const MIN_WORKSPACE_WIDTH = 560;

export function SidebarFrame({ label, mobile, visible, hide, children }) {
  const { t } = useTranslation();
  const id = useId();
  const [savedWidth, setSavedWidth] = useStored('sidebarWidth', null);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [dragWidth, setDragWidth] = useState(null);
  const drag = useRef(null);
  const canResize = visible && !mobile;
  const maxWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, viewportWidth - MIN_WORKSPACE_WIDTH));
  const defaultWidth = Math.min(304, Math.max(252, viewportWidth * 0.195));
  const limitWidth = value => Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxWidth, value)));
  const width = limitWidth(dragWidth ?? (Number.isFinite(savedWidth) ? savedWidth : defaultWidth));
  const resizeLabel = t('reader.resizeSidebar');

  useEffect(() => {
    const update = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  useEffect(() => {
    if (canResize) return;
    drag.current = null;
    setDragWidth(null);
  }, [canResize]);

  function startResize(event) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, x: event.clientX, width };
    setDragWidth(width);
  }

  function resizeFromPointer(event) {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    const nextWidth = limitWidth(start.width + event.clientX - start.x);
    if (event.type === 'pointermove') {
      setDragWidth(nextWidth);
      return;
    }
    drag.current = null;
    setDragWidth(null);
    if (event.type === 'pointerup' && event.clientX !== start.x && nextWidth !== start.width) setSavedWidth(nextWidth);
  }

  function resizeFromKey(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let nextWidth;
    switch (event.key) {
      case 'ArrowLeft': nextWidth = limitWidth(width - 16); break;
      case 'ArrowRight': nextWidth = limitWidth(width + 16); break;
      case 'Home': nextWidth = MIN_SIDEBAR_WIDTH; break;
      case 'End': nextWidth = maxWidth; break;
      default: return;
    }
    event.preventDefault();
    if (nextWidth !== width) setSavedWidth(nextWidth);
  }

  return <aside id={id} className={`sidebar ${visible ? 'shown' : ''}`} aria-label={label} inert={!visible} style={{ '--side-size': `${width}px` }}>
    <div className="brand-row">
      <div className="brand"><img src={readerIcon} alt="" width="32" height="32"/>Reader</div>
      <IconButton label="收起侧边栏" onClick={hide}>{mobile ? <X/> : <PanelLeft/>}</IconButton>
    </div>
    {canResize && <div className="sidebar-resize" role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label={resizeLabel} title={resizeLabel} aria-controls={id} aria-valuemin={MIN_SIDEBAR_WIDTH} aria-valuemax={maxWidth}
      aria-valuenow={width} aria-valuetext={t('reader.sidebarWidth', { width })} data-dragging={dragWidth != null || undefined}
      onPointerDown={startResize} onPointerMove={resizeFromPointer} onPointerUp={resizeFromPointer}
      onPointerCancel={resizeFromPointer} onLostPointerCapture={resizeFromPointer} onKeyDown={resizeFromKey}/>}
    {children}
  </aside>;
}

export function ReaderSources({ active }) {
  const { t } = useTranslation();
  return <nav className="reader-sources" aria-label="Reader">
    <a href={readerPath} aria-current={active === 'files' ? 'page' : undefined}>{t('fileBrowser.files')}</a>
    <a href={readerInboxPath} aria-current={active === 'push' ? 'page' : undefined}>{t('pushMessages.title')}</a>
  </nav>;
}

function FileRows({ files, active, open }) {
  const selected = files.findIndex(file => file.key === active);
  const page = Math.max(0, Math.floor(selected / PAGE_SIZE)) * PAGE_SIZE;
  const [range, setRange] = useState({ start: page, end: page + PAGE_SIZE });
  useEffect(() => {
    if (selected >= 0 && (selected < range.start || selected >= range.end)) {
      setRange({ start: page, end: page + PAGE_SIZE });
    }
  }, [selected, page, range]);
  return <>
    {range.start > 0 && <button className="more-files" onClick={() => setRange({ ...range, start: range.start - PAGE_SIZE })}>显示前面的文件 ({range.start})</button>}
    {files.slice(range.start, range.end).map(file => <button key={file.key} className="file-name" title={file.path}
      aria-current={file.key === active ? 'page' : undefined} onClick={() => open(file.key)}>
      <DocIcon name={file.name}/><span>{file.name}</span>
    </button>)}
    {range.end < files.length && <button className="more-files" onClick={() => setRange({ ...range, end: range.end + PAGE_SIZE })}>显示更多文件 ({files.length - range.end})</button>}
  </>;
}

function Directory({ node, level, tree }) {
  const expanded = tree.expanded.has(node.key);
  const FolderIcon = expanded ? FolderOpen : Folder;
  const [show, setShow] = useState(false);
  const hint = level === 0 ? tree.hints.get(node.key) : '';
  const copied = !!node.path && tree.copiedDir === node.path;
  return <div className={`folder ${level === 0 ? 'root' : ''}`}>
    <div className="folder-line">
      <button className="folder-name" aria-expanded={expanded} title={node.path || node.name} onClick={() => tree.toggle(node.key)}>
        <ChevronRight className="caret"/><FolderIcon className="folder-icon"/><span>{node.name}</span>
        {hint && <small className="dir-hint">{hint}</small>}
      </button>
      <div className={`folder-actions ${level > 0 && !copied ? 'hover-actions' : ''}`}>
        {node.path && <IconButton label={copied ? '已复制目录路径' : `复制目录路径 ${node.name}`}
          className={copied ? 'dir-copy copied' : 'dir-copy'} onClick={() => tree.copy(node.path)}>
          {copied ? <Check/> : <Copy/>}
        </IconButton>}
        {level === 0 && <IconButton label={`管理目录 ${node.name}`} onClick={() => setShow(!show)} aria-expanded={show}><Ellipsis/></IconButton>}
      </div>
    </div>
    {show && <button className="remove-line" onClick={() => { setShow(false); tree.remove(node); }}><MinusCircle/>移除目录</button>}
    {expanded && <div className="branches">
      {node.error && <p className="tree-note error">{node.error}</p>}
      {node.truncated && <p className="tree-note">目录过大，未完全列出。可添加更小的子目录。</p>}
      {node.skipped > 0 && <p className="tree-note">{node.skipped} 个目录无法访问</p>}
      {!node.error && !node.count && !level && <p className="tree-note">没有可阅读的文件</p>}
      {node.dirs.map(dir => <Directory key={dir.key} node={dir} level={level + 1} tree={tree}/>)}
      {!!node.files.length && <FileRows files={node.files} active={tree.active} open={tree.open}/>}
    </div>}
  </div>;
}

function OpenedFileRows({ files, activePath, open }) {
  const selected = files.findIndex(item => item.path === activePath);
  const page = Math.max(0, Math.floor(selected / PAGE_SIZE)) * PAGE_SIZE;
  const [range, setRange] = useState({ start: page, end: page + PAGE_SIZE });
  useEffect(() => {
    setRange({ start: page, end: page + PAGE_SIZE });
  }, [files]);
  useEffect(() => {
    if (selected >= 0 && (selected < range.start || selected >= range.end)) {
      setRange({ start: page, end: page + PAGE_SIZE });
    }
  }, [selected, page, range]);
  return <>
    {range.start > 0 && <button type="button" className="more-files" onClick={() => setRange({ ...range, start: range.start - PAGE_SIZE })}>显示前面的文件 ({range.start})</button>}
    {files.slice(range.start, range.end).map(item => <button key={item.path} type="button" className="file-name" title={item.path}
      aria-current={item.path === activePath ? 'page' : undefined} onClick={() => open(directKey(item.path))}>
      <DocIcon name={item.name}/><span>{item.name}</span>
    </button>)}
    {range.end < files.length && <button type="button" className="more-files" onClick={() => setRange({ ...range, end: range.end + PAGE_SIZE })}>显示更多文件 ({files.length - range.end})</button>}
  </>;
}

function RootTrail({ dir, home, onJump }) {
  const ref = useRef(null);
  const parents = useMemo(() => pathSegments(dir, home).slice(0, -1), [dir, home]);
  useEffect(() => {
    if (ref.current) ref.current.scrollLeft = ref.current.scrollWidth;
  }, [dir]);
  if (!parents.length) return null;
  return <div className="root-trail" ref={ref} aria-label="目录层级路径">
    {parents.map((seg, i) => <span key={seg.path} className="dir-crumb">
      {i > 0 && <ChevronRight className="trail-sep"/>}
      <button type="button" title={`向上打开：${seg.path}`} onClick={() => onJump(seg.path)}>
        <span>{seg.name}</span>
      </button>
    </span>)}
  </div>;
}

function OpenedDirectory({ dirPath, level, ctx }) {
  const expanded = ctx.expanded.has(dirPath);
  const listing = ctx.cache[dirPath];
  const busy = !!ctx.loading[dirPath];
  const name = listing?.name || pathBaseName(dirPath);
  const parent = listing ? listing.parent : parentDirOf(dirPath);
  const FolderIcon = expanded ? FolderOpen : Folder;
  const ancestor = !expanded && ctx.activePath && isPathInside(ctx.activePath, dirPath);
  const hint = level === 0 ? ctx.hints.get('opened:' + dirPath) : '';
  const copied = ctx.copiedDir === dirPath;
  const [dirLimit, setDirLimit] = useState(PAGE_SIZE);
  useEffect(() => { setDirLimit(PAGE_SIZE); }, [listing?.dirs]);
  return <div className={`folder opened-folder ${level === 0 ? 'root' : ''}`} data-dir={dirPath}>
    <div className="folder-line">
      <button type="button" className="folder-name" aria-expanded={expanded} data-ancestor={ancestor ? 'true' : undefined}
        title={formatPath(dirPath, ctx.home)} onClick={() => ctx.toggle(dirPath)}>
        {busy && expanded ? <LoaderCircle className="dir-spin spin"/> : <ChevronRight className="caret"/>}
        <FolderIcon className="folder-icon"/>
        <span>{name}</span>
        {hint && <small className="dir-hint">{hint}</small>}
      </button>
      <div className={`folder-actions ${level > 0 && !copied ? 'hover-actions' : ''}`}>
        <IconButton label={copied ? '已复制目录路径' : `复制目录路径 ${name}`}
          className={copied ? 'dir-copy copied' : 'dir-copy'} onClick={() => ctx.copy(dirPath)}>
          {copied ? <Check/> : <Copy/>}
        </IconButton>
        {level === 0 && <>
          <IconButton label={parent ? `返回上一级：${formatPath(parent, ctx.home)}` : '已在根目录'} className="dir-promote"
            disabled={!parent || busy} onClick={() => ctx.promote(dirPath, parent)}>
            <ArrowUp/>
          </IconButton>
          <IconButton label={`移除目录 ${name}`} className="dir-remove" onClick={() => ctx.remove(dirPath)}>
            <X/>
          </IconButton>
        </>}
      </div>
    </div>
    {expanded && <div className="branches">
      {level === 0 && <RootTrail dir={dirPath} home={ctx.home} onJump={target => ctx.promote(dirPath, target)}/>}
      {listing?.error && <p className="tree-note error">{listing.error}</p>}
      {listing?.truncated && <p className="tree-note">目录项过多，仅显示部分内容。</p>}
      {!listing && busy && <p className="tree-note">正在读取目录…</p>}
      {listing && !listing.error && <>
        {listing.dirs.slice(0, dirLimit).map(item => <OpenedDirectory key={item.path} dirPath={item.path} level={level + 1} ctx={ctx}/>)}
        {dirLimit < listing.dirs.length && <button type="button" className="more-files" onClick={() => setDirLimit(dirLimit + PAGE_SIZE)}>显示更多目录 ({listing.dirs.length - dirLimit})</button>}
        {!!listing.files.length && <OpenedFileRows files={listing.files} activePath={ctx.activePath} open={ctx.open}/>}
        {!busy && !listing.dirs.length && !listing.files.length && <p className="tree-note">此目录下没有子目录或可阅读的文件</p>}
        {!busy && level === 0 && !!listing.dirs.length && !listing.files.length && <p className="tree-note">当前层没有可阅读文件，可展开子目录或返回上一级</p>}
      </>}
    </div>}
  </div>;
}

export const Sidebar = memo(function Sidebar({
  roots, active, activeFile, home, open, modal, hide, loading, refresh, mobile, visible,
  environments, environmentId, onEnvironmentChange, canReadPush,
  openedDirs, openedExpanded, dirCache, dirLoading, toggleOpenedDir, promoteDir, removeOpenedDir,
  openBrowseDir, collapseAllOpened, locateCurrent, locateTick, showHidden, toggleHidden, copyPath,
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useStored('folders', []);
  const [copiedDir, setCopiedDir] = useState('');
  const container = useRef(null);
  const defaultOpen = useRef(new Set());
  const scrolledTarget = useRef('');
  const copyTimer = useRef(null);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  async function handleCopyDir(dir) {
    if (!copyPath || !dir) return;
    if (await copyPath(dir)) {
      clearTimeout(copyTimer.current);
      setCopiedDir(dir);
      copyTimer.current = setTimeout(() => setCopiedDir(''), 1500);
    }
  }
  useEffect(() => {
    if (!roots.length) { defaultOpen.current = new Set(); setExpanded([]); return; }
    const added = roots.filter(r => !defaultOpen.current.has(r.id)).map(r => r.id);
    defaultOpen.current = new Set(roots.map(r => r.id));
    const libAncestors = activeFile && !activeFile.direct ? ancestors(active) : [];
    setExpanded(prev => [...new Set([...prev.filter(key => defaultOpen.current.has(key.split('/')[0])), ...added, ...libAncestors])]);
  }, [active, activeFile, roots]);
  useEffect(() => {
    if (!visible || !active) return;
    const token = `${active}#${locateTick}`;
    if (scrolledTarget.current === token) return;
    const animation = requestAnimationFrame(() => {
      const current = container.current?.querySelector('[aria-current="page"]');
      if (current) {
        current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        scrolledTarget.current = token;
      }
    });
    return () => cancelAnimationFrame(animation);
  }, [active, visible, locateTick, dirCache, expanded, openedExpanded]);

  const activePath = fileFullPath(activeFile);
  const activeDir = fileDirPath(activeFile);
  const hints = useMemo(() => disambiguateDirs([
    ...openedDirs.map(dir => ({ key: 'opened:' + dir, name: dirCache[dir]?.name || pathBaseName(dir), path: dir })),
    ...roots.map(root => ({ key: root.key, name: root.name, path: root.path })),
  ], home), [openedDirs, dirCache, roots, home]);
  const tree = {
    active, open, expanded: new Set(expanded), hints, copiedDir, copy: handleCopyDir, remove: root => modal({ type: 'remove', root }),
    toggle: key => setExpanded(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]),
  };
  const openedCtx = {
    activePath, open, home, cache: dirCache, loading: dirLoading, hints, copiedDir, copy: handleCopyDir,
    expanded: new Set(openedExpanded),
    toggle: toggleOpenedDir, promote: promoteDir, remove: removeOpenedDir,
  };
  const hasExpanded = expanded.length > 0 || openedExpanded.length > 0;
  const activeInOpened = !!(activePath && openedDirs.some(root => isPathInside(activePath, root)));
  function collapseAll() {
    setExpanded([]);
    collapseAllOpened();
  }
  return <SidebarFrame label="本地文库" visible={visible} mobile={mobile} hide={hide}>
    <div className="library-nav">
      {canReadPush && <ReaderSources active="files"/>}
      <div className="reader-environment">
        <Monitor/>
        <select aria-label="环境" value={environmentId} onChange={event => onEnvironmentChange(event.target.value)}>
          {!environments.some(item => item.id === environmentId) && <option value={environmentId} disabled>环境不可用</option>}
          {environments.map(item => <option key={item.id} value={item.id}>
            {item.id === 'local' ? '本机' : item.name}{item.status !== 'online' ? `（${item.status === 'offline' ? '离线' : '不可用'}）` : ''}
          </option>)}
        </select>
      </div>
      <button className="search-trigger" onClick={() => modal('search')}><Search/>{t('reader.search.title')}<kbd>⌘ K</kbd></button>
      <button className="shortcut" onClick={() => modal('recent')}><History/>最近阅读</button>
      <button className="shortcut" onClick={() => modal('stars')}><Star/>我的收藏</button>
    </div>
    <div className="tree-heading">
      <span>文件目录</span>
      {activeFile && (activeInOpened
        ? <IconButton label="定位当前文件" onClick={locateCurrent}><LocateFixed/></IconButton>
        : activeDir && <IconButton label="浏览当前文件所在目录" onClick={() => openBrowseDir(activeDir)}><FolderUp/></IconButton>)}
      {!!(openedDirs.length || roots.length) && <IconButton label={openedDirs.length ? (showHidden ? '隐藏点开头文件' : '显示隐藏文件') : t('reader.search.hidden')} className={showHidden ? 'on' : ''} aria-pressed={showHidden} onClick={toggleHidden}>
        {showHidden ? <Eye/> : <EyeOff/>}
      </IconButton>}
      <IconButton label="刷新目录和正文" onClick={refresh} disabled={loading}><RefreshCw className={loading ? 'spin' : ''}/></IconButton>
      <IconButton label="全部折叠" disabled={!hasExpanded} onClick={collapseAll}><ChevronsDownUp/></IconButton>
    </div>
    <nav className="tree" ref={container} aria-label="目录树">
      {openedDirs.map(dir => <OpenedDirectory key={dir} dirPath={dir} level={0} ctx={openedCtx}/>)}
      {!!openedDirs.length && !!roots.length && <div className="tree-divider" role="separator"/>}
      {roots.map(node => <Directory key={node.key} node={node} level={0} tree={tree}/>)}
      {!openedDirs.length && !roots.length && !loading && <p className="tree-note tree-empty">{t('reader.noDirectories')}</p>}
    </nav>
    <div className="side-footer">
      <button className="add-directory" onClick={() => modal('add')}><Plus/>添加目录</button>
    </div>
  </SidebarFrame>;
});
