// B 站投稿页适配器离线测试：无 Electron、无网络、无真实账号。
// 证据说明：DOM 选择器与页面文案均为「模拟」；唯一真实页面证据是官方 URL 访问返回的
// 「创作中心 - 哔哩哔哩弹幕视频网 / 账号未登录」，详见本文件的离线断言与测试夹具。

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import {
  BILIBILI_DRAFTBOX_URL,
  BILIBILI_LOCAL_LIMITS,
  BILIBILI_MANUAL_FIELDS,
  BILIBILI_SELECTOR_EVIDENCE,
  BILIBILI_UPLOAD_URL,
  bilibiliAdapter,
  fillBilibiliDraft,
  inspectBilibiliPage,
  saveBilibiliDraft,
  validateBilibiliDraft,
  verifyBilibiliReopenedDraft
} from '../dist-electron/main/adapters/bilibili.js';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';

const FAST_OPTS = { pollIntervalMs: 10, uploadTimeoutMs: 1200, requiredStablePolls: 2 };
/** 离线钩子通过 WebVideoFillOptions.attachFiles 注入，代替真实 CDP 文件选择。 */
const optsFor = (page, extra = {}) => ({
  ...FAST_OPTS,
  attachFiles: (selector, files, pickLast) => page.wc.attachFiles(selector, files, pickLast),
  ...extra
});

/* ---------------- 1. 结构性契约与保守校验 ---------------- */

test('bilibiliAdapter 表面形状与官方 URL、模拟证据标记', () => {
  assert.equal(bilibiliAdapter.platform, 'bilibili');
  assert.equal(bilibiliAdapter.uploadUrl, BILIBILI_UPLOAD_URL);
  assert.equal(bilibiliAdapter.draftBoxUrl, BILIBILI_DRAFTBOX_URL);
  for (const fn of ['snapshotDom', 'inspectPage', 'fillDraft', 'saveDraft', 'verifyReopenedDraft']) {
    assert.equal(typeof bilibiliAdapter[fn], 'function', `${fn} 必须存在`);
  }
  assert.equal(BILIBILI_SELECTOR_EVIDENCE, 'simulated');
  assert.deepEqual([...BILIBILI_MANUAL_FIELDS], ['分区', '原创/转载声明', '发布确认']);
  assert.match(BILIBILI_UPLOAD_URL, /^https:\/\/member\.bilibili\.com\/platform\/upload\/video\/frame$/);
});

test('保守本地上限校验不冒充官方规则，并保留人工确认提醒', () => {
  assert.equal(BILIBILI_LOCAL_LIMITS.maxTitleChars, 80);
  assert.equal(BILIBILI_LOCAL_LIMITS.maxBodyChars, 2000);
  assert.equal(BILIBILI_LOCAL_LIMITS.maxTags, 10);
  assert.equal(BILIBILI_LOCAL_LIMITS.maxTagChars, 20);

  const ok = validateBilibiliDraft(
    { title: 'B 站本地草稿', body: '一段合规简介', topics: ['效率工具', '视频创作'] },
    { videoPath: 'C:\\demo.mp4', coverPath: 'C:\\cover.png' }
  );
  assert.equal(ok.valid, true, ok.errors.join('；'));
  assert.ok(ok.warnings.some((w) => w.includes('分区')));

  const emptyTitle = validateBilibiliDraft({ title: '', body: 'x', topics: [] }, { videoPath: 'a.mp4' });
  assert.equal(emptyTitle.valid, false);
  assert.match(emptyTitle.errors[0], /标题不能为空/);

  const tooLongTitle = validateBilibiliDraft(
    { title: '标'.repeat(81), body: 'x', topics: [] },
    { videoPath: 'a.mp4' }
  );
  assert.equal(tooLongTitle.valid, false);
  assert.match(tooLongTitle.errors[0], /80/);

  const tooManyTags = validateBilibiliDraft(
    { title: 'ok', body: 'x', topics: Array.from({ length: 11 }, (_, i) => `标签${i + 1}`) },
    { videoPath: 'a.mp4' }
  );
  assert.equal(tooManyTags.valid, false);
  assert.match(tooManyTags.errors[0], /10 个/);

  const missingVideo = validateBilibiliDraft({ title: 'ok', body: 'x', topics: [] }, {});
  assert.equal(missingVideo.valid, false);
  assert.match(missingVideo.errors[0], /绑定本地视频/);
});

