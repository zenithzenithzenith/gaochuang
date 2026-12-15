import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  fillXhsDraft,
  saveXhsDraft,
  snapshotXhsDom,
  verifyXhsReopenedDraft,
  XHS_ARTICLE_URL,
  XHS_IMAGE_URL,
  XHS_VIDEO_URL
} from '../dist-electron/main/adapters/xhs.js';
import {
  inferXhsDeliveryMode,
  inferXhsSavedReceiptMode
} from '../dist-electron/shared/xhs-image-bindings.js';

const multiParagraphBody =
  '第一段开头：这是小红书长文首段。\n\n中间段落：必须完整保留首中末段与空行。\n\n最后一段：用于核对长文结尾回读。';

function createXhsMock({
  url = XHS_ARTICLE_URL,
  creationType = 'article',
  hasStartWritingButton = false,
  hasTitleInput = true,
  hasBodyEditor = true,
  hasImageFileInput = creationType === 'photo',
  hasVideoFileInput = creationType === 'video',
  hasVideoReceipt = false,
  hasVideoUploading = false,
  hasBodyMedia = false,
  titleValue = '',
  bodyText = '',
  previewImages = [],
  idbRows = [],
  bodyTransform = (text) => text,
  allowSaveClick = false
} = {}) {
  const writes = [];
  const cdp = [];
  const uploadedFiles = [];
  const clickedControls = [];
  let bodySelected = false;
  let currentUrl = url;
  let currentCreationType = creationType;
  let startVisible = hasStartWritingButton;
  let titleReady = hasTitleInput;
  let bodyReady = hasBodyEditor;
  let currentTitle = titleValue;
  let currentBody = bodyText;
  let currentPreviews = [...previewImages];

  const wc = {
    getURL: () => currentUrl,
    isDestroyed: () => false,
    loadURL: (nextUrl) => {
      throw Error(`unexpected loadURL: ${nextUrl}`);
    },
    debugger: {
      isAttached: () => false,
      attach() {},
      detach() {},
      sendCommand: async (method, params = {}) => {
        cdp.push(method);
        if (method === 'Input.dispatchKeyEvent' && params.type === 'rawKeyDown' && params.key === 'Backspace') {
          if (bodySelected) {
            currentBody = '';
            bodySelected = false;
          }
        }
        if (method === 'Input.insertText') {
          currentBody += bodyTransform(params.text);
        }
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
        if (method === 'DOM.querySelectorAll') return { nodeIds: [2] };
        if (method === 'DOM.setFileInputFiles') {
          uploadedFiles.push(...params.files);
          titleReady = true;
          bodyReady = true;
          currentPreviews = params.files.map((file, idx) => ({
            src: `https://example.invalid/uploaded-${idx + 1}-${path.basename(file)}.jpg`,
            width: 800,
            height: 800,
            insideUploadPreview: true
          }));
        }
        return {};
      }
    },
    executeJavaScript: async (script) => {
      if (script.includes('const href = location.href')) {
        return {
          url: currentUrl,
          state: 'editor_ready',
          creationType: currentCreationType,
          isBlankEditor:
            !currentTitle.trim() &&
            !currentBody.trim() &&
            !hasBodyMedia &&
            !currentPreviews.some((img) => img.insideUploadPreview) &&
            !hasVideoReceipt &&
            !hasVideoUploading,
          bannerObserved: false,
          bannerText: '',
          hasFileInput: hasImageFileInput || hasVideoFileInput,
          hasImageFileInput,
          hasVideoFileInput,
          hasStartWritingButton: startVisible,
          hasArticleTab: true,
          hasImageTab: true,
          hasVideoTab: true,
          hasVideoReceipt,
          hasVideoUploading,
          hasBodyMedia,
          hasTitleInput: titleReady,
          hasBodyEditor: bodyReady,
          titleValue: currentTitle,
          bodyText: currentBody,
          tags: [],
          previewImages: currentPreviews
        };
      }
      if (script.includes('targetLabel')) {
        const match = script.match(/\}\)\((.+)\)$/);
        const label = match ? JSON.parse(match[1]) : '';
        clickedControls.push(label);
        if (label === '开始写作' && startVisible) {
          startVisible = false;
          titleReady = true;
          bodyReady = true;
          currentCreationType = 'article';
          return true;
        }
        return false;
      }
      if (script.includes('(nextTitle)')) {
        const match = script.match(/\}\)\((.+)\)$/);
        currentTitle = match ? JSON.parse(match[1]) : '';
        writes.push('title');
        return true;
      }
      if (script.includes('range.selectNodeContents(el)')) {
        bodySelected = true;
        writes.push('body');
        return true;
      }
      if (script.includes('暂存离开')) {
        if (!allowSaveClick) {
          throw Error('must not click webpage save button');
        }
        clickedControls.push('暂存离开');
        return true;
      }
      if (script.includes("const dbName = 'draft-database-v1'")) {
        return idbRows;
      }
      throw Error(`unexpected page script: ${script.slice(0, 80)}`);
    }
  };

  return { wc, writes, cdp, uploadedFiles, clickedControls };
}

