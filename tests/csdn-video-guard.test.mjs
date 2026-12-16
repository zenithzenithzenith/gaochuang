// CSDN 附带视频未接入防误报回归测试：
// 1. applyWorkflowMaterialSelection 对 CSDN 保留选中的 videoAssetId（对齐知乎 / 掘金）
// 2. fillCsdnDraft 在附带 videoAssetId 时正常写入并核对标题与 Markdown 正文，但必须明确返回 ok: false、status: 'manual_video_pending' 与「视频未填入」，不把纯正文写成视频成功
// 3. editorWriteOutcome 对 CSDN manual_video_pending 判为 blocked，防止计入已写入成功
// 4. 无视频纯文字写稿仍正常通过；已有草稿受 existing_content 保护不被覆盖

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { CSDN_EDITOR_URL, fillCsdnDraft } from '../dist-electron/main/adapters/csdn.js';
import { applyWorkflowMaterialSelection } from '../dist-electron/main/creator-orchestrator.js';
import { editorWriteOutcome } from '../dist-electron/shared/creator-prototype.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN_INDEX_PATH = path.join(HERE, '..', 'src', 'main', 'index.ts');

function createCsdnWebContents(opts = {}) {
  const state = {
    url: opts.url ?? CSDN_EDITOR_URL,
    titleValue: opts.initialTitle ?? '',
    mdText: opts.initialMd ?? '',
    focusedTarget: null
  };

  class FakeDiv {}
  class FakeBr {}
  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
    }
  }
  class FakeKeyboardEvent extends FakeEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.key = init.key || '';
    }
  }

  const makeEl = (tag, extra = {}) => ({
    tagName: tag,
    children: [],
    childNodes: [],
    innerText: extra.getText ? extra.getText() : '',
    getBoundingClientRect: () => ({ width: 480, height: 40 }),
    getAttribute: () => '',
    dispatchEvent: () => true,
    ...extra
  });

  const makeNodes = () => {
    const titleEl = {
      tagName: 'INPUT',
      get value() {
        return state.titleValue;
      },
      set value(v) {
        state.titleValue = String(v ?? '');
      },
      focus: () => {
        state.focusedTarget = 'title';
      },
      getBoundingClientRect: () => ({ width: 480, height: 36 }),
      dispatchEvent: () => true
    };
    const mdEl = {
      tagName: 'DIV',
      childNodes: [],
      get innerText() {
        return state.mdText;
      },
      set innerText(v) {
        state.mdText = String(v ?? '');
      },
      focus: () => {
        state.focusedTarget = 'md';
      },
      getBoundingClientRect: () => ({ width: 640, height: 420 }),
      dispatchEvent: () => true
    };
    const doc = {
      body: {
        get innerText() {
          return `${state.titleValue}\n${state.mdText}`;
        }
      },
      querySelector: (sel) => {
        if (sel.includes('article-bar__title')) return titleEl;
        if (sel.includes('.editor__inner')) return mdEl;
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel.split(',').includes('input.article-bar__title')) return [titleEl];
        if (sel === '.editor__inner[contenteditable="true"]') return [mdEl];
        return [];
      },
      get activeElement() { return state.focusedTarget === 'md' ? mdEl : state.focusedTarget === 'title' ? titleEl : null; },
      createRange: () => ({ selectNodeContents() {} })
    };
    return { doc, titleEl, mdEl };
  };

  let attached = false;
  const wc = {
    isDestroyed: () => false,
    getURL: () => state.url,
    async loadURL(nextUrl) {
      state.url = nextUrl;
    },
    debugger: {
      isAttached: () => attached,
      attach: () => {
        attached = true;
      },
      detach: () => {
        attached = false;
      },
      async sendCommand(method, params = {}) {
        if (method === 'Input.dispatchKeyEvent') {
          if (params.type === 'rawKeyDown' && params.key === 'Backspace' && state.focusedTarget === 'md') {
            state.mdText = '';
          }
          return {};
        }
        if (method === 'Input.insertText' && state.focusedTarget === 'md') {
          state.mdText = `${state.mdText}${String(params.text ?? '')}`;
          return {};
        }
        return {};
      }
    },
    async executeJavaScript(code) {
      const { doc } = makeNodes();
      const context = vm.createContext({
        document: doc,
        window: {
          getSelection: () => ({ removeAllRanges() {}, addRange() {} })
        },
        URL,
        location: { href: state.url },
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
        HTMLDivElement: FakeDiv,
        HTMLBRElement: FakeBr,
        HTMLInputElement: { prototype: {} },
        Event: FakeEvent,
        KeyboardEvent: FakeKeyboardEvent,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
      });
      return vm.runInContext(code, context);
    }
  };

  return { wc, state, makeEl };
}