test('无效稿件零 DOM 副作用，失败时仍给出回退步骤', async () => {
  const stubWc = {
    isDestroyed: () => false,
    getURL: () => BILIBILI_UPLOAD_URL,
    executeJavaScript: async () => {
      throw new Error('SHOULD_NOT_BE_CALLED_ON_INVALID_DRAFT');
    },
    loadURL: async () => {
      throw new Error('SHOULD_NOT_BE_CALLED_ON_INVALID_DRAFT');
    }
  };
  const res = await bilibiliAdapter.fillDraft(
    stubWc,
    { title: '', body: '', topics: [], imageIds: [], updatedAt: new Date().toISOString() },
    { videoAssetId: null, videoPath: null },
    FAST_OPTS
  );
  assert.equal(res.ok, false);
  assert.equal(res.platform, 'bilibili');
  assert.equal(res.status, 'invalid_draft');
  assert.ok(res.manualSteps && res.manualSteps.length > 0);
});

/* ---------------- 2. 模拟 DOM（仅用于离线驱动适配器脚本） ---------------- */

const TOKEN_RE = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([^\]]+)\]/g;

function parseCompound(source) {
  const result = { tag: null, id: null, classes: [], attrs: [] };
  TOKEN_RE.lastIndex = 0;
  for (const m of source.matchAll(TOKEN_RE)) {
    if (m[1]) result.tag = m[1].toLowerCase();
    else if (m[2]) result.id = m[2];
    else if (m[3]) result.classes.push(m[3]);
    else if (m[4]) {
      const attr = m[4].match(/^([\w-]+)\s*(\*?=|\^=)?\s*(?:["']([^"']*)["'])?$/);
      if (attr) result.attrs.push({ name: attr[1], op: attr[2] || null, value: attr[3] ?? null });
    }
  }
  return result;
}

function matchesCompound(el, compound) {
  if (!el || el.tagName === '#ROOT') return false;
  if (compound.tag && el.tagName.toLowerCase() !== compound.tag) return false;
  if (compound.id && el.id !== compound.id) return false;
  const classes = (el.attrs.class || '').split(/\s+/).filter(Boolean);
  if (!compound.classes.every((c) => classes.includes(c))) return false;
  for (const attr of compound.attrs) {
    const has = Object.prototype.hasOwnProperty.call(el.attrs, attr.name);
    const value = has ? String(el.attrs[attr.name]) : null;
    if (!attr.op) {
      if (!has) return false;
    } else if (attr.op === '=' && value !== attr.value) return false;
    else if (attr.op === '*=' && (value === null || !value.includes(attr.value))) return false;
    else if (attr.op === '^=' && (value === null || !value.startsWith(attr.value))) return false;
  }
  return true;
}

function matchesChain(el, chain) {
  if (!chain.length || !matchesCompound(el, chain[chain.length - 1])) return false;
  let current = el.parentElement;
  for (let i = chain.length - 2; i >= 0; i -= 1) {
    while (current && !matchesCompound(current, chain[i])) current = current.parentElement;
    if (!current) return false;
    current = current.parentElement;
  }
  return true;
}

function parseSelectorList(selector) {
  return String(selector)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.split(/\s+/).filter(Boolean).map(parseCompound));
}

function walk(root, out = []) {
  for (const child of root.children) {
    out.push(child);
    walk(child, out);
  }
  return out;
}

let nodeSeq = 1;

