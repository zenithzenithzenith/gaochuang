import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createVideoCreatorPage } from './fixtures/video/fake-webcontents-video.mjs';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';

const { fillDouyinDraft } = await import(pathToFileURL(path.join(
  process.env.GAO_TEST_DIST || path.resolve('dist-electron'), 'main/adapters/douyin.js'
)));

const draft = { platform: 'douyin', title: '上传后核对示例', body: '待人工确认的测试视频。', topics: [], imageIds: [] };
function fixture(t, progress) {
  const files = createTempVideoFixtures();
  t.after(() => files.cleanup());
  const page = createVideoCreatorPage('douyin', { uploadPollsBeforeComplete: 1000 });
  const original = page.wc.executeJavaScript.bind(page.wc);
  let attached = 0;
  let pollsAfterAttach = 0;
  let mutations = 0;
  page.wc.executeJavaScript = async (script, ...args) => {
    const snapshot = script.includes('documentEpochMs:');
    if (snapshot) {
      const value = await original(script, ...args);
      assert.notEqual(value, undefined);
      return { ...value, documentEpochMs: 1, ...(attached && progress ? progress(++pollsAfterAttach) : {}) };
    }
    mutations++;
    return original(script, ...args);
  };
  return { page, media: { videoPath: files.videoPath, videoAssetId: 'fixture' },
    options: { pollIntervalMs: 1, uploadTimeoutMs: 45, requiredStablePolls: 1,
      attachFiles: async () => { attached++; return { ok: true }; }
    },
    counts: () => ({ attached, pollsAfterAttach, mutations }) };
}

test('Douyin in-flight upload without editor fields reports pending and retry never uploads again', async t => {
  const f = fixture(t, () => ({
    uploadState: 'uploading', hasMediaPreview: true, hasVideoInput: true,
    hasTitleInput: false, hasDescriptionEditor: false
  }));
  for (let i = 0; i < 2; i++) {
    const result = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(result.status, 'upload_pending', result.message);
    assert.equal(result.ok, false);
    assert.equal(result.details.publishTriggered, false);
    assert.equal(result.details.filledFields, undefined, 'pending may not acknowledge text writes');
  }
  assert.equal(f.counts().attached, 1);
  assert.equal(f.counts().mutations, 0);
});

test('Douyin waits for both editable fields and only returns success after upload is verified', async t => {
  const f = fixture(t, poll => ({
    uploadState: poll >= 6 ? 'completed' : 'uploading',
    hasMediaPreview: true,
    publishButtonEnabled: poll >= 6,
    hasTitleInput: poll >= 2,
    hasDescriptionEditor: poll >= 6
  }));
  const result = await fillDouyinDraft(f.page.wc, draft, f.media, { ...f.options, uploadTimeoutMs: 500 });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.status, 'filled_awaiting_confirm');
  assert.ok(f.counts().pollsAfterAttach >= 6);
  assert.equal(f.page.state.titleValue, draft.title);
  assert.equal(f.page.state.descriptionValue, draft.body);
  assert.equal(f.page.state.publishClickCount, 0);
  assert.equal(f.counts().attached, 1);
});

test('Douyin blocks old completed preview with retained file input and preserves the manual draft', async t => {
  const f = fixture(t);
  f.page.state.uploadState = 'completed';
  f.page.state.titleValue = '已有旧稿';
  const result = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
  assert.equal(result.status, 'existing_page_draft', result.message);
  assert.equal(f.page.state.titleValue, '已有旧稿');
  assert.equal(f.counts().attached, 0);
  assert.equal(f.counts().mutations, 0);
});

test('Douyin terminal upload failure is not misreported as processing or missing fields', async t => {
  const f = fixture(t, () => ({ uploadState: 'failed', hasTitleInput: false, hasDescriptionEditor: false }));
  const result = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
  assert.equal(result.status, 'upload_failed', result.message);
  assert.equal(f.counts().attached, 1);
  assert.equal(f.counts().mutations, 0);
});

