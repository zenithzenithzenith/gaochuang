import type { ModelSettingsView } from '../../../shared/model-types';
import type { CreatorPlatformResult } from '../../../shared/creator-contract';

export type ComposerModelAccess = 'checking' | 'unavailable' | 'ready' | 'missing-key' | 'key-required' | 'local-only';

export function getComposerModelAccess(settings: ModelSettingsView | null | undefined): ComposerModelAccess {
  if (settings === undefined) return 'checking';
  if (settings === null) return 'unavailable';
  if (settings.mode === 'structured-local') return 'local-only';
  const active = settings.connections.find(connection => connection.id === settings.activeConnectionId);
  const ready = Boolean(active?.hasApiKey && !active.keyNeedsReentry && active.model.trim());
  return ready ? 'ready' : settings.mode === 'llm' ? 'key-required' : 'missing-key';
}

export const isLocalPreviewAccess = (access: ComposerModelAccess | undefined): boolean =>
  access === 'local-only' || access === 'missing-key';

export function isLocalGeneratedResult(result: Pick<CreatorPlatformResult, 'status' | 'modeUsed' | 'draft'> | undefined | null): boolean {
  return result?.status === 'succeeded' &&
    (result.modeUsed === 'structured-local' || (result.modeUsed == null && result.draft?.generatedBy === 'structured-local'));
}

/** This labels the result's provenance, including when a provider was attempted but returned no AI draft. */
export const LOCAL_PREVIEW_LABEL = '本地示例 · 非 AI 生成';
