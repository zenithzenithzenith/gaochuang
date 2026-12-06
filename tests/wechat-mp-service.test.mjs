// 公众号草稿服务离线回归：
// - safeStorage 密文可用 / 不可用两分支的持久化差异；
// - access_token 只驻内存、绝不落盘、日志掩码；
// - 未配置 / 未上传 thumb_media_id 时将本地稿件保留并给出权限提示；
// - 新增草稿成功后必须通过 getDraft 读回标题、正文与 thumb_media_id 才标 saved_verified；
// - 全程仅调用 draft/add 与 draft/get，绝无公开发布 / 群发接口。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createWechatDraftClient,
  createWechatMpMockServer,
  describeWechatMpPrerequisites,
  WECHAT_MP_PERMISSION_EVIDENCE,
  WECHAT_MP_PERMISSION_PREREQUISITES
} from '../dist-electron/main/services/wechat-mp-service.js';

function makeCipher() {
  const store = new Map();
  return {
    available: true,
    async isAvailable() {
      return this.available;
    },
    async encrypt(plain) {
      const buf = Buffer.from(`enc:${plain}`);
      store.set(buf.toString('base64'), plain);
      return buf;
    },
    async decrypt(buf) {
      const key = Buffer.from(buf).toString('base64');
      const plain = store.get(key);
      if (!plain) throw new Error('bad cipher');
      return plain;
    }
  };
}

function makeFetchImpl(baseUrl) {
  return async (url, init = {}) => {
    const parsed = new URL(url);
    const target = `${baseUrl}${parsed.pathname}${parsed.search}`;
    const res = await fetch(target, {
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: init.body ?? undefined
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      async json() {
        return json;
      },
      async text() {
        return text;
      }
    };
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gc-wechat-'));
}

test('describeWechatMpPrerequisites exposes unverified evidence + four permission conditions', () => {
  const desc = describeWechatMpPrerequisites();
  assert.equal(desc.evidence, WECHAT_MP_PERMISSION_EVIDENCE);
  assert.equal(WECHAT_MP_PERMISSION_EVIDENCE, 'unverified');
  assert.equal(desc.items.length, 4);
  assert.deepEqual([...WECHAT_MP_PERMISSION_PREREQUISITES], [...desc.items]);
  assert.ok(desc.items.some((s) => s.includes('IP 白名单')));
  assert.ok(desc.items.some((s) => s.includes('api_draft')));
});

test('saveConfig with working cipher persists ciphertext only (no plaintext AppSecret on disk)', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const client = createWechatDraftClient({
    storageDir: dir,
    cipher: makeCipher(),
    fetchImpl: makeFetchImpl('http://127.0.0.1:1')
  });
  const status = await client.saveConfig({ appId: 'wxABCDEF0123456789', appSecret: 'sekret-SUPER-SENSITIVE', label: '主号' });
  assert.equal(status.configured, true);
  assert.equal(status.persistent, true);
  assert.equal(status.appIdPreview, 'wxAB****89');
  assert.equal(status.stage, 'configured');

  const fileText = fs.readFileSync(path.join(dir, 'wechat-mp-config.json'), 'utf8');
  assert.ok(!fileText.includes('sekret-SUPER-SENSITIVE'), '明文 AppSecret 绝不得落盘');
  assert.ok(fileText.includes('appSecretCipher'), '必须保存密文字段');
  assert.ok(fileText.includes('wxABCDEF0123456789'), 'AppID 可保留（非机密）');
});

test('saveConfig falls back to session-only when cipher unavailable, memory secret retained, no plaintext on disk', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cipher = makeCipher();
  cipher.available = false;
  const client = createWechatDraftClient({ storageDir: dir, cipher, fetchImpl: makeFetchImpl('http://127.0.0.1:1') });
  const status = await client.saveConfig({ appId: 'wxSESSION', appSecret: 'session-only' });
  assert.equal(status.persistent, false);
  assert.ok(status.notice.includes('仅驻留内存'));
  const fileText = fs.readFileSync(path.join(dir, 'wechat-mp-config.json'), 'utf8');
  assert.ok(!fileText.includes('session-only'), '会话模式不得留下任何明文痕迹');
  assert.ok(!fileText.includes('appSecretCipher'), '会话模式不写入密文字段');
});

test('saveDraft without config keeps local draft, returns errcode=local_no_config and never fetches network', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = createWechatMpMockServer();
  const baseUrl = await mock.listen();
  t.after(() => mock.close());
  let fetchCalls = 0;
  const countingFetch = async (url, init) => {
    fetchCalls += 1;
    return makeFetchImpl(baseUrl)(url, init);
  };
  const client = createWechatDraftClient({ storageDir: dir, cipher: makeCipher(), fetchImpl: countingFetch });
  const res = await client.saveDraft({ article: { title: '本地稿件', content: '<p>正文</p>', thumbMediaId: 'thumb_1' } });
  assert.equal(res.stage, 'configured');
  assert.equal(res.errcode, 'local_no_config');
  assert.match(res.message, /未配置/);
  assert.equal(fetchCalls, 0);
});

