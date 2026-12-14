import type { PlatformDraft } from './types';
import type { VideoDraftMedia, VideoDraftValidationResult } from './video-adapters';

/**
 * TikTok 原生视频卡片与 Content Posting Upload API（仅收件箱草稿 video.upload）契约。
 *
 * 参考官方 Content Posting Upload API、Login Kit for Desktop、Status Fetch 文档，以及
 * jamescalam/pointman-tiktok（MIT，commit 847c3b117ed1bea04c39e6327786b49d53a1788e）。
 */

export const TIKTOK_STUDIO_URL = 'https://www.tiktok.com/tiktokstudio/upload';
export const TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
export const TIKTOK_INBOX_SCOPES = ['user.info.basic', 'video.upload'] as const;

export const TIKTOK_MIB = 1024 * 1024;
export const TIKTOK_MIN_CHUNK_BYTES = 5 * TIKTOK_MIB;
export const TIKTOK_MAX_CHUNK_BYTES = 64 * TIKTOK_MIB;
export const TIKTOK_DEFAULT_CHUNK_BYTES = 10 * TIKTOK_MIB;
export const TIKTOK_MAX_VIDEO_BYTES = 4 * 1024 * TIKTOK_MIB; // 4 GiB
export const TIKTOK_MAX_CHUNKS = 1000;

export const TIKTOK_LIMITS = {
  maxCaptionChars: 2200,
  maxTags: 10,
  maxTagChars: 40
} as const;

export type TikTokStage =
  | 'idle'
  | 'configured'
  | 'authorized'
  | 'uploading'
  | 'processing_inbox'
  | 'sent_to_inbox'
  | 'timeout_pending_status'
  | 'failed';

export interface TikTokChunkPlan {
  size: number;
  chunkSize: number;
  totalChunkCount: number;
}

export interface TikTokDeliveryStatus {
  draftDeliveryKey?: string | null;
  videoContentHash?: string | null;
  stage: TikTokStage;
  publishId: string | null;
  uploadStatus: string | null;
  videoAssetId: string | null;
  videoFileFingerprint: string | null;
  uploadedAt: string | null;
  inboxDeliveredAt: string | null;
  failReason: string | null;
  lastExportDir: string | null;
  lastError: string | null;
  lastSummary: string;
}

export interface TikTokBridgeConfigInput {
  baseUrl: string;
  accessToken?: string;
}

export interface TikTokAuthStatusView {
  configured: boolean;
  authorized: boolean;
  baseUrl: string | null;
  tokenPreview?: string;
  persistent: boolean;
  scopes: string[];
  displayName?: string | null;
  openId?: string | null;
  expiresAt?: string | null;
  authInProgress: boolean;
  uploadInProgress: boolean;
  pendingAuthSessionId?: string | null;
  pendingAuthorizeUrl?: string | null;
  notice?: string;
  lastError?: string | null;
}

export interface TikTokStartOAuthResponse {
  ok: boolean;
  sessionId?: string;
  authorizeUrl?: string;
  status: TikTokAuthStatusView;
  canceled?: boolean;
  message: string;
  error?: string;
}

export interface TikTokUploadResponse {
  ok: boolean;
  stage: TikTokStage;
  publishId: string | null;
  uploadStatus: string | null;
  deliveredToInbox: boolean;
  reusedExistingTask?: boolean;
  failReason?: string | null;
  message: string;
  errorCode?: string;
}

export function createDefaultTikTokStatus(): TikTokDeliveryStatus {
  return {
    stage: 'idle',
    publishId: null,
    uploadStatus: null,
    videoAssetId: null,
    videoFileFingerprint: null,
    uploadedAt: null,
    inboxDeliveredAt: null,
    failReason: null,
    lastExportDir: null,
    lastError: null,
    lastSummary: ''
  };
}

/**
 * TikTok 官方 Content Posting FILE_UPLOAD 分块规划：
 * - 视频大小须满足 0 < size <= 4 GiB；
 * - 每块大小钳制在 [5 MiB, 64 MiB]（测试可显式关闭钳制仅用于本地极小文件多块模拟）；
 * - 若 size < chunkSize，单块上传（chunkSize = size, totalChunkCount = 1）；
 * - 否则 count = Math.floor(size / chunkSize)（上限 1000 块），最后一块吸收剩余字节（最大 < 128 MiB）。
 */
