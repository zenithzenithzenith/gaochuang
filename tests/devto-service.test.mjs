// DEV Community (Forem API v1) 模拟回归测试：
// - 强制 published: false 创建未发布稿，读回 /api/articles/me/unpublished 核对同一 ID 与文字；
// - 同 ID 更新前必须先查 /api/articles/me/unpublished 确认目标仍在当前账号未发布列表；
// - 若目标已公开发布或不属于当前账号未发布稿，更新被严格拒绝；
// - 新建超时/5xx 等结果不确定时先核对未发布列表，找回已有草稿避免重复建稿；
// - 并发保存拦住，API Key 经安全存储加密不落明文，本地图片随发布包导出，本地英文技术稿生成。

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createDevtoService,
  exportDevtoPublishBundle,
  hashDevtoContent
} from '../dist-electron/main/services/devto-service.js';
import {
  normalizeDevtoTags,
  validateDevtoDraft
} from '../dist-electron/shared/devto.js';
import { generateLocalDraftForPlatform } from '../dist-electron/main/agent.js';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeCipher() {
  return {
    isAvailable: async () => true,
    encrypt: async (text) => Buffer.from(`ENC::${text}`, 'utf8'),
    decrypt: async (buf) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('ENC::')) throw new Error('bad cipher');
      return s.slice(5);
    }
  };
}

async function startFakeForemServer(t, initialOptions = {}) {
  const state = {
    expectedApiKey: initialOptions.apiKey || 'devto_test_secret_key_999',
    nextId: 1001,
    articles: new Map(),
    createCalls: 0,
    updateCalls: 0,
    unpublishedCalls: 0,
    lastCreatePayload: null,
    lastUpdatePayload: null,
    failNextCreateWith: null, // 'timeout-after-insert' | '500-after-insert' | '500-no-insert'
    tamperReadbackBody: false,
    failUnpublishedOnce: false
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const apiKey = req.headers['api-key'];
    const accept = req.headers.accept || '';
    if (apiKey !== state.expectedApiKey) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized', status: 401 }));
      return;
    }
    if (!String(accept).includes('application/vnd.forem.api-v1+json')) {
      res.writeHead(406, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'missing Forem v1 Accept header' }));
      return;
    }

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const jsonBody = rawBody ? JSON.parse(rawBody) : null;

    if (req.method === 'GET' && url.pathname === '/api/articles/me/unpublished') {
      state.unpublishedCalls += 1;
      if (state.failUnpublishedOnce) {
        state.failUnpublishedOnce = false;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'service temporarily unavailable' }));
        return;
      }
      const list = [...state.articles.values()]
        .filter((a) => !a.published)
        .map((a) => ({
          ...a,
          body_markdown: state.tamperReadbackBody ? `${a.body_markdown}\n[TAMPERED]` : a.body_markdown
        }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(list));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/articles') {
      state.createCalls += 1;
      const art = jsonBody?.article || {};
      state.lastCreatePayload = art;
      const mode = state.failNextCreateWith;
      state.failNextCreateWith = null;

      const insertArticle = () => {
        const id = state.nextId++;
        const record = {
          id,
          title: art.title,
          body_markdown: art.body_markdown,
          published: Boolean(art.published),
          published_at: art.published ? new Date().toISOString() : null,
          tag_list: Array.isArray(art.tags) ? art.tags : [],
          canonical_url: art.canonical_url ?? null,
          cover_image: art.main_image ?? null,
          url: `https://dev.to/testauthor/draft-${id}`,
          user: { username: 'testauthor' }
        };
        state.articles.set(id, record);
        return record;
      };

      if (mode === '500-after-insert') {
        insertArticle();
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'upstream proxy reset after commit' }));
        return;
      }
      if (mode === '500-no-insert') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'internal error before commit' }));
        return;
      }
      if (mode === 'timeout-after-insert') {
        insertArticle();
        // Hold response longer than client timeout so AbortController fires
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(201, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: state.nextId - 1 }));
          }
        }, 600);
        return;
      }

      const created = insertArticle();
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(created));
      return;
    }

    const putMatch = url.pathname.match(/^\/api\/articles\/(\d+)$/);
    if (req.method === 'PUT' && putMatch) {
      state.updateCalls += 1;
      const id = Number(putMatch[1]);
      const existing = state.articles.get(id);
      if (!existing) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      const art = jsonBody?.article || {};
      state.lastUpdatePayload = art;
      const updated = {
        ...existing,
        title: art.title ?? existing.title,
        body_markdown: art.body_markdown ?? existing.body_markdown,
        published: Boolean(art.published),
        published_at: art.published ? new Date().toISOString() : null,
        tag_list: Array.isArray(art.tags) ? art.tags : existing.tag_list,
        canonical_url: art.canonical_url ?? existing.canonical_url,
        cover_image: art.main_image ?? existing.cover_image
      };
      state.articles.set(id, updated);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(updated));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unhandled route' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const addr = server.address();
  return { baseUrl: `http://127.0.0.1:${addr.port}`, state };
}

