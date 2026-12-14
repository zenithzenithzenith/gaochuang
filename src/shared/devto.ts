import type { PlatformDraft } from './types';
import type { PublishBundleMissingAsset, PublishBundleStatus } from './video-adapters';

export const DEVTO_DEFAULT_API_BASE = 'https://dev.to';
export const DEVTO_HOME_URL = 'https://dev.to/dashboard';
export const DEVTO_NEW_URL = 'https://dev.to/new';

export const DEVTO_LIMITS = {
  maxTags: 4,
  maxTagChars: 30,
  maxTitleChars: 200
} as const;

export type DevtoStage =
  | 'idle'
  | 'configured'
  | 'save_requested'
  | 'saved_pending_verify'
  | 'saved_verified'
  | 'failed';

export interface DevtoDeliveryStatus {
  stage: DevtoStage;
  articleId: number | null;
  articleUrl: string | null;
  published: false;
  titleSnapshot: string;
  bodyHash: string | null;
  lastSavedAt: string | null;
  lastVerifiedAt: string | null;
  lastExportDir: string | null;
  lastError: string | null;
  lastSummary: string;
  pendingVerification: boolean;
}

export interface DevtoConfigInput {
  apiKey?: string;
  baseUrl?: string;
}

export interface DevtoAuthStatusView {
  configured: boolean;
  authorized: boolean;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyPreview?: string;
  username?: string | null;
  persistent: boolean;
  notice?: string;
  stage: DevtoStage;
  lastVerifiedAt?: string;
  lastError?: string;
}

export interface DevtoSaveDraftRequest {
  articleId?: number | null;
  title: string;
  bodyMarkdown: string;
  tags: string[];
  canonicalUrl?: string | null;
  coverImageUrl?: string | null;
  /** 上一次新建结果不确定时设为 true：先核对当前账号未发布列表再决定是否新建，防止重复建稿。 */
  checkUnpublishedBeforeCreate?: boolean;
}

export interface DevtoSaveDraftResponse {
  ok: boolean;
  stage: DevtoStage;
  articleId: number | null;
  articleUrl: string | null;
  published: false;
  verified: boolean;
  pendingVerification: boolean;
  recoveredExisting?: boolean;
  message: string;
  warning?: string;
  errorCode?: string;
}

export interface DevtoExportBundleResult {
  ok: boolean;
  platform: 'devto';
  status?: PublishBundleStatus;
  missingAssets?: PublishBundleMissingAsset[];
  bundleDir?: string;
  markdownFilePath?: string;
  imagesMarkdownFilePath?: string;
  manifestFilePath?: string;
  exportedImages?: string[];
  message: string;
  error?: string;
}

export interface DevtoDraftValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalizedTags: string[];
}

export function createDefaultDevtoStatus(): DevtoDeliveryStatus {
  return {
    stage: 'idle',
    articleId: null,
    articleUrl: null,
    published: false,
    titleSnapshot: '',
    bodyHash: null,
    lastSavedAt: null,
    lastVerifiedAt: null,
    lastExportDir: null,
    lastError: null,
    lastSummary: '',
    pendingVerification: false
  };
}

/**
 * Forem / DEV API requires tags as an array of <= 4 lowercase alphanumeric tags.
 */
export function normalizeDevtoTags(rawTags: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(rawTags)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawTags) {
    if (typeof item !== 'string') continue;
    const cleaned = item
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, DEVTO_LIMITS.maxTagChars);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= DEVTO_LIMITS.maxTags) break;
  }
  return out;
}

export function validatePublicHttpsUrl(raw: string | null | undefined): {
  valid: boolean;
  normalized: string | null;
  error?: string;
} {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return { valid: true, normalized: null };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { valid: false, normalized: null, error: '必须使用公开可访问的 https:// 链接' };
    }
    return { valid: true, normalized: parsed.toString() };
  } catch {
    return { valid: false, normalized: null, error: '链接格式无效，请填写完整的 https:// 地址' };
  }
}

export function validateDevtoDraft(
  draft: Pick<PlatformDraft, 'title' | 'body' | 'topics' | 'canonicalUrl' | 'coverImageUrl' | 'imageIds'>
): DevtoDraftValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const title = (draft.title ?? '').trim();
  const body = (draft.body ?? '').trim();

  if (!title) {
    errors.push('DEV 文章标题不能为空');
  } else if (/[\r\n]/.test(title)) {
    errors.push('DEV 文章标题必须为单行');
  } else if (Array.from(title).length > DEVTO_LIMITS.maxTitleChars) {
    errors.push(`DEV 文章标题过长（超过 ${DEVTO_LIMITS.maxTitleChars} 字符）`);
  }

  if (!body) {
    errors.push('DEV Markdown 正文不能为空');
  }

  const canonicalCheck = validatePublicHttpsUrl(draft.canonicalUrl);
  if (!canonicalCheck.valid) {
    errors.push(`原文链接（canonical_url）无效：${canonicalCheck.error}`);
  }

  const coverCheck = validatePublicHttpsUrl(draft.coverImageUrl);
  if (!coverCheck.valid) {
    errors.push(`封面图链接（main_image）无效：${coverCheck.error}`);
  }

  const rawTopics = Array.isArray(draft.topics) ? draft.topics.filter((t) => typeof t === 'string' && t.trim()) : [];
  const normalizedTags = normalizeDevtoTags(rawTopics);
  if (rawTopics.length > DEVTO_LIMITS.maxTags) {
    warnings.push(`DEV 最多允许 ${DEVTO_LIMITS.maxTags} 个小写字母数字标签，将自动截取前 ${DEVTO_LIMITS.maxTags} 个（${normalizedTags.join(', ') || '无'}）。`);
  } else if (rawTopics.length > 0 && normalizedTags.length < rawTopics.length) {
    warnings.push('Forem/DEV 标签仅支持小写英文字母与数字，非字母数字标签已自动清洗或省略。');
  }

  if (Array.isArray(draft.imageIds) && draft.imageIds.length > 0) {
    warnings.push(`已关联 ${draft.imageIds.length} 张本地图片：Forem API 不直接上传本地二进制图片，在线草稿请使用公开 HTTPS 图床链接，本地图片将随「导出发布包」一并导出。`);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalizedTags
  };
}
