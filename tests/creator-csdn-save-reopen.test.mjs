// 补充批：CSDN 草稿保存与重开核对的离线回归。
//
// 直接执行编译后的生产 saveCsdnDraft / verifyCsdnReopenedDraft
// （dist-electron/main/adapters/csdn.js）。生产脚本被原样交给
// tests/fixtures/creator/fake-webcontents-csdn.mjs 的 node:vm 最小 DOM 执行，
// 测试不复制选择器、不另写保存逻辑，也不排队请求任何真实页面或模型。

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { saveCsdnDraft, verifyCsdnReopenedDraft } from '../dist-electron/main/adapters/csdn.js';
import { createCsdnPage } from './fixtures/creator/fake-webcontents-csdn.mjs';

const ASSETS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'creator', 'assets');

const COVER_IMAGE = {
  id: 'img_cover',
  name: 'fixture-cover.png',
  path: path.join(ASSETS_DIR, 'fixture-cover.png'),
  sizeBytes: 68
};
const TIMELINE_IMAGE = {
  id: 'img_timeline',
  name: 'fixture-timeline.png',
  path: path.join(ASSETS_DIR, 'fixture-timeline.png'),
  sizeBytes: 68
};

const EDITOR_URL = 'https://editor.csdn.net/md/';
const REOPEN_URL = 'https://editor.csdn.net/md/?articleId=7001';

function makeDraft(overrides = {}) {
  return {
    platform: 'csdn',
    title: '雾海手记 v3.2.0 发布说明',
    body:
      '## 本次更新\n\n' +
      '修复了草稿重开时只保留首个片段的问题，正文后续段落不再丢失。\n\n' +
      '### 校验\n\n' +
      '运行 `npm run fixture:check`，确认当前构建仅支持 Windows x64。',
    topics: [],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: '',
    ...overrides
  };
}

function savingPage(extra = {}) {
  const { onClick, ...rest } = extra;
  return createCsdnPage({
    url: EDITOR_URL,
    buttons: [{ label: '发布文章' }, { label: '保存草稿' }],
    ...rest,
    onClick: (node, state) => {
      state.saveStatusText = '文章已保存';
      onClick?.(node, state);
    }
  });
}

// —— 1. 登录失效 / 找不到草稿按钮：可解释失败，且绝不点任何按钮 ——

test('CSDN 登录失效时 saveCsdnDraft 直接返回可解释失败，按钮点击次数为 0', async () => {
  const page = createCsdnPage({
    url: 'https://passport.csdn.net/login?code=app',
    buttons: [{ label: '保存草稿' }]
  });

  const res = await saveCsdnDraft(page.wc, makeDraft());

  assert.equal(res.ok, false);
  assert.equal(res.status, 'login_required');
  assert.equal(res.platform, 'csdn');
  assert.match(res.message, /登录/);
  assert.equal(page.clicks.length, 0, '登录页不得点击任何按钮');
  assert.equal(page.scripts.length, 1, '只做一次 DOM 快照就应短路返回');
});

test('只有「发布」或「保存草稿并发布」时返回 save_button_missing，且点击次数为 0', async () => {
  const page = createCsdnPage({
    url: REOPEN_URL,
    buttons: [{ label: '发布文章' }, { label: '保存草稿并发布' }]
  });

  const res = await saveCsdnDraft(page.wc, makeDraft());

  assert.equal(res.ok, false);
  assert.equal(res.status, 'save_button_missing');
  assert.match(res.message, /手动点击「保存草稿」/);
  assert.match(res.message, /绝不点发布文章/, '失败提示必须包含「绝不点发布」');
  assert.ok(res.manualSteps.length > 0, '失败时要给出手工保存步骤');
  assert.equal(page.clicks.length, 0, '带「发布」字样的按钮一个都不能点');
});

