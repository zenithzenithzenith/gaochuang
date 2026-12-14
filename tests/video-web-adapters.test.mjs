// 三平台视频接入：抖音与快手离线表单填表、只填不发守卫、草稿重开核对与导出发布包回退回归。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  composeKuaishouCaption,
  decideFillOnlyClick,
  validateDouyinDraft,
  validateKuaishouDraft,
  validateYouTubeDraft
} from '../dist-electron/shared/video-adapters.js';
import {
  fillDouyinDraft,
  inspectDouyinPage,
  saveDouyinDraft,
  verifyDouyinReopenedDraft
} from '../dist-electron/main/adapters/douyin.js';
import {
  fillKuaishouDraft,
  inspectKuaishouPage,
  saveKuaishouDraft,
  verifyKuaishouReopenedDraft
} from '../dist-electron/main/adapters/kuaishou.js';
import { exportVideoPublishBundle } from '../dist-electron/main/adapters/video-export.js';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';
import { createVideoCreatorPage } from './fixtures/video/fake-webcontents-video.mjs';

const FAST_OPTS = { pollIntervalMs: 10, uploadTimeoutMs: 1500, requiredStablePolls: 2 };

function makeDraft(platform, overrides = {}) {
  return {
    platform,
    title: platform === 'douyin' ? '稿窗三平台视频实测' : '快手三平台视频同步实测',
    body: '同一段本地 MP4 在稿窗里分别生成并保存独立文案，填好后留在官方页面确认。',
    topics: ['视频创作', '效率工具'],
    imageIds: [],
    videoAssetId: 'note_vid_1',
    coverAssetId: 'img_cover_1',
    updatedAt: '2026-12-06T12:00:00.000Z',
    generatedBy: 'manual',
    modelLabel: '手工编辑',
    ...overrides
  };
}

test('decideFillOnlyClick strictly blocks every publish/submit/release variant and allows only safe fill controls', () => {
  const forbiddenLabels = [
    '发布',
    '发布作品',
    '立即发布',
    '定时发布',
    '确认发布',
    '一键发布',
    '发布视频',
    'Publish',
    'Post Now',
    'Submit Video',
    '保存草稿并发布'
  ];
  for (const label of forbiddenLabels) {
    assert.equal(decideFillOnlyClick('save_draft', label).allowed, false, `save_draft 不得点击「${label}」`);
    assert.equal(decideFillOnlyClick('confirm_cover', label).allowed, false, `confirm_cover 不得点击「${label}」`);
    assert.equal(decideFillOnlyClick('open_cover', label).allowed, false, `open_cover 不得点击「${label}」`);
  }

  assert.equal(decideFillOnlyClick('save_draft', '存草稿').allowed, true);
  assert.equal(decideFillOnlyClick('save_draft', '保存草稿').allowed, true);
  assert.equal(decideFillOnlyClick('save_draft', '立即发表').allowed, false);
  assert.equal(decideFillOnlyClick('open_cover', '选择封面').allowed, true);
  assert.equal(decideFillOnlyClick('confirm_cover', '完成').allowed, true);
});

test('Douyin, Kuaishou, and YouTube draft validators enforce platform field limits', () => {
  const dyTooLong = validateDouyinDraft(
    { title: '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一', body: '正文', topics: [] },
    { videoPath: 'C:\\a.mp4' }
  );
  assert.equal(dyTooLong.valid, false);
  assert.match(dyTooLong.errors[0], /30/);

  const ksMerged = composeKuaishouCaption('主标题', '这是简介内容');
  assert.equal(ksMerged, '主标题\n这是简介内容');
  const ksTooManyTags = validateKuaishouDraft(
    { title: '标题', body: '简介', topics: ['话题1', '话题2', '话题3', '话题4'] },
    { videoPath: 'C:\\a.mp4' }
  );
  assert.equal(ksTooManyTags.valid, false);
  assert.match(ksTooManyTags.errors[0], /3 个/);

  const ytAngleBracket = validateYouTubeDraft(
    { title: 'Demo <script> Title', body: 'desc', topics: ['tag1'] },
    { videoPath: 'C:\\a.mp4' }
  );
  assert.equal(ytAngleBracket.valid, false);
  assert.match(ytAngleBracket.errors[0], /< 或 >/);
});

