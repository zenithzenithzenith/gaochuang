import { KNOWN_PLATFORM_IDS, type CreatorRunRequest, type CreatorRunSnapshot, type PendingDraftCandidate } from './creator-contract';
import type { PlatformDraft, PlatformId } from './types';

export interface CreatorComposerDraft {
  instruction: string;
  /** null means no manual selection yet; [] means explicitly deselected all. */
  platformIds: PlatformId[] | null;
  materialIds: string[];
}

/** Canonical shared article and the context used to adapt it to every platform. Local only. */
export interface CreatorSharedArticleCheckpoint {
  draft: PlatformDraft;
  modeUsed: 'llm' | 'structured-local';
  modelLabel: string;
  content: string;
  notice?: string;
}

export interface CreatorSessionCheckpoint {
  snapshot: CreatorRunSnapshot;
  rewriteScope?: CreatorRunRequest['rewriteScope'];
  pendingCandidates?: Partial<Record<PlatformId, PendingDraftCandidate>>;
  sharedArticle?: CreatorSharedArticleCheckpoint;
}

export function normalizeComposerDraft(value: unknown): CreatorComposerDraft {
  const v = value && typeof value === 'object' ? value as Partial<CreatorComposerDraft> : {};
  const platformIds = Array.isArray(v.platformIds)
    ? [...new Set(v.platformIds.filter((id) => KNOWN_PLATFORM_IDS.includes(id)))] : null;
  const materialIds = Array.isArray(v.materialIds)
    ? [...new Set(v.materialIds.filter((id) => typeof id === 'string' && !!id && id.length <= 256))].slice(0, 1000) : [];
  return { instruction: typeof v.instruction === 'string' ? v.instruction.slice(0, 100_000) : '', platformIds, materialIds };
}
