import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AdapterResult, ImageAsset, PlatformDraft } from '../../shared/types';
import { preparePlainTextDraftForPlatform } from '../../shared/markdown-plain';
import type { AdapterWebContentsLike } from './video-adapter-contract';

export type DouyinArticleMode = 'text' | 'photo';
export type DouyinArticleEntry = 'creative_home' | 'article_landing' | 'article_editor' | 'photo_picker' | 'photo_editor' | 'unknown';
export interface DouyinArticleEntrySnapshot {
  entry: DouyinArticleEntry;
  official: boolean;
  visible: boolean;
  verification: boolean;
  accessLimited: boolean;
  nonblank: boolean;
  modeSwitchAvailable: boolean;
  photoInputs: number;
  writable: number;
  hasTitle?: boolean;
  hasCaption?: boolean;
}

const OFFICIAL_ORIGIN = 'https://creator.douyin.com';
const EDIT_ENTRY = /^\/creator-micro\/content\/upload\/?$/;
const HOME = /^\/creator-micro\/home\/?$/;

export function isOfficialDouyinArticleEntry(raw: string, stage: 'home' | 'upload'): boolean {
  try {
    const url = new URL(raw);
    return url.origin === OFFICIAL_ORIGIN && !url.username && !url.password &&
      (stage === 'home' ? HOME.test(url.pathname) : EDIT_ENTRY.test(url.pathname));
  } catch { return false; }
}

