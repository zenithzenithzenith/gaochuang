import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Script } from 'node:vm';
import { fillSocialArticleDraft, classifyKuaishouPhotoFeedback } from '../dist-electron/main/adapters/social-article.js';

const draft = { platform:'kuaishou', title:'标题', body:'快手测试正文', imageIds:['a'] };
function mockKuaishou({ photoAccept = 'image/jpeg', afterUpload = {}, initial = {}, wrongPicker = false } = {}) {
  let file, claimed, listener, attached = false, intercept = false, attaches = 0, writes = 0;
  const wc = {
    getURL: () => 'https://cp.kuaishou.com/article/publish/video',
    isDestroyed: () => false,
    debugger: {
      isAttached: () => attached,
      attach() { attached = true; },
      detach() { assert.equal(intercept, false); attached = false; },
      on(event, fn) { assert.equal(event, 'message'); listener = fn; },
      removeListener(event, fn) { assert.equal(listener, fn); listener = undefined; },
      async sendCommand(name, args) {
        if (name === 'Page.setInterceptFileChooserDialog') intercept = args.enabled;
        if (name === 'DOM.describeNode') {
          assert.deepEqual(args, {backendNodeId:2});
          return {node:{nodeName:'INPUT', attributes:['type','file','accept',photoAccept,'data-gc-photo-file',wrongPicker?'different-token':claimed]}};
        }
        if (name === 'DOM.setFileInputFiles') { assert.equal(args.backendNodeId,2); attaches++; [file] = args.files; }
      }
    },
    async executeJavaScript(script, userGesture) {
      assert.doesNotThrow(() => new Script(script));
      if (script.includes('function photoPickerButton')) {
        assert.equal(userGesture,true);
        assert.equal(intercept,true);
        assert.match(claimed,/^[a-f0-9-]{36}$/);
        listener({},'Page.fileChooserOpened',{backendNodeId:2});
        return true;
      }
      if (script.includes('"op":"claim-photo"')) {
        const claim = JSON.parse(script.match(/const p = (.+);/)[1]).claim;
        assert.equal(claim.accept,photoAccept);
        assert.equal(claim.multiple,false);
        claimed = claim.token;
        return { ok:true };
      }
      if (script.includes('"op":"apply"')) { writes++; return { ok:true }; }
      return { mode:true, editorReady:Boolean(file), hasImageInput:true, photoAccept, photoPreviewCount:file ? 1 : 0,
        exact:writes > 0, ...initial, ...(file ? afterUpload : {}) };
    }
  };
  return { wc, status:() => ({ file, attaches, writes }) };
}

test('快手以实际 JPEG 字节匹配选择框：只在临时副本修正 .png 文件名，且预览就绪才填正文', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gaochuang-test-photo-'));
  const original = path.join(dir, 'misnamed.png');
  const raw = Buffer.from([0xff,0xd8,0xff,0xe0,0,0,0xff,0xd9]); // signature-focused fixture
  fs.writeFileSync(original, raw);
  const { wc, status } = mockKuaishou();
  try {
    const result = await fillSocialArticleDraft(wc,'kuaishou',draft,[{id:'a',path:original}]);
    const actual = status();
    assert.equal(actual.attaches, 1);
    assert.equal(actual.writes, 1);
    assert.equal(path.extname(actual.file), '.jpg');
    assert.notEqual(actual.file, original);
    assert.deepEqual(fs.readFileSync(actual.file), raw);
    assert.deepEqual(fs.readFileSync(original), raw);
    assert.equal(result.status, 'filled_verified');
    assert.match(result.message, /1 张图片的网页预览/);
  } finally {
    fs.unlinkSync(original);
    fs.rmdirSync(dir);
  }
});

test('快手图片校验不支持、正在裁剪或已经存在网页预览时，不覆盖和不重复上传', async () => {
  for (const [initial,status] of [
    [{photoFormatRejected:true},'image_format_rejected'],
    [{photoRejected:true},'image_rejected'],
    [{photoCropping:true},'image_needs_crop'],
    [{photoPreviewCount:1},'image_preview_only'],
    [{selectedInFileControl:1},'image_acceptance_unverified']
  ]) {
    const mock = mockKuaishou({initial});
    const result = await fillSocialArticleDraft(mock.wc,'kuaishou',draft,[]);
    assert.equal(result.status,status);
    assert.equal(mock.status().attaches,0);
    assert.equal(mock.status().writes,0);
  }
});

test('快手图片静态格式说明不算校验失败，明确的照片通知或关联提示才算', () => {
  assert.deepEqual(classifyKuaishouPhotoFeedback([
    {text:'图片大小不能超过 20MB，图片分辨率至少 200 × 200，仅支持 PNG 和 JPG'},
    {text:'上传失败'}, // Could be the existing video form.
    {text:'图片尺寸示例'}
  ]), {photoFormatRejected:false,photoRejected:false,photoFailed:false,photoUploading:false});
  const feedback = classifyKuaishouPhotoFeedback([
    {text:'照片的文件类型不支持'},
    {text:'分辨率过低',associated:true},
    {text:'图片上传失败'},
    {text:'照片正在上传'}
  ]);
  assert.deepEqual(feedback,{photoFormatRejected:true,photoRejected:true,photoFailed:true,photoUploading:true});
});

test('快手真实选图器若返回未认领控件，严格零上传零填稿', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gaochuang-picker-mismatch-'));
  const photo = path.join(dir,'photo.jpg');
  fs.writeFileSync(photo,Buffer.from([0xff,0xd8,0xff,0xe0,0,0,0xff,0xd9]));
  try {
    const mock = mockKuaishou({wrongPicker:true});
    const result = await fillSocialArticleDraft(mock.wc,'kuaishou',draft,[{id:'a',path:photo}]);
    assert.equal(result.status,'image_picker_unverified');
    assert.equal(mock.status().attaches,0);
    assert.equal(mock.status().writes,0);
  } finally {
    fs.unlinkSync(photo);
    fs.rmdirSync(dir);
  }
});