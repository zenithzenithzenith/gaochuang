import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { fillCsdnDraft, inspectCsdnPage, openNewCsdnMarkdown, probeCsdnInputEcho, snapshotCsdnDom } from '../dist-electron/main/adapters/csdn.js';

function createCsdnMarkdownHarness({
  url = 'https://editor.csdn.net/md/',
  elements = [],
  pageVisible = true,
  iframes = [],
  shadowHosts = []
} = {}) {
  class BaseElement {
    constructor(tagName, opts = {}) {
      this.tagName = tagName.toUpperCase();
      this.nodeType = 1;
      this.isConnected = opts.isConnected ?? true;
      this.className = opts.className ?? '';
      this.classList = {
        contains: cls => this.className.split(/\s+/).filter(Boolean).includes(cls)
      };
      this.attrs = { ...(opts.attrs ?? {}) };
      if (opts.placeholder !== undefined) this.attrs.placeholder = opts.placeholder;
      if (opts.ariaLabel !== undefined) this.attrs['aria-label'] = opts.ariaLabel;
      if (opts.type !== undefined) this.attrs.type = opts.type;
      if (opts.maxlength !== undefined) this.attrs.maxlength = String(opts.maxlength);
      this.disabled = Boolean(opts.disabled);
      this.readOnly = Boolean(opts.readOnly);
      this.maxLength = opts.maxLength ?? (opts.maxlength ? Number(opts.maxlength) : -1);
      this.parentElement = opts.parentElement ?? null;
      this.children = [];
      this.childNodes = [];
      this._rect = opts.rect ?? { width: 400, height: 40 };
      this._style = { display: 'block', visibility: 'visible', opacity: '1', ...(opts.style ?? {}) };
      this._value = opts.value ?? '';
      this._innerText = opts.innerText ?? '';
      this.isContentEditable = opts.isContentEditable;
      this.shadowRoot = opts.shadowRoot ?? null;
      this.events = [];
      if (this.parentElement) {
        this.parentElement.children.push(this);
        this.parentElement.childNodes.push(this);
      }
    }
    get value() { return this._value; }
    set value(v) {
      const next = String(v ?? '');
      this._value = this.maxLength > 0 ? next.slice(0, this.maxLength) : next;
    }
    get innerText() { return this._innerText; }
    set innerText(v) { this._innerText = String(v ?? ''); }
    get textContent() { return this._innerText; }
    getAttribute(k) {
      if (k === 'class') return this.className || null;
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    }
    hasAttribute(k) {
      if (k === 'class') return Boolean(this.className);
      return Object.prototype.hasOwnProperty.call(this.attrs, k);
    }
    getBoundingClientRect() { return this._rect; }
    focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
    dispatchEvent(ev) { this.events.push(ev?.type ?? 'event'); return true; }
    matches(sel) {
      return sel.split(',').some(part => matchesSimpleSelector(this, part.trim()));
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    querySelectorAll(sel) {
      const desc = [];
      const walk = node => {
        for (const child of node.children ?? []) {
          desc.push(child);
          walk(child);
        }
      };
      walk(this);
      return desc.filter(el => el.matches(sel));
    }
  }

  class InputElement extends BaseElement {
    constructor(opts = {}) { super('INPUT', opts); }
    get value() { return super.value; }
    set value(v) { super.value = v; }
  }
  class TextAreaElement extends BaseElement {
    constructor(opts = {}) { super('TEXTAREA', opts); }
    get value() { return super.value; }
    set value(v) { super.value = v; }
  }
  class DivElement extends BaseElement {
    constructor(opts = {}) { super('DIV', opts); }
  }
  class BrElement extends BaseElement {
    constructor(opts = {}) { super('BR', opts); }
  }
  class DomEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } }

  function matchesCompound(el, compound) {
    if (!compound) return false;
    let rest = compound.trim();
    if (rest.startsWith('*')) {
      rest = rest.slice(1);
      if (!rest) return true;
    }
    const tagMatch = rest.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest) {
      if (rest.startsWith('.')) {
        const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
        if (!m || !el.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith('#')) {
        const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
        if (!m || el.getAttribute('id') !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith('[')) {
        const m = rest.match(/^\[([^\]]+)\]/);
        if (!m) return false;
        const expr = m[1];
        rest = rest.slice(m[0].length);
        const starEq = expr.match(/^([a-zA-Z0-9_-]+)\*="([^"]*)"$/);
        const eq = expr.match(/^([a-zA-Z0-9_-]+)="([^"]*)"$/);
        if (starEq) {
          const val = el.getAttribute(starEq[1]);
          if (val === null || !val.includes(starEq[2])) return false;
        } else if (eq) {
          const val = el.getAttribute(eq[1]);
          if (val !== eq[2]) return false;
        } else {
          if (!el.hasAttribute(expr)) return false;
        }
      } else {
        return false;
      }
    }
    return true;
  }

  function matchesSimpleSelector(el, selector) {
    const parts = selector.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return false;
    if (!matchesCompound(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !matchesCompound(cur, parts[i])) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }

  const allNodes = [...elements, ...shadowHosts];
  const doc = {
    visibilityState: pageVisible ? 'visible' : 'hidden',
    activeElement: null,
    body: { innerText: '' },
    defaultView: null,
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
    querySelectorAll(sel) {
      const list = sel === 'iframe' ? iframes : allNodes;
      return list.filter(el => el.matches(sel));
    },
    createRange: () => ({ selectNodeContents() {}, collapse() {} })
  };
  for (const el of allNodes) el.ownerDocument = doc;
  const selection = { removeAllRanges() {}, addRange() {} };
  const windowObj = { getSelection: () => selection };
  const mdEditor = () => allNodes.find(el => el.classList.contains('editor__inner'));
  let selectedAll = false;

  const wc = {
    isDestroyed: () => false,
    getURL: () => url,
    loadURL: async next => { url = next; },
    debugger: {
      isAttached: () => false,
      attach() {},
      detach() {},
      async sendCommand(method, params) {
        const md = mdEditor();
        if (method === 'Input.dispatchKeyEvent') {
          if (params?.key === 'a' && params?.modifiers === 2) selectedAll = true;
          if (params?.key === 'Backspace' && selectedAll && md) {
            md.innerText = '';
            selectedAll = false;
          }
        } else if (method === 'Input.insertText' && md) {
          md.innerText = (md.innerText || '') + (params?.text || '');
        }
      }
    },
    async executeJavaScript(script) {
      return vm.runInNewContext(script, {
        URL,
        location: new URL(url),
        document: doc,
        window: windowObj,
        performance,
        setTimeout,
        DataTransfer: class {
          setData(type, data) { this[type] = data; }
          getData(type) { return this[type]; }
        },
        ClipboardEvent: DomEvent,
        Set,
        Node: { TEXT_NODE: 3 },
        HTMLDivElement: DivElement,
        HTMLBRElement: BrElement,
        HTMLInputElement: InputElement,
        HTMLTextAreaElement: TextAreaElement,
        Event: DomEvent,
        InputEvent: DomEvent,
        KeyboardEvent: DomEvent,
        getComputedStyle: el => el._style ?? { display: 'block', visibility: 'visible', opacity: '1' },
        getSelection: () => selection
      });
    }
  };

  return { wc, doc, InputElement, TextAreaElement, DivElement, BaseElement };
}

