import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, CodeXml, Copy, Eye, LoaderCircle, Maximize2, Minus, Plus, X } from 'lucide-react';
import { Dialog, IconButton } from './controls.jsx';

export const ThemeContext = createContext('light');

const MAX_CHARS = 50000;
const MAX_CACHE = 60;
const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif";
const SECURE_KEYS = ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'dompurifyConfig'];
const FORBID_TAGS = ['img', 'image', 'iframe', 'object', 'embed', 'audio', 'video', 'source', 'link', 'script'];

const PALETTES = {
  light: {
    darkMode: false,
    themeVariables: {
      darkMode: false, fontFamily: FONT, fontSize: '14px', background: '#ffffff',
      primaryColor: '#edf3ff', primaryTextColor: '#1b2331', primaryBorderColor: '#7da2f5',
      secondaryColor: '#f3f5f8', secondaryTextColor: '#343d4b', secondaryBorderColor: '#c7d1e0',
      tertiaryColor: '#f8f9fc', tertiaryTextColor: '#343d4b', tertiaryBorderColor: '#dce1e9',
      lineColor: '#687383', textColor: '#343d4b', labelTextColor: '#1b2331',
      mainBkg: '#edf3ff', nodeBorder: '#7da2f5', clusterBkg: '#f6f8fb', clusterBorder: '#dce1e9',
      edgeLabelBackground: '#ffffff', actorBkg: '#edf3ff', actorBorder: '#7da2f5',
      actorTextColor: '#1b2331', actorLineColor: '#94a0b2', signalColor: '#343d4b', signalTextColor: '#1b2331',
      noteBkgColor: '#fff9e6', noteBorderColor: '#e2c572', noteTextColor: '#342e25',
      rowOdd: '#ffffff', rowEven: '#f6f8fb', attributeBackgroundColorOdd: '#ffffff', attributeBackgroundColorEven: '#f6f8fb',
      pie1: '#6e9bf5', pie2: '#6ec4a8', pie3: '#ebb466', pie4: '#a98eeb', pie5: '#e68391', pie6: '#72bddb',
      pieStrokeColor: '#ffffff', pieOuterStrokeColor: '#dce1e9', pieTitleTextColor: '#1b2331',
      pieSectionTextColor: '#1b2331', pieLegendTextColor: '#343d4b',
    },
  },
  paper: {
    darkMode: false,
    themeVariables: {
      darkMode: false, fontFamily: FONT, fontSize: '14px', background: '#fbf6e9',
      primaryColor: '#f2e6cf', primaryTextColor: '#342e25', primaryBorderColor: '#bd935a',
      secondaryColor: '#f0eada', secondaryTextColor: '#473e30', secondaryBorderColor: '#d2c3aa',
      tertiaryColor: '#f7f1e1', tertiaryTextColor: '#473e30', tertiaryBorderColor: '#dbcfba',
      lineColor: '#716758', textColor: '#473e30', labelTextColor: '#342e25',
      mainBkg: '#f2e6cf', nodeBorder: '#bd935a', clusterBkg: '#f3eddf', clusterBorder: '#dbcfba',
      edgeLabelBackground: '#fbf6e9', actorBkg: '#f2e6cf', actorBorder: '#bd935a',
      actorTextColor: '#342e25', actorLineColor: '#9b8e7a', signalColor: '#473e30', signalTextColor: '#342e25',
      noteBkgColor: '#f5ead0', noteBorderColor: '#c9a66b', noteTextColor: '#342e25',
      rowOdd: '#fbf6e9', rowEven: '#f2ebda', attributeBackgroundColorOdd: '#fbf6e9', attributeBackgroundColorEven: '#f2ebda',
      pie1: '#d19b58', pie2: '#7ead96', pie3: '#8799cc', pie4: '#d68478', pie5: '#ab92c4', pie6: '#c4af58',
      pieStrokeColor: '#fbf6e9', pieOuterStrokeColor: '#dbcfba', pieTitleTextColor: '#342e25',
      pieSectionTextColor: '#342e25', pieLegendTextColor: '#473e30',
    },
  },
  dark: {
    darkMode: true,
    themeVariables: {
      darkMode: true, fontFamily: FONT, fontSize: '14px', background: '#1a1e25',
      primaryColor: '#233858', primaryTextColor: '#f0f3f9', primaryBorderColor: '#567ab8',
      secondaryColor: '#242a33', secondaryTextColor: '#d2d8e1', secondaryBorderColor: '#485468',
      tertiaryColor: '#212e41', tertiaryTextColor: '#d2d8e1', tertiaryBorderColor: '#394352',
      lineColor: '#8d9bb0', textColor: '#d2d8e1', labelTextColor: '#f0f3f9',
      mainBkg: '#233858', nodeBorder: '#567ab8', clusterBkg: '#1e242d', clusterBorder: '#394352',
      edgeLabelBackground: '#1a1e25', actorBkg: '#233858', actorBorder: '#567ab8',
      actorTextColor: '#f0f3f9', actorLineColor: '#69778c', signalColor: '#d2d8e1', signalTextColor: '#f0f3f9',
      noteBkgColor: '#2c3340', noteBorderColor: '#5c6a80', noteTextColor: '#e6ebf4',
      rowOdd: '#1e242d', rowEven: '#262f3d', attributeBackgroundColorOdd: '#1e242d', attributeBackgroundColorEven: '#262f3d',
      pie1: '#4a7bd4', pie2: '#3b927b', pie3: '#c28b3e', pie4: '#7e68c2', pie5: '#bf5e6f', pie6: '#4893b3',
      pieStrokeColor: '#1a1e25', pieOuterStrokeColor: '#394352', pieTitleTextColor: '#f0f3f9',
      pieSectionTextColor: '#f0f3f9', pieLegendTextColor: '#d2d8e1',
    },
  },
};

