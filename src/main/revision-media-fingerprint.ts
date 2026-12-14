import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { DraftRevisionMedia, RevisionMediaFingerprint } from '../shared/types';

const EXACT_LIMIT = 256 * 1024;
const SAMPLE_CHUNK = 48 * 1024;
type Stamp = Omit<RevisionMediaFingerprint, 'kind' | 'id'>;

function fingerprint(source: string): Stamp | undefined {
  let fd: number | undefined;
  try {
    if (!path.isAbsolute(source) || !fs.statSync(source).isFile()) return undefined;
    fd = fs.openSync(source, 'r');
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.size <= 0 || !Number.isSafeInteger(before.size)) return undefined;
    const hash = createHash('sha256');
    const sampled = before.size > EXACT_LIMIT;
    const size = sampled ? SAMPLE_CHUNK : before.size;
    const positions = sampled ? [0, Math.floor((before.size - size) / 2), before.size - size] : [0];
    const chunk = Buffer.alloc(size);
    for (const position of positions) {
      let copied = 0;
      while (copied < size) {
        const read = fs.readSync(fd, chunk, copied, size - copied, position + copied);
        if (!read) return undefined;
        copied += read;
      }
      hash.update(chunk);
    }
    const after = fs.fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) return undefined;
    return { sizeBytes: before.size, sha256: hash.digest('hex'), mode: sampled ? 'sampled' : 'full',
      ...(sampled ? { mtimeMs: before.mtimeMs } : {}) };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* no source mutation */ } }
  }
}

export function fingerprintRevisionMedia(media: DraftRevisionMedia): DraftRevisionMedia {
  const byPath = new Map<string, Stamp | undefined>();
  const stamps: RevisionMediaFingerprint[] = [];
  const add = (kind: RevisionMediaFingerprint['kind'], id: string, source: string | null) => {
    if (!source) return;
    if (!byPath.has(source)) byPath.set(source, fingerprint(source));
    const stamp = byPath.get(source);
    if (stamp) stamps.push({ kind, id, ...stamp });
  };
  for (const image of media.images) add('image', image.id, image.path);
  for (const note of media.notes) if (note.kind === 'video') add('video', note.id, note.sourcePath);
  return stamps.length ? { ...media, fingerprints: stamps } : media;
}

export function revisionFingerprintMatches(source: string, expected: RevisionMediaFingerprint): boolean {
  const actual = fingerprint(source);
  return !!actual && actual.sizeBytes === expected.sizeBytes && actual.sha256 === expected.sha256 &&
    actual.mode === expected.mode && (expected.mode === 'full' || actual.mtimeMs === expected.mtimeMs);
}
