import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SecretCipher } from './model-store';
import type { FetchLike } from './http';
import type { ImageAsset, PlatformDraft } from '../../shared/types';
import {
  DEVTO_DEFAULT_API_BASE,
  normalizeDevtoTags,
  validatePublicHttpsUrl,
  type DevtoAuthStatusView,
  type DevtoConfigInput,
  type DevtoExportBundleResult,
  type DevtoSaveDraftRequest,
  type DevtoSaveDraftResponse,
  type DevtoStage
} from '../../shared/devto';

/**
 * DEV Community / Forem v1 主进程直连客户端（仅操作未发布草稿）。
 *
 * 参考 Forem 官方 API v1（https://developers.forem.com/api/v1）与
 * svyatov/devto-client（MIT，commit a7e5b1e4df074bf8c4b29831361e80f4dd091d80）：
 * - 请求头使用 `api-key` 与 `Accept: application/vnd.forem.api-v1+json`；
 * - 写入强制 `published: false`，绝不发布；
 * - 更新前先查 `GET /api/articles/me/unpublished`，确认目标仍属于当前账号未发布稿；
 * - 新建请求遇超时/断连等不确定结果时，先查未发布列表核对是否已建稿，避免重复建稿；
 * - 读回核对通过当前账号的 `GET /api/articles/me/unpublished` 比对同一 ID 与文字内容。
 */

const CONFIG_FILE = 'devto-config.json';
const FOREM_ACCEPT_V1 = 'application/vnd.forem.api-v1+json';
const USER_AGENT = 'GaoChuang-Desktop/0.1.0';
const DEFAULT_TIMEOUT_MS = 25_000;
const SESSION_ONLY_NOTICE =
  '系统安全存储不可用：DEV API Key 仅驻留本次会话，退出稿窗后需重新填写；不会明文落盘。';

interface PersistedDevtoConfig {
  version: 1;
  baseUrl: string;
  apiKeyCipher?: string;
  persistent: boolean;
  username?: string | null;
  updatedAt: string;
  lastStage?: DevtoStage;
  lastVerifiedAt?: string;
  lastError?: string;
}

export interface ForemUnpublishedArticle {
  id: number;
  title: string;
  body_markdown: string;
  published: boolean;
  url: string | null;
  canonical_url: string | null;
  cover_image: string | null;
  tag_list: string[];
  username: string | null;
}

export interface DevtoServiceOptions {
  storageDir: string;
  cipher: SecretCipher | null;
  fetchImpl: FetchLike;
  timeoutMs?: number;
}

export interface DevtoService {
  getStatus(): Promise<DevtoAuthStatusView>;
  saveConfig(input: DevtoConfigInput): Promise<DevtoAuthStatusView>;
  disconnect(): Promise<DevtoAuthStatusView>;
  listUnpublishedArticles(): Promise<ForemUnpublishedArticle[]>;
  saveUnpublishedDraft(req: DevtoSaveDraftRequest): Promise<DevtoSaveDraftResponse>;
  verifyUnpublishedDraft(req: {
    articleId: number;
    title: string;
    bodyMarkdown: string;
  }): Promise<DevtoSaveDraftResponse>;
}

function maskApiKey(key: string): string {
  if (key.length <= 8) return '********';
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function resolveDevtoBaseUrl(raw?: string): { ok: true; baseUrl: string } | { ok: false; error: string } {
  const value = (raw ?? '').trim() || DEVTO_DEFAULT_API_BASE;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
      return { ok: false, error: '远程 Forem / DEV 地址必须使用 https://（仅本机回环测试允许 http://）' };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/api$/i, '');
    return { ok: true, baseUrl: `${parsed.origin}${cleanPath}` };
  } catch {
    return { ok: false, error: 'Forem / DEV 服务地址格式无效' };
  }
}