function entryOperation(mode: DouyinArticleMode, action: 'inspect' | 'open-home-menu' | 'start-article' | 'write-text' | 'read-text' | 'photo-probe' | 'photo-prepare-write' | 'photo-paste-caption' | 'photo-write-step' | 'photo-finish-title' | 'read-photo',
  draft?: { title: string; body: string; step?: { prefix: string; kind: 'text' | 'paragraph'; text?: string } }, expectedPhoto?: { marker: string; count: number }) {
  const url = new URL(location.href);
  const home = url.pathname === '/creator-micro/home' || url.pathname === '/creator-micro/home/';
  const upload = url.pathname === '/creator-micro/content/upload' || url.pathname === '/creator-micro/content/upload/';
  const newEditor = url.searchParams.get('type') === 'new' && !Array.from(url.searchParams.keys())
    .some(key => /item|draft|note|article.*id/i.test(key));
  const article = /^\/creator-micro\/content\/post\/article\/?$/.test(url.pathname) && newEditor;
  const photo = /^\/creator-micro\/content\/post\/image\/?$/.test(url.pathname) && newEditor;
  const official = url.origin === 'https://creator.douyin.com' && !url.username && !url.password && (home || upload || article || photo);
  const hidden = document.visibilityState !== 'visible';
  const empty = { entry: 'unknown', official, visible: !hidden, verification: false, accessLimited: false,
    nonblank: false, modeSwitchAvailable: false, photoInputs: 0, writable: 0 };
  if (!official) return { ...empty, clicked: false };
  const visible = (node: Element) => {
    if (!node.isConnected || !node.getClientRects().length ||
        node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const style = getComputedStyle(node);
    return style.visibility === 'visible' && style.display !== 'none' && Number(style.opacity ?? '1') !== 0;
  };
  const uniqueExact = (label: string): HTMLElement | null => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('button,a,[role="button"],[role="menuitem"],span,div'))
      .filter(e => visible(e) && (e.innerText || '').replace(/\s+/g, '').trim() === label &&
        (e.childElementCount === 0 || e.matches('button,a,[role="button"],[role="menuitem"]')) &&
        !(e instanceof HTMLButtonElement && e.disabled) && e.getAttribute('aria-disabled') !== 'true' &&
        !e.closest('[role="dialog"],[aria-modal="true"]'));
    const leaves = nodes.filter(e => !nodes.some(child => e !== child && e.contains(child)));
    if (leaves.length !== 1) return null;
    const candidate = leaves[0];
    // If the label is nested in a conventional control, the owning control must
    // also have the same complete text; don't click a navigation-looking span
    // when it actually belongs to a different (possibly submit) control.
    const owner = candidate.closest<HTMLElement>('button,a,[role="button"],[role="menuitem"]');
    if (!owner || (owner.innerText || '').replace(/\s+/g, '').trim() === label) return owner ?? candidate;
    // Douyin's official home tile has a secondary subtitle inside its button.
    // Only the observed photo action qualifies; never apply this to form controls.
    const copy = candidate.parentElement;
    return home && mode === 'photo' && label === '发布图文' && candidate.tagName === 'SPAN' &&
      Array.from(candidate.classList).some(name => /^title-[\w-]+$/.test(name)) && copy?.tagName === 'SPAN' &&
      Array.from(copy.classList).some(name => /^copy-[\w-]+$/.test(name)) && copy.parentElement === owner &&
      owner.tagName === 'BUTTON' && !owner.closest('form') && !(owner instanceof HTMLButtonElement && owner.disabled) &&
      owner.getAttribute('aria-disabled') !== 'true' ? candidate : null;
  };
  const text = document.body?.innerText || '';
  const verification = /扫码登录|请先登录|安全验证|身份验证|验证码/.test(text);
  const accessLimited = /访问过于频繁|访问频繁|操作(?:过于|太)?频繁/.test(text);
  const writable = upload || article || photo ? Array.from(document.querySelectorAll<HTMLElement>('input[type="text"],textarea,[contenteditable="true"]'))
    .filter(e => visible(e) && !e.closest('nav,aside,header,[role="dialog"],[aria-modal="true"]') &&
      !e.matches(':disabled,[readonly],[aria-disabled="true"]')) : [];
  const files = upload ? Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'))
    .filter(e => e.isConnected && !e.matches(':disabled,[aria-disabled="true"]') &&
      !e.closest('[hidden],[inert],[aria-hidden="true"],[role="dialog"],[aria-modal="true"]')) : [];
  const images = files.filter(e => /image|\.(?:jpe?g|png|webp)/i.test(e.accept) && !/video|\.mp4/i.test(e.accept));
  const video = files.some(e => /video|\.mp4/i.test(e.accept));
  const titleFields = article ? writable.filter(e => e.matches('input.semi-input[placeholder*="文章标题"]'))
    : photo ? writable.filter(e => e.matches('input.semi-input[placeholder="添加作品标题"]')) : [];
  const bodyFields = article ? writable.filter(e => e.matches('.tiptap.ProseMirror[contenteditable="true"]'))
    : photo ? writable.filter(e => e.matches('.zone-container.editor-kit-container.editor-comp-publish[contenteditable="true"]')) : [];
  const raw = (el: HTMLElement) => 'value' in el ? String(el.value ?? '') : el.innerText || '';
  const norm = (v: string) => v.replace(/\r\n?/g, '\n');
  const logicalBody = (el: HTMLElement): string | null => {
    // Chromium innerText can inject layout-dependent newlines between blocks.
    // Reconstruct visible logical lines; an empty paragraph and a hard break
    // must remain distinguishable from an unsupported formatting node.
    const nodes = Array.from(el.childNodes ?? []);
    if (!nodes.length) return String(el.innerText || '');
    const inline = (node: Node): string | null => {
      if (node.nodeType === 3) return node.nodeValue ?? '';
      if (node.nodeType !== 1) return '';
      const element = node as Element;
      if (element.tagName === 'BR') return element.classList?.contains('ProseMirror-trailingBreak') ? '' : '\n';
      if (!/^(SPAN|ACE-LEAF|STRONG|B|EM|I|U|A|DEL|CODE|S|MARK|SUB|SUP)$/.test(element.tagName)) return null;
      const bits = Array.from(node.childNodes).map(inline);
      return bits.includes(null) ? null : bits.join('');
    };
    const isFillerOnlyBlock = (node: Node): boolean => {
      let cur: Node | null = node;
      for (let depth = 0; depth < 8 && cur && cur.childNodes?.length === 1; depth++) {
        const next: Node = cur.firstChild!;
        if (next.nodeName === 'BR') return true;
        if (next.nodeName !== 'SPAN' && next.nodeName !== 'ACE-LEAF') return false;
        cur = next;
      }
      return false;
    };
    const blocks = nodes.filter(n => !(n.nodeType === 3 && !n.nodeValue?.trim()));
    if (blocks.every(n => n.nodeType === 1 && /^(P|DIV)$/.test((n as Element).tagName))) {
      const lines = blocks.map(n => {
        if ((n.childNodes.length === 1 && n.firstChild?.nodeName === 'BR') || isFillerOnlyBlock(n)) return '';
        const bits = Array.from(n.childNodes).map(inline);
        return bits.includes(null) ? null : bits.join('');
      });
      return lines.includes(null) ? null : lines.join('\n');
    }
    const bits = nodes.map(inline);
    return bits.includes(null) ? null : bits.join('');
  };

  const photoBlankProfile = (e?: HTMLElement) => {
    if (!photo || !e || e !== bodyFields[0]) return null;
    const placeholders = ['添加作品描述...', '添加作品描述…'];
    const hintAttrs = ['placeholder', 'data-placeholder', 'aria-label'] as const;
    const hasHint = (node: Element, attr: string) => {
      const value = node.getAttribute(attr);
      return value !== null && placeholders.includes(value.trim());
    };
    const hintOnBody = hintAttrs.find(attr => hasHint(e, attr)) ?? null;
    const hintOnDescendant = typeof e.querySelectorAll === 'function' &&
      Array.from(e.querySelectorAll('[placeholder],[data-placeholder],[aria-label]'))
        .some(node => hintAttrs.some(attr => hasHint(node, attr)));
    const line = e.firstElementChild;
    return { hintOnBody, hintOnDescendant,
      bodyEmpty: !raw(e).trim(), bodyChildCount: e.childNodes.length,
      lineChildCount: line?.childNodes.length ?? null, lineIsAce: Boolean(line?.classList.contains('ace-line')),
      renderedCaretOnly: raw(e).trim() === '\u200b', textCaretOnly: line?.textContent === '\u200b' };
  };
  const photoPlaceholder = (e: HTMLElement) => {
    const blank = photoBlankProfile(e);
    return Boolean(blank?.hintOnBody && blank.bodyChildCount === 1 && blank.lineIsAce &&
      blank.renderedCaretOnly && blank.textCaretOnly);
  };
  const nonblank = writable.some(e => !!raw(e).trim() && !photoPlaceholder(e)) ||

    files.some(e => Boolean(e.files?.length)) ||
    (upload && (
      Array.from(document.querySelectorAll('video[src],video source[src],[class*="image-preview"] img,[class*="photo-preview"] img,[class*="upload-preview"] img,[class*="upload"] [role="progressbar"]')).some(visible) ||
      /上传中|正在上传|转码中|上传失败|重新上传|更换视频/.test(text) ||
      Array.from(url.searchParams.keys()).some(key => /item|draft|note|article.*id/i.test(key))
    ));
  const start = upload ? uniqueExact('我要发文') : null;
  const menu = home ? uniqueExact(mode === 'photo' ? '发布图文' : '发布文章') : null;
  const entry = home ? 'creative_home' : start && !video && !images.length ? 'article_landing'
    : images.length === 1 && !video ? 'photo_picker'
      : article && titleFields.length === 1 && bodyFields.length === 1 ? 'article_editor'
        : photo && titleFields.length === 1 && bodyFields.length === 1 ? 'photo_editor' : 'unknown';
  const result = { entry, official, visible: !hidden, verification, accessLimited, nonblank,
    modeSwitchAvailable: Boolean(home ? menu : mode === 'text' ? start : images.length === 1),
    photoInputs: images.length, writable: writable.length,
    hasTitle: titleFields.length === 1, hasCaption: bodyFields.length === 1 };
  const photoOwned = Boolean(expectedPhoto &&
    document.documentElement.getAttribute('data-gc-douyin-photo-attempt') === expectedPhoto.marker &&
    document.documentElement.getAttribute('data-gc-douyin-photo-ack') === expectedPhoto.marker);
  const inOwnPhotoEditor = entry === 'photo_editor' && photoOwned && !hidden && !verification && !accessLimited;
  const gallery = inOwnPhotoEditor ? Array.from(document.querySelectorAll<HTMLElement>(
    '[class*="image-preview"],[class*="photo-preview"],[class*="image-list"],[class*="photo-list"],[class*="image-item"],[class*="photo-item"],[class*="image-card"]'
  )).filter(e => visible(e) && !e.closest('header,nav,aside,[role="dialog"],[contenteditable]')) : [];
  const thumbs = new Set<HTMLImageElement>();
  for (const group of gallery) {
    for (const image of Array.from(group.querySelectorAll<HTMLImageElement>('img'))) {
      if (visible(image) && image.complete && image.naturalWidth > 32 && image.naturalHeight > 32 &&
          (image.currentSrc || image.getAttribute('src'))) thumbs.add(image);
    }
  }
  const removeControls = inOwnPhotoEditor ? Array.from(document.querySelectorAll<HTMLElement>(
    'button,[role="button"],[aria-label],[title]'
  )).filter(e => visible(e) && /^(删除图片|移除图片|删除该图片)$/.test(
    (e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '').trim()
  )).length : 0;

  // Real Douyin attachment rows replace their generic file icon asynchronously
  // with a decoded cover under the row's dedicated clickable cover wrapper.
  // Ignore the editor's parallel carousel and phone-preview copies.
  const nativeGallery = inOwnPhotoEditor ? Array.from(document.querySelectorAll<HTMLElement>(
    '[class^="content-upload-"] > div[class^="mycard-"]'
  )).filter(visible) : [];
  let placedRows = 0;
  let remoteCovers = 0;
  for (const card of nativeGallery) {
    const listed = Array.from(card.querySelectorAll('img[class^="imgDel-"]')).some(visible);
    const covers = Array.from(card.querySelectorAll<HTMLImageElement>(':scope > [class^="cover-"][class*="clickable-"] > img'))
      .filter(image => {
        const wrapper = image.parentElement;
        // The visible cover owns the preview. Its decorative image can be
        // excluded from accessibility without being visually hidden.
        if (!wrapper || !visible(wrapper) || !image.isConnected || !image.getClientRects().length ||
            !image.complete || image.naturalWidth <= 64 || image.naturalHeight <= 64 ||
            image.matches('img[class^="imgDel-"]') || !/^https:\/\//.test(image.currentSrc || '')) return false;
        const paint = getComputedStyle(image);
        return paint.visibility === 'visible' && paint.display !== 'none' && Number(paint.opacity ?? '1') > 0;
      });
    if (listed || covers.length === 1) placedRows++;
    if (covers.length === 1) remoteCovers++;
  }
  const photoPreviewCount = Math.max(thumbs.size, remoteCovers);
  const photoPlaced = Boolean(inOwnPhotoEditor && placedRows === expectedPhoto?.count);
  const photoMediaVisible = Boolean(inOwnPhotoEditor &&
    ((photoPlaced && remoteCovers === expectedPhoto?.count) ||
      (thumbs.size === expectedPhoto?.count && (removeControls >= expectedPhoto.count || photoPlaced))));
  const photoDiagnostics = { photoOwned, photoPlaced, photoPreviewCount, removeControls: Math.max(removeControls, placedRows), photoMediaVisible,

    photoReadiness: expectedPhoto ? { entry, official, visible: !hidden, verification, accessLimited,
      photoOwned, nonblank, writable: writable.length, titleFields: titleFields.length, bodyFields: bodyFields.length,
      titleEmpty: titleFields.length === 1 && !raw(titleFields[0]).trim(), blankProfile: photoBlankProfile(bodyFields[0]),
      nonblankAuxiliaryCount: writable.filter(e => !titleFields.includes(e) && !bodyFields.includes(e) && !!raw(e).trim()).length } : undefined };

  const aceFiller = (row: Element): Node | null => {
    let slot: Node = row;
    for (let depth = 0; depth < 8 && slot.childNodes.length === 1; depth++) {
      const next = slot.firstChild!;
      if (next.nodeName === 'BR') return next;
      if (next.nodeName !== 'SPAN' && next.nodeName !== 'ACE-LEAF') break;
      slot = next;
    }
    return null;
  };
  const aceCaretBrOnlyRow = (row: Element): boolean => {
    const text = row.textContent || '';
    if (text.replace(/\u200b/g, '')) return false;
    let brCount = 0;
    const walk = (node: Node): boolean => {
      if (node.nodeType === 3) return !(node.nodeValue || '').replace(/\u200b/g, '');
      if (node.nodeType !== 1) return true;
      const name = (node as Element).tagName || node.nodeName;
      if (name === 'BR') { brCount += 1; return brCount <= 1; }
      if (name !== 'SPAN' && name !== 'ACE-LEAF' && node !== row) return false;
      return Array.from(node.childNodes || []).every(walk);
    };
    return walk(row) && brCount === 1;
  };
  const aceRows = (e: HTMLElement): string | null => {
    if (!photo || !e.childNodes.length) return null;
    const rows = Array.from(e.childNodes);
    if (!rows.every(row => row.nodeType === 1 && (row as HTMLElement).classList.contains('ace-line'))) return null;
    const logicalRows: string[] = [];
    for (const node of rows) {
      const row = node as HTMLElement;
      const literal = row.textContent || '';
      // Native insertParagraph creates a separate ACE row and uses one BR as
      // the empty row's caret filler. Cross-check literal and rendered text
      // rather than flattening innerText or accepting editor decorations.
      if (!literal && aceFiller(row)) { logicalRows.push(''); continue; }
      if (!literal.replace(/\u200b/g, '') && aceCaretBrOnlyRow(row)) {
        const rendered = typeof row.innerText === 'string' ? row.innerText : '';
        if (!rendered.replace(/[\u200b\n]/g, '')) { logicalRows.push(literal); continue; }
      }
      if (typeof row.innerText !== 'string' || /[\r\n]/.test(literal) || row.innerText !== literal) return null;
      logicalRows.push(literal);
    }
    return logicalRows.join('\n');
  };
  const matchesBody = (observed: string | null, desired: string, e: HTMLElement) => {
    const scopedAce = aceRows(e);
    const exact = (value: string | null) => value !== null && (norm(value) === desired ||
      (photo && !desired.includes('\u200b') && Array.from(e.children).some(line => line.classList.contains('ace-line')) &&
        norm(value).replace(/\u200b(?=\n|$)/g, '') === desired));
    return exact(scopedAce) || exact(observed);
  };
  const buildPhotoScopeDiagnostics = () => {
    const attemptAttr = document.documentElement?.getAttribute?.('data-gc-douyin-photo-attempt') ?? null;
    const ackAttr = document.documentElement?.getAttribute?.('data-gc-douyin-photo-ack') ?? null;
    const titleEl = titleFields[0] as HTMLInputElement | undefined;
    const bodyEl = bodyFields[0];
    const bodyChildren = bodyEl ? Array.from(bodyEl.childNodes ?? []) : [];
    const aceLineChildren = bodyChildren.filter(n => n.nodeType === 1 && (n as HTMLElement).classList?.contains('ace-line'));
    let aceInnerTextMismatchCount = 0;
    for (const node of aceLineChildren) {
      const row = node as HTMLElement;
      const literal = row.textContent || '';
      if (!literal && aceFiller(row)) continue;
      if (!literal.replace(/\u200b/g, '') && aceCaretBrOnlyRow(row) &&
          typeof row.innerText === 'string' && !row.innerText.replace(/[\u200b\n]/g, '')) continue;
      if (typeof row.innerText !== 'string' || /[\r\n]/.test(literal) || row.innerText !== literal) {
        aceInnerTextMismatchCount++;
      }
    }
    return {
      official,
      visible: !hidden,
      verification,
      accessLimited,
      isPhotoPathname: /^\/creator-micro\/content\/post\/image\/?$/.test(url.pathname),
      hasTypeNew: url.searchParams.get('type') === 'new',
      hasExistingIdParam: Array.from(url.searchParams.keys()).some(key => /item|draft|note|article.*id/i.test(key)),
      hasAttemptAttr: Boolean(attemptAttr),
      hasAckAttr: Boolean(ackAttr),
      attemptMatchesMarker: Boolean(expectedPhoto && attemptAttr === expectedPhoto.marker),
      ackMatchesMarker: Boolean(expectedPhoto && ackAttr === expectedPhoto.marker),
      photoOwned,
      inOwnPhotoEditor,
      writableCount: writable.length,
      titleFieldsCount: titleFields.length,
      bodyFieldsCount: bodyFields.length,
      nonblankAuxiliaryCount: writable.filter(e => e !== titleFields[0] && e !== bodyFields[0] && !!raw(e).trim()).length,
      titleVisible: Boolean(titleEl && visible(titleEl)),
      titleWritable: Boolean(titleEl && !titleEl.disabled && !titleEl.readOnly && titleEl.getAttribute?.('aria-disabled') !== 'true'),
      titleMaxLength: typeof titleEl?.maxLength === 'number' ? titleEl.maxLength : -1,
      bodyVisible: Boolean(bodyEl && visible(bodyEl)),
      bodyChildCount: bodyChildren.length,
      aceLineCount: aceLineChildren.length,
      nonAceChildCount: bodyChildren.length - aceLineChildren.length,
      aceInnerTextMismatchCount,
      aceRowsNull: bodyEl ? aceRows(bodyEl) === null : true,
      logicalBodyNull: bodyEl ? logicalBody(bodyEl) === null : true
    };
  };
  if (action === 'photo-probe') return { ...result, clicked: false, ...photoDiagnostics, photoScopeDiagnostics: buildPhotoScopeDiagnostics() };
  if (action === 'photo-prepare-write' || action === 'photo-paste-caption' || action === 'photo-write-step' || action === 'photo-finish-title') {
    const scope = buildPhotoScopeDiagnostics();
    const reject = (photoStepReason: string, photoStepDiagnostic?: Record<string, string | number | boolean | null>) =>
      ({ ...result, clicked: false, photoStepOk: false, photoStepReason, photoStepDiagnostic: photoStepDiagnostic ?? scope, photoScopeDiagnostics: scope });
    if (!inOwnPhotoEditor || !draft) return reject('editor_unowned_or_not_ready');
    if (raw(titleFields[0]).trim() || writable.some(e => e !== titleFields[0] && e !== bodyFields[0] && !!raw(e).trim()))
      return reject('other_field_nonblank');
    const body = bodyFields[0];
    const title = titleFields[0] as HTMLInputElement;
    const present = () => body.isConnected && document.visibilityState === 'visible' && location.href === url.href;
    const hasFocus = () => present() && (document.activeElement === body ||
      (document.activeElement instanceof Element && body.contains(document.activeElement)));
    const emptyCaption = () => !raw(body).trim() || photoPlaceholder(body);
    if (action === 'photo-prepare-write') {
      if (nonblank || !emptyCaption()) return reject('caption_not_empty');
      if (typeof document.execCommand !== 'function' ||
          (draft.body.includes('\n') && !document.queryCommandSupported?.('insertParagraph') && typeof ClipboardEvent !== 'function')) return reject('native_edit_unavailable');
      body.focus();
      if (!hasFocus()) return reject('edit_focus_lost');
      if (!emptyCaption()) return reject('caption_not_empty');
      const selection = document.getSelection();
      if (!selection) return reject('selection_unavailable');
      if (photoPlaceholder(body)) {
        const range = document.createRange();
        range.selectNodeContents(body);
        selection.removeAllRanges();
        selection.addRange(range);
      } else if (!selection.focusNode || (selection.focusNode !== body && !body.contains(selection.focusNode)) ||
          !selection.anchorNode || (selection.anchorNode !== body && !body.contains(selection.anchorNode))) {
        const range = document.createRange();
        range.selectNodeContents(body);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      if (!selection.focusNode || (selection.focusNode !== body && !body.contains(selection.focusNode)) ||
          !selection.anchorNode || (selection.anchorNode !== body && !body.contains(selection.anchorNode))) {
        return reject('selection_outside_caption');
      }
      return { ...result, clicked: false, photoStepOk: true, photoScopeDiagnostics: buildPhotoScopeDiagnostics() };
    }
    if (!hasFocus()) return reject('edit_focus_lost');
    if (action === 'photo-paste-caption') {
      if (!emptyCaption()) return reject('caption_not_empty');
      if (typeof ClipboardEvent !== 'function' || typeof DataTransfer !== 'function') return reject('page_paste_unavailable');
      const selection = document.getSelection();
      if (!selection?.focusNode || (selection.focusNode !== body && !body.contains(selection.focusNode)) ||
          !selection.anchorNode || (selection.anchorNode !== body && !body.contains(selection.anchorNode))) {
        return reject('selection_outside_caption');
      }
      // Offer plain text directly to the owned caption's own paste handler.
      // No host clipboard, button, navigation, or synthetic key shortcut is used.
      const data = new DataTransfer();
      data.setData('text/plain', draft.body);
      const handled = !body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      return { ...result, clicked: false, photoStepOk: true, photoPasteHandled: handled, photoScopeDiagnostics: buildPhotoScopeDiagnostics() };
    }
    if (action === 'photo-finish-title') {
      if (!matchesBody(logicalBody(body), norm(draft.body), body)) return reject('final_caption_mismatch');
      const attrMax = Number(title.getAttribute?.('maxlength'));
      const propMax = typeof title.maxLength === 'number' && title.maxLength > 0 ? title.maxLength : 0;
      const maxLen = Number.isFinite(attrMax) && attrMax > 0 ? attrMax : propMax;
      const titleChars = draft.title.length;
      if (maxLen > 0 && titleChars > maxLen) {
        return reject('title_over_limit', { expectedLength: titleChars, maxLength: maxLen });
      }
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (!set) return reject('title_setter_unavailable');
      if (typeof title.focus === 'function') title.focus();
      set.call(title, draft.title);
      title.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: draft.title }));
      if (typeof Event === 'function') {
        title.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return { ...result, clicked: false, photoStepOk: true, photoScopeDiagnostics: buildPhotoScopeDiagnostics() };
    }
    const step = draft.step;
    if (!step) return reject('invalid_edit_step');
    const observedPrefix = aceRows(body) ?? logicalBody(body);
    if (step.prefix ? !matchesBody(observedPrefix, step.prefix, body) : !emptyCaption()) {
      const rendered = norm(raw(body));
      return reject('prefix_mismatch', { expectedLength: step.prefix.length,
        logicalLength: observedPrefix?.length ?? null, renderedLength: rendered.length,
        startsWithCaret: rendered.startsWith('\u200b'), endsWithCaret: rendered.endsWith('\u200b'),
        renderedSameWithoutCaret: rendered.replace(/\u200b/g, '') === step.prefix });
    }
    const selection = document.getSelection();
    if (!selection || (step.prefix && !selection.isCollapsed)) return reject('selection_not_collapsed');
    const caret = selection.focusNode;
    if (!caret || (caret !== body && !body.contains(caret))) return reject('selection_outside_caption');
    if (step.prefix) {
      const atVerifiedTail = () => {
        const node = selection.focusNode;
        if (!node || !selection.isCollapsed || (node !== body && !body.contains(node))) return false;
        const suffix = document.createRange();
        suffix.selectNodeContents(body);
        suffix.setStart(node, selection.focusOffset);
        return /^\u200b*$/.test(suffix.toString());
      };
      const tailRow = body.lastElementChild;
      const filler = tailRow?.classList.contains('ace-line') ? aceFiller(tailRow) : null;
      if (filler || !atVerifiedTail()) {
        // ACE can restore the caret inside the just-written row at a stale offset.
        // Recover only in the owned, focused caption with exactly the written rows.
        if (!tailRow?.classList.contains('ace-line') || aceRows(body) === null ||
            (caret !== body && !tailRow.contains(caret))) return reject('caret_not_at_verified_tail');
        const anchored = document.createRange();
        if (filler) {
          anchored.setStartBefore(filler);
        } else {
          let last: Node = tailRow;
          while (last.lastChild) last = last.lastChild;
          if (last.nodeType === 3 && last.nodeValue) {
            const literal = last.nodeValue;
            const length = !step.prefix.includes('\u200b') ? literal.replace(/\u200b+$/, '').length : literal.length;
            anchored.setStart(last, length);
          } else {
            anchored.selectNodeContents(tailRow);
            anchored.collapse(!tailRow.textContent?.replace(/\u200b/g, ''));
          }
        }
        anchored.collapse(true);
        selection.removeAllRanges();
        selection.addRange(anchored);
      }
      if (!hasFocus() || !atVerifiedTail()) return reject('caret_not_at_verified_tail');
    }
    const committed = step.kind === 'paragraph' ? document.execCommand('insertParagraph', false)
      : !!step.text && !step.text.includes('\n') && document.execCommand('insertText', false, step.text);
    return committed ? { ...result, clicked: false, photoStepOk: true } : reject('native_edit_not_acknowledged');
  }
  if (action === 'read-text' || action === 'read-photo') {
    const exactEditor = (action === 'read-text' ? entry === 'article_editor' : inOwnPhotoEditor) &&
      visible(titleFields[0]) && visible(bodyFields[0]) && !hidden && !verification && !accessLimited && !!draft;
    const observed = exactEditor ? logicalBody(bodyFields[0]) : null;
    const sameTitle = exactEditor && norm(raw(titleFields[0])) === norm(draft!.title);
    const desiredBody = exactEditor ? norm(draft!.body) : null;
    const usableReadback = exactEditor && action === 'read-photo' ? aceRows(bodyFields[0]) ?? observed : observed;
    const logical = usableReadback === null ? null : norm(usableReadback);
    const sameBody = desiredBody !== null && matchesBody(observed, desiredBody, bodyFields[0]);
    const photoScopeDiagnostics = action === 'read-photo' ? buildPhotoScopeDiagnostics() : undefined;
    const rendered = action === 'read-photo' && exactEditor ? norm(raw(bodyFields[0])) : null;
    const titleActualLen = action === 'read-photo' && titleFields[0] ? norm(raw(titleFields[0])).length : 0;
    const titleExpectedLen = action === 'read-photo' && draft ? norm(draft.title).length : 0;
    const photoCaptionEvidence = rendered !== null && desiredBody !== null ? {
      logicalLength: logical?.length ?? null, renderedLength: rendered.length, expectedLength: desiredBody.length,
      logicalLineBreaks: logical === null ? null : (logical.match(/\n/g) || []).length,
      renderedLineBreaks: (rendered.match(/\n/g) || []).length, expectedLineBreaks: (desiredBody.match(/\n/g) || []).length,
      caretMarks: (rendered.match(/\u200b/g) || []).length, compactSame: rendered.replace(/[\n\u200b]/g, '') === desiredBody.replace(/\n/g, ''),
      titleActualLength: titleActualLen, titleExpectedLength: titleExpectedLen,
      aceRowsNull: photoScopeDiagnostics?.aceRowsNull ?? true,
      logicalBodyNull: photoScopeDiagnostics?.logicalBodyNull ?? true
    } : undefined;
    return { ...result, clicked: false, readback: sameTitle && sameBody, sameTitle, sameBody, photoEditorInScope: exactEditor, ...photoDiagnostics, photoCaptionEvidence, photoScopeDiagnostics };
  }
  if (action === 'inspect' || hidden || verification || accessLimited || nonblank) return { ...result, clicked: false };
  if (action === 'write-text') {
    if (!draft || mode !== 'text' || entry !== 'article_editor') return { ...result, clicked: false };
    const title = titleFields[0] as HTMLInputElement;
    const body = bodyFields[0];
    const titleSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!titleSetter || typeof document.execCommand !== 'function') return { ...result, clicked: false };
    body.focus();
    const inserted = document.execCommand('insertText', false, draft.body);
    if (!inserted) return { ...result, clicked: false };
    titleSetter.call(title, draft.title);
    title.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
    return { ...result, clicked: false, wroteTitle: true, wroteBody: true };
  }
  const allowed = action === 'open-home-menu' && entry === 'creative_home' ? menu
    : action === 'start-article' && mode === 'text' && entry === 'article_landing' && !writable.length ? start : null;
  // These are observed navigation labels only, not permission to submit a draft.
  if (!allowed) return { ...result, clicked: false };
  const link = allowed.closest<HTMLAnchorElement>('a[href]');
  if (link && new URL(link.href, url.href).origin !== url.origin) return { ...result, clicked: false };
  allowed.click();
  return { ...result, clicked: true };
}

