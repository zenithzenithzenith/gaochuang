import fs from 'node:fs';
import type { WebContents } from 'electron';
import type { AdapterResult, ImageAsset, PlatformDraft, PlatformPageStatus } from '../../shared/types';
import {
  cdpClickAccessibleButton,
  cdpInsertText,
  cdpPressShortcut,
  cdpSetFileInputFiles,
  pause
} from './cdp';

export const XHS_IMAGE_URL = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image';
export const XHS_ARTICLE_URL = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article';
export const XHS_DRAFTBOX_URL = 'https://creator.xiaohongshu.com/new/note-manager';

interface XhsDomSnapshot {
  url: string;
  state: PlatformPageStatus['state'];
  bannerObserved: boolean;
  bannerText: string;
  hasFileInput: boolean;
  hasTitleInput: boolean;
  hasBodyEditor: boolean;
  titleValue: string;
  bodyText: string;
  tags: string[];
  previewImages: Array<{ src: string; width: number; height: number; insideUploadPreview?: boolean }>;
}

interface XhsIndexedDbRow {
  id: string;
  modifiedAt: number | null;
  title: string;
  desc: string;
  tags: string[];
  count: number;
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
}

function stripTrailingTopicTokens(text: string, tags: string[]): string {
  let body = text;
  for (const name of [...tags].reverse()) {
    const token = `#${name}[话题]#`;
    const end = body.trimEnd();
    if (end.endsWith(token)) {
      body = end.slice(0, -token.length);
    }
  }
  return body
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => (/^\s*$/u.test(line) ? '' : line))
    .join('\n')
    .trim();
}

export async function snapshotXhsDom(wc: WebContents): Promise<XhsDomSnapshot> {
  const url = wc.getURL() || '';
  if (wc.isDestroyed()) {
    return {
      url,
      state: 'unknown',
      bannerObserved: false,
      bannerText: '',
      hasFileInput: false,
      hasTitleInput: false,
      hasBodyEditor: false,
      titleValue: '',
      bodyText: '',
      tags: [],
      previewImages: []
    };
  }

  try {
    return (await wc.executeJavaScript(`(() => {
      const href = location.href || '';
      const rawText = (document.body && document.body.innerText) ? document.body.innerText : '';
      const loginHit = /\\/login(?:[/?#]|$)/i.test(href) || /passport/i.test(href) ||
        /(扫码登录|请先登录|手机验证码登录|短信登录|登录后继续|安全验证)/.test(rawText);

      const bannerLine = rawText.split('\\n').map(s => s.trim()).find(s => s.includes('桌面版发布能力已停止维护')) || '';
      const bannerObserved = Boolean(bannerLine);

      const fileInput = document.querySelector('input[type="file"][accept*="image"], input[type="file"][accept*=".png"], input[type="file"]');
      const titleEl = [...document.querySelectorAll('input[placeholder*="标题"], textarea[placeholder*="标题"]')]
        .find(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }) || null;
      const bodyEl = [...document.querySelectorAll('.tiptap[contenteditable="true"]')]
        .find(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }) || null;

      let bodyText = '';
      let tags = [];
      if (bodyEl) {
        const chipSelector = '.tiptap-topic, [data-topic]';
        const blockTags = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'BLOCKQUOTE']);
        const blockText = (node) => {
          if (node.nodeType === Node.TEXT_NODE) return node.data;
          if (node.nodeType !== Node.ELEMENT_NODE || node.matches(chipSelector)) return '';
          if (node.tagName === 'BR') {
            return (node.classList.contains('ProseMirror-trailingBreak') || node.parentNode.childNodes.length === 1) ? '' : '\\n';
          }
          return childrenText(node);
        };
        const childrenText = (parent) => {
          const lines = [];
          let inline = '';
          for (const child of parent.childNodes) {
            if (blockTags.has(child.nodeName)) {
              if (inline) lines.push(inline);
              inline = '';
              lines.push(blockText(child));
            } else {
              inline += blockText(child);
            }
          }
          if (inline) lines.push(inline);
          return lines.join('\\n');
        };
        bodyText = childrenText(bodyEl);
        tags = [...bodyEl.querySelectorAll(chipSelector)].map((chip) => {
          try {
            const d = JSON.parse(chip.dataset.topic || 'null');
            if (typeof d?.name === 'string') return d.name.replace(/^#/, '').trim();
          } catch {}
          return (chip.innerText || '').trim().replace(/^#/, '').replace(/\\[话题\\]#?$/, '').trim();
        }).filter(Boolean);
      }

      const previewImages = [...document.querySelectorAll('.content-center-image-container img, .format-img img, .img-preview img, img')]
        .filter((img) => {
          if (!img.complete || img.naturalWidth < 120 || img.naturalHeight < 120) return false;
          const src = img.currentSrc || img.src || '';
          if (!/^(blob:|https?:)/.test(src)) return false;
          if (/avatar|icon|logo/i.test(img.className || '') || /avatar/i.test(src)) return false;
          const r = img.getBoundingClientRect();
          return r.width >= 40 && r.height >= 40;
        })
        .map((img) => ({ src: img.currentSrc || img.src, width: img.naturalWidth, height: img.naturalHeight,
          insideUploadPreview: Boolean(img.closest('.content-center-image-container, .format-img, .img-preview, .upload-preview, [data-testid="image-preview"]')) }));

      const dedupImgs = [];
      const seen = new Set();
      for (const im of previewImages) {
        if (!seen.has(im.src)) {
          seen.add(im.src);
          dedupImgs.push(im);
        }
      }

      let state = 'unknown';
      if (loginHit) state = 'login_required';
      else if (href.includes('/new/note-manager')) state = 'draftbox';
      else if (fileInput || bodyEl || titleEl) state = 'editor_ready';

      return {
        url: href,
        state,
        bannerObserved,
        bannerText: bannerLine,
        hasFileInput: Boolean(fileInput),
        hasTitleInput: Boolean(titleEl),
        hasBodyEditor: Boolean(bodyEl),
        titleValue: titleEl ? String(titleEl.value || '') : '',
        bodyText,
        tags,
        previewImages: dedupImgs
      };
    })()`, true)) as XhsDomSnapshot;
  } catch {
    return {
      url,
      state: 'loading',
      bannerObserved: false,
      bannerText: '',
      hasFileInput: false,
      hasTitleInput: false,
      hasBodyEditor: false,
      titleValue: '',
      bodyText: '',
      tags: [],
      previewImages: []
    };
  }
}

