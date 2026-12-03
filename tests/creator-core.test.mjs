import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  bindNoteToPlatform,
  normalizeMaterialNoteKind,
  setNoteCanvasPosition,
  unbindNoteFromPlatform
} from '../dist-electron/shared/creator-contract.js';
import {
  applyNoteCanvasUpdates,
  createDefaultProjectV2,
  migrateProjectDocument,
  prepareProjectForSave,
  restoreRevisionForPlatform
} from '../dist-electron/shared/project-migration.js';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import {
  createLocalStructuredExecutor,
  CreatorOrchestrator
} from '../dist-electron/main/creator-orchestrator.js';

function makeTempDir(prefix = 'gaochuang-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeOpenCards(overrides = {}) {
  return [
    {
      platform: 'xhs',
      displayName: '小红书',
      collapsed: false,
      visible: true,
      zOrder: 11,
      bounds: { x: 24, y: 44, width: 660, height: 780 },
      pageState: 'login_required',
      ...(overrides.xhs || {})
    },
    {
      platform: 'csdn',
      displayName: 'CSDN',
      collapsed: false,
      visible: true,
      zOrder: 12,
      bounds: { x: 706, y: 44, width: 660, height: 780 },
      pageState: 'login_required',
      ...(overrides.csdn || {})
    }
  ];
}

function makeOfflineSettings() {
  return {
    mode: 'structured-local',
    provider: 'openai-compatible',
    baseUrl: '',
    apiKey: '',
    model: ''
  };
}

test('material note kinds normalize snippet->text and platform binding never moves canvas coordinates', () => {
  assert.equal(normalizeMaterialNoteKind('text'), 'text');
  assert.equal(normalizeMaterialNoteKind('link'), 'link');
  assert.equal(normalizeMaterialNoteKind('image'), 'image');
  assert.equal(normalizeMaterialNoteKind('video'), 'video');
  assert.equal(normalizeMaterialNoteKind('snippet'), 'text');
  assert.equal(normalizeMaterialNoteKind('unknown-kind'), 'text');

  const baseNote = {
    id: 'note_real_01',
    kind: 'link',
    title: '官方文档链接',
    content: '核心更新摘要',
    url: 'https://example.com/release',
    sourcePath: null,
    createdAt: '2026-12-02 10:00:00',
    updatedAt: '2026-12-02 10:00:00',
    placement: { kind: 'tray' },
    canvasPosition: null,
    boundPlatformIds: []
  };

  // Place on canvas first
  const placed = setNoteCanvasPosition(baseNote, { canvasX: 1240, canvasY: 360 });
  assert.deepEqual(placed.canvasPosition, { canvasX: 1240, canvasY: 360 });
  assert.deepEqual(placed.placement, { kind: 'canvas', canvasX: 1240, canvasY: 360 });
  assert.deepEqual(placed.boundPlatformIds, []);

  // Multi-target binding MUST NOT move existing canvas note
  const boundXhs = bindNoteToPlatform(placed, 'xhs');
  const boundBoth = bindNoteToPlatform(boundXhs, 'csdn');
  const boundBothDedup = bindNoteToPlatform(boundBoth, 'xhs');
  assert.deepEqual(boundBothDedup.boundPlatformIds, ['xhs', 'csdn']);
  assert.deepEqual(boundBothDedup.canvasPosition, { canvasX: 1240, canvasY: 360 });
  assert.deepEqual(boundBothDedup.placement, { kind: 'canvas', canvasX: 1240, canvasY: 360 });

  // Unbinding one target keeps the other and keeps canvas coordinates
  const onlyCsdn = unbindNoteFromPlatform(boundBothDedup, 'xhs');
  assert.deepEqual(onlyCsdn.boundPlatformIds, ['csdn']);
  assert.deepEqual(onlyCsdn.canvasPosition, { canvasX: 1240, canvasY: 360 });

  // Moving back to tray preserves platform bindings
  const backToTray = setNoteCanvasPosition(onlyCsdn, null);
  assert.equal(backToTray.canvasPosition, null);
  assert.deepEqual(backToTray.placement, { kind: 'tray' });
  assert.deepEqual(backToTray.boundPlatformIds, ['csdn']);
});

