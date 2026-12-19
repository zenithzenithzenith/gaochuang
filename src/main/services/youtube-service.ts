import { preparePlainTextDraftForPlatform } from '../../shared/markdown-plain';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type {
  PlatformDraft,
  VideoDraftMedia,
  YouTubeAuthStatus,
  YouTubeDeliveryStatus,
  YouTubeOAuthConfigInput,
  YouTubeUploadResponse
} from '../../shared/types';
import {
  createDefaultYouTubeStatus,
  validateYouTubeDraft,
  type YouTubeVisibility,
  YOUTUBE_LIMITS,
  YOUTUBE_STUDIO_URL
} from '../../shared/video-adapters';
import { formatLocalTimestamp } from '../../shared/project-migration';
import { atomicWriteFileSync } from '../project-disk-store';
import type { FetchLike } from './http';
import { createSafeStorageCipher, type SafeStorageLike, type SecretCipher } from './model-store';

export const YOUTUBE_OAUTH_FILE = 'youtube-oauth.json';
export const YOUTUBE_SECRETS_FILE = 'youtube-secrets.json';
export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
export const YOUTUBE_THUMBNAIL_UPLOAD_ENDPOINT = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';

export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly'
].join(' ');

const DEFAULT_OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;

interface YouTubeStoredMeta {
  version: 1;
  clientId: string;
  hasClientSecret: boolean;
  channelId: string | null;
  channelTitle: string | null;
  channelCustomUrl: string | null;
  expiresAt: string | null;
}

interface YouTubeSecretsPayload {
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
}

interface YouTubeSecretsEnvelope {
  version: 1;
  data: string;
}

export interface YouTubeSdkUploadInput {
  accessToken: string;
  videoPath: string;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: 'private';
}

export interface YouTubeSdkUploadResult {
  ok: boolean;
  videoId?: string;
  errorType?: string;
  message?: string;
  ambiguousTimeout?: boolean;
}

export interface YouTubeChannelInfo {
  channelId: string;
  channelTitle: string;
  channelCustomUrl: string | null;
}

export interface YouTubeServiceDeps {
  settingsDir: string;
  safeStorage: SafeStorageLike | null;
  cipher?: SecretCipher | null;
  fetchImpl?: FetchLike;
  openExternal?: (url: string) => Promise<void>;
  /** Injectable video upload transport (defaults to pinned @simple-post/sdk@1.5.0 YouTubePublisher). */
  uploadVideoViaSdk?: (input: YouTubeSdkUploadInput, signal: AbortSignal) => Promise<YouTubeSdkUploadResult>;
  oauthTimeoutMs?: number;
  uploadTimeoutMs?: number;
  env?: Record<string, string | undefined>;
  onAuthChanged?: (status: YouTubeAuthStatus) => void;
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generatePkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function buildYouTubeStudioVideoUrl(videoId: string): string {
  return `https://studio.youtube.com/video/${encodeURIComponent(videoId)}/edit`;
}

function detectImageMimeType(filePath: string): 'image/jpeg' | 'image/png' | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  return null;
}

function isAmbiguousTransportError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { name?: string; code?: string; message?: string };
  const name = String(rec.name || '');
  const code = String(rec.code || '');
  const msg = String(rec.message || '');
  return (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNABORTED' ||
    code === 'EPIPE' ||
    /timeout|timed out|socket hang up|aborted|network/i.test(msg)
  );
}

/**
 * Default real uploader using pinned `@simple-post/sdk@1.5.0` (`YouTubePublisher.postContent`).
 * Privacy status is strictly locked to `'private'` and thumbnails are NOT passed here so
 * `videoId` and visibility verification are always persisted before optional thumbnail upload.
 */
