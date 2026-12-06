import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Readable } from 'node:stream';

/**
 * 公开链接正文读取。仅用于用户明确指定的公开 HTTP(S) 链接：
 * - 每一跳（含重定向）都重新校验协议、端口、域名解析结果，拒绝内网、回环、链路本地与元数据地址；
 * - 连接时使用校验过的同一地址（不再二次解析），TLS 仍按主机名校验证书；
 * - 无 Cookie、不持久化会话、不自动跟随重定向；有总时限、重定向次数与字节上限；
 * - 只接受 text/plain 与 text/html；失败返回稳定错误码，调用方应保留用户原链接。
 */

export const LINK_READ_TIMEOUT_MS = 15_000;
export const LINK_MAX_REDIRECTS = 3;
export const LINK_MAX_BYTES = 1024 * 1024;
export const LINK_MAX_TEXT_CHARS = 20_000;
const MAX_URL_LENGTH = 2048;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const ALLOWED_TYPES = new Set(['text/plain', 'text/html']);
const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain'];

export type LinkReadErrorCode =
  | 'INVALID_URL'
  | 'BLOCKED_ADDRESS'
  | 'DNS_FAILED'
  | 'REDIRECT_LIMIT'
  | 'REDIRECT_INVALID'
  | 'HTTP_ERROR'
  | 'UNSUPPORTED_TYPE'
  | 'UNSUPPORTED_ENCODING'
  | 'TOO_LARGE'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NETWORK_ERROR';

const ERROR_MESSAGES: Record<LinkReadErrorCode, string> = {
  INVALID_URL: '链接格式无效，仅支持公开的 http 或 https 地址',
  BLOCKED_ADDRESS: '链接指向非公开地址，已拒绝读取',
  DNS_FAILED: '无法解析链接域名',
  REDIRECT_LIMIT: '重定向次数过多，已停止读取',
  REDIRECT_INVALID: '重定向目标无效，已停止读取',
  HTTP_ERROR: '链接返回错误状态，无法读取正文',
  UNSUPPORTED_TYPE: '链接内容不是文本或 HTML，无法读取',
  UNSUPPORTED_ENCODING: '链接内容使用了不支持的压缩编码',
  TOO_LARGE: '链接内容超过大小上限，已停止读取',
  TIMEOUT: '读取链接超时',
  ABORTED: '读取已取消',
  NETWORK_ERROR: '网络错误，无法读取链接正文'
};

const RETRYABLE: Partial<Record<LinkReadErrorCode, true>> = { DNS_FAILED: true, TIMEOUT: true, NETWORK_ERROR: true };

export interface LinkReadError {
  code: LinkReadErrorCode;
  message: string;
  retryable: boolean;
  httpStatus?: number;
}

export type LinkReadResult =
  | { ok: true; url: string; title: string; text: string; truncated: boolean; bytes: number }
  | { ok: false; error: LinkReadError };