export function computeTikTokChunkPlan(
  size: number,
  preferredChunkBytes = TIKTOK_DEFAULT_CHUNK_BYTES,
  options?: { allowSmallTestChunk?: boolean }
): TikTokChunkPlan {
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error('视频文件为空，无法上传至 TikTok 收件箱');
  }
  if (size > TIKTOK_MAX_VIDEO_BYTES) {
    throw new Error('视频文件超过 TikTok 单文件 4 GiB 上限');
  }
  const minChunk = options?.allowSmallTestChunk ? 1024 : TIKTOK_MIN_CHUNK_BYTES;
  let chunk = Math.min(TIKTOK_MAX_CHUNK_BYTES, Math.max(minChunk, Math.floor(preferredChunkBytes)));
  if (size < chunk) {
    return { size, chunkSize: size, totalChunkCount: 1 };
  }
  let count = Math.floor(size / chunk);
  if (count > TIKTOK_MAX_CHUNKS) {
    chunk = Math.min(TIKTOK_MAX_CHUNK_BYTES, Math.ceil(size / TIKTOK_MAX_CHUNKS));
    count = Math.max(1, Math.floor(size / chunk));
  }
  return { size, chunkSize: chunk, totalChunkCount: count };
}

export function getTikTokChunkSpan(plan: TikTokChunkPlan, chunkIndex: number): { from: number; to: number } {
  const from = chunkIndex * plan.chunkSize;
  const to = chunkIndex + 1 === plan.totalChunkCount ? plan.size : from + plan.chunkSize;
  return { from, to };
}

// 解析 TikTok 416 响应的 Content-Range（支持 `bytes 0-5242879/20000000` 与 `bytes */10485760`），返回服务端已接收字节数。
export function parseTikTokReceivedBytes(contentRange: string | null | undefined): number | null {
  if (!contentRange) return null;
  const trimmed = contentRange.trim();
  if (!trimmed.toLowerCase().startsWith('bytes')) return null;
  const spec = trimmed.slice(5).trim();
  const [rangePart = '', totalPart = ''] = spec.split('/');
  if (rangePart.trim() === '*') {
    const received = Number(totalPart.trim());
    if (!Number.isInteger(received) || received < 0) return null;
    return received;
  }
  const parts = rangePart.split('-');
  if (parts.length !== 2) return null;
  const last = Number(parts[1].trim());
  if (!Number.isInteger(last) || last < 0) return null;
  return last + 1;
}

export function resolveTikTokContentType(filePath: string): string {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.webm')) return 'video/webm';
  throw new Error('TikTok 收件箱上传仅支持 MP4、MOV 或 WebM 视频文件');
}

export function composeTikTokCaption(title: string, body: string, topics: readonly string[] = []): string {
  const parts = [title, body]
    .map((s) => String(s || '').replace(/\r\n?/g, '\n').trim())
    .filter(Boolean);
  const hashLine = topics
    .map((t) => String(t || '').replace(/^#+/, '').replace(/\s+/g, '').trim())
    .filter(Boolean)
    .slice(0, TIKTOK_LIMITS.maxTags)
    .map((t) => `#${t}`)
    .join(' ');
  if (hashLine) parts.push(hashLine);
  return parts.join('\n\n');
}

export function validateTikTokDraft(
  draft: Pick<PlatformDraft, 'title' | 'body' | 'topics'>,
  media?: Partial<VideoDraftMedia>
): VideoDraftValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const caption = composeTikTokCaption(draft.title ?? '', draft.body ?? '', draft.topics ?? []);
  if (!caption.trim()) {
    warnings.push('尚未填写短视频文案（可在导出发布包或 TikTok 收件箱中补充）。');
  } else if (Array.from(caption).length > TIKTOK_LIMITS.maxCaptionChars) {
    errors.push(`TikTok 合并文案超过 ${TIKTOK_LIMITS.maxCaptionChars} 字符上限（当前 ${Array.from(caption).length} 字符）`);
  }
  if (media && !media.videoPath) {
    errors.push('请先为 TikTok 稿件绑定本地视频文件（MP4 / MOV / WebM）');
  } else if (media?.videoPath) {
    try {
      resolveTikTokContentType(media.videoPath);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (media && !media.coverPath) {
    warnings.push('未选择自定义封面（TikTok 收件箱上传仅传输视频文件，封面与文案需在 TikTok 内完成）。');
  }
  warnings.push('通过 Content Posting Upload API（video.upload）仅送达 TikTok 收件箱，文案、封面和最终发布由作者在 TikTok 完成。');
  return { valid: errors.length === 0, errors, warnings };
}