let loader = null;
let queue = Promise.resolve();
let seq = 0;
const cache = new Map();

function loadMermaid() {
  return loader ||= import('mermaid').then(module => module.default).catch(error => {
    loader = null;
    throw error;
  });
}

function enqueue(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

function renderDiagram(text, theme, { fresh = false } = {}) {
  const key = `${theme}\0${text}`;
  if (!fresh && cache.has(key)) {
    const hit = cache.get(key);
    cache.delete(key);
    cache.set(key, hit);
    return Promise.resolve(hit);
  }
  return enqueue(async () => {
    if (!fresh && cache.has(key)) return cache.get(key);
    const mermaid = await loadMermaid();
    const palette = PALETTES[theme] || PALETTES.light;
    mermaid.initialize({
      startOnLoad: false,
      theme: 'base',
      darkMode: palette.darkMode,
      fontFamily: FONT,
      themeVariables: palette.themeVariables,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      logLevel: 'fatal',
      maxTextSize: MAX_CHARS,
      secure: SECURE_KEYS,
      dompurifyConfig: { FORBID_TAGS },
    });
    const id = `reader-mmd-${++seq}`;
    try {
      const { svg } = await mermaid.render(id, text);
      if (!fresh) {
        cache.set(key, svg);
        if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      }
      return svg;
    } finally {
      document.getElementById(id)?.remove();
      document.getElementById('d' + id)?.remove();
    }
  });
}

function hardenSvg(container) {
  container.querySelectorAll(FORBID_TAGS.join(',')).forEach(el => el.remove());
  for (const link of container.querySelectorAll('a')) {
    const href = link.getAttribute('href') || link.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '';
    if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    } else {
      link.removeAttribute('href');
      link.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
    }
  }
}

function formatError(err) {
  const raw = String(err?.message || err || '').replace(/\r/g, '');
  const line = raw.split('\n').map(s => s.trim()).find(s => s && !/^mermaid version\b/i.test(s))?.replace(/[:：]\s*$/, '');
  return line ? (line.length > 180 ? line.slice(0, 179) + '…' : line) : '请检查 Mermaid 语法。';
}

