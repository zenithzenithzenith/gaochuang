import type {
  AgentGenerationResult,
  AgentSettings,
  GenerateDualRequest,
  PlatformDraft,
  PlatformId,
  ReleaseMaterial,
  RewriteParagraphRequest
} from '../shared/types';
import { extractMaterialFacts, runFactCheck, runPlatformFactCheck } from '../shared/fact-check';
import { normalizeDevtoTags } from '../shared/devto';
import {
  composeStructuredTitle,
  countTitleChars,
  normalizeSingleLineTitle as normalizeAtomicSingleLineTitle
} from '../shared/title-normalizer';
import { KUAISHOU_LIMITS } from '../shared/video-adapters';
import { markdownInlineToPlainText } from '../shared/markdown-plain';

const LOCAL_MODEL_LABEL = '本地结构化生成器（未连接外部大模型）';
const LLM_TIMEOUT_MS = 45_000;

interface ParsedMaterial {
  title: string;
  intro: string;
  highlights: string[];
  versions: string[];
  commands: string[];
  constraints: string[];
  imageNames: string[];
}

interface LlmDraftPayload {
  title?: unknown;
  body?: unknown;
  topics?: unknown;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeXhsTitle(
  rawTitle: string,
  fallbackTitle: string,
  protectedSpans?: readonly string[]
): string {
  return normalizeAtomicSingleLineTitle(rawTitle, fallbackTitle || '版本更新速览', 20, protectedSpans);
}

function normalizeTopics(rawTopics: unknown, fallbackTopics: string[], maxCount: number): string[] {
  if (!Array.isArray(rawTopics)) {
    return fallbackTopics.slice(0, maxCount);
  }
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of rawTopics) {
    if (typeof item !== 'string') continue;
    const topic = item.replace(/[\r\n]+/g, '').replace(/^#/, '').trim();
    if (!topic) continue;
    const key = topic.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(topic);
    if (cleaned.length >= maxCount) break;
  }
  return cleaned.length > 0 ? cleaned : fallbackTopics.slice(0, maxCount);
}

function extractMaterialTitle(material: ReleaseMaterial): string {
  if (material.title.trim()) {
    return material.title.trim();
  }
  for (const line of material.content.split(/\r?\n/)) {
    const match = line.match(/^\s*#\s+(.+)$/);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  return '版本更新说明';
}

/** Local templates extract facts, not editorial notes or picture instructions. */
function stripLocalEditorialNotes(input: string): string {
  const clean: string[] = [];
  let mediaHeadingDepth = 0;
  let fence: string | undefined;
  for (const line of input.split(/\r?\n/)) {
    const fenceMatch = line.match(/^\s{0,3}(\x60{3,}|~{3,})/);
    if (fence) {
      if (!mediaHeadingDepth) clean.push(line);
      if (fenceMatch?.[1]?.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      if (!mediaHeadingDepth) clean.push(line);
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const depth = heading[1].length;
      if (mediaHeadingDepth && depth > mediaHeadingDepth) continue;
      mediaHeadingDepth = /^(?:图片|配图|插图|截图)(?:说明|建议|占位符|与核对位置)?$/.test(heading[2].trim()) ? depth : 0;
    }
    if (mediaHeadingDepth || /^\s*(?:>\s*)?(?:写作要求|写作重点|写作聚焦|配图说明)\s*[:：]/.test(line)) continue;
    clean.push(line);
  }
  return clean.join('\n');
}

function parseMaterial(material: ReleaseMaterial): ParsedMaterial {
  const source = stripLocalEditorialNotes(material.content);
  const facts = extractMaterialFacts(source);
  const title = markdownInlineToPlainText(extractMaterialTitle(material)).trim();
  const withoutCode = source.replace(/```[\s\S]*?```/g, '\n');

  const topMatter = withoutCode.split(/^\s*#{2,6}\s+/m, 1)[0] ?? '';
  const intro = topMatter.split(/\r?\n/).map(line => line.trim()).find(line =>
    line.length >= 10 && line.length <= 300 && !/^(?:#+\s|>|[-*+]\s|\d+[.)]\s)/.test(line)
  ) ?? '';
  const constraints = facts.constraints.filter(line => !intro || !intro.includes(line));
  const highlights: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of withoutCode.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const bulletMatch = trimmed.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
    const candidate = (bulletMatch?.[1] ?? trimmed).trim();
    if (candidate === intro || candidate.length < 6 || candidate.length > 160) continue;
    if (/^(?:本地|在本地).{0,28}执行(?:以下|下列)命令[:：]$/.test(candidate)) continue;
    if (/^[^。；;!?！？]{1,12}[：:]$/.test(candidate)) continue;
    // Avoid duplicating pure constraint lines in highlights if we already have them in constraints
    const isConstraint = facts.constraints.some(
      (c) => candidate.includes(c) || c.includes(candidate)
    );
    if (isConstraint) continue;

    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    highlights.push(candidate);
    if (highlights.length >= 6) break;
  }

  return {
    title,
    intro,
    highlights,
    versions: facts.versions,
    commands: facts.commands,
    constraints,
    imageNames: material.images.map((img) => img.name).filter(Boolean)
  };
}

function buildXhsTopics(parsed: ParsedMaterial, content: string): string[] {
  const pool = ['效率工具', '独立开发', '桌面应用', '创作工作台', '版本更新'];
  const extras: string[] = [];
  if (/electron/i.test(content)) extras.push('Electron');
  if (/小红书/.test(content)) extras.push('小红书运营');
  if (/csdn/i.test(content)) extras.push('CSDN');
  if (/windows/i.test(content)) extras.push('Windows工具');

  const combined = [...extras, ...pool];
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const t of combined) {
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(t);
    if (deduped.length >= 5) break;
  }
  return deduped;
}

function buildCsdnTopics(content: string): string[] {
  const topics = ['桌面应用', '效率工具', '版本发布'];
  if (/electron/i.test(content)) topics.unshift('Electron');
  if (/windows/i.test(content)) topics.push('Windows');
  if (/markdown|csdn/i.test(content)) topics.push('技术写作');
  return topics.slice(0, 6);
}

function buildLocalXhsDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string
): PlatformDraft {
  const primaryVersion = parsed.versions[0] ?? '';
  const title = composeStructuredTitle({
    baseTitle: parsed.title,
    primaryVersion,
    suffixes: ['速览'],
    maxChars: 20,
    fallbackTitle: '版本速览',
    protectedVersions: parsed.versions
  });

  const paragraphs: string[] = [];
  const versionLine =
    parsed.versions.length > 0
      ? `这次整理了 ${parsed.title}（涉及 ${parsed.versions.join('、')}）。`
      : `这次整理了 ${parsed.title} 的主要更新。`;
  paragraphs.push(versionLine);

  if (parsed.highlights.length > 0) {
    const topHighlights = parsed.highlights.slice(0, /简要|简短|精简|短文/.test(instruction ?? '') ? 2 : 4).map((h) => `• ${h}`).join('\n');
    paragraphs.push(`本次更新：\n${topHighlights}`);
  }

  if (parsed.commands.length > 0) {
    const cmdLine = parsed.commands.slice(0, 3).map((c) => `\`${c}\``).join('、');
    paragraphs.push(`常用启动/构建命令也留在这里方便自查：${cmdLine}。`);
  }

  if (parsed.constraints.length > 0) {
    const constraintLines = parsed.constraints.slice(0, 5).map((c) => `- ${c}`).join('\n');
    paragraphs.push(`使用前先看清这几条限制，免得踩坑：\n${constraintLines}`);
  }

  return {
    platform: 'xhs',
    title,
    body: paragraphs.join('\n\n'),
    topics: buildXhsTopics(parsed, material.content),
    imageIds: material.images.map((img) => img.id),
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildLocalCsdnDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string
): PlatformDraft {
  const title = parsed.title.includes('发布') || parsed.title.includes('指南')
    ? parsed.title
    : `${parsed.title}：功能解析与实操说明`;

  const sections: string[] = [];
  const brief = /简要|简短|精简|短文/.test(instruction ?? '');
  const lead = parsed.intro || parsed.highlights[0] || '';
  const details = parsed.intro ? parsed.highlights : parsed.highlights.slice(1);
  if (lead) sections.push(lead);
  if (details.length > 0) {
    sections.push('## 主要内容', details.slice(0, brief ? 2 : 5).map(h => '- ' + h).join('\n'));
  }
  const introduced = sections.join('\n');
  const versions = parsed.versions.filter(version => !introduced.includes(version));
  if (versions.length > 0) sections.push('## 版本与环境', versions.join(' / '));
  if (parsed.commands.length > 0) {
    const fence = String.fromCharCode(96).repeat(3);
    sections.push('## 实操命令', [fence + 'bash', ...parsed.commands, fence].join('\n'));
  }
  if (parsed.constraints.length > 0) {
    sections.push('## 使用限制', parsed.constraints.map(c => '- ' + c).join('\n'));
  }
  if (sections.length === 0) sections.push(markdownInlineToPlainText(parsed.title));

  return {
    platform: 'csdn',
    title,
    body: sections.join('\n\n'),
    topics: buildCsdnTopics(material.content),
    imageIds: material.images.map((img) => img.id),
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function normalizeSingleLineTitle(
  rawTitle: string,
  fallbackTitle: string,
  maxChars: number,
  protectedSpans?: readonly string[]
): string {
  return normalizeAtomicSingleLineTitle(rawTitle, fallbackTitle || '视频更新速览', maxChars, protectedSpans);
}

function stripAngleBrackets(text: string): string {
  return text.replace(/[<>]/g, '');
}

function buildVideoTopics(parsed: ParsedMaterial, content: string, maxCount: number): string[] {
  const pool = ['效率工具', '独立开发', '科技分享', '软件实测', '工作流'];
  const extras: string[] = [];
  if (/electron/i.test(content)) extras.push('Electron');
  if (/windows/i.test(content)) extras.push('Windows');
  if (/ai|模型|agent/i.test(content)) extras.push('AI工具');
  if (/视频|剪辑|mp4/i.test(content)) extras.push('视频创作');

  const combined = [...extras, ...pool];
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const t of combined) {
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(t);
    if (deduped.length >= maxCount) break;
  }
  return deduped;
}

function buildLocalDouyinDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const primaryVersion = parsed.versions[0] ?? '';
  const title = composeStructuredTitle({
    baseTitle: parsed.title,
    primaryVersion,
    suffixes: ['视频实测', '实测'],
    maxChars: 30,
    fallbackTitle: '新功能视频实测',
    protectedVersions: parsed.versions
  });

  const lines: string[] = [];
  lines.push(
    parsed.versions.length > 0
      ? `一条视频讲清楚 ${parsed.title}（${parsed.versions.join(' / ')}）的核心体验与避坑点。`
      : `一条视频带你看完 ${parsed.title} 的完整流程和实用亮点。`
  );
  if (parsed.highlights.length > 0) {
    lines.push(parsed.highlights.slice(0, 3).map((h) => `• ${h}`).join('\n'));
  }
  if (parsed.commands.length > 0) {
    lines.push(`常用命令：${parsed.commands.slice(0, 2).join(' / ')}`);
  }
  if (parsed.constraints.length > 0) {
    lines.push(`注意：${parsed.constraints.slice(0, 2).join('；')}`);
  }

  return {
    platform: 'douyin',
    title,
    body: lines.join('\n\n'),
    topics: buildVideoTopics(parsed, material.content, 5),
    imageIds: [],
    videoAssetId: prevDraft?.videoAssetId ?? null,
    coverAssetId: prevDraft?.coverAssetId ?? null,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildLocalYouTubeDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const title = stripAngleBrackets(
    composeStructuredTitle({
      baseTitle: stripAngleBrackets(parsed.title),
      primaryVersion: parsed.versions[0] ? stripAngleBrackets(parsed.versions[0]) : '',
      versionStyle: 'ascii-parens',
      suffixes: ['Walkthrough'],
      maxChars: 100,
      fallbackTitle: 'Video Walkthrough',
      protectedVersions: parsed.versions.map(stripAngleBrackets)
    })
  );

  const sections: string[] = [];
  sections.push(stripAngleBrackets(`本次视频完整演示 ${parsed.title} 的核心功能与实操步骤。`));
  if (parsed.highlights.length > 0) {
    sections.push(`核心亮点：\n${parsed.highlights.map((h) => `- ${stripAngleBrackets(h)}`).join('\n')}`);
  }
  if (parsed.versions.length > 0) {
    sections.push(`环境与版本：${stripAngleBrackets(parsed.versions.join(', '))}`);
  }
  if (parsed.commands.length > 0) {
    sections.push(`参考命令：\n${parsed.commands.map((c) => `- ${stripAngleBrackets(c)}`).join('\n')}`);
  }
  if (parsed.constraints.length > 0) {
    sections.push(`适用条件与说明：\n${parsed.constraints.map((c) => `- ${stripAngleBrackets(c)}`).join('\n')}`);
  }

  return {
    platform: 'youtube',
    title,
    body: sections.join('\n\n'),
    topics: buildVideoTopics(parsed, material.content, 6).map(stripAngleBrackets),
    imageIds: [],
    videoAssetId: prevDraft?.videoAssetId ?? null,
    coverAssetId: prevDraft?.coverAssetId ?? null,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildKuaishouBodyWithinBudget(
  title: string,
  parsed: ParsedMaterial,
  topics: readonly string[],
  instruction?: string
): string {
  const tagsLen = topics.reduce((acc, tag) => acc + countTitleChars(tag.replace(/^#+/, '').trim()) + 2, 0);
  const tagOverhead = (topics.length > 0 ? 1 : 0) + tagsLen;
  const titleLen = countTitleChars(title.trim());
  // composeKuaishouCaption(title, body) joins title + '\n' + body
  const bodyBudget = Math.max(0, KUAISHOU_LIMITS.maxCaptionWithTagsChars - tagOverhead - titleLen - (titleLen > 0 ? 1 : 0));

  const introFull =
    parsed.versions.length > 0
      ? `${parsed.title}（${parsed.versions.join(' / ')}）实操体验来了！`
      : `${parsed.title} 核心亮点快速看！`;
  const introCompact =
    parsed.versions.length > 0
      ? `${title}（${parsed.versions[0]}）`
      : `${title} 亮点速览`;
  const introMinimal = parsed.versions.length > 0 ? `版本：${parsed.versions[0]}` : title;

  const commandHeader = '常用命令：';
  const fullCommandsBlock =
    parsed.commands.length > 0 ? [commandHeader, ...parsed.commands].join('\n') : '';
  const highlightsFull =
    parsed.highlights.length > 0 ? parsed.highlights.slice(0, 3).map((h) => `- ${h}`).join('\n') : '';
  const highlightsTwo =
    parsed.highlights.length > 0 ? parsed.highlights.slice(0, 2).map((h) => `- ${h}`).join('\n') : '';
  const highlightsOne =
    parsed.highlights.length > 0 ? `- ${parsed.highlights[0]}` : '';
  const constraintLine = parsed.constraints.length > 0 ? `提示：${parsed.constraints[0]}` : '';


  const joinParts = (parts: string[]): string => parts.filter(Boolean).join('\n');
  const fits = (text: string): boolean => countTitleChars(text) <= bodyBudget;

  // 1. Prefer keeping ALL extracted commands verbatim while trimming non-command filler if needed
  const candidatePlans: string[][] = [
    [introFull, highlightsFull, fullCommandsBlock, constraintLine],
    [introFull, highlightsFull, fullCommandsBlock, constraintLine],
    [introFull, highlightsTwo, fullCommandsBlock, constraintLine],
    [introFull, highlightsOne, fullCommandsBlock],
    [introFull, fullCommandsBlock],
    [introCompact, fullCommandsBlock],
    [introMinimal, fullCommandsBlock],
    ...(fullCommandsBlock ? [[fullCommandsBlock]] : [])
  ];

  for (const plan of candidatePlans) {
    const body = joinParts(plan);
    if (body && fits(body)) {
      return body;
    }
  }

  // 2. Over-budget command list: keep as many COMPLETE commands in original order as fit strictly within budget.
  // NEVER write half a command and NEVER inject inline omission diagnostics into the body!
  if (parsed.commands.length > 0) {
    const introOptions = [introCompact, introMinimal, ''];
    for (const intro of introOptions) {
      const prefix = joinParts([intro, commandHeader]);
      if (!fits(prefix)) continue;
      const keptCommands: string[] = [];
      let current = prefix;
      for (const cmd of parsed.commands) {
        const candidate = `${current}\n${cmd}`;
        if (fits(candidate)) {
          keptCommands.push(cmd);
          current = candidate;
        }
      }
      if (keptCommands.length > 0) {
        return current;
      }
    }
  }

  // 3. Fallback when no commands exist (or even a single command exceeds total budget): keep clean valid body
  const nonCmdCandidates = [
    joinParts([introFull, highlightsTwo, constraintLine]),
    joinParts([introFull, highlightsOne]),
    introFull,
    introCompact,
    introMinimal
  ];
  for (const candidate of nonCmdCandidates) {
    if (candidate && fits(candidate)) {
      return candidate;
    }
  }
  return normalizeAtomicSingleLineTitle(introCompact, '视频亮点速览', Math.max(1, bodyBudget), parsed.versions);
}

function buildLocalKuaishouDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const title = composeStructuredTitle({
    baseTitle: parsed.title || '视频更新亮点',
    maxChars: 36,
    fallbackTitle: '视频实测分享',
    protectedVersions: parsed.versions
  });
  const topics = buildVideoTopics(parsed, material.content, KUAISHOU_LIMITS.maxTags);
  const body = buildKuaishouBodyWithinBudget(title, parsed, topics, instruction);

  return {
    platform: 'kuaishou',
    title,
    body,
    topics,
    imageIds: [],
    videoAssetId: prevDraft?.videoAssetId ?? null,
    coverAssetId: prevDraft?.coverAssetId ?? null,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildLocalBilibiliDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const title = composeStructuredTitle({
    baseTitle: parsed.title,
    primaryVersion: parsed.versions[0] ?? '',
    versionStyle: 'parens',
    suffixes: ['全流程实测'],
    maxChars: 80,
    fallbackTitle: '新功能全流程实测',
    protectedVersions: parsed.versions
  });

  const lines: string[] = [];
  lines.push(
    parsed.versions.length > 0
      ? `本期视频完整拆解 ${parsed.title}（${parsed.versions.join(' / ')}）的实操流程与避坑要点。`
      : `本期视频带你走完 ${parsed.title} 的完整流程，并总结可直接复用的操作细节。`
  );
  if (parsed.highlights.length > 0) {
    lines.push('核心看点：\n' + parsed.highlights.slice(0, /简要|简短|精简|短文/.test(instruction ?? '') ? 2 : 4).map((h) => `• ${h}`).join('\n'));
  }
  if (parsed.commands.length > 0) {
    lines.push(`常用命令：${parsed.commands.slice(0, 3).join(' / ')}`);
  }
  if (parsed.constraints.length > 0) {
    lines.push(`适用条件：${parsed.constraints.slice(0, 2).join('；')}`);
  }
  lines.push('（分区、原创/转载声明与最终投稿请在 B 站官方页面由作者本人确认。）');

  return {
    platform: 'bilibili',
    title,
    body: lines.join('\n\n'),
    topics: buildVideoTopics(parsed, material.content, 10),
    imageIds: [],
    videoAssetId: prevDraft?.videoAssetId ?? null,
    coverAssetId: prevDraft?.coverAssetId ?? null,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildLocalWechatChannelsDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const primaryVersion = parsed.versions[0] ?? '';
  const title = composeStructuredTitle({
    baseTitle: parsed.title,
    primaryVersion,
    suffixes: [],
    maxChars: 16,
    minChars: 6,
    fallbackTitle: '新功能实测分享',
    protectedVersions: parsed.versions
  });

  const lines: string[] = [];
  lines.push(
    parsed.versions.length > 0
      ? `一条视频讲清楚 ${parsed.title}（${parsed.versions.join(' / ')}）的核心亮点与实操细节。`
      : `一条视频带你看完 ${parsed.title} 的核心亮点与上手要点。`
  );
  if (parsed.highlights.length > 0) {
    lines.push(parsed.highlights.slice(0, 3).map((h) => `• ${h}`).join('\n'));
  }
  if (parsed.commands.length > 0) {
    lines.push(`常用命令：${parsed.commands.slice(0, 2).join(' / ')}`);
  }
  if (parsed.constraints.length > 0) {
    lines.push(`注意：${parsed.constraints.slice(0, 2).join('；')}`);
  }

  return {
    platform: 'wechat-channels',
    title,
    body: lines.join('\n\n'),
    topics: buildVideoTopics(parsed, material.content, 5),
    imageIds: [],
    videoAssetId: prevDraft?.videoAssetId ?? null,
    coverAssetId: prevDraft?.coverAssetId ?? null,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildLocalWechatMpDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string
): PlatformDraft {
  const title = composeStructuredTitle({
    baseTitle: parsed.title || '功能更新详解',
    maxChars: 32,
    fallbackTitle: '实用工具上手指南',
    protectedVersions: parsed.versions
  });

  const sections: string[] = [];
  sections.push(
    `<p>${parsed.versions.length > 0 ? `${parsed.title}（${parsed.versions.join(' / ')}）` : parsed.title} 的完整使用体验与操作要点，本文一步步拆解。</p>`
  );
  if (parsed.highlights.length > 0) {
    sections.push('<h2>核心亮点</h2>' + parsed.highlights.map((h) => `<p>• ${h}</p>`).join(''));
  }
  if (parsed.commands.length > 0) {
    sections.push('<h2>常用命令</h2><pre><code>' + parsed.commands.join('\n') + '</code></pre>');
  }
  sections.push('<h2>配图与核对</h2>' + (parsed.imageNames.length > 0
    ? parsed.imageNames.map((name, idx) => `<p>图 ${idx + 1}：${name}（建议插入对应段落下方）</p>`).join('')
    : '<p>可在公众号后台编辑器中补充截图后再预览核对。</p>'));
  sections.push(
    parsed.constraints.length > 0
      ? '<h2>注意事项</h2>' + parsed.constraints.map((c) => `<p>• ${c}</p>`).join('')
      : '<p>建议先在草稿箱预览、手机扫码核对排版后再决定发布。</p>'
  );
  sections.push('<p style="color:#888">（本文由稿窗生成，仅写入公众号草稿箱，最终群发/发布请作者本人在官方后台确认。）</p>');

  return {
    platform: 'wechat-mp',
    title,
    body: sections.join('\n'),
    topics: buildCsdnTopics(material.content),
    imageIds: material.images.map((img) => img.id),
    coverAssetId: undefined,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildDevtoTags(content: string): string[] {
  const candidates: string[] = [];
  if (/typescript|\bts\b/i.test(content)) candidates.push('typescript');
  if (/electron/i.test(content)) candidates.push('electron');
  if (/node|npm|javascript/i.test(content)) candidates.push('javascript');
  if (/windows/i.test(content)) candidates.push('windows');
  if (/ai|llm|agent|model/i.test(content)) candidates.push('ai');
  if (/web|html|css|react|vite/i.test(content)) candidates.push('webdev');
  candidates.push('programming', 'devtools', 'productivity', 'opensource');
  return normalizeDevtoTags(candidates);
}

function buildLocalDevtoDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const primaryVersion = parsed.versions[0] ?? '';
  const cleanSourceTitle = parsed.title.replace(/[《》]/g, '').trim();
  const hasAsciiTitle = /[a-zA-Z]{3,}/.test(cleanSourceTitle);
  const rawTitle = hasAsciiTitle
    ? primaryVersion && !cleanSourceTitle.includes(primaryVersion)
      ? `${cleanSourceTitle} (${primaryVersion}) — Technical Walkthrough`
      : cleanSourceTitle
    : primaryVersion
      ? `Technical Release Notes (${primaryVersion}): ${cleanSourceTitle}`
      : `Technical Walkthrough: ${cleanSourceTitle}`;
  const title = normalizeSingleLineTitle(rawTitle, 'Technical Release Notes & Walkthrough', 160, parsed.versions);

  const sections: string[] = [];
  sections.push(
    primaryVersion
      ? `In this post, we walk through the key engineering highlights, commands, and constraints behind **${cleanSourceTitle}** (${parsed.versions.join(', ')}).`
      : `In this post, we break down the architecture, reproducible commands, and practical notes for **${cleanSourceTitle}**.`
  );


  sections.push('## Key Highlights');
  if (parsed.highlights.length > 0) {
    sections.push(parsed.highlights.slice(0, /简要|简短|精简|短文/.test(instruction ?? '') ? 3 : 6).map((h) => `- ${h}`).join('\n'));
  } else {
    sections.push(`- Core workflow summary and verification checklist for ${cleanSourceTitle}.`);
  }

  if (parsed.versions.length > 0) {
    sections.push(`## Environment & Versions\n\n${parsed.versions.map((v) => `- \`${v}\``).join('\n')}`);
  }

  if (parsed.commands.length > 0) {
    sections.push(`## Commands\n\n\`\`\`bash\n${parsed.commands.join('\n')}\n\`\`\``);
  }

  if (parsed.imageNames.length > 0) {
    sections.push(
      '## Figures & Local Assets\n\n' +
        parsed.imageNames
          .map((name, idx) => `- Figure ${idx + 1}: \`${name}\` (replace with a public HTTPS image URL before publishing, or upload from the exported publish bundle)`)
          .join('\n')
    );
  }

  sections.push('## Constraints & Notes');
  if (parsed.constraints.length > 0) {
    sections.push(parsed.constraints.map((c) => `- ${c}`).join('\n'));
  } else {
    sections.push('- Saved as an unpublished draft (`published: false`) on DEV; review formatting and public image links before publishing manually.');
  }

  return {
    platform: 'devto',
    title,
    body: sections.join('\n\n'),
    topics: buildDevtoTags(material.content),
    imageIds: prevDraft?.imageIds?.length ? [...prevDraft.imageIds] : material.images.map((img) => img.id),
    canonicalUrl: prevDraft?.canonicalUrl ?? null,
    coverImageUrl: prevDraft?.coverImageUrl ?? null,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildLocalJuejinDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const cleanTitle = parsed.title.replace(/[《》]/g, '').trim();
  const title = composeStructuredTitle({
    baseTitle: cleanTitle,
    primaryVersion: parsed.versions[0] ?? '',
    versionStyle: 'parens',
    suffixes: ['实战解析'],
    maxChars: 80,
    fallbackTitle: '技术实战与方案解析',
    protectedVersions: parsed.versions
  });

  const sections: string[] = [];
  sections.push(
    parsed.versions.length > 0
      ? `本文围绕 **${cleanTitle}**（涉及 ${parsed.versions.join(' / ')}）梳理核心架构设计与可复现操作步骤。`
      : `本文系统整理 **${cleanTitle}** 的核心技术方案、实现细节与落地注意事项。`
  );
  sections.push('## 核心亮点');
  sections.push(
    parsed.highlights.length > 0
      ? parsed.highlights.map((h) => `- ${h}`).join('\n')
      : `- 梳理 ${cleanTitle} 的核心流程与草稿核对机制。`
  );
  if (parsed.commands.length > 0) {
    sections.push(`## 可复现命令\n\n\`\`\`bash\n${parsed.commands.join('\n')}\n\`\`\``);
  }
  sections.push('## 边界与注意事项');
  sections.push(
    parsed.constraints.length > 0
      ? parsed.constraints.map((c) => `- ${c}`).join('\n')
      : '- 本文仅自动填入标题与 Markdown 正文（保留代码围栏）；封面、分类、标签与发布请在掘金网页手动完成。'
  );

  return {
    platform: 'juejin',
    title,
    body: sections.join('\n\n'),
    topics: buildCsdnTopics(material.content).slice(0, 5),
    imageIds: prevDraft?.imageIds?.length ? [...prevDraft.imageIds] : material.images.map((img) => img.id),
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildLocalZhihuDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const cleanTitle = parsed.title.replace(/[《》]/g, '').trim();
  const title = composeStructuredTitle({
    baseTitle: cleanTitle,
    primaryVersion: parsed.versions[0] ?? '',
    versionStyle: 'parens',
    suffixes: ['深度拆解与实践'],
    maxChars: 100,
    fallbackTitle: '技术方案深度拆解',
    protectedVersions: parsed.versions
  });

  const sections: string[] = [];
  sections.push(
    parsed.versions.length > 0
      ? `在整理 ${cleanTitle}（${parsed.versions.join(' / ')}）的过程中，我们重点验证了关键边界与工程取舍，下面按背景、做法与注意事项依次展开。`
      : `本文结合实际开发过程，系统梳理 ${cleanTitle} 的核心设计取舍、实操命令与注意事项。`
  );
  sections.push('## 一、核心实践要点');
  sections.push(
    parsed.highlights.length > 0
      ? parsed.highlights.map((h) => `- ${h}`).join('\n')
      : `- 围绕 ${cleanTitle} 完整走通本地编辑与草稿核对流程。`
  );
  if (parsed.commands.length > 0) {
    sections.push(`## 二、常用命令与验证\n\n\`\`\`bash\n${parsed.commands.join('\n')}\n\`\`\``);
  }
  sections.push('## 三、适用范围与限制');
  sections.push(
    parsed.constraints.length > 0
      ? parsed.constraints.map((c) => `- ${c}`).join('\n')
      : '- 知乎专栏首版接入「写文章」，填入富文本后建议从草稿箱重开核对段落、链接与代码块，再由作者手动发布。'
  );

  return {
    platform: 'zhihu',
    title,
    body: sections.join('\n\n'),
    topics: buildCsdnTopics(material.content).slice(0, 5),
    imageIds: prevDraft?.imageIds?.length ? [...prevDraft.imageIds] : material.images.map((img) => img.id),
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

function buildTikTokTags(content: string): string[] {
  const candidates: string[] = [];
  if (/electron/i.test(content)) candidates.push('electron');
  if (/typescript|\bts\b/i.test(content)) candidates.push('typescript');
  if (/ai|llm|agent|model/i.test(content)) candidates.push('aitools');
  if (/windows/i.test(content)) candidates.push('windows');
  candidates.push('devtools', 'techdemo', 'productivity', 'indiedev', 'buildinpublic');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of candidates) {
    const k = tag.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(tag);
    if (out.length >= 5) break;
  }
  return out;
}

function buildLocalTikTokDraft(
  material: ReleaseMaterial,
  parsed: ParsedMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const cleanTitle = parsed.title.replace(/[《》]/g, '').trim();
  const primaryVersion = parsed.versions[0] ?? '';
  const title = composeStructuredTitle({
    baseTitle: cleanTitle || 'Short Video Walkthrough',
    primaryVersion,
    versionStyle: 'ascii-parens',
    suffixes: ['Quick Walkthrough'],
    maxChars: 80,
    fallbackTitle: 'Short Video Walkthrough',
    protectedVersions: parsed.versions
  });

  const lines: string[] = [];
  lines.push(
    primaryVersion
      ? `Quick walkthrough of ${cleanTitle} (${parsed.versions.join(', ')}): what changed and how it works in practice.`
      : `Quick walkthrough of ${cleanTitle}: key highlights and workflow demo.`
  );
  if (parsed.highlights.length > 0) {
    lines.push(parsed.highlights.slice(0, 3).map((h) => `• ${h}`).join('\n'));
  }
  if (parsed.commands.length > 0) {
    lines.push(`Commands: ${parsed.commands.slice(0, 2).join(' | ')}`);
  }
  if (parsed.constraints.length > 0) {
    lines.push(`Note: ${parsed.constraints[0]}`);
  }

  return {
    platform: 'tiktok',
    title,
    body: lines.join('\n\n'),
    topics: buildTikTokTags(material.content),
    imageIds: [],
    videoAssetId: prevDraft?.videoAssetId ?? null,
    coverAssetId: prevDraft?.coverAssetId ?? null,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };
}

export function generateLocalDraftForPlatform(
  platform: PlatformId,
  material: ReleaseMaterial,
  instruction?: string,
  prevDraft?: PlatformDraft
): PlatformDraft {
  const parsed = parseMaterial(material);
  switch (platform) {
    case 'xhs':
      return buildLocalXhsDraft(material, parsed, instruction);
    case 'csdn':
      return buildLocalCsdnDraft(material, parsed, instruction);
    case 'douyin':
      return buildLocalDouyinDraft(material, parsed, instruction, prevDraft);
    case 'youtube':
      return buildLocalYouTubeDraft(material, parsed, instruction, prevDraft);
    case 'kuaishou':
      return buildLocalKuaishouDraft(material, parsed, instruction, prevDraft);
    case 'bilibili':
      return buildLocalBilibiliDraft(material, parsed, instruction, prevDraft);
    case 'wechat-channels':
      return buildLocalWechatChannelsDraft(material, parsed, instruction, prevDraft);
    case 'wechat-mp':
      return buildLocalWechatMpDraft(material, parsed, instruction);
    case 'devto':
      return buildLocalDevtoDraft(material, parsed, instruction, prevDraft);
    case 'juejin':
      return buildLocalJuejinDraft(material, parsed, instruction, prevDraft);
    case 'zhihu':
      return buildLocalZhihuDraft(material, parsed, instruction, prevDraft);
    case 'tiktok':
      return buildLocalTikTokDraft(material, parsed, instruction, prevDraft);
  }
}

interface ParagraphSpan {
  text: string;
  start: number;
  end: number;
}

function locateParagraphs(body: string): ParagraphSpan[] {
  const findSpans = (sepRe: RegExp): ParagraphSpan[] => {
    const spans: ParagraphSpan[] = [];
    let cursor = 0;
    const re = new RegExp(sepRe.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = re.exec(body)) !== null) {
      const seg = body.slice(cursor, match.index);
      const trimmed = seg.trim();
      if (trimmed) {
        const leadingWs = seg.length - seg.trimStart().length;
        const trailingWs = seg.length - seg.trimEnd().length;
        spans.push({
          text: trimmed,
          start: cursor + leadingWs,
          end: match.index - trailingWs
        });
      }
      cursor = match.index + match[0].length;
    }
    const tail = body.slice(cursor);
    const tailTrimmed = tail.trim();
    if (tailTrimmed) {
      const leadingWs = tail.length - tail.trimStart().length;
      const trailingWs = tail.length - tail.trimEnd().length;
      spans.push({
        text: tailTrimmed,
        start: cursor + leadingWs,
        end: body.length - trailingWs
      });
    }
    return spans;
  };

  const blockSpans = findSpans(/\r?\n[ \t]*\r?\n+/);
  if (blockSpans.length > 1) {
    return blockSpans;
  }

  const lineSpans = findSpans(/\r?\n/);
  if (lineSpans.length > 0) {
    return lineSpans;
  }

  const trimmed = body.trim();
  if (!trimmed) return [];
  const leadingWs = body.length - body.trimStart().length;
  const trailingWs = body.length - body.trimEnd().length;
  return [{ text: trimmed, start: leadingWs, end: body.length - trailingWs }];
}

function rewriteParagraphLocally(
  originalParagraph: string,
  platform: PlatformId,
  instruction: string,
  parsed: ParsedMaterial
): { text: string; changed: boolean } {
  const instr = instruction.trim();
  const baseNormalized = originalParagraph.replace(/\r\n/g, '\n').trim();
  let updated = originalParagraph.trim();

  if (/精简|简短|缩短/.test(instr)) {
    const sentenceMatches = (updated.match(/[^。！？\r\n]+[。！？]?/g) ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    // 只有包含多句时才能通过删减句子实现实质精简；单句段落不做无意义的标点改写或伪优化
    if (sentenceMatches.length > 1) {
      const kept = sentenceMatches.slice(0, Math.max(1, Math.ceil(sentenceMatches.length / 2)));
      const joined = kept
        .map((s, idx) => (idx < kept.length - 1 && !/[。！？]$/.test(s) ? `${s}。` : s))
        .join('');
      updated = joined;
    }
  }

  if (/口语|自然|小红书/.test(instr) || platform === 'xhs') {
    updated = updated.replace(/^[-*]\s+/, '');
  }

  if (/命令|代码|指令/.test(instr) && parsed.commands.length > 0) {
    const missingCmds = parsed.commands.filter((c) => !updated.includes(c));
    if (missingCmds.length > 0) {
      updated = `${updated}\n参考命令：${missingCmds.map((c) => `\`${c}\``).join('、')}`;
    }
  }

  if (/限制|注意|前提|版本/.test(instr)) {
    const missingVersions = parsed.versions.filter((v) => !updated.includes(v));
    if (missingVersions.length > 0) {
      updated = `${updated}（环境版本：${missingVersions.join('、')}）`;
    }
  }

  const nextNormalized = updated.replace(/\r\n/g, '\n').trim();
  const changed = nextNormalized !== baseNormalized;
  return { text: changed ? updated : originalParagraph, changed };
}

function parseJsonFromModelText(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch?.[1]?.trim() ?? trimmed;

  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const sliced = candidate.slice(firstBrace, lastBrace + 1);
      const parsed: unknown = JSON.parse(sliced);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    }
  }

  throw new Error('模型返回内容不是合法的 JSON 对象');
}

async function callOpenAiCompatible(
  settings: AgentSettings,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const baseUrl = (settings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = settings.model.trim() || 'gpt-4o-mini';

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey.trim()}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    }),
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS)
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`OpenAI-compatible 接口返回 HTTP ${response.status}${errBody ? `: ${errBody.slice(0, 200)}` : ''}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('OpenAI-compatible 接口未返回有效文本内容');
  }
  return content;
}

async function callGemini(
  settings: AgentSettings,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const model = settings.model.trim() || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': settings.apiKey.trim()
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }]
        }
      ],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json'
      }
    }),
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS)
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`Gemini 接口返回 HTTP ${response.status}${errBody ? `: ${errBody.slice(0, 200)}` : ''}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!text) {
    throw new Error('Gemini 接口未返回有效文本内容');
  }
  return text;
}

async function invokeLlm(
  settings: AgentSettings,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  if (settings.provider === 'gemini') {
    return callGemini(settings, systemPrompt, userPrompt);
  }
  return callOpenAiCompatible(settings, systemPrompt, userPrompt);
}

function shouldUseLlm(settings: AgentSettings): boolean {
  return settings.mode !== 'structured-local' && settings.apiKey.trim().length > 0;
}

function applyLlmDraftPayload(
  platform: PlatformId,
  payload: LlmDraftPayload,
  material: ReleaseMaterial,
  fallbackDraft: PlatformDraft,
  modelLabel: string
): PlatformDraft {
  const rawTitle = typeof payload.title === 'string' && payload.title.trim()
    ? payload.title.trim()
    : fallbackDraft.title;
  const body = typeof payload.body === 'string' && payload.body.trim()
    ? payload.body.trim()
    : fallbackDraft.body;

  const protectedVersions = extractMaterialFacts(material.content).versions;
  const title = platform === 'xhs'
    ? normalizeXhsTitle(rawTitle, fallbackDraft.title, protectedVersions)
    : rawTitle.replace(/[\r\n]+/g, ' ').trim();

  const topics = normalizeTopics(
    payload.topics,
    fallbackDraft.topics,
    platform === 'xhs' ? 6 : 8
  );

  return {
    platform,
    title,
    body,
    topics,
    imageIds:
      fallbackDraft.imageIds.length > 0
        ? fallbackDraft.imageIds
        : material.images.map((img) => img.id),
    updatedAt: nowIso(),
    generatedBy: 'llm',
    modelLabel
  };
}

function generateLocalResult(
  req: GenerateDualRequest,
  notice?: string
): AgentGenerationResult {
  const parsed = parseMaterial(req.material);
  const nextXhs =
    req.target === 'both' || req.target === 'xhs'
      ? buildLocalXhsDraft(req.material, parsed, req.instruction)
      : undefined;
  const nextCsdn =
    req.target === 'both' || req.target === 'csdn'
      ? buildLocalCsdnDraft(req.material, parsed, req.instruction)
      : undefined;

  const factCheck = runFactCheck(
    req.material.content,
    nextXhs ?? req.currentDrafts.xhs,
    nextCsdn ?? req.currentDrafts.csdn
  );

  return {
    ok: true,
    modeUsed: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL,
    ...(notice ? { notice } : {}),
    ...(nextXhs ? { xhs: nextXhs } : {}),
    ...(nextCsdn ? { csdn: nextCsdn } : {}),
    factCheck
  };
}

export async function generatePlatformDrafts(
  req: GenerateDualRequest,
  settings: AgentSettings
): Promise<AgentGenerationResult> {
  if (!shouldUseLlm(settings)) {
    return generateLocalResult(req);
  }

  const parsed = parseMaterial(req.material);
  const modelLabel = settings.model.trim() || settings.provider;
  const systemPrompt = [
    '你是「稿窗」桌面创作助手，只负责根据用户提供的素材生成或改写平台草稿，不接触任何账号或发布操作。',
    '请严格输出合法 JSON，不要输出多余解释。',
    '要求：保留素材中的关键版本号、命令行指令与限制条件；小红书标题必须为单行且不超过 20 个字符，话题 4-6 个；CSDN 使用规范 Markdown 结构。'
  ].join('\n');

  const targetDesc =
    req.target === 'both'
      ? '同时输出 "xhs" 和 "csdn" 两个字段'
      : req.target === 'xhs'
        ? '仅输出 "xhs" 字段'
        : '仅输出 "csdn" 字段';

  const userPrompt = JSON.stringify(
    {
      task: targetDesc,
      instruction: req.instruction ?? '',
      materialTitle: req.material.title,
      materialContent: req.material.content,
      imageNames: req.material.images.map((img) => img.name),
      outputSchema: {
        ...(req.target === 'both' || req.target === 'xhs'
          ? { xhs: { title: 'string (<=20 chars, single line)', body: 'string', topics: ['string'] } }
          : {}),
        ...(req.target === 'both' || req.target === 'csdn'
          ? { csdn: { title: 'string', body: 'string (markdown)', topics: ['string'] } }
          : {})
      }
    },
    null,
    2
  );

  try {
    const rawResponse = await invokeLlm(settings, systemPrompt, userPrompt);
    const json = parseJsonFromModelText(rawResponse);

    let nextXhs: PlatformDraft | undefined;
    let nextCsdn: PlatformDraft | undefined;

    if (req.target === 'both' || req.target === 'xhs') {
      const xhsPayload = json.xhs;
      if (!xhsPayload || typeof xhsPayload !== 'object' || Array.isArray(xhsPayload)) {
        throw new Error('模型返回的 JSON 缺少 xhs 字段');
      }
      const fallbackXhs = buildLocalXhsDraft(req.material, parsed, req.instruction);
      nextXhs = applyLlmDraftPayload(
        'xhs',
        xhsPayload as LlmDraftPayload,
        req.material,
        fallbackXhs,
        modelLabel
      );
    }

    if (req.target === 'both' || req.target === 'csdn') {
      const csdnPayload = json.csdn;
      if (!csdnPayload || typeof csdnPayload !== 'object' || Array.isArray(csdnPayload)) {
        throw new Error('模型返回的 JSON 缺少 csdn 字段');
      }
      const fallbackCsdn = buildLocalCsdnDraft(req.material, parsed, req.instruction);
      nextCsdn = applyLlmDraftPayload(
        'csdn',
        csdnPayload as LlmDraftPayload,
        req.material,
        fallbackCsdn,
        modelLabel
      );
    }

    const factCheck = runFactCheck(
      req.material.content,
      nextXhs ?? req.currentDrafts.xhs,
      nextCsdn ?? req.currentDrafts.csdn
    );

    return {
      ok: true,
      modeUsed: 'llm',
      modelLabel,
      ...(nextXhs ? { xhs: nextXhs } : {}),
      ...(nextCsdn ? { csdn: nextCsdn } : {}),
      factCheck
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (settings.mode === 'auto') {
      return generateLocalResult(
        req,
        `外部大模型调用失败（${reason}），已自动降级为本地结构化生成器。`
      );
    }

    return {
      ok: false,
      modeUsed: 'llm',
      modelLabel,
      factCheck: runFactCheck(
        req.material.content,
        req.currentDrafts.xhs,
        req.currentDrafts.csdn
      ),
      error: `外部大模型生成失败：${reason}`
    };
  }
}

function buildFactCheckForSinglePlatform(
  materialContent: string,
  platform: PlatformId,
  draft: PlatformDraft
) {
  return runPlatformFactCheck(materialContent, platform, draft);
}

function rewriteLocalResult(
  req: RewriteParagraphRequest,
  notice?: string
): AgentGenerationResult {
  const parsed = parseMaterial(req.material);

  if (req.paragraphIndex === null) {
    const regenerated = generateLocalDraftForPlatform(req.platform, req.material, req.instruction, req.draft);

    const updatedDraft: PlatformDraft = {
      ...regenerated,
      imageIds:
        req.platform === 'xhs' || req.platform === 'csdn'
          ? req.material.images.length > 0
            ? req.material.images.map((img) => img.id)
            : req.draft.imageIds
          : req.draft.imageIds,
      ...(req.draft.videoAssetId !== undefined ? { videoAssetId: req.draft.videoAssetId } : {}),
      ...(req.draft.coverAssetId !== undefined ? { coverAssetId: req.draft.coverAssetId } : {})
    };

    return {
      ok: true,
      modeUsed: 'structured-local',
      modelLabel: LOCAL_MODEL_LABEL,
      ...(notice ? { notice } : {}),
      draft: updatedDraft,
      ...(req.platform === 'xhs' ? { xhs: updatedDraft } : req.platform === 'csdn' ? { csdn: updatedDraft } : {}),
      factCheck: buildFactCheckForSinglePlatform(req.material.content, req.platform, updatedDraft)
    };
  }

  const spans = locateParagraphs(req.draft.body);
  if (req.paragraphIndex < 0 || req.paragraphIndex >= spans.length) {
    return {
      ok: false,
      modeUsed: 'structured-local',
      modelLabel: LOCAL_MODEL_LABEL,
      factCheck: buildFactCheckForSinglePlatform(req.material.content, req.platform, req.draft),
      error: `段落索引 ${req.paragraphIndex} 超出范围（当前共 ${spans.length} 个非空段落）`
    };
  }

  const target = spans[req.paragraphIndex]!;
  const rewritten = rewriteParagraphLocally(target.text, req.platform, req.instruction, parsed);

  if (!rewritten.changed) {
    const noOpNotice = notice
      ? `${notice} 本地规则未改动，可换个要求或手动编辑。`
      : '本地规则未改动，可换个要求或手动编辑。';
    return {
      ok: true,
      noChange: true,
      modeUsed: 'structured-local',
      modelLabel: LOCAL_MODEL_LABEL,
      notice: noOpNotice,
      draft: req.draft,
      ...(req.platform === 'xhs' ? { xhs: req.draft } : req.platform === 'csdn' ? { csdn: req.draft } : {}),
      factCheck: buildFactCheckForSinglePlatform(req.material.content, req.platform, req.draft)
    };
  }

  const nextBody =
    req.draft.body.slice(0, target.start) + rewritten.text + req.draft.body.slice(target.end);

  const updatedDraft: PlatformDraft = {
    ...req.draft,
    title:
      req.platform === 'xhs'
        ? normalizeXhsTitle(req.draft.title, '版本更新速览', parsed.versions)
        : req.draft.title,
    body: nextBody,
    updatedAt: nowIso(),
    generatedBy: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL
  };

  return {
    ok: true,
    modeUsed: 'structured-local',
    modelLabel: LOCAL_MODEL_LABEL,
    ...(notice ? { notice } : {}),
    draft: updatedDraft,
    ...(req.platform === 'xhs' ? { xhs: updatedDraft } : req.platform === 'csdn' ? { csdn: updatedDraft } : {}),
    factCheck: buildFactCheckForSinglePlatform(req.material.content, req.platform, updatedDraft)
  };
}

export async function rewritePlatformDraft(
  req: RewriteParagraphRequest,
  settings: AgentSettings
): Promise<AgentGenerationResult> {
  if (!shouldUseLlm(settings)) {
    return rewriteLocalResult(req);
  }

  const modelLabel = settings.model.trim() || settings.provider;
  const spans = locateParagraphs(req.draft.body);

  if (
    req.paragraphIndex !== null &&
    (req.paragraphIndex < 0 || req.paragraphIndex >= spans.length)
  ) {
    return {
      ok: false,
      modeUsed: 'llm',
      modelLabel,
      factCheck: buildFactCheckForSinglePlatform(req.material.content, req.platform, req.draft),
      error: `段落索引 ${req.paragraphIndex} 超出范围（当前共 ${spans.length} 个非空段落）`
    };
  }

  const systemPrompt = [
    '你是「稿窗」桌面创作改写助手，只负责根据指令改写用户选中的草稿或段落。',
    '请严格输出合法 JSON，不要输出多余解释。',
    '要求：忠实保留素材中的版本号、命令行与限制条件，不得编造不存在的功能。'
  ].join('\n');

  const isParagraphMode = req.paragraphIndex !== null;
  const targetSpan = isParagraphMode ? spans[req.paragraphIndex as number] : undefined;
  const targetParagraph = targetSpan?.text;

  const userPrompt = JSON.stringify(
    {
      platform: req.platform,
      mode: isParagraphMode ? 'single-paragraph' : 'full-draft',
      instruction: req.instruction,
      materialContent: req.material.content,
      currentTitle: req.draft.title,
      ...(isParagraphMode
        ? { targetParagraph }
        : { currentBody: req.draft.body, currentTopics: req.draft.topics }),
      outputSchema: isParagraphMode
        ? { paragraph: 'string (rewritten paragraph only)' }
        : { title: 'string', body: 'string', topics: ['string'] }
    },
    null,
    2
  );

  try {
    const rawResponse = await invokeLlm(settings, systemPrompt, userPrompt);
    const json = parseJsonFromModelText(rawResponse);

    let updatedDraft: PlatformDraft;

    if (isParagraphMode && targetSpan) {
      const rewritten = json.paragraph;
      if (typeof rewritten !== 'string' || !rewritten.trim()) {
        throw new Error('模型返回的 JSON 缺少有效的 paragraph 字段');
      }
      const nextBody =
        req.draft.body.slice(0, targetSpan.start) + rewritten.trim() + req.draft.body.slice(targetSpan.end);
      const protectedVersions = extractMaterialFacts(req.material.content).versions;
      updatedDraft = {
        ...req.draft,
        title:
          req.platform === 'xhs'
            ? normalizeXhsTitle(req.draft.title, '版本更新速览', protectedVersions)
            : req.draft.title,
        body: nextBody,
        updatedAt: nowIso(),
        generatedBy: 'llm',
        modelLabel
      };
    } else {
      updatedDraft = applyLlmDraftPayload(
        req.platform,
        json as LlmDraftPayload,
        req.material,
        req.draft,
        modelLabel
      );
    }

    return {
      ok: true,
      modeUsed: 'llm',
      modelLabel,
      draft: updatedDraft,
      ...(req.platform === 'xhs' ? { xhs: updatedDraft } : req.platform === 'csdn' ? { csdn: updatedDraft } : {}),
      factCheck: buildFactCheckForSinglePlatform(req.material.content, req.platform, updatedDraft)
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (settings.mode === 'auto') {
      return rewriteLocalResult(
        req,
        `外部大模型改写失败（${reason}），已自动降级为本地结构化生成器。`
      );
    }

    return {
      ok: false,
      modeUsed: 'llm',
      modelLabel,
      factCheck: buildFactCheckForSinglePlatform(req.material.content, req.platform, req.draft),
      error: `外部大模型改写失败：${reason}`
    };
  }
}
