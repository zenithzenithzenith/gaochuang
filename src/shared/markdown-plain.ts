import type { PlatformId } from './types';

/**
 * 在生成平台稿或写入纯文本编辑区时转换 Markdown 的平台。
 * CSDN、掘金、知乎、DEV Community 等支持 Markdown/富文本的平台不在此列。
 */
export const PLAIN_TEXT_MARKDOWN_PLATFORMS: ReadonlySet<PlatformId> = new Set<PlatformId>([
  'bilibili',
  'douyin',
  'kuaishou',
  'xhs',
  'youtube',
  'wechat-channels',
  'tiktok'
]);

export function shouldStripMarkdownForPlatform(platform: PlatformId): boolean {
  return PLAIN_TEXT_MARKDOWN_PLATFORMS.has(platform);
}

const ESCAPABLE_CHARS = new Set([
  '\\', '`', '*', '_', '{', '}', '[', ']', '(', ')', '#', '+', '-', '.', '!', '~', '|', '<', '>'
]);

const ASCII_WORD_RE = /^[A-Za-z0-9]$/;
const WHITESPACE_RE = /^\s$/;
const PUNCTUATION_RE = /^[\p{P}\p{S}]$/u;

function isWhitespace(ch: string | undefined): boolean {
  return ch === undefined || WHITESPACE_RE.test(ch);
}

function isPunctuation(ch: string | undefined): boolean {
  return ch !== undefined && PUNCTUATION_RE.test(ch);
}

function isAsciiWord(ch: string | undefined): boolean {
  return ch !== undefined && ASCII_WORD_RE.test(ch);
}

// Treat a star between operands as multiplication, both when looking for
// an opener and while scanning the contents of an emphasized expression.
function betweenOperands(left: string | undefined, right: string | undefined): boolean {
  return (isAsciiWord(left) || left === ')' || left === ']') &&
    (isAsciiWord(right) || right === '(' || right === '[');
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isExternalHttpUrl(url: string): boolean {
  return /^https?:\/\/[^\s<>]+$/i.test(url);
}

function isEmailAddress(value: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

/** Parse `[label](url "optional title")` starting at `[` (index `start`). */
function parseBracketGroup(text: string, start: number): { content: string; end: number } | null {
  if (text[start] !== '[') return null;
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < text.length && text[i + ticks] === '`') ticks += 1;
      const closeIdx = findClosingBackticks(text, i + ticks, ticks);
      if (closeIdx >= 0) {
        i = closeIdx + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { content: text.slice(start + 1, i), end: i + 1 };
      }
    }
    i += 1;
  }
  return null;
}

function findClosingBackticks(text: string, from: number, count: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === '`') {
      let run = 0;
      while (i + run < text.length && text[i + run] === '`') run += 1;
      if (run === count) return i;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function parseLinkDestination(text: string, start: number): { url: string; end: number } | null {
  if (text[start] !== '(') return null;
  let i = start + 1;
  while (i < text.length && /[ \t]/.test(text[i])) i += 1;
  if (i >= text.length) return null;

  let url = '';
  if (text[i] === '<') {
    const closeAngle = text.indexOf('>', i + 1);
    if (closeAngle < 0) return null;
    url = text.slice(i + 1, closeAngle).trim();
    i = closeAngle + 1;
  } else {
    let parenDepth = 0;
    const urlStart = i;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (ch === '(') {
        parenDepth += 1;
      } else if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      } else if (/\s/.test(ch)) {
        break;
      }
      i += 1;
    }
    url = text.slice(urlStart, i).replace(/\\([()\\])/g, '$1');
  }

  while (i < text.length && /\s/.test(text[i])) i += 1;
  // Optional link title: "title", 'title', or (title)
  if (i < text.length && (text[i] === '"' || text[i] === "'" || text[i] === '(')) {
    const open = text[i];
    const close = open === '(' ? ')' : open;
    i += 1;
    while (i < text.length && text[i] !== close) {
      if (text[i] === '\\' && i + 1 < text.length) i += 2;
      else i += 1;
    }
    if (i >= text.length || text[i] !== close) return null;
    i += 1;
    while (i < text.length && /\s/.test(text[i])) i += 1;
  }
  if (text[i] !== ')') return null;
  return { url: normalizeUrl(url), end: i + 1 };
}