test('DEV tags & draft validation enforce <=4 lowercase alphanumeric tags and HTTPS URLs', () => {
  assert.deepEqual(
    normalizeDevtoTags(['#TypeScript', 'Electron-JS', 'Node.js', '中文标签', 'DevTools', 'extra']),
    ['typescript', 'electronjs', 'nodejs', 'devtools']
  );

  const badUrl = validateDevtoDraft({
    title: 'Hello DEV',
    body: '## Body',
    topics: ['typescript'],
    canonicalUrl: 'http://insecure.example.com/post',
    coverImageUrl: 'ftp://bad.example.com/cover.png',
    imageIds: ['img_1']
  });
  assert.equal(badUrl.valid, false);
  assert.equal(badUrl.errors.length, 2);
  assert.ok(badUrl.warnings.some((w) => w.includes('本地图片')));

  const good = validateDevtoDraft({
    title: 'Shipping Offline-First Electron Apps',
    body: '## Highlights\n\n```ts\nconsole.log("ok");\n```',
    topics: ['electron', 'typescript'],
    canonicalUrl: 'https://example.com/electron-post',
    coverImageUrl: 'https://cdn.example.com/cover.png',
    imageIds: []
  });
  assert.equal(good.valid, true);
  assert.deepEqual(good.normalizedTags, ['electron', 'typescript']);
});

test('DEV service: encrypted key storage, create unpublished draft, readback verify, and same-ID update (always published: false)', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-devto-basic-');
  const { baseUrl, state } = await startFakeForemServer(t);
  const service = createDevtoService({
    storageDir: dir,
    cipher: makeFakeCipher(),
    fetchImpl: fetch
  });

  // Reject remote non-HTTPS base URL
  await assert.rejects(
    () => service.saveConfig({ apiKey: state.expectedApiKey, baseUrl: 'http://dev.to' }),
    /https:\/\//
  );

  const cfg = await service.saveConfig({ apiKey: state.expectedApiKey, baseUrl });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.persistent, true);
  const diskConfig = fs.readFileSync(path.join(dir, 'devto-config.json'), 'utf8');
  assert.equal(diskConfig.includes(state.expectedApiKey), false, 'API Key 不得明文落盘');

  // 1. Create unpublished draft
  const created = await service.saveUnpublishedDraft({
    title: 'Draft-First Electron Workflow',
    bodyMarkdown: '## Architecture\n\n```bash\nnpm run build\n```',
    tags: ['#Electron', 'TypeScript', 'DevTools', 'WebDev', 'IgnoredFifth'],
    canonicalUrl: 'https://example.com/workflow',
    coverImageUrl: 'https://cdn.example.com/cover.png'
  });

  assert.equal(created.ok, true);
  assert.equal(created.stage, 'saved_verified');
  assert.equal(created.published, false);
  assert.equal(created.verified, true);
  assert.equal(created.articleId, 1001);
  assert.equal(state.createCalls, 1);
  assert.equal(state.updateCalls, 0);
  assert.equal(state.lastCreatePayload.published, false, '新建请求必须强制 published: false');
  assert.deepEqual(state.lastCreatePayload.tags, ['electron', 'typescript', 'devtools', 'webdev']);
  assert.equal(state.lastCreatePayload.canonical_url, 'https://example.com/workflow');
  assert.equal(state.lastCreatePayload.main_image, 'https://cdn.example.com/cover.png');

  // 2. Update SAME ID (must pre-check /api/articles/me/unpublished first, never create a 2nd article)
  const unpublishedBefore = state.unpublishedCalls;
  const updated = await service.saveUnpublishedDraft({
    articleId: created.articleId,
    title: 'Draft-First Electron Workflow (Revised)',
    bodyMarkdown: '## Architecture v2\n\nUpdated paragraph with `npm test`.',
    tags: ['electron', 'typescript']
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.stage, 'saved_verified');
  assert.equal(updated.articleId, 1001);
  assert.equal(updated.published, false);
  assert.equal(state.createCalls, 1, '同 ID 更新不得重复 POST 新建');
  assert.equal(state.updateCalls, 1);
  assert.equal(state.lastUpdatePayload.published, false, '更新请求必须强制 published: false');
  assert.ok(state.unpublishedCalls >= unpublishedBefore + 2, '更新前检查 + 更新后回读均需查询未发布列表');

  // 3. If target article became published externally, update MUST be refused!
  state.articles.get(1001).published = true;
  const refused = await service.saveUnpublishedDraft({
    articleId: 1001,
    title: 'Attempt to mutate published article',
    bodyMarkdown: 'Should never overwrite published post.',
    tags: ['electron']
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.errorCode, 'TARGET_NOT_UNPUBLISHED');
  assert.equal(state.updateCalls, 1, '目标不在未发布列表时绝不能发送 PUT');
});

