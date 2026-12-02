import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';

import {
  htmlToText,
  isPublicAddress,
  LINK_MAX_TEXT_CHARS,
  nodeLinkTransport,
  readPublicLink
} from '../dist-electron/main/services/link-reader.js';

const servers = [];
test.after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
});

/** 域名解析替身：只返回公开地址，不做真实 DNS 查询。 */
function fakeLookup(table) {
  const seen = [];
  const lookup = async (hostname) => {
    seen.push(hostname);
    const entry = table[hostname];
    if (!entry) throw new Error('ENOTFOUND');
    return entry.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
  return { lookup, seen };
}

/** 网络替身：按 URL 返回预设响应，并记录每一跳的连接地址与请求头。 */
function fakeTransport(routes) {
  const calls = [];
  const transport = async (request) => {
    calls.push({ href: request.url.href, address: request.address, family: request.family, headers: request.headers });
    const route = routes[request.url.href];
    if (!route) throw new Error(`unexpected request ${request.url.href}`);
    if (typeof route === 'function') return route(request);
    return {
      status: route.status ?? 200,
      headers: route.headers ?? { 'content-type': 'text/html; charset=utf-8' },
      body: Readable.from([Buffer.from(route.body ?? '<html><body>正文</body></html>', 'utf8')])
    };
  };
  return { transport, calls };
}

const PUBLIC_TABLE = { 'example.com': ['93.184.216.34'], 'news.example.org': ['93.184.216.40'] };

test('公开 HTML 链接：返回纯文本与标题，连接固定为校验过的地址，无 Cookie', async () => {
  const { lookup } = fakeLookup(PUBLIC_TABLE);
  const { transport, calls } = fakeTransport({
    'https://example.com/post': {
      body: '<html><head><title>稿窗 &amp; 发布</title><style>p{}</style></head><body><script>alert(1)</script><p>第一段&nbsp;内容</p><p>第二段</p></body></html>'
    }
  });
  const result = await readPublicLink('https://example.com/post', { lookup, transport });
  assert.equal(result.ok, true);
  assert.equal(result.url, 'https://example.com/post');
  assert.equal(result.title, '稿窗 & 发布');
  assert.equal(result.text, '第一段 内容\n第二段');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].address, '93.184.216.34');
  assert.equal(calls[0].headers.Cookie, undefined);
  assert.equal(calls[0].headers.cookie, undefined);
  assert.equal(calls[0].headers['Accept-Encoding'], 'identity');
});

test('纯文本链接：原样返回文本', async () => {
  const { lookup } = fakeLookup(PUBLIC_TABLE);
  const { transport } = fakeTransport({
    'https://example.com/a.txt': { headers: { 'content-type': 'text/plain' }, body: '  hello\nworld  ' }
  });
  const result = await readPublicLink('https://example.com/a.txt', { lookup, transport });
  assert.equal(result.ok, true);
  assert.equal(result.text, 'hello\nworld');
});

test('字符集：按响应头或 meta 声明解码', async () => {
  const { lookup } = fakeLookup(PUBLIC_TABLE);
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]); // “中文”的 GBK 编码
  const { transport } = fakeTransport({
    'https://example.com/gbk': () => ({
      status: 200,
      headers: { 'content-type': 'text/html; charset=gbk' },
      body: Readable.from([Buffer.from('<p>'), gbk, Buffer.from('</p>')])
    }),
    'https://example.com/meta': () => ({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: Readable.from([Buffer.from('<meta charset="gbk"><p>'), gbk, Buffer.from('</p>')])
    })
  });
  const byHeader = await readPublicLink('https://example.com/gbk', { lookup, transport });
  assert.equal(byHeader.ok, true);
  assert.equal(byHeader.text, '中文');
  const meta = await readPublicLink('https://example.com/meta', { lookup, transport });
  assert.equal(meta.ok, true);
  assert.equal(meta.text, '中文');
});

test('非公开地址一律拒绝，且不发起请求', async () => {
  const blocked = [
    'http://127.0.0.1/',
    'http://10.1.2.3/',
    'http://169.254.169.254/latest/meta-data/',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://100.64.0.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'http://[64:ff9b::a00:1]/',
    'http://localhost/',
    'http://intranet/',
    'http://printer.local/',
    'http://metadata.google.internal/'
  ];
  for (const url of blocked) {
    const { lookup } = fakeLookup({});
    const { transport, calls } = fakeTransport({});
    const result = await readPublicLink(url, { lookup, transport });
    assert.equal(result.ok, false, url);
    assert.equal(result.error.code, 'BLOCKED_ADDRESS', url);
    assert.equal(calls.length, 0, url);
  }
});

