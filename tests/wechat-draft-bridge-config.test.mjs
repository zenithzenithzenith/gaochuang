// 公众号桥接配置与桌面端调用：只验证桥接服务地址/令牌的加密保存与调用路径。
// 真实微信接口由 tests/wechat-draft-bridge.test.mjs 的本地模拟服务覆盖。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createWechatDraftBridgeManager } from '../dist-electron/main/services/wechat-draft-bridge-config.js';
import { createBridge } from '../tools/wechat-draft-bridge/src/index.mjs';
import {
  FAKE_APPID,
  FAKE_APPSECRET,
  TINY_JPEG_BASE64,
  TINY_PNG_BASE64,
  startFakeWechatApi
} from './fixtures/wechat/fake-wechat-api.mjs';

const CLIENT_TOKEN = 'test-bridge-token-0123456789';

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
      const plain = store.get(Buffer.from(buf).toString('base64'));
      if (!plain) throw new Error('bad cipher');
      return plain;
    }
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gc-wxbridge-'));
}

function config(overrides = {}) {
  return {
    baseUrl: 'http://127.0.0.1:8788',
    accessToken: CLIENT_TOKEN,
    ...overrides
  };
}

test('配置：地址与桥接令牌加密落盘，明文令牌不出现；状态不含密钥', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manager = createWechatDraftBridgeManager({
    storageDir: dir,
    cipher: makeCipher(),
    fetchImpl: fetch
  });

  const status = await manager.saveConfig(config({ label: '主号' }));
  assert.equal(status.configured, true);
  assert.equal(status.authorized, false);
  assert.equal(status.connection, 'unchecked');
  assert.equal(status.hasBaseUrl, true);
  assert.equal(status.hasAccessToken, true);
  assert.equal(status.persistent, true);
  assert.equal(status.baseUrl, 'http://127.0.0.1:8788');
  assert.match(status.tokenPreview, /^test\*\*\*\*6789$/);
  assert.equal(status.permissionEvidence, 'unverified');
  assert.ok(status.prerequisites.some((item) => item.includes('IP 白名单')));

  const fileText = fs.readFileSync(path.join(dir, 'wechat-draft-bridge.json'), 'utf8');
  assert.ok(!fileText.includes(CLIENT_TOKEN), '桥接令牌明文绝不得落盘');
  assert.ok(fileText.includes('tokenCipher'));
  assert.ok(!fileText.includes('AppSecret'));
});

test('配置：安全存储不可用时仅会话有效，不写明文', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cipher = makeCipher();
  cipher.available = false;
  const manager = createWechatDraftBridgeManager({ storageDir: dir, cipher, fetchImpl: fetch });

  const status = await manager.saveConfig(config());
  assert.equal(status.configured, true);
  assert.equal(status.persistent, false);
  assert.ok(status.notice.includes('仅驻留本次会话'));
  const fileText = fs.readFileSync(path.join(dir, 'wechat-draft-bridge.json'), 'utf8');
  assert.ok(!fileText.includes(CLIENT_TOKEN));
  assert.ok(!fileText.includes('tokenCipher'));
});

test('配置：远程 HTTP 被拒绝，非法令牌长度被拒绝', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manager = createWechatDraftBridgeManager({ storageDir: dir, cipher: makeCipher(), fetchImpl: fetch });

  await assert.rejects(
    () => manager.saveConfig(config({ baseUrl: 'http://draft.example.com' })),
    /HTTPS|安全/
  );
  await assert.rejects(() => manager.saveConfig(config({ accessToken: 'short' })), /至少/);
});

test('配置：令牌留空时保留原令牌，地址可单独修改', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cipher = makeCipher();
  const manager = createWechatDraftBridgeManager({ storageDir: dir, cipher, fetchImpl: fetch });
  await manager.saveConfig(config());

  const updated = await manager.saveConfig({ baseUrl: 'http://localhost:9000', accessToken: '' });
  assert.equal(updated.baseUrl, 'http://localhost:9000');
  assert.equal(updated.hasAccessToken, true);
  assert.match(updated.tokenPreview, /^test\*\*\*\*6789$/);

  const restarted = createWechatDraftBridgeManager({
    storageDir: dir,
    cipher,
    fetchImpl: fetch
  });
  const status = await restarted.getStatus();
  assert.equal(status.configured, true);
  assert.equal(status.baseUrl, 'http://localhost:9000');
});

test('配置：断开后清除落盘配置，saveDraft 明确失败而不发请求', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let fetchCalls = 0;
  const manager = createWechatDraftBridgeManager({
    storageDir: dir,
    cipher: makeCipher(),
    fetchImpl: async (...args) => {
      fetchCalls += 1;
      return fetch(...args);
    }
  });
  await manager.saveConfig(config());
  const status = await manager.disconnect();
  assert.equal(status.configured, false);
  assert.equal(status.stage, 'idle');
  assert.equal(fs.existsSync(path.join(dir, 'wechat-draft-bridge.json')), false);
  assert.equal(manager.hasClient(), false);
  await assert.rejects(
    () => manager.saveDraft({ title: 't', markdown: 'b', coverImageId: 'c', images: [] }),
    /尚未配置/
  );
  assert.equal(fetchCalls, 0);
});

