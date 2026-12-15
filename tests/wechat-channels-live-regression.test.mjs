import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { checkWechatChannelsUpload, fillWechatChannelsDraft, snapshotWechatChannelsDom, WECHAT_CHANNELS_UPLOAD_URL } from '../dist-electron/main/adapters/wechat-channels.js';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';

test('ready caption with no upload proof preserves text and never repeats an ambiguous selection', async (t) => {
  const fixture = createTempVideoFixtures();
  t.after(fixture.cleanup);
  const { videoPath } = fixture;
  let attachCount = 0, syntheticChanges = 0, descWrites = 0;
  let tried = false, caption = '', dbgAttached = false;
  const url = WECHAT_CHANNELS_UPLOAD_URL;
  const wc = {
    getURL: () => url, isDestroyed: () => false,
    loadURL: () => { throw new Error('A populated editor must not reload'); },
    debugger: {
      isAttached: () => dbgAttached,
      attach: () => { dbgAttached = true; }, detach: () => { dbgAttached = false; },
      async sendCommand(method, params) {
        if (method === 'Runtime.callFunctionOn') {
          assert.equal(params.objectId, 'video-node');
          if (params.arguments) {
            assert.equal(params.arguments[0].value, 'demo-release.mp4');
            assert.equal(params.arguments[1].value, fixture.videoSizeBytes);
            return { result: { value: { armed: true } } };
          }
          return { result: { value: { trustedChange: false, fileMatches: false } } };
        }
        if (method === 'Runtime.evaluate') return { result: { objectId: 'video-node' } };
        if (method === 'DOM.setFileInputFiles') {
          attachCount++;
          throw new Error('transport ended after request');
        }
        return {};
      }
    },
    async executeJavaScript(script) {
      if (script === 'window.__gcWechatChannelsVideoSelectionAttempted = true; true') { tried = true; return true; }
      if (script.includes('const uploadSurfaceText')) return {
        url, state: 'editor_ready', hasVideoInput: true, hasDescriptionEditor: true,
        uploadState: 'idle', hasMediaPreview: false, publishButtonEnabled: true,
        hasShortTitleInput: false, hasCoverCards: false, videoSelectionAttempted: tried,
        hasSelectedVideoFile: false, warnings: [], tags: [], descriptionText: caption
      };
      if (script.includes('const textToWrite =')) {
        const line = script.split('\n').find(line => line.includes('const textToWrite = ')).trim();
        caption = JSON.parse(line.slice('const textToWrite = '.length, -1)); descWrites++;
        return { ok: true, readback: caption };
      }
      if (script.includes("dispatchEvent(new Event('change'")) syntheticChanges++;
      if (script.includes('return { found: false')) return { found: false };
      return false;
    }
  };
  const media = { videoPath, coverPath: null };
  const draft = { title: '离线视频号验证', body: '正文第一段。\n末段保持完整。', topics: [] };
  const options = { pollIntervalMs: 2, uploadTimeoutMs: 20 };
  for (let run = 0; run < 2; run++) {
    const result = await fillWechatChannelsDraft(wc, draft, media, options);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'upload_not_started');
    assert.equal(result.details.descriptionVerified, true);
    assert.equal(result.details.videoUploadVerified, false);
    assert.deepEqual(result.details.filledFields, ['description']);
    assert.match(caption, /末段保持完整/);
    assert.match(result.message, /已填入并读回/);
  }
  assert.equal(descWrites, 2);
  assert.equal(attachCount, 1);
  assert.equal(syntheticChanges, 0);
});

