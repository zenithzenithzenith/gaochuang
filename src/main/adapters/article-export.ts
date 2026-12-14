import fs from 'node:fs';
import path from 'node:path';
import type { PublishBundleMissingAsset, VideoDraftMedia } from '../../shared/video-adapters';
import {
  createPublishBundleDirectory,
  createBundleNameAllocator,
  copyPublishBundleAsset,
  describeMissingPublishAssets
} from './publish-bundle-files';
import type {
  ArticleExportBundleResult,
  ImageAsset,
  PlatformDraft,
  WebArticlePlatformId
} from '../../shared/types';
import { PLATFORM_DISPLAY_NAMES } from '../../shared/creator-contract';

export interface ParsedRichMarkdown {
  html: string;
  plainText: string;
  paragraphs: string[];
  links: Array<{ text: string; href: string }>;
  codeBlocks: string[];
  complexWarnings: string[];
  hasImages: boolean;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeHref(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function renderInlineMarkdown(
  raw: string,
  linksOut: Array<{ text: string; href: string }>
): string {
  let text = escapeHtml(raw);
  // Inline code spans first so link regex doesn't fire inside `...`
  const codeSpans: string[] = [];
  text = text.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Markdown images -> preserve readable alt note (local/external images handled separately)
  text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt: string, url: string) => {
    const label = alt.trim() || '图片';
    return `[图片：${label}](${url.trim()})`;
  });

  // Markdown links [text](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    const safe = sanitizeHref(url.replace(/&amp;/g, '&'));
    if (!safe) return label;
    linksOut.push({ text: label.replace(/&amp;/g, '&').trim(), href: safe });
    return `<a href="${escapeHtml(safe)}">${label}</a>`;
  });

  // Bold and italic
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  // Restore inline code
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeSpans[Number(idx)] ?? '');
  return text;
}

