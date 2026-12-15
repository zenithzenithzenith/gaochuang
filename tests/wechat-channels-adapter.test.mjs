// 微信视频号（wechat-channels）离线适配器与交付契约测试：
// 覆盖 Wujie Shadow DOM 遍历、扫码/实名验证拦截、只填不发与原创声明隔离、
// 封面裁剪弹窗（新版统一卡片 + 旧版竖图卡片）、平台存稿与重开同一条草稿读回核对、
// 发布包导出、独立会话分区与本地 AI 生成。无真实视频号账号，真实在线存稿标为待实测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  WECHAT_CHANNELS_DRAFTBOX_URL,
  WECHAT_CHANNELS_HOME_URL,
  WECHAT_CHANNELS_MANUAL_FIELDS,
  WECHAT_CHANNELS_SELECTOR_EVIDENCE,
  WECHAT_CHANNELS_UPLOAD_URL,
  extractDraftIdFromUrl,
  extractUniqueOfficialEditUrl,
  fillWechatChannelsDraft,
  inspectWechatChannelsPage,
  saveWechatChannelsDraft,
  verifyWechatChannelsReopenedDraft,
  wechatChannelsVideoAdapter
} from '../dist-electron/main/adapters/wechat-channels.js';
import { migrateProjectDocument } from '../dist-electron/shared/project-migration.js';
import {
  WECHAT_CHANNELS_LIMITS,
  composeWechatChannelsDescription,
  decideFillOnlyClick,
  deriveWechatChannelsShortTitle,
  validateWechatChannelsDraft
} from '../dist-electron/shared/video-adapters.js';
import { classifyWindowOpen, resolveCardBackAction } from '../dist-electron/shared/navigation.js';
import { exportVideoPublishBundle } from '../dist-electron/main/adapters/video-export.js';
import { generateLocalDraftForPlatform } from '../dist-electron/main/agent.js';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN_INDEX_SOURCE = path.join(HERE, '..', 'src', 'main', 'index.ts');
const FAST_OPTS = { pollIntervalMs: 10, uploadTimeoutMs: 1200, requiredStablePolls: 2 };

/* ---------------- 1. 契约、规则、安全守卫与路由 ---------------- */

test('wechatChannelsVideoAdapter 表面契约、独立会话分区与官方 URL', () => {
  assert.equal(wechatChannelsVideoAdapter.platform, 'wechat-channels');
  assert.equal(wechatChannelsVideoAdapter.uploadUrl, WECHAT_CHANNELS_UPLOAD_URL);
  assert.equal(wechatChannelsVideoAdapter.draftBoxUrl, WECHAT_CHANNELS_DRAFTBOX_URL);
  assert.equal(WECHAT_CHANNELS_HOME_URL, 'https://channels.weixin.qq.com/platform');
  assert.equal(WECHAT_CHANNELS_UPLOAD_URL, 'https://channels.weixin.qq.com/platform/post/create');
  assert.equal(WECHAT_CHANNELS_DRAFTBOX_URL, 'https://channels.weixin.qq.com/platform/post/list');
  assert.equal(WECHAT_CHANNELS_SELECTOR_EVIDENCE, 'upstream_mit_reference_pending_live_test');
  assert.deepEqual([...WECHAT_CHANNELS_MANUAL_FIELDS], ['登录验证', '原创声明', '最终发布']);
  for (const fn of ['snapshotDom', 'inspectPage', 'fillDraft', 'saveDraft', 'verifyReopenedDraft']) {
    assert.equal(typeof wechatChannelsVideoAdapter[fn], 'function', `${fn} 必须存在`);
  }

  // 独立登录会话分区契约核查
  const mainSource = fs.readFileSync(MAIN_INDEX_SOURCE, 'utf8');
  assert.match(
    mainSource,
    /'wechat-channels':\s*'persist:gaochuang-wechat-channels'/,
    '微信视频号必须使用独立登录会话分区 persist:gaochuang-wechat-channels'
  );
});

