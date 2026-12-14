/**
 * 公众号（wechat-mp）在稿窗内的类型契约。
 *
 * 桌面端只连接账号方自建的草稿桥接服务（tools/wechat-draft-bridge），
 * 不持有公众号 AppID / AppSecret；桥接令牌经系统安全存储加密保存。
 * access_token 只在桥接服务进程的内存中，绝不进入渲染进程或项目档案。
 */

export type WechatMpStage =
  | 'idle'
  | 'configured'
  | 'permission_missing'
  | 'save_requested'
  | 'saved_pending_verify'
  | 'saved_verified'
  | 'failed';

export interface WechatMpConfigInput {
  /** 桥接服务地址，如 https://draft.example.com 或 http://127.0.0.1:8788 */
  baseUrl: string;
  /** 桥接服务访问令牌（Bearer），至少 16 字符 */
  accessToken: string;
  label?: string;
}

/**
 * 渲染进程可见的状态视图。
 * 严格不包含 AppSecret、access_token 或桥接令牌明文；仅暴露掩码。
 */
export interface WechatMpAuthStatusView {
  configured: boolean;
  /** Only an authenticated bridge health response; not proof of公众号 permissions. */
  authorized: boolean;
  connection: 'unconfigured' | 'unchecked' | 'authenticated' | 'invalid_token' | 'unreachable' | 'unsupported';
  hasBaseUrl: boolean;
  hasAccessToken: boolean;
  baseUrl?: string;
  tokenPreview?: string;
  label?: string;
  persistent: boolean;
  notice?: string;
  stage: WechatMpStage;
  lastVerifiedAt?: string;
  lastError?: string;
  /** 权限证据常亮 unverified，直到作者本人到官方后台/账号后台核实。 */
  permissionEvidence: 'unverified';
  prerequisites: readonly string[];
}

/** 项目档案里保存的公众号交付回执（不含任何 secret / token）。 */
export interface WechatMpDeliveryStatus {
  stage: WechatMpStage;
  /** 公众号草稿 media_id（draft/add 或 draft/update 的草稿 ID）。 */
  mediaId: string | null;
  /** 封面永久素材 media_id，与草稿 media_id 严格分开。 */
  coverMediaId: string | null;
  titleSnapshot: string;
  /** 保存时正文 HTML 的 SHA-256，用于回读一致性判断。 */
  contentHash: string | null;
  lastSavedAt: string | null;
  lastVerifiedAt: string | null;
  lastExportDir: string | null;
  /** Persisted before draft/add. Remains set when the result could be unknown. */
  firstCreatePendingAt: string | null;
  lastError: string | null;
  lastSummary: string;
  /** 已知草稿 ID 但回读未通过/超时，界面必须显示「待核对」。 */
  pendingVerification: boolean;
  permissionEvidence: 'unverified';
}

export interface WechatMpDraftArticleView {
  title: string;
  content: string;
}

export interface WechatMpSaveDraftRequest {
  /** 有值表示更新原草稿；省略表示新建。 */
  mediaId?: string;
  title: string;
  body: string;
  /** 正文图片素材 ID，对应 project.material.images。 */
  bodyImageIds: string[];
  /** 封面素材 ID，对应 project.material.images。 */
  coverAssetId: string;
}

export type WechatMpLocalErrcode =
  | 'local_no_config'
  | 'local_no_bridge'
  | 'local_network_error'
  | 'local_timeout'
  | 'local_invalid_cover'
  | 'local_readback_mismatch'
  | 'local_missing_asset'
  | 'local_save_in_flight'
  | 'local_create_uncertain'
  | 'local_create_not_journaled';

export type WechatMpBridgeErrcode =
  | 'WECHAT_PERMISSION_DENIED'
  | 'WECHAT_IP_NOT_ALLOWED'
  | 'WECHAT_TIMEOUT'
  | 'WECHAT_API_ERROR'
  | 'TITLE_TOO_LONG'
  | 'COVER_MISSING'
  | 'IMAGE_MISSING'
  | 'IMAGE_INVALID'
  | 'UNSUPPORTED_IMAGE_TYPE'
  | 'CONTENT_TOO_LONG'
  | 'CONTENT_TOO_LARGE'
  | 'UNAUTHORIZED';

export interface WechatMpSaveDraftResponse {
  stage: WechatMpStage;
  mediaId?: string;
  coverMediaId?: string;
  article?: WechatMpDraftArticleView;
  message: string;
  pendingVerification?: boolean;
  warning?: string;
  errcode?: number | WechatMpLocalErrcode | WechatMpBridgeErrcode;
}

export interface WechatMpGetDraftResponse {
  stage: WechatMpStage;
  mediaId?: string;
  coverMediaId?: string;
  article?: WechatMpDraftArticleView;
  message: string;
  pendingVerification?: boolean;
  warning?: string;
  errcode?: number | WechatMpLocalErrcode | WechatMpBridgeErrcode;
}

export function createDefaultWechatMpStatus(): WechatMpDeliveryStatus {
  return {
    stage: 'idle',
    mediaId: null,
    coverMediaId: null,
    titleSnapshot: '',
    contentHash: null,
    lastSavedAt: null,
    lastVerifiedAt: null,
    lastExportDir: null,
    firstCreatePendingAt: null,
    lastError: null,
    lastSummary: '',
    pendingVerification: false,
    permissionEvidence: 'unverified'
  };
}
