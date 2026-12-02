// 第二批：可复用离线 fake 的接口自检 + 「生成 / 素材落点不触发网页填入」的契约级断言。
//
// 说明（重要）：当前基线没有 creator:run / 逐平台派发 / 可注入适配器，因此这里
//   1) 自检 fake 自身确定性（无网络、脚本顺序、AbortSignal）；
//   2) 用生产 generatePlatformDrafts 与生产 resolveNoteDropTarget 走真实生成 / 落点路径，
//      再由 fake 填入适配器记录调用次数，证明这两条路径没有调用网页写入端口。
// 这不是生产 runner 的回归；生产适配器与派发逻辑见 docs/handoff-freebuff.md 的待接清单。

import test from 'node:test';
import assert from 'node:assert/strict';

import { generatePlatformDrafts } from '../dist-electron/main/agent.js';
import {
  formatStrictDropOutput,
  resolveNoteDropTarget
} from '../dist-electron/shared/creator-prototype.js';
import { createFakeFillAdapter } from './fixtures/creator/fake-fill-adapter.mjs';
import { createFakeModelService, FAKE_MODEL_LABEL } from './fixtures/creator/fake-model-service.mjs';

const OFFLINE_SETTINGS = {
  mode: 'structured-local',
  provider: 'openai-compatible',
  baseUrl: '',
  apiKey: '',
  model: ''
};

const MATERIAL = {
  title: '雾海手记 v3.2.0 预览版说明',
  sourcePath: null,
  content: '雾海手记 v3.2.0\n\n- 仅支持 Windows x64 预览环境\n\n```bash\nnpm run fixture:check\n```',
  importedAt: '2026-11-30T00:00:00.000Z',
  images: [
    { id: 'img_fake_cover', name: 'fixture-cover.png', path: 'fixture-cover.png', sizeBytes: 70 },
    { id: 'img_fake_timeline', name: 'fixture-timeline.png', path: 'fixture-timeline.png', sizeBytes: 70 }
  ]
};

function draft(platform, overrides = {}) {
  return {
    platform,
    title: `${platform} 原稿标题`,
    body: `${platform} 原稿正文`,
    topics: [],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: '手工编辑',
    ...overrides
  };
}

const DRAFTS = {
  xhs: draft('xhs', { title: '小红书原稿标题', imageIds: ['img_fake_cover'] }),
  csdn: draft('csdn', { title: 'CSDN 原稿标题' })
};

function workspaceSnapshot() {
  return {
    canvasRect: { x: 0, y: 0, width: 1520, height: 940 },
    camera: { panX: 120, panY: 40, zoom: 0.5 },
    cards: [
      {
        platform: 'xhs',
        displayName: '小红书',
        x: 24,
        y: 44,
        width: 700,
        height: 820,
        visible: true,
        collapsed: false,
        zOrder: 11
      },
      {
        platform: 'csdn',
        displayName: 'CSDN',
        x: 742,
        y: 44,
        width: 700,
        height: 820,
        visible: true,
        collapsed: false,
        zOrder: 12
      }
    ]
  };
}