test('视频号文案拼接、短标题规则（6-16 字绝不编造补字）与只填不发/禁点原创声明守卫', () => {
  assert.equal(composeWechatChannelsDescription('稿窗新版实测', '一段简洁简介'), '稿窗新版实测\n一段简洁简介');
  assert.equal(composeWechatChannelsDescription('  ', '仅正文'), '仅正文');

  // 短标题不足 6 字返回 null，绝不编造补字
  assert.equal(deriveWechatChannelsShortTitle('短标题'), null);
  assert.equal(deriveWechatChannelsShortTitle('五个字标题'), null);
  // 6-16 字原样返回（去除不允许符号）
  assert.equal(deriveWechatChannelsShortTitle('稿窗视频号实测演示'), '稿窗视频号实测演示');
  // 超过 16 字按 16 字符截断
  const trimmed = deriveWechatChannelsShortTitle('这是一个超过十六个字的视频号长标题需要截断到十六字以内');
  assert.equal(Array.from(trimmed).length, 16);

  // 本地校验
  const ok = validateWechatChannelsDraft(
    { title: '稿窗视频号实测', body: '支持扫码、AI 生成与草稿重开核对。', topics: ['效率工具', '独立开发'] },
    { videoPath: 'C:\\demo.mp4', coverPath: 'C:\\cover.png' }
  );
  assert.equal(ok.valid, true, ok.errors.join('；'));

  const missingVideo = validateWechatChannelsDraft(
    { title: '稿窗视频号实测', body: '正文', topics: [] },
    { videoPath: null }
  );
  assert.equal(missingVideo.valid, false);
  assert.match(missingVideo.errors[0], /绑定本地视频/);

  const tooLongDesc = validateWechatChannelsDraft(
    { title: '标题', body: '文'.repeat(WECHAT_CHANNELS_LIMITS.maxDescriptionWithTagsChars + 5), topics: [] },
    { videoPath: 'C:\\demo.mp4' }
  );
  assert.equal(tooLongDesc.valid, false);
  assert.match(tooLongDesc.errors[0], /1000/);

  const tooManyTags = validateWechatChannelsDraft(
    { title: '标题', body: '正文', topics: Array.from({ length: 11 }, (_, i) => `话题${i + 1}`) },
    { videoPath: 'C:\\demo.mp4' }
  );
  assert.equal(tooManyTags.valid, false);
  assert.match(tooManyTags.errors[0], /10/);

  // 只填不发守卫：严格拦住发表、发表动态、定时发表、声明原创、原创声明
  for (const forbidden of ['发表', '发表动态', '发布', '定时发表', '声明原创', '原创声明', '确认发布']) {
    const decision = decideFillOnlyClick('save_draft', forbidden);
    assert.equal(decision.allowed, false, `必须拦住危险按钮：${forbidden}`);
  }
  assert.equal(decideFillOnlyClick('save_draft', '保存草稿').allowed, true);
  assert.equal(decideFillOnlyClick('confirm_cover', '确定').allowed, true);
  assert.equal(decideFillOnlyClick('confirm_cover', '确认').allowed, true);
});

test('视频号窗口路由与安全返回规则', () => {
  assert.equal(
    classifyWindowOpen('wechat-channels', 'https://channels.weixin.qq.com/platform/post/list', 'foreground-tab'),
    'in-card'
  );
  assert.equal(
    classifyWindowOpen('wechat-channels', 'https://open.weixin.qq.com/connect/qrconnect?appid=1', 'new-window'),
    'popup-window'
  );
  assert.equal(
    classifyWindowOpen('wechat-channels', 'https://example.com/help', 'foreground-tab'),
    'external'
  );

  const back = resolveCardBackAction('wechat-channels', 'https://open.weixin.qq.com/login', ['https://open.weixin.qq.com/login'], 0);
  assert.equal(back.action, 'navigate-home');
  assert.equal(back.url, WECHAT_CHANNELS_UPLOAD_URL);
});

/* ---------------- 2. 模拟 Wujie Shadow DOM 宿主 ---------------- */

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
  if (!el || el.tagName === '#ROOT' || el.tagName === '#SHADOW') return false;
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

function walkTree(root, out = []) {
  for (const child of root.children) {
    out.push(child);
    walkTree(child, out);
  }
  return out;
}

