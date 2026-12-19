import { preparePlainTextDraftForPlatform } from '../../shared/markdown-plain';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  composeWechatChannelsDescription,
  decideFillOnlyClick,
  deriveWechatChannelsShortTitle,
  validateWechatChannelsDraft,
  WECHAT_CHANNELS_DRAFTBOX_URL,
  WECHAT_CHANNELS_HOME_URL,
  WECHAT_CHANNELS_UPLOAD_URL,
  type AdapterResult,
  type PlatformDraft,
  type SafeFillClickIntent,
  type VideoDraftMedia
} from '../../shared/types';
import type {
  AdapterWebContentsLike,
  WebVideoAdapter,
  WebVideoDomSnapshot,
  WebVideoFillOptions
} from './video-adapter-contract';
import {
  attachFileToInput,
  fallbackManualSteps,
  normalizeInlineText,
  pause
} from './video-web-common';

export { WECHAT_CHANNELS_DRAFTBOX_URL, WECHAT_CHANNELS_HOME_URL, WECHAT_CHANNELS_UPLOAD_URL };

/** 登录验证、原创声明与最终发布必须由作者本人操作。 */
export const WECHAT_CHANNELS_MANUAL_FIELDS = ['登录验证', '原创声明', '最终发布'] as const;

/**
 * 选择器与流转参考 dreammis/social-auto-upload (MIT) 与 oil-oil/video-publisher-skill (MIT)，
 * 无真实视频号账号时，真实在线存稿仍标注为待实测。
 */
export const WECHAT_CHANNELS_SELECTOR_EVIDENCE = 'upstream_mit_reference_pending_live_test' as const;

export interface WechatChannelsDomSnapshot extends WebVideoDomSnapshot {
  qrVisible: boolean;
  qrScanned: boolean;
  qrExpired: boolean;
  initToast: boolean;
  hasShortTitleInput: boolean;
  shortTitleValue: string;
  hasCoverCards: boolean;
  unifiedCover: boolean;
  hasOriginalCheckbox: boolean;
  draftId: string | null;
  draftEditUrl: string | null;
  videoFileName: string | null;
  coverFileName: string | null;
  samePageSaveToken: string | null;
  videoSelectionAttempted: boolean;
  hasSelectedVideoFile: boolean;
  documentEpochMs?: number;
  mediaSourceIdentity?: string | null;
  previewUsesLocalUrl?: boolean;
  videoProcessingState?: 'unknown' | 'processing' | 'completed' | 'failed';
}

export interface WechatChannelsDraftReceipt {
  draftId?: string | null;
  draftEditUrl?: string | null;
  draftSaveRequestedAt?: string | null;
  savedContent?: {
    title: string;
    body: string;
    topics: string[];
    shortTitle?: string | null;
  } | null;
}

const WECHAT_CHANNELS_VIDEO_INPUT_SELECTORS = [
  'input[type="file"][accept*="video"]',
  'input[type="file"][accept*=".mp4"]'
] as const;

const WECHAT_CHANNELS_COVER_INPUT_SELECTORS = [
  '.weui-desktop-dialog__wrp .single-cover-uploader-wrap input[type="file"]',
  '.weui-desktop-dialog__wrp input[type="file"][accept*="image"]',
  '.single-cover-uploader-wrap input[type="file"]',
  'input[type="file"][accept*="image"]'
] as const;

/** 递归收集主文档、Wujie 开放 Shadow DOM 与同源 iframe 文档。 */
const COLLECT_ROOTS_HELPER = `
  const collectRoots = () => {
    const roots = [];
    const seen = new Set();
    const visit = (root) => {
      if (!root || seen.has(root)) return;
      seen.add(root);
      roots.push(root);
      let nodes = [];
      try {
        nodes = root.querySelectorAll ? [...root.querySelectorAll('*')] : [];
      } catch {}
      for (const node of nodes) {
        try {
          if (node && node.shadowRoot) visit(node.shadowRoot);
        } catch {}
        try {
          if (node && node.tagName === 'IFRAME' && node.contentDocument) {
            visit(node.contentDocument);
          }
        } catch {}
      }
    };
    visit(document);
    return roots;
  };
  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity ?? 1) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const compact = (v) => String(v || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
`;

// Shared picker for the readiness snapshot and native CDP operation. The real
// file input may be hidden, but a stale/dialog/secondary file input is not safe.
const VIDEO_INPUT_HELPER = `
  const resolveVideoInput = () => {
    // Wujie/document shims may answer a simple tag query while returning an
    // incomplete list for a compound selector. Keep DOM identity across roots.
    const found = new Set();
    for (const root of collectRoots()) {
      for (const selector of ['input[type="file"]', 'input', '.post-upload-wrap .ant-upload input']) {
        try {
          for (const el of root.querySelectorAll(selector)) found.add(el);
        } catch {}
      }
    }
    const candidates = [...found].filter(el => {
      try {
        if (el.tagName !== 'INPUT' || !el.isConnected || el.disabled || el.matches?.(':disabled') ||
            el.getAttribute('aria-disabled') === 'true') return false;
        const type = el.type || el.getAttribute('type');
        if (type && String(type).toLowerCase() !== 'file') return false;
        const accept = String(el.accept || el.getAttribute('accept') || '');
        if (!/video|\\.(?:mp4|mov|m4v|webm)(?:\\b|$)/i.test(accept)) return false;
        return !el.closest?.('[aria-hidden="true"], [inert], [role="dialog"], .weui-desktop-dialog__wrp');
      } catch {
        return false;
      }
    });
    const antVideoControl = el => {
      const container = el.closest?.('.ant-upload-drag, .ant-upload-btn');
      return Boolean(container && container.closest?.('.post-upload-wrap') && isVisible(container));
    };
    const primary = candidates.filter(antVideoControl);
    if (primary.length > 0) return primary.length === 1 ? primary[0] : null;
    if (candidates.length === 1) return candidates[0];
    const scoped = candidates.filter(el =>
      isVisible(el) ||
      (el.closest?.('[class*="video-upload"], [class*="upload-video"], [class*="video-uploader"]') &&
        isVisible(el.closest?.('[class*="video-upload"], [class*="upload-video"], [class*="video-uploader"]')))
    );
    return scoped.length === 1 ? scoped[0] : null;
  };
`;

async function rememberAttempt(wc: AdapterWebContentsLike): Promise<boolean> {
  return (await wc.executeJavaScript(
    'window.__gcWechatChannelsVideoSelectionAttempted = true; true', false
  ).catch(() => false)) === true;
}

type VideoFileHandoff = 'native_change_confirmed' | 'file_list_only' | 'no_file_evidence' | 'unobserved';
type VideoFileAttachment = { ok: boolean; matchedSelector?: string; error?: string; uncertain?: boolean; handoff?: VideoFileHandoff; transportToken?: string };

async function armChannelsTransport(wc: AdapterWebContentsLike, filePath: string, size: number): Promise<string | undefined> {
  if (!wc.channelsVideoTransport || size <= 0 || size > 64 * 1024 * 1024) return;
  try {
    const hash = createHash('md5');
    for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
    const token = randomUUID();
    if (await wc.channelsVideoTransport.arm(size, hash.digest('hex'), token)) return token;
  } catch { /* A transport receipt is an optional stricter verification. */ }
}

const ARM_FILE_HANDOFF = `
function (expectedName, expectedBytes) {
  // This is the same DOM object that the native file picker will receive.
  if (!this.isConnected || this.type !== 'file' || this.disabled || this.matches?.(':disabled') ||
      this.getAttribute('aria-disabled') === 'true' || this.files?.length) return { armed: false };
  const slot = Symbol.for('gaochuang.wechatChannels.fileHandoff');
  const input = this;
  const matching = () => {
    const files = input.files;
    return Boolean(files?.length === 1 && files[0].name === expectedName && files[0].size === expectedBytes);
  };
  const result = { trustedChange: false };
  const observe = event => {
    if (event.isTrusted && event.target === input && matching()) result.trustedChange = true;
  };
  input.addEventListener('change', observe, true);
  input[slot] = () => {
    input.removeEventListener('change', observe, true);
    delete input[slot];
    return { trustedChange: result.trustedChange, fileMatches: matching() };
  };
  return { armed: true };
}`;

const READ_FILE_HANDOFF = `
function () {
  return this[Symbol.for('gaochuang.wechatChannels.fileHandoff')]?.() ?? null;
}`;

function wechatChannelsManualSteps(reason?: string): string[] {
  return [
    `本地视频号稿件已完整保留，未触发原创声明或任何发布动作${reason ? `（${reason}）` : ''}`,
    `可点击「打开官方创作页」进入 ${WECHAT_CHANNELS_UPLOAD_URL}（登录验证、原创声明与最终发表由作者本人完成）`,
    ...fallbackManualSteps('wechat-channels').slice(1, 2)
  ];
}

