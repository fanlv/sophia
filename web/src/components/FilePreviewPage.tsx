import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { useTranslation } from 'react-i18next';
import { buildConfiguredFileLink, buildFileShareUrl, filePreviewLines, requestPreviewJSON } from '../api/fileShare';
import type { FileComment } from '../api/fileComments';
import { copyToClipboard } from '../utils/clipboard';
import { buildFilePreviewUrl, buildServeFileUrl, decodePathTarget, fileNameFromPath, formatFileSize, isImageFile, isPdfFile, maxEditableFileSize, maxEmbeddedFileSize, readFile, writeFile, type FileContent } from '../utils/file';
import { detectLanguage, getLanguageLabel } from '../utils/syntaxHighlight';
import { useAuthPrincipal } from '../auth';
import { useDiscardConfirmation } from '../contexts/Confirmation';
import type { AgentSummary } from '../types';
import { findMainAgent, getLastUsedAgentId } from '../utils/agent';
import { FileBrowser } from './FileBrowser';
import { FilePreviewComments } from './FilePreviewComments';
import { ArticleLoadingSkeleton } from './LoadingSkeleton';
import { ReaderCodeBlock } from './ReaderCodeBlock';
import { ReaderIcon, ReaderOutline, ReaderSettings } from './ReaderControls';
import { SourceCode } from './FileViewer/SourceCode';
import { useIsMobile } from '../hooks/useIsMobile';
import { defaultReaderPreferences, useReaderPreferences, type ReaderPreferences } from '../hooks/useReaderPreferences';
import { assignMarkdownHeadingIds, observeMarkdownReadingPosition, type MarkdownOutlineItem } from '../utils/markdownOutline';
import { findCommentBlock, rehypeFileCommentLines } from '../utils/fileCommentAnchor';
import './FilePreviewPage.css';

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
const externalUrlPattern = /^(?:https?:|mailto:|tel:|data:)/i;
const externalResourceUrlPattern = /^(?:https?:|data:|blob:)/i;
const fileReaderDefaults: ReaderPreferences = { ...defaultReaderPreferences, font: 'serif' };
const narrowFileReaderDefaults = { ...fileReaderDefaults, size: 16 };
const markdownSanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    p: [...(defaultSchema.attributes?.p || []), ['align', 'center', 'left', 'right']],
  },
};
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

