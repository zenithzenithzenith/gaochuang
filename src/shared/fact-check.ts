import type { FactCheckItem, FactCheckReport, PlatformDraft, PlatformId } from './types';

export interface ExtractedMaterialFacts {
  versions: string[];
  commands: string[];
  constraints: string[];
}

export interface XhsValidationResult {
  valid: boolean;
  titleLength: number;
  errors: string[];
}

const CONSTRAINT_KEYWORDS = [
  '仅支持',
  '不支持',
  '限制',
  '注意',
  '前提',
  '需要',
  '停在草稿',
  '不自动',
  '仅存',
  '兼容',
  '环境'
];

const COMMAND_WITH_ARGS_RE =
  /^(?:npm|pnpm|yarn|npx|node|electron|git|tsc|vite|cd|set|export|curl|docker|python|python3|pip|pip3|cargo|go|make|cmake|bash|sh|pwsh|powershell|kubectl|uv)\s+\S/i;
const EXECUTABLE_PATH_RE = /^(?:\.\\|\.\/)[^\s]+/;
const EXE_COMMAND_RE = /^[A-Za-z0-9._\\/-]+\.exe(?:\s+\S.*)?$/i;
const CLI_FLAG_COMMAND_RE = /^[A-Za-z0-9._\\/-]+(?:\s+\S+)*\s--[a-zA-Z0-9-]+(?:\s|$|=)/;
const NATURAL_CN_PUNCT_RE = /[，。！？；：、“”‘’（）【】《》]/;

function dedupeAndLimit(items: string[], limit: number, caseSensitive = false): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = caseSensitive ? cleaned : cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function extractVersions(content: string): string[] {
  const candidates: string[] = [];

  // Named runtime/OS versions, e.g., Electron 45.5.0, Node 24, Windows 11
  const namedVersionRe =
    /\b(?:Electron|Node(?:\.js)?|Windows|macOS|React|Vite|TypeScript|Chromium)\s+v?\d+(?:\.\d+)*(?:-[a-zA-Z0-9.-]+)?/gi;
  for (const match of content.matchAll(namedVersionRe)) {
    candidates.push(match[0].replace(/\s+/g, ' ').trim());
  }

  // Explicit v-prefixed versions, e.g., v0.1.0, v1.2
  const vPrefixedRe = /(?:^|[^a-zA-Z0-9_.])(v\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.-]+)?)(?![a-zA-Z0-9_.])/g;
  for (const match of content.matchAll(vPrefixedRe)) {
    if (match[1]) {
      candidates.push(match[1]);
    }
  }

  // Bare 3-part semver, e.g., 1.4.2, 45.5.0 (skip if already part of a named version)
  const bareSemverRe = /(?:^|[^a-zA-Z0-9_.])(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)(?![a-zA-Z0-9_.])/g;
  for (const match of content.matchAll(bareSemverRe)) {
    const ver = match[1];
    if (!ver) continue;
    const coveredByNamed = candidates.some((existing) =>
      existing.toLowerCase().includes(ver.toLowerCase())
    );
    if (!coveredByNamed) {
      candidates.push(ver);
    }
  }

  return dedupeAndLimit(candidates, 12);
}

function isLikelyCommand(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 500) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) return false;
  if (NATURAL_CN_PUNCT_RE.test(trimmed)) return false;
  if (COMMAND_WITH_ARGS_RE.test(trimmed)) return true;
  if (EXECUTABLE_PATH_RE.test(trimmed)) return true;
  if (EXE_COMMAND_RE.test(trimmed)) return true;
  if (CLI_FLAG_COMMAND_RE.test(trimmed)) return true;
  return false;
}

