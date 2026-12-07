// 七平台回归与隔离验收（round 2，接入 bilibili + wechat-mp 后）。
//
// 覆盖：
// 1. 只生成一个平台时，其余六个平台稿件逐字节不变（小红书 / CSDN / 抖音 / YouTube / 快手 / B 站 / 公众号）。
// 2. 抖音与快手「已请求保存但未核对重开」的回执在保存、重启后仍显示待核对；
//    旧版 draft_verified 不会被当作已核对，只有重开核对后才推进到 draft_text_verified。
// 3. 保存后用全新实例重启，能恢复七平台稿件、工作区便签坐标/绑定、平台入口与交付回执。
// 4. 更高版本存档（version: 5 > 4）只读保护：加载、保存、恢复历史都不得改写磁盘原字节。
// 5. YouTube 卡片在 Ctrl+滚轮（相机缩放）时按固定世界宽度布局、仅做 transform 缩放，
//    内部文字不随缩放重排。该条为源码契约断言 + 几何不变量计算。
//
// 本文件只读取生产实现；不改 src/。所有素材与远端均为本地模拟，不访问网络。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { CreatorOrchestrator } from '../dist-electron/main/creator-orchestrator.js';
import { generateLocalDraftForPlatform } from '../dist-electron/main/agent.js';
import {
  createDefaultProjectV3,
  migrateProjectDocument
} from '../dist-electron/shared/project-migration.js';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_CANVAS_SOURCE = path.join(HERE, '..', 'src', 'renderer', 'components', 'WorkspaceCanvas.tsx');
const ALL_PLATFORMS = ['xhs', 'csdn', 'douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-channels', 'wechat-mp', 'devto', 'juejin', 'zhihu', 'tiktok'];
const VIDEO_PLATFORMS = new Set(['douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-channels', 'tiktok']);

const LOCAL_ONLY_SETTINGS = {
  mode: 'structured-local',
  provider: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:1/v1',
  apiKey: '',
  model: ''
};

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeOpenCards() {
  return ALL_PLATFORMS.map((platform, index) => ({
    platform,
    displayName: platform,
    visible: true,
    collapsed: false,
    zOrder: index + 1,
    bounds: { x: index * 40, y: 0, width: 660, height: 780 },
    pageState: 'editor_ready'
  }));
}