test('XHS long-article flow clicks 开始写作 without images and verifies title, first/middle/last paragraphs, and blank lines', async () => {
  const f = createXhsMock({
    url: XHS_ARTICLE_URL,
    creationType: 'article',
    hasStartWritingButton: true,
    hasTitleInput: false,
    hasBodyEditor: false
  });
  const draft = {
    platform: 'xhs',
    title: '长文双路径验证标题',
    body: multiParagraphBody,
    topics: [],
    imageIds: []
  };

  const result = await fillXhsDraft(f.wc, draft, []);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'filled_verified');
  assert.equal(result.details.creationType, 'article');
  assert.equal(result.details.deliveryMode, 'article');
  assert.equal(result.details.imageCountExpected, 0);
  assert.equal(result.details.imageCountActual, 0);
  assert.equal(result.details.titleVerified, true);
  assert.equal(result.details.bodyVerified, true);
  assert.equal(result.details.firstParaOk, true);
  assert.equal(result.details.middleParaOk, true);
  assert.equal(result.details.lastParaOk, true);
  assert.equal(result.details.lineBreakPreserved, true);
  assert.equal(result.details.paragraphCountExpected, 3);
  assert.equal(result.details.paragraphCountActual, 3);
  assert.deepEqual(f.clickedControls, ['开始写作']);
  assert.deepEqual(f.writes, ['title', 'body']);
  assert.deepEqual(f.uploadedFiles, []);
  assert.ok(!f.cdp.includes('DOM.setFileInputFiles'));
});

test('snapshotXhsDom identifies SPA tab switch to 写长文 even when URL query still keeps target=image', async () => {
  const box = () => ({ width: 120, height: 36 });
  const articleTab = {
    nodeType: 1,
    tagName: 'DIV',
    isConnected: true,
    className: 'creator-tab active',
    innerText: '写长文',
    children: [],
    matches: () => true,
    closest: () => null,
    getAttribute: (name) => (name === 'aria-selected' ? 'true' : ''),
    getBoundingClientRect: box
  };
  const startBtn = {
    nodeType: 1,
    tagName: 'BUTTON',
    isConnected: true,
    className: 'start-btn',
    innerText: '开始写作',
    children: [],
    matches: (sel) => sel.includes('button'),
    closest: () => null,
    getAttribute: () => '',
    getBoundingClientRect: box
  };
  const wc = {
    getURL: () => XHS_IMAGE_URL,
    isDestroyed: () => false,
    async executeJavaScript(script) {
      const document = {
        body: { innerText: '' },
        querySelector: () => null,
        querySelectorAll(sel) {
          if (sel.startsWith('button,')) return [articleTab, startBtn];
          return [];
        }
      };
      return vm.runInNewContext(script, {
        document,
        location: { href: XHS_IMAGE_URL },
        URL,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }
      });
    }
  };

  const snap = await snapshotXhsDom(wc);
  assert.equal(snap.creationType, 'article');
  assert.equal(snap.hasStartWritingButton, true);
  assert.equal(snap.state, 'editor_ready');
});

