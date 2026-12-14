import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { SecretCipher } from './model-store';
import type { FetchLike } from './http';
import {
  computeTikTokChunkPlan,
  getTikTokChunkSpan,
  parseTikTokReceivedBytes,
  resolveTikTokContentType,
  TIKTOK_DEFAULT_CHUNK_BYTES,
  type TikTokAuthStatusView,
  type TikTokBridgeConfigInput,
  type TikTokDeliveryStatus,
  type TikTokStartOAuthResponse,
  type TikTokUploadResponse
} from '../../shared/tiktok';

/**
 * TikTok 桌面端主进程上传客户端（配合 tools/tiktok-upload-bridge 使用）。
 *
 * 关键边界：
 * - 桌面端只保存桥接地址与经 safeStorage 加密的桥接访问令牌，不持有 TikTok client_secret 或用户令牌；
 * - 通过系统浏览器发起 TikTok Login Kit for Desktop 授权（支持回环回调与手动粘贴回调地址）；
 * - 仅走官方收件箱上传流程（video.upload -> /inbox/init -> 直接分块 PUT 官方 upload_url -> /inbox/status）；
 * - 拿到 publish_id 后立刻持久化，超时或不确定时下次优先查询已有 publish_id 状态，避免重复上传；
 * - 只有状态查询返回 SEND_TO_USER_INBOX 才标记「已送达收件箱」。
 */

const CONFIG_FILE = 'tiktok-upload-bridge.json';
const DEFAULT_TIMEOUT_MS = 25_000;
const SESSION_ONLY_NOTICE =
  '系统安全存储不可用：TikTok 桥接访问令牌仅保留本次会话，退出后需重新输入，不会明文落盘。';

interface PersistedTikTokBridgeConfig {
  version: 1;
  baseUrl: string;
  tokenCipher?: string;
  persistent: boolean;
  updatedAt: string;
}

export interface TikTokServiceOptions {
  storageDir: string;
  cipher: SecretCipher | null;
  fetchImpl: FetchLike;
  openExternal: (url: string) => Promise<void> | void;
  onAuthChanged?: (status: TikTokAuthStatusView) => void;
  timeoutMs?: number;
  chunkTimeoutMs?: number;
  statusPollAttempts?: number;
  statusPollIntervalMs?: number;
  preferredChunkBytes?: number;
  allowSmallTestChunk?: boolean;
}

export interface TikTokUploadInput {
  videoPath: string;
  videoAssetId: string | null;
  contentFingerprint?: string;
  canStart?: () => boolean;
  existingStatus?: TikTokDeliveryStatus | null;
  onPersistPublishId?: (info: {
    publishId: string;
    videoAssetId: string | null;
    videoFileFingerprint: string;
  }) => void | Promise<void>;
  preferredChunkBytes?: number;
  allowSmallTestChunk?: boolean;
}

export interface TikTokService {
  getStatus(): Promise<TikTokAuthStatusView>;
  saveConfig(input: TikTokBridgeConfigInput): Promise<TikTokAuthStatusView>;
  disconnect(): Promise<TikTokAuthStatusView>;
  startOAuth(): Promise<TikTokStartOAuthResponse>;
  completeOAuthPaste(pastedRedirectUrl: string): Promise<{
    ok: boolean;
    status: TikTokAuthStatusView;
    message: string;
    error?: string;
  }>;
  uploadToInbox(input: TikTokUploadInput): Promise<TikTokUploadResponse>;
  checkStatus(publishId: string): Promise<TikTokUploadResponse>;
}