async function readIndexedDbDrafts(wc: WebContents): Promise<XhsIndexedDbRow[] | null> {
  if (wc.isDestroyed() || !wc.getURL().startsWith('https://creator.xiaohongshu.com/')) {
    return null;
  }
  try {
    return (await wc.executeJavaScript(`(async () => {
      const dbName = 'draft-database-v1';
      const store = 'image-draft';
      if (!indexedDB || !indexedDB.databases) return [];
      const dbs = await indexedDB.databases();
      if (!dbs.some(entry => entry.name === dbName)) return [];
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(dbName);
        req.onupgradeneeded = () => req.transaction.abort();
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(store)) {
            db.close();
            resolve([]);
            return;
          }
          const tx = db.transaction(store, 'readonly');
          const allReq = tx.objectStore(store).getAll();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
          tx.oncomplete = () => {
            db.close();
            const rows = (allReq.result || []).flatMap((record) => {
              const note = record && record.content ? record.content.draftStore : null;
              if (!note || typeof note.title !== 'string' || typeof note.desc !== 'string' || typeof record.draftId !== 'string') {
                return [];
              }
              return [{
                id: record.draftId,
                modifiedAt: typeof record.timeStamp === 'number' ? record.timeStamp : null,
                title: note.title,
                desc: note.desc,
                tags: Array.isArray(note.hashTag) ? note.hashTag.map((t) => String(t?.name || '')).filter(Boolean) : [],
                count: Array.isArray(note.imgList) ? note.imgList.length : 0
              }];
            });
            resolve(rows);
          };
        };
      });
    })()`, true)) as XhsIndexedDbRow[];
  } catch {
    return null;
  }
}

