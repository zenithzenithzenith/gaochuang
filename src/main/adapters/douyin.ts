import fs from 'node:fs';
import {
  DOUYIN_DRAFTBOX_URL,
  DOUYIN_UPLOAD_URL,
  validateDouyinDraft,
  type AdapterResult,
  type PlatformDraft,
  type VideoDraftMedia
} from '../../shared/types';
import { preparePlainTextDraftForPlatform } from '../../shared/markdown-plain';
import type {
  AdapterWebContentsLike,
  WebVideoAdapter,
  WebVideoDomSnapshot,
  WebVideoFillOptions
} from './video-adapter-contract';
import {
  attachFileToInput,
  dismissKnownOverlays,
  fallbackManualSteps,
  fillRichTextEditorWithTags,
  fillStandardInput,
  guardedClickControl,
  pause,
  saveWebVideoPlatformDraft,
  verifyReopenedWebVideoDraft,
  waitForUploadReadiness
} from './video-web-common';

export { DOUYIN_DRAFTBOX_URL, DOUYIN_UPLOAD_URL };

const DOUYIN_VIDEO_INPUT_SELECTORS = [
  'input[type="file"][accept*="video"]',
  'input[type="file"][accept*=".mp4"]'
] as const;

const DOUYIN_TITLE_SELECTORS = [
  'input[placeholder*="填写作品标题"]',
  'input[placeholder*="作品标题"]',
  'input[placeholder*="标题"]',
  'input[aria-label*="作品标题"]',
  'input[name="title"]',
  '.title-input input'
] as const;

const DOUYIN_DESC_SELECTORS = [
  '.editor-kit-editor-container [contenteditable="true"]',
  'div.zone-container[contenteditable="true"]',
  '[contenteditable="true"][data-placeholder*="简介"]',
  '[contenteditable="true"][data-placeholder*="描述"]',
  '[contenteditable="true"][aria-label*="简介"]',
  '[contenteditable="true"][aria-label*="描述"]',
  'textarea[placeholder*="简介"]',
  'textarea[placeholder*="描述"]'
] as const;

type DouyinSnapshot = WebVideoDomSnapshot & {
  hasSelectedVideo?: boolean;
  documentEpochMs?: number;
  hasRemotelyPlayablePreview?: boolean;
  hasVideoSource?: boolean;
  mediaSourceIdentity?: string | null;
  hasVideoScopedUploadCompletion?: boolean;
  hasScopedUploadProgress?: boolean;
  pageVisible?: boolean;
};

const isDouyinEditorUrl = (value: string) => {
  try {
    const page = new URL(value);
    return page.origin === 'https://creator.douyin.com' &&
      /^\/creator-micro\/content\/(?:(?:upload|publish|edit)(?:\/|$)|post\/video\/?$)/.test(page.pathname);
  } catch {
    return false;
  }
};

