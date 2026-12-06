// B 站 WebVideo 适配器：结构性契约、保守上限校验与只填不发守卫离线回归。
// DOM 层完整填表回归在集成端接入 fake-webcontents 后补齐，此处仅覆盖独立可测部分。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BILIBILI_UPLOAD_URL,
  BILIBILI_DRAFTBOX_URL,
  BILIBILI_LOCAL_LIMITS,
  BILIBILI_MANUAL_FIELDS,
  BILIBILI_SELECTOR_EVIDENCE,
  bilibiliAdapter,
  validateBilibiliDraft
} from '../dist-electron/main/adapters/bilibili.js';

test('bilibiliAdapter exposes the WebVideoAdapter shape (platform/uploadUrl/draftBoxUrl + 5 methods)', () => {
  assert.equal(bilibiliAdapter.platform, 'bilibili');
  assert.equal(typeof bilibiliAdapter.uploadUrl, 'string');
  assert.equal(typeof bilibiliAdapter.draftBoxUrl, 'string');
  for (const fn of ['snapshotDom', 'inspectPage', 'fillDraft', 'saveDraft', 'verifyReopenedDraft']) {
    assert.equal(typeof bilibiliAdapter[fn], 'function', `bilibiliAdapter.${fn} 必须是函数`);
  }
  assert.equal(bilibiliAdapter.uploadUrl, BILIBILI_UPLOAD_URL);
  assert.equal(bilibiliAdapter.draftBoxUrl, BILIBILI_DRAFTBOX_URL);
  assert.match(BILIBILI_UPLOAD_URL, /^https:\/\/member\.bilibili\.com\//);
  assert.match(BILIBILI_DRAFTBOX_URL, /^https:\/\/member\.bilibili\.com\//);
});

test('bilibili selector evidence is explicitly marked simulated until real post-login audit', () => {
  assert.equal(BILIBILI_SELECTOR_EVIDENCE, 'simulated');
  assert.deepEqual([...BILIBILI_MANUAL_FIELDS], ['分区', '原创/转载声明', '发布确认']);
});

test('validateBilibiliDraft enforces conservative local limits without claiming platform truth', () => {
  assert.equal(BILIBILI_LOCAL_LIMITS.maxTitleChars, 80);
  assert.equal(BILIBILI_LOCAL_LIMITS.maxBodyChars, 2000);
  assert.equal(BILIBILI_LOCAL_LIMITS.maxTags, 10);
  assert.equal(BILIBILI_LOCAL_LIMITS.maxTagChars, 20);

  const ok = validateBilibiliDraft(
    { title: 'B 站本地草稿', body: '一段合规简介', topics: ['效率工具', '视频创作'] },
    { videoPath: 'C:\\demo.mp4', coverPath: 'C:\\cover.png' }
  );
  assert.equal(ok.valid, true, ok.errors.join('；'));
  // 保留人工确认提醒
  assert.ok(ok.warnings.some((w) => w.includes('分区')));

  const emptyTitle = validateBilibiliDraft({ title: '', body: 'x', topics: [] }, { videoPath: 'a.mp4' });
  assert.equal(emptyTitle.valid, false);
  assert.match(emptyTitle.errors[0], /标题不能为空/);

  const tooLongTitle = validateBilibiliDraft(
    { title: '标'.repeat(81), body: 'x', topics: [] },
    { videoPath: 'a.mp4' }
  );
  assert.equal(tooLongTitle.valid, false);
  assert.match(tooLongTitle.errors[0], /80/);

  const tooManyTags = validateBilibiliDraft(
    {
      title: 'ok',
      body: 'x',
      topics: Array.from({ length: 11 }, (_, i) => `标签${i + 1}`)
    },
    { videoPath: 'a.mp4' }
  );
  assert.equal(tooManyTags.valid, false);
  assert.match(tooManyTags.errors[0], /10 个/);

  const missingVideo = validateBilibiliDraft({ title: 'ok', body: 'x', topics: [] }, {});
  assert.equal(missingVideo.valid, false);
  assert.match(missingVideo.errors[0], /绑定本地视频/);
});

test('bilibiliAdapter.fillDraft rejects invalid drafts before touching the page (publish-guard pre-check)', async () => {
  const stubWc = {
    isDestroyed: () => false,
    getURL: () => 'https://member.bilibili.com/platform/upload/video/frame',
    executeJavaScript: async () => {
      throw new Error('SHOULD_NOT_BE_CALLED_ON_INVALID_DRAFT');
    },
    loadURL: async () => {
      throw new Error('SHOULD_NOT_BE_CALLED_ON_INVALID_DRAFT');
    }
  };
  const res = await bilibiliAdapter.fillDraft(
    stubWc,
    { platform: 'bilibili', title: '', body: '', topics: [], imageIds: [], updatedAt: new Date().toISOString() },
    { videoAssetId: null, videoPath: null },
    { pollIntervalMs: 1, uploadTimeoutMs: 50, requiredStablePolls: 1 }
  );
  assert.equal(res.ok, false);
  assert.equal(res.platform, 'bilibili');
  assert.equal(res.status, 'invalid_draft');
  assert.ok(Array.isArray(res.manualSteps) && res.manualSteps.length >= 1, '必须给出人工步骤');
});

test('bilibiliAdapter.inspectPage surfaces simulated-selector notice without ever clicking publish', async () => {
  const stubWc = {
    isDestroyed: () => false,
    getURL: () => 'https://member.bilibili.com/platform/upload/video/frame',
    executeJavaScript: async () => ({
      url: 'https://member.bilibili.com/platform/upload/video/frame',
      state: 'editor_ready',
      hasVideoInput: true,
      hasUploadButton: true,
      hasTitleInput: true,
      hasDescriptionEditor: true,
      hasCoverControl: true,
      hasDraftButton: true,
      draftButtonLabel: '存草稿',
      uploadState: 'idle',
      hasMediaPreview: false,
      publishButtonEnabled: true,
      manualVerificationRequired: false,
      titleValue: '',
      descriptionText: '',
      tags: [],
      warnings: [],
      hasTagInput: true,
      tagValue: '',
      tagChips: []
    }),
    loadURL: async () => {}
  };
  const res = await bilibiliAdapter.inspectPage(stubWc);
  assert.equal(res.ok, true);
  assert.equal(res.platform, 'bilibili');
  assert.equal(res.status, 'editor_ready');
  assert.match(res.message, /模拟/);
  assert.equal(res.details.selectorEvidence, 'simulated');
});
