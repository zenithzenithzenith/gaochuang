import fs from 'node:fs';
import path from 'node:path';
import type { PublishBundleMissingAsset } from '../../shared/video-adapters';

const reservedWindowsName = /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(?:$|\.)/i;

function cleanSegment(raw: string, fallback: string): string {
  const value = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64)
    .replace(/^[. ]+|[. ]+$/g, '');
  return !value ? fallback : reservedWindowsName.test(value) ? '_' + value : value;
}

function timestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return '' + date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
    pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
}

/** mkdtemp uses an exclusive OS directory creation; concurrent/same-title exports never share files. */
export async function createPublishBundleDirectory(rootDir: string, platform: string, title: string): Promise<string> {
  const root = path.resolve(rootDir);
  await fs.promises.mkdir(root, { recursive: true });
  const stem = [platform, timestamp(), cleanSegment(title || '', 'untitled')].join('-');
  return fs.promises.mkdtemp(path.join(root, stem + '-'));
}

export function createBundleNameAllocator(fixedNames: string[] = []): (stem: string, ext: string) => string {
  const key = (name: string) => name.normalize('NFC').toLowerCase();
  const names = new Set(fixedNames.map(key));
  return (stem, ext) => {
    let name = stem + ext;
    let serial = 1;
    while (names.has(key(name))) {
      name = stem + '-' + ++serial + ext;
    }
    names.add(key(name));
    return name;
  };
}

type CopyInput = {
  kind: PublishBundleMissingAsset['kind'];
  id?: string | null;
  name?: string | null;
  source?: string | null;
};

export async function copyPublishBundleAsset(
  asset: CopyInput,
  bundleDirectory: string,
  allocateName: (stem: string, ext: string) => string
): Promise<{ name: string; filePath: string } | PublishBundleMissingAsset> {
  const fallback = asset.kind === 'image' ? '图片' : asset.kind === 'video' ? '视频' : '封面';
  const rawName = path.basename(asset.name || asset.source || fallback);
  const wantedName = cleanSegment(rawName, fallback);
  const missing = (reason: PublishBundleMissingAsset['reason']): PublishBundleMissingAsset => ({
    kind: asset.kind,
    id: asset.id ?? null,
    name: asset.name || asset.source ? wantedName : null,
    reason
  });
  if (!asset.source) return missing('unlinked');
  try {
    const stat = await fs.promises.stat(asset.source);
    if (!stat.isFile() || stat.size === 0) return missing('invalid_file');
  } catch (error) {
    return missing((error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'not_found' : 'unreadable');
  }

  const candidateExt = path.extname(asset.source);
  const ext = /^\.[a-z0-9]{1,12}$/i.test(candidateExt) ? candidateExt : '';
  const stem = cleanSegment(ext && wantedName.toLowerCase().endsWith(ext.toLowerCase())
    ? wantedName.slice(0, -ext.length) : wantedName, fallback);
  const name = allocateName(stem, ext);
  const filePath = path.join(bundleDirectory, name);
  try {
    await fs.promises.mkdir(bundleDirectory, { recursive: true });
    await fs.promises.copyFile(asset.source, filePath, fs.constants.COPYFILE_EXCL);
    return { name, filePath };
  } catch (error) {
    return missing((error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'not_found' : 'copy_failed');
  }
}

export function describeMissingPublishAssets(items: PublishBundleMissingAsset[]): string {
  const kinds = { image: '图片', video: '视频', cover: '封面' };
  const labels = { unlinked: '未找到素材绑定', not_found: '原文件不存在', invalid_file: '文件无效或为空',
    unreadable: '无法读取', copy_failed: '复制失败' };
  const detail = items.slice(0, 3).map(item =>
    kinds[item.kind] + (item.name ? '「' + item.name + '」' : item.id ? '「' + item.id + '」' : '') +
    '（' + labels[item.reason] + '）');
  return '缺少 ' + items.length + ' 项素材：' + detail.join('、') + (items.length > 3 ? '，其余详见清单' : '');
}
