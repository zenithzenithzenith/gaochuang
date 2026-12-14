// 微信公众号草稿服务（tools/wechat-draft-bridge）与桌面客户端（src/main/services/wechat-draft-client.ts）
// 全部离线：用本地模拟微信 API 覆盖新建、更新、正文图、封面、回读、权限错误、超时、脱敏与安全渲染。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FAKE_APPID,
  FAKE_APPSECRET,
  FAKE_TOKEN,
  TINY_JPEG_BASE64,
  TINY_PNG_BASE64,
  startFakeWechatApi
} from './fixtures/wechat/fake-wechat-api.mjs';
import { createBridge } from '../tools/wechat-draft-bridge/src/index.mjs';
import { renderMarkdown, resolveImagePlaceholders, countChars, LIMITS } from '../tools/wechat-draft-bridge/src/markdown.mjs';
import { WechatApi } from '../tools/wechat-draft-bridge/src/wechat-api.mjs';
import { createWechatDraftClient, resolveWechatDraftBaseUrl } from '../dist-electron/main/services/wechat-draft-client.js';

const CLIENT_TOKEN = 'test-bridge-token-0123456789';

function makeEnv(apiBase, overrides = {}) {
  return {
    WECHAT_MP_APPID: FAKE_APPID,
    WECHAT_MP_APPSECRET: FAKE_APPSECRET,
    WECHAT_DRAFT_BRIDGE_TOKEN: CLIENT_TOKEN,
    WECHAT_DRAFT_BRIDGE_API_BASE: apiBase,
    WECHAT_DRAFT_BRIDGE_TIMEOUT_MS: '8000',
    ...overrides
  };
}

async function startBridge(apiBase, overrides = {}) {
  const bridge = createBridge({ env: makeEnv(apiBase, overrides), fetchImpl: fetch });
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const { port } = bridge.server.address();
  return {
    bridge,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => bridge.server.close(() => resolve()))
  };
}

async function postJson(baseUrl, path, body, token = CLIENT_TOKEN) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const ARTICLE = {
  title: '草稿桥接联调',
  markdown: [
    '# 一级标题',
    '',
    '正文第一段，带 **加粗** 与 [外链](https://example.com/a)。',
    '',
    '![示意图](image:img_body_1)',
    '',
    '- 列表一',
    '- 列表二',
    '',
    '```js',
    'const a = 1 < 2;',
    '```',
    ''
  ].join('\n'),
  coverImageId: 'img_cover',
  images: [
    { id: 'img_cover', mime: 'image/png', dataBase64: TINY_PNG_BASE64 },
    { id: 'img_body_1', mime: 'image/jpeg', dataBase64: TINY_JPEG_BASE64 }
  ]
};

test('服务：新建草稿 → 上传正文图与封面 → draft/add → 回读返回同构结果', async (t) => {
  const fake = await startFakeWechatApi();
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const res = await postJson(bridge.baseUrl, '/drafts/save', ARTICLE);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.pendingVerification, false);
  assert.ok(res.body.mediaId);
  assert.equal(res.body.title, ARTICLE.title);
  assert.equal(res.body.thumbMediaId, 'cover_media_2');

  // 正文图 URL 来自 uploadimg，且按出现顺序替换占位符
  assert.match(res.body.contentHtml, /https:\/\/mmbiz\.qpic\.cn\/fake\/1/);
  assert.doesNotMatch(res.body.contentHtml, /%%WXIMG:/);
  assert.doesNotMatch(res.body.contentHtml, /image:img_body_1/);

  // 调用链
  assert.equal(fake.getRequest('/cgi-bin/media/uploadimg').length, 1);
  assert.equal(fake.getRequest('/cgi-bin/material/add_material').length, 1);
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1);
  assert.equal(fake.getRequest('/cgi-bin/draft/get').length, 1);

  // 封面使用 type=image 的永久素材接口
  const coverReq = fake.getRequest('/cgi-bin/material/add_material')[0];
  assert.equal(coverReq.query.type, 'image');
  assert.match(coverReq.contentType, /multipart\/form-data/);

  // access_token 复用：整个保存流程只取一次 token
  assert.equal(fake.state.tokenCalls, 1);

  const read = await postJson(bridge.baseUrl, '/drafts/get', { mediaId: res.body.mediaId });
  assert.equal(read.status, 200);
  assert.equal(read.body.mediaId, res.body.mediaId);
  assert.equal(read.body.contentHtml, res.body.contentHtml);
  assert.equal(read.body.thumbMediaId, res.body.thumbMediaId);
});