function createElement(tag, spec = {}) {
  const attrs = { ...(spec.attrs || {}) };
  let text = spec.text ?? '';
  let value = spec.value ?? '';
  const el = {
    __nodeId: nodeSeq++,
    tagName: tag.toUpperCase(),
    attrs,
    children: [],
    parentElement: null,
    isConnected: true,
    disabled: Boolean(spec.disabled),
    rect: spec.rect ?? { width: 140, height: 36 },
    style: { display: spec.display ?? 'block', visibility: 'visible', opacity: '1' },
    get className() {
      return attrs.class || '';
    },
    set className(v) {
      attrs.class = String(v);
    },
    get id() {
      return attrs.id || '';
    },
    get innerText() {
      return typeof spec.getText === 'function' ? spec.getText() : text;
    },
    set innerText(v) {
      text = String(v ?? '');
      spec.setText?.(text);
    },
    get textContent() {
      return this.innerText;
    },
    set textContent(v) {
      this.innerText = v;
    },
    get value() {
      return typeof spec.getValue === 'function' ? spec.getValue() : value;
    },
    set value(v) {
      value = String(v ?? '');
      spec.setValue?.(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? String(attrs[name]) : null;
    },
    setAttribute(name, v) {
      attrs[name] = String(v);
      spec.onSetAttribute?.(name, String(v));
    },
    getBoundingClientRect() {
      const { width, height } = this.style.display === 'none' ? { width: 0, height: 0 } : this.rect;
      return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 };
    },
    focus() {
      spec.onFocus?.(el);
    },
    click() {
      spec.onClick?.(el);
    },
    dispatchEvent(ev) {
      spec.onEvent?.(ev, el);
      return true;
    },
    appendChild(child) {
      child.parentElement = el;
      child.isConnected = el.isConnected;
      el.children.push(child);
      return child;
    },
    querySelectorAll(selector) {
      const chains = parseSelectorList(selector);
      return walk(el).filter((node) => chains.some((chain) => matchesChain(node, chain)));
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  };
  return el;
}

/** 模拟 B 站登录后投稿编辑页；选择器与文案均为模拟证据。 */
function createBilibiliPage(opts = {}) {
  const state = {
    url: opts.url ?? BILIBILI_UPLOAD_URL,
    loginRequired: Boolean(opts.loginRequired),
    manualVerification: Boolean(opts.manualVerification),
    layoutBroken: Boolean(opts.layoutBroken),
    uploadWillFail: Boolean(opts.uploadWillFail),
    uploadPollsBeforeComplete: opts.uploadPollsBeforeComplete ?? 1,
    noTagInput: Boolean(opts.noTagInput),
    draftButtonLabel: opts.draftButtonLabel ?? null,
    titleValue: opts.initialTitle ?? '',
    descriptionValue: opts.initialDescription ?? '',
    tagValue: '',
    tags: [],
    uploadState: opts.initialUploadState ?? 'idle',
    uploadPollCount: 0,
    coverModalOpen: false,
    coverApplied: false,
    draftClickCount: 0,
    publishClickCount: 0,
    clicks: [],
    attachedVideoFiles: [],
    attachedCoverFiles: [],
    decoyValue: opts.initialDecoy ?? '',
    descriptionMissing: Boolean(opts.descriptionMissing),
    pageSwitched: false,
    loadURLCalls: []
  };

  let persistedLastEl = null;
  let persistedActiveEditor = null;
  let persistedTagInput = null;
  let activeElement = null;
  const root = createElement('#ROOT', { rect: { width: 1280, height: 800 } });

  function recordClick(label) {
    const clean = String(label || '').trim();
    state.clicks.push(clean);
    if (/发布|投稿|publish|submit/i.test(clean) && !/草稿/.test(clean)) state.publishClickCount += 1;
  }

  function rebuildDom() {
    root.children.length = 0;
    const bodyText = () => {
      const parts = [];
      if (state.loginRequired) parts.push('账号未登录 扫码登录 密码登录 短信登录');
      if (state.manualVerification) parts.push('为确保是本人操作，请输入验证码完成安全验证');
      if (state.uploadState === 'uploading') parts.push('视频上传中...');
      if (state.uploadState === 'completed') parts.push('上传完成 重新上传');
      if (state.uploadState === 'failed') parts.push('上传失败，请重试');
      return parts.join('\n');
    };
    const body = createElement('body', { rect: { width: 1280, height: 800 }, getText: bodyText });
    root.appendChild(body);

    if (state.loginRequired) return body;

    if (state.pageSwitched) {
      body.appendChild(createElement('div', { text: '稿件管理列表页' }));
      return body;
    }

    if (state.layoutBroken) {
      body.appendChild(createElement('button', { text: '立即投稿', onClick: () => recordClick('立即投稿') }));
      return body;
    }

    const uploadWrap = createElement('div', { attrs: { class: 'bili-upload-wrap' } });
    uploadWrap.appendChild(
      createElement('input', { attrs: { type: 'file', accept: 'video/mp4,video/*', class: 'bili-upload-input' } })
    );
    body.appendChild(uploadWrap);

    if (opts.includeDecoyEditable) {
      const decoyWrap = createElement('div', { attrs: { class: 'activity-banner' } });
      decoyWrap.appendChild(
        createElement('div', {
          attrs: { contenteditable: 'true', 'data-placeholder': '活动备注' },
          getText: () => state.decoyValue,
          setText: (v) => {
            state.decoyValue = v;
          }
        })
      );
      body.appendChild(decoyWrap);
    }

    const titleWrap = createElement('div', { attrs: { class: 'video-title-wrap' } });
    titleWrap.appendChild(
      createElement('input', {
        attrs: { type: 'text', placeholder: '请输入标题' },
        getValue: () => state.titleValue,
        setValue: (v) => {
          state.titleValue = v;
        },
        onFocus: (el) => {
          activeElement = el;
        }
      })
    );
    body.appendChild(titleWrap);

    if (!state.descriptionMissing) {
      const descWrap = createElement('div', { attrs: { class: 'video-desc' } });
      descWrap.appendChild(
        createElement('div', {
          attrs: { contenteditable: 'true', 'data-placeholder': '请输入简介' },
          getText: () => state.descriptionValue,
          setText: (v) => {
            state.descriptionValue = v;
          },
          onFocus: (el) => {
            activeElement = el;
          },
          onClick: (el) => {
            activeElement = el;
          }
        })
      );
      body.appendChild(descWrap);
    }

    if (!state.noTagInput) {
      const tagWrap = createElement('div', { attrs: { class: 'bili-tag-area' } });
      tagWrap.appendChild(
        createElement('input', {
          attrs: { type: 'text', placeholder: '请输入标签，按回车确认' },
          getValue: () => state.tagValue,
          setValue: (v) => {
            state.tagValue = v;
          },
          onFocus: (el) => {
            activeElement = el;
          },
          onEvent: (ev) => {
            if (ev.type !== 'keydown' || ev.key !== 'Enter') return;
            const tag = state.tagValue.trim();
            if (tag && !state.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) state.tags.push(tag);
            state.tagValue = '';
          }
        })
      );
      const tagList = createElement('div', { attrs: { class: 'tag-list' } });
      for (const tag of state.tags) tagList.appendChild(createElement('span', { text: `#${tag}` }));
      tagWrap.appendChild(tagList);
      body.appendChild(tagWrap);
    }

    const preview = createElement('div', {
      attrs: { class: 'preview-wrap' },
      display: state.uploadState === 'completed' ? 'block' : 'none'
    });
    preview.appendChild(
      createElement('video', {
        display: state.uploadState === 'completed' ? 'block' : 'none',
        rect: { width: 320, height: 180 }
      })
    );
    body.appendChild(preview);

    body.appendChild(
      createElement('button', {
        attrs: { class: 'bili-cover-opener' },
        text: '设置封面',
        onClick: () => {
          recordClick('设置封面');
          state.coverModalOpen = true;
        }
      })
    );

    if (state.coverModalOpen) {
      const modal = createElement('div', { attrs: { class: 'bili-cover-modal' }, rect: { width: 520, height: 420 } });
      modal.appendChild(createElement('input', { attrs: { type: 'file', accept: 'image/png,image/jpeg' } }));
      modal.appendChild(
        createElement('button', {
          text: '确定',
          onClick: () => {
            recordClick('确定');
            state.coverApplied = true;
            state.coverModalOpen = false;
            opts.onCoverConfirm?.(state);
          }
        })
      );
      body.appendChild(modal);
    }

    if (state.draftButtonLabel) {
      body.appendChild(
        createElement('button', {
          text: state.draftButtonLabel,
          onClick: () => {
            state.draftClickCount += 1;
            recordClick(state.draftButtonLabel);
          }
        })
      );
    }

    body.appendChild(
      createElement('button', {
        text: '立即投稿',
        disabled: state.uploadState !== 'completed',
        attrs: state.uploadState === 'completed' ? {} : { 'aria-disabled': 'true' },
        onClick: () => recordClick('立即投稿')
      })
    );
    return body;
  }

  const wc = {
    getURL: () => state.url,
    isDestroyed: () => false,
    async loadURL(next) {
      state.loadURLCalls.push(next);
      state.url = next;
    },
    async executeJavaScript(code) {
      if (state.uploadState === 'uploading' && String(code).includes('uploadState')) {
        state.uploadPollCount += 1;
        if (state.uploadPollCount >= state.uploadPollsBeforeComplete) {
          state.uploadState = 'completed';
          opts.onUploadComplete?.(state);
        }
      }
      const body = rebuildDom();
      const doc = {
        body,
        querySelector: (sel) => root.querySelector(sel),
        querySelectorAll: (sel) => root.querySelectorAll(sel),
        createRange: () => ({ selectNodeContents() {} }),
        execCommand(cmd, _ui, val) {
          if (!activeElement) return false;
          if (cmd === 'delete') {
            activeElement.innerText = '';
            return true;
          }
          if (cmd === 'insertText') {
            activeElement.innerText = String(val ?? '');
            return true;
          }
          return false;
        }
      };
      const windowStub = {
        get __gcLastGuardedEl() {
          return persistedLastEl;
        },
        set __gcLastGuardedEl(v) {
          persistedLastEl = v;
        },
        get __gcActiveVideoEditor() {
          return persistedActiveEditor;
        },
        set __gcActiveVideoEditor(v) {
          persistedActiveEditor = v;
        },
        get __gcBiliTagInput() {
          return persistedTagInput;
        },
        set __gcBiliTagInput(v) {
          persistedTagInput = v;
        },
        getSelection: () => ({ removeAllRanges() {}, addRange() {} })
      };
      class FakeEvent {
        constructor(type, init = {}) {
          this.type = type;
          this.bubbles = Boolean(init.bubbles);
        }
      }
      class FakeInputEvent extends FakeEvent {}
      class FakeKeyboardEvent extends FakeEvent {
        constructor(type, init = {}) {
          super(type, init);
          this.key = init.key || '';
        }
      }
      const context = vm.createContext({
        window: windowStub,
        document: doc,
        location: { href: state.url },
        getComputedStyle: (el) => el?.style || { display: 'block', visibility: 'visible', opacity: '1' },
        HTMLInputElement: { prototype: {} },
        HTMLTextAreaElement: { prototype: {} },
        Event: FakeEvent,
        InputEvent: FakeInputEvent,
        KeyboardEvent: FakeKeyboardEvent
      });
      return vm.runInContext(code, context);
    },
    attachFiles: async (selector, files) => {
      rebuildDom();
      if (!root.querySelectorAll(selector).length) return { ok: false, error: `模拟页面未命中选择器 ${selector}` };
      if (state.coverModalOpen || selector.includes('image')) {
        state.attachedCoverFiles.push(...files);
        return { ok: true };
      }
      state.attachedVideoFiles.push(...files);
      state.uploadPollCount = 0;
      state.uploadState = state.uploadWillFail
        ? 'failed'
        : state.uploadPollsBeforeComplete <= 0
          ? 'completed'
          : 'uploading';
      return { ok: true };
    }
  };
  return { wc, state };
}

function makeDraft(overrides = {}) {
  return {
    title: 'B站投稿页适配器离线稿',
    body: '这是一段用于核对标题、简介与标签的本地文案。',
    topics: ['视频创作', '效率工具'],
    imageIds: [],
    videoAssetId: 'note_vid_bili',
    coverAssetId: 'img_cover_bili',
    updatedAt: '2026-12-06T12:00:00.000Z',
    generatedBy: 'manual',
    modelLabel: '手工编辑',
    ...overrides
  };
}

function withMedia(fixtures, extra = {}) {
  return {
    videoAssetId: 'note_vid_bili',
    videoPath: fixtures.videoPath,
    videoName: 'demo-release.mp4',
    coverAssetId: 'img_cover_bili',
    coverPath: fixtures.coverPath,
    coverName: 'demo-cover.png',
    ...extra
  };
}

function assertFallback(result) {
  assert.ok(Array.isArray(result.manualSteps) && result.manualSteps.length > 0, '失败结果必须给出人工回退步骤');
  assert.ok(result.manualSteps.some((s) => s.includes('打开官方投稿页')));
  assert.ok(result.manualSteps.some((s) => s.includes('导出发布包')));
}

/* ---------------- 3. 模拟 DOM 端到端场景 ---------------- */

test('登录后投稿页：填标题/简介/标签、接本地视频与可选封面，零发布点击', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({ uploadPollsBeforeComplete: 1, draftButtonLabel: null });
  const draft = makeDraft();
  const before = JSON.stringify(draft);
  const media = withMedia(fixtures);

  const inspect = await inspectBilibiliPage(page.wc);
  assert.equal(inspect.ok, true);
  assert.equal(inspect.status, 'editor_ready');
  assert.equal(inspect.details.hasTagInput, true);
  assert.equal(inspect.details.hasDraftButton, false);
  assert.equal(inspect.details.selectorEvidence, 'simulated');
  assert.match(inspect.message, /模拟/);

  const res = await fillBilibiliDraft(page.wc, draft, media, optsFor(page));
  assert.equal(res.ok, true, res.message);
  assert.equal(res.status, 'filled_awaiting_confirm');
  assert.equal(res.details.stage, 'filled_awaiting_confirm');
  assert.match(res.message, /已填入，待人工确认/);
  assert.equal(res.details.publishTriggered, false);
  assert.equal(res.details.draftSupported, false);
  assert.deepEqual(res.details.manualFields, ['分区', '原创/转载声明', '发布确认']);
  assert.deepEqual(page.state.attachedVideoFiles, [fixtures.videoPath]);
  assert.deepEqual(page.state.attachedCoverFiles, [fixtures.coverPath]);
  assert.equal(page.state.titleValue, draft.title);
  assert.ok(page.state.descriptionValue.includes(draft.body));
  assert.deepEqual(page.state.tags, draft.topics);
  assert.equal(page.state.coverApplied, true);
  assert.equal(page.state.publishClickCount, 0);
  assert.equal(JSON.stringify(draft), before, '填稿不得改动本地稿件');
});