function createMockNode(tag, spec = {}) {
  const attrs = { ...(spec.attrs || {}) };
  let text = spec.text ?? '';
  let value = spec.value ?? '';
  const datasetTarget = {};
  const dataset = new Proxy(datasetTarget, {
    set(target, prop, val) {
      target[prop] = String(val);
      const attrName = 'data-' + String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      attrs[attrName] = String(val);
      return true;
    },
    deleteProperty(target, prop) {
      delete target[prop];
      const attrName = 'data-' + String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      delete attrs[attrName];
      return true;
    }
  });
  const el = {
    tagName: tag.toUpperCase(),
    attrs,
    dataset,
    children: [],
    parentElement: null,
    shadowRoot: null,
    isConnected: true,
    disabled: Boolean(spec.disabled),
    rect: spec.rect ?? { width: 160, height: 40 },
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
      if (typeof spec.getText === 'function') return spec.getText();
      if (text) return text;
      return el.children.map((c) => c.innerText).filter(Boolean).join('\n');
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
    get accept() {
      return attrs.accept || '';
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? String(attrs[name]) : null;
    },
    setAttribute(name, v) {
      attrs[name] = String(v);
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
      if (selector.trim() === '*') return walkTree(el);
      const chains = parseSelectorList(selector);
      return walkTree(el).filter((node) => chains.some((chain) => matchesChain(node, chain)));
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  };
  return el;
}

/**
 * 模拟微信视频号 Wujie 微前端（Shadow DOM）发表页与草稿箱。
 */
function createWechatChannelsMockPage(opts = {}) {
  const state = {
    url: opts.url ?? WECHAT_CHANNELS_UPLOAD_URL,
    qrVisible: Boolean(opts.qrVisible),
    qrScanned: Boolean(opts.qrScanned),
    qrExpired: Boolean(opts.qrExpired),
    loginRequired: Boolean(opts.loginRequired),
    manualVerification: Boolean(opts.manualVerification),
    initToast: Boolean(opts.initToast),
    initPollsRemaining: opts.initPollsRemaining ?? 0,
    uploadState: opts.initialUploadState ?? 'idle',
    uploadPollsBeforeComplete: opts.uploadPollsBeforeComplete ?? 1,
    uploadPollCount: 0,
    uploadWillFail: Boolean(opts.uploadWillFail),
    hasDraftButton: opts.hasDraftButton ?? true,
    unifiedCover: opts.unifiedCover ?? true,
    hasShortTitleInput: opts.hasShortTitleInput ?? true,
    hasDirectEditPopover: opts.hasDirectEditPopover ?? true,
    hasCropDialog: opts.hasCropDialog ?? true,
    descriptionText: opts.initialDescription ?? '',
    shortTitleValue: opts.initialShortTitle ?? '',
    draftId: opts.initialDraftId ?? null,
    draftIdAssignedOnSave: 'draftIdAssignedOnSave' in opts ? opts.draftIdAssignedOnSave : 'wxch_draft_42',
    videoEvidenceName: opts.videoEvidenceName ?? null,
    coverEvidenceName: opts.coverEvidenceName ?? null,
    directEditPopoverOpen: false,
    coverDialogOpen: false,
    cropDialogOpen: false,
    coverApplied: false,
    publishClickCount: 0,
    originalClickCount: 0,
    draftClickCount: 0,
    clicks: [],
    attachedVideos: [],
    attachedCovers: [],
    lifecycleCommands: []
  };

  let persistedEditorEl = null;
  let windowStore = {
    __gcLastGuardedEl: null,
    __gcWechatChannelsSaveToken: null
  };

  function recordClick(label) {
    const clean = String(label || '').trim();
    state.clicks.push(clean);
    if (/发表|发布|定时发表/.test(clean) && !/草稿/.test(clean)) state.publishClickCount += 1;
    if (/原创/.test(clean)) state.originalClickCount += 1;
  }

  function buildRoots() {
    const docRoot = createMockNode('#ROOT', { rect: { width: 1280, height: 800 } });
    const hostApp = createMockNode('wujie-app', { rect: { width: 1280, height: 800 } });
    const shadow = createMockNode('#SHADOW', { rect: { width: 1280, height: 800 } });
    hostApp.shadowRoot = shadow;
    docRoot.appendChild(hostApp);

    const statusLines = [];
    if (state.loginRequired || state.qrVisible) {
      statusLines.push('微信扫码登录 视频号助手');
      if (state.qrScanned) statusLines.push('已扫码，请在微信上确认登录');
      if (state.qrExpired) statusLines.push('二维码已过期');
    }
    if (state.manualVerification) {
      statusLines.push('实名验证：请使用管理员微信扫码完成安全验证');
    }
    if (state.initToast) {
      statusLines.push('页面初始化中...');
    }
    if (state.uploadState === 'uploading') {
      statusLines.push('50% 取消上传 处理中');
    }
    if (state.uploadState === 'failed') {
      const errBanner = createMockNode('div', {
        attrs: { class: 'status-msg error' },
        text: '上传失败，请检查文件格式'
      });
      shadow.appendChild(errBanner);
    }

    const bannerNode = createMockNode('div', {
      attrs: { class: 'mock-page-text' },
      text: statusLines.join('\n')
    });
    shadow.appendChild(bannerNode);

    if (state.qrVisible) {
      shadow.appendChild(
        createMockNode('img', {
          attrs: { class: 'qrcode', src: 'data:image/png;base64,QQ==' },
          rect: { width: 180, height: 180 }
        })
      );
    }

    const inDraftbox = /\/platform\/post\/list/i.test(state.url);
    if (!state.loginRequired && !state.qrVisible && !inDraftbox) {
      if (state.draftId) {
        shadow.appendChild(
          createMockNode('div', {
            attrs: { 'data-draft-id': state.draftId },
            text: ''
          })
        );
      }
      if (state.videoEvidenceName) {
        shadow.appendChild(
          createMockNode('div', {
            attrs: { 'data-video-name': state.videoEvidenceName },
            text: ''
          })
        );
      }
      if (state.coverEvidenceName) {
        shadow.appendChild(
          createMockNode('div', {
            attrs: { 'data-cover-name': state.coverEvidenceName },
            text: ''
          })
        );
      }

      // 视频文件上传 input（隐藏在 Shadow DOM 中）
      shadow.appendChild(
        createMockNode('input', {
          attrs: { type: 'file', accept: 'video/mp4,video/*' },
          display: 'none'
        })
      );

      // 视频描述编辑框（保持 DOM 节点对象以便保存同页标记测试，重开后重建节点）
      if (!persistedEditorEl) {
        persistedEditorEl = createMockNode('div', {
          attrs: { class: 'input-editor', contenteditable: 'true' },
          getText: () => state.descriptionText,
          setText: (v) => {
            state.descriptionText = v;
          }
        });
      }
      if (state.uploadState !== 'idle' || state.descriptionText || state.draftId) {
        shadow.appendChild(persistedEditorEl);
      }

      // 短标题框
      if (state.hasShortTitleInput && (state.uploadState !== 'idle' || state.descriptionText || state.draftId)) {
        shadow.appendChild(
          createMockNode('input', {
            attrs: { type: 'text', placeholder: '概括视频主要内容，字数建议6-16个字符，短标题' },
            getValue: () => state.shortTitleValue,
            setValue: (v) => {
              state.shortTitleValue = v;
            }
          })
        );
      }

      // 声明原创勾选框（绝不可被点击！）
      shadow.appendChild(
        createMockNode('input', {
          attrs: { type: 'checkbox', 'aria-label': '声明原创' },
          onClick: () => recordClick('声明原创')
        })
      );
      shadow.appendChild(
        createMockNode('button', {
          text: '声明原创',
          onClick: () => recordClick('声明原创')
        })
      );

      // 上传完成后的视频/封面预览区
      if (state.uploadState === 'completed') {
        shadow.appendChild(createMockNode('video', { attrs: { src: 'blob:offline-fixture' }, rect: { width: 320, height: 180 } }));
        shadow.appendChild(createMockNode('div', { attrs: { role: 'status' }, text: '上传完成' }));
        const coverWrap = createMockNode('div', {
          attrs: { class: state.unifiedCover ? 'vertical-cover-wrap unified' : 'vertical-cover-wrap' },
          text: state.unifiedCover ? '个人主页和分享卡片(3:4)' : '3:4 封面'
        });
        coverWrap.appendChild(
          createMockNode('button', {
            attrs: { class: 'edit-btn' },
            text: '编辑封面',
            onClick: () => {
              recordClick('编辑封面');
              if (state.hasDirectEditPopover) {
                state.directEditPopoverOpen = true;
              } else {
                state.coverDialogOpen = true;
              }
            }
          })
        );
        shadow.appendChild(coverWrap);
      }

      // 直接编辑浮层
      if (state.directEditPopoverOpen) {
        const pop = createMockNode('div', { attrs: { class: 'btn-directly-edit' } });
        pop.appendChild(
          createMockNode('button', {
            text: '直接编辑',
            onClick: () => {
              recordClick('直接编辑');
              state.directEditPopoverOpen = false;
              state.coverDialogOpen = true;
            }
          })
        );
        shadow.appendChild(pop);
      }

      // 封面编辑主弹窗
      if (state.coverDialogOpen) {
        const dlg = createMockNode('div', { attrs: { class: 'weui-desktop-dialog__wrp' } });
        dlg.appendChild(
          createMockNode('div', {
            attrs: { class: 'weui-desktop-dialog__title' },
            text: state.unifiedCover ? '编辑个人主页卡片' : '编辑封面'
          })
        );
        const uploader = createMockNode('div', { attrs: { class: 'single-cover-uploader-wrap' } });
        uploader.appendChild(
          createMockNode('input', {
            attrs: { type: 'file', accept: 'image/png,image/jpeg' },
            display: 'none'
          })
        );
        dlg.appendChild(uploader);
        dlg.appendChild(
          createMockNode('button', {
            text: '确认',
            disabled: state.cropDialogOpen || state.attachedCovers.length === 0,
            onClick: () => {
              recordClick('确认');
              state.coverDialogOpen = false;
              state.coverApplied = true;
            }
          })
        );
        shadow.appendChild(dlg);
      }

      // 嵌套裁剪封面图子弹窗
      if (state.cropDialogOpen) {
        const cropDlg = createMockNode('div', { attrs: { class: 'weui-desktop-dialog__wrp' } });
        cropDlg.appendChild(
          createMockNode('div', {
            attrs: { class: 'weui-desktop-dialog__title' },
            text: '裁剪封面图'
          })
        );
        cropDlg.appendChild(
          createMockNode('button', {
            text: '确定',
            onClick: () => {
              recordClick('确定');
              state.cropDialogOpen = false;
            }
          })
        );
        shadow.appendChild(cropDlg);
      }

      // 保存草稿按钮
      if (state.hasDraftButton) {
        shadow.appendChild(
          createMockNode('button', {
            text: '保存草稿',
            onClick: () => {
              recordClick('保存草稿');
              state.draftClickCount += 1;
              if (state.draftIdAssignedOnSave) {
                state.draftId = state.draftIdAssignedOnSave;
              }
            }
          })
        );
      }

      // 发表按钮（仅用于只读判断上传就绪，绝不可点击！）
      shadow.appendChild(
        createMockNode('button', {
          text: '发表',
          disabled: state.uploadState !== 'completed',
          onClick: () => recordClick('发表')
        })
      );
    }

    return docRoot;
  }

  let debuggerAttached = false;
  const wc = {
    isDestroyed: () => false,
    getURL: () => state.url,
    loadURL: async (nextUrl) => {
      state.url = nextUrl;
      persistedEditorEl = null;
      windowStore.__gcWechatChannelsSaveToken = null;
    },
    debugger: {
      isAttached: () => debuggerAttached,
      attach: () => {
        debuggerAttached = true;
      },
      detach: () => {
        debuggerAttached = false;
      },
      sendCommand: async (method, params) => {
        state.lifecycleCommands.push(method);
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression || '');
          const isCover = /cover|single-cover-uploader-wrap|image/i.test(expr);
          if (isCover && state.coverDialogOpen) {
            return { result: { objectId: 'obj-cover-input' } };
          }
          if (!isCover && !state.loginRequired && !state.qrVisible) {
            return { result: { objectId: 'obj-video-input' } };
          }
          return { result: {} };
        }
        if (method === 'Runtime.callFunctionOn') {
          return { result: { value: params.arguments ? { armed: true } : { trustedChange: true, fileMatches: false } } };
        }
        if (method === 'DOM.setFileInputFiles') {
          const files = params?.files || [];
          if (params?.objectId === 'obj-cover-input') {
            state.attachedCovers.push(...files);
            if (state.hasCropDialog) state.cropDialogOpen = true;
          } else if (params?.objectId === 'obj-video-input') {
            state.attachedVideos.push(...files);
            state.uploadState = state.uploadWillFail ? 'failed' : 'uploading';
            state.uploadPollCount = 0;
          }
          return {};
        }
        return {};
      }
    },
    executeJavaScript: async (script) => {
      if (state.initToast && state.initPollsRemaining > 0) {
        state.initPollsRemaining -= 1;
        if (state.initPollsRemaining === 0) state.initToast = false;
      }
      if (state.uploadState === 'uploading') {
        state.uploadPollCount += 1;
        if (state.uploadPollCount >= state.uploadPollsBeforeComplete) {
          state.uploadState = state.uploadWillFail ? 'failed' : 'completed';
        }
      }

      const docRoot = buildRoots();
      const document = {
        body: docRoot,
        documentElement: docRoot,
        querySelectorAll: (sel) => docRoot.querySelectorAll(sel),
        querySelector: (sel) => docRoot.querySelector(sel),
        execCommand: () => false
      };
      const sandbox = {
        window: windowStore,
        location: { href: state.url },
        document,
        getComputedStyle: (el) => el.style || { display: 'block', visibility: 'visible', opacity: '1' },
        HTMLInputElement: { prototype: {} },
        InputEvent: class InputEvent {
          constructor(type, init) {
            this.type = type;
            Object.assign(this, init || {});
          }
        },
        Event: class Event {
          constructor(type, init) {
            this.type = type;
            Object.assign(this, init || {});
          }
        },
        console
      };
      return vm.runInNewContext(script, sandbox, { timeout: 2000 });
    }
  };

  /** 模拟作者离开保存页并从草稿箱重开目标草稿（重建编辑器 DOM 并清理同页标记）。 */
  function simulateReopenDraft({
    draftId,
    descriptionText,
    shortTitleValue,
    uploadState = 'completed',
    url,
    videoEvidenceName = null,
    coverEvidenceName = null
  } = {}) {
    persistedEditorEl = null;
    windowStore.__gcWechatChannelsSaveToken = null;
    state.url =
      url ??
      (draftId
        ? `${WECHAT_CHANNELS_UPLOAD_URL}?draftId=${encodeURIComponent(draftId)}`
        : WECHAT_CHANNELS_UPLOAD_URL);
    state.draftId = draftId ?? null;
    state.descriptionText = descriptionText ?? '';
    state.shortTitleValue = shortTitleValue ?? '';
    state.uploadState = uploadState;
    state.videoEvidenceName = videoEvidenceName;
    state.coverEvidenceName = coverEvidenceName;
  }

  return { state, wc, simulateReopenDraft };
}