test('two indistinguishable upload inputs are not guessed; an image and blank preview are not upload proof', async () => {
  const makeNode = (tagName, attrs = {}) => ({
    tagName, isConnected: true,
    getAttribute: key => attrs[key] ?? null,
    getBoundingClientRect: () => ({ width: 20, height: 20 }),
    querySelector: () => null, closest: () => null
  });
  const videoInput = makeNode('INPUT', { accept: '.MP4' });
  const decoy = makeNode('INPUT', { accept: 'video/*' });
  const blankVideo = makeNode('VIDEO');
  const coverImage = makeNode('IMG');
  let selected = [videoInput, decoy];
  const url = WECHAT_CHANNELS_UPLOAD_URL;
  const doc = {
    body: { innerText: '视频描述 封面预览 个人主页卡片' },
    querySelectorAll(selector) {
      if (selector === 'input[type="file"]') return selected;
      if (selector === 'video') return [blankVideo];
      if (selector.includes('vertical-img-size')) return [coverImage];
      return [];
    },
    querySelector: () => null
  };
  const wc = {
    getURL: () => url, isDestroyed: () => false,
    executeJavaScript: script => vm.runInNewContext(script, {
      document: doc, location: { href: url }, window: {},
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: 1 })
    })
  };
  const snap = await snapshotWechatChannelsDom(wc);
  assert.equal(snap.hasVideoInput, false);
  assert.equal(snap.hasCoverCards, true);
  assert.equal(snap.hasMediaPreview, false);
  assert.equal(snap.uploadState, 'idle');
  selected = [videoInput];
  assert.equal((await snapshotWechatChannelsDom(wc)).hasVideoInput, true);
});

test('hidden Ant input in open Wujie shadow is found by simple query, but two Ant uploaders are blocked', async () => {
  const makeNode = (tagName, attrs = {}) => ({
    tagName, isConnected: true,
    getAttribute: key => attrs[key] ?? null,
    getBoundingClientRect: () => ({ width: 120, height: 60 }),
    querySelector: () => null, closest: () => null
  });
  const holder = makeNode('DIV', { class: 'post-upload-wrap' });
  const drag = { ...makeNode('DIV', { class: 'ant-upload ant-upload-drag' }),
    closest: selector => selector === '.post-upload-wrap' ? holder : null };
  const makeInput = () => ({
    ...makeNode('INPUT', { type: 'file', accept: 'video/mp4,video/x-m4v,video/*' }),
    hiddenPicker: true,
    closest: selector => selector.includes('.ant-upload-drag') ? drag : null,
    matches: () => false
  });
  const firstInput = makeInput(), secondInput = makeInput();
  let inputs = [firstInput];
  const shadow = {
    querySelectorAll(selector) {
      if (selector === '*' || selector === 'input') return inputs;
      return [];
    },
    querySelector: () => null
  };
  const host = { ...makeNode('WUJIE-APP'), shadowRoot: shadow };
  const document = {
    visibilityState: 'hidden', hidden: true, body: { innerText: '视频描述' },
    querySelectorAll: selector => selector === '*' ? [host] : [], querySelector: () => null
  };
  const url = WECHAT_CHANNELS_UPLOAD_URL;
  const wc = {
    getURL: () => url, isDestroyed: () => false,
    executeJavaScript: script => vm.runInNewContext(script, {
      document, location: { href: url }, window: {},
      getComputedStyle: el => ({ display: el.hiddenPicker ? 'none' : 'block', visibility: 'visible', opacity: 1 })
    })
  };
  const one = await snapshotWechatChannelsDom(wc);
  assert.equal(one.state, 'editor_ready');
  assert.equal(one.hasVideoInput, true);
  inputs = [firstInput, secondInput];
  assert.equal((await snapshotWechatChannelsDom(wc)).hasVideoInput, false);
});

