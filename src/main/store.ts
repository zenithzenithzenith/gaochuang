import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nativeImage } from 'electron';
import type { ImageAsset, ProjectDocument } from '../shared/types';
import {
  createDefaultProjectV2,
  createEmptyDraft,
  formatLocalTimestamp
} from '../shared/project-migration';
import {
  createDefaultSettings,
  ProjectDiskStore,
  type ProjectLoadMeta,
  type RestoreRevisionResult,
  type SaveProjectResult
} from './project-disk-store';

export {
  createDefaultSettings,
  createEmptyDraft,
  formatLocalTimestamp,
  type ProjectLoadMeta,
  type RestoreRevisionResult,
  type SaveProjectResult
};

export function createDefaultProject(projectFilePath: string): ProjectDocument {
  return createDefaultProjectV2(projectFilePath);
}

export function buildImageAsset(filePath: string): ImageAsset | null {
  try {
    const resolved = path.resolve(filePath);
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size <= 0) return null;

    const img = nativeImage.createFromPath(resolved);
    const size = img.isEmpty() ? { width: 0, height: 0 } : img.getSize();
    let previewDataUrl: string | undefined;
    if (!img.isEmpty()) {
      const thumb = size.width > 360 ? img.resize({ width: 360, quality: 'good' }) : img;
      previewDataUrl = thumb.toDataURL();
    }

    const hash = crypto
      .createHash('sha1')
      .update(`${resolved}:${stat.mtimeMs}:${stat.size}`)
      .digest('hex')
      .slice(0, 12);
    return {
      id: `img_${hash}`,
      name: path.basename(resolved),
      path: resolved,
      sizeBytes: stat.size,
      width: size.width || undefined,
      height: size.height || undefined,
      previewDataUrl
    };
  } catch {
    return null;
  }
}

export function hydrateImagePreviews(project: ProjectDocument): ProjectDocument {
  const hydratedImages: ImageAsset[] = [];
  for (const img of project.material.images || []) {
    if (img.path && fs.existsSync(img.path)) {
      const fresh = buildImageAsset(img.path);
      if (fresh) {
        hydratedImages.push({ ...fresh, id: img.id || fresh.id });
        continue;
      }
    }
    hydratedImages.push(img);
  }
  return {
    ...project,
    material: {
      ...project.material,
      images: hydratedImages
    }
  };
}

export class LocalStore extends ProjectDiskStore {
  constructor(baseDir: string) {
    super(baseDir, { hydrateImages: hydrateImagePreviews });
  }
}
