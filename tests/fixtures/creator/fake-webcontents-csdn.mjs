// 补充批：CSDN 适配器的离线 WebContents / DOM 替身。
//
// 设计边界（重要）：
// - 本文件**不含任何生产选择器**，只实现一个通用最小 DOM（标签 / class / `[attr]` /
//   `[attr="v"]` / `[attr*="v"]`、逗号分组、文档序）与 `getBoundingClientRect`。
//   生产脚本里的 `input.article-bar__title`、`button[data-title="保存草稿"]` 等选择器
//   原样由 dist-electron/main/adapters/csdn.js 提供并在 node:vm 中求值。
// - `executeJavaScript(code)` 在 `node:vm` 上下文里执行生产脚本；页面状态（URL、标题、
//   正文、保存提示、按钮）由本替身持有，测试可以直接改（模拟用户在网页里手改）。
// - 每次点击都会记录「按钮当时收到的页面内容」，用于断言保存流程是否保留了网页当前正文。
// - 不接触 Electron、不联网、不启动任何真实平台页面。

import vm from 'node:vm';

const TAG_RE = /([a-zA-Z][\w-]*)|\.([\w-]+)|\[([^\]]+)\]/g;

function parseCompound(source) {
  const compound = { tag: null, classes: [], attrs: [] };
  let match;
  TAG_RE.lastIndex = 0;
  while ((match = TAG_RE.exec(source))) {
    if (match[1]) {
      compound.tag = match[1].toLowerCase();
    } else if (match[2]) {
      compound.classes.push(match[2]);
    } else if (match[3]) {
      const attr = match[3].match(/^([\w-]+)\s*(\*?=)\s*"([^"]*)"$/);
      if (attr) compound.attrs.push({ name: attr[1], op: attr[2], value: attr[3] });
      else compound.attrs.push({ name: match[3].trim(), op: null, value: null });
    }
  }
  return compound;
}

function parseSelector(selector) {
  return String(selector)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parseCompound);
}

function matches(el, compound) {
  if (compound.tag && el.tagName.toLowerCase() !== compound.tag) return false;
  const className = el.attrs.class || '';
  for (const cls of compound.classes) {
    if (!className.split(/\s+/).includes(cls)) return false;
  }
  for (const attr of compound.attrs) {
    const actual = Object.prototype.hasOwnProperty.call(el.attrs, attr.name) ? el.attrs[attr.name] : null;
    if (attr.op === null) {
      if (actual === null) return false;
    } else if (attr.op === '=') {
      if (String(actual) !== attr.value) return false;
    } else if (attr.op === '*=') {
      if (actual === null || !String(actual).includes(attr.value)) return false;
    }
  }
  return true;
}

function walk(root, out = []) {
  for (const child of root.children) {
    out.push(child);
    walk(child, out);
  }
  return out;
}

function makeElement(tag, spec = {}) {
  const attrs = { ...(spec.attrs || {}) };
  const el = {
    tagName: tag.toUpperCase(),
    attrs,
    children: [],
    get childNodes() {
      // Fixture text is a DOM text node, distinct from Element children.
      return this.text ? [{ nodeType: 3, nodeValue: this.text }, ...this.children] : [...this.children];
    },
    parent: null,
    clicked: 0,
    rect: spec.rect || { width: 120, height: 32 },
    get className() {
      return attrs.class || '';
    },
    get id() {
      return attrs.id || '';
    },
    get text() {
      return typeof spec.getText === 'function' ? spec.getText() : spec.text || '';
    },
    get innerText() {
      return this.text;
    },
    get textContent() {
      return this.text;
    },
    get value() {
      return typeof spec.getValue === 'function' ? spec.getValue() : spec.value || '';
    },
    set value(next) {
      if (typeof spec.setValue === 'function') spec.setValue(String(next));
    },
    getAttribute(name) {
      if (name === 'class') return attrs.class || null;
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    setAttribute(name, value) {
      attrs[name] = String(value);
    },
    getBoundingClientRect() {
      const { width, height } = el.rect;
      return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 };
    },
    getClientRects() {
      return el.rect.width > 0 ? [el.getBoundingClientRect()] : [];
    },
    click() {
      el.clicked += 1;
      spec.onClick?.(el);
    },
    focus() {
      spec.onFocus?.(el);
    },
    appendChild(child) {
      child.parent = el;
      el.children.push(child);
      return child;
    }
  };
  return el;
}