async function defaultUploadVideoViaSimplePostSdk(
  input: YouTubeSdkUploadInput,
  signal: AbortSignal
): Promise<YouTubeSdkUploadResult> {
  if (signal.aborted) {
    return {
      ok: false,
      ambiguousTimeout: true,
      message: '上传已超时或被中止，请前往 YouTube Studio 核对是否已创建视频。'
    };
  }

  // Lazy-require pinned @simple-post/sdk@1.5.0 so app startup stays fast and offline tests stay lightweight.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sdk = require('@simple-post/sdk') as {
    YouTubePublisher: {
      new (options: Record<string, unknown>): {
        postContent: (content: Record<string, unknown>, options: Record<string, unknown>) => Promise<{
          id?: string;
          error: string;
          message?: string;
        }>;
      };
      validate: (
        content: Record<string, unknown>,
        options: Record<string, unknown>
      ) => { isValid: boolean; errors: Array<{ message: string }> };
    };
  };

  const content = {
    text: input.description,
    media: [
      {
        type: 'video' as const,
        path: input.videoPath,
        title: input.title,
        description: input.description
      }
    ]
  };

  const youtubeOptions = {
    title: input.title,
    description: input.description,
    ...(input.tags.length > 0 ? { tags: input.tags } : {}),
    privacyStatus: 'private' as const,
    selfDeclaredMadeForKids: false,
    credentials: {
      accessToken: input.accessToken
    }
  };

  const precheck = sdk.YouTubePublisher.validate(content, youtubeOptions);
  if (!precheck.isValid) {
    return {
      ok: false,
      errorType: 'INVALID_CONTENT',
      message: precheck.errors.map((e) => e.message).join('；') || 'YouTube 稿件参数校验未通过'
    };
  }

  const publisher = new sdk.YouTubePublisher({
    common: { logLevel: 'warn' },
    youtube: youtubeOptions
  });

  let cleanupAbortListener: () => void = () => {};
  const abortPromise = new Promise<never>((_, reject) => {
    const onAbort = () => {
      const err = new Error('YouTube upload timed out');
      err.name = 'TimeoutError';
      reject(err);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    cleanupAbortListener = () => signal.removeEventListener('abort', onAbort);
  });

  try {
    const res = await Promise.race([
      publisher.postContent(content, { youtube: youtubeOptions }),
      abortPromise
    ]);
    cleanupAbortListener();

    if (res.error === 'NO_ERROR' && res.id) {
      return { ok: true, videoId: res.id };
    }
    return {
      ok: false,
      errorType: res.error,
      message: res.message || 'YouTube 视频上传失败'
    };
  } catch (err) {
    cleanupAbortListener();
    if (isAmbiguousTransportError(err)) {
      return {
        ok: false,
        ambiguousTimeout: true,
        message: err instanceof Error ? err.message : 'YouTube 上传超时或连接中断'
      };
    }
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    };
  }
}

export class YouTubeDesktopService {
  private readonly metaFilePath: string;
  private readonly secretsFilePath: string;
  private readonly cipher: SecretCipher | null;
  private readonly fetchImpl: FetchLike;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly uploadVideoViaSdk: (input: YouTubeSdkUploadInput, signal: AbortSignal) => Promise<YouTubeSdkUploadResult>;
  private readonly oauthTimeoutMs: number;
  private readonly uploadTimeoutMs: number;
  private readonly env: Record<string, string | undefined>;
  private readonly onAuthChanged?: (status: YouTubeAuthStatus) => void;

  private meta: YouTubeStoredMeta;
  private secrets: YouTubeSecretsPayload = {};
  private tokenStorage: YouTubeAuthStatus['tokenStorage'] = 'none';
  private authInProgress = false;
  private activeAuthAbort: (() => void) | null = null;
  private uploadInProgress = false;
  private lastError: string | null = null;
  private loaded = false;

  constructor(deps: YouTubeServiceDeps) {
    const dir = path.resolve(deps.settingsDir);
    fs.mkdirSync(dir, { recursive: true });
    this.metaFilePath = path.join(dir, YOUTUBE_OAUTH_FILE);
    this.secretsFilePath = path.join(dir, YOUTUBE_SECRETS_FILE);
    this.cipher = deps.cipher !== undefined ? deps.cipher : deps.safeStorage ? createSafeStorageCipher(deps.safeStorage) : null;
    this.fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
    this.openExternal = deps.openExternal ?? (async () => {});
    this.uploadVideoViaSdk = deps.uploadVideoViaSdk ?? defaultUploadVideoViaSimplePostSdk;
    this.oauthTimeoutMs = deps.oauthTimeoutMs ?? DEFAULT_OAUTH_TIMEOUT_MS;
    this.uploadTimeoutMs = deps.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
    this.env = deps.env ?? process.env;
    this.onAuthChanged = deps.onAuthChanged;

    this.meta = {
      version: 1,
      clientId: '',
      hasClientSecret: false,
      channelId: null,
      channelTitle: null,
      channelCustomUrl: null,
      expiresAt: null
    };
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;

    try {
      if (fs.existsSync(this.metaFilePath)) {
        const raw = JSON.parse(fs.readFileSync(this.metaFilePath, 'utf8')) as Partial<YouTubeStoredMeta>;
        if (raw && typeof raw === 'object') {
          this.meta = {
            version: 1,
            clientId: typeof raw.clientId === 'string' ? raw.clientId.trim() : '',
            hasClientSecret: Boolean(raw.hasClientSecret),
            channelId: typeof raw.channelId === 'string' ? raw.channelId : null,
            channelTitle: typeof raw.channelTitle === 'string' ? raw.channelTitle : null,
            channelCustomUrl: typeof raw.channelCustomUrl === 'string' ? raw.channelCustomUrl : null,
            expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : null
          };
        }
      }
    } catch {
      // Fallback to defaults
    }

    if (!this.meta.clientId && this.env.GAOCHUANG_YOUTUBE_CLIENT_ID?.trim()) {
      this.meta.clientId = this.env.GAOCHUANG_YOUTUBE_CLIENT_ID.trim();
    }
    if (!this.secrets.clientSecret && this.env.GAOCHUANG_YOUTUBE_CLIENT_SECRET?.trim()) {
      this.secrets.clientSecret = this.env.GAOCHUANG_YOUTUBE_CLIENT_SECRET.trim();
      this.meta.hasClientSecret = true;
    }

    if (this.cipher && fs.existsSync(this.secretsFilePath)) {
      try {
        const available = await this.cipher.isAvailable();
        if (available) {
          const envelope = JSON.parse(fs.readFileSync(this.secretsFilePath, 'utf8')) as Partial<YouTubeSecretsEnvelope>;
          if (envelope && typeof envelope.data === 'string' && envelope.data.length > 0) {
            const decrypted = await this.cipher.decrypt(Buffer.from(envelope.data, 'base64'));
            const parsed = JSON.parse(decrypted) as YouTubeSecretsPayload;
            if (parsed && typeof parsed === 'object') {
              this.secrets = {
                ...(typeof parsed.clientSecret === 'string' ? { clientSecret: parsed.clientSecret } : {}),
                ...(typeof parsed.accessToken === 'string' ? { accessToken: parsed.accessToken } : {}),
                ...(typeof parsed.refreshToken === 'string' ? { refreshToken: parsed.refreshToken } : {})
              };
              if (this.secrets.accessToken || this.secrets.refreshToken) {
                this.tokenStorage = 'safe-storage';
              }
              if (this.secrets.clientSecret) {
                this.meta.hasClientSecret = true;
              }
            }
          }
        }
      } catch {
        this.lastError = '未能解密已保存的 YouTube 令牌，请重新授权。';
      }
    }
  }