test('存在明确「保存草稿」时只点它一次，并以保存回执（而非旧 articleId）确认', async () => {
  const page = createCsdnPage({
    url: EDITOR_URL, // 没有 articleId，确认只能来自点击后出现的「文章已保存」
    buttons: [
      { label: '发布文章' },
      { label: '保存草稿并发布' },
      { label: '保存草稿' }
    ],
    onClick: (_node, state) => {
      state.saveStatusText = '文章已保存';
    }
  });

  const res = await saveCsdnDraft(page.wc, makeDraft());

  assert.equal(res.ok, true);
  assert.equal(res.status, 'draft_saved');
  assert.equal(page.clicks.length, 1, '只允许点一次「保存草稿」');
  assert.equal(page.clicks[0].label, '保存草稿');
  assert.match(res.message, /文章已保存/);
  assert.equal(res.details.saveStatusText, '文章已保存');
  assert.equal(res.details.confirmReason, 'new_status_text');
  assert.equal(res.details.articleIdBefore, '');
  assert.equal(res.details.articleIdAfter, '');
  assert.equal(res.details.url, EDITOR_URL);
});

// —— 2. 网页里手改了正文再点存草稿：保留网页当前内容，不重填 / 不重新生成 / 不发布 ——

test('网页里手改正文后保存：按钮收到的是网页当前正文，保存流程不重填、不重新生成、不发布', async () => {
  const editedTitle = '用户手改的标题（网页内）';
  const editedBody = '第一段只在网页里改过。\n\n第二段是用户新增的，左侧稿件里没有。';
  const page = savingPage({
    title: editedTitle,
    mdText: editedBody
  });
  const draft = makeDraft(); // 左侧稿件与网页内容完全不同

  const res = await saveCsdnDraft(page.wc, draft);

  assert.equal(res.ok, true);
  assert.equal(res.status, 'draft_saved');

  // 按钮实际收到的内容
  assert.equal(page.clicks.length, 1);
  assert.equal(page.clicks[0].label, '保存草稿');
  assert.equal(page.clicks[0].mdText, editedBody, '保存按钮生效时正文必须是网页当前正文');
  assert.equal(page.clicks[0].title, editedTitle);
  assert.deepEqual(res.details.savedContent, {
    title: editedTitle, body: editedBody, imageIds: draft.imageIds
  });

  // 保存后页面未被左侧稿件覆盖
  assert.equal(page.state.mdText, editedBody, '保存流程不得重填正文');
  assert.equal(page.state.title, editedTitle, '保存流程不得重填标题');

  // 没有任何脚本把左侧草稿写回页面（重填 / 重新生成都会带上这段文本）
  const executed = page.scripts.map((entry) => entry.code).join('\n');
  assert.equal(executed.includes('修复了草稿重开时只保留首个片段的问题'), false);
  assert.equal(executed.includes(draft.title), false);
  assert.ok(page.scripts.length <= 3, `保存流程只应有「快照 → 点击 → 保存后快照」，实际 ${page.scripts.length} 次脚本`);

  // 不发布
  assert.deepEqual(page.clicks.map((click) => click.label), ['保存草稿']);
});

// —— 3. 重开核对：真实不匹配要报错 ——

test('重开核对：标题不同即 reopen_mismatch，正文与图片各自给出结论', async () => {
  const draft = makeDraft();
  const page = createCsdnPage({
    url: REOPEN_URL,
    title: '完全不同的标题',
    mdText: draft.body
  });

  const res = await verifyCsdnReopenedDraft(page.wc, draft, []);

  assert.equal(res.ok, false);
  assert.equal(res.status, 'reopen_mismatch');
  assert.equal(res.details.titleMatch, false);
  assert.equal(res.details.bodyMatch, true);
  assert.equal(res.details.imageMatch, true);
  assert.equal(res.details.actualTitle, '完全不同的标题');
  assert.match(res.message, /标题/);
});

