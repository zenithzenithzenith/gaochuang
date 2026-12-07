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
  normalizeProjectArchivePath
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
      if (failDiskWrites) {
        throw new Error('EACCES: disk is read-only');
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