function stripTag(raw: string): string {
  return raw.replace(/^#+/, '').trim();
}

const DRAFT_ID_PARAM_KEYS = ['draftId', 'draft_id', 'id', 'feedId', 'objectId', 'exportId', 'postId'] as const;

export function extractDraftIdFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    for (const key of DRAFT_ID_PARAM_KEYS) {
      const val = parsed.searchParams.get(key)?.trim();
      if (val) return val;
    }
    const hashQueryIdx = parsed.hash.indexOf('?');
    if (hashQueryIdx >= 0) {
      const hashParams = new URLSearchParams(parsed.hash.slice(hashQueryIdx + 1));
      for (const key of DRAFT_ID_PARAM_KEYS) {
        const val = hashParams.get(key)?.trim();
        if (val) return val;
      }
    }
    const pathMatch = parsed.pathname.match(/\/platform\/post\/(?:edit|draft)\/([^/?#]+)/i);
    if (pathMatch?.[1]?.trim()) {
      return decodeURIComponent(pathMatch[1].trim());
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

/**
 * 仅当地址属于官方视频号编辑页且能唯一定位单条草稿时才返回规范化地址；
 * 裸 `/platform/post/create` 或不含唯一定位标识的通用地址一律返回 null。
 */
export function extractUniqueOfficialEditUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'channels.weixin.qq.com') {
      return null;
    }
    const isEditorPath = /^\/platform\/post\/(?:create|edit(?:\/[^/?#]+)?|draft(?:\/[^/?#]+)?)\/?$/i.test(
      parsed.pathname
    );
    if (!isEditorPath) return null;

    const idEntries: Array<[string, string]> = [];
    for (const key of DRAFT_ID_PARAM_KEYS) {
      const val = parsed.searchParams.get(key)?.trim();
      if (val) idEntries.push([key, val]);
    }
    const hashQueryIdx = parsed.hash.indexOf('?');
    let hashIdEntries: Array<[string, string]> = [];
    if (hashQueryIdx >= 0) {
      const hashParams = new URLSearchParams(parsed.hash.slice(hashQueryIdx + 1));
      for (const key of DRAFT_ID_PARAM_KEYS) {
        const val = hashParams.get(key)?.trim();
        if (val) hashIdEntries.push([key, val]);
      }
    }
    const hasPathId = /^\/platform\/post\/(?:edit|draft)\/([^/?#]+)\/?$/i.test(parsed.pathname);
    if (!hasPathId && idEntries.length === 0 && hashIdEntries.length === 0) {
      return null;
    }

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const query = idEntries.length > 0
      ? `?${idEntries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`
      : '';
    const hashPart = hashIdEntries.length > 0
      ? `#?${hashIdEntries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`
      : '';
    return `${parsed.origin}${cleanPath}${query}${hashPart}`;
  } catch {
    return null;
  }
}

/**
 * 激活 Wujie 生命周期（参考 oil-oil/video-publisher-skill MIT），避免页面停留在 hidden /「页面初始化中」。
 */
async function activateWechatChannelsLifecycle(wc: AdapterWebContentsLike): Promise<void> {
  const dbg = wc.debugger;
  if (!dbg || wc.isDestroyed()) return;
  const attachedByUs = !dbg.isAttached();
  try {
    if (attachedByUs) {
      dbg.attach('1.3');
    }
    await dbg.sendCommand('Page.bringToFront', {}).catch(() => null);
    await dbg.sendCommand('Page.setWebLifecycleState', { state: 'active' }).catch(() => null);
    await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => null);
  } catch {
    // Best-effort activation only
  } finally {
    if (attachedByUs) {
      try {
        if (!wc.isDestroyed() && dbg.isAttached()) dbg.detach();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Shadow-DOM 友好的文件注入：优先通过 CDP Runtime.evaluate 取 objectId 再调用 DOM.setFileInputFiles
 * （参考 oil-oil/video-publisher-skill MIT），在离线测试或无 objectId 时回退到通用 attachFileToInput。
 */
async function attachWechatChannelsFile(
  wc: AdapterWebContentsLike,
  kind: 'video' | 'cover',
  filePath: string,
  options?: WebVideoFillOptions
): Promise<VideoFileAttachment> {
  const fallbackSelectors =
    kind === 'video' ? WECHAT_CHANNELS_VIDEO_INPUT_SELECTORS : WECHAT_CHANNELS_COVER_INPUT_SELECTORS;

  if (options?.attachFiles) {
    if (kind === 'video' && !await rememberAttempt(wc)) return { ok: false, error: '视频号页面已变化。' };
    return attachFileToInput(wc, kind === 'video' ? fallbackSelectors.slice(0, 1) : fallbackSelectors, [filePath], options, kind === 'cover');
  }

  const dbg = wc.debugger;
  if (dbg && !wc.isDestroyed()) {
    const attachedByUs = !dbg.isAttached();
    let injectionRequested = false;
    let armedVideoObject: string | undefined;
    let transportToken: string | undefined;
    const url = wc.getURL();
    try {
      if (attachedByUs) {
        dbg.attach('1.3');
      }
      const finderExpression =
        kind === 'video'
          ? `(() => {
              ${COLLECT_ROOTS_HELPER}
              ${VIDEO_INPUT_HELPER}
              return resolveVideoInput();
            })()`
          : `(() => {
              ${COLLECT_ROOTS_HELPER}
              const roots = collectRoots();
              const dialogs = roots
                .flatMap((r) => [...r.querySelectorAll('.weui-desktop-dialog__wrp, .weui-desktop-dialog')])
                .filter(isVisible);
              for (const dlg of dialogs) {
                const imgs = [...dlg.querySelectorAll('input[type="file"]')].filter((el) =>
                  /image|png|jpe?g|webp/i.test(el.accept || '') || Boolean(el.closest('.single-cover-uploader-wrap'))
                );
                if (imgs.length > 0) return imgs[imgs.length - 1];
              }
              const all = roots
                .flatMap((r) => [...r.querySelectorAll('input[type="file"]')])
                .filter((el) => /image|png|jpe?g|webp/i.test(el.accept || ''));
              return all.length > 0 ? all[all.length - 1] : null;
            })()`;

      const evaluated = (await dbg
        .sendCommand('Runtime.evaluate', {
          expression: finderExpression,
          objectGroup: `gaochuang-wechat-channels-${kind}`,
          includeCommandLineAPI: false
        })
        .catch(() => null)) as { result?: { objectId?: string } } | null;

      const objectId = evaluated?.result?.objectId;
      if (objectId) {
        await dbg.sendCommand('DOM.enable').catch(() => null);
        if (wc.getURL() !== url) return { ok: false, error: '选择文件前视频号页面已变化。' };
        if (kind === 'video') {
          const fileInfo = fs.statSync(filePath);
          transportToken = await armChannelsTransport(wc, filePath, fileInfo.size);
          const armed = await dbg.sendCommand('Runtime.callFunctionOn', {
            objectId, functionDeclaration: ARM_FILE_HANDOFF, returnByValue: true,
            arguments: [{ value: path.basename(filePath) }, { value: fileInfo.size }]
          }) as { result?: { value?: { armed?: boolean } } };
          if (armed?.result?.value?.armed !== true) {
            return { ok: false, error: '无法确认上传控件仍可用，或网页已有选中的文件。' };
          }
          armedVideoObject = objectId;
          if (wc.getURL() !== url || !await rememberAttempt(wc)) {
            return { ok: false, error: '选择文件前视频号页面已变化。' };
          }
        }
        injectionRequested = true;
        await dbg.sendCommand('DOM.setFileInputFiles', { objectId, files: [filePath] });
        if (!armedVideoObject) return { ok: true, matchedSelector: `shadow-cdp:${kind}` };
        const observation = await dbg.sendCommand('Runtime.callFunctionOn', {
          objectId: armedVideoObject, functionDeclaration: READ_FILE_HANDOFF, returnByValue: true
        }) as { result?: { value?: { trustedChange?: boolean; fileMatches?: boolean } } };
        armedVideoObject = undefined;
        const evidence = observation?.result?.value;
        const handoff = evidence?.trustedChange ? 'native_change_confirmed'
          : evidence?.fileMatches ? 'file_list_only' : 'no_file_evidence';
        return { ok: true, matchedSelector: `shadow-cdp:${kind}`, handoff,
          transportToken: handoff === 'native_change_confirmed' ? transportToken : undefined };
      }
    } catch {
      if (injectionRequested) return {
        ok: false, uncertain: true, handoff: kind === 'video' ? 'unobserved' : undefined,
        error: '已请求选择文件但页面未确认。为避免重复选择，未尝试第二个控件。'
      };
    } finally {
      if (armedVideoObject) await dbg.sendCommand('Runtime.callFunctionOn', {
        objectId: armedVideoObject, functionDeclaration: READ_FILE_HANDOFF, returnByValue: true
      }).catch(() => null);
      await dbg.sendCommand('Runtime.releaseObjectGroup', { objectGroup: `gaochuang-wechat-channels-${kind}` }).catch(() => null);
      if (attachedByUs) {
        try {
          if (!wc.isDestroyed() && dbg.isAttached()) dbg.detach();
        } catch {
          // ignore
        }
      }
    }
  }

  return kind === 'video'
    ? { ok: false, error: '未找到唯一可确认的视频上传控件。' }
    : attachFileToInput(wc, fallbackSelectors, [filePath], options, true);
}

/**
 * Shadow-DOM 友好的受控点击：所有点击都必须经过 decideFillOnlyClick 守卫，
 * 绝不点击「发表 / 发布 / 声明原创 / 原创声明 / 定时发表」。
 */
async function guardedClickWechatChannelsControl(
  wc: AdapterWebContentsLike,
  intent: SafeFillClickIntent,
  target: {
    selectors?: readonly string[];
    exactLabels?: readonly string[];
    dialogTitleFilter?: readonly string[];
  }
): Promise<{ ok: boolean; label?: string; blockedByGuard?: boolean; error?: string }> {
  const probe = (await wc.executeJavaScript(
    `(() => {
      ${COLLECT_ROOTS_HELPER}
      const selectors = ${JSON.stringify(target.selectors || [])};
      const exactLabels = ${JSON.stringify(target.exactLabels || [])};
      const dialogTitles = ${JSON.stringify(target.dialogTitleFilter || [])};
      const roots = collectRoots();

      let searchContainers = roots;
      if (dialogTitles.length > 0) {
        const dialogs = roots
          .flatMap((r) => [...r.querySelectorAll('.weui-desktop-dialog__wrp, .weui-desktop-dialog')])
          .filter(isVisible)
          .filter((dlg) => {
            const titleEl = dlg.querySelector('.weui-desktop-dialog__title');
            const heading = compact(titleEl ? titleEl.textContent : dlg.innerText || dlg.textContent || '');
            return dialogTitles.some((t) => heading === t || heading.includes(t));
          });
        if (dialogs.length === 0) return { found: false, label: '' };
        searchContainers = dialogs;
      }

      const isEnabled = (el) => {
        if (!isVisible(el)) return false;
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
        if (/weui-desktop-btn_disabled|disabled/i.test(String(el.className || ''))) return false;
        return true;
      };

      let found = null;
      for (const container of searchContainers) {
        for (const sel of selectors) {
          const list = [...container.querySelectorAll(sel)];
          found = list.find(isEnabled) || null;
          if (found) break;
        }
        if (found) break;
      }

      if (!found && exactLabels.length > 0) {
        for (const container of searchContainers) {
          const candidates = [...container.querySelectorAll('button, [role="button"], a, span, div')];
          for (const label of exactLabels) {
            found = candidates.find((el) => {
              if (!isEnabled(el)) return false;
              return compact(el.innerText || el.textContent || '') === label;
            }) || null;
            if (found) break;
          }
          if (found) break;
        }
      }

      if (!found) return { found: false, label: '' };
      const label = compact(found.innerText || found.textContent || found.getAttribute('aria-label') || '');
      window.__gcLastGuardedEl = found;
      return { found: true, label };
    })()`,
    true
  )) as { found?: boolean; label?: string };

  if (!probe?.found) {
    return { ok: false, error: `未找到可执行 ${intent} 的视频号可见控件` };
  }

  const decision = decideFillOnlyClick(intent, probe.label || '');
  if (!decision.allowed) {
    return {
      ok: false,
      label: probe.label,
      blockedByGuard: true,
      error: decision.reason || '被只填不发安全守卫拦截'
    };
  }

  const clicked = (await wc.executeJavaScript(
    `(() => {
      const el = window.__gcLastGuardedEl;
      window.__gcLastGuardedEl = null;
      if (!el || !el.isConnected) return false;
      el.click();
      return true;
    })()`,
    true
  )) as boolean;

  return clicked
    ? { ok: true, label: probe.label }
    : { ok: false, label: probe.label, error: `控件「${probe.label || intent}」点击失败` };
}

export async function snapshotWechatChannelsDom(
  wc: AdapterWebContentsLike
): Promise<WechatChannelsDomSnapshot> {
  const url = wc.getURL() || '';
  const empty: WechatChannelsDomSnapshot = {
    url,
    state: 'unknown',
    hasVideoInput: false,
    hasUploadButton: false,
    hasTitleInput: false,
    hasDescriptionEditor: false,
    hasCoverControl: false,
    hasDraftButton: false,
    draftButtonLabel: '',
    uploadState: 'idle',
    hasMediaPreview: false,
    publishButtonEnabled: false,
    manualVerificationRequired: false,
    titleValue: '',
    descriptionText: '',
    tags: [],
    warnings: [],
    qrVisible: false,
    qrScanned: false,
    qrExpired: false,
    initToast: false,
    hasShortTitleInput: false,
    shortTitleValue: '',
    hasCoverCards: false,
    unifiedCover: false,
    hasOriginalCheckbox: false,
    draftId: extractDraftIdFromUrl(url),
    draftEditUrl: extractUniqueOfficialEditUrl(url),
    videoFileName: null,
    coverFileName: null,
    samePageSaveToken: null,
    videoSelectionAttempted: false,
    hasSelectedVideoFile: false
  };
  if (wc.isDestroyed()) return empty;

  try {
    const snap = (await wc.executeJavaScript(
      `(() => {
        ${COLLECT_ROOTS_HELPER}
        const href = location.href || '';
        const roots = collectRoots();
        const rawText = roots
          .map((root) => (root.body ? root.body.innerText : root.host ? root.host.innerText : root.textContent) || '')
          .join('\\n');
        const text = compact(rawText);

        const qrSelectors = [
          'div.login-qrcode-wrap',
          'div.qrcode-wrap',
          'img.qrcode',
          'iframe[src*="login-for-iframe"]',
          'iframe[src*="open.weixin.qq.com/connect/qrconnect"]'
        ];
        const qrVisible = roots.some((r) =>
          qrSelectors.some((sel) => [...r.querySelectorAll(sel)].some(isVisible))
        );
        const scanConfirmation = /已扫码|已扫描|(?:请|需)(?:在|于)?(?:手机|微信)[^。！？]{0,16}确认(?:登录)?/.test(text);
        const qrExpired = /二维码(?:已)?(?:过期|失效)|网络不可用，点击刷新/.test(text);

        const hasAuthenticatedMarker = /视频管理|发表动态|保存草稿|视频描述|短标题/.test(text);
        const loginUrlHit = /\\/login\\.html|\\/login(?:[/?#]|$)|open\\.weixin\\.qq\\.com\\/connect\\/qrconnect/i.test(href);
        const loginTextHit =
          /登录视频号助手|微信扫码登录|扫码登录|请登录|使用微信扫一扫|登录后/.test(text) && !hasAuthenticatedMarker;
        const authFrameVisible = roots.some(r => [...r.querySelectorAll(
          'iframe[src*="login-for-iframe"], iframe[src*="open.weixin.qq.com/connect/qrconnect"]'
        )].some(isVisible));
        // An authenticated editor can also show a QR preview; only an auth iframe is conclusive there.
        const loginHit = loginUrlHit || loginTextHit || authFrameVisible || (qrVisible && !hasAuthenticatedMarker);
        const qrScanned = loginHit && !qrExpired && scanConfirmation;

        const manualVerificationRequired =
          /实名验证|管理员微信扫码|安全验证|身份验证|拖动滑块/.test(text) ||
          (!loginHit && /输入验证码|验证码/.test(text));

        const initToast = /页面初始化中/.test(text);

        const usable = el => !el.disabled && !el.readOnly && el.getAttribute('aria-disabled') !== 'true';
        ${VIDEO_INPUT_HELPER}
        const videoInput = resolveVideoInput();

        const descEditors = roots
          .flatMap((r) => [...r.querySelectorAll('div.input-editor, [contenteditable="true"], [contenteditable=""], textarea')])
          .filter(isVisible)
          .filter((el) => {
            const cls = String(el.className || '');
            const placeholder = String(el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || '');
            if (/chatInput/i.test(cls)) return false;
            return /input-editor|视频描述|editor/i.test(cls) || /描述|添加描述|视频描述/.test(placeholder) || el.classList?.contains?.('input-editor');
          });
        const descEl = descEditors.find(el => usable(el) && (el.tagName === 'TEXTAREA' || el.isContentEditable || el.getAttribute('contenteditable') === 'true')) || null;

        const shortInput = roots
          .flatMap((r) => [...r.querySelectorAll('input')])
          .find((el) => isVisible(el) && (el.getAttribute('placeholder') || '').includes('短标题')) || null;

        const coverCtrl = roots
          .flatMap((r) => [...r.querySelectorAll('.vertical-cover-wrap .edit-btn, .horizon-cover-wrap .edit-btn, .vertical-cover-wrap, .horizon-cover-wrap, button, [role="button"]')])
          .find((el) => {
            if (!isVisible(el)) return false;
            const cls = String(el.className || '');
            const lbl = compact(el.innerText || el.textContent || '');
            return /edit-btn|cover-wrap/.test(cls) || lbl === '编辑封面' || lbl === '更换封面' || lbl === '上传封面';
          }) || null;

        const hasCoverCards =
          (/封面预览/.test(text) && /个人主页卡片|分享卡片/.test(text)) ||
          roots.some((r) => [...r.querySelectorAll('.vertical-cover-wrap img.vertical-img-size, .horizon-cover-wrap img.horizon-img-size')].some(isVisible));

        const unifiedCover =
          roots.some((r) =>
            [...r.querySelectorAll('.vertical-cover-wrap .cover-tips')].some((el) =>
              /个人主页和分享卡片\\s*\\(3:4\\)/.test(compact(el.innerText || el.textContent || ''))
            )
          ) && !roots.some((r) => Boolean(r.querySelector('.horizon-cover-wrap')));

        const originalInput = roots
          .flatMap((r) => [...r.querySelectorAll('.declare-original-checkbox input[type="checkbox"], .form-item.post-with-link input.ant-checkbox-input')])
          .find(isVisible) || null;

        const draftBtn = roots
          .flatMap((r) => [...r.querySelectorAll('button, [role="button"]')])
          .find((b) => {
            if (!isVisible(b)) return false;
            if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
            const lbl = compact(b.innerText || b.textContent || '').replace(/\\s+/g, '');
            return (lbl === '保存草稿' || lbl === '存草稿' || lbl === '存为草稿' || lbl === '暂存草稿') && !/发表|发布/.test(lbl);
          }) || null;

        const publishBtn = roots
          .flatMap((r) => [...r.querySelectorAll('button, [role="button"]')])
          .reverse()
          .find((b) => {
            if (!isVisible(b)) return false;
            const lbl = compact(b.innerText || b.textContent || '').replace(/\\s+/g, '');
            return lbl === '发表' || lbl === '发表视频';
          }) || null;
        const publishButtonEnabled = Boolean(
          publishBtn &&
          !publishBtn.disabled &&
          publishBtn.getAttribute('aria-disabled') !== 'true' &&
          !/weui-desktop-btn_disabled|disabled/i.test(String(publishBtn.className || ''))
        );

        const mediaPreview = roots
          .flatMap((r) => [...r.querySelectorAll('video')])
          .find(el => isVisible(el) && Boolean(el.currentSrc || el.src || el.getAttribute('src') ||
            el.querySelector?.('source[src]'))) || null;
        // An opaque identity of this actual video element AND its source; never export its URL.
        const src = mediaPreview && String(mediaPreview.currentSrc || mediaPreview.getAttribute('src') ||
          mediaPreview.querySelector?.('source[src]')?.getAttribute('src') || mediaPreview.src || '');
        let mediaSourceIdentity = null;
        if (mediaPreview && src) {
          const slot = Symbol.for('gaochuang.wechatChannels.observedVideoSource');
          if (mediaPreview[slot]?.source !== src) {
            mediaPreview[slot] = { source: src, identity: Math.random().toString(36).slice(2) };
          }
          mediaSourceIdentity = mediaPreview[slot].identity;
        }
        const editorText = compact(descEl && (descEl.value || descEl.innerText || descEl.textContent));
        const uploadSurfaceText = editorText ? text.split(editorText).join(' ') : text;
        // A replace/retry control or a local preview does not acknowledge a server upload.
        const completionSelectors = [
          '.ant-message-notice-content', '.ant-notification-notice', '.weui-desktop-toast',
          '[role="status"]', '[role="alert"]', '.post-upload-wrap .status-msg'
        ];
        const completedSignal = roots.some(root => completionSelectors.some(selector =>
          [...root.querySelectorAll(selector)].some(node => {
            if (!isVisible(node) || node === descEl || descEl?.contains?.(node) ||
                node.closest?.('[contenteditable], textarea, [role="textbox"], [hidden], [aria-hidden="true"], [inert], .cover-wrap, .vertical-cover-wrap, .horizon-cover-wrap')) return false;
            const label = compact(node.innerText || node.textContent || '').replace(/\\s+/g, '');
            return /^(?:视频)?上传(?:完成|成功)[。！!]?$/.test(label);
          })
        ));

        // A shadow host's innerText does not include its open shadow tree.
        // Read only the actual uploader's visible status nodes in those roots,
        // never the entire shadow tree or text typed into the composer.
        const shadowUploadLabels = roots.filter(root => root.host).flatMap(root =>
          [...root.querySelectorAll('.post-upload-wrap .status-msg, .post-upload-wrap [role="status"], .post-upload-wrap [role="alert"], .post-upload-wrap [role="progressbar"]')]
            .filter(node => isVisible(node) && !node.closest?.('[hidden], [inert], [aria-hidden="true"], .cover-wrap, .vertical-cover-wrap, .horizon-cover-wrap, [contenteditable], textarea, [role="textbox"]'))
            .map(node => compact(node.innerText || '').slice(0, 120))
        );
        const shadowUploading = shadowUploadLabels.some(label =>
          /^(?:(?:视频)?(?:正在上传|上传中|正在处理文件|处理中)|上传进度|剩余时间|取消上传)(?:[\\s：:…]|\\d|$)|^\\d{1,3}%$/.test(label));
        const shadowFailed = shadowUploadLabels.some(label =>
          /^(?:视频)?(?:上传失败|网络错误|文件格式不支持)(?:[\\s：:。！!]|$)/.test(label));
        // Processing is separate from transport and upload. Only an explicit
        // status on the visible video uploader can qualify; never use a caption,
        // a cover, an enabled publish button, or an idle local preview.
        const processingLabels = roots.flatMap(root =>
          [...root.querySelectorAll('.post-upload-wrap .status-msg, .post-upload-wrap [role="status"], .post-upload-wrap [role="alert"]')]
            .filter(node => isVisible(node) && node !== descEl && !descEl?.contains?.(node) &&
              !node.closest?.('[contenteditable], textarea, [role="textbox"], [hidden], [aria-hidden="true"], [inert], .cover-wrap, .vertical-cover-wrap, .horizon-cover-wrap'))
            .map(node => compact(node.innerText || '').replace(/\\s+/g, ''))
        );
        const processingFailure = processingLabels.some(label => /^视频(?:转码|处理)失败[。！!]?$/.test(label));
        const processingPending = processingLabels.some(label => /^视频(?:正在(?:转码|处理)|(?:转码|处理)中)[。…！!]?$/.test(label));
        const processingComplete = processingLabels.some(label => /^视频(?:转码|处理)(?:完成|成功)[。！!]?$/.test(label));
        const videoProcessingState = processingFailure ? 'failed' : processingPending ? 'processing'
          : processingComplete ? 'completed' : 'unknown';
        const errorBanner = roots.some((r) => [...r.querySelectorAll('div.status-msg.error')].some(isVisible));
        const uploadingSignal = /上传中|正在上传|正在处理文件|处理中|生成中|剩余时间|上传进度|取消上传|(?:^|\\s)\\d{1,3}%(?:\\s|$)/.test(uploadSurfaceText);
        const failedSignal = errorBanner || /上传失败|网络错误|文件格式不支持/.test(uploadSurfaceText);

        let uploadState = 'idle';
        if (failedSignal || shadowFailed) {
          uploadState = 'failed';
        } else if (uploadingSignal || shadowUploading) {
          uploadState = 'uploading';
        } else if (completedSignal && mediaPreview && !initToast) {
          uploadState = 'completed';
        }

        const descText = descEl
          ? String(descEl.tagName === 'TEXTAREA' ? descEl.value || '' : descEl.innerText || descEl.textContent || '')
          : '';
        const tags = [...descText.matchAll(/#([^#\\s]+)/g)].map((m) => m[1]).filter(Boolean);
        const shortTitleValue = shortInput ? String(shortInput.value || '') : '';

        const draftAttrNode = roots.flatMap((r) => [...r.querySelectorAll('[data-draft-id]')])[0] || null;
        const attrDraftId = draftAttrNode ? String(draftAttrNode.getAttribute('data-draft-id') || '').trim() : '';

        // 仅当页面明确暴露素材文件名/素材证据属性时才读取；绝不把通用 <video> 或封面卡片当作素材一致证据
        const videoEvidenceNode =
          roots.flatMap((r) => [...r.querySelectorAll('[data-video-name], [data-media-filename]')])[0] || null;
        const videoFileName = videoEvidenceNode
          ? String(
              videoEvidenceNode.getAttribute('data-video-name') ||
                videoEvidenceNode.getAttribute('data-media-filename') ||
                ''
            ).trim() || null
          : null;
        const coverEvidenceNode =
          roots.flatMap((r) => [...r.querySelectorAll('[data-cover-name], [data-cover-filename]')])[0] || null;
        const coverFileName = coverEvidenceNode
          ? String(
              coverEvidenceNode.getAttribute('data-cover-name') ||
                coverEvidenceNode.getAttribute('data-cover-filename') ||
                ''
            ).trim() || null
          : null;

        let state = 'unknown';
        if (manualVerificationRequired) state = 'unknown';
        else if (loginHit) state = 'login_required';
        else if (/\\/platform\\/post\\/list/i.test(href) && !descEl) state = 'draftbox';
        else if (!initToast && (videoInput || descEl)) state = 'editor_ready';

        return {
          url: href,
          state,
          documentEpochMs: typeof performance === 'object' ? performance.timeOrigin : undefined,
          hasVideoInput: Boolean(videoInput),
          hasUploadButton: Boolean(videoInput),
          hasTitleInput: Boolean(shortInput),
          hasDescriptionEditor: Boolean(descEl),
          hasCoverControl: Boolean(coverCtrl),
          hasDraftButton: Boolean(draftBtn),
          draftButtonLabel: draftBtn ? compact(draftBtn.innerText || draftBtn.textContent || '') : '',
          uploadState,
          hasMediaPreview: Boolean(mediaPreview),
          mediaSourceIdentity,
          videoProcessingState,
          previewUsesLocalUrl: Boolean(src && /^(?:blob|file|data):/i.test(src)),
          videoSelectionAttempted: window.__gcWechatChannelsVideoSelectionAttempted === true,
          hasSelectedVideoFile: Boolean(videoInput?.files?.length),
          publishButtonEnabled,
          manualVerificationRequired,
          titleValue: shortTitleValue,
          descriptionText: descText,
          tags,
          warnings: [],
          qrVisible,
          qrScanned,
          qrExpired,
          initToast,
          hasShortTitleInput: Boolean(shortInput),
          shortTitleValue,
          hasCoverCards,
          unifiedCover,
          hasOriginalCheckbox: Boolean(originalInput),
          draftId: attrDraftId || null,
          draftEditUrl: null,
          videoFileName,
          coverFileName,
          samePageSaveToken:
            (descEl && descEl.dataset && descEl.dataset.gcWechatSaveToken) ||
            (typeof window.__gcWechatChannelsSaveToken === 'string' ? window.__gcWechatChannelsSaveToken : null)
        };
      })()`,
      true
    )) as WechatChannelsDomSnapshot;

    const finalUrl = snap.url || url;
    const page = new URL(finalUrl);
    if (page.origin !== 'https://channels.weixin.qq.com' ||
        !/^\/platform\/post\/(?:create|edit|draft)(?:\/|$)/.test(page.pathname)) {
      if (snap.state === 'editor_ready' || (snap.state === 'draftbox' &&
          (page.origin !== 'https://channels.weixin.qq.com' || page.pathname !== '/platform/post/list'))) snap.state = 'unknown';
      snap.hasVideoInput = snap.hasDescriptionEditor = snap.hasCoverCards = snap.hasDraftButton = false;
    }
    return {
      ...snap,
      draftId: snap.draftId || extractDraftIdFromUrl(finalUrl),
      draftEditUrl: extractUniqueOfficialEditUrl(finalUrl)
    };
  } catch {
    return { ...empty, state: 'loading' };
  }
}

function wechatPreviewUnverifiedMessage(localUrl?: boolean): string {
  return localUrl
    ? '当前页能播放本地预览，但尚未确认视频号收到完整视频。请留在本页核对，不必重新选文件。'
    : '当前页已有视频预览，但尚无明确的上传完成提示。请留在本页，不必重新选文件。';
}

type ChannelsTransferReceipt = { page: WechatChannelsUploadEvidence; expiresAt: number };
const channelsTransferReceipts = new WeakMap<object, ChannelsTransferReceipt>();

function rememberChannelsTransfer(wc: AdapterWebContentsLike, snap: WechatChannelsDomSnapshot): void {
  const card = wc.channelsVideoTransport;
  if (!card || snap.state !== 'editor_ready' || snap.manualVerificationRequired || snap.initToast ||
      !snap.hasMediaPreview || !snap.mediaSourceIdentity || snap.documentEpochMs === undefined ||
      snap.uploadState === 'failed' || snap.uploadState === 'uploading') return;
  channelsTransferReceipts.set(card, {
    page: { url: snap.url.split('#')[0], documentEpochMs: snap.documentEpochMs, draftId: snap.draftId,
      mediaSourceIdentity: snap.mediaSourceIdentity },
    expiresAt: Date.now() + 10 * 60_000
  });
}

function knownChannelsTransfer(wc: AdapterWebContentsLike, snap: WechatChannelsDomSnapshot): boolean {
  const card = wc.channelsVideoTransport;
  const receipt = card && channelsTransferReceipts.get(card);
  if (!card || !receipt) return false;
  const baseline = receipt.page;
  if (Date.now() > receipt.expiresAt || snap.manualVerificationRequired || snap.initToast ||
      snap.state !== 'editor_ready' || !snap.hasMediaPreview || snap.uploadState === 'failed' ||
      snap.url.split('#')[0] !== baseline.url || snap.draftId !== baseline.draftId ||
      snap.documentEpochMs !== baseline.documentEpochMs || snap.mediaSourceIdentity !== baseline.mediaSourceIdentity) {
    channelsTransferReceipts.delete(card);
    return false;
  }
  return true;
}

const CHANNELS_TRANSFER_PENDING = '完整视频已传到上传服务器，文件校验值一致。平台最终处理尚未确认，不必重新选文件。';

/** Read the current composer only. Never activate, navigate, select a file, or change a draft. */
export async function checkWechatChannelsUpload(wc: AdapterWebContentsLike): Promise<AdapterResult> {
  const snap = await snapshotWechatChannelsDom(wc);
  const videoTransferVerified = knownChannelsTransfer(wc, snap);
  const processing = snap.videoProcessingState ?? 'unknown';
  const officialUpload = snap.state === 'editor_ready' && !snap.initToast && !snap.manualVerificationRequired &&
    snap.uploadState === 'completed' && snap.hasMediaPreview;
  const videoProcessingVerified = processing === 'completed' && (videoTransferVerified || officialUpload) &&
    snap.uploadState !== 'uploading' && snap.uploadState !== 'failed';
  const result = (status: string, message: string, ok = false): AdapterResult => ({
    ok, platform: 'wechat-channels', status, message,
    details: { uploadState: snap.uploadState, hasMediaPreview: snap.hasMediaPreview,
      previewUsesLocalUrl: snap.previewUsesLocalUrl === true, videoTransferVerified,
      videoProcessingState: processing, videoProcessingVerified }
  });
  if (snap.manualVerificationRequired) return result('manual_verification_required', '页面要求本人完成安全验证。没有执行网页操作。');
  if (snap.state === 'login_required') return result('login_required', '请先在右侧视频号卡片登录，再核对。');
  if (snap.state !== 'editor_ready' || snap.initToast) return result('editor_not_ready', '请停留在视频号投稿页，等页面就绪后再核对。');
  if (snap.uploadState === 'failed') return result('upload_failed', '页面提示视频上传失败。稿窗没有再次选文件。');
  if (processing === 'failed') return result('video_processing_failed',
    videoTransferVerified ? '完整视频已上传，但视频号提示处理失败。没有重新选文件。' : '视频号提示处理失败。稿窗没有重新选文件。');
  if (processing === 'processing') return result('video_processing_in_progress',
    videoTransferVerified ? '完整视频已上传，视频号还在处理。不必重新选文件。' : '视频号仍在处理视频。请留在本页核对，不必重新选文件。');
  if (snap.uploadState === 'uploading') return result('upload_in_progress', '当前视频仍在上传或处理中。可稍后再次核对，不用重新选文件。');
  if (videoProcessingVerified) return result('video_processing_complete',
    '完整视频已上传，当前投稿页明确提示处理完成。没有保存或发布。', true);
  if (officialUpload) {
    return result('upload_complete', '当前页有视频预览和明确的上传完成提示。只读取了页面，没有保存或发布。', true);
  }
  if (videoTransferVerified) return result('upload_transfer_verified', CHANNELS_TRANSFER_PENDING);
  return snap.hasMediaPreview
    ? result('upload_preview_only', wechatPreviewUnverifiedMessage(snap.previewUsesLocalUrl))
    : result('upload_unverified', '当前页未看到可核对的视频预览或上传完成提示。没有重新选文件。');
}

export async function inspectWechatChannelsPage(
  wc: AdapterWebContentsLike
): Promise<AdapterResult> {
  await activateWechatChannelsLifecycle(wc);
  const snap = await snapshotWechatChannelsDom(wc);
  const qrNote = snap.qrExpired
    ? '二维码已过期，请在视频号卡片内点击刷新后由作者本人微信扫码。'
    : snap.qrScanned
      ? '已检测到微信扫码，请在手机微信端点击确认登录。'
      : '微信视频号助手当前需要登录，请在独立会话的视频号卡片中由作者本人微信扫码登录（稿窗不代登录）。';
  return {
    ok: snap.state === 'editor_ready' || snap.state === 'draftbox',
    platform: 'wechat-channels',
    status: snap.manualVerificationRequired ? 'manual_verification_required' : snap.state,
    message:
      snap.state === 'login_required'
        ? qrNote
        : snap.manualVerificationRequired
          ? '微信视频号触发实名/安全验证，请由作者本人在页面完成验证；本地稿件已保留。'
          : snap.state === 'editor_ready'
            ? `微信视频号发表页就绪（视频控件:${snap.hasVideoInput ? '可用' : '未见'}，描述框:${snap.hasDescriptionEditor ? '可用' : '未见'}，草稿按钮:${snap.hasDraftButton ? snap.draftButtonLabel : '未见'}）。登录验证、原创声明与最终发表由作者本人操作。`
            : snap.state === 'draftbox'
              ? '当前位于视频号动态管理/草稿列表，请重新打开目标草稿进入编辑页后再点「核对重开页」。'
              : `微信视频号页面加载中或位于其他页（${snap.url}）。`,
    details: {
      ...snap,
      manualFields: [...WECHAT_CHANNELS_MANUAL_FIELDS],
      selectorEvidence: WECHAT_CHANNELS_SELECTOR_EVIDENCE
    }
  };
}

async function fillWechatChannelsDescription(
  wc: AdapterWebContentsLike,
  mainText: string,
  tags: readonly string[]
): Promise<{ ok: boolean; readback?: string; error?: string }> {
  const cleanTags = tags.map(stripTag).filter(Boolean);
  const fullText =
    cleanTags.length > 0
      ? `${mainText}${mainText ? '\n' : ''}${cleanTags.map((t) => `#${t}`).join(' ')}`
      : mainText;

  const res = (await wc.executeJavaScript(
    `(() => {
      ${COLLECT_ROOTS_HELPER}
      const roots = collectRoots();
      const editor = roots
        .flatMap((r) => [...r.querySelectorAll('div.input-editor, [contenteditable="true"], [contenteditable=""], textarea')])
        .filter(isVisible)
        .find((el) => {
          const cls = String(el.className || '');
          const placeholder = String(el.getAttribute('data-placeholder') || el.getAttribute('placeholder') || '');
          if (/chatInput/i.test(cls)) return false;
          return /input-editor|视频描述|editor/i.test(cls) || /描述|添加描述|视频描述/.test(placeholder);
        });
      if (!editor) return { ok: false, error: 'not_found' };
      const textToWrite = ${JSON.stringify(fullText)};
      editor.focus();
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        const proto = editor.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(editor, textToWrite);
        else editor.value = textToWrite;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: textToWrite }));
        editor.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        return { ok: true, readback: String(editor.value || '') };
      }
      try {
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(editor);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {}
      if (typeof document.execCommand === 'function') {
        try {
          document.execCommand('delete', false);
          if (textToWrite) document.execCommand('insertText', false, textToWrite);
        } catch {}
      }
      if (compact(editor.innerText || editor.textContent || '') !== compact(textToWrite)) {
        editor.innerText = textToWrite;
      }
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: textToWrite }));
      editor.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return { ok: true, readback: String(editor.innerText || editor.textContent || '') };
    })()`,
    true
  )) as { ok: boolean; readback?: string; error?: string };

  if (!res?.ok) {
    return { ok: false, error: '未找到可见的视频号描述编辑框' };
  }
  const actual = normalizeInlineText(res.readback || '');
  const expectedMain = normalizeInlineText(mainText);
  if (expectedMain && !actual.includes(expectedMain)) {
    return {
      ok: false,
      readback: res.readback,
      error: '视频号描述回读校验失败（页面未保留填入内容）'
    };
  }
  for (const tag of cleanTags) {
    if (!actual.toLowerCase().includes(`#${tag.toLowerCase()}`)) {
      return {
        ok: false,
        readback: res.readback,
        error: `视频号话题 #${tag} 回读校验未命中`
      };
    }
  }
  return { ok: true, readback: res.readback };
}

async function fillWechatChannelsShortTitle(
  wc: AdapterWebContentsLike,
  shortTitle: string
): Promise<{ ok: boolean; readback?: string; error?: string }> {
  const res = (await wc.executeJavaScript(
    `(() => {
      ${COLLECT_ROOTS_HELPER}
      const roots = collectRoots();
      const input = roots
        .flatMap((r) => [...r.querySelectorAll('input')])
        .find((el) => isVisible(el) && (el.getAttribute('placeholder') || '').includes('短标题'));
      if (!input) return { ok: false, error: 'not_found' };
      const val = ${JSON.stringify(shortTitle)};
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, val);
      else input.value = val;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: val }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return { ok: true, readback: String(input.value || '') };
    })()`,
    true
  )) as { ok: boolean; readback?: string; error?: string };

  if (!res?.ok) {
    return { ok: false, error: '未找到视频号短标题输入框' };
  }
  if (normalizeInlineText(res.readback || '') !== normalizeInlineText(shortTitle)) {
    return {
      ok: false,
      readback: res.readback,
      error: '视频号短标题回读校验不一致'
    };
  }
  return { ok: true, readback: res.readback };
}

async function dismissWechatChannelsNonBlockingDialogs(wc: AdapterWebContentsLike): Promise<void> {
  // 参考 social-auto-upload：上传后偶发非强制「切换视频号」弹窗，仅用白名单 dismiss_overlay 点取消/关闭。
  await guardedClickWechatChannelsControl(wc, 'dismiss_overlay', {
    selectors: ['.changeAccount-dialog button', '.changeAccount-dialog .weui-desktop-dialog__close-btn'],
    exactLabels: ['取消', '我知道了', '跳过']
  }).catch(() => null);
}

type WechatChannelsUploadEvidence = {
  url: string; documentEpochMs: number; draftId: string | null; mediaSourceIdentity: string;
};

function observedWechatUploadCompletion(page: WechatChannelsDomSnapshot): WechatChannelsUploadEvidence | null {
  if (page.uploadState !== 'completed' || page.state !== 'editor_ready' || page.initToast ||
      !page.hasMediaPreview || !page.mediaSourceIdentity || page.documentEpochMs === undefined) return null;
  return { url: page.url.split('#')[0], draftId: page.draftId, documentEpochMs: page.documentEpochMs,
    mediaSourceIdentity: page.mediaSourceIdentity };
}

function sameWechatUploadEvidence(evidence: WechatChannelsUploadEvidence | null, page: WechatChannelsDomSnapshot): boolean {
  return Boolean(evidence && !page.initToast && page.state === 'editor_ready' && page.hasMediaPreview &&
    page.uploadState !== 'failed' && page.uploadState !== 'uploading' &&
    evidence.url === page.url.split('#')[0] && evidence.draftId === page.draftId &&
    evidence.documentEpochMs === page.documentEpochMs && evidence.mediaSourceIdentity === page.mediaSourceIdentity);
}

async function waitForWechatChannelsUploadReadiness(
  wc: AdapterWebContentsLike,
  options?: WebVideoFillOptions,
  selectedThisRun = false,
  observedBeforeReadiness: WechatChannelsUploadEvidence | null = null
): Promise<{ ok: boolean; status?: string; snapshot: WechatChannelsDomSnapshot; error?: string; completionEvidence?: WechatChannelsUploadEvidence | null }> {
  const timeoutMs = options?.uploadTimeoutMs ?? 180_000;
  const pollIntervalMs = options?.pollIntervalMs ?? 1500;
  const requiredStable = options?.requiredStablePolls ?? 2;
  const deadline = Date.now() + timeoutMs;
  const noUploadEvidenceDeadline = Date.now() + Math.min(timeoutMs, 8_000);
  let observedTransfer = false;
  let stable = 0;
  let previewOnlyPolls = 0;
  let previewOnlySince = 0;
  let snap = await snapshotWechatChannelsDom(wc);
  observedTransfer = snap.uploadState === 'uploading' || snap.uploadState === 'completed';
  let completionEvidence = selectedThisRun
    ? observedBeforeReadiness ?? observedWechatUploadCompletion(snap) : null;

  while (Date.now() <= deadline) {
    await activateWechatChannelsLifecycle(wc);
    snap = await snapshotWechatChannelsDom(wc);
    if (snap.state === 'login_required') {
      return {
        ok: false,
        status: 'login_required',
        snapshot: snap,
        error: '微信视频号登录态已失效，请在独立会话重新扫码登录；本地稿件已保留。'
      };
    }
    if (snap.manualVerificationRequired) {
      return {
        ok: false,
        status: 'manual_verification_required',
        snapshot: snap,
        error: '微信视频号触发实名/安全验证，请由作者本人手动完成验证（稿窗绝不绕过）。'
      };
    }
    if (snap.uploadState === 'failed') {
      return {
        ok: false,
        status: 'upload_failed',
        snapshot: snap,
        error: '微信视频号页面提示视频上传失败，未触发任何发布动作，本地稿件已保留。'
      };
    }
    observedTransfer ||= snap.uploadState === 'uploading' || snap.uploadState === 'completed';
    if (completionEvidence && (snap.uploadState === 'uploading' ||
        (snap.mediaSourceIdentity && snap.mediaSourceIdentity !== completionEvidence.mediaSourceIdentity))) {
      return { ok: false, status: 'media_state_changed', snapshot: snap,
        error: '核对上传完成后，视频号又显示上传中或视频来源已变化，未继续填写。' };
    }
    if (!sameWechatUploadEvidence(completionEvidence, snap)) completionEvidence = null;
    if (selectedThisRun) completionEvidence = observedWechatUploadCompletion(snap) ?? completionEvidence;
    const previewOnly = !completionEvidence && !snap.initToast && snap.state === 'editor_ready' && snap.uploadState === 'idle' && snap.hasMediaPreview;
    previewOnlyPolls = previewOnly ? previewOnlyPolls + 1 : 0;
    previewOnlySince = previewOnly ? (previewOnlySince || Date.now()) : 0;
    // Fresh official uploads really pass through idle + preview before the
    // completion label appears. Do not cut off its acknowledgment after two polls.
    const previewGraceMs = selectedThisRun ? Math.min(timeoutMs, 12_000) : 0;
    if (previewOnlyPolls >= Math.max(2, requiredStable) && Date.now() - previewOnlySince >= previewGraceMs) {
      return { ok: false, status: 'upload_preview_only', snapshot: snap,
        error: '当前页已显示视频预览，但没有可核对的上传完成提示。稿窗保留现有视频，未再次选择文件或应用封面。' };
    }
    if (!observedTransfer && !previewOnly && snap.uploadState === 'idle' && Date.now() >= noUploadEvidenceDeadline) break;
    const readyNow = sameWechatUploadEvidence(completionEvidence, snap) || (!snap.initToast && snap.uploadState === 'completed' && snap.hasMediaPreview);
    stable = readyNow ? stable + 1 : 0;
    if (stable >= requiredStable) {
      return { ok: true, snapshot: snap, completionEvidence };
    }
    await pause(pollIntervalMs);
  }

  if (snap.state === 'editor_ready' && snap.uploadState === 'idle' && snap.hasMediaPreview) {
    return { ok: false, status: 'upload_preview_only', snapshot: snap,
      error: '当前页显示视频预览，但没有可核对的上传完成提示；稿窗没有再次选择文件。' };
  }
  if (!observedTransfer && snap.uploadState === 'idle') {
    return {
      ok: false, status: 'upload_not_started', snapshot: snap,
      error: '视频号未显示上传进度或视频预览，无法确认上传已开始。请在当前页面确认文件选择或手动选择视频。'
    };
  }
  if (snap.uploadState === 'uploading') {
    return {
      ok: false,
      status: 'upload_in_progress',
      snapshot: snap,
      error: '微信视频号视频仍在上传或生成封面中，未触发发布；请等待上传完成后重试或导出发布包。'
    };
  }
  return {
    ok: false,
    status: 'upload_timeout',
    snapshot: snap,
    error: '等待微信视频号上传完成超时（需无上传进度提示且有可核对的视频预览），未触发发布。'
  };
}

/**
 * 可选自定义封面上传（参考 oil-oil/video-publisher-skill + dreammis/social-auto-upload MIT）：
 * 支持新版「个人主页和分享卡片(3:4)」统一入口及旧版 `.vertical-cover-wrap .edit-btn`，
 * 处理「直接编辑」浮层、「裁剪封面图 → 确定」与「编辑封面/编辑个人主页卡片 → 确认」。
 */
async function applyWechatChannelsCover(
  wc: AdapterWebContentsLike,
  coverPath: string,
  options?: WebVideoFillOptions
): Promise<{ ok: boolean; error?: string }> {
  await activateWechatChannelsLifecycle(wc);
  await dismissWechatChannelsNonBlockingDialogs(wc);

  const opened = await guardedClickWechatChannelsControl(wc, 'open_cover', {
    selectors: ['.btn-directly-edit button', '.vertical-cover-wrap .edit-btn', '.horizon-cover-wrap .edit-btn'],
    exactLabels: ['直接编辑', '编辑封面', '更换封面', '上传封面']
  });
  if (!opened.ok) {
    return { ok: false, error: opened.error || '未找到视频号封面编辑入口' };
  }

  const pollStep = Math.min(options?.pollIntervalMs ?? 400, 400);
  let dialogOpen = false;
  for (let i = 0; i < 16; i += 1) {
    await activateWechatChannelsLifecycle(wc);
    // 若点完 .edit-btn 先弹出素材浮层「直接编辑」，再点一次进入真正的封面弹窗
    await guardedClickWechatChannelsControl(wc, 'select_cover_tab', {
      selectors: ['.btn-directly-edit button'],
      exactLabels: ['直接编辑']
    }).catch(() => null);

    dialogOpen = (await wc.executeJavaScript(
      `(() => {
        ${COLLECT_ROOTS_HELPER}
        return collectRoots().some((r) =>
          [...r.querySelectorAll('.weui-desktop-dialog__wrp, .weui-desktop-dialog')].some((dlg) => {
            if (!isVisible(dlg)) return false;
            const txt = compact(dlg.innerText || dlg.textContent || '');
            return /编辑个人主页卡片|编辑分享卡片|编辑封面/.test(txt);
          })
        );
      })()`,
      true
    )) as boolean;
    if (dialogOpen) break;
    await pause(pollStep);
  }
  if (!dialogOpen) {
    return { ok: false, error: '视频号封面编辑弹窗未能打开' };
  }

  const attached = await attachWechatChannelsFile(wc, 'cover', coverPath, options);
  if (!attached.ok) {
    return { ok: false, error: attached.error || '视频号封面图片注入失败' };
  }

  let confirmed = false;
  for (let i = 0; i < 20; i += 1) {
    await activateWechatChannelsLifecycle(wc);
    // 先处理可能出现的「裁剪封面图」子弹窗（点「确定」）
    await guardedClickWechatChannelsControl(wc, 'confirm_cover', {
      exactLabels: ['确定'],
      dialogTitleFilter: ['裁剪封面图']
    }).catch(() => null);

    const parentConfirm = await guardedClickWechatChannelsControl(wc, 'confirm_cover', {
      exactLabels: ['确认', '完成'],
      dialogTitleFilter: ['编辑个人主页卡片', '编辑分享卡片', '编辑封面']
    });
    if (parentConfirm.ok) {
      confirmed = true;
      break;
    }
    await pause(pollStep);
  }
  if (!confirmed) {
    return { ok: false, error: '视频号封面确认按钮未就绪或点击失败' };
  }

  for (let i = 0; i < 15; i += 1) {
    const stillOpen = (await wc.executeJavaScript(
      `(() => {
        ${COLLECT_ROOTS_HELPER}
        return collectRoots().some((r) =>
          [...r.querySelectorAll('.weui-desktop-dialog__wrp, .weui-desktop-dialog')].some((dlg) => {
            if (!isVisible(dlg)) return false;
            const txt = compact(dlg.innerText || dlg.textContent || '');
            return /编辑个人主页卡片|编辑分享卡片|编辑封面|裁剪封面图/.test(txt);
          })
        );
      })()`,
      true
    )) as boolean;
    if (!stillOpen) {
      return { ok: true };
    }
    await pause(pollStep);
  }
  return { ok: false, error: '视频号封面弹窗未正常关闭，封面状态未核实' };
}

export async function fillWechatChannelsDraft(
  wc: AdapterWebContentsLike,
  draft: PlatformDraft,
  media: VideoDraftMedia,
  options?: WebVideoFillOptions
): Promise<AdapterResult> {
  draft = preparePlainTextDraftForPlatform('wechat-channels', draft);
  const validation = validateWechatChannelsDraft(draft, media);
  if (!validation.valid || !media.videoPath) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'invalid_draft',
      message: validation.errors[0] || '视频号稿件校验未通过，本地稿件已保留。',
      details: { errors: validation.errors, selectorEvidence: WECHAT_CHANNELS_SELECTOR_EVIDENCE },
      manualSteps: wechatChannelsManualSteps('本地稿件校验失败')
    };
  }
  if (!fs.existsSync(media.videoPath)) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'media_missing',
      message: `绑定的本地视频文件不存在：${media.videoPath}`,
      manualSteps: wechatChannelsManualSteps('视频文件缺失')
    };
  }

  await activateWechatChannelsLifecycle(wc);
  let snap = await snapshotWechatChannelsDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'login_required',
      message: snap.qrScanned
        ? '已检测到扫码，请在手机微信端确认登录完成后重试；本地稿件已保留。'
        : '微信视频号尚未登录或登录已过期，请在视频号独立会话卡片中扫码登录后重试，或导出发布包。',
      manualSteps: wechatChannelsManualSteps('需要微信扫码登录')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'manual_verification_required',
      message: '微信视频号触发实名/安全验证，请由作者本人完成验证后重试；本地稿件已保留。',
      manualSteps: wechatChannelsManualSteps('人工验证')
    };
  }

  // 若未位于发表视频页或 Wujie 仍在初始化，加载发表页并等待初始化完成
  if (!snap.hasVideoInput && !snap.hasDescriptionEditor && !snap.hasCoverCards &&
      !snap.hasMediaPreview && !snap.hasSelectedVideoFile && !snap.videoSelectionAttempted && snap.uploadState === 'idle') {
    await wc.loadURL(WECHAT_CHANNELS_UPLOAD_URL);
    const waitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
    for (let i = 0; i < 25; i += 1) {
      await pause(waitStep);
      await activateWechatChannelsLifecycle(wc);
      snap = await snapshotWechatChannelsDom(wc);
      if (
        snap.state === 'login_required' ||
        snap.manualVerificationRequired ||
        (!snap.initToast && (snap.hasVideoInput || snap.hasDescriptionEditor || snap.hasCoverCards))
      ) {
        break;
      }
    }
  } else if (snap.initToast) {
    const waitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
    for (let i = 0; i < 20; i += 1) {
      await pause(waitStep);
      await activateWechatChannelsLifecycle(wc);
      snap = await snapshotWechatChannelsDom(wc);
      if (!snap.initToast || snap.state === 'login_required' || snap.manualVerificationRequired) break;
    }
  }

  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'login_required',
      message: '打开视频号发表页时跳转到登录页，请在独立会话扫码登录后重试；本地稿件已保留。',
      manualSteps: wechatChannelsManualSteps('跳转登录页')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'manual_verification_required',
      message: '视频号页面要求实名/安全验证，已停在人工确认；本地稿件已保留。',
      manualSteps: wechatChannelsManualSteps('人工验证')
    };
  }
  if (snap.initToast) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'sdk_initializing',
      message: '视频号页面仍停留在「页面初始化中」，请点击视频号卡片内页激活或重新加载后再试，或导出发布包。',
      manualSteps: wechatChannelsManualSteps('Wujie 初始化未完成')
    };
  }
  if (!snap.hasVideoInput && !snap.hasDescriptionEditor && !snap.hasCoverCards) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'selector_not_found',
      message: '未找到微信视频号上传或表单控件（若停留在首页请先手动点击页面中的「发表视频」进入编辑页，或导出发布包）。',
      manualSteps: wechatChannelsManualSteps('未进入发表编辑页')
    };
  }

  const descriptionMain = composeWechatChannelsDescription(draft.title, draft.body);
  const topics = (draft.topics || []).map(stripTag).filter(Boolean);
  const expectedDescription = topics.length
    ? `${descriptionMain}${descriptionMain ? '\n' : ''}${topics.map(topic => `#${topic}`).join(' ')}`
    : descriptionMain;
  const derivedShortTitle = deriveWechatChannelsShortTitle(draft.title);
  if ((snap.descriptionText?.trim() && normalizeInlineText(snap.descriptionText) !== normalizeInlineText(expectedDescription)) ||
      (snap.shortTitleValue?.trim() && derivedShortTitle &&
        normalizeInlineText(snap.shortTitleValue) !== normalizeInlineText(derivedShortTitle))) return {
    ok: false, platform: 'wechat-channels', status: 'existing_page_draft',
    message: '视频号网页已有不同文案，未覆盖，也未更换或重新选择视频。'
  };
  const filledFields: string[] = [];
  const origin = snap;
  const sameEditor = (page: WechatChannelsDomSnapshot) =>
    page.url.split('#')[0] === origin.url.split('#')[0] &&
    page.draftId === origin.draftId &&
    (origin.documentEpochMs === undefined || page.documentEpochMs === origin.documentEpochMs);
  const pageChanged = (): AdapterResult => ({
    ok: false, platform: 'wechat-channels', status: 'editor_changed',
    message: '等待上传时视频号编辑页已切换或重新加载，未填入文案，也未重新选择文件。'
  });

  // Do not reselect the same page's pending or ambiguous media.
  let attachmentError: string | undefined;
  let fileHandoff: VideoFileHandoff = 'unobserved';
  let transportToken: string | undefined;
  let selectionRequested = Boolean(snap.videoSelectionAttempted || snap.hasSelectedVideoFile);
  let selectedThisRun = false;
  if (snap.uploadState === 'idle' && !snap.hasMediaPreview && !selectionRequested) {
    if (!snap.hasVideoInput) {
      attachmentError = '未找到唯一可确认的视频上传控件。';
    } else {
      const attached = await attachWechatChannelsFile(wc, 'video', media.videoPath, options);
      selectionRequested = attached.ok || attached.uncertain === true;
      selectedThisRun = attached.ok;
      fileHandoff = attached.handoff || 'unobserved';
      transportToken = attached.transportToken;
      if (!attached.ok) attachmentError = attached.error || '视频号未确认文件选择。';
    }
  }

  // Do not dispatch a synthetic change event (the file picker performs its own
  // selection events), and never retry another input after an ambiguous result.
  const editorWaitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
  for (let i = 0; i < 25; i += 1) {
    snap = await snapshotWechatChannelsDom(wc);
    if (snap.hasDescriptionEditor || attachmentError || snap.state === 'login_required' ||
      snap.manualVerificationRequired || snap.uploadState === 'failed') break;
    await pause(editorWaitStep);
  }

  if (snap.state === 'login_required' || snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: snap.state === 'login_required' ? 'login_required' : 'manual_verification_required',
      message: '上传后触发视频号登录或安全验证，本地稿件已保留。',
      manualSteps: wechatChannelsManualSteps('上传后需人工处理')
    };
  }
  if (snap.uploadState === 'failed') {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'upload_failed',
      message: '视频号页面提示视频上传失败，未触发发布，本地稿件已保留。',
      details: { filledFields },
      manualSteps: wechatChannelsManualSteps('上传失败')
    };
  }
  if (!snap.hasDescriptionEditor) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: attachmentError ? 'upload_control_not_found' : 'editor_not_found',
      message: attachmentError
        ? attachmentError + ' 页面也未显示可填写的描述框，本地稿件已保留。'
        : '当前页面还未出现视频号描述编辑框，且未核实视频上传。本地稿件已保留。',
      manualSteps: wechatChannelsManualSteps('编辑框未出现')
    };
  }

  // Wait before changing the caption: the real editor can remount during upload.
  // A settled non-success may still permit caption-only delivery on the same page.
  const readiness = attachmentError && !selectionRequested && snap.uploadState === 'idle' && !snap.hasMediaPreview
    ? { ok: false, status: 'upload_control_not_found', snapshot: snap, error: attachmentError }
    : await waitForWechatChannelsUploadReadiness(wc, options, selectedThisRun,
      selectedThisRun && sameEditor(snap) ? observedWechatUploadCompletion(snap) : null);
  snap = await snapshotWechatChannelsDom(wc);
  if (snap.state === 'login_required' || snap.manualVerificationRequired) {
    return {
      ok:false, platform:'wechat-channels',
      status:snap.state === 'login_required' ? 'login_required' : 'manual_verification_required',
      message:'等待上传期间页面要求登录或验证，未写入文案，也未重新选择文件。'
    };
  }
  if (!sameEditor(readiness.snapshot) || !sameEditor(snap) || snap.state !== 'editor_ready' || !snap.hasDescriptionEditor) {
    return pageChanged();
  }
  if (readiness.status === 'media_state_changed' ||
      (readiness.completionEvidence && !sameWechatUploadEvidence(readiness.completionEvidence, snap))) {
    return { ok:false, platform:'wechat-channels', status:'media_state_changed',
      message:'视频号当前素材或上传状态与完成回执已不同，未继续填写，也未重选文件。' };
  }
  if (snap.uploadState === 'uploading') return {
    ok:false, platform:'wechat-channels', status:'upload_in_progress',
    message:'视频号仍在上传当前视频。已保留文件和本地文案，没有重复选择或提前写入。'
  };
  if (snap.descriptionText !== origin.descriptionText || snap.shortTitleValue !== origin.shortTitleValue) {
    return {
      ok:false, platform:'wechat-channels', status:'existing_page_draft',
      message:'等待上传期间网页文案发生变化，未覆盖现有内容。'
    };
  }

  await dismissWechatChannelsNonBlockingDialogs(wc);
  if (!sameEditor(await snapshotWechatChannelsDom(wc))) return pageChanged();

  // 2. 填入视频描述与话题（#tag）
  const descRes = await fillWechatChannelsDescription(wc, descriptionMain, topics);
  if (!descRes.ok) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'field_fill_failed',
      message: `${descRes.error}，本地稿件已保留。`,
      details: { filledFields },
      manualSteps: wechatChannelsManualSteps('描述填入失败')
    };
  }
  filledFields.push('description');
  if (topics.length > 0) filledFields.push('tags');

  // 3. 可选短标题（6~16 字，绝不编造补字）
  if (snap.hasShortTitleInput && derivedShortTitle) {
    const shortRes = await fillWechatChannelsShortTitle(wc, derivedShortTitle);
    if (!shortRes.ok) {
      return {
        ok: false,
        platform: 'wechat-channels',
        status: 'field_fill_failed',
        message: `${shortRes.error}，本地稿件已保留。`,
        details: { filledFields },
        manualSteps: wechatChannelsManualSteps('短标题填入失败')
      };
    }
    filledFields.push('shortTitle');
  }

  // 4. Keep upload evidence separate from a successful caption readback.
  const readyRes = readiness.ok && !selectedThisRun
    ? { ...readiness, ok: false, status: 'existing_video_unverified',
        error: '网页已有视频且显示已上传，但无法确认它就是本次稿件绑定的视频。未更换网页原有视频或封面。' }
    : readiness;
  if (!readyRes.ok) {
    const videoTransferVerified = readyRes.status === 'upload_preview_only' && selectedThisRun &&
      fileHandoff === 'native_change_confirmed' && transportToken !== undefined && sameEditor(readyRes.snapshot) &&
      await wc.channelsVideoTransport?.verified(transportToken).catch(() => false) === true;
    if (videoTransferVerified) rememberChannelsTransfer(wc, readyRes.snapshot);
    return {
      ok: false,
      platform: 'wechat-channels',
      status: readyRes.status || 'upload_timeout',
      message: '已填入并读回视频号文案；' +
        (readyRes.status === 'upload_not_started' && fileHandoff === 'native_change_confirmed'
          ? '浏览器已把文件交给视频号控件，但平台未显示开始上传。未重复选文件，请用当前页上传按钮手动确认。'
          : readyRes.status === 'upload_not_started' && fileHandoff === 'no_file_evidence'
            ? '发出文件选择请求后，浏览器未回传该文件已交给上传控件。未重复选文件，请在当前页手动选择。'
            : readyRes.status === 'upload_preview_only'
              ? videoTransferVerified
                ? CHANNELS_TRANSFER_PENDING
                : wechatPreviewUnverifiedMessage(readyRes.snapshot.previewUsesLocalUrl)
              : readyRes.error || '视频上传状态未核实，未触发发布。'),
      details: {
        filledFields,
        descriptionVerified: true,
        videoUploadVerified: false,
        hasMediaPreview: readyRes.snapshot.hasMediaPreview,
        videoSelectionRequested: selectionRequested,
        videoFileHandoff: fileHandoff,
        videoTransferVerified,
        hasSelectedVideoFile: readyRes.snapshot.hasSelectedVideoFile,
        uploadState: readyRes.snapshot.uploadState,
        selectorEvidence: WECHAT_CHANNELS_SELECTOR_EVIDENCE
      },
      manualSteps: readyRes.status === 'upload_preview_only'
        ? ['请留在当前投稿页核对视频状态，勿重复选择文件。稿窗没有保存或发布。']
        : wechatChannelsManualSteps(readyRes.status)
    };
  }

  const afterCaption = await snapshotWechatChannelsDom(wc);
  if (!sameEditor(afterCaption)) return pageChanged();
  const hasCurrentUploadReceipt = (page: WechatChannelsDomSnapshot) =>
    readyRes.completionEvidence ? sameWechatUploadEvidence(readyRes.completionEvidence, page)
      : page.uploadState === 'completed' && page.hasMediaPreview;
  if (!hasCurrentUploadReceipt(afterCaption)) return {
    ok:false, platform:'wechat-channels', status:'upload_preview_only',
    message:'文案已回读，但视频号未保持可核对的上传完成状态。未更换视频或发布。',
    details:{ filledFields, descriptionVerified:true, videoUploadVerified:false, hasMediaPreview:afterCaption.hasMediaPreview }
  };
  filledFields.push('video');

  // 5. 可选自定义封面上传
  let coverWarning: string | undefined;
  if (media.coverPath && fs.existsSync(media.coverPath)) {
    const coverRes = await applyWechatChannelsCover(wc, media.coverPath, options);
    if (coverRes.ok) {
      filledFields.push('cover');
    } else {
      coverWarning = coverRes.error;
    }
  }

  // 填入完成后清除旧的同页存稿标记
  await wc
    .executeJavaScript(
      `(() => {
        ${COLLECT_ROOTS_HELPER}
        window.__gcWechatChannelsSaveToken = null;
        for (const r of collectRoots()) {
          for (const el of r.querySelectorAll('[data-gc-wechat-save-token]')) {
            delete el.dataset.gcWechatSaveToken;
          }
        }
        return true;
      })()`,
      true
    )
    .catch(() => null);

  const finalSnap = await snapshotWechatChannelsDom(wc);
  if (!sameEditor(finalSnap)) return pageChanged();
  if (finalSnap.state !== 'editor_ready' || finalSnap.manualVerificationRequired) {
    return {
      ok: false, platform: 'wechat-channels',
      status: finalSnap.manualVerificationRequired ? 'manual_verification_required' : finalSnap.state,
      message: '视频号编辑页状态已变化，请在卡片中核对。'
    };
  }
  if (!hasCurrentUploadReceipt(finalSnap)) {
    return {
      ok: false, platform: 'wechat-channels', status: 'media_state_changed',
      message: '文案已写入并回读，但视频状态随后变化。请留在当前投稿页核对；未重复选择文件，未发布。',
      details: { filledFields: filledFields.filter(field => field !== 'video'), descriptionVerified: true,
        videoUploadVerified: false, hasMediaPreview: finalSnap.hasMediaPreview }
    };
  }
  return {
    ok: true,
    platform: 'wechat-channels',
    status: 'filled_awaiting_confirm',
    message: coverWarning
      ? `已填入微信视频号视频与文案（${filledFields.join(' / ')}；封面未自动应用：${coverWarning}）。当前状态：已填入，待人工确认；登录验证、原创声明与最终发表请由作者本人操作。`
      : `已填入微信视频号表单（${filledFields.join(' / ')}）并核对上传完成。当前状态：已填入，待人工确认；未操作原创声明，未触发发表。`,
    details: {
      stage: 'filled_awaiting_confirm',
      filledFields,
      shortTitleApplied: derivedShortTitle && finalSnap.hasShortTitleInput ? derivedShortTitle : null,
      draftSupported: finalSnap.hasDraftButton,
      draftButtonLabel: finalSnap.draftButtonLabel,
      uploadState: finalSnap.uploadState,
      publishTriggered: false,
      originalDeclarationTouched: false,
      videoFileHandoff: fileHandoff,
      manualFields: [...WECHAT_CHANNELS_MANUAL_FIELDS],
      selectorEvidence: WECHAT_CHANNELS_SELECTOR_EVIDENCE,
      ...(coverWarning ? { coverWarning } : {})
    }
  };
}