export interface PinnedRequest {
  url: URL;
  /** 已通过校验的连接地址；传输层必须连接到此地址。 */
  address: string;
  family: 4 | 6;
  headers: Record<string, string>;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

export type LinkTransport = (request: PinnedRequest) => Promise<TransportResponse>;
export type LinkLookup = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface LinkReaderDeps {
  /** 域名解析；测试注入假实现。 */
  lookup?: LinkLookup;
  /** 网络传输；测试注入网络替身。默认使用固定地址的 node:http(s)。 */
  transport?: LinkTransport;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

class LinkReadFailure extends Error {
  constructor(
    readonly code: LinkReadErrorCode,
    readonly httpStatus?: number
  ) {
    super(code);
  }
}

/** 读取一个公开链接的正文。成功与失败都返回稳定结构，不抛出异常。 */
export async function readPublicLink(input: string, deps: LinkReaderDeps = {}): Promise<LinkReadResult> {
  const lookup = deps.lookup ?? defaultLookup;
  const transport = deps.transport ?? nodeLinkTransport;
  const maxRedirects = deps.maxRedirects ?? LINK_MAX_REDIRECTS;
  const maxBytes = deps.maxBytes ?? LINK_MAX_BYTES;
  const timeoutController = new AbortController();
  const timeoutTimer = setTimeout(
    () => timeoutController.abort(),
    deps.timeoutMs ?? LINK_READ_TIMEOUT_MS
  );
  const timeout = timeoutController.signal;
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;

  try {
    // 超时/取消可能在解析与 DNS 校验期间就已触发；此时不能把已中止的 signal 交给传输层，
    // 否则替身或底层实现可能永远等不到 abort 事件。
    if (signal.aborted) throw new Error('aborted');
    let target = parseHttpUrl(input, 'INVALID_URL');
    for (let redirects = 0; ; redirects += 1) {
      const pinned = await resolvePublicTarget(target, lookup);
      const response = await transport({
        url: pinned.url,
        address: pinned.address,
        family: pinned.family,
        headers: {
          Accept: 'text/html, text/plain;q=0.9',
          'Accept-Encoding': 'identity',
          'User-Agent': 'DeepAI-Creator-LinkReader/1.0'
        },
        signal
      });

      if (REDIRECT_STATUS.has(response.status)) {
        response.body.destroy();
        if (redirects >= maxRedirects) throw new LinkReadFailure('REDIRECT_LIMIT');
        const location = firstHeader(response.headers, 'location');
        if (!location) throw new LinkReadFailure('REDIRECT_INVALID');
        let next: string;
        try {
          next = new URL(location, pinned.url).href;
        } catch {
          throw new LinkReadFailure('REDIRECT_INVALID');
        }
        target = parseHttpUrl(next, 'REDIRECT_INVALID');
        continue;
      }

      if (response.status < 200 || response.status > 299) {
        response.body.destroy();
        throw new LinkReadFailure('HTTP_ERROR', response.status);
      }

      const encoding = (firstHeader(response.headers, 'content-encoding') ?? 'identity').trim().toLowerCase();
      if (encoding !== 'identity' && encoding !== '') {
        response.body.destroy();
        throw new LinkReadFailure('UNSUPPORTED_ENCODING');
      }

      const contentTypeHeader = firstHeader(response.headers, 'content-type') ?? '';
      const mime = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!ALLOWED_TYPES.has(mime)) {
        response.body.destroy();
        throw new LinkReadFailure('UNSUPPORTED_TYPE');
      }

      const declaredLength = Number(firstHeader(response.headers, 'content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        response.body.destroy();
        throw new LinkReadFailure('TOO_LARGE');
      }

      const bytes = await readLimited(response.body, maxBytes, signal);
      const decoded = decodeBody(bytes, contentTypeHeader, mime);
      const title = mime === 'text/html' ? extractTitle(decoded) : '';
      const plain = mime === 'text/html' ? htmlToText(decoded) : decoded.trim();
      const truncated = plain.length > LINK_MAX_TEXT_CHARS;
      return {
        ok: true,
        url: pinned.url.href,
        title,
        text: truncated ? plain.slice(0, LINK_MAX_TEXT_CHARS) : plain,
        truncated,
        bytes: bytes.length
      };
    }
  } catch (error) {
    return failure(error, timeout, deps.signal);
  } finally {
    clearTimeout(timeoutTimer);
  }
}

function failure(error: unknown, timeout: AbortSignal, userSignal?: AbortSignal): LinkReadResult {
  let code: LinkReadErrorCode;
  let httpStatus: number | undefined;
  if (error instanceof LinkReadFailure) {
    code = error.code;
    httpStatus = error.httpStatus;
  } else if (timeout.aborted) {
    code = 'TIMEOUT';
  } else if (userSignal?.aborted) {
    code = 'ABORTED';
  } else {
    code = 'NETWORK_ERROR';
  }
  return {
    ok: false,
    error: {
      code,
      message: ERROR_MESSAGES[code],
      retryable: RETRYABLE[code] === true,
      ...(httpStatus !== undefined ? { httpStatus } : {})
    }
  };
}

function parseHttpUrl(input: string, code: 'INVALID_URL' | 'REDIRECT_INVALID'): URL {
  if (typeof input !== 'string' || input.length > MAX_URL_LENGTH) throw new LinkReadFailure(code);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new LinkReadFailure(code);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new LinkReadFailure(code);
  if (url.username || url.password) throw new LinkReadFailure(code);
  if (url.port !== '' && url.port !== (url.protocol === 'https:' ? '443' : '80')) throw new LinkReadFailure(code);
  if (!url.hostname) throw new LinkReadFailure(code);
  return url;
}

interface PinnedTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

/** 逐跳校验：解析出的所有地址都必须是公开地址，并固定使用第一个地址连接。 */
async function resolvePublicTarget(url: URL, lookup: LinkLookup): Promise<PinnedTarget> {
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  let addresses: Array<{ address: string; family: number }>;
  if (net.isIP(host)) {
    addresses = [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
  } else {
    const name = host.toLowerCase();
    if (!name.includes('.') || name === 'localhost' || BLOCKED_HOSTNAME_SUFFIXES.some((s) => name.endsWith(s))) {
      throw new LinkReadFailure('BLOCKED_ADDRESS');
    }
    try {
      addresses = await lookup(name);
    } catch {
      throw new LinkReadFailure('DNS_FAILED');
    }
  }
  if (addresses.length === 0) throw new LinkReadFailure('DNS_FAILED');
  for (const entry of addresses) {
    if (!isPublicAddress(entry.address)) throw new LinkReadFailure('BLOCKED_ADDRESS');
  }
  const first = addresses[0];
  return { url, address: first.address, family: first.family === 6 ? 6 : 4 };
}

export function isPublicAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const parts = parseIPv4(address);
    return parts !== null && isPublicIPv4(parts);
  }
  const groups = parseIPv6(address);
  if (!groups) return false;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = groups;
  const embedded = () => [h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff];
  // IPv4 映射地址：::ffff:a.b.c.d
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) return isPublicIPv4(embedded());
  // NAT64 well-known prefix 64:ff9b::/96
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return isPublicIPv4(embedded());
  // 6to4 2002::/16
  if (h0 === 0x2002) return isPublicIPv4([h1 >> 8, h1 & 0xff, h2 >> 8, h2 & 0xff]);
  // 只接受全局单播 2000::/3，其中再排除文档、丢弃与协议保留前缀
  if ((h0 & 0xe000) !== 0x2000) return false;
  if (h0 === 0x2001 && h1 === 0x0db8) return false;
  if (h0 === 0x2001 && h1 < 0x0200) return false;
  if (h0 === 0x0100) return false;
  return true;
}

