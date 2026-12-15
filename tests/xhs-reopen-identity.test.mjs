import test from 'node:test';
import assert from 'node:assert/strict';
import { saveXhsDraft, verifyXhsReopenedDraft } from '../dist-electron/main/adapters/xhs.js';

const PREFIX = '这是篇幅足够长的完整首段。'.repeat(8);
const draft = { platform:'xhs', title:'草稿核对', body:PREFIX + '\n\n正文结尾必须保留。', imageIds:['asset-1'], topics:[] };
const PHOTO = 'https://images.example.invalid/old.jpg';

function xhsPage({
  creationType,
  url,
  title = draft.title, body = draft.body, src = PHOTO, trustedPreview = true,
  previewImages, tags = [], hasTitleInput = true, hasBodyEditor = true,
  hasStartWritingButton = false, hasBodyMedia = false,
  beforeRows, afterRows, click = null
} = {}) {
  let targetParam = '';
  try {
    targetParam = url ? new URL(url).searchParams.get('target') || '' : '';
  } catch {}
  const resolvedType = creationType ?? (targetParam === 'article' ? 'article' : targetParam === 'video' ? 'video' : 'photo');
  const pageUrl = url ?? (
    resolvedType === 'article'
      ? 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article'
      : 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image&draftId=001'
  );
  const resolvedPreviews = previewImages ?? (
    resolvedType === 'photo' && src
      ? [{ src, width: 800, height: 600, insideUploadPreview: trustedPreview }]
      : []
  );
  const isBlankEditor = !String(title || '').trim() && !String(body || '').trim() &&
    tags.length === 0 && !hasBodyMedia && !resolvedPreviews.some(img => img.insideUploadPreview);
  let clicked = false;
  return {
    getURL: () => pageUrl,
    isDestroyed: () => false,
    executeJavaScript: async script => {
      if (script.includes('const href = location.href')) {
        return {
          url: pageUrl, state: 'editor_ready', creationType: resolvedType, isBlankEditor,
          bannerObserved: false, bannerText: '',
          hasFileInput: resolvedType === 'photo' || resolvedType === 'video',
          hasImageFileInput: resolvedType === 'photo',
          hasVideoFileInput: resolvedType === 'video',
          hasStartWritingButton, hasArticleTab: true, hasImageTab: true, hasVideoTab: true,
          hasVideoReceipt: false, hasVideoUploading: false, hasBodyMedia,
          hasTitleInput, hasBodyEditor, titleValue: title, bodyText: body, tags,
          previewImages: resolvedPreviews
        };
      }
      if (script.includes("const dbName = 'draft-database-v1'")) return clicked ? afterRows : beforeRows;
      if (script.includes('const btns =')) {
        clicked = true;
        click?.();
        return true;
      }
      if (script.includes('const confirmBtns =')) return undefined;
      throw new Error('unexpected script');
    }
  };
}

test('XHS identity, entire body, and same picture references produce a verified result', async () => {
  const result = await verifyXhsReopenedDraft(xhsPage(), draft, [], {draftId:'001',imageSources:[PHOTO]});
  assert.equal(result.ok, true);
  assert.equal(result.status, 'reopen_verified');
});

test('XHS does not treat different IDs, a shortened body, or a replacement photo as verified', async () => {
  const expected = {draftId:'001',imageSources:[PHOTO]};
  const other = await verifyXhsReopenedDraft(
    xhsPage({url:'https://creator.xiaohongshu.com/publish/publish?draftId=777'}), draft, [], expected
  );
  assert.equal(other.ok, false);
  assert.equal(other.details.identityMismatch, true);
  const shortened = await verifyXhsReopenedDraft(xhsPage({body:PREFIX}), draft, [], expected);
  assert.equal(shortened.ok, false);
  assert.equal(shortened.details.bodyMatch, false);
  const replaced = await verifyXhsReopenedDraft(xhsPage({src:'https://images.example.invalid/new.jpg'}), draft, [], expected);
  assert.equal(replaced.ok, false);
  assert.equal(replaced.details.imageMatch, false);
  const unrelated = await verifyXhsReopenedDraft(xhsPage({trustedPreview:false}), draft, [], expected);
  assert.equal(unrelated.ok, false);
  assert.equal(unrelated.details.actualImageCount, 0);
});

test('XHS distinguishes content-only matches from same-draft proof', async () => {
  const missingReceipt = await verifyXhsReopenedDraft(xhsPage(), draft, []);
  assert.equal(missingReceipt.ok, false);
  assert.equal(missingReceipt.status, 'reopen_content_only');
  assert.equal(missingReceipt.details.bodyMatch, true);
  const differentNamespace = await verifyXhsReopenedDraft(
    xhsPage({url:'https://creator.xiaohongshu.com/publish/publish?noteId=001'}),
    draft, [], {draftId:'001',imageSources:[PHOTO]}
  );
  assert.equal(differentNamespace.ok, false);
  assert.equal(differentNamespace.status, 'reopen_content_only');
  const missingMedia = await verifyXhsReopenedDraft(xhsPage(), draft, [], {draftId:'001'});
  assert.equal(missingMedia.ok, false);
  assert.equal(missingMedia.status, 'reopen_content_only');
});

test('XHS saves the current right-hand text and captures the identities actually observed, including URL when available', async () => {
  const edited = draft.body + '\n\n作者在网页上的手工修改。';
  let clicks = 0;
  const page = xhsPage({body:edited,beforeRows:[],afterRows:[
    {id:'001', modifiedAt:1, title:draft.title, desc:edited, count:1, tags:[]},
    {id:'stale-prefix', modifiedAt:1, title:draft.title, desc:PREFIX, count:1, tags:[]}
  ],click:()=>clicks++});
  const result = await saveXhsDraft(page, draft, []);
  assert.equal(result.ok, true);
  assert.equal(clicks, 1);
  assert.equal(result.details.draftId, '001');
  assert.match(result.details.draftEditUrl, /draftId=001/);
  assert.deepEqual(result.details.imageSources, [PHOTO]);
  assert.equal(result.details.savedContent.body, edited);
});

test('XHS article mode rejects a photo receipt even with the same title and body', async () => {
  const articleDraft = { platform:'xhs', title:draft.title, body:draft.body, imageIds:[], topics:[] };
  const result = await verifyXhsReopenedDraft(
    xhsPage({ creationType:'article', title:articleDraft.title, body:articleDraft.body }),
    articleDraft,
    [],
    {
      draftId:'001',
      draftEditUrl:'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image&draftId=001',
      imageSources:[PHOTO],
      savedReceiptCreationType:'photo'
    }
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, 'reopen_mismatch');
  assert.equal(result.details.creationType, 'article');
  assert.equal(result.details.identityMismatch, true);
});

test('XHS article mode does not mark content-only matches as verified when save is unverified', async () => {
  const articleDraft = { platform:'xhs', title:draft.title, body:draft.body, imageIds:[], topics:[] };
  const result = await verifyXhsReopenedDraft(
    xhsPage({ creationType:'article', title:articleDraft.title, body:articleDraft.body }),
    articleDraft,
    [],
    { creationType:'article' }
  );
  assert.equal(result.ok, false);
  assert.notEqual(result.status, 'reopen_verified');
  assert.equal(result.status, 'article_reopen_unverified');
  assert.equal(result.details.creationType, 'article');
  assert.equal(result.details.titleMatch, true);
  assert.equal(result.details.bodyMatch, true);
  assert.equal(result.details.identityMatch, false);
});