test('native change proof distinguishes browser handoff from platform upload', async t => {
  const fixture = createTempVideoFixtures();
  t.after(fixture.cleanup);
  const url = WECHAT_CHANNELS_UPLOAD_URL;
  const cases = ['native_change_confirmed', 'file_list_only', 'no_file_evidence', 'already_selected', 'verified_storage', 'untrusted_storage'];
  for (const expected of cases) {
    let caption = '', selects = 0, mark = false, token, receiptReads = 0;
    let mediaIdentity = 'same-media', videoProcessingState = 'unknown';
    const storage = expected.endsWith('_storage');
    const trusted = expected === 'native_change_confirmed' || expected === 'verified_storage';
    const input = {
      isConnected: true, type: 'file', disabled: false, getAttribute: () => null, matches: () => false,
      files: expected === 'already_selected' ? [{name:'other.mp4',size:1}] : [],
      addEventListener(_type, fn) { this.listener = fn; },
      removeEventListener() { this.listener = null; }
    };
    const wc = {
      getURL: () => url, isDestroyed: () => false, loadURL: () => { throw new Error('must not reload'); },
      channelsVideoTransport: storage ? {
        async arm(bytes, md5, value){assert.equal(bytes,fixture.videoSizeBytes);assert.match(md5,/^[a-f0-9]{32}$/);token=value;return true;},
        async verified(value){receiptReads++;assert.equal(value,token);return true;}
      } : undefined,
      debugger: {
        isAttached: () => true, attach: () => {}, detach: () => {},
        async sendCommand(method, params) {
          if (method === 'Runtime.evaluate') return { result: { objectId: 'exact-input' } };
          if (method === 'Runtime.callFunctionOn') {
            assert.equal(params.objectId, 'exact-input');
            const fn = vm.runInNewContext('(' + params.functionDeclaration + ')');
            return { result: { value: fn.apply(input, params.arguments?.map(arg => arg.value)) } };
          }
          if (method === 'DOM.setFileInputFiles') {
            selects++;
            assert.equal(params.objectId, 'exact-input');
            if (expected === 'file_list_only' || trusted || storage) {
              input.files = [{ name: 'demo-release.mp4', size: fixture.videoSizeBytes }];
              input.listener({ isTrusted: trusted, target: input });
              if (trusted) input.files = [];
            }
          }
          return {};
        }
      },
      async executeJavaScript(script) {
        if (script === 'window.__gcWechatChannelsVideoSelectionAttempted = true; true') { mark = true; return true; }
        if (script.includes('const uploadSurfaceText')) return {
          url, state: 'editor_ready', hasVideoInput: true, hasDescriptionEditor: true,
          hasShortTitleInput: false, uploadState: 'idle', hasMediaPreview: storage && selects === 1,
          documentEpochMs:42, draftId:null, previewUsesLocalUrl:true, mediaSourceIdentity: mediaIdentity, videoProcessingState,
          videoSelectionAttempted: mark, hasSelectedVideoFile: false, descriptionText: caption, tags: []
        };
        if (script.includes('const textToWrite =')) {
          const line = script.split('\n').find(line => line.includes('const textToWrite = ')).trim();
          caption = JSON.parse(line.slice('const textToWrite = '.length, -1));
          return { ok: true, readback: caption };
        }
        return { found: false };
      }
    };
    const result = await fillWechatChannelsDraft(wc, { title: '反复试测', body: '完整正文' },
      { videoPath: fixture.videoPath }, { pollIntervalMs: 2, uploadTimeoutMs: 17 });
    assert.equal(result.ok, false);
    assert.equal(result.details.descriptionVerified, true);
    assert.equal(result.details.videoUploadVerified, false);
    if (storage) {
      assert.equal(selects,1);
      assert.equal(result.status,'upload_preview_only');
      assert.equal(result.details.videoTransferVerified,trusted);
      assert.equal(receiptReads,trusted?1:0);
      if(trusted) {
        assert.match(result.message,/文件校验值一致/);
        const transferOnly = await checkWechatChannelsUpload(wc);
        assert.equal(transferOnly.status,'upload_transfer_verified');
        assert.equal(transferOnly.details.videoTransferVerified,true);
        assert.equal(transferOnly.details.videoProcessingVerified,false);
        videoProcessingState='processing';
        assert.equal((await checkWechatChannelsUpload(wc)).status,'video_processing_in_progress');
        videoProcessingState='failed';
        assert.equal((await checkWechatChannelsUpload(wc)).status,'video_processing_failed');
        videoProcessingState='completed';
        const completed=await checkWechatChannelsUpload(wc);
        assert.equal(completed.status,'video_processing_complete');
        assert.equal(completed.details.videoProcessingVerified,true);
        mediaIdentity='different-video-in-same-composer';
        const replaced=await checkWechatChannelsUpload(wc);
        assert.equal(replaced.status,'upload_preview_only');
        assert.equal(replaced.details.videoTransferVerified,false);
        assert.equal(replaced.details.videoProcessingVerified,false);
        mediaIdentity='same-media';
        assert.equal((await checkWechatChannelsUpload(wc)).details.videoTransferVerified,false);
        assert.equal(selects,1);
        assert.equal(receiptReads,1);
      } else {
        assert.equal((await checkWechatChannelsUpload(wc)).details.videoTransferVerified,false);
      }
    } else if (expected === 'already_selected') {
      assert.equal(selects, 0);
      assert.equal(result.status, 'upload_control_not_found');
    } else {
      assert.equal(selects, 1);
      assert.equal(result.details.videoFileHandoff, expected);
      assert.equal(result.status, 'upload_not_started');
      assert.equal(input.listener, null);
    }
  }
});

