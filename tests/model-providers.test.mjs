import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { normalizeEndpoint } from '../dist-electron/main/services/endpoint.js';
import { testConnection, discoverModels, generateText } from '../dist-electron/main/services/model-client.js';
import {
  ModelSettingsStore,
  MIGRATED_CONNECTION_ID,
  NOTICE_SESSION_ONLY
} from '../dist-electron/main/services/model-store.js';
import { generateForPlatform, parseModelJson } from '../dist-electron/main/services/creator-model.js';

const tmpRoots = [];
const servers = [];

test.after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise((resolve) => s.close(resolve));
  }
  for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

/** 启动本地假服务。handler(req, res, body) 决定响应。 */
async function startServer(handler) {
  const hits = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      hits.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body, hits);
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

function chatOk(content) {
  return { choices: [{ message: { content }, finish_reason: 'stop' }] };
}

function runtimeOf(baseUrl, overrides = {}) {
  return {
    id: 'conn_test',
    name: '测试连接',
    protocol: 'openai-compatible',
    baseUrl,
    model: 'fake-model',
    vision: 'unknown',
    apiKey: 'sk-test-123',
    revision: 1,
    ...overrides
  };
}

/** 假加密：仅用于测试，把明文加上前缀后编码。 */
function fakeCipher({ available = true, decryptResult = null } = {}) {
  return {
    isAvailable: async () => available,
    encrypt: async (text) => Buffer.from(`enc:${text}`, 'utf8'),
    decrypt: async (buf) => (decryptResult !== null ? decryptResult : buf.toString('utf8').replace(/^enc:/, ''))
  };
}

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-providers-'));
  tmpRoots.push(dir);
  return dir;
}

function storePaths(dir) {
  return { settingsFilePath: path.join(dir, 'model-settings.json'), secretsFilePath: path.join(dir, 'model-secrets.json') };
}

// ---------- 端点规则 ----------

test('endpoint: 非回环地址强制 HTTPS，回环地址允许 HTTP，且不自动补 /v1', () => {
  assert.equal(normalizeEndpoint('openai-compatible', 'http://api.example.com/v1').ok, false);
  assert.equal(normalizeEndpoint('openai-compatible', 'https://api.example.com/v1').ok, true);
  const local = normalizeEndpoint('openai-compatible', 'http://127.0.0.1:11434/v1/');
  assert.equal(local.ok, true);
  assert.equal(local.baseUrl, 'http://127.0.0.1:11434/v1');
  const noVersion = normalizeEndpoint('openai-compatible', 'https://relay.example.com');
  assert.equal(noVersion.ok, true);
  assert.equal(noVersion.baseUrl, 'https://relay.example.com');
});

test('endpoint: 拒绝 userinfo、query 与 fragment', () => {
  assert.equal(normalizeEndpoint('openai-compatible', 'https://user:pw@api.example.com/v1').ok, false);
  assert.equal(normalizeEndpoint('openai-compatible', 'https://api.example.com/v1?key=1').ok, false);
  assert.equal(normalizeEndpoint('openai-compatible', 'https://api.example.com/v1#x').ok, false);
});

test('官方 GLM-5.3-Flash：为思考预留预算，截断可重试一次，不能拿思考当正文', async () => {
  const calls = [];
  const runtime = runtimeOf('https://open.bigmodel.cn/api/paas/v4', { model: 'glm-5.3-flash' });
  const result = await testConnection(runtime, { fetchImpl: async (url, init) => {
    assert.equal(url, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
    const req = JSON.parse(init.body);
    calls.push(req);
    return Response.json(calls.length === 1 ? { choices: [{
      finish_reason: 'length', message: { content: '', reasoning_content: 'fixture thinking only' }
    }] } : chatOk('OK'));
  } });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(result.sample, 'OK');
  assert.deepEqual(calls.map(x => x.max_tokens), [1024, 4096]);
  assert.ok(calls.every(x => x.reasoning_effort === 'low' && x.thinking === undefined));
});

test('重试仍无正文保留失败；第三方同名模型不继承官方 GLM 请求参数', async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return Response.json({ choices: [{
      finish_reason: 'length', message: { content: '', reasoning_content: 'fixture thinking only' }
    }] });
  };
  const withoutText = await testConnection(runtimeOf('https://open.bigmodel.cn/api/paas/v4', { model: 'glm-5.3-flash' }), { fetchImpl });
  assert.equal(withoutText.ok, false);
  assert.equal(withoutText.error.kind, 'empty_output');
  assert.equal(withoutText.sample, undefined);
  assert.equal(calls.length, 2);
  calls.length = 0;
  const thirdParty = await testConnection(runtimeOf('https://relay.example.com/v1', { model: 'glm-5.3-flash' }), { fetchImpl });
  assert.equal(thirdParty.ok, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].max_tokens, 16);
  assert.equal(calls[0].reasoning_effort, undefined);
});