  private async persistState(): Promise<void> {
    const cleanMeta: YouTubeStoredMeta = {
      version: 1,
      clientId: this.meta.clientId,
      hasClientSecret: Boolean(this.secrets.clientSecret),
      channelId: this.meta.channelId,
      channelTitle: this.meta.channelTitle,
      channelCustomUrl: this.meta.channelCustomUrl,
      expiresAt: this.meta.expiresAt
    };
    this.meta = cleanMeta;
    atomicWriteFileSync(this.metaFilePath, JSON.stringify(cleanMeta, null, 2));

    const hasAnySecret = Boolean(this.secrets.clientSecret || this.secrets.accessToken || this.secrets.refreshToken);
    if (!hasAnySecret) {
      try {
        if (fs.existsSync(this.secretsFilePath)) fs.unlinkSync(this.secretsFilePath);
      } catch {
        // Ignore cleanup failure
      }
      this.tokenStorage = 'none';
      return;
    }

    if (this.cipher) {
      try {
        const available = await this.cipher.isAvailable();
        if (available) {
          const encrypted = await this.cipher.encrypt(JSON.stringify(this.secrets));
          const envelope: YouTubeSecretsEnvelope = {
            version: 1,
            data: encrypted.toString('base64')
          };
          atomicWriteFileSync(this.secretsFilePath, JSON.stringify(envelope, null, 2));
          this.tokenStorage = this.secrets.accessToken || this.secrets.refreshToken ? 'safe-storage' : 'none';
          return;
        }
      } catch {
        // Fall through to session-only memory storage, NEVER write plaintext secrets to disk!
      }
    }

    this.tokenStorage = this.secrets.accessToken || this.secrets.refreshToken ? 'session-only' : 'none';
  }

  private buildStatus(): YouTubeAuthStatus {
    const hasTokens = Boolean(this.secrets.accessToken || this.secrets.refreshToken);
    return {
      configured: Boolean(this.meta.clientId.trim()),
      authorized: Boolean(this.meta.clientId.trim() && hasTokens),
      clientId: this.meta.clientId,
      hasClientSecret: Boolean(this.secrets.clientSecret || this.meta.hasClientSecret),
      channelId: this.meta.channelId,
      channelTitle: this.meta.channelTitle,
      channelCustomUrl: this.meta.channelCustomUrl,
      tokenStorage: hasTokens ? this.tokenStorage : 'none',
      expiresAt: this.meta.expiresAt,
      authInProgress: this.authInProgress,
      uploadInProgress: this.uploadInProgress,
      lastError: this.lastError
    };
  }

  private emitAuthChanged(): void {
    this.onAuthChanged?.(this.buildStatus());
  }

  async getAuthStatus(): Promise<YouTubeAuthStatus> {
    await this.ensureLoaded();
    return this.buildStatus();
  }