test('existing official video preview, including uploading to idle, is never replaced or called uploaded', async t => {
  const fixture = createTempVideoFixtures();
  t.after(fixture.cleanup);
  for (const scenario of [
    { initial: 'idle', later: 'idle', expected: 'upload_preview_only' },
    { initial: 'uploading', later: 'idle', expected: 'upload_preview_only' },
    { initial: 'completed', later: 'completed', expected: 'existing_video_unverified' }
  ]) {
    let observations = 0, selectionCalls = 0, caption = '';
    const url = WECHAT_CHANNELS_UPLOAD_URL;
    const wc = {
      getURL: () => url, isDestroyed: () => false, loadURL: () => { throw new Error('must not reload preview'); },
      debugger: {
        isAttached: () => true, attach: () => {}, detach: () => {},
        async sendCommand(method) {
          if (method === 'DOM.setFileInputFiles' || method === 'Runtime.evaluate') selectionCalls++;
          return {};
        }
      },
      async executeJavaScript(script) {
        if (script.includes('const uploadSurfaceText')) return {
          url, state: 'editor_ready', hasVideoInput: true, hasDescriptionEditor: true,
          hasShortTitleInput: false, uploadState: ++observations < 5 ? scenario.initial : scenario.later,
          hasMediaPreview: true, hasCoverCards: true,
          videoSelectionAttempted: false, hasSelectedVideoFile: false, descriptionText: caption, tags: []
        };
        if (script.includes('const textToWrite =')) {
          const line = script.split('\n').find(line => line.includes('const textToWrite = ')).trim();
          caption = JSON.parse(line.slice('const textToWrite = '.length, -1));
          return { ok: true, readback: caption };
        }
        return { found: false };
      }
    };
    const out = await fillWechatChannelsDraft(wc, { title: '本地新稿标题', body: '完整正文', topics: [] },
      { videoPath: fixture.videoPath, coverPath: fixture.coverPath }, { pollIntervalMs: 2, uploadTimeoutMs: 30 });
    assert.equal(out.status, scenario.expected);
    assert.equal(out.ok, false);
    assert.equal(out.details.hasMediaPreview, true);
    assert.equal(out.details.descriptionVerified, true);
    assert.equal(out.details.videoUploadVerified, false);
    assert.equal(out.details.videoSelectionRequested, false);
    assert.deepEqual(out.details.filledFields, ['description']);
    assert.equal(selectionCalls, 0);
    assert.match(caption, /完整正文/);
  }
});