test('CSDN Markdown detects textarea.article-bar__title and fills title + body with full readback', async () => {
  const { wc, InputElement, TextAreaElement, DivElement, BaseElement } = createCsdnMarkdownHarness();
  const nav = new BaseElement('NAV');
  const bar = new DivElement({ className: 'article-bar', parentElement: nav });
  const box = new DivElement({ className: 'article-bar__input-box', parentElement: bar });
  const titleEl = new TextAreaElement({ className: 'article-bar__title', placeholder: '请输入文章标题', parentElement: box });
  const mdEl = new DivElement({ className: 'editor__inner', attrs: { contenteditable: 'true' }, innerText: '欢迎使用 Markdown 编辑器' });
  const harness = createCsdnMarkdownHarness({ elements: [nav, bar, box, titleEl, mdEl] });

  const echo = await probeCsdnInputEcho(harness.wc);
  assert.equal(echo.ok, true);

  const res = await fillCsdnDraft(
    harness.wc,
    { platform: 'csdn', title: 'CSDN 多行标题框回归测试', body: '# 标题\n\n正文段落。', topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '' },
    []
  );
  assert.equal(res.ok, true);
  assert.equal(res.status, 'filled_verified');
  assert.equal(titleEl.value, 'CSDN 多行标题框回归测试');
  assert.equal(mdEl.innerText, '# 标题\n\n正文段落。');
  assert.ok(titleEl.events.includes('input'));
});

