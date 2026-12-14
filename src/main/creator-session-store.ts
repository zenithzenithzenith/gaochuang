import fs from 'node:fs';
import path from 'node:path';
import { normalizeComposerDraft, type CreatorComposerDraft, type CreatorSessionCheckpoint, type CreatorSharedArticleCheckpoint } from '../shared/creator-session';
import { KNOWN_PLATFORM_IDS, type CreatorPlatformResult, type PendingDraftCandidate } from '../shared/creator-contract';

import type { PlatformDraft, PlatformId } from '../shared/types';

function boundedStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 100).map((v) => v.slice(0, 500)) : [];
}

/** Copy only draft data. Never persist API configuration or unrecognized checkpoint fields. */
function readDraft(value: unknown, platform: PlatformId): PlatformDraft | null {
  const draft = value as Partial<PlatformDraft> | null;
  if (!draft || typeof draft.title !== 'string' || typeof draft.body !== 'string') return null;
  const optional = (v: unknown): string | null => typeof v === 'string' ? v : null;
  const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
  return {
    platform, title: draft.title, body: draft.body, topics: strings(draft.topics), imageIds: strings(draft.imageIds),
    updatedAt: optional(draft.updatedAt), modelLabel: optional(draft.modelLabel) ?? '',
    generatedBy: draft.generatedBy === 'llm' || draft.generatedBy === 'structured-local' ? draft.generatedBy : 'manual',
    ...(draft.videoAssetId !== undefined ? { videoAssetId: optional(draft.videoAssetId) } : {}),
    ...(draft.coverAssetId !== undefined ? { coverAssetId: optional(draft.coverAssetId) } : {}),
    ...(draft.canonicalUrl !== undefined ? { canonicalUrl: optional(draft.canonicalUrl) } : {}),
    ...(draft.coverImageUrl !== undefined ? { coverImageUrl: optional(draft.coverImageUrl) } : {})
  };
}

function readPending(value: unknown): NonNullable<CreatorSessionCheckpoint['pendingCandidates']> {
  const raw = value as Record<string, Partial<PendingDraftCandidate> | undefined> | null;
  const candidates: NonNullable<CreatorSessionCheckpoint['pendingCandidates']> = {};
  for (const id of KNOWN_PLATFORM_IDS) {
    const candidate = raw?.[id];
    const draft = readDraft(candidate?.draft, id);
    if (!draft || !candidate || !candidate.requestId || typeof candidate.requestId !== 'string' ||
        candidate.platformId !== id || typeof candidate.createdAt !== 'string' ||
        typeof candidate.instruction !== 'string' || typeof candidate.modelLabel !== 'string' ||
        (candidate.modeUsed !== 'llm' && candidate.modeUsed !== 'structured-local')) continue;
    candidates[id] = {
      draft, platformId: id, requestId: candidate.requestId,
      platformEpoch: Number.isSafeInteger(candidate.platformEpoch) ? Math.max(0, candidate.platformEpoch!) : 0,
      createdAt: candidate.createdAt, instruction: candidate.instruction, modelLabel: candidate.modelLabel,
      modeUsed: candidate.modeUsed,
      ...(typeof candidate.notice === 'string' ? { notice: candidate.notice } : {})
    };
  }
  return candidates;
}

function readSharedArticle(value: unknown): CreatorSharedArticleCheckpoint | null {
  const raw = value as Partial<CreatorSharedArticleCheckpoint> | null;
  const draft = readDraft(raw?.draft, 'csdn');
  if (!draft || !raw || typeof raw.content !== 'string' || typeof raw.modelLabel !== 'string' ||
      (raw.modeUsed !== 'llm' && raw.modeUsed !== 'structured-local')) return null;
  return {
    draft, content: raw.content, modeUsed: raw.modeUsed, modelLabel: raw.modelLabel,
    ...(typeof raw.notice === 'string' ? { notice: raw.notice } : {})
  };
}

