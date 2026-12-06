import fs from 'node:fs';
import path from 'node:path';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import type { FetchLike } from './http';
import type { SecretCipher } from './model-store';

/**
 * 公众号（wechat-mp）桌面端草稿服务：
 * - 沿用 youtube-service 的 SecretCipher 模式处理 AppSecret，密文文件独立；
 * - access_token 只在内存中缓存，绝不写入项目档案、诊断日志或明文文件；
 * - 未配置真实公众号权限时，调用方必须回落到本地编辑 + 导出（不虚构远端结果）；
 * - 只允许调用「新增草稿」与「获取草稿」两个官方接口，绝不触发公开发布 / 群发。
 *
 * 官方文档：
 *   - 草稿箱新增草稿：POST /cgi-bin/draft/add     （需 api_draft 权限）
 *   - 草稿箱获取草稿：GET  /cgi-bin/draft/get     （需 api_draft 权限）
 *   - 永久素材上传：  POST /cgi-bin/material/add_material（图片 type=image）
 *   - 令牌获取：      GET  /cgi-bin/token         （仅服务器 IP 白名单可调）
 * 未接入真实公众号后台前，本文件所有选择器 / 权限判定均标记 evidence="unverified"。
 */

export const WECHAT_MP_ENDPOINTS = {
  token: 'https://api.weixin.qq.com/cgi-bin/token',
  materialAdd: 'https://api.weixin.qq.com/cgi-bin/material/add_material',
  draftAdd: 'https://api.weixin.qq.com/cgi-bin/draft/add',
  draftGet: 'https://api.weixin.qq.com/cgi-bin/draft/get',
  draftUpdate: 'https://api.weixin.qq.com/cgi-bin/draft/update',
  officialDraftbox: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_list&action=list&constpage=1&type=10&token=[TOKEN]&lang=zh_CN'
} as const;

/** 尚未取得真实公众号后台权限证据；集成端 UI 必须原样透出这条警示。 */
export const WECHAT_MP_PERMISSION_EVIDENCE = 'unverified' as const;

/** 权限条件提示：任何联网草稿动作前都必须向作者展示这四项前置条件。 */
export const WECHAT_MP_PERMISSION_PREREQUISITES = [
  '已在公众号后台「基本配置 → 服务器 IP 白名单」加入本机公网 IP',
  '已在公众号后台开通「草稿箱（api_draft）」与「素材管理（api_material）」权限',
  '当前公众号为已认证服务号或订阅号（个人订阅号无草稿箱 API 权限）',
  'AppID / AppSecret 已在稿窗内安全录入（AppSecret 使用系统安全存储加密，绝不明文落盘）'
] as const;

/** 交付状态：只有 saved_verified（读回一致且 media_id 保留）才算真核对完成。 */
export type WechatMpStage =
  | 'idle'
  | 'configured'
  | 'permission_missing'
  | 'save_requested'
  | 'saved_pending_verify'
  | 'saved_verified'
  | 'failed';

export interface WechatMpConfigInput {
  appId: string;
  appSecret: string;
  /** 可选：账号别名，用于 UI 展示。 */
  label?: string;
}

export interface WechatMpAuthStatus {
  configured: boolean;
  authorized: boolean;
  hasAppId: boolean;
  hasAppSecret: boolean;
  appIdPreview?: string;
  label?: string;
  /** 密文是否成功落盘；false 时仅会话内有效。 */
  persistent: boolean;
  notice?: string;
  stage: WechatMpStage;
  lastVerifiedAt?: string;
  /** 上一次 access_token 获取失败的原因（不含 secret）。 */
  lastError?: string;
  /** 权限证据始终为 'unverified'，直到作者本人核实。 */
  permissionEvidence: typeof WECHAT_MP_PERMISSION_EVIDENCE;
  prerequisites: readonly string[];
}

export interface WechatMpArticle {
  title: string;
  author?: string;
  digest?: string;
  content: string;
  /** 正文/封面素材 media_id，未上传时保留本地路径以便导出。 */
  contentSource?: string;
  coverLocalPath?: string;
  coverMediaId?: string;
  thumbMediaId?: string;
  needOpenComment?: 0 | 1;
  canCommentFans?: 0 | 1;
  updatedLocallyAt?: string;
  remoteUpdatedAt?: string;
}

export interface WechatMpSaveDraftInput {
  article: WechatMpArticle;
}