// ---------- 连接测试与文本请求 ----------

test('成功：连接测试发送真实文本请求并返回样例', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk('OK')));
  const result = await testConnection(runtimeOf(server.baseUrl), { fetchImpl: fetch });
  assert.equal(result.ok, true);
  assert.equal(result.sample, 'OK');
  assert.equal(result.attempts, 1);
  assert.equal(server.hits.length, 1);
  assert.equal(server.hits[0].url, '/v1/chat/completions');
  assert.equal(server.hits[0].headers.authorization, 'Bearer sk-test-123');
  assert.equal(JSON.parse(server.hits[0].body).max_tokens, 16);
});

test('兼容响应：content 为文本数组时只取正文，忽略 reasoning_content', async () => {
  const server = await startServer((req, res) =>
    sendJson(res, 200, {
      choices: [
        {
          finish_reason: 'stop',
          message: {
            reasoning_content: '思考过程不应出现',
            content: [
              { type: 'text', text: 'OK' },
              { type: 'image', url: 'x' },
              { type: 'text', text: '!' }
            ]
          }
        }
      ]
    })
  );
  const result = await testConnection(runtimeOf(server.baseUrl), { fetchImpl: fetch });
  assert.equal(result.ok, true);
  assert.equal(result.sample, 'OK!');
});