test('服务：带 mediaId 时更新原草稿（draft/update index=0），不新建', async (t) => {
  const fake = await startFakeWechatApi();
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const created = await postJson(bridge.baseUrl, '/drafts/save', ARTICLE);
  assert.equal(created.status, 200);

  const updated = await postJson(bridge.baseUrl, '/drafts/save', {
    ...ARTICLE,
    mediaId: created.body.mediaId,
    title: '更新后的标题',
    markdown: '更新后的正文内容。'
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.title, '更新后的标题');
  assert.equal(updated.body.mediaId, created.body.mediaId);

  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1, '只应新建一次');
  assert.equal(fake.getRequest('/cgi-bin/draft/update').length, 1);
  const updateReq = JSON.parse(fake.getRequest('/cgi-bin/draft/update')[0].bodyText);
  assert.equal(updateReq.index, 0);
  assert.equal(updateReq.media_id, created.body.mediaId);
  assert.equal(fake.state.drafts.size, 1, '更新不应产生新草稿');
});

test('服务：正文图按正文出现顺序映射，重复引用只上传一次', async (t) => {
  const fake = await startFakeWechatApi();
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const res = await postJson(bridge.baseUrl, '/drafts/save', {
    title: '图片顺序',
    markdown: 'A\n\n![一](image:b)\n\nB\n\n![二](image:a)\n\nC\n\n![再一次](image:b)',
    coverImageId: 'cover',
    images: [
      { id: 'cover', mime: 'image/png', dataBase64: TINY_PNG_BASE64 },
      { id: 'a', mime: 'image/png', dataBase64: TINY_PNG_BASE64 },
      { id: 'b', mime: 'image/png', dataBase64: TINY_PNG_BASE64 }
    ]
  });
  assert.equal(res.status, 200);
  assert.equal(fake.getRequest('/cgi-bin/media/uploadimg').length, 2, 'b 与 a 各上传一次');

  const html = res.body.contentHtml;
  const order = [...html.matchAll(/fake\/(\d+)"/g)].map((m) => m[1]);
  assert.equal(order.length, 3);
  assert.equal(order[0], order[2], '同一图片 id 复用同一 URL');
  assert.notEqual(order[0], order[1]);
});

test('服务：回读失败时保留 mediaId 并标记待核对', async (t) => {
  const fake = await startFakeWechatApi({ readbackFail: true });
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const res = await postJson(bridge.baseUrl, '/drafts/save', ARTICLE);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.pendingVerification, true);
  assert.ok(res.body.mediaId);
  assert.match(res.body.warning, /回读/);
  assert.ok(res.body.contentHtml.length > 0, '应回退为本次生成的正文');
});

test('服务：回读字段不一致时保留 mediaId，并指出标题/正文/封面哪项不符', async (t) => {
  const fake = await startFakeWechatApi({ readbackMismatch: true });
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const res = await postJson(bridge.baseUrl, '/drafts/save', ARTICLE);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.pendingVerification, true);
  assert.ok(res.body.mediaId);
  assert.match(res.body.warning, /标题/);
  assert.match(res.body.warning, /正文/);
  assert.match(res.body.warning, /封面素材 ID/);
});