export async function saveWechatChannelsDraft(
  wc: AdapterWebContentsLike,
  draft: PlatformDraft,
  _media: VideoDraftMedia
): Promise<AdapterResult> {
  draft = preparePlainTextDraftForPlatform('wechat-channels', draft);
  await activateWechatChannelsLifecycle(wc);
  const snap = await snapshotWechatChannelsDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'login_required',
      message: '微信视频号尚未登录或登录已过期，未执行存稿，本地稿件已保留。',
      manualSteps: wechatChannelsManualSteps('登录受限')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'manual_verification_required',
      message: '微信视频号停在实名/安全验证页，未执行存稿，本地稿件已保留。',
      manualSteps: wechatChannelsManualSteps('人工验证')
    };
  }
  if (!snap.hasDraftButton || !snap.draftButtonLabel) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'draft_unsupported',
      message: '视频号当前页面未检测到明确的「保存草稿」按钮，未执行存稿；请保持「已填入，待人工确认」或导出发布包。',
      details: { draftSupported: false, url: snap.url, selectorEvidence: WECHAT_CHANNELS_SELECTOR_EVIDENCE },
      manualSteps: wechatChannelsManualSteps('草稿按钮缺失')
    };
  }

  // 在点击「保存草稿」前为当前编辑页节点打上同页标记：只有离开并重开同一条草稿（节点重建或页面重载）后才允许通过重开核对。
  const saveToken = `wxch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await wc
    .executeJavaScript(
      `(() => {
        ${COLLECT_ROOTS_HELPER}
        const roots = collectRoots();
        const descEl =
          roots.flatMap((r) => [...r.querySelectorAll('div.input-editor')]).find(isVisible) ||
          roots.flatMap((r) => [...r.querySelectorAll('[contenteditable="true"]')]).find(isVisible) ||
          null;
        if (descEl && descEl.dataset) {
          descEl.dataset.gcWechatSaveToken = ${JSON.stringify(saveToken)};
          window.__gcWechatChannelsSaveToken = null;
        } else {
          window.__gcWechatChannelsSaveToken = ${JSON.stringify(saveToken)};
        }
        return true;
      })()`,
      true
    )
    .catch(() => null);

  const clicked = await guardedClickWechatChannelsControl(wc, 'save_draft', {
    exactLabels: [snap.draftButtonLabel]
  });
  if (!clicked.ok) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: clicked.blockedByGuard ? 'fill_only_guard' : 'draft_save_failed',
      message: clicked.error || `未能点击视频号草稿按钮「${snap.draftButtonLabel}」`,
      details: { draftSupported: snap.hasDraftButton, label: snap.draftButtonLabel },
      manualSteps: wechatChannelsManualSteps('存稿点击失败')
    };
  }

  await pause(300);
  const afterSnap = await snapshotWechatChannelsDom(wc);
  // 只记录本次保存实际拿到的平台草稿 ID 或能唯一定位该稿的官方编辑地址；拿不到时返回 null，
  // 宿主必须清空上一稿凭据并保持「已请求存稿 · 待核对」。
  const draftId = afterSnap.draftId || snap.draftId || null;
  const draftEditUrl = afterSnap.draftEditUrl || snap.draftEditUrl || null;
  const hasIdentityCredential = Boolean(draftId || draftEditUrl);
  const savedContent = {
    title: draft.title,
    body: draft.body,
    topics: (draft.topics || []).map(stripTag).filter(Boolean),
    shortTitle:
      snap.hasShortTitleInput && normalizeInlineText(snap.shortTitleValue)
        ? snap.shortTitleValue.trim()
        : deriveWechatChannelsShortTitle(draft.title)
  };

  return {
    ok: true,
    platform: 'wechat-channels',
    status: 'draft_save_requested',
    message: hasIdentityCredential
      ? `已点击视频号「${snap.draftButtonLabel}」并记录草稿身份凭据（${draftId ? `ID: ${draftId}` : draftEditUrl}），当前状态：已请求存稿 · 待核对。请从视频号草稿箱重开同一条草稿后点击「核对重开页」。`
      : `已点击视频号「${snap.draftButtonLabel}」，但未能获取平台草稿 ID 或唯一定位的官方编辑地址，已清空上一稿凭据，当前状态：已请求存稿 · 待核对。请在草稿箱人工核对，避免同名稿误判。`,
    details: {
      stage: 'draft_save_requested',
      draftSupported: true,
      draftButtonLabel: snap.draftButtonLabel,
      draftId,
      draftEditUrl,
      hasIdentityCredential,
      savedContent,
      url: afterSnap.url || wc.getURL(),
      publishTriggered: false,
      originalDeclarationTouched: false,
      selectorEvidence: WECHAT_CHANNELS_SELECTOR_EVIDENCE
    }
  };
}

export async function verifyWechatChannelsReopenedDraft(
  wc: AdapterWebContentsLike,
  draft: PlatformDraft,
  media: VideoDraftMedia,
  receipt?: WechatChannelsDraftReceipt | null
): Promise<AdapterResult> {
  draft = preparePlainTextDraftForPlatform('wechat-channels', draft);
  await activateWechatChannelsLifecycle(wc);
  const snap = await snapshotWechatChannelsDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'login_required',
      message: '微信视频号登录态已失效，无法核对重开草稿。',
      manualSteps: wechatChannelsManualSteps('登录失效')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'manual_verification_required',
      message: '微信视频号要求人工安全/实名验证，请完成后再核对重开草稿。',
      manualSteps: wechatChannelsManualSteps('人工验证')
    };
  }
  if (snap.state !== 'editor_ready' || !snap.hasDescriptionEditor) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'not_in_editor',
      message: '当前不在视频号草稿编辑页（可能在动态/草稿列表页），请先点击目标草稿「编辑」重开后再点「核对重开页」。',
      details: { url: snap.url, state: snap.state }
    };
  }

  // 未重开检查：如果原保存页的同页标记仍驻留在当前编辑节点/窗口中，说明尚未从草稿箱重开
  if (snap.samePageSaveToken) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'reopen_required',
      message: '当前仍停留在保存前的原编辑页，尚未从视频号草稿箱重新打开同一条草稿；请先打开草稿列表重开后再核对。',
      details: { url: snap.url, draftId: snap.draftId, draftEditUrl: snap.draftEditUrl }
    };
  }

  // 严格身份凭据核验：必须存在已记录的平台草稿 ID 或能唯一定位该稿的官方编辑地址，
  // 同名稿、相同文案、封面卡片或视频预览都不足以确认草稿身份！
  const expectedDraftId = receipt?.draftId?.trim() || null;
  const expectedDraftEditUrl = receipt?.draftEditUrl
    ? extractUniqueOfficialEditUrl(receipt.draftEditUrl)
    : null;
  const actualDraftId = snap.draftId?.trim() || null;
  const actualDraftEditUrl = snap.draftEditUrl
    ? extractUniqueOfficialEditUrl(snap.draftEditUrl)
    : null;

  if (!expectedDraftId && !expectedDraftEditUrl) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'identity_unverified',
      message: '当前保存未获得平台草稿 ID 或唯一定位的官方编辑地址，同名稿、相同文案、封面卡片或视频预览均不足以确认草稿身份；保持「已请求存稿 · 待核对」，请作者在草稿箱人工核对。',
      details: {
        url: snap.url,
        actualDraftId,
        actualDraftEditUrl,
        mediaVerified: false
      }
    };
  }

  if (expectedDraftId) {
    if (!actualDraftId || actualDraftId !== expectedDraftId) {
      return {
        ok: false,
        platform: 'wechat-channels',
        status: 'reopen_mismatch',
        message: actualDraftId
          ? `重开的草稿 ID（${actualDraftId}）与已记录草稿 ID（${expectedDraftId}）不一致，不是同一条草稿，未标记已核对。`
          : `重开页缺少平台草稿 ID（预期：${expectedDraftId}），无法确认重开了同一条草稿，未标记已核对。`,
        details: { expectedDraftId, actualDraftId, url: snap.url, mediaVerified: false }
      };
    }
  }
  if (expectedDraftEditUrl) {
    const editUrlMatches = actualDraftEditUrl === expectedDraftEditUrl;
    const sameIdFallback = Boolean(expectedDraftId && actualDraftId === expectedDraftId && !actualDraftEditUrl);
    if (!editUrlMatches && !sameIdFallback) {
      return {
        ok: false,
        platform: 'wechat-channels',
        status: 'reopen_mismatch',
        message: actualDraftEditUrl
          ? `重开的官方编辑地址（${actualDraftEditUrl}）与已记录地址（${expectedDraftEditUrl}）不一致，不是同一条草稿，未标记已核对。`
          : `重开页缺少可唯一定位草稿的官方编辑地址（预期：${expectedDraftEditUrl}），无法确认草稿身份，未标记已核对。`,
        details: {
          expectedDraftEditUrl,
          actualDraftEditUrl,
          expectedDraftId,
          actualDraftId,
          url: snap.url,
          mediaVerified: false
        }
      };
    }
  }

  const expectedTitle = receipt?.savedContent?.title ?? draft.title;
  const expectedBody = receipt?.savedContent?.body ?? draft.body;
  const expectedTags = (receipt?.savedContent?.topics ?? draft.topics ?? []).map(stripTag).filter(Boolean);
  const expectedDescription = normalizeInlineText(
    composeWechatChannelsDescription(expectedTitle, expectedBody)
  );
  const expectedShortTitle =
    receipt?.savedContent?.shortTitle !== undefined
      ? receipt.savedContent.shortTitle
      : deriveWechatChannelsShortTitle(expectedTitle);

  if (!expectedDescription) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'reopen_mismatch',
      message: '待核对稿件的预期描述为空，无法完成重开文字核对。',
      details: { url: snap.url, mediaVerified: false }
    };
  }

  const mismatches: string[] = [];
  const actualDesc = normalizeInlineText(snap.descriptionText);
  const pageWords = actualDesc ? actualDesc.split(' ') : [];
  const allowedTrailingTags = new Set(expectedTags.map((tag) => `#${tag.toLowerCase()}`));
  while (
    pageWords.length > 0 &&
    pageWords.join(' ') !== expectedDescription &&
    allowedTrailingTags.has(pageWords[pageWords.length - 1].toLowerCase())
  ) {
    pageWords.pop();
  }
  if (pageWords.join(' ') !== expectedDescription) {
    mismatches.push(`视频描述与已存稿不一致（页面读回：「${actualDesc.slice(0, 60) || '空'}」）`);
  }

  for (const tag of expectedTags) {
    const hitInTags = snap.tags.some((t) => normalizeInlineText(t).toLowerCase() === tag.toLowerCase());
    const hitInDesc = actualDesc.toLowerCase().split(' ').includes(`#${tag.toLowerCase()}`);
    if (!hitInTags && !hitInDesc) {
      mismatches.push(`缺少话题 #${tag}`);
    }
  }

  if (snap.hasShortTitleInput && expectedShortTitle) {
    const actualShort = normalizeInlineText(snap.shortTitleValue);
    if (actualShort !== normalizeInlineText(expectedShortTitle)) {
      mismatches.push(`短标题不一致（预期：「${expectedShortTitle}」，页面：「${actualShort || '空'}」）`);
    }
  }

  if (snap.uploadState === 'failed') {
    mismatches.push('页面提示视频上传失败');
  }

  if (mismatches.length > 0) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: 'reopen_mismatch',
      message: `微信视频号重开草稿核对未通过：${mismatches.join('；')}。`,
      details: {
        mismatches,
        url: snap.url,
        draftId: actualDraftId,
        draftEditUrl: actualDraftEditUrl,
        actualDescription: actualDesc,
        actualShortTitle: snap.shortTitleValue,
        hasMediaPreview: snap.hasMediaPreview,
        mediaVerified: false
      }
    };
  }

  // 素材核对：仅当页面明确读回与本地视频/封面一致的素材证据时才标记 mediaVerified=true；
  // 封面卡片或视频预览本身绝不作为素材一致证据！
  const expectedVideoName = (media?.videoName || (media?.videoPath ? path.basename(media.videoPath) : '') || '').trim();
  const expectedCoverName = (media?.coverName || (media?.coverPath ? path.basename(media.coverPath) : '') || '').trim();
  const videoEvidenceMatched = Boolean(
    expectedVideoName &&
      snap.videoFileName &&
      snap.videoFileName.trim().toLowerCase() === expectedVideoName.toLowerCase()
  );
  const coverEvidenceMatched = expectedCoverName
    ? Boolean(
        snap.coverFileName &&
          snap.coverFileName.trim().toLowerCase() === expectedCoverName.toLowerCase()
      )
    : true;
  const mediaVerified = videoEvidenceMatched && coverEvidenceMatched;

  return {
    ok: true,
    platform: 'wechat-channels',
    status: mediaVerified ? 'reopen_verified' : 'reopen_text_verified',
    message: mediaVerified
      ? `微信视频号重开同一条草稿核对通过（草稿身份、描述、话题${snap.hasShortTitleInput && expectedShortTitle ? '、短标题' : ''}及素材证据均匹配）。原创声明与最终发表请由作者本人操作。`
      : `微信视频号重开同一条草稿「文字已核对」（草稿身份、描述、话题${snap.hasShortTitleInput && expectedShortTitle ? '、短标题' : ''}均匹配）。页面未读回可验证的素材一致证据（封面卡片/视频预览不构成素材一致证明），视频与封面请由作者人工核对。`,
    details: {
      url: snap.url,
      draftId: actualDraftId || expectedDraftId,
      draftEditUrl: actualDraftEditUrl || expectedDraftEditUrl,
      actualDescription: actualDesc,
      actualShortTitle: snap.shortTitleValue,
      hasMediaPreview: snap.hasMediaPreview,
      mediaVerified,
      videoEvidenceMatched,
      coverEvidenceMatched,
      manualFields: [...WECHAT_CHANNELS_MANUAL_FIELDS]
    }
  };
}

export const wechatChannelsVideoAdapter: WebVideoAdapter = {
  platform: 'wechat-channels',
  uploadUrl: WECHAT_CHANNELS_UPLOAD_URL,
  draftBoxUrl: WECHAT_CHANNELS_DRAFTBOX_URL,
  snapshotDom: snapshotWechatChannelsDom,
  inspectPage: inspectWechatChannelsPage,
  fillDraft: fillWechatChannelsDraft,
  saveDraft: saveWechatChannelsDraft,
  verifyReopenedDraft: verifyWechatChannelsReopenedDraft
};