export async function inspectDouyinArticleEntry(wc: AdapterWebContentsLike, mode: DouyinArticleMode): Promise<DouyinArticleEntrySnapshot> {
  return await wc.executeJavaScript<DouyinArticleEntrySnapshot>(
    '(' + entryOperation.toString() + ')(' + JSON.stringify(mode) + ',"inspect")'
  );
}

/** Deliberately navigation-only until the downstream editors are identified. */
export async function openDouyinArticleEntry(
  wc: AdapterWebContentsLike, mode: DouyinArticleMode, action: 'open-home-menu' | 'start-article'
): Promise<DouyinArticleEntrySnapshot & { clicked: boolean }> {
  return await wc.executeJavaScript<DouyinArticleEntrySnapshot & { clicked: boolean }>(
    '(' + entryOperation.toString() + ')(' + JSON.stringify(mode) + ',' + JSON.stringify(action) + ')', true
  );
}


/** One deliberate navigation, then only observe the new stage. WebView2 may
 * reject the click acknowledgement after a successful SPA navigation. */
export async function navigateDouyinArticleFromHome(
  wc: AdapterWebContentsLike, mode: DouyinArticleMode,
  options: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<{ status: 'entered' | 'protected' | 'entry_unverified'; stage?: DouyinArticleEntrySnapshot }> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const intervalMs = options.intervalMs ?? 250;
  const wait = () => new Promise<void>(resolve => setTimeout(resolve, intervalMs));
  const inspect = () => inspectDouyinArticleEntry(wc, mode).catch(() => undefined);
  const safeguarded = (s: DouyinArticleEntrySnapshot) =>
    !s.official || !s.visible || s.verification || s.accessLimited || s.nonblank;
  const intended = mode === 'photo' ? 'photo_picker' : 'article_landing';
  const untilReady = Date.now() + timeoutMs;
  let stage: DouyinArticleEntrySnapshot | undefined;
  // Callers invoke this only from the known creator home, or original landing.
  while (Date.now() <= untilReady && !wc.isDestroyed()) {
    stage = await inspect();
    if (stage && safeguarded(stage)) return { status: 'protected', stage };
    if (stage?.entry === intended) return { status: 'entered', stage };
    if (stage?.entry === 'creative_home' && stage.modeSwitchAvailable) break;
    await wait();
  }
  if (stage?.entry !== 'creative_home' || !stage.modeSwitchAvailable || wc.isDestroyed()) {
    return { status: 'entry_unverified', stage };
  }
  // No second activation on errors. In particular, do not mistake a changed
  // document for a click that never happened.
  const action = await openDouyinArticleEntry(wc, mode, 'open-home-menu').catch(() => undefined);
  if (action?.clicked === false) return { status: safeguarded(action) ? 'protected' : 'entry_unverified', stage: action };
  const untilRouted = Date.now() + timeoutMs;
  while (Date.now() <= untilRouted && !wc.isDestroyed()) {
    const current = await inspect();
    if (current && safeguarded(current)) return { status: 'protected', stage: current };
    if (current?.entry === intended) return { status: 'entered', stage: current };
    stage = current ?? stage;
    await wait();
  }
  return { status: 'entry_unverified', stage };
}