test('DEV service: uncertain create recovers existing draft from unpublished list without duplicating', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-devto-recover-');
  const { baseUrl, state } = await startFakeForemServer(t);
  const service = createDevtoService({
    storageDir: dir,
    cipher: makeFakeCipher(),
    fetchImpl: fetch,
    timeoutMs: 200
  });
  await service.saveConfig({ apiKey: state.expectedApiKey, baseUrl });

  // Scenario A: POST times out after server inserted the draft -> service checks unpublished list and recovers ID!
  state.failNextCreateWith = 'timeout-after-insert';
  const recovered = await service.saveUnpublishedDraft({
    title: 'Timeout Recovery Technical Post',
    bodyMarkdown: '## Recovery\n\nAvoid duplicate unpublished drafts when POST times out.',
    tags: ['devtools']
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.stage, 'saved_verified');
  assert.equal(recovered.recoveredExisting, true);
  assert.equal(recovered.articleId, 1001);
  assert.equal(state.createCalls, 1);

  // Scenario B: POST returns 500 after insert AND immediate unpublished lookup fails ->
  // manual retry with checkUnpublishedBeforeCreate: true finds the existing draft BEFORE POSTing again!
  state.failNextCreateWith = '500-after-insert';
  state.failUnpublishedOnce = true;
  const uncertain = await service.saveUnpublishedDraft({
    title: 'Retry Precheck Post',
    bodyMarkdown: '## Retry\n\nSecond draft body.',
    tags: ['typescript']
  });
  assert.equal(uncertain.ok, false);
  assert.equal(uncertain.stage, 'saved_pending_verify');
  assert.equal(uncertain.pendingVerification, true);
  assert.equal(uncertain.articleId, null);
  assert.equal(state.createCalls, 2);

  const retried = await service.saveUnpublishedDraft({
    title: 'Retry Precheck Post',
    bodyMarkdown: '## Retry\n\nSecond draft body.',
    tags: ['typescript'],
    checkUnpublishedBeforeCreate: true
  });
  assert.equal(retried.ok, true);
  assert.equal(retried.recoveredExisting, true);
  assert.equal(retried.articleId, 1002);
  assert.equal(state.createCalls, 2, '重试前先核对未发布列表，不得再次 POST 重复建稿');

  // Scenario C: Readback text mismatch -> saved_pending_verify (never false saved_verified)
  state.tamperReadbackBody = true;
  const mismatch = await service.verifyUnpublishedDraft({
    articleId: 1002,
    title: 'Retry Precheck Post',
    bodyMarkdown: '## Retry\n\nSecond draft body.'
  });
  assert.equal(mismatch.stage, 'saved_pending_verify');
  assert.equal(mismatch.verified, false);
  assert.equal(mismatch.pendingVerification, true);
  assert.equal(mismatch.errorCode, 'READBACK_MISMATCH');
});