function formatLinkPlainText(label: string, url: string): string {
  const cleanLabel = label.trim();
  const cleanUrl = normalizeUrl(url);
  if (!cleanUrl) return cleanLabel;
  if (!cleanLabel) return isExternalHttpUrl(cleanUrl) ? cleanUrl : '';
  if (cleanLabel === cleanUrl || cleanLabel.includes(cleanUrl)) return cleanLabel;
  if (isExternalHttpUrl(cleanUrl)) {
    return `${cleanLabel} (${cleanUrl})`;
  }
  return cleanLabel;
}

function findMatchingEmphasisClose(
  text: string,
  from: number,
  marker: string
): number {
  const markerChar = marker[0];
  const len = marker.length;
  let i = from;

  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < text.length && text[i + ticks] === '`') ticks += 1;
      const closeIdx = findClosingBackticks(text, i + ticks, ticks);
      if (closeIdx >= 0) {
        i = closeIdx + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (ch === markerChar) {
      let run = 0;
      while (i + run < text.length && text[i + run] === markerChar) run += 1;
      const prev = text[i - 1];
      const next = text[i + run];
      const canCloseRun = !isWhitespace(prev) && (
        markerChar !== '_' || !isAsciiWord(next)
      );
      if (canCloseRun && run >= len && i > from) {
        if (marker === '*' && run === 1 && betweenOperands(prev, next)) {
          i += run;
          continue;
        }
        // For `***`, match exact run or take trailing `len` characters of the run
        if (run === len) return i;
        if (len === 2 && run === 3) return i + 1;
        if (len === 1 && run === 3) return i + 2;
      }
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function parseInlineWithRefs(text: string, refLinks: ReadonlyMap<string, string>): string {
  let out = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // 1. Backslash escapes
    if (ch === '\\' && i + 1 < text.length && ESCAPABLE_CHARS.has(text[i + 1])) {
      out += text[i + 1];
      i += 2;
      continue;
    }

    // 2. Inline code spans (`code` or ``code``)
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < text.length && text[i + ticks] === '`') ticks += 1;
      const closeIdx = findClosingBackticks(text, i + ticks, ticks);
      if (closeIdx >= 0) {
        let code = text.slice(i + ticks, closeIdx);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
          code = code.slice(1, -1);
        }
        out += code;
        i = closeIdx + ticks;
        continue;
      }
      out += text.slice(i, i + ticks);
      i += ticks;
      continue;
    }

    // 3. Images: ![alt](url) or ![alt][ref]
    if (ch === '!' && text[i + 1] === '[') {
      const alt = parseBracketGroup(text, i + 1);
      if (alt) {
        if (text[alt.end] === '(') {
          const dest = parseLinkDestination(text, alt.end);
          if (dest) {
            out += parseInlineWithRefs(alt.content, refLinks).trim();
            i = dest.end;
            continue;
          }
        } else if (text[alt.end] === '[') {
          const ref = parseBracketGroup(text, alt.end);
          if (ref) {
            const key = (ref.content || alt.content).trim().toLowerCase();
            if (refLinks.has(key)) {
              out += parseInlineWithRefs(alt.content, refLinks).trim();
              i = ref.end;
              continue;
            }
          }
        }
      }
    }

    // 4. Links: [label](url), [label][ref], [label][]
    if (ch === '[') {
      const label = parseBracketGroup(text, i);
      if (label) {
        if (text[label.end] === '(') {
          const dest = parseLinkDestination(text, label.end);
          if (dest) {
            const plainLabel = parseInlineWithRefs(label.content, refLinks);
            out += formatLinkPlainText(plainLabel, dest.url);
            i = dest.end;
            continue;
          }
        } else if (text[label.end] === '[') {
          const ref = parseBracketGroup(text, label.end);
          if (ref) {
            const key = (ref.content || label.content).trim().toLowerCase();
            const url = refLinks.get(key);
            if (url !== undefined) {
              const plainLabel = parseInlineWithRefs(label.content, refLinks);
              out += formatLinkPlainText(plainLabel, url);
              i = ref.end;
              continue;
            }
          }
        } else {
          // Shortcut reference link [label]
          const key = label.content.trim().toLowerCase();
          const url = refLinks.get(key);
          if (url !== undefined) {
            const plainLabel = parseInlineWithRefs(label.content, refLinks);
            out += formatLinkPlainText(plainLabel, url);
            i = label.end;
            continue;
          }
        }
      }
    }

    // 5. Autolinks (<https://...>, <a@b.com>) and safe <br> HTML breaks
    if (ch === '<') {
      const brMatch = text.slice(i).match(/^<br\s*\/?>/i);
      if (brMatch) {
        out += '\n';
        i += brMatch[0].length;
        continue;
      }
      const closeAngle = text.indexOf('>', i + 1);
      if (closeAngle > i + 1) {
        const inside = text.slice(i + 1, closeAngle);
        if (!/\s/.test(inside) && (isExternalHttpUrl(inside) || isEmailAddress(inside))) {
          out += inside;
          i = closeAngle + 1;
          continue;
        }
      }
    }

    // 6. Strikethrough: ~~text~~ (preserve single `~` like `3~5`)
    if (ch === '~' && text[i + 1] === '~' && text[i + 2] !== '~' && !isWhitespace(text[i + 2])) {
      const closeIdx = findMatchingEmphasisClose(text, i + 2, '~~');
      if (closeIdx > i + 2) {
        out += parseInlineWithRefs(text.slice(i + 2, closeIdx), refLinks);
        i = closeIdx + 2;
        continue;
      }
    }

    // 7. Bold / Italic: ***, **, *, ___, __, _
    if (ch === '*' || ch === '_') {
      let run = 0;
      while (i + run < text.length && text[i + run] === ch) run += 1;
      const prev = i > 0 ? text[i - 1] : undefined;
      const next = text[i + run];
      const leftFlanking =
        !isWhitespace(next) &&
        (!isPunctuation(next) || isWhitespace(prev) || isPunctuation(prev));
      const canOpen =
        (run === 1 ? leftFlanking : !isWhitespace(next)) &&
        (ch !== '_' || !isAsciiWord(prev));
      const multiplication = ch === '*' && run === 1 && betweenOperands(prev, next);
      if (canOpen && !multiplication && run <= 3) {
        let chosenLen = 0;
        let chosenClose = -1;
        if (run === 3) {
          const close3 = findMatchingEmphasisClose(text, i + 3, ch.repeat(3));
          if (close3 > i + 3) {
            chosenLen = 3;
            chosenClose = close3;
          } else {
            const close2 = findMatchingEmphasisClose(text, i + 2, ch.repeat(2));
            const close1 = findMatchingEmphasisClose(text, i + 1, ch);
            if (close2 > i + 2 && close1 > i + 1) {
              if (close1 > close2) {
                chosenLen = 1;
                chosenClose = close1;
              } else {
                chosenLen = 2;
                chosenClose = close2;
              }
            } else if (close2 > i + 2) {
              chosenLen = 2;
              chosenClose = close2;
            } else if (close1 > i + 1) {
              chosenLen = 1;
              chosenClose = close1;
            }
          }
        } else {
          const closeIdx = findMatchingEmphasisClose(text, i + run, ch.repeat(run));
          if (closeIdx > i + run) {
            chosenLen = run;
            chosenClose = closeIdx;
          }
        }
        if (chosenLen > 0 && chosenClose > i + chosenLen) {
          const inner = parseInlineWithRefs(text.slice(i + chosenLen, chosenClose), refLinks);
          out += inner;
          let afterClose = chosenClose + chosenLen;
          // Strip the single Markdown-delimiter workaround space after CJK punctuation (e.g. `**驱虫：** 体内` -> `驱虫：体内`)
          const lastInner = inner[inner.length - 1];
          if (
            lastInner &&
            /[：；，。！？、）】》」』]/.test(lastInner) &&
            text[afterClose] === ' ' &&
            text[afterClose + 1] !== undefined &&
            !/\s/.test(text[afterClose + 1])
          ) {
            afterClose += 1;
          }
          i = afterClose;
          continue;
        }
      }
      out += text.slice(i, i + run);
      i += run;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const THEMATIC_BREAK_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SETEXT_UNDERLINE_RE = /^ {0,3}(={2,}|-{2,})[ \t]*$/;
const BLOCKQUOTE_RE = /^ {0,3}>[ \t]?(.*)$/;
const UNORDERED_LIST_RE = /^([ \t]*)([-+*])[ \t]+(.*)$/;
const ORDERED_LIST_RE = /^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)$/;
const TASK_LIST_PREFIX_RE = /^\[([ xX])\][ \t]+(.*)$/;
const REF_LINK_DEF_RE = /^ {0,3}\[([^\]]+)\]:[ \t]*<?([^>\s]+)>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;
const TABLE_SEP_RE = /^ {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/;

function parseTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += trimmed[i];
  }
  cells.push(current.trim());
  return cells;
}