test('域名解析到内网地址、或解析结果混入内网地址时拒绝', async () => {
  const { lookup } = fakeLookup({ 'rebind.example.net': ['10.0.0.5'], 'mixed.example.net': ['93.184.216.34', '192.168.0.9'] });
  const { transport, calls } = fakeTransport({});
  const a = await readPublicLink('https://rebind.example.net/', { lookup, transport });
  const b = await readPublicLink('https://mixed.example.net/', { lookup, transport });
  assert.equal(a.error.code, 'BLOCKED_ADDRESS');
  assert.equal(b.error.code, 'BLOCKED_ADDRESS');
  assert.equal(calls.length, 0);
});

test('非 http(s) 协议、带账号信息、非默认端口与超长链接拒绝', async () => {
  const invalid = [
    'file:///C:/Windows/win.ini',
    'ftp://example.com/a',
    'javascript:alert(1)',
    'https://user:pass@example.com/',
    'https://example.com:8443/',
    'not a url',
    `https://example.com/${'a'.repeat(2100)}`
  ];
  for (const url of invalid) {
    const { lookup } = fakeLookup(PUBLIC_TABLE);
    const { transport, calls } = fakeTransport({});
    const result = await readPublicLink(url, { lookup, transport });
    assert.equal(result.ok, false, url);
    assert.equal(result.error.code, 'INVALID_URL', url);
    assert.equal(calls.length, 0, url);
  }
});