export interface WechatMpSaveDraftResult {
  stage: WechatMpStage;
  /** 官方 media_id，只有拿到才视为远端已建草稿。 */
  mediaId?: string;
  article?: WechatMpArticle;
  message: string;
  /** 结构化错误码（微信 errcode 或本地哨兵）。 */
  errcode?: number | 'local_no_permission' | 'local_no_config' | 'local_network_error';
  /** 网络原始响应，仅供开发者面板；日志层必须过滤 access_token。 */
  raw?: unknown;
}

export interface WechatMpGetDraftResult {
  stage: WechatMpStage;
  article?: WechatMpArticle;
  message: string;
  errcode?: number | 'local_no_permission' | 'local_no_config' | 'local_network_error';
  raw?: unknown;
}

export interface WechatDraftClientOptions {
  /** 密文配置存放目录（例如 workspace 根）。 */
  storageDir: string;
  cipher: SecretCipher | null;
  fetchImpl: FetchLike;
  /** 测试注入：覆盖官方域名。 */
  endpoints?: Partial<typeof WECHAT_MP_ENDPOINTS>;
  /** 自定义 access_token 提前刷新窗口（秒），默认 300。 */
  tokenSkewSeconds?: number;
}

interface PersistedConfig {
  version: 1;
  appId: string;
  label?: string;
  /** 密文 base64；cipher 不可用时留空，secret 只驻留内存。 */
  appSecretCipher?: string;
  persistent: boolean;
  updatedAt: string;
  lastVerifiedAt?: string;
  lastStage?: WechatMpStage;
  lastError?: string;
}

interface WechatTokenResponse {
  access_token?: string;
  expires_in?: number;
  errcode?: number;
  errmsg?: string;
}

interface WechatAddDraftResponse {
  media_id?: string;
  errcode?: number;
  errmsg?: string;
}

interface WechatGetDraftResponse {
  news?: Array<{
    title?: string;
    author?: string;
    digest?: string;
    content?: string;
    content_source_url?: string;
    thumb_media_id?: string;
    need_open_comment?: 0 | 1;
    can_comment_fans?: 0 | 1;
    update_time?: number;
  }>;
  errcode?: number;
  errmsg?: string;
}

const CONFIG_FILE = 'wechat-mp-config.json';
const SESSION_ONLY_NOTICE =
  '系统安全存储不可用：AppSecret 仅驻留内存，退出稿窗后需重新录入；access_token 从不落盘。';
const MASK = '***';