test('XHS long-article readback rejects collapsed blank lines and omitted middle paragraphs', async () => {
  const collapsed = createXhsMock({
    url: XHS_ARTICLE_URL,
    creationType: 'article',
    bodyTransform: (text) => text.replace(/\n\n/g, '\n')
  });
  const collapsedRes = await fillXhsDraft(
    collapsed.wc,
    { platform: 'xhs', title: '长文空行检查', body: multiParagraphBody, topics: [], imageIds: [] },
    []
  );
  assert.equal(collapsedRes.ok, false);
  assert.equal(collapsedRes.status, 'filled_partial');
  assert.equal(collapsedRes.details.bodyVerified, false);
  assert.equal(collapsedRes.details.lineBreakPreserved, false);

  const missingMiddle = createXhsMock({
    url: XHS_ARTICLE_URL,
    creationType: 'article',
    bodyTransform: () => '第一段开头：这是小红书长文首段。\n\n最后一段：用于核对长文结尾回读。'
  });
  const missingMiddleRes = await fillXhsDraft(
    missingMiddle.wc,
    { platform: 'xhs', title: '长文中段检查', body: multiParagraphBody, topics: [], imageIds: [] },
    []
  );
  assert.equal(missingMiddleRes.ok, false);
  assert.equal(missingMiddleRes.status, 'filled_partial');
  assert.equal(missingMiddleRes.details.middleParaOk, false);
});

test('XHS dual-path keeps photo, article, and video modes strictly separated without silent rerouting', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-xhs-dual-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const photo = path.join(dir, 'shot.png');
  fs.writeFileSync(
    photo,
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2/LsAAAAASUVORK5CYII=', 'base64')
  );

  // Pure text on blank photo page still stays awaiting_images without jumping to article.
  const blankPhoto = createXhsMock({ url: XHS_IMAGE_URL, creationType: 'photo', hasTitleInput: false, hasBodyEditor: false });
  const textOnPhoto = await fillXhsDraft(
    blankPhoto.wc,
    { platform: 'xhs', title: '双路径测试', body: multiParagraphBody, topics: [], imageIds: [] },
    []
  );
  assert.equal(textOnPhoto.ok, false);
  assert.equal(textOnPhoto.status, 'awaiting_images');
  assert.deepEqual(blankPhoto.writes, []);

  // Same text with bound photo uploads image and verifies photo delivery.
  const photoFlow = createXhsMock({ url: XHS_IMAGE_URL, creationType: 'photo', hasTitleInput: false, hasBodyEditor: false });
  const photoRes = await fillXhsDraft(
    photoFlow.wc,
    { platform: 'xhs', title: '双路径测试', body: multiParagraphBody, topics: [], imageIds: ['shot'] },
    [{ id: 'shot', path: photo }]
  );
  assert.equal(photoRes.ok, true);
  assert.equal(photoRes.status, 'filled_verified');
  assert.equal(photoRes.details.creationType, 'photo');
  assert.equal(photoRes.details.deliveryMode, 'photo');
  assert.equal(photoRes.details.imageCountExpected, 1);
  assert.equal(photoRes.details.imageCountActual, 1);
  assert.deepEqual(photoFlow.uploadedFiles, [photo]);

  // Pure text on blank video page returns mode_mismatch without jumping to article.
  const blankVideo = createXhsMock({ url: XHS_VIDEO_URL, creationType: 'video', hasTitleInput: false, hasBodyEditor: false });
  const textOnVideo = await fillXhsDraft(
    blankVideo.wc,
    { platform: 'xhs', title: '双路径测试', body: multiParagraphBody, topics: [], imageIds: [] },
    []
  );
  assert.equal(textOnVideo.ok, false);
  assert.equal(textOnVideo.status, 'mode_mismatch');
});