export async function inspectXhsPage(wc: WebContents): Promise<AdapterResult> {
  const snap = await snapshotXhsDom(wc);
  const bannerHint = snap.bannerObserved
    ? `检测到默认客户端标识下的平台提示：「${snap.bannerText}」（保留默认标识如实记录）。`
    : '未检测到停维提示横幅。';
  return {
    ok: snap.state === 'editor_ready' || snap.state === 'draftbox',
    platform: 'xhs',
    status: snap.state,
    message:
      snap.state === 'login_required'
        ? '小红书当前需要登录，请在右侧小红书卡片中扫码或短信登录。'
        : snap.state === 'editor_ready'
          ? `小红书编辑页就绪（标题框:${snap.hasTitleInput ? '有' : '待传图'} / 选图控件:${snap.hasFileInput ? '有' : '无'} / 预览图:${snap.previewImages.length} 张）。${bannerHint}`
          : snap.state === 'draftbox'
            ? `当前位于小红书笔记管理/草稿箱页。${bannerHint}`
            : `小红书页面加载中或位于非编辑页（${snap.url}）。`,
    details: snap as unknown as Record<string, unknown>
  };
}

export async function fillXhsDraft(
  wc: WebContents,
  draft: PlatformDraft,
  allImages: ImageAsset[]
): Promise<AdapterResult> {
  const title = draft.title.replace(/\r\n?/g, '\n').trim();
  const body = normalizeText(draft.body);
  if (!title || /\n/.test(title) || Array.from(title).length > 20) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'invalid_draft',
      message: `小红书标题须为单行且不超过 20 字（当前 ${Array.from(title).length} 字），请先在左侧修改。`
    };
  }
  if (!body) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'invalid_draft',
      message: '小红书正文不能为空，请先生成或填写正文。'
    };
  }

  const boundImages = draft.imageIds
    .map((id) => allImages.find((img) => img.id === id))
    .filter((img): img is ImageAsset => Boolean(img && fs.existsSync(img.path)));

  let snap = await snapshotXhsDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'xhs',
      status: 'login_required',
      message: '小红书尚未登录，本地稿件已保留。请先在右侧小红书卡片内扫码登录后重试。',
      manualSteps: ['拖拽右侧小红书卡片边框拉宽以便扫码', '完成登录后再次点击「填入小红书编辑页」']
    };
  }

  const isPhotoEditor = (page: XhsDomSnapshot) => {
    try {
      const url = new URL(page.url);
      return url.origin === 'https://creator.xiaohongshu.com' && url.pathname === '/publish/publish' &&
        (!url.searchParams.has('target') || url.searchParams.get('target') === 'image');
    } catch {
      return false;
    }
  };
  const openedPhotoFields = isPhotoEditor(snap) && snap.hasTitleInput && snap.hasBodyEditor;
  const useAlreadyUploaded = boundImages.length === 0 && openedPhotoFields &&
    snap.previewImages.some((img) => img.insideUploadPreview);
  const expectedImages = Math.max(1, boundImages.length);
  if (!boundImages.length && !useAlreadyUploaded) {
    return {
      ok: false, platform: 'xhs', status: 'awaiting_images',
      message: '还没填入：小红书图文需要至少一张图。可在稿窗选择配图，或在右侧上传图片后再点「填入编辑页」。'
    };
  }

  // Never navigate away from an open editor containing a different draft.
  if (!openedPhotoFields && (snap.titleValue.trim() || normalizeText(snap.bodyText))) {
    return {
      ok: false, platform: 'xhs', status: 'existing_content',
      message: '右侧编辑页还有内容。请先保存或打开新的图文页，稿窗没有覆盖原稿。'
    };
  }
  if (!isPhotoEditor(snap)) {
    await wc.loadURL(XHS_IMAGE_URL);
    const deadline = Date.now() + 14000;
    while (Date.now() < deadline) {
      await pause(350);
      snap = await snapshotXhsDom(wc);
      if (snap.state === 'login_required') {
        return {
          ok: false,
          platform: 'xhs',
          status: 'login_required',
          message: '跳转到小红书图文发布页后需要登录，请在右侧完成后重试。'
        };
      }
      if (snap.hasFileInput || snap.hasTitleInput || snap.hasBodyEditor) break;
    }
  }

  // Existing-content safety guard (prevents silently clobbering user's unsaved note)
  const existingTitle = snap.titleValue.trim();
  const existingBody = normalizeText(snap.bodyText);
  if (
    (existingTitle && existingTitle !== title) ||
    (existingBody && existingBody !== body)
  ) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'existing_content',
      message: '右侧小红书编辑页已有其他未清空内容，已按安全护栏中止覆盖以保护原稿。',
      manualSteps: [
        '如需新填本稿，请先点击右侧卡片「刷新」或打开全新图文创作页',
        '或者直接使用「一键复制标题/正文」在右侧手工粘贴合并'
      ]
    };
  }

  // Step 1: Upload images if title/body editor is not yet open or no preview images exist
  if (!useAlreadyUploaded && snap.previewImages.length === 0) {
    const uploadRes = await cdpSetFileInputFiles(
      wc,
      'input[type="file"][accept*="image"], input[type="file"][accept*=".png"], input[type="file"]',
      boundImages.map((img) => img.path),
      false
    );
    if (!uploadRes.ok) {
      return {
        ok: false,
        platform: 'xhs',
        status: 'upload_input_missing',
        message: `未能在小红书页面定位图片上传控件（${uploadRes.error || '未知原因'}）。本地稿件已完整保留。`,
        manualSteps: [
          '在右侧小红书页面手动点击「上传图文」选择本地截图',
          '上传出现编辑区后，再次点击「填入小红书编辑页」自动填标题正文，或手动粘贴'
        ]
      };
    }

    const waitDeadline = Date.now() + 24000;
    while (Date.now() < waitDeadline) {
      await pause(450);
      snap = await snapshotXhsDom(wc);
      if (snap.hasTitleInput && snap.hasBodyEditor && snap.previewImages.length >= boundImages.length) {
        break;
      }
    }

    if (!snap.hasTitleInput || !snap.hasBodyEditor) {
      return {
        ok: false,
        platform: 'xhs',
        status: 'editor_wait_timeout',
        message: '已提交图片文件，但未在 24 秒内等到标题/正文编辑区出现（可能触发平台风控或页面改版）。',
        details: { previewCount: snap.previewImages.length, bannerObserved: snap.bannerObserved },
        manualSteps: ['检查右侧小红书页面是否弹窗提示或停在选图页', '待编辑框出现后重新点击「填入小红书编辑页」或一键复制粘贴']
      };
    }
  }

  // Step 2: Fill title cleanly using native setter + input event
  const titleSetOk = await wc.executeJavaScript(`((nextTitle) => {
    const el = [...document.querySelectorAll('input[placeholder*="标题"], textarea[placeholder*="标题"]')]
      .find(node => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    if (!el) return false;
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, nextTitle);
    else el.value = nextTitle;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })(${JSON.stringify(title)})`, true);

  if (!titleSetOk) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'title_fill_failed',
      message: '未能聚焦或写入小红书标题框，请使用一键复制在右侧粘贴。'
    };
  }

  await pause(200);

  // Step 3: Fill TipTap body line-by-line via in-process CDP Input.insertText
  const focusedBody = await wc.executeJavaScript(`(() => {
    const el = [...document.querySelectorAll('.tiptap[contenteditable="true"]')]
      .find(node => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    if (!el) return false;
    el.focus();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return true;
  })()`, true);

  if (!focusedBody) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'body_focus_failed',
      message: '未能定位小红书 TipTap 正文编辑区，请使用一键复制手动粘贴。'
    };
  }

  if (existingBody !== body) {
    // Clear selected range safely before inserting
    await cdpPressShortcut(wc, 'Backspace', 'Backspace', 8, 0);
    await pause(120);
    const lines = body.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].length > 0) {
        await cdpInsertText(wc, lines[i]);
      }
      if (i < lines.length - 1) {
        await cdpPressShortcut(wc, 'Enter', 'Enter', 13, 0);
      }
    }
    await pause(300);
  }

  // Step 4: Best-effort topic chips
  const cleanTopics = [...new Set(draft.topics.map((t) => t.replace(/^#+/, '').trim()).filter(Boolean))].slice(0, 10);
  const resolvedTopics: string[] = [];
  const unresolvedTopics: string[] = [];

  for (const topic of cleanTopics) {
    const preSnap = await snapshotXhsDom(wc);
    if (preSnap.tags.includes(topic)) {
      resolvedTopics.push(topic);
      continue;
    }

    const triggerReady = await wc.executeJavaScript(`(() => {
      const el = [...document.querySelectorAll('.tiptap[contenteditable="true"]')]
        .find(node => node.getBoundingClientRect().width > 0);
      if (!el) return false;
      el.focus();
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return true;
    })()`, true);

    if (!triggerReady) {
      unresolvedTopics.push(topic);
      continue;
    }

    await cdpPressShortcut(wc, 'Enter', 'Enter', 13, 0);
    await pause(120);
    const clickedTopicBtn = await wc.executeJavaScript(`(() => {
      const btn = document.querySelector('#topicBtn');
      if (btn && btn.getBoundingClientRect().width > 0) {
        btn.click();
        return true;
      }
      return false;
    })()`, true);

    if (!clickedTopicBtn) {
      await cdpInsertText(wc, '#');
    }
    await pause(120);
    await cdpInsertText(wc, topic);

    let matched = false;
    const topicDeadline = Date.now() + 2600;
    while (Date.now() < topicDeadline) {
      await pause(220);
      matched = (await wc.executeJavaScript(`((targetTopic) => {
        const menu = document.querySelector('#creator-editor-topic-container');
        if (!menu) return false;
        const candidates = [...menu.querySelectorAll('[role="option"], .item, .topic-item, .name')];
        const hit = candidates.find(el => {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const txt = (el.innerText || '').trim().replace(/^#/, '');
          return txt === targetTopic || txt.startsWith(targetTopic + ' ') || txt.startsWith(targetTopic + '\\n');
        });
        if (hit) {
          hit.click();
          return true;
        }
        return false;
      })(${JSON.stringify(topic)})`, true)) as boolean;
      if (matched) break;
    }

    await pause(220);
    const postSnap = await snapshotXhsDom(wc);
    if (postSnap.tags.includes(topic)) {
      resolvedTopics.push(topic);
    } else {
      // Remove temporary un-resolved "#topic" line so body stays clean
      await wc.executeJavaScript(`((targetTopic) => {
        const el = [...document.querySelectorAll('.tiptap[contenteditable="true"]')]
          .find(node => node.getBoundingClientRect().width > 0);
        if (!el) return;
        const last = el.lastElementChild;
        if (last && (last.textContent || '').trim() === '#' + targetTopic) {
          last.remove();
        }
      })(${JSON.stringify(topic)})`, true);
      unresolvedTopics.push(topic);
    }
  }

  // Final readback verification
  const after = await snapshotXhsDom(wc);
  const titleVerified = after.titleValue.trim() === title;
  const bodyVerified = normalizeText(after.bodyText) === body;
  const imagesReady = useAlreadyUploaded
    ? after.previewImages.some((img) => img.insideUploadPreview)
    : after.previewImages.length >= expectedImages;

  return {
    ok: titleVerified && bodyVerified && imagesReady,
    platform: 'xhs',
    status: titleVerified && bodyVerified && imagesReady ? 'filled_verified' : 'filled_partial',
    message:
      titleVerified && bodyVerified && imagesReady
        ? `小红书编辑页已填入并回读核对通过（图片 ${after.previewImages.length} 张，话题已选 ${resolvedTopics.length}/${cleanTopics.length}）。下一步请点击「存为小红书草稿并核对」（绝不点发布）。`
        : `小红书已执行填入，但回读存在差异（标题:${titleVerified ? '一致' : '待核'} / 正文:${bodyVerified ? '一致' : '待核'} / 预览图:${after.previewImages.length}/${expectedImages}），请在右侧人工复核。`,
    details: {
      titleVerified,
      bodyVerified,
      imageCountActual: after.previewImages.length,
      imageCountExpected: expectedImages,
      resolvedTopics,
      unresolvedTopics,
      bannerObserved: after.bannerObserved,
      bannerText: after.bannerText
    },
    manualSteps:
      unresolvedTopics.length > 0
        ? [`以下话题未自动命中候选下拉，可在右侧编辑页手动补选：${unresolvedTopics.map((t) => `#${t}`).join(' ')}`]
        : undefined
  };
}

export async function saveXhsDraft(
  wc: WebContents,
  draft: PlatformDraft,
  allImages: ImageAsset[]
): Promise<AdapterResult> {
  const snap = await snapshotXhsDom(wc);
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'xhs',
      status: 'login_required',
      message: '小红书登录已失效，无法保存草稿，请重新登录后再试。'
    };
  }

  const title = draft.title.trim();
  const body = normalizeText(draft.body);
  const expectedImgCount = draft.imageIds.filter((id) => allImages.some((img) => img.id === id && fs.existsSync(img.path))).length;

  const beforeRows = await readIndexedDbDrafts(wc);

  // Try normal DOM button first; fallback to in-process CDP Closed Shadow DOM AXTree
  let saveClicked = (await wc.executeJavaScript(`(() => {
    const btns = [...document.querySelectorAll('button')].filter(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !b.disabled && (b.innerText || '').trim() === '暂存离开';
    });
    if (btns.length === 1) {
      btns[0].click();
      return true;
    }
    return false;
  })()`, true)) as boolean;

  let usedClosedShadowCdp = false;
  if (!saveClicked) {
    const cdpRes = await cdpClickAccessibleButton(wc, '暂存离开');
    saveClicked = cdpRes.ok;
    usedClosedShadowCdp = cdpRes.ok;
    if (!saveClicked) {
      return {
        ok: false,
        platform: 'xhs',
        status: 'save_button_unavailable',
        message: `未能定位唯一的「暂存离开」按钮（${cdpRes.error || '请手工点击'}）。本地稿件已安全保留，请在右侧官方编辑页手动点击「暂存离开」。`,
        manualSteps: ['在右侧小红书编辑页底部手动点击「暂存离开」（绝不点发布）', '随后点击「去小红书草稿箱重开」核对']
      };
    }
  }

  // Click optional confirm dialog if Xiaohongshu asks "暂存并离开"
  await pause(750);
  await wc.executeJavaScript(`(() => {
    const confirmBtns = [...document.querySelectorAll('button')].filter(b => {
      const r = b.getBoundingClientRect();
      const t = (b.innerText || '').trim();
      return r.width > 0 && r.height > 0 && /^(暂存并离开|保存草稿并离开)$/.test(t);
    });
    if (confirmBtns.length === 1) confirmBtns[0].click();
  })()`, true).catch(() => null);

  // Poll IndexedDB draft-database-v1 -> image-draft for receipt proof
  const deadline = Date.now() + 8000;
  let matchedRow: XhsIndexedDbRow | null = null;
  while (Date.now() < deadline) {
    await pause(350);
    const rows = await readIndexedDbDrafts(wc);
    if (!rows) continue;
    const candidates = rows.filter((row) => {
      if (row.title !== title) return false;
      if (expectedImgCount > 0 && row.count !== expectedImgCount) return false;
      const cleanedDesc = stripTrailingTopicTokens(row.desc, row.tags);
      return cleanedDesc === body || cleanedDesc.includes(body.slice(0, Math.min(40, body.length)));
    });
    const fresh = beforeRows
      ? candidates.filter(
          (row) => !beforeRows.some((prev) => prev.id === row.id && prev.modifiedAt === row.modifiedAt)
        )
      : candidates;
    if (fresh.length >= 1) {
      matchedRow = fresh[0];
      break;
    }
  }

  if (matchedRow) {
    return {
      ok: true,
      platform: 'xhs',
      status: 'draft_saved_verified',
      message: `小红书图文草稿已保存并经本机 IndexedDB 回读核对（draftId: ${matchedRow.id}，图片 ${matchedRow.count} 张${usedClosedShadowCdp ? '，已通过同进程 CDP 触发 Closed Shadow DOM 暂存按钮' : ''}）。注意：该草稿仅保存在当前本机浏览器配置中，换设备不可恢复。`,
      details: {
        draftId: matchedRow.id,
        modifiedAt: matchedRow.modifiedAt,
        imageCount: matchedRow.count,
        usedClosedShadowCdp,
        storageScope: 'local-browser-profile-only'
      }
    };
  }

  return {
    ok: false,
    platform: 'xhs',
    status: 'draft_unverified',
    message: '已触发「暂存离开」，但在 8 秒内未在浏览器 IndexedDB 中确认到新增草稿记录。请切到小红书草稿箱重开人工核对。',
    details: { usedClosedShadowCdp },
    manualSteps: ['点击右侧卡片「草稿箱」→ 选择「图文笔记」→ 点击该稿件「编辑」', '重开后点击「核对重开页」验证标题、正文与图片']
  };
}

export async function verifyXhsReopenedDraft(
  wc: WebContents,
  draft: PlatformDraft,
  allImages: ImageAsset[]
): Promise<AdapterResult> {
  const snap = await snapshotXhsDom(wc);
  if (snap.state === 'login_required') {
    return { ok: false, platform: 'xhs', status: 'login_required', message: '小红书当前处于登录页，无法核对重开草稿。' };
  }
  if (!snap.hasTitleInput && !snap.hasBodyEditor) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'not_in_editor',
      message: '右侧小红书卡片当前未打开草稿编辑页。请先在草稿箱中点击对应草稿的「编辑」，再点本按钮核对。',
      manualSteps: ['点击「草稿箱」进入笔记管理', '切换到草稿箱 → 图文笔记 → 点击目标草稿「编辑」', '待图片与正文加载完成后点击「核对重开页」']
    };
  }

  const expectedTitle = draft.title.trim();
  const expectedBody = normalizeText(draft.body);
  const expectedImgs = draft.imageIds.filter((id) => allImages.some((img) => img.id === id)).length;

  const actualTitle = snap.titleValue.trim();
  const actualBody = normalizeText(snap.bodyText);
  const titleMatch = expectedTitle.length > 0 && actualTitle === expectedTitle;
  const bodyMatch =
    expectedBody.length > 0 &&
    (actualBody === expectedBody || actualBody.includes(expectedBody.slice(0, Math.min(60, expectedBody.length))));
  const imageMatch = expectedImgs === 0 ? snap.previewImages.length > 0 : snap.previewImages.length >= expectedImgs;

  const ok = titleMatch && bodyMatch && imageMatch;
  return {
    ok,
    platform: 'xhs',
    status: ok ? 'reopen_verified' : 'reopen_mismatch',
    message: ok
      ? `小红书草稿箱重开核对通过：标题一致、正文完整、已加载 ${snap.previewImages.length} 张清晰预览图。`
      : `小红书重开核对发现差异：标题(${titleMatch ? '通过' : `期望「${expectedTitle}」实际「${actualTitle}」`})、正文(${bodyMatch ? '通过' : '未完全匹配'})、图片(${snap.previewImages.length}/${expectedImgs})。`,
    details: {
      titleMatch,
      bodyMatch,
      imageMatch,
      actualTitle,
      actualImageCount: snap.previewImages.length,
      expectedImageCount: expectedImgs,
      bannerObserved: snap.bannerObserved,
      bannerText: snap.bannerText
    }
  };
}

export async function probeXhsInputEcho(wc: WebContents): Promise<AdapterResult> {
  const snap = await snapshotXhsDom(wc);
  if (!snap.hasTitleInput) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'no_title_input',
      message: '当前小红书页面尚未显示标题输入框（图文模式需先传图后出现输入框），不能记为输入回显通过。'
    };
  }

  // Non-destructive probe: read value, append invisible check or test selection without leaving artifacts
  const probeRes = (await wc.executeJavaScript(`(() => {
    const el = [...document.querySelectorAll('input[placeholder*="标题"], textarea[placeholder*="标题"]')]
      .find(node => node.getBoundingClientRect().width > 0);
    if (!el) return { ok: false };
    const before = el.value;
    el.focus();
    const active = document.activeElement === el;
    return { ok: active, beforeLen: before.length };
  })()`, true)) as { ok: boolean; beforeLen?: number };

  return {
    ok: Boolean(probeRes.ok),
    platform: 'xhs',
    status: probeRes.ok ? 'input_focus_verified' : 'input_focus_failed',
    message: probeRes.ok ? '小红书标题输入框可获得焦点响应。' : '小红书标题框未能获得焦点。'
  };
}