test('登录受限：识别登录页后停下并提供官方投稿页与导出发布包回退', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({ loginRequired: true });
  const draft = makeDraft();
  const before = JSON.stringify(draft);

  const inspect = await inspectBilibiliPage(page.wc);
  assert.equal(inspect.ok, false);
  assert.equal(inspect.status, 'login_required');

  const res = await fillBilibiliDraft(page.wc, draft, withMedia(fixtures), optsFor(page));
  assert.equal(res.ok, false);
  assert.equal(res.status, 'login_required');
  assert.match(res.message, /本地稿件已保留/);
  assertFallback(res);
  assert.equal(page.state.publishClickCount, 0);
  assert.equal(JSON.stringify(draft), before);
});

test('验证页：停在人工确认，不绕过安全验证', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({ manualVerification: true });
  const res = await fillBilibiliDraft(page.wc, makeDraft(), withMedia(fixtures), optsFor(page));
  assert.equal(res.ok, false);
  assert.equal(res.status, 'manual_verification_required');
  assert.match(res.message, /人工确认|安全验证/);
  assertFallback(res);
  assert.equal(page.state.publishClickCount, 0);
});


test('上传中：无完成回执时返回 upload_in_progress', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({ uploadPollsBeforeComplete: 9999 });
  const res = await fillBilibiliDraft(page.wc, makeDraft(), withMedia(fixtures), optsFor(page, {
    uploadTimeoutMs: 200
  }));
  assert.equal(res.ok, false);
  assert.equal(res.status, 'upload_in_progress');
  assert.equal(res.details.uploadState, 'uploading');
  assert.match(res.message, /仍在上传中/);
  assertFallback(res);
  assert.equal(page.state.publishClickCount, 0);
});


