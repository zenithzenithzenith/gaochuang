import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Minimal valid ISO-BMFF MP4 ftyp header (enough for offline upload/export tests). */
const MINIMAL_MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // size=24, 'ftyp'
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, // 'isom', minor=512
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31, // 'isom', 'mp41'
  0x00, 0x00, 0x00, 0x08, 0x66, 0x72, 0x65, 0x65  // size=8, 'free'
]);

/** Valid 1x1 transparent PNG. */
const MINIMAL_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

export function createTempVideoFixtures(prefix = 'gaochuang-video-fixture-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const videoPath = path.join(dir, 'demo-release.mp4');
  const coverPath = path.join(dir, 'demo-cover.png');
  fs.writeFileSync(videoPath, MINIMAL_MP4_BYTES);
  fs.writeFileSync(coverPath, MINIMAL_PNG_BYTES);
  return {
    dir,
    videoPath,
    coverPath,
    videoSizeBytes: MINIMAL_MP4_BYTES.length,
    coverSizeBytes: MINIMAL_PNG_BYTES.length,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}