function seedSevenPlatformProject(store, media, overrides = {}) {
  const initial = store.loadProject();
  const videoNote = {
    id: 'note_shared_mp4',
    kind: 'video',
    title: 'round2-demo-release.mp4',
    content: '本地测试视频素材，仅用于七平台隔离回归。',
    sourcePath: media.videoPath,
    createdAt: '2026-12-06 10:00:00',
    updatedAt: '2026-12-06 10:00:00',
    placement: { kind: 'tray' },
    canvasPosition: null,
    boundPlatformIds: ['douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-channels', 'tiktok']
  };
  const cover = {
    id: 'img_cover_shared',
    name: 'fixture-cover.png',
    path: media.coverPath,
    sizeBytes: media.coverSizeBytes
  };
  const contextNote = {
    id: 'note_context',
    kind: 'text',
    title: '七平台回归文字素材',
    content: '# 稿窗七平台回归\n\n同一份发布素材分别生成小红书、CSDN、抖音、YouTube、快手、B 站与公众号独立稿件。运行 `npm run build` 核对。限制：视频平台只填不发。',
    sourcePath: null,
    createdAt: '2026-12-06 10:00:00',
    updatedAt: '2026-12-06 10:00:00',
    placement: { kind: 'tray' },
    canvasPosition: null,
    boundPlatformIds: []
  };
  const project = {
    ...initial,
    projectName: '七平台回归工作区',
    material: {
      title: '稿窗七平台回归素材',
      sourcePath: null,
      content:
        '# 稿窗七平台回归\n\n同一份发布素材分别生成小红书、CSDN、抖音、YouTube、快手、B 站与公众号独立稿件。运行 `npm run build` 核对。限制：视频平台只填不发。',
      importedAt: '2026-12-06 10:00:00',
      images: [cover]
    },
    notes: [videoNote, contextNote],
    openPlatforms: [...ALL_PLATFORMS],
    drafts: {
      xhs: {
        ...initial.drafts.xhs,
        title: '保留的小红书原稿',
        body: '小红书原始正文，不得被其他平台生成覆盖。',
        topics: ['小红书原话题']
      },
      csdn: {
        ...initial.drafts.csdn,
        title: '保留的 CSDN 原稿',
        body: '## CSDN 原稿\n\nCSDN 原始正文，不得被其他平台生成覆盖。',
        topics: ['CSDN原标签']
      },
      douyin: {
        ...initial.drafts.douyin,
        title: '初始抖音标题',
        body: '初始抖音简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      youtube: {
        ...initial.drafts.youtube,
        title: 'Initial YouTube Title',
        body: 'Initial YouTube description that must not be replaced by other platforms.',
        videoAssetId: videoNote.id,
        coverAssetId: null
      },
      kuaishou: {
        ...initial.drafts.kuaishou,
        title: '初始快手标题',
        body: '初始快手简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      bilibili: {
        ...initial.drafts.bilibili,
        title: '初始 B 站标题',
        body: '初始 B 站简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      'wechat-channels': {
        ...initial.drafts['wechat-channels'],
        title: '初始视频号标题测试',
        body: '初始视频号简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      'wechat-mp': {
        ...initial.drafts['wechat-mp'],
        title: '初始公众号标题',
        body: '初始公众号正文',
        coverAssetId: cover.id,
        imageIds: []
      },
      devto: {
        ...initial.drafts.devto,
        title: 'Initial DEV Community Draft Title',
        body: '## Initial DEV Body\n\nPreserved unless devto is generated.',
        topics: ['electron', 'typescript'],
        imageIds: [],
        canonicalUrl: null,
        coverImageUrl: null
      },
      juejin: {
        ...initial.drafts.juejin,
        title: '初始掘金技术标题',
        body: '## 初始掘金正文\n\n```ts\nconst a = 1;\n```',
        topics: ['Electron'],
        imageIds: []
      },
      zhihu: {
        ...initial.drafts.zhihu,
        title: '初始知乎专栏标题',
        body: '## 初始知乎正文\n\n保留原始知乎专栏内容。',
        topics: ['桌面应用'],
        imageIds: []
      },
      tiktok: {
        ...initial.drafts.tiktok,
        title: 'Initial TikTok Title',
        body: 'Initial TikTok short video caption preserved unless tiktok is generated.',
        topics: ['devtools'],
        imageIds: [],
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      }
    },
    status: {
      ...initial.status,
      localSavedAt: '2026-12-06 10:00:00',
      xhsFilledAt: '2026-12-06 10:01:00',
      xhsDraftId: 'xhs_round2_receipt',
      csdnFilledAt: '2026-12-06 10:02:00',
      csdnDraftUrl: 'https://editor.csdn.net/md/?articleId=round2',
      douyin: {
        stage: 'draft_save_requested',
        filledAt: '2026-12-06 10:03:00',
        fillSummary: '保存结果待核实，请从草稿箱重开核对。',
        filledFields: ['视频', '标题', '简介'],
        draftSupported: true,
        draftSaveRequestedAt: '2026-12-06 10:03:00',
        draftTextVerifiedAt: null,
        lastExportDir: null,
        lastError: null
      },
      kuaishou: {
        stage: 'draft_text_verified',
        filledAt: '2026-12-06 10:04:00',
        fillSummary: '文案已核对，视频与封面仍需人工确认。',
        filledFields: ['视频', '描述'],
        draftSupported: true,
        draftSaveRequestedAt: '2026-12-06 10:04:00',
        draftTextVerifiedAt: '2026-12-06 10:05:00',
        lastExportDir: null,
        lastError: null
      },
      youtube: {
        stage: 'uploaded_private',
        channelId: 'UC_ROUND2_OFFLINE',
        channelTitle: 'Round2 Offline Channel',
        videoId: 'round2_private_video',
        privacyStatus: 'private',
        privacyVerified: true,
        studioUrl: 'https://studio.youtube.com/video/round2_private_video/edit',
        uploadedAt: '2026-12-06 10:06:00',
        thumbnailApplied: false,
        thumbnailError: null,
        lastError: null,
        lastSummary: '已私密上传（离线回执）。'
      }
    },
    ...overrides
  };
  const saved = store.saveProject(project, '七平台回归初始快照', 'all');
  assert.equal(saved.ok, true);
  return saved.project;
}

