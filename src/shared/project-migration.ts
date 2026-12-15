import { getRevisionDraft } from './review-history';
import { archiveDeletedNoteInRevisions, collectRevisionMedia, recoverRevisionMedia } from './revision-media';
export { collectRevisionMedia } from './revision-media';
import type {
  DeliveryStageStatus,
  DevtoDeliveryStatus,
  DraftRevision,
  DraftRevisionMedia,
  RevisionMediaRecovery,
  RevisionMediaFingerprint,
  ImageAsset,
  PlatformDraft,
  PlatformId,
  ReleaseMaterial,
  TikTokDeliveryStatus,
  WebArticlePlatformStatus,
  WebVideoPlatformStatus,
  WechatMpDeliveryStatus,
  YouTubeDeliveryStatus
} from './types';
import {
  bindNoteToPlatform,
  isPlatformId,
  isVideoPlatformId,
  KNOWN_PLATFORM_IDS,
  normalizeMaterialNoteKind,
  isNotePaperTone,
  normalizeNoteCanvasPosition,
  PLATFORM_DISPLAY_NAMES,
  setNoteCanvasPosition,
  unbindNoteFromPlatform,
  type MaterialNote,
  type MigrationResult,
  type NoteCanvasPosition,
  type NoteCanvasUpdate,
  type ProjectDocumentV3,
  type SavedWorkspaceCamera,
  type SavedWorkspaceCardLayout,
  type WorkspaceLayoutState
} from './creator-contract';
import {
  MAX_CAMERA_ZOOM,
  MAX_CARD_USER_ZOOM,
  MIN_CAMERA_ZOOM,
  MIN_CARD_H,
  MIN_CARD_USER_ZOOM,
  MIN_CARD_W
} from './workspace-layout';
import {
  createDefaultWebArticleStatus,
  createDefaultWebVideoStatus,
  createDefaultYouTubeStatus
} from './video-adapters';
import { createDefaultWechatMpStatus } from './wechat-mp';
import { createDefaultDevtoStatus } from './devto';
import { createDefaultTikTokStatus } from './tiktok';

export const CURRENT_PROJECT_VERSION = 6;
/** 兼容旧引用：v3/v4/v5 结构形态与 v6 一致，v6 扩展 DEV Community 等新平台槽位。 */
export const LEGACY_V3_PROJECT_VERSION = 3;
export const LEGACY_V4_PROJECT_VERSION = 4;
export const LEGACY_V5_PROJECT_VERSION = 5;
export const MAX_PROJECT_REVISIONS = 25;

const XHS_VERIFY_METHODS = new Set(['none', 'indexeddb-receipt', 'reopen-check', 'manual']);
const XHS_CREATION_TYPES = new Set(['photo', 'article', 'video']);
const CSDN_VERIFY_METHODS = new Set(['none', 'save-banner', 'reopen-check', 'manual']);
const WEB_VIDEO_STAGES = new Set([
  'idle',
  'filled_awaiting_confirm',
  'draft_save_requested',
  'draft_text_verified',
  'fallback_exported',
  'failed'
]);
const YOUTUBE_STAGES = new Set([
  'idle',
  'uploading_video',
  'uploading_thumbnail',
  'uploaded_visibility_unverified',
  'uploaded_private',
  'uploaded_cover_failed',
  'unknown_timeout',
  'failed'
]);
const WECHAT_MP_STAGES = new Set([
  'idle',
  'configured',
  'permission_missing',
  'save_requested',
  'saved_pending_verify',
  'saved_verified',
  'failed'
]);
const DEVTO_STAGES = new Set([
  'idle',
  'configured',
  'save_requested',
  'saved_pending_verify',
  'saved_verified',
  'failed'
]);
const WEB_ARTICLE_STAGES = new Set([
  'idle',
  'filled_awaiting_confirm',
  'draft_save_requested',
  'draft_verified',
  'fallback_exported',
  'failed'
]);
const TIKTOK_STAGES = new Set([
  'idle',
  'configured',
  'authorized',
  'uploading',
  'processing_inbox',
  'sent_to_inbox',
  'timeout_pending_status',
  'failed'
]);
const GENERATED_BY_VALUES = new Set(['manual', 'structured-local', 'llm']);

export interface MigrateProjectOptions {
  /** 可选基准目录，用于解析第一批合成 schemaVersion:0 夹具中的相对 img.file 路径 */
  baseDir?: string;
}

export interface ExtendedMigrationResult extends MigrationResult {
  /** 输入根节点非对象或无法识别时为 true，供持久化层先创建 .corrupt.<ts>.bak 备份 */
  needsCorruptBackup?: boolean;
}

export function formatLocalTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function joinRelativePath(baseDir: string | undefined, relativeFile: string): string {
  const trimmed = relativeFile.trim();
  if (!baseDir || !trimmed) return trimmed;
  if (/^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(trimmed)) {
    return trimmed;
  }
  const sep = baseDir.includes('\\') && !baseDir.includes('/') ? '\\' : '/';
  const cleanBase = baseDir.replace(/[\\/]+$/, '');
  const cleanRel = trimmed.replace(/^[.\\/]+/, '').replace(/[\\/]+/g, sep);
  return `${cleanBase}${sep}${cleanRel}`;
}

