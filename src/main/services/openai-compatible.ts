import { requestJson, type FetchLike } from './http';
import { ModelCallError } from './model-errors';

export interface AdapterContext {
  baseUrl: string;
  apiKey: string | null;
  model: string;
  fetchImpl: FetchLike;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface InlineImage {
  mimeType: string;
  base64: string;
}

export interface TextRequest {
  system?: string;
  user: string;
  images?: InlineImage[];
  maxTokens: number;
  /** 部分兼容端点只认其中一个参数名，连接测试时会自动切换重试一次。 */
  tokenParam?: 'max_tokens' | 'max_completion_tokens';
  /** 仅为明确支持该参数的官方模型设置。 */
  reasoningEffort?: 'low';
  /** 仅 Gemini 使用：要求 JSON 输出。 */
  json?: boolean;
}

export interface TextResult {
  text: string;
}

function authHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

/** 构造 Chat Completions 请求体。图片以 data URL 形式内联。 */
export function buildChatBody(model: string, req: TextRequest): Record<string, unknown> {
  const messages: Array<Record<string, unknown>> = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  if (req.images && req.images.length > 0) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: req.user },
        ...req.images.map((image) => ({
          type: 'image_url',
          image_url: { url: `data:${image.mimeType};base64,${image.base64}` }
        }))
      ]
    });
  } else {
    messages.push({ role: 'user', content: req.user });
  }
  return {
    model,
    messages,
    [req.tokenParam ?? 'max_tokens']: req.maxTokens,
    ...(req.reasoningEffort ? { reasoning_effort: req.reasoningEffort } : {}),
    stream: false
  };
}

/**
 * 解析 Chat Completions 响应。兼容 content 为字符串或
 * [{type:'text',text}] 数组；忽略 reasoning_content 等非正文字段。
 */
export function parseChatResponse(payload: unknown): TextResult {
  const choices = (payload as { choices?: unknown })?.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ModelCallError('invalid_response');
  }
  const choice = choices[0] as { finish_reason?: unknown; message?: { content?: unknown } };
  if (choice.finish_reason === 'content_filter') {
    throw new ModelCallError('content_filtered');
  }
  const content = choice.message?.content;
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .filter((part): part is { type: string; text: string } => {
        const candidate = part as { type?: unknown; text?: unknown };
        return candidate?.type === 'text' && typeof candidate.text === 'string';
      })
      .map((part) => part.text)
      .join('');
  }
  if (!text.trim()) {
    throw new ModelCallError('empty_output', undefined, false, choice.finish_reason === 'length');
  }
  return { text };
}

export async function openAiListModels(ctx: AdapterContext): Promise<string[]> {
  const payload = await requestJson(`${ctx.baseUrl}/models`, {
    method: 'GET',
    headers: authHeaders(ctx.apiKey),
    fetchImpl: ctx.fetchImpl,
    timeoutMs: ctx.timeoutMs,
    ...(ctx.signal ? { signal: ctx.signal } : {})
  });
  const data = (payload as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new ModelCallError('invalid_response');
  return data
    .map((item) => (item as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === 'string' && id.trim() !== '');
}

export async function openAiGenerateText(ctx: AdapterContext, req: TextRequest): Promise<TextResult> {
  const payload = await requestJson(`${ctx.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { ...authHeaders(ctx.apiKey), 'Content-Type': 'application/json' },
    body: buildChatBody(ctx.model, req),
    fetchImpl: ctx.fetchImpl,
    timeoutMs: ctx.timeoutMs,
    ...(ctx.signal ? { signal: ctx.signal } : {})
  });
  return parseChatResponse(payload);
}