/**
 * 造一个 CSDN 编辑页/草稿箱页的最小替身。
 *
 * @param {object} [options]
 * @param {string} [options.url]            当前页面 URL（决定登录态 / 草稿箱 / 编辑页）
 * @param {string} [options.title]          标题输入框的当前值
 * @param {string} [options.mdText]         编辑区当前正文（用户可能已在网页里手改）
 * @param {boolean} [options.editorReady]   编辑区是否可见（false → 无编辑器）
 * @param {Array}  [options.buttons]        [{ label, visible?, attrs? }]
 * @param {Array}  [options.images]         [{ src, naturalWidth?, naturalHeight?, completed?, className? }]
 * @param {string} [options.saveStatusText] 页面上的「文章已保存」提示文本
 * @param {string} [options.pageText]       document.body.innerText
 * @param {Function} [options.onClick]      (node, state, clicks) 点击后钩子，可改 state
 */
export function createCsdnPage(options = {}) {
  const state = {
    url: options.url ?? 'https://editor.csdn.net/md/',
    title: options.title ?? '',
    mdText: options.mdText ?? '',
    saveStatusText: options.saveStatusText ?? ''
  };

  const clicks = [];
  const scripts = [];
  let activeElement = null;

  const titleInput = makeElement('input', {
    attrs: { class: 'article-bar__title', placeholder: '请输入文章标题' },
    rect: { width: 480, height: 40 },
    getValue: () => state.title,
    setValue: (next) => {
      state.title = next;
    },
    onFocus: (el) => {
      activeElement = el;
    }
  });

  const mdEditor = makeElement('div', {
    attrs: { class: 'editor__inner', contenteditable: 'true' },
    rect: options.editorReady === false ? { width: 0, height: 0 } : { width: 800, height: 600 },
    getText: () => state.mdText,
    onFocus: (el) => {
      activeElement = el;
    }
  });

  const body = makeElement('div', {
    attrs: { id: 'page-body' },
    text: options.pageText ?? '',
    rect: { width: 1200, height: 800 }
  });
  body.appendChild(titleInput);
  body.appendChild(mdEditor);

  for (const spec of options.buttons ?? []) {
    const btn = makeElement('button', {
      attrs: { class: spec.className ?? 'btn', ...(spec.attrs || {}) },
      text: spec.label ?? '',
      rect: spec.visible === false ? { width: 0, height: 0 } : { width: 96, height: 32 },
      onClick: (node) => {
        // 记录点击瞬间页面上的内容：这就是「按钮实际收到的内容」。
        clicks.push({
          label: node.innerText.trim(),
          title: state.title,
          mdText: state.mdText,
          url: state.url
        });
        options.onClick?.(node, state, clicks);
      }
    });
    body.appendChild(btn);
  }

  const statusSpan = makeElement('span', {
    attrs: { class: 'save-status' },
    rect: { width: 120, height: 20 },
    getText: () => state.saveStatusText
  });
  body.appendChild(statusSpan);

  for (const spec of options.images ?? []) {
    const img = makeElement('img', {
      attrs: { src: spec.src ?? '', ...(spec.className ? { class: spec.className } : {}) },
      rect: { width: 640, height: 420 }
    });
    img.complete = spec.completed !== false;
    img.naturalWidth = spec.naturalWidth ?? 800;
    img.naturalHeight = spec.naturalHeight ?? 600;
    img.currentSrc = spec.src ?? '';
    img.src = spec.src ?? '';
    body.appendChild(img);
  }

  const documentRef = {
    body,
    get activeElement() {
      return activeElement;
    },
    set activeElement(value) {
      activeElement = value;
    },
    querySelectorAll(selector) {
      const compounds = parseSelector(selector);
      return walk(body).filter((el) => compounds.some((compound) => matches(el, compound)));
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    createRange() {
      return {
        selectNodeContents() {},
        collapse() {},
        setStart() {},
        setEnd() {}
      };
    }
  };

  function makeContext() {
    return vm.createContext({
      URL,
      location: { href: state.url },
      document: documentRef,
      window: { getSelection: () => null },
      Node: { TEXT_NODE: 3 },
      HTMLInputElement: { prototype: {} },
      Event: class Event {},
      KeyboardEvent: class KeyboardEvent {},
      console
    });
  }

  const wc = {
    getURL: () => state.url,
    isDestroyed: () => false,
    async executeJavaScript(code, userGesture) {
      scripts.push({ code, userGesture: Boolean(userGesture) });
      return vm.runInContext(code, makeContext(), {
        filename: 'csdn-adapter-script.js',
        timeout: 2000
      });
    }
  };

  return {
    wc,
    document: documentRef,
    state,
    clicks,
    scripts,
    setUrl(next) {
      state.url = next;
    },
    setTitle(next) {
      state.title = next;
    },
    setMdText(next) {
      state.mdText = next;
    },
    setSaveStatusText(next) {
      state.saveStatusText = next;
    }
  };
}
