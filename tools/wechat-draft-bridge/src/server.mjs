/**
 * HTTP 入口。提供两个草稿接口和一个只确认桥接访问令牌的探针：
 *   GET /healthz
 *   POST /drafts/save
 *   POST /drafts/get
 * 其余路径一律 404。所有响应为 JSON，错误只包含固定文案。
 */

import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { BridgeError } from './errors.mjs';
import { DEFAULT_MAX_BODY_BYTES } from './config.mjs';

const ALLOWED_PATHS = new Set(['/drafts/save', '/drafts/get']);

/**
 * 常量时间比较，避免通过响应时间探测令牌。
 * @param {string} provided
 * @param {string} expected
 */
function safeEqual(provided, expected) {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // 仍然做一次比较，避免长度差异形成明显分支
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

function extractBearer(header) {
  if (typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * @param {object} deps
 * @param {{ saveDraft: Function, getDraft: Function }} deps.service
 * @param {string} deps.accessToken
 * @param {number} [deps.maxBodyBytes]
 * @param {(level: string, event: string, fields?: Record<string, unknown>) => void} [deps.log]
 */
export function createDraftBridgeServer({ service, accessToken, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, log = () => {} }) {
  if (!service || typeof service.saveDraft !== 'function' || typeof service.getDraft !== 'function') {
    throw new Error('createDraftBridgeServer 需要 service.saveDraft / service.getDraft');
  }
  if (typeof accessToken !== 'string' || accessToken.length < 16) {
    throw new Error('accessToken 至少 16 个字符');
  }

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const setCommonHeaders = () => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
    };
    const sendJson = (status, payload) => {
      setCommonHeaders();
      const body = JSON.stringify(payload);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(body);
      log(status >= 400 ? 'warn' : 'info', 'http.response', {
        method: req.method,
        path,
        status,
        ms: Date.now() - startedAt
      });
    };

    try {
      const isHealthProbe = req.method === 'GET' && path === '/healthz';
      if (!isHealthProbe && (req.method !== 'POST' || !ALLOWED_PATHS.has(path))) {
        // 未匹配路径不暴露任何路由信息
        sendJson(404, { error: { code: 'INVALID_REQUEST', message: '接口不存在', retryable: false } });
        return;
      }

      const bearer = extractBearer(req.headers.authorization);
      if (!bearer || !safeEqual(bearer, accessToken)) {
        sendJson(401, { error: { code: 'UNAUTHORIZED', message: '访问令牌无效', retryable: false } });
        return;
      }

      if (isHealthProbe) {
        sendJson(200, { ok: true, service: 'gaochuang-wechat-draft-bridge' });
        return;
      }

      const declaredLength = Number(req.headers['content-length'] ?? '0');
      if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
        sendJson(413, { error: { code: 'CONTENT_TOO_LARGE', message: '请求体超过大小上限', retryable: false } });
        req.resume();
        return;
      }

      const raw = await readBody(req, maxBodyBytes);
      let payload;
      try {
        payload = raw.length === 0 ? null : JSON.parse(raw);
      } catch {
        sendJson(400, { error: { code: 'INVALID_REQUEST', message: '请求体必须是合法 JSON', retryable: false } });
        return;
      }

      if (path === '/drafts/save') {
        const result = await service.saveDraft(payload);
        sendJson(200, result);
        return;
      }
      const result = await service.getDraft(payload);
      sendJson(200, result);
    } catch (error) {
      if (error instanceof BridgeError) {
        sendJson(error.httpStatus, error.toJSON());
        return;
      }
      if (error && typeof error === 'object' && typeof error.toBridgeError === 'function') {
        const bridged = error.toBridgeError();
        log('error', 'wechat.api.error', { code: bridged.code, errcode: error.errcode });
        sendJson(bridged.httpStatus, bridged.toJSON());
        return;
      }
      log('error', 'http.unhandled', { path });
      sendJson(500, { error: { code: 'INTERNAL_ERROR', message: '草稿服务内部错误', retryable: false } });
    }
  });

  return server;
}

/**
 * @param {http.IncomingMessage} req
 * @param {number} maxBytes
 */
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      req.removeAllListeners('data');
      req.removeAllListeners('end');
      req.resume();
      reject(error);
    };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new BridgeError('CONTENT_TOO_LARGE', { message: '请求体超过大小上限' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => fail(new BridgeError('INVALID_REQUEST', { message: '读取请求体失败' })));
  });
}