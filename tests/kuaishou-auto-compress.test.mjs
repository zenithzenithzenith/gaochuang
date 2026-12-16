import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  compressKuaishouPhotoIfNeeded,
  KUAISHOU_PRE_COMPRESS_REVISION_REASON
} from '../dist-electron/main/services/kuaishou-compress.js';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { createDefaultProjectV3 } from '../dist-electron/shared/project-migration.js';
import { workflowWriteDraftKey } from '../dist-electron/shared/creator-prototype.js';
import { kuaishouPhotoCaptionLength } from '../dist-electron/shared/kuaishou-photo.js';

function makeDraft(title, body) {
  return {
    platform: 'kuaishou',
    title,
    body,
    topics: ['实测'],
    imageIds: ['img-1'],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-16T00:00:00.000Z',
    generatedBy: 'manual',
    modelLabel: 'manual'
  };
}

test('快手图文 499 字与 500 字直接放行，零次调用压缩 API', async () => {
  for (const [title, body, expectedLen] of [
    ['A', '字'.repeat(497), 499],
    ['A', '字'.repeat(498), 500]
  ]) {
    assert.equal(kuaishouPhotoCaptionLength(title, body), expectedLen);
    let apiCalls = 0;
    const res = await compressKuaishouPhotoIfNeeded({
      draft: makeDraft(title, body),
      initialDraftKey: 'k1',
      getCurrentDraftKey: () => 'k1',
      initialPageKey: 'p1',
      getCurrentPageKey: () => 'p1',
      callModel: async () => {
        apiCalls += 1;
        throw new Error('must not call AI when <= 500');
      },
      commitCompressedDraft: async () => {
        throw new Error('must not commit when <= 500');
      }
    });
    assert.equal(res.status, 'within_limit');
    assert.equal(res.plainLength, expectedLen);
    assert.equal(res.apiCalls, 0);
    assert.equal(apiCalls, 0);
  }
});

test('原始 Markdown 超过 500 字但本地转纯文本后 <= 500 字时，不触发 AI 压缩', async () => {
  const mdBody = Array.from({ length: 10 }, (_, i) => `- **要点${i + 1}：** ${'测'.repeat(40)}`).join('\n');
  assert.ok(kuaishouPhotoCaptionLength('标题', mdBody) > 500);
  let apiCalls = 0;
  const res = await compressKuaishouPhotoIfNeeded({
    draft: makeDraft('标题', mdBody),
    initialDraftKey: 'k1',
    getCurrentDraftKey: () => 'k1',
    initialPageKey: 'p1',
    getCurrentPageKey: () => 'p1',
    callModel: async () => {
      apiCalls += 1;
      throw new Error('must not call AI when plain text <= 500');
    },
    commitCompressedDraft: async () => {
      throw new Error('must not commit');
    }
  });
  assert.equal(res.status, 'within_limit');
  assert.equal(apiCalls, 0);
});

