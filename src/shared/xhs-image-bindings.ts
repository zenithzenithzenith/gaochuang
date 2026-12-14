import type { ImageAsset, PlatformDraft, ProjectDocument } from './types';
import type { MaterialNote } from './creator-contract';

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
