/**
 * TikTok 收件箱上传桥接服务（零第三方依赖，Node >= 20 ESM）。
 *
 * 严格遵循官方 Content Posting Upload API（video.upload）与 Login Kit for Desktop：
 * - 仅申请 scope = user.info.basic,video.upload（绝不申请 video.publish）；
 * - Desktop PKCE code_challenge 使用 SHA-256 十六进制小写编码（参考官方文档与 pointman-tiktok MIT）；
 * - 服务端保管 client_secret / access_token / refresh_token，不向桌面端透传令牌；
 * - 仅暴露 /health、/oauth/status、/oauth/start、/oauth/exchange、/oauth/disconnect、/inbox/init、/inbox/status。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const DEFAULT_TIKTOK_API_BASE = 'https://open.tiktokapis.com';
export const DEFAULT_TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
export const TIKTOK_REQUIRED_SCOPES = ['user.info.basic', 'video.upload'];
const PENDING_AUTH_TTL_MS = 15 * 60 * 1000;
const PKCE_CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export class TikTokBridgeError extends Error {
  constructor(code, message, httpStatus = 400, retryable = false) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = retryable;
  }
  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable
      }
    };
  }
}

export function randomPkceString(length) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += PKCE_CHARSET[bytes[i] & 63];
  }
  return out;
}

/**
 * TikTok Login Kit for Desktop requires SHA-256 hex digest (NOT RFC 7636 base64url).
 */
export function tikTokPkceChallenge(verifier) {
  return crypto.createHash('sha256').update(String(verifier), 'utf8').digest('hex');
}

export function parseRedirectCallback(input) {
  const cleaned = String(input || '').trim().replace(/^["'<]+|["'>]+$/g, '');
  const qIdx = cleaned.indexOf('?');
  const rawQuery = (qIdx >= 0 ? cleaned.slice(qIdx + 1) : cleaned).split('#')[0] || '';
  const params = new URLSearchParams(rawQuery);
  return {
    code: (params.get('code') || '').trim(),
    state: (params.get('state') || '').trim(),
    error: (params.get('error') || '').trim(),
    errorDescription: (params.get('error_description') || '').trim()
  };
}

function isLoopbackUrl(raw) {
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

function isApprovedUploadUrl(rawUrl, allowLoopbackHttp = true) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'https:') return true;
    if (allowLoopbackHttp && u.protocol === 'http:' && isLoopbackUrl(rawUrl)) return true;
    return false;
  } catch {
    return false;
  }
}

