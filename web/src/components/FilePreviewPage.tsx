import { lazy, useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { buildConfiguredFileLink, buildFileShareUrl, buildSharedFileServeUrl, createFileShare, filePreviewLines, getFileShare, requestPreviewJSON, revokeFileShare } from '../api/fileShare';
import type { FileComment } from '../api/fileComments';
import { copyToClipboard } from '../utils/clipboard';
import { buildFilePreviewUrl, buildServeFileUrl, fileNameFromPath, formatFileSize, isImageFile, isPdfFile, maxEditableFileSize, maxEmbeddedFileSize, readFile, writeFile, type FileContent } from '../utils/file';
import { detectLanguage, getLanguageLabel } from '../utils/syntaxHighlight';
import { useAuthPrincipal } from '../auth';
import { useDiscardConfirmation } from '../contexts/Confirmation';
import type { AgentSummary } from '../types';
import { findMainAgent, getLastUsedAgentId } from '../utils/agent';
import { FileBrowser } from './FileBrowser';
import { FilePreviewComments } from './FilePreviewComments';
import { ArticleLoadingSkeleton } from './LoadingSkeleton';
import { ReaderIcon } from './ReaderControls';
import { SourceCode } from './FileViewer/SourceCode';
import './FilePreviewPage.css';

const SingleFileReader = lazy(() => import('../reader/SingleFileReader.jsx'));

type NativeFilePreviewHandler = {
  postMessage: (message: ({ compact: boolean } | { download: string }) & { url: string }) => void;
};
type FilePreviewWindow = Window & {
  webkit?: { messageHandlers?: {
    sophiaFilePreview?: NativeFilePreviewHandler;
    sophiaScopedFilePreview?: NativeFilePreviewHandler;
  } };
};

const markdownExtensions = new Set(['.md', '.markdown', '.mdown', '.mkd', '.mkdn', '.mdx']);
const htmlExtensions = new Set(['.html', '.htm']);
function extensionFromPath(path: string): string {
  const name = fileNameFromPath(path);
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

function isMarkdownPath(path: string): boolean {
  return markdownExtensions.has(extensionFromPath(path));
}

function isHtmlPath(path: string): boolean {
  return htmlExtensions.has(extensionFromPath(path));
}

function defaultSourceView(path: string, line?: number): boolean {
  if (isImageFile(path)) return line !== undefined && extensionFromPath(path) === '.svg';
  return line !== undefined || (!isMarkdownPath(path) && !isHtmlPath(path));
}

function normalizeAbsoluteFilePath(path: string): string {
  if (!path.startsWith('/')) return '';
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return '/' + parts.join('/');
}

function buildReturnUrl(): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('view');
  url.searchParams.delete('path');
  url.searchParams.delete('fileShareToken');
  url.searchParams.delete('line');
  url.searchParams.delete('endLine');
  return url.toString();
}

function filePreviewTarget() {
  const params = new URLSearchParams(window.location.search);
  const fileShareToken = params.get('fileShareToken') || '';
  return {
    fileShareToken,
    requestedPath: fileShareToken ? '' : params.get('path')?.trim() || '',
    jobId: params.get('jobId')?.trim() || '',
    urlEnvironmentId: params.get('environmentId')?.trim() || undefined,
  };
}

type PreviewContent = FileContent & { name?: string; readOnly?: boolean };

async function readSharedPreviewFile(fileShareToken: string, signal: AbortSignal): Promise<PreviewContent> {
  const endpoint = `/api/v1/public/file-preview/read-file?fileShareToken=${encodeURIComponent(fileShareToken)}`;
  const data = await requestPreviewJSON<Partial<PreviewContent> & { code?: number }>(endpoint, { signal });
  if (data.code !== 0) {
    throw new Error(`GET ${endpoint} returned code ${String(data.code)}\n${JSON.stringify(data)}`);
  }
  return {
    name: data.name ?? '',
    readOnly: true,
    content: data.content ?? '',
    size: data.size ?? 0,
    modified: data.modified,
    truncated: !!data.truncated,
    binary: !!data.binary,
  };
}

function PreviewIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6.75 2.75h7.1L18.75 7.7v13.55H6.75z" />
      <path d="M13.75 2.75v5h5" />
      <path d="M9.5 12h6M9.5 15.5h6" />
    </svg>
  );
}

function HtmlPreviewDocument({ content, title }: { content: string; title: string }) {
  return (
    <iframe
      className="file-preview-html-frame"
      title={`${title} HTML 预览`}
      srcDoc={content}
      sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"
      referrerPolicy="no-referrer"
    />
  );
}

