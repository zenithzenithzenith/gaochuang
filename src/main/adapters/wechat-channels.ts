import fs from 'node:fs';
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
  'input[type="file"][accept*="video"]'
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
): Promise<{ ok: boolean; matchedSelector?: string; error?: string }> {
  const fallbackSelectors =
    kind === 'video' ? WECHAT_CHANNELS_VIDEO_INPUT_SELECTORS : WECHAT_CHANNELS_COVER_INPUT_SELECTORS;

  if (options?.attachFiles) {
    return attachFileToInput(wc, fallbackSelectors, [filePath], options, kind === 'cover');
  }

  const dbg = wc.debugger;
  if (dbg && !wc.isDestroyed()) {
    const attachedByUs = !dbg.isAttached();
    try {
      if (attachedByUs) {
        dbg.attach('1.3');
      }
      const finderExpression =
        kind === 'video'
          ? `(() => {
              ${COLLECT_ROOTS_HELPER}
              const roots = collectRoots();
              const inputs = roots.flatMap((r) => [...r.querySelectorAll('input[type="file"]')]);
              return inputs.find((el) => /video/i.test(el.accept || '') && !el.disabled && el.getAttribute('aria-disabled') !== 'true') || null;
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
        await dbg.sendCommand('DOM.setFileInputFiles', { objectId, files: [filePath] });
        return { ok: true, matchedSelector: `shadow-cdp:${kind}` };
      }
    } catch {
      // Fall through to standard DOM.querySelectorAll attachFileToInput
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

  return attachFileToInput(wc, fallbackSelectors, [filePath], options, kind === 'cover');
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
    samePageSaveToken: null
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
        const videoInputs = roots
          .flatMap((r) => [...r.querySelectorAll('input[type="file"]')])
          .filter((el) => /video/i.test(el.accept || '') && usable(el));
        const videoInput = videoInputs[0] || null;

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
          .flatMap((r) => [...r.querySelectorAll('video, .vertical-cover-wrap img.vertical-img-size, .horizon-cover-wrap img.horizon-img-size')])
          .find(isVisible) || null;

        const errorBanner = roots.some((r) => [...r.querySelectorAll('div.status-msg.error')].some(isVisible));
        const uploadingSignal = /上传中|正在上传|正在处理文件|处理中|生成中|剩余时间|上传进度|取消上传|(?:^|\\s)\\d{1,3}%(?:\\s|$)/.test(text);
        const failedSignal = errorBanner || /上传失败|网络错误|文件格式不支持/.test(text);

        let uploadState = 'idle';
        if (failedSignal) {
          uploadState = 'failed';
        } else if (uploadingSignal) {
          uploadState = 'uploading';
        } else if ((hasCoverCards || mediaPreview || /重新上传|更换视频|上传完成|上传成功/.test(text)) && !initToast) {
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
          hasVideoInput: Boolean(videoInput),
          hasUploadButton: Boolean(videoInput),
          hasTitleInput: Boolean(shortInput),
          hasDescriptionEditor: Boolean(descEl),
          hasCoverControl: Boolean(coverCtrl),
          hasDraftButton: Boolean(draftBtn),
          draftButtonLabel: draftBtn ? compact(draftBtn.innerText || draftBtn.textContent || '') : '',
          uploadState,
          hasMediaPreview: Boolean(mediaPreview || hasCoverCards),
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

async function waitForWechatChannelsUploadReadiness(
  wc: AdapterWebContentsLike,
  options?: WebVideoFillOptions
): Promise<{ ok: boolean; status?: string; snapshot: WechatChannelsDomSnapshot; error?: string }> {
  const timeoutMs = options?.uploadTimeoutMs ?? 180_000;
  const pollIntervalMs = options?.pollIntervalMs ?? 1500;
  const requiredStable = options?.requiredStablePolls ?? 2;
  const deadline = Date.now() + timeoutMs;
  let stable = 0;
  let snap = await snapshotWechatChannelsDom(wc);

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
    const readyNow =
      !snap.initToast &&
      snap.uploadState === 'completed' &&
      snap.hasMediaPreview &&
      snap.publishButtonEnabled;
    stable = readyNow ? stable + 1 : 0;
    if (stable >= requiredStable) {
      return { ok: true, snapshot: snap };
    }
    await pause(pollIntervalMs);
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
    error: '等待微信视频号上传完成超时（需无上传进度提示且封面/视频预览与发表按钮就绪），未触发发布。'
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
  if (!snap.hasVideoInput && !snap.hasDescriptionEditor && !snap.hasCoverCards) {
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

  const filledFields: string[] = [];

  // 1. 注入本地视频（不重复注入已在上传/已上传的视频）
  if (snap.uploadState === 'idle') {
    if (!snap.hasVideoInput) {
      return {
        ok: false,
        platform: 'wechat-channels',
        status: 'upload_control_not_found',
        message: '未识别到微信视频号视频文件上传框，本地稿件已保留。',
        manualSteps: wechatChannelsManualSteps('上传控件缺失')
      };
    }
    const vidAttached = await attachWechatChannelsFile(wc, 'video', media.videoPath, options);
    if (!vidAttached.ok) {
      return {
        ok: false,
        platform: 'wechat-channels',
        status: 'upload_control_not_found',
        message: `${vidAttached.error || '视频号视频文件注入失败'}，本地稿件已保留。`,
        manualSteps: wechatChannelsManualSteps('视频注入失败')
      };
    }
    filledFields.push('video');
  }

  // 等待编辑控件出现；若注入后一直无上传反馈，派发一次 change 兜底事件（绝不重复注入文件）
  const editorWaitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
  let fallbackChangeDispatched = false;
  for (let i = 0; i < 25; i += 1) {
    await activateWechatChannelsLifecycle(wc);
    snap = await snapshotWechatChannelsDom(wc);
    if (
      snap.hasDescriptionEditor ||
      snap.state === 'login_required' ||
      snap.manualVerificationRequired ||
      snap.uploadState === 'failed'
    ) {
      break;
    }
    if (i === 3 && !fallbackChangeDispatched && snap.uploadState === 'idle') {
      fallbackChangeDispatched = true;
      await wc
        .executeJavaScript(
          `(() => {
            ${COLLECT_ROOTS_HELPER}
            const input = collectRoots()
              .flatMap((r) => [...r.querySelectorAll('input[type="file"]')])
              .find((el) => /video/i.test(el.accept || ''));
            if (input) input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
            return true;
          })()`,
          true
        )
        .catch(() => null);
    }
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
      status: 'editor_not_found',
      message: '选择视频后未出现视频号描述编辑框，本地稿件已保留。',
      manualSteps: wechatChannelsManualSteps('编辑框未出现')
    };
  }

  await dismissWechatChannelsNonBlockingDialogs(wc);

  // 2. 填入视频描述与话题（#tag）
  const descriptionMain = composeWechatChannelsDescription(draft.title, draft.body);
  const topics = (draft.topics || []).map(stripTag).filter(Boolean);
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
  const derivedShortTitle = deriveWechatChannelsShortTitle(draft.title);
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

  // 4. 等待视频上传稳定完成（只读判定，绝不点击「发表」或「声明原创」）
  const readyRes = await waitForWechatChannelsUploadReadiness(wc, options);
  if (!readyRes.ok) {
    return {
      ok: false,
      platform: 'wechat-channels',
      status: readyRes.status || 'upload_timeout',
      message: readyRes.error || '视频号视频上传状态未核实，未触发发布。',
      details: {
        filledFields,
        uploadState: readyRes.snapshot.uploadState,
        selectorEvidence: WECHAT_CHANNELS_SELECTOR_EVIDENCE
      },
      manualSteps: wechatChannelsManualSteps(readyRes.status)
    };
  }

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
  if (finalSnap.state !== 'editor_ready') {
    return {
      ok: false, platform: 'wechat-channels',
      status: finalSnap.manualVerificationRequired ? 'manual_verification_required' : finalSnap.state,
      message: '视频号编辑页状态已变化，请在卡片中核对。'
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