test('Douyin offline fill: attaches MP4 + cover, fills title/description/tags, verifies upload readiness, NEVER clicks publish', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  // Fill-only page (NO draft button present -> draftSupported must be false)
  const page = createVideoCreatorPage('douyin', {
    uploadPollsBeforeComplete: 1,
    draftButtonLabel: null
  });
  const draft = makeDraft('douyin');
  const videoMedia = {
    videoAssetId: 'note_vid_1',
    videoPath: media.videoPath,
    videoName: 'demo-release.mp4',
    coverAssetId: 'img_cover_1',
    coverPath: media.coverPath,
    coverName: 'demo-cover.png'
  };

  const inspect = await inspectDouyinPage(page.wc);
  assert.equal(inspect.ok, true);
  assert.equal(inspect.status, 'editor_ready');
  assert.equal(inspect.details.hasDraftButton, false);

  const res = await fillDouyinDraft(page.wc, draft, videoMedia, FAST_OPTS);
  assert.equal(res.ok, true, res.message);
  assert.equal(res.status, 'filled_awaiting_confirm');
  assert.match(res.message, /已填入，待人工确认/);
  assert.equal(res.details.draftSupported, false, '页面无草稿按钮时不得宣称支持草稿');
  assert.equal(res.details.publishTriggered, false);
  assert.deepEqual(page.state.attachedVideoFiles, [media.videoPath]);
  assert.deepEqual(page.state.attachedCoverFiles, [media.coverPath]);
  assert.equal(page.state.titleValue, draft.title);
  assert.ok(page.state.descriptionValue.includes(draft.body));
  assert.ok(page.state.descriptionValue.includes('#视频创作'));
  assert.ok(page.state.descriptionValue.includes('#效率工具'));
  assert.equal(page.state.coverApplied, true);
  assert.equal(page.state.publishClickCount, 0, '全程绝对不能触发发布按钮');
});

test('Douyin optional draft save and draftbox reopen verification (match and mismatch), publishClickCount === 0', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const page = createVideoCreatorPage('douyin', {
    uploadPollsBeforeComplete: 0,
    draftButtonLabel: '存草稿'
  });
  const draft = makeDraft('douyin');
  const videoMedia = {
    videoAssetId: 'note_vid_1',
    videoPath: media.videoPath,
    videoName: 'demo-release.mp4',
    coverAssetId: null,
    coverPath: null,
    coverName: null
  };

  const fillRes = await fillDouyinDraft(page.wc, draft, videoMedia, FAST_OPTS);
  assert.equal(fillRes.ok, true);
  assert.equal(fillRes.details.draftSupported, true);

  const saveRes = await saveDouyinDraft(page.wc, draft, videoMedia);
  assert.equal(saveRes.ok, true, saveRes.message);
  assert.equal(saveRes.status, 'draft_save_requested');
  assert.match(saveRes.message, /保存结果待核实/);
  assert.equal(page.state.draftClickCount, 1);
  assert.equal(page.state.publishClickCount, 0);

  // Reopen match
  const verifyOk = await verifyDouyinReopenedDraft(page.wc, draft, videoMedia);
  assert.equal(verifyOk.ok, true, verifyOk.message);
  assert.equal(verifyOk.status, 'reopen_text_verified');
  assert.match(verifyOk.message, /人工检查视频和封面/);
  assert.equal(page.state.publishClickCount, 0);

  const originalDescription = page.state.descriptionValue;
  page.state.descriptionValue += ' 这段文案在保存后被改动';
  const modifiedDescription = await verifyDouyinReopenedDraft(page.wc, draft, videoMedia);
  assert.equal(modifiedDescription.status, 'reopen_mismatch');
  page.state.descriptionValue = originalDescription;

  // Reopen mismatch after page title drifted
  page.state.titleValue = '另一条被改掉的标题';
  const verifyMismatch = await verifyDouyinReopenedDraft(page.wc, draft, videoMedia);
  assert.equal(verifyMismatch.ok, false);
  assert.equal(verifyMismatch.status, 'reopen_mismatch');
  assert.equal(page.state.publishClickCount, 0);
});

