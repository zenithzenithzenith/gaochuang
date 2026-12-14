import type { PlatformDraft } from './types';
import { truncateTitleAtomically } from './title-normalizer';

export type TextPlatformId = 'xhs' | 'csdn' | 'juejin' | 'zhihu';
export type WebArticlePlatformId = 'juejin' | 'zhihu';
export type VideoPlatformId = 'douyin' | 'youtube' | 'kuaishou' | 'bilibili' | 'wechat-channels' | 'tiktok';
export type WebVideoPlatformId = 'douyin' | 'kuaishou' | 'bilibili' | 'wechat-channels';
/** 公众号与 DEV Community 作为原生图文通道，独立于内嵌 WebView，走 API + 原生预览卡。 */
export type NativeArticlePlatformId = 'wechat-mp' | 'devto';

export const DOUYIN_UPLOAD_URL = 'https://creator.douyin.com/creator-micro/content/upload';
export const DOUYIN_HOME_URL = 'https://creator.douyin.com/creator-micro/home';
export const DOUYIN_DRAFTBOX_URL = 'https://creator.douyin.com/creator-micro/content/manage';

export const KUAISHOU_UPLOAD_URL = 'https://cp.kuaishou.com/article/publish/video';
export const KUAISHOU_HOME_URL = 'https://cp.kuaishou.com/article/manage/video';
export const KUAISHOU_DRAFTBOX_URL = 'https://cp.kuaishou.com/article/manage/video?status=2&from=publish';

export const BILIBILI_UPLOAD_URL = 'https://member.bilibili.com/platform/upload/video/frame';
export const BILIBILI_HOME_URL = 'https://member.bilibili.com/';
export const BILIBILI_ARTICLE_URL = 'https://member.bilibili.com/platform/upload/text';
export const BILIBILI_DRAFTBOX_URL = 'https://member.bilibili.com/platform/upload-manager/video';

export const WECHAT_CHANNELS_UPLOAD_URL = 'https://channels.weixin.qq.com/platform/post/create';
export const WECHAT_CHANNELS_HOME_URL = 'https://channels.weixin.qq.com/platform';
export const WECHAT_CHANNELS_DRAFTBOX_URL = 'https://channels.weixin.qq.com/platform/post/list';

export const YOUTUBE_STUDIO_URL = 'https://studio.youtube.com/';
export const WECHAT_MP_HOME_URL = 'https://mp.weixin.qq.com/';
export const DEVTO_DASHBOARD_URL = 'https://dev.to/dashboard';

export const JUEJIN_EDITOR_URL = 'https://juejin.cn/editor/drafts/new?v=2';
export const JUEJIN_DRAFTBOX_URL = 'https://juejin.cn/creator/content/drafts';

export const ZHIHU_EDITOR_URL = 'https://zhuanlan.zhihu.com/write';
export const ZHIHU_CREATOR_HOME_URL = 'https://www.zhihu.com/creator';
export const ZHIHU_DRAFTBOX_URL = 'https://www.zhihu.com/creator/manage/creation/article?status=draft';

export const OFFICIAL_CREATOR_URLS: Record<VideoPlatformId, string> = {
  douyin: DOUYIN_UPLOAD_URL,
  kuaishou: KUAISHOU_UPLOAD_URL,
  youtube: YOUTUBE_STUDIO_URL,
  bilibili: BILIBILI_UPLOAD_URL,
  'wechat-channels': WECHAT_CHANNELS_UPLOAD_URL,
  tiktok: 'https://www.tiktok.com/tiktokstudio/upload'
};

export const NATIVE_ARTICLE_URLS: Record<NativeArticlePlatformId, string> = {
  'wechat-mp': WECHAT_MP_HOME_URL,
  devto: DEVTO_DASHBOARD_URL
};

/* ============== 1. 视频平台媒体与校验 ============== */

