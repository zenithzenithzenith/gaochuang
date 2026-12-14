// 公众号防重复建稿与回执归属回归测试（主进程会话控制器）。
//
// 覆盖：
// 1. 首次存稿等待 draft/get 时修改「发布说明标题」与 importedAt，按主进程项目存档路径合并回执，
//    保留用户并行编辑，第二次保存走 draft/update（全局仅 1 次 draft/add）。
// 2. 项目存档路径切换后，旧项目回执不覆盖当前打开的新项目。
// 3. 普通项目保存传入旧快照（mediaId 为空或更旧）时，保留主进程已记录的回执。
// 4. 写盘失败（抛出磁盘异常或只读阻止）时，本次会话保留已知 mediaId 并明确提示，后续保存仍走 update。
// 5. 并行首次保存被直接拦住，绝不触发第二次 draft/add。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  FAKE_APPID,
  FAKE_APPSECRET,
  TINY_PNG_BASE64,
  startFakeWechatApi
} from './fixtures/wechat/fake-wechat-api.mjs';
import { createBridge } from '../tools/wechat-draft-bridge/src/index.mjs';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { createWechatDraftClient } from '../dist-electron/main/services/wechat-draft-client.js';
import {
  createWechatMpSessionController,
  mergeRecordedWechatReceipt,
  normalizeProjectArchivePath,
  wechatContentHash
} from '../dist-electron/main/services/wechat-mp-receipt.js';

const CLIENT_TOKEN = 'receipt-test-bridge-token-123456';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startLocalBridge(t, fakeApiBase) {
  const bridge = createBridge({
    env: {
      WECHAT_MP_APPID: FAKE_APPID,
      WECHAT_MP_APPSECRET: FAKE_APPSECRET,
      WECHAT_DRAFT_BRIDGE_TOKEN: CLIENT_TOKEN,
      WECHAT_DRAFT_BRIDGE_API_BASE: fakeApiBase,
      WECHAT_DRAFT_BRIDGE_TIMEOUT_MS: '8000'
    },
    fetchImpl: fetch
  });
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => bridge.server.close(() => resolve())));
  const { port } = bridge.server.address();
  return createWechatDraftClient({
    baseUrl: `http://127.0.0.1:${port}`,
    accessToken: CLIENT_TOKEN
  });
}

function seedProjectWithCover(dir) {
  const coverPath = path.join(dir, 'cover.png');
  fs.writeFileSync(coverPath, Buffer.from(TINY_PNG_BASE64, 'base64'));
  const store = new ProjectDiskStore(dir);
  const initial = store.loadProject();
  const project = {
    ...initial,
    material: {
      ...initial.material,
      title: '初始发布说明标题',
      importedAt: '2026-12-07 10:00:00',
      content: '测试发布说明正文。',
      images: [
        {
          id: 'img_cover_1',
          name: 'cover.png',
          path: coverPath,
          sizeBytes: fs.statSync(coverPath).size
        }
      ]
    },
    drafts: {
      ...initial.drafts,
      'wechat-mp': {
        ...initial.drafts['wechat-mp'],
        title: '公众号首发标题',
        body: '公众号首发正文内容。',
        imageIds: [],
        coverAssetId: 'img_cover_1'
      }
    }
  };
  const saved = store.saveProject(project);
  assert.equal(saved.ok, true);
  return { store, project: saved.project, coverPath };
}

function buildBridgeInput(project, req) {
  const cover = project.material.images.find((img) => img.id === req.coverAssetId);
  if (!cover) throw new Error('封面不存在');
  const buf = fs.readFileSync(cover.path);
  return {
    ...(req.mediaId ? { mediaId: req.mediaId } : {}),
    title: req.title,
    markdown: req.body,
    coverImageId: cover.id,
    images: [{ id: cover.id, mime: 'image/png', dataBase64: buf.toString('base64') }]
  };
}

