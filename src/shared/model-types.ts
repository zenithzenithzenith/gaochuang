// 第三方模型服务的共享类型。独立成文件，避免与 types.ts 冲突。
// 渲染进程只会收到 ModelSettingsView（不含明文 Key）。

import type { FactCheckReport, PlatformDraft, PlatformId } from './types';

export type ModelProtocol = 'openai-compatible' | 'gemini';
export type ModelMode = 'auto' | 'llm' | 'structured-local';
export type VisionSupport = 'yes' | 'no' | 'unknown';
export type KeyStorage = 'safe-storage' | 'session-only' | 'none';

export type ModelErrorKind =
  | 'invalid_config'
  | 'key_missing'
  | 'auth'
  | 'rate_limited'
  | 'quota'
  | 'timeout'
  | 'cancelled'
  | 'network'
  | 'redirect_refused'
  | 'tls_required'
  | 'bad_request'
  | 'model_not_found'
  | 'context_too_long'
  | 'vision_unsupported'
  | 'empty_output'
  | 'content_filtered'
  | 'invalid_response'
  | 'server_error';

/** 固定描述的错误，不包含上游响应内容或密钥。 */
export interface ModelErrorInfo {
  kind: ModelErrorKind;
  message: string;
  retryable: boolean;
  httpStatus?: number;
}

export interface ModelListEntry {
  id: string;
  source: 'discovered' | 'manual';
}

export interface ConnectionTestSummary {
  ok: boolean;
  model: string;
  latencyMs: number;
  attempts: number;
  testedAt: string;
  error?: ModelErrorInfo;
}

/** 连接测试的即时结果；sample 只返回给界面，不写入 lastTest。 */
export interface ConnectionTestResult extends ConnectionTestSummary {
  sample?: string;
}

export interface ModelDiscoveryResult {
  ok: boolean;
  models: string[];
  error?: ModelErrorInfo;
}

export interface ConnectionView {
  id: string;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  vision: VisionSupport;
  models: ModelListEntry[];
  hasApiKey: boolean;
  keyStorage: KeyStorage;
  /** 已保存的 Key 绑定的端点与当前不一致，需要重新输入 Key。 */
  keyNeedsReentry: boolean;
  lastTest: ConnectionTestSummary | null;
  updatedAt: string;
}

export type ApiKeyInput =
  | { action: 'keep' }
  | { action: 'set'; value: string }
  | { action: 'clear' };

export interface ConnectionInput {
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  vision: VisionSupport;
  apiKey: ApiKeyInput;
}

/** Model checks use saved settings or a one-off, non-persisted form. */
export type ConnectionTarget =
  | { kind: 'saved'; id: string }
  | { kind: 'draft'; baseId?: string; input: ConnectionInput };

export interface ModelSettingsView {
  mode: ModelMode;
  activeConnectionId: string | null;
  connections: ConnectionView[];
  secretStorageAvailable: boolean;
  /** 设置是否已持久化；为 false 时表示迁移等待加密可用，本次修改仅在内存中。 */
  persistent: boolean;
}

/** 主进程内部使用的运行时连接（含明文 Key），不可跨 IPC 发送。 */
export interface ConnectionRuntime {
  id: string;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  vision: VisionSupport;
  apiKey: string | null;
  revision: number;
}

export type CreatorErrorCode =
  | 'INVALID_REQUEST'
  | 'NO_OPEN_PLATFORM'
  | 'PLATFORM_NOT_OPEN'
  | 'AUTH_MISSING'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'INVALID_MODEL_OUTPUT'
  | 'ABORTED'
  | 'INTERNAL_ERROR';

export interface CreatorError {
  code: CreatorErrorCode;
  message: string;
  retryable: boolean;
  httpStatus?: number;
}

export interface CreatorMaterialInput {
  id: string;
  kind: 'text' | 'snippet' | 'image' | 'video';
  title: string;
  content: string;
  imageNames?: string[];
}

export interface CreatorImageInput {
  id: string;
  name: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  /** 不含 data: 前缀的 base64 内容。 */
  base64: string;
}

export interface CreatorModelSettings {
  mode: ModelMode;
  runtime: ConnectionRuntime | null;
  /** runtime 为 null 时说明原因（如缺少 Key）。 */
  runtimeError?: ModelErrorInfo;
}

/** 对应 creator-contract.md §7.2 的 CreatorModelPlatformInput。 */
export interface CreatorModelPlatformInput {
  requestId: string;
  platformId: PlatformId;
  instruction: string;
  materials: CreatorMaterialInput[];
  currentDraft: PlatformDraft | null;
  counterpartDraft?: PlatformDraft | null;
  availableImageIds: string[];
  /** 用户在草稿页勾选的图片；只有这些图片会被发送给视觉模型。 */
  selectedImageIds: string[];
  images?: CreatorImageInput[];
  rewriteScope?: { paragraphIndex: number | null } | null;
  settings: CreatorModelSettings;
  sharedArticle?: boolean;
  signal?: AbortSignal;
}

/** 对应 creator-contract.md §7.2 的 CreatorModelPlatformOutput。 */
export interface CreatorModelPlatformOutput {
  ok: boolean;
  /** 本地改写未产生实质内容变动时为 true */
  noChange?: boolean;
  requestId: string;
  platformId: PlatformId;
  modeUsed: 'llm' | 'structured-local';
  modelLabel: string;
  draft?: PlatformDraft;
  factCheck?: FactCheckReport;
  notice?: string;
  error?: CreatorError;
  latencyMs: number;
}
