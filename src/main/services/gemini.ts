import { requestJson } from './http';
import { ModelCallError } from './model-errors';
import type { AdapterContext, TextRequest, TextResult } from './openai-compatible';

function headers(apiKey: string | null): Record<string, string> {
  const result: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) result['x-goog-api-key'] = apiKey;
  return result;
}

export function buildGeminiBody(req: TextRequest): Record<string, unknown> {
  const parts: Array<Record<string, unknown>> = [{ text: req.user }];
  for (const image of req.images ?? []) {
    parts.push({ inlineData: { mimeType: image.mimeType, data: image.base64 } });
  }
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      maxOutputTokens: req.maxTokens,
      ...(req.json ? { responseMimeType: 'application/json' } : {})
    }
  };
  if (req.system) {
    body.systemInstruction = { parts: [{ text: req.system }] };
  }
  return body;
}

export function parseGeminiResponse(payload: unknown): TextResult {
  const response = payload as {
    candidates?: Array<{ finishReason?: unknown; content?: { parts?: unknown } }>;
    promptFeedback?: { blockReason?: unknown };
  };
  if (response?.promptFeedback?.blockReason) {
    throw new ModelCallError('content_filtered');
  }
  const candidate = response?.candidates?.[0];
  if (!candidate) throw new ModelCallError('invalid_response');
  if (candidate.finishReason === 'SAFETY' || candidate.finishReason === 'BLOCKLIST') {
    throw new ModelCallError('content_filtered');
  }
  const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
  const text = parts
    .map((part) => (part as { text?: unknown })?.text)
    .filter((value): value is string => typeof value === 'string')
    .join('');
  if (!text.trim()) throw new ModelCallError('empty_output');
  return { text };
}

export async function geminiListModels(ctx: AdapterContext): Promise<string[]> {
  const payload = await requestJson(`${ctx.baseUrl}/models`, {
    method: 'GET',
    headers: headers(ctx.apiKey),
    fetchImpl: ctx.fetchImpl,
    timeoutMs: ctx.timeoutMs,
    ...(ctx.signal ? { signal: ctx.signal } : {})
  });
  const models = (payload as { models?: unknown })?.models;
  if (!Array.isArray(models)) throw new ModelCallError('invalid_response');
  return models
    .filter((item) => {
      const methods = (item as { supportedGenerationMethods?: unknown })?.supportedGenerationMethods;
      return !Array.isArray(methods) || methods.includes('generateContent');
    })
    .map((item) => String((item as { name?: unknown })?.name ?? '').replace(/^models\//, ''))
    .filter((id) => id !== '');
}

export async function geminiGenerateText(ctx: AdapterContext, req: TextRequest): Promise<TextResult> {
  const url = `${ctx.baseUrl}/models/${encodeURIComponent(ctx.model)}:generateContent`;
  const payload = await requestJson(url, {
    method: 'POST',
    headers: { ...headers(ctx.apiKey), 'Content-Type': 'application/json' },
    body: buildGeminiBody(req),
    fetchImpl: ctx.fetchImpl,
    timeoutMs: ctx.timeoutMs,
    ...(ctx.signal ? { signal: ctx.signal } : {})
  });
  return parseGeminiResponse(payload);
}