function MermaidLightbox({ text, theme, close }) {
  const [svg, setSvg] = useState('');
  const [scale, setScale] = useState(1);
  const [baseWidth, setBaseWidth] = useState(0);
  const canvas = useRef(null);

  useEffect(() => {
    let alive = true;
    renderDiagram(text, theme, { fresh: true }).then(result => {
      if (alive) setSvg(result);
    }, () => {
      if (alive) close();
    });
    return () => { alive = false; };
  }, [text, theme]);

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el || !svg) return;
    el.innerHTML = svg;
    hardenSvg(el);
    const node = el.querySelector('svg');
    if (!node) return;
    const vb = node.viewBox?.baseVal;
    const width = (vb && vb.width > 0 ? vb.width : parseFloat(node.style.maxWidth) || node.getBoundingClientRect().width) || 720;
    setBaseWidth(width);
    const availW = Math.max(320, el.clientWidth - 48);
    const availH = Math.max(240, el.clientHeight - 48);
    const ratio = vb && vb.height > 0 ? Math.min(availW / width, availH / vb.height) : availW / width;
    const initial = ratio < 1 ? Math.max(0.5, Math.round(ratio * 20) / 20) : 1;
    setScale(initial);
  }, [svg]);

  useLayoutEffect(() => {
    const node = canvas.current?.querySelector('svg');
    if (!node || !baseWidth) return;
    node.style.maxWidth = 'none';
    node.style.width = Math.round(baseWidth * scale) + 'px';
    node.style.height = 'auto';
  }, [scale, baseWidth]);

  const step = delta => setScale(prev => Math.max(0.5, Math.min(3, Math.round((prev + delta) * 100) / 100)));

  return <Dialog label="图表预览" className="lightbox mermaid-lightbox" close={close}>
    <div className="mermaid-zoom-bar">
      <IconButton label="缩小图表" disabled={scale <= 0.5} onClick={() => step(-0.25)}><Minus/></IconButton>
      <button type="button" className="zoom-reset" title="重置为 100%" onClick={() => setScale(1)}>{Math.round(scale * 100)}%</button>
      <IconButton label="放大图表比例" disabled={scale >= 3} onClick={() => step(0.25)}><Plus/></IconButton>
      <IconButton label="关闭图表" onClick={close}><X/></IconButton>
    </div>
    <div className="mermaid-zoom-canvas" ref={canvas}>
      {!svg && <div className="mermaid-loading"><LoaderCircle className="spin"/>正在准备大图…</div>}
    </div>
  </Dialog>;
}

export function MermaidBlock({ text, notify, lineStart, lineEnd }) {
  const theme = useContext(ThemeContext);
  const trimmed = text.trim();
  const tooLarge = text.length > MAX_CHARS;
  const empty = !trimmed;
  const [state, setState] = useState(() => ({
    status: empty || tooLarge ? 'fallback' : 'pending',
    svg: '',
    error: tooLarge ? '图表内容超过 50,000 字符，已显示源码。' : '',
  }));
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const root = useRef(null);
  const stage = useRef(null);

  useEffect(() => {
    if (empty || tooLarge) return;
    let alive = true;
    setState(prev => prev.svg ? prev : { status: 'pending', svg: '', error: '' });
    renderDiagram(text, theme).then(svg => {
      if (!alive) return;
      setState({ status: 'ready', svg, error: '' });
    }, err => {
      if (!alive) return;
      setState({ status: 'error', svg: '', error: formatError(err) });
    });
    return () => { alive = false; };
  }, [text, theme, empty, tooLarge]);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el || !state.svg || showSource) return;
    el.innerHTML = state.svg;
    hardenSvg(el);
    root.current?.dispatchEvent(new CustomEvent('reader:layout', { bubbles: true }));
  }, [state.svg, showSource]);

  useEffect(() => {
    if (state.status === 'error') {
      root.current?.dispatchEvent(new CustomEvent('reader:layout', { bubbles: true }));
    }
  }, [state.status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { notify('无法访问剪贴板，请选中代码手动复制。'); }
  }

  const showDiagram = state.status === 'ready' && !showSource;
  const showCode = empty || tooLarge || state.status === 'error' || showSource;

  return <div ref={root} className={`mermaid-block${state.status === 'error' ? ' is-error' : ''}`} data-mermaid={state.status}
    data-line-start={lineStart} data-line-end={lineEnd} data-comment-block={lineStart ? '1' : undefined}>
    <div className="mermaid-head">
      <span>mermaid</span>
      <div className="mermaid-actions">
        {showDiagram && <IconButton label="放大图表" onClick={() => setZoomed(true)}><Maximize2/></IconButton>}
        {state.status === 'ready' && <IconButton label={showSource ? '查看图表' : '查看源码'} onClick={() => setShowSource(v => !v)}>
          {showSource ? <Eye/> : <CodeXml/>}
        </IconButton>}
        <IconButton label={copied ? '已复制' : '复制代码'} onClick={copy}>{copied ? <Check/> : <Copy/>}</IconButton>
      </div>
    </div>
    {(state.status === 'error' || tooLarge) && <div className="mermaid-alert" role="status">
      <AlertTriangle/><span>{tooLarge ? state.error : `Mermaid 图表语法有误，已显示源码：${state.error}`}</span>
    </div>}
    {state.status === 'pending' && !showSource && <div className="mermaid-stage mermaid-loading">
      <LoaderCircle className="spin"/>正在渲染图表…
    </div>}
    {showDiagram && <div className="mermaid-stage" ref={stage}/>}
    {showCode && <pre><code>{text}</code></pre>}
    {zoomed && <MermaidLightbox text={text} theme={theme} close={() => setZoomed(false)}/>}
  </div>;
}
