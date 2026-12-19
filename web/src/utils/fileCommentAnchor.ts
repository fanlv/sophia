import type { Root, RootContent } from 'hast';

export interface FileCommentAnchor {
  startLine?: number;
  endLine?: number;
  quote?: string;
}

const markdownBlocks = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'pre', 'tr', 'hr', 'div', 'details', 'summary']);
export const fileCommentBlock = '[data-line-start]';

export function rehypeFileCommentLines() {
  return (tree: Root) => {
    function visit(node: Root | RootContent) {
      if (node.type === 'element' && node.position && markdownBlocks.has(node.tagName)) {
        node.properties.dataLineStart = node.position.start.line;
        node.properties.dataLineEnd = node.position.end.line;
      }
      if (node.type === 'root' || node.type === 'element') node.children.forEach(visit);
    }
    visit(tree);
  };
}

export function readCommentBlock(block: Element) {
  const startLine = Number(block.getAttribute('data-line-start'));
  const endLine = Number(block.getAttribute('data-line-end')) || startLine;
  return { startLine, endLine };
}

export function findCommentBlock(root: ParentNode, line: number): HTMLElement | null {
  let nearest: HTMLElement | null = null;
  let width = Infinity;
  for (const block of root.querySelectorAll<HTMLElement>(fileCommentBlock)) {
    const { startLine, endLine } = readCommentBlock(block);
    if (line >= startLine && line <= endLine && endLine - startLine <= width) {
      nearest = block;
      width = endLine - startLine;
    }
  }
  return nearest;
}

export function fileCommentQuote(text: string): string {
  return [...text.trim().slice(0, 1200)].slice(0, 600).join('');
}

function boundaryLine(root: HTMLElement, range: Range, lines: readonly string[], end: boolean): number | undefined {
  const node = end ? range.endContainer : range.startContainer;
  const offset = end ? range.endOffset : range.startOffset;
  const element = node instanceof Element ? node : node.parentElement;
  const block = element?.closest(fileCommentBlock);
  if (!block || !root.contains(block)) {
    const hits = [...root.querySelectorAll(fileCommentBlock)].filter(candidate => range.intersectsNode(candidate));
    const hit = end ? hits.at(-1) : hits[0];
    if (!hit) return undefined;
    const bounds = readCommentBlock(hit);
    return end ? bounds.endLine : bounds.startLine;
  }

  const { startLine, endLine } = readCommentBlock(block);
  if (startLine === endLine) return startLine;

  const code = element?.closest('pre');
  const prefix = document.createRange();
  prefix.setStart(code ?? block, 0);
  prefix.setEnd(node, offset);
  const before = prefix.toString();
  const breaks = before.match(/\n/g)?.length ?? 0;
  const boundary = end && before.endsWith('\n') ? 1 : 0;
  const raw = lines[startLine - 1]?.replace(/^\s*(?:>\s*)*/, '') ?? '';
  const fence = code && /^(?:`{3,}|~{3,})/.test(raw) ? 1 : 0;
  return Math.min(endLine, startLine + breaks - boundary + fence);
}

export function selectionCommentAnchor(root: HTMLElement, range: Range, lines: readonly string[]): FileCommentAnchor | null {
  if (!root.contains(range.commonAncestorContainer)) return null;
  const quote = fileCommentQuote(range.toString());
  if (!quote) return null;
  const startLine = boundaryLine(root, range, lines, false);
  const endLine = boundaryLine(root, range, lines, true);
  if (!startLine || !endLine) return null;
  return { startLine, endLine: Math.max(startLine, endLine), quote };
}
