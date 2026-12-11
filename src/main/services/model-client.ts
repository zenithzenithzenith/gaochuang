import type {
  ConnectionRuntime,
  ConnectionTestResult,
  ModelDiscoveryResult,
  ModelErrorInfo
} from '../../shared/model-types';
import { geminiGenerateText, geminiListModels } from './gemini';
import type { FetchLike } from './http';
import { ModelCallError } from './model-errors';
import { isLoopbackHost, normalizeEndpoint } from './endpoint';
import {
  openAiGenerateText,
  openAiListModels,
  type AdapterContext,
  type TextRequest,
  type TextResult
} from './openai-compatible';

export const DISCOVERY_TIMEOUT_MS = 20_000;
export const TEST_TIMEOUT_MS = 20_000;
export const GENERATE_TIMEOUT_MS = 45_000;

// Match only the official origins and published Chat Completions base paths.
export function isOfficialGlmReasoningConnection(runtime: ConnectionRuntime): boolean {
  if (runtime.protocol !== 'openai-compatible' || !/^glm-(?:5\.3(?:-flashx?)?|5\.4)$/i.test(runtime.model.trim())) return false;
  const endpoint = normalizeEndpoint(runtime.protocol, runtime.baseUrl);
  if (!endpoint.ok) return false;
  const url = new URL(endpoint.baseUrl);
  return ['https://open.bigmodel.cn', 'https://api.z.ai'].includes(url.origin) &&
    /^\/api\/(?:coding\/)?paas\/v4$/.test(url.pathname);
}

const defaultFetch: FetchLike = (url, init) => fetch(url, init);

export interface ClientOptions {
  /** 测试注入；默认使用 Node 全局 fetch。生产环境应注入 Electron net.fetch。 */
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function toModelErrorInfo(error: unknown): ModelErrorInfo {
  if (error instanceof ModelCallError) return error.info;
  return new ModelCallError('network').info;
}

/** 非回环地址必须提供 Key；回环地址（如本地 Ollama）可无 Key。 */
export function needsApiKey(protocol: ConnectionRuntime['protocol'], baseUrl: string): boolean {
  if (protocol === 'gemini') return true;
  try {
    return !isLoopbackHost(new URL(baseUrl).hostname);
  } catch {
    return true;
  }
}

function buildContext(runtime: ConnectionRuntime, opts: ClientOptions, timeoutMs: number): AdapterContext {
  const endpoint = normalizeEndpoint(runtime.protocol, runtime.baseUrl);
  if (!endpoint.ok) {
    throw new ModelCallError(/HTTPS/.test(endpoint.message) ? 'tls_required' : 'invalid_config');
  }
  if (needsApiKey(runtime.protocol, endpoint.baseUrl) && !runtime.apiKey) {
    throw new ModelCallError('key_missing');
  }
  return {
    baseUrl: endpoint.baseUrl,
    apiKey: runtime.apiKey,
    model: runtime.model,
    fetchImpl: opts.fetchImpl ?? defaultFetch,
    timeoutMs,
    ...(opts.signal ? { signal: opts.signal } : {})
  };
}

/** 拉取模型列表。失败时返回错误，调用方可改用手填模型名。 */
export async function discoverModels(
  runtime: ConnectionRuntime,
  opts: ClientOptions = {}
): Promise<ModelDiscoveryResult> {
  try {
    const ctx = buildContext(runtime, opts, opts.timeoutMs ?? DISCOVERY_TIMEOUT_MS);
    const ids =
      runtime.protocol === 'gemini' ? await geminiListModels(ctx) : await openAiListModels(ctx);
    return { ok: true, models: [...new Set(ids)] };
  } catch (error) {
    return { ok: false, models: [], error: toModelErrorInfo(error) };
  }
}

/** 发送一次文本请求。失败时抛出 ModelCallError（内部使用）。 */
export async function generateText(
  runtime: ConnectionRuntime,
  req: TextRequest,
  opts: ClientOptions = {}
): Promise<TextResult> {
  const ctx = buildContext(runtime, opts, opts.timeoutMs ?? GENERATE_TIMEOUT_MS);
  return runtime.protocol === 'gemini'
    ? geminiGenerateText(ctx, req)
    : openAiGenerateText(ctx, req);
}

/**
 * 连接测试：真实发送一条最小文本请求。
 * OpenAI 兼容端点若拒绝 max_tokens，会改用 max_completion_tokens 重试一次。
 * 返回的 sample 仅供界面展示，调用方不应写入 lastTest。
 */
export async function testConnection(
  runtime: ConnectionRuntime,
  opts: ClientOptions = {}
): Promise<ConnectionTestResult> {
  const startedAt = Date.now();
  const testedAt = new Date(startedAt).toISOString();
  const base = { model: runtime.model, testedAt };
  if (!runtime.model.trim()) {
    return {
      ok: false,
      ...base,
      latencyMs: 0,
      attempts: 0,
      error: { kind: 'invalid_config', message: '请先选择或填写模型名', retryable: false }
    };
  }

  const officialGlm = isOfficialGlmReasoningConnection(runtime);
  const initialBudget = officialGlm ? 1024 : 16;
  const request = (tokenParam: TextRequest['tokenParam'], maxTokens: number): TextRequest => ({
    system: 'You are a connectivity check. Reply with exactly: OK',
    user: 'Reply with exactly: OK',
    maxTokens,
    ...(officialGlm ? { reasoningEffort: 'low' as const } : {}),
    ...(tokenParam ? { tokenParam } : {})
  });
  const timeoutMs = opts.timeoutMs ?? (officialGlm ? 35_000 : TEST_TIMEOUT_MS);
  let attempts = 0;
  const send = (tokenParam?: TextRequest['tokenParam'], budget = initialBudget) => {
    attempts += 1;
    const remaining = officialGlm ? Math.max(1, timeoutMs - (Date.now() - startedAt)) : timeoutMs;
    return generateText(runtime, request(tokenParam, budget), { ...opts, timeoutMs: remaining });
  };

  try {
    let result: TextResult;
    try {
      result = await send(runtime.protocol === 'openai-compatible' ? 'max_tokens' : undefined);
    } catch (error) {
      if (officialGlm && error instanceof ModelCallError && error.info.kind === 'empty_output' &&
          error.outputLimitHit && !opts.signal?.aborted && Date.now() - startedAt < timeoutMs) {
        result = await send('max_tokens', 4096);
      } else if (
        runtime.protocol === 'openai-compatible' &&
        error instanceof ModelCallError &&
        error.info.kind === 'bad_request' &&
        error.tokenParamHint
      ) {
        result = await send('max_completion_tokens');
      } else {
        throw error;
      }
    }
    return {
      ok: true,
      ...base,
      latencyMs: Date.now() - startedAt,
      attempts,
      sample: result.text.trim().slice(0, 80)
    };
  } catch (error) {
    return {
      ok: false,
      ...base,
      latencyMs: Date.now() - startedAt,
      attempts,
      error: toModelErrorInfo(error)
    };
  }
}