export interface VideoDraftMedia {
  videoAssetId: string | null;
  videoPath: string | null;
  videoName: string | null;
  coverAssetId: string | null;
  coverPath: string | null;
  coverName: string | null;
}

export interface VideoDraftValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export const DOUYIN_LIMITS = {
  maxTitleChars: 30,
  maxBodyWithTagsChars: 2000,
  maxTags: 10,
  maxTagChars: 50
} as const;

export const KUAISHOU_LIMITS = {
  maxCaptionWithTagsChars: 1000,
  maxTags: 3,
  maxTagChars: 50
} as const;

export const YOUTUBE_LIMITS = {
  maxTitleChars: 100,
  maxDescriptionBytes: 5000,
  maxTagsChars: 500,
  maxThumbnailBytes: 2 * 1024 * 1024
} as const;

/** 本地保守上限，非 B 站官方页面实测规则；仅拦截明显越界，官方规则以 B 站后台为准。 */
export const BILIBILI_LIMITS = {
  maxTitleChars: 80,
  maxBodyChars: 2000,
  maxTags: 10,
  maxTagChars: 20
} as const;

/** 微信视频号表单参考上限（参考 social-auto-upload / video-publisher-skill MIT 实测规则）。 */
export const WECHAT_CHANNELS_LIMITS = {
  maxDescriptionWithTagsChars: 1000,
  minShortTitleChars: 6,
  maxShortTitleChars: 16,
  maxTags: 10,
  maxTagChars: 30
} as const;

/** 公众号草稿本地保守上限，未接入真实权限前 permissionEvidence 常亮 unverified。 */
export const WECHAT_MP_LIMITS = {
  maxTitleChars: 64,
  maxAuthorChars: 32,
  maxDigestChars: 120,
  maxContentBytes: 20000,
  maxBodyImages: 10
} as const;

export function sanitizeVideoTags(rawTags: readonly string[], maxCount: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue;
    const tag = raw.replace(/[\r\n,，]+/g, ' ').replace(/^#+/, '').trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= maxCount) break;
  }
  return out;
}

/** 快手按官方表单规则把标题与简介合并到同一个文案框。 */
export function composeKuaishouCaption(title: string, body: string): string {
  const cleanTitle = (title || '').replace(/\r\n?/g, '\n').trim();
  const cleanBody = (body || '').replace(/\r\n?/g, '\n').trim();
  if (cleanTitle && cleanBody) {
    return `${cleanTitle}\n${cleanBody}`;
  }
  return cleanTitle || cleanBody;
}

/** 微信视频号主编辑区为「视频描述」，按标题 + 简介合并填入，话题以 #tag 追加。 */
export function composeWechatChannelsDescription(title: string, body: string): string {
  const cleanTitle = (title || '').replace(/\r\n?/g, '\n').trim();
  const cleanBody = (body || '').replace(/\r\n?/g, '\n').trim();
  if (cleanTitle && cleanBody) {
    return `${cleanTitle}\n${cleanBody}`;
  }
  return cleanTitle || cleanBody;
}

/**
 * 推导微信视频号「短标题」（6~16 字，仅保留文字/数字及视频号允许的《》“”:+?%° 符号）。
 * 绝不编造补字：过滤后不足 6 字时返回 null（留空不强填）。
 */
