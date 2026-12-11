import type { DraftRevision, PlatformDraft, PlatformId } from './types';

export function getRevisionDraft(revision: DraftRevision | null, platform: PlatformId | null): PlatformDraft | null {
  if (!revision || !platform) return null;
  if (revision.drafts?.[platform]) return revision.drafts[platform] ?? null;
  if (platform === 'xhs') return revision.xhs ?? null;
  if (platform === 'csdn') return revision.csdn ?? null;
  return null;
}

export function getHistoryForPlatform(revisions: DraftRevision[], platform: PlatformId | null): DraftRevision[] {
  if (!platform) return [];
  return revisions.filter((revision) =>
    (revision.platform === platform || revision.platform === 'all' ||
      (revision.platform === 'both' && (platform === 'xhs' || platform === 'csdn'))) &&
    getRevisionDraft(revision, platform) !== null
  );
}

export function compareRevisionContent(snapshot: PlatformDraft | null, current: PlatformDraft | null) {
  if (!snapshot || !current) return null;
  const sameArray = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index]);
  const normalizeBody = (value: string) => value.replace(/\r\n/g, '\n');
  const title = snapshot.title !== current.title;
  const body = normalizeBody(snapshot.body) !== normalizeBody(current.body);
  const topics = !sameArray(snapshot.topics, current.topics);
  const media = !sameArray(snapshot.imageIds, current.imageIds) ||
    (snapshot.videoAssetId ?? null) !== (current.videoAssetId ?? null) ||
    (snapshot.coverAssetId ?? null) !== (current.coverAssetId ?? null);
  const links = (snapshot.canonicalUrl ?? null) !== (current.canonicalUrl ?? null) ||
    (snapshot.coverImageUrl ?? null) !== (current.coverImageUrl ?? null);
  return { title, body, topics, media, links, identical: !title && !body && !topics && !media && !links };
}

export function formatRevisionTime(value: string | null | undefined): string {
  if (!value) return '—';
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(value)) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) {
      const pad = (part: number) => String(part).padStart(2, '0');
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
        pad(date.getHours()) + ':' + pad(date.getMinutes());
    }
  }
  return value.replace('T', ' ').slice(0, 16);
}
