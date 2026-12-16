import fs from 'node:fs';
import type { AdapterResult, PlatformDraft, VideoDraftMedia } from '../../shared/types';
import { preparePlainTextDraftForPlatform } from '../../shared/markdown-plain';
import type {
  AdapterWebContentsLike,
  WebVideoDomSnapshot,
  WebVideoFillOptions
} from './video-adapter-contract';
import {
  attachFileToInput,
  dismissKnownOverlays,
  fillRichTextEditorWithTags,
  fillStandardInput,
  guardedClickControl,
  normalizeInlineText,
  pause
} from './video-web-common';

/**
 * 分支阶段共享类型尚未纳入 bilibili，借用既有结构但不复用其平台字面值，
 * 本文件可独立通过 tsc；集成端接入共享类型后只需替换这三处局部类型。
 */
export type BilibiliDraft = Omit<PlatformDraft, 'platform'>;
export interface BilibiliResult extends Omit<AdapterResult, 'platform'> {
  platform: 'bilibili';
}

export interface BilibiliDomSnapshot extends WebVideoDomSnapshot {
  hasTagInput: boolean;
  hasExplicitUploadReceipt?: boolean;
  tagValue: string;
  tagChips: string[];
}

export interface BilibiliAdapter {
  readonly platform: 'bilibili';
  readonly uploadUrl: string;
  readonly draftBoxUrl: string;
  snapshotDom(wc: AdapterWebContentsLike): Promise<BilibiliDomSnapshot>;
  inspectPage(wc: AdapterWebContentsLike): Promise<BilibiliResult>;
  fillDraft(
    wc: AdapterWebContentsLike,
    draft: BilibiliDraft,
    media: VideoDraftMedia,
    options?: WebVideoFillOptions
  ): Promise<BilibiliResult>;
  saveDraft(wc: AdapterWebContentsLike, draft: BilibiliDraft, media: VideoDraftMedia): Promise<BilibiliResult>;
  verifyReopenedDraft(
    wc: AdapterWebContentsLike,
    draft: BilibiliDraft,
    media: VideoDraftMedia
  ): Promise<BilibiliResult>;
}

/** 官方投稿页：WebFetch 实测返回标题「创作中心 - 哔哩哔哩弹幕视频网」与「账号未登录」。 */
export const BILIBILI_UPLOAD_URL = 'https://member.bilibili.com/platform/upload/video/frame';
/** 草稿箱候选入口：未取得登录后页面证据，仅供集成端打开，勿据此宣称已核实。 */
export const BILIBILI_DRAFTBOX_URL = 'https://member.bilibili.com/platform/upload-manager/video';
/** 所有 DOM 选择器均未取得登录后的真实页面证据，标记为模拟，待实测替换。 */
export const BILIBILI_SELECTOR_EVIDENCE = 'simulated' as const;
/** 分区、原创/转载声明和最终发布一律留给作者本人。 */
export const BILIBILI_MANUAL_FIELDS = ['分区', '原创/转载声明', '发布确认'] as const;
/** 本地保守上限，非官方页面实测规则，仅用于拦截明显越界。 */
export const BILIBILI_LOCAL_LIMITS = {
  maxTitleChars: 80,
  maxBodyChars: 2000,
  maxTags: 10,
  maxTagChars: 20
} as const;

const BILIBILI_VIDEO_INPUT_SELECTORS = [
  'input[type="file"][accept*="video"]',
  '.bili-uploader input[type="file"]',
  '[class*="upload"] input[type="file"]',
  'input[type="file"]'
] as const;

const BILIBILI_TITLE_SELECTORS = [
  'input[placeholder*="标题"]',
  'textarea[placeholder*="标题"]',
  '.video-title input',
  '[class*="title"] input[placeholder]'
] as const;

const BILIBILI_DESC_SELECTORS = [
  'textarea[placeholder*="简介"]',
  'div[contenteditable="true"][data-placeholder*="简介"]',
  '[contenteditable="true"][data-placeholder*="简介"]',
  '[contenteditable="true"][placeholder*="简介"]',
  '[contenteditable="true"][aria-label*="简介"]',
  '.video-desc [contenteditable="true"]',
  '.video-desc textarea',
  '[class*="desc"] [contenteditable="true"]',
  '[class*="desc"] textarea'
] as const;

const BILIBILI_TAG_SELECTORS = [
  'input[placeholder*="标签"]',
  'textarea[placeholder*="标签"]',
  '[class*="tag"] input[placeholder]'
] as const;

const BILIBILI_TAG_CHIP_SELECTORS =
  '.tag-list span, [class*="tag-list"] [class*="chip"], [class*="tag"] [class*="chip"]';

const BILIBILI_COVER_MODAL_SELECTORS = '.bili-cover-modal, .bili-cover-dialog, [class*="cover-modal"]';
const BILIBILI_COVER_INPUT_SELECTORS = [
  '.bili-cover-modal input[type="file"]',
  '[class*="cover-modal"] input[type="file"]',
  'input[type="file"][accept*="image"]'
] as const;