function safeEqual(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length !== b.length) {
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function extractBearer(header) {
  if (typeof header !== 'string') return null;
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

function readJsonFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonFile(filePath, data) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

/**
 * Creates the server-side TikTok OAuth & Content Posting Inbox service.
 */
export function createTikTokBridgeService(options) {
  const clientKey = String(options.clientKey || '').trim();
  const clientSecret = String(options.clientSecret || '').trim();
  const defaultRedirectUri = String(options.redirectUri || 'http://127.0.0.1:8791/callback/').trim();
  const apiBase = String(options.apiBase || DEFAULT_TIKTOK_API_BASE).replace(/\/+$/, '');
  const authorizeUrlBase = String(options.authorizeUrl || DEFAULT_TIKTOK_AUTHORIZE_URL).trim();
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const tokenFilePath = options.tokenFilePath || null;

  if (!clientKey || !clientSecret) {
    throw new Error('TikTok 桥接服务缺少 TIKTOK_CLIENT_KEY 或 TIKTOK_CLIENT_SECRET');
  }

  /** @type {Map<string, { verifier: string, state: string, redirectUri: string, expiresAt: number }>} */
  const pendingAuth = new Map();

  /** @type {{ accessToken: string, refreshToken: string, openId: string | null, scopes: string[], expiresAtMs: number } | null} */
  let tokens = readJsonFile(tokenFilePath);

  function saveTokens(next) {
    tokens = next;
    if (tokenFilePath) {
      if (next) writeJsonFile(tokenFilePath, next);
      else if (fs.existsSync(tokenFilePath)) fs.rmSync(tokenFilePath, { force: true });
    }
  }

  function prunePending() {
    const now = Date.now();
    for (const [key, item] of pendingAuth.entries()) {
      if (item.expiresAt <= now) pendingAuth.delete(key);
    }
  }

  async function requestTokenEndpoint(formPairs) {
    const body = new URLSearchParams([
      ['client_key', clientKey],
      ['client_secret', clientSecret],
      ...formPairs
    ]);
    let res;
    try {
      res = await fetchImpl(`${apiBase}/v2/oauth/token/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json'
        },
        body: body.toString()
      });
    } catch (err) {
      throw new TikTokBridgeError(
        'TIKTOK_NETWORK_ERROR',
        `连接 TikTok OAuth 服务失败：${err instanceof Error ? err.message : String(err)}`,
        502,
        true
      );
    }
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    const data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    const errCode = parsed?.error || data?.error;
    if (!res.ok || (typeof errCode === 'string' && errCode && errCode !== 'ok')) {
      const desc = parsed?.error_description || data?.error_description || `HTTP ${res.status}`;
      throw new TikTokBridgeError('TIKTOK_OAUTH_FAILED', `TikTok 授权令牌交换失败：${desc}`, res.status >= 400 ? res.status : 502, false);
    }
    const accessToken = typeof data?.access_token === 'string' ? data.access_token.trim() : '';
    const refreshToken = typeof data?.refresh_token === 'string' ? data.refresh_token.trim() : '';
    if (!accessToken) {
      throw new TikTokBridgeError('TIKTOK_OAUTH_FAILED', 'TikTok 令牌响应缺少 access_token', 502, false);
    }
    const rawScopes = typeof data?.scope === 'string' ? data.scope : '';
    const scopes = rawScopes
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const expiresInSec = Number(data?.expires_in) || 86400;
    return {
      accessToken,
      refreshToken: refreshToken || tokens?.refreshToken || '',
      openId: typeof data?.open_id === 'string' ? data.open_id : tokens?.openId ?? null,
      scopes,
      expiresAtMs: Date.now() + Math.max(60, expiresInSec - 60) * 1000
    };
  }

  async function refreshAccessToken() {
    if (!tokens?.refreshToken) {
      throw new TikTokBridgeError('TIKTOK_AUTH_REQUIRED', '尚未完成 TikTok 授权或缺少 refresh_token，请重新授权。', 401, false);
    }
    const refreshed = await requestTokenEndpoint([
      ['grant_type', 'refresh_token'],
      ['refresh_token', tokens.refreshToken]
    ]);
    if (!refreshed.scopes.includes('video.upload') && tokens.scopes.includes('video.upload')) {
      refreshed.scopes = [...tokens.scopes];
    }
    saveTokens(refreshed);
    return refreshed;
  }

  async function ensureAccessToken() {
    if (!tokens?.accessToken) {
      throw new TikTokBridgeError('TIKTOK_AUTH_REQUIRED', '尚未完成 TikTok 授权，请先点击「系统浏览器授权」。', 401, false);
    }
    if (tokens.expiresAtMs <= Date.now() && tokens.refreshToken) {
      return (await refreshAccessToken()).accessToken;
    }
    return tokens.accessToken;
  }

  async function callTikTokJsonPost(endpointPath, payload, allowRefreshRetry = true) {
    const accessToken = await ensureAccessToken();
    let res;
    try {
      res = await fetchImpl(`${apiBase}${endpointPath}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          Accept: 'application/json'
        },
        body: JSON.stringify(payload)
      });
    } catch (err) {
      throw new TikTokBridgeError(
        'TIKTOK_NETWORK_ERROR',
        `请求 TikTok 接口失败：${err instanceof Error ? err.message : String(err)}`,
        502,
        true
      );
    }
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    const errObj = parsed?.error && typeof parsed.error === 'object' ? parsed.error : null;
    const errCode = typeof errObj?.code === 'string' ? errObj.code : '';
    const errMsg = typeof errObj?.message === 'string' ? errObj.message : '';

    // TikTok returns access_token_invalid either via HTTP 401 or inside HTTP 200 JSON error.code!
    if ((res.status === 401 || errCode === 'access_token_invalid') && allowRefreshRetry && tokens?.refreshToken) {
      await refreshAccessToken();
      return callTikTokJsonPost(endpointPath, payload, false);
    }

    if (!res.ok || (errCode && errCode !== 'ok')) {
      const code = errCode || `HTTP_${res.status}`;
      const status = res.status >= 400 ? res.status : 502;
      throw new TikTokBridgeError(
        code,
        `TikTok 接口返回错误（${code}）：${errMsg || text.slice(0, 180) || `HTTP ${res.status}`}`,
        status,
        res.status >= 500 || code === 'rate_limit_exceeded'
      );
    }
    return parsed?.data ?? {};
  }

  return {
    getOAuthStatus() {
      const authorized = Boolean(tokens?.accessToken && tokens.scopes.includes('video.upload'));
      return {
        authorized,
        scopes: tokens?.scopes ? [...tokens.scopes] : [],
        openId: tokens?.openId ?? null,
        expiresAt: tokens?.expiresAtMs ? new Date(tokens.expiresAtMs).toISOString() : null
      };
    },

    startOAuth(input = {}) {
      prunePending();
      const requestedRedirect = typeof input?.redirectUri === 'string' && input.redirectUri.trim() ? input.redirectUri.trim() : '';
      const redirectUri = requestedRedirect && isLoopbackUrl(requestedRedirect) ? requestedRedirect : defaultRedirectUri;
      const sessionId = `tt_auth_${crypto.randomUUID()}`;
      const verifier = randomPkceString(64);
      const state = randomPkceString(32);
      const challenge = tikTokPkceChallenge(verifier);

      const authUrl = new URL(authorizeUrlBase);
      authUrl.searchParams.set('client_key', clientKey);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', TIKTOK_REQUIRED_SCOPES.join(','));
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');

      pendingAuth.set(sessionId, {
        verifier,
        state,
        redirectUri,
        expiresAt: Date.now() + PENDING_AUTH_TTL_MS
      });

      return {
        sessionId,
        authorizeUrl: authUrl.toString(),
        state,
        redirectUri,
        scopes: [...TIKTOK_REQUIRED_SCOPES]
      };
    },

    async exchangeOAuth(input = {}) {
      prunePending();
      const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
      const pending = pendingAuth.get(sessionId);
      if (!pending) {
        throw new TikTokBridgeError('OAUTH_SESSION_EXPIRED', '授权会话不存在或已过期，请重新发起授权。', 400, false);
      }

      const parsed =
        typeof input?.pastedUrl === 'string' && input.pastedUrl.trim()
          ? parseRedirectCallback(input.pastedUrl)
          : {
              code: String(input?.code || '').trim(),
              state: String(input?.state || '').trim(),
              error: String(input?.error || '').trim(),
              errorDescription: String(input?.errorDescription || '').trim()
            };

      if (parsed.error) {
        pendingAuth.delete(sessionId);
        throw new TikTokBridgeError(
          'TIKTOK_OAUTH_DENIED',
          `TikTok 授权未通过（${parsed.error}${parsed.errorDescription ? `: ${parsed.errorDescription}` : ''}）。`,
          400,
          false
        );
      }
      if (!parsed.code || !parsed.state) {
        throw new TikTokBridgeError('INVALID_CALLBACK', '回调地址缺少 code 或 state 参数，请粘贴完整回调地址。', 400, false);
      }
      if (!safeEqual(parsed.state, pending.state)) {
        pendingAuth.delete(sessionId);
        throw new TikTokBridgeError('OAUTH_STATE_MISMATCH', '授权 state 校验失败，已拒绝本次回调，请重新授权。', 400, false);
      }

      pendingAuth.delete(sessionId);
      const exchanged = await requestTokenEndpoint([
        ['grant_type', 'authorization_code'],
        ['code', parsed.code],
        ['redirect_uri', pending.redirectUri],
        ['code_verifier', pending.verifier]
      ]);

      if (!exchanged.scopes.includes('video.upload')) {
        throw new TikTokBridgeError(
          'MISSING_VIDEO_UPLOAD_SCOPE',
          '本次 TikTok 授权未授予 video.upload 权限，无法上传到收件箱，请重新授权并勾选权限。',
          403,
          false
        );
      }

      saveTokens(exchanged);
      return this.getOAuthStatus();
    },

    disconnect() {
      pendingAuth.clear();
      saveTokens(null);
      return this.getOAuthStatus();
    },

    /**
     * Strictly calls `/v2/post/publish/inbox/video/init/` (NEVER direct post!).
     */
    async initInboxUpload(input = {}) {
      const videoSize = Number(input?.videoSize ?? input?.video_size);
      const chunkSize = Number(input?.chunkSize ?? input?.chunk_size);
      const totalChunkCount = Number(input?.totalChunkCount ?? input?.total_chunk_count);
      if (
        !Number.isInteger(videoSize) ||
        videoSize <= 0 ||
        !Number.isInteger(chunkSize) ||
        chunkSize <= 0 ||
        !Number.isInteger(totalChunkCount) ||
        totalChunkCount < 1 ||
        totalChunkCount > 1000
      ) {
        throw new TikTokBridgeError('INVALID_UPLOAD_PLAN', '无效的视频分块上传参数。', 400, false);
      }

      const data = await callTikTokJsonPost('/v2/post/publish/inbox/video/init/', {
        source_info: {
          source: 'FILE_UPLOAD',
          video_size: videoSize,
          chunk_size: chunkSize,
          total_chunk_count: totalChunkCount
        }
      });

      const publishId = typeof data?.publish_id === 'string' ? data.publish_id.trim() : '';
      const uploadUrl = typeof data?.upload_url === 'string' ? data.upload_url.trim() : '';
      if (!publishId || !uploadUrl) {
        throw new TikTokBridgeError('INVALID_INIT_RESPONSE', 'TikTok 收件箱初始化未返回有效的 publish_id 或 upload_url。', 502, false);
      }
      if (!isApprovedUploadUrl(uploadUrl, true)) {
        throw new TikTokBridgeError('UNSAFE_UPLOAD_URL', 'TikTok 返回的上传地址不符合安全协议要求（须为 https://）。', 502, false);
      }
      return {
        publish_id: publishId,
        upload_url: uploadUrl
      };
    },

    async fetchUploadStatus(input = {}) {
      const publishId = String(input?.publishId ?? input?.publish_id ?? '').trim();
      if (!publishId) {
        throw new TikTokBridgeError('MISSING_PUBLISH_ID', '缺少 publish_id，无法查询 TikTok 上传状态。', 400, false);
      }
      const data = await callTikTokJsonPost('/v2/post/publish/status/fetch/', {
        publish_id: publishId
      });
      return {
        publish_id: publishId,
        status: typeof data?.status === 'string' ? data.status : 'UNKNOWN',
        fail_reason: typeof data?.fail_reason === 'string' ? data.fail_reason : null,
        uploaded_bytes: typeof data?.uploaded_bytes === 'number' ? data.uploaded_bytes : null,
        publicaly_available_post_id: Array.isArray(data?.publicaly_available_post_id)
          ? data.publicaly_available_post_id
          : []
      };
    }
  };
}

