import { KNOWN_PLATFORM_IDS, type MaterialNote, type ProjectDocumentV3 } from './creator-contract';
import { getRevisionDraft } from './review-history';
import type { DraftRevision, DraftRevisionMedia, ImageAsset, PlatformDraft, PlatformId, RevisionMediaFingerprint, RevisionMediaRecovery } from './types';

type Drafts = Partial<Record<PlatformId, PlatformDraft>>;
type ProjectMedia = Pick<ProjectDocumentV3, 'material' | 'notes'>;

function refs(drafts: Drafts) {
  const images = new Set<string>();
  const videos = new Set<string>();
  for (const draft of Object.values(drafts)) {
    if (!draft) continue;
    for (const id of draft.imageIds) images.add(id);
    if (draft.coverAssetId) images.add(draft.coverAssetId);
    if (draft.videoAssetId) videos.add(draft.videoAssetId);
  }
  return { images, videos };
}

/** Snapshot only referenced metadata, never embed local preview bytes or the source files. */
export function collectRevisionMedia(project: ProjectMedia, drafts: Drafts): DraftRevisionMedia | undefined {
  const used = refs(drafts);
  const images = project.material.images.filter(asset => used.images.has(asset.id))
    .map(({ previewDataUrl: _omit, ...asset }) => ({ ...asset }));
  const notes = project.notes.filter(note =>
    (note.kind === 'video' && used.videos.has(note.id)) ||
    (note.kind === 'image' && !!note.imageAssetId && used.images.has(note.imageAssetId)))
    .map(note => structuredClone(note));
  return images.length || notes.length ? { images, notes } : undefined;
}

/** Backfill still-known metadata when deleting a note referenced by a pre-upgrade revision. */
export function archiveDeletedNoteInRevisions(project: ProjectDocumentV3, note: MaterialNote): DraftRevision[] {
  if (note.kind !== 'video' && !(note.kind === 'image' && note.imageAssetId)) return project.revisions;
  return project.revisions.map(revision => {
    if (revision.media?.notes.some(item => item.id === note.id)) return revision;
    const matches = KNOWN_PLATFORM_IDS.some(platform => {
      const draft = getRevisionDraft(revision, platform);
      return !!draft && (note.kind === 'video' ? draft.videoAssetId === note.id :
        draft.coverAssetId === note.imageAssetId || draft.imageIds.includes(note.imageAssetId!));
    });
    if (!matches) return revision;
    const images = [...(revision.media?.images ?? [])];
    if (note.kind === 'image' && !images.some(item => item.id === note.imageAssetId)) {
      const image = project.material.images.find(item => item.id === note.imageAssetId);
      if (image) {
        const { previewDataUrl: _omit, ...metadata } = image;
        images.push(metadata);
      }
    }
    return { ...revision, media: { ...revision.media, images, notes: [...(revision.media?.notes ?? []), structuredClone(note)] } };
  });
}

function sourceKey(path: string | null | undefined): string {
  if (!path) return '';
  // Case-insensitive drive/UNC paths; retain case for native case-sensitive paths.
  return /^[a-z]:[/\\]|^\\\\/i.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path;
}

function recoveryId<T extends { id: string }>(
  entries: readonly T[], originalId: string, isThisCopy: (entry: T) => boolean
): { id: string; reused: boolean } {
  for (let i = 1; ; i++) {
    const id = originalId + '_restored_' + i;
    const existing = entries.find(entry => entry.id === id);
    if (!existing) return { id, reused: false };
    if (isThisCopy(existing)) return { id, reused: true };
  }
}