function sanitizeStringArray(raw: unknown, fallback: string[] = []): string[] {
  if (raw === undefined) {
    return [...fallback];
  }
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string');
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    return trimmed
      .split(/[,，\r\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

export function createEmptyDraft(platform: PlatformId): PlatformDraft {
  const base: PlatformDraft = {
    platform,
    title: '',
    body: '',
    topics: platform === 'xhs' ? ['独立开发', '效率工具'] : [],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: '手工编辑'
  };
  if (isVideoPlatformId(platform)) {
    base.videoAssetId = null;
    base.coverAssetId = null;
  }
  return base;
}

export function createDefaultStatus(projectFilePath: string): DeliveryStageStatus {
  return {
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
    csdnVerifyMethod: 'none',
    douyin: createDefaultWebVideoStatus(),
    kuaishou: createDefaultWebVideoStatus(),
    bilibili: createDefaultWebVideoStatus(),
    'wechat-channels': createDefaultWebVideoStatus(),
    youtube: createDefaultYouTubeStatus(),
    wechatMp: createDefaultWechatMpStatus(),
    devto: createDefaultDevtoStatus(),
    juejin: createDefaultWebArticleStatus(),
    zhihu: createDefaultWebArticleStatus(),
    tiktok: createDefaultTikTokStatus()
  };
}

export function createDefaultProjectV3(projectFilePath: string): ProjectDocumentV3 {
  return {
    version: CURRENT_PROJECT_VERSION,
    projectName: '默认发布项目',
    material: {
      title: '',
      sourcePath: null,
      content: '',
      importedAt: null,
      images: []
    },
    notes: [],
    openPlatforms: ['xhs', 'csdn'],
    drafts: {
      xhs: createEmptyDraft('xhs'),
      csdn: createEmptyDraft('csdn'),
      douyin: createEmptyDraft('douyin'),
      youtube: createEmptyDraft('youtube'),
      kuaishou: createEmptyDraft('kuaishou'),
      bilibili: createEmptyDraft('bilibili'),
      'wechat-mp': createEmptyDraft('wechat-mp'),
      'wechat-channels': createEmptyDraft('wechat-channels'),
      devto: createEmptyDraft('devto'),
      juejin: createEmptyDraft('juejin'),
      zhihu: createEmptyDraft('zhihu'),
      tiktok: createEmptyDraft('tiktok')
    },
    revisions: [],
    status: createDefaultStatus(projectFilePath)
  };
}

/** 兼容旧版导出名与 v6 显式名（返回当前 v6 默认文档结构）。 */
export const createDefaultProjectV6 = createDefaultProjectV3;
export const createDefaultProjectV5 = createDefaultProjectV3;
export const createDefaultProjectV2 = createDefaultProjectV3;

function sanitizeDraft(platform: PlatformId, raw: unknown, warnings: string[]): PlatformDraft {
  const fallback = createEmptyDraft(platform);
  if (!isPlainRecord(raw)) {
    return fallback;
  }

  const generatedByRaw = raw.generatedBy;
  const generatedBy: PlatformDraft['generatedBy'] =
    typeof generatedByRaw === 'string' && GENERATED_BY_VALUES.has(generatedByRaw)
      ? (generatedByRaw as PlatformDraft['generatedBy'])
      : 'manual';
  if (generatedByRaw !== undefined && generatedBy !== generatedByRaw) {
    warnings.push(`drafts.${platform}.generatedBy 值非法，已回退为 manual。`);
  }

  if (raw.topics !== undefined && !Array.isArray(raw.topics)) {
    warnings.push(`drafts.${platform}.topics 非数组，已做容错归一化。`);
  }
  if (raw.imageIds !== undefined && !Array.isArray(raw.imageIds)) {
    warnings.push(`drafts.${platform}.imageIds 非数组，已做容错归一化。`);
  }

  const videoAssetId =
    typeof raw.videoAssetId === 'string' && raw.videoAssetId.trim()
      ? raw.videoAssetId.trim()
      : raw.videoAssetId === null
        ? null
        : undefined;
  const coverAssetId =
    typeof raw.coverAssetId === 'string' && raw.coverAssetId.trim()
      ? raw.coverAssetId.trim()
      : raw.coverAssetId === null
        ? null
        : undefined;

  const result: PlatformDraft = {
    platform,
    // Strictly preserve raw title/body without truncating >20 char XHS titles or stripping newlines (FIX-10)
    title: typeof raw.title === 'string' ? raw.title : fallback.title,
    body: typeof raw.body === 'string' ? raw.body : fallback.body,
    topics: sanitizeStringArray(raw.topics, fallback.topics),
    imageIds: sanitizeStringArray(raw.imageIds, []),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    generatedBy,
    modelLabel: typeof raw.modelLabel === 'string' ? raw.modelLabel : fallback.modelLabel
  };

  if (isVideoPlatformId(platform)) {
    result.videoAssetId = videoAssetId ?? null;
    result.coverAssetId = coverAssetId ?? null;
  } else {
    if (videoAssetId !== undefined) result.videoAssetId = videoAssetId;
    if (coverAssetId !== undefined) result.coverAssetId = coverAssetId;
  }

  if (typeof raw.canonicalUrl === 'string' && raw.canonicalUrl.trim()) {
    result.canonicalUrl = raw.canonicalUrl.trim();
  } else if (raw.canonicalUrl === null) {
    result.canonicalUrl = null;
  }
  if (typeof raw.coverImageUrl === 'string' && raw.coverImageUrl.trim()) {
    result.coverImageUrl = raw.coverImageUrl.trim();
  } else if (raw.coverImageUrl === null) {
    result.coverImageUrl = null;
  }

  return result;
}

function sanitizeImageAsset(
  raw: unknown,
  index: number,
  baseDir: string | undefined,
  warnings: string[]
): ImageAsset | null {
  if (!isPlainRecord(raw)) {
    warnings.push(`material.images[${index}] 非对象，已跳过。`);
    return null;
  }

  const rawPath =
    typeof raw.path === 'string' && raw.path.trim()
      ? raw.path
      : typeof raw.file === 'string' && raw.file.trim()
        ? joinRelativePath(baseDir, raw.file)
        : '';

  const nameFromPath = rawPath ? rawPath.split(/[\\/]/).pop() || '' : '';
  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name
      : nameFromPath || `image_${index + 1}.png`;

  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id
      : `img_legacy_${index + 1}`;

  const rawSize = typeof raw.sizeBytes === 'number' ? raw.sizeBytes : typeof raw.bytes === 'number' ? raw.bytes : 0;
  const sizeBytes = Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : 0;

  const asset: ImageAsset = {
    id,
    name,
    path: rawPath,
    sizeBytes
  };

  if (typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width > 0) {
    asset.width = raw.width;
  }
  if (typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height > 0) {
    asset.height = raw.height;
  }
  if (typeof raw.previewDataUrl === 'string' && raw.previewDataUrl.startsWith('data:')) {
    asset.previewDataUrl = raw.previewDataUrl;
  }

  return asset;
}

function sanitizeMaterial(
  raw: unknown,
  baseDir: string | undefined,
  warnings: string[]
): ReleaseMaterial {
  if (!isPlainRecord(raw)) {
    return {
      title: '',
      sourcePath: null,
      content: '',
      importedAt: null,
      images: []
    };
  }

  let images: ImageAsset[] = [];
  if (Array.isArray(raw.images)) {
    images = raw.images
      .map((item, index) => sanitizeImageAsset(item, index, baseDir, warnings))
      .filter((item): item is ImageAsset => item !== null);
  } else if (raw.images !== undefined) {
    warnings.push('material.images 非数组，已归一化为空数组。');
  }

  return {
    title: typeof raw.title === 'string' ? raw.title : '',
    sourcePath: typeof raw.sourcePath === 'string' ? raw.sourcePath : null,
    content: typeof raw.content === 'string' ? raw.content : '',
    importedAt: typeof raw.importedAt === 'string' ? raw.importedAt : null,
    images
  };
}

function sanitizeWebVideoStatus(raw: unknown, platform?: string): WebVideoPlatformStatus {
  const fallback = createDefaultWebVideoStatus();
  if (!isPlainRecord(raw)) return fallback;
  const legacySave = raw.stage === 'draft_saved' || raw.stage === 'draft_verified';
  const draftId =
    typeof raw.draftId === 'string' && raw.draftId.trim()
      ? raw.draftId.trim()
      : raw.draftId === null
        ? null
        : undefined;
  const draftEditUrl =
    typeof raw.draftEditUrl === 'string' && raw.draftEditUrl.trim()
      ? raw.draftEditUrl.trim()
      : raw.draftEditUrl === null
        ? null
        : undefined;
  // 视频号草稿在缺少唯一身份凭据（draftId 或唯一定位的官方编辑地址）时，旧记录里的已核对必须降级为待核对
  const missingWechatChannelsIdentity =
    platform === 'wechat-channels' &&
    raw.stage === 'draft_text_verified' &&
    !draftId &&
    !draftEditUrl;
  const downgradeToPending = legacySave || missingWechatChannelsIdentity;
  const stageRaw = downgradeToPending ? 'draft_save_requested' : raw.stage;
  const requestTime = raw.draftSaveRequestedAt ?? raw.draftSavedAt;
  const textCheckTime = downgradeToPending ? null : raw.draftTextVerifiedAt;
  const rawSavedContent = isPlainRecord(raw.savedContent) ? raw.savedContent : null;
  const savedContent =
    rawSavedContent &&
    typeof rawSavedContent.title === 'string' &&
    typeof rawSavedContent.body === 'string'
      ? {
          title: rawSavedContent.title,
          body: rawSavedContent.body,
          topics: sanitizeStringArray(rawSavedContent.topics, []),
          ...(typeof rawSavedContent.shortTitle === 'string'
            ? { shortTitle: rawSavedContent.shortTitle }
            : rawSavedContent.shortTitle === null
              ? { shortTitle: null }
              : {})
        }
      : undefined;
  return {
    stage:
      typeof stageRaw === 'string' && WEB_VIDEO_STAGES.has(stageRaw)
        ? (stageRaw as WebVideoPlatformStatus['stage'])
        : 'idle',
    filledAt: typeof raw.filledAt === 'string' ? raw.filledAt : null,
    fillSummary: missingWechatChannelsIdentity
      ? '缺少平台草稿 ID 或唯一定位的官方编辑地址，已回退为「已请求存稿 · 待核对」，请作者在草稿箱人工核对。'
      : legacySave
        ? '请从平台草稿箱重开并核对文案、视频和封面。'
        : typeof raw.fillSummary === 'string' ? raw.fillSummary : '',
    filledFields: sanitizeStringArray(raw.filledFields, []),
    draftSupported: Boolean(raw.draftSupported),
    draftSaveRequestedAt: typeof requestTime === 'string' ? requestTime : null,
    draftTextVerifiedAt: typeof textCheckTime === 'string' ? textCheckTime : null,
    ...(draftId !== undefined ? { draftId } : {}),
    ...(draftEditUrl !== undefined ? { draftEditUrl } : {}),
    ...(typeof raw.mediaVerified === 'boolean'
      ? { mediaVerified: downgradeToPending ? false : raw.mediaVerified }
      : {}),
    ...(savedContent ? { savedContent } : {}),
    lastExportDir: typeof raw.lastExportDir === 'string' ? raw.lastExportDir : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null
  };
}

function sanitizeYouTubeStatus(raw: unknown): YouTubeDeliveryStatus {
  const fallback = createDefaultYouTubeStatus();
  if (!isPlainRecord(raw)) return fallback;
  const privacyVerified = raw.privacyVerified === true && raw.privacyStatus === 'private';
  const privacyStatus = privacyVerified
    ? 'private'
    : raw.privacyStatus === 'public' || raw.privacyStatus === 'unlisted' ? raw.privacyStatus : null;
  const unverifiedReceipt = typeof raw.videoId === 'string' && !privacyVerified &&
    (raw.stage === 'uploaded_private' || raw.stage === 'uploaded_cover_failed' || raw.stage === 'uploading_thumbnail');
  const stageRaw = unverifiedReceipt ? 'uploaded_visibility_unverified' : raw.stage;
  return {
    stage:
      typeof stageRaw === 'string' && YOUTUBE_STAGES.has(stageRaw)
        ? (stageRaw as YouTubeDeliveryStatus['stage'])
        : 'idle',
    channelId: typeof raw.channelId === 'string' ? raw.channelId : null,
    channelTitle: typeof raw.channelTitle === 'string' ? raw.channelTitle : null,
    videoId: typeof raw.videoId === 'string' ? raw.videoId : null,
    privacyStatus,
    privacyVerified,
    ...(typeof raw.videoTargetKey === 'string' ? { videoTargetKey: raw.videoTargetKey } : {}),
    ...(typeof raw.draftDeliveryKey === 'string' ? { draftDeliveryKey: raw.draftDeliveryKey } : {}),
    ...(typeof raw.videoContentHash === 'string' && /^[a-f0-9]{64}$/.test(raw.videoContentHash) ? { videoContentHash: raw.videoContentHash } : {}),
    ...(typeof raw.coverContentHash === 'string' && /^[a-f0-9]{64}$/.test(raw.coverContentHash) ? { coverContentHash: raw.coverContentHash } : {}),
    studioUrl: typeof raw.studioUrl === 'string' ? raw.studioUrl : null,
    uploadedAt: typeof raw.uploadedAt === 'string' ? raw.uploadedAt : null,
    thumbnailApplied: Boolean(raw.thumbnailApplied),
    thumbnailError: typeof raw.thumbnailError === 'string' ? raw.thumbnailError : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    lastSummary: unverifiedReceipt ? '视频已上传，可见性待核实。请在 YouTube Studio 检查。'
      : typeof raw.lastSummary === 'string' ? raw.lastSummary : ''
  };
}

function sanitizeWechatMpStatus(raw: unknown): WechatMpDeliveryStatus {
  const fallback = createDefaultWechatMpStatus();
  if (!isPlainRecord(raw)) return fallback;
  const stageRaw = raw.stage;
  return {
    stage:
      typeof stageRaw === 'string' && WECHAT_MP_STAGES.has(stageRaw)
        ? (stageRaw as WechatMpDeliveryStatus['stage'])
        : 'idle',
    mediaId: typeof raw.mediaId === 'string' ? raw.mediaId : null,
    coverMediaId: typeof raw.coverMediaId === 'string' ? raw.coverMediaId : null,
    titleSnapshot: typeof raw.titleSnapshot === 'string' ? raw.titleSnapshot : '',
    firstCreatePendingAt: typeof raw.firstCreatePendingAt === 'string' && raw.firstCreatePendingAt.trim() ? raw.firstCreatePendingAt
      : !raw.mediaId && typeof raw.lastError === 'string' && raw.lastError.includes('无法确认草稿是否已创建')
        ? 'legacy-unconfirmed' : null,
    contentHash: typeof raw.contentHash === 'string' ? raw.contentHash : null,
    lastSavedAt: typeof raw.lastSavedAt === 'string' ? raw.lastSavedAt : null,
    lastVerifiedAt: typeof raw.lastVerifiedAt === 'string' ? raw.lastVerifiedAt : null,
    lastExportDir: typeof raw.lastExportDir === 'string' ? raw.lastExportDir : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    lastSummary: typeof raw.lastSummary === 'string' ? raw.lastSummary : '',
    pendingVerification: raw.pendingVerification === true,
    permissionEvidence: 'unverified'
  };
}

function sanitizeDevtoStatus(raw: unknown): DevtoDeliveryStatus {
  const fallback = createDefaultDevtoStatus();
  if (!isPlainRecord(raw)) return fallback;
  const stageRaw = raw.stage;
  const articleId =
    typeof raw.articleId === 'number' && Number.isInteger(raw.articleId) && raw.articleId > 0
      ? raw.articleId
      : null;
  return {
    stage:
      typeof stageRaw === 'string' && DEVTO_STAGES.has(stageRaw)
        ? (stageRaw as DevtoDeliveryStatus['stage'])
        : 'idle',
    articleId,
    articleUrl: typeof raw.articleUrl === 'string' && raw.articleUrl.trim() ? raw.articleUrl.trim() : null,
    published: false,
    titleSnapshot: typeof raw.titleSnapshot === 'string' ? raw.titleSnapshot : '',
    bodyHash: typeof raw.bodyHash === 'string' ? raw.bodyHash : null,
    lastSavedAt: typeof raw.lastSavedAt === 'string' ? raw.lastSavedAt : null,
    lastVerifiedAt: typeof raw.lastVerifiedAt === 'string' ? raw.lastVerifiedAt : null,
    lastExportDir: typeof raw.lastExportDir === 'string' ? raw.lastExportDir : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    lastSummary: typeof raw.lastSummary === 'string' ? raw.lastSummary : '',
    pendingVerification: raw.pendingVerification === true
  };
}

function sanitizeWebArticleStatus(raw: unknown): WebArticlePlatformStatus {
  const fallback = createDefaultWebArticleStatus();
  if (!isPlainRecord(raw)) return fallback;
  const draftId = typeof raw.draftId === 'string' && raw.draftId.trim() ? raw.draftId.trim() : null;
  const draftEditUrl = typeof raw.draftEditUrl === 'string' && raw.draftEditUrl.trim() ? raw.draftEditUrl.trim() : null;
  const missingIdentity = raw.stage === 'draft_verified' && !draftId && !draftEditUrl;
  const stageRaw = missingIdentity ? 'draft_save_requested' : raw.stage;
  const rawSaved = isPlainRecord(raw.savedContent) ? raw.savedContent : null;
  const savedContent =
    rawSaved && typeof rawSaved.title === 'string' && typeof rawSaved.body === 'string'
      ? { title: rawSaved.title, body: rawSaved.body }
      : null;
  return {
    stage:
      typeof stageRaw === 'string' && WEB_ARTICLE_STAGES.has(stageRaw)
        ? (stageRaw as WebArticlePlatformStatus['stage'])
        : 'idle',
    filledAt: typeof raw.filledAt === 'string' ? raw.filledAt : null,
    fillSummary: missingIdentity
      ? '缺少草稿唯一身份凭据，已回退为「已请求存稿 · 待核对」，请从草稿箱重开同一草稿核对。'
      : typeof raw.fillSummary === 'string' ? raw.fillSummary : '',
    draftId,
    draftEditUrl,
    draftSaveRequestedAt: typeof raw.draftSaveRequestedAt === 'string' ? raw.draftSaveRequestedAt : null,
    draftVerifiedAt: missingIdentity ? null : typeof raw.draftVerifiedAt === 'string' ? raw.draftVerifiedAt : null,
    savedContent,
    lastExportDir: typeof raw.lastExportDir === 'string' ? raw.lastExportDir : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null
  };
}

function sanitizeTikTokStatus(raw: unknown): TikTokDeliveryStatus {
  const fallback = createDefaultTikTokStatus();
  if (!isPlainRecord(raw)) return fallback;
  const uploadStatus = typeof raw.uploadStatus === 'string' && raw.uploadStatus.trim() ? raw.uploadStatus.trim() : null;
  // 只有状态查询明确返回 SEND_TO_USER_INBOX 才允许保持 sent_to_inbox
  const invalidSentToInbox = raw.stage === 'sent_to_inbox' && uploadStatus !== 'SEND_TO_USER_INBOX';
  const stageRaw = invalidSentToInbox ? 'processing_inbox' : raw.stage;
  return {
    stage:
      typeof stageRaw === 'string' && TIKTOK_STAGES.has(stageRaw)
        ? (stageRaw as TikTokDeliveryStatus['stage'])
        : 'idle',
    publishId: typeof raw.publishId === 'string' && raw.publishId.trim() ? raw.publishId.trim() : null,
    uploadStatus,
    ...(typeof raw.draftDeliveryKey === 'string' ? { draftDeliveryKey: raw.draftDeliveryKey } : {}),
    ...(typeof raw.videoContentHash === 'string' && /^[a-f0-9]{64}$/.test(raw.videoContentHash) ? { videoContentHash: raw.videoContentHash } : {}),
    videoAssetId: typeof raw.videoAssetId === 'string' && raw.videoAssetId.trim() ? raw.videoAssetId.trim() : null,
    videoFileFingerprint:
      typeof raw.videoFileFingerprint === 'string' && raw.videoFileFingerprint.trim()
        ? raw.videoFileFingerprint.trim()
        : null,
    uploadedAt: typeof raw.uploadedAt === 'string' ? raw.uploadedAt : null,
    inboxDeliveredAt: invalidSentToInbox ? null : typeof raw.inboxDeliveredAt === 'string' ? raw.inboxDeliveredAt : null,
    failReason: typeof raw.failReason === 'string' ? raw.failReason : null,
    lastExportDir: typeof raw.lastExportDir === 'string' ? raw.lastExportDir : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    lastSummary: invalidSentToInbox
      ? '尚未收到 SEND_TO_USER_INBOX 回执，请查询上传状态。'
      : typeof raw.lastSummary === 'string' ? raw.lastSummary : ''
  };
}

function sanitizeStatus(raw: unknown, projectFilePath: string): DeliveryStageStatus {
  const fallback = createDefaultStatus(projectFilePath);
  if (!isPlainRecord(raw)) {
    return fallback;
  }

  const xhsVerifyRaw = raw.xhsVerifyMethod;
  const csdnVerifyRaw = raw.csdnVerifyMethod;
  const savedContent = isPlainRecord(raw.csdnSavedContent) ? raw.csdnSavedContent : null;
  const xhsSaved = isPlainRecord(raw.xhsSavedContent) ? raw.xhsSavedContent : null;
  const imageSources = (value: unknown) => Array.isArray(value) ? value.filter((src): src is string =>
    typeof src === 'string' && src.length <= 8192 && /^https?:\/\//i.test(src)).slice(0, 100) : undefined;

  return {
    ...(typeof raw.csdnDraftSavedAt === 'string' ? { csdnDraftSavedAt: raw.csdnDraftSavedAt } : {}),
    ...(savedContent && typeof savedContent.title === 'string' && typeof savedContent.body === 'string'
      ? {
          csdnSavedContent: {
            title: savedContent.title,
            body: savedContent.body,
            imageIds: Array.isArray(savedContent.imageIds)
              ? savedContent.imageIds.filter((id): id is string => typeof id === 'string')
              : []
          }
        }
      : {}),
    ...(imageSources(raw.csdnSavedImageSources) ? { csdnSavedImageSources: imageSources(raw.csdnSavedImageSources) } : {}),
    ...(imageSources(raw.xhsSavedImageSources) ? { xhsSavedImageSources: imageSources(raw.xhsSavedImageSources) } : {}),
    ...(typeof raw.xhsSavedDraftUrl === 'string' ? { xhsSavedDraftUrl: raw.xhsSavedDraftUrl } : {}),
    ...(typeof raw.xhsFilledCreationType === 'string' && XHS_CREATION_TYPES.has(raw.xhsFilledCreationType)
      ? { xhsFilledCreationType: raw.xhsFilledCreationType as DeliveryStageStatus['xhsFilledCreationType'] }
      : {}),
    ...(typeof raw.xhsSavedCreationType === 'string' && XHS_CREATION_TYPES.has(raw.xhsSavedCreationType)
      ? { xhsSavedCreationType: raw.xhsSavedCreationType as DeliveryStageStatus['xhsSavedCreationType'] }
      : {}),
    ...(xhsSaved && typeof xhsSaved.title === 'string' && typeof xhsSaved.body === 'string' ? {
      xhsSavedContent: { title: xhsSaved.title, body: xhsSaved.body, imageIds: Array.isArray(xhsSaved.imageIds)
        ? xhsSaved.imageIds.filter((id): id is string => typeof id === 'string') : [] }
    } : {}),
    localSavedAt: typeof raw.localSavedAt === 'string' ? raw.localSavedAt : null,
    localFilePath: projectFilePath,
    xhsFilledAt: typeof raw.xhsFilledAt === 'string' ? raw.xhsFilledAt : null,
    xhsFillSummary: typeof raw.xhsFillSummary === 'string' ? raw.xhsFillSummary : '',
    xhsDraftVerifiedAt: typeof raw.xhsDraftVerifiedAt === 'string' ? raw.xhsDraftVerifiedAt : null,
    xhsDraftId: typeof raw.xhsDraftId === 'string' ? raw.xhsDraftId : null,
    xhsVerifyMethod:
      typeof xhsVerifyRaw === 'string' && XHS_VERIFY_METHODS.has(xhsVerifyRaw)
        ? (xhsVerifyRaw as DeliveryStageStatus['xhsVerifyMethod'])
        : 'none',
    xhsBannerObserved: Boolean(raw.xhsBannerObserved),
    xhsBannerText: typeof raw.xhsBannerText === 'string' ? raw.xhsBannerText : '',
    csdnFilledAt: typeof raw.csdnFilledAt === 'string' ? raw.csdnFilledAt : null,
    csdnFillSummary: typeof raw.csdnFillSummary === 'string' ? raw.csdnFillSummary : '',
    csdnDraftVerifiedAt: typeof raw.csdnDraftVerifiedAt === 'string' ? raw.csdnDraftVerifiedAt : null,
    csdnDraftUrl: typeof raw.csdnDraftUrl === 'string' ? raw.csdnDraftUrl : null,
    csdnVerifyMethod:
      typeof csdnVerifyRaw === 'string' && CSDN_VERIFY_METHODS.has(csdnVerifyRaw)
        ? (csdnVerifyRaw as DeliveryStageStatus['csdnVerifyMethod'])
        : 'none',
    douyin: sanitizeWebVideoStatus(raw.douyin, 'douyin'),
    kuaishou: sanitizeWebVideoStatus(raw.kuaishou, 'kuaishou'),
    bilibili: sanitizeWebVideoStatus(raw.bilibili, 'bilibili'),
    'wechat-channels': sanitizeWebVideoStatus(raw['wechat-channels'] ?? raw.wechatChannels, 'wechat-channels'),
    youtube: sanitizeYouTubeStatus(raw.youtube),
    wechatMp: sanitizeWechatMpStatus(raw.wechatMp),
    devto: sanitizeDevtoStatus(raw.devto),
    juejin: sanitizeWebArticleStatus(raw.juejin),
    zhihu: sanitizeWebArticleStatus(raw.zhihu),
    tiktok: sanitizeTikTokStatus(raw.tiktok)
  };
}

function sanitizeRevisions(raw: unknown, warnings: string[]): DraftRevision[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    warnings.push('revisions 非数组，已归一化为空数组。');
    return [];
  }

  const out: DraftRevision[] = [];
  raw.forEach((item, index) => {
    if (!isPlainRecord(item)) {
      warnings.push(`revisions[${index}] 非对象，已跳过。`);
      return;
    }
    const platformRaw = item.platform;
    const platform: DraftRevision['platform'] =
      isPlatformId(platformRaw) || platformRaw === 'both' || platformRaw === 'all'
        ? platformRaw
        : 'both';
    const xhs = sanitizeDraft('xhs', item.xhs, warnings);
    const csdn = sanitizeDraft('csdn', item.csdn, warnings);
    let extraDrafts: Partial<Record<PlatformId, PlatformDraft>> | undefined;
    if (isPlainRecord(item.drafts)) {
      extraDrafts = {};
      for (const pid of KNOWN_PLATFORM_IDS) {
        if (item.drafts[pid] !== undefined) {
          extraDrafts[pid] = sanitizeDraft(pid, item.drafts[pid], warnings);
        }
      }
    }
    let media: DraftRevisionMedia | undefined;
    if (isPlainRecord(item.media)) {
      const referenceDrafts = { xhs, csdn, ...extraDrafts };
      const imageIds = new Set<string>();
      const videoIds = new Set<string>();
      for (const draft of Object.values(referenceDrafts)) {
        if (!draft) continue;
        for (const id of draft.imageIds) imageIds.add(id);
        if (draft.coverAssetId) imageIds.add(draft.coverAssetId);
        if (draft.videoAssetId) videoIds.add(draft.videoAssetId);
      }
      const images = (Array.isArray(item.media.images) ? item.media.images : []).flatMap((raw, index) => {
        if (!isPlainRecord(raw) || typeof raw.id !== 'string' || !imageIds.has(raw.id)) return [];
        const image = sanitizeImageAsset(raw, index, undefined, warnings);
        if (!image) return [];
        const { previewDataUrl: _omit, ...metadata } = image;
        return [metadata];
      });
      const notes = (Array.isArray(item.media.notes) ? item.media.notes : []).flatMap((raw, index) => {
        if (!isPlainRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim() ||
            !((raw.kind === 'video' && videoIds.has(raw.id)) ||
              (raw.kind === 'image' && typeof raw.imageAssetId === 'string' && imageIds.has(raw.imageAssetId)))) return [];
        const note = sanitizeNote(raw, index, typeof item.createdAt === 'string' ? item.createdAt : '');
        return note ? [note] : [];
      });
      const fingerprints = (Array.isArray(item.media.fingerprints) ? item.media.fingerprints : []).flatMap(raw => {
        if (!isPlainRecord(raw) || (raw.kind !== 'image' && raw.kind !== 'video') ||
            typeof raw.id !== 'string' || typeof raw.sizeBytes !== 'number' ||
            !Number.isSafeInteger(raw.sizeBytes) || raw.sizeBytes <= 0 ||
            typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256) ||
            (raw.mode !== 'full' && raw.mode !== 'sampled') ||
            (raw.mode === 'sampled' && (typeof raw.mtimeMs !== 'number' || !Number.isFinite(raw.mtimeMs)))) return [];
        if (raw.kind === 'image' ? !images.some(asset => asset.id === raw.id)
          : !notes.some(note => note.kind === 'video' && note.id === raw.id)) return [];
        const stamp: RevisionMediaFingerprint = { kind:raw.kind, id:raw.id, sizeBytes:raw.sizeBytes,
          sha256:raw.sha256, mode:raw.mode, ...(typeof raw.mtimeMs === 'number' ? { mtimeMs:raw.mtimeMs } : {}) };
        return [stamp];
      });
      if (images.length || notes.length) media = { images, notes, ...(fingerprints.length ? { fingerprints } : {}) };
    }
    out.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `rev_legacy_${index + 1}`,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
      reason: typeof item.reason === 'string' ? item.reason : '历史版本',
      platform,
      xhs,
      csdn,
      ...(extraDrafts ? { drafts: extraDrafts } : {}),
      ...(media ? { media } : {})
    });
  });

  return out;
}

