import { memo, useEffect, useMemo, useState } from 'react';
import type { Components, Options } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { buildSharedFileServeUrl } from '../api/fileShare';
import type { ReaderAppearance } from '../hooks/useReaderPreferences';
import { buildFilePreviewUrl, buildServeFileUrl, decodePathTarget, fileNameFromPath } from '../utils/file';
import { rehypeFileCommentLines } from '../utils/fileCommentAnchor';
import { ReaderCodeBlock } from './ReaderCodeBlock';
import { ReaderMarkdown } from './ReaderMarkdown';
import './MarkdownReader.css';

const externalUrlPattern = /^(?:https?:|mailto:|tel:|data:)/i;
const externalResourceUrlPattern = /^(?:https?:|data:|blob:)/i;
const markdownSanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    p: [...(defaultSchema.attributes?.p || []), ['align', 'center', 'left', 'right']],
  },
};
const fileMarkdownPlugins: Options['rehypePlugins'] = [rehypeRaw, [rehypeSanitize, markdownSanitizeSchema], rehypeFileCommentLines];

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

interface FileMarkdownTarget {
  path: string;
  environmentId?: string;
  jobId?: string;
  fileShareToken?: string;
}

function MarkdownPreviewImage({ path, src, alt, fileShareToken, environmentId, jobId }: FileMarkdownTarget & { src: string; alt: string }) {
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
      : buildServeFileUrl(normalizeLocalPath(path, src), environmentId, jobId);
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
  }, [path, external, fileShareToken, src, environmentId, jobId]);

  if (!src) return null;
  if (failed) return <span className="file-preview-image-error">图片加载失败：{alt || (fileShareToken && !external ? fileNameFromPath(src) : src)}</span>;
  if (!external && !blobUrl) return <span className="file-preview-image-loading">正在加载图片…</span>;

  return <img src={external ? src : blobUrl} alt={alt} referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}

export const FileMarkdown = memo(function FileMarkdown({
  children, path, appearance, environmentId, jobId, fileShareToken,
}: FileMarkdownTarget & { children: string; appearance: ReaderAppearance }) {
  const components = useMemo<Components>(() => ({
    a: ({ href, children }) => {
      const target = href || '';
      if (!target || target.startsWith('#')) return <a href={target}>{children}</a>;
      if (externalUrlPattern.test(target)) {
        return <a href={target} target="_blank" rel="noopener noreferrer">{children}</a>;
      }
      if (fileShareToken) return <>{children}</>;
      const localPath = normalizeLocalPath(path, target);
      return <a href={buildFilePreviewUrl(localPath, jobId ?? '', undefined, environmentId)} target="_blank" rel="noopener noreferrer">{children}</a>;
    },
    img: ({ src, alt }) => <MarkdownPreviewImage
      path={path} src={typeof src === 'string' ? src : ''} alt={alt || ''}
      fileShareToken={fileShareToken} environmentId={environmentId} jobId={jobId}
    />,
    pre: ({ node: _node, ...props }) => <ReaderCodeBlock {...props} appearance={appearance} filePreview />,
  }), [path, appearance, fileShareToken, environmentId, jobId]);

  return <ReaderMarkdown components={components} rehypePlugins={fileMarkdownPlugins}>{children}</ReaderMarkdown>;
});
