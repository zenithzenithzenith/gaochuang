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

  const res = await verifyCsdnReopenedDraft(page.wc, draft, [COVER_IMAGE, TIMELINE_IMAGE]);

  assert.equal(res.ok, false);
  assert.equal(res.status, 'reopen_mismatch');
  assert.equal(res.details.titleMatch, true);
  assert.equal(res.details.bodyMatch, true);
  assert.equal(res.details.imageMatch, false);
  assert.equal(res.details.expectedImgCount, 2);
  assert.equal(res.details.markdownImageLinksCount, 0);
});

test('重开核对：标题、正文首段与全部配图都在时通过 reopen_verified', async () => {
  const draft = makeDraft({ imageIds: [COVER_IMAGE.id, TIMELINE_IMAGE.id] });
  const mdText = `${draft.body}\n\n![封面](https://img.example.invalid/cover.png)\n![时间线](https://img.example.invalid/timeline.png)`;
  const page = createCsdnPage({ url: REOPEN_URL, title: draft.title, mdText });

  const res = await verifyCsdnReopenedDraft(page.wc, draft, [COVER_IMAGE, TIMELINE_IMAGE]);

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

// —— 4. 已知缺陷（复现 + 期望，暂不修生产实现） ——

test.todo(
  'C23 保存回执误报：页面 URL 本来就带 ?articleId=7001、点击「保存草稿」后没有新增回执（无「文章已保存」、URL 未变），' +
    '生产 saveCsdnDraft 仍返回 ok:true / status:"draft_saved"，message 声称「已分配 articleId」。' +
    '复现：createCsdnPage({ url: REOPEN_URL, buttons: [{label:"保存草稿"}] })，保存按钮不做任何事。' +
    '测量结果：ok=true、status=draft_saved、details.saveStatusText=""、details.url 含旧 articleId。' +
    '期望：区分「本次点击产生的新回执」与「页面原有 articleId」，无新回执时 ok:false（或 status:"draft_unverified" 且不宣称已分配 articleId）。'
);

test.todo(
  'C24 重开核对误报：正文只保留首个片段（后续段落全部丢失）时，生产 verifyCsdnReopenedDraft 只检查首个有效行是否出现，' +
    '仍返回 ok:true / status:"reopen_verified"。' +
    '复现：draft.body 含「## 本次更新」与后续段落，页面 mdText 仅为「## 本次更新」，标题一致、无图片期望。' +
    '测量结果：details.bodyMatch=true、ok=true。' +
    '期望：按段落/整篇长度核对正文完整性（或至少比较结尾标记），只保留首段时应 ok:false / status:"reopen_mismatch"。'
);