/* ---------------- 3. 完整场景测试 ---------------- */

test('扫码登录检测：识别二维码、已扫码待确认、过期与未登录拦截，零误点且保留本地稿件', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const qrPage = createWechatChannelsMockPage({ qrVisible: true, loginRequired: true });
  const insp = await inspectWechatChannelsPage(qrPage.wc);
  assert.equal(insp.ok, false);
  assert.equal(insp.status, 'login_required');
  assert.equal(insp.details.qrVisible, true);
  assert.match(insp.message, /扫码登录/);

  const scannedPage = createWechatChannelsMockPage({ qrVisible: true, qrScanned: true, loginRequired: true });
  const fillRes = await fillWechatChannelsDraft(
    scannedPage.wc,
    { platform: 'wechat-channels', title: '稿窗视频号实测', body: '正文内容', topics: ['效率工具'], imageIds: [] },
    { videoPath: media.videoPath, coverPath: media.coverPath },
    FAST_OPTS
  );
  assert.equal(fillRes.ok, false);
  assert.equal(fillRes.status, 'login_required');
  assert.match(fillRes.message, /确认登录/);
  assert.equal(scannedPage.state.publishClickCount, 0);
  assert.equal(scannedPage.state.originalClickCount, 0);
});

test('实名/安全验证与 Wujie 页面初始化中：停在人工确认，绝不绕过', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const verifyPage = createWechatChannelsMockPage({ manualVerification: true });
  const vRes = await fillWechatChannelsDraft(
    verifyPage.wc,
    { platform: 'wechat-channels', title: '稿窗视频号实测', body: '正文', topics: [], imageIds: [] },
    { videoPath: media.videoPath },
    FAST_OPTS
  );
  assert.equal(vRes.ok, false);
  assert.equal(vRes.status, 'manual_verification_required');
  assert.equal(verifyPage.state.publishClickCount, 0);

  const stuckInitPage = createWechatChannelsMockPage({ initToast: true, initPollsRemaining: 99 });
  const iRes = await fillWechatChannelsDraft(
    stuckInitPage.wc,
    { platform: 'wechat-channels', title: '稿窗视频号实测', body: '正文', topics: [], imageIds: [] },
    { videoPath: media.videoPath },
    FAST_OPTS
  );
  assert.equal(iRes.ok, false);
  assert.equal(iRes.status, 'sdk_initializing');
});