async function readBody(req, maxBytes = 256 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new TikTokBridgeError('PAYLOAD_TOO_LARGE', '请求体过大', 413, false);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createTikTokBridgeServer({ service, accessToken, log = () => {} }) {
  if (!service) throw new Error('createTikTokBridgeServer requires service');
  if (typeof accessToken !== 'string' || accessToken.length < 16) {
    throw new Error('TIKTOK_BRIDGE_TOKEN must be at least 16 characters');
  }

  return http.createServer(async (req, res) => {
    const startedAt = Date.now();
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    const sendJson = (status, payload) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
      log(status >= 400 ? 'warn' : 'info', 'http.response', {
        method: req.method,
        path: pathname,
        status,
        ms: Date.now() - startedAt
      });
    };

    try {
      if (req.method === 'GET' && pathname === '/health') {
        sendJson(200, { ok: true, service: 'gaochuang-tiktok-upload-bridge', scopes: TIKTOK_REQUIRED_SCOPES });
        return;
      }

      const bearer = extractBearer(req.headers.authorization);
      if (!bearer || !safeEqual(bearer, accessToken)) {
        sendJson(401, { error: { code: 'UNAUTHORIZED', message: '桥接访问令牌无效', retryable: false } });
        return;
      }

      if (req.method === 'GET' && pathname === '/oauth/status') {
        sendJson(200, service.getOAuthStatus());
        return;
      }

      if (req.method !== 'POST') {
        sendJson(404, { error: { code: 'NOT_FOUND', message: '接口不存在', retryable: false } });
        return;
      }

      const raw = await readBody(req);
      let body = {};
      if (raw.trim()) {
        try {
          body = JSON.parse(raw);
        } catch {
          sendJson(400, { error: { code: 'INVALID_JSON', message: '请求体必须为合法 JSON', retryable: false } });
          return;
        }
      }

      if (pathname === '/oauth/start') {
        sendJson(200, service.startOAuth(body));
        return;
      }
      if (pathname === '/oauth/exchange') {
        sendJson(200, await service.exchangeOAuth(body));
        return;
      }
      if (pathname === '/oauth/disconnect') {
        sendJson(200, service.disconnect());
        return;
      }
      if (pathname === '/inbox/init') {
        sendJson(200, await service.initInboxUpload(body));
        return;
      }
      if (pathname === '/inbox/status') {
        sendJson(200, await service.fetchUploadStatus(body));
        return;
      }

      sendJson(404, { error: { code: 'NOT_FOUND', message: '接口不存在', retryable: false } });
    } catch (err) {
      if (err instanceof TikTokBridgeError) {
        sendJson(err.httpStatus, err.toJSON());
        return;
      }
      sendJson(500, {
        error: {
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : '桥接服务内部错误',
          retryable: false
        }
      });
    }
  });
}
