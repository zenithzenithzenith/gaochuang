import type {
  CreatorError,
  CreatorErrorCode,
  ModelErrorInfo,
  ModelErrorKind
} from '../../shared/model-types';

const DEFAULTS: Record<ModelErrorKind, { message: string; retryable: boolean }> = {
  invalid_config: { message: '模型连接配置无效，请检查名称、Base URL 与模型', retryable: false },
  key_missing: { message: '缺少可用的 API Key，请在设置中输入', retryable: false },
  auth: { message: '鉴权失败：请检查 API Key 与端点是否匹配', retryable: false },
  rate_limited: { message: '请求被限流，请稍后重试', retryable: true },
  quota: { message: '账户额度不足或已用尽，请检查服务商账单', retryable: false },
  timeout: { message: '请求超时', retryable: true },
  cancelled: { message: '请求已取消', retryable: true },
  network: { message: '网络请求失败，请检查网络或端点地址', retryable: true },
  redirect_refused: {
    message: '端点返回了重定向，已拒绝跟随（凭据不会被转发），请填写最终地址',
    retryable: false
  },
  tls_required: { message: '非本机地址必须使用 HTTPS', retryable: false },
  bad_request: { message: '上游拒绝了请求参数', retryable: false },
  model_not_found: { message: '上游找不到该模型或端点，请检查模型名与 Base URL', retryable: false },
  context_too_long: { message: '输入内容超过模型上下文上限，请缩短素材', retryable: false },
  vision_unsupported: { message: '当前模型不支持图片输入', retryable: false },
  empty_output: { message: '模型已响应，但没有返回可用正文', retryable: true },
  content_filtered: { message: '内容被上游安全策略拦截', retryable: false },
  invalid_response: { message: '上游响应格式不符合预期', retryable: true },
  server_error: { message: '上游服务暂时不可用（5xx）', retryable: true }
};

/** 内部异常：携带固定描述的错误信息。 */
export class ModelCallError extends Error {
  readonly info: ModelErrorInfo;
  /** 仅供内部重试判断（如 max_tokens 参数名），不对外暴露。 */
  readonly tokenParamHint: boolean;

  constructor(kind: ModelErrorKind, httpStatus?: number, tokenParamHint = false, readonly outputLimitHit = false) {
    const meta = DEFAULTS[kind];
    super(meta.message);
    this.name = 'ModelCallError';
    this.info = {
      kind,
      message: meta.message,
      retryable: meta.retryable,
      ...(httpStatus !== undefined ? { httpStatus } : {})
    };
    this.tokenParamHint = tokenParamHint;
  }
}

export function modelError(kind: ModelErrorKind, httpStatus?: number): ModelErrorInfo {
  return new ModelCallError(kind, httpStatus).info;
}

/**
 * 按 HTTP 状态与上游响应体分类。响应体只用于判断类别，
 * 不会进入返回的消息文本。
 */
export function classifyHttpStatus(status: number, body: string): ModelCallError {
  if (status === 401 || status === 403) return new ModelCallError('auth', status);
  if (status === 404) return new ModelCallError('model_not_found', status);
  if (status === 429) {
    return new ModelCallError(/quota|insufficient|billing|余额|额度/i.test(body) ? 'quota' : 'rate_limited', status);
  }
  if (status >= 500) return new ModelCallError('server_error', status);
  if (status === 413 || /context[_ ]length|too many tokens|maximum context|too long/i.test(body)) {
    return new ModelCallError('context_too_long', status);
  }
  if (/api key not valid|API_KEY_INVALID|api_key_invalid/i.test(body)) {
    return new ModelCallError('auth', status);
  }
  if (/image|vision|multimodal|inline_data|image_url/i.test(body)) {
    return new ModelCallError('vision_unsupported', status);
  }
  if (/content[_ ]filter|safety|blocked/i.test(body)) {
    return new ModelCallError('content_filtered', status);
  }
  const tokenParamHint = /max_completion_tokens|max_tokens/i.test(body);
  return new ModelCallError('bad_request', status, tokenParamHint);
}

const CREATOR_CODE: Partial<Record<ModelErrorKind, CreatorErrorCode>> = {
  key_missing: 'AUTH_MISSING',
  auth: 'AUTH_MISSING',
  rate_limited: 'RATE_LIMITED',
  quota: 'RATE_LIMITED',
  timeout: 'TIMEOUT',
  cancelled: 'ABORTED',
  network: 'NETWORK_ERROR',
  redirect_refused: 'NETWORK_ERROR',
  tls_required: 'INVALID_REQUEST',
  invalid_config: 'INVALID_REQUEST',
  empty_output: 'INVALID_MODEL_OUTPUT',
  content_filtered: 'INVALID_MODEL_OUTPUT',
  invalid_response: 'INVALID_MODEL_OUTPUT'
};

/** 把模型层错误映射为 creator-contract.md §3 的 CreatorError。 */
export function toCreatorError(info: ModelErrorInfo): CreatorError {
  return {
    code: CREATOR_CODE[info.kind] ?? 'INTERNAL_ERROR',
    message: info.message,
    retryable: info.retryable,
    ...(info.httpStatus !== undefined ? { httpStatus: info.httpStatus } : {})
  };
}