test('首次存稿等待 draft/get 时修改发布说明标题，合并回执到最新项目，第二次保存走 update（仅一次 add）', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-wxmp-title-race-');
  const fake = await startFakeWechatApi();
  t.after(() => fake.close());
  const client = await startLocalBridge(t, fake.apiBase);

  const seeded = seedProjectWithCover(dir);
  let currentProject = seeded.project;
  const broadcasts = [];

  const controller = createWechatMpSessionController({
    getStoreArchivePath: () => seeded.store.projectFilePath,
    getCurrentProject: () => currentProject,
    setCurrentProject: (next) => {
      currentProject = next;
    },
    saveProjectToDisk: (next, reason, platform) => seeded.store.saveProject(next, reason, platform),
    broadcastProjectUpdated: (next) => broadcasts.push(next),
    wechatBridge: client,
    buildBridgeInput
  });

  let releaseReadback;
  let markReadbackStarted;
  const readbackRelease = new Promise((resolve) => {
    releaseReadback = resolve;
  });
  const readbackStarted = new Promise((resolve) => {
    markReadbackStarted = resolve;
  });
  fake.options.readbackHold = { started: markReadbackStarted, release: readbackRelease };

  // 1. 发起首次保存（无 mediaId）
  const firstSavePromise = controller.saveDraft({
    title: '公众号首发标题',
    body: '公众号首发正文内容。',
    bodyImageIds: [],
    coverAssetId: 'img_cover_1'
  });

  await readbackStarted;
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1);

  // 2. 等待 draft/get 期间，用户修改「发布说明标题」与 importedAt 并执行普通保存
  const editedTitle = '等待回读期间修改的发布说明标题';
  const prepared = controller.prepareOrdinaryProjectSave({
    ...currentProject,
    material: {
      ...currentProject.material,
      title: editedTitle,
      importedAt: '2026-12-07 10:30:00'
    }
  });
  const parallelSaved = seeded.store.saveProject(prepared);
  assert.equal(parallelSaved.ok, true);
  currentProject = parallelSaved.project;
  controller.syncSavedProject(currentProject);

  // 3. 放行 draft/get
  releaseReadback();
  fake.options.readbackHold = null;

  const firstRes = await firstSavePromise;
  assert.equal(firstRes.stage, 'saved_verified');
  assert.equal(firstRes.mediaId, 'draft_media_1');

  // 验证磁盘与内存：发布说明标题未回退，草稿 ID 未丢失
  const diskAfterFirst = new ProjectDiskStore(dir).loadProject();
  assert.equal(diskAfterFirst.material.title, editedTitle);
  assert.equal(diskAfterFirst.material.importedAt, '2026-12-07 10:30:00');
  assert.equal(diskAfterFirst.status.wechatMp.mediaId, 'draft_media_1');
  assert.equal(currentProject.material.title, editedTitle);
  assert.equal(currentProject.status.wechatMp.mediaId, 'draft_media_1');
  assert.ok(broadcasts.length >= 1);

  // 4. 第二次保存（即使请求未显式带 mediaId，主进程也要走 draft/update）
  const secondRes = await controller.saveDraft({
    title: '公众号二次修改标题',
    body: '公众号二次修改正文。',
    bodyImageIds: [],
    coverAssetId: 'img_cover_1'
  });
  assert.equal(secondRes.stage, 'saved_verified');
  assert.equal(secondRes.mediaId, 'draft_media_1');
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1, '两次保存只能有一次 draft/add');
  assert.equal(fake.getRequest('/cgi-bin/draft/update').length, 1, '第二次保存必须走 draft/update');
  assert.equal(fake.state.drafts.size, 1, '绝不产生重复草稿');
});

