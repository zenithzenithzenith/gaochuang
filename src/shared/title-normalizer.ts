/**
 * 原子化单行标题限长与组装工具。
 *
 * 规则：
 * 1. 遵循项目既有计数语义：Unicode 码点数（Array.from(text).length），绝不切断 UTF-16 代理对或组合 Emoji。
 * 2. 将版本号以及与版本紧邻绑定的产品名（如 Electron 45.5.0、Node.js 24、v0.1.0）视为不可分割整体，
 *    也把完整 ASCII 英文/数字词视为原子 token，绝不截出半个词或半个版本。
 * 3. 在平台上限内的合法标题原样保留，不无故改写；超限时优先缩短修饰词，放不下时完整省略版本片段，
 *    若仍无可读结果则安全回退到平台 fallback 标题。
 */

export interface TitleToken {
  text: string;
  kind: 'version' | 'word' | 'space' | 'char';
  chars: number;
}

export interface ComposeStructuredTitleOptions {
  baseTitle: string;
  primaryVersion?: string;
  suffixes?: readonly string[];
  versionStyle?: 'space' | 'parens' | 'ascii-parens';
  maxChars: number;
  minChars?: number;
  fallbackTitle: string;
  protectedVersions?: readonly string[];
}

const ASCII_BOUNDARY_RE = /[A-Za-z0-9_.]/;
const NAMED_VERSION_AT_START_RE =
  /^(?!(?:for|in|on|of|to|with|and|or|the|a|an|from|at|by)\b)[A-Za-z][A-Za-z0-9.+#_-]*[ \t]+v?\d+(?:\.\d+)*(?:-[A-Za-z0-9.-]+)?(?![A-Za-z0-9_.])/i;
const BARE_VERSION_AT_START_RE =
  /^(?:v\d+(?:\.\d+)*(?:-[A-Za-z0-9.-]+)?|\d+\.\d+(?:\.\d+)*(?:-[A-Za-z0-9.-]+)?)(?![A-Za-z0-9_.])/i;
const ASCII_WORD_AT_START_RE = /^[A-Za-z0-9]+(?:[._+#-][A-Za-z0-9]+)*/;
const SPACE_AT_START_RE = /^[ \t]+/;

const BRACKET_PAIRS: ReadonlyArray<[string, string]> = [
  ['（', '）'],
  ['(', ')'],
  ['【', '】'],
  ['[', ']'],
  ['《', '》'],
  ['「', '」'],
  ['『', '』']
];

const TRAILING_MODIFIER_PATTERNS: readonly RegExp[] = [
  /(?:发布说明|更新说明|版本说明|接入说明|使用说明|实操说明)$/,
  /(?:深度拆解与实践|深度体验与实操|工程实践与实现细节|功能解析与实操说明|全流程实测|实战解析|视频实测|实操演示|实测)$/,
  /(?:预览版|测试版|正式版|内测版)$/,
  /\s*(?:—|-)\s*Technical Walkthrough$/i,
  /\s*(?:Quick Walkthrough|Demo & Overview|Walkthrough)$/i,
  /(?:说明|指南|教程|演示|解析|总结|记录|分享|体验)$/
];

export function countTitleChars(text: string): number {
  return Array.from(text).length;
}

export function cleanSingleLine(text: string): string {
  return (text || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 按完整 token 边界判断文本中是否已包含指定版本/短语（避免将 Electron 4 误判为 Electron 45.5.0）。 */
export function containsExactToken(text: string, token: string): boolean {
  const needle = cleanSingleLine(token);
  if (!needle) return false;
  const hay = cleanSingleLine(text);
  const re = new RegExp(
    `(?<![A-Za-z0-9_.])${escapeRegExp(needle)}(?![A-Za-z0-9_.])`,
    'i'
  );
  return re.test(hay);
}

function isEmojiModifierCodePoint(cp: number): boolean {
  return cp === 0xfe0f || cp === 0xfe0e || (cp >= 0x1f3fb && cp <= 0x1f3ff);
}

function consumeSingleVisualUnit(text: string, startIndex: number): { unit: string; nextIndex: number } {
  const firstCp = text.codePointAt(startIndex);
  if (firstCp === undefined) {
    return { unit: '', nextIndex: startIndex };
  }
  let idx = startIndex + (firstCp > 0xffff ? 2 : 1);

  while (idx < text.length) {
    const nextCp = text.codePointAt(idx);
    if (nextCp === undefined) break;
    if (isEmojiModifierCodePoint(nextCp)) {
      idx += nextCp > 0xffff ? 2 : 1;
      continue;
    }
    if (nextCp === 0x200d) {
      // Zero-width joiner binds the following code point into one atomic emoji sequence
      const afterZwj = idx + 1;
      const joinedCp = text.codePointAt(afterZwj);
      if (joinedCp !== undefined) {
        idx = afterZwj + (joinedCp > 0xffff ? 2 : 1);
        continue;
      }
    }
    break;
  }

  return { unit: text.slice(startIndex, idx), nextIndex: idx };
}

function normalizeProtectedSpans(protectedSpans?: readonly string[]): string[] {
  if (!protectedSpans || protectedSpans.length === 0) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of protectedSpans) {
    const item = cleanSingleLine(raw);
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(item);
  }
  return cleaned.sort((a, b) => countTitleChars(b) - countTitleChars(a));
}

export function tokenizeTitle(text: string, protectedSpans?: readonly string[]): TitleToken[] {
  const spans = normalizeProtectedSpans(protectedSpans);
  const tokens: TitleToken[] = [];
  let pos = 0;

  while (pos < text.length) {
    const prevChar = pos > 0 ? text[pos - 1] : '';
    const atAsciiBoundary = !prevChar || !ASCII_BOUNDARY_RE.test(prevChar);
    const rest = text.slice(pos);

    // 1. Explicit protected spans (e.g. extracted material versions)
    if (atAsciiBoundary && spans.length > 0) {
      const restLower = rest.toLowerCase();
      let matchedSpan: string | null = null;
      for (const span of spans) {
        if (restLower.startsWith(span.toLowerCase())) {
          const afterChar = text[pos + span.length] ?? '';
          if (!afterChar || !ASCII_BOUNDARY_RE.test(afterChar)) {
            matchedSpan = text.slice(pos, pos + span.length);
            break;
          }
        }
      }
      if (matchedSpan) {
        tokens.push({
          text: matchedSpan,
          kind: 'version',
          chars: countTitleChars(matchedSpan)
        });
        pos += matchedSpan.length;
        continue;
      }
    }

    // 2. Named product + version phrase (e.g., Electron 45.5.0, Node.js 24, Next.js v15.2)
    if (atAsciiBoundary) {
      const namedMatch = rest.match(NAMED_VERSION_AT_START_RE);
      if (namedMatch?.[0]) {
        const value = namedMatch[0];
        tokens.push({ text: value, kind: 'version', chars: countTitleChars(value) });
        pos += value.length;
        continue;
      }

      // 3. Standalone version token (e.g., v0.1.0, 45.5.0, 2.0-rc.1)
      const bareVerMatch = rest.match(BARE_VERSION_AT_START_RE);
      if (bareVerMatch?.[0]) {
        const value = bareVerMatch[0];
        tokens.push({ text: value, kind: 'version', chars: countTitleChars(value) });
        pos += value.length;
        continue;
      }
    }

    // 4. Complete ASCII word / identifier (never split Electron -> Electr)
    const wordMatch = rest.match(ASCII_WORD_AT_START_RE);
    if (wordMatch?.[0]) {
      const value = wordMatch[0];
      tokens.push({ text: value, kind: 'word', chars: countTitleChars(value) });
      pos += value.length;
      continue;
    }

    // 5. Spaces
    const spaceMatch = rest.match(SPACE_AT_START_RE);
    if (spaceMatch?.[0]) {
      tokens.push({ text: ' ', kind: 'space', chars: 1 });
      pos += spaceMatch[0].length;
      continue;
    }

    // 6. Single Unicode character or atomic emoji cluster (never split surrogate pairs)
    const { unit, nextIndex } = consumeSingleVisualUnit(text, pos);
    tokens.push({ text: unit, kind: 'char', chars: countTitleChars(unit) });
    pos = nextIndex;
  }

  return tokens;
}

function cleanupTruncatedTail(raw: string): string {
  let result = raw.trim();

  // Strip any trailing unclosed opening brackets (e.g. "稿窗（v0.1.0" -> "稿窗")
  let changed = true;
  while (changed && result) {
    changed = false;
    for (const [open, close] of BRACKET_PAIRS) {
      const openCount = result.split(open).length - 1;
      const closeCount = result.split(close).length - 1;
      if (openCount > closeCount) {
        const lastOpen = result.lastIndexOf(open);
        if (lastOpen >= 0) {
          result = result.slice(0, lastOpen).trim();
          changed = true;
        }
      }
    }
    const stripped = result.replace(/[\s:：—–\-/·,，、+（(\[【《「『]+$/, '').trim();
    if (stripped !== result) {
      result = stripped;
      changed = true;
    }
  }

  return result;
}

function fitTokensToBudget(tokens: readonly TitleToken[], maxChars: number): string {
  if (maxChars <= 0) return '';
  let out = '';
  let used = 0;

  for (const token of tokens) {
    if (token.kind === 'space' && !out) {
      continue;
    }
    if (used + token.chars > maxChars) {
      break;
    }
    out += token.text;
    used += token.chars;
  }

  return cleanupTruncatedTail(out);
}

function stripOversizedLeadingTokens(tokens: readonly TitleToken[], maxChars: number): TitleToken[] {
  return tokens.filter((token) => !(token.chars > maxChars && (token.kind === 'version' || token.kind === 'word')));
}

function dropAllVersionTokens(tokens: readonly TitleToken[]): TitleToken[] {
  const out: TitleToken[] = [];
  for (const token of tokens) {
    if (token.kind === 'version') continue;
    if (token.kind === 'space' && (out.length === 0 || out[out.length - 1]?.kind === 'space')) {
      continue;
    }
    out.push(token);
  }
  return out;
}

function safeHardSliceCodePoints(text: string, maxChars: number): string {
  const units = Array.from(text);
  if (units.length <= maxChars) return text;
  return units.slice(0, maxChars).join('').trim();
}

/**
 * 仅做原子截断（不回退到默认标题）；无法在不切断原子 token 的前提下放入 maxChars 时返回空串。
 */
export function truncateTitleAtomically(
  rawTitle: string,
  maxChars: number,
  protectedSpans?: readonly string[]
): string {
  const cleaned = cleanSingleLine(rawTitle);
  if (!cleaned) return '';
  if (countTitleChars(cleaned) <= maxChars) return cleaned;

  const tokens = tokenizeTitle(cleaned, protectedSpans);
  const direct = fitTokensToBudget(tokens, maxChars);
  if (direct && countTitleChars(direct) <= maxChars) {
    return direct;
  }

  const withoutOversized = fitTokensToBudget(stripOversizedLeadingTokens(tokens, maxChars), maxChars);
  if (withoutOversized && countTitleChars(withoutOversized) <= maxChars) {
    return withoutOversized;
  }

  const withoutVersions = fitTokensToBudget(dropAllVersionTokens(tokens), maxChars);
  if (withoutVersions && countTitleChars(withoutVersions) <= maxChars) {
    return withoutVersions;
  }

  return '';
}

/**
 * 原子化单行标题限长：
 * - 若清理后的 rawTitle 非空且在 maxChars 以内，原样返回，不做无故改动。
 * - 若超限，按原子 token 截断，绝不切断版本号、产品+版本短语、ASCII 词或 Unicode 代理对。
 * - 若截断后无法得到可读标题，则先尝试完整省略放不下的版本片段，仍不行则回退到 fallbackTitle。
 */
export function normalizeSingleLineTitle(
  rawTitle: string,
  fallbackTitle: string,
  maxChars: number,
  protectedSpans?: readonly string[]
): string {
  const cleaned = cleanSingleLine(rawTitle);
  const safeFallback = cleanSingleLine(fallbackTitle) || '版本更新速览';
  const base = cleaned || safeFallback;

  if (countTitleChars(base) <= maxChars) {
    return base;
  }

  const truncated = truncateTitleAtomically(base, maxChars, protectedSpans);
  if (truncated) {
    return truncated;
  }

  // Safe fallback (never exceeds maxChars, never splits surrogate pairs)
  if (countTitleChars(safeFallback) <= maxChars) {
    return safeFallback;
  }
  const fbTokens = tokenizeTitle(safeFallback);
  return fitTokensToBudget(fbTokens, maxChars) || safeHardSliceCodePoints(safeFallback, maxChars);
}

function generateShortenedBaseVariants(baseTitle: string, protectedSpans: readonly string[]): string[] {
  const variants: string[] = [];
  const seen = new Set<string>();
  const push = (val: string) => {
    const cleaned = cleanupTruncatedTail(cleanSingleLine(val));
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    variants.push(cleaned);
  };

  push(baseTitle);

  // Iteratively peel trailing generic modifiers (e.g. "预览版发布说明" -> "预览版" -> base)
  let current = cleanSingleLine(baseTitle);
  for (let round = 0; round < 3; round += 1) {
    let next = current;
    for (const pattern of TRAILING_MODIFIER_PATTERNS) {
      const candidate = cleanupTruncatedTail(next.replace(pattern, ''));
      if (candidate && candidate !== next) {
        push(candidate);
        next = candidate;
      }
    }
    if (next === current) break;
    current = next;
  }

  // Also add progressively shorter whitespace-separated clause prefixes
  const parts = cleanSingleLine(baseTitle).split(/\s+/).filter(Boolean);
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    push(parts.slice(0, i).join(' '));
  }

  // And a version-stripped base variant in case baseTitle carried a secondary version that leaves no room for primaryVersion
  const baseTokens = tokenizeTitle(baseTitle, protectedSpans);
  const noVer = cleanupTruncatedTail(dropAllVersionTokens(baseTokens).map((t) => t.text).join(''));
  if (noVer) {
    push(noVer);
    for (const pattern of TRAILING_MODIFIER_PATTERNS) {
      const stripped = cleanupTruncatedTail(noVer.replace(pattern, ''));
      if (stripped) push(stripped);
    }
  }

  return variants;
}

function formatWithVersion(
  prefix: string,
  version: string,
  style: 'space' | 'parens' | 'ascii-parens',
  suffix?: string
): string {
  const cleanPrefix = cleanSingleLine(prefix);
  const cleanVer = cleanSingleLine(version);
  const cleanSuffix = suffix ? cleanSingleLine(suffix) : '';

  let core = cleanPrefix;
  if (cleanVer) {
    if (!cleanPrefix) {
      core = cleanVer;
    } else if (style === 'parens') {
      core = `${cleanPrefix}（${cleanVer}）`;
    } else if (style === 'ascii-parens') {
      core = `${cleanPrefix} (${cleanVer})`;
    } else {
      core = `${cleanPrefix} ${cleanVer}`;
    }
  }

  if (!cleanSuffix) return core;
  if (style === 'parens') {
    return `${core}${cleanSuffix}`;
  }
  return `${core} ${cleanSuffix}`.trim();
}

/**
 * 面向本地结构化平台生成器的标题组装器：
 * 1. 无版本且原题已在上限内 -> 原样保留，不无故改动，绝不凭空新增版本。
 * 2. 有版本时 -> 优先保留完整版本片段，优先缩短修饰词与冗余后缀；
 *    若版本片段确实放不下，完整省略该版本片段（正文保留完整版本），再缩减原题或走 fallback。
 */
export function composeStructuredTitle(options: ComposeStructuredTitleOptions): string {
  const {
    maxChars,
    minChars = 1,
    fallbackTitle,
    versionStyle = 'space',
    suffixes = []
  } = options;
  const cleanBase = cleanSingleLine(options.baseTitle.replace(/[《》]/g, ''));
  const cleanPrimaryVersion = cleanSingleLine(options.primaryVersion ?? '');
  const protectedSpans = normalizeProtectedSpans([
    ...(cleanPrimaryVersion ? [cleanPrimaryVersion] : []),
    ...(options.protectedVersions ?? [])
  ]);

  if (!cleanBase) {
    return normalizeSingleLineTitle(fallbackTitle, fallbackTitle, maxChars, protectedSpans);
  }

  const fits = (candidate: string): boolean => {
    const len = countTitleChars(candidate);
    return len >= minChars && len <= maxChars;
  };

  // Case A: No version in source material -> NEVER fabricate one, NEVER needlessly alter a legal short title
  if (!cleanPrimaryVersion) {
    if (countTitleChars(cleanBase) <= maxChars) {
      return cleanBase;
    }
    for (const variant of generateShortenedBaseVariants(cleanBase, protectedSpans)) {
      if (fits(variant)) {
        return variant;
      }
    }
    return normalizeSingleLineTitle(cleanBase, fallbackTitle, maxChars, protectedSpans);
  }

  // Case B: Base title already contains primaryVersion verbatim (as a whole token)
  if (containsExactToken(cleanBase, cleanPrimaryVersion)) {
    if (countTitleChars(cleanBase) <= maxChars) {
      return cleanBase;
    }
    // Prefer shortened variants that still keep primaryVersion intact
    const variants = generateShortenedBaseVariants(cleanBase, protectedSpans);
    for (const variant of variants) {
      if (containsExactToken(variant, cleanPrimaryVersion) && fits(variant)) {
        return variant;
      }
    }
    // Otherwise drop the oversized version cleanly or truncate atomically
    for (const variant of variants) {
      if (fits(variant)) {
        return variant;
      }
    }
    return normalizeSingleLineTitle(cleanBase, fallbackTitle, maxChars, protectedSpans);
  }

  // Case C: Base title does not yet include primaryVersion -> try preserving primaryVersion intact first
  const baseVariants = generateShortenedBaseVariants(cleanBase, protectedSpans);

  // C1. Full base + primaryVersion + suffix (preferred when plenty of room, e.g. Douyin/Bilibili/YouTube)
  for (const suffix of suffixes) {
    const candidate = formatWithVersion(cleanBase, cleanPrimaryVersion, versionStyle, suffix);
    if (fits(candidate)) return candidate;
  }

  // C2. Drop suffix first: full base + primaryVersion
  const fullNoSuffix = formatWithVersion(cleanBase, cleanPrimaryVersion, versionStyle);
  if (fits(fullNoSuffix)) return fullNoSuffix;

  // C3. Shorten modifiers on baseTitle while keeping primaryVersion intact (+ optional suffix)
  for (const variant of baseVariants) {
    if (countTitleChars(variant) < 2) continue;
    for (const suffix of suffixes) {
      const withSuffix = formatWithVersion(variant, cleanPrimaryVersion, versionStyle, suffix);
      if (fits(withSuffix)) return withSuffix;
    }
    const withoutSuffix = formatWithVersion(variant, cleanPrimaryVersion, versionStyle);
    if (fits(withoutSuffix)) return withoutSuffix;
  }

  // C4. Prefix budget fit while keeping primaryVersion intact (only if at least 2 readable chars remain for prefix)
  const wrapperOverhead = versionStyle === 'parens' ? 2 : versionStyle === 'ascii-parens' ? 3 : 1;
  const prefixBudget = maxChars - countTitleChars(cleanPrimaryVersion) - wrapperOverhead;
  if (prefixBudget >= 2) {
    const baseTokens = tokenizeTitle(cleanBase, protectedSpans);
    const fittedPrefix = fitTokensToBudget(baseTokens, prefixBudget);
    if (fittedPrefix && countTitleChars(fittedPrefix) >= 2) {
      const combined = formatWithVersion(fittedPrefix, cleanPrimaryVersion, versionStyle);
      if (fits(combined)) return combined;
    }
  }

  // C5. Primary version truly cannot fit cleanly alongside subject -> omit whole version fragment from title
  // (body still keeps the complete version) and keep a clean, readable title from baseTitle.
  if (fits(cleanBase)) {
    return cleanBase;
  }
  for (const variant of baseVariants) {
    if (fits(variant)) {
      return variant;
    }
  }

  return normalizeSingleLineTitle(cleanBase, fallbackTitle, maxChars, protectedSpans);
}