function makeCsdnDraft(overrides = {}) {
  return {
    platform: 'csdn',
    title: 'CSDN 适配器视频状态核对',
    body: '# 标题\n\n第一段说明文字。\n\n```ts\nconst ok = true;\n```',
    topics: ['electron', 'typescript'],
    imageIds: [],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-14T15:00:00.000Z',
    generatedBy: 'manual',
    modelLabel: '手工编辑',
    ...overrides
  };
}

test('工作流选材对 CSDN 保留 videoAssetId，避免静默丢弃视频绑定（对齐知乎/掘金）', () => {
  const materials = [
    { id: 'note_vid_1', kind: 'video', title: '演示视频.mp4' },
    { id: 'note_img_1', kind: 'image', imageAssetId: 'img_1', title: '截图' }
  ];
  const baseDraft = makeCsdnDraft();
  const csdnSelected = applyWorkflowMaterialSelection('csdn', baseDraft, materials, ['img_1']);
  const zhihuSelected = applyWorkflowMaterialSelection('zhihu', { ...baseDraft, platform: 'zhihu' }, materials, ['img_1']);
  const juejinSelected = applyWorkflowMaterialSelection('juejin', { ...baseDraft, platform: 'juejin' }, materials, ['img_1']);

  assert.equal(csdnSelected.videoAssetId, 'note_vid_1');
  assert.equal(zhihuSelected.videoAssetId, 'note_vid_1');
  assert.equal(juejinSelected.videoAssetId, 'note_vid_1');
  assert.deepEqual(csdnSelected.imageIds, ['img_1']);
});

test('CSDN 附带视频时写入正文但必须明确返回 manual_video_pending 与「视频未填入」，不得误报成功', async () => {
  const { wc, state } = createCsdnWebContents();
  const draft = makeCsdnDraft({ videoAssetId: 'note_vid_1' });

  const res = await fillCsdnDraft(wc, draft, []);
  assert.equal(res.ok, false);
  assert.equal(res.platform, 'csdn');
  assert.equal(res.status, 'manual_video_pending');
  assert.match(res.message, /视频未填入/);
  assert.equal(res.details.titleVerified, true);
  assert.equal(res.details.bodyVerified, true);
  assert.equal(res.details.videoSupported, false);
  assert.equal(res.details.videoInserted, false);
  assert.equal(res.details.videoAssetId, 'note_vid_1');
  assert.equal(state.titleValue, draft.title);
  assert.equal(state.mdText, draft.body);
  assert.equal(editorWriteOutcome(res), 'blocked', '未插入视频不得在工作流中被计入 written');
});

test('CSDN 纯文字（无视频）正常填入且保留代码缩进与空行；已有稿受保护不被覆盖', async () => {
  const blank = createCsdnWebContents();
  const textDraft = makeCsdnDraft({ videoAssetId: null });
  const okRes = await fillCsdnDraft(blank.wc, textDraft, []);
  assert.equal(okRes.ok, true, okRes.message);
  assert.equal(okRes.status, 'filled_verified');
  assert.equal(blank.state.mdText, textDraft.body);
  assert.equal(editorWriteOutcome(okRes), 'written');

  const occupied = createCsdnWebContents({
    initialTitle: '用户原稿标题',
    initialMd: '用户正在编写的 CSDN 未保存内容'
  });
  const guardRes = await fillCsdnDraft(occupied.wc, makeCsdnDraft({ videoAssetId: 'note_vid_1' }), []);
  assert.equal(guardRes.ok, false);
  assert.equal(guardRes.status, 'existing_content');
  assert.equal(occupied.state.titleValue, '用户原稿标题');
  assert.equal(occupied.state.mdText, '用户正在编写的 CSDN 未保存内容');
});

test('主进程 fillEditorPage 对知乎/掘金/CSDN 一致执行视频未插入阻断逻辑', () => {
  const source = fs.readFileSync(MAIN_INDEX_PATH, 'utf8');
  assert.match(source, /payload\.platform === 'zhihu' \|\| payload\.platform === 'juejin' \|\| payload\.platform === 'csdn'/);
  assert.match(source, /视频未填入/);
});