test('完整 Shadow DOM 填表（视频+描述+话题+短标题+统一封面裁剪弹窗）：零发表点击、零原创声明点击', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const page = createWechatChannelsMockPage({
    unifiedCover: true,
    hasDirectEditPopover: true,
    hasCropDialog: true,
    uploadPollsBeforeComplete: 2
  });
  const draft = {
    platform: 'wechat-channels',
    title: '稿窗视频号实测演示',
    body: '一条本地视频同步生成视频号文案与短标题。',
    topics: ['效率工具', '独立开发'],
    imageIds: []
  };

  const res = await fillWechatChannelsDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath, coverPath: media.coverPath },
    FAST_OPTS
  );
  assert.equal(res.ok, true, res.message);
  assert.equal(res.status, 'filled_awaiting_confirm');
  assert.equal(res.details.publishTriggered, false);
  assert.equal(res.details.originalDeclarationTouched, false);
  assert.deepEqual(page.state.attachedVideos, [media.videoPath]);
  assert.deepEqual(page.state.attachedCovers, [media.coverPath]);
  assert.equal(page.state.coverApplied, true, '封面裁剪与主弹窗确认应全部完成');
  assert.equal(page.state.shortTitleValue, '稿窗视频号实测演示');
  assert.match(page.state.descriptionText, /稿窗视频号实测演示/);
  assert.match(page.state.descriptionText, /#效率工具/);
  assert.match(page.state.descriptionText, /#独立开发/);
  assert.equal(page.state.publishClickCount, 0, '严禁点击发表按钮');
  assert.equal(page.state.originalClickCount, 0, '严禁触碰原创声明控件');
  assert.ok(page.state.lifecycleCommands.includes('Page.bringToFront'), '应激活 Wujie 生命周期');
});