test('Kuaishou offline fill: merges title + description into single caption box, attaches MP4 + cover, NEVER clicks publish', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const page = createVideoCreatorPage('kuaishou', {
    uploadPollsBeforeComplete: 1,
    draftButtonLabel: '保存草稿'
  });
  const draft = makeDraft('kuaishou', {
    title: '快手独立标题',
    body: '这是快手独立简介，应与标题合并填入同一描述框。',
    topics: ['快手创作', '高效工具']
  });
  const videoMedia = {
    videoAssetId: 'note_vid_1',
    videoPath: media.videoPath,
    videoName: 'demo-release.mp4',
    coverAssetId: 'img_cover_1',
    coverPath: media.coverPath,
    coverName: 'demo-cover.png'
  };

  const inspect = await inspectKuaishouPage(page.wc);
  assert.equal(inspect.ok, true);
  assert.equal(inspect.status, 'editor_ready');

  const res = await fillKuaishouDraft(page.wc, draft, videoMedia, FAST_OPTS);
  assert.equal(res.ok, true, res.message);
  assert.equal(res.status, 'filled_awaiting_confirm');
  assert.match(res.message, /已填入，待人工确认/);
  assert.equal(res.details.publishTriggered, false);
  assert.deepEqual(page.state.attachedVideoFiles, [media.videoPath]);
  assert.deepEqual(page.state.attachedCoverFiles, [media.coverPath]);
  assert.ok(page.state.descriptionValue.includes('快手独立标题'));
  assert.ok(page.state.descriptionValue.includes('这是快手独立简介'));
  assert.ok(page.state.descriptionValue.includes('#快手创作'));
  assert.ok(page.state.descriptionValue.includes('#高效工具'));
  assert.equal(page.state.coverApplied, true);
  assert.equal(page.state.publishClickCount, 0, '快手全程绝对不能触发发布按钮');

  // Optional Kuaishou draft save & reopen verification
  const saveRes = await saveKuaishouDraft(page.wc, draft, videoMedia);
  assert.equal(saveRes.ok, true, saveRes.message);
  const reopenOk = await verifyKuaishouReopenedDraft(page.wc, draft, videoMedia);
  assert.equal(reopenOk.ok, true, reopenOk.message);
  assert.equal(reopenOk.status, 'reopen_text_verified');
  assert.match(reopenOk.message, /人工检查视频和封面/);
  assert.equal(page.state.publishClickCount, 0);
});

