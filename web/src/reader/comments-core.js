export function countNewlines(str) {
  if (!str) return 0;
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) === 10) count++;
  }
  return count;
}

export function splitFileLines(text) {
  if (!text) return [''];
  return text.split('\n').map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

export function computeMarkdownLayout(text, fallbackTitle) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const bodyStartOffset = front ? front[0].length : 0;
  const body = front ? text.slice(bodyStartOffset) : text;
  const titleMatch = /^(?:[ \t]*\r?\n)* {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*\r?(?:\n|$)/.exec(body);
  const title = titleMatch ? titleMatch[1] : fallbackTitle;
  const contentStartOffset = bodyStartOffset + (titleMatch ? titleMatch[0].length : 0);
  const content = titleMatch ? body.slice(titleMatch[0].length) : body;

  const frontStartLine = front ? 2 : 0;
  const frontEndLine = front ? 2 + countNewlines(front[1]) : 0;
  let titleLine = 1;
  if (titleMatch) {
    const hashIndex = titleMatch[0].indexOf('#');
    titleLine = 1 + countNewlines(text.slice(0, bodyStartOffset + hashIndex));
  } else if (front) {
    titleLine = 1 + countNewlines(text.slice(0, bodyStartOffset));
  }
  const contentLineOffset = countNewlines(text.slice(0, contentStartOffset));
  return {
    front,
    body,
    titleMatch,
    title,
    content,
    frontStartLine,
    frontEndLine,
    titleLine,
    contentLineOffset,
  };
}

export function resolveCodeBlockFirstLine(rawLines, blockStartLine) {
  const first = rawLines[blockStartLine - 1] ?? '';
  if (/^\s*(?:`{3,}|~{3,})/.test(first)) return blockStartLine + 1;
  return blockStartLine;
}

export function extractLineText(rawLines, startLine, endLine, maxChars = 600) {
  if (!Array.isArray(rawLines) || !rawLines.length) return '';
  const from = Math.max(1, Math.min(startLine || 1, rawLines.length));
  const to = Math.max(from, Math.min(endLine || from, rawLines.length));
  const joined = rawLines.slice(from - 1, to).join('\n').trim();
  if (joined.length <= maxChars) return joined;
  return joined.slice(0, maxChars - 1).trimEnd() + '…';
}

function stripInlineMarkdown(line) {
  let s = line;
  // Leading blockquote / list / heading markers
  s = s.replace(/^\s*(?:>\s*)+/, '');
  s = s.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '');
  // Images and links: ![alt](url) -> alt, [text](url) -> text
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // Reference links: [text][id] -> text
  s = s.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
  // Inline formatting markers
  s = s.replace(/(\*\*|__|~~|`)/g, '');
  s = s.replace(/(^|[\s([（【])[*_](?=\S)/g, '$1');
  s = s.replace(/(?<=\S)[*_](?=[\s.,;:!?)\]）】]|$)/g, '');
  // Unescape markdown backslash escapes
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1');
  return s;
}

function compactText(str) {
  return String(str || '').replace(/\s+/g, '');
}

function buildCompactLineMap(rawLines, blockStartLine, blockEndLine, stripMd) {
  let chars = '';
  const lines = [];
  const from = Math.max(1, blockStartLine);
  const to = Math.min(rawLines.length, blockEndLine);
  for (let lineNum = from; lineNum <= to; lineNum++) {
    const raw = rawLines[lineNum - 1] ?? '';
    const cleaned = compactText(stripMd ? stripInlineMarkdown(raw) : raw);
    for (let i = 0; i < cleaned.length; i++) {
      chars += cleaned[i];
      lines.push(lineNum);
    }
  }
  return { chars, lines };
}

function findAllOccurrences(haystack, needle) {
  const hits = [];
  if (!haystack || !needle) return hits;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) break;
    hits.push(idx);
    pos = idx + 1;
  }
  return hits;
}

function scoreHit(haystack, idx, needleLen, beforeCompact, afterCompact, ratioHint) {
  let score = 0;
  if (beforeCompact) {
    const actualBefore = haystack.slice(Math.max(0, idx - beforeCompact.length), idx);
    let matched = 0;
    for (let i = 1; i <= Math.min(actualBefore.length, beforeCompact.length); i++) {
      if (actualBefore[actualBefore.length - i] === beforeCompact[beforeCompact.length - i]) matched++;
      else break;
    }
    score += matched * 4;
  }
  if (afterCompact) {
    const afterStart = idx + needleLen;
    const actualAfter = haystack.slice(afterStart, afterStart + afterCompact.length);
    let matched = 0;
    for (let i = 0; i < Math.min(actualAfter.length, afterCompact.length); i++) {
      if (actualAfter[i] === afterCompact[i]) matched++;
      else break;
    }
    score += matched * 4;
  }
  if (typeof ratioHint === 'number' && haystack.length > 0) {
    const hitRatio = idx / haystack.length;
    score -= Math.abs(hitRatio - ratioHint) * 10;
  }
  return score;
}

