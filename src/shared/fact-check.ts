import type { FactCheckItem, FactCheckReport, PlatformDraft } from './types';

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

const COMMAND_PREFIX_RE =
  /^(?:npm|pnpm|yarn|npx|node|electron|git|tsc|vite|cd|set|export|curl|docker|python|pip|\.\\|\.\/)/i;

function dedupeAndLimit(items: string[], limit: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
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
  if (!trimmed || trimmed.length < 2 || trimmed.length > 140) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) return false;
  if (COMMAND_PREFIX_RE.test(trimmed)) return true;
  if (/\.exe\b/i.test(trimmed)) return true;
  if (/\s--[a-zA-Z0-9-]+/.test(trimmed)) return true;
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
      if (isShellBlock || isLikelyCommand(line)) {
        candidates.push(line);
      }
    }
  }

  // Inline code spans (outside fenced blocks)
  const withoutCodeBlocks = content.replace(/```[\s\S]*?```/g, ' ');
  const inlineCodeRe = /`([^`\r\n]{2,120})`/g;
  for (const match of withoutCodeBlocks.matchAll(inlineCodeRe)) {
    const snippet = (match[1] ?? '').trim();
    if (isLikelyCommand(snippet)) {
      candidates.push(snippet);
    }
  }

  return dedupeAndLimit(candidates, 12);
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

function draftCombinedText(draft: PlatformDraft): string {
  return normalizeForMatch(`${draft.title}\n${draft.body}`);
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

export function runFactCheck(
  materialContent: string,
  xhsDraft: PlatformDraft,
  csdnDraft: PlatformDraft
): FactCheckReport {
  const extracted = extractMaterialFacts(materialContent);
  const xhsText = draftCombinedText(xhsDraft);
  const csdnText = draftCombinedText(csdnDraft);

  const items: FactCheckItem[] = [];

  for (const version of extracted.versions) {
    const needle = normalizeForMatch(version);
    items.push({
      kind: 'version',
      value: version,
      inXhs: xhsText.includes(needle),
      inCsdn: csdnText.includes(needle)
    });
  }

  for (const command of extracted.commands) {
    const needle = normalizeForMatch(command);
    items.push({
      kind: 'command',
      value: command,
      inXhs: xhsText.includes(needle),
      inCsdn: csdnText.includes(needle)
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