test('重开核对：应有配图但页面上没有外链/预览图时报图片不匹配', async () => {
  const draft = makeDraft({ imageIds: [COVER_IMAGE.id, TIMELINE_IMAGE.id] });
  const page = createCsdnPage({
    url: REOPEN_URL,
    title: draft.title,
    mdText: draft.body,
    images: [] // 没有加载成功的正文图
  });

  const res = await verifyCsdnReopenedDraft(page.wc, draft, [COVER_IMAGE, TIMELINE_IMAGE], {draftId:'7001',imageSources:['https://img.example.invalid/cover.png','https://img.example.invalid/timeline.png']});

  assert.equal(res.ok, false);
  assert.equal(res.status, 'reopen_mismatch');
  assert.equal(res.details.titleMatch, true);
  assert.equal(res.details.bodyMatch, true);
  assert.equal(res.details.imageMatch, false);
  assert.equal(res.details.expectedImgCount, 2);
  assert.equal(res.details.markdownImageLinksCount, 0);
});

test('重开核对：标题、正文与全部配图都在时通过 reopen_verified', async () => {
  const draft = makeDraft({ imageIds: [COVER_IMAGE.id, TIMELINE_IMAGE.id] });
  const mdText = `${draft.body}\n\n![封面](https://img.example.invalid/cover.png)\n![时间线](https://img.example.invalid/timeline.png)`;
  const page = createCsdnPage({ url: REOPEN_URL, title: draft.title, mdText });

  const res = await verifyCsdnReopenedDraft(page.wc, draft, [COVER_IMAGE, TIMELINE_IMAGE], {draftId:'7001',imageSources:['https://img.example.invalid/cover.png','https://img.example.invalid/timeline.png']});

  assert.equal(res.ok, true);
  assert.equal(res.status, 'reopen_verified');
  assert.equal(res.details.markdownImageLinksCount, 2);
});

test('重开核对：不在编辑页（草稿箱列表）时返回 not_in_editor 并给出手工步骤', async () => {
  const page = createCsdnPage({
    url: 'https://mp.csdn.net/mp_blog/manage/article',
    editorReady: false
  });

  const res = await verifyCsdnReopenedDraft(page.wc, makeDraft(), []);

  assert.equal(res.ok, false);
  assert.equal(res.status, 'not_in_editor');
  assert.ok(res.manualSteps.length > 0);
});

// —— 4. C23：保存回执必须来自「本次点击」 ——

// 无回执的场景不需要真等 7 秒：生产新增可选的 confirmTimeoutMs / pollIntervalMs，
// 现有调用（只传 wc, draft）行为不变。
const FAST_UNCONFIRMED = { confirmTimeoutMs: 300, pollIntervalMs: 50 };

test('C23 旧 articleId 不构成本次回执：点击后 URL 未变且无新提示 → draft_unverified，不宣称已分配', async () => {
  const page = createCsdnPage({
    url: REOPEN_URL, // 页面本来就带 articleId=7001
    buttons: [{ label: '发布文章' }, { label: '保存草稿' }]
  });

  const res = await saveCsdnDraft(page.wc, makeDraft(), FAST_UNCONFIRMED);

  assert.equal(res.ok, false, '旧 articleId 不能让本次保存判成功');
  assert.equal(res.status, 'draft_unverified');
  assert.equal(res.details.confirmReason, 'none');
  assert.equal(res.details.articleIdBefore, '7001');
  assert.equal(res.details.articleIdAfter, '7001');
  assert.equal(res.details.saveStatusText, '');
  assert.equal(res.details.previousSaveStatusText, '');
  assert.equal(/已分配 articleId/.test(res.message), false, '未核实不得宣称已分配 articleId');
  assert.equal(/保存已确认/.test(res.message), false);
  assert.match(res.message, /未核实/);
  assert.ok(res.manualSteps.length > 0, '未核实要给出手工核对步骤');

  // 仍然只点一次明确的草稿动作，没点「发布文章」
  assert.deepEqual(page.clicks.map((c) => c.label), ['保存草稿']);
});

