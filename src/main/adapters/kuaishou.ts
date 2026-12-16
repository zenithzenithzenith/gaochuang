import fs from 'node:fs';
import {
  composeKuaishouCaption,
  KUAISHOU_DRAFTBOX_URL,
  KUAISHOU_LIMITS,
  KUAISHOU_UPLOAD_URL,
  validateKuaishouDraft,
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
  guardedClickControl,
  normalizeInlineText,
  pause,
  saveWebVideoPlatformDraft,
  verifyReopenedWebVideoDraft,
  waitForUploadReadiness
} from './video-web-common';

export { KUAISHOU_DRAFTBOX_URL, KUAISHOU_UPLOAD_URL };

const KUAISHOU_VIDEO_INPUT_SELECTORS = [
  'input[type="file"][accept*="video"],input[type="file"][accept*=".mp4"]'
] as const;

const KUAISHOU_DESC_SELECTORS = [
  '[data-gc-kuaishou-desc="true"]'
] as const;

export interface KuaishouDomSnapshot extends WebVideoDomSnapshot {
  videoWorkPreview?: boolean;
}

export function canResumeKuaishouVideo(snap: KuaishouDomSnapshot): boolean {
  try {
    const url = new URL(snap.url);
    return url.origin === 'https://cp.kuaishou.com' && url.pathname === '/article/publish/video' &&
      snap.state === 'editor_ready' && !snap.manualVerificationRequired &&
      snap.uploadState !== 'failed' && snap.hasDescriptionEditor &&
      (snap.videoWorkPreview ?? (snap.hasMediaPreview && snap.uploadState === 'completed'));
  } catch { return false; }
}