function decodeLocalTarget(target: string): string {
  return decodePathTarget(target.split(/[?#]/, 1)[0]);
}

function normalizeLocalPath(baseFilePath: string, target: string): string {
  const decodedTarget = decodeLocalTarget(target);
  if (decodedTarget.startsWith('/')) return decodedTarget;

  const baseParts = baseFilePath.split('/').slice(0, -1);
  for (const part of decodedTarget.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (baseParts.length > 1) baseParts.pop();
      continue;
    }
    baseParts.push(part);
  }
  return baseParts.join('/') || '/';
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

function buildSharedFileServeUrl(fileShareToken: string, asset?: string): string {
  const params = new URLSearchParams({ fileShareToken });
  if (asset) params.set('asset', asset);
  return `/api/v1/public/file-preview/serve-file?${params}`;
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

const headingScrollKeys = new Set(['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ']);

// Images and diagrams above a heading often have no height until their bytes
// arrive. A one-shot smooth scroll records the destination before that growth
// and then stops, leaving the viewport a few sections short of the heading.
function layoutPendingAbove(article: HTMLElement, block: Element): boolean {
  const limit = block.getBoundingClientRect().top + 4;
  const pending = article.querySelectorAll<HTMLElement>('img, .file-preview-image-loading, .mermaid-diagram.is-loading');
  for (const node of pending) {
    if (node.getBoundingClientRect().top > limit) continue;
    if (node instanceof HTMLImageElement && node.complete) continue;
    return true;
  }
  return false;
}

function scrollStageToBlock(
  stage: HTMLElement,
  article: HTMLElement,
  findBlock: () => Element | null,
  inset: (block: Element) => number,
  behavior: ScrollBehavior,
): () => void {
  if (!findBlock()) return () => {};

  const alignmentDelta = (block: Element) => block.getBoundingClientRect().top - stage.getBoundingClientRect().top - inset(block);
  const deadline = performance.now() + 8000;
  const previousAnchor = stage.style.overflowAnchor;
  let stopped = false;
  let raf = 0;
  let settleTimer = 0;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (raf) window.cancelAnimationFrame(raf);
    window.clearTimeout(settleTimer);
    observer.disconnect();
    article.removeEventListener('load', wake, true);
    article.removeEventListener('error', wake, true);
    stage.removeEventListener('wheel', onUser);
    stage.removeEventListener('touchmove', onUser);
    stage.removeEventListener('pointerdown', onUser);
    window.removeEventListener('keydown', onKey);
    stage.style.overflowAnchor = previousAnchor;
  };

  const wake = () => {
    if (stopped || raf !== 0) return;
    window.clearTimeout(settleTimer);
    settleTimer = 0;
    raf = window.requestAnimationFrame(tick);
  };

  const onUser = () => stop();
  const onKey = (event: KeyboardEvent) => {
    if (headingScrollKeys.has(event.key)) stop();
  };

  const observer = new ResizeObserver(wake);
  stage.style.overflowAnchor = 'none';
  observer.observe(article);
  observer.observe(stage);
  article.addEventListener('load', wake, true);
  article.addEventListener('error', wake, true);
  stage.addEventListener('wheel', onUser, { passive: true });
  stage.addEventListener('touchmove', onUser, { passive: true });
  stage.addEventListener('pointerdown', onUser);
  window.addEventListener('keydown', onKey);

  const tick = () => {
    raf = 0;
    if (stopped) return;
    const block = findBlock();
    if (!block) {
      stop();
      return;
    }

    const delta = alignmentDelta(block);
    const pending = layoutPendingAbove(article, block);
    const timedOut = performance.now() > deadline;

    if (Math.abs(delta) > 2) {
      const distance = Math.abs(delta);
      // Keep chasing the heading's live position. A fixed ease toward the
      // distance measured at click time ends early once diagrams above it load.
      const cap = behavior === 'smooth' ? Math.max(distance * 0.2, 72) : distance;
      const before = stage.scrollTop;
      stage.scrollTop += Math.sign(delta) * Math.min(distance, cap);
      if (stage.scrollTop !== before) {
        raf = window.requestAnimationFrame(tick);
        return;
      }
      if (!pending || timedOut) {
        stop();
        return;
      }
    }

    if ((pending && !timedOut) || Math.abs(delta) > 2) {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(wake, 120);
      return;
    }

    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      settleTimer = 0;
      if (stopped) return;
      const node = findBlock();
      if (!node) {
        stop();
        return;
      }
      const stillOff = Math.abs(alignmentDelta(node)) > 2;
      const stillPending = layoutPendingAbove(article, node) && performance.now() <= deadline;
      if (stillOff || stillPending) {
        wake();
        return;
      }
      stop();
    }, 200);
  };

  raf = window.requestAnimationFrame(tick);
  return stop;
}

function scrollStageToHeading(stage: HTMLElement, article: HTMLElement, headingId: string, behavior: ScrollBehavior) {
  return scrollStageToBlock(
    stage,
    article,
    () => article.querySelector(`#${CSS.escape(headingId)}`),
    heading => Number.parseFloat(getComputedStyle(heading).scrollMarginTop) || 0,
    behavior,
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

function MarkdownPreviewImage({ basePath, src, alt, fileShareToken, environmentId, jobId }: { basePath: string; src: string; alt: string; fileShareToken: string; environmentId?: string; jobId?: string }) {
  const external = externalResourceUrlPattern.test(src);
  const [blobUrl, setBlobUrl] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setBlobUrl('');
    setFailed(false);
    if (!src || external) return;

    const controller = new AbortController();
    let objectUrl = '';
    const serveUrl = fileShareToken
      ? buildSharedFileServeUrl(fileShareToken, decodeLocalTarget(src))
      : buildServeFileUrl(normalizeLocalPath(basePath, src), environmentId, jobId);
    void fetch(serveUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          const detail = await response.text();
          throw new Error(`GET ${serveUrl} returned HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}${detail ? `\n${detail}` : ''}`);
        }
        return response.blob();
      })
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch((reason: unknown) => {
        if (reason instanceof DOMException && reason.name === 'AbortError') return;
        console.error('[FilePreview] failed to load image', reason);
        setFailed(true);
      });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [basePath, external, fileShareToken, src, environmentId, jobId]);

  if (!src) return null;
  if (failed) return <span className="file-preview-image-error">图片加载失败：{alt || (fileShareToken && !external ? fileNameFromPath(src) : src)}</span>;
  if (!external && !blobUrl) return <span className="file-preview-image-loading">正在加载图片…</span>;

  return (
    <img
      src={external ? src : blobUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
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
  const [markdownOutline, setMarkdownOutline] = useState<MarkdownOutlineItem[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string>();
  const [readingProgress, setReadingProgress] = useState(0);
  const [openPanel, setOpenPanel] = useState<'settings' | 'outline' | 'comments' | 'actions' | null>(null);
  const [commentCount, setCommentCount] = useState(0);
  const [commentTarget, setCommentTarget] = useState<{ comment: FileComment; request: number }>();
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenRequested = useRef(false);
  const pageRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLElement>(null);
  const actionsButtonRef = useRef<HTMLButtonElement>(null);
  const actionsPanelRef = useRef<HTMLDivElement>(null);
  const settingsPanelRef = useRef<HTMLElement>(null);
  const settingsCloseRef = useRef<HTMLButtonElement>(null);
  const actionsId = useId();
  const settingsId = useId();
  const outlineId = useId();
  const commentsId = useId();
  const stageRef = useRef<HTMLElement>(null);
  const markdownArticleRef = useRef<HTMLElement>(null);
  const cancelReadingScrollRef = useRef<(() => void) | null>(null);
  const initialHeadingPending = useRef(true);
  const readingPosition = useRef<{ index: number; offset: number; top: number } | null>(null);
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
  const hasOutline = markdownReady && !showSource && markdownOutline.length > 0;
  const commentsAvailable = !isPublic && canReadFiles && !!path && hasSource && !loading && !error && !editing;
  const compactToolbar = useIsMobile(960) && markdown;
  const defaults = useIsMobile(860) ? narrowFileReaderDefaults : fileReaderDefaults;
  const { preferences, appearance, style, setPreferences } = useReaderPreferences('quartet-file-reader', defaults);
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

  const rememberReadingPosition = useCallback(() => {
    const article = markdownArticleRef.current;
    const stage = stageRef.current;
    if (!article || !stage || readingPosition.current) return;
    cancelReadingScrollRef.current?.();
    const top = stage.getBoundingClientRect().top;
    const index = Array.from(article.children).findIndex(block => block.getBoundingClientRect().bottom > top);
    const block = article.children[index];
    readingPosition.current = {
      index,
      offset: block ? block.getBoundingClientRect().top - top : 0,
      top: stage.scrollTop,
    };
  }, []);

  const changeSource = useCallback((show: boolean) => {
    if (show) rememberReadingPosition();
    setOpenPanel(null);
    setShowSource(show);
  }, [rememberReadingPosition]);

  const changeFullscreen = useCallback((enabled: boolean) => {
    rememberReadingPosition();
    fullscreenRequested.current = enabled;
    setFullscreen(enabled);
    setOpenPanel(null);
    if (enabled) setFileBrowserOpen(false);

    const page = pageRef.current;
    if (enabled && page && document.fullscreenEnabled) {
      void page.requestFullscreen().then(() => {
        if (!fullscreenRequested.current && document.fullscreenElement === page) return document.exitFullscreen();
      }).catch(() => {
        // The focus layout also works in browsers that deny element fullscreen.
      });
    } else if (!enabled && page && document.fullscreenElement === page) {
      void document.exitFullscreen().catch(() => {});
    }
  }, [rememberReadingPosition]);

  const closePanel = useCallback(() => {
    setOpenPanel(null);
    const trigger = toolbarRef.current?.querySelector<HTMLButtonElement>('.reader-button[aria-expanded="true"], .file-preview-comments-toggle[aria-expanded="true"]');
    (trigger ?? actionsButtonRef.current)?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    let nativeFullscreen = false;
    const onFullscreenChange = () => {
      const previous = nativeFullscreen;
      nativeFullscreen = document.fullscreenElement === pageRef.current;
      if (previous && !nativeFullscreen && fullscreenRequested.current) {
        rememberReadingPosition();
        fullscreenRequested.current = false;
        setFullscreen(false);
        setOpenPanel(null);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [rememberReadingPosition]);

  useEffect(() => {
    if (openPanel !== 'settings' && openPanel !== 'actions') return;
    if (openPanel === 'actions' && !compactToolbar) {
      setOpenPanel(null);
      return;
    }
    if (openPanel === 'settings') settingsCloseRef.current?.focus({ preventScroll: true });
    const panel = openPanel === 'settings' ? settingsPanelRef.current : actionsPanelRef.current;
    const trigger = compactToolbar ? actionsButtonRef.current : toolbarRef.current?.querySelector('.file-preview-reading-settings');
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !panel?.contains(target) && !trigger?.contains(target)) {
        setOpenPanel(null);
      }
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [openPanel, compactToolbar]);

  useEffect(() => {
    if (!openPanel && !fullscreen && !(markdownReady && showSource && !editing)) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (openPanel) closePanel();
      else if (fullscreen) changeFullscreen(false);
      else {
        changeSource(false);
        stageRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [openPanel, fullscreen, markdownReady, showSource, editing, closePanel, changeFullscreen, changeSource]);

  const handleFileSelect = useCallback(async (target: ReturnType<typeof filePreviewTarget>, updateHistory = true, signal?: AbortSignal) => {
    if (target.requestedPath === requestedPath && target.fileShareToken === fileShareToken
      && target.jobId === jobId && target.urlEnvironmentId === urlEnvironmentId) return true;
    if (savingRef.current || shareLoading || (dirty && !(await discard(t('filePreview.discardChanges'), signal)))) return false;
    if (signal?.aborted) return false;
    if (updateHistory) {
      window.history.pushState(window.history.state, '', buildFilePreviewUrl(target.requestedPath, target.jobId, undefined, target.urlEnvironmentId ?? ''));
    }
    if (fullscreen) changeFullscreen(false);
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
    setOpenPanel(null);
    setCommentCount(0);
    setCommentTarget(undefined);
    setMarkdownOutline([]);
    setActiveHeadingId(undefined);
    setReadingProgress(0);
    initialHeadingPending.current = true;
    readingPosition.current = null;
    cancelReadingScrollRef.current?.();
    cancelReadingScrollRef.current = null;
    stageRef.current?.scrollTo({ top: 0, left: 0 });
    return true;
  }, [requestedPath, fileShareToken, shareLoading, dirty, discard, fullscreen, changeFullscreen, t, jobId, urlEnvironmentId]);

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
    setOpenPanel(null);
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
      setData({ content: draft, size: new TextEncoder().encode(draft).length, binary: false, truncated: false });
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
    const params = new URLSearchParams({ path });
    if (jobId) params.set('jobId', jobId);
    if (environmentId) params.set('environmentId', environmentId);
    void fetch(`/api/v1/file-share/get?${params}`, { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json() as { shared?: boolean; token?: string };
        if (!res.ok || controller.signal.aborted) return;
        setShareToken(data.shared ? data.token || '' : '');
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
  }, [jobId, requestedPath, fileShareToken, canReadFiles, urlEnvironmentId]);

  useLayoutEffect(() => {
    if (!markdownReady || showSource) return;

    const article = markdownArticleRef.current;
    const stage = stageRef.current;
    if (!article || !stage) return;

    const outline = assignMarkdownHeadingIds(article);
    setMarkdownOutline(outline);
    const stopObserving = observeMarkdownReadingPosition(stage, article, outline, (activeId, progress) => {
      setActiveHeadingId(activeId);
      setReadingProgress(progress);
    });

    if (initialHeadingPending.current && outline.length > 0) {
      initialHeadingPending.current = false;
      let hash = window.location.hash.slice(1);
      try {
        hash = decodeURIComponent(hash);
      } catch {
        // Keep a malformed hash literal instead of letting it break the preview.
      }
      if (outline.some(item => item.id === hash)) {
        cancelReadingScrollRef.current = scrollStageToHeading(stage, article, hash, 'auto');
      }
    }

    return () => {
      stopObserving();
      cancelReadingScrollRef.current?.();
      cancelReadingScrollRef.current = null;
    };
  }, [markdownReady, showSource, previewContent]);

  useLayoutEffect(() => {
    const position = readingPosition.current;
    const stage = stageRef.current;
    const article = markdownArticleRef.current;
    if (!position || !stage || !article || !markdownReady || showSource) return;
    const findBlock = () => article.children.item(position.index);
    cancelReadingScrollRef.current?.();
    if (position.top > 0 && findBlock()) {
      cancelReadingScrollRef.current = scrollStageToBlock(stage, article, findBlock, () => position.offset, 'auto');
    } else {
      stage.scrollTop = position.top;
    }
    readingPosition.current = null;
  }, [fullscreen, markdownReady, preferences, showSource]);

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
      const endpoint = '/api/v1/file-share/create';
      const data = await requestPreviewJSON<{ token?: string }>(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, environmentId, jobId }),
      });
      if (!data.token) throw new Error(`POST ${endpoint} returned no token\n${JSON.stringify(data)}`);
      setShareToken(data.token);
      return buildConfiguredFileLink(buildFileShareUrl(data.token, url));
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
      await requestPreviewJSON('/api/v1/file-share/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: shareToken }),
      });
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

  const handleOutlineSelect = useCallback((id?: string) => {
    const article = markdownArticleRef.current;
    const stage = stageRef.current;
    if (!article || !stage) return;
    const heading = id ? article.querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null;
    if (id && !heading) return;

    setOpenPanel(null);
    if (heading) heading.tabIndex = -1;
    window.requestAnimationFrame(() => (heading ?? stage).focus({ preventScroll: true }));
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    cancelReadingScrollRef.current?.();
    if (id) {
      cancelReadingScrollRef.current = scrollStageToHeading(stage, article, id, behavior);
      setActiveHeadingId(id);
    } else {
      cancelReadingScrollRef.current = null;
      stage.scrollTo({ top: 0, behavior });
    }
    const url = new URL(window.location.href);
    url.hash = id ?? '';
    window.history.replaceState(window.history.state, '', url);
  }, []);

  const handleCommentJump = (comment: FileComment) => {
    if (!comment.startLine) return;
    setCommentTarget(previous => ({ comment, request: (previous?.request ?? 0) + 1 }));
    const stage = stageRef.current;
    const article = markdownArticleRef.current;
    const block = article && findCommentBlock(article, comment.startLine);
    if (stage && article && block) {
      cancelReadingScrollRef.current?.();
      cancelReadingScrollRef.current = scrollStageToBlock(stage, article,
        () => block.isConnected ? block : null, () => 28,
        window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');
    } else {
      setShowSource(true);
    }
  };

  const markdownComponents = useMemo<Components>(() => ({
    a: ({ href, children }) => {
      const target = href || '';
      if (!target || target.startsWith('#')) return <a href={target}>{children}</a>;
      if (externalUrlPattern.test(target)) {
        return <a href={target} target="_blank" rel="noopener noreferrer">{children}</a>;
      }
      if (isPublic) return <>{children}</>;
      const localPath = normalizeLocalPath(path, target);
      return <a href={buildFilePreviewUrl(localPath, jobId, undefined, environmentId)} target="_blank" rel="noopener noreferrer">{children}</a>;
    },
    img: ({ src, alt }) => {
      const target = typeof src === 'string' ? src : '';
      return <MarkdownPreviewImage basePath={path} src={target} alt={alt || ''} fileShareToken={isPublic ? fileShareToken : ''} environmentId={environmentId} jobId={jobId} />;
    },
    table: ({ children }) => <div className="reader-table"><table>{children}</table></div>,
  }), [path, fileShareToken, isPublic, environmentId, jobId]);
  const markdownBody = useMemo(() => {
    const components: Components = {
      ...markdownComponents,
      pre: ({ node: _node, ...props }) => <ReaderCodeBlock {...props} appearance={appearance} filePreview />,
    };
    return (
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, markdownSanitizeSchema], rehypeFileCommentLines]}
        components={components}
      >
        {previewContent}
      </ReactMarkdown>
    );
  }, [markdownComponents, appearance, previewContent]);

  const serveUrl = isPublic ? buildSharedFileServeUrl(fileShareToken) : buildServeFileUrl(path, environmentId, jobId);

  const sourceLabel = t(showSource ? 'pushMessages.returnToReading' : 'pushMessages.viewSource');
  const fullscreenLabel = t(fullscreen ? 'pushMessages.exitFullscreen' : 'pushMessages.fullscreen');
  const settingsLabel = t('pushMessages.settings');
  const outlineLabel = t('pushMessages.outline');
  const moreActionsLabel = t('filePreview.moreActions');
  const editStatus = editing ? t(dirty ? 'filePreview.unsaved' : 'filePreview.editing')
    : saved && !saveError ? t('filePreview.saved') : '';
  const outlineInMenu = compactToolbar && (editing || fullscreen);
  const showFileActions = !fullscreen && (!isPublic || showSource);
  const togglePanel = (panel: NonNullable<typeof openPanel>) => setOpenPanel(current => current === panel ? null : panel);
  const changePreferences = (next?: ReaderPreferences) => {
    rememberReadingPosition();
    setPreferences(next);
  };

  const fileActionClass = markdownReady || compactToolbar ? 'reader-button' : 'file-preview-button';
  const settingsButton = (
    <button
      type="button" className={compactToolbar ? 'reader-button' : 'reader-button file-preview-reading-settings'}
      aria-label={settingsLabel} title={settingsLabel}
      aria-haspopup="dialog" aria-expanded={openPanel === 'settings'}
      aria-controls={openPanel === 'settings' ? settingsId : undefined}
      onClick={() => togglePanel('settings')}
    >{compactToolbar ? <><ReaderIcon name="type" />{settingsLabel}</> : 'Aa'}</button>
  );
  const outlineButton = hasOutline && (
    <button
      type="button" className="reader-button reader-outline-toggle"
      aria-label={outlineLabel} title={outlineLabel}
      aria-expanded={openPanel === 'outline'} aria-controls={outlineId}
      onClick={() => togglePanel('outline')}
    >
      <ReaderIcon name="contents" />
      {outlineInMenu && outlineLabel}
    </button>
  );
  const commentsButton = commentsAvailable && (
    <button type="button" className={`${fileActionClass} file-preview-comments-toggle`}
      aria-label={t('fileComments.title')} title={t('fileComments.title')}
      aria-expanded={openPanel === 'comments'} aria-controls={openPanel === 'comments' ? commentsId : undefined}
      onClick={() => togglePanel('comments')}>
      <ReaderIcon name="comment" />
      {(!markdownReady || compactToolbar) && t('fileComments.title')}
      {commentCount > 0 && <output aria-label={t('fileComments.count', { count: commentCount })}>{commentCount}</output>}
    </button>
  );
  const fullscreenButton = (
    <button
      type="button" className="reader-button"
      aria-label={fullscreenLabel} title={fullscreenLabel}
      aria-keyshortcuts={fullscreen ? 'Escape' : undefined}
      onClick={() => {
        actionsButtonRef.current?.focus({ preventScroll: true });
        changeFullscreen(!fullscreen);
      }}
    >
      <ReaderIcon name={fullscreen ? 'collapse' : 'expand'} />
      {compactToolbar && !fullscreen && fullscreenLabel}
    </button>
  );
  const fileActionLabel = (
    key: string,
    icon: ComponentProps<typeof ReaderIcon>['name'],
    status?: 'copied' | 'sharing',
  ) => {
    const label = t(`filePreview.${key}`);
    const title = status ? t(`filePreview.${status}`) : label;
    const glyph = <ReaderIcon name={status === 'copied' ? 'check' : icon} />;
    const iconOnly = markdownReady && !compactToolbar;
    const showIcon = compactToolbar || icon === 'folderCopy' || icon === 'share' || icon === 'unlink';
    return {
      'aria-label': iconOnly ? label : undefined,
      title: iconOnly ? title : undefined,
      children: iconOnly ? glyph : <>{showIcon && glyph}{title}</>,
    };
  };

  const fileActions = (
    <>
      {hasSource && showSource && (
        <button
          type="button" className={fileActionClass + (!markdownReady && wrapText ? ' active' : '')}
          aria-pressed={wrapText} onClick={() => setWrapText((value) => !value)}
          {...fileActionLabel('wrapText', 'wrap')}
        />
      )}
      {hasSource && !isSharedLink && (!image || showSource) && (
        <button type="button" className={fileActionClass} onClick={handleCopy} {...fileActionLabel('copyContent', 'copy', copied ? 'copied' : undefined)} />
      )}
      {data && displayPath && !isSharedLink && (
        <button type="button" className={fileActionClass} onClick={handleCopyPath} {...fileActionLabel('copyLocalPath', 'folderCopy', pathCopied ? 'copied' : undefined)} />
      )}
      {data && displayPath && !isSharedLink && (
        <a
          className={fileActionClass}
          href={`${serveUrl}&download=1`}
          download={name}
          onClick={(event) => {
            if (!nativeFilePreview) return;
            event.preventDefault();
            nativeFilePreview.postMessage({ download: displayPath, url: window.location.href });
          }}
          {...fileActionLabel('download', 'download')}
        />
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
      {!markdownReady && commentsButton}
      {!isPublic && (
        <a className={fileActionClass + (markdownReady || compactToolbar ? '' : ' file-preview-return')} href={buildReturnUrl()} {...fileActionLabel('returnToSophia', 'back')} />
      )}
    </>
  );

  const actionsMenu = compactToolbar && (!isPublic || markdownReady) && (
    <>
      <button type="button" className="reader-button" ref={actionsButtonRef}
        aria-label={moreActionsLabel} title={moreActionsLabel}
        aria-expanded={openPanel === 'actions'} aria-controls={openPanel === 'actions' ? actionsId : undefined}
        onClick={() => togglePanel('actions')}
      ><ReaderIcon name="more" /></button>
      {openPanel === 'actions' && (
        <div className="file-preview-action-menu" id={actionsId} ref={actionsPanelRef} role="group" aria-label={moreActionsLabel}>
          {markdownReady && (
            <div>
              {settingsButton}
              {outlineInMenu && outlineButton}
              {commentsButton}
              {!fullscreen && fullscreenButton}
            </div>
          )}
          {showFileActions && (
            <div>
              {canBrowseFiles && (
                <button type="button" className="reader-button" aria-expanded={fileBrowserOpen}
                  aria-controls={fileBrowserOpen ? 'file-preview-browser' : undefined}
                  onClick={() => {
                    closePanel();
                    setFileBrowserOpen(open => !open);
                  }}
                >
                  <ReaderIcon name="folder" />
                  {t('filePreview.browseDirectory')}
                </button>
              )}
              {fileActions}
            </div>
          )}
        </div>
      )}
    </>
  );

  return (
    <div
      ref={pageRef}
      className={`file-preview-page${markdown ? ' markdown-preview markdown-reader markdown-reader-theme' : ''}${fullscreen ? ' is-fullscreen' : ''}`}
      data-appearance={markdown ? appearance : undefined}
      data-reader-font={markdown ? preferences.font : undefined}
      style={markdown ? style : undefined}
    >
      <header className={`file-preview-toolbar${compactToolbar ? ' is-compact' : ''}`} ref={toolbarRef}>
        <div className="file-preview-identity">
          {!compactToolbar && (
            <button
              type="button"
              className={`file-preview-icon${fileBrowserOpen ? ' active' : ''}`}
              title={t(isSharedLink ? 'filePreview.browseDisabledOnShare' : 'filePreview.browseDirectory')}
              aria-label={t('filePreview.browseDirectory')}
              aria-expanded={fileBrowserOpen}
              aria-controls="file-preview-browser"
              disabled={!canBrowseFiles}
              onClick={() => setFileBrowserOpen((open) => !open)}
            >
              <PreviewIcon />
            </button>
          )}
          <div className="file-preview-title-group">
            <strong aria-describedby={displayPath ? 'file-preview-path-tooltip' : undefined}>{fileLabel}</strong>
            {compactToolbar && editStatus && <span className="file-preview-edit-status" role="status">{editStatus}</span>}
            {displayPath && (
              <>
                {!(compactToolbar && editStatus) && <span className="file-preview-path" aria-describedby="file-preview-path-tooltip">{displayPath}</span>}
                <span id="file-preview-path-tooltip" className="file-preview-path-tooltip" role="tooltip">{displayPath}</span>
              </>
            )}
          </div>
          {!markdown && <span className="file-preview-type">{typeLabel}</span>}
          {data && <span className="file-preview-meta">{formatFileSize(data.size)}{hasSource && (!image || showSource) && ` · ${t('filePreview.lines', { count: lineCount })}`}</span>}
        </div>

        <div className="file-preview-actions">
          {(html || svg) && hasSource && (
            <div className="file-preview-segmented" role="group" aria-label={t('filePreview.viewMode')}>
              <button type="button" className={!showSource ? 'active' : ''} aria-pressed={!showSource} disabled={saving} onClick={() => setShowSource(false)}>{t('filePreview.preview')}</button>
              <button type="button" className={showSource ? 'active' : ''} aria-pressed={showSource} disabled={saving} onClick={() => setShowSource(true)}>{t('filePreview.source')}</button>
            </div>
          )}
          {canEdit && showSource && !editing && (
            <button type="button" className="file-preview-button" onClick={handleEdit} disabled={saving}>
              {t('filePreview.edit')}
            </button>
          )}
          {editing && (
            <>
              {!compactToolbar && <span className="file-preview-edit-status" role="status">{editStatus}</span>}
              <button type="button" className="file-preview-button active" onClick={() => void handleSave()} disabled={!dirty || saving}>
                {t(saving ? 'filePreview.saving' : 'filePreview.save')}
              </button>
              <button type="button" className="file-preview-button" onClick={handleCancelEdit} disabled={saving}>
                {t('filePreview.cancel')}
              </button>
            </>
          )}
          {!compactToolbar && !editing && editStatus && <span className="file-preview-edit-status" role="status">{editStatus}</span>}
          {!compactToolbar && markdownReady && showFileActions && (
            <div className="file-preview-file-actions" role="group" aria-label={t('filePreview.actions')}>
              {fileActions}
            </div>
          )}
          {markdownReady && (
            <div className="file-preview-reader-actions" role="group" aria-label={t('filePreview.readingActions')}>
              {!compactToolbar && settingsButton}
              <button
                type="button" className="reader-button file-preview-source-toggle"
                aria-label={sourceLabel} title={sourceLabel} aria-pressed={showSource}
                onClick={() => changeSource(!showSource)} disabled={saving}
              >
                <ReaderIcon name={showSource ? 'eye' : 'code'} />
                {!compactToolbar && <span>{sourceLabel}</span>}
              </button>
              {!outlineInMenu && outlineButton}
              {!compactToolbar && commentsButton}
              {(!compactToolbar || fullscreen) && fullscreenButton}
            </div>
          )}
          {actionsMenu}
          {!compactToolbar && !markdownReady && fileActions}
        </div>
        {openPanel === 'settings' && (
          <ReaderSettings
            id={settingsId} panelRef={settingsPanelRef} closeRef={settingsCloseRef}
            preferences={preferences} onChange={changePreferences}
            onReset={() => changePreferences()} onClose={closePanel}
          />
        )}
      </header>
      {markdownReady && !showSource && (
        <progress className="reader-progress reader-progress-strip" max={100} value={readingProgress} aria-label={t('pushMessages.readingProgress')} />
      )}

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
              const sameFile = requestedPath === browserFilePath && urlEnvironmentId === browserEnvironmentId
                && nextJobId === jobId;
              if (sameFile || await handleFileSelect({ requestedPath, urlEnvironmentId, jobId: nextJobId, fileShareToken: '' })) setFileBrowserOpen(false);
            }}
            onClose={() => setFileBrowserOpen(false)}
          />
        </div>
      )}

      <div className="file-preview-workspace reader-layout reader-layout-outline-start">
        {hasOutline && (
          <ReaderOutline
            id={outlineId}
            open={openPanel === 'outline'}
            items={markdownOutline}
            activeId={activeHeadingId}
            progress={readingProgress}
            onClose={closePanel}
            onSelect={handleOutlineSelect}
          />
        )}
        <main
          ref={stageRef}
          className={`file-preview-stage reader-scroll ${stageMode}`}
          tabIndex={markdownReady ? 0 : undefined}
          inert={openPanel === 'outline'}
        >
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
            <iframe
              className="file-preview-pdf-frame"
              title={t('filePreview.pdfFrameTitle', { name })}
              src={serveUrl}
              referrerPolicy={isPublic ? 'no-referrer' : undefined}
            />
          )}

          {!loading && data && image && !showSource && !unavailableReason && (
            <FilePreviewImage key={serveUrl} name={name} src={serveUrl} />
          )}

          {markdownReady && !showSource && (
            <article ref={markdownArticleRef} className="file-preview-document reader-markdown">
              {markdownBody}
            </article>
          )}

          {!loading && hasSource && !showSource && html && (
            <HtmlPreviewDocument content={previewContent} title={name} />
          )}

          {!loading && hasSource && (showSource || editing) && (
            <section className="file-preview-source" aria-label={t('filePreview.source')} hidden={!showSource}>
              {editing ? (
                <textarea
                  className="file-preview-editor"
                  aria-label={t('filePreview.editor')}
                  value={draft}
                  onChange={(event) => {
                    // Browsers normalize textarea newlines to LF. Preserve files
                    // that consistently use CRLF when editing their source.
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
              ) : <SourceCode
                lines={sourceLines}
                path={name}
                classPrefix="file-preview-source"
                scrollClassName="file-preview-source-scroll"
                wrapText={wrapText}
                line={commentTarget?.comment.startLine ?? line}
                endLine={commentTarget?.comment.endLine ?? (commentTarget ? undefined : endLine)}
                scrollRequest={commentTarget?.request}
              />}
            </section>
          )}
        </main>
        {commentsAvailable && principal && (
          <FilePreviewComments key={`${principal.user.id}:${environmentId || jobId}:${path}`} id={commentsId} path={path} environmentId={environmentId} jobId={jobId}
            userId={principal.user.id} canWrite={canWriteFiles} canDeleteOthers={principal.permissions.includes('system.manage')} open={openPanel === 'comments'}
            anchored={(!openPanel || openPanel === 'comments') && (showSource || markdownReady)}
            readingAppearance={markdownReady && !showSource ? appearance : undefined} stageRef={stageRef} lines={sourceLines}
            active={commentTarget?.comment.id} onOpen={() => setOpenPanel('comments')}
            onClose={closePanel} onCount={setCommentCount} onJump={handleCommentJump} onClearActive={() => setCommentTarget(undefined)} />
        )}
      </div>
    </div>
  );
}
