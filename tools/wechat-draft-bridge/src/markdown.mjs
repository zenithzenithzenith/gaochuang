/**
 * Markdown → 公众号可用 HTML（白名单渲染，绝不透传原始 HTML）。
 *
 * 安全策略：
 * - 先整体转义 HTML 特殊字符，原始标签一律当作文本；
 * - 仅支持有限语法：标题、段落、粗体、斜体、行内代码、代码块、有序/无序列表、引用、分隔线、链接、图片；
 * - 链接只允许 http/https，且强制 rel="noreferrer noopener"；
 * - 图片语法 `![alt](image:<id>)` 只引用 images 列表中的 id，渲染为占位符，上传后再替换为微信返回的图片 URL；
 * - 不接受任何内联样式、事件属性、script、iframe、style 标签。
 */

const PLACEHOLDER_PREFIX = '%%WXIMG:';
const PLACEHOLDER_SUFFIX = '%%';
const PLACEHOLDER_RE = /%%WXIMG:([^%]+)%%/g;

export class MarkdownImageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MarkdownImageError';
  }
}

function escapeHtml(input) {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(input) {
  return escapeHtml(input);
}

/** 行内语法：代码 → 图片 → 链接 → 粗体 → 斜体。 */
function renderInline(text, imageRefs) {
  let work = escapeHtml(text);

  // 行内代码先抽出，避免其中的标记被继续解析
  const codes = [];
  work = work.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000CODE${codes.length - 1}\u0000`;
  });

  // 先剔除危险协议的链接，避免被后续通用正则拆碎
  work = work.replace(/\[([^\]]+)\]\((?:javascript|data|vbscript):[^)]*\)/gi, '$1');

  // 图片：![alt](image:id) —— 仅允许 image: 协议
  work = work.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt, rawTarget) => {
    if (!rawTarget.startsWith('image:')) return match;
    const id = rawTarget.slice('image:'.length).trim();
    if (!id) return match;
    imageRefs.push(id);
    const index = imageRefs.length - 1;
    // alt 在进入本函数前已被整体转义，直接复用，避免二次转义
    return `<figure class="wx-image"><img src="${PLACEHOLDER_PREFIX}${index}${PLACEHOLDER_SUFFIX}" alt="${alt}" /><figcaption>${alt}</figcaption></figure>`;
  });

  // 链接：仅 http/https
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, rawHref) => {
    let url;
    try {
      url = new URL(rawHref);
    } catch {
      return match;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return escapeHtml(label);
    return `<a href="${escapeAttr(url.toString())}" rel="noreferrer noopener">${label}</a>`;
  });

  work = work.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  work = work.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  work = work.replace(/~~([^~]+)~~/g, '<del>$1</del>');

  work = work.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => `<code>${codes[Number(idx)]}</code>`);
  return work;
}

/**
 * @param {string} markdown
 * @returns {{ html: string, imageIds: string[] }}
 */
export function renderMarkdown(markdown) {
  if (typeof markdown !== 'string') throw new MarkdownImageError('markdown 必须是字符串');
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const out = [];
  const imageIds = [];
  let i = 0;

  const flushParagraph = (buffer) => {
    if (buffer.length === 0) return;
    out.push(`<p>${renderInline(buffer.join('\n'), imageIds).replace(/\n/g, '<br />')}</p>`);
    buffer.length = 0;
  };

  const paragraph = [];

  while (i < lines.length) {
    const line = lines[i];

    // 代码块 ```lang
    const fence = line.match(/^\s*```(.*)$/);
    if (fence) {
      flushParagraph(paragraph);
      const lang = fence[1].trim().slice(0, 20);
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // 跳过结束围栏
      const langAttr = lang ? ` class="language-${escapeAttr(lang.replace(/[^a-zA-Z0-9_-]/g, ''))}"` : '';
      out.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    if (/^\s*$/.test(line)) {
      flushParagraph(paragraph);
      i += 1;
      continue;
    }

    // 分隔线
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flushParagraph(paragraph);
      out.push('<hr />');
      i += 1;
      continue;
    }

    // 标题（最多 h3，公众号正文一般不用 h1）
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph(paragraph);
      const level = Math.min(heading[1].length + 1, 4);
      out.push(`<h${level}>${renderInline(heading[2].trim(), imageIds)}</h${level}>`);
      i += 1;
      continue;
    }

    // 引用
    if (/^\s*>\s?/.test(line)) {
      flushParagraph(paragraph);
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${renderInline(quoteLines.join('\n'), imageIds).replace(/\n/g, '<br />')}</blockquote>`);
      continue;
    }

    // 无序列表
    if (/^\s*[-*+]\s+/.test(line)) {
      flushParagraph(paragraph);
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      out.push(`<ul>${items.map((it) => `<li>${renderInline(it, imageIds)}</li>`).join('')}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph(paragraph);
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      out.push(`<ol>${items.map((it) => `<li>${renderInline(it, imageIds)}</li>`).join('')}</ol>`);
      continue;
    }

    paragraph.push(line);
    i += 1;
  }

  flushParagraph(paragraph);
  return { html: out.join('\n'), imageIds };
}

/**
 * 把占位符替换为微信返回的图片 URL（按出现顺序对应 images 数组）。
 * @param {string} html
 * @param {string[]} urls 与渲染顺序一致的微信图片 URL
 */
export function resolveImagePlaceholders(html, urls) {
  return html.replace(PLACEHOLDER_RE, (match, indexText) => {
    const index = Number(indexText);
    if (!Number.isInteger(index) || index < 0 || index >= urls.length) {
      throw new MarkdownImageError('图片占位符缺少对应上传结果');
    }
    return escapeAttr(urls[index]);
  });
}

/** 按公众号规则计算字符数（Unicode 码点）。 */
export function countChars(text) {
  return Array.from(text).length;
}

export const LIMITS = Object.freeze({
  TITLE_MAX_CHARS: 32,
  CONTENT_MAX_CHARS: 20_000,
  CONTENT_MAX_BYTES: 1024 * 1024,
  BODY_IMAGE_MAX_BYTES: 1024 * 1024,
  COVER_MAX_BYTES: 10 * 1024 * 1024,
  BODY_IMAGE_MIME: Object.freeze(['image/jpeg', 'image/png']),
  COVER_MIME: Object.freeze(['image/jpeg', 'image/png', 'image/gif', 'image/bmp'])
});