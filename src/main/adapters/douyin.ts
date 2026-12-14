import fs from 'node:fs';
import {
  DOUYIN_DRAFTBOX_URL,
  DOUYIN_UPLOAD_URL,
  validateDouyinDraft,
  type AdapterResult,
  type PlatformDraft,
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
  '.title-input input'
] as const;

const DOUYIN_DESC_SELECTORS = [
  '.editor-kit-editor-container [contenteditable="true"]',
  'div.zone-container[contenteditable="true"]',
  'div[data-placeholder*="简介"]',
  'div[contenteditable="true"]',
  'textarea[placeholder*="简介"]'
] as const;

export async function snapshotDouyinDom(wc: AdapterWebContentsLike): Promise<WebVideoDomSnapshot> {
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

        const titleEl = [...document.querySelectorAll(
          'input[placeholder*="填写作品标题"], input[placeholder*="作品标题"], input[placeholder*="标题"], .title-input input'
        )].find(el => isVisible(el) && usable(el)) || null;

        const descEl = [...document.querySelectorAll(
          '.editor-kit-editor-container [contenteditable="true"], div.zone-container[contenteditable="true"], div[data-placeholder*="简介"], div[contenteditable="true"], textarea[placeholder*="简介"]'
        )].find(el => isVisible(el) && usable(el) && (el.tagName === 'TEXTAREA' || el.getAttribute('contenteditable') === 'true')) || null;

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

        const mediaPreview = [...document.querySelectorAll("[class^='long-card'] video, [class^='long-card'] img, video")]
          .find(isVisible) || null;

        let uploadState = 'idle';
        if (rawText.includes('上传失败') || rawText.includes('上传错误')) {
          uploadState = 'failed';
        } else if (rawText.includes('上传中') || rawText.includes('正在上传') || rawText.includes('转码中')) {
          uploadState = 'uploading';
        } else if (['上传完成', '上传成功', '重新上传', '更换视频'].some((m) => rawText.includes(m))) {
          uploadState = 'completed';
        }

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
          accessLimited,
          hasUploadButton: Boolean(uploadBtn),
          hasTitleInput: Boolean(titleEl),
          hasDescriptionEditor: Boolean(descEl),
          hasCoverControl: Boolean(coverCtrl),
          hasDraftButton: Boolean(draftBtn),
          draftButtonLabel: draftBtn ? (draftBtn.innerText || draftBtn.textContent || '').trim() : '',
          uploadState,
          hasMediaPreview: Boolean(mediaPreview),
          publishButtonEnabled,
          manualVerificationRequired,
          titleValue: titleEl ? String(titleEl.value || '') : '',
          descriptionText: descText,
          tags,
          warnings: []
        };
      })()`,
      true
    )) as WebVideoDomSnapshot;
    const page = new URL(snap.url);
    if (page.origin !== 'https://creator.douyin.com' ||
        !/^\/creator-micro\/content\/(?:upload|publish|edit)(?:\/|$)/.test(page.pathname)) {
      if (snap.state === 'editor_ready' || (snap.state === 'draftbox' &&
          (page.origin !== 'https://creator.douyin.com' || page.pathname !== '/creator-micro/content/manage'))) snap.state = 'unknown';
      snap.hasVideoInput = snap.hasDescriptionEditor = snap.hasTitleInput = snap.hasDraftButton = false;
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
  const validation = validateDouyinDraft(draft, media);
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
  if (!snap.hasVideoInput && !snap.hasDescriptionEditor) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'selector_not_found',
      message: '未找到抖音视频上传控件（页面可能已改版或内嵌环境受限），本地稿件已保留。请使用「导出发布包」并打开官方创作页。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }

  const filledFields: string[] = [];

  // 1. Attach video file
  if (snap.hasVideoInput) {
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
    filledFields.push('video');
  }

  // Wait for editor controls after video selection
  const editorWaitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
  for (let i = 0; i < 25; i += 1) {
    snap = await snapshotDouyinDom(wc);
    if (snap.accessLimited) return douyinLimited(snap);
    if (snap.manualVerificationRequired || snap.hasDescriptionEditor || snap.hasTitleInput || snap.state === 'login_required' || snap.uploadState === 'failed') {
      break;
    }
    await pause(editorWaitStep);
  }

  if (snap.state === 'login_required' || snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'douyin',
      status: snap.state === 'login_required' ? 'login_required' : 'manual_verification_required',
      message: '上传后触发登录或安全验证，本地稿件已保留。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }
  if (!snap.hasDescriptionEditor && !snap.hasTitleInput) {
    return {
      ok: false,
      platform: 'douyin',
      status: 'editor_not_found',
      message: '选择视频后未出现抖音标题/简介表单（页面可能改版或仍在转码），本地稿件已保留。',
      manualSteps: fallbackManualSteps('douyin')
    };
  }

  // 2. Fill title
  const titleRes = await fillStandardInput(wc, DOUYIN_TITLE_SELECTORS, draft.title.trim(), '抖音标题');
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

  // 3. Fill description + tags
  const descRes = await fillRichTextEditorWithTags(
    wc,
    DOUYIN_DESC_SELECTORS,
    draft.body.trim(),
    draft.topics || [],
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
  if (draft.body.trim()) filledFields.push('description');
  if ((draft.topics || []).length > 0) filledFields.push('tags');

  // 4. Verify upload readiness (READ-ONLY — never clicks publish!)
  const readyRes = await waitForUploadReadiness(wc, 'douyin', snapshotDouyinDom, options);
  if (!readyRes.ok) {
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
  if (finalSnap.state !== 'editor_ready') {
    return {
      ok: false, platform: 'douyin',
      status: finalSnap.manualVerificationRequired ? 'manual_verification_required' : finalSnap.state,
      message: '抖音编辑页状态已变化，请在卡片中核对。'
    };
  }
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
      uploadState: finalSnap.uploadState,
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
  return verifyReopenedWebVideoDraft(
    wc,
    'douyin',
    { title: draft.title, body: draft.body, tags: draft.topics || [] },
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