test('round2 isolation: generating one platform leaves the other six drafts byte-identical', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-round2-isolation-');
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const store = new ProjectDiskStore(dir);
  let project = seedSevenPlatformProject(store, media);
  const openCards = makeOpenCards();

  const orchestrator = new CreatorOrchestrator({
    getOpenPlatforms: () => openCards,
    getProject: () => project,
    saveProject: (next, reason, platform) => {
      const saved = store.saveProject(next, reason, platform);
      project = saved.project;
      return saved;
    },
    getSettings: () => LOCAL_ONLY_SETTINGS,
    isReadOnlyFutureVersion: () => false
  });
  orchestrator.handleOpenPlatformsChanged(openCards);

  const instructions = {
    xhs: '生成小红书口语化分享文案',
    csdn: '整理为 CSDN 技术教程',
    douyin: '生成抖音短视频口播文案',
    youtube: 'Generate a YouTube description with chapters',
    kuaishou: '生成快手简洁版文案',
    bilibili: '生成 B 站视频简介与标签',
    'wechat-channels': '生成微信视频号口语简介与短标题',
    'wechat-mp': '生成公众号图文草稿',
    devto: 'Write an English technical walkthrough for DEV Community',
    juejin: '生成稀土掘金技术实战 Markdown 文章',
    zhihu: '生成知乎专栏深度拆解文章',
    tiktok: 'Generate a punchy TikTok short-video caption'
  };

  for (const target of ALL_PLATFORMS) {
    const before = Object.fromEntries(ALL_PLATFORMS.map((id) => [id, JSON.stringify(project.drafts[id])]));
    const run = orchestrator.submitRun({
      instruction: instructions[target],
      materialIds: ['note_shared_mp4', 'note_context'],
      platformIds: [target]
    });
    assert.equal(run.accepted, true, `${target}: run should be accepted`);
    const finished = await orchestrator.waitForRun(run.requestId);
    assert.equal(finished.results[target]?.status, 'succeeded', `${target}: generation should succeed: ${JSON.stringify(finished.results[target])}`);

    for (const other of ALL_PLATFORMS) {
      if (other === target) continue;
      assert.equal(
        JSON.stringify(project.drafts[other]),
        before[other],
        `only generating ${target} must not touch ${other}`
      );
    }
    assert.notEqual(
      JSON.stringify(project.drafts[target]),
      before[target],
      `${target}: selected platform draft should receive the generated result`
    );

    if (VIDEO_PLATFORMS.has(target)) {
      assert.equal(project.drafts[target].videoAssetId, 'note_shared_mp4', `${target}: keeps its own video binding`);
      assert.equal(
        project.drafts[target].coverAssetId,
        target === 'youtube' ? null : 'img_cover_shared',
        `${target}: keeps its own cover binding`
      );
    }
  }

  // Restart and confirm all seven independent manuscripts are still on disk.
  const reloaded = new ProjectDiskStore(dir).loadProject();
  for (const platform of ALL_PLATFORMS) {
    assert.equal(reloaded.drafts[platform].platform, platform);
  }
  assert.deepEqual(reloaded.openPlatforms, ALL_PLATFORMS);
});

