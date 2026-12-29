import { Component, memo, useState } from 'react';
import Markdown from 'react-markdown';
import hljs from 'highlight.js/lib/common';
import { AlignLeft, CalendarDays, Check, Clock3, Copy, ImageOff, X } from 'lucide-react';
import { ReaderMarkdown } from '../components/ReaderMarkdown';
import { Dialog, IconButton } from './controls.jsx';
import { directKey, localTarget, query, useReaderScope } from './data.js';
import { computeMarkdownLayout } from './comments-core.js';
import { MermaidBlock } from './mermaid.jsx';
import './prose.css';

class ParseBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <><p className="notice">排版失败，已切换为纯文本。</p><pre className="literal">{this.props.text}</pre></>;
  }
}

function CodeBlock({ children, notify, lineStart, lineEnd }) {
  const [copied, setCopied] = useState(false);
  const text = String(children?.props?.children ?? '').replace(/\n$/, '');
  const language = children?.props?.className?.match(/language-([\w+.-]+)/)?.[1] || '';
  if (language.toLowerCase() === 'mermaid') return <MermaidBlock text={text} notify={notify} lineStart={lineStart} lineEnd={lineEnd}/>;
  const canColor = text.length < 60000 && language && hljs.getLanguage(language);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { notify('无法访问剪贴板，请选中代码手动复制。'); }
  }
  return <div className="code-block" data-line-start={lineStart} data-line-end={lineEnd} data-comment-block={lineStart ? '1' : undefined}>
    <div><span>{language || 'code'}</span><IconButton label={copied ? '已复制' : '复制代码'} onClick={copy}>{copied ? <Check/> : <Copy/>}</IconButton></div>
    <pre>{canColor
      ? <code dangerouslySetInnerHTML={{ __html: hljs.highlight(text, { language, ignoreIllegals: true }).value }}/>
      : <code>{text}</code>}</pre>
  </div>;
}