test('旧版竖图封面入口（无直接编辑浮层）与短标题不足 6 字时不强行填入', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const page = createWechatChannelsMockPage({
    unifiedCover: false,
    hasDirectEditPopover: false,
    hasCropDialog: false
  });
  const draft = {
    platform: 'wechat-channels',
    title: '短标题',
    body: '短标题不足六个字时，适配器不得编造补字填入短标题框。',
    topics: ['桌面应用'],
    imageIds: []
  };

  const res = await fillWechatChannelsDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath, coverPath: media.coverPath },
    FAST_OPTS
  );
  assert.equal(res.ok, true, res.message);
  assert.equal(page.state.shortTitleValue, '', '不足 6 字不得强行填短标题');
  assert.equal(page.state.coverApplied, true);
  assert.equal(page.state.publishClickCount, 0);
  assert.equal(page.state.originalClickCount, 0);
});

test('平台存稿仅标记待核对，只有离开并重开同一条草稿且内容匹配后才标记已核对', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const page = createWechatChannelsMockPage({ draftIdAssignedOnSave: 'wxch_draft_998' });
  const draft = {
    platform: 'wechat-channels',
    title: '视频号草稿重开核对',
    body: '保存草稿后必须重开同一条草稿并读回核对一致。',
    topics: ['效率工具', '视频号'],
    imageIds: []
  };

  const filled = await fillWechatChannelsDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath },
    FAST_OPTS
  );
  assert.equal(filled.ok, true);

  // 1. 点击「保存草稿」：绝不直接标记已核对，只返回 draft_save_requested 与回执
  const saved = await saveWechatChannelsDraft(page.wc, draft, { videoPath: media.videoPath });
  assert.equal(saved.ok, true, saved.message);
  assert.equal(saved.status, 'draft_save_requested');
  assert.equal(saved.details.draftId, 'wxch_draft_998');
  assert.equal(page.state.draftClickCount, 1);
  assert.equal(page.state.publishClickCount, 0);
  assert.equal(page.state.originalClickCount, 0);

  const receipt = {
    draftId: saved.details.draftId,
    draftSaveRequestedAt: '2026-12-07 11:30:00',
    savedContent: saved.details.savedContent
  };

  // 2. 仍在保存前原编辑页（未离开重开）直接核对 -> 必须拒绝 reopen_required
  const samePageVerify = await verifyWechatChannelsReopenedDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath },
    receipt
  );
  assert.equal(samePageVerify.ok, false);
  assert.equal(samePageVerify.status, 'reopen_required');

  // 3. 切到草稿列表页（未点进编辑页）-> 必须拒绝 not_in_editor
  await page.wc.loadURL(WECHAT_CHANNELS_DRAFTBOX_URL);
  const listVerify = await verifyWechatChannelsReopenedDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath },
    receipt
  );
  assert.equal(listVerify.ok, false);
  assert.equal(listVerify.status, 'not_in_editor');

  // 4. 重开另一条草稿（draftId 不一致）-> 必须拒绝 reopen_mismatch
  page.simulateReopenDraft({
    draftId: 'wxch_draft_OTHER',
    descriptionText: '视频号草稿重开核对\n保存草稿后必须重开同一条草稿并读回核对一致。\n#效率工具 #视频号',
    shortTitleValue: '视频号草稿重开核对'
  });
  const wrongIdVerify = await verifyWechatChannelsReopenedDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath },
    receipt
  );
  assert.equal(wrongIdVerify.ok, false);
  assert.equal(wrongIdVerify.status, 'reopen_mismatch');
  assert.match(wrongIdVerify.message, /不是同一条草稿/);

  // 5. 重开同一条草稿但内容被篡改/缺失话题 -> 必须拒绝 reopen_mismatch
  page.simulateReopenDraft({
    draftId: 'wxch_draft_998',
    descriptionText: '被改过的描述内容 #效率工具',
    shortTitleValue: '视频号草稿重开核对'
  });
  const mismatchVerify = await verifyWechatChannelsReopenedDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath },
    receipt
  );
  assert.equal(mismatchVerify.ok, false);
  assert.equal(mismatchVerify.status, 'reopen_mismatch');

  // 6. 重开同一条草稿且描述、话题、短标题匹配，但页面只有通用视频/封面卡片预览（无素材一致证据）
  //    -> 仅标记「文字已核对」（reopen_text_verified, mediaVerified: false），提示人工核对素材
  page.simulateReopenDraft({
    draftId: 'wxch_draft_998',
    descriptionText: '视频号草稿重开核对\n保存草稿后必须重开同一条草稿并读回核对一致。\n#效率工具 #视频号',
    shortTitleValue: '视频号草稿重开核对',
    uploadState: 'completed'
  });
  const textOnlyVerify = await verifyWechatChannelsReopenedDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath, videoName: 'demo.mp4', coverPath: media.coverPath, coverName: 'cover.png' },
    receipt
  );
  assert.equal(textOnlyVerify.ok, true, textOnlyVerify.message);
  assert.equal(textOnlyVerify.status, 'reopen_text_verified');
  assert.equal(textOnlyVerify.details.draftId, 'wxch_draft_998');
  assert.equal(textOnlyVerify.details.mediaVerified, false, '仅有封面卡片/视频预览绝不能标记素材已核对');
  assert.match(textOnlyVerify.message, /文字已核对/);
  assert.match(textOnlyVerify.message, /人工核对/);

  // 7. 当重开页能明确读回与本地视频和封面匹配的素材证据时，才允许 mediaVerified=true
  page.simulateReopenDraft({
    draftId: 'wxch_draft_998',
    descriptionText: '视频号草稿重开核对\n保存草稿后必须重开同一条草稿并读回核对一致。\n#效率工具 #视频号',
    shortTitleValue: '视频号草稿重开核对',
    uploadState: 'completed',
    videoEvidenceName: 'demo.mp4',
    coverEvidenceName: 'cover.png'
  });
  const fullEvidenceVerify = await verifyWechatChannelsReopenedDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath, videoName: 'demo.mp4', coverPath: media.coverPath, coverName: 'cover.png' },
    receipt
  );
  assert.equal(fullEvidenceVerify.ok, true, fullEvidenceVerify.message);
  assert.equal(fullEvidenceVerify.status, 'reopen_verified');
  assert.equal(fullEvidenceVerify.details.mediaVerified, true);
});