test('上传失败：明确返回 upload_failed 并保留稿件', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({ uploadWillFail: true });
  const draft = makeDraft();
  const before = JSON.stringify(draft);
  const res = await fillBilibiliDraft(page.wc, draft, withMedia(fixtures), optsFor(page));
  assert.equal(res.ok, false);
  assert.equal(res.status, 'upload_failed');
  assert.match(res.message, /上传失败/);
  assertFallback(res);
  assert.equal(page.state.publishClickCount, 0);
  assert.equal(JSON.stringify(draft), before);
});

test('草稿按钮缺失：仅在明确控件存在时才允许存稿', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({ uploadPollsBeforeComplete: 0, draftButtonLabel: null });
  const media = withMedia(fixtures);
  const draft = makeDraft();
  const filled = await fillBilibiliDraft(page.wc, draft, media, optsFor(page));
  assert.equal(filled.ok, true);
  assert.equal(filled.details.draftSupported, false);

  const saved = await saveBilibiliDraft(page.wc, draft, media);
  assert.equal(saved.ok, false);
  assert.equal(saved.status, 'draft_unsupported');
  assert.match(saved.message, /没有明确的存草稿控件/);
  assert.equal(saved.details.draftSupported, false);
  assertFallback(saved);
  assert.equal(page.state.draftClickCount, 0);
  assert.equal(page.state.publishClickCount, 0);
});


