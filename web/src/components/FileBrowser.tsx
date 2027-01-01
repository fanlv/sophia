import { Trash2 } from 'lucide-react';
import { useState, useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import './FileBrowser.css';
import './FormControls.css';
import { listExecutionEnvironments, type ExecutionEnvironment } from '../api/executionEnvironments';
import { ExecutionEnvironmentLabel, ExecutionEnvironmentPicker } from './ExecutionEnvironmentPicker';
import { useAuthPrincipal } from '../auth';
import { useFileViewer } from '../hooks/useFileViewer';
import { copyToClipboard } from '../utils/clipboard';
import { downloadAgentFile, formatFileSize } from '../utils/file';
import { isImeComposing } from '../utils/keyboard';
import { showToast } from '../utils/toast';
import { FileViewer } from './FileViewer/FileViewer';
import { FileTypeIcon } from './FileTypeIcon';
import { PanelDialog } from './PanelDialog';
import { RefreshButton } from './RefreshButton';

interface FileEntry {
  name: string;
  size: number;
  modTime: string;
}

interface DirNode {
  name: string;
  path: string;
  parent?: string;
  dirs: DirNode[];
  files: FileEntry[];
  loaded: boolean;
  expanded: boolean;
}

interface DirContents {
  dirs: string[];
  files: FileEntry[];
  current: string;
  parent?: string;
}

function directoryNode(path: string, contents?: DirContents): DirNode {
  return {
    name: path.split('/').filter(Boolean).pop() || '/',
    path,
    parent: contents?.parent,
    dirs: (contents?.dirs || []).map((name) => directoryNode(path === '/' ? '/' + name : path + '/' + name)),
    files: contents?.files || [],
    loaded: !!contents,
    expanded: !!contents,
  };
}

function DirectoryChevron({ expanded }: { expanded: boolean }) {
  return (
    <svg className={`fb-chevron ${expanded ? 'expanded' : ''}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 4 4 4-4 4" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4.5l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

function visibleEntries(node: DirNode, showHidden: boolean) {
  if (showHidden) return node;
  return {
    dirs: node.dirs.filter((dir) => !dir.name.startsWith('.')),
    files: node.files.filter((file) => !file.name.startsWith('.')),
  };
}

// Deep-update a node in the tree by path, returning a new root (immutable
// update). Module-scoped so the recursive self-reference is statically
// resolvable and React hook deps don't churn on every render.
function updateNode(root: DirNode, targetPath: string, updater: (n: DirNode) => DirNode): DirNode {
  if (root.path === targetPath) return updater(root);
  return {
    ...root,
    dirs: root.dirs.map((d) =>
      targetPath.startsWith(d.path + '/') || targetPath === d.path
        ? updateNode(d, targetPath, updater)
        : d
    ),
  };
}

interface FileBrowserProps {
  rootPath: string;
  environmentId?: string;
  allowEnvironmentSwitch?: boolean;
  remembersHomeDirectory?: boolean;
  jobId?: string;
  onClose: () => void;
  onFileSelect?: (path: string, environmentId: string | undefined, jobId: string | undefined) => void;
  selectedPath?: string;
}

const DIRECTORY_HISTORY_LIMIT = 20;

function storedDirectory(key: string | undefined): string | undefined {
  if (!key) return;
  try {
    const path = localStorage.getItem(key);
    if (path?.startsWith('/')) return path;
  } catch { /* Storage can be unavailable. */ }
}

function storedDirectoryHistory(key: string | undefined): string[] | undefined {
  if (!key) return;
  try {
    const paths: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!Array.isArray(paths)) return;
    const directories = paths.filter((path): path is string => typeof path === 'string' && path.startsWith('/'));
    return [...new Set(directories)].slice(0, DIRECTORY_HISTORY_LIMIT);
  } catch { /* Storage can be unavailable. */ }
}

async function fetchDirContents(path: string, signal: AbortSignal, environmentId?: string, jobId?: string): Promise<DirContents> {
  const params = new URLSearchParams({ showFiles: 'true', includeAncestors: 'true' });
  if (path) params.set('path', path);
  if (environmentId) params.set('environmentId', environmentId);
  if (jobId) params.set('jobId', jobId);
  const endpoint = `/api/v1/list-dir?${params}`;
  const res = await fetch(endpoint, { cache: 'no-store', signal });
  const rawBody = await res.text();
  if (!res.ok) {
    throw new Error(`GET ${endpoint} returned HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${rawBody ? `\n${rawBody}` : ''}`);
  }
  let data: { code?: number; dirs?: string[]; files?: FileEntry[]; current: string; parent?: string };
  try {
    data = JSON.parse(rawBody);
  } catch (reason) {
    throw new Error(`GET ${endpoint} returned invalid JSON\n${rawBody}`, { cause: reason });
  }
  if (data.code !== 0) throw new Error(`GET ${endpoint} returned code ${String(data.code)}\n${rawBody}`);
  return { dirs: data.dirs || [], files: data.files || [], current: data.current, parent: data.parent };
}

function errorDetail(reason: unknown): string {
  if (!(reason instanceof Error)) return String(reason);
  const { message, stack } = reason;
  if (!stack) return message;
  return stack.includes(message) ? stack : `${message}\n${stack}`;
}

async function loadDirectoryTree(
  path: string,
  signal: AbortSignal,
  previous: DirNode | null,
  errors: unknown[],
  environmentId?: string,
  jobId?: string,
): Promise<DirNode> {
  const data = await fetchDirContents(path, signal, environmentId, jobId);
  const node = directoryNode(previous?.path ?? data.current, data);
  const expanded = new Map(previous?.dirs.filter((dir) => dir.expanded).map((dir) => [dir.path, dir]));
  if (expanded.size === 0) return node;

  node.dirs = await Promise.all(node.dirs.map(async (dir) => {
    const openDir = expanded.get(dir.path);
    if (!openDir) return dir;
    try {
      return await loadDirectoryTree(dir.path, signal, openDir, errors, environmentId, jobId);
    } catch (reason) {
      errors.push(reason);
      return openDir;
    }
  }));
  return node;
}

export function FileBrowser({
  rootPath: initialRootPath, environmentId: initialEnvironmentId, allowEnvironmentSwitch = true,
  remembersHomeDirectory, jobId: initialJobId, onClose, onFileSelect, selectedPath: initialSelectedPath,
}: FileBrowserProps) {
  const { t } = useTranslation();
  const userId = useAuthPrincipal()?.user.id;
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<string>();
  const [environments, setEnvironments] = useState<ExecutionEnvironment[]>([]);
  const [environmentError, setEnvironmentError] = useState('');
  const [environmentRefresh, setEnvironmentRefresh] = useState(0);
  const sourceEnvironmentId = initialEnvironmentId || 'local';
  const currentEnvironmentId = selectedEnvironmentId ?? sourceEnvironmentId;
  const browsingInitialEnvironment = currentEnvironmentId === sourceEnvironmentId;
  const environmentId = browsingInitialEnvironment ? initialEnvironmentId : currentEnvironmentId;
  const jobId = browsingInitialEnvironment ? initialJobId : undefined;
  const selectedPath = browsingInitialEnvironment ? initialSelectedPath : undefined;
  const currentEnvironment = environments.find((item) => item.id === currentEnvironmentId);
  const availableEnvironments = environments.filter(item => item.status !== 'revoked' || item.id === currentEnvironmentId);
  const authorizedRoots = currentEnvironment?.roots ?? [];
  const rootPath = browsingInitialEnvironment ? initialRootPath : '';
  const browseByDirectory = remembersHomeDirectory || !browsingInitialEnvironment;
  const environmentSuffix = currentEnvironmentId === 'local' ? '' : `:${currentEnvironmentId}`;
  const homeDirectoryKey = userId ? `quartet:lastHomeFileDirectory:${userId}${environmentSuffix}` : undefined;
  const historyKey = userId ? `quartet:fileDirectoryJumpHistory:${userId}${environmentSuffix}` : undefined;
  const historyId = useId();
  const [root, setRoot] = useState<DirNode | null>(null);
  const [loadingTree, setLoadingTree] = useState(true);
  const [error, setError] = useState('');
  const [locatingPath, setLocatingPath] = useState(selectedPath);
  const [pathDraft, setPathDraft] = useState<string | null>(null);
  const [pathHistory, setPathHistory] = useState<string[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showHiddenOverride, setShowHiddenOverride] = useState<boolean>();
  const directoryRequests = useRef<AbortController | null>(null);
  const downloadRequest = useRef<Promise<void> | null>(null);
  const pathHistoryRef = useRef<string[]>([]);
  const historyStorageFailed = useRef(false);
  const pathFieldRef = useRef<HTMLDivElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const selectedFileRef = useRef<HTMLLIElement>(null);
  const previewTriggerRef = useRef<HTMLButtonElement>(null);
  const { file: viewingFile, open: openViewer, close: closeViewer } = useFileViewer(jobId, environmentId);
  const [downloadingPath, setDownloadingPath] = useState('');
  const previewing = viewingFile !== null;
  const directoryPath = root?.path || rootPath;
  const directoryPrefix = directoryPath.endsWith('/') ? directoryPath : directoryPath + '/';
  const relativeSelection = selectedPath?.startsWith(directoryPrefix) ? selectedPath.slice(directoryPrefix.length) : '';
  const showHidden = showHiddenOverride ?? relativeSelection.split('/').some((name) => name.startsWith('.'));

  const syncPathHistory = useCallback((history: string[]) => {
    pathHistoryRef.current = history;
    setPathHistory(history);
  }, []);

  useLayoutEffect(() => {
    if (!previewing) previewTriggerRef.current?.focus({ preventScroll: true });
  }, [previewing]);

  useEffect(() => {
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then((items) => {
      if (controller.signal.aborted) return;
      setEnvironments(items);
      setEnvironmentError('');
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setEnvironmentError(errorDetail(reason));
    });
    return () => controller.abort();
  }, [environmentRefresh]);

  const loadTree = useCallback(async (path: string, previous: DirNode | null, fallbackPath?: string) => {
    directoryRequests.current?.abort();
    const controller = new AbortController();
    directoryRequests.current = controller;
    const { signal } = controller;
    setLoadingTree(true);
    setError('');
    const errors: unknown[] = [];
    try {
      let tree: DirNode;
      try {
        tree = await loadDirectoryTree(path, signal, previous, errors, environmentId, jobId);
      } catch (reason) {
        if (signal.aborted || fallbackPath === undefined) throw reason;
        errors.push(reason);
        tree = await loadDirectoryTree(fallbackPath, signal, null, errors, environmentId, jobId);
      }
      if (signal.aborted) return;
      setRoot(tree);
      if (errors.length > 0) setError(errors.map(errorDetail).join('\n\n'));
      return tree;
    } catch (reason) {
      if (!signal.aborted) setError([...errors, reason].map(errorDetail).join('\n\n'));
    } finally {
      if (!signal.aborted) setLoadingTree(false);
    }
  }, [environmentId, jobId]);

  useEffect(() => {
    setRoot(null);
    setPathDraft(null);
    setHistoryOpen(false);
    const lastHomeDirectory = storedDirectory(homeDirectoryKey);
    historyStorageFailed.current = false;
    syncPathHistory(storedDirectoryHistory(historyKey) ?? (lastHomeDirectory ? [lastHomeDirectory] : []));
    const remembered = browseByDirectory ? lastHomeDirectory : undefined;
    void loadTree(remembered ?? rootPath, null, remembered && remembered !== rootPath ? rootPath : undefined);
    return () => directoryRequests.current?.abort();
  }, [rootPath, browseByDirectory, homeDirectoryKey, historyKey, loadTree, syncPathHistory]);

  useEffect(() => {
    if (!historyOpen) return;
    const dismissOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !pathFieldRef.current?.contains(event.target)) setHistoryOpen(false);
    };
    document.addEventListener('pointerdown', dismissOnOutsideClick);
    return () => document.removeEventListener('pointerdown', dismissOnOutsideClick);
  }, [historyOpen]);

  // Locate once per selection or root load, so manually collapsing a folder
  // after locating the file does not immediately reopen it.
  useEffect(() => {
    setLocatingPath(selectedPath);
  }, [selectedPath, rootPath, currentEnvironmentId]);

  useEffect(() => {
    const signal = directoryRequests.current?.signal;
    if (loadingTree || !signal || signal.aborted || !root || !locatingPath || locatingPath !== selectedPath) return;
    const prefix = root.path === '/' ? '/' : root.path.replace(/\/+$/, '') + '/';
    if (!locatingPath.startsWith(prefix)) {
      setLocatingPath(undefined);
      return;
    }

    let node = root;
    const parents = locatingPath.slice(prefix.length).split('/').slice(0, -1);
    for (const name of parents) {
      const dir = node.dirs.find((child) => child.name === name);
      if (!dir) {
        setLocatingPath(undefined);
        return;
      }
      if (!dir.loaded) {
        const controller = new AbortController();
        void fetchDirContents(dir.path, controller.signal, environmentId, jobId).then((data) => {
          if (controller.signal.aborted || signal.aborted) return;
          setRoot((current) => current ? updateNode(current, dir.path, (child) => (
            child.loaded ? { ...child, expanded: true } : directoryNode(dir.path, data)
          )) : current);
        }).catch((reason: unknown) => {
          if (controller.signal.aborted || signal.aborted) return;
          setError(errorDetail(reason));
          setLocatingPath(undefined);
        });
        return () => controller.abort();
      }
      if (!dir.expanded) {
        setRoot((current) => current ? updateNode(current, dir.path, (child) => ({ ...child, expanded: true })) : current);
        return;
      }
      node = dir;
    }

    selectedFileRef.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
    setLocatingPath(undefined);
  }, [root, locatingPath, selectedPath, loadingTree, environmentId, jobId]);

  const toggleDir = useCallback(async (node: DirNode) => {
    const signal = directoryRequests.current?.signal;
    if (loadingTree || !signal || signal.aborted) return;
    if (node.expanded) {
      setRoot((r) => r ? updateNode(r, node.path, (n) => ({ ...n, expanded: false })) : r);
      return;
    }

    if (!node.loaded) {
      setError('');
      try {
        const data = await fetchDirContents(node.path, signal, environmentId, jobId);
        if (signal.aborted) return;
        setRoot((r) => r ? updateNode(r, node.path, (n) => (
          n.loaded ? { ...n, expanded: true } : directoryNode(node.path, data)
        )) : r);
        return;
      } catch (reason) {
        if (!signal.aborted) setError(errorDetail(reason));
        return;
      }
    }
    setRoot((r) => r ? updateNode(r, node.path, (n) => ({ ...n, expanded: true })) : r);
  }, [loadingTree, environmentId, jobId]);

  // Images vs text, stale-response guarding and blob lifecycle all live in
  // useFileViewer, shared with the chat message viewer.
  const openFile = useCallback((fullPath: string, file: FileEntry, trigger: HTMLButtonElement) => {
    if (onFileSelect) {
      onFileSelect(fullPath, environmentId, jobId);
      return;
    }
    previewTriggerRef.current = trigger;
    void openViewer(fullPath, { name: file.name, size: file.size });
  }, [onFileSelect, openViewer, environmentId, jobId]);

  const handleCopyAbsolutePath = (absPath: string) => {
    copyToClipboard(absPath).then(() => {
      showToast(t('fileBrowser.copiedAbsolutePath'));
    }).catch((reason: unknown) => {
      setError(errorDetail(reason));
    });
  };

  const handleDownload = (filePath: string, fileName: string) => {
    if (downloadingPath) return;
    setDownloadingPath(filePath);
    setError('');
    const request = downloadAgentFile(filePath, fileName, environmentId, jobId);
    downloadRequest.current = request;
    void request.catch((reason: unknown) => {
      if (downloadRequest.current === request) setError(errorDetail(reason));
    }).finally(() => {
      if (downloadRequest.current !== request) return;
      downloadRequest.current = null;
      setDownloadingPath('');
    });
  };

  const switchEnvironment = (nextEnvironmentId: string) => {
    if (nextEnvironmentId === currentEnvironmentId) return;
    directoryRequests.current?.abort();
    downloadRequest.current = null;
    setDownloadingPath('');
    setRoot(null);
    setError('');
    setLoadingTree(true);
    setPathDraft(null);
    setHistoryOpen(false);
    if (treeRef.current) treeRef.current.scrollTop = 0;
    setSelectedEnvironmentId(nextEnvironmentId === sourceEnvironmentId ? undefined : nextEnvironmentId);
  };

  const updatePathHistory = (update: (history: string[]) => string[]) => {
    const persistedHistory = historyStorageFailed.current ? undefined : storedDirectoryHistory(historyKey);
    const nextHistory = update(persistedHistory ?? pathHistoryRef.current);
    syncPathHistory(nextHistory);
    if (!historyKey) return;
    try {
      localStorage.setItem(historyKey, JSON.stringify(nextHistory));
      historyStorageFailed.current = false;
    } catch (reason) {
      historyStorageFailed.current = true;
      setError(errorDetail(reason));
    }
  };

  const removeHistoryEntry = (path: string, trigger: HTMLButtonElement) => {
    const row = trigger.parentElement;
    const adjacentRow = row?.nextElementSibling ?? row?.previousElementSibling;
    const nextButton = adjacentRow?.querySelector<HTMLButtonElement>('.fb-history-remove');
    (nextButton ?? historyButtonRef.current)?.focus();
    updatePathHistory((history) => history.filter((item) => item !== path));
  };

  const navigate = async (path: string, { focusList = false, recordJump = false } = {}) => {
    setHistoryOpen(false);
    if (focusList) treeRef.current?.focus({ preventScroll: true });
    setLocatingPath(undefined);
    const tree = await loadTree(path, null);
    if (!tree) return;
    setPathDraft((current) => current === pathDraft ? null : current);
    if (treeRef.current) treeRef.current.scrollTop = 0;
    if (recordJump) {
      updatePathHistory((history) => [tree.path, ...history.filter((item) => item !== tree.path)].slice(0, DIRECTORY_HISTORY_LIMIT));
    }
    if (browseByDirectory && homeDirectoryKey) {
      try {
        localStorage.setItem(homeDirectoryKey, tree.path);
      } catch { /* Keep browsing if storage is unavailable. */ }
    }
  };

  const renderCopyButton = (path: string) => (
    <button
      type="button"
      className="fb-icon-button"
      title={t('fileBrowser.copyAbsolutePath')}
      aria-label={t('fileBrowser.copyAbsolutePath')}
      onClick={() => handleCopyAbsolutePath(path)}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="9" y="9" width="12" height="12" rx="2" />
        <path d="M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2" />
      </svg>
    </button>
  );

  const renderTree = (node: DirNode, depth: number) => {
    const { dirs, files } = visibleEntries(node, showHidden);
    if (!dirs.length && !files.length) return null;
    const rowInset = { paddingInlineStart: `min(${depth * 14}px, 16%)` };
    return (
      <ul className="fb-entries" role="list">
        {dirs.map((dir) => (
          <li key={dir.path}>
            <div className="fb-tree-item" style={rowInset}>
              {browseByDirectory && (
                <button
                  type="button"
                  className="fb-icon-button fb-disclosure"
                  aria-label={t('fileBrowser.toggleDirectory', { name: dir.name })}
                  aria-expanded={dir.expanded}
                  disabled={loadingTree}
                  onClick={() => void toggleDir(dir)}
                >
                  <DirectoryChevron expanded={dir.expanded} />
                </button>
              )}
              <button
                type="button"
                className="fb-row-label"
                aria-expanded={browseByDirectory ? undefined : dir.expanded}
                disabled={loadingTree}
                onClick={() => browseByDirectory ? void navigate(dir.path, { focusList: true }) : void toggleDir(dir)}
              >
                {!browseByDirectory && <span className="fb-disclosure"><DirectoryChevron expanded={dir.expanded} /></span>}
                <span className="fb-folder-icon"><FolderIcon /></span>
                <span className="fb-name" title={dir.path}>{dir.name}</span>
              </button>
              <span className="fb-row-actions">{renderCopyButton(dir.path)}</span>
            </div>
            {dir.expanded && renderTree(dir, depth + 1)}
          </li>
        ))}
        {files.map((file) => {
          const filePath = node.path === '/' ? '/' + file.name : node.path + '/' + file.name;
          const selected = (selectedPath ?? viewingFile?.path) === filePath;
          const size = formatFileSize(file.size);
          return (
            <li key={filePath} ref={selectedPath === filePath ? selectedFileRef : undefined}
              className={`fb-tree-item${selected ? ' active' : ''}`} style={rowInset}>
              <button type="button" className="fb-row-label" aria-label={file.name} aria-description={size}
                aria-current={selected ? 'true' : undefined}
                onClick={(event) => openFile(filePath, file, event.currentTarget)}>
                <span className="fb-disclosure" aria-hidden="true" />
                <FileTypeIcon name={file.name} boxed />
                <span className="fb-file-details">
                  <span className="fb-name" title={filePath}>{file.name}</span>
                  <span className="fb-size">{size}</span>
                </span>
              </button>
              <span className="fb-row-actions" data-downloading={downloadingPath === filePath || undefined}>
                {renderCopyButton(filePath)}
                <button
                  type="button"
                  className="fb-icon-button"
                  title={downloadingPath === filePath ? t('fileBrowser.downloading') : t('fileBrowser.download')}
                  aria-label={downloadingPath === filePath ? t('fileBrowser.downloading') : t('fileBrowser.download')}
                  aria-busy={downloadingPath === filePath}
                  disabled={downloadingPath !== ''}
                  onClick={() => handleDownload(filePath, file.name)}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    );
  };

  const pathInput = pathDraft ?? directoryPath;
  const parentPath = root?.parent;
  const entries = root && visibleEntries(root, showHidden);
  const hasVisibleEntries = entries && (entries.dirs.length > 0 || entries.files.length > 0);
  const hasEntries = root && (root.dirs.length > 0 || root.files.length > 0);

  return (
    <PanelDialog
      title={t('chat.headerActions.files')}
      className="filebrowser-dialog"
      insetOnMobile
      onClose={onClose}
      onEscape={() => {
        if (previewing) {
          closeViewer();
        } else if (historyOpen) {
          setHistoryOpen(false);
          historyButtonRef.current?.focus({ preventScroll: true });
        } else {
          onClose();
        }
      }}
      headerActions={!previewing && (
        <RefreshButton
          className="panel-dialog-action"
          label={t('fileBrowser.refresh')}
          loading={loadingTree}
          disabled={loadingTree}
          onClick={() => {
            setEnvironmentRefresh((refresh) => refresh + 1);
            void loadTree(directoryPath, root);
          }}
        />
      )}
    >
      <div className="filebrowser-content" hidden={previewing}>
        <div className="filebrowser-navigation">
          <div className="filebrowser-environment">
            {allowEnvironmentSwitch ? (
              <ExecutionEnvironmentPicker environments={availableEnvironments} value={currentEnvironmentId}
                canSelect={item => item.id === 'local' || !!item.roots?.length}
                onChange={switchEnvironment} />
            ) : <ExecutionEnvironmentLabel id={currentEnvironmentId} environment={currentEnvironment} />}
            {allowEnvironmentSwitch && authorizedRoots.length > 1 && (
              <select className="form-control fb-environment-select" aria-label={t('fileBrowser.authorizedRoots')}
                value="" onChange={(event) => void navigate(event.target.value, { recordJump: true })}>
                <option value="" disabled>{t('fileBrowser.authorizedRoots')}</option>
                {authorizedRoots.map((path) => <option value={path} key={path}>{path}</option>)}
              </select>
            )}
          </div>
          <form
            className="filebrowser-path"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pathInput.trim()) return;
              const path = pathInput.startsWith('/') || !directoryPath
                ? pathInput
                : `${directoryPath === '/' ? '' : directoryPath}/${pathInput}`;
              void navigate(path, { recordJump: true });
            }}
          >
            <button
              className="fb-icon-button fb-parent-button"
              type="button"
              aria-label={t('fileBrowser.goToParent')}
              title={t('fileBrowser.goToParent')}
              disabled={loadingTree || !parentPath || parentPath === directoryPath}
              onClick={() => { if (parentPath) void navigate(parentPath, { focusList: true }); }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 19V5m-6 6 6-6 6 6" />
              </svg>
            </button>
            <div className="fb-path-field" ref={pathFieldRef} onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setHistoryOpen(false);
            }}>
              <FolderIcon />
              <input
                aria-label={t('fileBrowser.directoryPath')}
                placeholder={t('fileBrowser.directoryPath')}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="go"
                value={pathInput}
                title={pathInput}
                onChange={(event) => {
                  setPathDraft(event.target.value);
                  setHistoryOpen(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && isImeComposing(event)) event.preventDefault();
                }}
              />
              <button
                ref={historyButtonRef}
                className="fb-icon-button fb-history-button"
                type="button"
                aria-label={t('fileBrowser.directoryHistory')}
                title={t('fileBrowser.directoryHistory')}
                aria-expanded={historyOpen}
                aria-controls={historyOpen ? historyId : undefined}
                onClick={() => {
                  if (!historyOpen && !historyStorageFailed.current) {
                    const persistedHistory = storedDirectoryHistory(historyKey);
                    if (persistedHistory) syncPathHistory(persistedHistory);
                  }
                  setHistoryOpen(!historyOpen);
                }}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m4 6 4 4 4-4" />
                </svg>
              </button>
              {historyOpen && (
                <div className="fb-history-dropdown" id={historyId}>
                  {pathHistory.length === 0 ? (
                    <p className="fb-history-empty" role="status">{t('fileBrowser.noDirectoryHistory')}</p>
                  ) : (
                    <ul className="fb-entries" role="list" aria-label={t('fileBrowser.directoryHistory')}>
                      {pathHistory.map((path) => {
                        const removeLabel = t('fileBrowser.removeHistoryEntry', { path });
                        return (
                          <li className="fb-history-row" key={path}>
                            <button
                              type="button"
                              className="fb-history-option"
                              aria-current={path === directoryPath ? 'location' : undefined}
                              onClick={() => {
                                historyButtonRef.current?.focus({ preventScroll: true });
                                void navigate(path, { recordJump: true });
                              }}
                            >
                              {path}
                            </button>
                            <button
                              type="button"
                              className="fb-icon-button fb-history-remove"
                              aria-label={removeLabel}
                              title={removeLabel}
                              onClick={(event) => removeHistoryEntry(path, event.currentTarget)}
                            >
                              <Trash2 aria-hidden="true" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
              <button className="fb-go-button" type="submit" disabled={!pathInput.trim()}>{t('fileBrowser.goToPath')}</button>
            </div>
          </form>
        </div>
        <div className="filebrowser-list">
          <div className="fb-list-toolbar">
            <span className="fb-entry-count">
              {entries && <>{t('fileBrowser.folderCount', { count: entries.dirs.length })} · {t('fileBrowser.fileCount', { count: entries.files.length })}</>}
            </span>
            <label className="fb-hidden-toggle">
              <input type="checkbox" checked={showHidden} onChange={(event) => setShowHiddenOverride(event.target.checked)} />
              {t('fileBrowser.showHidden')}
            </label>
          </div>
          <div className="filebrowser-tree" ref={treeRef} tabIndex={-1} role="group"
            aria-label={t('fileBrowser.files')} aria-busy={loadingTree}>
            {environmentError && <pre className="fb-tree-error" role="alert">{environmentError}</pre>}
            {error && <pre className="fb-tree-error" role="alert">{error}</pre>}
            {!root && !error && <p className="fb-tree-message" role="status">{t('common.loading')}</p>}
            {root && !loadingTree && !error && !hasVisibleEntries && (
              <p className="fb-tree-message" role="status">
                <FolderIcon />
                {t(hasEntries ? 'fileBrowser.noVisibleEntries' : 'fileBrowser.empty')}
              </p>
            )}
            {root && renderTree(root, 0)}
          </div>
        </div>
      </div>
      {viewingFile && (
        <FileViewer key={viewingFile.path} file={viewingFile} jobId={jobId} environmentId={environmentId} className="filebrowser-viewer" onBack={closeViewer} />
      )}
    </PanelDialog>
  );
}
