import type { ModelProtocol } from '../../shared/model-types';

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

export type EndpointResult =
  | { ok: true; baseUrl: string; loopback: boolean }
  | { ok: false; message: string };

/** 回环地址：允许 http 且可无 Key 调用（如本地 Ollama、LM Studio）。 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * 校验并规范化 Base URL。不会自动补 /v1 等版本路径。
 * - 仅允许 http(s)；非回环地址必须 https
 * - 拒绝 userinfo、query、fragment
 * - Gemini 固定使用官方地址，忽略输入
 */
export function normalizeEndpoint(protocol: ModelProtocol, raw: string): EndpointResult {
  if (protocol === 'gemini') {
    return { ok: true, baseUrl: GEMINI_BASE_URL, loopback: false };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: 'Base URL 不能为空' };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, message: 'Base URL 格式无效' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'Base URL 只支持 http 或 https' };
  }
  if (url.username || url.password) {
    return { ok: false, message: 'Base URL 不能包含用户名或密码' };
  }
  if (url.search || url.hash) {
    return { ok: false, message: 'Base URL 不能包含查询参数或片段' };
  }
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol === 'http:' && !loopback) {
    return { ok: false, message: '非本机地址必须使用 HTTPS' };
  }
  const path = url.pathname.replace(/\/+$/, '');
  return { ok: true, baseUrl: `${url.protocol}//${url.host}${path}`, loopback };
}

/** 凭据绑定指纹：Key 只对同协议、同端点有效。 */
export function endpointFingerprint(protocol: ModelProtocol, baseUrl: string): string {
  return `${protocol}\n${baseUrl}`;
}