function normalizeMarkdownForCompare(text: string): string {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

function normalizeTitleForCompare(text: string): string {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

export function hashDevtoContent(title: string, bodyMarkdown: string): string {
  return crypto
    .createHash('sha256')
    .update(`${normalizeTitleForCompare(title)}\n---\n${normalizeMarkdownForCompare(bodyMarkdown)}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

function parseArticleRecord(raw: unknown): ForemUnpublishedArticle | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'number' && Number.isInteger(rec.id) && rec.id > 0 ? rec.id : null;
  if (id === null) return null;
  const tagList = Array.isArray(rec.tag_list)
    ? rec.tag_list.filter((t): t is string => typeof t === 'string')
    : typeof rec.tag_list === 'string'
      ? rec.tag_list
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : Array.isArray(rec.tags)
        ? rec.tags.filter((t): t is string => typeof t === 'string')
        : [];
  const userObj = rec.user && typeof rec.user === 'object' ? (rec.user as Record<string, unknown>) : null;
  const published = rec.published === true || (typeof rec.published_at === 'string' && rec.published_at.trim().length > 0);
  return {
    id,
    title: typeof rec.title === 'string' ? rec.title : '',
    body_markdown: typeof rec.body_markdown === 'string' ? rec.body_markdown : '',
    published,
    url: typeof rec.url === 'string' && rec.url.trim() ? rec.url.trim() : null,
    canonical_url: typeof rec.canonical_url === 'string' && rec.canonical_url.trim() ? rec.canonical_url.trim() : null,
    cover_image: typeof rec.cover_image === 'string' && rec.cover_image.trim() ? rec.cover_image.trim() : null,
    tag_list: tagList,
    username: typeof userObj?.username === 'string' ? userObj.username : null
  };
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function sanitizeFileSegment(raw: string, fallback: string): string {
  const cleaned = (raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '-')
    .trim()
    .slice(0, 48);
  return cleaned || fallback;
}

function makeFolderTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function createDevtoService(options: DevtoServiceOptions): DevtoService {
  const filePath = path.join(options.storageDir, CONFIG_FILE);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let state: PersistedDevtoConfig | null = safeReadJson<PersistedDevtoConfig>(filePath);
  let memoryApiKey: string | null = null;
  let saveInFlight = false;

  async function resolveApiKey(): Promise<string | null> {
    if (memoryApiKey) return memoryApiKey;
    if (!state?.apiKeyCipher || !options.cipher) return null;
    try {
      const plain = await options.cipher.decrypt(Buffer.from(state.apiKeyCipher, 'base64'));
      memoryApiKey = plain;
      return plain;
    } catch {
      return null;
    }
  }

  function writeState(next: PersistedDevtoConfig | null): void {
    state = next;
    if (next) {
      atomicWriteJson(filePath, next);
    } else if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
  }

  async function buildStatus(overrides: Partial<DevtoAuthStatusView> = {}): Promise<DevtoAuthStatusView> {
    const apiKey = await resolveApiKey();
    const configured = Boolean(apiKey);
    return {
      configured,
      authorized: configured,
      baseUrl: state?.baseUrl || DEVTO_DEFAULT_API_BASE,
      hasApiKey: configured,
      ...(apiKey ? { apiKeyPreview: maskApiKey(apiKey) } : {}),
      username: state?.username ?? null,
      persistent: Boolean(state?.persistent),
      ...(state && !state.persistent && configured ? { notice: SESSION_ONLY_NOTICE } : {}),
      stage: overrides.stage ?? state?.lastStage ?? (configured ? 'configured' : 'idle'),
      ...(state?.lastVerifiedAt ? { lastVerifiedAt: state.lastVerifiedAt } : {}),
      ...(state?.lastError ? { lastError: state.lastError } : {}),
      ...overrides
    };
  }

  async function foremRequest<T>(
    method: 'GET' | 'POST' | 'PUT',
    apiPath: string,
    body?: unknown
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; code: string; message: string; uncertain?: boolean }> {
    const apiKey = await resolveApiKey();
    if (!apiKey) {
      return { ok: false, status: 0, code: 'NOT_CONFIGURED', message: '尚未配置 DEV Community API Key。' };
    }
    const baseUrl = state?.baseUrl || DEVTO_DEFAULT_API_BASE;
    const url = `${baseUrl}${apiPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        'api-key': apiKey,
        Accept: FOREM_ACCEPT_V1,
        'User-Agent': USER_AGENT
      };
      let payloadText: string | undefined;
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payloadText = JSON.stringify(body);
      }
      const res = await options.fetchImpl(url, {
        method,
        headers,
        ...(payloadText !== undefined ? { body: payloadText } : {}),
        signal: controller.signal
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        const errMsg =
          (parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as Record<string, unknown>).error === 'string'
            ? (parsed as Record<string, unknown>).error
            : text.slice(0, 200)) || `HTTP ${res.status}`;
        const code =
          res.status === 401
            ? 'UNAUTHORIZED'
            : res.status === 403
              ? 'FORBIDDEN'
              : res.status === 404
                ? 'NOT_FOUND'
                : res.status === 422
                  ? 'VALIDATION_ERROR'
                  : res.status === 429
                    ? 'RATE_LIMITED'
                    : res.status >= 500
                      ? 'SERVER_ERROR'
                      : 'HTTP_ERROR';
        return {
          ok: false,
          status: res.status,
          code,
          message: `Forem API 返回 HTTP ${res.status}：${String(errMsg)}`,
          uncertain: res.status >= 500
        };
      }
      return { ok: true, status: res.status, data: parsed as T };
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === 'AbortError' || /timeout|aborted/i.test(err.message));
      return {
        ok: false,
        status: 0,
        code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: isTimeout
          ? '请求 Forem / DEV API 超时，写入结果不确定。'
          : `连接 Forem / DEV API 失败：${err instanceof Error ? err.message : String(err)}`,
        uncertain: true
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function listUnpublishedArticles(): Promise<ForemUnpublishedArticle[]> {
    const collected: ForemUnpublishedArticle[] = [];
    const seen = new Set<number>();
    for (let page = 1; page <= 3; page += 1) {
      const res = await foremRequest<unknown[]>(
        'GET',
        `/api/articles/me/unpublished?page=${page}&per_page=30`
      );
      if (!res.ok) {
        throw new Error(res.message);
      }
      if (!Array.isArray(res.data) || res.data.length === 0) break;
      for (const item of res.data) {
        const art = parseArticleRecord(item);
        if (art && !seen.has(art.id)) {
          seen.add(art.id);
          collected.push(art);
        }
      }
      if (res.data.length < 30) break;
    }
    const firstUser = collected.find((a) => a.username)?.username;
    if (firstUser && state && state.username !== firstUser) {
      writeState({ ...state, username: firstUser, updatedAt: new Date().toISOString() });
    }
    return collected;
  }

  function articleMatchesText(
    art: ForemUnpublishedArticle,
    title: string,
    bodyMarkdown: string
  ): boolean {
    if (art.published) return false;
    const expectedTitle = normalizeTitleForCompare(title);
    const actualTitle = normalizeTitleForCompare(art.title);
    if (actualTitle !== expectedTitle) return false;
    const expectedBody = normalizeMarkdownForCompare(bodyMarkdown);
    const actualBody = normalizeMarkdownForCompare(art.body_markdown);
    return actualBody === expectedBody;
  }

  async function verifyInUnpublishedList(
    articleId: number,
    title: string,
    bodyMarkdown: string,
    fallbackUrl: string | null = null,
    recoveredExisting = false
  ): Promise<DevtoSaveDraftResponse> {
    try {
      const list = await listUnpublishedArticles();
      const matched = list.find((item) => item.id === articleId);
      if (!matched) {
        return {
          ok: true,
          stage: 'saved_pending_verify',
          articleId,
          articleUrl: fallbackUrl,
          published: false,
          verified: false,
          pendingVerification: true,
          recoveredExisting,
          message: `已保留 DEV 草稿 ID #${articleId}，但在当前账号未发布列表中未找到该稿，请先在 DEV 控制台核对。`,
          errorCode: 'READBACK_NOT_FOUND'
        };
      }
      if (matched.published) {
        return {
          ok: true,
          stage: 'saved_pending_verify',
          articleId,
          articleUrl: matched.url || fallbackUrl,
          published: false,
          verified: false,
          pendingVerification: true,
          recoveredExisting,
          message: `警告：草稿 #${articleId} 当前并非未发布状态，请立刻在 DEV 控制台确认。`,
          errorCode: 'UNEXPECTED_PUBLISHED_STATE'
        };
      }
      if (!articleMatchesText(matched, title, bodyMarkdown)) {
        return {
          ok: true,
          stage: 'saved_pending_verify',
          articleId,
          articleUrl: matched.url || fallbackUrl,
          published: false,
          verified: false,
          pendingVerification: true,
          recoveredExisting,
          message: `已保留 DEV 草稿 ID #${articleId}，但未发布列表回读的标题或 Markdown 正文与本地提交不一致，标记为待核对。`,
          errorCode: 'READBACK_MISMATCH'
        };
      }
      if (state) {
        writeState({
          ...state,
          lastStage: 'saved_verified',
          lastVerifiedAt: new Date().toISOString(),
          lastError: undefined,
          updatedAt: new Date().toISOString()
        });
      }
      return {
        ok: true,
        stage: 'saved_verified',
        articleId: matched.id,
        articleUrl: matched.url || fallbackUrl,
        published: false,
        verified: true,
        pendingVerification: false,
        recoveredExisting,
        message: recoveredExisting
          ? `已在当前账号未发布列表中找回并核对同一条 DEV 草稿（ID #${matched.id}，published: false），避免了重复建稿。`
          : `DEV 未发布草稿读回核对通过（ID #${matched.id}，published: false）。最终发布请由作者本人在 DEV 控制台确认。`
      };
    } catch (err) {
      return {
        ok: true,
        stage: 'saved_pending_verify',
        articleId,
        articleUrl: fallbackUrl,
        published: false,
        verified: false,
        pendingVerification: true,
        recoveredExisting,
        message: `已记录 DEV 草稿 ID #${articleId}，但回读未发布列表失败（${err instanceof Error ? err.message : String(err)}），标记为待核对，请勿重复新建。`,
        errorCode: 'READBACK_FAILED'
      };
    }
  }

  return {
    getStatus: () => buildStatus(),

    async saveConfig(input: DevtoConfigInput): Promise<DevtoAuthStatusView> {
      const providedKey = (input.apiKey ?? '').trim();
      const existingKey = await resolveApiKey();
      const apiKey = providedKey || existingKey || '';
      if (!apiKey || apiKey.length < 8) {
        throw new Error('请填写有效的 DEV Community API Key（至少 8 个字符）');
      }
      const endpoint = resolveDevtoBaseUrl(input.baseUrl ?? state?.baseUrl);
      if (!endpoint.ok) {
        throw new Error(endpoint.error);
      }

      let apiKeyCipher: string | undefined;
      let persistent = false;
      if (providedKey) {
        if (options.cipher && (await options.cipher.isAvailable())) {
          try {
            apiKeyCipher = (await options.cipher.encrypt(apiKey)).toString('base64');
            persistent = true;
          } catch {
            apiKeyCipher = undefined;
          }
        }
        memoryApiKey = apiKey;
      } else {
        apiKeyCipher = state?.apiKeyCipher;
        persistent = Boolean(state?.persistent && apiKeyCipher);
      }

      const next: PersistedDevtoConfig = {
        version: 1,
        baseUrl: endpoint.baseUrl,
        apiKeyCipher,
        persistent,
        username: state?.username ?? null,
        updatedAt: new Date().toISOString(),
        lastStage: 'configured',
        lastError: undefined,
        lastVerifiedAt: state?.lastVerifiedAt
      };
      writeState(next);
      return buildStatus({ stage: 'configured' });
    },

    async disconnect(): Promise<DevtoAuthStatusView> {
      writeState(null);
      memoryApiKey = null;
      return buildStatus({ stage: 'idle', username: null, lastError: undefined, lastVerifiedAt: undefined });
    },

    listUnpublishedArticles,

    async verifyUnpublishedDraft(req): Promise<DevtoSaveDraftResponse> {
      if (!Number.isInteger(req.articleId) || req.articleId <= 0) {
        return {
          ok: false,
          stage: 'failed',
          articleId: null,
          articleUrl: null,
          published: false,
          verified: false,
          pendingVerification: false,
          message: '尚无已记录的 DEV 草稿 ID，无法执行未发布列表核对。',
          errorCode: 'MISSING_ARTICLE_ID'
        };
      }
      return verifyInUnpublishedList(req.articleId, req.title, req.bodyMarkdown);
    },

    async saveUnpublishedDraft(req: DevtoSaveDraftRequest): Promise<DevtoSaveDraftResponse> {
      if (saveInFlight) {
        return {
          ok: false,
          stage: 'save_requested',
          articleId: req.articleId ?? null,
          articleUrl: null,
          published: false,
          verified: false,
          pendingVerification: Boolean(req.articleId),
          message: 'DEV 草稿正在保存中，已拦住并行请求以避免重复建稿。',
          errorCode: 'SAVE_IN_FLIGHT'
        };
      }

      const title = (req.title ?? '').trim();
      const bodyMarkdown = String(req.bodyMarkdown ?? '').trim();
      if (!title || !bodyMarkdown) {
        return {
          ok: false,
          stage: 'failed',
          articleId: req.articleId ?? null,
          articleUrl: null,
          published: false,
          verified: false,
          pendingVerification: false,
          message: 'DEV 草稿标题与 Markdown 正文不能为空。',
          errorCode: 'INVALID_DRAFT'
        };
      }

      const canonicalCheck = validatePublicHttpsUrl(req.canonicalUrl);
      if (!canonicalCheck.valid) {
        return {
          ok: false,
          stage: 'failed',
          articleId: req.articleId ?? null,
          articleUrl: null,
          published: false,
          verified: false,
          pendingVerification: false,
          message: `原文链接无效：${canonicalCheck.error}`,
          errorCode: 'INVALID_URL'
        };
      }
      const coverCheck = validatePublicHttpsUrl(req.coverImageUrl);
      if (!coverCheck.valid) {
        return {
          ok: false,
          stage: 'failed',
          articleId: req.articleId ?? null,
          articleUrl: null,
          published: false,
          verified: false,
          pendingVerification: false,
          message: `封面图链接无效：${coverCheck.error}`,
          errorCode: 'INVALID_URL'
        };
      }

      // 强制 published: false，绝不对外发布！
      const articlePayload: Record<string, unknown> = {
        title,
        body_markdown: bodyMarkdown,
        published: false,
        tags: normalizeDevtoTags(req.tags),
        ...(canonicalCheck.normalized ? { canonical_url: canonicalCheck.normalized } : {}),
        ...(coverCheck.normalized ? { main_image: coverCheck.normalized } : {})
      };

      saveInFlight = true;
      try {
        const targetId =
          typeof req.articleId === 'number' && Number.isInteger(req.articleId) && req.articleId > 0
            ? req.articleId
            : null;

        if (targetId !== null) {
          // 更新前必须先查当前账号未发布列表，确认目标仍属于当前账号的未发布稿
          let unpublished: ForemUnpublishedArticle[];
          try {
            unpublished = await listUnpublishedArticles();
          } catch (err) {
            return {
              ok: false,
              stage: 'saved_pending_verify',
              articleId: targetId,
              articleUrl: null,
              published: false,
              verified: false,
              pendingVerification: true,
              message: `更新前核查当前账号未发布列表失败（${err instanceof Error ? err.message : String(err)}），已取消写入以防误改已发布文章。`,
              errorCode: 'PRECHECK_FAILED'
            };
          }
          const existing = unpublished.find((item) => item.id === targetId && !item.published);
          if (!existing) {
            return {
              ok: false,
              stage: 'failed',
              articleId: targetId,
              articleUrl: null,
              published: false,
              verified: false,
              pendingVerification: true,
              message: `目标文章 #${targetId} 不在当前账号的未发布草稿列表中（可能已公开发布、已删除或属于其他账号），已拒绝更新以防修改已发布内容。`,
              errorCode: 'TARGET_NOT_UNPUBLISHED'
            };
          }

          const updateRes = await foremRequest<unknown>('PUT', `/api/articles/${targetId}`, {
            article: articlePayload
          });
          if (!updateRes.ok) {
            return {
              ok: false,
              stage: 'saved_pending_verify',
              articleId: targetId,
              articleUrl: existing.url,
              published: false,
              verified: false,
              pendingVerification: true,
              message: `更新 DEV 草稿 #${targetId} 失败（${updateRes.message}），已保留原草稿 ID 待核对。`,
              errorCode: updateRes.code
            };
          }
          const parsedUpdated = parseArticleRecord(updateRes.data);
          return verifyInUnpublishedList(
            targetId,
            title,
            bodyMarkdown,
            parsedUpdated?.url || existing.url,
            false
          );
        }

        // 如果前一次新建结果不确定（pendingVerification 且无 ID），先查当前账号未发布列表防止重复建稿
        if (req.checkUnpublishedBeforeCreate) {
          let preList: ForemUnpublishedArticle[];
          try {
            preList = await listUnpublishedArticles();
          } catch (err) {
            return {
              ok: false,
              stage: 'saved_pending_verify',
              articleId: null,
              articleUrl: null,
              published: false,
              verified: false,
              pendingVerification: true,
              message: `新建前核查未发布列表失败（${err instanceof Error ? err.message : String(err)}），已中止创建以避免重复建稿。`,
              errorCode: 'PRECHECK_FAILED'
            };
          }
          const existingDraft = preList.find((art) => articleMatchesText(art, title, bodyMarkdown));
          if (existingDraft) {
            return verifyInUnpublishedList(existingDraft.id, title, bodyMarkdown, existingDraft.url, true);
          }
        }

        // 新建未发布草稿：POST /api/articles（强制 published: false）
        const createRes = await foremRequest<unknown>('POST', '/api/articles', {
          article: articlePayload
        });
        if (!createRes.ok) {
          // 结果不确定（超时/断连/5xx）时先核对当前账号未发布列表，避免重复建稿！
          if (createRes.uncertain) {
            try {
              const unpublished = await listUnpublishedArticles();
              const recovered = unpublished.find((art) => articleMatchesText(art, title, bodyMarkdown));
              if (recovered) {
                return verifyInUnpublishedList(recovered.id, title, bodyMarkdown, recovered.url, true);
              }
            } catch {
              // 列表查询也失败，保持不确定告警，禁止自动重发 POST
            }
            return {
              ok: false,
              stage: 'saved_pending_verify',
              articleId: null,
              articleUrl: null,
              published: false,
              verified: false,
              pendingVerification: true,
              message: `${createRes.message} 请先点击「核对未发布列表」或前往 DEV 控制台确认是否已建稿，避免重复创建。`,
              errorCode: createRes.code
            };
          }
          return {
            ok: false,
            stage: 'failed',
            articleId: null,
            articleUrl: null,
            published: false,
            verified: false,
            pendingVerification: false,
            message: createRes.message,
            errorCode: createRes.code
          };
        }

        const created = parseArticleRecord(createRes.data);
        if (!created) {
          return {
            ok: false,
            stage: 'saved_pending_verify',
            articleId: null,
            articleUrl: null,
            published: false,
            verified: false,
            pendingVerification: true,
            message: 'Forem API 返回内容缺少文章 ID，请先核对 DEV 未发布草稿列表后再决定是否重试。',
            errorCode: 'INVALID_RESPONSE'
          };
        }

        return verifyInUnpublishedList(created.id, title, bodyMarkdown, created.url, false);
      } finally {
        saveInFlight = false;
      }
    }
  };
}

/**
 * 导出 DEV Community 发布包：包含带 Forem Front Matter（published: false）的 Markdown 文件、
 * 绑定的本地图片文件与 manifest.json。
 */
export async function exportDevtoPublishBundle(
  draft: PlatformDraft,
  images: ImageAsset[],
  exportsRootDir: string
): Promise<DevtoExportBundleResult> {
  try {
    const titlePart = sanitizeFileSegment(draft.title || 'devto-article', 'devto-article');
    const bundleDir = path.join(path.resolve(exportsRootDir), `devto-${makeFolderTimestamp()}-${titlePart}`);
    await fs.promises.mkdir(bundleDir, { recursive: true });

    const tags = normalizeDevtoTags(draft.topics);
    const canonical = validatePublicHttpsUrl(draft.canonicalUrl).normalized;
    const coverImage = validatePublicHttpsUrl(draft.coverImageUrl).normalized;

    const frontMatter = [
      '---',
      `title: ${JSON.stringify(draft.title || '')}`,
      'published: false',
      `tags: ${tags.join(', ')}`,
      ...(canonical ? [`canonical_url: ${canonical}`] : []),
      ...(coverImage ? [`cover_image: ${coverImage}`] : []),
      '---',
      '',
      draft.body || ''
    ].join('\n');

    const markdownFilePath = path.join(bundleDir, 'article.md');
    await fs.promises.writeFile(markdownFilePath, frontMatter, 'utf8');

    const selectedIds = new Set(draft.imageIds ?? []);
    const boundImages = images.filter((img) => selectedIds.has(img.id) && img.path && fs.existsSync(img.path));
    const exportedImages: string[] = [];
    if (boundImages.length > 0) {
      const imagesDir = path.join(bundleDir, 'images');
      await fs.promises.mkdir(imagesDir, { recursive: true });
      for (let i = 0; i < boundImages.length; i += 1) {
        const img = boundImages[i];
        const ext = path.extname(img.path) || '.png';
        const base = sanitizeFileSegment(path.basename(img.name || img.path, ext), `image-${i + 1}`);
        const fileName = `${base}${ext}`;
        const dest = path.join(imagesDir, fileName);
        await fs.promises.copyFile(img.path, dest);
        exportedImages.push(`images/${fileName}`);
      }
    }

    const manifestFilePath = path.join(bundleDir, 'manifest.json');
    const manifest = {
      platform: 'devto',
      platformDisplayName: 'DEV Community',
      exportedAt: new Date().toISOString(),
      publishMode: 'unpublished_draft_only',
      published: false,
      title: draft.title || '',
      tags,
      canonicalUrl: canonical,
      coverImageUrl: coverImage,
      markdownFile: 'article.md',
      localImages: exportedImages,
      note: 'Forem API does not upload local binary images directly; host local images on a public HTTPS URL or upload them in the DEV editor.'
    };
    await fs.promises.writeFile(manifestFilePath, JSON.stringify(manifest, null, 2), 'utf8');

    return {
      ok: true,
      platform: 'devto',
      bundleDir,
      markdownFilePath,
      manifestFilePath,
      exportedImages,
      message: `已导出 DEV 发布包至 ${bundleDir}（含 article.md${exportedImages.length > 0 ? `、${exportedImages.length} 张本地图片` : ''}与 manifest.json）。`
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      platform: 'devto',
      message: `导出 DEV 发布包失败：${reason}`,
      error: reason
    };
  }
}
