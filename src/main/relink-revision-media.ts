import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isPlatformId, type MaterialNote, type ProjectDocumentV3 } from '../shared/creator-contract';
import { formatLocalTimestamp } from '../shared/project-migration';
import type { ImageAsset, PlatformDraft, RevisionMediaRecovery } from '../shared/types';

export type RevisionRelinkItem = Pick<RevisionMediaRecovery['missing'][number], 'kind' | 'id' | 'platformIds'>;
export interface RevisionRelinkResult {
  project: ProjectDocumentV3;
  /** Newly created owned copy. Caller may remove it if the project save fails. */
  createdFilePath: string;
  replacementId: string;
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv']);

function attachedId(draft: PlatformDraft, item: RevisionRelinkItem) {
  if (item.kind === 'video') return draft.videoAssetId;
  if (item.kind === 'cover') return draft.coverAssetId;
  return draft.imageIds.includes(item.id) ? item.id : null;
}

function isReadableFile(source: string | null | undefined): boolean {
  try {
    if (!source || !path.isAbsolute(source) || !fs.statSync(source).isFile()) return false;
    fs.accessSync(source, fs.constants.R_OK);
    return true;
  } catch { return false; }
}

/** Validate against the current draft(s), never trust a stale restore notification. */
export function assertRevisionRelinkTarget(project: ProjectDocumentV3, item: RevisionRelinkItem): void {
  if (!item || !['image', 'cover', 'video'].includes(item.kind) ||
      typeof item.id !== 'string' || !item.id.trim() || item.id.length > 1024 ||
      !Array.isArray(item.platformIds) || !item.platformIds.length ||
      !item.platformIds.every(isPlatformId)) {
    throw new Error('重新绑定目标无效，请重新恢复或检查当前草稿。');
  }
  for (const platform of item.platformIds) {
    if (!project.drafts[platform] || attachedId(project.drafts[platform], item) !== item.id) {
      throw new Error('有平台稿件已修改，原失联素材不再是当前绑定，未更改任何稿件。');
    }
  }
  const existingPath = item.kind === 'video'
    ? project.notes.find(note => note.id === item.id && note.kind === 'video')?.sourcePath
    : project.material.images.find(image => image.id === item.id)?.path;
  if (isReadableFile(existingPath)) {
    throw new Error('素材原文件已经可用，不需要重新绑定。');
  }
}

function matchesHeader(extension: string, bytes: Buffer): boolean {
  if (extension === '.png') return bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (extension === '.jpg' || extension === '.jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (extension === '.webp') return bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP';
  if (extension === '.gif') return ['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6));
  if (extension === '.webm' || extension === '.mkv') return bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]));
  const firstBox = bytes.toString('ascii',4,8);
  return firstBox === 'ftyp' || (extension === '.mov' && ['moov','mdat','wide','free'].includes(firstBox));
}

/** Copy a replacement into the owned media directory and prepare the project, without saving it. */
export async function relinkRevisionMedia(
  project: ProjectDocumentV3,
  item: RevisionRelinkItem,
  selectedPath: string,
  ownedAssetsDir: string
): Promise<RevisionRelinkResult> {
  assertRevisionRelinkTarget(project, item);
  if (typeof selectedPath !== 'string' || !path.isAbsolute(selectedPath)) {
    throw new Error('没有选中有效的本地文件。');
  }
  const isVideo = item.kind === 'video';
  const extension = path.extname(selectedPath).toLowerCase();
  if (!(isVideo ? VIDEO_EXT : IMAGE_EXT).has(extension)) {
    throw new Error(isVideo ? '请选择支持的视频文件（MP4、WebM、MOV、M4V 或 MKV）。' :
      '请选择支持的图片文件（PNG、JPEG、WebP 或 GIF）。');
  }

  let sizeBytes: number;
  const header = Buffer.alloc(32);
  const chosen = await fs.promises.open(selectedPath,'r').catch(() => {
    throw new Error('选中的文件不存在或不可读取。');
  });
  try {
    const info = await chosen.stat();
    if (!info.isFile() || info.size < 8) throw new Error('选中的文件不是有效的素材文件。');
    sizeBytes = info.size;
    await chosen.read(header,0,header.length,0);
    if (!matchesHeader(extension, header)) throw new Error('选中文件的内容与扩展名不符。');
  } finally {
    await chosen.close();
  }

  const dir = path.join(path.resolve(ownedAssetsDir), isVideo ? 'videos' : 'images');
  const id = (isVideo ? 'video_' : 'image_') + randomUUID();
  const filePath = path.join(dir, id + extension);
  await fs.promises.mkdir(dir,{recursive:true});
  await fs.promises.copyFile(selectedPath,filePath,fs.constants.COPYFILE_EXCL);
  try {
    // Keep only the exact copy created for this request. Detect a file changed by
    // another app while it was being copied instead of using stale byte counts.
    const copied = await fs.promises.open(filePath,'r');
    try {
      const copiedInfo = await copied.stat();
      const copiedHeader = Buffer.alloc(header.length);
      await copied.read(copiedHeader,0,copiedHeader.length,0);
      if (copiedInfo.size !== sizeBytes || !copiedHeader.equals(header)) {
        throw new Error('原文件在复制期间发生变化，请重新选择。');
      }
    } finally {
      await copied.close();
    }

    const now = formatLocalTimestamp();
    const filename = path.basename(selectedPath);
    const note: MaterialNote = {
      id: isVideo ? id : 'note_' + randomUUID(), kind: isVideo ? 'video' : 'image',
      title: filename, content: '', sourcePath: filePath,
      ...(isVideo ? {} : { imageAssetId: id }),
      placement: { kind:'tray' }, canvasPosition: null, boundPlatformIds: [],
      createdAt: now, updatedAt: now
    };
    const image: ImageAsset | undefined = isVideo ? undefined : {
      id, name: filename, path: filePath, sizeBytes,
      ...(extension === '.png' && header.readUInt32BE(16) > 0 && header.readUInt32BE(20) > 0
        ? { width:header.readUInt32BE(16), height:header.readUInt32BE(20) } : {})
    };
    const drafts = { ...project.drafts };
    for (const platform of new Set(item.platformIds)) {
      const draft = drafts[platform];
      drafts[platform] = {
        ...draft, updatedAt: now,
        ...(item.kind === 'video' ? { videoAssetId:id } : item.kind === 'cover' ? { coverAssetId:id } :
          { imageIds: draft.imageIds.map(value => value === item.id ? id : value) })
      };
    }
    return {
      project: { ...project, drafts, notes:[...project.notes,note],
        ...(image ? { material:{...project.material,images:[...project.material.images,image]} } : {}) },
      createdFilePath:filePath,
      replacementId:id
    };
  } catch (error) {
    await fs.promises.unlink(filePath).catch(() => undefined);
    throw error;
  }
}