test('Douyin refuses late writes after a reload of exactly the same URL', async t => {
  const f = fixture(t, () => ({ documentEpochMs: 2, uploadState: 'completed', hasMediaPreview: true }));
  const result = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
  assert.equal(result.status, 'existing_page_draft', result.message);
  assert.equal(f.counts().mutations, 0);
});



const uploadUrl = 'https://creator.douyin.com/creator-micro/content/upload';
const publishUrl = 'https://creator.douyin.com/creator-micro/content/publish?from=upload';

test('Douyin accepts a same-document trusted SPA stage/query transition with observed upload activity', async t => {
  const f = fixture(t, poll => ({
    url: poll === 1 ? uploadUrl + '?tab=video' : publishUrl,
    uploadState: poll >= 6 ? 'completed' : 'uploading',
    hasMediaPreview: true, publishButtonEnabled: poll >= 6,
    hasTitleInput: poll >= 4, hasDescriptionEditor: poll >= 6
  }));
  const res = await fillDouyinDraft(f.page.wc, draft, f.media, { ...f.options, uploadTimeoutMs: 500 });
  assert.equal(res.status, 'filled_awaiting_confirm', res.message);
  assert.equal(f.counts().attached, 1);
  assert.equal(f.page.state.titleValue, draft.title);
  assert.equal(f.page.state.publishClickCount, 0);
});

test('Douyin new document with real progress is pending, never silently treated as current attempt or reattached', async t => {
  const f = fixture(t, () => ({
    documentEpochMs: 2, url: publishUrl, uploadState: 'uploading',
    hasMediaPreview: true, hasTitleInput: true, hasDescriptionEditor: true
  }));
  for (let i=0; i<2; i++) {
    const res = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(res.status, 'upload_pending', res.message);
    assert.equal(res.ok, false);
  }
  assert.equal(f.counts().attached, 1);
  assert.equal(f.counts().mutations, 0);
});

test('Douyin does not confuse an existing draft-ID route or foreign origin with an upload stage', async t => {
  for (const target of [
    'https://creator.douyin.com/creator-micro/content/edit',
    'https://creator.douyin.com/creator-micro/content/upload?draft_id=existing',
    'https://creator.douyin.com/creator-micro/content/publish?itemId=existing',
    'https://example.test/creator-micro/content/publish'
  ]) {
    const f = fixture(t, () => ({ url: target, hasMediaPreview: true, uploadState: 'uploading' }));
    const res = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(res.status, 'editor_changed', res.message);
    assert.equal(f.counts().mutations, 0);
  }
});

test('Douyin always stops for auth/identity/frequency gates on a transitioning stage', async t => {
  for (const [gate, expected] of [
    [{ state: 'login_required' }, 'login_required'],
    [{ manualVerificationRequired: true }, 'manual_verification_required'],
    [{ accessLimited: true }, 'access_limited']
  ]) {
    const f = fixture(t, () => ({ url: publishUrl, ...gate, uploadState: 'uploading', hasMediaPreview: true }));
    const result = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(result.status, expected, result.message);
    assert.equal(f.counts().mutations, 0);
  }
});


test('Douyin retries read-only after a trusted WebView2 transient snapshot lacks a document epoch', async t => {
  const f = fixture(t, poll => poll === 1 ? ({
    state: 'unknown', url: publishUrl, documentEpochMs: undefined,
    uploadState: 'idle', hasMediaPreview: false, hasTitleInput: false, hasDescriptionEditor: false
  }) : ({
    state: 'editor_ready', url: publishUrl, documentEpochMs: 1,
    uploadState: 'completed', hasMediaPreview: true, publishButtonEnabled: true
  }));
  const result = await fillDouyinDraft(f.page.wc, draft, f.media, { ...f.options, uploadTimeoutMs: 500 });
  assert.equal(result.status, 'filled_awaiting_confirm', result.message);
  assert.equal(f.counts().attached, 1);
  assert.equal(f.page.state.publishClickCount, 0);
});
