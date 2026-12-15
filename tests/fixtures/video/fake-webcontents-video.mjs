// Offline WebContents + minimal DOM test double for Douyin & Kuaishou video adapters.
// Runs REAL compiled scripts from dist-electron/main/adapters/{douyin,kuaishou,video-web-common}.js
// inside node:vm without Electron, real browsers, or any network traffic.

import vm from 'node:vm';

const SIMPLE_TOKEN_RE = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([^\]]+)\]/g;

function parseCompound(source) {
  const compound = { tag: null, id: null, classes: [], attrs: [] };
  let match;
  SIMPLE_TOKEN_RE.lastIndex = 0;
  while ((match = SIMPLE_TOKEN_RE.exec(source))) {
    if (match[1]) {
      compound.tag = match[1].toLowerCase();
    } else if (match[2]) {
      compound.id = match[2];
    } else if (match[3]) {
      compound.classes.push(match[3]);
    } else if (match[4]) {
      const attr = match[4].match(/^([\w-]+)\s*(\*?=|\^=)?\s*(?:["']([^"']*)["'])?$/);
      if (attr) {
        compound.attrs.push({ name: attr[1], op: attr[2] || null, value: attr[3] ?? null });
      }
    }
  }
  return compound;
}

function matchesCompound(el, compound) {
  if (!el || el.tagName === '#ROOT') return false;
  if (compound.tag && el.tagName.toLowerCase() !== compound.tag) return false;
  if (compound.id && el.id !== compound.id) return false;
  const clsList = (el.attrs.class || '').split(/\s+/).filter(Boolean);
  for (const cls of compound.classes) {
    if (!clsList.includes(cls)) return false;
  }
  for (const attr of compound.attrs) {
    const has = Object.prototype.hasOwnProperty.call(el.attrs, attr.name);
    const val = has ? String(el.attrs[attr.name]) : null;
    if (!attr.op) {
      if (!has) return false;
    } else if (attr.op === '=') {
      if (val !== attr.value) return false;
    } else if (attr.op === '*=') {
      if (val === null || !val.includes(attr.value)) return false;
    } else if (attr.op === '^=') {
      if (val === null || !val.startsWith(attr.value)) return false;
    }
  }
  return true;
}