test('兼容：端点拒绝 max_tokens 时改用 max_completion_tokens 重试一次', async () => {
  const server = await startServer((req, res, body) => {
    if (JSON.parse(body).max_tokens !== undefined) {
      sendJson(res, 400, { error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens'." } });
    } else {
      sendJson(res, 200, chatOk('OK'));
    }
  });
  const result = await testConnection(runtimeOf(server.baseUrl), { fetchImpl: fetch });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(server.hits.length, 2);
  assert.equal(JSON.parse(server.hits[1].body).max_completion_tokens, 16);
});

test('发现失败后仍可手填模型名', async () => {
  const server = await startServer((req, res) => sendJson(res, 404, { error: { message: 'not found' } }));
  const discovery = await discoverModels(runtimeOf(server.baseUrl), { fetchImpl: fetch });
  assert.equal(discovery.ok, false);
  assert.ok(discovery.error);
  assert.deepEqual(discovery.models, []);

  const dir = tempDir();
  const store = await ModelSettingsStore.open({ ...storePaths(dir), cipher: fakeCipher(), fetchImpl: fetch });
  const saved = await store.saveConnection(null, {
    name: '中转',
    protocol: 'openai-compatible',
    baseUrl: server.baseUrl,
    model: '',
    vision: 'unknown',
    apiKey: { action: 'set', value: 'sk-manual-1' }
  });
  assert.equal(saved.ok, true);
  const view = await store.setModel(saved.connectionId, 'manual-model');
  const conn = view.connections.find((c) => c.id === saved.connectionId);
  assert.equal(conn.model, 'manual-model');
  assert.deepEqual(conn.models, [{ id: 'manual-model', source: 'manual' }]);
});

test('超时：超过 timeoutMs 返回 timeout', async () => {
  const server = await startServer((req, res) => {
    const timer = setTimeout(() => sendJson(res, 200, chatOk('late')), 2000);
    timer.unref();
  });
  const result = await testConnection(runtimeOf(server.baseUrl), { fetchImpl: fetch, timeoutMs: 100 });
  assert.equal(result.ok, false);
  assert.equal(result.error.kind, 'timeout');
});

test('取消：调用方 AbortSignal 直达网络层并返回 cancelled', async () => {
  const server = await startServer((req, res) => {
    const timer = setTimeout(() => sendJson(res, 200, chatOk('late')), 2000);
    timer.unref();
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50).unref();
  await assert.rejects(
    generateText(runtimeOf(server.baseUrl), { user: 'hi', maxTokens: 16 }, {
      fetchImpl: fetch,
      signal: controller.signal
    }),
    (error) => error.info?.kind === 'cancelled'
  );
});

test('鉴权与限流：错误描述固定，不泄露上游响应或 Key', async () => {
  const auth = await startServer((req, res) =>
    sendJson(res, 401, { error: { message: 'Incorrect API key provided: sk-test-123' } })
  );
  const authResult = await testConnection(runtimeOf(auth.baseUrl), { fetchImpl: fetch });
  assert.equal(authResult.ok, false);
  assert.equal(authResult.error.kind, 'auth');
  assert.equal(authResult.error.httpStatus, 401);
  assert.doesNotMatch(JSON.stringify(authResult), /sk-test-123|Incorrect/);

  const limited = await startServer((req, res) => sendJson(res, 429, { error: { message: 'slow down' } }));
  const rateResult = await testConnection(runtimeOf(limited.baseUrl), { fetchImpl: fetch });
  assert.equal(rateResult.error.kind, 'rate_limited');
  assert.equal(rateResult.error.retryable, true);
});

test('重定向：拒绝跟随，凭据不会发送到重定向目标', async () => {
  const target = await startServer((req, res) => sendJson(res, 200, chatOk('OK')));
  const origin = await startServer((req, res) => {
    res.writeHead(302, { Location: `${target.baseUrl}/chat/completions` });
    res.end();
  });
  const result = await testConnection(runtimeOf(origin.baseUrl), { fetchImpl: fetch });
  assert.equal(result.ok, false);
  assert.equal(result.error.kind, 'redirect_refused');
  assert.equal(target.hits.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /sk-test-123/);
});

test('回环地址无 Key 可用；非回环地址无 Key 直接失败且不发请求', async () => {
  const local = await startServer((req, res) => sendJson(res, 200, chatOk('OK')));
  const ok = await testConnection(runtimeOf(local.baseUrl, { apiKey: null }), { fetchImpl: fetch });
  assert.equal(ok.ok, true);
  assert.equal(local.hits[0].headers.authorization, undefined);

  let called = false;
  const remote = await testConnection(runtimeOf('https://relay.example.com/v1', { apiKey: null }), {
    fetchImpl: async () => {
      called = true;
      return new Response('{}');
    }
  });
  assert.equal(remote.ok, false);
  assert.equal(remote.error.kind, 'key_missing');
  assert.equal(called, false);
});

// ---------- 单平台生成（creator-contract §7.2） ----------

const XHS_DRAFT = {
  title: '稿窗预览版发布',
  body: '稿窗 v0.1.0 基于 Electron 45.5.0 开发，支持双编辑页。',
  topics: ['稿窗', 'Electron', '桌面应用', '发布说明']
};

function platformInput(baseUrl, overrides = {}) {
  return {
    requestId: 'req_1',
    platformId: 'xhs',
    instruction: '写一篇发布预告',
    materials: [{ id: 'm1', kind: 'text', title: '发布说明', content: '稿窗 v0.1.0 基于 Electron 45.5.0 开发。' }],
    currentDraft: null,
    counterpartDraft: null,
    availableImageIds: [],
    selectedImageIds: [],
    images: [],
    rewriteScope: null,
    settings: { mode: 'llm', runtime: runtimeOf(baseUrl), runtimeError: undefined },
    ...overrides
  };
}

test('单平台 llm：成功返回目标平台草稿，且 xhs 标题单行不超过 20 字', async () => {
  const server = await startServer((req, res) =>
    sendJson(res, 200, chatOk(JSON.stringify({ ...XHS_DRAFT, title: '这是一个非常非常长的小红书标题超过二十个字的情况' })))
  );
  const out = await generateForPlatform(platformInput(server.baseUrl), { fetchImpl: fetch });
  assert.equal(out.ok, true);
  assert.equal(out.modeUsed, 'llm');
  assert.equal(out.platformId, 'xhs');
  assert.equal(out.draft.generatedBy, 'llm');
  assert.ok(Array.from(out.draft.title).length <= 20);
  assert.ok(out.factCheck);
});

test('单平台 llm：不支持视觉的模型不发送文件名或图片数据', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk(JSON.stringify(XHS_DRAFT))));
  const out = await generateForPlatform(
    platformInput(server.baseUrl, {
      availableImageIds: ['img_a', 'img_b'],
      selectedImageIds: ['img_a'],
      images: [
        { id: 'img_a', name: 'a.jpg', mimeType: 'image/jpeg', base64: 'QUFBQUFB' },
        { id: 'img_b', name: 'b.jpg', mimeType: 'image/jpeg', base64: 'QkJCQkJC' }
      ]
    }),
    { fetchImpl: fetch }
  );
  assert.equal(out.ok, true);
  assert.match(out.notice ?? '', /纯文本/);
  assert.doesNotMatch(server.hits[0].body, /base64|QUFBQUFB|QkJCQkJC|a\.jpg|b\.jpg/);
});

