import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, CodeXml, Copy, Ellipsis, Eye, ListTree, Maximize, MessageSquareText, Minimize, Minus, Moon, PanelLeft, Plus, Printer, RefreshCw, ScrollText, Star, Sun, Trash2, X } from 'lucide-react';
import { IconButton } from './controls.jsx';
import { fileFullPath, formatPath } from './data.js';

export const defaultPrefs = { theme: 'light', size: 17, line: 1.9, width: 748, font: 'sans' };

function Settings({ prefs, adjust, close }) {
  const options = (field, pairs) => <div className="segments">{pairs.map(([value, label]) =>
    <button key={value} aria-pressed={prefs[field] === value} onClick={() => adjust({ [field]: value })}>{label}</button>)}</div>;
  return <div className="pop settings">
    <div className="pop-head">阅读设置<IconButton label="关闭设置" onClick={close}><X/></IconButton></div>
    <div className="setting"><span>外观</span><div className="swatches">{[['light', '明亮'], ['paper', '纸张'], ['dark', '夜间']].map(([theme, name]) =>
      <button key={theme} aria-pressed={theme === prefs.theme} className={theme} onClick={() => adjust({ theme })}>{prefs.theme === theme && <Check/>}{name}</button>)}</div></div>
    <div className="setting"><span>字体</span>{options('font', [['sans', '黑体'], ['serif', '宋体'], ['mono', '等宽']])}</div>
    <div className="setting"><span>字号</span><div className="stepper">
      <IconButton label="减小字号" disabled={prefs.size <= 13} onClick={() => adjust({ size: prefs.size - 1 })}><Minus/></IconButton>
      <span>{prefs.size} px</span>
      <IconButton label="增大字号" disabled={prefs.size >= 26} onClick={() => adjust({ size: prefs.size + 1 })}><Plus/></IconButton>
    </div></div>
    <div className="setting"><span>行距</span>{options('line', [[1.6, '紧凑'], [1.9, '标准'], [2.2, '宽松']])}</div>
    <div className="setting"><span>页宽</span>{options('width', [[600, '窄'], [748, '标准'], [960, '宽']])}</div>
    <button className="reset" onClick={() => adjust(defaultPrefs)}>恢复默认设置</button>
  </div>;
}