test('CSDN Markdown resolves .article-bar__input-box input without 标题 placeholder and ignores hidden/readonly/dialog inputs', async () => {
  const harness = createCsdnMarkdownHarness();
  const bar = new harness.DivElement({ className: 'article-bar' });
  const box = new harness.DivElement({ className: 'article-bar__input-box', parentElement: bar });
  const hiddenInput = new harness.InputElement({ className: 'article-bar__title', style: { display: 'none' }, parentElement: box });
  const readonlyInput = new harness.InputElement({ className: 'article-bar__title', readOnly: true, parentElement: box });
  const actualTitle = new harness.InputElement({ placeholder: 'Enter title', parentElement: box });
  const dialog = new harness.DivElement({ attrs: { role: 'dialog' } });
  const dialogInput = new harness.InputElement({ placeholder: '弹窗标题', parentElement: dialog });
  const mdEl = new harness.DivElement({ className: 'editor__inner', attrs: { contenteditable: 'true' } });
  const live = createCsdnMarkdownHarness({ elements: [bar, box, hiddenInput, readonlyInput, actualTitle, dialog, dialogInput, mdEl] });

  const snap = await snapshotCsdnDom(live.wc);
  assert.equal(snap.hasTitleInput, true);
  assert.equal(snap.hasMdEditor, true);
  assert.equal(snap.markdownControlsAmbiguous, false);
  assert.equal(snap.markdownDiagnostics.matchedTitleTier, 2);

  const res = await fillCsdnDraft(
    live.wc,
    { platform: 'csdn', title: '无中文占位符标题', body: '正文内容', topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '' },
    []
  );
  assert.equal(res.ok, true);
  assert.equal(actualTitle.value, '无中文占位符标题');
  assert.equal(dialogInput.value, '');
  assert.equal(readonlyInput.value, '');
});

