import { ModelCallError, classifyHttpStatus } from './model-errors';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export interface JsonRequest {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
  fetchImpl: FetchLike;
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * 发送 JSON 请求。
 * - 超时与调用方取消合并为一个 AbortSignal 直达网络层
 * - redirect: 'manual'，遇到重定向直接拒绝，凭据不会被转发到其他地址
 * - 错误只返回固定描述，不包含响应内容
 */
export async function requestJson(url: string, req: JsonRequest): Promise<unknown> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), req.timeoutMs);
  const signals: AbortSignal[] = [timeout.signal];
  if (req.signal) signals.push(req.signal);
  const signal = AbortSignal.any(signals);

  try {
    let response: Response;
    try {
      response = await req.fetchImpl(url, {
        method: req.method,
        headers: req.headers,
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
        redirect: 'manual',
        signal
      });
    } catch (error) {
      throw translateTransportError(error, req.signal, timeout.signal);
    }

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await discard(response);
      throw new ModelCallError('redirect_refused', response.status || undefined);
    }

    const text = await readText(response, req.signal, timeout.signal);
    if (!response.ok) {
      throw classifyHttpStatus(response.status, text);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ModelCallError('invalid_response');
    }
  } finally {
    clearTimeout(timer);
  }
}

async function readText(
  response: Response,
  userSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal
): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > MAX_RESPONSE_BYTES) {
    throw new ModelCallError('invalid_response');
  }
  try {
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      throw new ModelCallError('invalid_response');
    }
    return text;
  } catch (error) {
    if (error instanceof ModelCallError) throw error;
    throw translateTransportError(error, userSignal, timeoutSignal);
  }
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // 忽略：仅用于释放连接
  }
}

export function translateTransportError(
  error: unknown,
  userSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal
): ModelCallError {
  if (error instanceof ModelCallError) return error;
  if (userSignal?.aborted) return new ModelCallError('cancelled');
  if (timeoutSignal.aborted) return new ModelCallError('timeout');
  return new ModelCallError('network');
}
