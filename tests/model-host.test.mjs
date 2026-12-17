import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createModelHost, SETTINGS_FILE_NAME, SECRETS_FILE_NAME } from '../dist-electron/main/services/model-host.js';
import { generateText, toModelErrorInfo } from '../dist-electron/main/services/model-client.js';
import { MIGRATED_CONNECTION_ID } from '../dist-electron/main/services/model-store.js';

const tmpRoots = [];
const servers = [];

test.after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
  for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-host-'));
  tmpRoots.push(dir);
  return dir;
}

/** 本地假服务（仅回环地址），记录每次请求。 */
async function startServer(handler) {
  const hits = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      hits.push({ url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}/v1`, hits };
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

/** 假安全存储：仅用于测试，把明文加上前缀。 */
function fakeSafeStorage({ available = true } = {}) {
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (text) => Buffer.from(`enc:${text}`, 'utf8'),
    decryptStringAsync: async (buf) => ({ result: buf.toString('utf8').replace(/^enc:/, ''), shouldReEncrypt: false })
  };
}

/** Gemini 网络替身：地址固定为官方端点，因此用 fetchImpl 拦截。 */
function fakeGemini(respond) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const { status = 200, body } = respond(url, init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

const GEMINI_DRAFT = {
  title: '稿窗预览版发布',
  body: '稿窗 v0.1.0 基于 Electron 45.5.0 开发。',
  topics: ['稿窗', 'Electron', '桌面应用', '发布说明']
};

function geminiOk(text) {
  return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] };
}

const XHS_DRAFT = { title: '稿窗预览版发布', body: '稿窗 v0.1.0 基于 Electron 45.5.0 开发。', topics: ['稿窗', '发布说明', '桌面应用', 'Electron'] };

function chatOk(content) {
  return { choices: [{ message: { content }, finish_reason: 'stop' }] };
}

function connectionInput(baseUrl, overrides = {}) {
  return {
    name: '主连接',
    protocol: 'openai-compatible',
    baseUrl,
    model: 'fake-model',
    vision: 'no',
    apiKey: { action: 'set', value: 'sk-host-test-777' },
    ...overrides
  };
}

function request(overrides = {}) {
  return {
    requestId: 'req_host_1',
    platformId: 'xhs',
    instruction: '写一篇发布预告',
    materials: [{ id: 'm1', kind: 'text', title: '发布说明', content: '稿窗 v0.1.0 基于 Electron 45.5.0 开发。' }],
    currentDraft: null,
    counterpartDraft: null,
    rewriteScope: null,
    ...overrides
  };
}

test('unsaved DSH-style OpenAI form discovers and tests the full path without persisting the key', async () => {
  const local = await startServer((req, res, body) => {
    if (req.headers.authorization !== 'Bearer fixture-model-key') {
      return sendJson(res, 401, { error: { message: 'invalid' } });
    }
    if (req.url === '/fixture-route/v1/models' && req.method === 'GET') {
      return sendJson(res, 200, { data: [{ id: 'relay-fixture-model' }] });
    }
    if (req.url === '/fixture-route/v1/chat/completions' && req.method === 'POST' &&
        JSON.parse(body).model === 'relay-fixture-model') {
      return sendJson(res, 200, chatOk('OK'));
    }
    sendJson(res, 404, {});
  });
  const dir = tempDir();
  const host = await createModelHost({ settingsDir: dir, safeStorage: fakeSafeStorage() });
  const input = connectionInput(local.baseUrl.replace('/v1', '/fixture-route/v1'), {
    model: 'relay-fixture-model', apiKey: { action: 'set', value: 'fixture-model-key' }
  });
  const target = { kind: 'draft', input };
  const initial = await host.getSettings();
  assert.deepEqual(await host.discoverModels(target), { ok: true, models: ['relay-fixture-model'] });
  const testResult = await host.testConnection(target);
  assert.equal(testResult.ok, true);
  assert.equal(testResult.sample, undefined);
  assert.deepEqual(await host.getSettings(), initial);
  assert.equal(fs.existsSync(path.join(dir, SECRETS_FILE_NAME)), false);

  const created = await host.saveConnection(null, input);
  assert.equal(created.ok, true);
  const reopened = await createModelHost({ settingsDir: dir, safeStorage: fakeSafeStorage() });
  const saved = (await reopened.listConnections())[0];
  assert.equal(saved.hasApiKey, true);
  assert.equal(JSON.stringify(saved).includes('fixture-model-key'), false);
  assert.equal((await reopened.testConnection({ kind: 'saved', id: saved.id })).ok, true);

  const changeEndpoint = { ...input, baseUrl: local.baseUrl, apiKey: { action: 'keep' } };
  const edit = await reopened.testConnection({ kind: 'draft', baseId: saved.id, input: changeEndpoint });
  assert.equal(edit.ok, false);
  assert.equal(edit.error.kind, 'auth');
  assert.equal(local.hits.at(-1).headers.authorization, undefined);
  assert.equal((await reopened.listConnections())[0].baseUrl, input.baseUrl);

  const sameEndpoint = { ...input, baseUrl: input.baseUrl + '/', apiKey: { action: 'keep' } };
  assert.equal((await reopened.testConnection({ kind: 'draft', baseId: saved.id, input: sameEndpoint })).ok, true);
  assert.equal(local.hits.at(-1).headers.authorization, 'Bearer fixture-model-key');
});

test('unreadable saved key is not reported as usable and does not send an anonymous loopback request', async () => {
  const local = await startServer((_req, res) => sendJson(res, 200, chatOk('OK')));
  const settingsDir = tempDir();
  const first = await createModelHost({ settingsDir, safeStorage: fakeSafeStorage() });
  const result = await first.saveConnection(null, connectionInput(local.baseUrl));
  assert.equal(result.ok, true);
  const reopened = await createModelHost({ settingsDir, safeStorage: {
    ...fakeSafeStorage(),
    decryptStringAsync: async () => { throw Error('cipher unavailable in new process'); }
  } });
  const [conn] = await reopened.listConnections();
  assert.equal(conn.hasApiKey, false);
  assert.equal(conn.keyNeedsReentry, true);
  assert.equal((await reopened.testConnection(conn.id)).error.kind, 'key_missing');
  assert.equal((await reopened.discoverModels(conn.id)).error.kind, 'key_missing');
  assert.equal(local.hits.length, 0);
});

test('Windows model cipher can read its ciphertext from a separate Node process', { skip: process.platform !== 'win32' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const adapter = fileURLToPath(new URL('../dist-electron/main/services/windows-model-cipher.js', import.meta.url));
  const script = `
    const {createWindowsModelCipher} = require(process.argv[1]);
    const cipher = createWindowsModelCipher({decrypt: async()=>{throw Error('wrong ciphertext format')}});
    const fixture = 'isolated-test-value';
    if (process.argv[2] === 'write') {
      cipher.encrypt(fixture).then((b)=>process.stdout.write(b.toString('base64'))).catch(()=>process.exitCode=1);
    } else {
      const fs=require('node:fs');
      cipher.decrypt(Buffer.from(fs.readFileSync(0,'ascii'),'base64'))
        .then((str)=>{process.exitCode = str === fixture ? 0 : 1}).catch(()=>process.exitCode=1);
    }
  `;
  const written = spawnSync(process.execPath, ['-e', script, adapter, 'write'], { windowsHide: true, timeout: 10000 });
  assert.equal(written.status, 0);
  assert.ok(written.stdout.length > 0);
  const reopened = spawnSync(process.execPath, ['-e', script, adapter, 'read'], {
    input: written.stdout, windowsHide: true, timeout: 10000
  });
  assert.equal(reopened.status, 0);
});

// ---------- Gemini 离线请求与错误 ----------

test('Gemini：请求地址固定、Key 走 Header、无 Cookie，并内联选中图片', async () => {
  const gemini = fakeGemini(() => ({ body: geminiOk(JSON.stringify(GEMINI_DRAFT)) }));
  const text = await generateText(
    {
      id: 'conn_g',
      name: 'Gemini',
      protocol: 'gemini',
      baseUrl: 'https://evil.example.com/v1',
      model: 'gemini-2.5-flash',
      vision: 'yes',
      apiKey: 'AIza-host-test-KEY',
      revision: 1
    },
    {
      system: '系统提示',
      user: '用户提示',
      maxTokens: 4000,
      json: true,
      images: [{ mimeType: 'image/png', base64: 'QUFBQUFB' }]
    },
    { fetchImpl: gemini.fetchImpl, timeoutMs: 5000 }
  );

  assert.equal(JSON.parse(text.text).title, GEMINI_DRAFT.title);
  const call = gemini.calls[0];
  // 新端点不能被运行时地址覆盖：Gemini 固定使用官方地址
  assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(call.init.headers['x-goog-api-key'], 'AIza-host-test-KEY');
  assert.doesNotMatch(call.url, /AIza/);
  assert.equal(call.init.redirect, 'manual');
  assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.headers.Cookie, undefined);
  const body = JSON.parse(call.init.body);
  assert.equal(body.systemInstruction.parts[0].text, '系统提示');
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(body.contents[0].parts[1], { inlineData: { mimeType: 'image/png', data: 'QUFBQUFB' } });
});

test('Gemini：合成响应多段文本拼接，空候选与空文本分别归类', async () => {
  const multi = fakeGemini(() => ({
    body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"a":' }, { text: '1}' }] } }] }
  }));
  const ok = await generateText(geminiRuntime(), { user: 'u', maxTokens: 10 }, { fetchImpl: multi.fetchImpl, timeoutMs: 5000 });
  assert.equal(ok.text, '{"a":1}');

  const empty = fakeGemini(() => ({ body: { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] } }));
  await assert.rejects(generateText(geminiRuntime(), { user: 'u', maxTokens: 10 }, { fetchImpl: empty.fetchImpl, timeoutMs: 5000 }), (error) => {
    assert.equal(toModelErrorInfo(error).kind, 'empty_output');
    return true;
  });

  const noCandidates = fakeGemini(() => ({ body: {} }));
  await assert.rejects(generateText(geminiRuntime(), { user: 'u', maxTokens: 10 }, { fetchImpl: noCandidates.fetchImpl, timeoutMs: 5000 }), (error) => {
    assert.equal(toModelErrorInfo(error).kind, 'invalid_response');
    return true;
  });
});

test('Gemini：安全拦截与限流返回固定描述，不泄露上游内容', async () => {
  const blocked = fakeGemini(() => ({ body: { promptFeedback: { blockReason: 'SAFETY' } } }));
  await assert.rejects(generateText(geminiRuntime(), { user: 'u', maxTokens: 10 }, { fetchImpl: blocked.fetchImpl, timeoutMs: 5000 }), (error) => {
    const info = toModelErrorInfo(error);
    assert.equal(info.kind, 'content_filtered');
    assert.doesNotMatch(info.message, /SAFETY|AIza/);
    return true;
  });

  const limited = fakeGemini(() => ({ status: 429, body: { error: { message: 'quota for AIza-leaked' } } }));
  await assert.rejects(generateText(geminiRuntime(), { user: 'u', maxTokens: 10 }, { fetchImpl: limited.fetchImpl, timeoutMs: 5000 }), (error) => {
    const info = toModelErrorInfo(error);
    assert.equal(info.kind, 'quota');
    assert.equal(info.httpStatus, 429);
    assert.doesNotMatch(JSON.stringify(info), /AIza-leaked/);
    return true;
  });

  const busy = fakeGemini(() => ({ status: 429, body: { error: { message: 'slow down' } } }));
  await assert.rejects(generateText(geminiRuntime(), { user: 'u', maxTokens: 10 }, { fetchImpl: busy.fetchImpl, timeoutMs: 5000 }), (error) => {
    assert.equal(toModelErrorInfo(error).kind, 'rate_limited');
    return true;
  });
});

function geminiRuntime() {
  return {
    id: 'conn_g',
    name: 'Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
    vision: 'yes',
    apiKey: 'AIza-host-test-KEY',
    revision: 1
  };
}

// ---------- 配置迁移（集成工厂） ----------

test('迁移：旧版 Gemini 明文 Key 加密落盘，视图与配置文件不含明文，并可用于生成', async () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, SETTINGS_FILE_NAME),
    JSON.stringify({ mode: 'llm', provider: 'gemini', baseUrl: '', apiKey: 'AIza-legacy-KEY', model: 'gemini-2.5-flash' })
  );
  const gemini = fakeGemini(() => ({ body: geminiOk(JSON.stringify(GEMINI_DRAFT)) }));
  const host = await createModelHost({ settingsDir: dir, safeStorage: fakeSafeStorage(), fetchImpl: gemini.fetchImpl });

  const view = await host.getSettings();
  assert.equal(view.mode, 'llm');
  assert.equal(view.persistent, true);
  assert.equal(view.connections[0].id, MIGRATED_CONNECTION_ID);
  assert.equal(view.connections[0].protocol, 'gemini');
  assert.equal(view.connections[0].hasApiKey, true);
  assert.doesNotMatch(JSON.stringify(view), /AIza-legacy-KEY/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, SETTINGS_FILE_NAME), 'utf8'), /AIza-legacy-KEY/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, SECRETS_FILE_NAME), 'utf8'), /AIza-legacy-KEY/);

  const out = await host.executePlatform(request());
  assert.equal(out.ok, true);
  assert.equal(out.modeUsed, 'llm');
  assert.equal(gemini.calls[0].init.headers['x-goog-api-key'], 'AIza-legacy-KEY');
});

// ---------- 单平台入口 ----------

test('无附件时仅用用户指令生成 CSDN 稿件', async () => {
  const server = await startServer((_req, res) => sendJson(res, 200, chatOk(JSON.stringify(XHS_DRAFT))));
  const host = await createModelHost({ settingsDir: tempDir(), safeStorage: fakeSafeStorage() });
  await host.setMode('llm');
  assert.equal((await host.saveConnection(null, connectionInput(server.baseUrl))).ok, true);
  const result = await host.executePlatform(request({ platformId: 'csdn', materials: [] }));
  assert.equal(result.ok, true);
  assert.equal(result.draft.platform, 'csdn');
  assert.equal(server.hits.length, 1);
});

test('集成入口：每次调用只发起一次生成，只返回目标平台草稿', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk(JSON.stringify(XHS_DRAFT))));
  const dir = tempDir();
  const host = await createModelHost({ settingsDir: dir, safeStorage: fakeSafeStorage(), fetchImpl: fetch });
  await host.setMode('llm');
  const saved = await host.saveConnection(null, connectionInput(server.baseUrl));
  assert.equal(saved.ok, true);

  const xhs = await host.executePlatform(request({ platformId: 'xhs' }));
  assert.equal(xhs.ok, true);
  assert.equal(xhs.platformId, 'xhs');
  assert.equal(xhs.draft.platform, 'xhs');
  assert.equal(server.hits.length, 1);

  const csdn = await host.executePlatform(request({ requestId: 'req_host_2', platformId: 'csdn' }));
  assert.equal(csdn.ok, true);
  assert.equal(csdn.platformId, 'csdn');
  assert.equal(csdn.draft.platform, 'csdn');
  assert.equal(server.hits.length, 2);
});

test('集成入口：无效平台直接失败且不发请求', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk(JSON.stringify(XHS_DRAFT))));
  const host = await createModelHost({ settingsDir: tempDir(), safeStorage: fakeSafeStorage(), fetchImpl: fetch });
  await host.setMode('llm');
  await host.saveConnection(null, connectionInput(server.baseUrl));
  const out = await host.executePlatform({ ...request(), platformId: 'weibo' });
  assert.equal(out.ok, false);
  assert.equal(out.error.code, 'INVALID_REQUEST');
  assert.equal(server.hits.length, 0);
});

test('图片：只发送可用且被勾选的图片；渲染进程指定的非法 id 被忽略', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk(JSON.stringify(XHS_DRAFT))));
  const host = await createModelHost({
    settingsDir: tempDir(),
    safeStorage: fakeSafeStorage(),
    fetchImpl: fetch,
    resolveSelection: async () => ({
      availableImageIds: ['img_a', 'img_b'],
      selectedImageIds: ['img_a', 'img_outside'],
      images: [
        { id: 'img_a', name: 'a.jpg', mimeType: 'image/jpeg', base64: 'QUFBQUFB' },
        { id: 'img_b', name: 'b.jpg', mimeType: 'image/jpeg', base64: 'QkJCQkJC' },
        { id: 'img_outside', name: 'x.jpg', mimeType: 'image/jpeg', base64: 'WFhYWFg=' }
      ]
    })
  });
  await host.setMode('llm');
  await host.saveConnection(null, connectionInput(server.baseUrl, { vision: 'yes' }));

  const out = await host.executePlatform(request());
  assert.equal(out.ok, true);
  const sent = server.hits[0].body;
  assert.match(sent, /QUFBQUFB/);
  assert.doesNotMatch(sent, /QkJCQkJC/);
  assert.doesNotMatch(sent, /WFhYWFg/);
});

test('图片：纯文本模型保留本地附件，不发送文件名或图片数据', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk(JSON.stringify(XHS_DRAFT))));
  const host = await createModelHost({
    settingsDir: tempDir(),
    safeStorage: fakeSafeStorage(),
    fetchImpl: fetch,
    resolveSelection: async () => ({
      availableImageIds: ['img_a'],
      selectedImageIds: ['img_a'],
      images: [{ id: 'img_a', name: 'a.jpg', mimeType: 'image/jpeg', base64: 'QUFBQUFB' }]
    })
  });
  await host.setMode('llm');
  await host.saveConnection(null, connectionInput(server.baseUrl, { vision: 'no' }));
  const out = await host.executePlatform(request());
  assert.equal(out.ok, true);
  assert.doesNotMatch(server.hits[0].body, /QUFBQUFB|image_url|a\.jpg/);
  assert.ok(out.notice);
});

test('视频素材只以引用出现，正文不进入模型请求；宿主路径字段不转发', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk(JSON.stringify(XHS_DRAFT))));
  const host = await createModelHost({ settingsDir: tempDir(), safeStorage: fakeSafeStorage(), fetchImpl: fetch });
  await host.setMode('llm');
  await host.saveConnection(null, connectionInput(server.baseUrl));
  const out = await host.executePlatform(
    request({
      materials: [
        { id: 'm1', kind: 'text', title: '发布说明', content: '稿窗 v0.1.0 基于 Electron 45.5.0 开发。', sourcePath: 'C:/secret/local.txt' },
        { id: 'v1', kind: 'video', title: '演示视频', content: 'VIDEO_BODY_SHOULD_NOT_LEAK', url: 'https://example.com/v' }
      ]
    })
  );
  assert.equal(out.ok, true);
  assert.doesNotMatch(server.hits[0].body, /VIDEO_BODY_SHOULD_NOT_LEAK|C:\/secret|sourcePath/);
  assert.match(server.hits[0].body, /演示视频/);
});

test('宿主视图：测试连接只返回摘要，不透传样例，不含 Key', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk('OK')));
  const host = await createModelHost({ settingsDir: tempDir(), safeStorage: fakeSafeStorage(), fetchImpl: fetch });
  const saved = await host.saveConnection(null, connectionInput(server.baseUrl));
  const result = await host.testConnection(saved.connectionId);
  assert.equal(result.ok, true);
  assert.equal(result.model, 'fake-model');
  assert.equal('sample' in result, false);
  assert.equal(typeof result.latencyMs, 'number');
  assert.doesNotMatch(JSON.stringify(result), /sk-host-test-777/);
  assert.doesNotMatch(JSON.stringify(await host.getSettings()), /sk-host-test-777/);
});

test('宿主视图：安全存储不可用时 Key 仅会话有效，且不写明文', async () => {
  const dir = tempDir();
  const host = await createModelHost({ settingsDir: dir, safeStorage: fakeSafeStorage({ available: false }), fetchImpl: fetch });
  const saved = await host.saveConnection(null, connectionInput('http://127.0.0.1:9/v1'));
  assert.equal(saved.ok, true);
  assert.ok(saved.notice);
  assert.equal((await host.getSettings()).secretStorageAvailable, false);
  const files = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');
  assert.doesNotMatch(files, /sk-host-test-777/);
});

test('迁移：安全存储不可用时保留旧版文件字节不变，且新 Key 不落盘', async () => {
  const dir = tempDir();
  const legacy = JSON.stringify({ mode: 'llm', provider: 'gemini', baseUrl: '', apiKey: 'AIza-legacy-KEY', model: 'gemini-2.5-flash' });
  fs.writeFileSync(path.join(dir, SETTINGS_FILE_NAME), legacy);
  const host = await createModelHost({ settingsDir: dir, safeStorage: fakeSafeStorage({ available: false }), fetchImpl: fetch });
  const view = await host.getSettings();
  assert.equal(view.secretStorageAvailable, false);
  assert.equal(fs.readFileSync(path.join(dir, SETTINGS_FILE_NAME), 'utf8'), legacy);
  assert.equal(fs.existsSync(path.join(dir, SECRETS_FILE_NAME)), false);
});