test('CSDN Markdown rejects ambiguity, over_limit, non-Markdown routes, and old ?articleId drafts without overwrite', async () => {
  const tmp = createCsdnMarkdownHarness();
  const bar = new tmp.DivElement({ className: 'article-bar' });
  const box = new tmp.DivElement({ className: 'article-bar__input-box', parentElement: bar });
  const t1 = new tmp.InputElement({ className: 'article-bar__title', parentElement: box });
  const t2 = new tmp.InputElement({ className: 'article-bar__title', parentElement: box });
  const mdEl = new tmp.DivElement({ className: 'editor__inner', attrs: { contenteditable: 'true' } });

  // Ambiguous controls
  const ambig = createCsdnMarkdownHarness({ elements: [bar, box, t1, t2, mdEl] });
  const ambigRes = await fillCsdnDraft(
    ambig.wc,
    { platform: 'csdn', title: '标题', body: '正文', topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '' },
    []
  );
  assert.equal(ambigRes.ok, false);
  assert.equal(ambigRes.details.ambiguous, true);

  // Old draft route with ?articleId=999 must refuse immediately without overwriting
  const oldBox = new tmp.DivElement({ className: 'article-bar__input-box' });
  const oldTitle = new tmp.InputElement({ className: 'article-bar__title', value: '旧草稿标题', parentElement: oldBox });
  const oldMd = new tmp.DivElement({ className: 'editor__inner', attrs: { contenteditable: 'true' }, innerText: '旧草稿正文' });
  const oldHarness = createCsdnMarkdownHarness({
    url: 'https://editor.csdn.net/md/?articleId=999',
    elements: [oldBox, oldTitle, oldMd]
  });
  const oldRes = await fillCsdnDraft(
    oldHarness.wc,
    { platform: 'csdn', title: '新标题', body: '新正文', topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '' },
    []
  );
  assert.equal(oldRes.ok, false);
  assert.equal(oldRes.status, 'existing_content');
  assert.equal(oldTitle.value, '旧草稿标题');
  assert.equal(oldMd.innerText, '旧草稿正文');

  // Non-Markdown route must not match title controls
  const searchInput = new tmp.InputElement({ placeholder: '搜索文章标题', value: '旧搜索词' });
  const manageHarness = createCsdnMarkdownHarness({
    url: 'https://mp.csdn.net/mp_blog/manage/article',
    elements: [searchInput]
  });
  const manageSnap = await snapshotCsdnDom(manageHarness.wc);
  assert.equal(manageSnap.hasTitleInput, false);
  assert.equal(manageSnap.markdownDiagnostics.onMarkdownRoute, false);

  // Over maxlength fails cleanly before mutating body
  const limitBox = new tmp.DivElement({ className: 'article-bar__input-box' });
  const limitTitle = new tmp.InputElement({ className: 'article-bar__title', maxlength: 5, parentElement: limitBox });
  const limitMd = new tmp.DivElement({ className: 'editor__inner', attrs: { contenteditable: 'true' }, innerText: '欢迎使用 Markdown 编辑器' });
  const limitHarness = createCsdnMarkdownHarness({ elements: [limitBox, limitTitle, limitMd] });
  const limitRes = await fillCsdnDraft(
    limitHarness.wc,
    { platform: 'csdn', title: '超过五个字限制', body: '不应写入正文', topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '' },
    []
  );
  assert.equal(limitRes.ok, false);
  assert.equal(limitRes.status, 'over_limit');
  assert.equal(limitTitle.value, '');
  assert.equal(limitMd.innerText, '欢迎使用 Markdown 编辑器');
});

test('CSDN Markdown emits booleans/counts-only structural diagnostics when no known title control matches', async () => {
  const tmp = createCsdnMarkdownHarness();
  const bar = new tmp.DivElement({ className: 'article-bar' });
  const ceTitle = new tmp.DivElement({ className: 'article-bar__title', attrs: { contenteditable: 'true' }, innerText: '泄露检查文本', parentElement: bar });
  const hiddenNamed = new tmp.InputElement({ className: 'article-bar__title', rect: { width: 0, height: 0 }, parentElement: bar });
  const mdEl = new tmp.DivElement({ className: 'editor__inner', attrs: { contenteditable: 'true' } });
  const harness = createCsdnMarkdownHarness({ elements: [bar, ceTitle, hiddenNamed, mdEl] });

  const snap = await snapshotCsdnDom(harness.wc);
  assert.equal(snap.hasTitleInput, false);
  assert.equal(snap.hasMdEditor, true);
  assert.equal(snap.markdownDiagnostics.onMarkdownRoute, true);
  assert.equal(snap.markdownDiagnostics.hasArticleBar, true);
  assert.equal(snap.markdownDiagnostics.articleBarVisible, true);
  assert.equal(snap.markdownDiagnostics.contentEditableTitleCandidateCount, 1);
  assert.equal(snap.markdownDiagnostics.hiddenTitleCandidateCount, 1);
  assert.notEqual(snap.state, 'editor_ready');
  const inspect = await inspectCsdnPage(harness.wc);
  assert.equal(inspect.ok, false);
  assert.match(inspect.message, /标题栏不可见/);
  assert.equal(hiddenNamed.value, '');
  assert.equal(snap.markdownDiagnostics.matchedTitleTier, 0);
  // Strictly booleans and numbers only (no text values or URLs)
  for (const val of Object.values(snap.markdownDiagnostics)) {
    assert.ok(typeof val === 'boolean' || typeof val === 'number');
  }
});

