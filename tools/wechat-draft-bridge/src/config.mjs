/**
 * 配置只从环境变量读取；AppID / AppSecret 只存在于服务端进程内，永不写入磁盘或日志。
 */

import { BridgeError } from './errors.mjs';

export const DEFAULT_API_BASE = 'https://api.weixin.qq.com';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8788;
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024;
export const MIN_TOKEN_LENGTH = 16;

function parsePositiveInt(raw, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const value = Number(String(raw).trim());
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{
 *   appId: string, appSecret: string, accessToken: string,
 *   host: string, port: number, apiBase: string,
 *   timeoutMs: number, maxBodyBytes: number
 * }}
 */
export function loadConfig(env = process.env) {
  const appId = String(env.WECHAT_MP_APPID ?? '').trim();
  const appSecret = String(env.WECHAT_MP_APPSECRET ?? '').trim();
  const accessToken = String(env.WECHAT_DRAFT_BRIDGE_TOKEN ?? '').trim();

  if (!appId || !appSecret) {
    throw new BridgeError('NOT_CONFIGURED', {
      message: '缺少 WECHAT_MP_APPID 或 WECHAT_MP_APPSECRET 环境变量'
    });
  }
  if (accessToken.length < MIN_TOKEN_LENGTH) {
    throw new BridgeError('NOT_CONFIGURED', {
      message: `WECHAT_DRAFT_BRIDGE_TOKEN 至少需要 ${MIN_TOKEN_LENGTH} 个字符`
    });
  }

  const rawApiBase = String(env.WECHAT_DRAFT_BRIDGE_API_BASE ?? '').trim() || DEFAULT_API_BASE;
  let apiBase;
  try {
    const url = new URL(rawApiBase);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    if (url.search || url.hash) throw new Error('query');
    apiBase = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    throw new BridgeError('NOT_CONFIGURED', { message: 'WECHAT_DRAFT_BRIDGE_API_BASE 不是有效的 http(s) 地址' });
  }

  const host = String(env.WECHAT_DRAFT_BRIDGE_HOST ?? '').trim() || DEFAULT_HOST;
  const port = parsePositiveInt(env.WECHAT_DRAFT_BRIDGE_PORT, DEFAULT_PORT, { max: 65535 });
  const timeoutMs = parsePositiveInt(env.WECHAT_DRAFT_BRIDGE_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, { min: 1000 });
  const maxBodyBytes = parsePositiveInt(env.WECHAT_DRAFT_BRIDGE_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES, {
    min: 64 * 1024
  });

  return { appId, appSecret, accessToken, host, port, apiBase, timeoutMs, maxBodyBytes };
}

/**
 * 脱敏日志：只输出固定字段，绝不打印请求体、凭据或 base64。
 * @param {'info' | 'warn' | 'error'} level
 * @param {string} event
 * @param {Record<string, unknown>} [fields]
 */
export function logEvent(level, event, fields = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'number' || typeof value === 'boolean') safe[key] = value;
    else if (typeof value === 'string') safe[key] = value.slice(0, 200);
  }
  const line = `${new Date().toISOString()} ${level} ${event}${Object.keys(safe).length ? ` ${JSON.stringify(safe)}` : ''}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}