const articlePause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function photoOperation(marker: string, expected: { name: string; size: number }[]) {
  const u = new URL(location.href);
  if (u.origin !== 'https://creator.douyin.com' || !/^\/creator-micro\/content\/upload\/?$/.test(u.pathname) ||
      document.visibilityState !== 'visible' ||
      Array.from(u.searchParams.keys()).some(k => /draft|note|item|article.*id/i.test(k))) return false;
  const candidates = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]')).filter(e =>
    e.isConnected && !e.matches(':disabled,[aria-disabled="true"]') && !e.closest('[hidden],[inert],[aria-hidden="true"],[role="dialog"]') &&
    /image|\.(?:jpe?g|png|webp)/i.test(e.accept) && !/video|\.mp4/i.test(e.accept));
  if (candidates.length !== 1 || candidates[0].files?.length || (!candidates[0].multiple && expected.length > 1) ||
      document.documentElement.hasAttribute('data-gc-douyin-photo-attempt')) return false;
  const input = candidates[0];
  document.documentElement.setAttribute('data-gc-douyin-photo-attempt', marker);
  input.setAttribute('data-gc-douyin-photo-input', marker);
  input.addEventListener('change', event => {
    if (!event.isTrusted || event.target !== input) return;
    const actual = Array.from(input.files ?? []);
    if (actual.length === expected.length && expected.every((file, i) =>
      file.name === actual[i].name && file.size === actual[i].size)) {
      document.documentElement.setAttribute('data-gc-douyin-photo-ack', marker);
    }
  }, { capture: true, once: true });
  return true;
}

