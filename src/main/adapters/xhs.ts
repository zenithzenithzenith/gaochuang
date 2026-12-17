import fs from 'node:fs';
import type { WebContents } from 'electron';
import type { AdapterResult, ImageAsset, PlatformDraft, PlatformPageStatus } from '../../shared/types';
import { preparePlainTextDraftForPlatform } from '../../shared/markdown-plain';
import {
  cdpClickAccessibleButton,
  cdpInsertText,
  cdpPressShortcut,
  cdpSetFileInputFiles,
  pause
} from './cdp';

export const XHS_IMAGE_URL = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image';
export const XHS_VIDEO_URL = 'https://creator.xiaohongshu.com/publish/publish?target=video';
export const XHS_ARTICLE_URL = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article';
export const XHS_DRAFTBOX_URL = 'https://creator.xiaohongshu.com/new/note-manager';

export type XhsCreationType = 'article' | 'photo' | 'video' | 'draftbox' | 'unknown';

interface XhsDomSnapshot {
  url: string;
  state: PlatformPageStatus['state'];
  creationType: XhsCreationType;
  isBlankEditor: boolean;
  bannerObserved: boolean;
  bannerText: string;
  hasFileInput: boolean;
  hasImageFileInput: boolean;
  hasVideoFileInput: boolean;
  hasStartWritingButton: boolean;
  hasArticleTab: boolean;
  hasImageTab: boolean;
  hasVideoTab: boolean;
  hasVideoReceipt: boolean;
  hasVideoUploading?: boolean;
  hasBodyMedia?: boolean;
  hasTitleInput: boolean;
  hasBodyEditor: boolean;
  titleValue: string;
  bodyText: string;
  tags: string[];
  hasInlineTopic?: boolean;
  textAfterFirstTopic?: string;
  previewImages: Array<{ src: string; width: number; height: number; insideUploadPreview?: boolean }>;
}

export interface XhsExpectedDraft {
  draftId?: string | null;
  draftEditUrl?: string | null;
  imageSources?: readonly string[];
  creationType?: XhsCreationType | null;
  savedReceiptCreationType?: XhsCreationType | null;
}

function xhsEditorIdentity(value: string | null | undefined): { draftId: string; noteId: string; targetParam: string } {
  try {
    const url = new URL(value || '');
    if (url.origin === 'https://creator.xiaohongshu.com' && url.pathname.startsWith('/publish/')) {
      // noteId identifies a note; it is not interchangeable with the browser's local draft ID.
      const draftId = url.searchParams.get('draftId') || url.searchParams.get('draft_id') || '';
      const noteId = url.searchParams.get('noteId') || url.searchParams.get('note_id') || '';
      const targetParam = url.searchParams.get('target') || '';
      return { draftId, noteId, targetParam };
    }
  } catch {}
  return { draftId: '', noteId: '', targetParam: '' };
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
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => (/^\s*$/u.test(line) ? '' : line.replace(/[ \t]+$/u, '')))
    .join('\n')
    .trim();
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

/** Never touch the topic toolbar: its click handler can restore a stale selection inside the body. */
async function operateXhsTopicTail(
  wc: WebContents, editorUrl: string, action: 'place' | 'verify' | 'select-pending', token = ''
): Promise<boolean> {
  return Boolean(await wc.executeJavaScript(`((expectedUrl, action, token) => {
    if (location.href !== expectedUrl) return false;
    const avoid = 'aside, nav, header, [role="dialog"], [aria-modal="true"]';
    const chipSelector = '.tiptap-topic, [data-topic]';
    const visible = node => {
      const b = node.getBoundingClientRect(), style = getComputedStyle(node);
      return b.width > 0 && b.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' &&
        style.opacity !== '0' && !node.closest(avoid);
    };
    let el = null;
    for (const selector of ['.tiptap[contenteditable="true"]', '.ProseMirror[contenteditable="true"]', '[contenteditable="true"]']) {
      const editors = [...document.querySelectorAll(selector)].filter(node => visible(node) &&
        !node.closest('[class*="title"]') &&
        !String(node.getAttribute('placeholder') || node.getAttribute('data-placeholder') || '').includes('标题'));
      if (editors.length > 1) return false;
      if (editors.length === 1) { el = editors[0]; break; }
    }
    const selection = window.getSelection();
    if (!el || !selection) return false;
    const inside = node => Boolean(node && (node === el || el.contains(node)));
    const atTail = () => {
      if (!inside(document.activeElement) || !selection.isCollapsed || !inside(selection.anchorNode)) return false;
      const right = document.createRange();
      right.selectNodeContents(el);
      right.setStart(selection.anchorNode, selection.anchorOffset);
      return !right.toString().trim() && !right.cloneContents().querySelector(chipSelector);
    };
    if (action === 'place') {
      el.focus();
      const range = document.createRange();
      let tail = el;
      while (tail.lastElementChild?.matches('p, div, li, ul, ol, blockquote, pre, h1, h2, h3, h4, h5, h6')) {
        tail = tail.lastElementChild;
      }
      range.selectNodeContents(tail);
      range.collapse(false);
      if (tail.lastChild?.nodeName === 'BR') range.setStartBefore(tail.lastChild);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      return atTail();
    }
    if (!atTail()) return false;
    if (action === 'verify') return true;
    if (!token) return false;
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node, last;
    while ((node = walk.nextNode())) {
      if (node.data.trim() && !node.parentElement.closest(chipSelector)) last = node;
    }
    if (!last || !last.data.endsWith(token)) return false;
    const range = document.createRange();
    range.setStart(last, last.data.length - token.length);
    range.setEnd(last, last.data.length);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  })(${JSON.stringify(editorUrl)},${JSON.stringify(action)},${JSON.stringify(token)})`, true).catch(() => false));
}