test('普通项目保存传入旧快照时保留已记录回执；项目存档路径切换时旧回执不写入新项目', async (t) => {
  const dirA = makeTempDir(t, 'gaochuang-wxmp-projA-');
  const dirB = makeTempDir(t, 'gaochuang-wxmp-projB-');
  const fake = await startFakeWechatApi();
  t.after(() => fake.close());
  const client = await startLocalBridge(t, fake.apiBase);

  const projA = seedProjectWithCover(dirA);
  const projB = seedProjectWithCover(dirB);
  let activeStore = projA.store;
  let currentProject = projA.project;

  const controller = createWechatMpSessionController({
    getStoreArchivePath: () => activeStore.projectFilePath,
    getCurrentProject: () => currentProject,
    setCurrentProject: (next) => {
      currentProject = next;
    },
    saveProjectToDisk: (next, reason, platform) => activeStore.saveProject(next, reason, platform),
    broadcastProjectUpdated: () => {},
    wechatBridge: client,
    buildBridgeInput
  });

  // 先在项目 A 创建草稿并拿到回执
  const staleSnapshotBeforeSave = structuredClone(currentProject);
  const firstRes = await controller.saveDraft({
    title: '项目 A 稿件',
    body: '项目 A 正文。',
    bodyImageIds: [],
    coverAssetId: 'img_cover_1'
  });
  assert.equal(firstRes.mediaId, 'draft_media_1');

  // 普通项目保存传入 mediaId=null 的旧快照，仅修改发布说明标题 -> 回执必须保留
  const ordinaryInput = {
    ...staleSnapshotBeforeSave,
    material: {
      ...staleSnapshotBeforeSave.material,
      title: '普通保存更新发布说明标题'
    }
  };
  assert.equal(ordinaryInput.status.wechatMp.mediaId, null);
  const preparedOrdinary = controller.prepareOrdinaryProjectSave(ordinaryInput);
  const savedOrdinary = activeStore.saveProject(preparedOrdinary);
  assert.equal(savedOrdinary.ok, true);
  currentProject = savedOrdinary.project;
  assert.equal(currentProject.material.title, '普通保存更新发布说明标题');
  assert.equal(currentProject.status.wechatMp.mediaId, 'draft_media_1');
  assert.equal(currentProject.status.wechatMp.stage, 'saved_verified');

  // 验证项目切换：对项目 A 发起回读并卡住，期间切换到项目 B，放行后回执绝不污染项目 B
  let releaseReadback;
  let markReadbackStarted;
  const readbackRelease = new Promise((resolve) => {
    releaseReadback = resolve;
  });
  const readbackStarted = new Promise((resolve) => {
    markReadbackStarted = resolve;
  });
  fake.options.readbackHold = { started: markReadbackStarted, release: readbackRelease };

  const getPromise = controller.getDraft('draft_media_1');
  await readbackStarted;

  activeStore = projB.store;
  currentProject = projB.project;

  releaseReadback();
  fake.options.readbackHold = null;
  await getPromise;

  assert.equal(currentProject.status.wechatMp.mediaId, null, '项目 B 不得混入项目 A 的草稿 ID');
  const diskB = new ProjectDiskStore(dirB).loadProject();
  assert.equal(diskB.status.wechatMp.mediaId, null);
  assert.equal(
    controller.getKnownSessionReceipt(projA.store.projectFilePath)?.mediaId,
    'draft_media_1',
    '原项目 A 的会话回执仍保留在路径映射中'
  );
  assert.notEqual(
    normalizeProjectArchivePath(projA.store.projectFilePath),
    normalizeProjectArchivePath(projB.store.projectFilePath)
  );
});