function stripInlineMarkdownToPlain(raw: string): string {
  return String(raw || '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministic Markdown -> rich HTML converter for Zhihu Draft.js paste & fallback HTML export.
 * Tracks paragraphs, links, fenced code blocks, and complex layout constructs (tables / math / images).
 */
export function renderMarkdownToRichHtml(markdown: string): ParsedRichMarkdown {
  const normalized = String(markdown || '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const htmlBlocks: string[] = [];
  const paragraphs: string[] = [];
  const links: Array<{ text: string; href: string }> = [];
  const codeBlocks: string[] = [];
  const complexWarnings: string[] = [];
  let hasImages = /!\[[^\]]*\]\([^)]+\)/.test(normalized);
  let hasTable = false;
  let hasMath = /\$\$[\s\S]+?\$\$/.test(normalized);

  let i = 0;
  let listMode: 'ul' | 'ol' | null = null;
  let listItems: string[] = [];

  const flushList = () => {
    if (!listMode || listItems.length === 0) {
      listMode = null;
      listItems = [];
      return;
    }
    htmlBlocks.push(`<${listMode}>${listItems.map((li) => `<li>${li}</li>`).join('')}</${listMode}>`);
    listMode = null;
    listItems = [];
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Fenced code block ```lang
    const fenceMatch = trimmed.match(/^(```+|~~~+)\s*([a-zA-Z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      flushList();
      const fenceMarker = fenceMatch[1][0];
      const lang = fenceMatch[2] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i];
        if (cur.trim().startsWith(fenceMarker.repeat(3))) {
          i += 1;
          break;
        }
        codeLines.push(cur);
        i += 1;
      }
      const rawCode = codeLines.join('\n');
      codeBlocks.push(rawCode);
      const classAttr = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      htmlBlocks.push(`<pre><code${classAttr}>${escapeHtml(rawCode)}</code></pre>`);
      continue;
    }

    if (!trimmed) {
      flushList();
      i += 1;
      continue;
    }

    // Markdown table detection
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      hasTable = true;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const level = Math.min(3, headingMatch[1].length);
      const inner = renderInlineMarkdown(headingMatch[2].trim(), links);
      const plain = stripInlineMarkdownToPlain(headingMatch[2].trim());
      if (plain) paragraphs.push(plain);
      htmlBlocks.push(`<h${level}>${inner}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      flushList();
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const joined = quoteLines.join(' ').trim();
      if (joined) {
        const plain = stripInlineMarkdownToPlain(joined);
        if (plain) paragraphs.push(plain);
        htmlBlocks.push(`<blockquote><p>${renderInlineMarkdown(joined, links)}</p></blockquote>`);
      }
      continue;
    }

    // Unordered list
    const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (listMode !== 'ul') {
        flushList();
        listMode = 'ul';
      }
      const itemText = ulMatch[1].trim();
      const plain = stripInlineMarkdownToPlain(itemText);
      if (plain) paragraphs.push(plain);
      listItems.push(renderInlineMarkdown(itemText, links));
      i += 1;
      continue;
    }

    // Ordered list
    const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (listMode !== 'ol') {
        flushList();
        listMode = 'ol';
      }
      const itemText = olMatch[1].trim();
      const plain = stripInlineMarkdownToPlain(itemText);
      if (plain) paragraphs.push(plain);
      listItems.push(renderInlineMarkdown(itemText, links));
      i += 1;
      continue;
    }

    // Normal paragraph (merge contiguous non-blank plain lines)
    flushList();
    const paraLines: string[] = [trimmed];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(```+|~~~+|#{1,3}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    const paraText = paraLines.join(' ').trim();
    if (paraText) {
      const plain = stripInlineMarkdownToPlain(paraText);
      if (plain) paragraphs.push(plain);
      htmlBlocks.push(`<p>${renderInlineMarkdown(paraText, links)}</p>`);
    }
  }

  flushList();

  if (hasTable) {
    complexWarnings.push('正文包含 Markdown 表格：知乎富文本编辑器对表格粘贴支持有限，请在编辑页人工微调或改用图片。');
  }
  if (hasMath) {
    complexWarnings.push('正文包含块级公式（$$）：知乎需通过编辑器「公式」插件插入，请在网页中人工补充。');
  }
  if (hasImages) {
    complexWarnings.push('正文包含图片语法：若编辑器未自动转存图片，请使用「导出发布包」中的本地图片在知乎/掘金手动插图。');
  }

  return {
    html: htmlBlocks.join('\n'),
    plainText: normalized.trim(),
    paragraphs,
    links,
    codeBlocks,
    complexWarnings,
    hasImages
  };
}