// Upload, post/video, and publish are phases of the same new-video composer.
// Do not conflate either with editing an existing work or reopening a draft.
const isDouyinNewVideoStageUrl = (value: string) => {
  try {
    const page = new URL(value);
    if (page.origin !== 'https://creator.douyin.com' ||
        !/^\/creator-micro\/content\/(?:(?:upload|publish)(?:\/video)?|post\/video)\/?$/.test(page.pathname) ||
        /^#(?:!|\/)/.test(page.hash)) return false;
    const existingWorkKeys = new Set(['draftid', 'itemid', 'awemeid', 'videoid', 'articleid', 'workid', 'postid', 'contentid', 'editid']);
    return ![...page.searchParams].some(([key, value]) =>
      Boolean(value.trim()) && existingWorkKeys.has(key.toLowerCase().replace(/[^a-z]/g, '')));
  } catch {
    return false;
  }
};

const hasDouyinUploadActivity = (page: DouyinSnapshot) =>
  page.uploadState === 'uploading' || Boolean(page.hasSelectedVideo) || page.hasMediaPreview;

interface DouyinAttemptReceipt {
  source: string;
  url: string;
  epoch: number | undefined;
  expires: number;
  remoteRequired: boolean;
}

/** Evidence scoped to one already attached app operation; never resumed across fills. */
export function createDouyinAttemptUploadEvidence(now = Date.now) {
  let sawProgress = false;
  let terminalUntil = 0;
  let terminalUrl: string | null = null;
  let bound: DouyinAttemptReceipt | null = null;
  let selectedWasVisible = false;
  let invalidated = false;
  const started = now();
  return {
    observe(page: DouyinSnapshot, matchesDocument: boolean): boolean {
      if (invalidated || now() - started > 190_000) return false;
      if (!matchesDocument) {
        // A suppressed WebView2 snapshot is not itself a navigation.
        if ((page.state === 'loading' || page.state === 'unknown') &&
            page.documentEpochMs === undefined && isDouyinNewVideoStageUrl(page.url)) return false;
        invalidated = true;
        return false;
      }
      const newlySelected = Boolean(page.hasSelectedVideo && !selectedWasVisible);
      selectedWasVisible = Boolean(page.hasSelectedVideo);
      if (page.pageVisible === false || page.accessLimited || page.manualVerificationRequired ||
          page.state === 'login_required' || page.uploadState === 'failed' ||
          ((terminalUntil || bound) && (page.uploadState === 'uploading' || newlySelected))) {
        terminalUntil = 0;
        terminalUrl = null;
        sawProgress = false;
        if (bound) invalidated = true;
        bound = null;
        return false;
      }
      if (bound) {
        if (page.mediaSourceIdentity && page.mediaSourceIdentity !== bound.source ||
            page.url !== bound.url || page.documentEpochMs !== bound.epoch || now() >= bound.expires) {
          invalidated = true;
          bound = null;
          return false;
        }
        return page.mediaSourceIdentity === bound.source &&
          (bound.remoteRequired ? page.hasRemotelyPlayablePreview === true : page.hasVideoSource === true);
      }
      if (page.uploadState === 'completed' && page.hasVideoSource && page.hasVideoScopedUploadCompletion &&
          page.hasMediaPreview && page.mediaSourceIdentity) {
        bound = { source: page.mediaSourceIdentity, url: page.url, epoch: page.documentEpochMs,
          expires: now() + 35_000, remoteRequired: false };
        return true;
      }
      if (page.uploadState === 'uploading' && page.hasScopedUploadProgress) sawProgress = true;
      // An exact terminal toast is useful only following measured scoped progress in this attachment.
      if (sawProgress && page.uploadState === 'completed' && page.documentEpochMs !== undefined) {
        terminalUntil = now() + 10_000;
        terminalUrl = page.url;
      }
      if (!terminalUntil || now() >= terminalUntil || terminalUrl !== page.url ||
          page.documentEpochMs === undefined || !page.hasRemotelyPlayablePreview || !page.mediaSourceIdentity) return false;
      bound = { source: page.mediaSourceIdentity, url: page.url, epoch: page.documentEpochMs,
        expires: now() + 35_000, remoteRequired: true };
      return true;
    }
  };
}

export async function snapshotDouyinDom(wc: AdapterWebContentsLike): Promise<DouyinSnapshot> {
  const url = wc.getURL() || '';
  if (wc.isDestroyed()) {
    return {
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
      warnings: []
    };
  }

  try {
    const snap = (await wc.executeJavaScript(
      `(() => {
        const href = location.href || '';
        const rawText = (document.body && document.body.innerText) ? document.body.innerText : '';
        const loginMarkers = ['扫码登录', '验证码登录', '密码登录', '手机号登录', '创作者登录', '立即登录'];
        const manualMarkers = ['接收短信验证码', '为确保是本人操作', '输入验证码', '安全验证', '身份验证', '拖动滑块'];
        const loginHit = /passport\\.|\\/login(?:[/?#]|$)|sso\\.douyin\\.com/i.test(href) ||
          loginMarkers.some((m) => rawText.includes(m));
        const manualVerificationRequired = manualMarkers.some((m) => rawText.includes(m));
        const accessLimited = /访问(?:过于|太)?频繁|操作(?:过于|太)?频繁/.test(rawText);

        const isVisible = (el) => {
          if (!el || !el.isConnected) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        const usable = el => !el.disabled && !el.readOnly && el.getAttribute('aria-disabled') !== 'true';
        const videoInput = document.querySelector('input[type="file"][accept*="video"], input[type="file"][accept*=".mp4"]');
        const uploadBtn = [...document.querySelectorAll('button, [role="button"]')].find((b) => {
          if (!isVisible(b)) return false;
          const t = (b.innerText || b.textContent || '').trim();
          return t === '上传视频' || t === '上传';
        }) || null;

        const titleEl = ${JSON.stringify(DOUYIN_TITLE_SELECTORS)}.flatMap(s => [...document.querySelectorAll(s)])
          .find(el => isVisible(el) && usable(el)) || null;

        const descEl = ${JSON.stringify(DOUYIN_DESC_SELECTORS)}.flatMap(s => [...document.querySelectorAll(s)])
          .find(el => isVisible(el) && usable(el) && (el.tagName === 'TEXTAREA' || el.getAttribute('contenteditable') === 'true')) || null;

        const coverCtrl = [...document.querySelectorAll('button, [role="button"], span, div')].find((el) => {
          if (!isVisible(el)) return false;
          const t = (el.innerText || el.textContent || '').trim();
          return t === '编辑封面' || t === '选择封面' || t === '设置封面';
        }) || document.querySelector('[class*="cover-"] img, [class*="cover"]');

        // Detect an explicit draft-save button ONLY if it clearly saves draft and does NOT publish
        const draftBtn = [...document.querySelectorAll('button, [role="button"]')].find((b) => {
          if (!isVisible(b)) return false;
          const t = (b.innerText || b.textContent || '').replace(/\\s+/g, '').trim();
          return (t === '存草稿' || t === '保存草稿' || t === '存为草稿') && !t.includes('发布');
        }) || null;

        const publishBtn = [...document.querySelectorAll('button, [role="button"]')].reverse().find((b) => {
          if (!isVisible(b)) return false;
          const t = (b.innerText || b.textContent || '').replace(/\\s+/g, '').trim();
          return t === '发布' || t === '发布作品';
        }) || null;
        const publishButtonEnabled = Boolean(
          publishBtn && !publishBtn.disabled && publishBtn.getAttribute('aria-disabled') !== 'true'
        );

        const mediaPreview = [...document.querySelectorAll('video')].find(isVisible) || null;
        // Only the upload card's status/progress or a visible status message is authoritative.
        // Help, text fields, and static controls elsewhere often mention uploading.
        const eligibleStatus = el => isVisible(el) && el !== descEl && !descEl?.contains?.(el) &&
          !el.closest?.('[contenteditable], textarea, input, button, [role="button"], nav, header, aside, [hidden], [aria-hidden="true"], [inert], [class*="cover-modal"], [class*="cover-upload"], [class*="cover-editor"]');
        const statusElements = [...document.querySelectorAll(
          '[role="status"], [role="alert"], .semi-toast-content, .semi-notification-notice, .status-msg, [class*="upload"] [class*="status"], [class*="long-card"] [class*="status"]'
        )].filter(eligibleStatus);
        const labelFor = el => (el.innerText || el.textContent || '').trim().replace(/[\\s.!！。…]+/g, '');
        const labels = statusElements.map(labelFor);
        const progressVisible = [...document.querySelectorAll(
          'progress, [role="progressbar"], .semi-progress, [class*="upload"] [class*="progress"], [class*="long-card"] [class*="progress"]'
        )].some(el => eligibleStatus(el) && (
          el.hasAttribute?.('aria-valuenow') || el.tagName === 'PROGRESS' ||
          /^\\d{1,3}%$/.test((el.innerText || el.textContent || '').trim())
        ));
        const failedSignal = labels.some(label => /^(?:视频)?上传(?:失败|错误)(?:请重试)?$/.test(label));
        const activeSignal = progressVisible || labels.some(label =>
          /^(?:视频)?(?:正在上传|上传中|转码中|正在转码|处理中|正在处理)(?:\\d{1,3}%)?$/.test(label));
        const pageVisible = typeof document.visibilityState !== 'string' || document.visibilityState === 'visible';
        const completionSignal = pageVisible && labels.some(label => /^(?:视频)?上传(?:完成|成功)$/.test(label));
        const uploadState = failedSignal ? 'failed' : activeSignal ? 'uploading' : completionSignal ? 'completed' : 'idle';
        const hasVideoScopedUploadCompletion = uploadState === 'completed' && statusElements.some(el => {
          const label = labelFor(el);
          if (/^视频上传(?:完成|成功)$/.test(label)) return true;
          if (!/^上传(?:完成|成功)$/.test(label)) return false;
          const scope = el.closest?.('[class*="video-upload"], [class*="upload-video"], [class*="long-card"]');
          return Boolean(scope && mediaPreview && scope.contains?.(mediaPreview));
        });
        const videoSource = String(mediaPreview?.currentSrc || mediaPreview?.getAttribute('src') ||
          mediaPreview?.querySelector?.('source[src]')?.getAttribute('src') || '');
        const hasVideoSource = Boolean(videoSource);
        let mediaSourceIdentity = null;
        if (mediaPreview && hasVideoSource) {
          const slot = Symbol.for('gaochuang.douyin.currentMediaSource');
          if (mediaPreview[slot]?.source !== videoSource) {
            mediaPreview[slot] = { source: videoSource, identity: Math.random().toString(36).slice(2) };
          }
          mediaSourceIdentity = mediaPreview[slot].identity;
        }

        // HTTPS/playability only show the browser has a remote resource. They do not prove a
        // platform terminal acknowledgment or that the current resource is the selected file.
        let hasRemotelyPlayablePreview = false;
        try {
          const source = mediaPreview?.currentSrc && new URL(mediaPreview.currentSrc);
          hasRemotelyPlayablePreview = Boolean(pageVisible && source?.protocol === 'https:' &&
            mediaPreview.readyState >= 3 && Number.isFinite(mediaPreview.duration) && mediaPreview.duration > 0);
        } catch {}

        const descText = descEl
          ? String(descEl.tagName === 'TEXTAREA' ? descEl.value || '' : descEl.innerText || descEl.textContent || '')
          : '';
        const tags = [...descText.matchAll(/#([^#\\s]+)/g)].map((m) => m[1]).filter(Boolean);

        let state = 'unknown';
        if (accessLimited || manualVerificationRequired) state = 'unknown';
        else if (loginHit) state = 'login_required';
        else if (href.includes('/content/manage')) state = 'draftbox';
        else if ((videoInput && usable(videoInput)) || descEl) state = 'editor_ready';

        return {
          url: href,
          state,
          hasVideoInput: Boolean(videoInput && usable(videoInput)),
          hasSelectedVideo: Boolean(videoInput?.files?.length),
          documentEpochMs: typeof performance !== 'undefined' ? performance.timeOrigin : undefined,
          accessLimited,
          hasUploadButton: Boolean(uploadBtn),
          hasTitleInput: Boolean(titleEl),
          hasDescriptionEditor: Boolean(descEl),
          hasCoverControl: Boolean(coverCtrl),
          hasDraftButton: Boolean(draftBtn),
          draftButtonLabel: draftBtn ? (draftBtn.innerText || draftBtn.textContent || '').trim() : '',
          uploadState,
          hasMediaPreview: Boolean(mediaPreview),
          hasRemotelyPlayablePreview,
          hasVideoSource,
          mediaSourceIdentity,
          hasVideoScopedUploadCompletion,
          hasScopedUploadProgress: progressVisible,
          pageVisible,
          publishButtonEnabled,
          manualVerificationRequired,
          titleValue: titleEl ? String(titleEl.value || '') : '',
          descriptionText: descText,
          tags,
          warnings: []
        };
      })()`,
      true
    )) as DouyinSnapshot;
    const page = new URL(snap.url);
    if (!isDouyinEditorUrl(snap.url)) {
      if (snap.state === 'editor_ready' || (snap.state === 'draftbox' &&
          (page.origin !== 'https://creator.douyin.com' || page.pathname !== '/creator-micro/content/manage'))) snap.state = 'unknown';
      snap.hasVideoInput = snap.hasDescriptionEditor = snap.hasTitleInput = snap.hasDraftButton = false;
      snap.hasSelectedVideo = false;
    }
    return snap;
  } catch {
    return {
      url,
      state: 'loading',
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
      warnings: []
    };
  }
}

// Short-lived in-process receipt for an immediate read-only recheck after the toast disappears.
// A source token is generated in the live document and never persisted or exposed by this check.
const recentDouyinVideoReceipts = new Map<string, { url: string; epoch: number; expiresAt: number }>();

function rememberDouyinVideoReceipt(page: DouyinSnapshot) {
  if (!page.mediaSourceIdentity || page.documentEpochMs === undefined || page.pageVisible === false ||
      !page.hasMediaPreview || !page.hasVideoSource) return;
  for (const [key, value] of recentDouyinVideoReceipts) {
    if (value.expiresAt <= Date.now()) recentDouyinVideoReceipts.delete(key);
  }
  if (recentDouyinVideoReceipts.size >= 16) {
    const oldest = recentDouyinVideoReceipts.keys().next().value;
    if (oldest !== undefined) recentDouyinVideoReceipts.delete(oldest);
  }
  recentDouyinVideoReceipts.set(page.mediaSourceIdentity, {
    url: page.url, epoch: page.documentEpochMs, expiresAt: Date.now() + 35_000
  });
}

function hasRecentDouyinVideoReceipt(page: DouyinSnapshot): boolean {
  const token = page.mediaSourceIdentity;
  if (!token) return false;
  const receipt = recentDouyinVideoReceipts.get(token);
  if (!receipt) return false;
  if (receipt.expiresAt <= Date.now() || receipt.url !== page.url || receipt.epoch !== page.documentEpochMs ||
      page.pageVisible === false || page.state !== 'editor_ready' || page.manualVerificationRequired || page.accessLimited ||
      page.hasSelectedVideo || page.uploadState === 'uploading' || page.uploadState === 'failed' ||
      !page.hasMediaPreview || !page.hasVideoSource) {
    recentDouyinVideoReceipts.delete(token);
    return false;
  }
  return true;
}

/** Read the current official video editor only; never reselect, navigate, save, or publish. */
export async function checkDouyinVideoUpload(wc: AdapterWebContentsLike): Promise<AdapterResult> {
  const snap = await snapshotDouyinDom(wc);
  const recentReceipt = hasRecentDouyinVideoReceipt(snap);
  const result = (status: string, message: string, ok = false): AdapterResult => ({
    ok, platform: 'douyin', status, message
  });
  if (snap.accessLimited) return result('access_limited', '抖音提示访问或操作频繁，请先按页面提示处理。未操作网页。');
  if (snap.manualVerificationRequired) return result('manual_verification_required', '页面要求本人完成安全验证。未操作网页。');
  if (snap.state === 'login_required') return result('login_required', '请先在右侧抖音卡片登录，再核对。');
  if (!isDouyinNewVideoStageUrl(snap.url) || snap.state !== 'editor_ready' || snap.pageVisible === false) {
    return result('editor_not_ready', '请保持抖音新视频编辑页可见并等待页面就绪，再核对。');
  }
  if (snap.uploadState === 'failed') return result('upload_failed', '页面提示视频上传失败。没有再次选择文件。');
  if (snap.uploadState === 'uploading') return result('upload_in_progress', '当前视频仍在上传或处理中。可以稍后核对，无需重新选文件。');
  if (snap.uploadState === 'completed' && snap.hasMediaPreview && snap.hasVideoSource && snap.hasVideoScopedUploadCompletion) {
    return result('upload_complete', '当前页有视频预览和明确的上传完成提示。只读取了页面，没有保存或发布。', true);
  }
  if (recentReceipt) {
    return result('upload_complete', '刚才已核实当前页同一视频的上传成功提示，视频来源仍一致。只读取了页面，没有保存或发布。', true);
  }
  if (snap.hasRemotelyPlayablePreview) {
    return result('upload_remote_preview_unverified', '当前页已有可播放的远程预览，但未见明确的上传完成提示。请留在本页，不必重新选文件。');
  }
  return snap.hasMediaPreview
    ? result('upload_preview_only', '当前页已有视频预览，但尚无明确的上传完成提示。请留在本页，不必重新选文件。')
    : result('upload_unverified', '当前页未看到可核对的视频预览或上传完成提示。没有重新选文件。');
}

export async function inspectDouyinPage(wc: AdapterWebContentsLike): Promise<AdapterResult> {
  const snap = await snapshotDouyinDom(wc);
  if (snap.accessLimited) return douyinLimited(snap);
  return {
    ok: snap.state === 'editor_ready' || snap.state === 'draftbox',
    platform: 'douyin',
    status: snap.manualVerificationRequired ? 'manual_verification_required' : snap.state,
    message:
      snap.state === 'login_required'
        ? '抖音创作者中心当前需要登录，请在右侧抖音卡片自行扫码/验证登录（独立会话）。'
        : snap.manualVerificationRequired
          ? '抖音页面触发了安全验证，请先人工完成验证。'
          : snap.state === 'editor_ready'
            ? `抖音创作页就绪（视频上传控件:${snap.hasVideoInput ? '可用' : '未见'}，草稿按钮:${snap.hasDraftButton ? snap.draftButtonLabel : '未见'}）。`
            : snap.state === 'draftbox'
              ? '当前位于抖音作品/草稿管理页，打开目标草稿编辑页后可点击「核对重开页」。'
              : `抖音页面加载中或位于其他页（${snap.url}）。`,
    details: snap as unknown as Record<string, unknown>
  };
}

async function applyDouyinCover(
  wc: AdapterWebContentsLike,
  coverPath: string,
  options?: WebVideoFillOptions
): Promise<{ ok: boolean; error?: string }> {
  await dismissKnownOverlays(wc);
  const openRes = await guardedClickControl(wc, 'open_cover', {
    exactLabels: ['编辑封面', '选择封面', '设置封面'],
    selectors: ['[class*="cover-"] img', '[class*="cover"]']
  });
  if (!openRes.ok) {
    return { ok: false, error: openRes.error || '未找到抖音封面设置入口' };
  }

  const pollStep = Math.min(options?.pollIntervalMs ?? 500, 500);
  let modalReady = false;
  for (let i = 0; i < 16; i += 1) {
    const visible = (await wc.executeJavaScript(
      `Boolean(document.querySelector('div.dy-creator-content-modal, .semi-modal-content'))`,
      true
    )) as boolean;
    if (visible) {
      modalReady = true;
      break;
    }
    await pause(pollStep);
  }
  if (!modalReady) {
    return { ok: false, error: '抖音封面编辑弹窗未能打开' };
  }

  // Optional portrait cover tab
  await guardedClickControl(wc, 'select_cover_tab', {
    exactLabels: ['设置竖封面'],
    containerSelectors: ['div.dy-creator-content-modal', '.semi-modal-content']
  }).catch(() => null);

  const attached = await attachFileToInput(
    wc,
    [
      '.semi-modal-content .semi-upload input.semi-upload-hidden-input',
      'div.dy-creator-content-modal input[type="file"]',
      '.semi-modal-content input[type="file"]',
      'input[type="file"][accept*="image"]'
    ],
    [coverPath],
    options,
    true
  );
  if (!attached.ok) {
    return { ok: false, error: attached.error || '抖音封面文件注入失败' };
  }

  let finishClicked = false;
  for (let i = 0; i < 20; i += 1) {
    const res = await guardedClickControl(wc, 'confirm_cover', {
      exactLabels: ['完成'],
      containerSelectors: ['div.dy-creator-content-modal', '.semi-modal-content']
    });
    if (res.ok) {
      finishClicked = true;
      break;
    }
    await pause(pollStep);
  }
  if (!finishClicked) {
    return { ok: false, error: '抖音封面「完成」按钮未就绪或点击失败' };
  }

  await pause(Math.min(pollStep, 300));
  for (const label of ['仍然完成', '仍要完成', '确定', '确认', '继续']) {
    const extra = await guardedClickControl(wc, 'confirm_cover', { exactLabels: [label] });
    if (extra.ok) break;
  }

  for (let i = 0; i < 15; i += 1) {
    const stillOpen = (await wc.executeJavaScript(
      `(() => {
        const m = document.querySelector('div.dy-creator-content-modal, .semi-modal-content');
        if (!m) return false;
        const r = m.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(m).display !== 'none';
      })()`,
      true
    )) as boolean;
    if (!stillOpen) {
      return { ok: true };
    }
    await pause(pollStep);
  }

  return { ok: false, error: '抖音封面弹窗未正常关闭，封面状态未核实' };
}

export async function fillDouyinDraft(
  wc: AdapterWebContentsLike,
  draft: PlatformDraft,
  media: VideoDraftMedia,
  options?: WebVideoFillOptions
): Promise<AdapterResult> {
  const deliveryDraft = preparePlainTextDraftForPlatform('douyin', draft);
  const validation = validateDouyinDraft(deliveryDraft, media);
  if (!validation.valid || !media.videoPath) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'invalid_draft',
      message: validation.errors[0] || '抖音稿件校验未通过，请先补全标题或绑定本地视频。',
      details: { errors: validation.errors }
    };
  }
  if (!fs.existsSync(media.videoPath)) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'media_missing',
      message: `绑定的本地视频文件不存在：${media.videoPath}`,
      manualSteps: fallbackManualSteps('douyin')
    };
  }

  let snap = await snapshotDouyinDom(wc);
  if (snap.accessLimited) return douyinLimited(snap);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'douyin',
      status: 'login_required',
      message: '抖音尚未登录或登录已过期，本地稿件已保留。请在右侧抖音卡片登录后重试，或导出发布包到官方页发布。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'manual_verification_required',
      message: '抖音触发了安全验证，本地稿件已保留。请先在页面人工完成验证，或导出发布包。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }

  const pendingResult = (page: DouyinSnapshot, afterPageChange = false): AdapterResult => ({
    ok: false, platform: 'douyin', status: 'upload_pending',
    message: afterPageChange
      ? '抖音已切换页面且仍显示正在上传或处理。无法核实新编辑页是否属于本次任务，已保留网页，不会重复上传或自动填写；请等处理完成后在右侧核对。'
      : '抖音仍在上传或处理当前视频，标题/简介可能还未就绪。已保留网页和本地稿件，不会重复上传，也未发布；请等待页面完成后核对。',
    details: { uploadState: page.uploadState, hasMediaPreview: page.hasMediaPreview, publishTriggered: false }
  });

  // An existing page may contain a manually selected video or be a previous partial run.
  // Never replace media when the site does not prove the file matches our current attempt.
  const existingPageResult = (page: DouyinSnapshot): AdapterResult | null => {
    if (!isDouyinEditorUrl(page.url)) return null;
    if (page.uploadState === 'uploading') return pendingResult(page);
    if (page.uploadState === 'failed') return {
      ok: false, platform: 'douyin', status: 'upload_failed',
      message: '抖音页面提示上次上传失败。未自动重传，请先处理右侧已有任务。'
    };
    if (page.hasMediaPreview || page.hasSelectedVideo || page.uploadState === 'completed' ||
        page.titleValue?.trim() || page.descriptionText?.trim()) return {
      ok: false, platform: 'douyin', status: 'existing_page_draft',
      message: '抖音网页已有视频或文案，无法确认属于当前稿件。未替换文件、未覆盖文案，请在右侧核对。'
    };
    return null;
  };

  const existingBeforeNavigation = existingPageResult(snap);
  if (existingBeforeNavigation) return existingBeforeNavigation;

  if (!snap.hasVideoInput && !snap.hasDescriptionEditor && !snap.url.includes('/content/upload')) {
    await wc.loadURL(DOUYIN_UPLOAD_URL);
    const waitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
    for (let i = 0; i < 20; i += 1) {
      await pause(waitStep);
      snap = await snapshotDouyinDom(wc);
      if (snap.accessLimited || snap.state === 'login_required' || snap.manualVerificationRequired || snap.hasVideoInput || snap.hasDescriptionEditor) {
        break;
      }
    }
  }

  if (snap.accessLimited) return douyinLimited(snap);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'douyin',
      status: 'login_required',
      message: '打开抖音创作页时跳转到登录页，本地稿件已保留。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'manual_verification_required',
      message: '抖音页面要求安全验证，请先手动验证后再试或导出发布包。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }
  const existingBeforeAttach = existingPageResult(snap);
  if (existingBeforeAttach) return existingBeforeAttach;
  if (!snap.hasVideoInput) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'selector_not_found',
      message: '未找到抖音视频上传控件（页面可能已改版或内嵌环境受限），本地稿件已保留。请使用「导出发布包」并打开官方创作页。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }

  if (!isDouyinNewVideoStageUrl(snap.url)) return {
    ok: false, platform: 'douyin', status: 'existing_page_draft',
    message: '当前不是抖音新视频上传页，不会向旧作品编辑页选择视频或填入文案。'
  };
  const selectedPage = snap;
  const sameDocument = (page: DouyinSnapshot) =>
    isDouyinNewVideoStageUrl(page.url) && (selectedPage.documentEpochMs === undefined
      ? page.documentEpochMs === undefined && page.url === selectedPage.url
      : page.documentEpochMs === selectedPage.documentEpochMs);
  // A full platform handoff can keep transferring the video even though the old document
  // no longer proves that this new composer belongs to our attempt. Leave it untouched.
  const changed = (page: DouyinSnapshot): AdapterResult => {
    if (page.accessLimited) return douyinLimited(page);
    if (page.state === 'login_required' || page.manualVerificationRequired) return {
      ok: false, platform: 'douyin',
      status: page.state === 'login_required' ? 'login_required' : 'manual_verification_required',
      message: '抖音页面要求登录或人工验证，已停止填写并保留本地稿件。'
    };
    if (isDouyinNewVideoStageUrl(page.url)) {
      if (page.uploadState === 'uploading' || (page.uploadState === 'idle' && hasDouyinUploadActivity(page))) {
        return pendingResult(page, true);
      }
      if (page.uploadState === 'completed' && page.hasMediaPreview) return {
        ok: false, platform: 'douyin', status: 'existing_page_draft',
        message: '抖音切换了编辑页，右侧显示视频已上传，但无法核实是否属于本次选中的文件。已保留网页，未继续写入，请在右侧核对并手动填写。',
        details: { uploadState: page.uploadState, hasMediaPreview: true, publishTriggered: false }
      };
    }
    return {
      ok: false, platform: 'douyin', status: 'editor_changed',
      message: '抖音编辑页已离开或重新加载，未继续填入，请核对当前网页。'
    };
  };
  const filledFields: string[] = [];

  // Select the media once, then wait for both fields in this document.
  const vidAttached = await attachFileToInput(wc, DOUYIN_VIDEO_INPUT_SELECTORS, [media.videoPath], options, false);
  if (!vidAttached.ok) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'upload_control_not_found',
      message: vidAttached.error || '抖音视频上传控件注入失败，本地稿件已保留。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }

  const attemptUploadEvidence = createDouyinAttemptUploadEvidence();
  const startWaiting = Date.now();
  const shortDeadline = startWaiting + Math.max(1, Math.min(options?.uploadTimeoutMs ?? 10_000, 10_000));
  const progressDeadline = startWaiting + Math.max(1, options?.uploadTimeoutMs ?? 45_000);
  const editorWaitStep = Math.max(1, options?.pollIntervalMs ?? 750);
  let sawPendingUpload = false;
  for (;;) {
    snap = await snapshotDouyinDom(wc);
    attemptUploadEvidence.observe(snap, sameDocument(snap));
    if (snap.accessLimited) return douyinLimited(snap);
    if (snap.state === 'login_required' || snap.manualVerificationRequired) {
      return {
        ok: false,
        platform: 'douyin',
        status: snap.state === 'login_required' ? 'login_required' : 'manual_verification_required',
        message: '上传后触发登录或安全验证，本地稿件已保留。',
        manualSteps: fallbackManualSteps('douyin')
      };
    }
    // A transient failed snapshot while the same document paints does not prove navigation.
    const transientIdentity = (snap.state === 'loading' || snap.state === 'unknown') &&
      snap.documentEpochMs === undefined && isDouyinNewVideoStageUrl(snap.url);
    if (!transientIdentity && !sameDocument(snap)) return changed(snap);
    if (snap.uploadState === 'failed') return {
      ok: false, platform: 'douyin', status: 'upload_failed',
      message: '抖音页面报告视频上传失败，已保留页面和稿件，没有自动重传。'
    };
    sawPendingUpload ||= hasDouyinUploadActivity(snap);
    if (snap.hasTitleInput && snap.hasDescriptionEditor && sameDocument(snap) &&
        (snap.url === selectedPage.url || sawPendingUpload)) break;
    const deadline = sawPendingUpload ? progressDeadline : shortDeadline;
    if (Date.now() >= deadline) {
      return snap.uploadState === 'uploading' || (snap.uploadState === 'idle' && sawPendingUpload)
        ? pendingResult(snap)
        : {
            ok: false, platform: 'douyin', status: 'editor_not_found',
            message: snap.uploadState === 'completed'
              ? '抖音显示视频已上传，但没有找到完整、可填写的标题及简介；保留现有视频，请手动填写。'
              : '选择视频后未找到完整、可填写的抖音标题及简介，本地稿件已保留。',
            details: { uploadState: snap.uploadState, hasMediaPreview: snap.hasMediaPreview, publishTriggered: false }
          };
    }
    await pause(Math.min(editorWaitStep, Math.max(1, deadline - Date.now())));
  }
  filledFields.push('video');

  // 2. Fill title
  const titleRes = await fillStandardInput(wc, DOUYIN_TITLE_SELECTORS, deliveryDraft.title.trim(), '抖音标题');
  if (!titleRes.ok) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'field_fill_failed',
      message: `${titleRes.error}，本地稿件已保留。`,
      details: { filledFields },
      manualSteps: fallbackManualSteps('douyin')
    };
  }
  filledFields.push('title');

  const beforeDescription = await snapshotDouyinDom(wc);
  attemptUploadEvidence.observe(beforeDescription, sameDocument(beforeDescription));
  if (!sameDocument(beforeDescription) || beforeDescription.accessLimited ||
      beforeDescription.manualVerificationRequired || beforeDescription.state === 'login_required') return changed(beforeDescription);

  // 3. Fill description + tags
  const descRes = await fillRichTextEditorWithTags(
    wc,
    DOUYIN_DESC_SELECTORS,
    deliveryDraft.body.trim(),
    deliveryDraft.topics || [],
    options
  );
  if (!descRes.ok) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'field_fill_failed',
      message: `${descRes.error}，本地稿件已保留。`,
      details: { filledFields },
      manualSteps: fallbackManualSteps('douyin')
    };
  }
  if (deliveryDraft.body.trim()) filledFields.push('description');
  if ((deliveryDraft.topics || []).length > 0) filledFields.push('tags');

  // 4. Verify upload readiness (READ-ONLY — never clicks publish!)
  let sawVisibleRemotePreview = Boolean(snap.hasRemotelyPlayablePreview && snap.pageVisible !== false);
  const readyRes = await waitForUploadReadiness(wc, 'douyin', async editor => {
    const page = await snapshotDouyinDom(editor);
    if (sameDocument(page) && page.hasRemotelyPlayablePreview && page.pageVisible !== false) sawVisibleRemotePreview = true;
    const same = sameDocument(page);
    if (attemptUploadEvidence.observe(page, same)) return { ...page, uploadState: 'completed' };
    return page.uploadState === 'completed' ? { ...page, uploadState: 'idle' } : page;
  }, options);
  if (!sameDocument(readyRes.snapshot as DouyinSnapshot)) return changed(readyRes.snapshot as DouyinSnapshot);
  if (!readyRes.ok) {
    if (readyRes.status === 'upload_timeout' && readyRes.snapshot.uploadState === 'uploading') {
      return pendingResult(readyRes.snapshot as DouyinSnapshot);
    }
    if (readyRes.status === 'upload_timeout' && readyRes.snapshot.uploadState === 'idle' && sawVisibleRemotePreview) return {
      ok: false, platform: 'douyin', status: 'upload_remote_preview_unverified',
      message: (readyRes.snapshot as DouyinSnapshot).pageVisible === false
        ? '抖音此前显示可播放的远程预览，但核对时页面已不可见。未核实上传完成、未重新上传或发布；请恢复卡片后核对。'
        : '抖音已有可播放的远程视频预览，文案已写入，但未核实平台上传完成，不会重新上传或发布。请留在当前页面核对。',
      details: { filledFields: filledFields.filter(field => field !== 'video'), hasRemotelyPlayablePreview: true,
        videoUploadVerified: false, publishTriggered: false }
    };
    return {
      ok: false,
      platform: 'douyin',
      status: readyRes.status || 'upload_timeout',
      message: readyRes.error || '抖音视频上传状态核对未通过，未触发发布。',
      details: { filledFields, uploadState: readyRes.snapshot.uploadState },
      manualSteps: fallbackManualSteps('douyin')
    };
  }

  // 5. Optional cover upload
  let coverWarning: string | undefined;
  if (media.coverPath && fs.existsSync(media.coverPath)) {
    const coverRes = await applyDouyinCover(wc, media.coverPath, options);
    if (coverRes.ok) {
      filledFields.push('cover');
    } else {
      coverWarning = coverRes.error;
    }
  }

  const finalSnap = await snapshotDouyinDom(wc);
  if (finalSnap.accessLimited) return douyinLimited(finalSnap);
  if (!sameDocument(finalSnap)) return changed(finalSnap);
  const finalUploadReceipt = attemptUploadEvidence.observe(finalSnap, true);
  if (finalSnap.state !== 'editor_ready' || finalSnap.pageVisible === false ||
      !finalUploadReceipt || !finalSnap.hasMediaPreview) {
    return {
      ok: false, platform: 'douyin',
      status: finalSnap.manualVerificationRequired ? 'manual_verification_required' : finalSnap.state,
      message: '抖音编辑页状态已变化，请在卡片中核对。'
    };
  }
  rememberDouyinVideoReceipt(finalSnap);
  return {
    ok: true,
    platform: 'douyin',
    status: 'filled_awaiting_confirm',
    message: coverWarning
      ? `已填入抖音视频与文案（封面未自动应用：${coverWarning}），当前状态：已填入，待人工确认。请在官方页面核对后亲自发布。`
      : `已填入抖音表单（${filledFields.join(' / ')}）并核对上传完成，当前状态：已填入，待人工确认。未触发发布，请由作者在官方页面确认发布。`,
    details: {
      stage: 'filled_awaiting_confirm',
      filledFields,
      draftSupported: finalSnap.hasDraftButton,
      draftButtonLabel: finalSnap.draftButtonLabel,
      uploadState: 'completed',
      publishTriggered: false,
      ...(coverWarning ? { coverWarning } : {})
    }
  };
}