function collectReferenceLinks(lines: readonly string[]): {
  refLinks: Map<string, string>;
  refDefLineIndices: Set<number>;
} {
  const refLinks = new Map<string, string>();
  const refDefLineIndices = new Set<number>();
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fenceChar) {
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const openMatch = line.match(FENCE_OPEN_RE);
    if (openMatch && !(openMatch[1][0] === '`' && openMatch[2].includes('`'))) {
      fenceChar = openMatch[1][0];
      fenceLen = openMatch[1].length;
      continue;
    }
    const defMatch = line.match(REF_LINK_DEF_RE);
    if (defMatch) {
      const label = defMatch[1].trim().toLowerCase();
      const url = normalizeUrl(defMatch[2]);
      if (label && url) {
        if (!refLinks.has(label)) refLinks.set(label, url);
        refDefLineIndices.add(i);
      }
    }
  }

  return { refLinks, refDefLineIndices };
}

function computeIndentPrefix(rawIndent: string): string {
  let spaces = 0;
  for (const ch of rawIndent) {
    spaces += ch === '\t' ? 2 : 1;
  }
  const level = Math.floor(spaces / 2);
  return level > 0 ? '  '.repeat(level) : '';
}

function convertLinesToPlainText(
  lines: readonly string[],
  refLinks: ReadonlyMap<string, string>,
  skipIndices?: ReadonlySet<number>
): string[] {
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    if (skipIndices?.has(i)) {
      i += 1;
      continue;
    }

    const line = lines[i];

    // 1. Blank line (preserved; avoid multiplying blank lines created by stripped blocks)
    if (/^[ \t]*$/.test(line)) {
      out.push('');
      i += 1;
      continue;
    }

    // 2. Fenced code block (``` or ~~~)
    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (fenceMatch && !(fenceMatch[1][0] === '`' && fenceMatch[2].includes('`'))) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) {
        out.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      continue;
    }

    // 3. Thematic break (---, ***, ___) — remove separator line without leaving extra blank gaps
    if (THEMATIC_BREAK_RE.test(line)) {
      if (out.length > 0 && out[out.length - 1] !== '') {
        // Leave a single paragraph separator only if followed by more content
        let nextContent = i + 1;
        while (nextContent < lines.length && (/^[ \t]*$/.test(lines[nextContent]) || skipIndices?.has(nextContent))) {
          nextContent += 1;
        }
        if (nextContent < lines.length) {
          out.push('');
        }
      }
      i += 1;
      // Consume immediately following blank lines if we already inserted a blank line
      while (i < lines.length && /^[ \t]*$/.test(lines[i]) && out[out.length - 1] === '') {
        i += 1;
      }
      continue;
    }

    // 4. ATX Headings (# 标题, ## 三、日常养护) — does NOT match `#话题` because space/EOL is required
    const headingMatch = line.match(ATX_HEADING_RE);
    if (headingMatch) {
      const rawHeading = (headingMatch[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      out.push(parseInlineWithRefs(rawHeading, refLinks));
      i += 1;
      continue;
    }

    // 5. Blockquote (> ...) — collect contiguous quote block and recursively parse inner Markdown
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && !skipIndices?.has(i)) {
        const qm = lines[i].match(BLOCKQUOTE_RE);
        if (!qm) break;
        quoteLines.push(qm[1]);
        i += 1;
      }
      const renderedQuote = convertLinesToPlainText(quoteLines, refLinks);
      out.push(...renderedQuote);
      continue;
    }

    // 6. GFM Table (header row + |---|---| separator + optional data rows)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      !skipIndices?.has(i + 1) &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const headerCells = parseTableCells(line).map((cell) => parseInlineWithRefs(cell, refLinks));
      out.push(headerCells.join(' | '));
      i += 2; // skip header and separator
      while (
        i < lines.length &&
        !skipIndices?.has(i) &&
        !/^[ \t]*$/.test(lines[i]) &&
        lines[i].includes('|')
      ) {
        const rowCells = parseTableCells(lines[i]).map((cell) => parseInlineWithRefs(cell, refLinks));
        out.push(rowCells.join(' | '));
        i += 1;
      }
      continue;
    }

    // 7. Unordered list (-, *, +) and task lists (- [ ], - [x])
    const ulMatch = line.match(UNORDERED_LIST_RE);
    if (ulMatch) {
      const indent = computeIndentPrefix(ulMatch[1]);
      const content = ulMatch[3];
      const taskMatch = content.match(TASK_LIST_PREFIX_RE);
      if (taskMatch) {
        const marker = taskMatch[1].toLowerCase() === 'x' ? '☑' : '☐';
        out.push(`${indent}• ${marker} ${parseInlineWithRefs(taskMatch[2], refLinks)}`);
      } else {
        out.push(`${indent}• ${parseInlineWithRefs(content, refLinks)}`);
      }
      i += 1;
      continue;
    }

    // 8. Ordered list (1. ..., 2) ...)
    const olMatch = line.match(ORDERED_LIST_RE);
    if (olMatch) {
      const indent = computeIndentPrefix(olMatch[1]);
      const num = olMatch[2];
      const content = olMatch[4];
      out.push(`${indent}${num}. ${parseInlineWithRefs(content, refLinks)}`);
      i += 1;
      continue;
    }

    // 9. Setext heading underline (line followed immediately by === or ---)
    if (
      i + 1 < lines.length &&
      !skipIndices?.has(i + 1) &&
      SETEXT_UNDERLINE_RE.test(lines[i + 1])
    ) {
      out.push(parseInlineWithRefs(line.trim(), refLinks));
      i += 2;
      continue;
    }

    // 10. Ordinary paragraph line
    const cleaned = line.replace(/[ \t]+$/, '');
    out.push(parseInlineWithRefs(cleaned, refLinks));
    i += 1;
  }

  return out;
}

