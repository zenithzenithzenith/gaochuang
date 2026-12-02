// 读取 tests/fixtures/creator/ 的合成旧版项目，并投影为当前 ProjectDocument 形状。
//
// 为什么在这里做投影而不是直接调用 src/main/store.ts 的 LocalStore.loadProject：
// store.ts 顶部 import 了 electron 的 nativeImage，node:test 无法加载。
// 这里的默认值镜像 store.ts 的 createDefaultProject（字段级兼容合并），
// 待「共享迁移/水合接口」落到 src/shared 后应改为直接调用那个共享实现。
// 详见 docs/handoff-freebuff.md「待定接口」。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ASSETS_DIR = path.join(FIXTURE_DIR, 'assets');
export const LEGACY_PROJECT_PATH = path.join(FIXTURE_DIR, 'project-legacy.json');
export const OFFLINE_SETTINGS_PATH = path.join(FIXTURE_DIR, 'agent-settings.offline.json');
export const LEGACY_RELEASE_NOTE_PATH = path.join(ASSETS_DIR, 'legacy-release-note.md');

const DEFAULT_STATUS = {
  localSavedAt: null,
  localFilePath: LEGACY_PROJECT_PATH,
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
};

const DEFAULT_DRAFT = {
  xhs: { title: '', body: '', topics: ['独立开发', '效率工具'], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '手工编辑' },
  csdn: { title: '', body: '', topics: [], imageIds: [], updatedAt: null, generatedBy: 'manual', modelLabel: '手工编辑' }
};

export function readLegacyRaw() {
  return JSON.parse(fs.readFileSync(LEGACY_PROJECT_PATH, 'utf8'));
}

export function readOfflineSettings() {
  const raw = JSON.parse(fs.readFileSync(OFFLINE_SETTINGS_PATH, 'utf8'));
  const { _fixtureNote, ...settings } = raw;
  return settings;
}

/**
 * 把 schemaVersion: 0 的旧版 JSON 投影成当前 { version: 1 } 的 ProjectDocument。
 * 旧版差异（合成定义）：
 * - 用 schemaVersion: 0 代替 version: 1
 * - 素材图片用 file / bytes 相对路径，而不是 path / sizeBytes 绝对路径
 * - 手稿缺少 modelLabel，状态缺少 xhsVerifyMethod / csdnDraftUrl / csdnVerifyMethod
 */
export function loadLegacyProject() {
  const raw = readLegacyRaw();
  if (raw.schemaVersion !== 0 || raw.version !== undefined) {
    throw new Error('夹具 project-legacy.json 必须保持 schemaVersion: 0 的旧版形状');
  }

  const images = (raw.material.images || []).map((img) => {
    const resolved = path.join(FIXTURE_DIR, img.file);
    if (!fs.existsSync(resolved)) {
      throw new Error(`夹具图片缺失：${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (stat.size !== img.bytes) {
      throw new Error(`夹具图片大小不一致：${img.id} 期望 ${img.bytes} 实际 ${stat.size}`);
    }
    return {
      id: img.id,
      name: img.name,
      path: resolved,
      sizeBytes: stat.size,
      width: img.width,
      height: img.height
    };
  });

  const hydrateDraft = (platform, draft) => ({
    ...DEFAULT_DRAFT[platform],
    ...draft,
    platform,
    modelLabel: draft.modelLabel ?? '手工编辑'
  });

  return {
    version: 1,
    projectName: raw.projectName,
    material: {
      title: raw.material.title,
      sourcePath: raw.material.sourcePath ?? null,
      content: raw.material.content,
      importedAt: raw.material.importedAt ?? null,
      images
    },
    drafts: {
      xhs: hydrateDraft('xhs', raw.drafts.xhs),
      csdn: hydrateDraft('csdn', raw.drafts.csdn)
    },
    revisions: Array.isArray(raw.revisions) ? raw.revisions : [],
    status: {
      ...DEFAULT_STATUS,
      ...(raw.status || {}),
      localFilePath: LEGACY_PROJECT_PATH
    }
  };
}