export async function snapshotKuaishouDom(wc: AdapterWebContentsLike): Promise<KuaishouDomSnapshot> {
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
    return (await wc.executeJavaScript(
      `(() => {
        const href = location.href || '';
        const rawText = (document.body && document.body.innerText) ? document.body.innerText : '';
        const loginMarkers = ['扫码登录', '验证码登录', '密码登录', '手机号登录', '创作者登录', '立即登录'];
        const manualMarkers = ['接收短信验证码', '为确保是本人操作', '输入验证码', '安全验证', '身份验证', '拖动滑块'];
        const loginFormVisible = (() => {
          const f = document.querySelector('main#login-form');
          if (!f) return false;
          const r = f.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })();
        const loginHit = /passport\\.kuaishou\\.com|\\/login(?:[/?#]|$)/i.test(href) ||
          loginFormVisible ||
          loginMarkers.some((m) => rawText.includes(m));
        const hasIdentityDialog = [...document.querySelectorAll('iframe[src]')].some(frame => {
          try {
            const url = new URL(frame.src, location.href);
            const rect = frame.getBoundingClientRect();
            return url.origin === 'https://passport.kuaishou.com' && url.pathname === '/pc/identity/qrcode' &&
              rect.width > 0 && rect.height > 0 && getComputedStyle(frame).visibility !== 'hidden';
          } catch { return false; }
        });
        const manualVerificationRequired = hasIdentityDialog || manualMarkers.some((m) => rawText.includes(m));

        const isVisible = (el) => {
          if (!el || !el.isConnected) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        const videoInput = document.querySelector('input[type="file"][accept*="video"], input[type="file"][accept*=".mp4"]');
        const uploadBtn = [...document.querySelectorAll('button[class^="_upload-btn"], button, [role="button"]')].find((b) => {
          if (!isVisible(b)) return false;
          const t = (b.innerText || b.textContent || '').trim();
          return t.includes('上传视频') || (b.className || '').startsWith('_upload-btn');
        }) || null;

        // Resolve the author's description, not a search, comment or tag field.
        const editable = 'textarea,[contenteditable="true"],[contenteditable="plaintext-only"]';
        const writable = el => isVisible(el) && !el.disabled && !el.readOnly &&
          !el.closest('aside,nav,header,[role="dialog"]') &&
          !/搜索|评论|话题|地点|声明/.test([el.getAttribute('placeholder'),el.getAttribute('data-placeholder'),el.getAttribute('aria-label')].join(' '));
        const unique = group => {
          const fields = [...group.querySelectorAll(editable)].filter(writable);
          return fields.length === 1 ? fields[0] : null;
        };
        let descEl = null;
        const marked = [...document.querySelectorAll(editable)].filter(el => writable(el) &&
          /作品描述|添加描述/.test([el.getAttribute('placeholder'),el.getAttribute('data-placeholder'),el.getAttribute('aria-label')].join(' ')));
        if (marked.length === 1) descEl = marked[0];
        for (const label of [...document.querySelectorAll('label,span,div')]) {
          if (descEl) break;
          if (!isVisible(label) || label.childElementCount ||
              !/^(作品描述|描述)[：:]?$/.test((label.innerText || label.textContent || '').trim())) continue;
          if (label.control && writable(label.control) && label.control.matches(editable)) { descEl = label.control; break; }
          for (const group of [label.nextElementSibling,label.parentElement,label.parentElement?.parentElement]) {
            if (!group || group === document.body) continue;
            descEl = group.matches(editable) && writable(group) ? group : unique(group);
            if (descEl) break;
          }
        }
        if (!descEl && /作品描述|发布视频/.test(rawText)) descEl = unique(document);
        if (descEl) descEl.setAttribute('data-gc-kuaishou-desc', 'true');

        const coverLabel = [...document.querySelectorAll('span, div')].find((el) => {
          if (!isVisible(el)) return false;
          return (el.innerText || el.textContent || '').trim().includes('封面设置');
        }) || null;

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

        const mediaPreview = [...document.querySelectorAll('.progress-div video, .progress-div img, video')]
          .find(isVisible) || null;

        let uploadState = 'idle';
        if (rawText.includes('上传失败') || rawText.includes('上传错误')) {
          uploadState = 'failed';
        } else if (rawText.includes('上传中') || rawText.includes('正在上传') || rawText.includes('转码中')) {
          uploadState = 'uploading';
        } else if (['上传完成', '上传成功', '重新上传', '更换视频'].some((m) => rawText.includes(m))) {
          uploadState = 'completed';
        }

        const exactVisible = (selectors, labels) => [...document.querySelectorAll(selectors)].some(el =>
          isVisible(el) && (!el.childElementCount || el.matches('button,a,[role="button"],[role="tab"]')) &&
          labels.includes((el.innerText || el.textContent || '').trim()));
        // The installed creator center uses a phone preview and cover thumbnails,
        // not necessarily an HTML video. Require the specific video editor and its controls.
        const videoHeading = exactVisible('h1,h2,h3,h4,div,span,p',['发布视频']);
        const uploadAction = exactVisible('button,[role="button"],span,div',['重新上传','更换视频']);
        const workPreview = exactVisible('button,a,li,label,[role="button"],[role="tab"],span,div',['预览作品']);
        const videoWorkPreview = location.origin === 'https://cp.kuaishou.com' &&
          location.pathname === '/article/publish/video' && Boolean(descEl) &&
          (videoHeading && uploadAction && workPreview || Boolean(document.querySelector('video')) && uploadState === 'completed');
        if (videoWorkPreview && uploadState === 'idle') uploadState = 'completed';
        const descText = descEl ? String(descEl.tagName === 'TEXTAREA' ? descEl.value : descEl.innerText || descEl.textContent || '') : '';
        const tags = [...descText.matchAll(/#([^#\\s]+)/g)].map((m) => m[1]).filter(Boolean);

        let state = 'unknown';
        if (loginHit) state = 'login_required';
        else if (href.includes('/article/manage/video')) state = 'draftbox';
        else if (videoInput || uploadBtn || descEl) state = 'editor_ready';

        return {
          url: href,
          state,
          hasVideoInput: Boolean(videoInput),
          hasUploadButton: Boolean(uploadBtn),
          hasTitleInput: false,
          hasDescriptionEditor: Boolean(descEl),
          hasCoverControl: Boolean(coverLabel),
          hasDraftButton: Boolean(draftBtn),
          draftButtonLabel: draftBtn ? (draftBtn.innerText || draftBtn.textContent || '').trim() : '',
          uploadState,
          hasMediaPreview: Boolean(mediaPreview) || videoWorkPreview,
          videoWorkPreview,
          publishButtonEnabled,
          manualVerificationRequired,
          titleValue: '',
          descriptionText: descText,
          tags,
          warnings: []
        };
      })()`,
      true
    )) as KuaishouDomSnapshot;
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

export async function inspectKuaishouPage(wc: AdapterWebContentsLike): Promise<AdapterResult> {
  const snap = await snapshotKuaishouDom(wc);
  return {
    ok: snap.state === 'editor_ready' || snap.state === 'draftbox',
    platform: 'kuaishou',
    status: snap.state,
    message:
      snap.state === 'login_required'
        ? '快手创作者平台当前需要登录，请在右侧快手卡片自行扫码/验证登录（独立会话）。'
        : snap.manualVerificationRequired
          ? '快手页面触发了安全验证，请先人工完成验证。'
          : snap.state === 'editor_ready'
            ? `快手发布页就绪（标题与简介将自动合并填入「描述」框，草稿按钮:${snap.hasDraftButton ? snap.draftButtonLabel : '未见'}）。`
            : snap.state === 'draftbox'
              ? '当前位于快手作品管理页，打开目标草稿编辑页后可点击「核对重开页」。'
              : `快手页面加载中或位于其他页（${snap.url}）。`,
    details: snap as unknown as Record<string, unknown>
  };
}

async function applyKuaishouCover(
  wc: AdapterWebContentsLike,
  coverPath: string,
  options?: WebVideoFillOptions
): Promise<{ ok: boolean; error?: string }> {
  await dismissKnownOverlays(wc);

  // Locate and mark Kuaishou cover opener near 「封面设置」
  const marked = (await wc.executeJavaScript(
    `(() => {
      const label = [...document.querySelectorAll('span, div')].find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (el.innerText || el.textContent || '').trim().includes('封面设置');
      });
      if (!label) return false;
      const opener = label.parentElement?.nextElementSibling?.querySelector('div') ||
        label.nextElementSibling ||
        label;
      opener.setAttribute('data-gc-ks-cover-opener', 'true');
      return true;
    })()`,
    true
  )) as boolean;
  if (!marked) {
    return { ok: false, error: '未找到快手「封面设置」入口' };
  }

  const opened = await guardedClickControl(wc, 'open_cover', {
    selectors: ['[data-gc-ks-cover-opener="true"]']
  });
  if (!opened.ok) {
    return { ok: false, error: opened.error || '未能打开快手封面弹窗' };
  }

  const pollStep = Math.min(options?.pollIntervalMs ?? 500, 500);
  let modalReady = false;
  for (let i = 0; i < 16; i += 1) {
    const visible = (await wc.executeJavaScript(
      `Boolean(document.querySelector('div[role="document"].ant-modal, .ant-modal-content'))`,
      true
    )) as boolean;
    if (visible) {
      modalReady = true;
      break;
    }
    await pause(pollStep);
  }
  if (!modalReady) {
    return { ok: false, error: '快手封面弹窗未打开' };
  }

  await guardedClickControl(wc, 'select_cover_tab', {
    exactLabels: ['上传封面'],
    containerSelectors: ['div[role="document"].ant-modal', '.ant-modal-content']
  }).catch(() => null);

  const attached = await attachFileToInput(
    wc,
    [
      'div[role="document"].ant-modal input[type="file"]',
      '.ant-modal-content input[type="file"]',
      'input[type="file"][accept*="image"]'
    ],
    [coverPath],
    options,
    true
  );
  if (!attached.ok) {
    return { ok: false, error: attached.error || '快手封面文件注入失败' };
  }

  const confirmed = await guardedClickControl(wc, 'confirm_cover', {
    exactLabels: ['确认', '确定'],
    containerSelectors: ['div[role="document"].ant-modal', '.ant-modal-content']
  });
  if (!confirmed.ok) {
    return { ok: false, error: confirmed.error || '快手封面弹窗「确认」按钮点击失败' };
  }

  for (let i = 0; i < 15; i += 1) {
    const stillOpen = (await wc.executeJavaScript(
      `(() => {
        const m = document.querySelector('div[role="document"].ant-modal, .ant-modal-content');
        if (!m) return false;
        const r = m.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(m).display !== 'none';
      })()`,
      true
    )) as boolean;
    if (!stillOpen) return { ok: true };
    await pause(pollStep);
  }

  return { ok: false, error: '快手封面弹窗未关闭，封面状态未核实' };
}

export async function fillKuaishouDraft(
  wc: AdapterWebContentsLike,
  draft: PlatformDraft,
  media: VideoDraftMedia,
  options?: WebVideoFillOptions
): Promise<AdapterResult> {
  const deliveryDraft = preparePlainTextDraftForPlatform('kuaishou', draft);
  let snap = await snapshotKuaishouDom(wc);
  const resume = canResumeKuaishouVideo(snap);
  const validation = validateKuaishouDraft(deliveryDraft);
  if (!validation.valid) return {
    ok:false,platform:'kuaishou',status:'invalid_draft',message:validation.errors[0] || '快手文案校验未通过。'
  };
  if (!resume && (!media.videoPath || !fs.existsSync(media.videoPath)) && !snap.manualVerificationRequired && snap.state !== 'login_required') {
    return { ok:false,platform:'kuaishou',status:media.videoPath?'media_missing':'invalid_draft',
      message:'没有可用的本地视频，网页也未显示可续写的视频预览。稿件已保留。' };
  }

  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'kuaishou',
      status: 'login_required',
      message: '快手尚未登录或登录已过期，本地稿件已保留。请在右侧快手卡片登录后重试，或导出发布包。',
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'kuaishou',
      status: 'manual_verification_required',
      message: '快手触发了安全验证，本地稿件已保留。请先人工完成验证，或导出发布包。',
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }

  if (!snap.hasVideoInput && !snap.hasDescriptionEditor && !snap.url.includes('/article/publish/video')) {
    await wc.loadURL(KUAISHOU_UPLOAD_URL);
    const waitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
    for (let i = 0; i < 20; i += 1) {
      await pause(waitStep);
      snap = await snapshotKuaishouDom(wc);
      if (snap.state === 'login_required' || snap.manualVerificationRequired || snap.hasVideoInput || snap.hasDescriptionEditor) {
        break;
      }
    }
  }

  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'kuaishou',
      status: 'login_required',
      message: '打开快手发布页时跳转到登录页，本地稿件已保留。',
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'kuaishou',
      status: 'manual_verification_required',
      message: '快手页面要求人工安全验证，本地稿件已保留。',
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }
  if (!snap.hasVideoInput && !snap.hasDescriptionEditor) {
    return {
      ok: false,
      platform: 'kuaishou',
      status: 'selector_not_found',
      message: '未找到快手视频上传控件（页面可能已改版或内嵌环境受限），本地稿件已保留。请导出发布包并打开官方创作页。',
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }

  const mergedCaption = composeKuaishouCaption(deliveryDraft.title, deliveryDraft.body);
  const topics = (deliveryDraft.topics || []).map(t => t.replace(/^#+/,'').trim()).filter(Boolean);
  const expected = normalizeInlineText([mergedCaption, ...topics.map(t => '#'+t)].filter(Boolean).join(' '));
  const oldCaption = normalizeInlineText(snap.descriptionText);
  if (oldCaption && oldCaption !== expected) return {
    ok:false,platform:'kuaishou',status:'existing_content',
    message:'快手作品描述已有不同文字，未覆盖，也未替换视频。'
  };

  const filledFields: string[] = [];

  // Never choose another file when the official editor already has a video.
  if (resume || snap.uploadState === 'uploading' || snap.uploadState === 'completed') {
    filledFields.push('existing_video');
  } else if (snap.hasVideoInput && media.videoPath) {
    const vidAttached = await attachFileToInput(wc, KUAISHOU_VIDEO_INPUT_SELECTORS, [media.videoPath], options, false);
    if (!vidAttached.ok) {
      return {
        ok: false,
        platform: 'kuaishou',
        status: 'upload_control_not_found',
        message: vidAttached.error || '快手视频上传控件注入失败，本地稿件已保留。',
        manualSteps: fallbackManualSteps('kuaishou')
      };
    }
    filledFields.push('video');
  }

  if (!resume) await dismissKnownOverlays(wc);

  // Wait for Kuaishou merged description editor
  const editorWaitStep = Math.min(options?.pollIntervalMs ?? 400, 400);
  for (let i = 0; i < 25; i += 1) {
    snap = await snapshotKuaishouDom(wc);
    if (snap.hasDescriptionEditor || snap.state === 'login_required' || snap.manualVerificationRequired || snap.uploadState === 'failed') {
      break;
    }
    await pause(editorWaitStep);
  }

  if (snap.state === 'login_required' || snap.manualVerificationRequired) {
    return {
      ok: false,
      platform: 'kuaishou',
      status: snap.state === 'login_required' ? 'login_required' : 'manual_verification_required',
      message: '上传后触发登录或安全验证，本地稿件已保留。',
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }
  if (!snap.hasDescriptionEditor) {
    return {
      ok: false,
      platform: 'kuaishou',
      status: 'editor_not_found',
      message: '未定位到快手「描述」编辑框（页面可能改版），本地稿件已保留。请导出发布包并打开官方创作页。',
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }

  // 2. Merge title + description into the single Kuaishou caption box + tags
  const observed = normalizeInlineText(snap.descriptionText);
  if (observed && observed !== expected) return {
    ok:false,platform:'kuaishou',status:'existing_content',
    message:'快手作品描述已有不同文字，未覆盖，也未替换视频。'
  };
  const fillRes = observed === expected ? {ok:true,readback:snap.descriptionText} : await fillRichTextEditorWithTags(
    wc,
    KUAISHOU_DESC_SELECTORS,
    mergedCaption,
    draft.topics || [],
    options
  );
  if (!fillRes.ok) {
    return {
      ok: false,
      platform: 'kuaishou',
      status: 'field_fill_failed',
      message: `${fillRes.error}，本地稿件已保留。`,
      details: { filledFields },
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }
  if (Array.from(normalizeInlineText(fillRes.readback || '')).length > KUAISHOU_LIMITS.maxCaptionWithTagsChars) {
    return {
      ok: false,
      platform: 'kuaishou',
      status: 'field_verify_failed',
      message: `快手合并文案回读长度超过 ${KUAISHOU_LIMITS.maxCaptionWithTagsChars} 字上限，请精简后重试。`,
      details: { filledFields }
    };
  }
  filledFields.push('merged_caption');
  if ((draft.topics || []).length > 0) filledFields.push('tags');

  // 3. Verify upload completion (READ-ONLY — never clicks publish!)
  await pause(Math.min(options?.pollIntervalMs ?? 250,250));
  const readback = await snapshotKuaishouDom(wc);
  if (readback.manualVerificationRequired || readback.state === 'login_required') {
    return {ok:false,platform:'kuaishou',status:'manual_verification_required',
      message:'快手当前显示登录或安全验证，文案未确认。请先在工作卡片处理。'};
  }
  if (normalizeInlineText(readback.descriptionText) !== expected) return {
    ok:false,platform:'kuaishou',status:'field_verify_failed',
    message:'快手作品描述没有完整保留标题、正文与话题。请核对右侧，本地稿件未改。'
  };
  const readyRes = canResumeKuaishouVideo(readback)
    ? {ok:true,snapshot:readback,status:undefined,error:undefined}
    : await waitForUploadReadiness(wc, 'kuaishou', snapshotKuaishouDom, options, snapshot => canResumeKuaishouVideo(snapshot));
  if (!readyRes.ok) {
    return {
      ok: false,
      platform: 'kuaishou',
      status: readyRes.status || 'upload_timeout',
      message: readyRes.error || '快手视频上传状态核对未通过，未触发发布。',
      details: { filledFields, uploadState: readyRes.snapshot.uploadState },
      manualSteps: fallbackManualSteps('kuaishou')
    };
  }

  // 4. Optional cover upload
  let coverWarning: string | undefined;
  if (!resume && media.coverPath && fs.existsSync(media.coverPath)) {
    const coverRes = await applyKuaishouCover(wc, media.coverPath, options);
    if (coverRes.ok) {
      filledFields.push('cover');
    } else {
      coverWarning = coverRes.error;
    }
  }

  const finalSnap = await snapshotKuaishouDom(wc);
  return {
    ok: true,
    platform: 'kuaishou',
    status: 'filled_awaiting_confirm',
    message: resume ? '快手沿用已上传的视频，作品描述和话题已回读；未重新上传或发布。' : coverWarning
      ? `已将视频与合并文案填入快手（封面未自动应用：${coverWarning}），当前状态：已填入，待人工确认。请停留在官方页面核对后亲自发布。`
      : `已将视频、合并文案（标题+简介）与话题填入快手并核对上传完成（${filledFields.join(' / ')}），当前状态：已填入，待人工确认。未触发发布，请由作者在官方页面确认发布。`,
    details: {
      stage: 'filled_awaiting_confirm',
      filledFields,
      mergedCaption,
      draftSupported: finalSnap.hasDraftButton,
      draftButtonLabel: finalSnap.draftButtonLabel,
      uploadState: finalSnap.uploadState,
      publishTriggered: false,
      ...(coverWarning ? { coverWarning } : {})
    }
  };
}

export async function saveKuaishouDraft(
  wc: AdapterWebContentsLike,
  _draft: PlatformDraft,
  _media: VideoDraftMedia
): Promise<AdapterResult> {
  return saveWebVideoPlatformDraft(wc, 'kuaishou', snapshotKuaishouDom);
}

export async function verifyKuaishouReopenedDraft(
  wc: AdapterWebContentsLike,
  draft: PlatformDraft,
  _media: VideoDraftMedia
): Promise<AdapterResult> {
  const deliveryDraft = preparePlainTextDraftForPlatform('kuaishou', draft);
  return verifyReopenedWebVideoDraft(
    wc,
    'kuaishou',
    {
      title: deliveryDraft.title,
      body: deliveryDraft.body,
      tags: deliveryDraft.topics || [],
      mergedCaption: composeKuaishouCaption(deliveryDraft.title, deliveryDraft.body)
    },
    snapshotKuaishouDom
  );
}

export const kuaishouVideoAdapter: WebVideoAdapter = {
  platform: 'kuaishou',
  uploadUrl: KUAISHOU_UPLOAD_URL,
  draftBoxUrl: KUAISHOU_DRAFTBOX_URL,
  snapshotDom: snapshotKuaishouDom,
  inspectPage: inspectKuaishouPage,
  fillDraft: fillKuaishouDraft,
  saveDraft: saveKuaishouDraft,
  verifyReopenedDraft: verifyKuaishouReopenedDraft
};