test('写盘失败时在本次会话保留已知 ID 并明确提示，后续保存仍走 update', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-wxmp-diskfail-');
  const fake = await startFakeWechatApi();
  t.after(() => fake.close());
  const client = await startLocalBridge(t, fake.apiBase);

  const seeded = seedProjectWithCover(dir);
  let currentProject = seeded.project;
  let failDiskWrites = true;
  const broadcasts = [];

  const controller = createWechatMpSessionController({
    getStoreArchivePath: () => seeded.store.projectFilePath,
    getCurrentProject: () => currentProject,
    setCurrentProject: (next) => {
      currentProject = next;
    },
    saveProjectToDisk: (next, reason, platform) => {
      if (failDiskWrites && next.status.wechatMp?.stage !== 'save_requested') {
        throw new Error('EACCES: disk is read-only after remote accepted the draft');
      }
      return seeded.store.saveProject(next, reason, platform);
    },
    broadcastProjectUpdated: (next) => broadcasts.push(next),
    wechatBridge: client,
    buildBridgeInput
  });

  // 首次保存：微信创建草稿成功，但写盘抛错
  const firstRes = await controller.saveDraft({
    title: '写盘失败测试',
    body: '写盘失败也要保住草稿 ID。',
    bodyImageIds: [],
    coverAssetId: 'img_cover_1'
  });
  assert.equal(firstRes.mediaId, 'draft_media_1');
  assert.ok(firstRes.warning, '必须返回明确的写盘失败提示');
  assert.match(firstRes.warning, /写盘失败/);
  assert.match(firstRes.warning, /draft_media_1/);
  assert.match(firstRes.message, /写盘失败/);
  assert.equal(currentProject.status.wechatMp.mediaId, 'draft_media_1');
  assert.ok(broadcasts.length >= 1);

  // 磁盘上确实还没有 mediaId；即便此时误读回旧盘快照，会话内仍记住 draft_media_1
  const diskBeforeRecovery = new ProjectDiskStore(dir).loadProject();
  assert.equal(diskBeforeRecovery.status.wechatMp.mediaId, null);
  currentProject = diskBeforeRecovery;

  // 普通项目保存也应带着已知会话 ID
  const preparedAfterReload = controller.prepareOrdinaryProjectSave({
    ...diskBeforeRecovery,
    material: { ...diskBeforeRecovery.material, title: '恢复磁盘后普通保存' }
  });
  assert.equal(preparedAfterReload.status.wechatMp.mediaId, 'draft_media_1');

  // 磁盘恢复可写后第二次保存：必须走 draft/update，不得新建第二条
  failDiskWrites = false;
  const secondRes = await controller.saveDraft({
    title: '写盘恢复后二次更新',
    body: '更新同一条草稿。',
    bodyImageIds: [],
    coverAssetId: 'img_cover_1'
  });
  assert.equal(secondRes.stage, 'saved_verified');
  assert.equal(secondRes.mediaId, 'draft_media_1');
  assert.equal(secondRes.warning, undefined);
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1);
  assert.equal(fake.getRequest('/cgi-bin/draft/update').length, 1);
  assert.equal(new ProjectDiskStore(dir).loadProject().status.wechatMp.mediaId, 'draft_media_1');
});

test('并行首次保存直接拦住，绝不触发第二次 draft/add', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-wxmp-parallel-first-');
  const fake = await startFakeWechatApi();
  t.after(() => fake.close());
  const client = await startLocalBridge(t, fake.apiBase);

  const seeded = seedProjectWithCover(dir);
  let currentProject = seeded.project;

  const controller = createWechatMpSessionController({
    getStoreArchivePath: () => seeded.store.projectFilePath,
    getCurrentProject: () => currentProject,
    setCurrentProject: (next) => {
      currentProject = next;
    },
    saveProjectToDisk: (next, reason, platform) => seeded.store.saveProject(next, reason, platform),
    broadcastProjectUpdated: () => {},
    wechatBridge: client,
    buildBridgeInput
  });

  let releaseReadback;
  let markReadbackStarted;
  const readbackRelease = new Promise((resolve) => {
    releaseReadback = resolve;
  });
  const readbackStarted = new Promise((resolve) => {
    markReadbackStarted = resolve;
  });
  fake.options.readbackHold = { started: markReadbackStarted, release: readbackRelease };

  const firstPromise = controller.saveDraft({
    title: '首次保存 A',
    body: '正文 A',
    bodyImageIds: [],
    coverAssetId: 'img_cover_1'
  });
  await readbackStarted;

  // 在首次保存仍在进行时，并发触发第二次首次保存
  const blockedRes = await controller.saveDraft({
    title: '并发首次保存 B',
    body: '正文 B',
    bodyImageIds: [],
    coverAssetId: 'img_cover_1'
  });
  assert.equal(blockedRes.errcode, 'local_save_in_flight');
  assert.equal(blockedRes.stage, 'save_requested');
  assert.match(blockedRes.message, /并行保存|重复建稿/);
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1, '被拦住的并发保存绝不能请求 draft/add');

  releaseReadback();
  fake.options.readbackHold = null;

  const firstRes = await firstPromise;
  assert.equal(firstRes.stage, 'saved_verified');
  assert.equal(firstRes.mediaId, 'draft_media_1');
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1);
  assert.equal(fake.state.drafts.size, 1);

  // 锁已释放，后续更新正常走 draft/update
  const updateRes = await controller.saveDraft({
    title: '首次完成后的更新',
    body: '更新正文',
    bodyImageIds: [],
    coverAssetId: 'img_cover_1'
  });
  assert.equal(updateRes.stage, 'saved_verified');
  assert.equal(updateRes.mediaId, 'draft_media_1');
  assert.equal(fake.getRequest('/cgi-bin/draft/add').length, 1);
  assert.equal(fake.getRequest('/cgi-bin/draft/update').length, 1);
});