test('XHS existing human edit or media in article/photo/video blocks cross-mode navigation and overwrite', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-xhs-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const photo = path.join(dir, 'shot.png');
  fs.writeFileSync(
    photo,
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2/LsAAAAASUVORK5CYII=', 'base64')
  );

  // Article editor with inline media must not be wiped or navigated away.
  const articleWithMedia = createXhsMock({
    url: XHS_ARTICLE_URL,
    creationType: 'article',
    hasBodyMedia: true
  });
  const resArticleSameMode = await fillXhsDraft(
    articleWithMedia.wc,
    { platform: 'xhs', title: '长文保护', body: multiParagraphBody, topics: [], imageIds: [] },
    []
  );
  assert.equal(resArticleSameMode.ok, false);
  assert.equal(resArticleSameMode.status, 'existing_content');
  assert.deepEqual(articleWithMedia.writes, []);

  const resArticleSwitchToPhoto = await fillXhsDraft(
    articleWithMedia.wc,
    { platform: 'xhs', title: '长文保护', body: multiParagraphBody, topics: [], imageIds: ['shot'] },
    [{ id: 'shot', path: photo }]
  );
  assert.equal(resArticleSwitchToPhoto.ok, false);
  assert.equal(resArticleSwitchToPhoto.status, 'existing_content');
  assert.deepEqual(articleWithMedia.uploadedFiles, []);

  // Video editor with existing uploaded video must not jump to photo.
  const videoWithReceipt = createXhsMock({
    url: XHS_VIDEO_URL,
    creationType: 'video',
    hasVideoReceipt: true
  });
  const resVideoSwitch = await fillXhsDraft(
    videoWithReceipt.wc,
    { platform: 'xhs', title: '视频保护', body: multiParagraphBody, topics: [], imageIds: ['shot'] },
    [{ id: 'shot', path: photo }]
  );
  assert.equal(resVideoSwitch.ok, false);
  assert.equal(resVideoSwitch.status, 'existing_content');
  assert.deepEqual(videoWithReceipt.uploadedFiles, []);
});

test('XHS cannot reuse same-title photo receipt to prove long-article; unverified article save/reopen stay unverified', async () => {
  const sharedTitle = '同标题跨模式测试';
  const articleDraft = {
    platform: 'xhs',
    title: sharedTitle,
    body: multiParagraphBody,
    topics: [],
    imageIds: []
  };

  // Same-title image-draft record in IndexedDB must NOT be accepted for article save, and save click is not triggered.
  const articlePage = createXhsMock({
    url: XHS_ARTICLE_URL,
    creationType: 'article',
    titleValue: sharedTitle,
    bodyText: multiParagraphBody,
    idbRows: [
      {
        id: 'photo_draft_1',
        modifiedAt: 1700000000000,
        title: sharedTitle,
        desc: multiParagraphBody,
        tags: [],
        count: 1
      }
    ],
    allowSaveClick: false
  });
  const saveRes = await saveXhsDraft(articlePage.wc, articleDraft, []);
  assert.equal(saveRes.ok, false);
  assert.equal(saveRes.status, 'article_save_unverified');
  assert.deepEqual(articlePage.clickedControls, []);

  // Reopen verification rejects a same-title photo receipt applied to an article page.
  const mismatchReopen = await verifyXhsReopenedDraft(articlePage.wc, articleDraft, [], {
    draftId: 'photo_draft_1',
    draftEditUrl: `${XHS_IMAGE_URL}&draftId=photo_draft_1`,
    imageSources: ['https://example.invalid/photo.jpg'],
    creationType: 'photo',
    savedReceiptCreationType: 'photo'
  });
  assert.equal(mismatchReopen.ok, false);
  assert.equal(mismatchReopen.status, 'reopen_mismatch');

  // Even without a photo receipt, unverified article reopen stays ok=false and clearly separated.
  const unverifiedReopen = await verifyXhsReopenedDraft(articlePage.wc, articleDraft, [], {
    creationType: 'article'
  });
  assert.equal(unverifiedReopen.ok, false);
  assert.equal(unverifiedReopen.status, 'article_reopen_unverified');
  assert.equal(unverifiedReopen.details.titleMatch, true);
  assert.equal(unverifiedReopen.details.bodyMatch, true);

  // Delivery vs saved receipt mode helpers separate same-title photo receipt from pure-text article draft.
  const proj = { notes: [], material: { images: [{ id: 'shot', path: 'C:/fake/shot.png' }] } };
  assert.equal(inferXhsDeliveryMode(proj, articleDraft), 'article');
  assert.equal(
    inferXhsSavedReceiptMode({
      xhsDraftId: 'photo_draft_1',
      xhsSavedDraftUrl: `${XHS_IMAGE_URL}&draftId=photo_draft_1`,
      xhsSavedContent: { title: sharedTitle, body: multiParagraphBody, imageIds: ['shot'] },
      xhsSavedImageSources: ['https://example.invalid/photo.jpg']
    }),
    'photo'
  );
});