function collapsedEditor(mode = 'ok') {
  const {DivElement,InputElement} = createCsdnMarkdownHarness();
  const bar = new DivElement({className:'article-bar'});
  const box = new DivElement({className:'article-bar__input-box',parentElement:bar});
  const old = mode === 'old' ? '已有标题' : '';
  const display = new DivElement({className:'article-bar__title-display',parentElement:box,innerText:old});
  const input = new InputElement({className:'article-bar__title article-bar__title--input',parentElement:box,
    value:old,attrs:{'aria-hidden':'true'},style:{display:'none'}});
  input.style = input._style;
  const body = new DivElement({className:'editor__inner',attrs:{contenteditable:'true'}});
  const elements = [bar,box,display,input,body];
  if (mode === 'duplicate') elements.push(new DivElement({className:'article-bar__title-display',parentElement:box}));
  const {wc} = createCsdnMarkdownHarness({elements});
  let clicks = 0;
  display.click = () => {
    clicks++;
    if (mode === 'stuck') return;
    display._style.display = 'none';
    input.style.display = '';
    delete input.attrs['aria-hidden'];
    input.focus();
    if (mode === 'changed') body.innerText = '恢复的旧稿';
  };
  body.focus = () => {
    body.ownerDocument.activeElement = body;
    display.innerText = input.value;
    display._style.display = 'block';
    input.style.display = 'none';
    input.attrs['aria-hidden'] = 'true';
  };
  return {wc,input,body,bar,display,get clicks(){return clicks}};
}

const pairDraft = {platform:'csdn',title:'合成标题',body:'第一段\n\n第二段',imageIds:[],topics:[]};
test('CSDN only activates the unique title display on fill and verifies after blur',async()=>{
  const f = collapsedEditor();
  const snap = await snapshotCsdnDom(f.wc);
  assert.equal(snap.state,'editor_ready');
  assert.equal(snap.hasTitleInput,false);
  assert.equal(snap.canActivateTitle,true);
  assert.equal(f.clicks,0);
  const result = await fillCsdnDraft(f.wc,pairDraft,[]);
  assert.equal(result.status,'filled_verified');
  assert.equal(f.clicks,1);
  assert.equal(f.input.style.display,'none');
  assert.equal(f.body.innerText,pairDraft.body);
  assert.equal(f.input.value,pairDraft.title);
});

test('CSDN paired title never writes while hidden, ambiguous, populated or changed during activation',async()=>{
  for (const mode of ['old','duplicate','stuck','changed']) {
    const f = collapsedEditor(mode);
    const result = await fillCsdnDraft(f.wc,pairDraft,[]);
    assert.equal(result.status,mode==='old'?'existing_content':'editor_unavailable',mode);
    assert.equal(f.clicks,['old','duplicate'].includes(mode)?0:1);
    assert.equal(f.input.events.length,0);
    assert.equal(f.body.innerText,mode==='changed'?'恢复的旧稿':'');
  }
});

function newArticleFixture() {
  const page = collapsedEditor();
  const {wc,bar,input,body,display} = page;
  const title = '【无标题】';
  input.value = display.innerText = title;
  const file = { id: 'existing', name: title };
  const content = { id: 'existing/content', text: '\n', properties: '' };
  const store = {
    state: { file: { itemMap: { existing: file }, currentId: file.id } },
    getters: { 'file/current': file, 'content/current': content, 'data/computedSettings': { newFileProperties: '' } }
  };
  bar.__vue__ = { $store:store, title, getAppointDate:()=>title };
  const {DivElement} = createCsdnMarkdownHarness();
  const nav = new DivElement({className:'navigation-bar--editor'});
  nav.offsetWidth = nav.offsetHeight = 24;
  nav.__vue__ = { $store:store, createArticle:async()=>{
    store.state.file.currentId = 'fresh';
    store.getters['file/current'] = store.state.file.itemMap.fresh = { id:'fresh', name:title };
    store.getters['content/current'] = { id:'fresh/content', text:'\n', properties:'' };
  }};
  const doc = bar.ownerDocument;
  const originalQuery = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = sel => sel === '.navigation-bar--editor' ? [nav] : originalQuery(sel);
  body.tagName = 'PRE';
  body.className += ' markdown-highlighting';
  const originalSelector = body.querySelector.bind(body);
  body.querySelector = sel => sel === '.cledit-section' ? {} : originalSelector(sel);
  body.dispatchEvent = e => {
    if (e.type !== 'paste') return;
    const value = e.clipboardData.getData('text/plain');
    e.defaultPrevented = true;
    store.getters['content/current'].text = value + '\n';
    Object.defineProperty(body,'textContent',{value:value+'\n'});
    body.innerText = value.replace('\n\n','\n\n\n') + '\n';
  };
  return {...page,store,nav,wc};
}