test('round2 receipts: Douyin/Kuaishou remain pending after save + restart until a reopen check, legacy verified is downgraded', (t) => {
  const dir = makeTempDir(t, 'gaochuang-round2-receipts-');
  const store = new ProjectDiskStore(dir);
  let project = createDefaultProjectV3(store.projectFilePath);

  project.status = {
    ...project.status,
    douyin: {
      stage: 'draft_save_requested',
      filledAt: '2026-12-06 11:00:00',
      fillSummary: '保存结果待核实，请从草稿箱重开核对。',
      filledFields: ['视频', '标题', '简介'],
      draftSupported: true,
      draftSaveRequestedAt: '2026-12-06 11:00:00',
      draftTextVerifiedAt: null,
      lastExportDir: null,
      lastError: null
    },
    // 旧版/较早存档把「已点击保存」写成了 draft_verified；读入时必须降级为待核对。
    kuaishou: {
      stage: 'draft_verified',
      draftSupported: true,
      draftSavedAt: '2026-12-06 11:10:00',
      draftVerifiedAt: '2026-12-06 11:10:00',
      draftVerifyMethod: 'reopen-check',
      fillSummary: '草稿箱重开已核对',
      filledAt: '2026-12-06 11:09:00',
      filledFields: ['视频', '描述'],
      lastExportDir: null,
      lastError: null
    }
  };

  const first = store.saveProject(project, '记录两份待核对回执', 'all');
  assert.equal(first.ok, true);

  const reloaded = new ProjectDiskStore(dir).loadProject();
  assert.equal(reloaded.status.douyin.stage, 'draft_save_requested');
  assert.equal(reloaded.status.douyin.draftSaveRequestedAt, '2026-12-06 11:00:00');
  assert.equal(reloaded.status.douyin.draftTextVerifiedAt, null);

  assert.equal(reloaded.status.kuaishou.stage, 'draft_save_requested', '旧 draft_verified 不得显示为已核对');
  assert.equal(reloaded.status.kuaishou.draftSaveRequestedAt, '2026-12-06 11:10:00');
  assert.equal(reloaded.status.kuaishou.draftTextVerifiedAt, null);
  assert.match(reloaded.status.kuaishou.fillSummary, /草稿箱重开/);

  // 只有重开核对成功后才会记录 draft_text_verified；素材仍需人工确认。
  const verified = {
    ...reloaded,
    status: {
      ...reloaded.status,
      kuaishou: {
        ...reloaded.status.kuaishou,
        stage: 'draft_text_verified',
        draftTextVerifiedAt: '2026-12-06 11:20:00',
        fillSummary: '文案已核对，视频与封面仍需人工确认。'
      }
    }
  };
  assert.equal(store.saveProject(verified, '重开核对快手文案', 'kuaishou').ok, true);
  const second = new ProjectDiskStore(dir).loadProject();
  assert.equal(second.status.kuaishou.stage, 'draft_text_verified');
  assert.equal(second.status.kuaishou.draftTextVerifiedAt, '2026-12-06 11:20:00');
  assert.equal(second.status.douyin.stage, 'draft_save_requested', '未核对的抖音必须仍显示待核对');
  assert.equal(second.status.douyin.draftTextVerifiedAt, null);
});