  async saveOAuthConfig(
    input: YouTubeOAuthConfigInput
  ): Promise<{ ok: boolean; status: YouTubeAuthStatus; error?: string }> {
    await this.ensureLoaded();
    const clientId = typeof input?.clientId === 'string' ? input.clientId.trim() : '';
    if (!clientId) {
      return { ok: false, status: this.buildStatus(), error: '请填写 Google 桌面应用 OAuth Client ID。' };
    }
    if (/\s/.test(clientId)) {
      return { ok: false, status: this.buildStatus(), error: 'Client ID 不能包含空白字符。' };
    }

    const clientIdChanged = this.meta.clientId && this.meta.clientId !== clientId;
    this.meta.clientId = clientId;
    if (typeof input.clientSecret === 'string') {
      const trimmedSecret = input.clientSecret.trim();
      if (trimmedSecret) {
        this.secrets.clientSecret = trimmedSecret;
      } else {
        delete this.secrets.clientSecret;
      }
    }
    if (clientIdChanged) {
      delete this.secrets.accessToken;
      delete this.secrets.refreshToken;
      this.meta.channelId = null;
      this.meta.channelTitle = null;
      this.meta.channelCustomUrl = null;
      this.meta.expiresAt = null;
    }

    this.lastError = null;
    await this.persistState();
    this.emitAuthChanged();
    return { ok: true, status: this.buildStatus() };
  }

  async disconnect(): Promise<{ ok: boolean; status: YouTubeAuthStatus }> {
    await this.ensureLoaded();
    this.activeAuthAbort?.();
    delete this.secrets.accessToken;
    delete this.secrets.refreshToken;
    this.meta.channelId = null;
    this.meta.channelTitle = null;
    this.meta.channelCustomUrl = null;
    this.meta.expiresAt = null;
    this.lastError = null;
    await this.persistState();
    this.emitAuthChanged();
    return { ok: true, status: this.buildStatus() };
  }

