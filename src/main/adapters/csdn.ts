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

function isDefaultCsdnTemplate(text: string): boolean {
  const t = normalizeText(text);
  if (!t) return true;
  return (
    t.includes('欢迎使用Markdown编辑器') ||
    t.includes('你好！ 这是你第一次使用 Markdown编辑器') ||
    t.length <= 12
  );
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

      const mdText = mdEl ? String(mdEl.innerText || '') : '';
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
  const body = normalizeText(draft.body);

  if (!title) {
    return { ok: false, platform: 'csdn', status: 'invalid_draft', message: 'CSDN 文章标题不能为空，请先在左侧填写。' };
  }
  if (!body) {
    return { ok: false, platform: 'csdn', status: 'invalid_draft', message: 'CSDN 正文不能为空，请先生成或填写。' };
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
  if (
    !isDefaultCsdnTemplate(existingMd) &&
    existingMd !== body &&
    !existingMd.includes(body.slice(0, Math.min(50, body.length))) &&
    existingTitle !== title
  ) {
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

  // Insert body cleanly line by line so CSDN's CodeMirror/cledit preserves newlines
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].length > 0) {
      await cdpInsertText(wc, lines[i]);
    }
    if (i < lines.length - 1) {
      await cdpPressShortcut(wc, 'Enter', 'Enter', 13, 0);
    }
  }
  await pause(350);

  // Step 3: Upload bound local images through CSDN image dialog -> <input type="file">
  const boundImages = draft.imageIds
    .map((id) => allImages.find((img) => img.id === id))
    .filter((img): img is ImageAsset => Boolean(img && fs.existsSync(img.path)));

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
  const firstLine = lines.find((l) => l.trim().length > 4) || body.slice(0, 20);
  const bodyVerified = normalizeText(after.mdText).includes(firstLine.trim().slice(0, 30));
  const allImagesUploaded = failedImages.length === 0;

  return {
    ok: titleVerified && bodyVerified && allImagesUploaded,
    platform: 'csdn',
    status: titleVerified && bodyVerified && allImagesUploaded ? 'filled_verified' : 'filled_partial',
    message:
      titleVerified && bodyVerified && allImagesUploaded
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

export async function saveCsdnDraft(wc: WebContents, draft: PlatformDraft): Promise<AdapterResult> {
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

  const deadline = Date.now() + 7000;
  let after = snap;
  while (Date.now() < deadline) {
    await pause(350);
    after = await snapshotCsdnDom(wc);
    if (after.saveStatusText || /articleId=\d+/i.test(after.url)) {
      break;
    }
  }

  const confirmed = Boolean(after.saveStatusText || /articleId=\d+/i.test(after.url));
  return {
    ok: confirmed,
    platform: 'csdn',
    status: confirmed ? 'draft_saved' : 'draft_unverified',
    message: confirmed
      ? `CSDN 草稿保存已确认（${after.saveStatusText || '已分配 articleId'}，标题「${draft.title.trim()}」）。下一步可前往草稿箱点击「编辑」，将在当前卡片内重开核对。`
      : '已点击「保存草稿」，但未在 7 秒内检测到「文章已保存」状态提示。请点击「去 CSDN 草稿箱」重开人工核对。',
    details: {
      url: after.url,
      saveStatusText: after.saveStatusText,
      markdownImageLinksCount: after.markdownImageLinks.length
    },
    manualSteps: confirmed
      ? undefined
      : ['确认右侧 CSDN 页面未弹出错误提示', '进入草稿箱列表核对是否存在对应标题的草稿']
  };
}

export async function verifyCsdnReopenedDraft(
  wc: WebContents,
  draft: PlatformDraft,
  allImages: ImageAsset[]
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
      message: '右侧 CSDN 卡片当前不在编辑页。请先在草稿箱列表点击目标草稿的「编辑」（会在本卡片内打开），再点本按钮核对。',
      manualSteps: ['点击「去 CSDN 草稿箱」→ 切换到「草稿箱」标签', '点击对应文章的「编辑」（确认在本卡片内重开而非弹出独立窗）', '加载完毕后点击「核对重开页」']
    };
  }

  const expectedTitle = draft.title.trim();
  const expectedBody = normalizeText(draft.body);
  const expectedImgCount = draft.imageIds.filter((id) => allImages.some((img) => img.id === id)).length;

  const actualTitle = snap.titleValue.trim();
  const actualMd = normalizeText(snap.mdText);
  const firstMeaningfulLine =
    expectedBody
      .split('\n')
      .map((s) => s.trim())
      .find((s) => s.length >= 6) || expectedBody.slice(0, 20);

  const titleMatch = expectedTitle.length > 0 && actualTitle === expectedTitle;
  const bodyMatch = firstMeaningfulLine.length > 0 && actualMd.includes(firstMeaningfulLine.slice(0, 32));
  const imageMatch =
    expectedImgCount === 0
      ? true
      : snap.markdownImageLinks.length >= expectedImgCount || snap.previewImages.length >= expectedImgCount;

  const ok = titleMatch && bodyMatch && imageMatch;
  return {
    ok,
    platform: 'csdn',
    status: ok ? 'reopen_verified' : 'reopen_mismatch',
    message: ok
      ? `CSDN 草稿箱同卡重开核对通过：标题一致、正文完整、检测到 ${snap.markdownImageLinks.length} 处外链图片与 ${snap.previewImages.length} 张已加载预览图。`
      : `CSDN 重开核对发现差异：标题(${titleMatch ? '通过' : `期望「${expectedTitle}」实际「${actualTitle}」`})、正文(${bodyMatch ? '通过' : '未匹配'})、图片外链(${snap.markdownImageLinks.length}/${expectedImgCount})。`,
    details: {
      url: snap.url,
      titleMatch,
      bodyMatch,
      imageMatch,
      actualTitle,
      markdownImageLinksCount: snap.markdownImageLinks.length,
      previewImagesCount: snap.previewImages.length,
      expectedImgCount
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