test('视频号无 ID 同文案 / 裸编辑页地址绝不误报已核对，且旧存档无凭据已核对会被降级', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  // 裸 create URL 与非官方域名都不构成唯一定位官方编辑地址
  assert.equal(extractUniqueOfficialEditUrl('https://channels.weixin.qq.com/platform/post/create'), null);
  assert.equal(extractUniqueOfficialEditUrl('https://channels.weixin.qq.com/platform/post/create?from=menu'), null);
  assert.equal(extractUniqueOfficialEditUrl('https://evil.example.com/platform/post/create?draftId=123'), null);
  assert.equal(
    extractUniqueOfficialEditUrl('https://channels.weixin.qq.com/platform/post/create?draftId=wx_77&from=menu'),
    'https://channels.weixin.qq.com/platform/post/create?draftId=wx_77'
  );
  assert.equal(
    extractDraftIdFromUrl('https://channels.weixin.qq.com/platform/post/edit/wx_path_88'),
    'wx_path_88'
  );
  assert.equal(
    extractUniqueOfficialEditUrl('https://channels.weixin.qq.com/platform/post/edit/wx_path_88'),
    'https://channels.weixin.qq.com/platform/post/edit/wx_path_88'
  );

  // 保存时拿不到草稿 ID 与唯一官方编辑地址
  const page = createWechatChannelsMockPage({ draftIdAssignedOnSave: null });
  const draft = {
    platform: 'wechat-channels',
    title: '同名草稿防误判测试',
    body: '保存时未拿到草稿 ID，即便重开页文案、封面卡片和视频预览一模一样，也不能标记已核对。',
    topics: ['视频号'],
    imageIds: []
  };

  const filled = await fillWechatChannelsDraft(page.wc, draft, { videoPath: media.videoPath }, FAST_OPTS);
  assert.equal(filled.ok, true);

  const saved = await saveWechatChannelsDraft(page.wc, draft, { videoPath: media.videoPath });
  assert.equal(saved.ok, true);
  assert.equal(saved.status, 'draft_save_requested');
  assert.equal(saved.details.draftId, null);
  assert.equal(saved.details.draftEditUrl, null);
  assert.equal(saved.details.hasIdentityCredential, false);
  assert.match(saved.message, /清空上一稿凭据/);

  // 重开一个同名同文案、带封面卡片和视频预览的无 ID 草稿页 -> 必须拒绝（identity_unverified）
  page.simulateReopenDraft({
    draftId: null,
    url: WECHAT_CHANNELS_UPLOAD_URL,
    descriptionText: '同名草稿防误判测试\n保存时未拿到草稿 ID，即便重开页文案、封面卡片和视频预览一模一样，也不能标记已核对。\n#视频号',
    shortTitleValue: '同名草稿防误判测试',
    uploadState: 'completed'
  });
  const noIdVerify = await verifyWechatChannelsReopenedDraft(
    page.wc,
    draft,
    { videoPath: media.videoPath },
    {
      draftId: saved.details.draftId,
      draftEditUrl: saved.details.draftEditUrl,
      draftSaveRequestedAt: '2026-12-07 19:45:00',
      savedContent: saved.details.savedContent
    }
  );
  assert.equal(noIdVerify.ok, false);
  assert.equal(noIdVerify.status, 'identity_unverified');
  assert.match(noIdVerify.message, /不足以确认草稿身份/);

  // 存档清洗回归：若旧存档记录了无凭据的 draft_text_verified，读入时必须降级为 draft_save_requested
  const mig = migrateProjectDocument(
    {
      version: 5,
      projectName: '无凭据降级测试',
      status: {
        'wechat-channels': {
          stage: 'draft_text_verified',
          draftSupported: true,
          draftSaveRequestedAt: '2026-12-07 10:00:00',
          draftTextVerifiedAt: '2026-12-07 10:01:00',
          draftId: null,
          draftEditUrl: null,
          mediaVerified: true
        }
      }
    },
    'D:\\tmp\\project-workspace.json'
  );
  assert.equal(mig.document.status['wechat-channels'].stage, 'draft_save_requested');
  assert.equal(mig.document.status['wechat-channels'].draftTextVerifiedAt, null);
  assert.equal(mig.document.status['wechat-channels'].mediaVerified, false);
});

