import { normalizeEndpoint } from './endpoint';
import type { FetchLike } from './http';

/**
 * 微信公众号草稿服务客户端（主进程侧）。
 *
 * 只连接由账号方部署的草稿服务，不直接持有公众号 AppID / AppSecret：
 * - 远程地址必须是 HTTPS；开发期允许 http 回环地址（127.0.0.1 / localhost / ::1）；
 * - 鉴权使用 `Authorization: Bearer <token>`，令牌只存在配置中，不写日志；
 * - 超时后不自动重试新建，避免在公众号草稿箱产生重复草稿。
 */

export const WECHAT_DRAFT_DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export type WechatDraftErrorCode =
  | 'INVALID_CONFIG'
  | 'INSECURE_ENDPOINT'
  | 'UNAUTHORIZED'
  | 'BAD_REQUEST'
  | 'SERVER_ERROR'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'CANCELLED';

export interface WechatDraftError {
  code: WechatDraftErrorCode;
  message: string;
  retryable: boolean;
  /** 服务端返回的稳定错误码（如有），仅用于界面提示与排查。 */
  serverCode?: string;
  httpStatus?: number;
}

export interface WechatDraftImage {
  id: string;
  mime: string;
  dataBase64: string;
}

export interface WechatDraftSaveInput {
  /** 有值表示更新原草稿，省略表示新建。 */
  mediaId?: string;
  title: string;
  markdown: string;
  coverImageId: string;
  images: WechatDraftImage[];
}

export interface WechatDraftSnapshot {
  mediaId: string;
  title: string;
  contentHtml: string;
  thumbMediaId: string;
}

export interface WechatDraftSaveSuccess extends WechatDraftSnapshot {
  ok: true;
  /** 保存成功但回读失败时为 true，mediaId 仍然有效，需要人工核对。 */
  pendingVerification: boolean;
  /** Explicit submitted evidence of the exact article and cover sent to 微信 API. */
  expectation?: { title: string; contentHash: string; thumbMediaId: string };
  warning?: string;
}

export interface WechatDraftFailure {
  ok: false;
  error: WechatDraftError;
  /** 超时且未携带 mediaId 时：必须先人工检查草稿箱。 */
  manualCheckRequired?: boolean;
  /** 为 true 时禁止界面自动重试新建，避免重复草稿。 */
  autoRetryDisabled?: boolean;
  /** 面向作者的下一步指引。 */
  guidance?: string;
  /** 超时但有 mediaId 时回传，便于继续更新而非新建。 */
  mediaId?: string;
}

export type WechatDraftSaveResult = WechatDraftSaveSuccess | WechatDraftFailure;

export type WechatDraftGetResult =
  | ({ ok: true } & WechatDraftSnapshot)
  | { ok: false; error: WechatDraftError };

export interface WechatDraftClientConfig {
  /** 服务地址，如 https://draft.example.com 或 http://127.0.0.1:8788 */
  baseUrl: string;
  /** 服务访问令牌（Bearer） */
  accessToken: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

export interface WechatDraftClient {
  readonly baseUrl: string;
  probe(): Promise<'authenticated' | 'invalid_token' | 'unreachable' | 'unsupported'>;
  saveDraft(input: WechatDraftSaveInput, options?: { signal?: AbortSignal }): Promise<WechatDraftSaveResult>;
  getDraft(mediaId: string, options?: { signal?: AbortSignal }): Promise<WechatDraftGetResult>;
}

const ERROR_TEXT: Record<WechatDraftErrorCode, { message: string; retryable: boolean }> = {
  INVALID_CONFIG: { message: '草稿服务配置无效：请填写服务地址与访问令牌', retryable: false },
  INSECURE_ENDPOINT: { message: '远程草稿服务必须使用 HTTPS；仅本机回环地址允许 HTTP', retryable: false },
  UNAUTHORIZED: { message: '草稿服务访问令牌无效，请重新配置', retryable: false },
  BAD_REQUEST: { message: '草稿服务拒绝了请求参数', retryable: false },
  SERVER_ERROR: { message: '草稿服务暂时不可用', retryable: true },
  TIMEOUT: { message: '草稿服务请求超时', retryable: true },
  NETWORK_ERROR: { message: '无法连接草稿服务，请检查地址与网络', retryable: true },
  INVALID_RESPONSE: { message: '草稿服务返回了无法识别的数据', retryable: true },
  CANCELLED: { message: '请求已取消', retryable: true }
};

const TIMEOUT_GUIDANCE_NO_MEDIA =
  '请求超时，无法确认草稿是否已创建。请先打开公众号后台草稿箱核对；为避免重复草稿，本次不会自动重试新建。';

export class WechatDraftClientError extends Error {
  readonly info: WechatDraftError;

