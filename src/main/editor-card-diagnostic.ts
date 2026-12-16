import fs from 'node:fs';
import path from 'node:path';
import type { AdapterResult } from '../shared/types';

type Platform = 'csdn' | 'douyin';
type Card = { executeJavaScript<T = unknown>(script: string): Promise<T> };
const fields = [
  'editorRoute', 'visibleInputs', 'visibleTextareas', 'visibleEditable', 'namedTitle', 'labelledTitle',
  'editableTitle', 'hiddenControls', 'outsideArticleBar', 'markdownBody', 'scopedCaption', 'aceRows',
  'hasAttempt', 'hasAck', 'hasFocus', 'hasExistingId', 'documentVisible', 'viewportWidth', 'viewportHeight',
  'articleBarPresent', 'titleCandidateCount', 'titleHiddenCount', 'titleCollapsedCount', 'titleExcludedCount',
  'titleOwnDisplayNoneCount', 'titleAncestorDisplayNoneCount', 'titleVisibilityHiddenCount',
  'titleInlineDisplayNoneCount', 'visibleTitleDisplayCount',
  'titleOwnHiddenAttributeCount', 'titleAncestorHiddenAttributeCount', 'titleZeroWithBoxStyleCount',
  'titleReadonlyCount', 'titleTypeHiddenCount', 'plaintextTitleCount', 'hasDomFullscreen',
  'richRoute', 'richTitleControls', 'richWritableTitles', 'richEditorFrames', 'richEditableBodies'
] as const;
const fillFields = [
  'prepared', 'pasteAttempted', 'pasteHandled', 'pasteStopsFallback', 'pasteVerified', 'writtenSteps',
  'expectedSteps', 'titleWritten', 'descriptionVerified', 'titleVerified', 'photoReadChecks',
  'hasTitleInput', 'hasMdEditor', 'ambiguous', 'maxLength', 'rowCount', 'photoEditorInScope',
  'photoOwnedAtEnd', 'browserPhotoHandoff', 'photoVerified', 'photoPlaced', 'photoPreviewCount', 'selectedImages'
] as const;
const detailGroups = {
  caption: ['logicalLength','renderedLength','expectedLength','logicalLineBreaks','renderedLineBreaks',
    'expectedLineBreaks','caretMarks','compactSame','titleActualLength','titleExpectedLength'],
  scope: ['isPhotoPathname','hasExistingIdParam','hasAttemptAttr','hasAckAttr','attemptMatchesMarker',
    'ackMatchesMarker','photoOwned','inOwnPhotoEditor','writableCount','titleFieldsCount','bodyFieldsCount',
    'nonblankAuxiliaryCount','titleVisible','titleWritable','titleMaxLength','bodyVisible','bodyChildCount',
    'aceLineCount','nonAceChildCount','aceInnerTextMismatchCount','aceRowsNull','logicalBodyNull'],
  readiness: ['photoOwned','nonblank','writable','titleFields','bodyFields','titleEmpty','nonblankAuxiliaryCount'],
  markdown: ['hasArticleBar','articleBarVisible','matchedTitleTier','hiddenTitleCandidateCount',
    'unwritableTitleCandidateCount','excludedContextTitleCandidateCount','contentEditableTitleCandidateCount',
    'iframeTitleCandidateCount','shadowTitleCandidateCount','articleBarInputCount','articleBarTextareaCount',
    'articleBarContentEditableCount']
} as const;
const safeReasons = new Set([
  'editor_unowned_or_not_ready', 'selection_outside_caption', 'caption_step_limit',
  'prefix_mismatch', 'final_caption_mismatch', 'edit_focus_lost', 'page_paste_not_verified',
  'page_paste_unobserved', 'page_paste_unavailable', 'other_field_nonblank', 'native_edit_not_acknowledged',
  'title_over_limit', 'caret_not_at_verified_tail', 'selection_not_collapsed', 'caption_not_empty',
  'prepare_unobserved', 'edit_step_unobserved', 'title_step_unobserved'
]);

function safeCounts(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object') return {};
  const src = value as Record<string, unknown>;
  const out: Record<string, boolean | number> = {};
  for (const key of keys) {
    const v = src[key];
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 100_000)) out[key] = v;
  }
  return out;
}