test('mergeRecordedWechatReceipt: 不丢已知 mediaId，也不被更旧时间戳覆盖', () => {
  const recorded = {
    stage: 'saved_verified',
    mediaId: 'draft_media_9',
    coverMediaId: 'cover_9',
    titleSnapshot: '已存稿',
    contentHash: 'abc',
    lastSavedAt: '2026-12-07T03:00:00.000Z',
    lastVerifiedAt: '2026-12-07T03:00:00.000Z',
    lastExportDir: null,
    lastError: null,
    lastSummary: 'ok',
    pendingVerification: false,
    permissionEvidence: 'unverified'
  };
  const staleIdle = {
    ...recorded,
    stage: 'idle',
    mediaId: null,
    coverMediaId: null,
    lastSavedAt: null,
    lastVerifiedAt: null
  };
  assert.equal(mergeRecordedWechatReceipt(recorded, staleIdle).mediaId, 'draft_media_9');

  const older = {
    ...recorded,
    coverMediaId: 'cover_1',
    lastSavedAt: '2026-12-07T02:00:00.000Z',
    lastVerifiedAt: '2026-12-07T02:00:00.000Z'
  };
  assert.equal(mergeRecordedWechatReceipt(recorded, older).coverMediaId, 'cover_9');
});


// Keep this isolated from real account credentials using a direct dependency-injected bridge.
function setupReceiptProbe(seed, fake, opts = {}) {
  let current = opts.current ?? seed.store.loadProject();
  const controller = createWechatMpSessionController({
    getStoreArchivePath: () => seed.store.projectFilePath,
    getCurrentProject: () => current,
    setCurrentProject: (project) => { current = project; },
    saveProjectToDisk: (project) => {
      const failure = opts.failWrite?.(project);
      if (failure) throw new Error(failure);
      return seed.store.saveProject(project);
    },
    broadcastProjectUpdated: () => {},
    wechatBridge: fake,
    buildBridgeInput
  });
  return { controller, current: () => current };
}

const recoveryInput = { title: '固定提交标题', body: '第一段。\n\n代码与最后一段。', coverAssetId: 'img_cover_1', bodyImageIds: [] };
const exactHtml = '<p>第一段。</p><p>代码与最后一段。</p>';
const remoteOk = { ok: true, mediaId: 'fixture_187', title: recoveryInput.title, contentHtml: exactHtml, thumbMediaId: 'expected_cover', pendingVerification: false,
  expectation: { title: recoveryInput.title, contentHash: wechatContentHash(exactHtml), thumbMediaId: 'expected_cover' } };

