import { KNOWN_PLATFORM_IDS, type CreatorRunRequest, type CreatorRunSnapshot } from './creator-contract';
import type { PlatformId } from './types';

export interface CreatorComposerDraft {
  instruction: string;
  /** null means no manual selection yet; [] means explicitly deselected all. */
  platformIds: PlatformId[] | null;
  materialIds: string[];
}

export interface CreatorSessionCheckpoint {
  snapshot: CreatorRunSnapshot;
  rewriteScope?: CreatorRunRequest['rewriteScope'];
}

export function normalizeComposerDraft(value: unknown): CreatorComposerDraft {
  const v = value && typeof value === 'object' ? value as Partial<CreatorComposerDraft> : {};
  const platformIds = Array.isArray(v.platformIds)
    ? [...new Set(v.platformIds.filter((id) => KNOWN_PLATFORM_IDS.includes(id)))] : null;
  const materialIds = Array.isArray(v.materialIds)
    ? [...new Set(v.materialIds.filter((id) => typeof id === 'string' && !!id && id.length <= 256))].slice(0, 1000) : [];
  return { instruction: typeof v.instruction === 'string' ? v.instruction.slice(0, 100_000) : '', platformIds, materialIds };
}
