import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, FileWarning, FolderOpen, LoaderCircle, Plus, X } from 'lucide-react';
import { createFileShare, getFileShare, revokeFileShare } from '../api/fileShare';
import { DIRECT_PREFIX, dirAncestors, directKey, fileFullPath, flatten, isDirectKey, isPathInside, makeDirectFile, makeTree, pathBaseName, query, useMatches, useReaderScope, useStored } from './data.js';
import { DirectoryDialog, Finder } from './controls.jsx';
import { Sidebar } from './sidebar.jsx';
import { Toolbar, defaultPrefs } from './toolbar.jsx';
import { Article } from './article.jsx';
import { ArticleCommentsOverlay, CommentSummaryDialog, CommentsPanel } from './comments.jsx';
import { formatCommentsSummary, formatLineLabel } from './comments-core.js';
import { ThemeContext } from './mermaid.jsx';
import { Outline, useReading } from './outline.jsx';
import { ShareActions } from './ShareActions.jsx';

export function Reader({ environments, environmentId, onEnvironmentChange, canReadPush, canShare }) {
  const { api, load } = useReaderScope();
  const mobile = useMatches('(max-width: 820px)');
  const compact = useMatches('(max-width: 1120px)');
  const [roots, setRoots] = useState([]);
  const [home, setHome] = useState('');
  const [openedDirs, setOpenedDirs] = useState([]);
  const [openedExpanded, setOpenedExpanded] = useStored('openedFolders', []);
  const [dirCache, setDirCache] = useState({});
  const [dirLoading, setDirLoading] = useState({});
  const [locateTick, setLocateTick] = useState(0);
  const [showHidden, setShowHidden] = useStored('showHidden', false);
  const [loading, setLoading] = useState(true);
  const [issue, setIssue] = useState('');
  const [modal, setModal] = useState('');
  const [draw, setDraw] = useState('');
  const [focus, setFocus] = useState(false);
  const [collapsed, setCollapsed] = useStored('collapsed', false);
  const [prefs, setPrefs] = useStored('prefs', defaultPrefs);
  const [recent, setRecent] = useStored('recent', []);
  const [stars, setStars] = useStored('stars', []);
  const [cursor, setCursor] = useState({ key: '', anchor: '', past: [], future: [] });
  const [source, setSource] = useState(false);
  const [documentData, setDocumentData] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [comments, setComments] = useState([]);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [activeCommentId, setActiveCommentId] = useState('');
  const [summaryModal, setSummaryModal] = useState(null);
  const [toastInfo, setToastInfo] = useState(null);
  const toast = useRef(null);
  const view = useRef(null);
  const commentJump = useRef(() => {});
  const scan = useRef(null);
  const opening = useRef(null);
  const openedDirsLifetime = useRef(null);
  const openedDirsQueue = useRef(Promise.resolve());
  const dirReqs = useRef(new Map());
  const prefetched = useRef({ key: '', tick: -1 });
  const initialUrlPath = useRef(new URLSearchParams(window.location.search).get('path') || '');
  const activeRef = useRef('');
  const openedDirsRef = useRef(openedDirs);
  const openedExpandedRef = useRef(openedExpanded);
  const dirCacheRef = useRef(dirCache);
  dirCacheRef.current = dirCache;
  const showHiddenRef = useRef(showHidden);
  showHiddenRef.current = showHidden;
  const files = useMemo(() => flatten(roots), [roots]);
  const filesRef = useRef(files);
  filesRef.current = files;
  const fullPathToLibKey = useMemo(() => {
    const map = new Map();
    for (const item of files.values()) map.set(fileFullPath(item), item.key);
    return map;
  }, [files]);
  const fullPathToLibKeyRef = useRef(fullPathToLibKey);
  fullPathToLibKeyRef.current = fullPathToLibKey;
  const searchableFiles = useMemo(() => {
    const map = new Map(files);
    for (const [dirPath, listing] of Object.entries(dirCache)) {
      if (!listing?.files?.length) continue;
      if (!openedDirs.some(root => isPathInside(dirPath, root))) continue;
      for (const item of listing.files) {
        if (fullPathToLibKey.has(item.path)) continue;
        const direct = makeDirectFile(item.path);
        if (!map.has(direct.key)) map.set(direct.key, direct);
      }
    }
    return map;
  }, [files, fullPathToLibKey, dirCache, openedDirs]);
  const anyDirLoading = Object.keys(dirLoading).length > 0;
  const active = cursor.key;
  activeRef.current = active;
  const file = useMemo(() => {
    if (!active) return null;
    return files.get(active) || (isDirectKey(active) ? makeDirectFile(active.slice(DIRECT_PREFIX.length)) : null);
  }, [files, active]);
  const activeFilePath = useMemo(() => fileFullPath(file), [file]);
  const activeFilePathRef = useRef(activeFilePath);
  activeFilePathRef.current = activeFilePath;
  const fileShare = useMemo(() => {
    const target = { path: activeFilePath, environmentId };
    return {
      lookup: signal => getFileShare(target, signal),
      create: signal => createFileShare(target, signal),
      revoke: revokeFileShare,
    };
  }, [activeFilePath, environmentId]);
  const star = stars.includes(active);
  const sidebar = !focus && (mobile ? draw === 'sidebar' : !collapsed);
  const floating = compact || focus;
  const showCommentsPanel = !!file && (floating ? draw === 'comments' : commentsOpen);
  const data = file && (file.direct
    ? documentData?.key === file.key && documentData?.tick === reloadTick
    : documentData?.file === file) ? documentData : null;
  const notify = useCallback((text, options = null) => {
    clearTimeout(toast.current);
    const duration = options?.duration || 2400;
    setToastInfo(text ? { text, actionLabel: options?.actionLabel || '', onAction: options?.onAction || null } : null);
    if (text) toast.current = setTimeout(() => setToastInfo(null), duration);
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
  const readingKey = data && !data.error ? active + (source ? ':source' : '') : '';
  const reading = useReading(view, readingKey, source ? '' : cursor.anchor, notify);
  const toc = reading.sections.length > 0;

  const expandDirs = useCallback(dirs => {
    openedExpandedRef.current = dirs;
    setOpenedExpanded(dirs);
  }, []);

  const applyOpenedDirs = useCallback(next => {
    const previous = openedDirsRef.current;
    if (previous.length === next.length && previous.every((dir, i) => dir === next[i])) return false;
    openedDirsRef.current = next;
    setOpenedDirs(next);
    const covered = path => next.some(dir => isPathInside(path, dir));
    const removed = previous.filter(dir => !covered(dir));
    if (removed.length) {
      const keep = path => !removed.some(dir => isPathInside(path, dir)) || covered(path);
      for (const [path, controller] of dirReqs.current) {
        if (keep(path)) continue;
        controller.abort();
        dirReqs.current.delete(path);
      }
      expandDirs(openedExpandedRef.current.filter(keep));
      setDirLoading(prev => Object.fromEntries(Object.entries(prev).filter(([path]) => keep(path))));
      setDirCache(prev => {
        const cache = Object.fromEntries(Object.entries(prev).filter(([path]) => keep(path)));
        dirCacheRef.current = cache;
        return cache;
      });
    }
    return true;
  }, [expandDirs]);

  const requestOpenedDirs = useCallback((endpoint = 'opened-dirs', options = {}) => {
    const signal = openedDirsLifetime.current?.signal;
    if (!signal || signal.aborted) return Promise.resolve(null);
    // Apply snapshots in request order, including reads triggered by focus or refresh.
    const request = openedDirsQueue.current.then(async () => {
      if (signal.aborted) return null;
      try {
        let result = await api(endpoint, { ...options, signal });
        if (signal.aborted) return null;
        if (!options.method && result.openedDirs === null) {
          const legacy = load('openedDirs', []);
          const paths = Array.isArray(legacy) ? legacy.filter(path => typeof path === 'string') : [];
          if (paths.length) {
            result = await api('opened-dirs', { method: 'PUT', body: JSON.stringify({ paths }), signal });
          }
        }
        if (signal.aborted) return null;
        return { ...result, changed: applyOpenedDirs(result.openedDirs ?? []) };
      } catch (e) {
        if (signal.aborted) return null;
        throw e;
      }
    });
    openedDirsQueue.current = request.catch(() => {});
    return request;
  }, [api, load, applyOpenedDirs]);

  const loadDir = useCallback(async (dirPath, { hidden = showHiddenRef.current, silent = false } = {}) => {
    if (!dirPath) return null;
    dirReqs.current.get(dirPath)?.abort();
    const controller = new AbortController();
    dirReqs.current.set(dirPath, controller);
    setDirLoading(prev => prev[dirPath] ? prev : { ...prev, [dirPath]: true });
    try {
      const qs = new URLSearchParams({ path: dirPath, hidden: hidden ? '1' : '0' }).toString();
      const listing = await api('fs/list?' + qs, { signal: controller.signal });
      if (controller.signal.aborted) return null;
      if (listing.home) setHome(listing.home);
      setDirCache(prev => {
        const next = { ...prev, [dirPath]: listing };
        dirCacheRef.current = next;
        return next;
      });
      return listing;
    } catch (e) {
      if (controller.signal.aborted) return null;
      setDirCache(prev => {
        const existing = prev[dirPath] || { dir: dirPath, name: pathBaseName(dirPath), parent: null, dirs: [], files: [] };
        const next = { ...prev, [dirPath]: { ...existing, error: e.message } };
        dirCacheRef.current = next;
        return next;
      });
      if (!silent) notify(e.message);
      return null;
    } finally {
      if (dirReqs.current.get(dirPath) === controller) dirReqs.current.delete(dirPath);
      if (!controller.signal.aborted) {
        setDirLoading(prev => {
          if (!prev[dirPath]) return prev;
          const next = { ...prev };
          delete next[dirPath];
          return next;
        });
      }
    }
  }, [api, notify]);

  const reloadOpenedDirs = useCallback(async ({ hidden = showHiddenRef.current, notifyDone = false } = {}) => {
    const list = openedDirsRef.current;
    if (!list.length) return;
    const targets = new Set(list);
    for (const dirPath of openedExpandedRef.current) {
      if (list.some(root => isPathInside(dirPath, root))) targets.add(dirPath);
    }
    await Promise.all([...targets].map(dirPath => loadDir(dirPath, { hidden, silent: true })));
    if (notifyDone) notify('目录已刷新');
  }, [loadDir, notify]);

  const expandOpenedPath = useCallback((targetDir, { preloaded = null, hidden = showHiddenRef.current } = {}) => {
    const root = openedDirsRef.current.find(dir => isPathInside(targetDir, dir));
    if (!root) return;
    if (preloaded) {
      dirCacheRef.current = { ...dirCacheRef.current, [targetDir]: preloaded };
      setDirCache(prev => ({ ...prev, [targetDir]: preloaded }));
    }
    const chain = dirAncestors(root, targetDir);
    expandDirs([...new Set([...openedExpandedRef.current, ...chain])]);
    for (const dirPath of chain) {
      if (dirPath === targetDir && preloaded) continue;
      if (!dirCacheRef.current[dirPath] || dirCacheRef.current[dirPath].error) {
        loadDir(dirPath, { hidden, silent: true });
      }
    }
  }, [loadDir, expandDirs]);

  const ensureOpenedDir = useCallback(async (targetDir, { explicit = false, ...options } = {}) => {
    if (explicit || !openedDirsRef.current.some(dir => isPathInside(targetDir, dir))) {
      const result = await requestOpenedDirs('opened-dirs', { method: 'POST', body: JSON.stringify({ path: targetDir }) });
      if (!result) return false;
      targetDir = result.path;
    }
    expandOpenedPath(targetDir, options);
    return true;
  }, [requestOpenedDirs, expandOpenedPath]);

  const browseDir = useCallback(dir => {
    ensureOpenedDir(dir).catch(e => notify(e.message));
  }, [ensureOpenedDir, notify]);

  const toggleOpenedDir = useCallback(dirPath => {
    const isOpen = openedExpandedRef.current.includes(dirPath);
    if (isOpen) {
      expandDirs(openedExpandedRef.current.filter(p => p !== dirPath));
      return;
    }
    expandDirs([...openedExpandedRef.current, dirPath]);
    if (!dirCacheRef.current[dirPath] || dirCacheRef.current[dirPath].error) {
      loadDir(dirPath);
    }
  }, [loadDir, expandDirs]);

  const promoteDir = useCallback(async (oldRootDir, parent) => {
    if (!parent || parent === oldRootDir || !isPathInside(oldRootDir, parent)) return;
    if (!await loadDir(parent) || !openedDirsRef.current.includes(oldRootDir)) return;
    try {
      const result = await requestOpenedDirs('opened-dirs', {
        method: 'POST', body: JSON.stringify({ path: parent, replaces: oldRootDir }),
      });
      if (result) expandOpenedPath(oldRootDir);
    } catch (e) {
      notify(e.message);
    }
  }, [loadDir, requestOpenedDirs, expandOpenedPath, notify]);

  const removeOpenedDir = useCallback(async rootDir => {
    const endpoint = 'opened-dirs?' + new URLSearchParams({ path: rootDir });
    try {
      if (!await requestOpenedDirs(endpoint, { method: 'DELETE' })) return;
    } catch (e) {
      notify(e.message);
      return;
    }
    const remaining = openedDirsRef.current;
    const stillCovered = p => remaining.some(r => isPathInside(p, r));
    notify(`已移除目录「${pathBaseName(rootDir)}」，原文件未改动`);
    const curKey = activeRef.current;
    if (isDirectKey(curKey)) {
      const curPath = curKey.slice(DIRECT_PREFIX.length);
      if (isPathInside(curPath, rootDir) && !stillCovered(curPath)) {
        const libFiles = filesRef.current;
        const isUsable = k => isDirectKey(k)
          ? stillCovered(k.slice(DIRECT_PREFIX.length))
          : libFiles.has(k);
        const fromRecent = load('recent', []).find(k => k !== curKey && isUsable(k));
        let fromOpened = '';
        if (!fromRecent) {
          for (const dir of remaining) {
            const first = dirCacheRef.current[dir]?.files?.[0];
            if (first) { fromOpened = directKey(first.path); break; }
          }
        }
        const fallback = fromRecent || fromOpened || libFiles.keys().next().value || '';
        const keepHistory = k => !isDirectKey(k) || !isPathInside(k.slice(DIRECT_PREFIX.length), rootDir) || stillCovered(k.slice(DIRECT_PREFIX.length));
        setSource(false);
        setCursor(prev => ({
          key: fallback,
          anchor: '',
          past: prev.past.filter(keepHistory),
          future: prev.future.filter(keepHistory),
        }));
      }
    }
  }, [requestOpenedDirs, load, notify]);

  const openDirectPath = useCallback(async (rawInput, { silentToast = false } = {}) => {
    opening.current?.abort();
    const controller = new AbortController();
    opening.current = controller;
    try {
      const result = await api('fs/open', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ path: rawInput, showHidden: showHiddenRef.current }),
      });
      if (controller.signal.aborted) return '';
      if (result.listing?.home) setHome(result.listing.home);
      const nextHidden = result.showHidden || showHiddenRef.current;
      if (result.showHidden && !showHiddenRef.current) {
        showHiddenRef.current = true;
        setShowHidden(true);
      }
      const libraryKey = result.kind === 'file' && fullPathToLibKeyRef.current.get(result.path);
      const inLibrary = libraryKey && !openedDirsRef.current.some(root => isPathInside(result.path, root));
      if (!inLibrary && !await ensureOpenedDir(result.dir, { explicit: true, preloaded: result.listing, hidden: nextHidden })) return '';
      if (controller.signal.aborted) return '';
      setModal(''); setSource(false); setFocus(false);
      if (!mobile) setCollapsed(false);
      if (result.kind === 'file') {
        if (inLibrary) {
          setDraw('');
          setLocateTick(t => t + 1);
          setCursor(prev => prev.key === libraryKey
            ? { ...prev, anchor: '' }
            : { key: libraryKey, anchor: '', past: prev.key ? [...prev.past.slice(-99), prev.key] : [], future: [] });
          return '';
        }
        if (result.showHidden) reloadOpenedDirs({ hidden: true });
        const nextFile = makeDirectFile(result.path);
        prefetched.current = { key: nextFile.key, tick: reloadTick };
        setDocumentData({ ...result.file, file: nextFile, key: nextFile.key, tick: reloadTick });
        setRecent(prev => [nextFile.key, ...prev.filter(k => k !== nextFile.key)].slice(0, 100));
        setDraw('');
        setLocateTick(t => t + 1);
        document.title = `${nextFile.name} · Reader`;
        setCursor(prev => prev.key === nextFile.key
          ? { ...prev, anchor: '' }
          : { key: nextFile.key, anchor: '', past: prev.key ? [...prev.past.slice(-99), prev.key] : [], future: [] });
      } else {
        const pick = result.listing.files.find(item => /^readme\.md$/i.test(item.name)) || result.listing.files[0];
        if (pick) {
          const nextKey = directKey(pick.path);
          setDraw('');
          setLocateTick(t => t + 1);
          setCursor(prev => prev.key === nextKey
            ? { ...prev, anchor: '' }
            : { key: nextKey, anchor: '', past: prev.key ? [...prev.past.slice(-99), prev.key] : [], future: [] });
        } else if (!silentToast) {
          notify(`已打开目录「${result.name}」，请选择子目录或文件`);
        }
      }
      return '';
    } catch (e) {
      return controller.signal.aborted ? '' : e.message || '无法打开该路径。';
    }
  }, [api, mobile, reloadTick, ensureOpenedDir, reloadOpenedDirs, notify]);

  const rescan = useCallback(async (catalog, addedId) => {
    setModal(''); setIssue(''); setLoading(true);
    scan.current?.abort();
    const controller = new AbortController();
    scan.current = controller;
    const signal = controller.signal;
    try {
      const [info] = await Promise.all([catalog || api('library', { signal }), requestOpenedDirs()]);
      if (signal.aborted) return;
      if (info.home) setHome(info.home);
      const trees = await Promise.all(info.roots.map(async root => {
        try { return makeTree(root, await api('index?' + query(root.id), { signal })); }
        catch (e) { return makeTree(root, { files: [], error: e.message }); }
      }));
      if (signal.aborted) return;
      const next = flatten(trees);
      const inOpened = k => isDirectKey(k) && openedDirsRef.current.some(root => isPathInside(k.slice(DIRECT_PREFIX.length), root));
      const hasKey = k => inOpened(k) || next.has(k);
      const last = load('recent', [])[0] || '';
      const first = [...next.values()].find(item => item.root.id === addedId);
      setRoots(trees);
      if (!catalog) reloadOpenedDirs();
      const pendingUrlPath = !addedId && !catalog ? initialUrlPath.current : '';
      if (pendingUrlPath) initialUrlPath.current = '';
      let openedDirectFromUrl = false;
      if (pendingUrlPath) {
        const err = await openDirectPath(pendingUrlPath);
        if (signal.aborted) return;
        if (!err) openedDirectFromUrl = true;
        else notify(err);
      }
      if (!openedDirectFromUrl) {
        const resolvedKey = first?.key || [activeRef.current, last].find(hasKey) || next.keys().next().value || '';
        setCursor(prev => {
          const key = first?.key || [prev.key, last].find(hasKey) || next.keys().next().value || '';
          return { key, anchor: '', past: prev.past.filter(hasKey), future: prev.future.filter(hasKey) };
        });
        if (!addedId && isDirectKey(resolvedKey)) {
          expandOpenedPath(makeDirectFile(resolvedKey.slice(DIRECT_PREFIX.length)).dir);
        }
      }
      const keep = k => isDirectKey(k) || info.roots.some(r => k.startsWith(r.id + '/'));
      setStars(prev => prev.filter(keep)); setRecent(prev => prev.filter(keep));
      if (addedId) {
        const count = trees.find(t => t.id === addedId)?.count;
        notify(count ? `目录已添加，共 ${count} 个文件` : '目录已添加，未找到可阅读的文件');
        setCollapsed(false); setFocus(false); setSource(false);
      } else if (catalog) notify('已移除目录，原文件未改动');
      else if (roots.length && !openedDirectFromUrl) notify('文库已刷新');
      if (catalog) setDraw('');
    } catch (e) {
      if (!signal.aborted) setIssue(e.message);
    } finally {
      if (!signal.aborted) {
        scan.current = null;
        setLoading(false);
      }
    }
  }, [api, load, roots.length, openDirectPath, reloadOpenedDirs, requestOpenedDirs, expandOpenedPath, notify]);
  useEffect(() => {
    const lifetime = new AbortController();
    openedDirsLifetime.current = lifetime;
    rescan();
    async function syncOnReturn() {
      if (document.hidden || scan.current) return;
      try {
        if ((await requestOpenedDirs())?.changed) reloadOpenedDirs();
      } catch (e) {
        notify(e.message);
      }
    }
    window.addEventListener('focus', syncOnReturn);
    document.addEventListener('visibilitychange', syncOnReturn);
    return () => {
      lifetime.abort();
      window.removeEventListener('focus', syncOnReturn);
      document.removeEventListener('visibilitychange', syncOnReturn);
      scan.current?.abort();
      opening.current?.abort();
      for (const controller of dirReqs.current.values()) controller.abort();
      dirReqs.current.clear();
      clearTimeout(toast.current);
    };
  }, []);
  const refresh = useCallback(() => {
    if (file?.direct) setReloadTick(t => t + 1);
    rescan();
  }, [file?.direct, rescan]);

  useEffect(() => {
    if (!file) { document.title = 'Reader · 本地阅读器'; return; }
    document.title = `${file.name} · Reader`;
    if (file.direct && prefetched.current.key === file.key && prefetched.current.tick === reloadTick) {
      prefetched.current = { key: '', tick: -1 };
      return;
    }
    const controller = new AbortController();
    const endpoint = file.direct
      ? 'fs/file?' + new URLSearchParams({ path: file.fullPath }).toString()
      : 'file?' + query(file.root.id, file.path);
    api(endpoint, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setDocumentData({ ...result, file, key: file.key, tick: reloadTick });
      setRecent(prev => [file.key, ...prev.filter(k => k !== file.key)].slice(0, 100));
    }).catch(e => { if (!controller.signal.aborted) setDocumentData({ file, key: file.key, tick: reloadTick, error: e.message }); });
    return () => controller.abort();
  }, [api, file, reloadTick]);

  useEffect(() => {
    setActiveCommentId('');
    setSummaryModal(null);
    setComments([]);
    if (!activeFilePath) return;
    const controller = new AbortController();
    api('comments?' + new URLSearchParams({ path: activeFilePath }).toString(), { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) setComments(result.comments || []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setComments([]);
      });
    return () => controller.abort();
  }, [api, activeFilePath, reloadTick]);

  const addComment = useCallback(async payload => {
    const targetPath = activeFilePathRef.current;
    if (!targetPath) return;
    const result = await api('comments', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath, ...payload }),
    });
    if (activeFilePathRef.current === targetPath) {
      setComments(result.comments || []);
      if (result.comment?.id) setActiveCommentId(result.comment.id);
    }
    notify(`已添加评论（${formatLineLabel(payload.startLine, payload.endLine)}）`);
  }, [api, notify]);

  const updateComment = useCallback(async (id, content) => {
    const targetPath = activeFilePathRef.current;
    if (!targetPath) return;
    try {
      const result = await api('comments', {
        method: 'PATCH',
        body: JSON.stringify({ path: targetPath, id, content }),
      });
      if (activeFilePathRef.current === targetPath) setComments(result.comments || []);
      notify('已更新评论');
    } catch (e) {
      notify(e.message || '更新评论失败。');
      throw e;
    }
  }, [api, notify]);

  const deleteComment = useCallback(async id => {
    const targetPath = activeFilePathRef.current;
    if (!targetPath) return false;
    try {
      const qs = new URLSearchParams({ path: targetPath, id }).toString();
      const result = await api('comments?' + qs, { method: 'DELETE' });
      if (activeFilePathRef.current === targetPath) {
        setComments(result.comments || []);
        setActiveCommentId(prev => (prev === id ? '' : prev));
      }
      notify('已删除评论');
      return true;
    } catch (e) {
      notify(e.message || '删除评论失败。');
      return false;
    }
  }, [api, notify]);

  const summarizeComments = useCallback(async () => {
    if (!activeFilePath || !comments.length) {
      notify('当前文档暂无评论');
      return;
    }
    const text = formatCommentsSummary(activeFilePath, comments, data?.text || '');
    let autoCopied = false;
    try {
      await navigator.clipboard.writeText(text);
      autoCopied = true;
    } catch { /* clipboard may be blocked; dialog allows manual copy */ }
    setSummaryModal({ text, count: comments.length, autoCopied });
    if (autoCopied) notify(`已汇总并复制 ${comments.length} 条评论`);
  }, [activeFilePath, comments, data?.text, notify]);

  const clearComments = useCallback(async () => {
    const targetPath = activeFilePathRef.current;
    if (!targetPath || !comments.length) {
      notify('当前文档暂无评论');
      return;
    }
    const backup = [...comments];
    try {
      await api('comments?' + new URLSearchParams({ path: targetPath }).toString(), { method: 'DELETE' });
      if (activeFilePathRef.current === targetPath) {
        setComments([]);
        setActiveCommentId('');
        setSummaryModal(null);
      }
      notify(`已清空 ${backup.length} 条评论`, {
        duration: 6500,
        actionLabel: '撤销',
        onAction: async () => {
          try {
            const restored = await api('comments', {
              method: 'PUT',
              body: JSON.stringify({ path: targetPath, comments: backup }),
            });
            if (activeFilePathRef.current === targetPath) setComments(restored.comments || []);
            notify(`已恢复 ${backup.length} 条评论`);
          } catch (e) {
            notify(e.message || '恢复评论失败。');
          }
        },
      });
    } catch (e) {
      notify(e.message || '清空评论失败。');
    }
  }, [api, comments, notify]);

  const jumpToComment = useCallback(comment => {
    if (!comment) return;
    setActiveCommentId(comment.id);
    if (floating) setDraw('');
    commentJump.current(comment);
  }, [floating]);

  const navigate = useCallback((key, anchor = '') => {
    if (isDirectKey(key)) {
      const target = makeDirectFile(key.slice(DIRECT_PREFIX.length));
      setModal(''); setDraw(''); setSource(false);
      browseDir(target.dir);
      setLocateTick(t => t + 1);
      if (active === key) {
        if (anchor) reading.jump.current(anchor);
        return;
      }
      setCursor(prev => ({ key, anchor, past: prev.key ? [...prev.past.slice(-99), prev.key] : [], future: [] }));
      return;
    }
    if (!files.has(key)) { notify('未找到文件，请检查链接路径或刷新目录。'); return; }
    setModal(''); setDraw(''); setSource(false);
    setLocateTick(t => t + 1);
    if (active === key) {
      if (anchor) reading.jump.current(anchor);
      return;
    }
    setCursor(prev => ({ key, anchor, past: prev.key ? [...prev.past.slice(-99), prev.key] : [], future: [] }));
  }, [files, active, browseDir, notify]);
  const hideSide = useCallback(() => mobile ? setDraw('') : setCollapsed(true), [mobile]);
  const toggleHidden = useCallback(() => {
    const next = !showHiddenRef.current;
    showHiddenRef.current = next;
    setShowHidden(next);
    reloadOpenedDirs({ hidden: next });
  }, [reloadOpenedDirs]);
  const collapseAllOpened = useCallback(() => expandDirs([]), [expandDirs]);
  const locateCurrent = useCallback(() => {
    if (!file) return;
    if (file.direct) browseDir(file.dir);
    setLocateTick(t => t + 1);
  }, [file, browseDir]);
  useEffect(() => { setDraw(''); }, [mobile, compact]);
  function perform(key) {
    switch (key) {
      case 'back': case 'next': {
        const from = key === 'back' ? 'past' : 'future';
        const to = key === 'back' ? 'future' : 'past';
        if (!cursor[from].length) return;
        const nextKey = cursor[from].at(-1);
        setSource(false);
        if (isDirectKey(nextKey)) {
          const target = makeDirectFile(nextKey.slice(DIRECT_PREFIX.length));
          browseDir(target.dir);
        }
        setLocateTick(t => t + 1);
        setCursor({ key: nextKey, anchor: '', [from]: cursor[from].slice(0, -1), [to]: [...cursor[to], active] });
        break;
      }
      case 'star':
        if (!file) return;
        setStars(star ? stars.filter(k => k !== active) : [active, ...stars]);
        notify(star ? '已取消收藏' : '已加入我的收藏');
        break;
      case 'focus': setFocus(!focus); setDraw(''); break;
      case 'sidebar': setFocus(false); mobile ? setDraw('sidebar') : setCollapsed(false); break;
      case 'outline': setDraw('outline'); break;
      case 'comments':
        if (!file) return;
        if (floating) setDraw(prev => (prev === 'comments' ? '' : 'comments'));
        else setCommentsOpen(prev => !prev);
        break;
      case 'summarize-comments': summarizeComments(); break;
      case 'clear-comments': clearComments(); break;
      case 'reload': refresh(); break;
      case 'print': setTimeout(() => window.print(), 50); break;
      case 'source': setSource(!source); break;
      case 'copy': copyText(fileFullPath(file), '文件路径'); break;
    }
  }
  useEffect(() => {
    function onKey(e) {
      if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      const key = e.key.toLowerCase();
      const editing = !!e.target.closest('input, textarea, [contenteditable]');
      if ((e.metaKey || e.ctrlKey) && key === 'k') {
        e.preventDefault(); setModal('search');
      } else if (key === '/' && !editing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); setModal('search');
      } else if (key === 'escape') {
        if (editing) e.target.blur();
        else if (draw) setDraw(''); else if (source) setSource(false); else setFocus(false);
      } else if (e.altKey && ['arrowright', 'arrowleft'].includes(key)) {
        e.preventDefault(); perform(key === 'arrowright' ? 'next' : 'back');
      } else if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
      else if (!e.target.closest('button, input, textarea, a') && [' ', 'pagedown', 'pageup', 'arrowup', 'arrowdown', 'home', 'end'].includes(key)) {
        const box = view.current;
        if (!box || box.contains(e.target)) return;
        e.preventDefault();
        const page = box.clientHeight * 0.86;
        const offsets = { ' ': page, pagedown: page, pageup: -page, arrowup: -55, arrowdown: 55, home: -box.scrollHeight, end: box.scrollHeight };
        box.scrollBy(0, offsets[key]);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const failure = issue || data?.error;
  const rootError = roots.find(root => root.error)?.error;
  const pending = (loading && !file) || (file && !data && !issue);
  const dialogType = modal?.type || modal;
  return <div className={`app ${sidebar && !mobile ? 'with-side' : ''} ${focus ? 'focused' : ''}`} data-theme={prefs.theme} data-font={prefs.font}
    style={{ '--text-size': prefs.size + 'px', '--leading': prefs.line, '--measure': prefs.width + 'px' }}>
    <a href="#reading" className="skip">跳到正文</a>
    {draw && <button className="scrim" aria-label="关闭面板" onClick={() => setDraw('')}/>}
    <Sidebar roots={roots} active={active} activeFile={file} home={home} open={navigate}
      environments={environments} environmentId={environmentId} onEnvironmentChange={onEnvironmentChange} canReadPush={canReadPush}
      modal={setModal} hide={hideSide} mobile={mobile} visible={sidebar} loading={loading || anyDirLoading} refresh={refresh}
      openedDirs={openedDirs} openedExpanded={openedExpanded} dirCache={dirCache} dirLoading={dirLoading}
      toggleOpenedDir={toggleOpenedDir} promoteDir={promoteDir} removeOpenedDir={removeOpenedDir}
      openBrowseDir={browseDir} collapseAllOpened={collapseAllOpened}
      locateCurrent={locateCurrent} locateTick={locateTick} showHidden={showHidden} toggleHidden={toggleHidden} copyPath={dir => copyText(dir, '目录路径')}/>
    <div className="workspace">
      <Toolbar file={file} home={home} source={source} star={star} focus={focus} prefs={prefs} adjust={patch => setPrefs(prev => ({ ...prev, ...patch }))}
        perform={perform} copyDocPath={() => copyText(fileFullPath(file), '文件路径')} canBack={!!cursor.past.length} canNext={!!cursor.future.length} showSidebar={sidebar} hasToc={toc} showOutline={floating}
        commentCount={comments.length} commentsOpen={showCommentsPanel}
        menuActions={canShare && activeFilePath && data && !failure && <ShareActions key={activeFilePath} share={fileShare}/>}/>
      {source && <div className="raw-strip"><span>原文模式</span><button onClick={() => setSource(false)}>返回阅读<X/></button></div>}
      <div className={'body-layout' + (showCommentsPanel && !floating ? ' with-comments' : (toc && !floating ? ' with-outline' : ''))}>
        <main id="reading" tabIndex={0} aria-label="阅读区" ref={view}>
          <ThemeContext.Provider value={prefs.theme}>
            {pending ? <div className="state"><LoaderCircle className="spin"/>正在读取…</div>
              : failure ? <div className="state"><FileWarning/><h2>暂时无法打开</h2><p>{failure}</p><button className="secondary" onClick={refresh}>重新读取</button></div>
              : data ? <Article key={active} file={file} data={data} source={source} navigate={navigate} notify={notify}/>
              : <div className="state">{rootError ? <FolderOpen/> : <BookOpen/>}<h2>{rootError ? '没有可阅读的文件' : '开始阅读本地文档'}</h2>
                {rootError && <p>{rootError}</p>}<button className="primary" onClick={() => setModal('add')}><Plus/>添加目录</button></div>}
          </ThemeContext.Provider>
        </main>
        {data && !failure && (
          <ArticleCommentsOverlay
            viewRef={view}
            filePath={activeFilePath}
            data={data}
            source={source}
            mobile={mobile}
            comments={comments}
            activeCommentId={activeCommentId}
            commentsPanelOpen={showCommentsPanel}
            onAddComment={addComment}
            onUpdateComment={updateComment}
            onDeleteComment={deleteComment}
            onActiveCommentChange={setActiveCommentId}
            jumpRef={commentJump}
          />
        )}
        {toc && (!floating ? !showCommentsPanel : draw === 'outline') && <Outline {...reading} floating={floating} close={() => setDraw('')}/>}
        {showCommentsPanel && (
          <CommentsPanel
            comments={comments}
            activeCommentId={activeCommentId}
            floating={floating}
            close={() => (floating ? setDraw('') : setCommentsOpen(false))}
            onJump={jumpToComment}
            onUpdate={updateComment}
            onDelete={deleteComment}
            onSummarize={summarizeComments}
            onClearAll={clearComments}
          />
        )}
      </div>
    </div>
    {['search', 'recent', 'stars'].includes(dialogType) && <Finder mode={dialogType} files={searchableFiles} recent={recent} stars={stars} active={active} home={home} open={navigate} openPath={openDirectPath} close={() => setModal('')}/>}
    {['add', 'remove'].includes(dialogType) && <DirectoryDialog root={modal.root} close={() => setModal('')} change={rescan}/>}
    {summaryModal && (
      <CommentSummaryDialog
        summary={summaryModal.text}
        count={summaryModal.count}
        autoCopied={summaryModal.autoCopied}
        close={() => setSummaryModal(null)}
        onCopy={text => copyText(text, '评论汇总')}
        onClearAll={clearComments}
      />
    )}
    {toastInfo && (
      <div className={'toast' + (toastInfo.onAction ? ' with-action' : '')} role="status">
        <span>{toastInfo.text}</span>
        {toastInfo.onAction && (
          <button type="button" className="toast-action" onClick={() => {
            const fn = toastInfo.onAction;
            clearTimeout(toast.current);
            setToastInfo(null);
            fn();
          }}>
            {toastInfo.actionLabel}
          </button>
        )}
      </div>
    )}
  </div>;
}

