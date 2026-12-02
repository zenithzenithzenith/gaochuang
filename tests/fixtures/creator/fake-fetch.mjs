// 离线假 fetch：替换 globalThis.fetch，按脚本返回固定响应，并记录请求。
// 用于让生产 generatePlatformDrafts 的 llm 失败路径可复现，同时保证测试不发出真实网络请求。

/**
 * @param {Array<object>|((request: { url: string, body: string }) => object)} script
 *   step: { status?: number, json?: unknown, text?: string, throw?: string }
 * @returns {{ calls: object[], restore: () => void }}
 */
export function installFakeFetch(script) {
  const original = globalThis.fetch;
  const calls = [];
  let index = 0;

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    const body = typeof init.body === 'string' ? init.body : '';
    calls.push({
      url,
      method: init.method || 'GET',
      body,
      headers: { ...(init.headers || {}) }
    });

    const step = typeof script === 'function' ? script({ url, body }) : script[index++];
    if (!step) {
      throw new Error(`fake-fetch: 没有为第 ${calls.length} 次请求准备脚本`);
    }
    if (step.throw) {
      throw new Error(step.throw);
    }
    const text = step.text ?? JSON.stringify(step.json ?? {});
    return new Response(text, {
      status: step.status ?? 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  return {
    calls,
    restore() {
      globalThis.fetch = original;
    }
  };
}

export function openAiChatResponse(payload) {
  return {
    json: {
      id: 'chatcmpl-fixture',
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: JSON.stringify(payload) },
          finish_reason: 'stop'
        }
      ]
    }
  };
}