test('canvas layout updates survive disk reload and keep note content and platform bindings', () => {
  const workspace = makeTempDir();
  try {
    const disk = new ProjectDiskStore(workspace);
    const project = disk.loadProject();
    const base = {
      id: 'note-on-canvas',
      kind: 'text',
      title: '画布便签',
      content: '原始正文',
      sourcePath: null,
      createdAt: '2026-12-03 10:00:00',
      updatedAt: '2026-12-03 10:00:00',
      placement: { kind: 'tray' },
      canvasPosition: null,
      boundPlatformIds: ['csdn']
    };
    project.notes = [setNoteCanvasPosition(base, { canvasX: 85, canvasY: 90 }), { ...base, id: 'tray-note' }];
    const layout = { canvasX: 120, canvasY: 116, width: 312, height: 230, contentZoom: 1.25 };
    const updated = applyNoteCanvasUpdates(project, [
      { noteId: 'note-on-canvas', position: layout },
      { noteId: 'tray-note', position: layout }
    ]);
    assert.equal(disk.saveProject(updated).ok, true);
    const [placed, tray] = disk.loadProject().notes;
    assert.deepEqual(placed.canvasPosition, layout);
    assert.deepEqual(placed.boundPlatformIds, ['csdn']);
    assert.equal(placed.content, '原始正文');
    assert.equal(tray.canvasPosition, null);
    const movedAgain = setNoteCanvasPosition(placed, { canvasX: 200, canvasY: 100 });
    assert.deepEqual(movedAgain.canvasPosition, { ...layout, canvasX: 200, canvasY: 100 });
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('migrateProjectDocument handles real v1 fixtures (FIX-01..10), idempotency, and synthetic schemaVersion:0', () => {
  const filePath = 'D:\\tmp\\project-workspace.json';

  // FIX-01: missing file -> default v2
  const empty = migrateProjectDocument(undefined, filePath);
  assert.equal(empty.ok, true);
  assert.equal(empty.document.version, 2);
  assert.equal(empty.document.status.localSavedAt, null);
  assert.deepEqual(empty.document.notes, []);
  assert.deepEqual(empty.document.openPlatforms, ['xhs', 'csdn']);

  // FIX-02 + FIX-05 + FIX-06 + FIX-10 combined real v1 document
  const realV1 = {
    version: 1,
    projectName: '真实 v1 项目',
    material: {
      title: '稿窗 v1.2.0 发布说明',
      sourcePath: 'D:\\我的文档\\稿窗 测试 (2026)\\发布说明.md',
      content: '# 稿窗 v1.2.0\n\n仅支持 Windows x64，运行 `npm run build`。',
      importedAt: '2026-12-01 10:30:00',
      images: [
        {
          id: 'img_dead_1',
          name: '截图 01（总览）.png',
          path: 'D:\\not-exist\\截图 01（总览）.png',
          sizeBytes: 4096
        },
        {
          id: 'img_dead_2',
          name: 'deleted-with-preview.png',
          path: 'D:\\not-exist\\deleted-with-preview.png',
          sizeBytes: 8192,
          previewDataUrl: 'data:image/png;base64,AAAA'
        }
      ]
    },
    drafts: {
      xhs: {
        platform: 'xhs',
        title: '这是一个超过二十个字的小红书测试标题🚀\n第二行',
        body: '小红书原始手稿正文',
        topics: ['效率工具'],
        imageIds: ['img_dead_1', 'img_dead_2'],
        updatedAt: null,
        generatedBy: 'manual',
        modelLabel: '手工编辑'
      },
      csdn: {
        platform: 'csdn',
        title: 'CSDN 教程标题',
        body: '# CSDN 正文',
        topics: ['Electron'],
        imageIds: ['img_dead_2'],
        updatedAt: '2026-12-01T06:00:00.000Z',
        generatedBy: 'llm',
        modelLabel: 'gpt-4o-mini'
      }
    },
    revisions: Array.from({ length: 27 }, (_, i) => ({
      id: `rev_${27 - i}`,
      createdAt: `2026-12-01 15:${String(27 - i).padStart(2, '0')}:00`,
      reason: `第 ${27 - i} 次保存`,
      platform: 'both',
      xhs: { platform: 'xhs', title: `x${27 - i}`, body: `bx${27 - i}`, topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '手工编辑' },
      csdn: { platform: 'csdn', title: `c${27 - i}`, body: `bc${27 - i}`, topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '手工编辑' }
    })),
    status: {
      localSavedAt: '2026-12-01 14:10:00',
      localFilePath: 'C:\\Old\\project-workspace.json',
      xhsFilledAt: '2026-12-01 14:05:00',
      xhsFillSummary: '已填入小红书',
      xhsDraftVerifiedAt: '2026-12-01 14:08:00',
      xhsDraftId: 'xhs_draft_6749a001',
      xhsVerifyMethod: 'indexeddb-receipt',
      xhsBannerObserved: true,
      xhsBannerText: '桌面版发布能力已停止维护',
      csdnFilledAt: '2026-12-01 14:06:00',
      csdnFillSummary: '已填入 CSDN',
      csdnDraftVerifiedAt: '2026-12-01 14:09:00',
      csdnDraftUrl: 'https://editor.csdn.net/md?articleId=144123456',
      csdnVerifyMethod: 'reopen-check'
    }
  };

  const mig1 = migrateProjectDocument(realV1, filePath);
  assert.equal(mig1.ok, true);
  assert.equal(mig1.migratedFromVersion, 1);
  assert.equal(mig1.readOnlyFutureVersion, false);
  assert.equal(mig1.document.version, 2);
  // Over-20-char multiline XHS title is NEVER truncated during migration (FIX-10)
  assert.equal(mig1.document.drafts.xhs.title, realV1.drafts.xhs.title);
  // Missing image files & residual previewDataUrl preserved in memory (FIX-05)
  assert.equal(mig1.document.material.images.length, 2);
  assert.equal(mig1.document.material.images[1].previewDataUrl, 'data:image/png;base64,AAAA');
  assert.deepEqual(mig1.document.drafts.xhs.imageIds, ['img_dead_1', 'img_dead_2']);
  // Delivery receipts preserved 100% (FIX-06), localFilePath refreshed
  assert.equal(mig1.document.status.xhsDraftId, 'xhs_draft_6749a001');
  assert.equal(mig1.document.status.xhsVerifyMethod, 'indexeddb-receipt');
  assert.equal(mig1.document.status.xhsBannerObserved, true);
  assert.equal(mig1.document.status.csdnDraftUrl, 'https://editor.csdn.net/md?articleId=144123456');
  assert.equal(mig1.document.status.csdnVerifyMethod, 'reopen-check');
  assert.equal(mig1.document.status.localFilePath, filePath);
  // Revisions preserved on migrate; next save with reason caps at 25 (FIX-07)
  assert.equal(mig1.document.revisions.length, 27);
  const prepared = prepareProjectForSave(mig1.document, filePath, '新增快照', 'both', '2026-12-02 12:00:00');
  assert.equal(prepared.project.revisions.length, 25);
  assert.equal(prepared.project.revisions[0].reason, '新增快照');
  assert.equal(prepared.serializable.material.images[1].previewDataUrl, undefined);

  // Idempotency: migrate(migrate(v1).document) deep-equals migrate(v1).document
  const mig2 = migrateProjectDocument(mig1.document, filePath);
  assert.equal(mig2.ok, true);
  assert.equal(mig2.migratedFromVersion, null);
  assert.deepEqual(mig2.document, mig1.document);

  // FIX-03: empty material + manual draft must NOT forge a material note
  const manualOnlyV1 = {
    version: 1,
    projectName: '手工草稿',
    material: { title: '', sourcePath: null, content: '', importedAt: null, images: [] },
    drafts: {
      xhs: { platform: 'xhs', title: '手写标题', body: '手写正文', topics: ['独立开发'], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '手工编辑' },
      csdn: { platform: 'csdn', title: '', body: '', topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '手工编辑' }
    },
    revisions: [],
    status: { localSavedAt: '2026-12-01 11:00:00', localFilePath: '' }
  };
  const manualMig = migrateProjectDocument(manualOnlyV1, filePath);
  assert.deepEqual(manualMig.document.notes, []);
  assert.equal(manualMig.document.drafts.xhs.title, '手写标题');
  assert.equal(manualMig.document.drafts.xhs.body, '手写正文');

  // FIX-08: partial degraded v1 without version, string topics, null revisions
  const degraded = {
    projectName: '残缺旧档',
    material: { title: '残缺', content: '仅有正文内容。' },
    drafts: { xhs: { title: '旧标题', body: '旧正文', topics: '效率工具,独立开发' } },
    revisions: null,
    status: { localSavedAt: '2026-11-20 09:00:00', xhsDraftId: 'legacy_id_1' }
  };
  const degMig = migrateProjectDocument(degraded, filePath);
  assert.equal(degMig.ok, true);
  assert.equal(degMig.migratedFromVersion, 1);
  assert.deepEqual(degMig.document.drafts.xhs.topics, ['效率工具', '独立开发']);
  assert.deepEqual(degMig.document.material.images, []);
  assert.deepEqual(degMig.document.revisions, []);
  assert.equal(degMig.document.status.xhsDraftId, 'legacy_id_1');

  // Batch 1 synthetic schemaVersion:0 fixture compatibility
  const fixturePath = path.resolve('tests/fixtures/creator/project-legacy.json');
  const fixtureRaw = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  const fixtureMig = migrateProjectDocument(fixtureRaw, fixturePath, {
    baseDir: path.dirname(fixturePath)
  });
  assert.equal(fixtureMig.ok, true);
  assert.equal(fixtureMig.migratedFromVersion, 0);
  assert.equal(fixtureMig.document.version, 2);
  assert.equal(fixtureMig.document.drafts.xhs.title, '雾海手记 v3.2.0 实测');
  assert.equal(fixtureMig.document.material.images[0].sizeBytes, 70);
  assert.ok(fixtureMig.document.material.images[0].path.endsWith('fixture-cover.png'));
});

test('ProjectDiskStore protects original v1 file (.v1.bak), backs up corrupt JSON, blocks version>2 overwrite, and persists notes/bindings', () => {
  // 1. Real v1 -> v2 atomic replacement + .v1.bak backup + notes/coords/binding persistence across reload
  const tmp1 = makeTempDir('gaochuang-v1-');
  try {
    const v1Path = path.join(tmp1, 'project-workspace.json');
    const v1RawText = JSON.stringify(
      {
        version: 1,
        projectName: '真实 v1 磁盘测试',
        material: { title: '说明', sourcePath: null, content: '稿窗 v1.0.0 仅支持 Windows x64', importedAt: '2026-12-01 09:00:00', images: [] },
        drafts: {
          xhs: { platform: 'xhs', title: '原小红书', body: '原小红书正文', topics: ['效率工具'], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '手工编辑' },
          csdn: { platform: 'csdn', title: '原CSDN', body: '原CSDN正文', topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '手工编辑' }
        },
        revisions: [],
        status: { localSavedAt: '2026-12-01 09:00:00', localFilePath: v1Path, xhsDraftId: 'keep-me-1' }
      },
      null,
      2
    );
    fs.writeFileSync(v1Path, v1RawText, 'utf8');

    const store1 = new ProjectDiskStore(tmp1);
    const loaded = store1.loadProjectWithMeta();
    assert.equal(loaded.meta.migratedFromVersion, 1);
    assert.equal(loaded.project.version, 2);
    assert.equal(loaded.project.notes.length, 1);

    // Place note on canvas AND bind to both platforms (separate storage)
    const notePlaced = setNoteCanvasPosition(loaded.project.notes[0], { canvasX: 888, canvasY: 444 });
    const noteBound = bindNoteToPlatform(bindNoteToPlatform(notePlaced, 'xhs'), 'csdn');
    const saved = store1.saveProject({ ...loaded.project, notes: [noteBound] }, '首次升级保存', 'both');
    assert.equal(saved.ok, true);

    // Original v1 bytes backed up untouched
    const v1BakPath = path.join(tmp1, 'project-workspace.v1.bak');
    assert.equal(fs.existsSync(v1BakPath), true);
    assert.equal(fs.readFileSync(v1BakPath, 'utf8'), v1RawText);

    // No temp files left behind
    const leftoverTmp = fs.readdirSync(tmp1).filter((name) => name.includes('.tmp.'));
    assert.deepEqual(leftoverTmp, []);

    // Reload from fresh store instance -> v2 notes, coords, bindings & receipts preserved
    const storeReload = new ProjectDiskStore(tmp1);
    const reloaded = storeReload.loadProjectWithMeta();
    assert.equal(reloaded.meta.migratedFromVersion, null);
    assert.equal(reloaded.project.version, 2);
    assert.deepEqual(reloaded.project.notes[0].canvasPosition, { canvasX: 888, canvasY: 444 });
    assert.deepEqual(reloaded.project.notes[0].boundPlatformIds, ['xhs', 'csdn']);
    assert.equal(reloaded.project.status.xhsDraftId, 'keep-me-1');
  } finally {
    fs.rmSync(tmp1, { recursive: true, force: true });
  }

  // 2. Corrupt JSON -> .corrupt.<ts>.bak created with exact raw bytes
  const tmp2 = makeTempDir('gaochuang-corrupt-');
  try {
    const corruptRaw = '{"version": 1, "projectName": "broken-truncated';
    fs.writeFileSync(path.join(tmp2, 'project-workspace.json'), corruptRaw, 'utf8');

    const store2 = new ProjectDiskStore(tmp2);
    const { project, meta } = store2.loadProjectWithMeta();
    assert.equal(meta.ok, false);
    assert.ok(meta.backupCreatedPath && fs.existsSync(meta.backupCreatedPath));
    assert.equal(fs.readFileSync(meta.backupCreatedPath, 'utf8'), corruptRaw);
    assert.equal(project.version, 2);
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true });
  }

  // 3. Future version (version: 99) -> read-only protection, disk file bytes NEVER overwritten
  const tmp3 = makeTempDir('gaochuang-future-');
  try {
    const futureRaw = JSON.stringify({ version: 99, projectName: '未来版本', futureField: { keep: true } }, null, 2);
    const targetPath = path.join(tmp3, 'project-workspace.json');
    fs.writeFileSync(targetPath, futureRaw, 'utf8');

    const store3 = new ProjectDiskStore(tmp3);
    const { project, meta } = store3.loadProjectWithMeta();
    assert.equal(meta.ok, false);
    assert.equal(meta.readOnlyFutureVersion, true);
    assert.equal(meta.migratedFromVersion, 99);

    const saveAttempt = store3.saveProject(project, '尝试覆写');
    assert.equal(saveAttempt.ok, false);
    assert.equal(saveAttempt.readOnlyBlocked, true);
    assert.equal(fs.readFileSync(targetPath, 'utf8'), futureRaw, 'version > 2 文件必须字节级不变');
  } finally {
    fs.rmSync(tmp3, { recursive: true, force: true });
  }
});

test('restoreRevisionForPlatform saves current draft BEFORE restoring only the chosen platform', () => {
  const tmp = makeTempDir('gaochuang-rev-');
  try {
    const store = new ProjectDiskStore(tmp);
    const base = createDefaultProjectV2(store.projectFilePath);
    base.drafts.xhs = { ...base.drafts.xhs, title: '旧小红书v1', body: '旧小红书正文v1' };
    base.drafts.csdn = { ...base.drafts.csdn, title: '旧CSDNv1', body: '旧CSDN正文v1' };

    const s1 = store.saveProject(base, '保存 v1 快照', 'both');
    const revV1Id = s1.project.revisions[0].id;

    // User edits both drafts to v2
    const currentV2 = {
      ...s1.project,
      drafts: {
        xhs: { ...s1.project.drafts.xhs, title: '当前手写小红书v2', body: '当前手写小红书正文v2' },
        csdn: { ...s1.project.drafts.csdn, title: '当前手写CSDNv2', body: '当前手写CSDN正文v2' }
      }
    };
    const csdnBefore = JSON.stringify(currentV2.drafts.csdn);

    // Pure helper + disk store restore ONLY xhs
    const restored = store.restoreRevisionForPlatform(currentV2, revV1Id, 'xhs');
    assert.equal(restored.ok, true);
    assert.ok(restored.backupRevisionId);

    // XHS restored to v1; CSDN untouched byte-for-byte!
    assert.equal(restored.project.drafts.xhs.title, '旧小红书v1');
    assert.equal(JSON.stringify(restored.project.drafts.csdn), csdnBefore);

    // Backup revision at index 0 preserved the pre-restore manual XHS draft!
    assert.equal(restored.project.revisions[0].id, restored.backupRevisionId);
    assert.equal(restored.project.revisions[0].xhs.title, '当前手写小红书v2');
    assert.equal(restored.project.revisions[0].csdn.title, '当前手写CSDNv2');

    // Pure function check directly
    const pureCheck = restoreRevisionForPlatform(currentV2, 'missing_id', 'xhs');
    assert.equal(pureCheck.ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CreatorOrchestrator dispatches only selected platforms, honors collapsed/offscreen cards, and rejects unopened targets', async () => {
  const tmp = makeTempDir('gaochuang-orch-single-');
  try {
    const store = new ProjectDiskStore(tmp);
    let project = createDefaultProjectV2(store.projectFilePath);
    project.drafts.xhs = { ...project.drafts.xhs, title: '原小红书手稿', body: '小红书原始正文不应被改动' };
    project.drafts.csdn = { ...project.drafts.csdn, title: '原CSDN手稿', body: 'CSDN原始正文' };
    project.notes = [
      {
        id: 'note_doc_1',
        kind: 'text',
        title: '发布说明',
        content: '稿窗 v0.2.0 新增按平台派发，仅支持 Windows x64，运行 `npm run build`。',
        sourcePath: null,
        createdAt: '2026-12-02 10:00:00',
        updatedAt: '2026-12-02 10:00:00',
        placement: { kind: 'tray' },
        canvasPosition: null,
        boundPlatformIds: ['csdn']
      }
    ];

    // XHS is collapsed, CSDN is panned offscreen (visible: false) — BOTH still count as open!
    let openCards = makeOpenCards({
      xhs: { collapsed: true, visible: false },
      csdn: { collapsed: false, visible: false }
    });

    const orchestrator = new CreatorOrchestrator({
      getOpenPlatforms: () => openCards,
      getProject: () => project,
      saveProject: (next, reason, platform) => {
        const saved = store.saveProject(next, reason, platform);
        project = saved.project;
        return saved;
      },
      getSettings: () => makeOfflineSettings(),
      executor: createLocalStructuredExecutor()
    });

    const xhsBefore = JSON.stringify(project.drafts.xhs);

    // 1. Run ONLY for offscreen CSDN -> XHS remains byte-identical!
    const submit = orchestrator.submitRun({
      instruction: '整理为 CSDN 技术教程',
      materialIds: [],
      platformIds: ['csdn']
    });
    assert.equal(submit.accepted, true);
    const finished = await orchestrator.waitForRun(submit.requestId);
    assert.equal(finished.results.csdn?.status, 'succeeded');
    assert.equal(finished.results.xhs, undefined);
    assert.equal(JSON.stringify(project.drafts.xhs), xhsBefore, '未选中的小红书稿件必须原样保留');
    assert.notEqual(project.drafts.csdn.body, 'CSDN原始正文');
    assert.ok(project.drafts.csdn.body.includes('npm run build'));

    // 2. Run for collapsed XHS -> accepted and updates ONLY XHS!
    const csdnBefore = JSON.stringify(project.drafts.csdn);
    const submitXhs = orchestrator.submitRun({
      instruction: '生成小红书口语化分享',
      materialIds: ['note_doc_1'],
      platformIds: ['xhs']
    });
    assert.equal(submitXhs.accepted, true);
    const finishedXhs = await orchestrator.waitForRun(submitXhs.requestId);
    assert.equal(finishedXhs.results.xhs?.status, 'succeeded');
    assert.equal(JSON.stringify(project.drafts.csdn), csdnBefore);
    assert.notEqual(project.drafts.xhs.title, '原小红书手稿');

    // 3. Remove CSDN from openCards -> targeting CSDN rejected with PLATFORM_NOT_OPEN
    openCards = openCards.filter((c) => c.platform !== 'csdn');
    const rejectedNotOpen = orchestrator.submitRun({
      instruction: '测试未打开平台',
      materialIds: [],
      platformIds: ['csdn']
    });
    assert.equal(rejectedNotOpen.accepted, false);
    assert.equal(rejectedNotOpen.rejectedReason, 'PLATFORM_NOT_OPEN');

    // 4. Zero open cards -> rejected with NO_OPEN_PLATFORM
    openCards = [];
    const rejectedEmpty = orchestrator.submitRun({
      instruction: '无平台测试',
      materialIds: [],
      platformIds: ['xhs']
    });
    assert.equal(rejectedEmpty.accepted, false);
    assert.equal(rejectedEmpty.rejectedReason, 'NO_OPEN_PLATFORM');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CreatorOrchestrator isolates partial failure, retries single platform, drops late/stale results, supports cancel, and protects manual edits', async () => {
  const tmp = makeTempDir('gaochuang-orch-concurrency-');
  try {
    const store = new ProjectDiskStore(tmp);
    let project = createDefaultProjectV2(store.projectFilePath);
    project.drafts.xhs = { ...project.drafts.xhs, title: '初始小红书', body: '初始小红书正文' };
    project.drafts.csdn = { ...project.drafts.csdn, title: '初始CSDN', body: '初始CSDN正文' };

    let openCards = makeOpenCards();
    const events = [];
    let failCsdnOnce = true;

    const mockExecutor = async (input) => {
      if (input.instruction === 'PARTIAL_FAIL') {
        if (input.platformId === 'csdn' && failCsdnOnce) {
          failCsdnOnce = false;
          return {
            ok: false,
            platformId: 'csdn',
            modeUsed: 'llm',
            modelLabel: 'mock-llm',
            error: { code: 'RATE_LIMITED', message: 'HTTP 429 限流', retryable: true, httpStatus: 429 },
            latencyMs: 12
          };
        }
        return {
          ok: true,
          platformId: input.platformId,
          modeUsed: 'structured-local',
          modelLabel: 'mock-ok',
          draft: {
            ...input.currentDraft,
            title: `${input.platformId}-成功标题`,
            body: `${input.platformId}-成功正文`,
            generatedBy: 'structured-local',
            modelLabel: 'mock-ok'
          },
          latencyMs: 10
        };
      }

      if (input.instruction === 'SLOW_STALE') {
        // Deliberately ignore AbortSignal to verify late-arrival epoch drop!
        await new Promise((r) => setTimeout(r, 90));
        return {
          ok: true,
          platformId: input.platformId,
          modeUsed: 'structured-local',
          modelLabel: 'slow-r1',
          draft: {
            ...input.currentDraft,
            title: '迟到的旧稿R1',
            body: '绝不能覆盖 R2'
          },
          latencyMs: 90
        };
      }

      if (input.instruction === 'FAST_NEW') {
        await new Promise((r) => setTimeout(r, 15));
        return {
          ok: true,
          platformId: input.platformId,
          modeUsed: 'structured-local',
          modelLabel: 'fast-r2',
          draft: {
            ...input.currentDraft,
            title: '更新的新稿R2',
            body: 'R2 最终保留'
          },
          latencyMs: 15
        };
      }

      if (input.instruction === 'CANCEL_OR_CONFLICT') {
        await new Promise((r) => setTimeout(r, 60));
        return {
          ok: true,
          platformId: input.platformId,
          modeUsed: 'structured-local',
          modelLabel: 'candidate-mock',
          draft: {
            ...input.currentDraft,
            title: `候选标题-${input.platformId}`,
            body: `候选正文-${input.platformId}`
          },
          latencyMs: 60
        };
      }

      return createLocalStructuredExecutor()(input);
    };

    const orchestrator = new CreatorOrchestrator({
      getOpenPlatforms: () => openCards,
      getProject: () => project,
      saveProject: (next, reason, platform) => {
        const saved = store.saveProject(next, reason, platform);
        project = saved.project;
        return saved;
      },
      getSettings: () => makeOfflineSettings(),
      executor: mockExecutor,
      onEvent: (ev) => events.push(ev)
    });

    // 1. Partial failure isolation: XHS succeeds, CSDN fails with RATE_LIMITED without clearing CSDN draft
    const partial = orchestrator.submitRun({
      instruction: 'PARTIAL_FAIL',
      materialIds: [],
      platformIds: ['xhs', 'csdn']
    });
    const partialDone = await orchestrator.waitForRun(partial.requestId);
    assert.equal(partialDone.results.xhs?.status, 'succeeded');
    assert.equal(partialDone.results.csdn?.status, 'failed');
    assert.equal(partialDone.results.csdn?.error?.code, 'RATE_LIMITED');
    assert.equal(project.drafts.xhs.title, 'xhs-成功标题');
    assert.equal(project.drafts.csdn.title, '初始CSDN', '失败平台的原有稿件不得被清空');

    // Retry ONLY CSDN -> succeeds, XHS untouched
    const retryCsdn = orchestrator.retryPlatform({ platformId: 'csdn', requestId: partial.requestId });
    assert.equal(retryCsdn.accepted, true);
    const retryDone = await orchestrator.waitForRun(retryCsdn.requestId);
    assert.equal(retryDone.results.csdn?.status, 'succeeded');
    assert.equal(project.drafts.csdn.title, 'csdn-成功标题');
    assert.equal(project.drafts.xhs.title, 'xhs-成功标题');

    // 2. Late / Stale result dropping via monotonic platformEpoch
    const r1 = orchestrator.submitRun({ instruction: 'SLOW_STALE', materialIds: [], platformIds: ['xhs'] });
    const r2 = orchestrator.submitRun({ instruction: 'FAST_NEW', materialIds: [], platformIds: ['xhs'] });
    const [r2Done, r1Done] = await Promise.all([
      orchestrator.waitForRun(r2.requestId),
      orchestrator.waitForRun(r1.requestId)
    ]);
    assert.equal(r2Done.results.xhs?.status, 'succeeded');
    assert.equal(r1Done.results.xhs?.status, 'stale', '迟到旧请求必须标记为 stale 并丢弃');
    assert.ok(r2Done.results.xhs.platformEpoch > r1Done.results.xhs.platformEpoch);
    assert.equal(project.drafts.xhs.title, '更新的新稿R2', '迟到 R1 不得覆盖更新的 R2');

    // 3. Single-platform cancel leaves other platform running & completing
    const csdnBeforeCancel = project.drafts.csdn.title;
    const cancelRun = orchestrator.submitRun({
      instruction: 'CANCEL_OR_CONFLICT',
      materialIds: [],
      platformIds: ['xhs', 'csdn']
    });
    const cancelRes = orchestrator.cancelRun({ requestId: cancelRun.requestId, platformIds: ['csdn'] });
    assert.deepEqual(cancelRes.cancelledPlatforms, ['csdn']);
    const cancelDone = await orchestrator.waitForRun(cancelRun.requestId);
    assert.equal(cancelDone.results.csdn?.status, 'aborted');
    assert.equal(cancelDone.results.xhs?.status, 'succeeded');
    assert.equal(project.drafts.csdn.title, csdnBeforeCancel);

    // 4. Manual-edit conflict protection: edit XHS mid-flight -> pending candidate only, NOT silent overwrite!
    const conflictRun = orchestrator.submitRun({
      instruction: 'CANCEL_OR_CONFLICT',
      materialIds: [],
      platformIds: ['xhs']
    });
    project = {
      ...project,
      drafts: {
        ...project.drafts,
        xhs: { ...project.drafts.xhs, title: '用户生成中手写标题', body: '用户正在精修的正文' }
      }
    };
    orchestrator.markDraftEdited('xhs');

    const conflictDone = await orchestrator.waitForRun(conflictRun.requestId);
    assert.equal(conflictDone.results.xhs?.status, 'succeeded');
    assert.equal(conflictDone.results.xhs?.conflictWithManualEdit, true);
    // User's manual draft MUST remain untouched!
    assert.equal(project.drafts.xhs.title, '用户生成中手写标题');
    const stateWithCand = orchestrator.getRuntimeState();
    assert.equal(stateWithCand.pendingCandidatesByPlatform.xhs?.draft.title, '候选标题-xhs');

    // Explicit accept -> backs up manual draft first, then replaces XHS!
    const accepted = orchestrator.acceptPendingCandidate('xhs');
    assert.equal(accepted.ok, true);
    assert.equal(project.drafts.xhs.title, '候选标题-xhs');
    assert.ok(
      project.revisions.some((rev) => rev.xhs.title === '用户生成中手写标题'),
      '采纳候选前必须先备份用户手写稿'
    );
    assert.equal(orchestrator.getRuntimeState().pendingCandidatesByPlatform.xhs, undefined);

    // Dismiss candidate path keeps manual draft untouched
    const conflictRun2 = orchestrator.submitRun({
      instruction: 'CANCEL_OR_CONFLICT',
      materialIds: [],
      platformIds: ['csdn']
    });
    project = {
      ...project,
      drafts: {
        ...project.drafts,
        csdn: { ...project.drafts.csdn, title: 'CSDN手写不可覆盖' }
      }
    };
    orchestrator.markDraftEdited('csdn');
    await orchestrator.waitForRun(conflictRun2.requestId);
    assert.equal(project.drafts.csdn.title, 'CSDN手写不可覆盖');
    const dismissed = orchestrator.dismissPendingCandidate('csdn');
    assert.equal(dismissed.ok, true);
    assert.equal(project.drafts.csdn.title, 'CSDN手写不可覆盖');
    assert.equal(orchestrator.getRuntimeState().pendingCandidatesByPlatform.csdn, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