test('saveDraft without thumbMediaId blocks remote call and surfaces permission hint', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = createWechatMpMockServer();
  const baseUrl = await mock.listen();
  t.after(() => mock.close());
  const client = createWechatDraftClient({
    storageDir: dir,
    cipher: makeCipher(),
    fetchImpl: makeFetchImpl(baseUrl),
    endpoints: { token: `${baseUrl}/token`, draftAdd: `${baseUrl}/draft/add`, draftGet: `${baseUrl}/draft/get` }
  });
  await client.saveConfig({ appId: 'wxTEST', appSecret: 'sekret' });
  const res = await client.saveDraft({ article: { title: '无封面', content: '<p>正文</p>' } });
  assert.equal(res.stage, 'permission_missing');
  assert.equal(res.errcode, 'local_no_permission');
  assert.match(res.message, /thumb_media_id|素材管理/);
});

test('saveDraft + getDraft happy path reaches saved_verified only after read-back confirms title/body/thumb_media_id', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = createWechatMpMockServer({
    token: { access_token: 'TK_OK', expires_in: 7200 },
    add: { media_id: 'MID_LOCAL_42' },
    get: { news: [{ title: '远端已核对标题', content: '<p>远端正文</p>', thumb_media_id: 'MOCK_THUMB', update_time: Math.floor(Date.now() / 1000) }] }
  });
  const baseUrl = await mock.listen();
  t.after(() => mock.close());
  const client = createWechatDraftClient({
    storageDir: dir,
    cipher: makeCipher(),
    fetchImpl: makeFetchImpl(baseUrl),
    endpoints: { token: `${baseUrl}/token`, draftAdd: `${baseUrl}/draft/add`, draftGet: `${baseUrl}/draft/get` }
  });
  await client.saveConfig({ appId: 'wxHAPPY', appSecret: 'sekret' });

  const saved = await client.saveDraft({
    article: { title: '远端已核对标题', content: '<p>远端正文</p>', thumbMediaId: 'MOCK_THUMB' }
  });
  assert.equal(saved.stage, 'saved_pending_verify');
  assert.equal(saved.mediaId, 'MID_LOCAL_42');

  const fetched = await client.getDraft('MID_LOCAL_42');
  assert.equal(fetched.stage, 'saved_verified');
  assert.equal(fetched.article.title, '远端已核对标题');
  assert.equal(fetched.article.thumbMediaId, 'MOCK_THUMB');

  // 只允许三种接口：token / draft/add / draft/get，绝无公开发布或群发。
  const paths = mock.requestLog.map((r) => r.path);
  assert.deepEqual(paths, ['/token', '/draft/add', '/draft/get']);
  for (const p of paths) {
    assert.ok(!/publish|freepublish|message|send/i.test(p), `意外调用了发布/群发接口：${p}`);
  }
});

test('access_token never leaks to disk and is masked in saveDraft error messages', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = createWechatMpMockServer({
    token: { access_token: 'TK_SENSITIVE_ABCDEF', expires_in: 7200 },
    add: { errcode: 45009, errmsg: 'reach api hourly quota access_token=TK_SENSITIVE_ABCDEF' }
  });
  const baseUrl = await mock.listen();
  t.after(() => mock.close());
  const client = createWechatDraftClient({
    storageDir: dir,
    cipher: makeCipher(),
    fetchImpl: makeFetchImpl(baseUrl),
    endpoints: { token: `${baseUrl}/token`, draftAdd: `${baseUrl}/draft/add`, draftGet: `${baseUrl}/draft/get` }
  });
  await client.saveConfig({ appId: 'wxMASK', appSecret: 'sekret-mask-value' });
  const res = await client.saveDraft({ article: { title: 't', content: 'c', thumbMediaId: 'x' } });
  assert.equal(res.stage, 'failed');
  assert.ok(!res.message.includes('TK_SENSITIVE_ABCDEF'), '错误消息不得包含 access_token 明文');
  assert.ok(!res.message.includes('sekret-mask-value'), '错误消息不得包含 AppSecret 明文');
  const cfg = fs.readFileSync(path.join(dir, 'wechat-mp-config.json'), 'utf8');
  assert.ok(!cfg.includes('TK_SENSITIVE_ABCDEF'), 'access_token 绝不得写入配置');
  assert.ok(!cfg.includes('sekret-mask-value'), 'AppSecret 明文绝不得写入配置');
});

test('disconnect clears in-memory secret and token; next saveDraft falls back to local_no_config', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = createWechatMpMockServer();
  const baseUrl = await mock.listen();
  t.after(() => mock.close());
  const client = createWechatDraftClient({
    storageDir: dir,
    cipher: makeCipher(),
    fetchImpl: makeFetchImpl(baseUrl),
    endpoints: { token: `${baseUrl}/token`, draftAdd: `${baseUrl}/draft/add`, draftGet: `${baseUrl}/draft/get` }
  });
  await client.saveConfig({ appId: 'wxDISC', appSecret: 'sekret' });
  assert.equal((await client.getConfigStatus()).configured, true);
  const after = await client.disconnect();
  assert.equal(after.configured, false);
  assert.equal(after.stage, 'idle');
  assert.equal(fs.existsSync(path.join(dir, 'wechat-mp-config.json')), false);
  const res = await client.saveDraft({ article: { title: 't', content: 'c', thumbMediaId: 'x' } });
  assert.equal(res.errcode, 'local_no_config');
});