test('存草稿→重开核对：分别报告已填入、已保存待复核、重开后已核对；重开不符要报错', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({ uploadPollsBeforeComplete: 0, draftButtonLabel: '存草稿' });
  const draft = makeDraft();
  const media = withMedia(fixtures);

  const filled = await fillBilibiliDraft(page.wc, draft, media, optsFor(page));
  assert.equal(filled.status, 'filled_awaiting_confirm');

  const saved = await saveBilibiliDraft(page.wc, draft, media);
  assert.equal(saved.ok, true);
  assert.equal(saved.status, 'draft_save_requested');
  assert.equal(saved.details.stage, 'draft_save_pending_review');
  assert.match(saved.message, /已保存待复核/);
  assert.equal(page.state.draftClickCount, 1);

  const verified = await verifyBilibiliReopenedDraft(page.wc, draft, media);
  assert.equal(verified.ok, true);
  assert.equal(verified.status, 'reopen_text_verified');
  assert.match(verified.message, /从草稿箱重开后已核对/);
  assert.equal(verified.details.stage, 'reopen_verified');

  const originalTitle = page.state.titleValue;
  page.state.titleValue = '重开后被改掉的标题';
  const mismatch = await verifyBilibiliReopenedDraft(page.wc, draft, media);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 'reopen_mismatch');
  assert.match(mismatch.message, /标题不一致/);
  assertFallback(mismatch);
  page.state.titleValue = originalTitle;

  const originalDesc = page.state.descriptionValue;
  page.state.descriptionValue = `${originalDesc} 被改写的正文`;
  const descMismatch = await verifyBilibiliReopenedDraft(page.wc, draft, media);
  assert.equal(descMismatch.ok, false);
  assert.equal(descMismatch.status, 'reopen_mismatch');
  page.state.descriptionValue = originalDesc;

  // 整个流程（填 → 存 → 核对 → 失败核对）都不得点击任何发布/投稿控件
  assert.equal(page.state.publishClickCount, 0);
  assert.ok(!page.state.clicks.some((label) => /发布|投稿|publish|submit/i.test(label) && !/草稿/.test(label)));
});

