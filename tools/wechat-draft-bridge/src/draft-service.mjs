/**
 * 草稿保存 / 回读编排。
 *
 * POST /drafts/save  { mediaId?, title, markdown, coverImageId, images }
 * POST /drafts/get   { mediaId }
 *
 * images: [{ id, mime, dataBase64 }]，按顺序携带本地图片。
 */

import { createHash } from 'node:crypto';
import { BridgeError } from './errors.mjs';
import {
  LIMITS,
  MarkdownImageError,
  countChars,
  renderMarkdown,
  resolveImagePlaceholders
} from './markdown.mjs';

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * @param {unknown} value
 * @param {string} field
 */
function requireString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BridgeError('INVALID_REQUEST', { message: `缺少必填字段 ${field}` });
  }
  return value;
}

/**
 * 严格校验 base64：长度、字符集、解码后大小。
 * @param {{ id: string, mime: string, dataBase64: string }} image
 * @param {{ maxBytes: number, allowedMime: readonly string[], label: string }} rule
 */
function decodeImage(image, rule) {
  if (typeof image.mime !== 'string' || !rule.allowedMime.includes(image.mime)) {
    throw new BridgeError('UNSUPPORTED_IMAGE_TYPE', {
      message: `${rule.label}支持 ${rule.allowedMime.join(' / ')}，收到 ${String(image.mime).slice(0, 40)}`
    });
  }
  const raw = typeof image.dataBase64 === 'string' ? image.dataBase64.replace(/\s+/g, '') : '';
  if (!raw || raw.length % 4 !== 0 || !BASE64_RE.test(raw)) {
    throw new BridgeError('IMAGE_INVALID', { message: `${rule.label}的 base64 数据无效` });
  }
  const approxBytes = Math.floor((raw.length * 3) / 4);
  if (approxBytes > rule.maxBytes) {
    throw new BridgeError('IMAGE_TOO_LARGE', {
      message: `${rule.label}超过公众号限制（${Math.round(rule.maxBytes / 1024)} KB）`
    });
  }
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.byteLength === 0 || buffer.byteLength > rule.maxBytes) {
    throw new BridgeError('IMAGE_TOO_LARGE', {
      message: `${rule.label}超过公众号限制（${Math.round(rule.maxBytes / 1024)} KB）`
    });
  }
  return buffer;
}

/**
 * @param {unknown} rawImages
 */
function normalizeImages(rawImages) {
  if (rawImages === undefined || rawImages === null) return new Map();
  if (!Array.isArray(rawImages)) {
    throw new BridgeError('INVALID_REQUEST', { message: 'images 必须是数组' });
  }
  if (rawImages.length > 100) {
    throw new BridgeError('INVALID_REQUEST', { message: 'images 数量过多（最多 100 张）' });
  }
  const map = new Map();
  rawImages.forEach((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new BridgeError('INVALID_REQUEST', { message: `images[${index}] 格式无效` });
    }
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) throw new BridgeError('INVALID_REQUEST', { message: `images[${index}] 缺少 id` });
    if (map.has(id)) throw new BridgeError('INVALID_REQUEST', { message: `图片 id 重复：${id.slice(0, 40)}` });
    map.set(id, item);
  });
  return map;
}

function safeFileName(id, mime) {
  const ext = mime === 'image/png' ? 'png' : mime === 'image/gif' ? 'gif' : mime === 'image/bmp' ? 'bmp' : 'jpg';
  const base = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'image';
  return `${base}.${ext}`;
}

/** Preserve markup, inline whitespace and preformatted text. */
function normalizeHtml(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
}

/**
 * @param {object} deps
 * @param {import('./wechat-api.mjs').WechatApi} deps.api
 * @param {(level: string, event: string, fields?: Record<string, unknown>) => void} [deps.log]
 */