function stripTag(raw: string): string {
  return raw.replace(/^#+/, '').trim();
}

function sameTag(a: string, b: string): boolean {
  return stripTag(a).toLowerCase() === stripTag(b).toLowerCase();
}

function bilibiliManualSteps(reason?: string): string[] {
  return [
    `本地 B 站稿件已完整保留，未触发任何发布动作${reason ? `（${reason}）` : ''}`,
    `可点击「打开官方投稿页」进入 ${BILIBILI_UPLOAD_URL}（需作者自行登录）`,
    '可点击「导出发布包」取得视频、可选封面与 UTF-8 文案，在官方页手动上传；分区与原创/转载由作者本人确认'
  ];
}

export function validateBilibiliDraft(
  draft: Pick<BilibiliDraft, 'title' | 'body' | 'topics'>,
  media?: Partial<VideoDraftMedia>
): { valid: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const title = (draft.title ?? '').trim();
  const body = (draft.body ?? '').trim();
  const tags = Array.isArray(draft.topics) ? draft.topics : [];

  if (!title) errors.push('B 站视频标题不能为空');
  else if (Array.from(title).length > BILIBILI_LOCAL_LIMITS.maxTitleChars) {
    errors.push(`B 站标题超过本地保守上限 ${BILIBILI_LOCAL_LIMITS.maxTitleChars} 字`);
  }
  if (Array.from(body).length > BILIBILI_LOCAL_LIMITS.maxBodyChars) {
    errors.push(`B 站简介超过本地保守上限 ${BILIBILI_LOCAL_LIMITS.maxBodyChars} 字`);
  }
  if (tags.length > BILIBILI_LOCAL_LIMITS.maxTags) {
    errors.push(`B 站标签超过本地保守上限 ${BILIBILI_LOCAL_LIMITS.maxTags} 个`);
  }
  for (const tag of tags) {
    if (!stripTag(tag)) errors.push('B 站标签不能为空');
    else if (Array.from(stripTag(tag)).length > BILIBILI_LOCAL_LIMITS.maxTagChars) {
      errors.push(`标签「${stripTag(tag)}」超过本地保守上限 ${BILIBILI_LOCAL_LIMITS.maxTagChars} 字`);
    }
  }
  if (media && !media.videoPath) errors.push('请先为 B 站稿件绑定本地视频文件');
  if (media && !media.coverPath) warnings.push('未选择自定义封面，将由 B 站使用自动截取帧。');
  warnings.push('分区、原创/转载声明与最终发布需作者在官方页面人工确认。');
  return { valid: errors.length === 0, errors, warnings };
}

export async function snapshotBilibiliDom(wc: AdapterWebContentsLike): Promise<BilibiliDomSnapshot> {
  const url = wc.getURL() || '';
  const empty: BilibiliDomSnapshot = {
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
    hasTagInput: false,
    tagValue: '',
    tagChips: []
  };
  if (wc.isDestroyed()) return empty;

  try {
    return (await wc.executeJavaScript(
      `(() => {
        const href = location.href || '';
        const rawText = (document.body && document.body.innerText) ? document.body.innerText : '';
        const loginMarkers = ['账号未登录', '扫码登录', '密码登录', '短信登录', '立即登录', '二次校验'];
        const manualMarkers = ['安全验证', '身份验证', '拖动滑块', '输入验证码', '为确保是本人操作'];
        const loginHit = /passport\\.bilibili\\.com|\\/login(?:[/?#]|$)/i.test(href) ||
          loginMarkers.some((m) => rawText.includes(m));
        const manualVerificationRequired = manualMarkers.some((m) => rawText.includes(m));

        const isVisible = (el) => {
          if (!el || !el.isConnected) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        const hasForbiddenAncestor = (el) => {
          let cur = el;
          while (cur) {
            const tag = String(cur.tagName || '').toUpperCase();
            if (tag === 'ASIDE' || tag === 'NAV' || tag === 'HEADER') return true;
            const role = cur.getAttribute ? cur.getAttribute('role') : null;
            const modal = cur.getAttribute ? cur.getAttribute('aria-modal') : null;
            if (role === 'dialog' || modal === 'true') return true;
            cur = cur.parentElement;
          }
          return false;
        };

        const findFirstVisible = (selectors, guard) => {
          for (const sel of selectors) {
            const hit = [...document.querySelectorAll(sel)].find((el) => isVisible(el) && (!guard || guard(el)));
            if (hit) return hit;
          }
          return null;
        };

        const videoInput = findFirstVisible(${JSON.stringify(BILIBILI_VIDEO_INPUT_SELECTORS)});
        const uploadBtn = [...document.querySelectorAll('button, [role="button"]')].find((b) => {
          if (!isVisible(b)) return false;
          const t = (b.innerText || b.textContent || '').trim();
          return t === '上传视频' || t === '选择视频' || t.includes('上传视频');
        }) || null;
        const titleEl = findFirstVisible(${JSON.stringify(BILIBILI_TITLE_SELECTORS)}, (el) => !hasForbiddenAncestor(el));
        const tagInput = findFirstVisible(${JSON.stringify(BILIBILI_TAG_SELECTORS)}, (el) => !hasForbiddenAncestor(el));
        const descEl = findFirstVisible(${JSON.stringify(BILIBILI_DESC_SELECTORS)}, (el) => {
          if (hasForbiddenAncestor(el) || el === titleEl || el === tagInput) return false;
          const meta = [
            el.getAttribute ? el.getAttribute('placeholder') : '',
            el.getAttribute ? el.getAttribute('data-placeholder') : '',
            el.getAttribute ? el.getAttribute('aria-label') : ''
          ].filter(Boolean).join(' ');
          return !/标题|标签|搜索|评论|封面|活动/.test(meta);
        });
        const tagChips = [...document.querySelectorAll(${JSON.stringify(BILIBILI_TAG_CHIP_SELECTORS)})]
          .map((el) => (el.innerText || el.textContent || '').replace(/^#/, '').trim())
          .filter(Boolean);

        const coverCtrl = [...document.querySelectorAll('button, [role="button"], span, div')].find((el) => {
          if (!isVisible(el)) return false;
          const t = (el.innerText || el.textContent || '').trim();
          return t === '设置封面' || t === '选择封面' || t === '编辑封面';
        }) || document.querySelector('[class*="cover"] img, [class*="cover"]');

        const draftBtn = [...document.querySelectorAll('button, [role="button"]')].find((b) => {
          if (!isVisible(b)) return false;
          const t = (b.innerText || b.textContent || '').replace(/\\s+/g, '').trim();
          return (t === '存草稿' || t === '保存草稿' || t === '保存为草稿' || t === '暂存草稿') && !t.includes('发布');
        }) || null;

        const publishBtn = [...document.querySelectorAll('button, [role="button"]')].reverse().find((b) => {
          if (!isVisible(b)) return false;
          const t = (b.innerText || b.textContent || '').replace(/\\s+/g, '').trim();
          return t === '立即投稿' || t === '发布' || t === '投稿' || t === '发布视频' || t === '确认投稿';
        }) || null;
        const publishButtonEnabled = Boolean(
          publishBtn && !publishBtn.disabled && publishBtn.getAttribute('aria-disabled') !== 'true'
        );

        const mediaPreview = [...document.querySelectorAll('video, [class*="preview"] video, [class*="preview"] img')]
          .find(isVisible) || null;

        const receipt = [...document.querySelectorAll('span,div,p,[role="status"]')].some(e => {
          if (!isVisible(e)) return false;
          const label = (e.innerText || '').trim();
          return /^(?:视频)?上传(?:完成|成功)[。！!]?$/u.test(label);
        });
        let uploadState = 'idle';
        if (rawText.includes('上传失败') || rawText.includes('上传出错')) uploadState = 'failed';
        else if (rawText.includes('上传中') || rawText.includes('正在上传') || rawText.includes('转码中')) uploadState = 'uploading';
        else if (['上传完成', '上传成功', '重新上传', '更换视频'].some((m) => rawText.includes(m))) uploadState = 'completed';

        const readFieldText = (el) => {
          if (!el) return '';
          if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return String(el.value || '');
          return String(el.innerText || el.textContent || '');
        };
        const descText = readFieldText(descEl);
        const inlineTags = [...descText.matchAll(/#([^#\\s]+)/g)].map((m) => m[1]).filter(Boolean);
        const tags = [...new Set([...tagChips, ...inlineTags])];

        let state = 'unknown';
        if (loginHit) state = 'login_required';
        else if (href.includes('/upload-manager')) state = 'draftbox';
        else if (videoInput || uploadBtn || titleEl || descEl || tagInput) state = 'editor_ready';

        return {
          url: href,
          state,
          hasVideoInput: Boolean(videoInput),
          hasUploadButton: Boolean(uploadBtn),
          hasTitleInput: Boolean(titleEl),
          hasDescriptionEditor: Boolean(descEl),
          hasCoverControl: Boolean(coverCtrl),
          hasDraftButton: Boolean(draftBtn),
          draftButtonLabel: draftBtn ? (draftBtn.innerText || draftBtn.textContent || '').trim() : '',
          uploadState,
          hasMediaPreview: Boolean(mediaPreview),
          hasExplicitUploadReceipt: receipt,
          publishButtonEnabled,
          manualVerificationRequired,
          titleValue: readFieldText(titleEl),
          descriptionText: descText,
          tags,
          warnings: [],
          hasTagInput: Boolean(tagInput),
          tagValue: tagInput ? String(tagInput.value || '') : '',
          tagChips
        };
      })()`,
      true
    )) as BilibiliDomSnapshot;
  } catch {
    return { ...empty, state: 'loading' };
  }
}

export async function inspectBilibiliPage(wc: AdapterWebContentsLike): Promise<BilibiliResult> {
  const snap = await snapshotBilibiliDom(wc);
  return {
    ok: snap.state === 'editor_ready' || snap.state === 'draftbox',
    platform: 'bilibili',
    status: snap.state,
    message:
      snap.state === 'login_required'
        ? 'B 站创作中心需要登录，请在独立会话中由作者本人扫码/密码登录（稿窗不代登录）。'
        : snap.manualVerificationRequired
          ? 'B 站触发了安全验证，请停在页面由作者人工完成验证；本地稿件已保留。'
          : snap.state === 'editor_ready'
            ? `B 站投稿页就绪（视频控件:${snap.hasVideoInput ? '可用' : '未见'}，标签控件:${snap.hasTagInput ? '可用' : '未见'}，草稿按钮:${snap.hasDraftButton ? snap.draftButtonLabel : '未见'}）；选择器证据：模拟，待实测。`
            : snap.state === 'draftbox'
              ? '当前位于 B 站稿件管理候选页，请打开目标草稿编辑页后再点「核对重开页」。'
              : `B 站页面加载中或位于其他页（${snap.url}）。`,
    details: { ...snap, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE }
  };
}

async function waitForBilibiliUploadReadiness(
  wc: AdapterWebContentsLike,
  snapshotFn: (wc: AdapterWebContentsLike) => Promise<BilibiliDomSnapshot>,
  options?: WebVideoFillOptions
): Promise<{ ok: boolean; status?: string; snapshot: BilibiliDomSnapshot; error?: string }> {
  const timeoutMs = options?.uploadTimeoutMs ?? 120_000;
  const pollIntervalMs = options?.pollIntervalMs ?? 1500;
  const requiredStable = options?.requiredStablePolls ?? 2;
  const deadline = Date.now() + timeoutMs;
  let stable = 0;
  let snap = await snapshotFn(wc);

  while (Date.now() <= deadline) {
    snap = await snapshotFn(wc);
    if (snap.state === 'login_required') {
      return { ok: false, status: 'login_required', snapshot: snap, error: 'B 站登录态失效，本地稿件已保留。' };
    }
    if (snap.manualVerificationRequired) {
      return {
        ok: false,
        status: 'manual_verification_required',
        snapshot: snap,
        error: 'B 站要求人工安全验证，稿窗不绕过，本地稿件已保留。'
      };
    }
    if (snap.uploadState === 'failed') {
      return { ok: false, status: 'upload_failed', snapshot: snap, error: 'B 站页面提示视频上传失败，未触发任何发布动作。' };
    }
    const ready =
      snap.uploadState === 'completed' && (snap.hasExplicitUploadReceipt === true || (snap.hasMediaPreview && snap.publishButtonEnabled));
    stable = ready ? stable + 1 : 0;
    if (stable >= requiredStable) return { ok: true, snapshot: snap };
    await pause(pollIntervalMs);
  }

  if (snap.uploadState === 'uploading') {
    return {
      ok: false,
      status: 'upload_in_progress',
      snapshot: snap,
      error: 'B 站视频仍在上传中，尚未出现完成回执，未触发任何发布动作；请稍后重试或导出发布包。'
    };
  }
  return {
    ok: false,
    status: 'upload_timeout',
    snapshot: snap,
    error: '未能确认 B 站已完成视频上传；这不等于上传失败。请在工作卡片查看上传进度，未触发发布。'
  };
}

async function fillBilibiliTags(
  wc: AdapterWebContentsLike,
  tags: readonly string[],
  options?: WebVideoFillOptions
): Promise<{ ok: boolean; readback?: string; error?: string }> {
  const clean = tags.map(stripTag).filter(Boolean);
  if (clean.length === 0) return { ok: true, readback: '' };

  const focused = (await wc.executeJavaScript(
    `(() => {
      const selectors = ${JSON.stringify([...BILIBILI_TAG_SELECTORS])};
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const input = [...document.querySelectorAll(selectors.join(', '))].find(isVisible) || null;
      if (!input) return false;
      input.focus();
      window.__gcBiliTagInput = input;
      return true;
    })()`,
    true
  )) as boolean;
  if (!focused) return { ok: false, error: '未找到可见的 B 站标签输入框' };

  for (const tag of clean) {
    const setRes = await fillStandardInput(wc, BILIBILI_TAG_SELECTORS, tag, 'B 站标签输入框');
    if (!setRes.ok) return { ok: false, error: setRes.error };
    if (options?.pressKey) {
      await options.pressKey('Enter').catch(() => null);
    } else {
      await wc.executeJavaScript(
        `(() => {
          const el = window.__gcBiliTagInput;
          if (!el || !el.isConnected) return false;
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
          return true;
        })()`,
        true
      );
    }
  }

  const readback = (await wc.executeJavaScript(
    `(() => {
      const input = window.__gcBiliTagInput;
      const chips = [...document.querySelectorAll(${JSON.stringify(BILIBILI_TAG_CHIP_SELECTORS)})]
        .map((el) => (el.innerText || el.textContent || '').replace(/^#/, '').trim())
        .filter(Boolean);
      window.__gcBiliTagInput = null;
      return { chips, value: input ? String(input.value || '') : '' };
    })()`,
    true
  )) as { chips?: string[]; value?: string };

  const chips = readback?.chips ?? [];
  const value = normalizeInlineText(readback?.value ?? '');
  for (const tag of clean) {
    const inChips = chips.some((chip) => sameTag(chip, tag));
    const inValue = value.split(/[,，\s]+/).some((part) => sameTag(part, tag));
    if (!inChips && !inValue) return { ok: false, error: `标签「${tag}」回读校验未命中`, readback: JSON.stringify(readback) };
  }
  return { ok: true, readback: JSON.stringify(readback) };
}

async function applyBilibiliCover(
  wc: AdapterWebContentsLike,
  coverPath: string,
  options?: WebVideoFillOptions
): Promise<{ ok: boolean; error?: string }> {
  await dismissKnownOverlays(wc);
  const opened = await guardedClickControl(wc, 'open_cover', {
    selectors: ['[class*="cover"] img', '[class*="cover"]'],
    exactLabels: ['设置封面', '选择封面', '编辑封面']
  });
  if (!opened.ok) return { ok: false, error: opened.error || '未找到 B 站封面设置入口' };

  const pollStep = Math.min(options?.pollIntervalMs ?? 500, 500);
  let modalReady = false;
  for (let i = 0; i < 16; i += 1) {
    const visible = (await wc.executeJavaScript(
      `Boolean(document.querySelector(${JSON.stringify(BILIBILI_COVER_MODAL_SELECTORS)}))`,
      true
    )) as boolean;
    if (visible) {
      modalReady = true;
      break;
    }
    await pause(pollStep);
  }
  if (!modalReady) return { ok: false, error: 'B 站封面弹窗未打开' };

  const attached = await attachFileToInput(wc, BILIBILI_COVER_INPUT_SELECTORS, [coverPath], options, true);
  if (!attached.ok) return { ok: false, error: attached.error || 'B 站封面文件注入失败' };

  let confirmed = false;
  for (let i = 0; i < 16; i += 1) {
    const res = await guardedClickControl(wc, 'confirm_cover', {
      exactLabels: ['确定', '确认', '完成'],
      containerSelectors: [BILIBILI_COVER_MODAL_SELECTORS]
    });
    if (res.ok) {
      confirmed = true;
      break;
    }
    await pause(pollStep);
  }
  if (!confirmed) return { ok: false, error: 'B 站封面弹窗确认按钮未就绪或点击失败' };

  for (let i = 0; i < 15; i += 1) {
    const stillOpen = (await wc.executeJavaScript(
      `(() => {
        const m = document.querySelector(${JSON.stringify(BILIBILI_COVER_MODAL_SELECTORS)});
        if (!m) return false;
        const r = m.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(m).display !== 'none';
      })()`,
      true
    )) as boolean;
    if (!stillOpen) return { ok: true };
    await pause(pollStep);
  }
  return { ok: false, error: 'B 站封面弹窗未关闭，封面状态未核实' };
}

export async function fillBilibiliDraft(
  wc: AdapterWebContentsLike,
  draft: BilibiliDraft,
  media: VideoDraftMedia,
  options?: WebVideoFillOptions
): Promise<BilibiliResult> {
  const deliveryDraft = preparePlainTextDraftForPlatform('bilibili', draft);
  const validation = validateBilibiliDraft(deliveryDraft, media);
  if (!validation.valid || !media.videoPath) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'invalid_draft',
      message: validation.errors[0] || 'B 站稿件校验未通过，本地稿件已保留。',
      details: { errors: validation.errors, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE },
      manualSteps: bilibiliManualSteps('本地稿件校验失败')
    };
  }
  if (!fs.existsSync(media.videoPath)) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'media_missing',
      message: `绑定的本地视频文件不存在：${media.videoPath}`,
      manualSteps: bilibiliManualSteps('视频文件缺失')
    };
  }

  let snap = await snapshotBilibiliDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'login_required',
      message: 'B 站尚未登录或登录已过期，本地稿件已保留。请作者本人登录后重试，或导出发布包。',
      manualSteps: bilibiliManualSteps('登录受限')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'manual_verification_required',
      message: 'B 站触发安全/二次验证，已停在人工确认，本地稿件已保留。',
      manualSteps: bilibiliManualSteps('人工验证')
    };
  }

  if (!snap.hasVideoInput && !snap.hasTitleInput && !snap.hasDescriptionEditor && !snap.hasTagInput) {
    await wc.loadURL(BILIBILI_UPLOAD_URL);
    const waitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
    for (let i = 0; i < 20; i += 1) {
      await pause(waitStep);
      snap = await snapshotBilibiliDom(wc);
      if (
        snap.state === 'login_required' ||
        snap.manualVerificationRequired ||
        snap.hasVideoInput ||
        snap.hasTitleInput ||
        snap.hasDescriptionEditor ||
        snap.hasTagInput
      ) {
        break;
      }
    }
  }

  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'login_required',
      message: '打开 B 站官方投稿页后跳转到登录页，本地稿件已保留。',
      manualSteps: bilibiliManualSteps('跳转登录页')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'manual_verification_required',
      message: 'B 站投稿页要求人工确认，已停下，本地稿件已保留。',
      manualSteps: bilibiliManualSteps('人工确认')
    };
  }
  if (!snap.hasVideoInput && !snap.hasTitleInput && !snap.hasDescriptionEditor && !snap.hasTagInput) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'selector_not_found',
      message: '未识别到 B 站投稿页的上传或表单控件（页面改版、未登录或内嵌受限），本地稿件已保留。请打开官方投稿页或导出发布包。',
      manualSteps: bilibiliManualSteps('入口不可确认')
    };
  }

  const filledFields: string[] = [];
  if (snap.hasVideoInput) {
    const attached = await attachFileToInput(wc, BILIBILI_VIDEO_INPUT_SELECTORS, [media.videoPath], options, false);
    if (!attached.ok) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'upload_control_not_found',
        message: `${attached.error || 'B 站视频控件注入失败'}，本地稿件已保留。`,
        details: { filledFields, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE },
        manualSteps: bilibiliManualSteps('上传控件未命中')
      };
    }
    filledFields.push('video');
  } else {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'upload_control_not_found',
      message: '未识别到 B 站本地视频上传控件，本地稿件已保留。',
      manualSteps: bilibiliManualSteps('上传控件缺失')
    };
  }

  const editorWaitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
  for (let i = 0; i < 25; i += 1) {
    snap = await snapshotBilibiliDom(wc);
    if (
      (snap.hasTitleInput && snap.hasDescriptionEditor) ||
      snap.state === 'login_required' ||
      snap.manualVerificationRequired ||
      snap.uploadState === 'failed'
    ) {
      break;
    }
    await pause(editorWaitStep);
  }

  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'login_required',
      message: '上传后 B 站登录态失效，本地稿件已保留。',
      manualSteps: bilibiliManualSteps('上传后登录失效')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'manual_verification_required',
      message: '上传后 B 站要求人工验证，已停在人工确认，本地稿件已保留。',
      manualSteps: bilibiliManualSteps('上传后人工确认')
    };
  }
  if (snap.uploadState === 'failed') {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'upload_failed',
      message: 'B 站页面提示视频上传失败，未填入后续字段、未触发发布，本地稿件已保留。',
      details: { filledFields, uploadState: snap.uploadState },
      manualSteps: bilibiliManualSteps('上传失败')
    };
  }
  if (!snap.hasTitleInput || !snap.hasDescriptionEditor) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'editor_not_found',
      message: `选择视频后未定位到完整的 B 站${[!snap.hasTitleInput ? '标题框' : '', !snap.hasDescriptionEditor ? '真实可见简介框' : ''].filter(Boolean).join('或')}，本地稿件和已选媒体已保留。`,
      details: {
        hasTitleInput: snap.hasTitleInput,
        hasDescriptionEditor: snap.hasDescriptionEditor,
        hasTagInput: snap.hasTagInput,
        selectorEvidence: BILIBILI_SELECTOR_EVIDENCE
      },
      manualSteps: bilibiliManualSteps('表单字段不完整')
    };
  }

  const title = deliveryDraft.title.trim();
  if (snap.hasTitleInput) {
    const titleRes = await fillStandardInput(wc, BILIBILI_TITLE_SELECTORS, title, 'B 站标题');
    if (!titleRes.ok) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'field_fill_failed',
        message: `${titleRes.error}，本地稿件已保留。`,
        details: { filledFields, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE },
        manualSteps: bilibiliManualSteps('标题填入失败')
      };
    }
    filledFields.push('title');
  }

  const hadTagInput = snap.hasTagInput;
  const expectedBody = deliveryDraft.body.trim();
  const topics = (draft.topics ?? []).map(stripTag).filter(Boolean);
  if (snap.hasDescriptionEditor) {
    const descRes = await fillRichTextEditorWithTags(
      wc,
      BILIBILI_DESC_SELECTORS,
      expectedBody,
      hadTagInput ? [] : topics,
      options
    );
    if (!descRes.ok) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'field_fill_failed',
        message: `${descRes.error}，本地稿件已保留。`,
        details: { filledFields, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE },
        manualSteps: bilibiliManualSteps('简介填入失败')
      };
    }
    if (expectedBody) filledFields.push('description');
    if (!hadTagInput && topics.length > 0) filledFields.push('tags');
  }

  if (hadTagInput && topics.length > 0) {
    const tagsRes = await fillBilibiliTags(wc, topics, options);
    if (!tagsRes.ok) {
      return {
        ok: false,
        platform: 'bilibili',
        status: 'field_verify_failed',
        message: `${tagsRes.error}，本地稿件已保留。`,
        details: { filledFields, tagsReadback: tagsRes.readback, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE },
        manualSteps: bilibiliManualSteps('标签回读失败')
      };
    }
    filledFields.push('tags');
  }

  await dismissKnownOverlays(wc);
  const ready = await waitForBilibiliUploadReadiness(wc, snapshotBilibiliDom, options);
  if (!ready.ok) {
    return {
      ok: false,
      platform: 'bilibili',
      status: ready.status || 'upload_timeout',
      message: `${ready.error || '上传状态未核实'}`,
      details: {
        filledFields,
        uploadState: ready.snapshot.uploadState,
        selectorEvidence: BILIBILI_SELECTOR_EVIDENCE
      },
      manualSteps: bilibiliManualSteps(ready.status)
    };
  }

  let coverWarning: string | undefined;
  if (media.coverPath && fs.existsSync(media.coverPath)) {
    const coverRes = await applyBilibiliCover(wc, media.coverPath, options);
    if (coverRes.ok) filledFields.push('cover');
    else coverWarning = coverRes.error;
  }

  const finalSnap = await snapshotBilibiliDom(wc);
  if (finalSnap.state === 'login_required') {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'login_required',
      message: '上传或封面处理后 B 站登录态失效，未确认填稿成功；本地稿件和已选媒体已保留。',
      details: { filledFields, localPreserved: true, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE },
      manualSteps: bilibiliManualSteps('最终核对时登录失效')
    };
  }
  if (finalSnap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'manual_verification_required',
      message: '上传或封面处理后 B 站要求人工确认，未确认填稿成功；本地稿件和已选媒体已保留。',
      details: { filledFields, localPreserved: true, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE },
      manualSteps: bilibiliManualSteps('最终核对时触发人工确认')
    };
  }
  if (finalSnap.uploadState === 'failed') {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'upload_failed',
      message: '最终回读发现 B 站视频上传失败，未确认填稿成功；本地稿件和已选媒体已保留。',
      details: { filledFields, uploadState: finalSnap.uploadState, localPreserved: true },
      manualSteps: bilibiliManualSteps('最终核对时上传失败')
    };
  }

  const uploadConfirmed =
    finalSnap.uploadState === 'completed' &&
    (finalSnap.hasExplicitUploadReceipt === true || (finalSnap.hasMediaPreview && finalSnap.publishButtonEnabled));
  const titleMatch =
    finalSnap.hasTitleInput &&
    normalizeInlineText(finalSnap.titleValue) === normalizeInlineText(title);

  const normalizedExpectedBody = normalizeInlineText(expectedBody);
  const actualDescInline = normalizeInlineText(finalSnap.descriptionText);
  const actualDescWithoutTags = (() => {
    if (hadTagInput || topics.length === 0) return actualDescInline;
    const words = actualDescInline ? actualDescInline.split(' ') : [];
    const allowedTags = new Set(topics.map((tag) => `#${tag.toLowerCase()}`));
    while (words.length > 0 && words.join(' ') !== normalizedExpectedBody && allowedTags.has((words.at(-1) ?? '').toLowerCase())) {
      words.pop();
    }
    return words.join(' ');
  })();
  const expectedLines = expectedBody
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => normalizeInlineText(line))
    .filter(Boolean);
  let cursor = 0;
  let allLinesInOrder = true;
  for (const line of expectedLines) {
    const idx = actualDescWithoutTags.indexOf(line, cursor);
    if (idx < 0) {
      allLinesInOrder = false;
      break;
    }
    cursor = idx + line.length;
  }
  const descMatch =
    finalSnap.hasDescriptionEditor &&
    (!normalizedExpectedBody || (actualDescWithoutTags === normalizedExpectedBody && allLinesInOrder));

  const visibleTagSet = new Set([...finalSnap.tags, ...finalSnap.tagChips].map((t) => stripTag(t).toLowerCase()));
  const tagInputSet = new Set(
    normalizeInlineText(finalSnap.tagValue)
      .split(/[,，\s]+/)
      .map((t) => stripTag(t).toLowerCase())
      .filter(Boolean)
  );
  const missingTags = topics.filter((tag) => {
    const key = tag.toLowerCase();
    return hadTagInput
      ? !visibleTagSet.has(key) && !tagInputSet.has(key)
      : !visibleTagSet.has(key) && !actualDescInline.toLowerCase().includes(`#${key}`);
  });
  const tagFieldLost = hadTagInput && topics.length > 0 && !finalSnap.hasTagInput && missingTags.length > 0;

  const mismatches: string[] = [];
  if (finalSnap.state !== 'editor_ready') mismatches.push('页面已离开或重建非编辑态');
  if (!finalSnap.hasTitleInput) mismatches.push('标题框已消失');
  else if (!titleMatch) mismatches.push('最终标题回读与原稿不一致');
  if (!finalSnap.hasDescriptionEditor) mismatches.push('真实可见简介框已消失');
  else if (!descMatch) mismatches.push('最终简介回读不完整或被截断');
  if (tagFieldLost) mismatches.push('标签框已消失');
  else if (missingTags.length > 0) mismatches.push(`缺少标签 ${missingTags.map((t) => `#${t}`).join(' ')}`);
  if (!uploadConfirmed) mismatches.push('当前页缺少视频上传完成回执');

  if (mismatches.length > 0) {
    const failureStatus =
      finalSnap.state !== 'editor_ready' || !finalSnap.hasTitleInput || !finalSnap.hasDescriptionEditor || tagFieldLost
        ? 'editor_changed'
        : !titleMatch || !descMatch || missingTags.length > 0
          ? 'field_verify_failed'
          : 'upload_unverified';
    return {
      ok: false,
      platform: 'bilibili',
      status: failureStatus,
      message: `上传与封面后在同一页复核未通过（${mismatches.join('；')}）。未报成功，本地稿件与已选媒体已完整保留。`,
      details: {
        stage: 'final_verify_failed',
        mismatches,
        localPreserved: true,
        hasTitleInput: finalSnap.hasTitleInput,
        hasDescriptionEditor: finalSnap.hasDescriptionEditor,
        hasTagInput: finalSnap.hasTagInput,
        titleMatch,
        descMatch,
        actualTitleLength: Array.from(finalSnap.titleValue.trim()).length,
        expectedTitleLength: Array.from(title).length,
        actualDescriptionLength: Array.from(actualDescWithoutTags).length,
        expectedDescriptionLength: Array.from(normalizedExpectedBody).length,
        missingTags,
        uploadState: finalSnap.uploadState,
        uploadConfirmed,
        hasExplicitUploadReceipt: Boolean(finalSnap.hasExplicitUploadReceipt),
        url: finalSnap.url,
        selectorEvidence: BILIBILI_SELECTOR_EVIDENCE,
        ...(coverWarning ? { coverWarning } : {})
      },
      manualSteps: bilibiliManualSteps('最终同一页回读缺证据')
    };
  }
  return {
    ok: true,
    platform: 'bilibili',
    status: 'filled_awaiting_confirm',
    message: coverWarning
      ? `已填入 B 站表单（${filledFields.join(' / ')}）并完成最终同页核对，封面未自动应用：${coverWarning}。当前状态：已填入，待人工确认；分区与原创/转载请作者自定。`
      : `已填入 B 站标题、简介与标签，并在上传结束及封面处理后在同一页复核完整标题、完整简介与上传回执（${filledFields.join(' / ')}）。当前状态：已填入，待人工确认；未触发投稿，分区与原创/转载由作者人工确认。`,
    details: {
      stage: 'filled_awaiting_confirm',
      finalVerified: true,
      titleMatch,
      descMatch,
      uploadConfirmed,
      filledFields,
      expectedTags: topics,
      draftSupported: finalSnap.hasDraftButton,
      draftButtonLabel: finalSnap.draftButtonLabel,
      hasTagInput: finalSnap.hasTagInput,
      uploadState: finalSnap.uploadState,
      publishTriggered: false,
      manualFields: [...BILIBILI_MANUAL_FIELDS],
      selectorEvidence: BILIBILI_SELECTOR_EVIDENCE,
      ...(coverWarning ? { coverWarning } : {})
    }
  };
}

