import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createVideoCreatorPage } from './fixtures/video/fake-webcontents-video.mjs';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';

const { checkDouyinVideoUpload, createDouyinAttemptUploadEvidence, fillDouyinDraft, snapshotDouyinDom } = await import(pathToFileURL(path.join(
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
      const supplied = attached && progress ? progress(++pollsAfterAttach) : {};
      const explicitFixture = supplied.uploadState === 'completed' && !Object.hasOwn(supplied,'hasVideoScopedUploadCompletion')
        ? {hasVideoSource:true, hasVideoScopedUploadCompletion:true, mediaSourceIdentity:'fake-video'} : {};
      return { ...value, documentEpochMs: 1, ...explicitFixture, ...supplied };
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

const postVideoUrl = 'https://creator.douyin.com/creator-micro/content/post/video?enter_from=publish_page';

test('Douyin accepts same-document upload -> post/video SPA transition with readback and no publish', async t => {
  const f = fixture(t, poll => {
    f.page.state.url = postVideoUrl;
    f.page.state.uploadState = poll >= 6 ? 'completed' : 'uploading';
    return {
      url: postVideoUrl,
      hasVideoInput: false,
      uploadState: f.page.state.uploadState,
      hasMediaPreview: poll >= 6,
      publishButtonEnabled: poll >= 6,
      hasTitleInput: poll >= 2,
      hasDescriptionEditor: poll >= 2
    };
  });
  const res = await fillDouyinDraft(f.page.wc, draft, f.media, { ...f.options, uploadTimeoutMs: 500 });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.status, 'filled_awaiting_confirm');
  assert.equal(res.details.publishTriggered, false);
  assert.deepEqual(res.details.filledFields, ['video', 'title', 'description']);
  assert.equal(res.details.uploadState, 'completed');
  assert.equal(f.counts().attached, 1);
  assert.equal(f.page.state.url, postVideoUrl);
  assert.equal(f.page.state.titleValue, draft.title);
  assert.equal(f.page.state.descriptionValue, draft.body);
  assert.equal(f.page.state.publishClickCount, 0);

  const readback = await snapshotDouyinDom(f.page.wc);
  assert.equal(readback.url, postVideoUrl);
  assert.equal(readback.state, 'editor_ready');
  assert.equal(readback.uploadState, 'completed');
  assert.equal(readback.hasMediaPreview, true);
  assert.equal(readback.titleValue, draft.title);
  assert.equal(readback.descriptionText, draft.body);
});

test('Douyin rejects non-video post routes, draft IDs, hash routes, and foreign origins on post/video', async t => {
  for (const target of [
    'https://creator.douyin.com/creator-micro/content/post',
    'https://creator.douyin.com/creator-micro/content/post/image',
    'https://creator.douyin.com/creator-micro/content/post/12345',
    'https://creator.douyin.com/creator-micro/content/post/video/12345',
    'https://creator.douyin.com/creator-micro/content/post/video?draft_id=existing',
    'https://creator.douyin.com/creator-micro/content/post/video?itemId=existing',
    'https://creator.douyin.com/creator-micro/content/post/video#/edit',
    'https://example.test/creator-micro/content/post/video?enter_from=publish_page'
  ]) {
    const f = fixture(t, () => {
      f.page.state.url = target;
      f.page.state.uploadState = 'uploading';
      return { url: target, hasMediaPreview: true, uploadState: 'uploading' };
    });
    const res = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(res.ok, false);
    assert.equal(res.status, 'editor_changed', `${target}: ${res.message}`);
    assert.equal(f.counts().attached, 1);
    assert.equal(f.counts().mutations, 0);
    assert.equal(f.page.state.titleValue, '');
    assert.equal(f.page.state.descriptionValue, '');
    assert.equal(f.page.state.publishClickCount, 0);
  }
});

test('Douyin rejects different or missing documentEpochMs on post/video and blocks existing draft on post/video', async t => {
  {
    const f = fixture(t, () => {
      f.page.state.url = postVideoUrl;
      f.page.state.uploadState = 'uploading';
      return {
        documentEpochMs: 2, url: postVideoUrl, uploadState: 'uploading',
        hasMediaPreview: true, hasTitleInput: true, hasDescriptionEditor: true
      };
    });
    for (let i = 0; i < 2; i++) {
      const res = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
      assert.equal(res.ok, false);
      assert.equal(res.status, 'upload_pending', res.message);
    }
    assert.equal(f.counts().attached, 1);
    assert.equal(f.counts().mutations, 0);
  }

  {
    const f = fixture(t, () => {
      f.page.state.url = postVideoUrl;
      f.page.state.uploadState = 'completed';
      return { documentEpochMs: 2, url: postVideoUrl, uploadState: 'completed', hasMediaPreview: true };
    });
    const res = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(res.ok, false);
    assert.equal(res.status, 'existing_page_draft', res.message);
    assert.equal(f.counts().attached, 1);
    assert.equal(f.counts().mutations, 0);
  }

  {
    const f = fixture(t, () => {
      f.page.state.url = postVideoUrl;
      return { url: postVideoUrl, documentEpochMs: undefined, uploadState: 'idle', hasMediaPreview: false };
    });
    const prevExec = f.page.wc.executeJavaScript;
    f.page.wc.executeJavaScript = async (script, ...args) => {
      const value = await prevExec(script, ...args);
      return script.includes('documentEpochMs:') ? { ...value, documentEpochMs: undefined } : value;
    };
    const res = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(res.ok, false);
    assert.equal(res.status, 'editor_changed', res.message);
    assert.equal(f.counts().attached, 1);
    assert.equal(f.counts().mutations, 0);
  }

  {
    const f = fixture(t);
    f.page.state.url = postVideoUrl;
    f.page.state.uploadState = 'completed';
    f.page.state.titleValue = '已有旧稿';
    const res = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(res.ok, false);
    assert.equal(res.status, 'existing_page_draft', res.message);
    assert.equal(f.page.state.titleValue, '已有旧稿');
    assert.equal(f.counts().attached, 0);
    assert.equal(f.counts().mutations, 0);
  }
});

test('Douyin stops for auth/verification/rate-limit gates on post/video', async t => {
  for (const [gate, expected] of [
    [{ state: 'login_required' }, 'login_required'],
    [{ manualVerificationRequired: true }, 'manual_verification_required'],
    [{ accessLimited: true }, 'access_limited']
  ]) {
    const f = fixture(t, () => {
      f.page.state.url = postVideoUrl;
      return { url: postVideoUrl, ...gate, uploadState: 'uploading', hasMediaPreview: true };
    });
    const result = await fillDouyinDraft(f.page.wc, draft, f.media, f.options);
    assert.equal(result.ok, false);
    assert.equal(result.status, expected, result.message);
    assert.equal(f.counts().attached, 1);
    assert.equal(f.counts().mutations, 0);
    assert.equal(f.page.state.publishClickCount, 0);
  }
});
test('Douyin retry and replace controls alone never claim an upload is complete', async () => {
  for (const message of ['重新上传', '更换视频', '重新上传 更换视频']) {
    const page = createVideoCreatorPage('douyin', { extraBodyText: message });
    assert.equal((await snapshotDouyinDom(page.wc)).uploadState, 'idle', message);
  }
  const page = createVideoCreatorPage('douyin', { initialUploadState: 'completed' });
  assert.equal((await snapshotDouyinDom(page.wc)).uploadState, 'completed');
});

test('Douyin reconciles scoped active/complete/failed states without reading incidental text', async () => {
  const url = 'https://creator.douyin.com/creator-micro/content/post/video';
  const node = (label, extra={}) => ({
    tagName: 'DIV', innerText: label, textContent: label, isConnected:true,
    getBoundingClientRect: () => ({ width: extra.hidden ? 0 : 100, height:30 }),
    getAttribute: () => null, closest: () => extra.caption ? {} : null,
    hasAttribute: attr => attr === 'aria-valuenow' && extra.progress === true, ...extra
  });
  const remote = node('', { tagName:'VIDEO', currentSrc:'https://preview.example.test/object', duration:12, readyState:4 });
  const local = node('', { tagName:'VIDEO', currentSrc:'blob:https://creator.douyin.com/demo', duration:12, readyState:4 });
  let preview = remote, labels = [], progress = [];
  const document = {
    body:{ innerText:'上传中后耐心等待。上传完成后支持更换视频。' },
    querySelector: () => null,
    querySelectorAll: selector => selector === 'video' ? [preview] :
      selector.includes('progressbar') ? progress : selector.includes('role="status"') ? labels : []
  };
  const wc = {
    getURL:()=>url,isDestroyed:()=>false,executeJavaScript:code=>vm.runInNewContext(code,{
      document, location:{href:url}, getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'}),
      performance:{timeOrigin:42}, URL
    })
  };
  let snap = await snapshotDouyinDom(wc);
  assert.equal(snap.uploadState,'idle');
  assert.equal(snap.hasRemotelyPlayablePreview,true);
  labels = [node('上传成功',{hidden:true}),node('上传完成',{caption:true}),node('上传完成后可发表')];
  assert.equal((await snapshotDouyinDom(wc)).uploadState,'idle');
  labels = [node('上传完成')];progress = [node('74%',{progress:true})];
  snap = await snapshotDouyinDom(wc);
  assert.equal(snap.uploadState,'uploading');
  assert.equal(snap.hasScopedUploadProgress,true);
  progress = [];
  assert.equal((await snapshotDouyinDom(wc)).uploadState,'completed');
  document.visibilityState='hidden';
  const hidden = await snapshotDouyinDom(wc);
  assert.equal(hidden.uploadState,'idle');
  assert.equal(hidden.hasRemotelyPlayablePreview,false);
  document.visibilityState='visible';
  labels=[node('上传成功')];
  let generic=await snapshotDouyinDom(wc);
  assert.equal(generic.hasVideoSource,true);
  assert.equal(generic.hasVideoScopedUploadCompletion,false);
  labels=[node('视频上传成功')];
  let specific=await snapshotDouyinDom(wc);
  assert.equal(specific.hasVideoScopedUploadCompletion,true);
  preview=node('',{tagName:'VIDEO',currentSrc:''});
  assert.equal((await snapshotDouyinDom(wc)).hasVideoSource,false);
  preview=remote;
  labels.push(node('视频上传失败'));
  assert.equal((await snapshotDouyinDom(wc)).uploadState,'failed');
  labels = [];preview = local;
  assert.equal((await snapshotDouyinDom(wc)).hasRemotelyPlayablePreview,false);
  preview = {...remote, readyState:1};
  assert.equal((await snapshotDouyinDom(wc)).hasRemotelyPlayablePreview,false);
});

test('Douyin remotely playable preview with no completion returns an unverified result, never full receipt', async t => {
  const f = fixture(t, poll => ({
    uploadState:'idle', hasMediaPreview:true, hasRemotelyPlayablePreview:poll<5, pageVisible:poll<5,
    hasTitleInput:true, hasDescriptionEditor:true, publishButtonEnabled:true
  }));
  const result = await fillDouyinDraft(f.page.wc,draft,f.media,{...f.options,uploadTimeoutMs:55});
  assert.equal(result.status,'upload_remote_preview_unverified',result.message);
  assert.equal(result.ok,false);
  assert.equal(result.details.videoUploadVerified,false);
  assert.match(result.message,/此前显示|已有可播放/);
  assert.ok(!result.details.filledFields.includes('video'));
  assert.equal(f.counts().attached,1);
  assert.equal(f.page.state.publishClickCount,0);
});

test('read-only Douyin upload check distinguishes verified completion, remote preview, and unsafe states', async () => {
  const url='https://creator.douyin.com/creator-micro/content/post/video?enter_from=upload';
  let snap, reads=0;
  const wc={
    getURL:()=>url, isDestroyed:()=>false,
    loadURL:()=>assert.fail('read-only check navigated'),
    debugger:{ sendCommand:()=>assert.fail('read-only check touched file or controls') },
    async executeJavaScript(code) { assert.ok(code.includes('hasRemotelyPlayablePreview'));reads++;return {...snap}; }
  };
  const cases = [
    [{uploadState:'completed',hasMediaPreview:true,hasVideoSource:true,hasVideoScopedUploadCompletion:true},'upload_complete'],
    [{uploadState:'completed',hasMediaPreview:true,hasVideoSource:false,hasVideoScopedUploadCompletion:true},'upload_preview_only'],
    [{uploadState:'completed',hasMediaPreview:true,hasVideoSource:true,hasVideoScopedUploadCompletion:false},'upload_preview_only'],
    [{uploadState:'completed',hasMediaPreview:false},'upload_unverified'],
    [{hasMediaPreview:true,hasRemotelyPlayablePreview:true},'upload_remote_preview_unverified'],
    [{hasMediaPreview:true},'upload_preview_only'],
    [{uploadState:'uploading',hasRemotelyPlayablePreview:true},'upload_in_progress'],
    [{uploadState:'failed'},'upload_failed'],
    [{uploadState:'completed',hasMediaPreview:true,pageVisible:false},'editor_not_ready'],
    [{uploadState:'completed',hasMediaPreview:true,url:url+'&draft_id=old'},'editor_not_ready'],
    [{state:'login_required'},'login_required'],
    [{manualVerificationRequired:true},'manual_verification_required'],
    [{accessLimited:true},'access_limited']
  ];
  for(const [extra,status] of cases){
    snap={url,state:'editor_ready',uploadState:'idle',pageVisible:true,...extra};
    const result=await checkDouyinVideoUpload(wc);
    assert.equal(result.status,status,result.message);
    assert.equal(result.ok,status==='upload_complete');
    assert.equal(result.details,undefined);
  }
  assert.equal(reads,cases.length);
});

test('Douyin accepts a transient visible terminal even before remote media initializes only after own scoped progress', async t => {
  const f = fixture(t, poll => ({
    url: postVideoUrl, uploadState: poll < 5 ? 'uploading' : poll === 5 ? 'completed' : 'idle',
    hasScopedUploadProgress: poll < 5, hasVideoScopedUploadCompletion: false,
    hasMediaPreview: poll >= 7, hasVideoSource: poll >= 7, hasRemotelyPlayablePreview: poll >= 7,
    mediaSourceIdentity: poll >= 7 ? 'owned-video-a' : null,
    hasTitleInput:true, hasDescriptionEditor:true, publishButtonEnabled:true, pageVisible:true
  }));
  const result=await fillDouyinDraft(f.page.wc,draft,f.media,{...f.options,uploadTimeoutMs:250,requiredStablePolls:2});
  assert.equal(result.ok,true,result.message);
  assert.equal(result.status,'filled_awaiting_confirm');
  assert.equal(result.details.uploadState,'completed');
  assert.equal(f.counts().attached,1);
  assert.equal(f.page.state.publishClickCount,0);
  const checked = await checkDouyinVideoUpload(f.page.wc);
  assert.equal(checked.status,'upload_complete',checked.message);
  const current = await snapshotDouyinDom(f.page.wc);
  const checkWith = extra => checkDouyinVideoUpload({ ...f.page.wc, executeJavaScript: async () => ({ ...current, ...extra }) });
  assert.equal((await checkWith({mediaSourceIdentity:'different-video'})).status,'upload_remote_preview_unverified');
  assert.equal((await checkWith({pageVisible:false})).status,'editor_not_ready');
  assert.equal((await checkWith({})).status,'upload_remote_preview_unverified','hidden sample retired proof');
});

test('Douyin attempt terminal cannot survive a new file, source, route, hidden page, failure or expiry', () => {
  const fixed={url:postVideoUrl,documentEpochMs:9,state:'editor_ready',pageVisible:true};
  const active={...fixed,uploadState:'uploading',hasScopedUploadProgress:true};
  const terminal={...fixed,uploadState:'completed',hasVideoScopedUploadCompletion:false};
  const ready={...fixed,uploadState:'idle',hasRemotelyPlayablePreview:true,hasVideoSource:true,
    hasMediaPreview:true,mediaSourceIdentity:'video-a'};
  for(const invalid of [
    {...ready,mediaSourceIdentity:'other'}, {...ready,pageVisible:false}, {...ready,hasSelectedVideo:true},
    {...ready,uploadState:'uploading'}, {...ready,uploadState:'failed'}, {...ready,url:postVideoUrl+'&from=other'}
  ]){
    const check=createDouyinAttemptUploadEvidence(()=>1);
    assert.equal(check.observe(active,true),false);
    assert.equal(check.observe(terminal,true),false);
    assert.equal(check.observe(ready,true),true);
    assert.equal(check.observe(invalid,true),false);
    assert.equal(check.observe(ready,true),false);
  }
  {
    let now=1;
    const check=createDouyinAttemptUploadEvidence(()=>now);
    assert.equal(check.observe(active,true),false);
    assert.equal(check.observe(terminal,true),false);
    now+=10_001;
    assert.equal(check.observe(ready,true),false);
  }
  {
    const check=createDouyinAttemptUploadEvidence(()=>1);
    assert.equal(check.observe(terminal,true),false,'generic terminal alone');
    assert.equal(check.observe(ready,true),false,'HTTPS remote preview alone');
    assert.equal(check.observe(active,true),false);
    assert.equal(check.observe(terminal,true),false);
    assert.equal(check.observe(ready,false),false,'new document');
    assert.equal(check.observe(ready,true),false);
  }
});