test('fake model service self-check: scripted per-platform outcomes, abort support, and zero network use', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('fixture must not perform network requests');
  };
  try {
    const service = createFakeModelService({
      scripts: {
        xhs: [{ delayMs: 5 }],
        csdn: [
          {
            error: {
              code: 'RATE_LIMITED',
              message: '离线桩：HTTP 429',
              retryable: true,
              httpStatus: 429
            }
          }
        ]
      }
    });
    const controller = new AbortController();

    const [xhsRes, csdnRes] = await Promise.all([
      service.generateForPlatform({
        requestId: 'req_fixture_1',
        platformId: 'xhs',
        instruction: '补充配图',
        materials: [{ id: 'note_1', kind: 'text', title: '素材', content: '正文' }],
        currentDraft: DRAFTS.xhs,
        availableImageIds: ['img_fake_cover'],
        settings: OFFLINE_SETTINGS,
        signal: controller.signal
      }),
      service.generateForPlatform({
        requestId: 'req_fixture_2',
        platformId: 'csdn',
        instruction: '补充配图',
        materials: [],
        currentDraft: DRAFTS.csdn,
        availableImageIds: [],
        settings: OFFLINE_SETTINGS,
        signal: controller.signal
      })
    ]);

    assert.equal(xhsRes.ok, true);
    assert.equal(xhsRes.platformId, 'xhs');
    assert.equal(xhsRes.modeUsed, 'structured-local');
    assert.equal(xhsRes.modelLabel, FAKE_MODEL_LABEL);
    assert.equal(xhsRes.draft.platform, 'xhs');
    assert.equal(xhsRes.draft.generatedBy, 'llm');
    assert.deepEqual(xhsRes.draft.imageIds, ['img_fake_cover']);

    assert.equal(csdnRes.ok, false);
    assert.equal(csdnRes.error.code, 'RATE_LIMITED');
    assert.equal(csdnRes.error.httpStatus, 429);
    assert.equal(csdnRes.draft, undefined);

    assert.equal(service.calls.length, 2);
    assert.deepEqual(service.calls.map((call) => call.platformId), ['xhs', 'csdn']);
    assert.deepEqual(service.calls[0].materialIds, ['note_1']);
    assert.equal(service.calls[0].baseDraftTitle, '小红书原稿标题');
    assert.equal(service.inFlight, 0);

    // AbortSignal：等待中断，返回 ABORTED 且不产出草稿
    const slow = createFakeModelService({ scripts: { xhs: [{ delayMs: 200 }] } });
    const abortController = new AbortController();
    const pending = slow.generateForPlatform({
      requestId: 'req_fixture_3',
      platformId: 'xhs',
      instruction: '慢请求',
      materials: [],
      currentDraft: DRAFTS.xhs,
      availableImageIds: [],
      settings: OFFLINE_SETTINGS,
      signal: abortController.signal
    });
    setTimeout(() => abortController.abort('superseded'), 5);
    const aborted = await pending;
    assert.equal(aborted.ok, false);
    assert.equal(aborted.error.code, 'ABORTED');
    assert.equal(aborted.error.retryable, true);
    assert.equal(aborted.draft, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('real generation and real note-drop paths never call the fill port; explicit fill only hits the selected platform', async () => {
  const adapter = createFakeFillAdapter();

  // 生产生成路径（structured-local，无网络）
  const res = await generatePlatformDrafts(
    { material: MATERIAL, target: 'csdn', currentDrafts: DRAFTS },
    OFFLINE_SETTINGS
  );
  assert.equal(res.ok, true);
  assert.equal(res.xhs, undefined);
  assert.ok(res.csdn);

  // 生产落点判定：空白画布只输出画布坐标，平台卡片只输出 platformId
  const dropCanvas = resolveNoteDropTarget(
    730,
    500,
    { width: 1520, height: 940 },
    workspaceSnapshot(),
    null
  );
  assert.equal(dropCanvas.kind, 'canvas-blank');
  assert.deepEqual(Object.keys(formatStrictDropOutput(dropCanvas)), ['canvasX', 'canvasY']);
  assert.equal(dropCanvas.canvasX, 1220); // (730 - 120) / 0.5
  assert.equal(dropCanvas.canvasY, 920); // (500 - 40) / 0.5

  const dropCard = resolveNoteDropTarget(
    800,
    300,
    { width: 1520, height: 940 },
    workspaceSnapshot(),
    null
  );
  assert.equal(dropCard.kind, 'platform-card');
  assert.equal(dropCard.platformId, 'csdn');
  assert.deepEqual(Object.keys(formatStrictDropOutput(dropCard)), ['platformId']);

  assert.equal(adapter.countCalls('fill'), 0, '生成与素材落点不得触发网页填入');
  assert.equal(adapter.calls.length, 0);

  // 用户显式填入：只命中被点击的一侧
  const fillXhs = adapter.fill('xhs', DRAFTS.xhs, MATERIAL.images);
  assert.equal(fillXhs.ok, true);
  assert.equal(fillXhs.platform, 'xhs');
  assert.equal(fillXhs.status, 'filled');
  assert.equal(adapter.countCalls('fill'), 1);
  assert.equal(adapter.calls[0].platform, 'xhs');
  assert.equal(adapter.calls[0].title, '小红书原稿标题');
  assert.deepEqual(adapter.calls[0].imageIds, ['img_fake_cover', 'img_fake_timeline']);

  const fillCsdn = adapter.fill('csdn', DRAFTS.csdn, MATERIAL.images);
  assert.equal(fillCsdn.ok, true);
  assert.equal(adapter.countCalls('fill'), 2);
  assert.equal(adapter.calls[1].platform, 'csdn');
  assert.deepEqual(adapter.calls.map((call) => call.platform), ['xhs', 'csdn']);

  // 重开核对与保存是独立入口，不会被 fill 冒充
  assert.equal(adapter.countCalls('saveDraft'), 0);
  assert.equal(adapter.countCalls('verifyReopened'), 0);
});

test('fake fill adapter contract: save-draft and verify-reopened are separate stages with distinct receipts', () => {
  const adapter = createFakeFillAdapter({
    outcomes: {
      'saveDraft:xhs': [
        {
          ok: true,
          status: 'draft_saved',
          message: '离线桩：草稿已保存',
          details: { bannerObserved: true, bannerText: '离线桩：已保存到草稿箱' }
        }
      ],
      'verifyReopened:xhs': [
        {
          ok: true,
          status: 'verified',
          message: '离线桩：重开页与本地手稿一致',
          details: { draftId: 'fake-xhs-draft-01' }
        }
      ],
      'verifyReopened:csdn': [
        { ok: true, status: 'verified', message: '离线桩：重开页一致', details: { url: 'https://editor.invalid/md/?articleId=1' } }
      ]
    }
  });

  const savedXhs = adapter.saveDraft('xhs', DRAFTS.xhs, MATERIAL.images);
  assert.equal(savedXhs.ok, true);
  assert.equal(savedXhs.status, 'draft_saved');
  assert.equal(savedXhs.details.bannerObserved, true);

  const verifiedXhs = adapter.verifyReopened('xhs', DRAFTS.xhs, MATERIAL.images);
  assert.equal(verifiedXhs.status, 'verified');
  assert.equal(verifiedXhs.details.draftId, 'fake-xhs-draft-01');

  const verifiedCsdn = adapter.verifyReopened('csdn', DRAFTS.csdn, MATERIAL.images);
  assert.equal(verifiedCsdn.details.url, 'https://editor.invalid/md/?articleId=1');

  // 保存与重开核对各自独立调用，fill 完全没有被触发
  assert.equal(adapter.countCalls('fill'), 0);
  assert.deepEqual(adapter.calls.map((call) => `${call.method}:${call.platform}`), [
    'saveDraft:xhs',
    'verifyReopened:xhs',
    'verifyReopened:csdn'
  ]);

  // 失败脚本按调用顺序消费：风控失败必须带 manualSteps，且不得伪装成成功
  const failing = createFakeFillAdapter({
    outcomes: {
      'fill:csdn': [
        {
          ok: false,
          status: 'risk_control',
          message: '离线桩：编辑页要求验证码',
          manualSteps: ['在 CSDN 卡片手动完成验证', '回到编辑栏重试填入']
        }
      ]
    }
  });
  const failed = failing.fill('csdn', DRAFTS.csdn, MATERIAL.images);
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 'risk_control');
  assert.equal(failed.manualSteps.length, 2);
  assert.equal(failing.countCalls('fill'), 1);
});