test('视频号页面无保存草稿按钮时返回 draft_unsupported 且零误点', async (t) => {
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const page = createWechatChannelsMockPage({ hasDraftButton: false, initialUploadState: 'completed' });
  const res = await saveWechatChannelsDraft(
    page.wc,
    { platform: 'wechat-channels', title: '无草稿按钮测试', body: '正文', topics: [], imageIds: [] },
    { videoPath: media.videoPath }
  );
  assert.equal(res.ok, false);
  assert.equal(res.status, 'draft_unsupported');
  assert.equal(page.state.publishClickCount, 0);
  assert.equal(page.state.originalClickCount, 0);
});

test('视频号发布包导出与本地 AI 生成：包含视频、封面、UTF-8 描述/短标题候选与人工确认清单', async (t) => {
  const media = createTempVideoFixtures();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaochuang-wxch-export-'));
  t.after(() => {
    media.cleanup();
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  const generated = generateLocalDraftForPlatform(
    'wechat-channels',
    {
      title: '稿窗 v5.0 视频号接入说明',
      sourcePath: null,
      content: '# 稿窗 v5.0\n\n支持独立扫码登录与重开核对，运行 `npm test` 检验。限制：登录验证、原创声明与最终发表由作者本人操作。',
      importedAt: '2026-12-07 10:00:00',
      images: []
    },
    '强调本地视频与封面共用',
    {
      platform: 'wechat-channels',
      title: '',
      body: '',
      topics: [],
      imageIds: [],
      videoAssetId: 'vid_keep_1',
      coverAssetId: 'cov_keep_1',
      updatedAt: null,
      generatedBy: 'manual',
      modelLabel: ''
    }
  );
  assert.equal(generated.platform, 'wechat-channels');
  assert.ok(Array.from(generated.title).length >= 6 && Array.from(generated.title).length <= 16);
  assert.equal(generated.videoAssetId, 'vid_keep_1');
  assert.equal(generated.coverAssetId, 'cov_keep_1');
  assert.match(generated.body, /v5\.0/);
  assert.match(generated.body, /npm test/);

  const exp = await exportVideoPublishBundle(
    'wechat-channels',
    generated,
    {
      videoAssetId: 'vid_keep_1',
      videoPath: media.videoPath,
      videoName: 'wxch-demo.mp4',
      coverAssetId: 'cov_keep_1',
      coverPath: media.coverPath,
      coverName: 'wxch-cover.png'
    },
    outDir
  );
  assert.equal(exp.ok, true, exp.message);
  assert.ok(exp.videoFilePath && fs.existsSync(exp.videoFilePath));
  assert.ok(exp.coverFilePath && fs.existsSync(exp.coverFilePath));

  const captionText = fs.readFileSync(exp.captionFilePath, 'utf8');
  assert.match(captionText, /微信视频号描述文案/);
  assert.match(captionText, /短标题候选/);
  assert.match(captionText, /登录验证（扫码\/实名验证）、原创声明与最终发表需由作者本人/);

  const manifest = JSON.parse(fs.readFileSync(exp.manifestFilePath, 'utf8'));
  assert.equal(manifest.platform, 'wechat-channels');
  assert.equal(manifest.publishMode, 'manual_by_author');
  assert.equal(manifest.videoFile, 'wxch-demo.mp4');
  assert.equal(manifest.coverFile, 'wxch-cover.png');
  assert.equal(manifest.shortTitleCandidate, deriveWechatChannelsShortTitle(generated.title));
  assert.deepEqual(manifest.authorManualFields, ['登录验证', '原创声明', '最终发布']);
});