test('new WeChat upload settles before its caption, and a new document or ongoing transfer stops the write', async t => {
  const fixture = createTempVideoFixtures();
  t.after(fixture.cleanup);
  for (const scenario of ['completed', 'delayed-receipt', 'ongoing', 'navigated', 'edited']) {
    const calls = [];
    const url = WECHAT_CHANNELS_UPLOAD_URL;
    let selected = false, polls = 0, stage = 'idle', epoch = 10, caption = '';
    const wc = {
      getURL: () => url, isDestroyed: () => false,
      loadURL: () => { throw new Error('must not reload the official editor'); },
      async executeJavaScript(script) {
        if (script === 'window.__gcWechatChannelsVideoSelectionAttempted = true; true') return true;
        if (script.includes('const uploadSurfaceText')) {
          if (selected) polls++;
          if (scenario === 'delayed-receipt' && selected && polls >= 3 && polls < 10) stage = 'idle';
          if (selected && polls >= (scenario === 'delayed-receipt' ? 10 : 4)) {
            if (scenario !== 'ongoing' && stage !== 'completed') calls.push('upload-complete');
            stage = scenario === 'ongoing' ? 'uploading' : 'completed';
            if (scenario === 'navigated') epoch = 11;
            if (scenario === 'edited') caption = '人工编辑，不能覆盖';
          }
          return {url, state:'editor_ready', documentEpochMs:epoch, draftId:null,
            hasVideoInput:true, hasDescriptionEditor:true, hasShortTitleInput:false,
            shortTitleValue:'', uploadState:stage, hasMediaPreview:selected, publishButtonEnabled:false,
            hasSelectedVideoFile:false, videoSelectionAttempted:selected, descriptionText:caption, tags:[]};
        }
        if (script.includes('const textToWrite =')) {
          calls.push('caption');
          const line = script.split('\n').find(row => row.includes('const textToWrite = ')).trim();
          caption = JSON.parse(line.slice('const textToWrite = '.length,-1));
          return {ok:true,readback:caption};
        }
        return {found:false};
      }
    };
    const out = await fillWechatChannelsDraft(wc,
      {title:'稿窗测试文案',body:'第一段。\n\n尾段完整保留。',topics:[]},
      {videoPath:fixture.videoPath},
      {pollIntervalMs:2,uploadTimeoutMs:scenario === 'delayed-receipt' ? 500 : 100,requiredStablePolls:2,
        async attachFiles(){calls.push('select');selected=true;stage='uploading';return {ok:true};}});
    assert.equal(calls.filter(x=>x==='select').length,1,scenario);
    if(scenario === 'completed' || scenario === 'delayed-receipt') {
      assert.equal(out.ok,true,scenario+":"+JSON.stringify(out));
      assert.ok(calls.indexOf('upload-complete') < calls.indexOf('caption'));
      assert.match(caption,/尾段完整保留。/);
      assert.equal(out.details.publishTriggered,false);
    } else {
      assert.equal(out.ok,false);
      assert.equal(calls.includes('caption'),false,scenario);
      assert.equal(out.status,{ongoing:'upload_in_progress',navigated:'editor_changed',edited:'existing_page_draft'}[scenario]);
    }
  }
});

test('video preview and retry controls are not completion proof; only a visible exact upload status qualifies', async () => {
  const url=WECHAT_CHANNELS_UPLOAD_URL;
  const el=(label,opts={})=>({
    isConnected:true, innerText:label, textContent:label, src:opts.src,
    getAttribute:()=>null, querySelector:()=>null, closest:()=>opts.editor?{}:null,
    getBoundingClientRect:()=>({width:opts.hidden?0:120,height:30})
  });
  let status=[], previews=[el('',{src:'blob:fake-preview'})], pageText='';
  const document={
    body:{get innerText(){return pageText}},
    querySelectorAll:q=>q==='video'?previews:q==='[role="status"]'?status:[], querySelector:()=>null
  };
  const wc={getURL:()=>url,isDestroyed:()=>false,executeJavaScript:script=>vm.runInNewContext(script,{
    document,location:{href:url},window:{},getComputedStyle:()=>({display:'block',visibility:'visible',opacity:1})
  })};
  const state=async()=>(await snapshotWechatChannelsDom(wc)).uploadState;
  pageText='重新上传 更换视频';
  assert.equal(await state(),'idle');
  pageText='上传完成后可发表';
  status=[el(pageText),el('视频上传完成',{hidden:true}),el('上传成功',{editor:true})];
  assert.equal(await state(),'idle');
  pageText='视频上传成功'; status=[el('视频上传成功！')];
  assert.equal(await state(),'completed');
  pageText='上传中 视频上传成功';
  assert.equal(await state(),'uploading');
  pageText='上传失败 视频上传成功';
  assert.equal(await state(),'failed');
  pageText='视频上传成功'; previews=[];
  assert.equal(await state(),'idle');
});