test('快手图文 501 字与长文自动调用一次 AI 压缩、保存原稿版本，并支持恢复原文', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaochuang-ks-compress-'));
  try {
    const store = new ProjectDiskStore(dir);
    let project = createDefaultProjectV3('快手压缩测试');
    const originalTitle = '## **春季养护要点**';
    const originalBody = [
      '## 一、核心原则',
      '',
      '- **驱虫周期：** 体内每 3 个月一次，体外每月一次。',
      '- **饮水与狗粮：** ' + '保持干净饮水与稳定换粮节奏。'.repeat(42),
      '结尾限制条件：如持续呕吐请及时就医。'
    ].join('\n');
    project = {
      ...project,
      drafts: {
        ...project.drafts,
        kuaishou: makeDraft(originalTitle, originalBody)
      }
    };
    const initSave = store.saveProject(project);
    assert.equal(initSave.ok, true);
    project = initSave.project;

    const initialDraftKey = workflowWriteDraftKey(project, 'kuaishou');
    let apiCalls = 0;
    const statusLogs = [];

    const res = await compressKuaishouPhotoIfNeeded({
      draft: project.drafts.kuaishou,
      initialDraftKey,
      getCurrentDraftKey: () => workflowWriteDraftKey(project, 'kuaishou'),
      initialPageKey: 'page-ks-1',
      getCurrentPageKey: () => 'page-ks-1',
      onStatus: (msg) => statusLogs.push(msg),
      callModel: async (req) => {
        apiCalls += 1;
        assert.match(req.system, /470～490/);
        assert.match(req.system, /绝对禁止直接截取/);
        return {
          ok: true,
          modelLabel: 'mock-llm-v1',
          text: JSON.stringify({
            title: '春季养护要点',
            body:
              '一、核心原则\n\n' +
              '• 驱虫周期：体内每 3 个月一次，体外每月一次。\n' +
              '• 饮水与狗粮：保持干净饮水与稳定换粮节奏。' +
              '日常观察精神状态与排便情况。'.repeat(28) +
              '\n结尾限制条件：如持续呕吐请及时就医。'
          })
        };
      },
      commitCompressedDraft: async (compressedDraft) => {
        const savedOrig = store.saveProject(project, KUAISHOU_PRE_COMPRESS_REVISION_REASON, 'kuaishou');
        assert.equal(savedOrig.ok, true);
        const originalRevisionId = savedOrig.project.revisions[0]?.id;
        assert.ok(originalRevisionId);
        const savedNext = store.saveProject({
          ...savedOrig.project,
          drafts: {
            ...savedOrig.project.drafts,
            kuaishou: compressedDraft
          }
        });
        assert.equal(savedNext.ok, true);
        project = savedNext.project;
        return {
          ok: true,
          originalRevisionId,
          effectiveDraftKey: workflowWriteDraftKey(project, 'kuaishou')
        };
      }
    });

    assert.equal(apiCalls, 1);
    assert.equal(res.status, 'compressed');
    assert.equal(res.apiCalls, 1);
    assert.ok(statusLogs.some((m) => m.includes('正在智能压缩')));
    assert.ok(res.receipt.compressedLength <= 500 && res.receipt.compressedLength >= 400);
    assert.equal(project.drafts.kuaishou.title, '春季养护要点');
    assert.ok(project.drafts.kuaishou.body.includes('如持续呕吐请及时就医'));
    assert.deepEqual(project.drafts.kuaishou.imageIds, ['img-1']);

    // One-click restore original draft via real revision history
    const restored = store.restoreRevisionForPlatform(project, res.receipt.originalRevisionId, 'kuaishou');
    assert.equal(restored.ok, true);
    assert.equal(restored.project.drafts.kuaishou.title, originalTitle);
    assert.equal(restored.project.drafts.kuaishou.body, originalBody);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('快手图文 501 字临界值触发一次压缩 API，压缩后仍超 500 字则停止且不重复调用不截断', async () => {
  const draft501 = makeDraft('A', '字'.repeat(499));
  assert.equal(kuaishouPhotoCaptionLength(draft501.title, draft501.body), 501);
  let apiCalls = 0;
  let committed = false;

  const res = await compressKuaishouPhotoIfNeeded({
    draft: draft501,
    initialDraftKey: 'k501',
    getCurrentDraftKey: () => 'k501',
    initialPageKey: 'p1',
    getCurrentPageKey: () => 'p1',
    callModel: async () => {
      apiCalls += 1;
      return {
        ok: true,
        modelLabel: 'mock-llm',
        text: JSON.stringify({ title: 'A', body: '字'.repeat(500) }) // 502 chars -> still over limit!
      };
    },
    commitCompressedDraft: async () => {
      committed = true;
      return { ok: true, originalRevisionId: 'rev-1' };
    }
  });

  assert.equal(apiCalls, 1);
  assert.equal(committed, false);
  assert.equal(res.status, 'failed');
  assert.equal(res.reason, 'still_over_limit');
  assert.match(res.message, /超过 500 字/);
});

test('API 失败、压缩期间改稿或网页切换时均中止写入并保留原稿', async () => {
  const longDraft = makeDraft('测试', '正'.repeat(520));

  // 1. API failure
  const failRes = await compressKuaishouPhotoIfNeeded({
    draft: longDraft,
    initialDraftKey: 'k1',
    getCurrentDraftKey: () => 'k1',
    initialPageKey: 'p1',
    getCurrentPageKey: () => 'p1',
    callModel: async () => ({ ok: false, code: 'network', message: '连接超时' }),
    commitCompressedDraft: async () => { throw new Error('must not commit'); }
  });
  assert.equal(failRes.status, 'failed');
  assert.equal(failRes.reason, 'api_failed');

  // 2. Draft edited during compression
  let liveKey = 'k1';
  const editRes = await compressKuaishouPhotoIfNeeded({
    draft: longDraft,
    initialDraftKey: 'k1',
    getCurrentDraftKey: () => liveKey,
    initialPageKey: 'p1',
    getCurrentPageKey: () => 'p1',
    callModel: async () => {
      liveKey = 'k2-user-edited';
      return { ok: true, modelLabel: 'mock', text: JSON.stringify({ title: '测试', body: '压缩稿' }) };
    },
    commitCompressedDraft: async () => { throw new Error('must not commit'); }
  });
  assert.equal(editRes.status, 'failed');
  assert.equal(editRes.reason, 'draft_changed');

  // 3. Webpage changed during compression
  let livePage = 'p1';
  const pageRes = await compressKuaishouPhotoIfNeeded({
    draft: longDraft,
    initialDraftKey: 'k1',
    getCurrentDraftKey: () => 'k1',
    initialPageKey: 'p1',
    getCurrentPageKey: () => livePage,
    callModel: async () => {
      livePage = 'p2-navigated';
      return { ok: true, modelLabel: 'mock', text: JSON.stringify({ title: '测试', body: '压缩稿' }) };
    },
    commitCompressedDraft: async () => { throw new Error('must not commit'); }
  });
  assert.equal(pageRes.status, 'failed');
  assert.equal(pageRes.reason, 'page_changed');
});