test('闭环：管理器经桥接服务新建草稿，再用同一草稿 ID 更新，封面 ID 与草稿 ID 分离', async (t) => {
  const fake = await startFakeWechatApi();
  const bridge = createBridge({
    env: {
      WECHAT_MP_APPID: FAKE_APPID,
      WECHAT_MP_APPSECRET: FAKE_APPSECRET,
      WECHAT_DRAFT_BRIDGE_TOKEN: CLIENT_TOKEN,
      WECHAT_DRAFT_BRIDGE_API_BASE: fake.apiBase,
      WECHAT_DRAFT_BRIDGE_TIMEOUT_MS: '8000'
    },
    fetchImpl: fetch
  });
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const { port } = bridge.server.address();
  const dir = tempDir();
  t.after(async () => {
    await new Promise((resolve) => bridge.server.close(() => resolve()));
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const manager = createWechatDraftBridgeManager({
    storageDir: dir,
    cipher: makeCipher(),
    fetchImpl: fetch
  });
  await manager.saveConfig({ baseUrl: `http://127.0.0.1:${port}`, accessToken: CLIENT_TOKEN });

  const input = {
    title: '闭环标题',
    markdown: '正文\n\n![图](image:body1)',
    coverImageId: 'cover1',
    images: [
      { id: 'cover1', mime: 'image/png', dataBase64: TINY_PNG_BASE64 },
      { id: 'body1', mime: 'image/jpeg', dataBase64: TINY_JPEG_BASE64 }
    ]
  };
  const created = await manager.saveDraft(input);
  assert.equal(created.ok, true);
  assert.equal(created.pendingVerification, false);
  assert.ok(created.mediaId);
  assert.ok(created.thumbMediaId);
  assert.notEqual(created.mediaId, created.thumbMediaId, '草稿 ID 与封面素材 ID 必须不同');

  const updated = await manager.saveDraft({ ...input, mediaId: created.mediaId, title: '闭环标题 v2' });
  assert.equal(updated.ok, true);
  assert.equal(updated.mediaId, created.mediaId);
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1, '更新不得新建');
  assert.equal(fake.getRequest('/cgi-bin/draft/update').length, 1);

  const read = await manager.getDraft(created.mediaId);
  assert.equal(read.ok, true);
  assert.equal(read.mediaId, created.mediaId);
  assert.equal(read.title, '闭环标题 v2');

  const paths = fake.state.requests.map((r) => r.path);
  assert.ok(!paths.some((p) => /publish|freepublish|message\/send/i.test(p)), '绝不调用发布/群发接口');
});


test('桥接状态：配置、旧版接口、令牌错误、可达与真实账号权限分别显示', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = await startFakeWechatApi();
  const bridge = createBridge({
    env: {
      WECHAT_MP_APPID: FAKE_APPID,
      WECHAT_MP_APPSECRET: FAKE_APPSECRET,
      WECHAT_DRAFT_BRIDGE_TOKEN: CLIENT_TOKEN,
      WECHAT_DRAFT_BRIDGE_API_BASE: fake.apiBase
    }, fetchImpl: fetch
  });
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise((resolve) => bridge.server.close(resolve)); await fake.close(); });
  const baseUrl = 'http://127.0.0.1:' + bridge.server.address().port;
  const manager = createWechatDraftBridgeManager({ storageDir: dir, cipher: makeCipher(), fetchImpl: fetch });
  assert.equal((await manager.getStatus()).connection, 'unconfigured');
  assert.equal((await manager.saveConfig({ baseUrl, accessToken: CLIENT_TOKEN })).connection, 'unchecked');
  const ready = await manager.probeStatus();
  assert.equal(ready.connection, 'authenticated');
  assert.equal(ready.authorized, true);
  assert.equal(ready.permissionEvidence, 'unverified');
  assert.equal(fake.state.requests.length, 0);
  await manager.saveConfig({ baseUrl, accessToken: 'deliberately-wrong-local-fixture' });
  assert.equal((await manager.probeStatus()).connection, 'invalid_token');
  const legacy = createWechatDraftBridgeManager({
    storageDir: dir, cipher: null,
    fetchImpl: async (url, options) => {
      assert.ok(url.endsWith('/healthz'));
      assert.equal(options.method, 'GET');
      return new Response('{}', { status: 404 });
    }
  });
  await legacy.saveConfig({ baseUrl, accessToken: CLIENT_TOKEN });
  assert.equal((await legacy.probeStatus()).connection, 'unsupported');
  await manager.saveConfig({ baseUrl: 'http://127.0.0.1:65532', accessToken: CLIENT_TOKEN });
  assert.equal((await manager.probeStatus()).authorized, false);
});