test('Douyin & Kuaishou failure scenarios (login expired, verification, layout changed, upload failed) retain draft and export UTF-8 publish bundle', async (t) => {
  const media = createTempVideoFixtures();
  const exportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gaochuang-export-'));
  t.after(() => {
    media.cleanup();
    fs.rmSync(exportRoot, { recursive: true, force: true });
  });

  const videoMedia = {
    videoAssetId: 'note_vid_1',
    videoPath: media.videoPath,
    videoName: 'demo-release.mp4',
    coverAssetId: 'img_cover_1',
    coverPath: media.coverPath,
    coverName: 'demo-cover.png'
  };

  // 1. Douyin login required
  const dyLogin = createVideoCreatorPage('douyin', { loginRequired: true });
  const dyDraft = makeDraft('douyin');
  const dyDraftBefore = JSON.stringify(dyDraft);
  const resLogin = await fillDouyinDraft(dyLogin.wc, dyDraft, videoMedia, FAST_OPTS);
  assert.equal(resLogin.ok, false);
  assert.equal(resLogin.status, 'login_required');
  assert.ok(resLogin.manualSteps && resLogin.manualSteps.length > 0);
  assert.equal(dyLogin.state.publishClickCount, 0);
  assert.equal(JSON.stringify(dyDraft), dyDraftBefore, '失败时原稿件必须原样保留');

  // 2. Kuaishou manual verification
  const ksVerify = createVideoCreatorPage('kuaishou', { manualVerification: true });
  const ksDraft = makeDraft('kuaishou');
  const resVerify = await fillKuaishouDraft(ksVerify.wc, ksDraft, videoMedia, FAST_OPTS);
  assert.equal(resVerify.ok, false);
  assert.equal(resVerify.status, 'manual_verification_required');
  assert.equal(ksVerify.state.publishClickCount, 0);

  // 3. Layout changed / selector missing
  const dyBroken = createVideoCreatorPage('douyin', { layoutBroken: true });
  const resBroken = await fillDouyinDraft(dyBroken.wc, dyDraft, videoMedia, FAST_OPTS);
  assert.equal(resBroken.ok, false);
  assert.equal(resBroken.status, 'selector_not_found');
  assert.equal(dyBroken.state.publishClickCount, 0);

  // 4. Upload failed
  const ksFail = createVideoCreatorPage('kuaishou', { uploadWillFail: true });
  const resUploadFail = await fillKuaishouDraft(ksFail.wc, ksDraft, videoMedia, FAST_OPTS);
  assert.equal(resUploadFail.ok, false);
  assert.equal(resUploadFail.status, 'upload_failed');
  assert.equal(ksFail.state.publishClickCount, 0);

  // 5. Fallback publish bundle export (Kuaishou includes merged caption + UTF-8 + video + cover + manifest)
  const bundle = await exportVideoPublishBundle('kuaishou', ksDraft, videoMedia, exportRoot);
  assert.equal(bundle.ok, true, bundle.message);
  assert.ok(bundle.bundleDir && fs.existsSync(bundle.bundleDir));
  assert.ok(bundle.videoFilePath && fs.existsSync(bundle.videoFilePath));
  assert.ok(bundle.coverFilePath && fs.existsSync(bundle.coverFilePath));
  assert.ok(bundle.captionFilePath && fs.existsSync(bundle.captionFilePath));
  assert.ok(bundle.manifestFilePath && fs.existsSync(bundle.manifestFilePath));

  const captionText = fs.readFileSync(bundle.captionFilePath, 'utf8');
  assert.ok(captionText.includes('快手合并文案'));
  assert.ok(captionText.includes(ksDraft.title));
  assert.ok(captionText.includes(ksDraft.body));
  assert.ok(captionText.includes('#视频创作'));

  const manifest = JSON.parse(fs.readFileSync(bundle.manifestFilePath, 'utf8'));
  assert.equal(manifest.platform, 'kuaishou');
  assert.equal(manifest.title, ksDraft.title);
  assert.equal(manifest.mergedCaption, composeKuaishouCaption(ksDraft.title, ksDraft.body));
});


test('Kuaishou uses the current video from an existing preview and never overwrites another caption', async () => {
  const draft = makeDraft('kuaishou');
  const page = createVideoCreatorPage('kuaishou', { initialUploadState:'completed' });
  const media = { videoPath:null, coverPath:null };
  const result = await fillKuaishouDraft(page.wc,draft,media,FAST_OPTS);
  assert.ok(result.ok,result.message);
  assert.match(result.message,/沿用已上传/);
  assert.equal(page.state.descriptionValue, composeKuaishouCaption(draft.title,draft.body)+' #视频创作 #效率工具');
  assert.equal(page.state.attachedVideoFiles.length,0);
  assert.equal(page.state.publishClickCount,0);
  const other = createVideoCreatorPage('kuaishou', { initialUploadState:'completed',initialDescription:'作者自己的描述' });
  const refused = await fillKuaishouDraft(other.wc,draft,media,FAST_OPTS);
  assert.equal(refused.status,'existing_content');
  assert.equal(other.state.descriptionValue,'作者自己的描述');
  assert.equal(other.state.attachedVideoFiles.length,0);
});