function pushImageURL(src) {
  if (!src) return '';
  try {
    const url = new URL(src, window.location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}

function ArticleImage({ src, srcUrl, externalBlocked, alt, title, zoom }) {
  const [broken, setBroken] = useState(false);
  if (!srcUrl || broken) return <span className="blocked"><ImageOff/>{externalBlocked ? '未加载外部图片' : '图片不可用'}{alt && `：${alt}`}</span>;
  return <button type="button" className="picture" onClick={() => zoom({ url: srcUrl, alt })} aria-label={'放大图片：' + (alt || src)}>
    <img alt={alt || ''} title={title} src={srcUrl} referrerPolicy="no-referrer" onError={() => setBroken(true)}/>
  </button>;
}

function Meta({ data, text, file }) {
  const word = /[\p{Script=Latin}\d]+|\p{L}/gu;
  let count = 0;
  while (word.test(text)) count++;
  const date = data.modified != null ? new Date(data.modified) : null;
  const iso = date && Number.isFinite(date.valueOf())
    ? [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-') : '';
  return <div className="meta">
    {iso && <><span title={file ? '最后修改时间' : undefined}><CalendarDays/>{iso}</span><i/></>}
    <span><AlignLeft/>{count.toLocaleString()} 字</span><i/>
    <span><Clock3/>约 {Math.max(1, Math.ceil(count / 350))} 分钟</span>
  </div>;
}

function LiteralView({ text, source, sourceRange, wrapSource }) {
  const className = 'literal' + (source ? ' code-view' : '') + (source && !wrapSource ? ' unwrapped' : '');
  const lines = text.split('\n');
  if (lines.length > 5000) {
    if (!sourceRange || sourceRange.start > lines.length) return <pre className={className} data-literal-raw="1">{text}</pre>;
    const before = lines.slice(0, sourceRange.start - 1).join('\n');
    const selected = lines.slice(sourceRange.start - 1, sourceRange.end).join('\n');
    const after = lines.slice(sourceRange.end).join('\n');
    return <pre className={className} data-literal-raw="1">
      {sourceRange.start > 1 && before + '\n'}
      <span className="literal-line" data-line-start={sourceRange.start} data-line-target="1">{selected}</span>
      {sourceRange.end < lines.length && '\n' + after}
    </pre>;
  }
  const hasTrailingEmpty = lines.length > 1 && lines[lines.length - 1] === '';
  const count = hasTrailingEmpty ? lines.length - 1 : lines.length;
  return <pre className={className}>
    {lines.slice(0, count).map((line, i) => (
      <span key={i} className="literal-line" data-line-start={i + 1} data-line-end={i + 1} data-comment-block="1"
        data-line-target={sourceRange && i + 1 >= sourceRange.start && i + 1 <= sourceRange.end ? '1' : undefined}>
        {line}{i < lines.length - 1 ? '\n' : ''}
      </span>
    ))}
  </pre>;
}

export const Article = memo(function Article({ file, documentTitle, data, source, navigate, notify,
  resolveImage, resolveLink, sourceRange, wrapSource = true,
}) {
  const { url } = useReaderScope();
  const [zoomed, setZoomed] = useState(null);
  const { text, plain } = data;
  // Large markdown inputs can create very large syntax trees. Always offer a fast text view.
  const large = !plain && data.size > 1024 * 1024;
  const literal = plain || source || large;
  const fallbackTitle = documentTitle ?? file?.name.replace(/\.[^.]+$/, '') ?? '';
  const layout = file && !literal ? computeMarkdownLayout(text, fallbackTitle) : null;
  const front = layout?.front || null;
  const body = layout ? layout.body : text;
  const titleMatch = layout?.titleMatch || null;
  const title = layout ? layout.title : fallbackTitle;
  const content = layout ? layout.content : text;
  const titleLine = layout ? layout.titleLine : 1;
  const contentLineOffset = layout ? layout.contentLineOffset : 0;

  const lineProps = (node, block = true) => {
    const pos = node?.position;
    if (!pos) return {};
    const attrs = {
      'data-line-start': pos.start.line + contentLineOffset,
      'data-line-end': pos.end.line + contentLineOffset,
    };
    if (block) attrs['data-comment-block'] = '1';
    return attrs;
  };
  const tag = (Tag, block = true) => ({ node, children, ...rest }) => (
    <Tag {...rest} {...lineProps(node, block)}>{children}</Tag>
  );
  const baseComponents = {
    img: ({ node: _node, src, ...props }) => {
      const target = file ? localTarget(file, src) : null;
      const srcUrl = resolveImage ? resolveImage(src, target) : file
        ? target && url('image?' + (file.direct ? new URLSearchParams({ path: target.path }) : query(file.root.id, target.path)))
        : pushImageURL(src);
      return <ArticleImage key={srcUrl} {...props} src={src} srcUrl={srcUrl} externalBlocked={!!file && !target && !srcUrl} zoom={setZoomed}/>;
    },
    a: ({ node: _node, href, title: linkTitle, children, id }) => {
      if (/^(?:https?:\/\/|mailto:)/i.test(href)) return <a href={href} title={linkTitle} target="_blank" rel="noopener noreferrer">{children}</a>;
      if (!file) {
        if (!href) return <span>{children}</span>;
        try {
          if (href.startsWith('#')) {
            const anchor = decodeURIComponent(href.slice(1));
            return <a id={id} href={href} title={linkTitle} onClick={event => { event.preventDefault(); navigate(null, anchor); }}>{children}</a>;
          }
          const target = new URL(href, window.location.origin);
          return <a href={target.href} title={linkTitle} target="_blank" rel="noopener noreferrer">{children}</a>;
        } catch { return <span>{children}</span>; }
      }
      const target = localTarget(file, href);
      if (!target) return <span>{children}</span>;
      if (resolveLink) {
        const link = resolveLink(target, href);
        if (!link) return <span>{children}</span>;
        return <a id={id} href={link.href} title={linkTitle} onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          link.open();
        }}>{children}</a>;
      }
      return <a id={id} href={'#' + encodeURIComponent(target.anchor)} title={linkTitle || target.path} onClick={e => {
        e.preventDefault(); navigate(file.direct ? directKey(target.path) : file.root.id + '/' + target.path, target.anchor);
      }}>{children}</a>;
    },
  };
  const components = {
    ...baseComponents,
    h1: tag('h1'),
    h2: tag('h2'),
    h3: tag('h3'),
    h4: tag('h4'),
    h5: tag('h5'),
    h6: tag('h6'),
    p: tag('p'),
    li: tag('li'),
    tr: tag('tr'),
    hr: ({ node, ...rest }) => <hr {...rest} {...lineProps(node, true)}/>,
    blockquote: tag('blockquote', false),
    ul: tag('ul', false),
    ol: tag('ol', false),
    pre: ({ node, children }) => {
      const pos = node?.position;
      const lineStart = pos ? pos.start.line + contentLineOffset : undefined;
      const lineEnd = pos ? pos.end.line + contentLineOffset : undefined;
      return <CodeBlock notify={notify} lineStart={lineStart} lineEnd={lineEnd}>{children}</CodeBlock>;
    },
    table: ({ node, children }) => <div className="table-wrap" {...lineProps(node, false)}><table>{children}</table></div>,
  };
  return <article className="article" data-format={literal ? 'text' : 'markdown'}>
    <ParseBoundary text={text}>
      <h1 className="article-title" data-line-start={titleLine} data-line-end={titleLine} data-comment-block="1">
        {titleMatch ? <Markdown skipHtml components={{ ...baseComponents, p: ({ children }) => <>{children}</> }}>{title}</Markdown> : title}
      </h1>
      <Meta data={data} text={body} file={file}/>
      {front && <details className="front" data-line-start={layout.frontStartLine} data-line-end={layout.frontEndLine}>
        <summary>文档属性</summary>
        <pre data-front-start={layout.frontStartLine} data-line-start={layout.frontStartLine} data-line-end={layout.frontEndLine}>{front[1]}</pre>
      </details>}
      {!text && <p className="notice">这是一个空文件。</p>}
      {large && !source && <p className="notice">这份文档超过 1 MB，已用纯文本打开。</p>}
      <div className="prose">
        {literal ? <LiteralView text={text} source={source} sourceRange={sourceRange} wrapSource={wrapSource}/>
          : <ReaderMarkdown components={components}>{content}</ReaderMarkdown>}
      </div>
    </ParseBoundary>
    {zoomed && <Dialog label="图片预览" className="lightbox" close={() => setZoomed(null)}>
      <IconButton label="关闭图片" onClick={() => setZoomed(null)}><X/></IconButton>
      <img src={zoomed.url} alt={zoomed.alt || ''} referrerPolicy="no-referrer" onClick={() => setZoomed(null)}/>
    </Dialog>}
  </article>;
});