  constructor(code: WechatDraftErrorCode, extra: Partial<WechatDraftError> = {}) {
    const base = ERROR_TEXT[code];
    super(extra.message ?? base.message);
    this.name = 'WechatDraftClientError';
    this.info = {
      code,
      message: extra.message ?? base.message,
      retryable: extra.retryable ?? base.retryable,
      ...(extra.serverCode ? { serverCode: extra.serverCode } : {}),
      ...(extra.httpStatus !== undefined ? { httpStatus: extra.httpStatus } : {})
    };
  }
}

function toErrorInfo(error: unknown): WechatDraftError {
  if (error instanceof WechatDraftClientError) return error.info;
  return new WechatDraftClientError('INVALID_RESPONSE', { message: '草稿服务返回了无法识别的数据' }).info;
}

function isLoopbackAllowed(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** 校验服务地址：复用模型端点的 HTTPS/回环规则，但仅允许 http(s) 且不带查询参数。 */
export function resolveWechatDraftBaseUrl(raw: string): { ok: true; baseUrl: string; loopback: boolean } | { ok: false; error: WechatDraftError } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return { ok: false, error: new WechatDraftClientError('INVALID_CONFIG').info };
  }
  const normalized = normalizeEndpoint('openai-compatible', trimmed);
  if (!normalized.ok) {
    const insecure = /HTTPS/i.test(normalized.message);
    return {
      ok: false,
      error: new WechatDraftClientError(insecure ? 'INSECURE_ENDPOINT' : 'INVALID_CONFIG', {
        message: insecure ? ERROR_TEXT.INSECURE_ENDPOINT.message : normalized.message
      }).info
    };
  }
  if (!isLoopbackAllowed(normalized.baseUrl)) {
    return { ok: false, error: new WechatDraftClientError('INSECURE_ENDPOINT').info };
  }
  return { ok: true, baseUrl: normalized.baseUrl, loopback: normalized.loopback };
}

/**
 * 创建草稿服务客户端。
 * @param config.baseUrl 服务地址（远程必须 HTTPS，回环允许 HTTP）
 * @param config.accessToken 服务访问令牌
 */
