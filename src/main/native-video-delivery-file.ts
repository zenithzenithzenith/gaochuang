import { createHash } from 'node:crypto';
import fs from 'node:fs';

/** Do not accept matching paths and timestamps as proof of equal bytes. */
export async function hashNativeDeliveryFile(file: string | null): Promise<string | null> {
  if (!file) return null;
  const statKey = async () => {
    const stat = await fs.promises.stat(file, { bigint: true });
    if (!stat.isFile()) throw new Error('not a file');
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  };
  try {
    const start = await statKey();
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return start === await statKey() ? hash.digest('hex') : null;
  } catch {
    return null;
  }
}
