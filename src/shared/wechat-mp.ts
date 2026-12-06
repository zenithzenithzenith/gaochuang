/**
 * 公众号（wechat-mp）在稿窗内的类型契约。
 * 主进程服务实现见 src/main/services/wechat-mp-service.ts；
 * access_token 只在主进程内存，绝不通过 IPC 或项目档案泄漏到渲染进程或磁盘。
 */

import type { PlatformDraft } from './types';

export type WechatMpStage =
  | 'idle'
  | 'configured'
  | 'permission_missing'
  | 'save_requested'
  | 'saved_pending_verify'
  | 'saved_verified'
  | 'failed';

export interface WechatMpConfigInput {
  appId: string;
  appSecret: string;
  label?: string;
}

/**
 * 渲染进程可见的状态视图。
 * 严格不包含 access_token、appSecret 明文或密文；仅暴露掩码后的 appIdPreview 与阶段信息。
 */
export interface WechatMpAuthStatusView {
  configured: boolean;
  authorized: boolean;
  hasAppId: boolean;
  hasAppSecret: boolean;
  appIdPreview?: string;
  label?: string;
  persistent: boolean;
  notice?: string;
  stage: WechatMpStage;
  lastVerifiedAt?: string;
  lastError?: string;
  permissionEvidence: 'unverified';
  prerequisites: readonly string[];
}

/** 项目档案里保存的公众号交付回执（不含任何 secret / token）。 */
export interface WechatMpDeliveryStatus {
  stage: WechatMpStage;
  mediaId: string | null;
  titleSnapshot: string;
  lastSavedAt: string | null;
  lastVerifiedAt: string | null;
  lastExportDir: string | null;
  lastError: string | null;
  lastSummary: string;
  /** 权限证据常亮 unverified，直到作者本人到官方后台核实。 */
  permissionEvidence: 'unverified';
}

export interface WechatMpArticlePayload {
  title: string;
  author?: string;
  digest?: string;
  content: string;
  contentSource?: string;
  coverLocalPath?: string;
  coverMediaId?: string;
  thumbMediaId?: string;
  needOpenComment?: 0 | 1;
  canCommentFans?: 0 | 1;
}

export interface WechatMpSaveDraftRequest {
  article: WechatMpArticlePayload;
}

export interface WechatMpSaveDraftResponse {
  stage: WechatMpStage;
  mediaId?: string;
  article?: WechatMpArticlePayload;
  message: string;
  errcode?: number | 'local_no_config' | 'local_no_permission' | 'local_network_error';
}

export interface WechatMpGetDraftResponse {
  stage: WechatMpStage;
  article?: WechatMpArticlePayload;
  message: string;
  errcode?: number | 'local_no_config' | 'local_no_permission' | 'local_network_error';
}

export function createDefaultWechatMpStatus(): WechatMpDeliveryStatus {
  return {
    stage: 'idle',
    mediaId: null,
    titleSnapshot: '',
    lastSavedAt: null,
    lastVerifiedAt: null,
    lastExportDir: null,
    lastError: null,
    lastSummary: '',
    permissionEvidence: 'unverified'
  };
}

/** 从 PlatformDraft 生成远端草稿所需的 article（正文保留 HTML，图片需先上传素材）。 */
export function draftToWechatMpArticle(draft: PlatformDraft, thumbMediaId?: string | null): WechatMpArticlePayload {
  return {
    title: draft.title ?? '',
    content: draft.body ?? '',
    digest: (draft.body ?? '').slice(0, 120),
    thumbMediaId: thumbMediaId ?? undefined
  };
}