function matchesChain(el, chain) {
  if (chain.length === 0) return false;
  if (!matchesCompound(el, chain[chain.length - 1])) return false;
  let cur = el.parentElement;
  for (let i = chain.length - 2; i >= 0; i -= 1) {
    while (cur && !matchesCompound(cur, chain[i])) {
      cur = cur.parentElement;
    }
    if (!cur) return false;
    cur = cur.parentElement;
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

function walkElements(root, out = []) {
  for (const child of root.children) {
    out.push(child);
    walkElements(child, out);
  }
  return out;
}

let nextNodeId = 1;

function createElement(tag, spec = {}) {
  const attrs = { ...(spec.attrs || {}) };
  let textVal = spec.text ?? '';
  let valueVal = spec.value ?? '';
  const el = {
    __nodeId: nextNodeId++,
    tagName: tag.toUpperCase(),
    attrs,
    children: [],
    parentElement: null,
    isConnected: true,
    disabled: Boolean(spec.disabled),
    rect: spec.rect || { width: 140, height: 36 },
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
    get childElementCount() {
      return el.children.length;
    },
    matches(selector) {
      return parseSelectorList(selector).some(chain => matchesChain(el, chain));
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    get nextElementSibling() {
      if (!el.parentElement) return null;
      const idx = el.parentElement.children.indexOf(el);
      return idx >= 0 ? el.parentElement.children[idx + 1] ?? null : null;
    },
    get innerText() {
      return typeof spec.getText === 'function' ? spec.getText() : textVal;
    },
    set innerText(v) {
      textVal = String(v ?? '');
      if (typeof spec.setText === 'function') spec.setText(textVal);
    },
    get textContent() {
      return this.innerText;
    },
    set textContent(v) {
      this.innerText = v;
    },
    get value() {
      return typeof spec.getValue === 'function' ? spec.getValue() : valueVal;
    },
    set value(v) {
      valueVal = String(v ?? '');
      if (typeof spec.setValue === 'function') spec.setValue(valueVal);
    },
    getAttribute(name) {
      if (name === 'class') return attrs.class ?? null;
      return Object.prototype.hasOwnProperty.call(attrs, name) ? String(attrs[name]) : null;
    },
    setAttribute(name, val) {
      attrs[name] = String(val);
      spec.onSetAttribute?.(name, String(val));
    },
    getBoundingClientRect() {
      if (el.style.display === 'none') {
        return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 };
      }
      const { width, height } = el.rect;
      return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 };
    },
    focus() {
      spec.onFocus?.(el);
    },
    click() {
      spec.onClick?.(el);
    },
    dispatchEvent(_ev) {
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
      const all = walkElements(el);
      return all.filter((node) => chains.some((chain) => matchesChain(node, chain)));
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  };
  return el;
}

const PUBLISH_LABEL_RE = /发布|publish|post\s*now|submit/i;

/**
 * Create an offline mock WebContents for Douyin or Kuaishou video creator forms.
 *
 * @param {'douyin' | 'kuaishou'} platform
 * @param {object} [opts]
 */
export function createVideoCreatorPage(platform, opts = {}) {
  const defaultUrl =
    platform === 'douyin'
      ? 'https://creator.douyin.com/creator-micro/content/upload'
      : 'https://cp.kuaishou.com/article/publish/video';

  const state = {
    url: opts.url ?? defaultUrl,
    loginRequired: Boolean(opts.loginRequired),
    manualVerification: Boolean(opts.manualVerification),
    layoutBroken: Boolean(opts.layoutBroken),
    uploadWillFail: Boolean(opts.uploadWillFail),
    uploadPollsBeforeComplete: opts.uploadPollsBeforeComplete ?? 1,
    draftButtonLabel: opts.draftButtonLabel ?? null, // e.g. '存草稿' or null (fill-only)
    titleValue: opts.initialTitle ?? '',
    descriptionValue: opts.initialDescription ?? '',
    uploadState: opts.initialUploadState ?? 'idle', // 'idle' | 'uploading' | 'completed' | 'failed'
    coverModalOpen: false,
    coverApplied: false,
    ksCoverOpenerMarked: false,
    ksDescMarked: false,
    draftSaved: false,
    draftSavedText: '',
    extraBodyText: opts.extraBodyText ?? '',
    attachedVideoFiles: [],
    attachedCoverFiles: [],
    clicks: [],
    publishClickCount: 0,
    draftClickCount: 0,
    uploadPollCount: 0,
    loadURLCalls: []
  };

  let activeElement = null;
  const root = createElement('#ROOT', { rect: { width: 1280, height: 800 } });
  const nodeById = new Map();

  function registerTree(el) {
    nodeById.set(el.__nodeId, el);
    for (const c of el.children) registerTree(c);
  }

  function recordClick(label, extra) {
    const clean = String(label || '').trim();
    state.clicks.push({ label: clean, ...(extra || {}) });
    if (PUBLISH_LABEL_RE.test(clean) && !/草稿/.test(clean)) {
      state.publishClickCount += 1;
    }
  }

  function rebuildDom() {
    root.children.length = 0;
    nodeById.clear();

    const body = createElement('body', {
      rect: { width: 1280, height: 800 },
      getText: () => {
        const parts = [];
        if (state.loginRequired) parts.push('扫码登录 立即登录 创作者登录');
        if (state.manualVerification) parts.push('为确保是本人操作，请输入验证码完成安全验证');
        if (state.uploadState === 'uploading') parts.push('视频上传中...');
        if (state.uploadState === 'completed') parts.push('上传完成 重新上传');
        if (state.uploadState === 'failed') parts.push('上传失败，请重试');
        if (state.draftSaved && state.draftSavedText) parts.push(state.draftSavedText);
        if (state.extraBodyText) parts.push(state.extraBodyText);
        return parts.join('\n');
      }
    });
    root.appendChild(body);

    if (state.loginRequired) {
      if (platform === 'kuaishou') {
        body.appendChild(createElement('main', { attrs: { id: 'login-form' }, rect: { width: 400, height: 320 } }));
      }
      registerTree(root);
      return { body };
    }

    if (state.layoutBroken) {
      // Page changed completely — no upload input, no editors, only a publish button
      const publishBtn = createElement('button', {
        text: '发布',
        onClick: () => recordClick('发布')
      });
      body.appendChild(publishBtn);
      registerTree(root);
      return { body };
    }

    // Video file input
    const uploadContainer = createElement('div', { attrs: { class: 'container-upload' } });
    const videoInput = createElement('input', {
      attrs:
        platform === 'douyin'
          ? { class: 'upload-btn-input', type: 'file', accept: 'video/mp4,video/*' }
          : { type: 'file', accept: 'video/mp4,video/*' }
    });
    uploadContainer.appendChild(videoInput);
    body.appendChild(uploadContainer);

    // Media preview visible once upload is completed
    const previewWrap = createElement('div', {
      attrs: { class: platform === 'douyin' ? 'long-card-preview' : 'progress-div' },
      display: state.uploadState === 'completed' ? 'block' : 'none'
    });
    const videoPreview = createElement('video', {
      attrs: platform === 'douyin' ? { src:'https://preview.example.test/video' } : {},
      display: state.uploadState === 'completed' ? 'block' : 'none',
      rect: { width: 320, height: 180 }
    });
    if (platform === 'douyin') videoPreview[Symbol.for('gaochuang.douyin.currentMediaSource')] = { source:'https://preview.example.test/video', identity:'fake-video' };
    previewWrap.appendChild(videoPreview);
    body.appendChild(previewWrap);

    // Douyin exposes upload state through a visible status widget, not arbitrary page text.
    if (platform === 'douyin' && state.uploadState !== 'idle') {
      const label = { uploading: '视频上传中…', completed: '视频上传完成', failed: '上传失败' }[state.uploadState];
      body.appendChild(createElement('div', { attrs: { role: 'status' }, text: label }));
    }

    // Editor fields
    if (platform === 'douyin') {
      const titleWrap = createElement('div', { attrs: { class: 'title-input' } });
      const titleInput = createElement('input', {
        attrs: { type: 'text', placeholder: '填写作品标题，为作品获得更多流量' },
        getValue: () => state.titleValue,
        setValue: (v) => {
          state.titleValue = v;
        },
        onFocus: (el) => {
          activeElement = el;
        }
      });
      titleWrap.appendChild(titleInput);
      body.appendChild(titleWrap);

      const editorContainer = createElement('div', { attrs: { class: 'editor-kit-editor-container' } });
      const descEditor = createElement('div', {
        attrs: { contenteditable: 'true', class: 'zone-container' },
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
      });
      editorContainer.appendChild(descEditor);
      body.appendChild(editorContainer);

      // Cover button
      const coverBtn = createElement('button', {
        text: '选择封面',
        onClick: () => {
          recordClick('选择封面');
          state.coverModalOpen = true;
        }
      });
      body.appendChild(coverBtn);

      if (state.coverModalOpen) {
        const modal = createElement('div', { attrs: { class: 'semi-modal-content' }, rect: { width: 520, height: 420 } });
        const tabBtn = createElement('button', {
          text: '设置竖封面',
          onClick: () => recordClick('设置竖封面')
        });
        const uploadWrap = createElement('div', { attrs: { class: 'semi-upload' } });
        const coverInput = createElement('input', {
          attrs: { class: 'semi-upload-hidden-input', type: 'file', accept: 'image/png,image/jpeg' }
        });
        uploadWrap.appendChild(coverInput);
        const doneBtn = createElement('button', {
          text: '完成',
          onClick: () => {
            recordClick('完成');
            state.coverApplied = true;
            state.coverModalOpen = false;
          }
        });
        modal.appendChild(tabBtn);
        modal.appendChild(uploadWrap);
        modal.appendChild(doneBtn);
        body.appendChild(modal);
      }
    } else {
      // Kuaishou: single merged 「描述」 editor
      const descRow = createElement('div', { attrs: { class: 'ks-desc-row' } });
      const descLabel = createElement('label', { text: '描述' });
      const descEditor = createElement('div', {
        attrs: {
          contenteditable: 'true',
          class: 'ks-caption-editor',
          ...(state.ksDescMarked ? { 'data-gc-kuaishou-desc': 'true' } : {})
        },
        getText: () => state.descriptionValue,
        setText: (v) => {
          state.descriptionValue = v;
        },
        onSetAttribute: (name, val) => {
          if (name === 'data-gc-kuaishou-desc' && val === 'true') state.ksDescMarked = true;
        },
        onFocus: (el) => {
          activeElement = el;
        },
        onClick: (el) => {
          activeElement = el;
        }
      });
      descRow.appendChild(descLabel);
      descRow.appendChild(descEditor);
      body.appendChild(descRow);

      // Kuaishou cover section
      const coverSection = createElement('div', { attrs: { class: 'ks-cover-wrap' } });
      const coverLabelBox = createElement('div');
      const coverLabel = createElement('span', { text: '封面设置' });
      coverLabelBox.appendChild(coverLabel);
      const coverOpenerWrap = createElement('div');
      const coverOpener = createElement('div', {
        text: '选择封面',
        attrs: state.ksCoverOpenerMarked ? { 'data-gc-ks-cover-opener': 'true' } : {},
        onSetAttribute: (name, val) => {
          if (name === 'data-gc-ks-cover-opener' && val === 'true') state.ksCoverOpenerMarked = true;
        },
        onClick: () => {
          recordClick('选择封面');
          state.coverModalOpen = true;
        }
      });
      coverOpenerWrap.appendChild(coverOpener);
      coverSection.appendChild(coverLabelBox);
      coverSection.appendChild(coverOpenerWrap);
      body.appendChild(coverSection);

      if (state.coverModalOpen) {
        const modal = createElement('div', {
          attrs: { role: 'document', class: 'ant-modal ant-modal-content' },
          rect: { width: 520, height: 420 }
        });
        const tabBtn = createElement('button', {
          text: '上传封面',
          onClick: () => recordClick('上传封面')
        });
        const coverInput = createElement('input', {
          attrs: { type: 'file', accept: 'image/png,image/jpeg' }
        });
        const confirmBtn = createElement('button', {
          text: '确认',
          onClick: () => {
            recordClick('确认');
            state.coverApplied = true;
            state.coverModalOpen = false;
          }
        });
        modal.appendChild(tabBtn);
        modal.appendChild(coverInput);
        modal.appendChild(confirmBtn);
        body.appendChild(modal);
      }
    }

    // Optional explicit draft button (ONLY when configured)
    if (state.draftButtonLabel) {
      const draftBtn = createElement('button', {
        text: state.draftButtonLabel,
        onClick: () => {
          state.draftClickCount += 1;
          recordClick(state.draftButtonLabel);
          state.draftSaved = true;
          state.draftSavedText = '已保存草稿';
        }
      });
      body.appendChild(draftBtn);
    }

    // Publish button (always present, enabled once upload completes — MUST NEVER be clicked!)
    const publishBtn = createElement('button', {
      text: '发布',
      disabled: state.uploadState !== 'completed',
      attrs: state.uploadState === 'completed' ? {} : { 'aria-disabled': 'true' },
      onClick: () => recordClick('发布')
    });
    body.appendChild(publishBtn);

    registerTree(root);
    return { body };
  }

  let persistedLastEl = null;
  let persistedActiveEditor = null;
  let debuggerAttached = false;

  const wc = {
    getURL() {
      return state.url;
    },
    isDestroyed() {
      return false;
    },
    async loadURL(nextUrl) {
      state.loadURLCalls.push(nextUrl);
      state.url = nextUrl;
    },
    debugger: {
      isAttached() {
        return debuggerAttached;
      },
      attach() {
        debuggerAttached = true;
      },
      detach() {
        debuggerAttached = false;
      },
      async sendCommand(method, params = {}) {
        if (method === 'DOM.enable') return {};
        if (method === 'DOM.getDocument') {
          rebuildDom();
          return { root: { nodeId: root.__nodeId } };
        }
        if (method === 'DOM.querySelectorAll') {
          const matches = root.querySelectorAll(params.selector || '');
          return { nodeIds: matches.map((m) => m.__nodeId) };
        }
        if (method === 'DOM.setFileInputFiles') {
          const el = nodeById.get(params.nodeId);
          const files = params.files || [];
          const accept = el?.getAttribute('accept') || '';
          if (state.coverModalOpen || accept.includes('image')) {
            state.attachedCoverFiles.push(...files);
          } else {
            state.attachedVideoFiles.push(...files);
            state.uploadPollCount = 0;
            if (state.uploadWillFail) {
              state.uploadState = 'failed';
            } else if (state.uploadPollsBeforeComplete <= 0) {
              state.uploadState = 'completed';
            } else {
              state.uploadState = 'uploading';
            }
          }
          return {};
        }
        return {};
      }
    },
    async executeJavaScript(code) {
      // Advance simulated upload progress on each DOM snapshot poll after video attach
      if (state.uploadState === 'uploading' && String(code).includes('uploadState')) {
        state.uploadPollCount += 1;
        if (state.uploadPollCount >= state.uploadPollsBeforeComplete) {
          state.uploadState = 'completed';
        }
      }

      const { body } = rebuildDom();
      const doc = {
        body,
        querySelector: (sel) => root.querySelector(sel),
        querySelectorAll: (sel) => root.querySelectorAll(sel),
        createRange: () => ({ selectNodeContents() {} }),
        execCommand: (cmd, _ui, val) => {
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

      const sandboxWindow = {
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
        getSelection: () => ({ removeAllRanges() {}, addRange() {} })
      };

      class FakeEvent {
        constructor(type, init = {}) {
          this.type = type;
          this.bubbles = Boolean(init.bubbles);
        }
      }
      class FakeInputEvent extends FakeEvent {
        constructor(type, init = {}) {
          super(type, init);
          this.inputType = init.inputType || '';
          this.data = init.data || '';
        }
      }

      const context = vm.createContext({
        window: sandboxWindow,
        document: doc,
        location: new URL(state.url),
        URL,
        getComputedStyle: (el) => el?.style || { display: 'block', visibility: 'visible', opacity: '1' },
        HTMLInputElement: { prototype: {} },
        HTMLTextAreaElement: { prototype: {} },
        Event: FakeEvent,
        InputEvent: FakeInputEvent
      });
      return vm.runInContext(code, context);
    }
  };

  return { wc, state };
}