test('CSDN fills a restored empty default directly without creating another file',async()=>{
  const {wc,body,store,nav} = newArticleFixture();
  nav.__vue__.createArticle=()=>assert.fail('must not create a replacement file');
  const result = await fillCsdnDraft(wc,pairDraft,[]);
  assert.equal(result.status,'filled_verified');
  assert.equal(store.state.file.currentId,'existing');
  assert.equal(body.textContent,pairDraft.body+'\n');
  assert.equal(store.getters['content/current'].text,pairDraft.body+'\n');
});

test('CSDN accepts the default on a proven new local file',async()=>{
  const {wc,body,store} = newArticleFixture();
  assert.equal(await openNewCsdnMarkdown(wc),true);
  assert.equal((await snapshotCsdnDom(wc)).blankDefaultTitle,true);
  const result = await fillCsdnDraft(wc,pairDraft,[]);
  assert.equal(result.status,'filled_verified');
  assert.equal(store.state.file.itemMap.existing.name,'【无标题】');
  assert.equal(body.textContent,pairDraft.body+'\n');
  assert.equal(store.getters['content/current'].text,pairDraft.body+'\n');
  assert.notEqual(body.innerText,body.textContent);
});

test('Cancelling new article never writes into the current file',async()=>{
  const {wc,nav,input,store}=newArticleFixture();
  nav.__vue__.createArticle=async()=>{throw new Error('cancel')};
  assert.equal(await openNewCsdnMarkdown(wc),false);
  assert.equal(store.state.file.currentId,'existing');
  assert.equal(input.events.length,0);
});

test('CSDN rejects changed file identity, editor/model mismatch and restored metadata even at zero words',async()=>{
  for (const mode of ['changed','model','article','cover','name','properties','notes','missing id','wrong content','unknown default','synced']) {
    const {wc,store,input} = newArticleFixture();
    const bar = input.closest('.article-bar').__vue__;
    if(mode==='name') store.getters['file/current'].name='未保存的标题';
    if(mode==='properties') store.getters['content/current'].properties='custom: value';
    if(mode==='notes') store.getters['content/current'].comments={a:{}};
    if(mode==='missing id') delete store.getters['file/current'].id;
    if(mode==='wrong content') store.getters['content/current'].id='other/content';
    if(mode==='unknown default') delete bar.getAppointDate;
    if(mode==='changed') store.state.file.currentId='other';
    if(mode==='synced') store.getters['syncedContent/current']={text:'同步过的原稿'};
    if(mode==='model') store.getters['content/current'].text='尚未显示的正文';
    if(mode==='article') store.getters['file/current'].articleid=123;
    if(mode==='cover') store.getters['file/current'].coverimages=['example'];
    assert.equal((await fillCsdnDraft(wc,pairDraft,[])).status,'existing_content',mode);
    assert.equal(input.events.length,0);
  }
});

test('CSDN cannot switch to a different blank file as the title opens',async()=>{
  const {wc,store,display,input}=newArticleFixture();
  const reveal=display.click;
  display.click=()=>{
    reveal();
    store.state.file.currentId='other';
    store.getters['file/current']={id:'other',name:'【无标题】'};
    store.getters['content/current']={id:'other/content',text:'\n',properties:''};
  };
  assert.equal((await fillCsdnDraft(wc,pairDraft,[])).ok,false);
  assert.equal(input.events.length,0);
});