export function deriveWechatChannelsShortTitle(originTitle: string): string | null {
  const allowedSpecial = new Set(['《', '》', '“', '”', ':', '+', '?', '%', '°']);
  const chars = Array.from((originTitle || '').replace(/[\r\n]+/g, ' ').trim());
  const filtered: string[] = [];
  for (const ch of chars) {
    if (/[\p{L}\p{N}]/u.test(ch) || allowedSpecial.has(ch)) {
      filtered.push(ch);
    } else if (ch === ',' || ch === '，' || /\s/.test(ch)) {
      filtered.push(' ');
    }
  }
  const normalized = filtered.join('').replace(/\s+/g, ' ').trim();
  const normChars = Array.from(normalized);
  if (normChars.length < WECHAT_CHANNELS_LIMITS.minShortTitleChars) {
    return null;
  }
  if (normChars.length > WECHAT_CHANNELS_LIMITS.maxShortTitleChars) {
    const safeTrimmed = truncateTitleAtomically(
      normalized,
      WECHAT_CHANNELS_LIMITS.maxShortTitleChars
    );
    return Array.from(safeTrimmed).length >= WECHAT_CHANNELS_LIMITS.minShortTitleChars
      ? safeTrimmed
      : null;
  }
  return normalized;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function validateCommonTags(tags: readonly string[], maxCount: number, maxTagChars: number, label: string): string[] {
  const errors: string[] = [];
  if (tags.length > maxCount) {
    errors.push(`${label}话题不能超过 ${maxCount} 个（当前 ${tags.length} 个）`);
  }
  for (let i = 0; i < tags.length; i += 1) {
    const tag = (tags[i] ?? '').replace(/^#+/, '').trim();
    if (!tag) {
      errors.push(`第 ${i + 1} 个话题不能为空`);
    } else if (/[\r\n,]/.test(tag)) {
      errors.push(`第 ${i + 1} 个话题不能包含换行符或英文逗号`);
    } else if (Array.from(tag).length > maxTagChars) {
      errors.push(`第 ${i + 1} 个话题超过 ${maxTagChars} 字上限`);
    }
  }
  return errors;
}

export function validateDouyinDraft(
  draft: Pick<PlatformDraft, 'title' | 'body' | 'topics'>,
  media?: Partial<VideoDraftMedia>
): VideoDraftValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const title = (draft.title ?? '').trim();
  const body = (draft.body ?? '').trim();
  const tags = Array.isArray(draft.topics) ? draft.topics : [];

  if (!title) {
    errors.push('抖音作品标题不能为空');
  } else if (/[\r\n]/.test(title)) {
    errors.push('抖音作品标题应为单行，不能包含换行符');
  } else if (Array.from(title).length > DOUYIN_LIMITS.maxTitleChars) {
    errors.push(`抖音作品标题不能超过 ${DOUYIN_LIMITS.maxTitleChars} 个字符（当前 ${Array.from(title).length} 字）`);
  }

  errors.push(...validateCommonTags(tags, DOUYIN_LIMITS.maxTags, DOUYIN_LIMITS.maxTagChars, '抖音'));

  const tagsLen = tags.reduce((acc, tag) => acc + Array.from(tag.replace(/^#+/, '').trim()).length + 2, 0);
  const totalDescLen = Array.from(body).length + tagsLen;
  if (totalDescLen > DOUYIN_LIMITS.maxBodyWithTagsChars) {
    errors.push(`抖音简介与话题总长不能超过 ${DOUYIN_LIMITS.maxBodyWithTagsChars} 字（当前 ${totalDescLen} 字）`);
  }

  if (media && !media.videoPath) {
    errors.push('请先为抖音稿件绑定本地视频素材（MP4）');
  }
  if (media && !media.coverPath) {
    warnings.push('未选择自定义封面，将沿用抖音自动截取帧（可在稿窗补选封面）。');
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function validateKuaishouDraft(
  draft: Pick<PlatformDraft, 'title' | 'body' | 'topics'>,
  media?: Partial<VideoDraftMedia>
): VideoDraftValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const title = (draft.title ?? '').trim();
  const body = (draft.body ?? '').trim();
  const tags = Array.isArray(draft.topics) ? draft.topics : [];

  if (!title && !body) {
    errors.push('快手标题或简介不能同时为空');
  }

  errors.push(...validateCommonTags(tags, KUAISHOU_LIMITS.maxTags, KUAISHOU_LIMITS.maxTagChars, '快手'));

  const caption = composeKuaishouCaption(title, body);
  const tagsLen = tags.reduce((acc, tag) => acc + Array.from(tag.replace(/^#+/, '').trim()).length + 2, 0);
  const totalLen = Array.from(caption).length + (tags.length > 0 ? 1 : 0) + tagsLen;
  if (totalLen > KUAISHOU_LIMITS.maxCaptionWithTagsChars) {
    errors.push(`快手合并文案（标题+简介+话题）不能超过 ${KUAISHOU_LIMITS.maxCaptionWithTagsChars} 字（当前 ${totalLen} 字）`);
  }

  if (media && !media.videoPath) {
    errors.push('请先为快手稿件绑定本地视频素材（MP4）');
  }
  if (media && !media.coverPath) {
    warnings.push('未选择自定义封面，将沿用快手默认封面帧。');
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function validateYouTubeDraft(
  draft: Pick<PlatformDraft, 'title' | 'body' | 'topics'>,
  media?: Partial<VideoDraftMedia>
): VideoDraftValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const title = (draft.title ?? '').replace(/[\r\n]+/g, ' ').trim();
  const body = (draft.body ?? '').trim();
  const tags = Array.isArray(draft.topics) ? draft.topics.map((t) => t.replace(/^#+/, '').trim()).filter(Boolean) : [];

  if (!title) {
    errors.push('YouTube 视频标题不能为空');
  } else if (Array.from(title).length > YOUTUBE_LIMITS.maxTitleChars) {
    errors.push(`YouTube 标题不能超过 ${YOUTUBE_LIMITS.maxTitleChars} 个字符（当前 ${Array.from(title).length} 字）`);
  }
  if (/[<>]/.test(title)) {
    errors.push('YouTube 标题不能包含 < 或 > 字符');
  }

  if (/[<>]/.test(body)) {
    errors.push('YouTube 简介不能包含 < 或 > 字符');
  }
  const descBytes = utf8ByteLength(body);
  if (descBytes > YOUTUBE_LIMITS.maxDescriptionBytes) {
    errors.push(`YouTube 简介超过 ${YOUTUBE_LIMITS.maxDescriptionBytes} UTF-8 字节上限（当前 ${descBytes} 字节）`);
  }

  const badTag = tags.find((t) => /[<>]/.test(t));
  if (badTag) {
    errors.push(`YouTube 标签不能包含 < 或 > 字符（${badTag}）`);
  }
  const tagsJoinedLen = tags.map((t) => (t.includes(' ') ? `"${t}"` : t)).join(',').length;
  if (tagsJoinedLen > YOUTUBE_LIMITS.maxTagsChars) {
    errors.push(`YouTube 标签总长超过 ${YOUTUBE_LIMITS.maxTagsChars} 字符上限（当前 ${tagsJoinedLen} 字符）`);
  }

  if (media && !media.videoPath) {
    errors.push('请先为 YouTube 稿件绑定本地视频素材（MP4）');
  }
  if (media && !media.coverPath) {
    warnings.push('未选择自定义封面，上传后将使用 YouTube 自动生成缩略图。');
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function validateBilibiliDraft(
  draft: Pick<PlatformDraft, 'title' | 'body' | 'topics'>,
  media?: Partial<VideoDraftMedia>
): VideoDraftValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const title = (draft.title ?? '').trim();
  const body = (draft.body ?? '').trim();
  const tags = Array.isArray(draft.topics) ? draft.topics : [];

  if (!title) {
    errors.push('B 站视频标题不能为空');
  } else if (/[\r\n]/.test(title)) {
    errors.push('B 站视频标题应为单行，不能包含换行符');
  } else if (Array.from(title).length > BILIBILI_LIMITS.maxTitleChars) {
    errors.push(`B 站标题超过本地保守上限 ${BILIBILI_LIMITS.maxTitleChars} 字（当前 ${Array.from(title).length} 字）`);
  }

  if (Array.from(body).length > BILIBILI_LIMITS.maxBodyChars) {
    errors.push(`B 站简介超过本地保守上限 ${BILIBILI_LIMITS.maxBodyChars} 字（当前 ${Array.from(body).length} 字）`);
  }

  errors.push(...validateCommonTags(tags, BILIBILI_LIMITS.maxTags, BILIBILI_LIMITS.maxTagChars, 'B 站'));

  if (media && !media.videoPath) {
    errors.push('请先为 B 站稿件绑定本地视频文件');
  }
  if (media && !media.coverPath) {
    warnings.push('未选择自定义封面，将由 B 站使用自动截取帧。');
  }
  warnings.push('分区、原创/转载声明与最终投稿需作者在官方页面人工确认（选择器证据：模拟，待实测）。');

  return { valid: errors.length === 0, errors, warnings };
}

export function validateWechatChannelsDraft(
  draft: Pick<PlatformDraft, 'title' | 'body' | 'topics'>,
  media?: Partial<VideoDraftMedia>
): VideoDraftValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const title = (draft.title ?? '').trim();
  const body = (draft.body ?? '').trim();
  const tags = Array.isArray(draft.topics) ? draft.topics : [];

  if (!title && !body) {
    errors.push('视频号标题或视频描述不能同时为空');
  }

  errors.push(
    ...validateCommonTags(
      tags,
      WECHAT_CHANNELS_LIMITS.maxTags,
      WECHAT_CHANNELS_LIMITS.maxTagChars,
      '视频号'
    )
  );

  const desc = composeWechatChannelsDescription(title, body);
  const tagsLen = tags.reduce((acc, tag) => acc + Array.from(tag.replace(/^#+/, '').trim()).length + 2, 0);
  const totalLen = Array.from(desc).length + (tags.length > 0 && desc ? 1 : 0) + tagsLen;
  if (totalLen > WECHAT_CHANNELS_LIMITS.maxDescriptionWithTagsChars) {
    errors.push(
      `视频号描述与话题总长不能超过 ${WECHAT_CHANNELS_LIMITS.maxDescriptionWithTagsChars} 字（当前 ${totalLen} 字）`
    );
  }

  if (media && !media.videoPath) {
    errors.push('请先为视频号稿件绑定本地视频素材（MP4）');
  }
  if (media && !media.coverPath) {
    warnings.push('未选择自定义封面，将沿用视频号默认截取封面帧。');
  }
  warnings.push('登录验证、原创声明与最终发表需作者在视频号官方页面亲自完成。');

  return { valid: errors.length === 0, errors, warnings };
}

/* ============== 2. 只填不发点击白名单守卫 ============== */

export type SafeFillClickIntent =
  | 'focus_field'
  | 'choose_media'
  | 'open_cover'
  | 'select_cover_tab'
  | 'confirm_cover'
  | 'save_draft'
  | 'dismiss_overlay';

export const SAFE_FILL_CLICK_INTENTS: ReadonlySet<string> = new Set<SafeFillClickIntent>([
  'focus_field',
  'choose_media',
  'open_cover',
  'select_cover_tab',
  'confirm_cover',
  'save_draft',
  'dismiss_overlay'
]);

const FORBIDDEN_EXACT_LABELS = new Set([
  '发布',
  '发布作品',
  '发布视频',
  '确认发布',
  '立即发布',
  '提交发布',
  '提交',
  '发表',
  '发表作品',
  '发表动态',
  '定时发表',
  '声明原创',
  '原创声明',
  '提交审核'
]);

const FORBIDDEN_PUBLISH_PATTERN = /(发布|发表|提交审核|一键发|立即发|声明原创|原创声明|定时发表|\bpublish\b|\bpost\s*now\b|\bsubmit\b)/i;

/**
 * Pure fill-only click gate adapted in TypeScript from douyin-fill / kuaishou-fill (MIT).
 * Guarantees platform adapters can NEVER click any publish / scheduled-publish / submit control.
 */
export function decideFillOnlyClick(intent: string, elementText = ''): { allowed: boolean; reason?: string } {
  if (!SAFE_FILL_CLICK_INTENTS.has(intent)) {
    return { allowed: false, reason: `未在只填不发白名单内的点击意图：${intent}` };
  }
  const normalized = (elementText || '').replace(/\s+/g, ' ').trim();
  const compact = normalized.replace(/\s+/g, '');
  if (!compact) {
    if (intent === 'save_draft') {
      return { allowed: false, reason: '保存草稿动作必须命中带明确「草稿」字样的按钮' };
    }
    return { allowed: true };
  }
  if (
    FORBIDDEN_EXACT_LABELS.has(compact) ||
    FORBIDDEN_PUBLISH_PATTERN.test(normalized) ||
    FORBIDDEN_PUBLISH_PATTERN.test(compact)
  ) {
    return { allowed: false, reason: `已拦截触发发布的按钮点击：「${normalized}」（稿窗严格不自动发布）` };
  }
  if (intent === 'save_draft' && !/草稿|draft/i.test(normalized)) {
    return { allowed: false, reason: `已拦截非草稿按钮点击：「${normalized}」` };
  }
  return { allowed: true };
}

/* ============== 3. 平台交付状态（v3） ============== */

export type WebVideoDeliveryStage =
  | 'idle'
  | 'filled_awaiting_confirm'
  | 'draft_save_requested'
  | 'draft_text_verified'
  | 'fallback_exported'
  | 'failed';

export interface WebVideoPlatformStatus {
  stage: WebVideoDeliveryStage;
  filledAt: string | null;
  fillSummary: string;
  filledFields: string[];
  /** 平台草稿按钮仅在实际页面支持时为 true */
  draftSupported: boolean;
  draftSaveRequestedAt: string | null;
  draftTextVerifiedAt: string | null;
  /** 已知平台草稿 ID（视频号等同稿重开核对用，未取到时必须清空为 null） */
  draftId?: string | null;
  /** 能唯一定位同一条草稿的官方编辑地址（未取到时必须清空为 null） */
  draftEditUrl?: string | null;
  /** 仅当读回明确匹配的素材证据时为 true；封面卡片或视频预览不构成素材一致证据 */
  mediaVerified?: boolean;
  /** 保存草稿时的文案快照，用于重开同一条草稿时比对读回内容 */
  savedContent?: {
    title: string;
    body: string;
    topics: string[];
    shortTitle?: string | null;
  } | null;
  lastExportDir: string | null;
  lastError: string | null;
}

export type WebArticleDeliveryStage =
  | 'idle'
  | 'filled_awaiting_confirm'
  | 'draft_save_requested'
  | 'draft_verified'
  | 'fallback_exported'
  | 'failed';

export interface WebArticlePlatformStatus {
  stage: WebArticleDeliveryStage;
  filledAt: string | null;
  fillSummary: string;
  draftId: string | null;
  draftEditUrl: string | null;
  draftSaveRequestedAt: string | null;
  draftVerifiedAt: string | null;
  savedContent?: {
    title: string;
    body: string;
  } | null;
  lastExportDir: string | null;
  lastError: string | null;
}

export interface PublishBundleMissingAsset {
  kind: 'image' | 'video' | 'cover';
  id: string | null;
  /** Display name only; never store an absolute source path in a portable package. */
  name: string | null;
  reason: 'unlinked' | 'not_found' | 'invalid_file' | 'unreadable' | 'copy_failed';
}

export type PublishBundleStatus = 'complete' | 'partial' | 'failed';

export interface ArticleExportBundleResult {
  ok: boolean;
  status?: PublishBundleStatus;
  missingAssets?: PublishBundleMissingAsset[];
  platform: WebArticlePlatformId;
  bundleDir?: string;
  markdownFilePath?: string;
  htmlFilePath?: string;
  videoFilePath?: string;
  coverFilePath?: string;
  manifestFilePath?: string;
  exportedImages?: string[];
  message: string;
  error?: string;
}

export function createDefaultWebArticleStatus(): WebArticlePlatformStatus {
  return {
    stage: 'idle',
    filledAt: null,
    fillSummary: '',
    draftId: null,
    draftEditUrl: null,
    draftSaveRequestedAt: null,
    draftVerifiedAt: null,
    savedContent: null,
    lastExportDir: null,
    lastError: null
  };
}

export type YouTubeUploadStage =
  | 'idle'
  | 'uploading_video'
  | 'uploading_thumbnail'
  | 'uploaded_visibility_unverified'
  | 'uploaded_private'
  | 'uploaded_cover_failed'
  | 'unknown_timeout'
  | 'failed';

export type YouTubeVisibility = 'private' | 'unlisted' | 'public';

export interface YouTubeDeliveryStatus {
  draftDeliveryKey?: string | null;
  videoTargetKey?: string | null;
  videoContentHash?: string | null;
  coverContentHash?: string | null;
  stage: YouTubeUploadStage;
  channelId: string | null;
  channelTitle: string | null;
  videoId: string | null;
  privacyStatus: YouTubeVisibility | null;
  privacyVerified: boolean;
  studioUrl: string | null;
  uploadedAt: string | null;
  thumbnailApplied: boolean;
  thumbnailError: string | null;
  lastError: string | null;
  lastSummary: string;
}

export function createDefaultWebVideoStatus(): WebVideoPlatformStatus {
  return {
    stage: 'idle',
    filledAt: null,
    fillSummary: '',
    filledFields: [],
    draftSupported: false,
    draftSaveRequestedAt: null,
    draftTextVerifiedAt: null,
    lastExportDir: null,
    lastError: null
  };
}

export function createDefaultYouTubeStatus(): YouTubeDeliveryStatus {
  return {
    stage: 'idle',
    channelId: null,
    channelTitle: null,
    videoId: null,
    privacyStatus: null,
    privacyVerified: false,
    studioUrl: null,
    uploadedAt: null,
    thumbnailApplied: false,
    thumbnailError: null,
    lastError: null,
    lastSummary: ''
  };
}

/* ============== 4. 导出发布包与 YouTube 桌面授权/上传契约 ============== */

export interface VideoExportBundleResult {
  ok: boolean;
  status?: PublishBundleStatus;
  missingAssets?: PublishBundleMissingAsset[];
  platform: VideoPlatformId;
  bundleDir?: string;
  captionFilePath?: string;
  manifestFilePath?: string;
  videoFilePath?: string;
  coverFilePath?: string;
  message: string;
  error?: string;
}

export interface YouTubeOAuthConfigInput {
  clientId: string;
  clientSecret?: string;
}

export interface YouTubeAuthStatus {
  configured: boolean;
  authorized: boolean;
  clientId: string;
  hasClientSecret: boolean;
  channelId: string | null;
  channelTitle: string | null;
  channelCustomUrl: string | null;
  tokenStorage: 'safe-storage' | 'session-only' | 'none';
  expiresAt: string | null;
  authInProgress: boolean;
  uploadInProgress: boolean;
  lastError: string | null;
}

export interface YouTubeUploadResponse {
  ok: boolean;
  status:
    | 'uploaded_private'
    | 'uploaded_cover_failed'
    | 'uploaded_visibility_unverified'
    | 'unknown_timeout'
    | 'upload_in_progress'
    | 'auth_required'
    | 'invalid_draft'
    | 'failed';
  message: string;
  videoId?: string;
  privacyStatus?: YouTubeVisibility | null;
  privacyVerified?: boolean;
  studioUrl?: string;
  channelId?: string | null;
  channelTitle?: string | null;
  thumbnailApplied?: boolean;
  thumbnailError?: string;
  error?: string;
}
