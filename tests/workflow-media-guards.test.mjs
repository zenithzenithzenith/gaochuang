import test from 'node:test';
import assert from 'node:assert/strict';
import { fillXhsDraft } from '../dist-electron/main/adapters/xhs.js';
import { fillSocialArticleDraft } from '../dist-electron/main/adapters/social-article.js';

const base = { title: '数字稿件', body: '这里是示例。', topics: [], imageIds: [] };

test('selected but unavailable XHS video cannot silently fall through to the photo composer', async () => {
  const result = await fillXhsDraft({ executeJavaScript: () => { throw new Error('must not touch page'); } },
    { ...base, platform: 'xhs', videoAssetId: 'missing' }, [], null);
  assert.equal(result.status,'video_missing');
  assert.equal(result.ok,false);
});

test('Bilibili article does not silently discard a selected but unavailable image', async () => {
  const page = { getURL: ()=>'https://member.bilibili.com/platform/upload/text/new-edit',
    isDestroyed: ()=>false,
    executeJavaScript: async script => {
      assert.ok(script.includes('"op":"inspect"'));
      return { mode:true, editorReady:true };
    }};
  const result = await fillSocialArticleDraft(page,'bilibili',{...base,platform:'bilibili',imageIds:['missing']},[]);
  assert.equal(result.ok,false);
  assert.equal(result.status,'image_unavailable');
});

test('Kuaishou visible identity gate stops before selecting an attachment or writing text', async () => {
  const page = { getURL: ()=>'https://cp.kuaishou.com/article/publish/video',isDestroyed: ()=>false,
    executeJavaScript: async script => {
      assert.ok(script.includes('"op":"inspect"'));
      return { mode:true, editorReady:false, verification:true };
    }};
  const result = await fillSocialArticleDraft(page,'kuaishou',{...base,platform:'kuaishou',imageIds:['bound']},[]);
  assert.equal(result.status,'verification_required');
  assert.match(result.message,/扫码身份验证/);
});