export async function saveBilibiliDraft(
  wc: AdapterWebContentsLike,
  _draft: BilibiliDraft,
  _media: VideoDraftMedia
): Promise<BilibiliResult> {
  const snap = await snapshotBilibiliDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'login_required',
      message: 'B 站登录态失效，未执行存稿，本地稿件已保留。',
      manualSteps: bilibiliManualSteps('登录受限')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'manual_verification_required',
      message: 'B 站停在人工确认页，未执行存稿，本地稿件已保留。',
      manualSteps: bilibiliManualSteps('人工确认')
    };
  }
  if (!snap.hasDraftButton || !snap.draftButtonLabel) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'draft_unsupported',
      message: '当前页面没有明确的存草稿控件，未执行存稿；稿件保持「已填入，待人工确认」。请勿把投稿按钮当作存稿按钮。',
      details: { draftSupported: false, url: snap.url, selectorEvidence: BILIBILI_SELECTOR_EVIDENCE },
      manualSteps: bilibiliManualSteps('草稿按钮缺失')
    };
  }

  const clicked = await guardedClickControl(wc, 'save_draft', { exactLabels: [snap.draftButtonLabel] });
  if (!clicked.ok) {
    return {
      ok: false,
      platform: 'bilibili',
      status: clicked.blockedByGuard ? 'fill_only_guard' : 'draft_save_failed',
      message: clicked.error || `未能点击 B 站草稿按钮「${snap.draftButtonLabel}」`,
      details: { draftSupported: true, label: snap.draftButtonLabel },
      manualSteps: bilibiliManualSteps('存稿点击失败')
    };
  }

  return {
    ok: true,
    platform: 'bilibili',
    status: 'draft_save_requested',
    message: `已点击 B 站「${snap.draftButtonLabel}」，当前状态：已保存待复核。草稿落盘回执尚未核实，请从草稿箱重开后再核对。`,
    details: {
      stage: 'draft_save_pending_review',
      draftSupported: true,
      draftButtonLabel: snap.draftButtonLabel,
      url: wc.getURL(),
      selectorEvidence: BILIBILI_SELECTOR_EVIDENCE
    }
  };
}