export function createDraftService({ api, log = () => {} }) {
  /**
   * 上传正文图片（按 id 去重，一次保存内复用）。
   * @param {Map<string, any>} imageMap
   * @param {string[]} ids 按正文出现顺序
   */
  async function uploadBodyImages(imageMap, ids) {
    const cache = new Map();
    const urls = [];
    for (const id of ids) {
      const key = String(id);
      if (!cache.has(key)) {
        const item = imageMap.get(key);
        if (!item) {
          throw new BridgeError('IMAGE_MISSING', { message: `正文引用的图片 id 不在 images 中：${key.slice(0, 40)}` });
        }
        const buffer = decodeImage(item, {
          maxBytes: LIMITS.BODY_IMAGE_MAX_BYTES,
          allowedMime: LIMITS.BODY_IMAGE_MIME,
          label: '正文图片'
        });
        log('info', 'upload.body_image', { bytes: buffer.byteLength, mime: item.mime });
        const url = await api.uploadBodyImage({ buffer, mime: item.mime, fileName: safeFileName(key, item.mime) });
        cache.set(key, url);
      }
      urls.push(cache.get(key));
    }
    return urls;
  }

  async function readback(mediaId) {
    try {
      const draft = await api.getDraft(mediaId);
      log('info', 'draft.readback.ok', { mediaId });
      return { draft, pending: false };
    } catch (error) {
      log('warn', 'draft.readback.failed', { mediaId, code: error?.code ?? 'UNKNOWN' });
      return { draft: null, pending: true };
    }
  }

  /**
   * @param {object} input
   * @param {string} [input.mediaId]
   * @param {string} input.title
   * @param {string} input.markdown
   * @param {string} input.coverImageId
   * @param {Array<{ id: string, mime: string, dataBase64: string }>} input.images
   */
  async function saveDraft(input) {
    if (!input || typeof input !== 'object') {
      throw new BridgeError('INVALID_REQUEST', { message: '请求体必须是 JSON 对象' });
    }
    const title = requireString(input.title, 'title').trim();
    if (countChars(title) > LIMITS.TITLE_MAX_CHARS) {
      throw new BridgeError('TITLE_TOO_LONG', {
        message: `标题 ${countChars(title)} 个字，超过公众号限制（最多 ${LIMITS.TITLE_MAX_CHARS} 个字）`
      });
    }
    const markdown = typeof input.markdown === 'string' ? input.markdown : '';
    const coverImageId = requireString(input.coverImageId, 'coverImageId').trim();
    const mediaId = typeof input.mediaId === 'string' && input.mediaId.trim() ? input.mediaId.trim() : undefined;
    if (mediaId && mediaId.length > 128) {
      throw new BridgeError('INVALID_REQUEST', { message: 'mediaId 长度无效' });
    }

    const imageMap = normalizeImages(input.images);
    if (!imageMap.has(coverImageId)) {
      throw new BridgeError('COVER_MISSING', {
        message: `封面 id 不在 images 中：${coverImageId.slice(0, 40)}`
      });
    }

    let html;
    let imageIds;
    try {
      const rendered = renderMarkdown(markdown);
      html = rendered.html;
      imageIds = rendered.imageIds;
    } catch (error) {
      if (error instanceof MarkdownImageError) {
        throw new BridgeError('INVALID_REQUEST', { message: 'Markdown 内容无法安全渲染' });
      }
      throw error;
    }

    const coverItem = imageMap.get(coverImageId);
    const coverBuffer = decodeImage(coverItem, {
      maxBytes: LIMITS.COVER_MAX_BYTES,
      allowedMime: LIMITS.COVER_MIME,
      label: '封面图片'
    });

    let bodyUrls = [];
    if (imageIds.length > 0) {
      bodyUrls = await uploadBodyImages(imageMap, imageIds);
    }

    let content;
    try {
      content = resolveImagePlaceholders(html, bodyUrls);
    } catch (error) {
      if (error instanceof MarkdownImageError) {
        throw new BridgeError('IMAGE_MISSING', { message: '正文图片占位符与上传结果数量不一致' });
      }
      throw error;
    }

    const chars = countChars(content);
    if (chars >= LIMITS.CONTENT_MAX_CHARS) {
      throw new BridgeError('CONTENT_TOO_LONG', {
        message: `正文 ${chars} 字符，公众号要求少于 ${LIMITS.CONTENT_MAX_CHARS} 个字符`
      });
    }
    if (Buffer.byteLength(content, 'utf8') >= LIMITS.CONTENT_MAX_BYTES) {
      throw new BridgeError('CONTENT_TOO_LARGE', { message: '正文 HTML 超过公众号 1 MB 限制' });
    }

    log('info', 'cover.upload.start', { bytes: coverBuffer.byteLength, mime: coverItem.mime });
    const thumbMediaId = await api.uploadCoverImage({
      buffer: coverBuffer,
      mime: coverItem.mime,
      fileName: safeFileName(coverImageId, coverItem.mime)
    });
    log('info', 'cover.upload.ok', { thumbMediaId });

    const article = {
      article_type: 'news',
      title,
      content,
      thumb_media_id: thumbMediaId,
      need_open_comment: 0,
      only_fans_can_comment: 0
    };

    const expectation = {
      title,
      contentHash: createHash('sha256').update(normalizeHtml(content), 'utf8').digest('hex'),
      thumbMediaId
    };
    const saved = await api.saveDraft({ mediaId, article });
    log('info', mediaId ? 'draft.update.ok' : 'draft.add.ok', { mediaId: saved.mediaId });

    const { draft, pending } = await readback(saved.mediaId);
    if (pending) {
      return {
        ok: true,
        mediaId: saved.mediaId,
        title,
        contentHtml: content,
        thumbMediaId,
        expectation,
        pendingVerification: true,
        warning: '保存已成功，但回读校验失败。草稿可能已在公众号草稿箱，请人工核对后再继续。'
      };
    }

    const mismatches = [];
    if (draft.mediaId !== saved.mediaId) mismatches.push('草稿 ID');
    if (String(draft.title ?? '') !== title) mismatches.push('标题');
    if (normalizeHtml(draft.contentHtml) !== normalizeHtml(content)) mismatches.push('正文');
    if (String(draft.thumbMediaId ?? '') !== thumbMediaId) mismatches.push('封面素材 ID');

    if (mismatches.length > 0) {
      return {
        ok: true,
        mediaId: saved.mediaId,
        title,
        contentHtml: content,
        thumbMediaId,
        expectation,
        pendingVerification: true,
        warning: `草稿已保存，但回读的${mismatches.join('、')}与提交内容不一致，请到公众号草稿箱人工核对。`
      };
    }

    return {
      ok: true,
      mediaId: saved.mediaId,
      title: draft.title,
      contentHtml: draft.contentHtml,
      thumbMediaId: draft.thumbMediaId,
      expectation,
      pendingVerification: false
    };
  }

  /**
   * @param {object} input
   * @param {string} input.mediaId
   */
  async function getDraft(input) {
    if (!input || typeof input !== 'object') {
      throw new BridgeError('INVALID_REQUEST', { message: '请求体必须是 JSON 对象' });
    }
    const mediaId = requireString(input.mediaId, 'mediaId').trim();
    const draft = await api.getDraft(mediaId);
    return { ok: true, ...draft };
  }

  return { saveDraft, getDraft };
}