test('无独立标签框时回退为简介内话题，仍可核对草稿', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({ uploadPollsBeforeComplete: 0, noTagInput: true });
  const draft = makeDraft();
  const media = withMedia(fixtures);

  const filled = await fillBilibiliDraft(page.wc, draft, media, optsFor(page));
  assert.equal(filled.ok, true, filled.message);
  assert.equal(filled.details.hasTagInput, false);
  for (const tag of draft.topics) assert.ok(page.state.descriptionValue.includes(`#${tag}`));
  const verified = await verifyBilibiliReopenedDraft(page.wc, draft, media);
  assert.equal(verified.ok, true, verified.message);
  assert.equal(page.state.publishClickCount, 0);
});

test('锁定真实可见简介框：忽略前面无关的 contenteditable 区域，保持完整正文', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({
    uploadPollsBeforeComplete: 0,
    includeDecoyEditable: true,
    initialDecoy: '无关可编辑区原有文字'
  });
  const draft = makeDraft({
    body: '第一行简介完整内容\n第二行关键参数说明'
  });

  const res = await fillBilibiliDraft(page.wc, draft, withMedia(fixtures), optsFor(page));
  assert.equal(res.ok, true, res.message);
  assert.equal(res.status, 'filled_awaiting_confirm');
  assert.equal(page.state.decoyValue, '无关可编辑区原有文字', '不得写入前方无关可编辑区');
  assert.equal(page.state.descriptionValue, draft.body);
  assert.equal(page.state.publishClickCount, 0);
});