export function narrowLineRange(
  rawLines,
  blockStartLine,
  blockEndLine,
  selectedText,
  { contextBefore = '', contextAfter = '', ratioHint = null } = {},
) {
  const start = Math.max(1, blockStartLine || 1);
  const end = Math.max(start, blockEndLine || start);
  if (start >= end || !selectedText) return { startLine: start, endLine: end };
  const needle = compactText(selectedText);
  if (!needle) return { startLine: start, endLine: end };

  const beforeCompact = compactText(contextBefore).slice(-24);
  const afterCompact = compactText(contextAfter).slice(0, 24);

  for (const stripMd of [true, false]) {
    const { chars, lines } = buildCompactLineMap(rawLines, start, end, stripMd);
    const hits = findAllOccurrences(chars, needle);
    if (!hits.length) continue;
    let best = hits[0];
    if (hits.length > 1) {
      let bestScore = -Infinity;
      for (const idx of hits) {
        const score = scoreHit(chars, idx, needle.length, beforeCompact, afterCompact, ratioHint);
        if (score > bestScore) {
          bestScore = score;
          best = idx;
        }
      }
    }
    const sLine = lines[best];
    const eLine = lines[best + needle.length - 1];
    if (sLine && eLine && sLine <= eLine) {
      return { startLine: sLine, endLine: eLine };
    }
  }
  return { startLine: start, endLine: end };
}

export function sortComments(list) {
  return [...list].sort((a, b) =>
    (a.startLine - b.startLine)
    || (a.endLine - b.endLine)
    || ((a.createdAt || 0) - (b.createdAt || 0))
    || String(a.id || '').localeCompare(String(b.id || ''))
  );
}

export function formatLineLabel(startLine, endLine) {
  if (!startLine) return '全文';
  const s = Math.max(1, Number(startLine) || 1);
  const e = Math.max(s, Number(endLine) || s);
  return s === e ? `第 ${s} 行` : `第 ${s}-${e} 行`;
}

function cleanSingleLine(str) {
  return String(str || '').replace(/\r/g, '').trim();
}

function indentMultiline(text, prefix) {
  return text.split('\n').map(line => `${prefix}${line}`).join('\n');
}

export function formatCommentsSummary(filePath, comments, rawText = '') {
  if (!Array.isArray(comments) || !comments.length) return '';
  const ordered = sortComments(comments);
  const rawLines = rawText ? splitFileLines(rawText) : [];
  const blocks = [`文件：${filePath}`];

  ordered.forEach((item, index) => {
    const startLine = Math.max(1, Number(item.startLine) || 1);
    const endLine = Math.max(startLine, Number(item.endLine) || startLine);
    const lineLabel = formatLineLabel(item.startLine, endLine) + (item.authorName ? ` · ${item.authorName}` : '');
    const quote = cleanSingleLine(item.quote);
    const lineText = cleanSingleLine(item.lineText || (item.startLine && rawLines.length ? extractLineText(rawLines, startLine, endLine) : ''));
    const commentBody = cleanSingleLine(item.content);

    const normQuote = compactText(stripInlineMarkdown(quote));
    const normLine = compactText(stripInlineMarkdown(lineText));
    const isPartialSingleLine = item.kind === 'selection'
      && startLine === endLine
      && quote
      && !quote.includes('\n')
      && lineText
      && !lineText.includes('\n')
      && normQuote
      && normLine
      && normQuote.length < normLine.length * 0.85;

    const lines = [];
    lines.push(isPartialSingleLine
      ? `${index + 1}. ${lineLabel}（选中：${quote}）`
      : `${index + 1}. ${lineLabel}`);

    const displaySource = isPartialSingleLine
      ? lineText
      : (item.kind === 'selection' && quote ? quote : (lineText || quote));

    if (displaySource) {
      if (displaySource.includes('\n')) {
        lines.push('   原文：');
        lines.push(indentMultiline(displaySource, '   > '));
      } else {
        lines.push(`   原文：${displaySource}`);
      }
    }

    if (commentBody.includes('\n')) {
      lines.push('   评论：');
      lines.push(indentMultiline(commentBody, '   '));
    } else {
      lines.push(`   评论：${commentBody}`);
    }
    blocks.push(lines.join('\n'));
  });

  return blocks.join('\n\n');
}
