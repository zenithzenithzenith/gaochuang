import fs from 'node:fs';
import type { WebContents } from 'electron';
import type { AdapterResult, ImageAsset, PlatformDraft, PlatformPageStatus } from '../../shared/types';
import { cdpInsertText, cdpPressShortcut, cdpSetFileInputFiles, pause } from './cdp';

import { CSDN_MARKDOWN_EDITOR_URL, CSDN_RICH_EDITOR_URL, hasCsdnInlineMedia } from '../../shared/csdn-entry';
export const CSDN_EDITOR_URL = CSDN_MARKDOWN_EDITOR_URL;
export { CSDN_RICH_EDITOR_URL };
export const CSDN_DRAFTBOX_URL = 'https://mp.csdn.net/mp_blog/manage/article';

export interface CsdnRichEditorSnapshot {
  detected: boolean;
  isOfficialOrigin: boolean;
  isNewEditorUrl: boolean;
  pageVisible: boolean;
  hasTitleInput: boolean;
  titleInputVisible: boolean;
  iframeCount: number;
  visibleIframeCount: number;
  multiEditorDetected: boolean;
  iframeCrossOrigin: boolean;
  hasEditableBody: boolean;
  bodyEditable: boolean;
  bodyRichMediaCount: number;
  titleValue: string;
  bodyText: string;
  isBlank: boolean;
  rejectReason: string | null;
}

export interface CsdnMarkdownDiagnostics {
  onMarkdownRoute: boolean;
  isFreshMarkdownRoute: boolean;
  pageVisible: boolean;
  hasArticleBar: boolean;
  articleBarVisible: boolean;
  articleBarInputCount: number;
  articleBarTextareaCount: number;
  articleBarContentEditableCount: number;
  rawNamedTitleCount: number;
  rawInputBoxControlCount: number;
  rawPlaceholderTitleCount: number;
  visibleNamedTitleCount: number;
  visibleInputBoxControlCount: number;
  visiblePlaceholderTitleCount: number;
  hiddenTitleCandidateCount: number;
  unwritableTitleCandidateCount: number;
  excludedContextTitleCandidateCount: number;
  contentEditableTitleCandidateCount: number;
  iframeCount: number;
  sameOriginIframeCount: number;
  iframeTitleCandidateCount: number;
  shadowHostCount: number;
  shadowTitleCandidateCount: number;
  mdEditorCount: number;
  visibleMdEditorCount: number;
  matchedTitleTier: number;
  matchedTitleIsTextarea: boolean;
}

export interface CsdnDomSnapshot {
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
  richEditor?: CsdnRichEditorSnapshot;
  markdownControlsAmbiguous?: boolean;
  canActivateTitle?: boolean;
  markdownFilePinned?: boolean;
  blankDefaultTitle?: boolean;
  markdownModelOccupied?: boolean;
  markdownModelMatches?: boolean;
  markdownHasMedia?: boolean;
  markdownDiagnostics?: CsdnMarkdownDiagnostics;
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

function isFreshCsdnMarkdownRoute(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.origin === 'https://editor.csdn.net' && /^\/md\/?$/.test(url.pathname) &&
      [...url.searchParams].every(([key, value]) =>
        /^(?:spm|from|utm_[a-z]+)$/i.test(key) || (key === 'not_checkout' && value === '1'));
  } catch { return false; }
}

function isMarkdownFillerOnly(value: string): boolean {
  // A visually empty contenteditable may retain CKEditor/Chromium caret markers.
  // Never strip these from otherwise meaningful content for equality checks.
  return !value.replace(/[\s\u200B\uFEFF]/g, '');
}

export function isCsdnRichEditorRoute(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl || '');
    return (
      url.protocol === 'https:' &&
      url.hostname.toLowerCase() === 'mp.csdn.net' &&
      /^\/mp_blog\/creation\/editor(?:\/|$)/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}

function normalizeRichTitle(value: string): string {
  return String(value || '').replace(/\r\n?/g, '\n').replace(/\n+/g, ' ').trim();
}

function normalizeRichBodyText(value: string): string {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/^(?:[ \t]*\n)+/, '')
    .split('\n')
    .map((line) => (/^[ \t]*$/.test(line) ? '' : line.replace(/[ \t]+$/, '')))
    .join('\n')
    .trimEnd();
}