test('read-only upload check distinguishes preview, verified completion, transfer, failure and login', async () => {
  const url=WECHAT_CHANNELS_UPLOAD_URL;
  let snap;
  let reads=0;
  const wc={getURL:()=>url,isDestroyed:()=>false,
    loadURL:()=>assert.fail('must not navigate'),
    debugger:{sendCommand:()=>assert.fail('must not touch CDP')},
    executeJavaScript(script){
      reads++;
      assert.ok(script.includes('const uploadSurfaceText'), 'only the DOM snapshot may execute');
      return snap;
    }
  };
  for(const [state,uploadState,hasMediaPreview,expected] of [
    ['editor_ready','idle',true,'upload_preview_only'],
    ['editor_ready','completed',true,'upload_complete'],
    ['editor_ready','completed',false,'upload_unverified'],
    ['editor_ready','uploading',true,'upload_in_progress'],
    ['editor_ready','failed',true,'upload_failed'],
    ['login_required','completed',true,'login_required']
  ]){
    snap={url,state,uploadState,hasMediaPreview,previewUsesLocalUrl:uploadState==='idle',descriptionText:'private user content'};
    const result=await checkWechatChannelsUpload(wc);
    assert.equal(result.status,expected);
    assert.equal(result.ok,expected==='upload_complete');
    if(expected==='upload_preview_only') assert.match(result.message,/本地预览.*未确认/);
    assert.doesNotMatch(JSON.stringify(result),/private user content/);
  }
  assert.equal(reads,6);
});

test('video completion toast survives only for the identical live preview; replacement, resumed upload and preview alone are not proven', async t => {
  const fixture = createTempVideoFixtures();
  t.after(fixture.cleanup);
  for (const scenario of ['same-source', 'changed-source', 'upload-resumed', 'preview-only', 'manual-old']) {
    let attached = 0, after = 0, description = scenario === 'manual-old' ? '手工旧稿' : '';
    const calls = [];
    const url = WECHAT_CHANNELS_UPLOAD_URL;
    const wc = {
      getURL: () => url, isDestroyed: () => false,
      loadURL: () => assert.fail('must retain editor'),
      async executeJavaScript(script) {
        if (script === 'window.__gcWechatChannelsVideoSelectionAttempted = true; true') return true;
        if (script.includes('const uploadSurfaceText')) {
          if (attached) after++;
          const complete = after === 1 && scenario !== 'preview-only';
          return {
            url, state:'editor_ready', draftId:null, documentEpochMs:11, hasVideoInput:true,
            hasDescriptionEditor:true, hasShortTitleInput:false, initToast:false,
            descriptionText:description, shortTitleValue:'', tags:[],
            uploadState:complete ? 'completed' : after >= 2 && scenario === 'upload-resumed' ? 'uploading' : 'idle',
            hasMediaPreview:attached > 0,
            mediaSourceIdentity:attached ? (after >= 2 && scenario === 'changed-source' ? 'other' : 'original') : null
          };
        }
        if (script.includes('const textToWrite =')) {
          calls.push('write');
          const line = script.split('\n').find(line => line.includes('const textToWrite = ')).trim();
          description = JSON.parse(line.slice('const textToWrite = '.length, -1));
          return {ok:true,readback:description};
        }
        return { found:false };
      }
    };
    const res = await fillWechatChannelsDraft(wc, { title:'短片验收', body:'完整正文。', topics:[] }, {videoPath:fixture.videoPath}, {
      pollIntervalMs:1, uploadTimeoutMs:30, requiredStablePolls:2,
      attachFiles:async () => { attached++; return {ok:true}; }
    });
    assert.equal(res.status, {
      'same-source':'filled_awaiting_confirm', 'changed-source':'media_state_changed',
      'upload-resumed':'media_state_changed', 'preview-only':'upload_preview_only', 'manual-old':'existing_page_draft'
    }[scenario], scenario+' '+res.message);
    assert.equal(res.ok, scenario === 'same-source');
    if (scenario === 'manual-old') assert.equal(attached, 0);
    else assert.equal(attached, 1);
    if (['changed-source','upload-resumed','manual-old'].includes(scenario)) assert.deepEqual(calls, []);
    if (scenario === 'preview-only') assert.equal(res.details.videoUploadVerified, false);
  }
});


