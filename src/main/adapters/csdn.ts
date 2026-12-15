import fs from 'node:fs';
import type { WebContents } from 'electron';
import type { AdapterResult, ImageAsset, PlatformDraft, PlatformPageStatus } from '../../shared/types';
import { cdpInsertText, cdpPressShortcut, cdpSetFileInputFiles, pause } from './cdp';

export const CSDN_EDITOR_URL = 'https://editor.csdn.net/md/';
export const CSDN_DRAFTBOX_URL = 'https://mp.csdn.net/mp_blog/manage/article';

interface CsdnDomSnapshot {
  url: string;
  state: PlatformPageStatus['state'];
  hasTitleInput: boolean;
  hasMdEditor: boolean;
  hasSaveButton: boolean;
  titleValue: string;
  mdText: string;
  saveStatusText: string;
  markdownImageLinks: string[];
  previewImages: Array<{ src: string; width: number; height: number }>;
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
}

function readArticleId(url: string): string {
  const m = String(url || '').match(/articleId=(\d+)/i);
  return m ? m[1] : '';
}

export interface CsdnExpectedDraft {
  draftId?: string | null;
  draftEditUrl?: string | null;
  imageSources?: readonly string[];
}

function csdnReceiptId(value: string | null | undefined): string {
  try {
    const url = new URL(value || '');
    const id = url.searchParams.get('articleId') || '';
    return url.origin === 'https://editor.csdn.net' && /^\/md\/?$/.test(url.pathname) && /^\d+$/.test(id) ? id : '';
  } catch {
    return '';
  }
}

function reopenMarkdown(value: string, appendixLimit = Infinity): { text: string; withoutImageAppendix: string; imageSources: string[] } {
  const lines = value.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
    .replace(/^(?:[ \t]*\n)+/, '').trimEnd().split('\n');
  const imageSources: string[] = [];
  const appendixCandidates = new Set<number>();
  let fence: { marker: string; size: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const boundary = /^[ \t]*([~]{3,}|[\x60]{3,})(.*)$/.exec(line);
    if (boundary) {
      const marker = boundary[1][0];
      if (!fence) fence = { marker, size: boundary[1].length };
      else if (fence.marker === marker && boundary[1].length >= fence.size && !boundary[2].trim()) fence = undefined;
      continue;
    }
    if (fence || /^(?: {4}|\t)/.test(line)) continue;
    const images = [...line.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)];
    for (const image of images) imageSources.push(image[1]);
    if (images.length === 1 && line.trim() === images[0][0]) appendixCandidates.add(i);
  }
  let end = lines.length;
  let removedImages = 0;
  while (end) {
    if (!lines[end - 1].trim()) end--;
    else if (removedImages < appendixLimit && appendixCandidates.has(end - 1)) {
      removedImages++;
      end--;
    } else break;
  }
  return { text: lines.join('\n'), withoutImageAppendix: lines.slice(0, end).join('\n').trimEnd(), imageSources };
}