export function recoverRevisionMedia(
  project: ProjectDocumentV3,
  revision: DraftRevision,
  targets: readonly PlatformId[],
  drafts: Record<PlatformId, PlatformDraft>,
  canRead: (source: string) => boolean,
  matchesFingerprint?: (source: string, fingerprint: RevisionMediaFingerprint) => boolean
): { images: ImageAsset[]; notes: MaterialNote[]; drafts: typeof drafts; report: RevisionMediaRecovery } {
  const images = [...project.material.images];
  const notes = [...project.notes];
  const report: RevisionMediaRecovery = { restoredAssetCount: 0, restoredNoteCount: 0, missing: [] };
  const readable = (source: string | null | undefined) => !!source && canRead(source);
  const changed = (kind: RevisionMediaFingerprint['kind'], id: string, source?: string | null) => {
    if (!matchesFingerprint || !source || !readable(source)) return false;
    const expected = revision.media?.fingerprints?.find(item => item.kind === kind && item.id === id);
    return !!expected && !matchesFingerprint(source, expected);
  };
  const imageIds = new Map<string, string>();
  const videoIds = new Map<string, string>();
  const targetDrafts = Object.fromEntries(targets.map(platform => [platform, drafts[platform]])) as Drafts;
  const used = refs(targetDrafts);
  const imageUsers = (id: string) => targets.filter(platform =>
    drafts[platform].coverAssetId === id || drafts[platform].imageIds.includes(id));

  function addMissing(kind: RevisionMediaRecovery['missing'][number]['kind'], id: string, name: string,
    platformIds: PlatformId[], source: string | undefined | null, conflicting: boolean, changedSource = false) {
    if (platformIds.length) report.missing.push({ kind, id, name: name || id, platformIds,
      reason: changedSource ? 'file_changed' : conflicting ? 'conflicting_source' : source ? 'file_missing' : 'metadata_missing' });
  }

  // Never replace an asset or note another current draft could still be using. If
  // the ID was reused or relinked, give the readable historical source its own ID.
  for (const id of used.images) {
    const live = images.find(asset => asset.id === id);
    const historical = revision.media?.images.find(asset => asset.id === id);
    const conflict = !!(live && historical?.path && sourceKey(live.path) !== sourceKey(historical.path));
    const changedSource = changed('image', id, historical?.path || live?.path);
    if (!conflict && !changedSource && readable(live?.path)) {
      imageIds.set(id, id);
      continue;
    }
    if (!historical || changedSource || !readable(historical.path)) {
      const name = historical?.name || live?.name || id;
      const source = historical?.path || live?.path;
      const detached = conflict || (changedSource && !!live);
      const unresolvedId = detached ? recoveryId(images, id, () => false).id : id;
      addMissing('image', unresolvedId, name, targets.filter(platform => drafts[platform].imageIds.includes(id)), source, conflict, changedSource);
      addMissing('cover', unresolvedId, name, targets.filter(platform => drafts[platform].coverAssetId === id), source, conflict, changedSource);
      if (detached) imageIds.set(id, unresolvedId);
      continue;
    }
    const recovered = live ? recoveryId(images, id, entry => sourceKey(entry.path) === sourceKey(historical.path))
      : { id, reused: false };
    if (!recovered.reused) {
      images.push({ ...historical, id: recovered.id });
      report.restoredAssetCount++;
    }
    imageIds.set(id, recovered.id);
  }

  for (const id of used.videos) {
    const collision = notes.find(note => note.id === id);
    const live = collision?.kind === 'video' ? collision : undefined;
    const historical = revision.media?.notes.find(note => note.kind === 'video' && note.id === id);
    const conflict = !!(collision && (!live || (historical?.sourcePath &&
      sourceKey(live.sourcePath) !== sourceKey(historical.sourcePath))));
    const changedSource = changed('video', id, historical?.sourcePath || live?.sourcePath);
    if (!conflict && !changedSource && readable(live?.sourcePath)) {
      videoIds.set(id, id);
      continue;
    }
    const users = targets.filter(platform => drafts[platform].videoAssetId === id);
    if (!historical || changedSource || !readable(historical.sourcePath)) {
      const detached = conflict || (changedSource && !!collision);
      const unresolvedId = detached ? recoveryId(notes, id, () => false).id : id;
      addMissing('video', unresolvedId, historical?.title || live?.title || id, users,
        historical?.sourcePath || live?.sourcePath, conflict, changedSource);
      if (detached) videoIds.set(id, unresolvedId);
      continue;
    }
    const recovered = collision ? recoveryId(notes, id, entry => entry.kind === 'video' &&
      sourceKey(entry.sourcePath) === sourceKey(historical.sourcePath)) : { id, reused: false };
    if (!recovered.reused) {
      notes.push({ ...historical, id: recovered.id, placement: { kind:'tray' }, canvasPosition: null,
        boundPlatformIds: historical.boundPlatformIds.filter(platform => users.includes(platform)) });
      report.restoredNoteCount++;
    }
    videoIds.set(id, recovered.id);
  }

  for (const note of revision.media?.notes ?? []) {
    if (note.kind !== 'image' || !note.imageAssetId) continue;
    const id = imageIds.get(note.imageAssetId);
    if (!id || !images.some(asset => asset.id === id) || !readable(images.find(asset => asset.id === id)?.path)) continue;
    const collision = notes.find(entry => entry.id === note.id);
    if (collision?.kind === 'image' && collision.imageAssetId === id) continue;
    const recovered = collision ? recoveryId(notes, note.id, entry => entry.kind === 'image' &&
      entry.imageAssetId === id) : { id: note.id, reused: false };
    if (recovered.reused) continue;
    const users = imageUsers(note.imageAssetId);
    notes.push({ ...note, id: recovered.id, imageAssetId: id, sourcePath: images.find(asset => asset.id === id)?.path ?? null,
      placement: { kind:'tray' }, canvasPosition: null,
      boundPlatformIds: note.boundPlatformIds.filter(platform => users.includes(platform)) });
    report.restoredNoteCount++;
  }

  for (const platform of targets) {
    const draft = drafts[platform];
    drafts[platform] = {
      ...draft,
      imageIds: draft.imageIds.map(id => imageIds.get(id) ?? id),
      ...(draft.coverAssetId ? { coverAssetId: imageIds.get(draft.coverAssetId) ?? draft.coverAssetId } : {}),
      ...(draft.videoAssetId ? { videoAssetId: videoIds.get(draft.videoAssetId) ?? draft.videoAssetId } : {})
    };
  }

  return { images, notes, drafts, report };
}
