import test from 'node:test';
import assert from 'node:assert/strict';
import { fillSocialArticleDraft } from '../dist-electron/main/adapters/social-article.js';

test('Bilibili waits for a late draft-list frame, its button, and a hydrated editor before one write', async () => {
  let opened = false, wrote = false, frameReads = 0, galleryChecks = 0, editorChecks = 0, writes = 0;
  const draft = { platform: 'bilibili', title: 'Draft', body: 'Readback fixture', imageIds: [], topics: [] };
  const frames = [
    { url: 'https://example.invalid/york/read-editor',
      executeJavaScript: () => { throw new Error('unrelated frame must not be touched'); } },
    { url: 'https://member.bilibili.com/york/read-draft',
      executeJavaScript: async script => {
        assert.ok(script.includes('button.new-creation_button') && script.includes('新的创作'));
        galleryChecks++;
        if (galleryChecks === 1) return false;
        assert.equal(opened, false, 'must not click the new creation button twice');
        opened = true;
        return true;
      } }
  ];
  const editor = { url: 'https://member.bilibili.com/york/read-editor',
    executeJavaScript: async script => {
      assert.ok(script.includes('Readback fixture'));
      if (script.includes('"op":"apply"')) {
        writes++;
        wrote = true;
        return { ok: true };
      }
      editorChecks++;
      return { mode: true, editorReady: editorChecks > 2, existing: wrote, exact: wrote };
    }
  };
  const page = { getURL: () => 'https://member.bilibili.com/platform/upload/text/new-article',
    isDestroyed: () => false,
    get mainFrame() { frameReads++; return { framesInSubtree: opened ? [...frames, editor] : frameReads <= 4 ? [] : frames }; },
    executeJavaScript: async () => ({ mode: true, editorReady: false }) };
  const result = await fillSocialArticleDraft(page, 'bilibili', draft, []);
  assert.equal(result.status, 'filled_verified');
  assert.ok(opened && wrote);
  assert.equal(galleryChecks, 2);
  assert.equal(writes, 1);
});

test('Kuaishou photo composer without an image never enters video or attempts to write fields', async () => {
  let opened = false;
  const page = { getURL: () => 'https://cp.kuaishou.com/article/publish/video', isDestroyed: () => false,
    executeJavaScript: async script => {
      assert.ok(!script.includes('"op":"apply"'));
      if (script.includes('"op":"open"')) { opened = true; return { switched: true }; }
      return { mode: opened, editorReady: false, hasImageInput: opened };
    } };
  const result = await fillSocialArticleDraft(page, 'kuaishou', { title:'Test',body:'Draft',imageIds:[] }, []);
  assert.equal(result.status,'image_required');
  assert.match(result.message, /至少 1 张图片/);
  assert.ok(opened);
});


test('Kuaishou waits for the photo tab if the official single-page app is still mounting', async () => {
  let openChecks = 0, opened = false;
  const page = { getURL: () => 'https://cp.kuaishou.com/article/publish/video', isDestroyed: () => false,
    executeJavaScript: async script => {
      if (script.includes('"op":"open"')) {
        openChecks++;
        if (openChecks < 3) return { switched:false, mode:false };
        opened = true;
        return { switched:true };
      }
      assert.ok(!script.includes('"op":"apply"'));
      return { mode:opened, editorReady:false, hasImageInput:opened };
    } };
  const output = await fillSocialArticleDraft(page, 'kuaishou', { title:'Title',body:'Caption',imageIds:[] }, []);
  assert.equal(openChecks,3);
  assert.equal(output.status,'image_required');
});

test('Kuaishou does not pick media again while the official upload or crop is in progress', async () => {
  for (const [flag,expected] of [['photoUploading','image_processing'],['photoCropping','image_needs_crop']]) {
    const page = { getURL: () => 'https://cp.kuaishou.com/article/publish/video', isDestroyed: () => false,
      get debugger() { throw new Error('must not open the file control again'); },
      executeJavaScript: async script => {
        assert.ok(script.includes('"op":"inspect"'));
        return { mode:true, editorReady:false, hasImageInput:true, [flag]:true };
      } };
    const output = await fillSocialArticleDraft(page, 'kuaishou', { title:'Title',body:'Caption',imageIds:['img'] }, []);
    assert.equal(output.status,expected);
  }
});