test('DEV publish bundle export writes unpublished front matter and copies local images; local generator produces English Markdown', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-devto-export-');
  const imgPath = path.join(dir, 'diagram.png');
  fs.writeFileSync(imgPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const draft = generateLocalDraftForPlatform(
    'devto',
    {
      title: 'GaoChuang v0.2 Release Notes',
      sourcePath: null,
      content: '# GaoChuang v0.2\n\n- Built with Electron and TypeScript.\n- Run `npm run build` and `npm test`.\n- Limitation: local drafts stay unpublished.',
      importedAt: null,
      images: [{ id: 'img_diag', name: 'diagram.png', path: imgPath, sizeBytes: 8 }]
    },
    'Focus on offline-first reliability',
    {
      platform: 'devto',
      title: '',
      body: '',
      topics: [],
      imageIds: ['img_diag'],
      canonicalUrl: 'https://example.com/gaochuang-v02',
      coverImageUrl: 'https://cdn.example.com/gaochuang-cover.png',
      updatedAt: null,
      generatedBy: 'manual',
      modelLabel: ''
    }
  );

  assert.equal(draft.platform, 'devto');
  assert.match(draft.body, /## Key Highlights/);
  assert.match(draft.body, /```bash\nnpm run build/);
  assert.ok(draft.topics.length >= 1 && draft.topics.length <= 4);
  assert.equal(draft.canonicalUrl, 'https://example.com/gaochuang-v02');
  assert.equal(draft.coverImageUrl, 'https://cdn.example.com/gaochuang-cover.png');

  const exported = await exportDevtoPublishBundle(
    draft,
    [{ id: 'img_diag', name: 'diagram.png', path: imgPath, sizeBytes: 8 }],
    path.join(dir, 'exports')
  );
  assert.equal(exported.ok, true);
  const mdText = fs.readFileSync(exported.markdownFilePath, 'utf8');
  assert.match(mdText, /published: false/);
  assert.match(mdText, /canonical_url: https:\/\/example\.com\/gaochuang-v02/);
  assert.deepEqual(exported.exportedImages, ['images/diagram.png']);
  assert.equal(fs.existsSync(path.join(exported.bundleDir, 'images', 'diagram.png')), true);
  const manifest = JSON.parse(fs.readFileSync(exported.manifestFilePath, 'utf8'));
  assert.equal(manifest.published, false);
  assert.equal(manifest.platform, 'devto');
});

test('DEV verifies Markdown faithfully and reports exact metadata coverage', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-devto-markdown-');
  const { baseUrl, state } = await startFakeForemServer(t);
  const service = createDevtoService({ storageDir: dir, cipher: null, fetchImpl: fetch });
  await service.saveConfig({ apiKey: state.expectedApiKey, baseUrl });
  const expected = {
    title: 'Whitespace  matters',
    bodyMarkdown: '    code at the very start\r\n\r\nLine one  \r\nLine two\r\n\r\n~~~text\r\n  kept spaces  \r\n~~~\r\n',
    tags: ['typescript', 'electron'],
    canonicalUrl: 'https://example.test/article',
    coverImageUrl: 'https://example.test/cover.png'
  };
  const created = await service.saveUnpublishedDraft(expected);
  assert.equal(created.verified, true);
  assert.equal(state.lastCreatePayload.body_markdown, expected.bodyMarkdown, 'submission must not trim Markdown');

  const record = state.articles.get(created.articleId);
  const verify = (draft = expected) => service.verifyUnpublishedDraft({ articleId: created.articleId, ...draft });
  record.body_markdown = expected.bodyMarkdown.replace(/\r\n/g, '\n');
  record.tag_list.reverse();
  assert.equal((await verify()).verified, true, 'line endings and tag order are not a mismatch');
  assert.equal(hashDevtoContent(expected.title, expected.bodyMarkdown), hashDevtoContent(expected.title, record.body_markdown));
  for (const bodyMarkdown of [
    record.body_markdown.replace('Line one  \n', 'Line one\n'),
    record.body_markdown.replace('    code', 'code'),
    record.body_markdown.replace('  kept spaces  \n', '  kept spaces\n')
  ]) {
    assert.notEqual(hashDevtoContent(expected.title, bodyMarkdown), hashDevtoContent(expected.title, record.body_markdown));
    const result = await verify({ ...expected, bodyMarkdown });
    assert.equal(result.verified, false);
    assert.match(result.message, /Markdown 正文/);
  }
  assert.equal((await verify({ ...expected, title: 'Whitespace matters' })).verified, false);

  record.cover_image = 'https://example.test/wrong-cover.png';
  const coverMismatch = await verify();
  assert.equal(coverMismatch.verified, false);
  assert.match(coverMismatch.message, /封面链接.*不一致/);
  delete record.cover_image;
  delete record.canonical_url;
  delete record.tag_list;
  const textOnly = await verify();
  assert.equal(textOnly.verified, true);
  assert.match(textOnly.message, /核对通过：同一 ID、未发布状态、标题和 Markdown 正文。/);
  assert.match(textOnly.message, /未提供标签、原文链接、封面链接，这些字段未核对/);
  assert.equal(state.createCalls, 1);
  assert.equal(state.updateCalls, 0);
});

test('DEV same-title concurrent exports stay isolated with truthful ordered image manifests and valid links', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-devto-integrity-');
  const first = path.join(dir, 'one.png');
  const second = path.join(dir, 'two.png');
  fs.writeFileSync(first, 'first image bytes');
  fs.writeFileSync(second, 'second image bytes');
  const assets = [
    { id: 'second', name: '例 图 (1)#.PNG', path: second, sizeBytes: 18 },
    { id: 'first', name: '例 图 (1)#.png', path: first, sizeBytes: 17 },
    { id: 'bad-file', name: 'gone.png', path: path.join(dir, 'gone.png'), sizeBytes: 1 }
  ];
  const body = '    intentional indentation\n\nHard break  \nNext line';
  const draft = { title: 'Same title', body, topics: [], imageIds: ['first', 'second', 'bad-file', 'unknown'] };
  const [partial, complete] = await Promise.all([
    exportDevtoPublishBundle(draft, assets, dir),
    exportDevtoPublishBundle({ ...draft, body: 'a different draft', imageIds: [] }, assets, dir)
  ]);
  assert.notEqual(partial.bundleDir, complete.bundleDir);
  assert.equal(partial.status, 'partial');
  assert.equal(partial.ok, false);
  assert.equal(complete.status, 'complete');
  assert.equal(complete.ok, true);
  assert.deepEqual(partial.missingAssets.map(({ id, reason }) => [id, reason]), [
    ['bad-file', 'not_found'], ['unknown', 'unlinked']
  ]);
  assert.equal(new Set(partial.exportedImages.map(f => f.toLowerCase())).size, 2);
  assert.deepEqual(partial.exportedImages.map(file => fs.readFileSync(path.join(partial.bundleDir, file), 'utf8')), [
    'first image bytes', 'second image bytes'
  ]);
  const rawManifest = fs.readFileSync(partial.manifestFilePath, 'utf8');
  const manifest = JSON.parse(rawManifest);
  assert.equal(manifest.status, 'partial');
  assert.deepEqual(manifest.missingAssets, partial.missingAssets);
  assert.deepEqual(manifest.localImages, partial.exportedImages);
  assert.deepEqual(manifest.imageFiles.map(image => image.id), ['first', 'second']);
  assert.equal(rawManifest.includes(JSON.stringify(dir).slice(1, -1)), false);
  const imageIndex = fs.readFileSync(partial.imagesMarkdownFilePath, 'utf8');
  const indexLinks = Array.from(imageIndex.matchAll(/!\[[^\]]+\]\(([^)]+)\)/g), match => match[1]);
  assert.equal(indexLinks.length, 2);
  assert.ok(indexLinks.every(url => !/[ #()]/.test(url)));
  assert.deepEqual(indexLinks.map(decodeURI).map(url => url.replace(/%23/g, '#')), partial.exportedImages);
  assert.ok(fs.readFileSync(partial.markdownFilePath, 'utf8').endsWith(body));
  assert.ok(fs.readFileSync(complete.markdownFilePath, 'utf8').endsWith('a different draft'));
});
