/**
 * 统一错误类型与对外错误码。
 * 对外只暴露固定文案，绝不透出微信原始响应、AppSecret、access_token、图片内容。
 */

/** 对外错误码（稳定契约，客户端与文档共同引用）。 */
export const ERROR_CODES = Object.freeze({
  INVALID_REQUEST: 'INVALID_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  TITLE_TOO_LONG: 'TITLE_TOO_LONG',
  CONTENT_TOO_LONG: 'CONTENT_TOO_LONG',
  CONTENT_TOO_LARGE: 'CONTENT_TOO_LARGE',
  COVER_MISSING: 'COVER_MISSING',
  IMAGE_MISSING: 'IMAGE_MISSING',
  IMAGE_INVALID: 'IMAGE_INVALID',
  IMAGE_TOO_LARGE: 'IMAGE_TOO_LARGE',
  UNSUPPORTED_IMAGE_TYPE: 'UNSUPPORTED_IMAGE_TYPE',
  WECHAT_AUTH_FAILED: 'WECHAT_AUTH_FAILED',
  WECHAT_IP_NOT_ALLOWED: 'WECHAT_IP_NOT_ALLOWED',
  WECHAT_PERMISSION_DENIED: 'WECHAT_PERMISSION_DENIED',
  WECHAT_RATE_LIMITED: 'WECHAT_RATE_LIMITED',
  WECHAT_MEDIA_INVALID: 'WECHAT_MEDIA_INVALID',
  WECHAT_API_ERROR: 'WECHAT_API_ERROR',
  WECHAT_TIMEOUT: 'WECHAT_TIMEOUT',
  DRAFT_READBACK_FAILED: 'DRAFT_READBACK_FAILED',
  INTERNAL_ERROR: 'INTERNAL_ERROR'
});

const MESSAGES = Object.freeze({
  INVALID_REQUEST: '请求参数不符合接口约定',
  UNAUTHORIZED: '访问令牌无效',
  NOT_CONFIGURED: '草稿服务尚未完成配置',
  TITLE_TOO_LONG: '标题超过公众号限制（最多 32 个字）',
  CONTENT_TOO_LONG: '正文超过公众号限制（少于 2 万字符）',
  CONTENT_TOO_LARGE: '正文 HTML 超过公众号限制（小于 1 MB）',
  COVER_MISSING: '缺少封面图片，请指定 images 中存在的 coverImageId',
  IMAGE_MISSING: '正文引用的图片不在 images 列表中',
  IMAGE_INVALID: '图片数据不是有效的 base64 或 mime 类型不受支持',
  IMAGE_TOO_LARGE: '图片超过公众号限制大小',
  UNSUPPORTED_IMAGE_TYPE: '图片格式不受公众号支持',
  WECHAT_AUTH_FAILED: '公众号凭据无效或 access_token 已失效',
  WECHAT_IP_NOT_ALLOWED: '服务器出口 IP 不在公众号 IP 白名单中',
  WECHAT_PERMISSION_DENIED: '该公众号未获准调用草稿箱接口',
  WECHAT_RATE_LIMITED: '公众号接口调用频率受限，请稍后重试',
  WECHAT_MEDIA_INVALID: '草稿或素材 media_id 无效',
  WECHAT_API_ERROR: '公众号接口返回错误',
  WECHAT_TIMEOUT: '调用公众号接口超时',
  DRAFT_READBACK_FAILED: '草稿已保存，但回读校验失败',
  INTERNAL_ERROR: '草稿服务内部错误'
});

/** 默认 HTTP 状态码。 */
const STATUS = Object.freeze({
  INVALID_REQUEST: 400,
  UNAUTHORIZED: 401,
  NOT_CONFIGURED: 503,
  TITLE_TOO_LONG: 400,
  CONTENT_TOO_LONG: 400,
  CONTENT_TOO_LARGE: 413,
  COVER_MISSING: 400,
  IMAGE_MISSING: 400,
  IMAGE_INVALID: 400,
  IMAGE_TOO_LARGE: 413,
  UNSUPPORTED_IMAGE_TYPE: 400,
  WECHAT_AUTH_FAILED: 502,
  WECHAT_IP_NOT_ALLOWED: 403,
  WECHAT_PERMISSION_DENIED: 403,
  WECHAT_RATE_LIMITED: 429,
  WECHAT_MEDIA_INVALID: 400,
  WECHAT_API_ERROR: 502,
  WECHAT_TIMEOUT: 504,
  DRAFT_READBACK_FAILED: 502,
  INTERNAL_ERROR: 500
});

export class BridgeError extends Error {
  /**
   * @param {keyof typeof ERROR_CODES} code 对外错误码
   * @param {object} [options]
   * @param {string} [options.message] 覆盖默认文案（不得包含敏感信息）
   * @param {number} [options.httpStatus]
   * @param {boolean} [options.retryable]
   */
  constructor(code, options = {}) {
    const safeCode = ERROR_CODES[code] ? code : 'INTERNAL_ERROR';
    super(options.message ?? MESSAGES[safeCode] ?? MESSAGES.INTERNAL_ERROR);
    this.name = 'BridgeError';
    this.code = safeCode;
    this.httpStatus = options.httpStatus ?? STATUS[safeCode] ?? 500;
    this.retryable = options.retryable ?? false;
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, retryable: this.retryable } };
  }
}

export class WechatApiError extends Error {
  /**
   * @param {keyof typeof ERROR_CODES} code
   * @param {object} [options]
   * @param {number} [options.errcode]
   * @param {number} [options.httpStatus]
   * @param {string} [options.detail] 仅内部使用，不对外输出
   */
  constructor(code, options = {}) {
    const safeCode = ERROR_CODES[code] ? code : 'WECHAT_API_ERROR';
    super(MESSAGES[safeCode] ?? MESSAGES.WECHAT_API_ERROR);
    this.name = 'WechatApiError';
    this.code = safeCode;
    this.errcode = options.errcode;
    this.httpStatus = options.httpStatus;
    this.detail = options.detail;
    this.retryable = safeCode === 'WECHAT_RATE_LIMITED' || safeCode === 'WECHAT_TIMEOUT';
  }

  toBridgeError() {
    return new BridgeError(this.code, { retryable: this.retryable });
  }
}

/** 微信 errcode → 对外错误码。未命中时回落到通用错误。 */
export function mapWechatErrcode(errcode) {
  switch (errcode) {
    case 40001:
    case 40002:
    case 40013:
    case 40125:
    case 41004:
    case 42001:
      return 'WECHAT_AUTH_FAILED';
    case 40164:
      return 'WECHAT_IP_NOT_ALLOWED';
    case 48001:
    case 50001:
      return 'WECHAT_PERMISSION_DENIED';
    case 45009:
    case 45011:
      return 'WECHAT_RATE_LIMITED';
    case 40007:
      return 'WECHAT_MEDIA_INVALID';
    case 40005:
      return 'UNSUPPORTED_IMAGE_TYPE';
    case 40009:
      return 'IMAGE_TOO_LARGE';
    default:
      return 'WECHAT_API_ERROR';
  }
}