async function attachDouyinArticlePhotos(wc: AdapterWebContentsLike, files: { path: string; name: string; size: number }[]) {
  const dbg = wc.debugger;
  if (!dbg) return { handoff: false, requested: false };
  const marker = randomUUID();
  const remembered = await wc.executeJavaScript<boolean>(
    '(' + photoOperation.toString() + ')(' + JSON.stringify(marker) + ',' +
      JSON.stringify(files.map(({ name, size }) => ({ name, size }))) + ')'
  ).catch(() => false);
  if (!remembered) return { handoff: false, requested: false };
  const attach = !dbg.isAttached();
  let requested = false;
  try {
    if (attach) dbg.attach('1.3');
    await dbg.sendCommand('DOM.enable');
    const dom = await dbg.sendCommand('DOM.getDocument', { depth: 0 }) as { root?: { nodeId: number } };
    if (!dom.root?.nodeId) return { handoff: false, requested };
    const control = await dbg.sendCommand('DOM.querySelectorAll', {
      nodeId: dom.root.nodeId, selector: 'input[type="file"][data-gc-douyin-photo-input="' + marker + '"]'
    }) as { nodeIds?: number[] };
    if (control.nodeIds?.length !== 1) return { handoff: false, requested };
    const verifySelector = 'input[type="file"][data-gc-douyin-photo-input="' + marker + '"]';
    const ready = await wc.executeJavaScript<boolean>(
      'document.visibilityState === "visible" && !!document.querySelector(' + JSON.stringify(verifySelector) + ')'
    ).catch(() => false);
    if (!ready) return { handoff: false, requested };
    requested = true;
    await dbg.sendCommand('DOM.setFileInputFiles', { nodeId: control.nodeIds[0], files: files.map(f => f.path) });
    for (let i = 0; i < 6; i++) {
      const observed = await wc.executeJavaScript<boolean>(
        'document.documentElement.getAttribute("data-gc-douyin-photo-ack") === ' + JSON.stringify(marker)
      ).catch(() => false);
      if (observed) return { handoff: true, requested, marker };
      await articlePause(250);
    }
  } catch {
    // An ambiguous file selection is never sent again.
  } finally {
    if (!requested && !wc.isDestroyed()) {
      await wc.executeJavaScript(
        '(() => { const m = ' + JSON.stringify(marker) + '; ' +
        'if (document.documentElement.getAttribute("data-gc-douyin-photo-attempt") === m) document.documentElement.removeAttribute("data-gc-douyin-photo-attempt"); ' +
        'const inp = document.querySelector(\'input[data-gc-douyin-photo-input="\' + m + \'"]\'); ' +
        'if (inp) inp.removeAttribute("data-gc-douyin-photo-input"); })()'
      ).catch(() => undefined);
    }
    if (attach && !wc.isDestroyed() && dbg.isAttached()) dbg.detach();
  }
  return { handoff: false, requested };
}