test('单平台 llm：视觉模型只发送用户勾选的图片', async () => {
  const server = await startServer((req, res) => sendJson(res, 200, chatOk(JSON.stringify(XHS_DRAFT))));
  const out = await generateForPlatform(
    platformInput(server.baseUrl, {
      availableImageIds: ['img_a', 'img_b'],
      selectedImageIds: ['img_a'],
      images: [
        { id: 'img_a', name: 'a.jpg', mimeType: 'image/jpeg', base64: 'QUFBQUFB' },
        { id: 'img_b', name: 'b.jpg', mimeType: 'image/jpeg', base64: 'QkJCQkJC' }
      ],
      settings: { mode: 'llm', runtime: runtimeOf(server.baseUrl, { vision: 'yes' }), runtimeError: undefined }
    }),
    { fetchImpl: fetch }
  );
  assert.equal(out.ok, true);
  assert.match(server.hits[0].body, /data:image\/jpeg;base64,QUFBQUFB/);
  assert.doesNotMatch(server.hits[0].body, /QkJCQkJC/);
  assert.deepEqual(out.draft.imageIds, ['img_a']);
});

test('单平台 llm：缺少 Key 返回 AUTH_MISSING，不静默降级', async () => {
  const out = await generateForPlatform(
    platformInput('https://relay.example.com/v1', {
      settings: {
        mode: 'llm',
        runtime: null,
        runtimeError: { kind: 'key_missing', message: '缺少可用的 API Key，请在设置中输入', retryable: false }
      }
    })
  );
  assert.equal(out.ok, false);
  assert.equal(out.modeUsed, 'llm');
  assert.equal(out.error.code, 'AUTH_MISSING');
});

test('单平台 auto：外部失败时降级为本地生成并给出 notice', async () => {
  const server = await startServer((req, res) => sendJson(res, 500, { error: { message: 'boom' } }));
  const out = await generateForPlatform(platformInput(server.baseUrl, {
    settings: { mode: 'auto', runtime: runtimeOf(server.baseUrl), runtimeError: undefined }
  }), { fetchImpl: fetch });
  assert.equal(out.ok, true);
  assert.equal(out.modeUsed, 'structured-local');
  assert.match(out.notice ?? '', /降级/);
  assert.equal(out.draft.platform, 'xhs');
  assert.equal(out.draft.generatedBy, 'structured-local');
});

test('单平台：中止返回 ABORTED 且可重试', async () => {
  const controller = new AbortController();
  controller.abort();
  const out = await generateForPlatform(platformInput('http://127.0.0.1:9/v1', { signal: controller.signal }));
  assert.equal(out.ok, false);
  assert.equal(out.error.code, 'ABORTED');
  assert.equal(out.error.retryable, true);
});

test('parseModelJson 支持 Markdown 代码块包裹的 JSON', () => {
  const parsed = parseModelJson('说明\n```json\n{"title":"T","body":"B","topics":[]}\n```');
  assert.equal(parsed.title, 'T');
  assert.throws(() => parseModelJson('not json at all'));
});

// ---------- 设置存储：密钥、迁移与端点变化 ----------

test('保存连接：Key 加密落盘，配置文件与视图不含明文', async () => {
  const dir = tempDir();
  const store = await ModelSettingsStore.open({ ...storePaths(dir), cipher: fakeCipher() });
  const saved = await store.saveConnection(null, {
    name: '主连接',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    vision: 'no',
    apiKey: { action: 'set', value: 'sk-plain-999' }
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.view.connections[0].hasApiKey, true);
  assert.equal(saved.view.connections[0].keyStorage, 'safe-storage');
  assert.doesNotMatch(JSON.stringify(saved.view), /sk-plain-999/);
  assert.doesNotMatch(fs.readFileSync(storePaths(dir).settingsFilePath, 'utf8'), /sk-plain-999/);
  assert.doesNotMatch(fs.readFileSync(storePaths(dir).secretsFilePath, 'utf8'), /sk-plain-999/);
});

test('保存校验失败时不修改内存中的配置', async () => {
  const dir = tempDir();
  const store = await ModelSettingsStore.open({ ...storePaths(dir), cipher: fakeCipher() });
  const before = JSON.stringify(store.view());
  const result = await store.saveConnection(null, {
    name: '不应出现',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    vision: 'no',
    apiKey: { action: 'set', value: '   ' }
  });
  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(store.view()), before);
});