// This script never reads field values or document text, nor does it click, focus or modify anything.
function inspectShape(platform: Platform) {
  const url = new URL(location.href);
  const csdn = platform === 'csdn';
  const richRoute = csdn && url.origin === 'https://mp.csdn.net' && /^\/mp_blog\/creation\/editor\/?$/.test(url.pathname);
  const editorRoute = csdn
    ? richRoute || (url.origin === 'https://editor.csdn.net' && /^\/md\/?$/.test(url.pathname))
    : url.origin === 'https://creator.douyin.com' && /^\/creator-micro\/content\/post\/image\/?$/.test(url.pathname);
  const documentVisible = document.visibilityState === 'visible';
  // A backstage rich-page check may inspect structure even while its window is occluded.
  // Report document visibility separately; it is never an authorization to write.
  if (!editorRoute || (!documentVisible && !richRoute)) return { editorRoute, documentVisible, richRoute };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && style.visibility === 'visible' && style.display !== 'none' &&
      !el.closest('[hidden],[inert],aside,[role="dialog"],[aria-modal="true"]');
  };
  if (richRoute) {
    const titles = Array.from(document.querySelectorAll('textarea#txtTitle')).filter(visible);
    const editors = Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe.cke_wysiwyg_frame')).filter(visible);
    const editableBodies = editors.filter(frame => {
      try {
        const body = frame.contentDocument?.body;
        if (!body || !body.matches('.cke_editable[contenteditable="true"]')) return false;
        const r = body.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      } catch { return false; }
    });
    return { editorRoute, documentVisible, richRoute,
      richTitleControls: titles.length,
      richWritableTitles: titles.filter(el => !el.matches(':disabled,[readonly],[aria-disabled="true"],[aria-readonly="true"]')).length,
      richEditorFrames: editors.length, richEditableBodies: editableBodies.length,
      hasExistingId: [...url.searchParams.keys()].some(key => /^(?:articleId|draftId|id)$/i.test(key)) };
  }
  const all = Array.from(document.querySelectorAll('input:not([type]),input[type="text"],textarea,[contenteditable="true"],[contenteditable="plaintext-only"]')).slice(0,200);
  const shown = all.filter(visible);
  const withTitleLabel = (el: Element) => [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('data-placeholder')]
    .some(a => !!a && /^(?:(?:请输入|输入|添加|填写)(?:文章|作品)?标题|(?:文章|作品)?标题)[：:… ]*$/.test(a.trim()));
  const exactCsdnTitle = '.article-bar__title,.article-bar__title input,.article-bar__title textarea,.article-bar__input-box input,.article-bar__input-box textarea';
  const fallbackTitleShapes = csdn
    ? Array.from(document.querySelectorAll('.article-bar__title input,.article-bar__input-box input,input.article-bar__title')).slice(0, 32)
    : [];
  const titleCandidates = Array.from(new Set([...all.filter(el => withTitleLabel(el) || (csdn && el.matches(exactCsdnTitle))),
    ...fallbackTitleShapes]));
  const someAncestor = (el: Element, predicate: (e: Element) => boolean) => {
    let parent = el.parentElement;
    for (let n = 0; parent && n < 24; n++, parent = parent.parentElement) {
      if (predicate(parent)) return true;
    }
    return false;
  };
  const displayNone = (el: Element) => getComputedStyle(el).display === 'none';
  const collapsed = titleCandidates.filter(el => {
    const r = el.getBoundingClientRect();
    return r.width <= 0 || r.height <= 0;
  });
  const labelled = shown.filter(withTitleLabel);
  return {
    editorRoute, documentVisible, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
    articleBarPresent: csdn && Boolean(document.querySelector('.article-bar,.article-bar__title,.article-bar__input-box')),
    titleCandidateCount: titleCandidates.length,
    titleHiddenCount: titleCandidates.filter(el => !visible(el)).length,
    titleCollapsedCount: collapsed.length,
    titleOwnDisplayNoneCount: titleCandidates.filter(displayNone).length,
    ...(csdn ? {
      titleInlineDisplayNoneCount: titleCandidates.filter(el => (el as HTMLElement).style?.display === 'none').length,
      visibleTitleDisplayCount: Array.from(document.querySelectorAll('.article-bar .article-bar__input-box .article-bar__title-display')).filter(visible).length
    } : {}),
    titleAncestorDisplayNoneCount: titleCandidates.filter(el => someAncestor(el, displayNone)).length,
    titleVisibilityHiddenCount: titleCandidates.filter(el => getComputedStyle(el).visibility !== 'visible').length,
    titleOwnHiddenAttributeCount: titleCandidates.filter(el => el.hasAttribute('hidden')).length,
    titleAncestorHiddenAttributeCount: titleCandidates.filter(el => someAncestor(el, parent => parent.hasAttribute('hidden'))).length,
    titleZeroWithBoxStyleCount: collapsed.filter(el => !displayNone(el) && !someAncestor(el, displayNone)).length,
    titleReadonlyCount: titleCandidates.filter(el => el.matches(':disabled,[readonly],[aria-disabled="true"],[aria-readonly="true"]')).length,
    titleTypeHiddenCount: titleCandidates.filter(el => el.matches('input[type="hidden"]')).length,
    plaintextTitleCount: titleCandidates.filter(el => el.matches('[contenteditable="plaintext-only"]')).length,
    hasDomFullscreen: Boolean(document.fullscreenElement),
    titleExcludedCount: titleCandidates.filter(el => Boolean(el.closest('[hidden],[inert],aside,[role="dialog"],[aria-modal="true"]'))).length,
    visibleInputs: shown.filter(el => el.tagName === 'INPUT').length,
    visibleTextareas: shown.filter(el => el.tagName === 'TEXTAREA').length,
    visibleEditable: shown.filter(el => el.getAttribute('contenteditable') === 'true').length,
    namedTitle: shown.filter(el => el.matches('.article-bar__title,.article-bar__title input,.article-bar__title textarea')).length,
    labelledTitle: labelled.length,
    editableTitle: labelled.filter(el => el.getAttribute('contenteditable') === 'true').length,
    hiddenControls: all.length - shown.length,
    outsideArticleBar: labelled.filter(el => !el.closest('.article-bar,.article-bar__title,.article-bar__input-box')).length,
    markdownBody: shown.filter(el => el.matches('.editor__inner[contenteditable="true"]')).length,
    scopedCaption: shown.filter(el => el.matches('.zone-container.editor-kit-container.editor-comp-publish[contenteditable="true"]')).length,
    aceRows: !csdn ? Math.min(100_000, document.querySelectorAll('.ace-line').length) : 0,
    hasAttempt: !csdn && document.documentElement.hasAttribute('data-gc-douyin-photo-attempt'),
    hasAck: !csdn && document.documentElement.hasAttribute('data-gc-douyin-photo-ack'),
    hasFocus: document.hasFocus(),
    hasExistingId: Array.from(url.searchParams.keys()).some(key => /^(?:articleId|draftId|itemId|noteId|postId)$/i.test(key))
  };
}