test('授权读回只核对本项目草稿与同次期望，重复错标题、错封面和错正文不会污染回执', async (t) => {
  const seed = seedProjectWithCover(makeTempDir(t, 'gaochuang-wxmp-proof-'));
  let response = { ...remoteOk };
  let reads = 0;
  const fixture = setupReceiptProbe(seed, {
    saveDraft: async () => ({ ...remoteOk }), getDraft: async () => { reads++; return response; }
  });
  const { controller } = fixture;
  assert.equal((await controller.saveDraft(recoveryInput)).stage, 'saved_verified');
  const proof = fixture.current().status.wechatMp;
  assert.equal((await controller.getDraft('unrelated_88')).errcode, 'local_readback_mismatch');
  assert.equal(reads, 0);
  for (const tampered of [
    { ...remoteOk, title: '不同标题', thumbMediaId: 'different_cover' },
    { ...remoteOk, mediaId: 'different_id' },
    { ...remoteOk, contentHtml: '<p>第一段。</p>' }
  ]) {
    response = tampered;
    for (let i = 0; i < 2; i++) {
      const result = await controller.getDraft(remoteOk.mediaId);
      assert.equal(result.stage, 'saved_pending_verify');
      const unchanged = fixture.current().status.wechatMp;
      for (const k of ['mediaId', 'titleSnapshot', 'contentHash', 'coverMediaId']) assert.equal(unchanged[k], proof[k]);
    }
  }
  response = { ...remoteOk };
  assert.equal((await controller.getDraft(remoteOk.mediaId)).stage, 'saved_verified');
  assert.equal((await controller.getDraft(remoteOk.mediaId)).stage, 'saved_verified');
});

test('缺少已提交的正文和封面证据不能靠读取同一条记录来自证一致', async (t) => {
  const seed = seedProjectWithCover(makeTempDir(t, 'gaochuang-wxmp-bare-proof-'));
  const status = seed.project.status.wechatMp;
  const legacy = seed.store.saveProject({ ...seed.project, status: { ...seed.project.status, wechatMp: {
    ...status, mediaId: remoteOk.mediaId, stage: 'saved_pending_verify', contentHash: null, coverMediaId: null
  } } });
  assert.equal(legacy.ok, true);
  const fixture = setupReceiptProbe(seed, { getDraft: async () => ({ ...remoteOk }) });
  for (let i = 0; i < 2; i++) {
    const check = await fixture.controller.getDraft(remoteOk.mediaId);
    assert.equal(check.stage, 'saved_pending_verify');
    assert.match(check.message, /缺少上次写入证据/);
  }
});

test('首次创建响应丢失，重启改稿也不重发；只允许明确核对后绑定现有 ID', async (t) => {
  const seed = seedProjectWithCover(makeTempDir(t, 'gaochuang-wxmp-timeout-'));
  let createCalls = 0;
  let updateCalls = 0;
  let response = { ...remoteOk };
  const fake = {
    saveDraft: async (input) => {
      if (input.mediaId) {
        assert.equal(input.mediaId, remoteOk.mediaId);
        updateCalls++;
        return { ...remoteOk, title: input.title, expectation: { ...remoteOk.expectation, title: input.title } };
      }
      createCalls++;
      assert.ok(seed.store.loadProject().status.wechatMp.firstCreatePendingAt, 'must be durable before sending');
      return { ok: false, error: { code: 'TIMEOUT', message: 'lost remote acknowledgement' }, manualCheckRequired: true, autoRetryDisabled: true };
    },
    getDraft: async () => response
  };
  const first = setupReceiptProbe(seed, fake);
  assert.equal((await first.controller.saveDraft(recoveryInput)).errcode, 'local_create_uncertain');
  const restart = setupReceiptProbe(seed, fake);
  const edited = { ...recoveryInput, title: '重启后的编辑标题' };
  const stale = restart.current();
  const updated = restart.controller.prepareOrdinaryProjectSave({
    ...stale,
    drafts: { ...stale.drafts, 'wechat-mp': { ...stale.drafts['wechat-mp'], title: edited.title } },
    status: { ...stale.status, wechatMp: { ...stale.status.wechatMp, firstCreatePendingAt: null } }
  });
  assert.equal(seed.store.saveProject(updated).ok, true);
  const afterEdit = setupReceiptProbe(seed, fake);
  assert.equal(await afterEdit.controller.saveDraft(edited).then(x => x.errcode), 'local_create_uncertain');
  assert.equal(createCalls, 1);
  response = { ...remoteOk, title: '不是上次提交的标题' };
  assert.equal((await afterEdit.controller.resolveFirstCreate(remoteOk.mediaId)).errcode, 'local_readback_mismatch');
  assert.ok(afterEdit.current().status.wechatMp.firstCreatePendingAt);
  response = { ...remoteOk };
  const adopted = await afterEdit.controller.resolveFirstCreate(remoteOk.mediaId);
  assert.equal(adopted.mediaId, remoteOk.mediaId);
  assert.equal(adopted.stage, 'saved_pending_verify');
  assert.equal(afterEdit.current().status.wechatMp.firstCreatePendingAt, null);
  assert.equal(afterEdit.current().status.wechatMp.contentHash, null);
  assert.equal((await afterEdit.controller.getDraft(remoteOk.mediaId)).stage, 'saved_pending_verify');
  assert.equal((await afterEdit.controller.saveDraft(edited)).stage, 'saved_verified');
  assert.equal(updateCalls, 1);
  assert.equal(createCalls, 1);
});