export async function exportArticlePublishBundle(
  platform: WebArticlePlatformId,
  draft: PlatformDraft,
  images: ImageAsset[],
  exportsRootDir: string,
  media?: Partial<VideoDraftMedia>
): Promise<ArticleExportBundleResult> {
  try {
    const bundleDir = await createPublishBundleDirectory(exportsRootDir, platform, draft.title);

    const markdownText = [
      '# ' + (draft.title || '未命名文章'),
      '',
      draft.body || ''
    ].join('\n');
    const markdownFilePath = path.join(bundleDir, 'article.md');
    await fs.promises.writeFile(markdownFilePath, markdownText, 'utf8');

    let htmlFilePath: string | undefined;
    const parsed = renderMarkdownToRichHtml(draft.body || '');
    if (platform === 'zhihu') {
      htmlFilePath = path.join(bundleDir, 'article.html');
      const fullHtml = [
        '<!doctype html>',
        '<html lang="zh-CN"><head><meta charset="utf-8">',
        '<title>' + escapeHtml(draft.title || '知乎专栏文章') + '</title>',
        '</head><body>',
        '<h1>' + escapeHtml(draft.title || '') + '</h1>',
        parsed.html,
        '</body></html>'
      ].join('\n');
      await fs.promises.writeFile(htmlFilePath, fullHtml, 'utf8');
    }

    const missingAssets: PublishBundleMissingAsset[] = [];
    const imagesDir = path.join(bundleDir, 'images');
    const exportedImages: string[] = [];
    const allocateImageName = createBundleNameAllocator();
    const byId = new Map(images.map(img => [img.id, img]));
    for (const id of new Set(draft.imageIds ?? [])) {
      const img = byId.get(id);
      const copied = await copyPublishBundleAsset({
        kind: 'image', id, name: img?.name, source: img?.path
      }, imagesDir, allocateImageName);
      if ('reason' in copied) missingAssets.push(copied);
      else exportedImages.push('images/' + copied.name);
    }

    const allocateRootName = createBundleNameAllocator(['article.md', 'article.html', 'manifest.json', 'images']);
    const videoId = draft.videoAssetId || media?.videoAssetId;
    const coverId = draft.coverAssetId || media?.coverAssetId;
    let exportedVideo: { name: string; filePath: string } | undefined;
    let exportedCover: { name: string; filePath: string } | undefined;
    if (videoId || media?.videoPath) {
      const copied = await copyPublishBundleAsset({
        kind: 'video', id: videoId, name: media?.videoName, source: media?.videoPath
      }, bundleDir, allocateRootName);
      if ('reason' in copied) missingAssets.push(copied);
      else exportedVideo = copied;
    }
    if (coverId || media?.coverPath) {
      const cover = coverId ? byId.get(coverId) : undefined;
      const copied = await copyPublishBundleAsset({
        kind: 'cover', id: coverId, name: media?.coverName || cover?.name, source: media?.coverPath || cover?.path
      }, bundleDir, allocateRootName);
      if ('reason' in copied) missingAssets.push(copied);
      else exportedCover = copied;
    }

    const status = missingAssets.length ? 'partial' : 'complete';
    const missingSummary = missingAssets.length ? describeMissingPublishAssets(missingAssets) : '';
    const manifestFilePath = path.join(bundleDir, 'manifest.json');
    const manifest = {
      status,
      missingAssets,
      platform,
      platformDisplayName: PLATFORM_DISPLAY_NAMES[platform],
      exportedAt: new Date().toISOString(),
      title: draft.title || '',
      topics: draft.topics ?? [],
      markdownFile: 'article.md',
      ...(htmlFilePath ? { htmlFile: 'article.html' } : {}),
      localImages: exportedImages,
      videoFile: exportedVideo?.name ?? null,
      coverFile: exportedCover?.name ?? null,
      complexWarnings: parsed.complexWarnings,
      manualNotes:
        (platform === 'juejin'
          ? '封面、分类、标签与最终发布请在稀土掘金官方编辑页由作者手动完成。'
          : '若复杂排版（表格/公式）或本地图片未能自动填入，可在知乎编辑页使用 article.html 或手动插图，发布由作者确认。')
        + (exportedVideo ? ' 并附带绑定的视频文件，可在编辑页手动插入。' : '')
    };
    await fs.promises.writeFile(manifestFilePath, JSON.stringify(manifest, null, 2), 'utf8');

    const included = ['article.md', htmlFilePath ? 'article.html' : '',
      exportedImages.length ? exportedImages.length + ' 张本地图片' : '', exportedVideo ? '视频' : '',
      exportedCover ? '封面' : '', 'manifest.json'].filter(Boolean).join('、');
    return {
      ok: status === 'complete',
      status,
      missingAssets,
      platform,
      bundleDir,
      markdownFilePath,
      ...(htmlFilePath ? { htmlFilePath } : {}),
      ...(exportedVideo ? { videoFilePath: exportedVideo.filePath } : {}),
      ...(exportedCover ? { coverFilePath: exportedCover.filePath } : {}),
      manifestFilePath,
      exportedImages,
      ...(missingSummary ? { error: missingSummary } : {}),
      message: missingSummary
        ? PLATFORM_DISPLAY_NAMES[platform] + '发布包不完整：' + missingSummary + '。已有文件保留在 ' + bundleDir + '（' + included + '）。'
        : '已导出' + PLATFORM_DISPLAY_NAMES[platform] + '发布包至 ' + bundleDir + '（含 ' + included + '）。'
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 'failed',
      platform,
      message: '导出' + PLATFORM_DISPLAY_NAMES[platform] + '发布包失败：' + reason,
      error: reason
    };
  }
}