function isDefaultCsdnTemplate(text: string): boolean {
  const t = normalizeText(text);
  if (!t) return true;
  // Do not mistake a short hand-written draft or a later paragraph quoting the welcome text for a blank editor.
  return /^(?:#{1,6}\s*)?(?:欢迎使用\s*Markdown\s*编辑器|你好！\s*这是你第一次使用\s*Markdown\s*编辑器)[！!。]?$/i.test(t);
}

export async function snapshotCsdnDom(wc: WebContents): Promise<CsdnDomSnapshot> {
  const url = wc.getURL() || '';
  if (wc.isDestroyed()) {
    return {
      url,
      state: 'unknown',
      hasTitleInput: false,
      hasMdEditor: false,
      hasSaveButton: false,
      titleValue: '',
      mdText: '',
      saveStatusText: '',
      markdownImageLinks: [],
      previewImages: []
    };
  }

  try {
    return (await wc.executeJavaScript(`(() => {
      const href = location.href || '';
      const rawText = (document.body && document.body.innerText) ? document.body.innerText : '';
      const loginHit = /passport\\.csdn\\.net/i.test(href) || /\\/login(?:[/?#]|$)/i.test(href);

      const titleEl = document.querySelector('input.article-bar__title, input[placeholder*="标题"]');
      const mdEl = document.querySelector('.editor__inner[contenteditable="true"], .editor__inner');
      const saveBtn = [...document.querySelectorAll('button.btn-save, button[data-title="保存草稿"], button[title="保存草稿"], button')]
        .find(b => {
          const r = b.getBoundingClientRect();
          const txt = (b.innerText || b.getAttribute('data-title') || b.getAttribute('title') || '').trim();
          return r.width > 0 && r.height > 0 && txt.includes('保存草稿') && !txt.includes('发布');
        }) || null;

      // Chromium's innerText can add a layout newline around an empty
      // contenteditable line (<div><br></div>). Read one line per simple DIV
      // instead, but fall back to native innerText for nested/rich editors.
      const readMarkdownText = (root) => {
        if (!root) return '';
        const fallback = String(root.innerText || '');
        const lines = [];
        let first = '';
        let hasLineBlocks = false;
        for (const node of root.childNodes) {
          if (node.nodeType === Node.TEXT_NODE && !hasLineBlocks) {
            first += node.nodeValue || '';
          } else if (node instanceof HTMLDivElement) {
            const layout = getComputedStyle(node);
            if (layout.display !== 'block' || layout.visibility !== 'visible') return fallback;
            const isEmptyLine = node.childNodes.length === 1 && node.firstChild instanceof HTMLBRElement;
            const isSimpleLine = isEmptyLine || [...node.childNodes].every(n => n.nodeType === Node.TEXT_NODE);
            if (!isSimpleLine) return fallback;
            hasLineBlocks = true;
            lines.push(isEmptyLine ? '' : String(node.textContent || ''));
          } else return fallback;
        }
        if (!hasLineBlocks) return fallback;
        return (first ? [first, ...lines] : lines).join('\\n');
      };
      const mdText = readMarkdownText(mdEl);
      const links = [...mdText.matchAll(/!\\[[^\\]]*\\]\\((https?:\\/\\/[^)\\s]+)\\)/g)].map(m => m[1]);

      const previewImages = [...document.querySelectorAll('img')]
        .filter((img) => {
          if (!img.complete || img.naturalWidth < 120 || img.naturalHeight < 80) return false;
          const src = img.currentSrc || img.src || '';
          if (!/^https?:/.test(src)) return false;
          if (/avatar|profile|logo|icon/i.test(src) || /avatar/i.test(img.className || '')) return false;
          const r = img.getBoundingClientRect();
          return r.width >= 40 && r.height >= 40;
        })
        .map((img) => ({ src: img.currentSrc || img.src, width: img.naturalWidth, height: img.naturalHeight }));

      const dedupImgs = [];
      const seen = new Set();
      for (const im of previewImages) {
        if (!seen.has(im.src)) {
          seen.add(im.src);
          dedupImgs.push(im);
        }
      }

      const saveStatusText = [...document.querySelectorAll('span, div')]
        .map(n => (n.innerText || '').trim())
        .find(t => t.startsWith('文章已保存') || t.includes('保存成功')) || '';

      let state = 'unknown';
      if (loginHit) state = 'login_required';
      else if (href.includes('mp.csdn.net/mp_blog/manage')) state = 'draftbox';
      else if (mdEl && mdEl.getBoundingClientRect().width > 0) state = 'editor_ready';

      return {
        url: href,
        state,
        hasTitleInput: Boolean(titleEl),
        hasMdEditor: Boolean(mdEl && mdEl.getBoundingClientRect().width > 0),
        hasSaveButton: Boolean(saveBtn),
        titleValue: titleEl ? String(titleEl.value || '') : '',
        mdText,
        saveStatusText,
        markdownImageLinks: links,
        previewImages: dedupImgs
      };
    })()`, true)) as CsdnDomSnapshot;
  } catch {
    return {
      url,
      state: 'loading',
      hasTitleInput: false,
      hasMdEditor: false,
      hasSaveButton: false,
      titleValue: '',
      mdText: '',
      saveStatusText: '',
      markdownImageLinks: [],
      previewImages: []
    };
  }
}

export async function inspectCsdnPage(wc: WebContents): Promise<AdapterResult> {
  const snap = await snapshotCsdnDom(wc);
  return {
    ok: snap.state === 'editor_ready' || snap.state === 'draftbox',
    platform: 'csdn',
    status: snap.state,
    message:
      snap.state === 'login_required'
        ? 'CSDN 当前需要登录。可拖拽右侧 CSDN 卡片边框拉宽后再扫码登录。'
        : snap.state === 'editor_ready'
          ? `CSDN Markdown 编辑器就绪（已检测图片外链 ${snap.markdownImageLinks.length} 处，保存草稿按钮:${snap.hasSaveButton ? '可用' : '未见'}）。`
          : snap.state === 'draftbox'
            ? '当前位于 CSDN 内容管理/草稿箱页，点击「编辑」将直接在当前卡片内重开。'
            : `CSDN 页面加载中或位于其他页（${snap.url}）。`,
    details: snap as unknown as Record<string, unknown>
  };
}

export async function fillCsdnDraft(
  wc: WebContents,
  draft: PlatformDraft,
  allImages: ImageAsset[]
): Promise<AdapterResult> {
  const title = draft.title.replace(/\r\n?/g, '\n').trim();
  const body = reopenMarkdown(draft.body).text;

  if (!title) {
    return { ok: false, platform: 'csdn', status: 'invalid_draft', message: 'CSDN 文章标题不能为空，请先在左侧填写。' };
  }
  if (!body) {
    return { ok: false, platform: 'csdn', status: 'invalid_draft', message: 'CSDN 正文不能为空，请先生成或填写。' };
  }

  const requestedImages = [...new Set(draft.imageIds)];
  const boundImages = requestedImages
    .map(id => allImages.find(img => img.id === id))
    .filter((img): img is ImageAsset => {
      try {
        return Boolean(img && fs.statSync(img.path, {throwIfNoEntry:false})?.isFile());
      } catch {
        return false;
      }
    });
  if (boundImages.length !== requestedImages.length) {
    return { ok: false, platform: 'csdn', status: 'image_file_missing',
      message: '本次勾选的配图有文件缺失或不可读，未修改网页稿件。请重新选择素材。' };
  }


  let snap = await snapshotCsdnDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'csdn',
      status: 'login_required',
      message: 'CSDN 尚未登录，本地稿件已保留。请先拉宽右侧 CSDN 卡片完成登录。',
      manualSteps: ['拖拽右侧 CSDN 卡片边框拉宽以完整露出登录二维码', '扫码登录后再点击「填入 CSDN 编辑页」']
    };
  }

  if (!snap.hasMdEditor || !snap.url.includes('editor.csdn.net/md')) {
    if ((snap.titleValue.trim() && snap.titleValue.trim() !== title) ||
        (normalizeText(snap.mdText) && !isDefaultCsdnTemplate(snap.mdText))) {
      return {
        ok: false, platform: 'csdn', status: 'existing_content',
        message: '右侧 CSDN 页面有未确认的内容，未跳转或覆盖。请先保存或打开空白编辑页。'
      };
    }
    await wc.loadURL(CSDN_EDITOR_URL);
    const deadline = Date.now() + 14000;
    while (Date.now() < deadline) {
      await pause(350);
      snap = await snapshotCsdnDom(wc);
      if (snap.state === 'login_required') {
        return {
          ok: false,
          platform: 'csdn',
          status: 'login_required',
          message: '打开 CSDN Markdown 编辑器时跳转到登录页，请先登录。'
        };
      }
      if (snap.hasMdEditor) break;
    }
  }

  if (!snap.hasMdEditor) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'editor_unavailable',
      message: '未能在 14 秒内等到 CSDN Markdown 编辑器就绪，请在右侧页面检查网络或手动粘贴。',
      manualSteps: ['确认右侧 CSDN 卡片已打开 https://editor.csdn.net/md/', '点击左侧「一键复制正文」手动粘贴到编辑器']
    };
  }

  // Existing-content safety guard (allows clearing CSDN's built-in welcome guide)
  const existingMd = normalizeText(snap.mdText);
  const existingTitle = snap.titleValue.trim();
  const sameBody = reopenMarkdown(snap.mdText).text === body;
  const differentTitle = !!existingTitle && existingTitle !== title;
  const differentBody = !!existingMd && !sameBody && (Boolean(existingTitle) || !isDefaultCsdnTemplate(existingMd));
  if (differentTitle || differentBody) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'existing_content',
      message: '右侧 CSDN 编辑器中已有其他文章草稿，已按安全护栏阻止覆盖。',
      manualSteps: ['如需新填本篇，请点击左侧「写新文章」打开全新 CSDN 编辑器', '或一键复制正文在右侧手工合并']
    };
  }

  // Step 1: Fill title via native setter + focus + input event
  await wc.executeJavaScript(`((nextTitle) => {
    const el = document.querySelector('input.article-bar__title, input[placeholder*="标题"]');
    if (!el) return false;
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(el, nextTitle);
    else el.value = nextTitle;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }));
    return true;
  })(${JSON.stringify(title)})`, true);
  await pause(250);

  // Step 2: Focus Markdown editor, select all, clear, and insert Markdown body via CDP
  await wc.executeJavaScript(`(() => {
    const md = document.querySelector('.editor__inner[contenteditable="true"]');
    if (!md) return false;
    md.focus();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(md);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return true;
  })()`, true);
  await pause(120);
  await cdpPressShortcut(wc, 'a', 'KeyA', 65, 2); // Ctrl+A
  await pause(100);
  await cdpPressShortcut(wc, 'Backspace', 'Backspace', 8, 0);
  await pause(150);

  // Insert the complete Markdown in a single text event. Raw synthetic Enter
  // is not guaranteed to create paragraph breaks in Chromium contenteditable.
  await cdpInsertText(wc, body);
  await pause(350);

  // Step 3: Upload bound local images through CSDN image dialog -> <input type="file">
  let uploadedImagesCount = 0;
  const failedImages: string[] = [];

  for (const img of boundImages) {
    const beforeSnap = await snapshotCsdnDom(wc);
    const linksBefore = beforeSnap.markdownImageLinks.length;

    // Move caret to end and add newline
    await wc.executeJavaScript(`(() => {
      const md = document.querySelector('.editor__inner[contenteditable="true"]');
      if (!md) return;
      md.focus();
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(md);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    })()`, true);
    await cdpPressShortcut(wc, 'Enter', 'Enter', 13, 0);
    await pause(150);

    // Click image upload toolbar button
    const clickedImgBtn = (await wc.executeJavaScript(`(() => {
      const btn = document.querySelector('button[data-title*="图片"], button[title*="图片"], button[aria-label*="图片"]');
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    })()`, true)) as boolean;

    if (!clickedImgBtn) {
      await cdpPressShortcut(wc, 'G', 'KeyG', 71, 2 | 8); // Ctrl+Shift+G
    }
    await pause(1100);

    const fileRes = await cdpSetFileInputFiles(
      wc,
      'input[type="file"]:not(.cfw-file-input):not([accept=".md"])',
      [img.path],
      true
    );

    if (!fileRes.ok) {
      failedImages.push(img.name);
      // Close dialog if open
      await cdpPressShortcut(wc, 'Escape', 'Escape', 27, 0);
      await pause(300);
      continue;
    }

    let gotNewLink = false;
    const uploadDeadline = Date.now() + 14000;
    while (Date.now() < uploadDeadline) {
      await pause(450);
      const cur = await snapshotCsdnDom(wc);
      if (cur.markdownImageLinks.length > linksBefore) {
        gotNewLink = true;
        uploadedImagesCount += 1;
        break;
      }
    }

    if (!gotNewLink) {
      failedImages.push(img.name);
      await cdpPressShortcut(wc, 'Escape', 'Escape', 27, 0);
      await pause(300);
    }
  }

  // Final readback
  const after = await snapshotCsdnDom(wc);
  const titleVerified = after.titleValue.trim() === title;
  const afterBody = reopenMarkdown(after.mdText, uploadedImagesCount);
  const bodyVerified = body.length > 0 && (afterBody.text === body ||
    (uploadedImagesCount > 0 && afterBody.withoutImageAppendix === body));
  const allImagesUploaded = failedImages.length === 0 && uploadedImagesCount === requestedImages.length;
  const textAndImagesOk = titleVerified && bodyVerified && allImagesUploaded;
  const hasAttachedVideo = Boolean(draft.videoAssetId);

  if (hasAttachedVideo) {
    return {
      ok: false,
      platform: 'csdn',
      status: textAndImagesOk ? 'manual_video_pending' : 'filled_partial',
      message: textAndImagesOk
        ? `CSDN 标题、正文与已选图片已填入（已上传 ${uploadedImagesCount}/${boundImages.length} 张配图），但视频未填入（当前未接入 CSDN 视频上传或正文插视频）。不得视为视频成功；本地视频与稿件仍在。`
        : `CSDN 已尝试填入，但视频未填入（当前未接入），且部分内容待核（标题:${titleVerified ? '一致' : '待核'} / 正文:${bodyVerified ? '已落入' : '待核'} / 图片成功 ${uploadedImagesCount}/${boundImages.length}）。本地视频与稿件已保留。`,
      details: {
        titleVerified,
        bodyVerified,
        uploadedImagesCount,
        expectedImagesCount: boundImages.length,
        failedImages,
        markdownImageLinks: after.markdownImageLinks,
        videoAssetId: draft.videoAssetId,
        videoSupported: false,
        videoInserted: false,
        videoReason: 'csdn_video_unintegrated',
        textAndImagesOk
      },
      manualSteps: [
        '当前 CSDN 适配器仅支持 Markdown 标题/正文与本地图片，未接入视频自动上传或插视频；视频未填入',
        '如需发布含视频文章，请在右侧 CSDN 编辑页手动选择官方视频入口补充，本地视频仍在',
        ...(failedImages.length > 0
          ? [`以下图片未通过弹窗自动上传成功，请在右侧 CSDN 工具栏点击「图片」手工上传：${failedImages.join('、')}`]
          : [])
      ]
    };
  }

  return {
    ok: textAndImagesOk,
    platform: 'csdn',
    status: textAndImagesOk ? 'filled_verified' : 'filled_partial',
    message: textAndImagesOk
      ? `CSDN 编辑页已填入并回读通过（标题一致、正文已落入、已上传 ${uploadedImagesCount}/${boundImages.length} 张配图外链）。下一步请点击「存为 CSDN 草稿」（绝不点发布）。`
      : `CSDN 已填入，但存在未完成项（标题:${titleVerified ? '一致' : '待核'} / 正文:${bodyVerified ? '已落入' : '待核'} / 图片成功 ${uploadedImagesCount}/${boundImages.length}）。本地稿件已保留。`,
    details: {
      titleVerified,
      bodyVerified,
      uploadedImagesCount,
      expectedImagesCount: boundImages.length,
      failedImages,
      markdownImageLinks: after.markdownImageLinks
    },
    manualSteps:
      failedImages.length > 0
        ? [`以下图片未通过弹窗自动上传成功，请在右侧 CSDN 工具栏点击「图片」手工上传：${failedImages.join('、')}`]
        : undefined
  };
}