test('无法记录防重标记不发请求；确定被拒绝可在修复本地条件后正常创建', async (t) => {
  const seed = seedProjectWithCover(makeTempDir(t, 'gaochuang-wxmp-before-send-'));
  let calls = 0;
  let reject = true;
  let diskError = true;
  const fake = { saveDraft: async () => {
    calls++;
    return reject ? { ok: false, error: { code: 'UNAUTHORIZED', message: 'known rejected request' } } : { ...remoteOk };
  } };
  const fixture = setupReceiptProbe(seed, fake, { failWrite: () => diskError && 'read-only' });
  assert.equal((await fixture.controller.saveDraft(recoveryInput)).errcode, 'local_create_not_journaled');
  assert.equal(calls, 0);
  diskError = false;
  assert.equal((await fixture.controller.saveDraft(recoveryInput)).stage, 'failed');
  assert.equal(fixture.current().status.wechatMp.firstCreatePendingAt, null);
  reject = false;
  assert.equal((await fixture.controller.saveDraft(recoveryInput)).stage, 'saved_verified');
  assert.equal(calls, 2);
});


test('旧桥接回传已观察到的错图和正文时只保留 ID，重复回读仍不获得已核对', async (t) => {
  const seed = seedProjectWithCover(makeTempDir(t, 'gaochuang-wxmp-legacy-return-'));
  const wrong = { ...remoteOk, contentHtml: '<p>观察到的错误正文</p>', thumbMediaId: 'wrong_cover', expectation: undefined };
  const fixture = setupReceiptProbe(seed, {
    saveDraft: async () => ({ ...wrong, pendingVerification: false }),
    getDraft: async () => wrong
  });
  const pending = await fixture.controller.saveDraft(recoveryInput);
  assert.equal(pending.stage, 'saved_pending_verify');
  assert.equal(pending.mediaId, remoteOk.mediaId);
  assert.equal(fixture.current().status.wechatMp.contentHash, null);
  assert.equal(fixture.current().status.wechatMp.coverMediaId, null);
  for (let i = 0; i < 2; i++) assert.equal((await fixture.controller.getDraft(remoteOk.mediaId)).stage, 'saved_pending_verify');
});

test('收到桥接独立提交凭据后，可以在修正的同一已保存草稿上通过后续核对', async (t) => {
  const seed = seedProjectWithCover(makeTempDir(t, 'gaochuang-wxmp-pending-proof-'));
  let observed = { ...remoteOk, contentHtml: '<p>观察到的错误正文</p>', thumbMediaId: 'wrong_cover', pendingVerification: false };
  const fixture = setupReceiptProbe(seed, { saveDraft: async () => observed, getDraft: async () => observed });
  assert.equal((await fixture.controller.saveDraft(recoveryInput)).stage, 'saved_pending_verify');
  assert.equal((await fixture.controller.getDraft(remoteOk.mediaId)).stage, 'saved_pending_verify');
  assert.equal(fixture.current().status.wechatMp.contentHash, remoteOk.expectation.contentHash);
  assert.equal(fixture.current().status.wechatMp.coverMediaId, remoteOk.expectation.thumbMediaId);
  observed = { ...remoteOk };
  assert.equal((await fixture.controller.getDraft(remoteOk.mediaId)).stage, 'saved_verified');
});