function safeJsonArg(value: unknown): string {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

const CSDN_RICH_DOM_HELPERS = String.raw`
  const parseUrlSafe = (raw) => {
    try { return new URL(String(raw || '')); } catch { return null; }
  };
  const getRichUrlState = (href) => {
    const parsed = parseUrlSafe(href);
    const topOrigin = parsed ? parsed.origin : String(typeof location !== 'undefined' && location.origin ? location.origin : '');
    const isOfficialOrigin = Boolean(
      parsed &&
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'mp.csdn.net' &&
      !parsed.username &&
      !parsed.password &&
      (!parsed.port || parsed.port === '443')
    );
    const isRichPath = Boolean(parsed && /^\/mp_blog\/creation\/editor(?:\/|$)/i.test(parsed.pathname));
    const isNewEditorPath = Boolean(parsed && /^\/mp_blog\/creation\/editor\/?$/i.test(parsed.pathname));
    const hasExistingIdParam = Boolean(parsed && [...parsed.searchParams.entries()].some(([k, v]) => {
      const key = String(k || '').toLowerCase();
      const val = String(v || '').trim();
      if (!val) return false;
      if (key === 'not_checkout') return val === '0' || val === 'false';
      return (
        key === 'articleid' ||
        key === 'article_id' ||
        key === 'draftid' ||
        key === 'draft_id' ||
        key === 'id' ||
        key === 'blogid' ||
        key === 'blog_id'
      );
    }));
    return {
      topOrigin,
      isOfficialOrigin,
      isRichPath,
      isNewEditorUrl: isOfficialOrigin && isNewEditorPath && !hasExistingIdParam
    };
  };
  const isStyleVisible = (el) => {
    if (!el || el.isConnected === false) return false;
    if (typeof el.closest === 'function' && el.closest('[hidden], [inert]')) return false;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const view = cur.ownerDocument && cur.ownerDocument.defaultView;
      const cs = (view && typeof view.getComputedStyle === 'function'
        ? view.getComputedStyle
        : typeof getComputedStyle === 'function' ? getComputedStyle : null);
      if (cs) {
        const st = cs(cur);
        if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) {
          return false;
        }
      }
      if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.hasAttribute('inert'))) {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  };
  const isElementVisible = (el) => {
    if (!isStyleVisible(el)) return false;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return false;
    }
    return true;
  };
  const inspectIframe = (frameEl, href, topOrigin) => {
    if (!frameEl) return { crossOrigin: false, frameDoc: null };
    try {
      if (frameEl.hasAttribute && frameEl.hasAttribute('sandbox')) {
        const tokens = String(frameEl.getAttribute('sandbox') || '').toLowerCase().split(/\s+/).filter(Boolean);
        if (!tokens.includes('allow-same-origin')) {
          return { crossOrigin: true, frameDoc: null };
        }
      }
      const rawSrc = frameEl.getAttribute ? (frameEl.getAttribute('src') || '').trim() : String(frameEl.src || '').trim();
      if (rawSrc && !/^(?:about:blank|javascript:)/i.test(rawSrc)) {
        const parsedSrc = new URL(rawSrc, href);
        if (topOrigin && parsedSrc.origin !== topOrigin) {
          return { crossOrigin: true, frameDoc: null };
        }
      }
    } catch {
      return { crossOrigin: true, frameDoc: null };
    }
    let frameDoc = null;
    try {
      frameDoc = frameEl.contentDocument || (frameEl.contentWindow && frameEl.contentWindow.document) || null;
    } catch {
      return { crossOrigin: true, frameDoc: null };
    }
    if (!frameDoc) {
      return { crossOrigin: true, frameDoc: null };
    }
    try {
      const viewOrigin = frameDoc.defaultView && typeof frameDoc.defaultView.origin === 'string'
        ? frameDoc.defaultView.origin
        : '';
      if (viewOrigin && topOrigin && viewOrigin !== topOrigin) {
        return { crossOrigin: true, frameDoc: null };
      }
      const locOrigin = frameDoc.location && typeof frameDoc.location.origin === 'string'
        ? frameDoc.location.origin
        : '';
      if (locOrigin && locOrigin !== 'null' && topOrigin && locOrigin !== topOrigin) {
        return { crossOrigin: true, frameDoc: null };
      }
      const docHref = (frameDoc.location && frameDoc.location.href) || frameDoc.URL || '';
      if (docHref && !/^(?:about:blank|javascript:)/i.test(docHref)) {
        const parsedDoc = new URL(docHref, href);
        if (topOrigin && parsedDoc.origin !== topOrigin) {
          return { crossOrigin: true, frameDoc: null };
        }
      }
      void frameDoc.body;
    } catch {
      return { crossOrigin: true, frameDoc: null };
    }
    return { crossOrigin: false, frameDoc };
  };
  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'LI', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TR'
  ]);
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT']);
  const getTag = (node) => String(node.tagName || node.nodeName || '').toUpperCase();
  const getTextNodeValue = (node) => String(node.nodeValue ?? node.data ?? node.textContent ?? '');
  const isFillerBr = (brNode) => {
    const attrType = brNode.getAttribute ? brNode.getAttribute('type') : null;
    const attrFiller = brNode.getAttribute ? brNode.getAttribute('data-cke-filler') : null;
    if (attrType === '_moz' || attrFiller === 'true') return true;
    if (brNode.classList && typeof brNode.classList.contains === 'function' && brNode.classList.contains('ProseMirror-trailingBreak')) {
      return true;
    }
    const parent = brNode.parentNode;
    if (!parent || !parent.childNodes) return false;
    const siblings = [...parent.childNodes];
    const idx = siblings.indexOf(brNode);
    if (idx < 0) return false;
    for (let i = idx + 1; i < siblings.length; i += 1) {
      const sib = siblings[i];
      if (sib.nodeType === 3) {
        if (/[^\s\u00a0]/.test(getTextNodeValue(sib))) return false;
      } else if (sib.nodeType === 1) {
        if (!SKIP_TAGS.has(getTag(sib))) return false;
      }
    }
    return true;
  };
  const readChildren = (parent) => {
    const children = parent && parent.childNodes ? [...parent.childNodes] : [];
    const hasBlockChild = children.some((c) => c.nodeType === 1 && BLOCK_TAGS.has(getTag(c)));
    const lines = [];
    let inline = '';
    for (const child of children) {
      if (child.nodeType === 3) {
        const txt = getTextNodeValue(child);
        if (hasBlockChild && !/[^\s\u00a0]/.test(txt)) continue;
        inline += txt;
      } else if (child.nodeType === 1) {
        const tag = getTag(child);
        if (SKIP_TAGS.has(tag)) continue;
        if (BLOCK_TAGS.has(tag)) {
          if (inline) {
            lines.push(inline);
            inline = '';
          }
          lines.push(readNode(child));
        } else {
          inline += readNode(child);
        }
      }
    }
    if (inline) lines.push(inline);
    return lines.join('\n');
  };
  const readNode = (node) => {
    if (!node) return '';
    if (node.nodeType === 3) return getTextNodeValue(node);
    if (node.nodeType !== 1) return '';
    const tag = getTag(node);
    if (SKIP_TAGS.has(tag)) return '';
    if (tag === 'BR') return isFillerBr(node) ? '' : '\n';
    return readChildren(node);
  };
  const readRichDomText = (root) => (root ? readChildren(root) : '');
  const normalizeTitleInPage = (value) => String(value || '').replace(/\r\n?/g, '\n').replace(/\n+/g, ' ').trim();
  const normalizeRichBodyInPage = (value) =>
    String(value || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/^(?:[ \t]*\n)+/, '')
      .split('\n')
      .map((line) => (/^[ \t]*$/.test(line) ? '' : line.replace(/[ \t]+$/, '')))
      .join('\n')
      .trimEnd();
  const locateRichEditor = (pinToken) => {
    const href = (typeof location !== 'undefined' && location.href) ? location.href : '';
    const rawText = (document.body && document.body.innerText) ? document.body.innerText : '';
    const loginUrlHit = /passport\.csdn\.net/i.test(href) || /\/login(?:[/?#]|$)/i.test(href);
    const urlState = getRichUrlState(href);
    const mdEl = document.querySelector('.editor__inner[contenteditable="true"], .editor__inner');
    const hasVisibleMdEditor = Boolean(mdEl && mdEl.getBoundingClientRect && mdEl.getBoundingClientRect().width > 0);
    const hasRichMarkerDom = Boolean(document.querySelector('textarea#txtTitle, iframe.cke_wysiwyg_frame'));
    const richDetected = urlState.isRichPath || (!/editor\.csdn\.net\/md/i.test(href) && !hasVisibleMdEditor && hasRichMarkerDom);
    if (!richDetected) return { detected: false };

    const loginHit = loginUrlHit || (!hasRichMarkerDom && /(?:请先登录|扫码登录|立即登录|账号密码登录)/.test(rawText));
    const pageVisible = typeof document.visibilityState !== 'string' || document.visibilityState === 'visible';
    const visibleTitles = [...document.querySelectorAll('textarea#txtTitle')].filter(isElementVisible);
    const allCkeFrames = [...document.querySelectorAll('iframe.cke_wysiwyg_frame')];
    const visibleCkeFrames = allCkeFrames.filter(isElementVisible);
    const visibleCkeRoots = [...document.querySelectorAll('.cke')].filter(isElementVisible);
    const topCkeRootCount = visibleCkeRoots.filter((r) => !visibleCkeRoots.some((o) => o !== r && o.contains(r))).length;
    const visibleTopEditables = [...document.querySelectorAll('.cke_editable, .editor__inner[contenteditable="true"], .editor__inner')].filter(isElementVisible);
    const otherVisibleEditorFrames = [...document.querySelectorAll('iframe')].filter((f) => {
      if (!isElementVisible(f) || visibleCkeFrames.includes(f)) return false;
      if (/cke|wysiwyg|editor/i.test(f.className || '')) return true;
      try {
        const d = f.contentDocument;
        return Boolean(d && d.body && (/\bcke_editable\b/.test(String(d.body.className || '')) || d.querySelector?.('.cke_editable')));
      } catch {
        return false;
      }
    });

    const titleEl = visibleTitles.length === 1 ? visibleTitles[0] : null;
    const titleWritable = Boolean(
      titleEl &&
      !titleEl.disabled &&
      !titleEl.readOnly &&
      titleEl.getAttribute?.('aria-disabled') !== 'true' &&
      titleEl.getAttribute?.('aria-readonly') !== 'true'
    );
    const frameEl = visibleCkeFrames.length === 1 ? visibleCkeFrames[0] : null;
    const iframeInfo = inspectIframe(frameEl, href, urlState.topOrigin);
    const frameDoc = iframeInfo.frameDoc;
    const bodyEl = frameDoc ? frameDoc.body : null;
    const inFrameMultiEditable = Boolean(
      frameDoc &&
      typeof frameDoc.querySelectorAll === 'function' &&
      [...frameDoc.querySelectorAll('.cke_editable')].filter((el) => el !== bodyEl).length > 0
    );
    const multiEditorDetected =
      visibleTitles.length > 1 ||
      visibleCkeFrames.length > 1 ||
      topCkeRootCount > 1 ||
      visibleTopEditables.length > 0 ||
      otherVisibleEditorFrames.length > 0 ||
      inFrameMultiEditable;

    const hasCkeEditableClass = Boolean(
      bodyEl &&
      ((bodyEl.classList && typeof bodyEl.classList.contains === 'function' && bodyEl.classList.contains('cke_editable')) ||
        /\bcke_editable\b/.test(String(bodyEl.className || '')))
    );
    const ceAttr = bodyEl && bodyEl.getAttribute ? bodyEl.getAttribute('contenteditable') : null;
    const bodyEditable = Boolean(
      bodyEl &&
      hasCkeEditableClass &&
      isStyleVisible(bodyEl) &&
      ceAttr !== 'false' &&
      bodyEl.getAttribute?.('aria-readonly') !== 'true' &&
      bodyEl.getAttribute?.('aria-disabled') !== 'true' &&
      (bodyEl.isContentEditable === true ||
        ceAttr === '' ||
        String(ceAttr || '').toLowerCase() === 'true' ||
        String(bodyEl.contentEditable || '').toLowerCase() === 'true')
    );

    const bodyRichMediaCount =
      bodyEl && typeof bodyEl.querySelectorAll === 'function'
        ? bodyEl.querySelectorAll('img, video, audio, iframe, object, embed, svg, canvas, source, track, table, hr').length
        : 0;
    const titleValue = titleEl && urlState.isOfficialOrigin ? String(titleEl.value || '') : '';
    const bodyText = bodyEl && !iframeInfo.crossOrigin && urlState.isOfficialOrigin ? readRichDomText(bodyEl) : '';
    const isBlank =
      normalizeTitleInPage(titleValue) === '' &&
      normalizeRichBodyInPage(bodyText) === '' &&
      bodyRichMediaCount === 0;

    let rejectReason = null;
    if (loginHit) rejectReason = 'login_required';
    else if (!urlState.isOfficialOrigin) rejectReason = 'cross_origin_page';
    else if (!urlState.isNewEditorUrl) rejectReason = 'not_new_editor';
    else if (!pageVisible) rejectReason = 'page_not_visible';
    else if (multiEditorDetected) rejectReason = 'multi_editor';
    else if (visibleCkeFrames.length === 0) rejectReason = 'editor_iframe_missing';
    else if (iframeInfo.crossOrigin) rejectReason = 'cross_origin_iframe';
    else if (!titleEl || !titleWritable) rejectReason = 'title_input_missing';
    else if (!bodyEl || !bodyEditable) rejectReason = 'editable_body_missing';

    const ready = !rejectReason;
    if (pinToken && ready) {
      const g = typeof window !== 'undefined' ? window : globalThis;
      g.__gcCsdnRichPin = {
        token: pinToken,
        url: href,
        titleEl,
        frameEl,
        frameDoc,
        bodyEl
      };
    }

    return {
      detected: true,
      ready,
      loginHit,
      rejectReason,
      href,
      titleEl,
      frameEl,
      frameDoc,
      bodyEl,
      richEditor: {
        detected: true,
        isOfficialOrigin: urlState.isOfficialOrigin,
        isNewEditorUrl: urlState.isNewEditorUrl,
        pageVisible,
        hasTitleInput: Boolean(titleEl && titleWritable),
        titleInputVisible: Boolean(titleEl),
        iframeCount: allCkeFrames.length,
        visibleIframeCount: visibleCkeFrames.length,
        multiEditorDetected,
        iframeCrossOrigin: iframeInfo.crossOrigin,
        hasEditableBody: Boolean(bodyEl && hasCkeEditableClass),
        bodyEditable,
        bodyRichMediaCount,
        titleValue,
        bodyText,
        isBlank,
        rejectReason
      }
    };
  };
  const inspectRichPage = (pinToken) => {
    const res = locateRichEditor(pinToken);
    if (!res.detected) return null;
    const state = res.loginHit ? 'login_required' : res.ready ? 'editor_ready' : 'unknown';
    return {
      url: res.href,
      state,
      hasTitleInput: Boolean(res.richEditor.hasTitleInput && res.richEditor.isOfficialOrigin),
      hasMdEditor: false,
      hasSaveButton: false,
      titleValue: res.ready ? res.richEditor.titleValue : '',
      mdText: '',
      saveStatusText: '',
      markdownImageLinks: [],
      previewImages: [],
      richEditor: res.richEditor
    };
  };
  const verifyPinnedRichEditor = (pinToken, expectedUrl, consumePin) => {
    const g = typeof window !== 'undefined' ? window : globalThis;
    const href = (typeof location !== 'undefined' && location.href) ? location.href : '';
    const pin = g.__gcCsdnRichPin || null;
    if (consumePin) {
      try { delete g.__gcCsdnRichPin; } catch {}
    }
    if (href !== expectedUrl || !pin || pin.token !== pinToken || pin.url !== href) {
      return { ok: false, reason: 'navigation_changed', actualUrl: href };
    }
    const probe = locateRichEditor(null);
    if (!probe.detected) {
      return { ok: false, reason: 'navigation_changed', actualUrl: href };
    }
    if (probe.rejectReason) {
      return { ok: false, reason: probe.rejectReason, actualUrl: href };
    }
    if (
      probe.titleEl !== pin.titleEl ||
      probe.frameEl !== pin.frameEl ||
      probe.frameDoc !== pin.frameDoc ||
      probe.bodyEl !== pin.bodyEl
    ) {
      return { ok: false, reason: 'iframe_replaced', actualUrl: href };
    }
    return { ok: true, href, probe };
  };
`;

// Loading /md/ (even with not_checkout=1) can reopen the last local file.
// Use the editor's own New Article action and its confirmation. Keep file IDs
// inside the page. Only a previously unknown file can qualify as newly created.
export async function openNewCsdnMarkdown(wc: WebContents): Promise<boolean> {
  return wc.executeJavaScript(`(async () => {
    if (location.origin !== 'https://editor.csdn.net' || !['/md','/md/'].includes(location.pathname) ||
        document.visibilityState !== 'visible') return false;
    const bars = [...document.querySelectorAll('.navigation-bar--editor')].filter(e => e.offsetWidth && e.offsetHeight);
    const nav = bars.length === 1 && bars[0].__vue__;
    const store = nav?.$store;
    if (typeof nav?.createArticle !== 'function' || !store?.state.file?.itemMap ||
        !store.getters['file/current']?.id || store.state.isTpl ||
        [...document.querySelectorAll('.modal,[role=dialog]')].some(e => e.offsetWidth && e.offsetHeight)) return false;
    const known = new Set(Object.keys(store.state.file.itemMap));
    known.add(store.getters['file/current'].id);
    try { await nav.createArticle(); } catch { return false; }
    // The editor selects its new file asynchronously after the confirmation.
    const deadline = performance.now() + 2000;
    do {
      const id = store.getters['file/current']?.id;
      if (id && !known.has(id) && store.state.file.currentId === id &&
          store.getters['content/current']?.id === id + '/content') {
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (performance.now() < deadline);
    return false;
  })()`, true);
}

const CSDN_MARKDOWN_CONTROLS = String.raw`
    const markdownFileState = (bindToken, checkToken) => {
      const bar = document.querySelector('.article-bar')?.__vue__;
      const store = bar?.$store;
      const f = store?.getters?.['file/current'];
      const c = store?.getters?.['content/current'];
      // Reloading /md/ can restore a genuinely empty local file. Check its
      // contents independently of how it was opened. Pin this fill to the
      // selected file, keeping CSDN's local IDs inside the editor document.
      const linked = Boolean(f?.id && store.state.file.currentId === f.id && c?.id === f.id + '/content');
      if (bindToken && linked && window.__gcMarkdownFill?.token !== bindToken) {
        window.__gcMarkdownFill = { token: bindToken, store, id: f.id };
      }
      const pin = window.__gcMarkdownFill;
      const expected = checkToken || bindToken;
      const pinned = Boolean(expected && linked && pin?.token === expected && pin.store === store && pin.id === f.id);
      const occupied = Boolean(f && (!linked || window.articleId || f.articleid || f.articlestatus || store.state.isTpl ||
        f.descr || f.tags?.length || f.categories?.length || f.coverimages?.length || f.sourceDownloadUrl ||
        f.resource_id || f.vote_id || f.scheduled_time || f.originallink || f.plan?.length ||
        Object.keys(c?.comments || {}).length || Object.keys(c?.discussions || {}).length));
      const blank = linked && !occupied && typeof c.text === 'string' && !c.text.trim() &&
        !store.getters['syncedContent/current']?.text?.trim() &&
        typeof c.properties === 'string' && c.properties.trim() === store.getters['data/computedSettings']?.newFileProperties?.trim() &&
        (!f.name || f.name === '【无标题】') && bar.title === '【无标题】' && bar.getAppointDate?.() === '【无标题】';
      return { pinned, blank, occupied };
    };
    // Chromium's innerText can add a layout newline around an empty
    // contenteditable line (<div><br></div>). Read one line per simple DIV
    // instead, but fall back to native innerText for nested/rich editors.
    const readMarkdownText = (root) => {
      if (!root) return '';
      // CLEdit keeps the literal newlines inside its section spans. innerText
      // adds a second layout break at each section boundary.
      if (root.tagName === 'PRE' && root.classList.contains('markdown-highlighting') &&
          root.querySelector('.cledit-section')) return root.textContent;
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
      return (first ? [first, ...lines] : lines).join('\n');
    };
    const findMarkdownControls = () => {
      const parseMdRoute = () => {
        try {
          const rawHref = typeof location !== 'undefined' && location.href ? String(location.href) : '';
          const u = new URL(rawHref);
          const onMarkdownRoute = u.protocol === 'https:' &&
            u.hostname.toLowerCase() === 'editor.csdn.net' &&
            !u.username &&
            !u.password &&
            (!u.port || u.port === '443') &&
            /^\/md(?:\/|$)/.test(u.pathname);
          const isFreshMarkdownRoute = onMarkdownRoute &&
            /^\/md\/?$/.test(u.pathname) &&
            [...u.searchParams].every(([key, value]) =>
              /^(?:spm|from|utm_[a-z]+)$/i.test(key) || (key === 'not_checkout' && value === '1'));
          return { onMarkdownRoute, isFreshMarkdownRoute };
        } catch {
          return { onMarkdownRoute: false, isFreshMarkdownRoute: false };
        }
      };
      const route = parseMdRoute();
      const visible = el => {
        if (!el || el.isConnected === false) return false;
        if (typeof el.closest === 'function' && el.closest('[hidden],[inert]')) return false;
        const r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        if (!r || r.width <= 0 || r.height <= 0) return false;
        let cur = el;
        while (cur && (cur === el || cur.nodeType === 1)) {
          const view = cur.ownerDocument && cur.ownerDocument.defaultView;
          const cs = (view && typeof view.getComputedStyle === 'function'
            ? view.getComputedStyle
            : typeof getComputedStyle === 'function' ? getComputedStyle : null);
          if (cs) {
            const style = cs(cur);
            if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0')) {
              return false;
            }
          }
          if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.hasAttribute('inert'))) return false;
          cur = cur.parentElement;
        }
        return true;
      };
      const inExcludedContext = (el, includeNav = true) => Boolean(
        typeof el?.closest === 'function' &&
        el.closest(includeNav
          ? 'nav,aside,[role="dialog"],[aria-modal="true"],.editor__inner,.editor__preview,.markdown-preview,.markdown_views'
          : 'aside,[role="dialog"],[aria-modal="true"],.editor__inner,.editor__preview,.markdown-preview,.markdown_views')
      );
      const isWritableTitle = el => {
        if (!el) return false;
        const tag = String(el.tagName || '').toUpperCase();
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
        if (tag === 'INPUT') {
          const type = String(el.getAttribute?.('type') || el.type || 'text').trim().toLowerCase();
          if (type && type !== 'text') return false;
        }
        return !el.disabled &&
          !el.readOnly &&
          el.getAttribute?.('aria-disabled') !== 'true' &&
          el.getAttribute?.('aria-readonly') !== 'true';
      };
      const qsa = (root, sel) => {
        try {
          return root && typeof root.querySelectorAll === 'function' ? [...root.querySelectorAll(sel)] : [];
        } catch {
          return [];
        }
      };
      const dedup = list => [...new Set(list.filter(Boolean))];
      const filterTitles = (list, includeNav = true) =>
        dedup(list).filter(el => !inExcludedContext(el, includeNav) && visible(el) && isWritableTitle(el));

      const namedSel = 'input.article-bar__title,textarea.article-bar__title,.article-bar__title input,.article-bar__title textarea';
      const boxSel = '.article-bar__input-box input,.article-bar__input-box textarea';
      const scopedLabelSel = '.article-bar input[placeholder*="标题"],.article-bar textarea[placeholder*="标题"],.article-bar input[aria-label*="标题"],.article-bar textarea[aria-label*="标题"],[class*="article-bar"] input[placeholder*="标题"],[class*="article-bar"] textarea[placeholder*="标题"],[class*="article-bar"] input[aria-label*="标题"],[class*="article-bar"] textarea[aria-label*="标题"]';
      const fallbackLabelSel = 'input[placeholder*="标题"],textarea[placeholder*="标题"],input[aria-label*="标题"],textarea[aria-label*="标题"]';

      const t1 = route.onMarkdownRoute ? filterTitles(qsa(document, namedSel), false) : [];
      const t2 = route.onMarkdownRoute && !t1.length ? filterTitles(qsa(document, boxSel), false) : [];
      const t3 = route.onMarkdownRoute && !t1.length && !t2.length ? filterTitles(qsa(document, scopedLabelSel), false) : [];
      const matchedTitleTier = t1.length ? 1 : t2.length ? 2 : t3.length ? 3 : 0;
      const titles = matchedTitleTier === 1 ? t1 : matchedTitleTier === 2 ? t2 : matchedTitleTier === 3 ? t3 : [];

      const rawEditors = route.onMarkdownRoute ? dedup(qsa(document, '.editor__inner[contenteditable="true"]')) : [];
      const editors = rawEditors.filter(el =>
        visible(el) &&
        !(typeof el.closest === 'function' && el.closest('[role="dialog"],[aria-modal="true"]')) &&
        el.getAttribute?.('aria-disabled') !== 'true' &&
        el.getAttribute?.('aria-readonly') !== 'true' &&
        el.isContentEditable !== false
      );
      const titleEl = titles.length === 1 ? titles[0] : null;
      const mdEl = editors.length === 1 ? editors[0] : null;
      // CSDN swaps a visible display div for its sibling input on click.
      // A hidden input alone is never actionable. Polling must not click or focus.
      const displays = route.onMarkdownRoute
        ? qsa(document, '.article-bar .article-bar__input-box .article-bar__title-display').filter(e => visible(e) && !inExcludedContext(e, false))
        : [];
      const candidates = displays.length ? dedup([...qsa(document, namedSel), ...qsa(document, boxSel), ...qsa(document, scopedLabelSel)]) : [];
      const display = displays.length === 1 ? displays[0] : null;
      const sibling = candidates.length === 1 ? candidates[0] : null;
      const paired = display && sibling && !titleEl && isWritableTitle(sibling) &&
        sibling.matches('input.article-bar__title.article-bar__title--input') &&
        sibling.parentElement === display.parentElement && display.parentElement?.classList.contains('article-bar__input-box') &&
        sibling.style?.display === 'none' && sibling.getAttribute('aria-hidden') === 'true' && !visible(sibling) &&
        !inExcludedContext(sibling, false) && !sibling.closest('[hidden],[inert]') &&
        (display.textContent.trim() === sibling.value.trim() || (!sibling.value && display.textContent.trim() === sibling.placeholder));
      const titleDisplay = paired ? display : null;
      const collapsedTitle = paired ? sibling : null;
      const markdownControlsAmbiguous = titles.length > 1 || editors.length > 1 ||
        displays.length > 1 || (displays.length > 0 && (candidates.length > 1 || !!titleEl));

      const collectDiagnostics = () => {
        const pageVisible = typeof document.visibilityState !== 'string' || document.visibilityState === 'visible';
        if (!route.onMarkdownRoute) {
          return {
            onMarkdownRoute: false,
            isFreshMarkdownRoute: false,
            pageVisible,
            hasArticleBar: false,
            articleBarVisible: false,
            articleBarInputCount: 0,
            articleBarTextareaCount: 0,
            articleBarContentEditableCount: 0,
            rawNamedTitleCount: 0,
            rawInputBoxControlCount: 0,
            rawPlaceholderTitleCount: 0,
            visibleNamedTitleCount: 0,
            visibleInputBoxControlCount: 0,
            visiblePlaceholderTitleCount: 0,
            hiddenTitleCandidateCount: 0,
            unwritableTitleCandidateCount: 0,
            excludedContextTitleCandidateCount: 0,
            contentEditableTitleCandidateCount: 0,
            iframeCount: 0,
            sameOriginIframeCount: 0,
            iframeTitleCandidateCount: 0,
            shadowHostCount: 0,
            shadowTitleCandidateCount: 0,
            mdEditorCount: 0,
            visibleMdEditorCount: 0,
            matchedTitleTier: 0,
            matchedTitleIsTextarea: false
          };
        }
        const articleBars = dedup(qsa(document, '.article-bar,[class*="article-bar"]'));
        const articleBarInputs = dedup(articleBars.flatMap(bar => qsa(bar, 'input')));
        const articleBarTextareas = dedup(articleBars.flatMap(bar => qsa(bar, 'textarea')));
        const articleBarCes = dedup(articleBars.flatMap(bar => qsa(bar, '[contenteditable="true"],[contenteditable=""]')))
          .filter(el => !el.classList?.contains('editor__inner') && !el.closest?.('.editor__inner'));
        const rawNamed = dedup(qsa(document, namedSel));
        const rawBox = dedup(qsa(document, boxSel));
        const rawLabel = dedup(qsa(document, fallbackLabelSel));
        const allCandidates = dedup([...rawNamed, ...rawBox, ...rawLabel]);

        let iframeCount = 0;
        let sameOriginIframeCount = 0;
        let iframeTitleCandidateCount = 0;
        let shadowHostCount = 0;
        let shadowTitleCandidateCount = 0;
        if (!titleEl) {
          const frames = qsa(document, 'iframe');
          iframeCount = frames.length;
          for (const frame of frames) {
            try {
              const fd = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document) || null;
              if (fd && fd.body !== undefined) {
                sameOriginIframeCount += 1;
                iframeTitleCandidateCount += dedup([
                  ...qsa(fd, namedSel),
                  ...qsa(fd, boxSel),
                  ...qsa(fd, fallbackLabelSel)
                ]).filter(el => !inExcludedContext(el) && visible(el) && isWritableTitle(el)).length;
              }
            } catch {
              // Cross-origin frame
            }
          }
          const shadowContainers = dedup([
            ...articleBars,
            ...qsa(document, 'header,main,body > *,.article-bar__title,.article-bar__input-box')
          ]);
          for (const host of shadowContainers) {
            if (host && host.shadowRoot) {
              shadowHostCount += 1;
              shadowTitleCandidateCount += dedup([
                ...qsa(host.shadowRoot, namedSel),
                ...qsa(host.shadowRoot, boxSel),
                ...qsa(host.shadowRoot, fallbackLabelSel)
              ]).filter(el => !inExcludedContext(el) && visible(el) && isWritableTitle(el)).length;
            }
          }
        }

        const namedSet = new Set([...rawNamed, ...rawBox]);
        const isAllowedCandidate = el => !inExcludedContext(el, !namedSet.has(el));
        const ceTitleCandidates = !titleEl
          ? dedup([
              ...qsa(document, '.article-bar__title[contenteditable="true"],.article-bar__input-box [contenteditable="true"],[class*="article-bar"] [contenteditable="true"][placeholder*="标题"],[class*="article-bar"] [contenteditable="true"][data-placeholder*="标题"]')
            ]).filter(el => !inExcludedContext(el, false) && visible(el))
          : [];

        return {
          onMarkdownRoute: true,
          isFreshMarkdownRoute: route.isFreshMarkdownRoute,
          pageVisible,
          hasArticleBar: articleBars.length > 0,
          articleBarVisible: articleBars.some(visible),
          articleBarInputCount: articleBarInputs.length,
          articleBarTextareaCount: articleBarTextareas.length,
          articleBarContentEditableCount: articleBarCes.length,
          rawNamedTitleCount: rawNamed.length,
          rawInputBoxControlCount: rawBox.length,
          rawPlaceholderTitleCount: rawLabel.length,
          visibleNamedTitleCount: rawNamed.filter(el => !inExcludedContext(el, false) && visible(el)).length,
          visibleInputBoxControlCount: rawBox.filter(el => !inExcludedContext(el, false) && visible(el)).length,
          visiblePlaceholderTitleCount: rawLabel.filter(el => !inExcludedContext(el, true) && visible(el)).length,
          hiddenTitleCandidateCount: allCandidates.filter(el => isAllowedCandidate(el) && !visible(el)).length,
          unwritableTitleCandidateCount: allCandidates.filter(el => isAllowedCandidate(el) && visible(el) && !isWritableTitle(el)).length,
          excludedContextTitleCandidateCount: allCandidates.filter(el => !isAllowedCandidate(el)).length,
          contentEditableTitleCandidateCount: ceTitleCandidates.length,
          iframeCount,
          sameOriginIframeCount,
          iframeTitleCandidateCount,
          shadowHostCount,
          shadowTitleCandidateCount,
          mdEditorCount: rawEditors.length,
          visibleMdEditorCount: editors.length,
          matchedTitleTier,
          matchedTitleIsTextarea: Boolean(titleEl && String(titleEl.tagName || '').toUpperCase() === 'TEXTAREA')
        };
      };

      return {
        titleEl, titleDisplay, collapsedTitle,
        mdEl,
        visible,
        markdownControlsAmbiguous,
        isMarkdownRoute: route.onMarkdownRoute,
        isFreshMarkdownRoute: route.isFreshMarkdownRoute,
        markdownDiagnostics: collectDiagnostics()
      };
    };
`;

async function snapshotCsdnDomInternal(wc: WebContents, pinToken?: string, checkMarkdownToken?: string): Promise<CsdnDomSnapshot> {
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
      const __gcRichSnap = ((pinToken) => {
        ${CSDN_RICH_DOM_HELPERS}
        return inspectRichPage(pinToken);
      })(${pinToken ? safeJsonArg(pinToken) : 'null'});
      if (__gcRichSnap) return __gcRichSnap;

      const href = location.href || '';
      const rawText = (document.body && document.body.innerText) ? document.body.innerText : '';
      const loginHit = /passport\\.csdn\\.net/i.test(href) || /\\/login(?:[/?#]|$)/i.test(href);

      ${CSDN_MARKDOWN_CONTROLS}
      const { titleEl, titleDisplay, collapsedTitle, mdEl, visible, markdownControlsAmbiguous, markdownDiagnostics } = findMarkdownControls();
      const mediaSelector = 'img,video,audio,iframe,object,embed,canvas,svg,source,track,table';
      const markdownHasMedia = Boolean(mdEl && mdEl.querySelector?.(mediaSelector)) ||
        [...document.querySelectorAll('.editor__preview,.markdown-preview,.markdown_views')]
          .filter(visible).some(preview => Boolean(preview.querySelector?.(mediaSelector)));
      const saveBtn = [...document.querySelectorAll('button.btn-save, button[data-title="保存草稿"], button[title="保存草稿"], button')]
        .find(b => {
          const r = b.getBoundingClientRect();
          const txt = (b.innerText || b.getAttribute('data-title') || b.getAttribute('title') || '').trim();
          return r.width > 0 && r.height > 0 && txt.includes('保存草稿') && !txt.includes('发布');
        }) || null;

      const mdText = readMarkdownText(mdEl);
      const file = markdownFileState(markdownDiagnostics.onMarkdownRoute && ${safeJsonArg(pinToken ?? null)}, ${safeJsonArg(checkMarkdownToken ?? null)});
      const modelText = document.querySelector('.article-bar')?.__vue__?.$store?.getters?.['content/current']?.text;
      const markdownModelMatches = mdEl?.tagName !== 'PRE' || !mdEl.classList.contains('markdown-highlighting') ||
        (typeof modelText === 'string' && modelText.trimEnd() === mdText.trimEnd());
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
      else if ((titleEl || titleDisplay) && mdEl && !markdownControlsAmbiguous && markdownDiagnostics.pageVisible) state = 'editor_ready';

      return {
        url: href,
        state,
        hasTitleInput: Boolean(titleEl),
        hasMdEditor: Boolean(mdEl && mdEl.getBoundingClientRect().width > 0),
        hasSaveButton: Boolean(saveBtn),
        canActivateTitle: Boolean(titleDisplay && markdownDiagnostics.pageVisible),
        markdownFilePinned: file.pinned,
        blankDefaultTitle: file.blank,
        markdownModelOccupied: file.occupied,
        markdownModelMatches,
        titleValue: String((titleEl || collapsedTitle)?.value || ''),
        mdText,
        saveStatusText,
        markdownImageLinks: links,
        previewImages: dedupImgs,
        markdownControlsAmbiguous,
        markdownHasMedia,
        markdownDiagnostics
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

export async function snapshotCsdnDom(wc: WebContents): Promise<CsdnDomSnapshot> {
  return snapshotCsdnDomInternal(wc);
}

function describeRichEditorRejection(rich: CsdnRichEditorSnapshot): { status: string; message: string } {
  switch (rich.rejectReason) {
    case 'cross_origin_page':
      return {
        status: 'cross_origin_rejected',
        message: '当前页面不是官方 CSDN 富文本同源（https://mp.csdn.net），已拒绝写入或跳转。'
      };
    case 'not_new_editor':
      return {
        status: 'not_new_editor',
        message: '当前页面不是 CSDN 富文本新建页（可能包含已有文章或草稿编号），已按安全规则拒绝覆盖，且未从当前页跳走。'
      };
    case 'page_not_visible':
      return {
        status: 'editor_not_visible',
        message: 'CSDN 新建富文本页当前不可见，已拒绝写入。请先保持窗口和 CSDN 卡片可见后重试。'
      };
    case 'multi_editor':
      return {
        status: 'multi_editor_rejected',
        message: '检测到页面存在多个编辑器或编辑框（要求仅有一个可见 iframe.cke_wysiwyg_frame 与单一标题框），已拒绝写入。'
      };
    case 'cross_origin_iframe':
      return {
        status: 'cross_origin_rejected',
        message: '检测到 CSDN 富文本内嵌 iframe 跨域或不可同源访问，已拒绝写入。'
      };
    case 'title_input_missing':
      return {
        status: 'editor_not_ready',
        message: '未定位到可见可写的 CSDN 富文本标题框（textarea#txtTitle），未写入也未跳走。'
      };
    case 'editor_iframe_missing':
      return {
        status: 'editor_not_ready',
        message: '未定位到唯一的可见 CSDN 富文本编辑框（iframe.cke_wysiwyg_frame），未写入也未跳走。'
      };
    case 'editable_body_missing':
      return {
        status: 'editor_not_ready',
        message: 'CSDN 富文本 iframe.cke_wysiwyg_frame 内未定位到可见可编辑的 .cke_editable 正文区，未写入也未跳走。'
      };
    default:
      return {
        status: 'editor_not_ready',
        message: 'CSDN 新建富文本编辑器尚未就绪，未写入也未跳走。'
      };
  }
}

export async function inspectCsdnPage(wc: WebContents): Promise<AdapterResult> {
  const snap = await snapshotCsdnDom(wc);
  if (snap.richEditor?.detected) {
    if (snap.state === 'login_required') {
      return {
        ok: false,
        platform: 'csdn',
        status: 'login_required',
        message: 'CSDN 当前需要登录。可拖拽右侧 CSDN 卡片边框拉宽后再扫码登录。',
        details: snap as unknown as Record<string, unknown>
      };
    }
    if (snap.state === 'editor_ready') {
      return {
        ok: true,
        platform: 'csdn',
        status: 'editor_ready',
        message: `CSDN 新建富文本编辑器就绪（${snap.richEditor.isBlank ? '空白可填' : '已有内容'}；支持纯文字或单张正文图片并回读，视频、多图与保存发布尚未接入）。`,
        details: snap as unknown as Record<string, unknown>
      };
    }
    const rejected = describeRichEditorRejection(snap.richEditor);
    return {
      ok: false,
      platform: 'csdn',
      status: rejected.status,
      message: rejected.message,
      details: snap as unknown as Record<string, unknown>
    };
  }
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
            : snap.hasMdEditor && !snap.hasTitleInput && (snap.markdownDiagnostics?.hiddenTitleCandidateCount ?? 0) > 0
              ? 'CSDN 正文已加载，但标题栏不可见，暂不能自动填稿。'
              : `CSDN 页面加载中或位于其他页（${snap.url}）。`,
    details: snap as unknown as Record<string, unknown>
  };
}

async function clearCsdnRichPin(wc: WebContents): Promise<void> {
  if (wc.isDestroyed()) return;
  await wc.executeJavaScript('(() => { try { delete (typeof window !== "undefined" ? window : globalThis).__gcCsdnRichPin; } catch {} })()', true).catch(() => null);
}

function mapRichAbortResult(
  reason: string,
  rich: CsdnRichEditorSnapshot,
  expectedUrl: string,
  phase: 'write' | 'readback',
  maxLen?: number,
  actualUrl?: string
): AdapterResult {
  if (reason === 'navigation_changed') {
    return {
      ok: false,
      platform: 'csdn',
      status: 'navigation_changed',
      message: phase === 'write'
        ? '写前检测到 CSDN 富文本页面发生了导航或重载，已中止写入（未修改或保存网页）。'
        : '回读前检测到 CSDN 富文本页面发生导航或重载，未能确认写入。',
      details: { richEditor: true, expectedUrl, actualUrl }
    };
  }
  if (reason === 'iframe_replaced') {
    return {
      ok: false,
      platform: 'csdn',
      status: 'iframe_replaced',
      message: phase === 'write'
        ? '写前检测到 CSDN 富文本 iframe 或编辑节点被替换，已中止写入（未修改或保存网页）。'
        : '回读时检测到 CSDN 富文本 iframe 或编辑节点被替换，未能确认写入。',
      details: { richEditor: true, url: expectedUrl }
    };
  }
  if (reason === 'existing_content') {
    return {
      ok: false,
      platform: 'csdn',
      status: 'existing_content',
      message: '写前检测到 CSDN 富文本编辑区已出现其他内容（非完全同稿），已阻止覆盖。',
      details: { richEditor: true, url: expectedUrl }
    };
  }
  if (reason === 'over_limit') {
    return {
      ok: false,
      platform: 'csdn',
      status: 'over_limit',
      message: `CSDN 富文本标题超过页面上限（${maxLen ?? 0} 字），未截断或写入。`,
      details: { richEditor: true, maxLength: maxLen ?? 0 }
    };
  }
  const mapped = describeRichEditorRejection({ ...rich, rejectReason: reason });
  return {
    ok: false,
    platform: 'csdn',
    status: mapped.status,
    message: mapped.message,
    details: { richEditor: true, rejectReason: reason }
  };
}


/** Use the tested CKEditor image chooser, never its save or publish controls. */
async function addCsdnRichImage(wc: WebContents, expectedUrl: string, pinToken: string, title: string, body: string, file: string): Promise<{ ok: boolean; evidence?: Record<string, unknown> }> {
  const dbg = wc.debugger;
  if (!isCsdnRichEditorRoute(expectedUrl) || wc.isDestroyed() || wc.getURL() !== expectedUrl || !dbg || dbg.isAttached()) return {ok:false};
  const args = safeJsonArg({ pinToken, expectedUrl, title, body });
  const evaluate = (script: string) => wc.executeJavaScript(script, true);
  let listener: ((event: unknown, method: string, params: { backendNodeId?: number }) => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let attached = false;
  try {
    const opened = await evaluate(`((a) => {
      ${CSDN_RICH_DOM_HELPERS}
      const v = verifyPinnedRichEditor(a.pinToken, a.expectedUrl, false);
      if (!v.ok || v.probe.richEditor.bodyRichMediaCount ||
          normalizeTitleInPage(v.probe.titleEl.value) !== a.title ||
          normalizeRichBodyInPage(readRichDomText(v.probe.bodyEl)) !== a.body) return false;
      const click = [...document.querySelectorAll('a.cke_button__imageoutside')]
        .filter(e => isElementVisible(e) && e.title === '图像' && e.closest('[class*=cke_tool]'));
      if (click.length !== 1) return false;
      const sel = v.probe.frameDoc.getSelection();
      const range = v.probe.frameDoc.createRange();
      range.selectNodeContents(v.probe.bodyEl);
      range.collapse(false);
      if (sel) { sel.removeAllRanges(); sel.addRange(range); }
      click[0].click();
      return true;
    })(${args})`);
    if (opened !== true || wc.getURL() !== expectedUrl) return {ok:false};
    dbg.attach('1.3');
    attached = true;
    await dbg.sendCommand('Page.enable');
    await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
    const event = new Promise<number | undefined>(resolve => {
      listener = (_e, method, params) => {
        if (method === 'Page.fileChooserOpened') resolve(params?.backendNodeId);
      };
      dbg.on('message', listener);
      timeout = setTimeout(() => resolve(undefined), 3000);
    });
    const clickPicker = await evaluate(`((a) => {
      ${CSDN_RICH_DOM_HELPERS}
      const v = verifyPinnedRichEditor(a.pinToken, a.expectedUrl, false);
      if (!v.ok || v.probe.richEditor.bodyRichMediaCount) return false;
      const dialogs = [...document.querySelectorAll('[role=dialog]')]
        .filter(e => isElementVisible(e) && e.innerText.includes('选择图片'));
      if (dialogs.length !== 1) return false;
      const buttons = [...dialogs[0].querySelectorAll('button,label,a,[role=button],span')].filter(e =>
        isElementVisible(e) && e.innerText.trim() === '选择图片' && !e.disabled);
      const target = buttons.filter(e => !buttons.some(x => x !== e && e.contains(x)));
      const files = [...dialogs[0].querySelectorAll('input[type=file]')]
        .filter(f => !f.disabled && !f.files?.length && /image|png|jpe?g/.test(f.accept));
      if (target.length !== 1 || files.length !== 1) return false;
      files[0].dataset.gcCsdnRichImage = a.pinToken;
      target[0].click();
      return true;
    })(${args})`);
    if (clickPicker !== true) return {ok:false};
    const backendNodeId = await event;
    if (!backendNodeId || wc.isDestroyed() || wc.getURL() !== expectedUrl) return {ok:false};
    const { node } = await dbg.sendCommand('DOM.describeNode', { backendNodeId });
    const attrs = Array.isArray(node?.attributes) ? node.attributes : [];
    const fields = new Map<string,string>();
    for (let i = 0; i + 1 < attrs.length; i += 2) fields.set(attrs[i], attrs[i + 1]);
    if (node?.nodeName !== 'INPUT' || fields.get('type') !== 'file' ||
        fields.get('data-gc-csdn-rich-image') !== pinToken || !/image|png|jpe?g/.test(fields.get('accept') ?? '') ||
        wc.isDestroyed() || wc.getURL() !== expectedUrl) return {ok:false};
    await dbg.sendCommand('DOM.setFileInputFiles', { backendNodeId, files:[file] });
  } catch {
    return {ok:false};
  } finally {
    if (timeout) clearTimeout(timeout);
    if (listener) dbg.removeListener('message', listener);
    if (attached && dbg.isAttached()) {
      await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => null);
      if (dbg.isAttached()) { try { dbg.detach(); } catch { /* already closed */ } }
    }
  }

  let evidence: Record<string, unknown> | undefined;
  for (let i = 0; i < 30; i++) {
    if (wc.isDestroyed() || wc.getURL() !== expectedUrl) return {ok:false};
    const check = await evaluate(`((a) => {
      ${CSDN_RICH_DOM_HELPERS}
      const v = verifyPinnedRichEditor(a.pinToken, a.expectedUrl, false);
      if (!v.ok) return { ok:false, evidence:{ pin:false, reason:v.reason } };
      // CKEditor inserts a 1×1 drag-handle sprite beside the uploaded
      // picture. It is editor chrome, not a second article image.
      const chrome = '.cke_widget_drag_handler_container,.cke_widget_drag_handler,[data-cke-temp]';
      const images = [...v.probe.bodyEl.querySelectorAll('img')].filter(img => !img.closest(chrome));
      const copy = v.probe.bodyEl.cloneNode(true);
      for (const e of copy.querySelectorAll(chrome)) e.remove();
      const otherMedia = [...copy.querySelectorAll('video,audio,iframe,object,embed,svg,canvas,source,track,table,hr')].map(e => e.tagName);
      const mediaBlockShape = [];
      for (const e of [...copy.children]) {
        // The added picture-only block can contain editor caret markers
        // (e.g. zero-width spaces). Don't skip ordinary blank paragraphs.
        if (e.tagName === 'IMG' || e.querySelector('img')) {
          const residue = e.textContent.replace(/[\\s\\p{Cf}]/gu, '');
          mediaBlockShape.push({ tag:e.tagName, textChars:e.textContent.length, residueChars:residue.length,
            residueCategories:[...residue].map(c=>/\\p{L}/u.test(c)?'letter':/\\p{N}/u.test(c)?'number':c.codePointAt(0)).slice(0,8) });
          // CSDN's captionless inline image has a literal zero-width caret
          // followed by its own “编辑” control. Only omit that exact widget;
          // adjacent text or a real caption must still fail full readback.
          const widget = e.firstElementChild;
          const knownCsdnImageControl = e.tagName === 'P' && e.childElementCount === 1 &&
            widget?.matches('span.cke_widget_wrapper.cke_widget_inline.cke_widget_image.cke_image_nocaption') &&
            widget.textContent === '\u200B编辑' && e.textContent === widget.textContent;
          if (!residue || knownCsdnImageControl) e.remove();
        }
      }
      const titleMatches = normalizeTitleInPage(v.probe.titleEl.value) === a.title;
      const actual = normalizeRichBodyInPage(readRichDomText(copy));
      const bodyMatches = actual === a.body;
      let firstMismatch = 0;
      while (firstMismatch < Math.min(actual.length,a.body.length) && actual[firstMismatch] === a.body[firstMismatch]) firstMismatch++;
      return { ok:titleMatches && bodyMatches, done:images.length === 1 && otherMedia.length === 0 &&
        images[0].complete && images[0].naturalWidth > 0 && images[0].naturalHeight > 0,
        evidence:{ pin:true, titleMatches, bodyMatches, firstMismatch:bodyMatches?null:firstMismatch,
          expectedChars:a.body.length, actualChars:actual.length, realImageCount:images.length, otherMedia, mediaBlockShape } };
    })(${args})`).catch(() => null);
    // The picker/dialog can transiently remount controls as CKEditor inserts the image.
    // Poll read-only; success still requires the original pin and exact, complete text.
    if (check?.evidence) evidence = check.evidence;
    if (check?.ok && check.done) return {ok:true,evidence};
    await pause(400);
  }
  return {ok:false,evidence};
}

async function fillCsdnRichEditorDraft(
  wc: WebContents,
  initialSnap: CsdnDomSnapshot,
  draft: PlatformDraft,
  richTitle: string,
  richBody: string,
  pinToken: string,
  allImages: ImageAsset[]
): Promise<AdapterResult> {
  try {
    if (wc.isDestroyed()) {
      return {
        ok: false,
        platform: 'csdn',
        status: 'editor_unavailable',
        message: 'CSDN 视图已关闭，未写入富文本内容。'
      };
    }

    const currentWcUrl = wc.getURL() || '';
    if (currentWcUrl && initialSnap.url && currentWcUrl !== initialSnap.url) {
      return {
        ok: false,
        platform: 'csdn',
        status: 'navigation_changed',
        message: '写前检测到 CSDN 页面发生导航变化，已中止写入（未修改或保存网页）。'
      };
    }

    if (initialSnap.state === 'login_required') {
      return {
        ok: false,
        platform: 'csdn',
        status: 'login_required',
        message: 'CSDN 尚未登录，本地稿件已保留。请先拉宽右侧 CSDN 卡片完成登录。',
        manualSteps: ['拖拽右侧 CSDN 卡片边框拉宽以完整露出登录二维码', '扫码登录后再点击「填入 CSDN 编辑页」']
      };
    }

    const rich = initialSnap.richEditor;
    if (!rich) {
      return {
        ok: false,
        platform: 'csdn',
        status: 'editor_unavailable',
        message: '未检测到可用的 CSDN 新建富文本编辑器，未跳转也未写入。'
      };
    }

    if (rich.rejectReason) {
      const rejected = describeRichEditorRejection(rich);
      return {
        ok: false,
        platform: 'csdn',
        status: rejected.status,
        message: rejected.message,
        details: { richEditor: true, url: initialSnap.url, rejectReason: rich.rejectReason }
      };
    }

    const requestedImages = [...new Set(draft.imageIds)];
    const hasEmbeddedImageRef = hasCsdnInlineMedia(draft.body);
    const hasImages = requestedImages.length > 0 || Boolean(draft.coverAssetId) || hasEmbeddedImageRef;
    const hasVideo = Boolean(draft.videoAssetId);
    let richImagePath: string | undefined;
    if (requestedImages.length === 1 && !draft.coverAssetId && !hasEmbeddedImageRef && !hasVideo) {
      const selected = allImages.find(asset => asset.id === requestedImages[0]);
      if (!selected || !fs.statSync(selected.path,{throwIfNoEntry:false})?.isFile()) {
        return { ok:false, platform:'csdn', status:'image_file_missing', message:'本次选中的图片不可用，未写入网页。' };
      }
      richImagePath = selected.path;
    }
    if ((hasImages && !richImagePath) || hasVideo) {
      const missingParts = [
        hasImages ? '图片' : '',
        hasVideo ? '视频' : ''
      ].filter(Boolean).join('与');
      return {
        ok: false,
        platform: 'csdn',
        status: 'rich_editor_media_unsupported',
        message: `CSDN 新版富文本编辑器尚未接入${missingParts}写入（未猜测视频工具、未丢弃本地素材，也未改写、保存或发布网页）。当前支持纯文字或单张正文图片，不支持多图、内联图、封面或视频。`,
        details: {
          richEditor: true,
          url: initialSnap.url,
          hasImages,
          hasVideo,
          requestedImagesCount: requestedImages.length,
          hasCoverAsset: Boolean(draft.coverAssetId),
          videoAssetId: draft.videoAssetId ?? null,
          imageSupported: false,
          videoSupported: false,
          contentModified: false
        },
        manualSteps: [
          `当前 CSDN 新建富文本仅接入纯文字或单张正文图片；勾选的${missingParts}未填入，本地素材仍在`,
          '若只需先填入纯文字，请先取消本地图片/视频绑定后再填入；或留在右侧页面手动补充素材'
        ]
      };
    }

    const existingTitle = normalizeRichTitle(rich.titleValue);
    const existingBody = normalizeRichBodyText(rich.bodyText);
    const hasRichMedia = rich.bodyRichMediaCount > 0;
    const isBlank = existingTitle === '' && existingBody === '' && !hasRichMedia;
    const isExactSameDraft = !hasRichMedia && existingTitle === richTitle && existingBody === richBody;

    if (!isBlank && !isExactSameDraft) {
      return {
        ok: false,
        platform: 'csdn',
        status: 'existing_content',
        message: '右侧 CSDN 富文本编辑页已有其他内容（非完全同稿），已按安全护栏阻止覆盖。未保存或发布。',
        details: {
          richEditor: true,
          url: initialSnap.url,
          existingTitleLength: existingTitle.length,
          existingBodyLength: existingBody.length,
          bodyRichMediaCount: rich.bodyRichMediaCount
        },
        manualSteps: ['如需新填本篇，请打开全新的空白 CSDN 富文本新建页', '或手动合并后自行保存']
      };
    }

    const urlBeforeWrite = wc.getURL() || '';
    if (urlBeforeWrite && initialSnap.url && urlBeforeWrite !== initialSnap.url) {
      return {
        ok: false,
        platform: 'csdn',
        status: 'navigation_changed',
        message: '写前检测到 CSDN 页面已跳转，已中止写入（未修改或保存网页）。'
      };
    }

    const writeOutcome = (await wc.executeJavaScript(`((args) => {
      ${CSDN_RICH_DOM_HELPERS}
      const verified = verifyPinnedRichEditor(args.pinToken, args.expectedUrl, false);
      if (!verified.ok) return verified;
      const { href, probe } = verified;
      const curTitle = normalizeTitleInPage(probe.titleEl.value);
      const curBody = normalizeRichBodyInPage(readRichDomText(probe.bodyEl));
      const curMedia = probe.richEditor.bodyRichMediaCount;
      const curBlank = curTitle === '' && curBody === '' && curMedia === 0;
      const curExact = curMedia === 0 && curTitle === args.nextTitle && curBody === args.nextBody;
      if ((!curBlank && !curExact) || (args.expectedBlank && !curBlank)) {
        return { ok: false, reason: 'existing_content', actualUrl: href };
      }
      const attrMax = Number(probe.titleEl.getAttribute && probe.titleEl.getAttribute('maxlength'));
      const propMax = typeof probe.titleEl.maxLength === 'number' && probe.titleEl.maxLength > 0 ? probe.titleEl.maxLength : 0;
      const maxLen = Number.isFinite(attrMax) && attrMax > 0 ? attrMax : propMax;
      if (maxLen > 0 && Array.from(args.nextTitle).length > maxLen) {
        return { ok: false, reason: 'over_limit', maxLen, actualUrl: href };
      }
      if (args.writeContent && !curExact) {
        const titleEl = probe.titleEl;
        const frameDoc = probe.frameDoc;
        const bodyEl = probe.bodyEl;
        const titleWin = titleEl.ownerDocument && titleEl.ownerDocument.defaultView;
        const TaCtor = (titleWin && titleWin.HTMLTextAreaElement) || (typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement : null);
        const taProto = TaCtor && TaCtor.prototype;
        const taSetter = taProto && titleEl instanceof TaCtor
          ? Object.getOwnPropertyDescriptor(taProto, 'value')?.set
          : null;
        if (typeof titleEl.focus === 'function') titleEl.focus();
        if (taSetter) taSetter.call(titleEl, args.nextTitle);
        else titleEl.value = args.nextTitle;

        const fire = (target, type, useInputEvent) => {
          if (!target || typeof target.dispatchEvent !== 'function') return;
          const win = target.ownerDocument && target.ownerDocument.defaultView;
          const InputCtor = useInputEvent ? ((win && win.InputEvent) || (typeof InputEvent !== 'undefined' ? InputEvent : null)) : null;
          const EvCtor = (win && win.Event) || (typeof Event !== 'undefined' ? Event : null);
          if (InputCtor) {
            target.dispatchEvent(new InputCtor(type, { bubbles: true, inputType: 'insertText', data: null }));
          } else if (EvCtor) {
            target.dispatchEvent(new EvCtor(type, { bubbles: true }));
          } else {
            target.dispatchEvent({ type, bubbles: true });
          }
        };
        fire(titleEl, 'input', true);
        fire(titleEl, 'change', false);

        if (typeof bodyEl.focus === 'function') bodyEl.focus();
        while (bodyEl.firstChild) {
          bodyEl.removeChild(bodyEl.firstChild);
        }
        for (const line of args.nextBody.split('\\n')) {
          const p = frameDoc.createElement('p');
          if (line.length > 0) {
            p.appendChild(frameDoc.createTextNode(line));
          } else {
            p.appendChild(frameDoc.createElement('br'));
          }
          bodyEl.appendChild(p);
        }
        fire(bodyEl, 'input', true);
        fire(bodyEl, 'change', false);
        return { ok: true, wrote: true };
      }
      return { ok: true, wrote: false };
    })(${safeJsonArg({
      pinToken,
      expectedUrl: initialSnap.url,
      nextTitle: richTitle,
      nextBody: richBody,
      writeContent: !isExactSameDraft,
      expectedBlank: isBlank
    })})`, true)) as { ok: boolean; wrote?: boolean; reason?: string; maxLen?: number; actualUrl?: string };

    if (!writeOutcome?.ok) {
      return mapRichAbortResult(
        writeOutcome?.reason || 'write_aborted',
        rich,
        initialSnap.url,
        'write',
        writeOutcome?.maxLen,
        writeOutcome?.actualUrl
      );
    }

    if (writeOutcome.wrote) {
      await pause(120);
    }

    if (wc.isDestroyed()) {
      return {
        ok: false,
        platform: 'csdn',
        status: 'editor_unavailable',
        message: '写入后 CSDN 视图已关闭，未能完成全量回读验证。'
      };
    }

    const urlAfterWrite = wc.getURL() || '';
    if (urlAfterWrite && initialSnap.url && urlAfterWrite !== initialSnap.url) {
      return {
        ok: false,
        platform: 'csdn',
        status: 'navigation_changed',
        message: '写入后检测到 CSDN 页面发生导航变化，未能确认当前页回读结果。'
      };
    }

    const readback = (await wc.executeJavaScript(`((args) => {
      ${CSDN_RICH_DOM_HELPERS}
      const verified = verifyPinnedRichEditor(args.pinToken, args.expectedUrl, false);
      if (!verified.ok) return verified;
      const { href, probe } = verified;
      return {
        ok: true,
        actualTitle: normalizeTitleInPage(probe.titleEl.value),
        actualBody: normalizeRichBodyInPage(readRichDomText(probe.bodyEl)),
        bodyRichMediaCount: probe.richEditor.bodyRichMediaCount,
        url: href
      };
    })(${safeJsonArg({ pinToken, expectedUrl: initialSnap.url })})`, true)) as {
      ok: boolean;
      reason?: string;
      actualUrl?: string;
      actualTitle?: string;
      actualBody?: string;
      bodyRichMediaCount?: number;
      url?: string;
    };

    if (!readback?.ok) {
      return mapRichAbortResult(
        readback?.reason || 'readback_failed',
        rich,
        initialSnap.url,
        'readback',
        undefined,
        readback?.actualUrl
      );
    }

    const titleVerified = readback.actualTitle === richTitle;
    const bodyVerified = readback.actualBody === richBody;
    const noExtraRichMedia = readback.bodyRichMediaCount === 0;
    const verified = titleVerified && bodyVerified && noExtraRichMedia;
    const lines = richBody.split('\n');

    if (!verified) {
      return {
        ok: false,
        platform: 'csdn',
        status: 'fill_readback_mismatch',
        message: `CSDN 新建富文本已填入，但全量 DOM 文本回读不一致（标题:${titleVerified ? '一致' : '不一致'} / 正文:${bodyVerified ? '一致' : '不一致'} / 意外富媒体:${noExtraRichMedia ? '无' : '存在'}）。未保存或发布，本地稿件已保留。`,
        details: {
          richEditor: true,
          titleVerified,
          bodyVerified,
          noExtraRichMedia,
          expectedTitleChars: richTitle.length,
          actualTitleChars: readback.actualTitle?.length ?? 0,
          expectedBodyChars: richBody.length,
          actualBodyChars: readback.actualBody?.length ?? 0,
          bodyRichMediaCount: readback.bodyRichMediaCount ?? 0,
          url: readback.url || initialSnap.url,
          saved: false,
          published: false
        }
      };
    }

    if (richImagePath) {
      const inserted = await addCsdnRichImage(wc, initialSnap.url, pinToken, richTitle, richBody, richImagePath);
      return {
        ok: inserted.ok, platform:'csdn', status:inserted.ok?'filled_verified':'inline_images_unverified',
        message:inserted.ok?'CSDN 新建富文本的标题、正文和 1 张图片均已回读；未保存或发布。':'CSDN 文案已写入，但未确认同页正文和图片均通过；不会重复上传，未保存或发布。',
        details:{richEditor:true,titleVerified:inserted.ok,bodyVerified:inserted.ok,imageVerified:inserted.ok,imageValidation:inserted.evidence,saved:false,published:false}
      };
    }

    return {
      ok: true,
      platform: 'csdn',
      status: 'filled_verified',
      message: isExactSameDraft
        ? 'CSDN 新建富文本编辑页已核对通过（现有纯文字稿与当前稿完全一致，保留段落空行；未保存或发布）。'
        : 'CSDN 新建富文本编辑页已填入纯文字并全量 DOM 回读通过（标题一致、段落空行保留；未保存或发布）。',
      details: {
        richEditor: true,
        titleVerified: true,
        bodyVerified: true,
        reusedExactDraft: isExactSameDraft,
        paragraphCount: lines.length,
        blankLineCount: lines.filter((line) => line === '').length,
        url: readback.url || initialSnap.url,
        saved: false,
        published: false
      }
    };
  } finally {
    await clearCsdnRichPin(wc);
  }
}

export async function fillCsdnDraft(
  wc: WebContents,
  draft: PlatformDraft,
  allImages: ImageAsset[]
): Promise<AdapterResult> {
  const title = draft.title.replace(/\r\n?/g, '\n').trim();
  const richTitle = normalizeRichTitle(draft.title);
  const body = reopenMarkdown(draft.body).text;
  const richBody = normalizeRichBodyText(draft.body);

  if (!title || !richTitle) {
    return { ok: false, platform: 'csdn', status: 'invalid_draft', message: 'CSDN 文章标题不能为空，请先在左侧填写。' };
  }
  if (!body || !richBody) {
    return { ok: false, platform: 'csdn', status: 'invalid_draft', message: 'CSDN 正文不能为空，请先生成或填写。' };
  }

  const richPinToken = `csdn_rich_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const initialUrl = wc.getURL() || '';
  if (isCsdnRichEditorRoute(initialUrl)) {
    const richSnap = await snapshotCsdnDomInternal(wc, richPinToken);
    return fillCsdnRichEditorDraft(wc, richSnap, draft, richTitle, richBody, richPinToken, allImages);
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


  let snap = await snapshotCsdnDomInternal(wc, richPinToken);
  if (snap.richEditor?.detected || isCsdnRichEditorRoute(snap.url)) {
    await clearCsdnRichPin(wc);
    return { ok:false, platform:'csdn', status:'navigation_changed', message:'页面已切到富文本，未写入。请先确认格式与媒体限制。' };
  }
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform: 'csdn',
      status: 'login_required',
      message: 'CSDN 尚未登录，本地稿件已保留。请先拉宽右侧 CSDN 卡片完成登录。',
      manualSteps: ['拖拽右侧 CSDN 卡片边框拉宽以完整露出登录二维码', '扫码登录后再点击「填入 CSDN 编辑页」']
    };
  }


  if (/^https:\/\/mp\.csdn\.net\/mp_blog\/creation\/home\/?$/.test(snap.url)) {
    return { ok: false, platform: 'csdn', status: 'editor_unavailable',
      message: '请先打开 Markdown 编辑页，或明确选择「打开富文本备用页」。未切页或写入。' };
  }

  if (snap.markdownControlsAmbiguous) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'editor_unavailable',
      message: '无法唯一确定 CSDN 标题或正文输入框，未修改网页。请使用「打开新编辑页」。',
      details: {
        hasTitleInput: snap.hasTitleInput,
        hasMdEditor: snap.hasMdEditor,
        ambiguous: true,
        markdownDiagnostics: snap.markdownDiagnostics ?? null
      }
    };
  }
  const onMarkdownRoute = (raw: string) => {
    try {
      const url = new URL(raw);
      return url.origin === 'https://editor.csdn.net' && /^\/md(?:\/|$)/.test(url.pathname);
    } catch { return false; }
  };
  if (onMarkdownRoute(snap.url) && !isFreshCsdnMarkdownRoute(snap.url)) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'existing_content',
      message: '右侧 CSDN 编辑器中已有其他文章草稿，已按安全护栏阻止覆盖。',
      details: {
        hasTitleInput: snap.hasTitleInput,
        hasMdEditor: snap.hasMdEditor,
        markdownDiagnostics: snap.markdownDiagnostics ?? null
      },
      manualSteps: ['如需新填本篇，请点击左侧「打开新编辑页」', '或一键复制正文在右侧手工合并']
    };
  }
  const markdownReady = () => onMarkdownRoute(snap.url) && snap.hasMdEditor && (snap.hasTitleInput || snap.canActivateTitle) && !snap.markdownControlsAmbiguous && snap.markdownDiagnostics?.pageVisible !== false;
  const blockedLogin = (): AdapterResult => ({
    ok: false, platform: 'csdn', status: 'login_required',
    message: '打开 CSDN Markdown 编辑器时跳转到登录页，请先登录。'
  });
  if (!markdownReady()) {
    // A partially mounted editor is not a reason to reload it. Wait for both
    // fields in the same page; do not stop polling as soon as the body appears.
    if (!onMarkdownRoute(snap.url)) {
      if (snap.markdownHasMedia || snap.markdownImageLinks.length || csdnReceiptId(snap.url) ||
          snap.hasMdEditor || snap.hasTitleInput ||
          (snap.titleValue.trim() && snap.titleValue.trim() !== title) ||
          (normalizeText(snap.mdText) && !isDefaultCsdnTemplate(snap.mdText)) ||
          wc.isDestroyed() || wc.getURL() !== snap.url) {
        return {
          ok: false, platform: 'csdn', status: 'existing_content',
          message: '右侧 CSDN 页面有未确认的内容，未跳转或覆盖。请先保存或打开空白编辑页。'
        };
      }
      try { await wc.loadURL(CSDN_EDITOR_URL); }
      catch {
        return { ok: false, platform: 'csdn', status: 'editor_unavailable',
          message: 'CSDN Markdown 编辑页没有加载成功，未写入。请在右侧确认页面是否能打开。' };
      }
      snap = await snapshotCsdnDomInternal(wc, richPinToken);
    }
    const waitingUrl = snap.url;
    const deadline = Date.now() + 14000;
    while (!markdownReady() && onMarkdownRoute(waitingUrl) && snap.url === waitingUrl &&
           snap.state !== 'login_required' && !snap.markdownControlsAmbiguous &&
           Date.now() < deadline && !wc.isDestroyed()) {
      await pause(350);
      snap = await snapshotCsdnDomInternal(wc, richPinToken);
    }
    if (snap.state === 'login_required') return blockedLogin();
    if (snap.url !== waitingUrl || wc.isDestroyed() || wc.getURL() !== waitingUrl) {
      return { ok: false, platform: 'csdn', status: 'editor_unavailable',
        message: '等待时 CSDN 编辑页已切换，未写入。请确认右侧是目标页面后再试。' };
    }
  }

  if (!markdownReady()) {
    const missing = !onMarkdownRoute(snap.url) ? '右侧尚未进入 CSDN Markdown 页'
      : snap.markdownControlsAmbiguous ? '页面上有多个候选输入框，无法安全选择'
      : !snap.hasTitleInput && !snap.hasMdEditor ? '没识别到标题和正文输入框'
      : !snap.hasTitleInput ? ((snap.markdownDiagnostics?.hiddenTitleCandidateCount ?? 0) > 0
        ? '识别到正文，但 CSDN 标题栏不可见' : '识别到正文，但没识别到标题输入框')
        : '识别到标题，但没识别到 Markdown 正文输入框';
    return {
      ok: false, platform: 'csdn', status: 'editor_unavailable',
      message: missing + '，未写入。请核对右侧页面，或用「打开新编辑页」。',
      details: {
        hasTitleInput: snap.hasTitleInput,
        hasMdEditor: snap.hasMdEditor,
        ambiguous: !!snap.markdownControlsAmbiguous,
        markdownDiagnostics: snap.markdownDiagnostics ?? null
      }
    };
  }

  // Existing-content safety guard (allows clearing CSDN's built-in welcome guide)
  const fresh = isFreshCsdnMarkdownRoute(snap.url);
  const existingMd = fresh && isMarkdownFillerOnly(snap.mdText) ? '' : normalizeText(snap.mdText);
  const existingTitle = fresh && isMarkdownFillerOnly(snap.titleValue) ? '' : snap.titleValue.trim();
  const markdownToken = snap.markdownFilePinned ? richPinToken : undefined;
  const replaceDefault = Boolean(markdownToken && snap.blankDefaultTitle && !existingMd && snap.titleValue === '【无标题】');
  const sameBody = reopenMarkdown(snap.mdText).text === body;
  const differentTitle = !!existingTitle && existingTitle !== title && !replaceDefault;
  const differentBody = !!existingMd && !sameBody && (Boolean(existingTitle) || !isDefaultCsdnTemplate(existingMd));
  if (!fresh || wc.isDestroyed() || wc.getURL() !== snap.url || snap.markdownModelOccupied ||
      snap.markdownModelMatches === false || snap.markdownHasMedia || snap.markdownImageLinks.length ||
      differentTitle || differentBody) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'existing_content',
      message: existingTitle === '【无标题】' && !existingMd
        ? '标题为【无标题】，但未能确认文件身份和内容都符合空白稿条件，已停止写入。'
        : differentTitle && !existingMd
        ? '右侧 Markdown 页已有不同标题，即使正文为空也不会覆盖。请核对标题，或另开空白页。'
        : '右侧 CSDN 编辑器中已有其他文章草稿，已按安全护栏阻止覆盖。',
      manualSteps: ['如需新填本篇，请点击左侧「打开新编辑页」', '或一键复制正文在右侧手工合并']
    };
  }

  // Step 1: Fill title via native setter + focus + input event
  const mdTitleOutcome = (await wc.executeJavaScript(`(async (nextTitle) => {
    ${CSDN_MARKDOWN_CONTROLS}
    const before = findMarkdownControls();
    const unchanged = c => {
      const file = markdownFileState(null, ${safeJsonArg(markdownToken ?? null)});
      return c.isFreshMarkdownRoute && c.markdownDiagnostics.pageVisible &&
        !file.occupied && (!${!!markdownToken} || file.pinned) && (!${replaceDefault} || file.blank) &&
        location.href === ${safeJsonArg(snap.url)} && !c.markdownControlsAmbiguous && c.mdEl &&
        readMarkdownText(c.mdEl) === ${safeJsonArg(snap.mdText)} &&
        (c.titleEl || c.collapsedTitle)?.value === ${safeJsonArg(snap.titleValue)};
    };
    if (!before.isFreshMarkdownRoute) return { ok: false, reason: 'not_fresh_route' };
    if (!unchanged(before)) return { ok: false, reason: 'controls_unavailable' };
    if (before.titleDisplay) {
      before.titleDisplay.click();
      await Promise.resolve();
    }
    const current = findMarkdownControls();
    const el = current.titleEl;
    if (!el || !unchanged(current) || current.mdEl !== before.mdEl ||
        el !== (before.titleEl || before.collapsedTitle) || el.getAttribute?.('aria-hidden') === 'true') {
      return { ok: false, reason: 'controls_unavailable' };
    }
    const attrMax = Number(el.getAttribute && el.getAttribute('maxlength'));
    const propMax = typeof el.maxLength === 'number' && el.maxLength > 0 ? el.maxLength : 0;
    const maxLen = Number.isFinite(attrMax) && attrMax > 0 ? attrMax : propMax;
    if (maxLen > 0 && nextTitle.length > maxLen) {
      return { ok: false, reason: 'over_limit', maxLen };
    }
    el.focus();
    if (document.activeElement !== el || !current.visible(el) || !unchanged(current)) {
      return { ok: false, reason: 'controls_unavailable' };
    }
    const isTextarea = String(el.tagName || '').toUpperCase() === 'TEXTAREA';
    const proto = isTextarea
      ? (typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null)
      : (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null);
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
    if (setter) setter.call(el, nextTitle);
    else el.value = nextTitle;
    const EvCtor = typeof Event === 'function' ? Event : null;
    const InputCtor = typeof InputEvent === 'function' ? InputEvent : EvCtor;
    if (InputCtor) {
      el.dispatchEvent(new InputCtor('input', { bubbles: true, inputType: 'insertText', data: nextTitle }));
    }
    if (EvCtor) {
      el.dispatchEvent(new EvCtor('change', { bubbles: true }));
    }
    if (typeof KeyboardEvent === 'function') {
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }));
    }
    return { ok: true };
  })(${JSON.stringify(title)})`, true)) as { ok: boolean; reason?: string; maxLen?: number } | null;
  if (!mdTitleOutcome?.ok) {
    if (mdTitleOutcome?.reason === 'over_limit') {
      return {
        ok: false,
        platform: 'csdn',
        status: 'over_limit',
        message: `CSDN Markdown 标题超过页面上限（${mdTitleOutcome.maxLen ?? 0} 字），未截断或写入。`,
        details: { maxLength: mdTitleOutcome.maxLen ?? 0 }
      };
    }
    if (mdTitleOutcome?.reason === 'not_fresh_route') {
      return {
        ok: false,
        platform: 'csdn',
        status: 'existing_content',
        message: '右侧 CSDN 页面已不再是空白新建 Markdown 路由，已中止写入。'
      };
    }
    return {ok:false,platform:'csdn',status:'editor_unavailable',message:'CSDN 标题框或正文框已变化，未写入正文。'};
  }
  await pause(250);

  // CSDN's CLEdit maps Chromium's generated DIV/BR layout back to plain text,
  // collapsing empty lines. Its own paste handler takes text/plain verbatim.
  const mdFocused = await wc.executeJavaScript(`(() => {
    ${CSDN_MARKDOWN_CONTROLS}
    const {mdEl:md, titleEl, collapsedTitle, markdownControlsAmbiguous, isFreshMarkdownRoute} = findMarkdownControls();
    const sameFile = () => !${!!markdownToken} || markdownFileState(null, ${safeJsonArg(markdownToken ?? null)}).pinned;
    if (!md || markdownControlsAmbiguous || !isFreshMarkdownRoute || location.href !== ${safeJsonArg(snap.url)} ||
        !sameFile() ||
        (titleEl || collapsedTitle)?.value !== ${safeJsonArg(title)} || readMarkdownText(md) !== ${safeJsonArg(snap.mdText)}) return false;
    md.focus();
    if (document.activeElement !== md) return false;
    if (md.tagName === 'PRE' && md.classList.contains('markdown-highlighting') &&
        ${isMarkdownFillerOnly(snap.mdText)}) {
      if (readMarkdownText(md) !== ${safeJsonArg(snap.mdText)} || !sameFile()) return false;
      const data = new DataTransfer();
      data.setData('text/plain', ${safeJsonArg(body)});
      const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
      md.dispatchEvent(event);
      return event.defaultPrevented ? 'paste' : false;
    }
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(md);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return true;
  })()`, true);
  if (mdFocused !== true && mdFocused !== 'paste') {
    return {ok:false,platform:'csdn',status:'editor_unavailable',message:'未能确认焦点在 CSDN 正文框，未发送清空指令。'};
  }
  if (mdFocused === true) {
    await pause(120);
    await cdpPressShortcut(wc, 'a', 'KeyA', 65, 2);
    await pause(100);
    await cdpPressShortcut(wc, 'Backspace', 'Backspace', 8, 0);
    await pause(150);
    await cdpInsertText(wc, body);
  }
  await pause(350);

  // Step 3: Upload bound local images through CSDN image dialog -> <input type="file">
  let uploadedImagesCount = 0;
  const failedImages: string[] = [];

  for (const img of boundImages) {
    const beforeSnap = await snapshotCsdnDomInternal(wc, undefined, markdownToken);
    const beforeBody = reopenMarkdown(beforeSnap.mdText, uploadedImagesCount);
    if (beforeSnap.url !== snap.url || (markdownToken && !beforeSnap.markdownFilePinned) ||
        beforeSnap.titleValue.trim() !== title || beforeSnap.markdownControlsAmbiguous || beforeSnap.markdownModelMatches === false ||
        (beforeBody.text !== body && beforeBody.withoutImageAppendix !== body)) {
      failedImages.push(img.name);
      break;
    }
    const linksBefore = beforeSnap.markdownImageLinks.length;

    // Move caret to end and add newline
    await wc.executeJavaScript(`(() => {
      ${CSDN_MARKDOWN_CONTROLS}
      const { mdEl: md, markdownControlsAmbiguous } = findMarkdownControls();
      if (!md || markdownControlsAmbiguous) return;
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

    const picker = '.modal .uploadPicture input[type="file"]';
    const pickerReady = await wc.executeJavaScript(`(() => {
      ${CSDN_MARKDOWN_CONTROLS}
      const { visible, mdEl, markdownControlsAmbiguous, titleEl, collapsedTitle } = findMarkdownControls();
      const inputs = document.querySelectorAll(${safeJsonArg(picker)});
      const file = inputs[0];
      return location.href === ${safeJsonArg(snap.url)} && document.visibilityState === 'visible' &&
        (!${!!markdownToken} || markdownFileState(null, ${safeJsonArg(markdownToken ?? null)}).pinned) && !!mdEl && !markdownControlsAmbiguous &&
        (titleEl || collapsedTitle)?.value === ${safeJsonArg(title)} &&
        inputs.length === 1 && visible(file.closest('.uploadPicture')) &&
        !file.disabled && !file.files.length && /image/i.test(file.accept);
    })()`, true);
    const fileRes = pickerReady && wc.getURL() === snap.url
      ? await cdpSetFileInputFiles(wc, picker, [img.path])
      : { ok: false };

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
  const after = await snapshotCsdnDomInternal(wc, undefined, markdownToken);
  const titleVerified = after.url === snap.url && (!markdownToken || after.markdownFilePinned === true) &&
    !after.markdownControlsAmbiguous && after.titleValue.trim() === title;
  const afterBody = reopenMarkdown(after.mdText, uploadedImagesCount);
  const bodyVerified = after.markdownModelMatches !== false && body.length > 0 && (afterBody.text === body ||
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
  if (snap.richEditor?.detected || isCsdnRichEditorRoute(snap.url)) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'rich_editor_save_unsupported',
      message: 'CSDN 新版富文本编辑器本轮接入纯文字和单张正文图片写入与回读，尚未接入草稿保存与发布，未点击任何保存或发布按钮。',
      details: { richEditor: true, url: snap.url, saved: false, published: false }
    };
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
  if (snap.richEditor?.detected || isCsdnRichEditorRoute(snap.url)) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'rich_editor_verify_unsupported',
      message: 'CSDN 新版富文本编辑器本轮接入新建纯文字和单张正文图片写入与回读，尚未接入保存与草稿箱重开核对。',
      details: { richEditor: true, url: snap.url }
    };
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
  if (snap.richEditor?.detected) {
    if (snap.state !== 'editor_ready') {
      const rejected = describeRichEditorRejection(snap.richEditor);
      return {
        ok: false,
        platform: 'csdn',
        status: rejected.status,
        message: rejected.message
      };
    }
    const focusedRich = (await wc.executeJavaScript(`(() => {
      ${CSDN_RICH_DOM_HELPERS}
      const probe = locateRichEditor(null);
      if (!probe.detected || probe.rejectReason || !probe.titleEl) return false;
      if (typeof probe.titleEl.focus === 'function') probe.titleEl.focus();
      return document.activeElement === probe.titleEl;
    })()`, true)) as boolean;
    return {
      ok: Boolean(focusedRich),
      platform: 'csdn',
      status: focusedRich ? 'input_focus_verified' : 'input_focus_failed',
      message: focusedRich ? 'CSDN 富文本标题输入框（textarea#txtTitle）可正常获焦。' : 'CSDN 富文本标题框未能获焦。'
    };
  }
  if ((!snap.hasTitleInput && !snap.canActivateTitle) || !snap.hasMdEditor) {
    return {
      ok: false,
      platform: 'csdn',
      status: 'editor_not_ready',
      message: 'CSDN 标题框或 Markdown 编辑区尚未就绪。',
      details: {
        hasTitleInput: snap.hasTitleInput,
        hasMdEditor: snap.hasMdEditor,
        ambiguous: !!snap.markdownControlsAmbiguous,
        markdownDiagnostics: snap.markdownDiagnostics ?? null
      }
    };
  }
  const focused = (await wc.executeJavaScript(`(async () => {
    ${CSDN_MARKDOWN_CONTROLS}
    const before = findMarkdownControls();
    if (!before.mdEl || before.markdownControlsAmbiguous) return false;
    if (before.titleDisplay) {
      before.titleDisplay.click();
      await Promise.resolve();
    }
    const { titleEl: el, markdownControlsAmbiguous } = findMarkdownControls();
    if (!el || el !== (before.titleEl || before.collapsedTitle) || markdownControlsAmbiguous) return false;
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