export interface SaveCsdnDraftOptions {
  /** 点击后等待「本次」回执的总时长，默认 7000ms（仅为测试注入更短的等待）。 */
  confirmTimeoutMs?: number;
  /** 轮询间隔，默认 350ms。 */
  pollIntervalMs?: number;
}

export async function saveCsdnDraft(
  wc: WebContents,
  draft: PlatformDraft,
  options: SaveCsdnDraftOptions = {}
): Promise<AdapterResult> {
  const confirmTimeoutMs = Math.max(0, options.confirmTimeoutMs ?? 7000);
  const pollIntervalMs = Math.max(0, options.pollIntervalMs ?? 350);
  const snap = await snapshotCsdnDom(wc);
  if (snap.state === 'login_required') {
    return { ok: false, platform: 'csdn', status: 'login_required', message: 'CSDN 登录已失效，请重新登录后保存草稿。' };
  }

  const clicked = (await wc.executeJavaScript(`(() => {
    const candidates = [...document.querySelectorAll('button.btn-save, button[data-title="保存草稿"], button[title="保存草稿"], button')];
    const saveBtn = candidates.find((b) => {
      const r = b.getBoundingClientRect();
      const label = (b.innerText || b.getAttribute('data-title') || b.getAttribute('title') || '').trim();
      return r.width > 0 && r.height > 0 && label.includes('保存草稿') && !label.includes('发布');
    });
    if (!saveBtn) return false;
    saveBtn.click();
    return true;
  })()`, true)) as boolean;

  if (!clicked) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'save_button_missing',
      message: '未能定位 CSDN「保存草稿」按钮，本地稿件已保留，请在右侧页面手动点击「保存草稿」（绝不点发布文章）。',
      manualSteps: ['在右侧 CSDN 编辑器顶部/底部手动点击「保存草稿」', '看到「文章已保存」提示后，再点击「去 CSDN 草稿箱重开」']
    };
  }

  // 只认「点击之后新出现」的回执：点击前页面上已有的 articleId 或成功提示
  // 不能证明本次写入，静态成功文案也不能被当作结果推测。
  const articleIdBefore = readArticleId(snap.url);
  const statusTextBefore = snap.saveStatusText;
  const deadline = Date.now() + confirmTimeoutMs;
  let after = snap;
  let confirmReason: 'new_status_text' | 'article_id_assigned' | 'article_id_changed' | 'none' = 'none';
  let newStatusText = '';
  let articleIdAfter = articleIdBefore;
  while (Date.now() < deadline) {
    if (pollIntervalMs > 0) await pause(pollIntervalMs);
    after = await snapshotCsdnDom(wc);
    newStatusText = after.saveStatusText && after.saveStatusText !== statusTextBefore ? after.saveStatusText : '';
    articleIdAfter = readArticleId(after.url);
    if (newStatusText) {
      confirmReason = 'new_status_text';
      break;
    }
    if (articleIdAfter && articleIdAfter !== articleIdBefore) {
      confirmReason = articleIdBefore ? 'article_id_changed' : 'article_id_assigned';
      break;
    }
    if (pollIntervalMs <= 0) break;
  }

  const confirmed = confirmReason !== 'none';
  const receiptLabel =
    confirmReason === 'new_status_text'
      ? newStatusText
      : confirmReason === 'article_id_changed'
        ? `articleId ${articleIdBefore} → ${articleIdAfter}`
        : confirmReason === 'article_id_assigned'
          ? `本次分配 articleId ${articleIdAfter}`
          : '';
  return {
    ok: confirmed,
    platform: 'csdn',
    status: confirmed ? 'draft_saved' : 'draft_unverified',
    message: confirmed
      ? `CSDN 草稿保存已确认（${receiptLabel}），保存的是右侧网页里的当前稿件。下一步可前往草稿箱点击「编辑」，将在当前卡片内重开核对。`
      : `已点击「保存草稿」，但点击后没有出现新的「文章已保存」提示，articleId 也未变化（仍是 ${articleIdBefore || '无'}），本次写入未核实。请点击「去 CSDN 草稿箱」重开人工核对。`,
    details: {
      url: after.url,
      saveStatusText: after.saveStatusText,
      previousSaveStatusText: statusTextBefore,
      articleIdBefore,
      articleIdAfter,
      confirmReason,
      markdownImageLinksCount: after.markdownImageLinks.length,
      ...(confirmed ? {
        draftId: csdnReceiptId(after.url) || null,
        draftEditUrl: csdnReceiptId(after.url) ? after.url : null,
        imageSources: reopenMarkdown(snap.mdText).imageSources,
        savedContent: { title: snap.titleValue, body: snap.mdText, imageIds: draft.imageIds }
      } : {})
    },
    manualSteps: confirmed
      ? undefined
      : ['确认右侧 CSDN 页面未弹出错误提示', '进入草稿箱列表核对是否存在对应标题的草稿']
  };
}