function dedupePlatformIds(values: unknown[]): PlatformId[] {
  const seen = new Set<PlatformId>();
  const out: PlatformId[] = [];
  for (const item of values) {
    if (isPlatformId(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function clampFinite(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

export function sanitizeWorkspaceLayout(raw: unknown): WorkspaceLayoutState | undefined {
  if (!isPlainRecord(raw)) return undefined;

  let camera: SavedWorkspaceCamera | undefined;
  if (
    isPlainRecord(raw.camera) &&
    typeof raw.camera.panX === 'number' &&
    Number.isFinite(raw.camera.panX) &&
    typeof raw.camera.panY === 'number' &&
    Number.isFinite(raw.camera.panY) &&
    typeof raw.camera.zoom === 'number' &&
    Number.isFinite(raw.camera.zoom)
  ) {
    camera = {
      panX: Math.round(raw.camera.panX * 10) / 10,
      panY: Math.round(raw.camera.panY * 10) / 10,
      zoom: Math.round(clampFinite(raw.camera.zoom, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM) * 1000) / 1000
    };
  }

  let cards: Partial<Record<PlatformId, SavedWorkspaceCardLayout>> | undefined;
  if (isPlainRecord(raw.cards)) {
    const cleanCards: Partial<Record<PlatformId, SavedWorkspaceCardLayout>> = {};
    for (const pid of KNOWN_PLATFORM_IDS) {
      const entry = raw.cards[pid];
      if (!isPlainRecord(entry)) continue;
      if (
        typeof entry.left !== 'number' ||
        !Number.isFinite(entry.left) ||
        typeof entry.top !== 'number' ||
        !Number.isFinite(entry.top) ||
        typeof entry.width !== 'number' ||
        !Number.isFinite(entry.width) ||
        typeof entry.height !== 'number' ||
        !Number.isFinite(entry.height)
      ) {
        continue;
      }
      const width = Math.round(Math.max(MIN_CARD_W, entry.width));
      const height = Math.round(Math.max(MIN_CARD_H, entry.height));
      const expandedHeight =
        typeof entry.expandedHeight === 'number' && Number.isFinite(entry.expandedHeight)
          ? Math.round(Math.max(MIN_CARD_H, entry.expandedHeight))
          : height;
      const zOrder =
        typeof entry.zOrder === 'number' && Number.isFinite(entry.zOrder)
          ? Math.round(entry.zOrder)
          : 11;
      const userZoom =
        typeof entry.userZoom === 'number' && Number.isFinite(entry.userZoom)
          ? Math.round(clampFinite(entry.userZoom, MIN_CARD_USER_ZOOM, MAX_CARD_USER_ZOOM) * 100) / 100
          : 1;
      cleanCards[pid] = {
        left: Math.round(entry.left),
        top: Math.round(entry.top),
        width,
        height,
        expandedHeight,
        collapsed: Boolean(entry.collapsed),
        zOrder,
        userZoom
      };
    }
    if (Object.keys(cleanCards).length > 0) {
      cards = cleanCards;
    }
  }

  const boardWidth =
    typeof raw.boardWidth === 'number' && Number.isFinite(raw.boardWidth) && raw.boardWidth >= MIN_CARD_W
      ? Math.round(raw.boardWidth)
      : undefined;
  const boardHeight =
    typeof raw.boardHeight === 'number' && Number.isFinite(raw.boardHeight) && raw.boardHeight >= MIN_CARD_H
      ? Math.round(raw.boardHeight)
      : undefined;

  if (!camera && !cards && boardWidth === undefined && boardHeight === undefined) {
    return undefined;
  }

  return {
    ...(camera ? { camera } : {}),
    ...(cards ? { cards } : {}),
    ...(boardWidth !== undefined ? { boardWidth } : {}),
    ...(boardHeight !== undefined ? { boardHeight } : {})
  };
}

function sanitizeNote(raw: unknown, index: number, fallbackTs: string): MaterialNote | null {
  if (!isPlainRecord(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `note_migrated_${index + 1}`;
  const kind = normalizeMaterialNoteKind(raw.kind);
  const title = typeof raw.title === 'string' ? raw.title : '未命名素材';
  const content = typeof raw.content === 'string' ? raw.content : '';
  const url = typeof raw.url === 'string' ? raw.url : null;
  const sourcePath = typeof raw.sourcePath === 'string' ? raw.sourcePath : null;
  const imageAssetId = typeof raw.imageAssetId === 'string' && raw.imageAssetId.trim() ? raw.imageAssetId : undefined;
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : fallbackTs;
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : createdAt;

  const rawBound = Array.isArray(raw.boundPlatformIds) ? raw.boundPlatformIds : [];
  const boundIds = dedupePlatformIds(rawBound);

  let canvasPosition: NoteCanvasPosition | null = null;
  if (
    isPlainRecord(raw.canvasPosition) &&
    typeof raw.canvasPosition.canvasX === 'number' &&
    Number.isFinite(raw.canvasPosition.canvasX) &&
    typeof raw.canvasPosition.canvasY === 'number' &&
    Number.isFinite(raw.canvasPosition.canvasY)
  ) {
    canvasPosition = normalizeNoteCanvasPosition({
      ...raw.canvasPosition,
      canvasX: raw.canvasPosition.canvasX,
      canvasY: raw.canvasPosition.canvasY
    });
  } else if (isPlainRecord(raw.placement)) {
    if (
      raw.placement.kind === 'canvas' &&
      typeof raw.placement.canvasX === 'number' &&
      Number.isFinite(raw.placement.canvasX) &&
      typeof raw.placement.canvasY === 'number' &&
      Number.isFinite(raw.placement.canvasY)
    ) {
      canvasPosition = {
        canvasX: Math.round(raw.placement.canvasX),
        canvasY: Math.round(raw.placement.canvasY)
      };
    } else if (raw.placement.kind === 'platform-card' && isPlatformId(raw.placement.platformId)) {
      if (!boundIds.includes(raw.placement.platformId)) {
        boundIds.push(raw.placement.platformId);
      }
    }
  }

  return {
    id,
    kind,
    title,
    content,
    ...(kind === 'link' || url ? { url } : {}),
    sourcePath,
    ...(imageAssetId ? { imageAssetId } : {}),
    ...(isNotePaperTone(raw.paperTone) ? { paperTone: raw.paperTone } : {}),
    createdAt,
    updatedAt,
    placement: canvasPosition
      ? { kind: 'canvas', canvasX: canvasPosition.canvasX, canvasY: canvasPosition.canvasY }
      : { kind: 'tray' },
    canvasPosition,
    boundPlatformIds: boundIds
  };
}

function buildLegacyMaterialNotes(material: ReleaseMaterial, fallbackTs: string): MaterialNote[] {
  const notes: MaterialNote[] = [];
  const hasReleaseText = material.title.trim().length > 0 || material.content.trim().length > 0;
  if (hasReleaseText) {
    const ts = material.importedAt ?? fallbackTs;
    notes.push({
      id: 'note_legacy_release',
      kind: 'text',
      title: material.title.trim() || '历史发布说明',
      content: material.content,
      sourcePath: material.sourcePath ?? null,
      createdAt: ts,
      updatedAt: ts,
      placement: { kind: 'tray' },
      canvasPosition: null,
      boundPlatformIds: []
    });
  }

  for (const img of material.images) {
    const ts = material.importedAt ?? fallbackTs;
    notes.push({
      id: `note_img_${img.id}`,
      kind: 'image',
      title: img.name,
      content: img.path || img.name,
      sourcePath: img.path || null,
      imageAssetId: img.id,
      createdAt: ts,
      updatedAt: ts,
      placement: { kind: 'tray' },
      canvasPosition: null,
      boundPlatformIds: []
    });
  }

  return notes;
}

function hasV1ShapeKeys(raw: Record<string, unknown>): boolean {
  return (
    'material' in raw ||
    'drafts' in raw ||
    'projectName' in raw ||
    'revisions' in raw ||
    'status' in raw
  );
}

/**
 * Pure v0 / v1 / v2 -> v3 migration and v3 defensive normalization.
 * - Deterministic & idempotent: migrate(migrate(doc).document) deep-equals migrate(doc).document.
 * - Future version protection: version > 3 enters read-only protection without overwriting disk.
 * - Zero Electron / Node fs imports so node:test, main, and renderer run the exact same logic.
 */
export function migrateProjectDocument(
  raw: unknown,
  projectFilePath: string,
  options?: MigrateProjectOptions
): ExtendedMigrationResult {
  if (raw === undefined) {
    return {
      ok: true,
      document: createDefaultProjectV3(projectFilePath),
      migratedFromVersion: null,
      warnings: [],
      readOnlyFutureVersion: false
    };
  }

  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      document: createDefaultProjectV3(projectFilePath),
      migratedFromVersion: null,
      warnings: ['项目文件根节点不是合法 JSON 对象，已回退默认项目并需要备份原文件。'],
      readOnlyFutureVersion: false,
      needsCorruptBackup: true
    };
  }

  // Future version protection: version > 3 MUST NOT be overwritten
  if (typeof raw.version === 'number') {
    if (!Number.isFinite(raw.version) || raw.version < 1) {
      return {
        ok: false,
        document: createDefaultProjectV3(projectFilePath),
        migratedFromVersion: null,
        warnings: [`项目文件 version 字段非法（${String(raw.version)}），已回退默认项目并需要备份原文件。`],
        readOnlyFutureVersion: false,
        needsCorruptBackup: true
      };
    }
    if (raw.version > CURRENT_PROJECT_VERSION) {
      return {
        ok: false,
        document: createDefaultProjectV3(projectFilePath),
        migratedFromVersion: raw.version,
        warnings: [
          `检测到更高版本项目文件（version: ${raw.version} > ${CURRENT_PROJECT_VERSION}），已进入只读保护态，禁止覆写磁盘原文件，请升级客户端后编辑。`
        ],
        readOnlyFutureVersion: true
      };
    }
  } else if (raw.version !== undefined) {
    return {
      ok: false,
      document: createDefaultProjectV3(projectFilePath),
      migratedFromVersion: null,
      warnings: ['项目文件 version 字段类型非法，已回退默认项目并需要备份原文件。'],
      readOnlyFutureVersion: false,
      needsCorruptBackup: true
    };
  }

  const warnings: string[] = [];
  const isV6 = raw.version === CURRENT_PROJECT_VERSION;
  const isV5 = raw.version === 5;
  const isV4 = raw.version === 4;
  const isV3 = raw.version === 3;
  const isV2 = raw.version === 2;
  const isSyntheticV0 = raw.version === undefined && raw.schemaVersion === 0;
  const isV1 =
    raw.version === 1 ||
    (raw.version === undefined && raw.schemaVersion === undefined && hasV1ShapeKeys(raw));

  if (!isV6 && !isV5 && !isV4 && !isV3 && !isV2 && !isV1 && !isSyntheticV0) {
    return {
      ok: false,
      document: createDefaultProjectV3(projectFilePath),
      migratedFromVersion: null,
      warnings: ['项目文件缺少有效结构字段，无法识别为 v1/v2/v3/v4/v5/v6 项目，已回退默认项目并需要备份原文件。'],
      readOnlyFutureVersion: false,
      needsCorruptBackup: true
    };
  }

  if (isSyntheticV0) {
    warnings.push('已兼容迁移第一批合成测试夹具（schemaVersion: 0）为 v6 结构。');
  } else if (raw.version === undefined && isV1) {
    warnings.push('旧存档缺少顶层 version 字段，已按 v1 结构兼容迁移至 v6。');
  } else if (isV3) {
    warnings.push('已将 v3 存档升级为 v6，补齐新平台槽位；旧平台稿件、素材与回执完全保留。');
  } else if (isV4) {
    warnings.push('已将 v4 存档升级为 v6，补齐视频号与新增平台槽位；既有平台稿件、便签与回执完全保留。');
  } else if (isV5) {
    warnings.push('已将 v5 存档升级为 v6，补齐 DEV 等新平台槽位；既有八个平台稿件、素材、历史与回执完全保留。');
  }

  const material = sanitizeMaterial(raw.material, options?.baseDir, warnings);
  const rawDrafts = isPlainRecord(raw.drafts) ? raw.drafts : {};
  const drafts: Record<PlatformId, PlatformDraft> = {
    xhs: sanitizeDraft('xhs', rawDrafts.xhs, warnings),
    csdn: sanitizeDraft('csdn', rawDrafts.csdn, warnings),
    douyin: sanitizeDraft('douyin', rawDrafts.douyin, warnings),
    youtube: sanitizeDraft('youtube', rawDrafts.youtube, warnings),
    kuaishou: sanitizeDraft('kuaishou', rawDrafts.kuaishou, warnings),
    bilibili: sanitizeDraft('bilibili', rawDrafts.bilibili, warnings),
    'wechat-mp': sanitizeDraft('wechat-mp', rawDrafts['wechat-mp'], warnings),
    'wechat-channels': sanitizeDraft('wechat-channels', rawDrafts['wechat-channels'], warnings),
    devto: sanitizeDraft('devto', rawDrafts.devto, warnings),
    juejin: sanitizeDraft('juejin', rawDrafts.juejin, warnings),
    zhihu: sanitizeDraft('zhihu', rawDrafts.zhihu, warnings),
    tiktok: sanitizeDraft('tiktok', rawDrafts.tiktok, warnings)
  };
  const revisions = sanitizeRevisions(raw.revisions, warnings);
  const status = sanitizeStatus(raw.status, projectFilePath);
  const fallbackTs = status.localSavedAt || material.importedAt || '';

  let notes: MaterialNote[];
  const isModernArrayNotes = isV6 || isV5 || isV4 || isV3 || isV2;
  if (isModernArrayNotes && Array.isArray(raw.notes)) {
    const seenIds = new Set<string>();
    notes = [];
    raw.notes.forEach((item, index) => {
      const clean = sanitizeNote(item, index, fallbackTs);
      if (clean && !seenIds.has(clean.id)) {
        seenIds.add(clean.id);
        notes.push(clean);
      }
    });
  } else if (isModernArrayNotes) {
    warnings.push(`v${isV6 ? 6 : isV5 ? 5 : isV4 ? 4 : isV3 ? 3 : 2} 存档缺少有效 notes 数组，已按 material 回填素材便签。`);
    notes = buildLegacyMaterialNotes(material, fallbackTs);
  } else {
    notes = buildLegacyMaterialNotes(material, fallbackTs);
  }

  const openPlatforms: PlatformId[] =
    isModernArrayNotes && Array.isArray(raw.openPlatforms)
      ? dedupePlatformIds(raw.openPlatforms)
      : ['xhs', 'csdn'];

  const projectName =
    typeof raw.projectName === 'string' && raw.projectName.trim()
      ? raw.projectName
      : '默认发布项目';

  const workspaceLayout = sanitizeWorkspaceLayout(raw.workspaceLayout);

  const document: ProjectDocumentV3 = {
    version: CURRENT_PROJECT_VERSION,
    projectName,
    material,
    notes,
    openPlatforms,
    drafts,
    revisions,
    status,
    ...(workspaceLayout ? { workspaceLayout } : {})
  };

  return {
    ok: true,
    document,
    migratedFromVersion: isV6 ? null : isV5 ? 5 : isV4 ? 4 : isV3 ? 3 : isV2 ? 2 : isSyntheticV0 ? 0 : 1,
    warnings,
    readOnlyFutureVersion: false
  };
}

export function buildRevisionDraftMap(drafts: Record<PlatformId, PlatformDraft>): Record<PlatformId, PlatformDraft> {
  return {
    xhs: structuredClone(drafts.xhs),
    csdn: structuredClone(drafts.csdn),
    douyin: structuredClone(drafts.douyin),
    youtube: structuredClone(drafts.youtube),
    kuaishou: structuredClone(drafts.kuaishou),
    bilibili: structuredClone(drafts.bilibili ?? createEmptyDraft('bilibili')),
    'wechat-mp': structuredClone(drafts['wechat-mp'] ?? createEmptyDraft('wechat-mp')),
    'wechat-channels': structuredClone(drafts['wechat-channels'] ?? createEmptyDraft('wechat-channels')),
    devto: structuredClone(drafts.devto ?? createEmptyDraft('devto')),
    juejin: structuredClone(drafts.juejin ?? createEmptyDraft('juejin')),
    zhihu: structuredClone(drafts.zhihu ?? createEmptyDraft('zhihu')),
    tiktok: structuredClone(drafts.tiktok ?? createEmptyDraft('tiktok'))
  };
}

/**
 * Pure save preparation: appends optional revision snapshot (capped at 25),
 * updates localSavedAt & localFilePath, and strips previewDataUrl from the serializable payload.
 */
export function prepareProjectForSave(
  project: ProjectDocumentV3,
  projectFilePath: string,
  revisionReason?: string,
  revisionPlatform: PlatformId | 'both' | 'all' = 'both',
  savedAt = formatLocalTimestamp(),
  fingerprintMedia?: (media: DraftRevisionMedia) => DraftRevisionMedia
): {
  savedAt: string;
  project: ProjectDocumentV3;
  serializable: ProjectDocumentV3;
} {
  const revisions: DraftRevision[] = Array.isArray(project.revisions) ? [...project.revisions] : [];
  const normalizedDrafts: Record<PlatformId, PlatformDraft> = {
    xhs: project.drafts.xhs ?? createEmptyDraft('xhs'),
    csdn: project.drafts.csdn ?? createEmptyDraft('csdn'),
    douyin: project.drafts.douyin ?? createEmptyDraft('douyin'),
    youtube: project.drafts.youtube ?? createEmptyDraft('youtube'),
    kuaishou: project.drafts.kuaishou ?? createEmptyDraft('kuaishou'),
    bilibili: project.drafts.bilibili ?? createEmptyDraft('bilibili'),
    'wechat-mp': project.drafts['wechat-mp'] ?? createEmptyDraft('wechat-mp'),
    'wechat-channels': project.drafts['wechat-channels'] ?? createEmptyDraft('wechat-channels'),
    devto: project.drafts.devto ?? createEmptyDraft('devto'),
    juejin: project.drafts.juejin ?? createEmptyDraft('juejin'),
    zhihu: project.drafts.zhihu ?? createEmptyDraft('zhihu'),
    tiktok: project.drafts.tiktok ?? createEmptyDraft('tiktok')
  };

  if (revisionReason && revisionReason.trim()) {
    const snapDrafts = buildRevisionDraftMap(normalizedDrafts);
    const knownMedia = collectRevisionMedia(project, snapDrafts);
    const media = knownMedia && fingerprintMedia ? fingerprintMedia(knownMedia) : knownMedia;
    const snap: DraftRevision = {
      id: `rev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: savedAt,
      reason: revisionReason.trim(),
      platform: revisionPlatform,
      xhs: snapDrafts.xhs,
      csdn: snapDrafts.csdn,
      drafts: snapDrafts,
      ...(media ? { media } : {})
    };
    revisions.unshift(snap);
    if (revisions.length > MAX_PROJECT_REVISIONS) {
      revisions.length = MAX_PROJECT_REVISIONS;
    }
  }

  const updated: ProjectDocumentV3 = {
    ...project,
    version: CURRENT_PROJECT_VERSION,
    drafts: normalizedDrafts,
    revisions,
    status: {
      ...project.status,
      localSavedAt: savedAt,
      localFilePath: projectFilePath
    }
  };

  const serializable: ProjectDocumentV3 = {
    ...updated,
    material: {
      ...updated.material,
      images: updated.material.images.map(({ previewDataUrl: _omit, ...rest }) => rest)
    }
  };

  return { savedAt, project: updated, serializable };
}

/**
 * Per-platform (or dual / all-platform) revision restore.
 * ALWAYS snapshots current drafts BEFORE replacing so current work is never lost!
 */
export function restoreRevisionForPlatform(
  project: ProjectDocumentV3,
  revisionId: string,
  target: PlatformId | 'both' | 'all',
  savedAt = formatLocalTimestamp(),
  canReadMedia?: (source: string) => boolean,
  fingerprintMedia?: (media: DraftRevisionMedia) => DraftRevisionMedia,
  matchesFingerprint?: (source: string, fingerprint: RevisionMediaFingerprint) => boolean
): {
  ok: boolean;
  project: ProjectDocumentV3;
  backupRevision?: DraftRevision;
  restoredRevision?: DraftRevision;
  mediaRecovery?: RevisionMediaRecovery;
  error?: string;
} {
  const targetRevision = project.revisions.find((rev) => rev.id === revisionId);
  if (!targetRevision) {
    return {
      ok: false,
      project,
      error: `未找到版本快照：${revisionId}`
    };
  }

  const targetPlatforms: PlatformId[] =
    target === 'all'
      ? [...KNOWN_PLATFORM_IDS]
      : target === 'both'
        ? ['xhs', 'csdn']
        : [target];

  const targetLabel =
    target === 'all' ? '全部平台' : target === 'both' ? '双平台' : PLATFORM_DISPLAY_NAMES[target];

  const missing = targetPlatforms.filter((pid) => getRevisionDraft(targetRevision, pid) === null);
  if (missing.length > 0) {
    return { ok: false, project, error: `该版本不包含以下平台的稿件，未修改当前稿件：${missing.map((pid) => PLATFORM_DISPLAY_NAMES[pid]).join('、')}。` };
  }

  const currentSnapshot = buildRevisionDraftMap(project.drafts);
  const knownMedia = collectRevisionMedia(project, currentSnapshot);
  const previousMedia = knownMedia && fingerprintMedia ? fingerprintMedia(knownMedia) : knownMedia;
  const backupRevision: DraftRevision = {
    id: `rev_pre_restore_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: savedAt,
    reason: `恢复前自动保存当前稿（${targetLabel}）`,
    platform: target,
    xhs: currentSnapshot.xhs,
    csdn: currentSnapshot.csdn,
    drafts: currentSnapshot,
    ...(previousMedia ? { media: previousMedia } : {})
  };

  const nextDrafts: Record<PlatformId, PlatformDraft> = { ...project.drafts };
  for (const pid of targetPlatforms) {
    const revDraft = getRevisionDraft(targetRevision, pid);
    if (revDraft) {
      nextDrafts[pid] = structuredClone(revDraft);
    }
  }

  const nextRevisions = [backupRevision, ...project.revisions].slice(0, MAX_PROJECT_REVISIONS);
  const recoveredMedia = canReadMedia
    ? recoverRevisionMedia(project, targetRevision, targetPlatforms, nextDrafts, canReadMedia, matchesFingerprint)
    : undefined;

  return {
    ok: true,
    backupRevision,
    restoredRevision: targetRevision,
    ...(recoveredMedia ? { mediaRecovery: recoveredMedia.report } : {}),
    project: {
      ...project,
      drafts: nextDrafts,
      ...(recoveredMedia ? { notes: recoveredMedia.notes, material: { ...project.material, images: recoveredMedia.images } } : {}),
      revisions: nextRevisions
    }
  };
}

/**
 * Keep project.notes synchronized when legacy release note / images are imported or edited,
 * while strictly preserving existing canvas positions & multi-target platform bindings.
 */
export function syncReleaseMaterialToNotes(
  project: ProjectDocumentV3,
  updatedAt = formatLocalTimestamp()
): ProjectDocumentV3 {
  const existingById = new Map<string, MaterialNote>();
  for (const note of project.notes) {
    existingById.set(note.id, note);
  }

  const nextNotes: MaterialNote[] = [...project.notes];
  const upsertInPlace = (note: MaterialNote) => {
    const idx = nextNotes.findIndex((item) => item.id === note.id);
    if (idx >= 0) {
      nextNotes[idx] = note;
    } else {
      nextNotes.unshift(note);
    }
  };

  const hasText = project.material.title.trim().length > 0 || project.material.content.trim().length > 0;
  if (hasText) {
    const prev = existingById.get('note_legacy_release');
    upsertInPlace({
      id: 'note_legacy_release',
      kind: 'text',
      title: project.material.title.trim() || '发布说明',
      content: project.material.content,
      ...(prev?.paperTone ? { paperTone: prev.paperTone } : {}),
      sourcePath: project.material.sourcePath ?? null,
      createdAt: prev?.createdAt || project.material.importedAt || updatedAt,
      updatedAt,
      placement: prev ? prev.placement : { kind: 'tray' },
      canvasPosition: prev ? prev.canvasPosition : null,
      boundPlatformIds: prev ? [...prev.boundPlatformIds] : []
    });
  }

  for (const img of project.material.images) {
    const noteId = `note_img_${img.id}`;
    const prev = existingById.get(noteId);
    upsertInPlace({
      id: noteId,
      kind: 'image',
      title: img.name,
      content: img.path || img.name,
      sourcePath: img.path || null,
      imageAssetId: img.id,
      createdAt: prev?.createdAt || project.material.importedAt || updatedAt,
      updatedAt,
      placement: prev ? prev.placement : { kind: 'tray' },
      canvasPosition: prev ? prev.canvasPosition : null,
      boundPlatformIds: prev ? [...prev.boundPlatformIds] : []
    });
  }

  return {
    ...project,
    notes: nextNotes
  };
}

export function upsertMaterialNote(
  project: ProjectDocumentV3,
  note: MaterialNote
): ProjectDocumentV3 {
  const idx = project.notes.findIndex((item) => item.id === note.id);
  const nextNotes = [...project.notes];
  if (idx >= 0) {
    nextNotes[idx] = note;
  } else {
    nextNotes.unshift(note);
  }
  return {
    ...project,
    notes: nextNotes
  };
}

export function deleteMaterialNote(
  project: ProjectDocumentV3,
  noteId: string
): ProjectDocumentV3 {
  const note = project.notes.find(item => item.id === noteId);
  if (!note) return project;
  return {
    ...project,
    notes: project.notes.filter(item => item.id !== noteId),
    revisions: archiveDeletedNoteInRevisions(project, note)
  };
}

export function applyNoteCanvasDrop(
  project: ProjectDocumentV3,
  noteId: string,
  position: NoteCanvasPosition | null,
  updatedAt = formatLocalTimestamp()
): ProjectDocumentV3 {
  let changed = false;
  const nextNotes = project.notes.map((note) => {
    if (note.id !== noteId) return note;
    changed = true;
    return setNoteCanvasPosition(note, position, updatedAt);
  });
  return changed ? { ...project, notes: nextNotes } : project;
}

export function applyNoteCanvasUpdates(
  project: ProjectDocumentV3,
  updates: readonly NoteCanvasUpdate[],
  updatedAt = formatLocalTimestamp()
): ProjectDocumentV3 {
  const positions = new Map(
    updates
      .filter(
        (update) =>
          typeof update?.noteId === 'string' &&
          Number.isFinite(update.position?.canvasX) &&
          Number.isFinite(update.position?.canvasY)
      )
      .map(({ noteId, position }) => [noteId, position])
  );
  const notes = project.notes.map((note) => {
    const position = positions.get(note.id);
    return note.canvasPosition && position ? setNoteCanvasPosition(note, position, updatedAt) : note;
  });
  return notes.some((note, index) => note !== project.notes[index]) ? { ...project, notes } : project;
}

export function applyNotePlatformBind(
  project: ProjectDocumentV3,
  noteId: string,
  platformId: PlatformId,
  updatedAt = formatLocalTimestamp()
): ProjectDocumentV3 {
  let changed = false;
  const nextNotes = project.notes.map((note) => {
    if (note.id !== noteId) return note;
    changed = true;
    return bindNoteToPlatform(note, platformId, updatedAt);
  });
  return changed ? { ...project, notes: nextNotes } : project;
}

export function applyNotePlatformUnbind(
  project: ProjectDocumentV3,
  noteId: string,
  platformId: PlatformId,
  updatedAt = formatLocalTimestamp()
): ProjectDocumentV3 {
  let changed = false;
  const nextNotes = project.notes.map((note) => {
    if (note.id !== noteId) return note;
    changed = true;
    return unbindNoteFromPlatform(note, platformId, updatedAt);
  });
  return changed ? { ...project, notes: nextNotes } : project;
}

export function applyWorkspaceLayoutUpdate(
  project: ProjectDocumentV3,
  layout: WorkspaceLayoutState
): ProjectDocumentV3 {
  const sanitized = sanitizeWorkspaceLayout(layout);
  if (!sanitized) return project;
  const mergedCards: Partial<Record<PlatformId, SavedWorkspaceCardLayout>> = {
    ...(project.workspaceLayout?.cards ?? {}),
    ...(sanitized.cards ?? {})
  };
  const nextLayout: WorkspaceLayoutState = {
    ...(sanitized.camera
      ? { camera: sanitized.camera }
      : project.workspaceLayout?.camera
        ? { camera: project.workspaceLayout.camera }
        : {}),
    ...(Object.keys(mergedCards).length > 0 ? { cards: mergedCards } : {}),
    ...(sanitized.boardWidth !== undefined
      ? { boardWidth: sanitized.boardWidth }
      : project.workspaceLayout?.boardWidth !== undefined
        ? { boardWidth: project.workspaceLayout.boardWidth }
        : {}),
    ...(sanitized.boardHeight !== undefined
      ? { boardHeight: sanitized.boardHeight }
      : project.workspaceLayout?.boardHeight !== undefined
        ? { boardHeight: project.workspaceLayout.boardHeight }
        : {})
  };
  if (JSON.stringify(project.workspaceLayout ?? null) === JSON.stringify(nextLayout)) {
    return project;
  }
  return {
    ...project,
    workspaceLayout: nextLayout
  };
}