/**
 * 将单行标题中的行内 Markdown 语法转为纯文本（保留 `#话题`、数学表达式等正常文本）。
 */
export function markdownInlineToPlainText(input: string): string {
  const normalized = (input ?? '').replace(/\r\n?/g, '\n');
  if (!normalized) return '';
  const headingMatch = normalized.match(ATX_HEADING_RE);
  const candidate = headingMatch
    ? (headingMatch[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim()
    : normalized;
  return parseInlineWithRefs(candidate, new Map());
}

/**
 * 将多行 Markdown 正文在本地转换为干净、可读的纯文本：
 * - 支持标题、加粗、斜体、删除线、行内代码、代码围栏、列表（含缩进层级与任务列表）、引用、分隔线、表格、链接与参考式链接；
 * - 正确区分 Markdown 标记与正常星号、数学公式（`3 * 4`、`2*3*4`）、标识符下划线（`foo_bar_baz`）、`C#`、`#话题标签`。
 * - 完全本地执行，不调用任何 AI API。
 */
export function markdownToPlainText(input: string): string {
  const normalized = (input ?? '').replace(/\r\n?/g, '\n');
  if (!normalized) return '';
  const lines = normalized.split('\n');
  const { refLinks, refDefLineIndices } = collectReferenceLinks(lines);
  const rendered = convertLinesToPlainText(lines, refLinks, refDefLineIndices);

  // Trim blank lines introduced strictly by removing reference definitions / trailing rules
  while (rendered.length > 0 && rendered[0] === '' && lines[0]?.trim() !== '') {
    rendered.shift();
  }
  while (rendered.length > 0 && rendered[rendered.length - 1] === '' && lines[lines.length - 1]?.trim() !== '') {
    rendered.pop();
  }
  return rendered.join('\n');
}

/**
 * 仅对纯文本平台返回转换后的副本，不修改原始草稿对象；
 * CSDN、掘金、知乎、DEV Community 等支持 Markdown 的平台原样返回。
 */
export function preparePlainTextDraftForPlatform<T extends { title: string; body: string }>(
  platform: PlatformId,
  draft: T
): T {
  if (!shouldStripMarkdownForPlatform(platform)) {
    return draft;
  }
  const nextTitle = markdownInlineToPlainText(draft.title);
  const nextBody = markdownToPlainText(draft.body);
  if (nextTitle === draft.title && nextBody === draft.body) {
    return draft;
  }
  return {
    ...draft,
    title: nextTitle,
    body: nextBody
  };
}
