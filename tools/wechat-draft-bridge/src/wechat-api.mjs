/**
 * 微信公众号草稿相关接口的最小封装。仅实现本服务需要的四个能力：
 * 1. access_token 获取（缓存至提前 5 分钟过期）
 * 2. 正文图片上传 media/uploadimg
 * 3. 封面永久素材上传 material/add_material?type=image
 * 4. 草稿新增 draft/add、更新 draft/update、读取 draft/get
 *
 * 所有失败统一转换为 WechatApiError，原始响应只保留在 detail 字段（不对外输出）。
 */

import { WechatApiError, mapWechatErrcode } from './errors.mjs';

const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class WechatApi {
  /**
   * @param {object} options
   * @param {string} options.appId
   * @param {string} options.appSecret
   * @param {string} options.apiBase
   * @param {number} options.timeoutMs
   * @param {typeof fetch} [options.fetchImpl]
   * @param {() => number} [options.now]
   */
  constructor(options) {
    this.appId = options.appId;
    this.appSecret = options.appSecret;
    this.apiBase = options.apiBase.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    /** @type {{ value: string, expiresAt: number } | null} */
    this.tokenCache = null;
    /** 供测试注入：把 access_token 强制重置 */
    this.tokenInvalidations = 0;
  }

  invalidateToken() {
    this.tokenCache = null;
    this.tokenInvalidations += 1;
  }

  async getAccessToken({ force = false } = {}) {
    if (!force && this.tokenCache && this.tokenCache.expiresAt > this.now()) {
      return this.tokenCache.value;
    }
    const url = new URL(`${this.apiBase}/cgi-bin/token`);
    url.searchParams.set('grant_type', 'client_credential');
    url.searchParams.set('appid', this.appId);
    url.searchParams.set('secret', this.appSecret);

    const json = await this.requestJson('GET', url.toString(), undefined);
    if (typeof json.access_token !== 'string' || !json.access_token) {
      const errcode = jsNumber(json.errcode);
      throw new WechatApiError(mapWechatErrcode(errcode), { errcode });
    }
    const expiresIn = Number(json.expires_in);
    const ttl = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 7200 * 1000;
    this.tokenCache = { value: json.access_token, expiresAt: this.now() + Math.max(ttl - TOKEN_REFRESH_MARGIN_MS, 60_000) };
    return this.tokenCache.value;
  }

  async uploadBodyImage({ buffer, mime, fileName }) {
    const form = new FormData();
    form.append('media', new Blob([buffer], { type: mime }), fileName);
    const json = await this.withToken((token) =>
      this.requestJson('POST', `${this.apiBase}/cgi-bin/media/uploadimg?access_token=${encodeURIComponent(token)}`, form)
    );
    if (typeof json.url !== 'string' || !json.url) {
      throw new WechatApiError('WECHAT_API_ERROR', {
        errcode: jsNumber(json.errcode),
        detail: 'uploadimg 返回缺少 url'
      });
    }
    return json.url;
  }

  async uploadCoverImage({ buffer, mime, fileName }) {
    const form = new FormData();
    form.append('media', new Blob([buffer], { type: mime }), fileName);
    const json = await this.withToken((token) =>
      this.requestJson(
        'POST',
        `${this.apiBase}/cgi-bin/material/add_material?access_token=${encodeURIComponent(token)}&type=image`,
        form
      )
    );
    if (typeof json.media_id !== 'string' || !json.media_id) {
      throw new WechatApiError('WECHAT_API_ERROR', {
        errcode: jsNumber(json.errcode),
        detail: 'add_material 返回缺少 media_id'
      });
    }
    return json.media_id;
  }

  /**
   * @param {{ mediaId?: string, article: object }} input
   */
  async saveDraft({ mediaId, article }) {
    if (mediaId) {
      const json = await this.withToken((token) =>
        this.requestJson('POST', `${this.apiBase}/cgi-bin/draft/update?access_token=${encodeURIComponent(token)}`, {
          media_id: mediaId,
          index: 0,
          articles: article
        })
      );
      return { mediaId };
    }
    const json = await this.withToken((token) =>
      this.requestJson('POST', `${this.apiBase}/cgi-bin/draft/add?access_token=${encodeURIComponent(token)}`, {
        articles: [article]
      })
    );
    if (typeof json.media_id !== 'string' || !json.media_id) {
      throw new WechatApiError('WECHAT_API_ERROR', { errcode: jsNumber(json.errcode), detail: 'draft/add 缺少 media_id' });
    }
    return { mediaId: json.media_id };
  }

  async getDraft(mediaId) {
    const json = await this.withToken((token) =>
      this.requestJson('POST', `${this.apiBase}/cgi-bin/draft/get?access_token=${encodeURIComponent(token)}`, {
        media_id: mediaId
      })
    );
    const first = Array.isArray(json.news_item) ? json.news_item[0] : undefined;
    if (!first) {
      throw new WechatApiError('DRAFT_READBACK_FAILED', { detail: 'draft/get 未返回 news_item' });
    }
    const contentHtml = typeof first.content === 'string' ? first.content : '';
    const title = typeof first.title === 'string' ? first.title : '';
    return {
      mediaId,
      title,
      contentHtml,
      thumbMediaId: typeof first.thumb_media_id === 'string' ? first.thumb_media_id : ''
    };
  }

  /**
   * access_token 失效时自动刷新一次重试。
   * @template T
   * @param {(token: string) => Promise<T>} fn
   */
  async withToken(fn) {
    const token = await this.getAccessToken();
    try {
      return await fn(token);
    } catch (error) {
      if (error instanceof WechatApiError && error.code === 'WECHAT_AUTH_FAILED' && error.errcode === 40001) {
        this.invalidateToken();
        const fresh = await this.getAccessToken({ force: true });
        return fn(fresh);
      }
      throw error;
    }
  }

  /**
   * @param {'GET' | 'POST'} method
   * @param {string} url
   * @param {unknown} [body]
   */
  async requestJson(method, url, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        body:
          body === undefined
            ? undefined
            : body instanceof FormData
              ? body
              : JSON.stringify(body),
        headers: body instanceof FormData || body === undefined ? undefined : { 'Content-Type': 'application/json' },
        signal: controller.signal,
        redirect: 'error'
      });
    } catch (error) {
      if (controller.signal.aborted) throw new WechatApiError('WECHAT_TIMEOUT');
      throw new WechatApiError('WECHAT_API_ERROR', { detail: '网络请求失败' });
    } finally {
      clearTimeout(timer);
    }

    let text;
    try {
      text = await response.text();
    } catch (error) {
      throw new WechatApiError(controller.signal.aborted ? 'WECHAT_TIMEOUT' : 'WECHAT_API_ERROR', {
        detail: '读取响应失败'
      });
    }

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new WechatApiError('WECHAT_API_ERROR', {
        httpStatus: response.status,
        detail: '响应不是合法 JSON'
      });
    }

    if (!response.ok) {
      throw new WechatApiError(mapWechatErrcode(jsNumber(json.errcode)), {
        errcode: jsNumber(json.errcode),
        httpStatus: response.status,
        detail: `HTTP ${response.status}`
      });
    }

    const errcode = jsNumber(json.errcode);
    if (errcode !== undefined && errcode !== 0) {
      throw new WechatApiError(mapWechatErrcode(errcode), { errcode, httpStatus: response.status });
    }
    return json;
  }
}

function jsNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}