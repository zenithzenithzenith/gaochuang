// 稀土掘金（juejin）与知乎专栏（zhihu）独立会话网页适配器离线回归测试：
// 覆盖：独立会话分区、导航路由、掘金标题+Markdown（保留代码围栏）填入与同稿重开核对、
// 知乎「写文章」富文本粘贴与标题/段落/链接/代码块核对、格式解析确认不误点发布、
// 登录/验证/页面改版/复杂排版异常回退与发布包导出、本地 AI 生成。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  JUEJIN_DRAFTBOX_URL,
  JUEJIN_EDITOR_URL,
  extractFencedCodeBlocks,
  extractJuejinDraftIdFromUrl,
  extractJuejinUniqueEditUrl,
  fillJuejinDraft,
  inspectJuejinPage,
  saveJuejinDraft,
  verifyJuejinReopenedDraft
} from '../dist-electron/main/adapters/juejin.js';
import {
  ZHIHU_DRAFTBOX_URL,
  ZHIHU_EDITOR_URL,
  evaluateZhihuStructureMatch,
  extractZhihuDraftIdFromUrl,
  extractZhihuUniqueEditUrl,
  fillZhihuDraft,
  inspectZhihuPage,
  saveZhihuDraft,
  verifyZhihuReopenedDraft
} from '../dist-electron/main/adapters/zhihu.js';
import {
  exportArticlePublishBundle,
  renderMarkdownToRichHtml
} from '../dist-electron/main/adapters/article-export.js';
import { classifyWindowOpen } from '../dist-electron/shared/navigation.js';
import { generateLocalDraftForPlatform } from '../dist-electron/main/agent.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN_INDEX_SOURCE = path.join(HERE, '..', 'src', 'main', 'index.ts');

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/* ---------------- 轻量 DOM + WebContents 模拟宿主 ---------------- */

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
  if (compound.tag && compound.tag !== '*' && el.tagName.toLowerCase() !== compound.tag) return false;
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
  let cur = el.parentElement;
  for (let i = chain.length - 2; i >= 0; i -= 1) {
    while (cur && !matchesCompound(cur, chain[i])) cur = cur.parentElement;
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

function parseSelectorList(selector) {
  return String(selector)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => p.split(/\s+/).filter(Boolean).map(parseCompound));
}

function walkTree(root, out = []) {
  for (const child of root.children) {
    out.push(child);
    walkTree(child, out);
  }
  return out;
}