export function Toolbar({ file, home, source, star, focus, prefs, adjust, perform, copyDocPath, canBack, canNext, showSidebar, hasToc, showOutline,
  commentCount = 0, commentsOpen = false, fileTools = true, title, documentReady = !!file, actions, menuActions, refreshLabel = '刷新文库',
  sidebarAvailable = true, showHistory = fileTools, commentsEnabled = fileTools, canClearComments = true, canChangeSource = true,
}) {
  const [pop, setPop] = useState('');
  const [copied, setCopied] = useState(false);
  const ref = useRef(null);
  const copyTimer = useRef(null);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  useEffect(() => { clearTimeout(copyTimer.current); setCopied(false); }, [file?.key]);
  useEffect(() => {
    if (!pop) return;
    function away(e) { if (!ref.current?.contains(e.target)) setPop(''); }
    function esc(e) { if (e.key === 'Escape') { e.stopPropagation(); setPop(''); } }
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc, true); };
  }, [pop]);
  const menu = key => setPop(pop === key ? '' : key);
  const action = key => { setPop(''); perform(key); };
  async function copyPath() {
    setPop('');
    if (!file || !copyDocPath) return;
    if (await copyDocPath()) {
      clearTimeout(copyTimer.current);
      setCopied(true);
      copyTimer.current = setTimeout(() => setCopied(false), 1500);
    }
  }
  const menuItem = (key, Icon, label, disabled = false) => <button disabled={disabled} onClick={() => action(key)}><Icon/>{label}</button>;
  const trail = !file ? []
    : file.direct ? (() => { const pretty = formatPath(file.dir, home); return pretty === '/' ? ['/'] : pretty.split('/').filter(Boolean); })()
    : [file.root.name, ...file.path.split('/')].slice(0, -1);
  return <header className="toolbar">
    {sidebarAvailable && (!showSidebar || focus) && <IconButton label="展开侧边栏" onClick={() => action('sidebar')}><PanelLeft/></IconButton>}
    {showHistory && <div className="history-nav">
      <IconButton label="后退" disabled={!canBack} onClick={() => action('back')}><ChevronLeft/></IconButton>
      <IconButton label="前进" disabled={!canNext} onClick={() => action('next')}><ChevronRight/></IconButton>
      <i className="sep"/>
    </div>}
    <div className="breadcrumb" title={file ? fileFullPath(file) : title || 'Reader'}>
      {trail.length > 2 && <span>…<ChevronRight/></span>}
      {trail.slice(-2).map((name, i) => <span key={i}><b>{name}</b><ChevronRight/></span>)}
      <strong>{file?.name || title || 'Reader'}</strong>
    </div>
    <div className="tools" ref={ref}>
      {actions}
      {fileTools && <><IconButton label={copied ? '已复制文档路径' : '复制文档路径'} className={`copy-path-button ${copied ? 'copied' : ''}`} disabled={!file} onClick={copyPath}>{copied ? <Check/> : <Copy/>}</IconButton>
      <IconButton label={star ? '取消收藏' : '收藏文章'} className={star ? 'starred' : ''} aria-pressed={star} disabled={!file} onClick={() => action('star')}><Star fill={star ? 'currentColor' : 'none'}/></IconButton>
      </>}
      {commentsEnabled && <>
      <IconButton
        label={commentsOpen ? '收起评论' : (commentCount ? `文档评论（${commentCount} 条）` : '文档评论')}
        className={`comments-toggle-button ${commentsOpen ? 'on' : ''} ${commentCount ? 'has-comments' : ''}`}
        aria-pressed={commentsOpen}
        disabled={!file}
        onClick={() => action('comments')}
      >
        <MessageSquareText/>
        {commentCount > 0 && <span className="comment-badge">{commentCount > 99 ? '99+' : commentCount}</span>}
      </IconButton>
      {file && commentCount > 0 && <>
        <IconButton label="一键汇总评论" className="comments-quick-action comments-summary-trigger" onClick={() => action('summarize-comments')}><ScrollText/></IconButton>
        {canClearComments && <IconButton label="一键清空评论" className="comments-quick-action comments-clear-trigger" onClick={() => action('clear-comments')}><Trash2/></IconButton>}
      </>}</>}
      <i className="sep"/>
      <IconButton label="阅读设置" className="type-button" aria-expanded={pop === 'settings'} onClick={() => menu('settings')}>Aa</IconButton>
      <IconButton label={prefs.theme === 'dark' ? '切换浅色模式' : '切换深色模式'} className="mode-button" onClick={() => { setPop(''); adjust({ theme: prefs.theme === 'dark' ? 'light' : 'dark' }); }}>
        {prefs.theme === 'dark' ? <Sun/> : <Moon/>}
      </IconButton>
      <IconButton label={focus ? '退出专注模式' : '专注阅读'} className={`focus-button ${focus ? 'on' : ''}`} onClick={() => action('focus')}>{focus ? <Minimize/> : <Maximize/>}</IconButton>
      {showOutline && hasToc && <IconButton label="文章大纲" onClick={() => action('outline')}><ListTree/></IconButton>}
      <IconButton label="更多" aria-expanded={pop === 'more'} onClick={() => menu('more')}><Ellipsis/></IconButton>
      {pop === 'settings' && <Settings prefs={prefs} adjust={adjust} close={() => setPop('')}/>}
      {pop === 'more' && <div className="pop more">
        <div className="mobile-only">{showHistory && <>{menuItem('back', ArrowLeft, '后退', !canBack)}{menuItem('next', ArrowRight, '前进', !canNext)}</>}{menuItem('focus', focus ? Minimize : Maximize, focus ? '退出专注模式' : '专注阅读')}</div>
        {menuActions}
        {file && commentsEnabled && <>
          {menuItem('comments', MessageSquareText, commentsOpen ? '收起评论面板' : (commentCount ? `文档评论 (${commentCount})` : '文档评论'))}
          {menuItem('summarize-comments', ScrollText, '一键汇总评论', !commentCount)}
          {canClearComments && menuItem('clear-comments', Trash2, '一键清空评论', !commentCount)}
        </>}
        {documentReady && <>
          {menuItem('source', source ? Eye : CodeXml, source ? '返回阅读' : '查看原文', !canChangeSource)}
          {fileTools && file && menuItem('copy', Copy, '复制文件路径')}
          {menuItem('print', Printer, '打印文档')}
        </>}
        {menuItem('reload', RefreshCw, refreshLabel)}
      </div>}
    </div>
  </header>;
}
