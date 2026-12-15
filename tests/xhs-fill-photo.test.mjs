import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveXhsDeliveryDraft } from '../dist-electron/shared/xhs-image-bindings.js';
import { fillXhsDraft, XHS_IMAGE_URL } from '../dist-electron/main/adapters/xhs.js';

const draft = {platform:'xhs', title:'配图测试', body:'真实被写入的正文。', topics:[], imageIds:[]};
function xhsPage({ uploaded = false, trusted = true, existingTitle = '', image = uploaded } = {}) {
  const writes = [];
  const cdp = [];
  let ready = uploaded;
  let hasImage = image;
  const uploadedFiles = [];
  let titleValue = existingTitle;
  let bodyText = '';
  const wc = {
    getURL: () => XHS_IMAGE_URL,
    isDestroyed: () => false,
    loadURL: () => { throw Error('this operation must not navigate away'); },
    debugger: {
      isAttached: () => false, attach() {}, detach() {},
      sendCommand: async (method, params) => {
        cdp.push(method);
        if (method === 'Input.insertText') bodyText += params.text;
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
        if (method === 'DOM.querySelectorAll') return { nodeIds: [2] };
        if (method === 'DOM.setFileInputFiles') {
          uploadedFiles.push(...params.files);
          ready = true;
          hasImage = true;
        }
        return {};
      }
    },
    executeJavaScript: async script => {
      if (script.includes('const href = location.href')) {
        const previewImages = hasImage
          ? [{ src: 'https://example.invalid/photo.jpg', width: 640, height: 640, insideUploadPreview: trusted }]
          : [];
        return {
          url: XHS_IMAGE_URL,
          state: 'editor_ready',
          creationType: 'photo',
          isBlankEditor: !titleValue.trim() && !bodyText.trim() && !previewImages.some((img) => img.insideUploadPreview),
          bannerObserved: false,
          bannerText: '',
          hasFileInput: true,
          hasImageFileInput: true,
          hasVideoFileInput: false,
          hasStartWritingButton: false,
          hasArticleTab: true,
          hasImageTab: true,
          hasVideoTab: true,
          hasVideoReceipt: false,
          hasBodyMedia: false,
          hasVideoUploading: false,
          hasTitleInput: ready,
          hasBodyEditor: ready,
          titleValue,
          bodyText,
          tags: [],
          previewImages
        };
      }
      if (script.includes('(nextTitle)')) { titleValue=draft.title; writes.push('title'); return true; }
      if (script.includes('range.selectNodeContents(el)')) { writes.push('body'); return true; }
      throw Error('unexpected page script');
    }
  };
  return {wc,writes,cdp,uploadedFiles};
}

test('image upload page without a bound picture gives a clear prerequisite without writing or uploading', async () => {
  const f=xhsPage();
  const r=await fillXhsDraft(f.wc,draft,[]);
  assert.equal(r.status,'awaiting_images');
  assert.match(r.message,/还没填入/);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.cdp,[]);
});

test('manually uploaded photo admits title and verified body without replacing or uploading an image', async () => {
  const f=xhsPage({uploaded:true});
  const r=await fillXhsDraft(f.wc,draft,[]);
  assert.equal(r.status,'filled_verified');
  assert.equal(r.details.titleVerified,true);
  assert.equal(r.details.bodyVerified,true);
  assert.equal(r.details.imageCountExpected,1);
  assert.deepEqual(f.writes,['title','body']);
  assert.ok(f.cdp.includes('Input.insertText'));
  assert.ok(!f.cdp.includes('DOM.setFileInputFiles'));
});

test('a checked image note with an empty draft list is uploaded to the mock editor; other platforms are excluded', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-xhs-photo-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const photo=path.join(dir,'chosen.png');
  fs.writeFileSync(photo,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2/LsAAAAASUVORK5CYII=','base64'));
  const project={material:{images:[{id:'chosen',path:photo},{id:'other',path:photo}]},notes:[
    {kind:'image',imageAssetId:'chosen',boundPlatformIds:['xhs']},
    {kind:'image',imageAssetId:'other',boundPlatformIds:['csdn']},
    {kind:'image',imageAssetId:'stale',boundPlatformIds:['xhs']}
  ]};
  const f=xhsPage();
  const delivery=resolveXhsDeliveryDraft(project,draft);
  assert.deepEqual(delivery.imageIds,['chosen']);
  assert.deepEqual(draft.imageIds,[]);
  const result=await fillXhsDraft(f.wc,delivery,project.material.images);
  assert.equal(result.status,'filled_verified');
  assert.deepEqual(f.uploadedFiles,[photo]);
  assert.deepEqual(f.writes,['title','body']);
});

test('unrelated DOM image does not bypass the photo requirement and an existing edit is protected', async () => {
  const unrelated=xhsPage({uploaded:true,trusted:false});
  assert.equal((await fillXhsDraft(unrelated.wc,draft,[])).status,'awaiting_images');
  assert.deepEqual(unrelated.writes,[]);
  const protectedPage=xhsPage({uploaded:true,existingTitle:'别的未保存稿件'});
  assert.equal((await fillXhsDraft(protectedPage.wc,draft,[])).status,'existing_content');
  assert.deepEqual(protectedPage.writes,[]);
});


test('explicit new photo is never verified against one old photo already in the composer', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-xhs-photo-guard-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const photoB=path.join(dir,'chosen-B.png');
  fs.writeFileSync(photoB,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2/LsAAAAASUVORK5CYII=','base64'));
  const f=xhsPage({uploaded:true});
  const out=await fillXhsDraft(f.wc,{...draft,imageIds:['chosen-B']},[{id:'chosen-B',path:photoB}]);
  assert.equal(out.status,'existing_images_unverified');
  assert.equal(out.ok,false);
  assert.deepEqual(f.uploadedFiles,[]);
  assert.deepEqual(f.writes,[]);
});

test('a missing explicit selection stays explicit and cannot fall back to an old web preview', async () => {
  const f=xhsPage({uploaded:true});
  const project={material:{images:[]},notes:[]};
  const outgoing=resolveXhsDeliveryDraft(project,{...draft,imageIds:['missing']});
  assert.deepEqual(outgoing.imageIds,['missing']);
  const out=await fillXhsDraft(f.wc,outgoing,[]);
  assert.equal(out.status,'image_file_missing');
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.uploadedFiles,[]);
});
