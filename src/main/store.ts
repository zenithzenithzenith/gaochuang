import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nativeImage } from 'electron';
import type {
  AgentSettings,
  DraftRevision,
  ImageAsset,
  PlatformDraft,
  PlatformId,
  ProjectDocument
} from '../shared/types';

export function formatLocalTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function createEmptyDraft(platform: PlatformId): PlatformDraft {
  return {
    platform,
    title: '',
    body: '',
    topics: platform === 'xhs' ? ['独立开发', '效率工具'] : [],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: '手工编辑'
  };
}

export function createDefaultProject(projectFilePath: string): ProjectDocument {
  return {
    version: 1,
    projectName: '默认发布项目',
    material: {
      title: '',
      sourcePath: null,
      content: '',
      importedAt: null,
      images: []
    },
    drafts: {
      xhs: createEmptyDraft('xhs'),
      csdn: createEmptyDraft('csdn')
    },
    revisions: [],
    status: {
      localSavedAt: null,
      localFilePath: projectFilePath,
      xhsFilledAt: null,
      xhsFillSummary: '',
      xhsDraftVerifiedAt: null,
      xhsDraftId: null,
      xhsVerifyMethod: 'none',
      xhsBannerObserved: false,
      xhsBannerText: '',
      csdnFilledAt: null,
      csdnFillSummary: '',
      csdnDraftVerifiedAt: null,
      csdnDraftUrl: null,
      csdnVerifyMethod: 'none'
    }
  };
}

export function createDefaultSettings(): AgentSettings {
  return {
    mode: 'auto',
    provider: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini'
  };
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

    const hash = crypto.createHash('sha1').update(`${resolved}:${stat.mtimeMs}:${stat.size}`).digest('hex').slice(0, 12);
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

export class LocalStore {
  readonly projectFilePath: string;
  readonly settingsFilePath: string;

  constructor(baseDir: string) {
    fs.mkdirSync(baseDir, { recursive: true });
    this.projectFilePath = path.join(baseDir, 'project-workspace.json');
    this.settingsFilePath = path.join(baseDir, 'agent-settings.json');
  }

  loadProject(): ProjectDocument {
    const fallback = createDefaultProject(this.projectFilePath);
    try {
      if (!fs.existsSync(this.projectFilePath)) {
        return fallback;
      }
      const raw = fs.readFileSync(this.projectFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ProjectDocument>;
      const merged: ProjectDocument = {
        ...fallback,
        ...parsed,
        material: {
          ...fallback.material,
          ...(parsed.material || {})
        },
        drafts: {
          xhs: { ...fallback.drafts.xhs, ...(parsed.drafts?.xhs || {}), platform: 'xhs' },
          csdn: { ...fallback.drafts.csdn, ...(parsed.drafts?.csdn || {}), platform: 'csdn' }
        },
        revisions: Array.isArray(parsed.revisions) ? parsed.revisions : [],
        status: {
          ...fallback.status,
          ...(parsed.status || {}),
          localFilePath: this.projectFilePath
        }
      };
      return hydrateImagePreviews(merged);
    } catch {
      return fallback;
    }
  }

  saveProject(
    project: ProjectDocument,
    revisionReason?: string,
    revisionPlatform: PlatformId | 'both' = 'both'
  ): { savedAt: string; project: ProjectDocument } {
    const savedAt = formatLocalTimestamp();
    const revisions: DraftRevision[] = Array.isArray(project.revisions) ? [...project.revisions] : [];

    if (revisionReason && revisionReason.trim()) {
      const snap: DraftRevision = {
        id: `rev_${Date.now().toString(36)}`,
        createdAt: savedAt,
        reason: revisionReason.trim(),
        platform: revisionPlatform,
        xhs: structuredClone(project.drafts.xhs),
        csdn: structuredClone(project.drafts.csdn)
      };
      revisions.unshift(snap);
      if (revisions.length > 25) {
        revisions.length = 25;
      }
    }

    const updated: ProjectDocument = {
      ...project,
      revisions,
      status: {
        ...project.status,
        localSavedAt: savedAt,
        localFilePath: this.projectFilePath
      }
    };

    // Strip previewDataUrl on disk to keep JSON compact and fast; hydrated on load
    const serializable: ProjectDocument = {
      ...updated,
      material: {
        ...updated.material,
        images: updated.material.images.map(({ previewDataUrl: _omit, ...rest }) => rest)
      }
    };

    fs.mkdirSync(path.dirname(this.projectFilePath), { recursive: true });
    fs.writeFileSync(this.projectFilePath, JSON.stringify(serializable, null, 2), 'utf8');
    return { savedAt, project: updated };
  }

  loadSettings(): AgentSettings {
    const fallback = createDefaultSettings();
    try {
      if (!fs.existsSync(this.settingsFilePath)) return fallback;
      const raw = fs.readFileSync(this.settingsFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AgentSettings>;
      return { ...fallback, ...parsed };
    } catch {
      return fallback;
    }
  }

  saveSettings(settings: AgentSettings): void {
    fs.mkdirSync(path.dirname(this.settingsFilePath), { recursive: true });
    fs.writeFileSync(this.settingsFilePath, JSON.stringify(settings, null, 2), 'utf8');
  }
}