test('端点变化后已保存的 Key 不自动用于新端点', async () => {
  const dir = tempDir();
  const store = await ModelSettingsStore.open({ ...storePaths(dir), cipher: fakeCipher() });
  const saved = await store.saveConnection(null, {
    name: '主连接',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    vision: 'no',
    apiKey: { action: 'set', value: 'sk-keep-1' }
  });
  const changed = await store.saveConnection(saved.connectionId, {
    name: '主连接',
    protocol: 'openai-compatible',
    baseUrl: 'https://relay.example.com/v1',
    model: 'm1',
    vision: 'no',
    apiKey: { action: 'keep' }
  });
  assert.equal(changed.ok, true);
  const conn = changed.view.connections[0];
  assert.equal(conn.hasApiKey, false);
  assert.equal(conn.keyNeedsReentry, true);
  assert.equal(conn.lastTest, null);
  const settings = await store.creatorSettings();
  assert.equal(settings.runtime, null);
  assert.equal(settings.runtimeError?.kind, 'key_missing');
});

test('加密不可用：新 Key 仅会话有效，并告知上层，不写明文', async () => {
  const dir = tempDir();
  const store = await ModelSettingsStore.open({ ...storePaths(dir), cipher: fakeCipher({ available: false }) });
  const saved = await store.saveConnection(null, {
    name: '会话连接',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    vision: 'no',
    apiKey: { action: 'set', value: 'sk-session-7' }
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.notice, NOTICE_SESSION_ONLY);
  assert.equal(saved.view.connections[0].keyStorage, 'session-only');
  const settings = await store.creatorSettings();
  assert.equal(settings.runtime.apiKey, 'sk-session-7');
  assert.equal(fs.existsSync(storePaths(dir).secretsFilePath), false);
  assert.doesNotMatch(fs.readFileSync(storePaths(dir).settingsFilePath, 'utf8'), /sk-session-7/);
});

test('迁移成功：旧明文 Key 先加密写入并读回校验，再替换配置文件', async () => {
  const dir = tempDir();
  const paths = storePaths(dir);
  fs.writeFileSync(
    paths.settingsFilePath,
    JSON.stringify({ mode: 'llm', provider: 'openai-compatible', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-legacy-XYZ', model: 'gpt-x' })
  );
  const store = await ModelSettingsStore.open({ ...paths, cipher: fakeCipher() });
  const view = store.view();
  assert.equal(view.persistent, true);
  assert.equal(view.connections[0].id, MIGRATED_CONNECTION_ID);
  assert.equal(view.connections[0].keyStorage, 'safe-storage');
  const migrated = JSON.parse(fs.readFileSync(paths.settingsFilePath, 'utf8'));
  assert.equal(migrated.version, 2);
  assert.equal(migrated.connections[0].model, 'gpt-x');
  assert.doesNotMatch(fs.readFileSync(paths.settingsFilePath, 'utf8'), /sk-legacy-XYZ/);
  assert.doesNotMatch(fs.readFileSync(paths.secretsFilePath, 'utf8'), /sk-legacy-XYZ/);
  const settings = await store.creatorSettings();
  assert.equal(settings.runtime.apiKey, 'sk-legacy-XYZ');
});

test('迁移读回校验失败：旧配置文件字节不变，并提示待迁移', async () => {
  const dir = tempDir();
  const paths = storePaths(dir);
  const legacy = JSON.stringify({ mode: 'llm', provider: 'openai-compatible', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-legacy-XYZ', model: 'gpt-x' });
  fs.writeFileSync(paths.settingsFilePath, legacy);
  const store = await ModelSettingsStore.open({ ...paths, cipher: fakeCipher({ decryptResult: 'something-else' }) });
  assert.equal(fs.readFileSync(paths.settingsFilePath, 'utf8'), legacy);
  const view = store.view();
  assert.equal(view.persistent, false);
  assert.equal(view.connections[0].keyStorage, 'session-only');
  assert.doesNotMatch(fs.readFileSync(paths.secretsFilePath, 'utf8'), /sk-legacy-XYZ/);
});

test('加密不可用：迁移保留 v1 原样，不扩散明文，Key 仅会话使用', async () => {
  const dir = tempDir();
  const paths = storePaths(dir);
  const legacy = JSON.stringify({ mode: 'auto', provider: 'gemini', baseUrl: '', apiKey: 'sk-legacy-QQ', model: 'gemini-x' });
  fs.writeFileSync(paths.settingsFilePath, legacy);
  const store = await ModelSettingsStore.open({ ...paths, cipher: fakeCipher({ available: false }) });
  assert.equal(fs.readFileSync(paths.settingsFilePath, 'utf8'), legacy);
  assert.equal(fs.existsSync(paths.secretsFilePath), false);
  assert.equal(store.view().persistent, false);
  const settings = await store.creatorSettings();
  assert.equal(settings.runtime.apiKey, 'sk-legacy-QQ');
});