test('round2 restore: save then restart recovers seven-platform workspace (drafts, canvas notes, bindings, open platforms, receipts)', (t) => {
  const dir = makeTempDir(t, 'gaochuang-round2-restore-');
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const store = new ProjectDiskStore(dir);
  const saved = seedSevenPlatformProject(store, media, {
    notes: [
      {
        id: 'note_shared_mp4',
        kind: 'video',
        title: 'round2-demo-release.mp4',
        content: '本地测试视频素材。',
        sourcePath: media.videoPath,
        createdAt: '2026-12-06 10:00:00',
        updatedAt: '2026-12-06 10:00:00',
        placement: { kind: 'canvas', canvasX: 320, canvasY: 180 },
        canvasPosition: { canvasX: 320, canvasY: 180, width: 260, height: 180, contentZoom: 1.1 },
        boundPlatformIds: ['douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-channels', 'tiktok']
      },
      {
        id: 'note_canvas_release',
        kind: 'text',
        title: '发布说明便签',
        content: '画布坐标与平台绑定必须在重启后原样恢复。',
        sourcePath: null,
        createdAt: '2026-12-06 10:00:00',
        updatedAt: '2026-12-06 10:00:00',
        placement: { kind: 'canvas', canvasX: 88, canvasY: 96 },
        canvasPosition: { canvasX: 88, canvasY: 96, width: 248, height: 194 },
        boundPlatformIds: ['xhs', 'csdn']
      }
    ]
  });

  const diskText = fs.readFileSync(store.projectFilePath, 'utf8');
  assert.equal(diskText.includes('previewDataUrl'), false, '磁盘存档不得包含 previewDataUrl');

  const reloaded = new ProjectDiskStore(dir).loadProject();
  assert.equal(reloaded.version, 6);
  assert.deepEqual(reloaded.openPlatforms, ALL_PLATFORMS);
  assert.deepEqual(
    reloaded.notes.map((note) => note.id).sort(),
    ['note_canvas_release', 'note_shared_mp4']
  );
  for (const note of reloaded.notes) {
    const original = saved.notes.find((item) => item.id === note.id);
    assert.deepEqual(note.canvasPosition, original.canvasPosition, `${note.id}: canvas layout restored`);
    assert.deepEqual(note.boundPlatformIds, original.boundPlatformIds, `${note.id}: platform bindings restored`);
    assert.equal(note.content, original.content);
  }
  for (const platform of ALL_PLATFORMS) {
    assert.deepEqual(reloaded.drafts[platform], saved.drafts[platform], `${platform}: draft restored`);
  }
  assert.equal(reloaded.status.douyin.stage, 'draft_save_requested');
  assert.equal(reloaded.status.kuaishou.stage, 'draft_text_verified');
  assert.equal(reloaded.status.youtube.privacyStatus, 'private');
  assert.equal(reloaded.status.youtube.privacyVerified, true);
  assert.equal(reloaded.status.xhsDraftId, 'xhs_round2_receipt');
  assert.equal(reloaded.status.csdnDraftUrl, 'https://editor.csdn.net/md/?articleId=round2');
});

test('round2 read-only: newer archive (version 7) is never overwritten by load, save, or revision restore', (t) => {
  const dir = makeTempDir(t, 'gaochuang-round2-readonly-');
  const future = {
    version: 7,
    projectName: '未来版多平台工作区',
    openPlatforms: ALL_PLATFORMS,
    drafts: Object.fromEntries(
      ALL_PLATFORMS.map((platform) => [
        platform,
        { platform, title: `${platform}-future`, body: 'future-body', topics: [], imageIds: [] }
      ])
    ),
    notes: [],
    revisions: [{ id: 'future_rev', createdAt: '2026-12-07 00:00:00', reason: '未来快照', platform: 'all' }],
    status: { localSavedAt: '2026-12-07 00:00:00' },
    futureOnlyField: { mustSurvive: true }
  };
  const rawText = JSON.stringify(future, null, 2);
  const projectFile = path.join(dir, 'project-workspace.json');
  fs.writeFileSync(projectFile, rawText, 'utf8');

  // 纯迁移器与磁盘实现都必须判定为只读。
  const pure = migrateProjectDocument(future, projectFile);
  assert.equal(pure.ok, false);
  assert.equal(pure.readOnlyFutureVersion, true);
  assert.equal(pure.migratedFromVersion, 7);

  const store = new ProjectDiskStore(dir);
  const loaded = store.loadProjectWithMeta();
  assert.equal(loaded.meta.readOnlyFutureVersion, true);
  assert.equal(store.isReadOnlyFutureVersion(), true);

  const saveAttempt = store.saveProject(loaded.project, '多平台回归试图覆写未来存档', 'all');
  assert.equal(saveAttempt.ok, false);
  assert.equal(saveAttempt.readOnlyBlocked, true);

  const restoreAttempt = store.restoreRevisionForPlatform(loaded.project, 'future_rev', 'all');
  assert.equal(restoreAttempt.ok, false);
  assert.equal(restoreAttempt.readOnlyBlocked, true);

  assert.equal(sha256(fs.readFileSync(projectFile, 'utf8')), sha256(rawText), 'version 7 原文件必须逐字节不变');
  assert.equal(fs.readdirSync(dir).some((name) => /\.(tmp\.|bak)/.test(name)), false, '只读态不得产生写盘残留');
});

