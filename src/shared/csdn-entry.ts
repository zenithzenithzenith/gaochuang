import type { PlatformDraft } from './types';

export const CSDN_MARKDOWN_EDITOR_URL = 'https://editor.csdn.net/md/';
export const CSDN_RICH_EDITOR_URL = 'https://mp.csdn.net/mp_blog/creation/editor?not_checkout=1';

export function hasCsdnInlineMedia(body: string): boolean {
  return /!\s*\[|<\s*(?:img|video|audio|picture|iframe|source)\b/i.test(body);
}

/** The alternative adapter currently writes plain-text paragraphs plus at most one bound image. */
export function canOpenCsdnRichFallback(draft: Pick<PlatformDraft, 'body' | 'imageIds' | 'videoAssetId' | 'coverAssetId'>): boolean {
  return !draft.videoAssetId && !draft.coverAssetId && new Set(draft.imageIds).size <= 1 &&
    !hasCsdnInlineMedia(draft.body);
}