function readCheckpoint(value: unknown): CreatorSessionCheckpoint | null {
  const cp = value as CreatorSessionCheckpoint | null;
  const snap = cp?.snapshot;
  if (!snap || typeof snap.requestId !== 'string' || typeof snap.createdAt !== 'string' ||
      !Array.isArray(snap.platformIds) || !snap.results || typeof snap.results !== 'object') return null;
  const form = normalizeComposerDraft({ instruction: snap.instruction, platformIds: snap.platformIds, materialIds: snap.materialIds });
  const platformIds = form.platformIds ?? [];
  if (!platformIds.length || !snap.requestId) return null;
  const results: CreatorSessionCheckpoint['snapshot']['results'] = {};
  for (const id of platformIds) {
    const result = snap.results[id];
    if (!result || !['pending','running','succeeded','unchanged','failed','aborted','stale'].includes(result.status)) continue;
    // Persistent drafts are already stored with the project; this is metadata only.
    const entry: CreatorPlatformResult = {
      status: result.status, requestId: snap.requestId, platformId: id,
      platformEpoch: Number.isSafeInteger(result.platformEpoch) && result.platformEpoch >= 0 ? result.platformEpoch : 0,
      startedAt: typeof result.startedAt === 'string' ? result.startedAt : snap.createdAt,
      ...(typeof result.finishedAt === 'string' ? { finishedAt: result.finishedAt } : {}),
      ...(typeof result.latencyMs === 'number' && Number.isFinite(result.latencyMs) ? { latencyMs: result.latencyMs } : {}),
      ...(typeof result.modelLabel === 'string' ? { modelLabel: result.modelLabel.slice(0, 200) } : {}),
      ...(result.modeUsed === 'llm' || result.modeUsed === 'structured-local' ? { modeUsed: result.modeUsed } : {}),
      ...(typeof result.error?.message === 'string' ? { error: {
        code: result.error.code, message: result.error.message.slice(0, 500), retryable: result.error.retryable === true
      } } : {}),
      ...(result.factCheck && typeof result.factCheck === 'object' ? { factCheck: {
        platformId: id,
        extractedCommands: boundedStrings(result.factCheck.extractedCommands),
        extractedVersions: boundedStrings(result.factCheck.extractedVersions),
        extractedConstraints: boundedStrings(result.factCheck.extractedConstraints),
        missingCommands: boundedStrings(result.factCheck.missingCommands),
        missingVersions: boundedStrings(result.factCheck.missingVersions),
        items: []
      } } : {}),
      ...(result.conflictWithManualEdit ? { conflictWithManualEdit: true } : {})
    };
    results[id] = entry;
  }
  const scope = cp?.rewriteScope;
  const pendingCandidates = readPending(cp?.pendingCandidates);
  const sharedArticle = snap.workspaceWorkflow ? readSharedArticle(cp?.sharedArticle) : null;
  return {
    snapshot: { requestId: snap.requestId, createdAt: snap.createdAt,
      finishedAt: typeof snap.finishedAt === 'string' ? snap.finishedAt : null,
      ...(snap.workspaceWorkflow === true ? { workspaceWorkflow: true } : {}),
      instruction: form.instruction, materialIds: form.materialIds, platformIds, results },
    ...(Object.keys(pendingCandidates).length ? { pendingCandidates } : {}),
    ...(sharedArticle ? { sharedArticle } : {}),
    ...(scope && KNOWN_PLATFORM_IDS.includes(scope.platform) &&
      (scope.paragraphIndex === null || (Number.isInteger(scope.paragraphIndex) && scope.paragraphIndex >= 0))
      ? { rewriteScope: { platform: scope.platform, paragraphIndex: scope.paragraphIndex } } : {})
  };
}

export class CreatorSessionStore {
  private file: string;
  private serialized = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private state = { open: false, draft: normalizeComposerDraft(null), lastRun: null as CreatorSessionCheckpoint | null };

  constructor(directory: string) {
    this.file = path.join(directory, 'creator-session.json');
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved?.version === 1) {
        this.state = { open: saved.open === true, draft: normalizeComposerDraft(saved.draft), lastRun: readCheckpoint(saved.lastRun) };
      }
    } catch { /* A missing/malformed optional session does not block the project. */ }
    this.serialized = this.serialize();
  }

  get open() { return this.state.open; }
  get draft() { return structuredClone(this.state.draft); }
  get lastRun() { return structuredClone(this.state.lastRun); }
  setOpen(open: boolean) { this.state.open = open; this.flush(); }
  setDraft(draft: CreatorComposerDraft) { this.state.draft = normalizeComposerDraft(draft); this.flush(); }
  /** Candidate creation/removal is flushed synchronously; false means it is not durable. */
  setRun(lastRun: CreatorSessionCheckpoint): boolean {
    const before = this.state.lastRun?.pendingCandidates;
    this.state.lastRun = readCheckpoint(lastRun);
    const after = this.state.lastRun?.pendingCandidates;
    // While there is a candidate, also retry an earlier failed transaction instead of
    // reporting a candidate as durable merely because unrelated runtime state changed.
    if (before || after) return this.flush();
    this.schedule();
    return true;
  }
  private serialize() { return JSON.stringify({ version: 1, ...this.state }); }
  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 160);
    this.timer.unref();
  }
  flush(): boolean {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const next = this.serialize();
    if (next === this.serialized) return true;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = this.file + '.tmp-' + process.pid;
      fs.writeFileSync(temp, next, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temp, this.file);
      this.serialized = next;
      return true;
    } catch { return false; /* Keep in-memory controls usable when the drive cannot be written. */ }
  }
}