export async function verifyCsdnReopenedDraft(
  wc: WebContents,
  draft: PlatformDraft,
  _allImages: ImageAsset[],
  expected: CsdnExpectedDraft = {}
): Promise<AdapterResult> {
  const snap = await snapshotCsdnDom(wc);
  if (snap.state === 'login_required') {
    return { ok: false, platform: 'csdn', status: 'login_required', message: 'CSDN 当前处于登录页，无法核对。' };
  }
  if (!snap.hasMdEditor) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'not_in_editor',
      message: '右侧 CSDN 卡片当前不在编辑页。请先从草稿箱重开目标草稿，再核对。',
      manualSteps: ['去 CSDN 草稿箱点击目标文章的「编辑」', '加载完毕后点击「核对重开页」']
    };
  }

  const expectedDraftId = /^\d+$/.test(expected.draftId || '') ? expected.draftId! : csdnReceiptId(expected.draftEditUrl);
  const actualDraftId = csdnReceiptId(snap.url);
  const identityMatch = Boolean(expectedDraftId && expectedDraftId === actualDraftId);
  const identityMismatch = Boolean(expectedDraftId && actualDraftId && !identityMatch);
  const actualTitle = snap.titleValue.trim();
  const titleMatch = Boolean(draft.title.trim() && actualTitle === draft.title.trim());
  const expectedBody = reopenMarkdown(draft.body);
  const actualBody = reopenMarkdown(snap.mdText);
  const expectedSources = expected.imageSources ?? (expectedBody.imageSources.length ? expectedBody.imageSources : undefined);
  const expectedImgCount = new Set(draft.imageIds).size;
  const countMatch = actualBody.imageSources.length >= expectedImgCount;
  const imageIdentityMatch = expectedSources
    ? actualBody.imageSources.length === expectedSources.length &&
      actualBody.imageSources.every((src, index) => src === expectedSources[index])
    : expectedImgCount === 0 && actualBody.imageSources.length === 0;
  const bodyMatch = Boolean(expectedBody.text && (expectedBody.text === actualBody.text ||
    (expectedBody.imageSources.length === 0 && expectedBody.text === actualBody.withoutImageAppendix)));
  const imageMatch = countMatch && (expectedSources === undefined || imageIdentityMatch);
  const contentMatch = titleMatch && bodyMatch && imageMatch;
  const ok = contentMatch && identityMatch && imageIdentityMatch;
  const status = identityMismatch || !contentMatch ? 'reopen_mismatch' : ok ? 'reopen_verified' : 'reopen_content_only';
  const message = identityMismatch
    ? 'CSDN 当前稿件编号与保存回执不符，不能视为原草稿。'
    : !contentMatch
      ? 'CSDN 重开核对发现差异：' + [
          !titleMatch ? '标题' : '', !bodyMatch ? '正文' : '', !imageMatch ? '配图' : ''
        ].filter(Boolean).join('、') + '。'
      : ok
        ? 'CSDN 重开核对通过：同一草稿、完整标题与正文，配图引用一致。'
        : !identityMatch
          ? 'CSDN 内容相符，但没有可匹配的保存稿件编号，未核实是否为同一草稿。'
          : 'CSDN 草稿编号、标题及正文相符，但配图仅能核对数量，未核实是否为原图。';

  return {
    ok, platform: 'csdn', status, message,
    details: {
      url: snap.url, expectedDraftId, actualDraftId, identityMatch, identityMismatch,
      titleMatch, bodyMatch, imageMatch, imageIdentityMatch, actualTitle,
      expectedBodyChars: expectedBody.text.replace(/\s+/g, '').length,
      actualBodyChars: actualBody.text.replace(/\s+/g, '').length,
      markdownImageLinksCount: actualBody.imageSources.length,
      previewImagesCount: snap.previewImages.length, expectedImgCount
    }
  };
}

export async function probeCsdnInputEcho(wc: WebContents): Promise<AdapterResult> {
  const snap = await snapshotCsdnDom(wc);
  if (!snap.hasTitleInput || !snap.hasMdEditor) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'editor_not_ready',
      message: 'CSDN 标题框或 Markdown 编辑区尚未就绪。'
    };
  }
  const focused = (await wc.executeJavaScript(`(() => {
    const el = document.querySelector('input.article-bar__title, input[placeholder*="标题"]');
    if (!el) return false;
    el.focus();
    return document.activeElement === el;
  })()`, true)) as boolean;
  return {
    ok: Boolean(focused),
    platform: 'csdn',
    status: focused ? 'input_focus_verified' : 'input_focus_failed',
    message: focused ? 'CSDN 标题输入框可正常获焦。' : 'CSDN 标题框未能获焦。'
  };
}