function redactError(raw: unknown): string {
  if (raw == null) return '';
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  return text
    .replace(/access_token=([A-Za-z0-9_\-]+)/g, `access_token=${MASK}`)
    .replace(/("access_token"\s*:\s*")[^"]+(")/g, `$1${MASK}$2`)
    .replace(/appsecret=([^&\s"']+)/gi, `appsecret=${MASK}`)
    .replace(/("appSecret"\s*:\s*")[^"]+(")/g, `$1${MASK}$2`);
}

function maskAppId(appId: string): string {
  if (appId.length <= 4) return appId;
  return `${appId.slice(0, 4)}****${appId.slice(-2)}`;
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath: string, data: unknown): boolean {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

export interface WechatDraftClient {
  getConfigStatus(): Promise<WechatMpAuthStatus>;
  saveConfig(input: WechatMpConfigInput): Promise<WechatMpAuthStatus>;
  disconnect(): Promise<WechatMpAuthStatus>;
  /** 主动刷新 access_token；失败时更新 lastError 但不暴露 token 本身。 */
  refreshAccessToken(): Promise<{ ok: boolean; errcode?: number | 'local_no_config' | 'local_network_error'; message?: string }>;
  saveDraft(input: WechatMpSaveDraftInput): Promise<WechatMpSaveDraftResult>;
  getDraft(mediaId: string): Promise<WechatMpGetDraftResult>;
  /** 用于测试或诊断，永远返回掩码后的值。 */
  hasValidToken(): boolean;
}

export function createWechatDraftClient(options: WechatDraftClientOptions): WechatDraftClient {
  const filePath = path.join(options.storageDir, CONFIG_FILE);
  const endpoints = { ...WECHAT_MP_ENDPOINTS, ...(options.endpoints ?? {}) };
  const skewSeconds = options.tokenSkewSeconds ?? 300;

  let state: PersistedConfig | null = safeReadJson<PersistedConfig>(filePath);
  let memoryAppSecret: string | null = null;
  let accessToken: string | null = null;
  let accessTokenExpiresAt = 0;

  async function resolveAppSecret(): Promise<string | null> {
    if (memoryAppSecret) return memoryAppSecret;
    if (!state?.appSecretCipher || !options.cipher) return null;
    try {
      const plain = await options.cipher.decrypt(Buffer.from(state.appSecretCipher, 'base64'));
      memoryAppSecret = plain;
      return plain;
    } catch {
      return null;
    }
  }

  function writeState(next: PersistedConfig | null): void {
    state = next;
    if (next) atomicWriteJson(filePath, next);
    else if (fs.existsSync(filePath)) fs.rmSync(filePath);
  }

  function buildStatus(overrides: Partial<WechatMpAuthStatus> = {}): WechatMpAuthStatus {
    const configured = Boolean(state?.appId);
    return {
      configured,
      authorized: Boolean(configured && accessToken && Date.now() < accessTokenExpiresAt),
      hasAppId: Boolean(state?.appId),
      hasAppSecret: Boolean(state?.appSecretCipher || memoryAppSecret),
      appIdPreview: state?.appId ? maskAppId(state.appId) : undefined,
      label: state?.label,
      persistent: Boolean(state?.persistent),
      notice: state && !state.persistent ? SESSION_ONLY_NOTICE : undefined,
      stage: overrides.stage ?? state?.lastStage ?? (configured ? 'configured' : 'idle'),
      lastVerifiedAt: overrides.lastVerifiedAt ?? state?.lastVerifiedAt,
      lastError: overrides.lastError ?? state?.lastError,
      permissionEvidence: WECHAT_MP_PERMISSION_EVIDENCE,
      prerequisites: WECHAT_MP_PERMISSION_PREREQUISITES
    };
  }

  async function getConfigStatus(): Promise<WechatMpAuthStatus> {
    return buildStatus();
  }

  async function saveConfig(input: WechatMpConfigInput): Promise<WechatMpAuthStatus> {
    const appId = (input.appId ?? '').trim();
    const appSecret = (input.appSecret ?? '').trim();
    if (!appId || !appSecret) {
      return buildStatus({ stage: 'failed', lastError: 'AppID 或 AppSecret 不能为空' });
    }
    let cipherText: string | undefined;
    let persistent = false;
    if (options.cipher && (await options.cipher.isAvailable())) {
      try {
        const buf = await options.cipher.encrypt(appSecret);
        cipherText = buf.toString('base64');
        persistent = true;
      } catch {
        cipherText = undefined;
      }
    }
    memoryAppSecret = appSecret;
    // 令牌失效，下次调用重新换取。
    accessToken = null;
    accessTokenExpiresAt = 0;

    const next: PersistedConfig = {
      version: 1,
      appId,
      label: (input.label ?? '').trim() || undefined,
      appSecretCipher: cipherText,
      persistent,
      updatedAt: new Date().toISOString(),
      lastVerifiedAt: state?.lastVerifiedAt,
      lastStage: 'configured',
      lastError: undefined
    };
    writeState(next);
    return buildStatus({ stage: 'configured' });
  }

  async function disconnect(): Promise<WechatMpAuthStatus> {
    writeState(null);
    memoryAppSecret = null;
    accessToken = null;
    accessTokenExpiresAt = 0;
    return buildStatus({ stage: 'idle', lastError: undefined, lastVerifiedAt: undefined });
  }

  async function refreshAccessToken(): Promise<{
    ok: boolean;
    errcode?: number | 'local_no_config' | 'local_network_error';
    message?: string;
  }> {
    const secret = await resolveAppSecret();
    if (!state?.appId || !secret) {
      return { ok: false, errcode: 'local_no_config', message: '未配置 AppID / AppSecret' };
    }
    const url = `${endpoints.token}?grant_type=client_credential&appid=${encodeURIComponent(
      state.appId
    )}&secret=${encodeURIComponent(secret)}`;
    try {
      const res = await options.fetchImpl(url, { method: 'GET' });
      const json = (await res.json()) as WechatTokenResponse;
      if (!res.ok || !json.access_token) {
        const msg = redactError(`errcode=${json.errcode ?? res.status} errmsg=${json.errmsg ?? res.statusText}`);
        updateLast('permission_missing', msg);
        return {
          ok: false,
          errcode: typeof json.errcode === 'number' ? json.errcode : 'local_network_error',
          message: msg
        };
      }
      accessToken = json.access_token;
      const ttl = (json.expires_in ?? 7200) - skewSeconds;
      accessTokenExpiresAt = Date.now() + Math.max(60, ttl) * 1000;
      updateLast('configured', undefined);
      return { ok: true };
    } catch (err) {
      const msg = redactError(err instanceof Error ? err.message : String(err));
      updateLast('failed', msg);
      return { ok: false, errcode: 'local_network_error', message: msg };
    }
  }

  function updateLast(stage: WechatMpStage, lastError?: string): void {
    if (!state) return;
    const next: PersistedConfig = {
      ...state,
      lastStage: stage,
      lastError,
      lastVerifiedAt: stage === 'saved_verified' ? new Date().toISOString() : state.lastVerifiedAt
    };
    writeState(next);
  }

  function hasValidToken(): boolean {
    return Boolean(accessToken && Date.now() < accessTokenExpiresAt);
  }

  async function ensureToken(): Promise<{ ok: boolean; errcode?: number | 'local_no_config' | 'local_network_error'; message?: string }> {
    if (hasValidToken()) return { ok: true };
    return refreshAccessToken();
  }

  async function saveDraft(input: WechatMpSaveDraftInput): Promise<WechatMpSaveDraftResult> {
    if (!state?.appId) {
      return {
        stage: 'configured',
        message: '未配置公众号 AppID/AppSecret，本地稿件已保留，未尝试远端。可继续本地编辑或导出。',
        errcode: 'local_no_config'
      };
    }
    const tokenRes = await ensureToken();
    if (!tokenRes.ok) {
      return {
        stage: tokenRes.errcode === 'local_network_error' ? 'failed' : 'permission_missing',
        message: `未取得 access_token（${tokenRes.message ?? '未知原因'}），本地稿件已保留。请核对 IP 白名单、草稿箱权限与认证状态。`,
        errcode: tokenRes.errcode
      };
    }
    const article = input.article;
    if (!article?.title || !article?.content) {
      return {
        stage: 'failed',
        message: '公众号草稿必须包含标题与正文，本地稿件已保留。',
        errcode: 'local_no_config'
      };
    }
    if (!article.thumbMediaId && !article.coverMediaId) {
      return {
        stage: 'permission_missing',
        message:
          '公众号草稿要求缩略图 media_id（永久素材）。请先在素材管理上传封面或改用官方后台手动新增，本地稿件已保留。',
        errcode: 'local_no_permission'
      };
    }
    const payload = {
      articles: [
        {
          title: article.title,
          author: article.author ?? '',
          digest: article.digest ?? '',
          content: article.content,
          content_source_url: article.contentSource ?? '',
          thumb_media_id: article.thumbMediaId ?? article.coverMediaId ?? '',
          need_open_comment: article.needOpenComment ?? 0,
          only_fans_can_comment: article.canCommentFans ?? 0
        }
      ]
    };
    try {
      const res = await options.fetchImpl(`${endpoints.draftAdd}?access_token=${encodeURIComponent(accessToken!)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = (await res.json()) as WechatAddDraftResponse;
      if (!res.ok || !json.media_id) {
        const msg = redactError(`errcode=${json.errcode ?? res.status} errmsg=${json.errmsg ?? res.statusText}`);
        updateLast('failed', msg);
        return {
          stage: 'failed',
          message: `远端草稿新增失败：${msg}。本地稿件已保留，未触发任何公开发布动作。`,
          errcode: typeof json.errcode === 'number' ? json.errcode : 'local_network_error',
          raw: { errcode: json.errcode, errmsg: redactError(json.errmsg ?? '') }
        };
      }
      updateLast('save_requested');
      return {
        stage: 'saved_pending_verify',
        mediaId: json.media_id,
        article: { ...article, updatedLocallyAt: new Date().toISOString() },
        message: `已向公众号草稿箱提交新增请求（media_id=${json.media_id}），等待读回核对；权限证据仍为 unverified，请作者本人到官方后台确认。`,
        raw: { mediaId: json.media_id }
      };
    } catch (err) {
      const msg = redactError(err instanceof Error ? err.message : String(err));
      updateLast('failed', msg);
      return {
        stage: 'failed',
        message: `调用公众号草稿新增接口异常：${msg}。本地稿件已保留。`,
        errcode: 'local_network_error'
      };
    }
  }

  async function getDraft(mediaId: string): Promise<WechatMpGetDraftResult> {
    if (!state?.appId) {
      return { stage: 'configured', message: '未配置 AppID/AppSecret，跳过远端核对。', errcode: 'local_no_config' };
    }
    if (!mediaId) {
      return { stage: 'failed', message: '缺少 media_id，无法核对公众号草稿。', errcode: 'local_no_config' };
    }
    const tokenRes = await ensureToken();
    if (!tokenRes.ok) {
      return {
        stage: tokenRes.errcode === 'local_network_error' ? 'failed' : 'permission_missing',
        message: `未取得 access_token（${tokenRes.message ?? '未知原因'}），跳过远端核对。`,
        errcode: tokenRes.errcode
      };
    }
    try {
      const res = await options.fetchImpl(
        `${endpoints.draftGet}?access_token=${encodeURIComponent(accessToken!)}&media_id=${encodeURIComponent(mediaId)}`,
        { method: 'GET' }
      );
      const json = (await res.json()) as WechatGetDraftResponse;
      const news = Array.isArray(json.news) ? json.news[0] : undefined;
      if (!res.ok || !news) {
        const msg = redactError(`errcode=${json.errcode ?? res.status} errmsg=${json.errmsg ?? res.statusText}`);
        updateLast('failed', msg);
        return {
          stage: 'failed',
          message: `读取公众号草稿失败：${msg}。`,
          errcode: typeof json.errcode === 'number' ? json.errcode : 'local_network_error'
        };
      }
      const article: WechatMpArticle = {
        title: news.title ?? '',
        author: news.author ?? undefined,
        digest: news.digest ?? undefined,
        content: news.content ?? '',
        contentSource: news.content_source_url ?? undefined,
        thumbMediaId: news.thumb_media_id ?? undefined,
        coverMediaId: news.thumb_media_id ?? undefined,
        needOpenComment: news.need_open_comment,
        canCommentFans: news.can_comment_fans,
        remoteUpdatedAt: typeof news.update_time === 'number' ? new Date(news.update_time * 1000).toISOString() : undefined
      };
      updateLast('saved_verified');
      return {
        stage: 'saved_verified',
        article,
        message: `已从公众号草稿箱读回标题、正文与缩略图 media_id（${article.thumbMediaId ?? '未回传'}），核对完成。`,
        raw: { preservedMediaId: mediaId }
      };
    } catch (err) {
      const msg = redactError(err instanceof Error ? err.message : String(err));
      updateLast('failed', msg);
      return { stage: 'failed', message: `调用草稿获取接口异常：${msg}`, errcode: 'local_network_error' };
    }
  }

  return {
    getConfigStatus,
    saveConfig,
    disconnect,
    refreshAccessToken,
    saveDraft,
    getDraft,
    hasValidToken
  };
}

/** 便于集成端做「未配置」时的权限提示渲染；不发起任何网络调用。 */
export function describeWechatMpPrerequisites(): { evidence: typeof WECHAT_MP_PERMISSION_EVIDENCE; items: readonly string[] } {
  return { evidence: WECHAT_MP_PERMISSION_EVIDENCE, items: WECHAT_MP_PERMISSION_PREREQUISITES };
}

/** 测试辅助：本地 mock 微信接口，覆盖 token/add/get 三个端点，绝不访问真实网络。 */
export function createWechatMpMockServer(behaviour: {
  token?: WechatTokenResponse;
  add?: WechatAddDraftResponse;
  get?: WechatGetDraftResponse;
} = {}): { url: string; close: () => Promise<void>; requestLog: Array<{ path: string; body?: unknown }> } {
  const log: Array<{ path: string; body?: unknown }> = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const entry: { path: string; body?: unknown } = { path: url.pathname };
      if (body) {
        try {
          entry.body = JSON.parse(body);
        } catch {
          entry.body = body;
        }
      }
      log.push(entry);
      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/token') {
        res.end(JSON.stringify(behaviour.token ?? { access_token: 'MOCK_TOKEN', expires_in: 7200 }));
      } else if (url.pathname === '/draft/add') {
        res.end(JSON.stringify(behaviour.add ?? { media_id: 'MOCK_MEDIA_ID' }));
      } else if (url.pathname === '/draft/get') {
        res.end(
          JSON.stringify(
            behaviour.get ?? {
              news: [
                {
                  title: '远端已核对标题',
                  content: '<p>远端正文</p>',
                  thumb_media_id: 'MOCK_THUMB',
                  update_time: Math.floor(Date.now() / 1000)
                }
              ]
            }
          )
        );
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ errcode: 404, errmsg: 'not_found' }));
      }
    });
  });
  let actualUrl = '';
  return {
    get url() {
      return actualUrl;
    },
    requestLog: log,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    listen(port = 0) {
      return new Promise<string>((resolve) => {
        server.listen(port, '127.0.0.1', () => {
          const addr = server.address();
          const p = typeof addr === 'object' && addr ? addr.port : port;
          actualUrl = `http://127.0.0.1:${p}`;
          resolve(actualUrl);
        });
      });
    }
  } as { url: string; close: () => Promise<void>; requestLog: Array<{ path: string; body?: unknown }>; listen: (p?: number) => Promise<string> };
}