function douyinLimited(snap: WebVideoDomSnapshot): AdapterResult {
  return { ok: false, platform: 'douyin', status: 'access_limited', message: '抖音提示访问或操作频繁，已暂停操作。请按页面提示处理。', details: { ...snap } };
}

export async function saveDouyinDraft(
  wc: AdapterWebContentsLike,
  _draft: PlatformDraft,
  _media: VideoDraftMedia
): Promise<AdapterResult> {
  return saveWebVideoPlatformDraft(wc, 'douyin', snapshotDouyinDom);
}

export async function verifyDouyinReopenedDraft(
  wc: AdapterWebContentsLike,
  draft: PlatformDraft,
  _media: VideoDraftMedia
): Promise<AdapterResult> {
  const deliveryDraft = preparePlainTextDraftForPlatform('douyin', draft);
  return verifyReopenedWebVideoDraft(
    wc,
    'douyin',
    { title: deliveryDraft.title, body: deliveryDraft.body, tags: deliveryDraft.topics || [] },
    snapshotDouyinDom
  );
}

export const douyinVideoAdapter: WebVideoAdapter = {
  platform: 'douyin',
  uploadUrl: DOUYIN_UPLOAD_URL,
  draftBoxUrl: DOUYIN_DRAFTBOX_URL,
  snapshotDom: snapshotDouyinDom,
  inspectPage: inspectDouyinPage,
  fillDraft: fillDouyinDraft,
  saveDraft: saveDouyinDraft,
  verifyReopenedDraft: verifyDouyinReopenedDraft
};