test('服务：权限/白名单错误映射为固定错误码，且响应不含凭据或原始 errmsg', async (t) => {
  const denied = await startFakeWechatApi({ draftErrcode: '48001' });
  const deniedBridge = await startBridge(denied.apiBase);
  t.after(async () => {
    await deniedBridge.close();
    await denied.close();
  });

  const res = await postJson(deniedBridge.baseUrl, '/drafts/save', ARTICLE);
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'WECHAT_PERMISSION_DENIED');
  const raw = JSON.stringify(res.body);
  assert.doesNotMatch(raw, /48001|no permission/);
  assert.doesNotMatch(raw, new RegExp(FAKE_APPSECRET));
  assert.doesNotMatch(raw, new RegExp(FAKE_TOKEN));

  const ipBlocked = await startFakeWechatApi({ tokenErrcode: '40164' });
  const ipBridge = await startBridge(ipBlocked.apiBase);
  t.after(async () => {
    await ipBridge.close();
    await ipBlocked.close();
  });
  const ipRes = await postJson(ipBridge.baseUrl, '/drafts/save', ARTICLE);
  assert.equal(ipRes.status, 403);
  assert.equal(ipRes.body.error.code, 'WECHAT_IP_NOT_ALLOWED');
  assert.doesNotMatch(JSON.stringify(ipRes.body), /40164|invalid ip/);
});

test('服务：微信接口超时返回 504 WECHAT_TIMEOUT，不产生草稿', async (t) => {
  const fake = await startFakeWechatApi({ uploadimgDelayMs: 3000 });
  const bridge = await startBridge(fake.apiBase, { WECHAT_DRAFT_BRIDGE_TIMEOUT_MS: '1000' });
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const res = await postJson(bridge.baseUrl, '/drafts/save', ARTICLE);
  assert.equal(res.status, 504);
  assert.equal(res.body.error.code, 'WECHAT_TIMEOUT');
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 0);
});

test('服务：请求校验（标题超限、缺封面、图片缺失、非法 base64、mime 不支持）与鉴权', async (t) => {
  const fake = await startFakeWechatApi();
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const longTitle = '标'.repeat(LIMITS.TITLE_MAX_CHARS + 1);
  const titleRes = await postJson(bridge.baseUrl, '/drafts/save', { ...ARTICLE, title: longTitle });
  assert.equal(titleRes.status, 400);
  assert.equal(titleRes.body.error.code, 'TITLE_TOO_LONG');

  const noCover = await postJson(bridge.baseUrl, '/drafts/save', { ...ARTICLE, coverImageId: 'missing' });
  assert.equal(noCover.status, 400);
  assert.equal(noCover.body.error.code, 'COVER_MISSING');

  const missingImage = await postJson(bridge.baseUrl, '/drafts/save', {
    ...ARTICLE,
    images: [{ id: 'img_cover', mime: 'image/png', dataBase64: TINY_PNG_BASE64 }]
  });
  assert.equal(missingImage.status, 400);
  assert.equal(missingImage.body.error.code, 'IMAGE_MISSING');

  const badBase64 = await postJson(bridge.baseUrl, '/drafts/save', {
    ...ARTICLE,
    images: [{ id: 'img_cover', mime: 'image/png', dataBase64: 'not-base64!!!' }]
  });
  assert.equal(badBase64.status, 400);
  assert.equal(badBase64.body.error.code, 'IMAGE_INVALID');

  const badMime = await postJson(bridge.baseUrl, '/drafts/save', {
    ...ARTICLE,
    images: [{ id: 'img_cover', mime: 'image/webp', dataBase64: TINY_PNG_BASE64 }]
  });
  assert.equal(badMime.status, 400);
  assert.equal(badMime.body.error.code, 'UNSUPPORTED_IMAGE_TYPE');

  const noAuth = await postJson(bridge.baseUrl, '/drafts/save', ARTICLE, null);
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.body.error.code, 'UNAUTHORIZED');

  const wrongAuth = await postJson(bridge.baseUrl, '/drafts/save', ARTICLE, 'wrong-token-abcdefghij');
  assert.equal(wrongAuth.status, 401);

  const unknownPath = await postJson(bridge.baseUrl, '/drafts/delete', { mediaId: 'x' });
  assert.equal(unknownPath.status, 404);
});