export async function snapshotXhsDom(wc: WebContents): Promise<XhsDomSnapshot> {
  const url = wc.getURL() || '';
  if (wc.isDestroyed()) {
    return {
      url,
      state: 'unknown',
      creationType: 'unknown',
      isBlankEditor: false,
      bannerObserved: false,
      bannerText: '',
      hasFileInput: false,
      hasImageFileInput: false,
      hasVideoFileInput: false,
      hasStartWritingButton: false,
      hasArticleTab: false,
      hasImageTab: false,
      hasVideoTab: false,
      hasVideoReceipt: false,
      hasVideoUploading: false,
      hasBodyMedia: false,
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

      const isVisible = (el) => {
        if (!el || el.isConnected === false) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const st = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
        return !st || (st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0');
      };

      const imageFileInput = document.querySelector('input[type="file"][accept*="image"], input[type="file"][accept*=".png"], input[type="file"][accept*=".jpg"], input[type="file"][accept*=".jpeg"], input[type="file"][accept*=".webp"]');
      const videoFileInput = document.querySelector('input[type="file"][accept*="video"], input[type="file"][accept*=".mp4"], input[type="file"][accept*=".mov"]');
      const fileInput = imageFileInput || videoFileInput || document.querySelector('input[type="file"]');

      const findFirstVisible = (selectors, filterFn) => {
        for (const sel of selectors) {
          const hit = [...document.querySelectorAll(sel)].find((el) => isVisible(el) && (!filterFn || filterFn(el)));
          if (hit) return hit;
        }
        return null;
      };

      const titleEl = findFirstVisible([
        'input[placeholder*="标题"]',
        'textarea[placeholder*="标题"]',
        '[contenteditable="true"][placeholder*="标题"]',
        '[contenteditable="true"][data-placeholder*="标题"]',
        '[class*="title"] [contenteditable="true"]'
      ], (el) => !el.closest?.('aside, nav, header, [role="dialog"], [aria-modal="true"]'));

      const bodyEl = findFirstVisible([
        '.tiptap[contenteditable="true"]',
        '.ProseMirror[contenteditable="true"]',
        '[contenteditable="true"]'
      ], (el) => {
        if (el === titleEl) return false;
        if (el.closest?.('aside, nav, header, [role="dialog"], [aria-modal="true"]')) return false;
        const ph = (el.getAttribute?.('placeholder') || el.getAttribute?.('data-placeholder') || '').trim();
        return !ph.includes('标题');
      });

      const readTitleValue = (el) => {
        if (!el) return '';
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return String(el.value || '');
        return String(el.innerText || el.textContent || '');
      };

      let bodyText = '';
      let tags = [];
      let hasInlineTopic = false;
      let textAfterFirstTopic = '';
      if (bodyEl) {
        if (bodyEl.tagName === 'TEXTAREA' || bodyEl.tagName === 'INPUT') {
          bodyText = String(bodyEl.value || '');
        } else {
          const chipSelector = '.tiptap-topic, [data-topic]';
          const blockTags = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE']);
          let seenTopic = false;
          const blockText = (node) => {
            if (node.nodeType === Node.TEXT_NODE) {
              if (seenTopic) {
                textAfterFirstTopic += node.data;
                if (node.data.trim()) hasInlineTopic = true;
              }
              return node.data;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return '';
            if (node.matches(chipSelector)) { seenTopic = true; return ''; }
            if (node.tagName === 'BR') {
              return (node.classList?.contains('ProseMirror-trailingBreak') || node.parentNode?.childNodes?.length === 1) ? '' : '\\n';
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
                const value = blockText(child);
                // A platform-only chip paragraph is not an extra empty article paragraph.
                if (value.trim() || (!child.matches?.(chipSelector) && !child.querySelector?.(chipSelector))) lines.push(value);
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
      }

      const hasBodyMedia = Boolean(bodyEl && typeof bodyEl.querySelector === 'function' && bodyEl.querySelector('img, video'));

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
          insideUploadPreview: Boolean(img.closest?.('.content-center-image-container, .format-img, .img-preview, .upload-preview, [data-testid="image-preview"]')) }));

      const dedupImgs = [];
      const seen = new Set();
      for (const im of previewImages) {
        if (!seen.has(im.src)) {
          seen.add(im.src);
          dedupImgs.push(im);
        }
      }

      const buttonTextOf = (el) => String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      const clickableNodes = [...document.querySelectorAll('button, [role="button"], [role="tab"], .creator-tab, .tab, a, span, div')].filter((el) => {
        if (!isVisible(el)) return false;
        if (el.closest?.('aside, [role="dialog"], [aria-modal="true"]')) return false;
        const t = buttonTextOf(el);
        return t.length > 0 && t.length <= 16;
      });
      const hasStartWritingButton = clickableNodes.some((el) => /^开始写作$/u.test(buttonTextOf(el)) && (el.matches('button, [role="button"], a') || el.children.length === 0));
      const findTab = (label) => clickableNodes.filter((el) => buttonTextOf(el) === label);
      const isActiveTab = (el) => el.getAttribute?.('aria-selected') === 'true' ||
        el.getAttribute?.('aria-current') === 'page' ||
        el.getAttribute?.('data-active') === 'true' ||
        /(?:^|[\\s_-])active(?:$|[\\s_-])|is-active|checked|selected/i.test(el.className || '') ||
        Boolean(el.closest?.('[aria-selected="true"], [aria-current="page"], [data-active="true"], .active, .is-active'));
      const articleTabs = findTab('写长文');
      const imageTabs = findTab('上传图文');
      const videoTabs = findTab('上传视频');
      const articleRaw = articleTabs.some(isActiveTab);
      const imageRaw = imageTabs.some(isActiveTab);
      const videoRaw = videoTabs.some(isActiveTab);
      const articleTabActive = articleRaw && !imageRaw && !videoRaw;
      const imageTabActive = imageRaw && !articleRaw && !videoRaw;
      const videoTabActive = videoRaw && !articleRaw && !imageRaw;

      const videoAction = document.querySelector('.video-plugin-title-action');
      const videoParent = videoAction?.closest('.video-plugin-title');
      const hasVideoUploading = /视频上传中|正在上传视频/.test(rawText);
      const hasVideoReceipt = Boolean(videoAction?.getClientRects().length && (videoAction.innerText || '').trim() === '重新上传' &&
        videoParent?.innerText.includes('视频文件') && !/上传失败|视频上传中|正在上传视频/.test(rawText));

      let creationType = 'unknown';
      let targetParam = '';
      let pathname = '';
      try {
        const parsed = new URL(href);
        if (parsed.origin === 'https://creator.xiaohongshu.com') {
          pathname = parsed.pathname;
          targetParam = parsed.searchParams.get('target') || '';
        }
      } catch {}

      if (pathname.includes('/new/note-manager')) {
        creationType = 'draftbox';
      } else if (pathname.startsWith('/publish/')) {
        if (articleTabActive) creationType = 'article';
        else if (videoTabActive) creationType = 'video';
        else if (imageTabActive) creationType = 'photo';
        else if (hasStartWritingButton) creationType = 'article';
        else if (hasVideoReceipt || (hasVideoUploading && !imageFileInput)) creationType = 'video';
        else if (dedupImgs.some((i) => i.insideUploadPreview)) creationType = 'photo';
        else if (targetParam === 'video') creationType = 'video';
        else if (targetParam === 'article') creationType = 'article';
        else if (Boolean(titleEl && bodyEl) && !imageFileInput && !videoFileInput && !hasVideoReceipt) creationType = 'article';
        else if (targetParam === 'image') creationType = 'photo';
        else if (Boolean(videoFileInput) && !imageFileInput) creationType = 'video';
        else if (Boolean(imageFileInput)) creationType = 'photo';
        else if (Boolean(titleEl && bodyEl)) creationType = 'article';
      }

      const titleValue = readTitleValue(titleEl);
      const isBlankEditor = !titleValue.trim() && !String(bodyText || '').trim() &&
        tags.length === 0 && !hasBodyMedia &&
        !dedupImgs.some((i) => i.insideUploadPreview) && !hasVideoReceipt && !hasVideoUploading;

      let state = 'unknown';
      if (loginHit) state = 'login_required';
      else if (creationType === 'draftbox') state = 'draftbox';
      else if (fileInput || bodyEl || titleEl || hasStartWritingButton || hasVideoReceipt) state = 'editor_ready';

      return {
        url: href,
        state,
        creationType,
        isBlankEditor,
        bannerObserved,
        bannerText: bannerLine,
        hasFileInput: Boolean(fileInput),
        hasImageFileInput: Boolean(imageFileInput),
        hasVideoFileInput: Boolean(videoFileInput),
        hasStartWritingButton,
        hasArticleTab: articleTabs.length > 0,
        hasImageTab: imageTabs.length > 0,
        hasVideoTab: videoTabs.length > 0,
        hasVideoReceipt,
        hasVideoUploading: pathname.startsWith('/publish/') && hasVideoUploading,
        hasBodyMedia,
        hasTitleInput: Boolean(titleEl),
        hasBodyEditor: Boolean(bodyEl),
        titleValue,
        bodyText,
        tags,
        hasInlineTopic,
        textAfterFirstTopic,
        previewImages: dedupImgs
      };
    })()`, true)) as XhsDomSnapshot;
  } catch {
    return {
      url,
      state: 'loading',
      creationType: 'unknown',
      isBlankEditor: false,
      bannerObserved: false,
      bannerText: '',
      hasFileInput: false,
      hasImageFileInput: false,
      hasVideoFileInput: false,
      hasStartWritingButton: false,
      hasArticleTab: false,
      hasImageTab: false,
      hasVideoTab: false,
      hasVideoReceipt: false,
      hasVideoUploading: false,
      hasBodyMedia: false,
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
  const typeLabel =
    snap.creationType === 'article'
      ? '写长文'
      : snap.creationType === 'video'
        ? '上传视频'
        : snap.creationType === 'photo'
          ? '上传图文'
          : snap.creationType === 'draftbox'
            ? '笔记管理'
            : '非创作编辑页';
  const entryState =
    snap.creationType === 'article' && snap.hasStartWritingButton && (!snap.hasTitleInput || !snap.hasBodyEditor)
      ? '待点「开始写作」'
      : snap.hasTitleInput && snap.hasBodyEditor
        ? snap.isBlankEditor
          ? '空白编辑器已就绪'
          : '已有编辑内容'
        : snap.creationType === 'video'
          ? snap.hasVideoReceipt
            ? '已有视频回执'
            : '待上传视频'
          : snap.creationType === 'photo'
            ? snap.previewImages.some((img) => img.insideUploadPreview)
              ? '已有预览图'
              : '待上传图文'
            : '未就绪';
  return {
    ok: snap.state === 'editor_ready' || snap.state === 'draftbox',
    platform: 'xhs',
    status: snap.state,
    message:
      snap.state === 'login_required'
        ? '小红书当前需要登录，请在右侧小红书卡片中扫码或短信登录。'
        : snap.state === 'editor_ready'
          ? `小红书${typeLabel}就绪（${entryState}｜标题框:${snap.hasTitleInput ? '有' : '无'} / 正文框:${snap.hasBodyEditor ? '有' : '无'} / 选图控件:${snap.hasFileInput ? '有' : '无'} / 预览图:${snap.previewImages.length} 张）。${bannerHint}`
          : snap.state === 'draftbox'
            ? `当前位于小红书笔记管理/草稿箱页。${bannerHint}`
            : `小红书页面加载中或位于非编辑页（${snap.url}）。`,
    details: snap as unknown as Record<string, unknown>
  };
}

async function xhsVideoReceipt(wc: WebContents): Promise<boolean> {
  const bt = String.raw`(() => {
    if (location.origin !== 'https://creator.xiaohongshu.com' || location.pathname !== '/publish/publish' ||
        new URLSearchParams(location.search).get('target') !== 'video') return false;
    const action = document.querySelector('.video-plugin-title-action');
    const parent = action?.closest('.video-plugin-title');
    const content = document.body?.innerText || '';
    return Boolean(action?.getClientRects().length && (action.innerText || '').trim() === '重新上传' &&
      parent?.innerText.includes('视频文件') && !/上传失败|视频上传中|正在上传视频/.test(content));
  })()`;
  return (await wc.executeJavaScript(bt, true).catch(() => false)) === true;
}

async function clickXhsControlByText(wc: WebContents, label: string): Promise<boolean> {
  const domClicked = (await wc.executeJavaScript(`((targetLabel) => {
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };
    const matches = [...document.querySelectorAll('button, [role="button"], [role="tab"], a, span, div')].filter((el) => {
      if (!isVisible(el)) return false;
      if (el.closest('aside, [role="dialog"], [aria-modal="true"]')) return false;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      const txt = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      return txt === targetLabel;
    });
    const preferred = matches.filter((el) => el.matches('button, [role="button"], [role="tab"], a') || el.children.length === 0);
    const pool = preferred.length > 0 ? preferred : matches;
    const leaf = pool.filter((el) => !pool.some((other) => other !== el && el.contains(other)));
    if (leaf.length === 1) {
      leaf[0].click();
      return true;
    }
    return false;
  })(${JSON.stringify(label)})`, true).catch(() => false)) as boolean;
  if (domClicked) return true;
  const cdpRes = await cdpClickAccessibleButton(wc, label);
  return cdpRes.ok;
}

export async function fillXhsDraft(
  wc: WebContents,
  draft: PlatformDraft,
  allImages: ImageAsset[],
  videoPath?: string | null
): Promise<AdapterResult> {
  const videoMode = Boolean(draft.videoAssetId || videoPath);
  if (videoMode && (!videoPath || !fs.existsSync(videoPath))) {
    return { ok: false, platform: 'xhs', status: 'video_missing', message: '小红书稿件关联的视频文件已找不到；未改走图文。' };
  }
  const deliveryDraft = preparePlainTextDraftForPlatform('xhs', draft);
  const title = deliveryDraft.title.replace(/\r\n?/g, '\n').trim();
  const body = normalizeText(deliveryDraft.body);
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

  const requestedImageIds = [...new Set(draft.imageIds)];
  const boundImages = requestedImageIds
    .map((id) => allImages.find((img) => img.id === id))
    .filter((img): img is ImageAsset => Boolean(img && fs.existsSync(img.path)));

  if (!videoMode && requestedImageIds.length !== boundImages.length) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'image_file_missing',
      message: '本次勾选的配图有文件缺失。请重新选择图片；不会用网页上的旧图代替。'
    };
  }

  let snap = await snapshotXhsDom(wc);
  for (let i = 0; i < 7 && snap.state === 'loading'; i += 1) {
    await pause(350);
    snap = await snapshotXhsDom(wc);
  }
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'xhs',
      status: 'login_required',
      message: '小红书尚未登录，本地稿件已保留。请先在右侧小红书卡片内扫码登录后重试。',
      manualSteps: ['拖拽右侧小红书卡片边框拉宽以便扫码', '完成登录后再次点击「填入小红书编辑页」']
    };
  }

  const uploadPreview = (page: XhsDomSnapshot) => page.previewImages.filter((img) => img.insideUploadPreview);
  const hasPageContentOrMedia = (page: XhsDomSnapshot) =>
    Boolean(
      page.titleValue.trim() ||
      normalizeText(page.bodyText) ||
      page.tags.length > 0 ||
      page.hasBodyMedia ||
      uploadPreview(page).length > 0 ||
      page.hasVideoReceipt ||
      page.hasVideoUploading
    );
  const existingPageTitle = snap.titleValue.trim();
  const existingPageBody = normalizeText(snap.bodyText);
  const pageHasDifferentDraftText =
    (existingPageTitle && existingPageTitle !== title) ||
    (existingPageBody && existingPageBody !== body);

  // Explicit 3-way routing: video vs photo (图文) vs long-article (写长文 -> 开始写作).
  type XhsTargetMode = 'video' | 'photo' | 'article';
  let targetMode: XhsTargetMode;
  let useAlreadyUploaded = false;

  if (videoMode) {
    targetMode = 'video';
  } else if (boundImages.length > 0) {
    targetMode = 'photo';
  } else if (snap.creationType === 'photo') {
    if (snap.hasTitleInput && snap.hasBodyEditor && uploadPreview(snap).length > 0) {
      targetMode = 'photo';
      useAlreadyUploaded = true;
    } else {
      return {
        ok: false,
        platform: 'xhs',
        status: 'awaiting_images',
        message: '还没填入：当前右侧处于小红书「上传图文」入口，图文至少需要一张图。请在左侧/右侧配图；若要纯文字填稿，请切换到「写长文 → 开始写作」或使用「打开编辑页」，未静默改道。',
        details: { creationType: snap.creationType, isBlankEditor: snap.isBlankEditor }
      };
    }
  } else if (snap.creationType === 'video') {
    if (pageHasDifferentDraftText || snap.hasVideoReceipt || snap.hasVideoUploading || snap.hasBodyMedia || snap.tags.length > 0) {
      return {
        ok: false,
        platform: 'xhs',
        status: 'existing_content',
        message: '右侧小红书视频编辑页已有内容或视频，已按安全护栏中止，未覆盖也未切往长文。'
      };
    }
    return {
      ok: false,
      platform: 'xhs',
      status: 'mode_mismatch',
      message: '当前右侧处于小红书「上传视频」页，纯文字稿件未绑定视频也未静默改道到「写长文」。请在右侧切至「写长文」或绑定视频后重试。',
      details: { creationType: snap.creationType, isBlankEditor: snap.isBlankEditor }
    };
  } else {
    targetMode = 'article';
  }

  const expectedImages = targetMode === 'photo' ? Math.max(1, boundImages.length) : 0;

  // Never silently navigate away from another mode's editor containing text, images, or video.
  const isTargetType = (page: XhsDomSnapshot) => page.creationType === targetMode;
  if (!isTargetType(snap) && hasPageContentOrMedia(snap)) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'existing_content',
      message: '右侧编辑页已有其他内容或媒体，请先保存或打开新的目标创作页，稿窗没有覆盖或切走原稿。',
      details: { creationType: snap.creationType, targetMode }
    };
  }

  if (!isTargetType(snap)) {
    const targetUrl =
      targetMode === 'video' ? XHS_VIDEO_URL : targetMode === 'photo' ? XHS_IMAGE_URL : XHS_ARTICLE_URL;
    await wc.loadURL(targetUrl);
    const deadline = Date.now() + 14000;
    while (Date.now() < deadline) {
      await pause(350);
      snap = await snapshotXhsDom(wc);
      if (snap.state === 'login_required') {
        return {
          ok: false,
          platform: 'xhs',
          status: 'login_required',
          message: `跳转到小红书${targetMode === 'article' ? '写长文' : targetMode === 'video' ? '视频发布' : '图文发布'}页后需要登录，请在右侧完成后重试。`
        };
      }
      if (isTargetType(snap) && (snap.hasFileInput || snap.hasStartWritingButton || (snap.hasTitleInput && snap.hasBodyEditor))) {
        break;
      }
      if (targetMode === 'article' && snap.hasArticleTab && snap.isBlankEditor) {
        await clickXhsControlByText(wc, '写长文');
        await pause(300);
        snap = await snapshotXhsDom(wc);
        if (isTargetType(snap) && (snap.hasStartWritingButton || (snap.hasTitleInput && snap.hasBodyEditor))) {
          break;
        }
      }
    }
  }

  if (targetMode === 'article' && !isTargetType(snap)) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'article_editor_not_ready',
      message: '未能在小红书进入「写长文」入口（未落入 awaiting_images，也未改走图文或视频）。请在右侧点击「写长文 → 开始写作」后重试。',
      details: { url: snap.url, creationType: snap.creationType }
    };
  }

  // Long-article intro screen ("写长文 → 开始写作")
  if (targetMode === 'article' && snap.hasStartWritingButton && (!snap.hasTitleInput || !snap.hasBodyEditor)) {
    const startClicked = await clickXhsControlByText(wc, '开始写作');
    if (!startClicked) {
      return {
        ok: false,
        platform: 'xhs',
        status: 'start_writing_failed',
        message: '检测到小红书「写长文」页的「开始写作」按钮，但未能触发进入空白编辑页。请手动点击「开始写作」后再点填入。',
        details: { url: snap.url, creationType: snap.creationType }
      };
    }
    const startDeadline = Date.now() + 10000;
    while (Date.now() < startDeadline) {
      await pause(350);
      snap = await snapshotXhsDom(wc);
      if (snap.state === 'login_required') {
        return {
          ok: false,
          platform: 'xhs',
          status: 'login_required',
          message: '点击「开始写作」后需要重新登录小红书，请在右侧完成后重试。'
        };
      }
      if (snap.creationType === 'article' && snap.hasTitleInput && snap.hasBodyEditor) break;
    }
  }

  if (targetMode === 'article' && (!isTargetType(snap) || !snap.hasTitleInput || !snap.hasBodyEditor)) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'article_editor_not_ready',
      message: '未确认小红书「写长文」标题和正文空白编辑器已就绪；未覆盖内容，也未改走图文/视频。',
      details: {
        creationType: snap.creationType,
        hasTitleInput: snap.hasTitleInput,
        hasBodyEditor: snap.hasBodyEditor,
        hasStartWritingButton: snap.hasStartWritingButton
      }
    };
  }

  // Existing-content safety guard (prevents silently clobbering user's or auto-restored draft)
  const existingTitle = snap.titleValue.trim();
  const existingBody = normalizeText(snap.bodyText);
  if (
    (existingTitle && existingTitle !== title) ||
    (existingBody && existingBody !== body) ||
    Boolean(snap.hasBodyMedia) ||
    (snap.tags.length > 0 && existingBody !== body)
  ) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'existing_content',
      message: '右侧小红书编辑页已有其他未清空内容或媒体，已按安全护栏中止覆盖以保护原稿。',
      details: { creationType: snap.creationType, targetMode },
      manualSteps: [
        '如需新填本稿，请先点击右侧卡片「刷新」或打开全新目标创作页',
        '或者直接使用「一键复制标题/正文」在右侧手工粘贴合并'
      ]
    };
  }

  if (targetMode === 'photo' && boundImages.length > 0 && uploadPreview(snap).length > 0) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'existing_images_unverified',
      message: '右侧已有配图，不能确认和本次勾选的图片一致。稿窗未改动旧稿或配图。请打开空白图文页重试；确定沿用网页图片时，先取消左侧配图。'
    };
  }
  let verifiedNewImages: string[] = [];

  // Verify only the previews observed after a fresh upload of the selected files.
  if (targetMode === 'video') {
    const alreadyReady = await xhsVideoReceipt(wc);
    if (!alreadyReady) {
      if (snap.hasTitleInput || snap.hasBodyEditor) {
        return { ok: false, platform: 'xhs', status: 'video_unverified', message: '小红书编辑页可能正在处理现有视频，未替换；请核对右侧状态。' };
      }
      const upload = await cdpSetFileInputFiles(wc, 'input[type="file"][accept*=".mp4"], input[type="file"][accept*="video"]', [videoPath!], false);
      if (!upload.ok) return { ok: false, platform: 'xhs', status: 'video_input_missing', message: '未找到小红书视频选择框，未改走图文。' };
      const until = Date.now() + 45000;
      do {
        await pause(450);
        snap = await snapshotXhsDom(wc);
        if (snap.state === 'login_required') break;
        if (snap.hasTitleInput && snap.hasBodyEditor && await xhsVideoReceipt(wc)) break;
      } while (Date.now() < until);
    }
    if (!(snap.hasTitleInput && snap.hasBodyEditor && await xhsVideoReceipt(wc))) {
      return { ok: false, platform: 'xhs', status: 'video_unverified', message: '小红书未出现可确认的视频文件回执与正文框；未发布，也没有重复上传。' };
    }
  } else if (targetMode === 'photo' && !useAlreadyUploaded) {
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
      const previews = uploadPreview(snap);
      if (snap.hasTitleInput && snap.hasBodyEditor && previews.length === boundImages.length) {
        verifiedNewImages = previews.map((img) => img.src);
        break;
      }
    }

    if (!snap.hasTitleInput || !snap.hasBodyEditor || verifiedNewImages.length !== boundImages.length) {
      return {
        ok: false,
        platform: 'xhs',
        status: 'editor_wait_timeout',
        message: '已提交本次图片，但未核对到完整的配图预览和标题、正文框。未写入文字，请检查右侧。',
        details: { previewCount: uploadPreview(snap).length, bannerObserved: snap.bannerObserved },
        manualSteps: ['检查右侧小红书页面是否弹窗提示或停在选图页', '待编辑框出现后重新点击「填入小红书编辑页」或一键复制粘贴']
      };
    }
  }

  // Step 2: Fill title cleanly using native setter + input event (or CDP text for contenteditable)
  const titleSetOk = (await wc.executeJavaScript(`((nextTitle) => {
    const isVisible = (node) => {
      if (!node || node.isConnected === false) return false;
      const r = node.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const st = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
      return !st || (st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0');
    };
    const selectors = [
      'input[placeholder*="标题"]',
      'textarea[placeholder*="标题"]',
      '[contenteditable="true"][placeholder*="标题"]',
      '[contenteditable="true"][data-placeholder*="标题"]',
      '[class*="title"] [contenteditable="true"]'
    ];
    let el = null;
    for (const sel of selectors) {
      el = [...document.querySelectorAll(sel)].find((node) => isVisible(node) && !node.closest?.('aside, nav, header, [role="dialog"], [aria-modal="true"]'));
      if (el) break;
    }
    if (!el) return false;
    el.focus();
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, nextTitle);
      else el.value = nextTitle;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      return 'cdp_title';
    }
    el.textContent = nextTitle;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: nextTitle }));
    return true;
  })(${JSON.stringify(title)})`, true)) as boolean | 'cdp_title';

  if (titleSetOk === 'cdp_title') {
    await cdpPressShortcut(wc, 'Backspace', 'Backspace', 8, 0);
    await pause(80);
    await cdpInsertText(wc, title);
    await pause(120);
  } else if (!titleSetOk) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'title_fill_failed',
      message: '未能聚焦或写入小红书标题框，请使用一键复制在右侧粘贴。'
    };
  }

  await pause(200);

  // Step 3: Fill body editor cleanly (supports TipTap / ProseMirror / contenteditable)
  const focusedBody = await wc.executeJavaScript(`(() => {
    const isVisible = (node) => {
      if (!node || node.isConnected === false) return false;
      const r = node.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const st = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
      return !st || (st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0');
    };
    const titleSelectors = [
      'input[placeholder*="标题"]',
      'textarea[placeholder*="标题"]',
      '[contenteditable="true"][placeholder*="标题"]',
      '[contenteditable="true"][data-placeholder*="标题"]',
      '[class*="title"] [contenteditable="true"]'
    ];
    let titleEl = null;
    for (const sel of titleSelectors) {
      titleEl = [...document.querySelectorAll(sel)].find((node) => isVisible(node) && !node.closest?.('aside, nav, header, [role="dialog"], [aria-modal="true"]'));
      if (titleEl) break;
    }
    const selectors = [
      '.tiptap[contenteditable="true"]',
      '.ProseMirror[contenteditable="true"]',
      '[contenteditable="true"]'
    ];
    let el = null;
    for (const sel of selectors) {
      el = [...document.querySelectorAll(sel)].find((node) => {
        if (!isVisible(node) || node === titleEl) return false;
        if (node.closest?.('aside, nav, header, [role="dialog"], [aria-modal="true"]')) return false;
        const ph = (node.getAttribute?.('placeholder') || node.getAttribute?.('data-placeholder') || '').trim();
        return !ph.includes('标题');
      });
      if (el) break;
    }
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
      message: '未能定位小红书正文编辑区，请使用一键复制手动粘贴。'
    };
  }

  if (existingBody !== body) {
    // Clear selected range safely before inserting
    await cdpPressShortcut(wc, 'Backspace', 'Backspace', 8, 0);
    await pause(120);
    // A raw CDP Enter key pair sends no text; when TipTap doesn't handle it,
    // Chromium concatenates the next line into the same paragraph.
    await cdpInsertText(wc, body);
    await pause(300);
  }

  // Step 4: Best-effort topic chips
  const cleanTopics = [...new Set(draft.topics.map((t) => t.replace(/^#+/, '').trim()).filter(Boolean))].slice(0, 10);
  const resolvedTopics: string[] = [];
  const unresolvedTopics: string[] = [];
  const topicEditorUrl = wc.getURL();
  let topicProblem = '';
  const isPendingTopicOnly = (snap: XhsDomSnapshot, token: string) =>
    snap.url === topicEditorUrl && snap.titleValue.trim() === title &&
    normalizeText(snap.bodyText) === normalizeText(body + '\n' + token) &&
    (!snap.hasInlineTopic || normalizeText(snap.textAfterFirstTopic ?? '') === token);

  for (const topic of cleanTopics) {
    const preSnap = await snapshotXhsDom(wc);
    // Body-only readback must be exact before a topic can modify the editor.
    if (preSnap.url !== topicEditorUrl || preSnap.titleValue.trim() !== title || preSnap.hasInlineTopic ||
        normalizeText(preSnap.bodyText) !== body) {
      topicProblem = '添加话题前发现正文或编辑页已变化。';
      break;
    }
    if (preSnap.tags.includes(topic)) {
      resolvedTopics.push(topic);
      continue;
    }
    if (!await operateXhsTopicTail(wc, topicEditorUrl, 'place')) {
      topicProblem = '未能确认话题插入点在正文末尾。';
      break;
    }

    // Insert a newline and # as native text; a raw Enter pair may not create a paragraph.
    // Do not click #topicBtn: it can restore an old ProseMirror selection into the body.
    await cdpInsertText(wc, '\n#');
    await pause(120);
    const hashSnap = await snapshotXhsDom(wc);
    if (!isPendingTopicOnly(hashSnap, '#') || !await operateXhsTopicTail(wc, topicEditorUrl, 'verify')) {
      topicProblem = '话题起始符未确认写在独立的末尾行。';
      break;
    }
    await cdpInsertText(wc, topic);
    await pause(120);
    const pending = '#' + topic;
    const pendingSnap = await snapshotXhsDom(wc);
    if (!isPendingTopicOnly(pendingSnap, pending)) {
      topicProblem = '待选话题的位置无法核实。';
      break;
    }

    const topicDeadline = Date.now() + 2600;
    while (Date.now() < topicDeadline) {
      await pause(220);
      if (!await operateXhsTopicTail(wc, topicEditorUrl, 'verify')) break;
      const matched = await wc.executeJavaScript(`((expectedUrl, targetTopic) => {
        if (location.href !== expectedUrl) return false;
        const menu = document.querySelector('#creator-editor-topic-container');
        if (!menu) return false;
        const candidates = [...menu.querySelectorAll('[role="option"], .item, .topic-item, .name')];
        const hit = candidates.find(el => {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const txt = (el.innerText || '').trim().replace(/^#/, '');
          return txt === targetTopic || txt.startsWith(targetTopic + ' ') || txt.startsWith(targetTopic + '\\n');
        });
        if (!hit) return false;
        hit.click();
        return true;
      })(${JSON.stringify(topicEditorUrl)},${JSON.stringify(topic)})`, true);
      if (matched) break;
    }

    await pause(220);
    let postSnap = await snapshotXhsDom(wc);
    if (postSnap.url === topicEditorUrl && postSnap.titleValue.trim() === title && !postSnap.hasInlineTopic &&
        normalizeText(postSnap.bodyText) === body && postSnap.tags.includes(topic)) {
      resolvedTopics.push(topic);
      continue;
    }

    // Remove only the verified pending suffix through native editing, never replace a DOM block.
    if (isPendingTopicOnly(postSnap, pending) && !postSnap.tags.includes(topic) &&
        await operateXhsTopicTail(wc, topicEditorUrl, 'select-pending', pending)) {
      await cdpPressShortcut(wc, 'Backspace', 'Backspace', 8, 0);
      await pause(120);
      postSnap = await snapshotXhsDom(wc);
    }
    if (postSnap.url !== topicEditorUrl || postSnap.hasInlineTopic || postSnap.titleValue.trim() !== title ||
        normalizeText(postSnap.bodyText) !== body || postSnap.tags.includes(topic)) {
      topicProblem = '插入话题后正文或话题位置发生变化，已停止。';
      break;
    }
    unresolvedTopics.push(topic);
  }
  if (topicProblem) {
    for (const topic of cleanTopics) {
      if (!resolvedTopics.includes(topic) && !unresolvedTopics.includes(topic)) unresolvedTopics.push(topic);
    }
  }

  // Final readback verification
  const after = await snapshotXhsDom(wc);
  const actualTitle = after.titleValue.trim();
  const actualBody = normalizeText(after.bodyText);
  const titleVerified = actualTitle === title;
  const bodyVerified = actualBody === body && !after.hasInlineTopic;
  const expectedParagraphs = body.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const actualParagraphs = actualBody.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const firstParaOk = expectedParagraphs.length === 0 || (actualParagraphs[0] ?? '') === expectedParagraphs[0];
  const midIdx = Math.floor(expectedParagraphs.length / 2);
  const middleParaOk = expectedParagraphs.length < 3 || actualParagraphs.includes(expectedParagraphs[midIdx]);
  const lastParaOk = expectedParagraphs.length === 0 ||
    (actualParagraphs[actualParagraphs.length - 1] ?? '') === expectedParagraphs[expectedParagraphs.length - 1];
  const lineBreakPreserved = body.split('\n').length === actualBody.split('\n').length && bodyVerified;
  const confirmedPreviews = uploadPreview(after);
  const imagesReady =
    targetMode === 'video'
      ? await xhsVideoReceipt(wc)
      : targetMode === 'article'
        ? true
        : useAlreadyUploaded
          ? confirmedPreviews.length > 0
          : confirmedPreviews.length === expectedImages && verifiedNewImages.length === expectedImages &&
            confirmedPreviews.every((img, i) => img.src === verifiedNewImages[i]);

  const allVerified =
    titleVerified &&
    bodyVerified &&
    firstParaOk &&
    middleParaOk &&
    lastParaOk &&
    lineBreakPreserved &&
    imagesReady &&
    !topicProblem;

  return {
    ok: allVerified,
    platform: 'xhs',
    status: allVerified ? 'filled_verified' : 'filled_partial',
    message:
      allVerified
        ? targetMode === 'video'
          ? '小红书视频文件已进入编辑页，标题与正文已回读，未发布。'
          : targetMode === 'article'
            ? `小红书「写长文」已填入并回读核对通过（完整标题、${expectedParagraphs.length} 段首中末与换行一致${cleanTopics.length ? `，话题已选 ${resolvedTopics.length}/${cleanTopics.length}` : ''}），未点击网页保存或发布。`
            : `小红书编辑页已填入并回读核对通过（图片 ${confirmedPreviews.length} 张，话题已选 ${resolvedTopics.length}/${cleanTopics.length}）。下一步请点击「存为小红书草稿并核对」（绝不点发布）。`
        : topicProblem ? `小红书已停止自动添加话题：${topicProblem} 未点击保存或发布，请在右侧核对正文。`
        : `小红书已执行填入，但回读存在差异（标题:${titleVerified ? '一致' : '待核'} / 正文:${bodyVerified ? '一致' : '待核'}${targetMode === 'photo' ? ` / 预览图:${confirmedPreviews.length}/${expectedImages}` : ''}），请在右侧人工复核。`,
    details: {
      creationType: after.creationType,
      deliveryMode: targetMode,
      titleVerified,
      bodyVerified,
      firstParaOk,
      middleParaOk,
      lastParaOk,
      lineBreakPreserved,
      paragraphCountExpected: expectedParagraphs.length,
      paragraphCountActual: actualParagraphs.length,
      imageCountActual: confirmedPreviews.length,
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

  if (snap.creationType === 'article') {
    return {
      ok: false,
      platform: 'xhs',
      status: 'article_save_unverified',
      message: '小红书「写长文」网页存稿与重开回执尚未在真页验证，稿窗未触发网页保存，也不会把图文 IndexedDB 记录用作长文存稿证明。请先「保存本地版本」。',
      details: { creationType: 'article', deliveryMode: 'article', verified: false }
    };
  }

  const title = snap.titleValue.trim();
  const body = normalizeText(snap.bodyText);
  if (!snap.hasTitleInput || !snap.hasBodyEditor || !title || !body) {
    return { ok: false, platform: 'xhs', status: 'not_in_editor', message: '右侧小红书当前没有完整的标题或正文，未触发暂存。' };
  }
  if (snap.hasInlineTopic) {
    return { ok: false, platform: 'xhs', status: 'body_topic_mismatch', message: '小红书正文中间存在话题标签，未触发暂存。请先核对正文并把话题移到文末。' };
  }
  const visibleDraftId = xhsEditorIdentity(snap.url).draftId;
  const savedPreviews = snap.previewImages.filter(img => img.insideUploadPreview);
  const expectedImgCount = savedPreviews.length ||
    draft.imageIds.filter((id) => allImages.some((img) => img.id === id && fs.existsSync(img.path))).length;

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
      if (row.title !== title || (visibleDraftId && row.id !== visibleDraftId)) return false;
      if (expectedImgCount > 0 && row.count !== expectedImgCount) return false;
      const cleanedDesc = stripTrailingTopicTokens(row.desc, row.tags);
      return cleanedDesc === body;
    });
    const fresh = beforeRows
      ? candidates.filter(
          (row) => !beforeRows.some((prev) => prev.id === row.id && prev.modifiedAt === row.modifiedAt)
        )
      : [];
    if (fresh.length === 1) {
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
        ...(snap.creationType === 'photo' ? { creationType: 'photo' } : {}),
        draftEditUrl: xhsEditorIdentity(snap.url).draftId === matchedRow.id ? snap.url : null,
        ...(savedPreviews.length === matchedRow.count && savedPreviews.every(img => /^https?:\/\//i.test(img.src))
          ? { imageSources: savedPreviews.map(img => img.src) } : {}),
        savedContent: { title, body, imageIds: draft.imageIds },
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
  _allImages: ImageAsset[],
  expected: XhsExpectedDraft = {}
): Promise<AdapterResult> {
  const snap = await snapshotXhsDom(wc);
  if (snap.state === 'login_required') {
    return { ok: false, platform: 'xhs', status: 'login_required', message: '小红书当前处于登录页，无法核对重开草稿。' };
  }
  if (!snap.hasTitleInput || !snap.hasBodyEditor) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'not_in_editor',
      message: '右侧小红书卡片当前未打开完整的草稿编辑页。请从草稿箱重开目标草稿，再核对。',
      manualSteps: ['打开小红书草稿箱，点击对应图文草稿「编辑」', '待图片与正文加载完成后点击「核对重开页」']
    };
  }

  const expectedUrl = xhsEditorIdentity(expected.draftEditUrl);
  const actual = xhsEditorIdentity(snap.url);
  const expectedDraftId = expected.draftId?.trim() || expectedUrl.draftId;
  const receiptType: XhsCreationType | undefined =
    expected.savedReceiptCreationType && expected.savedReceiptCreationType !== 'unknown' && expected.savedReceiptCreationType !== 'draftbox'
      ? expected.savedReceiptCreationType
      : expectedUrl.targetParam === 'image'
        ? 'photo'
        : expectedUrl.targetParam === 'article'
          ? 'article'
          : expectedUrl.targetParam === 'video'
            ? 'video'
            : expected.imageSources?.length
              ? 'photo'
              : (expectedDraftId || expected.draftEditUrl) && new Set(draft.imageIds).size > 0
                ? 'photo'
                : undefined;
  const expectedMode: XhsCreationType | undefined =
    expected.creationType && expected.creationType !== 'unknown' && expected.creationType !== 'draftbox'
      ? expected.creationType
      : receiptType;

  if (
    snap.creationType === 'article' &&
    (receiptType === 'photo' ||
      receiptType === 'video' ||
      expectedMode === 'photo' ||
      expectedMode === 'video' ||
      Boolean(expected.imageSources?.length) ||
      new Set(draft.imageIds).size > 0 ||
      Boolean(draft.videoAssetId))
  ) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'reopen_mismatch',
      message: '小红书当前是「写长文」页，不能拿同标题或历史的图文/视频旧回执来证明长文草稿。',
      details: {
        url: snap.url,
        creationType: snap.creationType,
        expectedMode: expectedMode ?? 'photo',
        receiptType: receiptType ?? 'photo',
        identityMismatch: true
      }
    };
  }

  if (
    expectedMode &&
    snap.creationType !== 'unknown' &&
    snap.creationType !== 'draftbox' &&
    expectedMode !== snap.creationType
  ) {
    return {
      ok: false,
      platform: 'xhs',
      status: 'reopen_mismatch',
      message: '小红书当前重开页的创作类型与待核对草稿不一致，未通过核对。',
      details: {
        url: snap.url,
        creationType: snap.creationType,
        expectedMode,
        identityMismatch: true
      }
    };
  }

  const comparisons: boolean[] = [];
  if (expectedDraftId && actual.draftId) comparisons.push(expectedDraftId === actual.draftId);
  if (expectedUrl.noteId && actual.noteId) comparisons.push(expectedUrl.noteId === actual.noteId);
  const identityMismatch = comparisons.some(value => !value);
  const identityMatch = comparisons.length > 0 && !identityMismatch;
  const deliveryDraft = preparePlainTextDraftForPlatform('xhs', draft);
  const actualTitle = snap.titleValue.trim();
  const titleMatch = Boolean(deliveryDraft.title.trim() && actualTitle === deliveryDraft.title.trim());
  const expectedBody = normalizeText(deliveryDraft.body);
  const bodyMatch = Boolean(expectedBody && !snap.hasInlineTopic && normalizeText(snap.bodyText) === expectedBody);
  const previews = snap.previewImages.filter(img => img.insideUploadPreview);

  if (snap.creationType === 'article') {
    const contentMatch = titleMatch && bodyMatch;
    return {
      ok: false,
      platform: 'xhs',
      status: contentMatch ? 'article_reopen_unverified' : 'reopen_mismatch',
      message: contentMatch
        ? '小红书「写长文」当前页标题与完整正文回读一致，但长文网页存稿与重开机制尚未在真页闭环验证，未记为已核对通过（未引用任何图文旧回执）。'
        : '小红书「写长文」重开核对发现差异：' + [!titleMatch ? '标题' : '', !bodyMatch ? '正文' : ''].filter(Boolean).join('、') + '。',
      details: {
        url: snap.url,
        creationType: snap.creationType,
        expectedDraftId,
        actualDraftId: actual.draftId,
        identityMatch: false,
        identityMismatch,
        titleMatch,
        bodyMatch,
        imageMatch: false,
        imageIdentityMatch: false,
        actualTitle,
        actualImageCount: previews.length,
        expectedImageCount: 0,
        bannerObserved: snap.bannerObserved,
        bannerText: snap.bannerText
      }
    };
  }

  const expectedImgs = Math.max(1, new Set(draft.imageIds).size);
  const imageCountMatch = previews.length >= expectedImgs;
  const expectedSources = expected.imageSources?.length ? expected.imageSources : undefined;
  const actualSources = previews.map(img => img.src);
  const haveComparableImages = Boolean(expectedSources?.every(src => /^https?:\/\//i.test(src)) &&
    actualSources.every(src => /^https?:\/\//i.test(src)));
  const imageIdentityMatch = Boolean(haveComparableImages && expectedSources &&
    expectedSources.length === actualSources.length && actualSources.every((src, index) => src === expectedSources[index]));
  const imageMatch = imageCountMatch && (!haveComparableImages || imageIdentityMatch);
  const contentMatch = titleMatch && bodyMatch && imageMatch;
  const ok = contentMatch && identityMatch && imageIdentityMatch;
  const status = identityMismatch || !contentMatch ? 'reopen_mismatch' : ok ? 'reopen_verified' : 'reopen_content_only';
  const message = identityMismatch
    ? '小红书当前草稿编号与保存回执不符，不能视为原草稿。'
    : !contentMatch
      ? '小红书重开核对发现差异：' + [
          !titleMatch ? '标题' : '', !bodyMatch ? '正文' : '', !imageMatch ? '配图' : ''
        ].filter(Boolean).join('、') + '。'
      : ok
        ? '小红书重开核对通过：同一草稿、完整标题与正文，配图引用一致。'
        : !identityMatch
          ? '小红书标题与完整正文相符，但没有可匹配的保存草稿编号，未核实是否为同一草稿。'
          : '小红书草稿编号、标题及正文相符，但配图仅能核对数量，未核实是否为原图。';

  return {
    ok, platform: 'xhs', status, message,
    details: {
      url: snap.url, creationType: snap.creationType, expectedDraftId, actualDraftId: actual.draftId, identityMatch, identityMismatch,
      titleMatch, bodyMatch, imageMatch, imageIdentityMatch, actualTitle,
      actualImageCount: previews.length, expectedImageCount: expectedImgs,
      bannerObserved: snap.bannerObserved, bannerText: snap.bannerText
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
      message: '当前小红书页面尚未显示标题输入框（写长文需先点「开始写作」，图文需先传图），不能记为输入回显通过。'
    };
  }

  // Non-destructive probe: read value, append invisible check or test selection without leaving artifacts
  const probeRes = (await wc.executeJavaScript(`(() => {
    const selectors = [
      'input[placeholder*="标题"]',
      'textarea[placeholder*="标题"]',
      '[contenteditable="true"][placeholder*="标题"]',
      '[contenteditable="true"][data-placeholder*="标题"]',
      '[class*="title"] [contenteditable="true"]'
    ];
    let el = null;
    for (const s of selectors) {
      el = [...document.querySelectorAll(s)]
        .find(node => node.getBoundingClientRect().width > 0 && !node.closest('aside, nav, header, [role="dialog"], [aria-modal="true"]'));
      if (el) break;
    }
    if (!el) return { ok: false };
    const before = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') ? String(el.value || '') : String(el.innerText || el.textContent || '');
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