export async function verifyBilibiliReopenedDraft(
  wc: AdapterWebContentsLike,
  draft: BilibiliDraft,
  _media: VideoDraftMedia
): Promise<BilibiliResult> {
  const snap = await snapshotBilibiliDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'login_required',
      message: 'B 站登录已失效，无法核对草稿箱重开页。',
      manualSteps: bilibiliManualSteps('登录受限')
    };
  }
  if (snap.state !== 'editor_ready' || (!snap.hasDescriptionEditor && !snap.hasTitleInput && !snap.hasTagInput)) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'not_in_editor',
      message: '当前不在 B 站草稿编辑页，请先从草稿箱打开目标稿件再核对。',
      details: { url: snap.url, state: snap.state },
      manualSteps: bilibiliManualSteps('未进入编辑页')
    };
  }

  const mismatches: string[] = [];
  const deliveryDraft = preparePlainTextDraftForPlatform('bilibili', draft);
  const expectedTitle = normalizeInlineText(deliveryDraft.title);
  const actualTitle = normalizeInlineText(snap.titleValue);
  if (expectedTitle && actualTitle !== expectedTitle) {
    mismatches.push(`标题不一致（页面：「${actualTitle || '空'}」）`);
  }

  const expectedBody = normalizeInlineText(deliveryDraft.body);
  const words = normalizeInlineText(snap.descriptionText).split(' ');
  const allowedTags = new Set((draft.topics ?? []).map((tag) => `#${stripTag(tag).toLowerCase()}`));
  while (words.join(' ') !== expectedBody && allowedTags.has(words.at(-1)?.toLowerCase() ?? '')) {
    words.pop();
  }
  if (normalizeInlineText(words.join(' ')) !== expectedBody) {
    mismatches.push('简介正文与保存稿不一致');
  }

  const visibleTags = new Set([...snap.tags, ...snap.tagChips].map((tag) => stripTag(tag).toLowerCase()));
  const tagValueWords = normalizeInlineText(snap.tagValue)
    .split(/[,，\s]+/)
    .map((tag) => stripTag(tag).toLowerCase())
    .filter(Boolean);
  for (const rawTag of draft.topics ?? []) {
    const tag = stripTag(rawTag);
    if (!tag) continue;
    if (!visibleTags.has(tag.toLowerCase()) && !tagValueWords.includes(tag.toLowerCase())) {
      mismatches.push(`缺少标签 #${tag}`);
    }
  }
  if (!snap.hasMediaPreview && snap.uploadState !== 'completed') {
    mismatches.push('未检测到已加载的视频素材预览');
  }

  if (mismatches.length > 0) {
    return {
      ok: false,
      platform: 'bilibili',
      status: 'reopen_mismatch',
      message: `B 站草稿箱重开核对发现差异：${mismatches.join('；')}。`,
      details: { mismatches, url: snap.url, actualTitle, hasMediaPreview: snap.hasMediaPreview },
      manualSteps: bilibiliManualSteps('重开内容不符')
    };
  }

  return {
    ok: true,
    platform: 'bilibili',
    status: 'reopen_text_verified',
    message: 'B 站从草稿箱重开后已核对标题、简介与标签；视频和封面仍需作者人工检查，分区、原创/转载与投稿由作者本人确认。',
    details: {
      stage: 'reopen_verified',
      url: snap.url,
      actualTitle,
      hasMediaPreview: snap.hasMediaPreview,
      selectorEvidence: BILIBILI_SELECTOR_EVIDENCE
    }
  };
}

export const bilibiliAdapter: BilibiliAdapter = {
  platform: 'bilibili',
  uploadUrl: BILIBILI_UPLOAD_URL,
  draftBoxUrl: BILIBILI_DRAFTBOX_URL,
  snapshotDom: snapshotBilibiliDom,
  inspectPage: inspectBilibiliPage,
  fillDraft: fillBilibiliDraft,
  saveDraft: saveBilibiliDraft,
  verifyReopenedDraft: verifyBilibiliReopenedDraft
};