function maskToken(token: string): string {
  if (token.length <= 8) return '********';
  return `${token.slice(0, 4)}****${token.slice(-4)}`;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function resolveTikTokBridgeBaseUrl(raw: string): { ok: true; baseUrl: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { ok: false, error: '请填写 TikTok 上传桥接服务地址' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
      return { ok: false, error: '远程 TikTok 桥接服务地址必须使用 https://（仅本机回环地址允许 http://）' };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return { ok: true, baseUrl: `${parsed.origin}${cleanPath}` };
  } catch {
    return { ok: false, error: 'TikTok 桥接服务地址格式无效' };
  }
}

function isApprovedUploadAddress(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && isLoopbackHost(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createTikTokService(options: TikTokServiceOptions): TikTokService {
  const filePath = path.join(options.storageDir, CONFIG_FILE);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const chunkTimeoutMs = options.chunkTimeoutMs ?? Math.max(timeoutMs, 30_000);
  const statusPollAttempts = options.statusPollAttempts ?? 4;
  const statusPollIntervalMs = options.statusPollIntervalMs ?? 300;
  const defaultChunkBytes = options.preferredChunkBytes ?? TIKTOK_DEFAULT_CHUNK_BYTES;
  const defaultAllowSmallTestChunk = Boolean(options.allowSmallTestChunk);

  let state: PersistedTikTokBridgeConfig | null = safeReadJson<PersistedTikTokBridgeConfig>(filePath);
  let memoryToken: string | null = null;
  let authInProgress = false;
  let uploadInProgress = false;
  let pendingSessionId: string | null = null;
  let pendingAuthorizeUrl: string | null = null;
  let activeLoopbackServer: http.Server | null = null;
  let cachedBridgeAuth: {
    authorized: boolean;
    scopes: string[];
    openId: string | null;
    expiresAt: string | null;
  } = {
    authorized: false,
    scopes: [],
    openId: null,
    expiresAt: null
  };
  let lastError: string | null = null;

  function closeLoopbackListener(): void {
    if (activeLoopbackServer) {
      try {
        (activeLoopbackServer as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
        activeLoopbackServer.close();
      } catch {
        // ignore close errors
      }
      activeLoopbackServer = null;
    }
  }

  async function resolveBridgeToken(): Promise<string | null> {
    if (memoryToken) return memoryToken;
    if (!state?.tokenCipher || !options.cipher) return null;
    try {
      const plain = await options.cipher.decrypt(Buffer.from(state.tokenCipher, 'base64'));
      memoryToken = plain;
      return plain;
    } catch {
      return null;
    }
  }

  function writeState(next: PersistedTikTokBridgeConfig | null): void {
    state = next;
    if (next) {
      atomicWriteJson(filePath, next);
    } else if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
  }

  async function bridgeRequest<T>(
    method: 'GET' | 'POST',
    endpointPath: string,
    body?: unknown,
    reqTimeoutMs = timeoutMs
  ): Promise<{ ok: true; data: T } | { ok: false; status: number; code: string; message: string; isTimeout: boolean }> {
    const token = await resolveBridgeToken();
    const baseUrl = state?.baseUrl || null;
    if (!baseUrl || !token) {
      return {
        ok: false,
        status: 0,
        code: 'BRIDGE_NOT_CONFIGURED',
        message: '尚未配置 TikTok 上传桥接服务地址或访问令牌。',
        isTimeout: false
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), reqTimeoutMs);
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      };
      let bodyText: string | undefined;
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        bodyText = JSON.stringify(body);
      }
      const res = await options.fetchImpl(`${baseUrl}${endpointPath}`, {
        method,
        headers,
        ...(bodyText !== undefined ? { body: bodyText } : {}),
        signal: controller.signal
      });
      const text = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        const errObj = parsed?.error && typeof parsed.error === 'object' ? (parsed.error as Record<string, unknown>) : null;
        const code = typeof errObj?.code === 'string' ? errObj.code : `HTTP_${res.status}`;
        const msg = typeof errObj?.message === 'string' ? errObj.message : `桥接服务返回 HTTP ${res.status}`;
        return { ok: false, status: res.status, code, message: msg, isTimeout: false };
      }
      return { ok: true, data: parsed as T };
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === 'AbortError' || /timeout|aborted/i.test(err.message));
      return {
        ok: false,
        status: 0,
        code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: isTimeout
          ? '请求 TikTok 桥接服务超时，请勿重复发起上传，先查询已有任务状态。'
          : `连接 TikTok 桥接服务失败：${err instanceof Error ? err.message : String(err)}`,
        isTimeout
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function buildStatusView(refreshRemote = false): Promise<TikTokAuthStatusView> {
    const token = await resolveBridgeToken();
    const configured = Boolean(state?.baseUrl && token);
    if (configured && refreshRemote) {
      const remote = await bridgeRequest<{
        authorized?: boolean;
        scopes?: string[];
        openId?: string | null;
        expiresAt?: string | null;
      }>('GET', '/oauth/status');
      if (remote.ok) {
        cachedBridgeAuth = {
          authorized: Boolean(remote.data?.authorized),
          scopes: Array.isArray(remote.data?.scopes)
            ? remote.data.scopes.filter((s): s is string => typeof s === 'string')
            : [],
          openId: typeof remote.data?.openId === 'string' ? remote.data.openId : null,
          expiresAt: typeof remote.data?.expiresAt === 'string' ? remote.data.expiresAt : null
        };
        lastError = null;
      } else {
        cachedBridgeAuth = { authorized: false, scopes: [], openId: null, expiresAt: null };
        lastError = remote.message;
      }
    } else if (!configured) {
      cachedBridgeAuth = { authorized: false, scopes: [], openId: null, expiresAt: null };
    }

    return {
      configured,
      authorized: configured && cachedBridgeAuth.authorized,
      baseUrl: state?.baseUrl ?? null,
      ...(token ? { tokenPreview: maskToken(token) } : {}),
      persistent: Boolean(state?.persistent),
      scopes: [...cachedBridgeAuth.scopes],
      openId: cachedBridgeAuth.openId,
      expiresAt: cachedBridgeAuth.expiresAt,
      authInProgress,
      uploadInProgress,
      pendingAuthSessionId: pendingSessionId,
      pendingAuthorizeUrl,
      ...(state && !state.persistent && configured ? { notice: SESSION_ONLY_NOTICE } : {}),
      lastError
    };
  }

  function emitAuth(view: TikTokAuthStatusView): void {
    options.onAuthChanged?.(view);
  }

  function mapStatusFetchResponse(
    publishId: string,
    data: { status?: string; fail_reason?: string | null; uploaded_bytes?: number | null },
    reusedExistingTask = false
  ): TikTokUploadResponse {
    const rawStatus = typeof data.status === 'string' ? data.status.trim() : 'UNKNOWN';
    const failReason = typeof data.fail_reason === 'string' && data.fail_reason.trim() ? data.fail_reason.trim() : null;

    if (rawStatus === 'SEND_TO_USER_INBOX') {
      return {
        ok: true,
        stage: 'sent_to_inbox',
        publishId,
        uploadStatus: rawStatus,
        deliveredToInbox: true,
        reusedExistingTask,
        failReason: null,
        message: reusedExistingTask
          ? `已查询既有任务（${publishId}）：状态 SEND_TO_USER_INBOX，视频已送达收件箱（避免了重复上传）。请在 TikTok 完成文案、封面与发布。`
          : `状态回执 SEND_TO_USER_INBOX：视频已送达收件箱（publish_id: ${publishId}）。请前往 TikTok 完成文案、封面与最终发布。`
      };
    }

    if (rawStatus === 'PROCESSING_UPLOAD' || rawStatus === 'PROCESSING_DOWNLOAD' || rawStatus === 'PUBLISH_COMPLETE') {
      return {
        ok: true,
        stage: 'processing_inbox',
        publishId,
        uploadStatus: rawStatus,
        deliveredToInbox: false,
        reusedExistingTask,
        failReason: null,
        message: `TikTok 正在处理上传任务（publish_id: ${publishId}，当前状态：${rawStatus}），尚未确认送达收件箱；请稍后点击「查询收件箱状态」，不要重复发起上传。`
      };
    }

    if (rawStatus === 'FAILED') {
      return {
        ok: false,
        stage: 'failed',
        publishId,
        uploadStatus: rawStatus,
        deliveredToInbox: false,
        reusedExistingTask,
        failReason,
        message: `TikTok 上传任务失败（publish_id: ${publishId}${failReason ? `，原因：${failReason}` : ''}）。`,
        errorCode: 'TIKTOK_UPLOAD_FAILED'
      };
    }

    return {
      ok: true,
      stage: 'processing_inbox',
      publishId,
      uploadStatus: rawStatus,
      deliveredToInbox: false,
      reusedExistingTask,
      failReason,
      message: `已查询 TikTok 状态（publish_id: ${publishId}，状态：${rawStatus}），尚未收到 SEND_TO_USER_INBOX 回执，暂不标记已送达收件箱。`
    };
  }

  async function queryStatusSingle(publishId: string, reusedExistingTask = false): Promise<TikTokUploadResponse> {
    const res = await bridgeRequest<{
      publish_id?: string;
      status?: string;
      fail_reason?: string | null;
      uploaded_bytes?: number | null;
    }>('POST', '/inbox/status', { publishId });
    if (!res.ok) {
      return {
        ok: false,
        stage: res.isTimeout ? 'timeout_pending_status' : 'processing_inbox',
        publishId,
        uploadStatus: null,
        deliveredToInbox: false,
        reusedExistingTask,
        message: `${res.message}（已保留 publish_id: ${publishId}，请先重新查询状态，不要重复发起上传。）`,
        errorCode: res.code
      };
    }
    return mapStatusFetchResponse(publishId, res.data || {}, reusedExistingTask);
  }

  async function pollInboxStatus(publishId: string): Promise<TikTokUploadResponse> {
    let last: TikTokUploadResponse | null = null;
    for (let attempt = 0; attempt < Math.max(1, statusPollAttempts); attempt += 1) {
      last = await queryStatusSingle(publishId, false);
      if (last.deliveredToInbox || last.stage === 'failed' || last.stage === 'timeout_pending_status') {
        return last;
      }
      if (attempt + 1 < statusPollAttempts) {
        await sleep(statusPollIntervalMs);
      }
    }
    return last!;
  }

  async function tryStartLoopbackCallbackListener(redirectUri: string, sessionId: string): Promise<void> {
    closeLoopbackListener();
    let parsed: URL;
    try {
      parsed = new URL(redirectUri);
      if (parsed.protocol !== 'http:' || !isLoopbackHost(parsed.hostname)) return;
    } catch {
      return;
    }
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port <= 0) return;

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      try {
        const server = http.createServer(async (req, res) => {
          const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
          const code = reqUrl.searchParams.get('code') || '';
          const st = reqUrl.searchParams.get('state') || '';
          const err = reqUrl.searchParams.get('error') || '';
          const errDesc = reqUrl.searchParams.get('error_description') || '';

          if (!code && !err) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
            res.end('Waiting for TikTok OAuth callback...');
            return;
          }

          const exchangeRes = await bridgeRequest('POST', '/oauth/exchange', {
            sessionId,
            code,
            state: st,
            error: err,
            errorDescription: errDesc
          });
          authInProgress = false;
          if (exchangeRes.ok) {
            pendingSessionId = null;
            pendingAuthorizeUrl = null;
            lastError = null;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
            res.end('<html><body style="font-family:sans-serif;padding:32px"><h2>TikTok 授权已完成</h2><p>可以关闭此页面并返回「稿窗」上传视频到收件箱。</p></body></html>');
          } else {
            lastError = exchangeRes.message;
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
            res.end(`<html><body style="font-family:sans-serif;padding:32px"><h2>TikTok 授权未完成</h2><p>${exchangeRes.message}</p></body></html>`);
          }
          closeLoopbackListener();
          emitAuth(await buildStatusView(true));
        });
        server.once('error', () => {
          // Port might already be used or unavailable; manual redirect URL paste remains available!
          closeLoopbackListener();
          done();
        });
        server.listen(port, '127.0.0.1', () => {
          done();
        });
        activeLoopbackServer = server;
      } catch {
        closeLoopbackListener();
        done();
      }
    });
  }

  return {
    getStatus: () => buildStatusView(true),

    async saveConfig(input: TikTokBridgeConfigInput): Promise<TikTokAuthStatusView> {
      const endpoint = resolveTikTokBridgeBaseUrl(input.baseUrl);
      if (!endpoint.ok) {
        throw new Error(endpoint.error);
      }
      const providedToken = (input.accessToken ?? '').trim();
      const existingToken = await resolveBridgeToken();
      const token = providedToken || existingToken || '';
      if (token.length < 16) {
        throw new Error('请填写至少 16 位的 TikTok 桥接访问令牌');
      }

      let tokenCipher: string | undefined;
      let persistent = false;
      if (providedToken) {
        if (options.cipher && (await options.cipher.isAvailable())) {
          try {
            tokenCipher = (await options.cipher.encrypt(token)).toString('base64');
            persistent = true;
          } catch {
            tokenCipher = undefined;
          }
        }
        memoryToken = token;
      } else {
        tokenCipher = state?.tokenCipher;
        persistent = Boolean(state?.persistent && tokenCipher);
      }

      writeState({
        version: 1,
        baseUrl: endpoint.baseUrl,
        tokenCipher,
        persistent,
        updatedAt: new Date().toISOString()
      });

      const view = await buildStatusView(true);
      emitAuth(view);
      return view;
    },

    async disconnect(): Promise<TikTokAuthStatusView> {
      closeLoopbackListener();
      authInProgress = false;
      pendingSessionId = null;
      pendingAuthorizeUrl = null;
      try {
        if (state?.baseUrl && (await resolveBridgeToken())) {
          await bridgeRequest('POST', '/oauth/disconnect', {});
        }
      } catch {
        // best effort remote clear
      }
      writeState(null);
      memoryToken = null;
      cachedBridgeAuth = { authorized: false, scopes: [], openId: null, expiresAt: null };
      lastError = null;
      const view = await buildStatusView(false);
      emitAuth(view);
      return view;
    },

    async startOAuth(): Promise<TikTokStartOAuthResponse> {
      const res = await bridgeRequest<{
        sessionId: string;
        authorizeUrl: string;
        redirectUri: string;
      }>('POST', '/oauth/start', {});
      if (!res.ok) {
        lastError = res.message;
        const status = await buildStatusView(false);
        emitAuth(status);
        return { ok: false, status, message: res.message, error: res.message };
      }

      pendingSessionId = res.data.sessionId;
      pendingAuthorizeUrl = res.data.authorizeUrl;
      authInProgress = true;
      lastError = null;

      if (res.data.redirectUri) {
        await tryStartLoopbackCallbackListener(res.data.redirectUri, res.data.sessionId);
      }

      try {
        await options.openExternal(res.data.authorizeUrl);
      } catch {
        // User can still copy authorizeUrl from status view if needed
      }

      const status = await buildStatusView(false);
      emitAuth(status);
      return {
        ok: true,
        sessionId: res.data.sessionId,
        authorizeUrl: res.data.authorizeUrl,
        status,
        message: '已在系统浏览器打开 TikTok 桌面授权页（仅申请 video.upload 收件箱权限）。授权后将自动回传，或可粘贴完整回调地址完成授权。'
      };
    },

    async completeOAuthPaste(pastedRedirectUrl: string) {
      if (!pendingSessionId) {
        const status = await buildStatusView(false);
        return {
          ok: false,
          status,
          message: '当前没有进行中的 TikTok 授权会话，请先点击「系统浏览器授权」。',
          error: 'NO_PENDING_AUTH'
        };
      }
      const res = await bridgeRequest('POST', '/oauth/exchange', {
        sessionId: pendingSessionId,
        pastedUrl: pastedRedirectUrl
      });
      closeLoopbackListener();
      authInProgress = false;
      if (!res.ok) {
        lastError = res.message;
        const status = await buildStatusView(false);
        emitAuth(status);
        return { ok: false, status, message: res.message, error: res.message };
      }
      pendingSessionId = null;
      pendingAuthorizeUrl = null;
      lastError = null;
      const status = await buildStatusView(true);
      emitAuth(status);
      return {
        ok: true,
        status,
        message: 'TikTok 桌面授权成功（仅授予 video.upload 收件箱权限），现在可以将本地视频上传至 TikTok 收件箱。'
      };
    },

    async checkStatus(publishId: string): Promise<TikTokUploadResponse> {
      const id = String(publishId || '').trim();
      if (!id) {
        return {
          ok: false,
          stage: 'failed',
          publishId: null,
          uploadStatus: null,
          deliveredToInbox: false,
          message: '尚无已记录的 TikTok publish_id，无法查询状态。',
          errorCode: 'MISSING_PUBLISH_ID'
        };
      }
      return queryStatusSingle(id, false);
    },

    async uploadToInbox(input: TikTokUploadInput): Promise<TikTokUploadResponse> {
      if (uploadInProgress) {
        return {
          ok: false,
          stage: 'uploading',
          publishId: input.existingStatus?.publishId ?? null,
          uploadStatus: input.existingStatus?.uploadStatus ?? null,
          deliveredToInbox: false,
          message: '当前已有 TikTok 收件箱上传任务正在进行，已拦住并行请求避免重复上传。',
          errorCode: 'UPLOAD_IN_PROGRESS'
        };
      }

      const resolvedPath = path.resolve(input.videoPath || '');
      if (!input.videoPath || !fs.existsSync(resolvedPath)) {
        return {
          ok: false,
          stage: 'failed',
          publishId: input.existingStatus?.publishId ?? null,
          uploadStatus: null,
          deliveredToInbox: false,
          message: `本地视频文件不存在：${resolvedPath}`,
          errorCode: 'VIDEO_NOT_FOUND'
        };
      }

      let contentType: string;
      let stat: fs.Stats;
      try {
        contentType = resolveTikTokContentType(resolvedPath);
        stat = fs.statSync(resolvedPath);
      } catch (err) {
        return {
          ok: false,
          stage: 'failed',
          publishId: input.existingStatus?.publishId ?? null,
          uploadStatus: null,
          deliveredToInbox: false,
          message: err instanceof Error ? err.message : String(err),
          errorCode: 'INVALID_VIDEO'
        };
      }

      const fingerprint = input.contentFingerprint ?? `${stat.size}:${Math.round(stat.mtimeMs)}`;
      const existing = input.existingStatus;

      uploadInProgress = true;
      emitAuth(await buildStatusView(false));
      try {
        // 关键防重：若上一次上传同一视频已获得 publish_id 且处于超时/处理中，
        // 必须先查询已有 publish_id 状态，绝不重复发起 /inbox/init！
        if (
          existing?.publishId &&
          existing.videoFileFingerprint === fingerprint &&
          (existing.stage === 'timeout_pending_status' ||
            existing.stage === 'processing_inbox' ||
            existing.stage === 'uploading')
        ) {
          return await queryStatusSingle(existing.publishId, true);
        }

        const plan = computeTikTokChunkPlan(stat.size, input.preferredChunkBytes ?? defaultChunkBytes, {
          allowSmallTestChunk: input.allowSmallTestChunk ?? defaultAllowSmallTestChunk
        });

        if (input.canStart && !input.canStart()) {
          return { ok: false, stage: 'failed', publishId: null, uploadStatus: null, deliveredToInbox: false,
            message: '本地视频已变化，未发起上传。', errorCode: 'DRAFT_CHANGED' };
        }
        const initRes = await bridgeRequest<{ publish_id: string; upload_url: string }>('POST', '/inbox/init', {
          videoSize: plan.size,
          chunkSize: plan.chunkSize,
          totalChunkCount: plan.totalChunkCount
        });
        if (!initRes.ok) {
          return {
            ok: false,
            stage: initRes.isTimeout ? 'timeout_pending_status' : 'failed',
            publishId: existing?.publishId ?? null,
            uploadStatus: null,
            deliveredToInbox: false,
            message: initRes.message,
            errorCode: initRes.code
          };
        }

        const publishId = initRes.data.publish_id;
        const uploadUrl = initRes.data.upload_url;
        if (!publishId || !uploadUrl || !isApprovedUploadAddress(uploadUrl)) {
          return {
            ok: false,
            stage: 'failed',
            publishId: publishId || null,
            uploadStatus: null,
            deliveredToInbox: false,
            message: '桥接服务返回的 TikTok 上传地址无效或不安全，已中止分块上传。',
            errorCode: 'UNSAFE_UPLOAD_URL'
          };
        }

        // 拿到 publish_id 后立即持久化，确保后续超时/中断时能查询同一任务，避免重复建单！
        if (input.onPersistPublishId) {
          await input.onPersistPublishId({
            publishId,
            videoAssetId: input.videoAssetId,
            videoFileFingerprint: fingerprint
          });
        }

        // 按官方 Content Posting FILE_UPLOAD 规则逐块直传到获准的官方 upload_url
        const fh = await fs.promises.open(resolvedPath, 'r');
        try {
          let chunkIndex = 0;
          let consecutiveFailures = 0;
          const MAX_CONSECUTIVE_FAILURES = 4;

          while (chunkIndex < plan.totalChunkCount) {
            const { from, to } = getTikTokChunkSpan(plan, chunkIndex);
            const length = to - from;
            const buf = Buffer.allocUnsafe(length);
            const readRes = await fh.read(buf, 0, length, from);
            if (readRes.bytesRead !== length) {
              throw new Error(`读取视频分块失败（期望 ${length} 字节，实际 ${readRes.bytesRead} 字节）`);
            }

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), chunkTimeoutMs);
            let putRes: Response;
            try {
              putRes = await options.fetchImpl(uploadUrl, {
                method: 'PUT',
                headers: {
                  'Content-Type': contentType,
                  'Content-Range': `bytes ${from}-${to - 1}/${plan.size}`
                },
                body: buf,
                signal: controller.signal
              });
            } catch (err) {
              clearTimeout(timer);
              const isTimeout = err instanceof Error && (err.name === 'AbortError' || /timeout|aborted/i.test(err.message));
              if (isTimeout) {
                return {
                  ok: false,
                  stage: 'timeout_pending_status',
                  publishId,
                  uploadStatus: null,
                  deliveredToInbox: false,
                  message: `上传第 ${chunkIndex + 1}/${plan.totalChunkCount} 块超时（已保存 publish_id: ${publishId}）。下次操作将优先查询已有任务状态，避免重复上传。`,
                  errorCode: 'UPLOAD_TIMEOUT'
                };
              }
              consecutiveFailures += 1;
              if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
                return {
                  ok: false,
                  stage: 'timeout_pending_status',
                  publishId,
                  uploadStatus: null,
                  deliveredToInbox: false,
                  message: `分块上传网络中断（${err instanceof Error ? err.message : String(err)}），已保留 publish_id: ${publishId}，请先查询任务状态。`,
                  errorCode: 'UPLOAD_NETWORK_ERROR'
                };
              }
              await sleep(100 * consecutiveFailures);
              continue;
            }
            clearTimeout(timer);

            if (putRes.status === 201 || (putRes.status >= 200 && putRes.status < 300 && chunkIndex + 1 === plan.totalChunkCount)) {
              chunkIndex = plan.totalChunkCount;
              break;
            }
            if (putRes.status === 206 || (putRes.status >= 200 && putRes.status < 300)) {
              chunkIndex += 1;
              consecutiveFailures = 0;
              continue;
            }
            if (putRes.status === 416) {
              const received = parseTikTokReceivedBytes(putRes.headers.get('content-range'));
              consecutiveFailures += 1;
              if (received !== null && consecutiveFailures < MAX_CONSECUTIVE_FAILURES) {
                let resyncIndex = -1;
                for (let idx = 0; idx < plan.totalChunkCount; idx += 1) {
                  if (getTikTokChunkSpan(plan, idx).from === received) {
                    resyncIndex = idx;
                    break;
                  }
                }
                if (resyncIndex >= 0) {
                  chunkIndex = resyncIndex;
                  continue;
                }
              }
              return {
                ok: false,
                stage: 'timeout_pending_status',
                publishId,
                uploadStatus: null,
                deliveredToInbox: false,
                message: `TikTok 上传进度不同步（HTTP 416），已保留 publish_id: ${publishId}，请先查询收件箱状态。`,
                errorCode: 'UPLOAD_RANGE_MISMATCH'
              };
            }
            if (putRes.status >= 500) {
              consecutiveFailures += 1;
              if (consecutiveFailures < MAX_CONSECUTIVE_FAILURES) {
                await sleep(120 * consecutiveFailures);
                continue;
              }
            }
            return {
              ok: false,
              stage: 'failed',
              publishId,
              uploadStatus: null,
              deliveredToInbox: false,
              message: `分块上传被拒绝（HTTP ${putRes.status}，publish_id: ${publishId}）。`,
              errorCode: `UPLOAD_HTTP_${putRes.status}`
            };
          }
        } finally {
          await fh.close();
        }

        // 所有分块上传完成 -> 轮询 status/fetch，只有 SEND_TO_USER_INBOX 才显示「已送达收件箱」
        return await pollInboxStatus(publishId);
      } finally {
        uploadInProgress = false;
        emitAuth(await buildStatusView(false));
      }
    }
  };
}