export function createWechatDraftClient(config: WechatDraftClientConfig): WechatDraftClient {
  const endpoint = resolveWechatDraftBaseUrl(config.baseUrl);
  if (!endpoint.ok) throw new WechatDraftClientError(endpoint.error.code, endpoint.error);

  const accessToken = typeof config.accessToken === 'string' ? config.accessToken.trim() : '';
  if (accessToken.length < 16) {
    throw new WechatDraftClientError('INVALID_CONFIG', {
      message: '访问令牌至少需要 16 个字符'
    });
  }
  const baseUrl = endpoint.baseUrl;

  const fetchImpl: FetchLike = config.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs =
    typeof config.timeoutMs === 'number' && Number.isFinite(config.timeoutMs) && config.timeoutMs >= 1000
      ? config.timeoutMs
      : WECHAT_DRAFT_DEFAULT_TIMEOUT_MS;

  async function post<T>(path: string, payload: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signals: AbortSignal[] = [timeout.signal];
    if (signal) signals.push(signal);
    const merged = AbortSignal.any(signals);

    try {
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}${path}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify(payload),
          redirect: 'error',
          credentials: 'omit',
          signal: merged
        });
      } catch (error) {
        if (signal?.aborted) throw new WechatDraftClientError('CANCELLED');
        if (timeout.signal.aborted) throw new WechatDraftClientError('TIMEOUT');
        throw new WechatDraftClientError('NETWORK_ERROR');
      }

      let text: string;
      try {
        text = await readLimitedText(response, merged, timeout.signal, signal);
      } catch (error) {
        if (error instanceof WechatDraftClientError) throw error;
        throw new WechatDraftClientError('INVALID_RESPONSE');
      }

      let parsed: unknown;
      try {
        parsed = text.length === 0 ? null : JSON.parse(text);
      } catch {
        throw new WechatDraftClientError('INVALID_RESPONSE');
      }

      if (!response.ok) {
        const serverError =
          parsed && typeof parsed === 'object' && parsed !== null && 'error' in parsed
            ? (parsed as { error?: { code?: unknown; message?: unknown; retryable?: unknown } }).error
            : undefined;
        const serverCode = typeof serverError?.code === 'string' ? serverError.code : undefined;
        const code: WechatDraftErrorCode =
          response.status === 401 ? 'UNAUTHORIZED' : response.status >= 500 ? 'SERVER_ERROR' : 'BAD_REQUEST';
        throw new WechatDraftClientError(code, {
          // 仅采用服务端固定文案，不接受任意长度内容
          ...(typeof serverError?.message === 'string' ? { message: serverError.message.slice(0, 200) } : {}),
          ...(serverCode ? { serverCode } : {}),
          httpStatus: response.status,
          retryable: typeof serverError?.retryable === 'boolean' ? serverError.retryable : undefined
        } as Partial<WechatDraftError>);
      }

      if (!parsed || typeof parsed !== 'object') {
        throw new WechatDraftClientError('INVALID_RESPONSE');
      }
      return parsed as T;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    baseUrl,

    async probe() {
      const signal = AbortSignal.timeout(3000);
      try {
        const response = await fetchImpl(`${baseUrl}/healthz`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          if (response.status === 401 || response.status === 403) return 'invalid_token';
          if (response.status === 404 || response.status === 405) return 'unsupported';
          return 'unreachable';
        }
        const payload = JSON.parse(await readLimitedText(response, signal, signal, undefined));
        return payload?.ok === true && payload?.service === 'gaochuang-wechat-draft-bridge'
          ? 'authenticated' : 'unsupported';
      } catch {
        return 'unreachable';
      }
    },

    async saveDraft(input, options = {}) {
      const mediaId = typeof input?.mediaId === 'string' && input.mediaId.trim() ? input.mediaId.trim() : undefined;
      const payload: WechatDraftSaveInput = {
        ...(mediaId ? { mediaId } : {}),
        title: input.title,
        markdown: input.markdown,
        coverImageId: input.coverImageId,
        images: Array.isArray(input.images) ? input.images : []
      };

      try {
        const body = await post<Record<string, unknown>>('/drafts/save', payload, options.signal);
        const snapshot = parseSnapshot(body);
        if (!snapshot || body.ok !== true || typeof body.pendingVerification !== 'boolean') {
          throw new WechatDraftClientError('INVALID_RESPONSE');
        }
        return {
          ok: true,
          ...snapshot,
          pendingVerification: body.pendingVerification,
          ...parseSubmissionExpectation(body.expectation),
          ...(typeof body.warning === 'string' ? { warning: body.warning.slice(0, 300) } : {})
        };
      } catch (error) {
        const info = toErrorInfo(error);
        if (info.code === 'TIMEOUT' && !mediaId) {
          return {
            ok: false,
            error: info,
            manualCheckRequired: true,
            autoRetryDisabled: true,
            guidance: TIMEOUT_GUIDANCE_NO_MEDIA
          };
        }
        if (info.code === 'TIMEOUT' && mediaId) {
          return {
            ok: false,
            error: info,
            mediaId,
            manualCheckRequired: false,
            autoRetryDisabled: false,
            guidance: '更新请求超时，草稿可能已被修改。请刷新公众号草稿箱核对后再决定是否重新保存。'
          };
        }
        return { ok: false, error: info };
      }
    },

    async getDraft(mediaId, options = {}) {
      const trimmed = typeof mediaId === 'string' ? mediaId.trim() : '';
      if (!trimmed) {
        return {
          ok: false,
          error: new WechatDraftClientError('BAD_REQUEST', { message: '缺少 mediaId' }).info
        };
      }
      try {
        const body = await post<Record<string, unknown>>('/drafts/get', { mediaId: trimmed }, options.signal);
        const snapshot = parseSnapshot(body);
        if (!snapshot || body.ok !== true) throw new WechatDraftClientError('INVALID_RESPONSE');
        return { ok: true, ...snapshot };
      } catch (error) {
        return { ok: false, error: toErrorInfo(error) };
      }
    }
  };
}

function parseSubmissionExpectation(value: unknown): Pick<WechatDraftSaveSuccess, 'expectation'> {
  if (!value || typeof value !== 'object') return {};
  const { title, contentHash, thumbMediaId } = value as Record<string, unknown>;
  if (typeof title !== 'string' || !title.trim() || typeof contentHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(contentHash) || typeof thumbMediaId !== 'string' || !thumbMediaId.trim()) return {};
  return { expectation: { title, contentHash, thumbMediaId } };
}

function parseSnapshot(body: Record<string, unknown>): WechatDraftSnapshot | null {
  if (typeof body.mediaId !== 'string' || !body.mediaId) return null;
  return {
    mediaId: body.mediaId,
    title: typeof body.title === 'string' ? body.title : '',
    contentHtml: typeof body.contentHtml === 'string' ? body.contentHtml : '',
    thumbMediaId: typeof body.thumbMediaId === 'string' ? body.thumbMediaId : ''
  };
}

async function readLimitedText(
  response: Response,
  mergedSignal: AbortSignal,
  timeoutSignal: AbortSignal,
  userSignal: AbortSignal | undefined
): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new WechatDraftClientError('INVALID_RESPONSE');
  }
  const body = response.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new WechatDraftClientError('INVALID_RESPONSE');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof WechatDraftClientError) throw error;
    if (userSignal?.aborted) throw new WechatDraftClientError('CANCELLED');
    if (timeoutSignal.aborted || mergedSignal.aborted) throw new WechatDraftClientError('TIMEOUT');
    throw new WechatDraftClientError('INVALID_RESPONSE');
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(bytes);
}