function isPublicIPv4([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 168)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function parseIPv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? numbers : null;
}

function parseIPv6(address: string): number[] | null {
  if (address.includes('%')) return null;
  let text = address.toLowerCase();
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    text = `${text.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  let all: string[];
  if (halves.length === 2) {
    const head = groups(halves[0]);
    const rest = groups(halves[1]);
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    all = [...head, ...new Array<string>(fill).fill('0'), ...rest];
  } else {
    all = groups(halves[0]);
  }
  if (all.length !== 8) return null;
  const numbers = all.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN));
  return numbers.some((n) => Number.isNaN(n)) ? null : numbers;
}

async function defaultLookup(hostname: string): Promise<Array<{ address: string; family: number }>> {
  return dns.promises.lookup(hostname, { all: true, verbatim: true });
}

/** 生产传输：连接固定为已校验地址，禁用连接池，避免同名主机复用旧连接。 */
export const nodeLinkTransport: LinkTransport = (request) =>
  new Promise<TransportResponse>((resolve, reject) => {
    const client = request.url.protocol === 'https:' ? https : http;
    const pinnedLookup = (
      _hostname: string,
      options: { all?: boolean },
      callback: (error: Error | null, address: string | Array<{ address: string; family: number }>, family?: number) => void
    ) => {
      if (options?.all) callback(null, [{ address: request.address, family: request.family }]);
      else callback(null, request.address, request.family);
    };
    const req = client.request(
      request.url,
      {
        method: 'GET',
        headers: request.headers,
        agent: false,
        signal: request.signal,
        lookup: pinnedLookup as unknown as http.RequestOptions['lookup']
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res })
    );
    req.on('error', reject);
    req.end();
  });

function firstHeader(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

async function readLimited(body: Readable, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  const onAbort = () => body.destroy();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for await (const chunk of body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buf.length;
      if (total > maxBytes) throw new LinkReadFailure('TOO_LARGE');
      chunks.push(buf);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    body.destroy();
  }
  return Buffer.concat(chunks, total);
}

function decodeBody(bytes: Buffer, contentType: string, mime: string): string {
  const headerCharset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  const metaCharset =
    mime === 'text/html' && !headerCharset
      ? /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1]
      : undefined;
  const label = headerCharset ?? metaCharset ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function extractTitle(html: string): string {
  const raw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  return decodeEntities(raw.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** 简单 HTML 转纯文本：去脚本与样式，保留段落换行。 */
export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[\s\S]*?<\/head\s*>/gi, ' ')
    .replace(/<title\b[\s\S]*?<\/title\s*>/gi, ' ')
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)\s*>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  return decodeEntities(stripped)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

function decodeEntities(text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}