function extractCommands(content: string): string[] {
  const candidates: string[] = [];
  const shellBlockLangs = new Set(['bash', 'sh', 'shell', 'zsh', 'powershell', 'pwsh', 'cmd', 'console', 'terminal']);

  // Fenced code blocks
  const codeBlockRe = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  for (const match of content.matchAll(codeBlockRe)) {
    const lang = (match[1] ?? '').trim().toLowerCase();
    const blockBody = match[2] ?? '';
    const isShellBlock = shellBlockLangs.has(lang);

    for (const rawLine of blockBody.split(/\r?\n/)) {
      const line = rawLine.replace(/^\$\s+/, '').trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      if (isShellBlock) {
        if (line.length <= 500) {
          candidates.push(line);
        }
      } else if (isLikelyCommand(line)) {
        candidates.push(line);
      }
    }
  }

  // Inline code spans (outside fenced blocks)
  const withoutCodeBlocks = content.replace(/```[\s\S]*?```/g, ' ');
  const inlineCodeRe = /`([^`\r\n]{2,500})`/g;
  for (const match of withoutCodeBlocks.matchAll(inlineCodeRe)) {
    const snippet = (match[1] ?? '').trim();
    if (isLikelyCommand(snippet)) {
      candidates.push(snippet);
    }
  }

  return dedupeAndLimit(candidates, 64, true);
}

function stripMarkdownPrefix(line: string): string {
  return line
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/^\s*\d+[.)]\s+/, '')
    .replace(/^\s*>\s+/, '')
    .trim();
}

function extractConstraints(content: string): string[] {
  const withoutCodeBlocks = content.replace(/```[\s\S]*?```/g, '\n');
  const candidates: string[] = [];

  for (const rawLine of withoutCodeBlocks.split(/\r?\n/)) {
    const strippedLine = stripMarkdownPrefix(rawLine);
    if (!strippedLine) continue;
    // Skip bare section headings like "前提与限制：" or "注意事项"
    if (/^\s*#{1,6}\s+/.test(rawLine) && strippedLine.length <= 12) continue;
    if (/^[^。；;!?！？]{1,10}[：:]$/.test(strippedLine)) continue;

    const segments = strippedLine.split(/[。；;]+/).map((s) => s.trim()).filter(Boolean);
    for (const segment of segments) {
      if (segment.length < 6) continue;
      if (CONSTRAINT_KEYWORDS.some((kw) => segment.includes(kw))) {
        candidates.push(segment.replace(/[：:]+$/, '').trim());
      }
    }
  }

  return dedupeAndLimit(candidates, 12);
}

/** Bundled tutorial material is not an implicit requirement for a user task. */
export function isBundledDemoRelease(sourcePath?: string | null): boolean {
  return typeof sourcePath === 'string' && /(?:^|[\\/])demo-assets[\\/]sample-release-note\.md$/i.test(sourcePath);
}

export function extractMaterialFacts(content: string): ExtractedMaterialFacts {
  if (!content || !content.trim()) {
    return { versions: [], commands: [], constraints: [] };
  }
  return {
    versions: extractVersions(content),
    commands: extractCommands(content),
    constraints: extractConstraints(content)
  };
}

function hasConstraintInDraft(constraint: string, normalizedDraft: string): boolean {
  const normalizedConstraint = normalizeForMatch(constraint);
  if (!normalizedConstraint) return false;
  if (normalizedDraft.includes(normalizedConstraint)) {
    return true;
  }

  // Fallback: check if all key constraint markers & ASCII tokens (like Windows, x64) are preserved
  const asciiTokens = normalizedConstraint.match(/[a-z0-9][a-z0-9._-]{1,}/g) ?? [];
  const matchedKeywords = CONSTRAINT_KEYWORDS.filter((kw) =>
    normalizedConstraint.includes(kw.toLowerCase())
  );

  const requiredTokens = [...new Set([...asciiTokens, ...matchedKeywords.map((k) => k.toLowerCase())])];
  if (requiredTokens.length >= 2) {
    const hits = requiredTokens.filter((token) => normalizedDraft.includes(token));
    return hits.length === requiredTokens.length;
  }

  return false;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function hasExactVersionInText(version: string, rawText: string): boolean {
  const needle = normalizeForMatch(version);
  if (!needle) return false;
  const hay = normalizeForMatch(rawText);
  const re = new RegExp(`(?<![a-z0-9_.])${escapeRegExp(needle)}(?![a-z0-9_.])`, 'i');
  return re.test(hay);
}

/**
 * 按精确大小写、参数和命令边界检查命令是否完整存在于正文/文本中。
 * 绝不把前缀或改写过的命令（如仅有 npm run build 却缺 -- --mode staging）判为通过。
 */
export function hasExactCommandInText(command: string, rawText: string): boolean {
  const needle = command.trim();
  if (!needle) return false;
  const text = (rawText || '').replace(/\r\n/g, '\n');
  let fromIndex = 0;
  while (fromIndex <= text.length - needle.length) {
    const idx = text.indexOf(needle, fromIndex);
    if (idx < 0) return false;
    const before = idx > 0 ? text[idx - 1] : '';
    const after = idx + needle.length < text.length ? text[idx + needle.length] : '';
    const validBefore = !before || /[\s`'"(:：，,、;；/|（【「『<>]/.test(before);
    const validAfter = !after || /[\s`'"）)】,，。；;、/|」』<>]/.test(after);
    if (validBefore && validAfter) {
      return true;
    }
    fromIndex = idx + 1;
  }
  return false;
}

function draftCombinedRawText(draft: PlatformDraft): string {
  return `${draft.title ?? ''}\n${draft.body ?? ''}`;
}

export function runPlatformFactCheck(
  materialContent: string,
  platformId: PlatformId,
  draft: PlatformDraft,
  counterpartDraft?: PlatformDraft | null
): FactCheckReport {
  const extracted = extractMaterialFacts(materialContent);
  const targetRaw = draftCombinedRawText(draft);
  const targetBody = draft.body ?? '';
  const targetNormalized = normalizeForMatch(targetRaw);

  const xhsDraft =
    platformId === 'xhs' ? draft : counterpartDraft?.platform === 'xhs' ? counterpartDraft : null;
  const csdnDraft =
    platformId === 'csdn' ? draft : counterpartDraft?.platform === 'csdn' ? counterpartDraft : null;

  const xhsRaw = xhsDraft ? draftCombinedRawText(xhsDraft) : '';
  const csdnRaw = csdnDraft ? draftCombinedRawText(csdnDraft) : '';
  const xhsNorm = xhsDraft ? normalizeForMatch(xhsRaw) : '';
  const csdnNorm = csdnDraft ? normalizeForMatch(csdnRaw) : '';

  const items: FactCheckItem[] = [];
  const missingVersions: string[] = [];
  const missingCommands: string[] = [];

  for (const version of extracted.versions) {
    const inTarget = hasExactVersionInText(version, targetRaw);
    if (!inTarget) {
      missingVersions.push(version);
    }
    items.push({
      kind: 'version',
      value: version,
      inTarget,
      inXhs: xhsDraft ? hasExactVersionInText(version, xhsRaw) : false,
      inCsdn: csdnDraft ? hasExactVersionInText(version, csdnRaw) : false
    });
  }

  for (const command of extracted.commands) {
    const inTarget = hasExactCommandInText(command, targetBody);
    if (!inTarget) {
      missingCommands.push(command);
    }
    items.push({
      kind: 'command',
      value: command,
      inTarget,
      inXhs: xhsDraft ? hasExactCommandInText(command, xhsDraft.body ?? '') : false,
      inCsdn: csdnDraft ? hasExactCommandInText(command, csdnDraft.body ?? '') : false
    });
  }

  for (const constraint of extracted.constraints) {
    const inTarget = hasConstraintInDraft(constraint, targetNormalized);
    items.push({
      kind: 'constraint',
      value: constraint,
      inTarget,
      inXhs: xhsDraft ? hasConstraintInDraft(constraint, xhsNorm) : false,
      inCsdn: csdnDraft ? hasConstraintInDraft(constraint, csdnNorm) : false
    });
  }

  return {
    platformId,
    extractedVersions: extracted.versions,
    extractedCommands: extracted.commands,
    extractedConstraints: extracted.constraints,
    missingCommands,
    missingVersions,
    items
  };
}

export function runFactCheck(
  materialContent: string,
  xhsDraft: PlatformDraft,
  csdnDraft: PlatformDraft
): FactCheckReport {
  const extracted = extractMaterialFacts(materialContent);
  const xhsRaw = draftCombinedRawText(xhsDraft);
  const csdnRaw = draftCombinedRawText(csdnDraft);
  const xhsText = normalizeForMatch(xhsRaw);
  const csdnText = normalizeForMatch(csdnRaw);

  const items: FactCheckItem[] = [];

  for (const version of extracted.versions) {
    items.push({
      kind: 'version',
      value: version,
      inXhs: hasExactVersionInText(version, xhsRaw),
      inCsdn: hasExactVersionInText(version, csdnRaw)
    });
  }

  for (const command of extracted.commands) {
    items.push({
      kind: 'command',
      value: command,
      inXhs: hasExactCommandInText(command, xhsRaw),
      inCsdn: hasExactCommandInText(command, csdnRaw)
    });
  }

  for (const constraint of extracted.constraints) {
    items.push({
      kind: 'constraint',
      value: constraint,
      inXhs: hasConstraintInDraft(constraint, xhsText),
      inCsdn: hasConstraintInDraft(constraint, csdnText)
    });
  }

  return {
    extractedVersions: extracted.versions,
    extractedCommands: extracted.commands,
    extractedConstraints: extracted.constraints,
    items
  };
}

export function validateXhsDraft(draft: PlatformDraft): XhsValidationResult {
  const errors: string[] = [];
  const title = draft.title ?? '';
  const titleLength = Array.from(title).length;

  if (!title.trim()) {
    errors.push('小红书标题不能为空');
  }
  if (/[\r\n]/.test(title)) {
    errors.push('小红书标题必须为单行，不能包含换行符');
  }
  if (titleLength > 20) {
    errors.push(`小红书标题不能超过 20 个字符（当前 ${titleLength} 个字符）`);
  }

  if (!(draft.body ?? '').trim()) {
    errors.push('小红书正文不能为空');
  }

  const topics = Array.isArray(draft.topics) ? draft.topics : [];
  if (topics.length > 10) {
    errors.push(`小红书话题不能超过 10 个（当前 ${topics.length} 个）`);
  }

  for (let i = 0; i < topics.length; i += 1) {
    const topic = topics[i] ?? '';
    if (!topic.trim()) {
      errors.push(`第 ${i + 1} 个话题不能为空字符`);
    } else if (/[\r\n]/.test(topic)) {
      errors.push(`第 ${i + 1} 个话题不能包含换行符`);
    }
  }

  return {
    valid: errors.length === 0,
    titleLength,
    errors
  };
}