test('服务：Markdown 渲染白名单，原始 HTML / script / javascript 链接被消除', async () => {
  const { html } = renderMarkdown(
    [
      '<script>alert(1)</script>',
      '',
      '<img src=x onerror=alert(1)>',
      '',
      '[危险](javascript:alert(1))',
      '',
      '[安全](https://example.com/ok)',
      '',
      '![图](image:img1)'
    ].join('\n')
  );
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img src=x/i);
  assert.doesNotMatch(html, /javascript:/i);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /href="https:\/\/example\.com\/ok"/);
  assert.match(html, /rel="noreferrer noopener"/);
  assert.match(html, /%%WXIMG:0%%/);

  const replaced = resolveImagePlaceholders(html, ['https://mmbiz.qpic.cn/a']);
  assert.match(replaced, /https:\/\/mmbiz\.qpic\.cn\/a/);
  assert.throws(() => resolveImagePlaceholders(html, []));
  assert.equal(countChars('😀'), 1);
});

test('客户端：地址校验——远程必须 HTTPS，回环允许 HTTP', () => {
  assert.equal(resolveWechatDraftBaseUrl('https://draft.example.com').ok, true);
  assert.equal(resolveWechatDraftBaseUrl('http://draft.example.com').ok, false);
  assert.equal(resolveWechatDraftBaseUrl('http://draft.example.com').error.code, 'INSECURE_ENDPOINT');
  assert.equal(resolveWechatDraftBaseUrl('http://127.0.0.1:8788').ok, true);
  assert.equal(resolveWechatDraftBaseUrl('http://localhost:8788').ok, true);
  assert.equal(resolveWechatDraftBaseUrl('ftp://127.0.0.1').ok, false);

  assert.throws(() => createWechatDraftClient({ baseUrl: 'http://example.com', accessToken: CLIENT_TOKEN }));
  assert.throws(() => createWechatDraftClient({ baseUrl: 'http://127.0.0.1:8788', accessToken: 'short' }));
});

test('客户端：saveDraft 新建、getDraft 回读、update 走同一路径', async (t) => {
  const fake = await startFakeWechatApi();
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const client = createWechatDraftClient({ baseUrl: bridge.baseUrl, accessToken: CLIENT_TOKEN });

  const created = await client.saveDraft(ARTICLE);
  assert.equal(created.ok, true);
  assert.equal(created.pendingVerification, false);
  assert.ok(created.mediaId);

  const got = await client.getDraft(created.mediaId);
  assert.equal(got.ok, true);
  assert.equal(got.mediaId, created.mediaId);
  assert.equal(got.title, ARTICLE.title);
  assert.ok(got.contentHtml.includes('https://mmbiz.qpic.cn/fake/'));

  const updated = await client.saveDraft({ ...ARTICLE, mediaId: created.mediaId, title: '客户端更新' });
  assert.equal(updated.ok, true);
  assert.equal(updated.mediaId, created.mediaId);
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1);
  assert.equal(fake.getRequest('/cgi-bin/draft/update').length, 1);

  const missing = await client.getDraft('');
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'BAD_REQUEST');
});

test('客户端：超时且无 mediaId → 引导先查草稿箱并禁用自动新建重试', async (t) => {
  const fake = await startFakeWechatApi({ uploadimgDelayMs: 1500 });
  const bridge = await startBridge(fake.apiBase, { WECHAT_DRAFT_BRIDGE_TIMEOUT_MS: '60000' });
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const client = createWechatDraftClient({
    baseUrl: bridge.baseUrl,
    accessToken: CLIENT_TOKEN,
    timeoutMs: 1000
  });

  const result = await client.saveDraft(ARTICLE);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TIMEOUT');
  assert.equal(result.manualCheckRequired, true);
  assert.equal(result.autoRetryDisabled, true);
  assert.match(result.guidance, /草稿箱/);
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 0, '超时后不应自动重试新建');
});