test('shadow upload status excludes hidden controls and cannot promote a local preview', async () => {
  const url = WECHAT_CHANNELS_UPLOAD_URL;
  const makeNode = (tagName, attrs = {}) => ({
    tagName, isConnected: true, getAttribute: key => attrs[key] ?? null,
    getBoundingClientRect: () => ({ width: 120, height: 60 }),
    querySelector: () => null, closest: () => null
  });
  const desc = { ...makeNode('DIV', { contenteditable: 'true' }), className: 'input-editor', innerText: '描述' };
  const media = { ...makeNode('VIDEO'), currentSrc: 'blob:https://channels.weixin.qq.com/fixture' };
  const status = { ...makeNode('DIV'), innerText: '正在上传 57%' };
  const host = { ...makeNode('WUJIE-APP'), innerText: '' };
  host.shadowRoot = { host, querySelector: () => null, querySelectorAll(selector) {
    if (selector === 'video') return [media];
    if (selector.startsWith('div.input-editor')) return [desc];
    if (selector.startsWith('.post-upload-wrap .status-msg,')) return [status];
    return [];
  }};
  const document = { body: { innerText: '' }, querySelector: () => null,
    querySelectorAll: selector => selector === '*' ? [host] : [] };
  const wc = { getURL: () => url, isDestroyed: () => false,
    executeJavaScript: script => vm.runInNewContext(script, { document, window: {}, location: { href: url },
      getComputedStyle: node => ({ display: node.hidden ? 'none' : 'block', visibility: 'visible', opacity: 1 }) }) };
  assert.equal((await snapshotWechatChannelsDom(wc)).uploadState, 'uploading');
  status.innerText = '视频上传失败。';
  assert.equal((await snapshotWechatChannelsDom(wc)).uploadState, 'failed');
  status.hidden = true;
  const preview = await snapshotWechatChannelsDom(wc);
  assert.equal(preview.uploadState, 'idle');
  assert.equal(preview.previewUsesLocalUrl, true);
  status.hidden = false;
  status.innerText = '重新上传';
  assert.equal((await snapshotWechatChannelsDom(wc)).uploadState, 'idle');
  status.innerText = '视频转码完成';
  const processing = await snapshotWechatChannelsDom(wc);
  assert.equal(processing.videoProcessingState, 'completed');
  assert.equal(processing.uploadState, 'idle');
  assert.equal((await checkWechatChannelsUpload(wc)).details.videoProcessingVerified, false);
  status.innerText = '视频转码完成后可发表';
  assert.equal((await snapshotWechatChannelsDom(wc)).videoProcessingState, 'unknown');
  status.innerText = '视频处理失败';
  assert.equal((await checkWechatChannelsUpload(wc)).status, 'video_processing_failed');
});