test('上传与封面后简介截断（即使保留话题后缀）：必须判失败并保留本地稿和媒体', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({
    uploadPollsBeforeComplete: 1,
    noTagInput: true,
    onCoverConfirm: (state) => {
      state.descriptionValue = `${state.descriptionValue.slice(0, 6)} #视频创作 #效率工具`;
    }
  });
  const draft = makeDraft({
    body: '这是一段必须完整保留的长简介正文，不能只写进前六个字就误报成功。'
  });
  const media = withMedia(fixtures);
  const beforeDraft = JSON.stringify(draft);

  const res = await fillBilibiliDraft(page.wc, draft, media, optsFor(page));
  assert.equal(res.ok, false);
  assert.equal(res.status, 'field_verify_failed');
  assert.match(res.message, /简介回读不完整|截断/);
  assert.equal(res.details.localPreserved, true);
  assert.equal(res.details.titleMatch, true);
  assert.equal(res.details.descMatch, false);
  assert.equal(JSON.stringify(draft), beforeDraft);
  assertFallback(res);
  assert.equal(page.state.publishClickCount, 0);
});

test('上传与封面后简介框消失或页面切换重建：不得误报成功', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());

  const vanishedPage = createBilibiliPage({
    uploadPollsBeforeComplete: 1,
    onCoverConfirm: (state) => {
      state.descriptionMissing = true;
    }
  });
  const vanishedRes = await fillBilibiliDraft(vanishedPage.wc, makeDraft(), withMedia(fixtures), optsFor(vanishedPage));
  assert.equal(vanishedRes.ok, false);
  assert.equal(vanishedRes.status, 'editor_changed');
  assert.match(vanishedRes.message, /简介框已消失/);
  assert.equal(vanishedRes.details.localPreserved, true);

  const rebuiltPage = createBilibiliPage({
    uploadPollsBeforeComplete: 1,
    onCoverConfirm: (state) => {
      state.pageSwitched = true;
      state.url = 'https://member.bilibili.com/platform/upload-manager/video';
    }
  });
  const rebuiltRes = await fillBilibiliDraft(rebuiltPage.wc, makeDraft(), withMedia(fixtures), optsFor(rebuiltPage));
  assert.equal(rebuiltRes.ok, false);
  assert.equal(rebuiltRes.status, 'editor_changed');
  assert.equal(rebuiltRes.details.localPreserved, true);
  assert.equal(rebuiltPage.state.publishClickCount, 0);
});

test('最终页缺少上传完成回执：即使标题与简介匹配也不能报成功', async (t) => {
  const fixtures = createTempVideoFixtures();
  t.after(() => fixtures.cleanup());
  const page = createBilibiliPage({
    uploadPollsBeforeComplete: 1,
    onCoverConfirm: (state) => {
      state.uploadState = 'idle';
    }
  });

  const res = await fillBilibiliDraft(page.wc, makeDraft(), withMedia(fixtures), optsFor(page));
  assert.equal(res.ok, false);
  assert.equal(res.status, 'upload_unverified');
  assert.match(res.message, /上传完成回执/);
  assert.equal(res.details.uploadConfirmed, false);
  assert.equal(res.details.localPreserved, true);
  assert.equal(page.state.publishClickCount, 0);
});