function FilePreviewImage({ name, src }: { name: string; src: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [detail, setDetail] = useState('');

  useEffect(() => {
    if (status !== 'failed') return;
    const controller = new AbortController();
    // The image's error event has no HTTP details. Fetch them on failure.
    void fetch(src, { signal: controller.signal, referrerPolicy: 'no-referrer' })
      .then(async (response) => {
        const httpStatus = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
        const body = response.ok ? response.headers.get('Content-Type') : await response.text();
        if (response.ok) await response.body?.cancel();
        return `GET ${src} returned HTTP ${httpStatus}${body ? `\n${body}` : ''}`;
      })
      .catch((error: unknown) => `GET ${src}\n${error instanceof Error ? error.stack || error.message : String(error)}`)
      .then((message) => { if (!controller.signal.aborted) setDetail(message); });
    return () => controller.abort();
  }, [src, status]);

  if (status === 'failed') {
    return (
      <div className="file-preview-error" role="alert">
        <span>{t('filePreview.imageLoadFailed')}</span>
        <h1>{name}</h1>
        {detail && <pre>{detail}</pre>}
      </div>
    );
  }

  return (
    <div className="file-preview-image">
      {status === 'loading' && <span className="file-preview-image-loading" role="status">{t('filePreview.imageLoading')}</span>}
      <img
        src={src}
        alt={name}
        hidden={status !== 'loaded'}
        referrerPolicy="no-referrer"
        onLoad={() => setStatus('loaded')}
        onError={() => setStatus('failed')}
      />
    </div>
  );
}

function usePreviewFileBrowser({
  path, environmentId, jobId, agentId, fileBrowserOpen, isSharedLink, resolvingShare,
}: {
  path: string;
  environmentId?: string;
  jobId: string;
  agentId: string;
  fileBrowserOpen: boolean;
  isSharedLink: boolean;
  resolvingShare: boolean;
}) {
  const { t } = useTranslation();
  const principal = useAuthPrincipal();
  const canReadFiles = principal?.permissions.includes('file.read') ?? false;
  const browserFilePath = normalizeAbsoluteFilePath(path);
  const canBrowseFiles = !isSharedLink && canReadFiles
    && (principal?.permissions.includes(jobId ? 'job.read' : 'agent.read') || (!!browserFilePath && (!jobId || !!environmentId)));
  const [browserDirectory, setBrowserDirectory] = useState<{ jobId: string; path: string; environmentId?: string }>();
  const sourceDirectory = browserDirectory?.jobId === jobId ? browserDirectory : undefined;
  const browserEnvironmentId = environmentId || ((jobId || !browserFilePath) ? sourceDirectory?.environmentId : undefined);
  const browserRootPath = browserFilePath
    ? browserFilePath.slice(0, browserFilePath.lastIndexOf('/')) || '/'
    : sourceDirectory?.path || '';
  const needsBrowserContext = !browserRootPath || (!!jobId && !browserEnvironmentId);
  const [browserLoading, setBrowserLoading] = useState(false);
  const [browserError, setBrowserError] = useState('');

  useEffect(() => {
    if (!canBrowseFiles || !fileBrowserOpen || !needsBrowserContext || resolvingShare) return;
    const controller = new AbortController();
    setBrowserLoading(true);
    setBrowserError('');
    const loadWorkingDirectory = async () => {
      if (jobId) {
        const job = await requestPreviewJSON<{ workdir?: string; environmentId?: string }>(`/api/v1/job/${encodeURIComponent(jobId)}`, { signal: controller.signal });
        if (!browserRootPath && !job.workdir?.trim()) throw new Error(t('filePreview.jobDirectoryMissing', { id: jobId }));
        if (!controller.signal.aborted) setBrowserDirectory({ jobId, path: job.workdir || '', environmentId: job.environmentId || 'local' });
        return;
      }
      const { agents } = await requestPreviewJSON<{ agents: AgentSummary[] }>('/api/v1/agent/list', { signal: controller.signal });
      const id = agentId || getLastUsedAgentId();
      const selected = agents.find(item => item.id === id);
      if (agentId && !selected) throw new Error(t('filePreview.agentDirectoryMissing', { id: agentId }));
      const agent = selected || findMainAgent(agents);
      if (!agent) throw new Error(t('settings.agent.selectMain'));
      if (!agent.workdir?.trim()) throw new Error(t('filePreview.agentDirectoryMissing', { id: agent.id }));
      if (!controller.signal.aborted) {
        setBrowserDirectory({ jobId, path: agent.workdir, environmentId: agent.environmentId });
      }
    };
    void loadWorkingDirectory().catch((reason: unknown) => {
      if (controller.signal.aborted) return;
      setBrowserError(reason instanceof Error ? reason.stack || reason.message : String(reason));
    }).finally(() => {
      if (!controller.signal.aborted) setBrowserLoading(false);
    });
    return () => controller.abort();
  }, [canBrowseFiles, fileBrowserOpen, needsBrowserContext, browserRootPath, resolvingShare, agentId, jobId, t]);

  return { canBrowseFiles, browserFilePath, browserRootPath, browserEnvironmentId, needsBrowserContext, browserLoading, browserError };
}

export function FilePreviewPage() {
  const { t } = useTranslation();
  const discard = useDiscardConfirmation();
  const principal = useAuthPrincipal();
  const [{ agentId, jobShareToken }] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      agentId: params.get('agentId')?.trim() || '',
      jobShareToken: params.get('shareToken') || '',
    };
  });
  const [{ requestedPath, fileShareToken, jobId, urlEnvironmentId }, setTarget] = useState(filePreviewTarget);
  const [resolvedPath, setResolvedPath] = useState('');
  const [resolvedEnvironmentId, setResolvedEnvironmentId] = useState<string>();
  const environmentId = resolvedEnvironmentId || urlEnvironmentId;
  const [data, setData] = useState<PreviewContent | null>(null);
  const canReadFiles = principal?.permissions.includes('file.read') ?? false;
  const isPublic = !!fileShareToken && (!canReadFiles || data?.readOnly === true);
  const path = isPublic ? '' : fileShareToken ? resolvedPath : requestedPath;
  const displayPath = canReadFiles ? path : '';
  const name = isPublic ? data?.name || '' : path ? fileNameFromPath(path) : '';
  const fileLabel = name || t(fileShareToken ? 'filePreview.preview' : 'filePreview.noFile');
  const isSharedLink = isPublic || !!jobShareToken;
  const canShareFiles = !isPublic && canReadFiles && (principal?.permissions.includes('file.share') ?? false);
  const canWriteFiles = !isPublic && canReadFiles && (principal?.permissions.includes('file.write') ?? false);
  const markdown = isMarkdownPath(name);
  const html = isHtmlPath(name);
  const articlePreview = markdown || html || (!!fileShareToken && !name);
  const image = isImageFile(name);
  const svg = extensionFromPath(name) === '.svg';
  const pdf = isPdfFile(name);
  const { line, endLine } = filePreviewLines();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!!(requestedPath || fileShareToken));
  const [showSource, setShowSource] = useState(() => defaultSourceView(requestedPath, line));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(false);
  const savingRef = useRef(false);
  const [wrapText, setWrapText] = useState(true);
  const [copied, setCopied] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const [shareError, setShareError] = useState('');
  const [shareToken, setShareToken] = useState('');
  const [shareLoading, setShareLoading] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentCount, setCommentCount] = useState(0);
  const [commentTarget, setCommentTarget] = useState<{ comment: FileComment; request: number }>();
  const commentsButtonRef = useRef<HTMLButtonElement>(null);
  const commentsId = useId();
  const stageRef = useRef<HTMLElement>(null);
  const dirty = editing && draft !== data?.content;
  const previewContent = editing ? draft : data?.content ?? '';
  const hasSource = !!data && !data.binary && !data.truncated && !pdf && (!image || svg);
  let unavailableReason = '';
  if (!loading && data) {
    if ((pdf || image) && data.size > maxEmbeddedFileSize) {
      unavailableReason = pdf ? 'filePreview.pdfTooLarge' : 'filePreview.imageTooLarge';
    } else if (data.truncated && !pdf && (!image || showSource)) {
      unavailableReason = 'filePreview.tooLarge';
    } else if (data.binary && !pdf && !image) {
      unavailableReason = 'filePreview.binaryFile';
    }
  }
  const canEdit = canWriteFiles && hasSource && !loading && !error && data.size <= maxEditableFileSize;
  const markdownReady = markdown && hasSource && !loading;
  const commentsAvailable = !isPublic && canReadFiles && !!path && hasSource && !loading && !error && !editing;
  const previewHandlers = (window as FilePreviewWindow).webkit?.messageHandlers;
  // The scoped bridge lets the native editor and exporter follow the selected file.
  const scopedNativePreview = previewHandlers?.sophiaScopedFilePreview;
  const nativeFilePreview = scopedNativePreview ?? previewHandlers?.sophiaFilePreview;
  const compactPreview = !!(unavailableReason || error);
  const {
    canBrowseFiles, browserFilePath, browserRootPath, browserEnvironmentId, needsBrowserContext, browserLoading, browserError,
  } = usePreviewFileBrowser({ path, environmentId, jobId, agentId, fileBrowserOpen, isSharedLink, resolvingShare: !!fileShareToken && loading });
  const stageMode = compactPreview ? '' : pdf ? 'pdf-mode' : showSource ? 'source-mode' : html ? 'html-mode' : 'reading-mode';

  useEffect(() => {
    if (!nativeFilePreview) return;
    const reportLayout = () => nativeFilePreview.postMessage({ compact: compactPreview, url: window.location.href });
    reportLayout();
    window.addEventListener('pageshow', reportLayout);
    return () => window.removeEventListener('pageshow', reportLayout);
  }, [nativeFilePreview, compactPreview, requestedPath, fileShareToken, jobId, urlEnvironmentId]);

  const closeComments = useCallback(() => {
    setCommentsOpen(false);
    commentsButtonRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!commentsOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) closeComments();
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [closeComments, commentsOpen]);

  const handleFileSelect = useCallback(async (target: ReturnType<typeof filePreviewTarget>, updateHistory = true, signal?: AbortSignal, anchor = '') => {
    if (target.requestedPath === requestedPath && target.fileShareToken === fileShareToken
      && target.jobId === jobId && target.urlEnvironmentId === urlEnvironmentId) return true;
    if (savingRef.current || shareLoading || (dirty && !(await discard(t('filePreview.discardChanges'), signal)))) return false;
    if (signal?.aborted) return false;
    if (updateHistory) {
      const url = new URL(buildFilePreviewUrl(target.requestedPath, target.jobId, undefined, target.urlEnvironmentId ?? ''));
      url.hash = anchor;
      window.history.pushState(window.history.state, '', url);
    }
    setTarget(target);
    setResolvedPath('');
    setResolvedEnvironmentId(undefined);
    setData(null);
    setLoading(!!(target.requestedPath || target.fileShareToken));
    setError('');
    setShowSource(defaultSourceView(target.requestedPath, filePreviewLines().line));
    setEditing(false);
    setDraft('');
    setSaveError('');
    setSaved(false);
    setCopied(false);
    setPathCopied(false);
    setShareError('');
    setShareToken('');
    setShareCopied(false);
    setCommentsOpen(false);
    setCommentCount(0);
    setCommentTarget(undefined);
    stageRef.current?.scrollTo({ top: 0, left: 0 });
    return true;
  }, [requestedPath, fileShareToken, shareLoading, dirty, discard, t, jobId, urlEnvironmentId]);

  const openRelatedFile = useCallback((path: string, anchor: string) => {
    void handleFileSelect({ requestedPath: path, jobId, urlEnvironmentId: environmentId, fileShareToken: '' }, true, undefined, anchor)
      .then(proceeded => { if (proceeded) setFileBrowserOpen(false); });
  }, [handleFileSelect, jobId, environmentId]);

  const reloadFile = useCallback(async () => {
    if (savingRef.current || (dirty && !(await discard(t('filePreview.discardChanges'))))) return;
    setEditing(false);
    setSaved(false);
    setSaveError('');
    setReload(value => value + 1);
  }, [dirty, discard, t]);

  useEffect(() => {
    if (isSharedLink) return;
    let pendingNavigation: AbortController | undefined;
    const handlePopState = async () => {
      pendingNavigation?.abort();
      const controller = new AbortController();
      pendingNavigation = controller;
      const proceeded = await handleFileSelect(filePreviewTarget(), false, controller.signal);
      if (!controller.signal.aborted && !proceeded) {
        const currentUrl = fileShareToken ? buildFileShareUrl(fileShareToken) : buildFilePreviewUrl(path, jobId, undefined, environmentId ?? '');
        window.history.pushState(window.history.state, '', currentUrl);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      pendingNavigation?.abort();
      window.removeEventListener('popstate', handlePopState);
    };
  }, [handleFileSelect, isSharedLink, path, fileShareToken, jobId, environmentId]);

  useEffect(() => {
    if (!dirty && !saving) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [dirty, saving]);

  const handleEdit = useCallback(() => {
    if (!canEdit || !data) return;
    setDraft(data.content);
    setSaveError('');
    setSaved(false);
    setShowSource(true);
    setCommentsOpen(false);
    setEditing(true);
  }, [canEdit, data]);

  const handleCancelEdit = useCallback(async () => {
    if (savingRef.current || (dirty && !(await discard(t('filePreview.discardChanges'))))) return;
    setEditing(false);
    setSaveError('');
  }, [dirty, discard, t]);

  const handleSave = useCallback(async () => {
    if (!canEdit || !editing || !dirty || savingRef.current || !data) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    setSaved(false);
    try {
      await writeFile(path, draft, jobId, { environmentId, version: data?.version });
      // Commit the successful write before refreshing, so a read failure cannot
      // leave the user believing their changes were not saved.
      setData({ content: draft, size: new TextEncoder().encode(draft).length, modified: Date.now(), binary: false, truncated: false });
      setEditing(false);
      setSaved(true);
      try {
        const latest = await readFile(path, jobId, { preview: true, environmentId });
        setData(latest);
      } catch (reason: unknown) {
        const detail = reason instanceof Error ? reason.stack || reason.message : String(reason);
        setSaveError(`${t('filePreview.refreshFailed')}\n${detail}`);
      }
    } catch (reason: unknown) {
      const detail = reason instanceof Error ? reason.stack || reason.message : String(reason);
      setSaveError(`${t('filePreview.saveFailed')}\n${detail}`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [canEdit, editing, dirty, data, path, draft, jobId, environmentId, t]);

  useEffect(() => {
    if (!editing) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [editing, handleSave]);

  useEffect(() => {
    if (!canShareFiles || !path) return;
    const controller = new AbortController();
    void getFileShare({ path, jobId, environmentId }, controller.signal)
      .then(token => {
        if (!controller.signal.aborted) setShareToken(token);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [canShareFiles, path, jobId, environmentId]);

  useEffect(() => {
    document.title = name ? `${name} · 文件预览` : '文件预览';
  }, [name]);

  useEffect(() => {
    if (!requestedPath && !fileShareToken) {
      setError('缺少文件路径。URL 参数 path 是必填项。');
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    const loadFile = async () => {
      let filePath = requestedPath;
      let sourceEnvironmentId = urlEnvironmentId;
      if (fileShareToken && canReadFiles) {
        const endpoint = `/api/v1/file-share/resolve?fileShareToken=${encodeURIComponent(fileShareToken)}`;
        const resolved = await requestPreviewJSON<{ path: string; environmentId?: string; readOnly?: false } | { readOnly: true }>(endpoint, { signal });
        if (signal.aborted) return;
        if (!resolved.readOnly) {
          filePath = resolved.path;
          sourceEnvironmentId = resolved.environmentId;
          setResolvedPath(filePath);
          setShowSource(defaultSourceView(filePath, filePreviewLines().line));
        }
      }
      if (fileShareToken && !filePath) {
        const result = await readSharedPreviewFile(fileShareToken, signal);
        if (signal.aborted) return;
        setShowSource(defaultSourceView(result.name || '', filePreviewLines().line));
        setData(result);
        return;
      }

      const result = await readFile(filePath, jobId, { preview: true, signal, environmentId: sourceEnvironmentId });
      if (!signal.aborted) {
        setResolvedEnvironmentId(sourceEnvironmentId);
        setData(result);
      }
    };
    void loadFile()
      .catch((reason: unknown) => {
        if (signal.aborted) return;
        setData(null);
        setError(reason instanceof Error ? reason.stack || reason.message : String(reason));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [jobId, requestedPath, fileShareToken, canReadFiles, urlEnvironmentId, reload]);

  const sourceLines = useMemo(() => hasSource ? data.content.split('\n') : [], [data, hasSource]);
  const lineCount = sourceLines.length;
  const sourceLanguage = detectLanguage(name);
  const typeLabel = sourceLanguage
    ? getLanguageLabel(name)
    : (extensionFromPath(name).slice(1).toUpperCase() || 'Text');

  const handleCopy = useCallback(() => {
    if (!data) return;
    void copyToClipboard(editing ? draft : data.content).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.stack || reason.message : String(reason));
    });
  }, [data, draft, editing]);

  const handleCopyPath = useCallback(() => {
    if (!displayPath) return;
    void copyToClipboard(displayPath).then(() => {
      setPathCopied(true);
      window.setTimeout(() => setPathCopied(false), 1800);
    }).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.stack || reason.message : String(reason));
    });
  }, [displayPath]);

  const copyShareLink = useCallback(async (link: Promise<string>) => {
    setShareError('');
    try {
      await copyToClipboard(link);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2000);
    } catch (reason) {
      setShareError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  const handleShare = useCallback(async () => {
    if (!path || !canShareFiles || shareLoading) return;
    setShareLoading(true);
    const url = new URL(window.location.href);
    const createShareLink = async () => {
      const token = await createFileShare({ path, environmentId, jobId });
      setShareToken(token);
      return buildConfiguredFileLink(buildFileShareUrl(token, url));
    };
    try {
      await copyShareLink(createShareLink());
    } finally {
      setShareLoading(false);
    }
  }, [path, canShareFiles, shareLoading, copyShareLink, environmentId, jobId]);

  const handleCopyShareLink = useCallback(() => {
    if (!shareToken) return;
    void copyShareLink(buildConfiguredFileLink(buildFileShareUrl(shareToken)));
  }, [shareToken, copyShareLink]);

  const handleUnshare = useCallback(async () => {
    if (!shareToken || shareLoading) return;
    setShareLoading(true);
    setShareError('');
    try {
      await revokeFileShare(shareToken);
      setShareToken('');
      setShareCopied(false);
      if (fileShareToken === shareToken) {
        const url = new URL(window.location.href);
        url.searchParams.delete('fileShareToken');
        url.searchParams.set('path', path);
        if (environmentId) url.searchParams.set('environmentId', environmentId);
        window.history.replaceState(window.history.state, '', url);
        setTarget(current => ({ ...current, requestedPath: path, fileShareToken: '', urlEnvironmentId: environmentId }));
        setResolvedPath('');
      }
    } catch (reason) {
      setShareError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setShareLoading(false);
    }
  }, [fileShareToken, path, shareToken, shareLoading, environmentId]);

  const serveUrl = isPublic ? buildSharedFileServeUrl(fileShareToken) : buildServeFileUrl(path, environmentId, jobId);
  const editStatus = editing ? t(dirty ? 'filePreview.unsaved' : 'filePreview.editing') : saved ? t('filePreview.saved') : '';
  const fileActionClass = markdownReady ? undefined : 'file-preview-button';
  const fileActionLabel = (
    key: string,
    icon: ComponentProps<typeof ReaderIcon>['name'],
    status?: 'copied' | 'sharing',
  ) => {
    const label = t(`filePreview.${key}`);
    const title = status ? t(`filePreview.${status}`) : label;
    return {
      'aria-label': status ? label : undefined,
      children: <>{(markdownReady || icon === 'folderCopy' || icon === 'share' || icon === 'unlink') &&
        <ReaderIcon name={status === 'copied' ? 'check' : icon} />}{title}</>,
    };
  };

  const browseLabel = t('filePreview.browseDirectory');
  const toggleBrowser = () => setFileBrowserOpen(open => !open);
  const fileActions = (
    <>
      {hasSource && showSource && !markdownReady && (
        <button type="button" className={`file-preview-button${wrapText ? ' active' : ''}`}
          aria-pressed={wrapText} onClick={() => setWrapText(value => !value)} {...fileActionLabel('wrapText', 'wrap')} />
      )}
      {hasSource && !isSharedLink && (!image || showSource) && (
        <button type="button" className={fileActionClass} onClick={handleCopy} {...fileActionLabel('copyContent', 'copy', copied ? 'copied' : undefined)} />
      )}
      {data && displayPath && !isSharedLink && (
        <>
          {!markdownReady && <button type="button" className={fileActionClass} onClick={handleCopyPath}
            {...fileActionLabel('copyLocalPath', 'folderCopy', pathCopied ? 'copied' : undefined)} />}
          <a className={fileActionClass} href={`${serveUrl}&download=1`} download={name} onClick={event => {
            if (!nativeFilePreview) return;
            event.preventDefault();
            nativeFilePreview.postMessage({ download: displayPath, url: window.location.href });
          }} {...fileActionLabel('download', 'download')} />
        </>
      )}
      {canShareFiles && data && !shareToken && (
        <button type="button" className={fileActionClass} onClick={handleShare} disabled={shareLoading} {...fileActionLabel('share', 'share', shareLoading ? 'sharing' : undefined)} />
      )}
      {canShareFiles && shareToken && (
        <>
          <button type="button" className={fileActionClass} onClick={handleCopyShareLink} disabled={shareLoading} {...fileActionLabel('copyShareLink', 'share', shareCopied ? 'copied' : undefined)} />
          <button type="button" className={fileActionClass} onClick={handleUnshare} disabled={shareLoading} {...fileActionLabel('stopSharing', 'unlink')} />
        </>
      )}
      {commentsAvailable && !markdownReady && (
        <button ref={commentsButtonRef} type="button" className="file-preview-button file-preview-comments-toggle"
          aria-expanded={commentsOpen} aria-controls={commentsOpen ? commentsId : undefined} onClick={() => setCommentsOpen(value => !value)}>
          <ReaderIcon name="comment" />{t('fileComments.title')}{commentCount > 0 && <output>{commentCount}</output>}
        </button>
      )}
      {!isPublic && (
        <a className={markdownReady ? undefined : 'file-preview-button file-preview-return'} href={buildReturnUrl()} {...fileActionLabel('returnToSophia', 'back')} />
      )}
    </>
  );

  const editActions = (
    <>
      {editStatus && <span className="file-preview-edit-status" role="status">{editStatus}</span>}
      {canEdit && showSource && !editing && <button type="button" className="file-preview-button" onClick={handleEdit} disabled={saving}>{t('filePreview.edit')}</button>}
      {editing && (
        <>
          <button type="button" className="file-preview-button active" onClick={() => void handleSave()} disabled={!dirty || saving}>{t(saving ? 'filePreview.saving' : 'filePreview.save')}</button>
          <button type="button" className="file-preview-button" onClick={handleCancelEdit} disabled={saving}>{t('filePreview.cancel')}</button>
        </>
      )}
    </>
  );
  const editor = editing && data ? (
    <section className="file-preview-source" aria-label={t('filePreview.source')}>
      <textarea
        className="file-preview-editor"
        aria-label={t('filePreview.editor')}
        value={draft}
        onChange={event => {
          // Textareas normalize newlines to LF. Keep the file's CRLF convention.
          const value = event.target.value;
          const crlf = data.content.includes('\r\n') && !/(?<!\r)\n/.test(data.content);
          setDraft(crlf ? value.replace(/\r?\n/g, '\r\n') : value);
          setSaved(false);
        }}
        readOnly={saving}
        wrap={wrapText ? 'soft' : 'off'}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoFocus
      />
    </section>
  ) : null;

  const notices = (
    <>
      {saveError && <pre className="file-preview-save-error" role="alert">{saveError}</pre>}
      {shareError && <pre className="file-preview-save-error" role="alert">{shareError}</pre>}
      {browserLoading && fileBrowserOpen && needsBrowserContext && <div className="file-preview-notice" role="status">{t('filePreview.loadingDirectory')}</div>}
      {browserError && fileBrowserOpen && needsBrowserContext && <pre className="file-preview-save-error" role="alert">{browserError}</pre>}
      {canBrowseFiles && fileBrowserOpen && !needsBrowserContext && (
        <div id="file-preview-browser">
          <FileBrowser
            rootPath={browserRootPath}
            jobId={jobId}
            environmentId={browserEnvironmentId}
            allowEnvironmentSwitch={!nativeFilePreview || !!scopedNativePreview}
            selectedPath={browserFilePath}
            onFileSelect={async (requestedPath, urlEnvironmentId, selectedJobId) => {
              const nextJobId = selectedJobId || '';
              const sameFile = requestedPath === browserFilePath && urlEnvironmentId === browserEnvironmentId && nextJobId === jobId;
              if (sameFile || await handleFileSelect({ requestedPath, urlEnvironmentId, jobId: nextJobId, fileShareToken: '' })) setFileBrowserOpen(false);
            }}
            onClose={() => setFileBrowserOpen(false)}
          />
        </div>
      )}
    </>
  );

  if (markdownReady && !error) {
    return (
      <SingleFileReader
        key={JSON.stringify([principal?.user.id, environmentId, jobId, path || fileShareToken])}
        name={name} path={path} environmentId={environmentId} jobId={jobId} userId={principal?.user.id}
        data={editing && !showSource ? { ...data, content: draft } : data}
        shareToken={isPublic ? fileShareToken : undefined}
        source={showSource} wrapSource={wrapText} line={line} endLine={endLine} saving={saving}
        commentsEnabled={commentsAvailable} canWriteComments={canWriteFiles} canDeleteOthers={principal?.permissions.includes('system.manage') ?? false}
        editor={showSource ? editor : null}
        sourceActions={<div className="single-file-source-actions">
          <button type="button" className="file-preview-button" aria-pressed={wrapText} onClick={() => setWrapText(value => !value)}>{t('filePreview.wrapText')}</button>
          {editActions}
        </div>}
        actions={canBrowseFiles && (
          <button type="button" className="icon-btn" title={browseLabel} aria-label={browseLabel}
            aria-expanded={fileBrowserOpen} aria-controls={fileBrowserOpen ? 'file-preview-browser' : undefined} onClick={toggleBrowser}>
            <ReaderIcon name="folder" />
          </button>
        )}
        menuActions={fileActions} notices={notices} onSourceChange={setShowSource}
        onOpenFile={canReadFiles && path && !isSharedLink ? openRelatedFile : undefined} onReload={reloadFile}
      />
    );
  }

  const handleCommentJump = (comment: FileComment) => {
    if (!comment.startLine) return;
    setCommentTarget(previous => ({ comment, request: (previous?.request ?? 0) + 1 }));
    setShowSource(true);
  };

  return (
    <div className="file-preview-page">
      <header className="file-preview-toolbar">
        <div className="file-preview-identity">
          <button type="button" className={`file-preview-icon${fileBrowserOpen ? ' active' : ''}`}
            title={t(isSharedLink ? 'filePreview.browseDisabledOnShare' : 'filePreview.browseDirectory')}
            aria-label={browseLabel} aria-expanded={fileBrowserOpen} aria-controls="file-preview-browser"
            disabled={!canBrowseFiles} onClick={toggleBrowser}>
            <PreviewIcon />
          </button>
          <div className="file-preview-title-group">
            <strong aria-describedby={displayPath ? 'file-preview-path-tooltip' : undefined}>{fileLabel}</strong>
            {displayPath && (
              <>
                <span className="file-preview-path" aria-describedby="file-preview-path-tooltip">{displayPath}</span>
                <span id="file-preview-path-tooltip" className="file-preview-path-tooltip" role="tooltip">{displayPath}</span>
              </>
            )}
          </div>
          {!markdown && <span className="file-preview-type">{typeLabel}</span>}
          {data && <span className="file-preview-meta">{formatFileSize(data.size)}{hasSource && (!image || showSource) && ` · ${t('filePreview.lines', { count: lineCount })}`}</span>}
        </div>
        <div className="file-preview-actions">
          {(html || svg) && hasSource && (
            <div className="segmented-control file-preview-segmented" role="group" aria-label={t('filePreview.viewMode')}>
              <button type="button" className="segmented-control-option" aria-pressed={!showSource} disabled={saving} onClick={() => setShowSource(false)}>{t('filePreview.preview')}</button>
              <button type="button" className="segmented-control-option" aria-pressed={showSource} disabled={saving} onClick={() => setShowSource(true)}>{t('filePreview.source')}</button>
            </div>
          )}
          {editActions}
          {fileActions}
        </div>
      </header>
      {notices}
      <div className="file-preview-workspace">
        <main ref={stageRef} className={`file-preview-stage ${stageMode}`}>
          {loading && (articlePreview ? (
            <ArticleLoadingSkeleton className="file-preview-document" label={t('filePreview.loadingFile')} />
          ) : (
            <div className="file-preview-state" role="status">
              <span className="file-preview-spinner" aria-hidden="true" />
              <strong>{t('filePreview.loadingFile')}</strong>
              {displayPath && <span>{displayPath}</span>}
            </div>
          ))}
          {!loading && error && (
            <div className="file-preview-error" role="alert">
              <span>{t('filePreview.loadFailed')}</span>
              <h1>{fileLabel}</h1>
              <pre>{error}</pre>
            </div>
          )}
          {unavailableReason && (
            <div className="file-preview-state file-preview-unavailable" role="status">
              <strong>{t(unavailableReason)}</strong>
              {!isSharedLink && <span>{t('filePreview.downloadToView')}</span>}
            </div>
          )}
          {!loading && data && pdf && !unavailableReason && (
            <iframe className="file-preview-pdf-frame" title={t('filePreview.pdfFrameTitle', { name })} src={serveUrl}
              referrerPolicy={isPublic ? 'no-referrer' : undefined} />
          )}
          {!loading && data && image && !showSource && !unavailableReason && <FilePreviewImage key={serveUrl} name={name} src={serveUrl} />}
          {!loading && hasSource && !showSource && html && <HtmlPreviewDocument content={previewContent} title={name} />}
          {!loading && hasSource && showSource && (editor ?? (
            <section className="file-preview-source" aria-label={t('filePreview.source')}>
              <SourceCode lines={sourceLines} path={name} classPrefix="file-preview-source" scrollClassName="file-preview-source-scroll"
                wrapText={wrapText} line={commentTarget?.comment.startLine ?? line}
                endLine={commentTarget?.comment.endLine ?? (commentTarget ? undefined : endLine)} scrollRequest={commentTarget?.request} />
            </section>
          ))}
        </main>
        {commentsAvailable && principal && (
          <FilePreviewComments key={`${principal.user.id}:${environmentId || jobId}:${path}`} id={commentsId} path={path} environmentId={environmentId} jobId={jobId}
            userId={principal.user.id} canWrite={canWriteFiles} canDeleteOthers={principal.permissions.includes('system.manage')} open={commentsOpen}
            anchored={showSource} stageRef={stageRef} lines={sourceLines} active={commentTarget?.comment.id}
            onOpen={() => setCommentsOpen(true)} onClose={closeComments} onCount={setCommentCount} onJump={handleCommentJump} onClearActive={() => setCommentTarget(undefined)} />
        )}
      </div>
    </div>
  );
}
