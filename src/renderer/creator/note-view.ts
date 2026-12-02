import type { MaterialNote } from '../../shared/creator-contract';
import type { WorkbenchNote } from './production/types';
import type { ImageAsset } from '../../shared/types';

const TONES = { text: 'amber', link: 'blue', image: 'rose', video: 'violet' } as const;

export function toWorkbenchNote(note: MaterialNote, images?: readonly ImageAsset[]): WorkbenchNote {
  return {
    ...note,
    tone: TONES[note.kind],
    href: note.url ?? null,
    thumbnail: images?.find((image) => image.id === note.imageAssetId)?.previewDataUrl,
    placement: note.canvasPosition
      ? { kind: 'canvas', x: note.canvasPosition.canvasX, y: note.canvasPosition.canvasY }
      : { kind: 'tray' }
  };
}
