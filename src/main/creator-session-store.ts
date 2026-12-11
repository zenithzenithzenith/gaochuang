import fs from 'node:fs';
import path from 'node:path';
import { normalizeComposerDraft, type CreatorComposerDraft, type CreatorSessionCheckpoint } from '../shared/creator-session';
import { KNOWN_PLATFORM_IDS, type CreatorPlatformResult } from '../shared/creator-contract';

function boundedStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 100).map((v) => v.slice(0, 500)) : [];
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
  return {
    snapshot: { requestId: snap.requestId, createdAt: snap.createdAt,
      finishedAt: typeof snap.finishedAt === 'string' ? snap.finishedAt : null,
      instruction: form.instruction, materialIds: form.materialIds, platformIds, results },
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
  setRun(lastRun: CreatorSessionCheckpoint) { this.state.lastRun = readCheckpoint(lastRun); this.schedule(); }
  private serialize() { return JSON.stringify({ version: 1, ...this.state }); }
  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 160);
    this.timer.unref();
  }
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const next = this.serialize();
    if (next === this.serialized) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = this.file + '.tmp-' + process.pid;
      fs.writeFileSync(temp, next, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temp, this.file);
      this.serialized = next;
    } catch { /* Keep in-memory controls usable when the drive cannot be written. */ }
  }
}