class FakeElement {
  constructor(tagName, attrs = {}, text = '') {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.id = attrs.id || '';
    this.children = [];
    this.parentElement = null;
    this._text = text;
    this.value = attrs.value || '';
    this.listeners = new Map();
    this.visible = true;
    this.clickCount = 0;
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  setAttribute(name, val) {
    this.attrs[name] = String(val);
    if (name === 'id') this.id = String(val);
  }
  get href() {
    return this.attrs.href || '';
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('\n');
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v ?? '');
  }
  get innerText() {
    return this.textContent;
  }
  set innerText(v) {
    this.textContent = v;
  }
  set innerHTML(html) {
    // Parse basic structured HTML elements (<h1..3>, <p>, <pre><code>, <a href>, <li>, <blockquote>)
    this.children = [];
    this._text = '';
    parseMiniHtmlInto(String(html || ''), this);
  }
  getBoundingClientRect() {
    return this.visible ? { left: 10, top: 10, width: 220, height: 40 } : { left: 0, top: 0, width: 0, height: 0 };
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(ev) {
    const list = this.listeners.get(ev.type) || [];
    for (const fn of list) fn(ev);
    return true;
  }
  focus() {}
  click() {
    this.clickCount += 1;
    this.dispatchEvent({ type: 'click', target: this });
  }
  closest(selector) {
    const lists = parseSelectorList(selector);
    let cur = this;
    while (cur && cur.tagName !== '#ROOT') {
      if (lists.some((chain) => matchesChain(cur, chain))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const lists = parseSelectorList(selector);
    return walkTree(this).filter((el) => lists.some((chain) => matchesChain(el, chain)));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function unescapeHtml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

function parseInlineInto(html, parent) {
  const linkRe = /<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let last = 0;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const before = unescapeHtml(html.slice(last, m.index).replace(/<[^>]+>/g, ''));
    if (before) parent.appendChild(new FakeElement('span', {}, before));
    parent.appendChild(new FakeElement('a', { href: unescapeHtml(m[1]) }, unescapeHtml(m[2].replace(/<[^>]+>/g, ''))));
    last = m.index + m[0].length;
  }
  const tail = unescapeHtml(html.slice(last).replace(/<[^>]+>/g, ''));
  if (tail) {
    if (parent.children.length === 0) parent._text = tail;
    else parent.appendChild(new FakeElement('span', {}, tail));
  }
}

function parseMiniHtmlInto(html, root) {
  const blockRe = /<(h[1-3]|p|pre|li|blockquote)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let m;
  let matchedAny = false;
  while ((m = blockRe.exec(html)) !== null) {
    matchedAny = true;
    const tag = m[1].toLowerCase();
    const inner = m[2];
    if (tag === 'pre') {
      const codeInner = inner.replace(/^<code[^>]*>|<\/code>$/gi, '');
      const pre = new FakeElement('pre', {});
      const code = new FakeElement('code', {}, unescapeHtml(codeInner));
      pre.appendChild(code);
      root.appendChild(pre);
    } else if (tag === 'blockquote') {
      const bq = new FakeElement('blockquote', {});
      parseInlineInto(inner.replace(/^<p>|<\/p>$/gi, ''), bq);
      root.appendChild(bq);
    } else {
      const el = new FakeElement(tag, {});
      parseInlineInto(inner, el);
      root.appendChild(el);
    }
  }
  if (!matchedAny && html.trim()) {
    root._text = unescapeHtml(html.replace(/<[^>]+>/g, ''));
  }
}

function createMockWebContents(initialUrl, setupDom) {
  const body = new FakeElement('body', {});
  const docRoot = new FakeElement('#ROOT', {});
  docRoot.appendChild(body);
  const state = { url: initialUrl, body, docRoot, listeners: new Map() };

  const location = {
    get href() {
      return state.url;
    },
    set href(v) {
      state.url = String(v);
    }
  };
  const document = {
    body,
    querySelector: (sel) => docRoot.querySelector(sel),
    querySelectorAll: (sel) => docRoot.querySelectorAll(sel),
    dispatchEvent: (ev) => {
      const list = state.listeners.get(ev.type) || [];
      for (const fn of list) fn(ev);
      return true;
    },
    addEventListener: (type, fn) => {
      if (!state.listeners.has(type)) state.listeners.set(type, []);
      state.listeners.get(type).push(fn);
    }
  };

  class FakeDataTransfer {
    constructor() {
      this._data = new Map();
    }
    setData(type, val) {
      this._data.set(type, String(val));
    }
    getData(type) {
      return this._data.get(type) || '';
    }
  }
  class FakeEvent {
    constructor(type, opts = {}) {
      this.type = type;
      Object.assign(this, opts);
    }
  }
  class FakeClipboardEvent extends FakeEvent {
    constructor(type, opts = {}) {
      super(type, opts);
      this.clipboardData = opts.clipboardData || new FakeDataTransfer();
    }
  }
  class FakeKeyboardEvent extends FakeEvent {}

  const windowObj = {
    location,
    document,
    HTMLInputElement: { prototype: {} },
    HTMLTextAreaElement: { prototype: {} },
    DataTransfer: FakeDataTransfer,
    ClipboardEvent: FakeClipboardEvent,
    KeyboardEvent: FakeKeyboardEvent,
    Event: FakeEvent,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
  };

  const sandbox = {
    ...windowObj,
    window: windowObj
  };
  const ctx = vm.createContext(sandbox);
  setupDom({ body, document, windowObj, state, FakeElement });

  return {
    state,
    windowObj,
    isDestroyed: () => false,
    getURL: () => state.url,
    executeJavaScript: async (code) => vm.runInContext(code, ctx)
  };
}

/* ---------------- 1. 分区隔离、URL 识别与路由 ---------------- */

test('juejin & zhihu use independent session partitions and clean same-site navigation routing', () => {
  const mainSource = fs.readFileSync(MAIN_INDEX_SOURCE, 'utf8');
  assert.match(mainSource, /juejin:\s*'persist:gaochuang-juejin'/);
  assert.match(mainSource, /zhihu:\s*'persist:gaochuang-zhihu'/);

  assert.equal(classifyWindowOpen('juejin', JUEJIN_DRAFTBOX_URL, ''), 'in-card');
  assert.equal(classifyWindowOpen('juejin', 'https://juejin.cn/editor/drafts/7350001', ''), 'in-card');
  assert.equal(classifyWindowOpen('juejin', 'https://juejin.cn/login', ''), 'popup-window');
  assert.equal(classifyWindowOpen('juejin', 'https://example.org/docs', ''), 'external');

  assert.equal(classifyWindowOpen('zhihu', ZHIHU_DRAFTBOX_URL, ''), 'in-card');
  assert.equal(classifyWindowOpen('zhihu', 'https://zhuanlan.zhihu.com/p/99887766/edit', ''), 'in-card');
  assert.equal(classifyWindowOpen('zhihu', 'https://www.zhihu.com/oauth/authorize', ''), 'popup-window');
  assert.equal(classifyWindowOpen('zhihu', 'https://example.org/help', ''), 'external');

  // Draft ID parsers must reject bare new/write URLs
  assert.equal(extractJuejinDraftIdFromUrl(JUEJIN_EDITOR_URL), null);
  assert.equal(extractJuejinDraftIdFromUrl('https://juejin.cn/editor/drafts/7351234567890'), '7351234567890');
  assert.equal(extractJuejinUniqueEditUrl('https://juejin.cn/editor/drafts/7351234567890?v=2'), 'https://juejin.cn/editor/drafts/7351234567890');

  assert.equal(extractZhihuDraftIdFromUrl(ZHIHU_EDITOR_URL), null);
  assert.equal(extractZhihuDraftIdFromUrl('https://zhuanlan.zhihu.com/p/987654321/edit'), '987654321');
  assert.equal(extractZhihuUniqueEditUrl('https://zhuanlan.zhihu.com/p/987654321/edit'), 'https://zhuanlan.zhihu.com/p/987654321/edit');
});

/* ---------------- 2. 稀土掘金：填稿、保留代码围栏、存稿与同稿重开核对 ---------------- */

test('juejin: fills title + Markdown preserving fenced code blocks, never clicks publish, and verifies same-draft reopen strictly', async (t) => {
  const sampleDraft = {
    platform: 'juejin',
    title: 'Electron 多平台草稿同步实践',
    body: [
      '## 核心设计',
      '',
      '使用独立 `WebContentsView` 会话承载编辑器。',
      '',
      '```ts',
      'export function saveDraftOnly(id: string): boolean {',
      '  return id.length > 0;',
      '}',
      '```',
      '',
      '封面、分类与标签留给作者在掘金网页手动选择。'
    ].join('\n'),
    topics: ['Electron', 'TypeScript'],
    imageIds: []
  };

  let cmValue = '';
  let publishBtn;
  let statusSpan;
  const wc = createMockWebContents(JUEJIN_EDITOR_URL, ({ body, document, state, FakeElement }) => {
    const titleWrap = new FakeElement('div', { class: 'title-input' });
    const titleInput = new FakeElement('input', { placeholder: '输入文章标题...' });
    titleWrap.appendChild(titleInput);
    body.appendChild(titleWrap);

    const cm = new FakeElement('div', { class: 'CodeMirror' });
    cm.CodeMirror = {
      focus() {},
      getValue: () => cmValue,
      setValue: (v) => {
        cmValue = String(v);
      }
    };
    body.appendChild(cm);

    publishBtn = new FakeElement('button', {}, '发布');
    body.appendChild(publishBtn);
    statusSpan = new FakeElement('span', { class: 'status-text' }, '');
    body.appendChild(statusSpan);

    // 模拟掘金 Ctrl+S / input 触发自动保存并把 URL 切换到唯一草稿地址
    document.addEventListener('keydown', (ev) => {
      if (ev.ctrlKey && ev.key === 's') {
        state.url = 'https://juejin.cn/editor/drafts/7351234567890';
        statusSpan.textContent = '已自动保存至草稿箱';
      }
    });
  });

  // 1. Fill & verify fenced code block preserved
  const fillRes = await fillJuejinDraft(wc, sampleDraft);
  assert.equal(fillRes.ok, true, fillRes.message);
  assert.equal(fillRes.status, 'filled');
  assert.equal(publishBtn.clickCount, 0, '绝不能点击掘金发布按钮');
  assert.equal(extractFencedCodeBlocks(cmValue).length, 1);

  // 2. Save draft -> captures draftId 7351234567890
  const saveRes = await saveJuejinDraft(wc, sampleDraft);
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.details.draftId, '7351234567890');
  assert.equal(saveRes.details.draftEditUrl, 'https://juejin.cn/editor/drafts/7351234567890');
  assert.equal(publishBtn.clickCount, 0);

  // 3a. Still on same page -> MUST reject with reopen_required
  const samePage = await verifyJuejinReopenedDraft(wc, sampleDraft, {
    draftId: saveRes.details.draftId,
    draftEditUrl: saveRes.details.draftEditUrl,
    saveToken: saveRes.details.saveToken
  });
  assert.equal(samePage.ok, false);
  assert.equal(samePage.status, 'reopen_required');

  // 3b. Missing identity -> MUST reject with identity_unverified even if text matches
  delete wc.windowObj.__gaochuangJuejinSaveToken;
  const noId = await verifyJuejinReopenedDraft(wc, sampleDraft, { draftId: null, draftEditUrl: null });
  assert.equal(noId.ok, false);
  assert.equal(noId.status, 'identity_unverified');

  // 3c. Reopened WRONG draft ID with identical text -> MUST reject
  wc.state.url = 'https://juejin.cn/editor/drafts/9999999999999';
  const wrongId = await verifyJuejinReopenedDraft(wc, sampleDraft, {
    draftId: saveRes.details.draftId,
    draftEditUrl: saveRes.details.draftEditUrl,
    saveToken: saveRes.details.saveToken
  });
  assert.equal(wrongId.ok, false);
  assert.equal(wrongId.status, 'reopen_mismatch');

  // 3d. Reopened SAME draft ID with intact code fence -> PASSES!
  wc.state.url = 'https://juejin.cn/editor/drafts/7351234567890';
  const okReopen = await verifyJuejinReopenedDraft(wc, sampleDraft, {
    draftId: saveRes.details.draftId,
    draftEditUrl: saveRes.details.draftEditUrl,
    saveToken: saveRes.details.saveToken
  });
  assert.equal(okReopen.ok, true, okReopen.message);
  assert.equal(okReopen.status, 'reopen_verified');
  assert.equal(okReopen.details.fencesMatched, true);

  // 3e. Altered code fence -> MUST fail reopen_mismatch
  cmValue = cmValue.replace('id.length > 0', 'false');
  const brokenFence = await verifyJuejinReopenedDraft(wc, sampleDraft, {
    draftId: saveRes.details.draftId,
    draftEditUrl: saveRes.details.draftEditUrl,
    saveToken: saveRes.details.saveToken
  });
  assert.equal(brokenFence.ok, false);
  assert.equal(brokenFence.status, 'reopen_mismatch');

  // 4. Login / page-change fallback + bundle export
  const loginWc = createMockWebContents('https://juejin.cn/login', ({ body, FakeElement }) => {
    body.appendChild(new FakeElement('div', { class: 'auth-modal-box' }, '登录掘金'));
  });
  const loginRes = await fillJuejinDraft(loginWc, sampleDraft);
  assert.equal(loginRes.ok, false);
  assert.equal(loginRes.status, 'login_required');
  assert.ok(loginRes.manualSteps.length > 0);

  const exportDir = makeTempDir(t, 'gaochuang-juejin-export-');
  const exported = await exportArticlePublishBundle('juejin', sampleDraft, [], exportDir);
  assert.equal(exported.ok, true);
  assert.equal(fs.existsSync(exported.markdownFilePath), true);
  assert.equal(fs.existsSync(exported.manifestFilePath), true);
});

/* ---------------- 3. 知乎专栏：富文本填入、段落/链接/代码块核对、重开与回退 ---------------- */

test('zhihu: fills Draft.js rich editor via paste, verifies title/paragraphs/links/code blocks, clicks only parse confirm (never publish), and supports reopen + fallback export', async (t) => {
  const sampleDraft = {
    platform: 'zhihu',
    title: '知乎专栏「写文章」富文本自动化边界复盘',
    body: [
      '## 核心原则',
      '',
      '本文参考 [知乎创作者指南](https://event.zhihu.com/tech-creator-guide/) 梳理富文本写入与核对边界。',
      '',
      '```bash',
      'npm run build',
      'npm test',
      '```',
      '',
      '复杂排版或图片填入失败时提供本地导出包供人工补充。'
    ].join('\n'),
    topics: ['技术写作', 'Electron'],
    imageIds: []
  };

  let publishBtn;
  let parseConfirmBtn;
  let editorEl;
  const wc = createMockWebContents(ZHIHU_EDITOR_URL, ({ body, document, state, FakeElement }) => {
    const titleInput = new FakeElement('textarea', { placeholder: '请输入标题（最多 100 个字）' });
    body.appendChild(titleInput);

    editorEl = new FakeElement('div', {
      class: 'public-DraftEditor-content',
      contenteditable: 'true'
    });
    // 模拟 Draft.js 监听 paste 事件并渲染 HTML 富文本
    editorEl.addEventListener('paste', (ev) => {
      const html = ev.clipboardData.getData('text/html');
      if (html) {
        editorEl.innerHTML = html;
      }
    });
    body.appendChild(editorEl);

    parseConfirmBtn = new FakeElement('button', {}, '确认并解析');
    publishBtn = new FakeElement('button', {}, '发布');
    body.appendChild(parseConfirmBtn);
    body.appendChild(publishBtn);

    const saveStatus = new FakeElement('span', { class: 'WriteIndex-status' }, '');
    body.appendChild(saveStatus);
    document.addEventListener('keydown', (ev) => {
      if (ev.ctrlKey && ev.key === 's') {
        state.url = 'https://zhuanlan.zhihu.com/p/987654321/edit';
        saveStatus.textContent = '草稿已保存';
      }
    });
  });

  const fillRes = await fillZhihuDraft(wc, sampleDraft, []);
  assert.equal(fillRes.ok, true, fillRes.message);
  assert.equal(fillRes.status, 'filled');
  assert.equal(fillRes.details.titleMatched, true);
  assert.equal(fillRes.details.paragraphsMatched, true);
  assert.equal(fillRes.details.linksMatched, true);
  assert.equal(fillRes.details.codeBlocksMatched, true);
  assert.equal(publishBtn.clickCount, 0, '绝不能点击知乎发布按钮');
  assert.equal(parseConfirmBtn.clickCount, 1, '允许点击非发布的格式解析确认按钮');

  // Save draft -> captures /p/987654321/edit
  const saveRes = await saveZhihuDraft(wc, sampleDraft);
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.details.draftId, '987654321');
  assert.equal(saveRes.details.draftEditUrl, 'https://zhuanlan.zhihu.com/p/987654321/edit');
  assert.equal(publishBtn.clickCount, 0);

  // Same page without reopen -> blocked
  const samePage = await verifyZhihuReopenedDraft(wc, sampleDraft, {
    draftId: saveRes.details.draftId,
    draftEditUrl: saveRes.details.draftEditUrl,
    saveToken: saveRes.details.saveToken
  });
  assert.equal(samePage.ok, false);
  assert.equal(samePage.status, 'reopen_required');

  // Reopen from draftbox (fresh page token gone) with matching ID -> PASSES
  delete wc.windowObj.__gaochuangZhihuSaveToken;
  const okReopen = await verifyZhihuReopenedDraft(wc, sampleDraft, {
    draftId: saveRes.details.draftId,
    draftEditUrl: saveRes.details.draftEditUrl,
    saveToken: saveRes.details.saveToken
  });
  assert.equal(okReopen.ok, true, okReopen.message);
  assert.equal(okReopen.status, 'reopen_verified');

  // Drop link from DOM -> reopen verification catches missing link!
  editorEl.innerHTML = '<h2>核心原则</h2><p>本文参考 知乎创作者指南 梳理富文本写入与核对边界。</p><pre><code>npm run build\nnpm test</code></pre><p>复杂排版或图片填入失败时提供本地导出包供人工补充。</p>';
  const missingLink = await verifyZhihuReopenedDraft(wc, sampleDraft, {
    draftId: saveRes.details.draftId,
    draftEditUrl: saveRes.details.draftEditUrl,
    saveToken: saveRes.details.saveToken
  });
  assert.equal(missingLink.ok, false);
  assert.equal(missingLink.status, 'reopen_mismatch');
  assert.equal(missingLink.details.linksMatched, false);

  // Complex formatting detection (table + math + image) + HTML/image fallback bundle export
  const complex = renderMarkdownToRichHtml(
    '| Col | Val |\n| --- | --- |\n| A | 1 |\n\n$$E=mc^2$$\n\n![chart](local.png)'
  );
  assert.ok(complex.complexWarnings.length >= 3);

  const dir = makeTempDir(t, 'gaochuang-zhihu-export-');
  const imgFile = path.join(dir, 'shot.png');
  fs.writeFileSync(imgFile, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const bundle = await exportArticlePublishBundle(
    'zhihu',
    { ...sampleDraft, imageIds: ['img_zhihu_1'] },
    [{ id: 'img_zhihu_1', name: 'shot.png', path: imgFile, sizeBytes: 8 }],
    path.join(dir, 'exports')
  );
  assert.equal(bundle.ok, true);
  assert.equal(fs.existsSync(bundle.markdownFilePath), true);
  assert.equal(fs.existsSync(bundle.htmlFilePath), true);
  assert.deepEqual(bundle.exportedImages, ['images/shot.png']);
  const htmlContent = fs.readFileSync(bundle.htmlFilePath, 'utf8');
  assert.match(htmlContent, /<a href="https:\/\/event\.zhihu\.com\/tech-creator-guide\/">/);
  assert.match(htmlContent, /<pre><code class="language-bash">/);
});

test('local AI generation produces tailored technical articles for juejin and zhihu', () => {
  const mat = {
    title: '稿窗 v0.2.0 多平台架构',
    sourcePath: null,
    content: '# 稿窗 v0.2.0\n\n- 独立 WebContentsView 会话隔离\n- 运行 `npm run build` 验证\n- 限制：所有平台均不自动发布',
    importedAt: null,
    images: []
  };
  const jj = generateLocalDraftForPlatform('juejin', mat, '强调代码围栏保留');
  assert.equal(jj.platform, 'juejin');
  assert.match(jj.body, /```bash\nnpm run build/);

  const zh = generateLocalDraftForPlatform('zhihu', mat, '偏深度专栏风格');
  assert.equal(zh.platform, 'zhihu');
  assert.match(zh.body, /## 一、核心实践要点/);
  assert.match(zh.body, /```bash\nnpm run build/);

  const matchCheck = evaluateZhihuStructureMatch(zh.title, zh.body, {
    titleValue: zh.title,
    bodyText: zh.body,
    paragraphs: renderMarkdownToRichHtml(zh.body).paragraphs,
    links: [],
    codeBlocks: ['npm run build']
  });
  assert.equal(matchCheck.ok, true);
});