test('C23 点击前残留的成功提示不构成本次回执：提示文本未变化 → draft_unverified', async () => {
  const page = createCsdnPage({
    url: EDITOR_URL,
    buttons: [{ label: '保存草稿' }],
    saveStatusText: '文章已保存' // 上一次保存留下的静态提示
  });

  const res = await saveCsdnDraft(page.wc, makeDraft(), FAST_UNCONFIRMED);

  assert.equal(res.ok, false);
  assert.equal(res.status, 'draft_unverified');
  assert.equal(res.details.confirmReason, 'none');
  assert.equal(res.details.previousSaveStatusText, '文章已保存');
  assert.equal(res.details.saveStatusText, '文章已保存');
  assert.equal(/已分配 articleId/.test(res.message), false);
  assert.equal(page.clicks.length, 1);
});

test('C23 点击后首次分配 articleId（无提示）→ draft_saved，confirmReason=article_id_assigned', async () => {
  const page = createCsdnPage({
    url: EDITOR_URL,
    buttons: [{ label: '保存草稿' }],
    onClick: (_node, state) => {
      state.url = 'https://editor.csdn.net/md/?articleId=7002';
    }
  });

  const res = await saveCsdnDraft(page.wc, makeDraft(), { confirmTimeoutMs: 1000, pollIntervalMs: 50 });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'draft_saved');
  assert.equal(res.details.confirmReason, 'article_id_assigned');
  assert.equal(res.details.articleIdBefore, '');
  assert.equal(res.details.articleIdAfter, '7002');
  assert.match(res.message, /本次分配 articleId 7002/);
  assert.equal(page.clicks.length, 1);
});

// —— 5. C24：按完整 Markdown 核对正文 ——

function verifyPage(draft, mdText, extra = {}) {
  return createCsdnPage({ url: REOPEN_URL, title: draft.title, mdText, ...extra });
}

test('C24 整篇核对：CRLF、行尾空白与适配器上传配图的 Markdown 差异不影响通过', async () => {
  const draft = makeDraft({
    body: '第一段：发布说明。\r\n\r\n第二段：修复草稿重开丢段的问题。   \r\n\r\n### 校验\r\n\r\n运行 `npm run fixture:check`。  '
  });
  // 页面里的正文：LF 换行、尾部多一个空行，CSDN 上传配图后追加的图片外链
  const mdText = `${draft.body.replace(/\r\n/g, '\n')}\n\n![cover](https://img.example.invalid/cover.png)\n![timeline](https://img.example.invalid/timeline.png)`;

  const res = await verifyCsdnReopenedDraft(verifyPage(draft, mdText).wc, draft, [], {draftId:'7001',imageSources:['https://img.example.invalid/cover.png','https://img.example.invalid/timeline.png']});

  assert.equal(res.ok, true);
  assert.equal(res.status, 'reopen_verified');
  assert.equal(res.details.bodyMatch, true);
  assert.equal(res.details.titleMatch, true);
});

test('C24 围栏代码块里的 Markdown 图片语法不被抹掉：代码块丢失时必须报不匹配', async () => {
  const draft = makeDraft({
    body:
      '正文开头。\n\n' +
      '```md\n' +
      '![示例](https://example.invalid/in-code.png)\n' +
      '```\n\n' +
      '正文结尾。'
  });
  const intact = verifyPage(draft, `${draft.body}\n\n![cover](https://img.example.invalid/cover.png)`);
  const broken = verifyPage(draft, '正文开头。\n\n正文结尾。');

  const okRes = await verifyCsdnReopenedDraft(intact.wc, draft, [], {draftId:'7001',imageSources:['https://img.example.invalid/cover.png']});
  const badRes = await verifyCsdnReopenedDraft(broken.wc, draft, []);

  assert.equal(okRes.ok, true, '代码块原样保留时应通过（上传配图的外链可忽略）');
  assert.equal(okRes.details.bodyMatch, true);
  assert.equal(badRes.ok, false, '代码块被删掉属于正文缺失，不得通过');
  assert.equal(badRes.status, 'reopen_mismatch');
  assert.equal(badRes.details.bodyMatch, false);
});