export function summarizeEditorFill(result: AdapterResult) {
  if (result.ok || !['csdn', 'douyin'].includes(result.platform)) return null;
  const details = result.details ?? {};
  const progress = details.captionProgress && typeof details.captionProgress === 'object'
    ? details.captionProgress as Record<string, unknown> : {};
  const reason = progress.stopReason;
  const sources = {
    caption: details.photoCaptionEvidence,
    scope: details.photoScopeDiagnostics,
    readiness: details.photoReadiness,
    markdown: details.markdownDiagnostics
  };
  const groups: Record<string, Record<string, boolean | number>> = {};
  for (const key of Object.keys(detailGroups) as (keyof typeof detailGroups)[]) {
    const group = safeCounts(sources[key], detailGroups[key]);
    if (Object.keys(group).length) groups[key] = group;
  }
  return { ...safeCounts(details, fillFields), ...safeCounts(progress, fillFields), ...groups,
    ...(typeof reason === 'string' && safeReasons.has(reason) ? { stopReason: reason } : {}) };
}

export async function compareCsdnViewport(temp: string, card: Card & {
  getZoomFactor(): number; setZoomFactor(value: number): void;
}, stillSame: () => boolean, settle = () => new Promise<void>(resolve => setTimeout(resolve, 430))) {
  const samples: Array<{zoomPercent: number; shape: Record<string, boolean | number>}> = [];
  const inspect = async () => safeCounts(await card.executeJavaScript('(' + inspectShape.toString() + ')("csdn")'), fields);
  const original = card.getZoomFactor();
  let applied = original;
  let restored = false;
  if (!Number.isFinite(original) || original < 0.2 || original > 2.5 || !stillSame()) return;
  try {
    const base = await inspect();
    samples.push({zoomPercent:Math.round(original*100),shape:base});
    if (base.editorRoute === true && base.documentVisible === true) {
      for (const zoom of new Set([1, Math.max(0.25, Math.round(original * 80) / 100)])) {
        if (!stillSame() || Math.abs(card.getZoomFactor() - applied) > 0.001) break;
        if (Math.abs(zoom - applied) < 0.001) continue;
        card.setZoomFactor(zoom);
        applied = zoom;
        await settle();
        if (!stillSame() || Math.abs(card.getZoomFactor() - applied) > 0.001) break;
        const shape = await inspect();
        samples.push({zoomPercent:Math.round(zoom*100),shape});
      }
    }
  } finally {
    // Never undo a zoom change made independently by the user or a different page.
    if (stillSame() && Math.abs(card.getZoomFactor() - applied) < 0.001) {
      if (Math.abs(applied - original) > 0.001) card.setZoomFactor(original);
      restored = true;
    }
    const folder = fs.mkdtempSync(path.join(temp, 'gaochuang-csdn-viewport-'));
    fs.writeFileSync(path.join(folder,'viewport-check.json'), JSON.stringify({samples, restored}, null, 2),'utf8');
  }
}

export async function captureEditorCards(temp: string,
  cards: Partial<Record<Platform, Card>>, last: ReadonlyMap<string, ReturnType<typeof summarizeEditorFill>>) {
  const collect = async (key: Platform) => {
    const card = cards[key];
    if (!card) return { attached: false };
    const result = await card.executeJavaScript('(' + inspectShape.toString() + ')(' + JSON.stringify(key) + ')').catch(() => null);
    return { attached: true, scriptReturned: result !== null, ...safeCounts(result, fields), lastFill: last.get(key) ?? null };
  };
  const [csdn, douyin] = await Promise.all([collect('csdn'), collect('douyin')]);
  const folder = fs.mkdtempSync(path.join(temp, 'gaochuang-editor-check-'));
  fs.writeFileSync(path.join(folder, 'editor-check.json'), JSON.stringify({ csdn, douyin }, null, 2), 'utf8');
}
