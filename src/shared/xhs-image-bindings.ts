import type { DeliveryStageStatus, ImageAsset, PlatformDraft, ProjectDocument } from './types';
import type { MaterialNote } from './creator-contract';

export type XhsDeliveryMode = 'photo' | 'article' | 'video';

/** Note chips and explicit draft selections both represent intentionally chosen local images. */
export function resolveXhsImageIds(
  draft: Pick<PlatformDraft, 'imageIds'>,
  notes: ReadonlyArray<Pick<MaterialNote, 'kind' | 'imageAssetId' | 'boundPlatformIds'>>,
  images: ReadonlyArray<Pick<ImageAsset, 'id'>>
): string[] {
  const available = new Set(images.map((image) => image.id));
  return [...new Set([
    ...draft.imageIds,
    ...notes.flatMap((note) => note.kind === 'image' && note.imageAssetId &&
      note.boundPlatformIds.includes('xhs') ? [note.imageAssetId] : [])
  ])].filter((id) => available.has(id)).slice(0, 9);
}

export function resolveXhsDeliveryDraft(project: ProjectDocument, draft: PlatformDraft): PlatformDraft {
  // Keep explicit IDs even if their asset disappeared so delivery reports missing
  // selection instead of silently falling back to images already in the editor.
  const images = resolveXhsImageIds(draft, project.notes, project.material.images);
  return { ...draft, imageIds: [...new Set([...draft.imageIds, ...images])].slice(0, 9) };
}

/** Infer the target XHS creation mode from the current local draft and bound assets. */
export function inferXhsDeliveryMode(
  project: Pick<ProjectDocument, 'notes' | 'material'>,
  draft: Pick<PlatformDraft, 'imageIds' | 'videoAssetId'>
): XhsDeliveryMode {
  if (draft.videoAssetId) return 'video';
  if (draft.imageIds.length > 0 || resolveXhsImageIds(draft, project.notes, project.material.images).length > 0) {
    return 'photo';
  }
  return 'article';
}

/** Infer which creation mode produced the persisted XHS saved-draft receipt. */
export function inferXhsSavedReceiptMode(
  status: Pick<
    DeliveryStageStatus,
    'xhsSavedCreationType' | 'xhsSavedImageSources' | 'xhsSavedContent' | 'xhsSavedDraftUrl' | 'xhsDraftId'
  >
): XhsDeliveryMode | undefined {
  if (status.xhsSavedCreationType) return status.xhsSavedCreationType;
  if (status.xhsSavedDraftUrl) {
    if (/target=article/i.test(status.xhsSavedDraftUrl)) return 'article';
    if (/target=video/i.test(status.xhsSavedDraftUrl)) return 'video';
    if (/target=image/i.test(status.xhsSavedDraftUrl)) return 'photo';
  }
  if (status.xhsSavedImageSources?.length || status.xhsSavedContent?.imageIds?.length) return 'photo';
  if (status.xhsDraftId || status.xhsSavedContent) return 'photo';
  return undefined;
}