test('C24 只剩首个片段：后续段落全部丢失时报 reopen_mismatch', async () => {
  const draft = makeDraft();
  const res = await verifyCsdnReopenedDraft(verifyPage(draft, '## 本次更新').wc, draft, []);

  assert.equal(res.ok, false);
  assert.equal(res.status, 'reopen_mismatch');
  assert.equal(res.details.bodyMatch, false);
  assert.equal(res.details.titleMatch, true);
  assert.ok(res.details.actualBodyChars < res.details.expectedBodyChars);
  assert.match(res.message, /正文/);
});

test('C24 中段被改：只改中间一段也报 reopen_mismatch', async () => {
  const draft = makeDraft();
  const tampered = draft.body.replace(
    '修复了草稿重开时只保留首个片段的问题，正文后续段落不再丢失。',
    '这一段在网页里被换成了完全不同的内容。'
  );

  const res = await verifyCsdnReopenedDraft(verifyPage(draft, tampered).wc, draft, []);

  assert.equal(res.ok, false);
  assert.equal(res.status, 'reopen_mismatch');
  assert.equal(res.details.bodyMatch, false);
  assert.equal(res.details.titleMatch, true);
});

test('C24 网页手改过正文时，宿主必须把该版作为待核稿传入：传原稿不匹配、传手改版通过', async () => {
  const original = makeDraft();
  const edited = makeDraft({
    body: '网页里手改后的正文。\n\n这是右侧编辑器里的最终内容，与左侧原稿不同。'
  });
  const page = verifyPage(edited, edited.body);

  const withOriginal = await verifyCsdnReopenedDraft(page.wc, original, []);
  const withEdited = await verifyCsdnReopenedDraft(page.wc, edited, [], {draftId:'7001'});

  assert.equal(withOriginal.ok, false, '拿原稿核对网页手改版必须报差异');
  assert.equal(withOriginal.details.bodyMatch, false);
  assert.equal(withEdited.ok, true, '宿主传入最终待核稿（网页手改版）时通过');
  assert.equal(withEdited.details.bodyMatch, true);
});


test('CSDN same title and body with a different save-receipt ID cannot verify', async () => {
  const draft = makeDraft();
  const page = verifyPage(draft, draft.body, {url:'https://editor.csdn.net/md/?articleId=7002'});
  const result = await verifyCsdnReopenedDraft(page.wc, draft, [], {draftEditUrl: REOPEN_URL});
  assert.equal(result.ok, false);
  assert.equal(result.status, 'reopen_mismatch');
  assert.equal(result.details.titleMatch, true);
  assert.equal(result.details.bodyMatch, true);
  assert.equal(result.details.identityMismatch, true);
});

test('CSDN complete text with a missing save receipt is distinguished from identity verification', async () => {
  const draft = makeDraft();
  const result = await verifyCsdnReopenedDraft(verifyPage(draft, draft.body).wc, draft, []);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'reopen_content_only');
  assert.equal(result.details.bodyMatch, true);
  assert.equal(result.details.identityMatch, false);
});

test('CSDN refuses a replacement photo with identical count and rejects lost Markdown indentation', async () => {
  const draft = makeDraft({ body:'    echo literal\n\n下一段', imageIds: [COVER_IMAGE.id] });
  const refs = ['https://img.example.invalid/cover.png'];
  const expected = { draftId:'7001', imageSources: refs };
  const changed = await verifyCsdnReopenedDraft(
    verifyPage(draft, draft.body + '\n\n![](https://img.example.invalid/replaced.png)').wc, draft, [COVER_IMAGE], expected
  );
  assert.equal(changed.ok, false);
  assert.equal(changed.details.imageIdentityMatch, false);
  const indentation = await verifyCsdnReopenedDraft(
    verifyPage(draft, draft.body.trimStart() + '\n\n![](' + refs[0] + ')').wc, draft, [COVER_IMAGE], expected
  );
  assert.equal(indentation.ok, false);
  assert.equal(indentation.details.bodyMatch, false);
});