  private async exchangeAuthCode(
    code: string,
    redirectUri: string,
    codeVerifier: string
  ): Promise<{ accessToken: string; refreshToken?: string; expiresAt: string | null }> {
    const body = new URLSearchParams({
      client_id: this.meta.clientId,
      code,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri
    });
    if (this.secrets.clientSecret) {
      body.set('client_secret', this.secrets.clientSecret);
    }

    const res = await this.fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(20_000)
    });

    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!res.ok || !data.access_token) {
      throw new Error(data.error_description || data.error || `Google OAuth 换取令牌失败 (HTTP ${res.status})`);
    }

    const expiresAt =
      typeof data.expires_in === 'number' && data.expires_in > 0
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;

    return {
      accessToken: data.access_token,
      ...(data.refresh_token ? { refreshToken: data.refresh_token } : {}),
      expiresAt
    };
  }

  private async refreshAccessToken(): Promise<string> {
    if (!this.secrets.refreshToken || !this.meta.clientId) {
      throw new Error('YouTube 授权已过期且缺少刷新令牌，请重新在系统浏览器完成授权。');
    }

    const body = new URLSearchParams({
      client_id: this.meta.clientId,
      refresh_token: this.secrets.refreshToken,
      grant_type: 'refresh_token'
    });
    if (this.secrets.clientSecret) {
      body.set('client_secret', this.secrets.clientSecret);
    }

    const res = await this.fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(20_000)
    });

    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!res.ok || !data.access_token) {
      if (data.error === 'invalid_grant') {
        delete this.secrets.accessToken;
        delete this.secrets.refreshToken;
        this.meta.expiresAt = null;
        await this.persistState();
        this.emitAuthChanged();
        throw new Error('YouTube 授权已失效或被撤销，请重新授权。');
      }
      throw new Error(data.error_description || data.error || `刷新 YouTube 访问令牌失败 (HTTP ${res.status})`);
    }

    this.secrets.accessToken = data.access_token;
    if (data.refresh_token) {
      this.secrets.refreshToken = data.refresh_token;
    }
    this.meta.expiresAt =
      typeof data.expires_in === 'number' && data.expires_in > 0
        ? new Date(Date.now() + data.expires_in * 1000).toISOString()
        : null;
    await this.persistState();
    this.emitAuthChanged();
    return data.access_token;
  }

  private async getValidAccessToken(): Promise<string> {
    await this.ensureLoaded();
    const expiresMs = this.meta.expiresAt ? Date.parse(this.meta.expiresAt) : NaN;
    const isExpiredOrSoon = Number.isFinite(expiresMs) && expiresMs - Date.now() <= TOKEN_REFRESH_MARGIN_MS;

    if (this.secrets.accessToken && !isExpiredOrSoon) {
      return this.secrets.accessToken;
    }
    if (this.secrets.refreshToken) {
      return this.refreshAccessToken();
    }
    if (this.secrets.accessToken) {
      return this.secrets.accessToken;
    }
    throw new Error('尚未完成 YouTube 桌面授权，请先点击「系统浏览器授权」。');
  }

  private async fetchMyChannel(accessToken: string): Promise<YouTubeChannelInfo> {
    const res = await this.fetchImpl(`${YOUTUBE_API_BASE}/channels?part=snippet&mine=true`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000)
    });
    const data = (await res.json().catch(() => ({}))) as {
      items?: Array<{ id?: string; snippet?: { title?: string; customUrl?: string } }>;
      error?: { message?: string };
    };
    if (!res.ok) {
      throw new Error(data.error?.message || `读取 YouTube 频道信息失败 (HTTP ${res.status})`);
    }
    const first = data.items?.[0];
    if (!first?.id) {
      throw new Error('当前 Google 账号尚未创建 YouTube 频道，请先在 YouTube 创建频道后再授权。');
    }
    return {
      channelId: first.id,
      channelTitle: first.snippet?.title || '未命名频道',
      channelCustomUrl: first.snippet?.customUrl || null
    };
  }

  /**
   * Starts Google Desktop OAuth 2.0 loopback PKCE flow in the system browser.
   */
  async startDesktopOAuth(): Promise<{
    ok: boolean;
    status: YouTubeAuthStatus;
    canceled?: boolean;
    error?: string;
  }> {
    await this.ensureLoaded();
    if (!this.meta.clientId.trim()) {
      const error = '请先填写 Google 桌面应用 OAuth Client ID（在 Google Cloud Console 创建桌面应用凭据）。';
      this.lastError = error;
      this.emitAuthChanged();
      return { ok: false, status: this.buildStatus(), error };
    }
    if (this.authInProgress) {
      return { ok: false, status: this.buildStatus(), error: '当前已有正在进行的 YouTube 浏览器授权，请完成或关闭后再试。' };
    }

    this.authInProgress = true;
    this.lastError = null;
    this.emitAuthChanged();

    const { verifier, challenge } = generatePkcePair();
    const expectedState = base64Url(crypto.randomBytes(18));
    let activeServer: http.Server | undefined;
    let boundPort = 0;
    let timeoutHandle: NodeJS.Timeout | null = null;

    try {
      const callbackPromise = new Promise<{ code?: string; error?: string; state?: string }>((resolve, reject) => {
        let settled = false;
        const closeServer = () => {
          try {
            activeServer?.close();
          } catch {
            // ignore
          }
        };
        const finish = (val: { code?: string; error?: string; state?: string }) => {
          if (settled) return;
          settled = true;
          if (timeoutHandle) clearTimeout(timeoutHandle);
          closeServer();
          resolve(val);
        };

        this.activeAuthAbort = () => {
          finish({ error: 'access_denied' });
        };

        const srv = http.createServer((req, res) => {
          const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
          if (reqUrl.pathname !== '/oauth2callback') {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not Found');
            return;
          }

          const code = reqUrl.searchParams.get('code') || undefined;
          const error = reqUrl.searchParams.get('error') || undefined;
          const state = reqUrl.searchParams.get('state') || undefined;

          const okPage = Boolean(code && !error && state === expectedState);
          res.writeHead(okPage ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>稿窗 YouTube 授权</title>` +
              `<body style="font-family:Segoe UI,Microsoft YaHei UI,sans-serif;padding:40px;text-align:center;">` +
              `<h2>${okPage ? 'YouTube 授权已完成，可返回「稿窗」' : 'YouTube 授权未完成，请返回「稿窗」查看原因'}</h2>` +
              `<p style="color:#64748b;">你可以安全关闭此浏览器标签页。</p></body></html>`
          );

          finish({ code, error, state });
        });
        activeServer = srv;

        srv.on('error', (err) => {
          if (!settled) {
            settled = true;
            if (timeoutHandle) clearTimeout(timeoutHandle);
            reject(err);
          }
        });

        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          if (!addr || typeof addr === 'string') {
            reject(new Error('无法启动本地 OAuth 回环监听端口'));
            return;
          }
          boundPort = addr.port;
          const redirectUri = `http://127.0.0.1:${boundPort}/oauth2callback`;
          const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
          authUrl.searchParams.set('client_id', this.meta.clientId);
          authUrl.searchParams.set('redirect_uri', redirectUri);
          authUrl.searchParams.set('response_type', 'code');
          authUrl.searchParams.set('scope', YOUTUBE_OAUTH_SCOPES);
          authUrl.searchParams.set('code_challenge', challenge);
          authUrl.searchParams.set('code_challenge_method', 'S256');
          authUrl.searchParams.set('state', expectedState);
          authUrl.searchParams.set('access_type', 'offline');
          authUrl.searchParams.set('prompt', 'consent');

          timeoutHandle = setTimeout(() => {
            finish({ error: 'oauth_timeout' });
          }, this.oauthTimeoutMs);

          this.openExternal(authUrl.toString()).catch((err) => {
            if (!settled) {
              settled = true;
              if (timeoutHandle) clearTimeout(timeoutHandle);
              closeServer();
              reject(err);
            }
          });
        });
      });

      const callback = await callbackPromise;

      if (callback.error === 'access_denied') {
        const msg = '已取消 YouTube 授权，未保存任何令牌。';
        this.lastError = msg;
        return { ok: false, canceled: true, status: this.buildStatus(), error: msg };
      }
      if (callback.error === 'oauth_timeout') {
        const msg = '等待浏览器完成 YouTube 授权超时，请重试。';
        this.lastError = msg;
        return { ok: false, canceled: true, status: this.buildStatus(), error: msg };
      }
      if (callback.error || !callback.code) {
        const msg = `YouTube 授权失败：${callback.error || '未返回授权码'}`;
        this.lastError = msg;
        return { ok: false, status: this.buildStatus(), error: msg };
      }
      if (callback.state !== expectedState) {
        const msg = 'YouTube 授权回调 state 校验失败，已拒绝本次授权。';
        this.lastError = msg;
        return { ok: false, status: this.buildStatus(), error: msg };
      }

      const redirectUri = `http://127.0.0.1:${boundPort}/oauth2callback`;
      const tokens = await this.exchangeAuthCode(callback.code, redirectUri, verifier);
      const channel = await this.fetchMyChannel(tokens.accessToken);

      this.secrets.accessToken = tokens.accessToken;
      if (tokens.refreshToken) {
        this.secrets.refreshToken = tokens.refreshToken;
      }
      this.meta.expiresAt = tokens.expiresAt;
      this.meta.channelId = channel.channelId;
      this.meta.channelTitle = channel.channelTitle;
      this.meta.channelCustomUrl = channel.channelCustomUrl;
      this.lastError = null;
      await this.persistState();
      return { ok: true, status: this.buildStatus() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      return { ok: false, status: this.buildStatus(), error: msg };
    } finally {
      this.authInProgress = false;
      this.activeAuthAbort = null;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      try {
        activeServer?.close();
      } catch {
        // ignore
      }
      this.emitAuthChanged();
    }
  }

  private async verifyVideoPrivacy(videoId: string, accessToken: string): Promise<YouTubeVisibility | null> {
    try {
      const res = await this.fetchImpl(
        `${YOUTUBE_API_BASE}/videos?part=status&id=${encodeURIComponent(videoId)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(15_000)
        }
      );
      if (!res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as {
        items?: Array<{ id?: string; status?: { privacyStatus?: string } }>;
      };
      const observed = data.items?.find((item) => item.id === videoId)?.status?.privacyStatus;
      return observed === 'private' || observed === 'public' || observed === 'unlisted' ? observed : null;
    } catch {
      return null;
    }
  }

  private async uploadThumbnailOnly(
    videoId: string,
    coverPath: string,
    accessToken: string,
    expectedCoverHash?: string | null,
    allowCoverUpload?: () => Promise<boolean> | boolean
  ): Promise<{ ok: boolean; error?: string }> {
    if (!fs.existsSync(coverPath)) {
      return { ok: false, error: '封面图片文件不存在，请重新选择封面。' };
    }
    const stat = fs.statSync(coverPath);
    if (stat.size > YOUTUBE_LIMITS.maxThumbnailBytes) {
      return { ok: false, error: 'YouTube 自定义封面不能超过 2 MB。' };
    }
    const mime = detectImageMimeType(coverPath);
    if (!mime) {
      return { ok: false, error: 'YouTube 自定义封面仅支持 PNG 或 JPEG 格式。' };
    }

    try {
      const bytes = await fs.promises.readFile(coverPath);
      if (bytes.length > YOUTUBE_LIMITS.maxThumbnailBytes ||
          (expectedCoverHash && crypto.createHash('sha256').update(bytes).digest('hex') !== expectedCoverHash) ||
          (allowCoverUpload && !await allowCoverUpload())) {
        return { ok: false, error: '稿件或素材已变化，未向历史视频提交封面。请在 YouTube Studio 核对。' };
      }
      const url = `${YOUTUBE_THUMBNAIL_UPLOAD_ENDPOINT}?videoId=${encodeURIComponent(videoId)}&uploadType=media`;
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': mime
        },
        body: bytes,
        signal: AbortSignal.timeout(30_000)
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return {
          ok: false,
          error: `封面上传失败（HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}），视频已安全保存为私密，可单独重试封面。`
        };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: `封面上传异常：${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  /**
   * Uploads a local MP4 video to YouTube strictly as `private`.
   * - Enforces explicit author confirmation (`confirmed === true`)
   * - Single-flight lock prevents duplicate concurrent uploads on double-click
   * - Records `videoId` and verifies `private` visibility BEFORE uploading optional cover
   * - On timeout / unknown outcome: stops immediately without auto-retry and points to YouTube Studio
   */
  async uploadPrivateVideo(params: {
    confirmed: boolean;
    draft: PlatformDraft;
    media: VideoDraftMedia;
    canStart?: () => boolean;
    expectedCoverHash?: string | null;
    allowCoverUpload?: () => Promise<boolean> | boolean;
    onStatusUpdate?: (next: YouTubeDeliveryStatus) => Promise<void> | void;
  }): Promise<YouTubeUploadResponse> {
    params = { ...params, draft: preparePlainTextDraftForPlatform('youtube', params.draft) };
    await this.ensureLoaded();

    if (!params.confirmed) {
      return {
        ok: false,
        status: 'invalid_draft',
        message: '请先在确认弹窗中核对频道、标题与「私密」状态后再上传。'
      };
    }

    if (this.uploadInProgress) {
      return {
        ok: false,
        status: 'upload_in_progress',
        message: '当前已有 YouTube 上传任务正在进行，已拦截重复点击，只保留一个上传任务。'
      };
    }

    const validation = validateYouTubeDraft(params.draft, params.media);
    if (!validation.valid || !params.media.videoPath || !fs.existsSync(params.media.videoPath)) {
      return {
        ok: false,
        status: 'invalid_draft',
        message: validation.errors[0] || 'YouTube 稿件或本地视频文件无效。',
        error: validation.errors.join('；')
      };
    }

    this.uploadInProgress = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      this.emitAuthChanged();
      let accessToken: string;
      try {
        accessToken = await this.getValidAccessToken();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, status: 'auth_required', message: msg, error: msg };
      }

      const baseStatus: YouTubeDeliveryStatus = {
        ...createDefaultYouTubeStatus(),
        stage: 'uploading_video',
        channelId: this.meta.channelId,
        channelTitle: this.meta.channelTitle,
        lastSummary: '正在私密上传视频至 YouTube…'
      };
      if (params.canStart && !params.canStart()) return { ok: false, status: 'invalid_draft', message: '稿件已变化，未开始 YouTube 上传。' };
      await params.onStatusUpdate?.(baseStatus);
      if (params.canStart && !params.canStart()) return { ok: false, status: 'invalid_draft', message: '稿件已变化，未开始 YouTube 上传。' };

      const controller = new AbortController();
      timer = setTimeout(() => controller.abort('upload_timeout'), this.uploadTimeoutMs);

      // Main process ALWAYS locks privacyStatus to 'private'
      let uploadRes: YouTubeSdkUploadResult;
      try {
        uploadRes = await this.uploadVideoViaSdk(
          {
            accessToken,
            videoPath: params.media.videoPath,
            title: params.draft.title.replace(/[\r\n]+/g, ' ').trim(),
            description: params.draft.body.trim(),
            tags: Array.isArray(params.draft.topics)
              ? params.draft.topics.map((t) => t.replace(/^#+/, '').trim()).filter(Boolean)
              : [],
            privacyStatus: 'private'
          },
          controller.signal
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        uploadRes = {
          ok: false,
          ambiguousTimeout: controller.signal.aborted || isAmbiguousTransportError(err),
          message: msg
        };
      }

      clearTimeout(timer);

      if (!uploadRes.ok || !uploadRes.videoId) {
        if (uploadRes.ambiguousTimeout || controller.signal.aborted) {
          const timeoutMsg =
            'YouTube 上传超时或网络中断，服务端结果未知。为防止重复上传，已停止自动重试，请前往 YouTube Studio 核对视频是否已创建。';
          await params.onStatusUpdate?.({
            ...baseStatus,
            stage: 'unknown_timeout',
            studioUrl: YOUTUBE_STUDIO_URL,
            lastError: uploadRes.message || timeoutMsg,
            lastSummary: timeoutMsg
          });
          return {
            ok: false,
            status: 'unknown_timeout',
            studioUrl: YOUTUBE_STUDIO_URL,
            channelId: this.meta.channelId,
            channelTitle: this.meta.channelTitle,
            message: timeoutMsg,
            error: uploadRes.message || timeoutMsg
          };
        }

        const failMsg = uploadRes.message || 'YouTube 视频上传失败。';
        await params.onStatusUpdate?.({
          ...baseStatus,
          stage: 'failed',
          lastError: failMsg,
          lastSummary: failMsg
        });
        return {
          ok: false,
          status: 'failed',
          channelId: this.meta.channelId,
          channelTitle: this.meta.channelTitle,
          message: failMsg,
          error: failMsg
        };
      }

      const videoId = uploadRes.videoId;
      const studioUrl = buildYouTubeStudioVideoUrl(videoId);
      const receipt = {
        ...baseStatus,
        stage: 'uploaded_visibility_unverified' as const,
        videoId,
        studioUrl,
        uploadedAt: formatLocalTimestamp(),
        lastSummary: `已取得视频 ID（${videoId}），正在核对可见性。`
      };
      await params.onStatusUpdate?.(receipt);
      return await this.finishUploadReceipt(receipt, accessToken, params.media.coverPath, params.onStatusUpdate, params.expectedCoverHash, params.allowCoverUpload);
    } finally {
      clearTimeout(timer);
      this.uploadInProgress = false;
      this.emitAuthChanged();
    }
  }

  private async finishUploadReceipt(
    receipt: YouTubeDeliveryStatus & { videoId: string; studioUrl: string },
    accessToken: string,
    coverPath: string | null,
    onStatusUpdate: ((next: YouTubeDeliveryStatus) => Promise<void> | void) | undefined,
    expectedCoverHash?: string | null,
    allowCoverUpload?: () => Promise<boolean> | boolean
  ): Promise<YouTubeUploadResponse> {
    const { videoId, studioUrl, channelId, channelTitle } = receipt;
    const privacyStatus = await this.verifyVideoPrivacy(videoId, accessToken);
    const privacyVerified = privacyStatus === 'private';
    const confirmed = { ...receipt, privacyStatus, privacyVerified };
    const result = { ok: true, videoId, studioUrl, channelId, channelTitle, privacyStatus, privacyVerified };

    if (!privacyVerified) {
      const stage = 'uploaded_visibility_unverified';
      const message = privacyStatus
        ? `视频已上传（ID：${videoId}），平台返回的可见性为 ${privacyStatus}。请在 YouTube Studio 检查。`
        : `视频已上传（ID：${videoId}），私密状态尚未核实。请在 YouTube Studio 检查。`;
      await onStatusUpdate?.({ ...confirmed, stage, lastSummary: message });
      return { ...result, status: stage, message };
    }

    let thumbnailApplied = receipt.thumbnailApplied;
    let thumbnailError: string | null = null;
    if (coverPath) {
      await onStatusUpdate?.({
        ...confirmed,
        stage: 'uploading_thumbnail',
        thumbnailError: null,
        lastSummary: `正在为已上传视频（${videoId}）应用封面…`
      });
      const stillEligible = allowCoverUpload
        ? async () => await allowCoverUpload() && Boolean(channelId && channelId === this.meta.channelId)
        : undefined;
      const thumbRes = await this.uploadThumbnailOnly(videoId, coverPath, accessToken, expectedCoverHash, stillEligible);
      thumbnailApplied = thumbRes.ok;
      thumbnailError = thumbRes.ok ? null : thumbRes.error || '封面上传失败';
    }

    const stage = thumbnailError ? 'uploaded_cover_failed' : 'uploaded_private';
    const message = thumbnailError
      ? `已私密上传（ID：${videoId}），封面上传失败：${thumbnailError}。可以仅重试封面。`
      : `已私密上传（ID：${videoId}${thumbnailApplied ? '，已应用封面' : ''}）。`;
    await onStatusUpdate?.({ ...confirmed, stage, thumbnailApplied, thumbnailError, lastSummary: message });
    return { ...result, status: stage, thumbnailApplied, thumbnailError: thumbnailError ?? undefined, message };
  }

  /**
   * Retries ONLY custom thumbnail upload for an already-recorded `videoId`.
   * NEVER re-uploads the video!
   */
  async retryThumbnailForVideo(params: {
    currentStatus: YouTubeDeliveryStatus;
    coverPath: string | null;
    expectedCoverHash?: string | null;
    allowCoverUpload?: () => Promise<boolean> | boolean;
    onStatusUpdate?: (next: YouTubeDeliveryStatus) => Promise<void> | void;
  }): Promise<YouTubeUploadResponse> {
    await this.ensureLoaded();

    if (this.uploadInProgress) {
      return {
        ok: false,
        status: 'upload_in_progress',
        message: '当前已有 YouTube 上传任务正在进行，请稍候。'
      };
    }

    const videoId = params.currentStatus.videoId;
    if (!videoId) {
      return {
        ok: false,
        status: 'invalid_draft',
        message: '当前没有已上传的 YouTube 视频 ID，无法仅重试封面。'
      };
    }
    if (!params.coverPath) {
      return {
        ok: false,
        status: 'invalid_draft',
        message: '请先选择自定义封面图片（PNG / JPEG，≤ 2 MB）。'
      };
    }

    this.uploadInProgress = true;
    try {
      this.emitAuthChanged();
      let accessToken: string;
      try {
        accessToken = await this.getValidAccessToken();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, status: 'auth_required', message: msg, error: msg };
      }
      if (params.allowCoverUpload && (!params.currentStatus.channelId || params.currentStatus.channelId !== this.meta.channelId)) {
        return { ok: false, status: 'auth_required', message: '当前授权频道与原上传频道不同。未向历史视频提交封面。' };
      }
      const receipt = {
        ...params.currentStatus,
        videoId,
        studioUrl: buildYouTubeStudioVideoUrl(videoId)
      };
      const result = await this.finishUploadReceipt(receipt, accessToken, params.coverPath, params.onStatusUpdate, params.expectedCoverHash, params.allowCoverUpload);
      return { ...result, ok: result.status === 'uploaded_private' };
    } finally {
      this.uploadInProgress = false;
      this.emitAuthChanged();
    }
  }
}