test('重定向：逐跳重新校验并固定地址；重定向到内网被拒绝', async () => {
  const table = { 'example.com': ['93.184.216.34'], 'cdn.example.org': ['93.184.216.50'] };
  const { lookup } = fakeLookup(table);
  const { transport, calls } = fakeTransport({
    'https://example.com/start': { status: 302, headers: { location: '/middle' } },
    'https://example.com/middle': { status: 301, headers: { location: 'https://cdn.example.org/final' } },
    'https://cdn.example.org/final': { body: '<p>终点</p>' }
  });
  const ok = await readPublicLink('https://example.com/start', { lookup, transport });
  assert.equal(ok.ok, true);
  assert.equal(ok.url, 'https://cdn.example.org/final');
  assert.equal(ok.text, '终点');
  assert.deepEqual(
    calls.map((c) => [c.href, c.address]),
    [
      ['https://example.com/start', '93.184.216.34'],
      ['https://example.com/middle', '93.184.216.34'],
      ['https://cdn.example.org/final', '93.184.216.50']
    ]
  );

  const { transport: t2, calls: c2 } = fakeTransport({
    'https://example.com/start': { status: 302, headers: { location: 'http://127.0.0.1/admin' } }
  });
  const blocked = await readPublicLink('https://example.com/start', { lookup, transport: t2 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'BLOCKED_ADDRESS');
  assert.equal(c2.length, 1);
});

test('重定向次数上限与无效重定向', async () => {
  const { lookup } = fakeLookup(PUBLIC_TABLE);
  const loop = fakeTransport({
    'https://example.com/a': { status: 302, headers: { location: '/b' } },
    'https://example.com/b': { status: 302, headers: { location: '/a' } }
  });
  const limited = await readPublicLink('https://example.com/a', { lookup, transport: loop.transport, maxRedirects: 3 });
  assert.equal(limited.error.code, 'REDIRECT_LIMIT');
  assert.equal(loop.calls.length, 4);

  const noLocation = fakeTransport({ 'https://example.com/x': { status: 302, headers: {} } });
  const missing = await readPublicLink('https://example.com/x', { lookup, transport: noLocation.transport });
  assert.equal(missing.error.code, 'REDIRECT_INVALID');

  const badScheme = fakeTransport({ 'https://example.com/y': { status: 307, headers: { location: 'file:///etc/passwd' } } });
  const scheme = await readPublicLink('https://example.com/y', { lookup, transport: badScheme.transport });
  assert.equal(scheme.error.code, 'REDIRECT_INVALID');
  assert.equal(badScheme.calls.length, 1);
});

test('类型、编码、HTTP 状态与大小限制返回稳定错误', async () => {
  const { lookup } = fakeLookup(PUBLIC_TABLE);
  const { transport } = fakeTransport({
    'https://example.com/img': { headers: { 'content-type': 'image/png' }, body: 'x' },
    'https://example.com/gz': { headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' }, body: 'x' },
    'https://example.com/404': { status: 404, body: 'not found' },
    'https://example.com/big-header': { headers: { 'content-type': 'text/plain', 'content-length': '5000000' }, body: 'x' },
    'https://example.com/big-stream': () => {
      const body = Readable.from([Buffer.alloc(600 * 1024), Buffer.alloc(600 * 1024)]);
      return { status: 200, headers: { 'content-type': 'text/plain' }, body };
    }
  });
  const type = await readPublicLink('https://example.com/img', { lookup, transport });
  assert.equal(type.error.code, 'UNSUPPORTED_TYPE');
  const enc = await readPublicLink('https://example.com/gz', { lookup, transport });
  assert.equal(enc.error.code, 'UNSUPPORTED_ENCODING');
  const http404 = await readPublicLink('https://example.com/404', { lookup, transport });
  assert.equal(http404.error.code, 'HTTP_ERROR');
  assert.equal(http404.error.httpStatus, 404);
  assert.doesNotMatch(JSON.stringify(http404), /not found/);
  const header = await readPublicLink('https://example.com/big-header', { lookup, transport });
  assert.equal(header.error.code, 'TOO_LARGE');
  const stream = await readPublicLink('https://example.com/big-stream', { lookup, transport, maxBytes: 1024 * 1024 });
  assert.equal(stream.error.code, 'TOO_LARGE');
});

test('流式超限时提前销毁响应流', async () => {
  const { lookup } = fakeLookup(PUBLIC_TABLE);
  let body;
  const { transport } = fakeTransport({
    'https://example.com/endless': () => {
      body = new Readable({ read() { this.push(Buffer.alloc(64 * 1024)); } });
      return { status: 200, headers: { 'content-type': 'text/plain' }, body };
    }
  });
  const result = await readPublicLink('https://example.com/endless', { lookup, transport, maxBytes: 256 * 1024 });
  assert.equal(result.error.code, 'TOO_LARGE');
  assert.equal(body.destroyed, true);
});

test('超时与取消分别归类；失败结果不含上游内容', async () => {
  const { lookup } = fakeLookup(PUBLIC_TABLE);
  const hang = (request) =>
    new Promise((_resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  const { transport } = fakeTransport({ 'https://example.com/slow': hang });
  const timeout = await readPublicLink('https://example.com/slow', { lookup, transport, timeoutMs: 30 });
  assert.equal(timeout.error.code, 'TIMEOUT');
  assert.equal(timeout.error.retryable, true);

  const controller = new AbortController();
  const pending = readPublicLink('https://example.com/slow', { lookup, transport, signal: controller.signal, timeoutMs: 5000 });
  setTimeout(() => controller.abort(), 20);
  const aborted = await pending;
  assert.equal(aborted.error.code, 'ABORTED');
});

test('DNS 失败返回固定错误', async () => {
  const { lookup } = fakeLookup({});
  const { transport } = fakeTransport({});
  const result = await readPublicLink('https://nowhere.example.invalid/', { lookup, transport });
  assert.equal(result.error.code, 'DNS_FAILED');
  assert.equal(result.error.retryable, true);
});

test('正文过长时截断并标记', async () => {
  const { lookup } = fakeLookup(PUBLIC_TABLE);
  const { transport } = fakeTransport({
    'https://example.com/long': { headers: { 'content-type': 'text/plain' }, body: 'a'.repeat(LINK_MAX_TEXT_CHARS + 50) }
  });
  const result = await readPublicLink('https://example.com/long', { lookup, transport });
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.equal(result.text.length, LINK_MAX_TEXT_CHARS);
});

test('默认传输连接到校验地址而非域名解析结果（本地假服务）', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`host=${req.headers.host} cookie=${req.headers.cookie ?? 'none'}`);
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const controller = new AbortController();
  const response = await nodeLinkTransport({
    url: new URL(`http://pinned.example.test:${port}/page`),
    address: '127.0.0.1',
    family: 4,
    headers: { 'Accept-Encoding': 'identity' },
    signal: controller.signal
  });
  const chunks = [];
  for await (const chunk of response.body) chunks.push(chunk);
  assert.equal(response.status, 200);
  assert.equal(Buffer.concat(chunks).toString('utf8'), `host=pinned.example.test:${port} cookie=none`);
});

test('地址分类：公开与非公开 IPv4 / IPv6', () => {
  for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPublicAddress(address), true, address);
  }
  for (const address of ['0.0.0.0', '127.0.0.1', '10.0.0.1', '172.31.255.255', '192.168.1.1', '169.254.1.1', '224.0.0.1', '::', '::1', 'fc00::1', 'fe80::1', 'ff02::1', '2001:db8::1', '::ffff:10.0.0.1', '2002:7f00:0001::1', 'not-an-ip']) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('htmlToText 去除脚本、样式与注释，并解码实体', () => {
  const text = htmlToText('<!-- x --><style>a{}</style><p>A &lt;b&gt; &#20013; &#x6587;</p><script>bad()</script>');
  assert.equal(text, 'A <b> 中 文');
});