test('客户端：超时但已带 mediaId → 保留 mediaId 供人工核对，不提示新建', async (t) => {
  const fake = await startFakeWechatApi({ uploadimgDelayMs: 1500 });
  const bridge = await startBridge(fake.apiBase, { WECHAT_DRAFT_BRIDGE_TIMEOUT_MS: '60000' });
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const client = createWechatDraftClient({
    baseUrl: bridge.baseUrl,
    accessToken: CLIENT_TOKEN,
    timeoutMs: 1000
  });
  const result = await client.saveDraft({ ...ARTICLE, mediaId: 'draft_media_existing' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TIMEOUT');
  assert.equal(result.mediaId, 'draft_media_existing');
  assert.equal(result.autoRetryDisabled, false);
});

test('客户端：服务端权限错误透传固定错误码，且不含敏感信息', async (t) => {
  const fake = await startFakeWechatApi({ draftErrcode: '48001' });
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const client = createWechatDraftClient({ baseUrl: bridge.baseUrl, accessToken: CLIENT_TOKEN });
  const result = await client.saveDraft(ARTICLE);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'BAD_REQUEST');
  assert.equal(result.error.serverCode, 'WECHAT_PERMISSION_DENIED');
  const raw = JSON.stringify(result);
  assert.doesNotMatch(raw, /48001/);
  assert.doesNotMatch(raw, new RegExp(FAKE_APPSECRET));
});

test('客户端：错误令牌返回 UNAUTHORIZED；连接拒绝返回 NETWORK_ERROR', async (t) => {
  const fake = await startFakeWechatApi();
  const bridge = await startBridge(fake.apiBase);
  t.after(async () => {
    await bridge.close();
    await fake.close();
  });

  const wrong = createWechatDraftClient({ baseUrl: bridge.baseUrl, accessToken: 'another-token-1234567890' });
  const res = await wrong.saveDraft(ARTICLE);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'UNAUTHORIZED');

  const offline = createWechatDraftClient({ baseUrl: 'http://127.0.0.1:9', accessToken: CLIENT_TOKEN, timeoutMs: 2000 });
  const offlineRes = await offline.saveDraft(ARTICLE);
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.error.code, 'NETWORK_ERROR');
});

test('服务端：access_token 40001 时自动刷新一次后重试成功', async (t) => {
  const fake = await startFakeWechatApi();
  const api = new WechatApi({
    appId: FAKE_APPID,
    appSecret: FAKE_APPSECRET,
    apiBase: fake.apiBase,
    timeoutMs: 5000,
    fetchImpl: fetch
  });
  t.after(() => fake.close());

  // 先缓存一个过期 token（模拟服务端 token 被外部重置）
  api.tokenCache = { value: 'stale-token', expiresAt: Date.now() + 10 * 60 * 1000 };
  const draft = await api.saveDraft({
    article: { title: '刷新测试', content: '<p>x</p>', thumb_media_id: 'cover_x' }
  });
  assert.ok(draft.mediaId);
  assert.equal(api.tokenInvalidations, 1);
  assert.equal(fake.state.tokenCalls, 1);
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 2, '失效后重试一次');
});

test('客户端：已收到响应头但正文卡住仍超时，未知新建结果不得自动重试', { timeout: 3500 }, async () => {
  const client = createWechatDraftClient({
    baseUrl: 'http://127.0.0.1:8788',
    accessToken: 'fixture-stalled-body-token',
    timeoutMs: 1000,
    fetchImpl: async (_url, opts) => new Response(new ReadableStream({
      start(controller) {
        opts.signal.addEventListener('abort', () => controller.error(new Error('fixture stream aborted')), { once: true });
      }
    }), { status: 200 })
  });
  const result = await client.saveDraft({ title: 'Draft', markdown: 'Text', coverImageId: 'fixture', images: [] });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TIMEOUT');
  assert.equal(result.manualCheckRequired, true);
  assert.equal(result.autoRetryDisabled, true);
});