export async function fillDouyinArticleDraft(
  wc: AdapterWebContentsLike, draft: PlatformDraft, images: ImageAsset[],
  options: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<AdapterResult> {
  const result = (status: string, message: string, details?: Record<string, unknown>, ok = false): AdapterResult =>
    ({ ok, platform: 'douyin', status, message, details });
  const imageIds = [...new Set(draft.imageIds ?? [])];
  const mode: DouyinArticleMode = imageIds.length ? 'photo' : 'text';
  const deliveryDraft = preparePlainTextDraftForPlatform('douyin', draft);
  const title = deliveryDraft.title.trim(), body = deliveryDraft.body.replace(/\r\n?/g, '\n');
  if (!title || /[\r\n]/.test(title) || !body.trim() || (mode === 'text' && Array.from(title).length > 30)) {
    return result('invalid_draft', '抖音请先补齐单行标题和正文；纯文字文章标题最多 30 字。');
  }
  const media = [];
  for (const id of imageIds) {
    const asset = images.find(im => im.id === id);
    try {
      const source = asset?.path;
      if (!source || !path.isAbsolute(source) || !/\.(?:png|jpe?g|bmp|webp|tiff?)$/i.test(source)) throw Error();
      const info = fs.statSync(source);
      if (!info.isFile() || !info.size) throw Error();
      media.push({ path: source, name: path.basename(source), size: info.size });
    } catch { return result('media_missing', '抖音图文的所选图片缺失或格式不可用，未选文件或写入网页。'); }
  }
  const timeoutMs = options.timeoutMs ?? 9000, intervalMs = options.intervalMs ?? 250;
  const protectedPage = (s: DouyinArticleEntrySnapshot | undefined) =>
    !s?.official || !s.visible || s.verification || s.accessLimited || s.nonblank;
  const inspect = () => inspectDouyinArticleEntry(wc, mode).catch(() => undefined);
  const waitFor = async (condition: (stage: DouyinArticleEntrySnapshot) => boolean) => {
    const deadline = Date.now() + timeoutMs;
    let stage: DouyinArticleEntrySnapshot | undefined;
    while (!wc.isDestroyed() && Date.now() <= deadline) {
      stage = await inspect();
      if (stage && (condition(stage) || stage.verification || stage.accessLimited || stage.nonblank)) return stage;
      await articlePause(intervalMs);
    }
    return stage;
  };

  let stage = await inspect();
  if (protectedPage(stage)) return result('editor_not_ready', '抖音页面不可见、已有内容或需人工验证；未覆盖网页或重传。');
  let startingPath: string | undefined;
  try { startingPath = new URL(wc.getURL()).pathname; } catch {}
  if (mode === 'text' && (stage?.entry === 'creative_home' || stage?.entry === 'article_landing' ||
      (stage?.entry === 'unknown' && startingPath === '/creator-micro/content/upload'))) {
    // Exact first-party URL independently observed after the ordinary landing
    // CTA. Navigate once from a known empty page, before any attempted UI click.
    await wc.loadURL('https://creator.douyin.com/creator-micro/content/post/article?enter_from=publish_page&type=new')
      .catch(() => undefined);
    stage = await waitFor(s => s.entry === 'article_editor');
  } else if (stage?.entry === 'unknown' && startingPath === '/creator-micro/content/upload') {
    // The same generic page is used by the empty video picker. No guessed
    // publish URL and no navigation away from an identifiable draft.
    await wc.loadURL('https://creator.douyin.com/creator-micro/home').catch(() => undefined);
    stage = await waitFor(s => s.entry === 'creative_home' && s.modeSwitchAvailable);
  }
  if (protectedPage(stage)) return result('editor_not_ready', '抖音创作页未确认就绪；未覆盖或上传。');
  if (stage?.entry === 'creative_home') {
    const nav = await navigateDouyinArticleFromHome(wc, mode, options);
    stage = nav.stage;
    if (nav.status !== 'entered') return result('entry_unverified', '暂未确认抖音切换到所选创作入口；没有继续填写。');
  }
  if (mode === 'photo' && stage?.entry === 'photo_picker' && !protectedPage(stage)) {
    const photo = await attachDouyinArticlePhotos(wc, media);
    if (!photo.handoff || !photo.marker) return result('photo_handoff_unverified',
      '未确认抖音图文图片已交给网页；未重复选择、填写或发布。',
      { browserPhotoHandoff: false, requested: photo.requested, selectedImages: media.length, photoVerified: false });
    type PhotoStep = { prefix: string; kind: 'text' | 'paragraph'; text?: string };
    const invoke = (action: 'photo-probe' | 'photo-prepare-write' | 'photo-paste-caption' | 'photo-write-step' | 'photo-finish-title' | 'read-photo', step?: PhotoStep) => wc.executeJavaScript<
      DouyinArticleEntrySnapshot & { photoOwned?: boolean; photoPlaced?: boolean; photoMediaVisible?: boolean; photoPreviewCount?: number; photoPasteHandled?: boolean;
        removeControls?: number; photoStepOk?: boolean; photoStepReason?: string; photoStepDiagnostic?: unknown; photoScopeDiagnostics?: unknown; sameTitle?: boolean; sameBody?: boolean; readback?: boolean; photoEditorInScope?: boolean; photoReadiness?: unknown; photoCaptionEvidence?: unknown }
    >('(' + entryOperation.toString() + ')("photo",' + JSON.stringify(action) + ',' +
      JSON.stringify({ title, body, step }) + ',' + JSON.stringify({ marker: photo.marker, count: media.length }) + ')',
      action !== 'photo-probe' && action !== 'read-photo').catch(() => undefined);
    const deadline = Date.now() + timeoutMs;
    let ready;
    for (; !wc.isDestroyed() && Date.now() <= deadline; await articlePause(intervalMs)) {
      ready = await invoke('photo-probe');
      if (ready && (!ready.official || ready.verification || ready.accessLimited || !ready.visible)) break;
      // The SPA can expose the caption control before it initializes its blank
      // marker. Keep observing, never writing to a nonblank form, until there
      // is affirmative evidence for the same locally initiated photo attempt.
      if (ready?.entry === 'photo_editor' && ready.photoOwned && !protectedPage(ready)) break;
    }
    const baseline = { browserPhotoHandoff: true, selectedImages: media.length };
    if (ready?.entry !== 'photo_editor' || !ready.photoOwned || protectedPage(ready)) return result('photo_caption_pending',
      '文件已交给抖音图文选择器，但未确认本次空白配文编辑器可填写，未覆盖右侧、未存稿或发布。',
      { ...baseline, photoPlaced: ready?.photoPlaced === true, photoVerified: false, descriptionVerified: false,
        photoReadiness: ready?.photoReadiness ?? (ready ? { entry: ready.entry, official: ready.official, visible: ready.visible,
          verification: ready.verification, accessLimited: ready.accessLimited } : null) });
    const rows = body.split('\n');
    // Each command gets its own native WebView event turn so ACE can normalize
    // it. The next command proves the exact logical prefix, untouched title,
    // selection and owned page before it can mutate. Never retry a sunk command.
    let prefix = '';
    const steps: PhotoStep[] = [];
    for (const [n, row] of rows.entries()) {
      if (n > 0) { steps.push({ prefix, kind: 'paragraph' }); prefix += '\n'; }
      if (row) { steps.push({ prefix, kind: 'text', text: row }); prefix += row; }
    }
    const MAX_PHOTO_WRITE_STEPS = 100;
    let writtenSteps = 0;
    let receipt;
    const prep = await invoke('photo-prepare-write');
    const prepared = prep?.photoStepOk === true;
    let stopReason: string | null = prepared ? null : prep?.photoStepReason ?? 'prepare_unobserved';
    let stopDiagnostic: unknown = prep?.photoStepDiagnostic ?? prep?.photoScopeDiagnostics ?? null;
    let pasteAttempted = false;
    let pasteHandled: boolean | null = null;
    let pasteVerified = false;
    let pasteStopsFallback = false;
    if (prepared && rows.length > 1) {
      pasteAttempted = true;
      const paste = await invoke('photo-paste-caption');
      pasteHandled = typeof paste?.photoPasteHandled === 'boolean' ? paste.photoPasteHandled : null;
      if (paste?.photoStepOk === true) {
        await articlePause(Math.max(160, Math.min(intervalMs, 400)));
        let afterPaste = await invoke('read-photo');
        if (!afterPaste && !wc.isDestroyed()) {
          await articlePause(Math.min(350, Math.max(50, intervalMs)));
          afterPaste = await invoke('read-photo');
        }
        if (paste.photoPasteHandled === true || afterPaste?.nonblank === true) {
          const deadline = Date.now() + Math.min(4000, timeoutMs);
          const poll = Math.min(350, Math.max(50, intervalMs));
          while (afterPaste?.photoEditorInScope && !afterPaste.sameBody &&
                 !wc.isDestroyed() && Date.now() + poll <= deadline) {
            await articlePause(poll);
            afterPaste = await invoke('read-photo');
          }
        }
        pasteVerified = afterPaste?.sameBody === true;
        if (pasteVerified) writtenSteps = steps.length;
        // A handler that accepted/cancelled paste may update asynchronously. Never write a second path after that.
        pasteStopsFallback = !pasteVerified && (paste.photoPasteHandled !== false ||
          afterPaste?.photoEditorInScope !== true || afterPaste?.nonblank !== false);
        if (pasteStopsFallback) {
          stopReason = 'page_paste_not_verified';
          stopDiagnostic = afterPaste?.photoScopeDiagnostics ?? afterPaste?.photoCaptionEvidence ?? null;
        }
      } else if (paste?.photoStepReason !== 'page_paste_unavailable') {
        pasteStopsFallback = true;
        stopReason = paste?.photoStepReason ?? 'page_paste_unobserved';
        stopDiagnostic = paste?.photoStepDiagnostic ?? paste?.photoScopeDiagnostics ?? null;
      }
    }
    if (prepared && !pasteVerified && !pasteStopsFallback) {
      if (steps.length > MAX_PHOTO_WRITE_STEPS) {
        stopReason = 'caption_step_limit';
        stopDiagnostic = { stepCount: steps.length, maxSteps: MAX_PHOTO_WRITE_STEPS, rowCount: rows.length };
      } else {
        for (const step of steps) {
          const next = await invoke('photo-write-step', step);
          if (next?.photoStepOk !== true) {
            stopReason = next?.photoStepReason ?? 'edit_step_unobserved';
            stopDiagnostic = next?.photoStepDiagnostic ?? next?.photoScopeDiagnostics ?? null;
            break;
          }
          writtenSteps++;
          await articlePause(Math.max(50, Math.min(intervalMs, 160)));
        }
      }
    }
    const finish = prepared && writtenSteps === steps.length ? await invoke('photo-finish-title') : undefined;
    const titleWritten = finish?.photoStepOk === true;
    if (prepared && writtenSteps === steps.length && !titleWritten) {
      stopReason = finish?.photoStepReason ?? 'title_step_unobserved';
      stopDiagnostic = finish?.photoStepDiagnostic ?? finish?.photoScopeDiagnostics ?? null;
    }
    if (titleWritten) await articlePause(intervalMs);
    let photoReadChecks = 1;
    receipt = await invoke('read-photo');
    // The site can re-render title/body after paste. For this exact owned editor,
    // recheck read-only before declaring failure. Never reselect or paste again.
    if (titleWritten && (!receipt || receipt.photoEditorInScope) && !receipt?.readback) {
      const settleUntil = Date.now() + Math.min(4000, timeoutMs);
      const settlePoll = Math.min(350, Math.max(50, intervalMs));
      while (!wc.isDestroyed() && Date.now() + settlePoll <= settleUntil) {
        await articlePause(settlePoll);
        photoReadChecks++;
        receipt = await invoke('read-photo');
        if ((receipt && !receipt.photoEditorInScope) || receipt?.readback) break;
      }
    }
    // The selected-file row is often available before the actual image previews.
    // Give only this already-verified, owned composer a brief read-only wait.
    if (receipt?.readback && !receipt.photoMediaVisible) {
      const mediaDeadline = Date.now() + Math.min(25_000, options.timeoutMs ?? 25_000);
      const mediaPoll = Math.min(750, Math.max(120, intervalMs), Math.max(5, timeoutMs / 3));
      while (!wc.isDestroyed() && Date.now() + mediaPoll <= mediaDeadline) {
        await articlePause(mediaPoll);
        photoReadChecks++;
        const again = await invoke('read-photo');
        if (!again?.readback) {
          receipt = again;
          break;
        }
        receipt = again;
        if (receipt.photoMediaVisible) break;
      }
    }
    const details = { ...baseline, photoReadChecks, photoVerified: receipt?.photoMediaVisible === true, photoPlaced: receipt?.photoPlaced === true,
      photoPreviewCount: receipt?.photoPreviewCount ?? null, photoRemoveControls: receipt?.removeControls ?? null,
      descriptionVerified: receipt?.sameBody === true, titleVerified: receipt?.sameTitle === true,
      photoCaptionEvidence: receipt?.photoCaptionEvidence ?? null,
      photoScopeDiagnostics: receipt?.photoScopeDiagnostics ?? stopDiagnostic ?? null,
      captionProgress: { prepared, writtenSteps, expectedSteps: steps.length, rowCount: rows.length,
        pasteAttempted, pasteHandled, pasteStopsFallback, titleWritten, stopReason, stopDiagnostic, pasteVerified,
        photoEditorInScope: receipt?.photoEditorInScope === true, photoOwnedAtEnd: receipt?.photoOwned === true },
      publishTriggered: false };
    if (receipt?.readback && receipt.photoMediaVisible) return result('filled_awaiting_confirm',
      '抖音图文的标题、完整配文与所选图片预览均已读回。未存稿或发布。', details, true);
    if (receipt?.readback) return result('photo_preview_unverified',
      '抖音图文标题和完整配文已读回，浏览器确认选图，但未核实网页图片预览。未存稿或发布。', details);
    return result(titleWritten ? 'field_fill_failed' : 'write_unconfirmed',
      receipt?.sameBody === true
        ? '抖音图文的完整配文已读回，但标题未核对通过。已停止写入；请核对右侧，未存稿或发布。'
        : receipt?.sameTitle === true
          ? '抖音图文标题已读回，但配文未完整读回。已停止写入；请核对右侧，未存稿或发布。'
          : '浏览器已交接本次抖音图文图片，但没能核对标题和完整配文。已停止写入；请核对右侧，未存稿或发布。', details);
  }
  if (mode !== 'text' || stage?.entry !== 'article_editor' || protectedPage(stage)) {
    return result('editor_not_ready', '未确认当前是空白抖音文章编辑器；未继续写入。');
  }
  const contents = JSON.stringify({ title, body });
  const invoke = (action: 'write-text' | 'read-text') => wc.executeJavaScript<{
    wroteTitle?: boolean; wroteBody?: boolean; readback?: boolean; sameTitle?: boolean; sameBody?: boolean;
  }>('(' + entryOperation.toString() + ')("text",' + JSON.stringify(action) + ',' + contents + ')', action === 'write-text')
    .catch(() => undefined);
  const write = await invoke('write-text');
  if (write?.wroteTitle !== true) {
    return result(write ? 'editor_changed' : 'write_unconfirmed', write
      ? '抖音文章页未能确认仍为空白，未确认写入。'
      : '抖音网页没有返回写入回执，右侧可能已有变化。请先核对，不会重复写入。');
  }
  await articlePause(intervalMs);
  const receipt = await invoke('read-text');
  if (receipt?.readback === true) return result('filled_awaiting_confirm', '抖音文章标题、完整正文已写入并读回。未存稿，也未发布。',
    { descriptionVerified: true, titleVerified: true, publishTriggered: false }, true);
  return result('field_fill_failed', '已尝试写入抖音文章，但标题或完整正文回读未通过。请在右侧核对；未存稿或发布。',
    { titleVerified: receipt?.sameTitle === true, descriptionVerified: receipt?.sameBody === true });
}