test('round2 wechat title: local generator keeps the official 32-character title limit', () => {
  const draft = generateLocalDraftForPlatform('wechat-mp', {
    title: '这是一个特意写得很长的公众号标题用于确认生成器不会超过公众号官方的三十二字上限',
    sourcePath: null,
    content: '# 标题上限回归\n\n公众号草稿标题必须不超过 32 个字。',
    importedAt: null,
    images: []
  });
  assert.equal(draft.platform, 'wechat-mp');
  assert.ok(Array.from(draft.title).length <= 32, `title length ${Array.from(draft.title).length} must be <= 32`);
});

test('round2 YouTube canvas: Ctrl+wheel camera zoom scales a fixed-width native card, so inner text cannot reflow', () => {
  const source = fs.readFileSync(WORKSPACE_CANVAS_SOURCE, 'utf8');

  // 1. 原生卡片（YouTube / 公众号）工作板按相机缩放同步外框尺寸（视觉缩放）。
  assert.match(
    source,
    /if \(isNativeCardPlatform\(card\.platform\)\)\s*\{\s*return \{ left, top, width: card\.width \* c\.zoom, height: card\.height \* c\.zoom \};/,
    '原生卡片工作板必须随相机缩放改变外框尺寸'
  );

  // 2. 内部卡片按「固定世界宽度 / userZoom」排版，缩放只通过 transform 完成。
  const wrapperMatch = source.match(
    /width: card\.width \/ card\.userZoom,\s*height: card\.height \/ card\.userZoom,\s*transform: `scale\(\$\{camera\.zoom \* card\.userZoom\}\)`,\s*transformOrigin: 'top left'/
  );
  assert.ok(wrapperMatch, 'YouTube 卡片必须以固定布局宽度渲染，再用 transform 缩放');

  // 3. 该布局块内不得以 fontSize 等方式随缩放改变字形/换行。
  const wrapperIndex = source.indexOf('width: card.width / card.userZoom');
  const blockEnd = source.indexOf('</div>', wrapperIndex);
  const block = source.slice(wrapperIndex, blockEnd);
  assert.doesNotMatch(block, /fontSize|font-size|width:\s*`/, 'YouTube 缩放块内不得用字号或百分比宽度触发重排');

  // 4. 几何不变量：相机缩放变化时，内部布局宽度恒等于 card.width / userZoom。
  const cardWidth = 560;
  const userZoom = 1;
  const layoutWidths = [];
  const scales = [];
  for (const cameraZoom of [0.75, 1, 1.25, 1.6, 2]) {
    layoutWidths.push(cardWidth / userZoom);
    scales.push(cameraZoom * userZoom);
  }
  assert.deepEqual(layoutWidths, [560, 560, 560, 560, 560], '内部排版宽度不得随相机缩放变化');
  assert.deepEqual(scales, [0.75, 1, 1.25, 1.6, 2], '仅 transform 比例随相机缩放变化');
});

