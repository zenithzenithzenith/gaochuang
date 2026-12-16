import type { PlatformDraft } from '../../shared/types';
import {
  KUAISHOU_PHOTO_CAPTION_MAX,
  KUAISHOU_PHOTO_COMPRESS_TARGET_MAX,
  KUAISHOU_PHOTO_COMPRESS_TARGET_MIN,
  kuaishouPhotoPlainText
} from '../../shared/kuaishou-photo';
import { parseModelJson } from './creator-model';

export const KUAISHOU_PRE_COMPRESS_REVISION_REASON = '快手图文自动压缩前原稿';

export interface KuaishouCompressModelRequest {
  system: string;
  user: string;
  maxTokens: number;
  json: true;
  signal?: AbortSignal;
}

export type KuaishouCompressModelResponse =
  | { ok: true; text: string; modelLabel: string }
  | { ok: false; code?: string; message: string };

export interface KuaishouCompressionInput {
  draft: PlatformDraft;
  initialDraftKey: string;
  getCurrentDraftKey: () => string;
  initialPageKey: string | null;
  getCurrentPageKey: () => string | null;
  callModel: (req: KuaishouCompressModelRequest) => Promise<KuaishouCompressModelResponse>;
  commitCompressedDraft: (compressedDraft: PlatformDraft) => Promise<{
    ok: boolean;
    originalRevisionId?: string;
    effectiveDraftKey?: string;
    error?: string;
  }>;
  onStatus?: (message: string) => void;
  signal?: AbortSignal;
}

export interface KuaishouCompressionReceipt {
  originalRevisionId: string;
  originalLength: number;
  compressedLength: number;
  modelLabel: string;
  effectiveDraftKey: string;
}

export type KuaishouCompressionResult =
  | {
      status: 'within_limit';
      draft: PlatformDraft;
      plainLength: number;
      apiCalls: 0;
    }
  | {
      status: 'compressed';
      draft: PlatformDraft;
      receipt: KuaishouCompressionReceipt;
      apiCalls: 1;
    }
  | {
      status: 'failed';
      reason:
        | 'empty_draft'
        | 'model_unconfigured'
        | 'api_failed'
        | 'invalid_output'
        | 'still_over_limit'
        | 'draft_changed'
        | 'page_changed'
        | 'save_failed';
      message: string;
      apiCalls: 0 | 1;
    };

const COMPRESS_SYSTEM_PROMPT = [
  '你是「稿窗」专业中文编辑助手。请把用户的快手图文稿件精炼改写为自然流畅的纯文本。',
  `硬性要求：标题与正文按「标题 + 换行 + 正文」合并后的总字数（UTF-16 字符数，含标题、换行与标点）建议控制在 ${KUAISHOU_PHOTO_COMPRESS_TARGET_MIN}～${KUAISHOU_PHOTO_COMPRESS_TARGET_MAX} 字以内，绝对不得超过 ${KUAISHOU_PHOTO_CAPTION_MAX} 字。`,
  '内容要求：',
  '1. 必须做语义精炼和结构紧凑化，绝对禁止直接截取前 500 字或机械删掉末尾段落。',
  '2. 尽量保留原标题核心表达、主要观点、事实、数字、专有名词、重要限制条件和原有写作风格。',
  '3. 使用干净的纯文本输出，不要使用 Markdown 标记（如 ##、**、*、```、>），可保留自然空行与项目符号（•）。',
  '4. 仅输出合法 JSON 对象：{"title": "单行标题", "body": "精炼后的正文"}，不要输出多余说明。'
].join('\n');

/**
 * 仅用于快手图文（非视频）：
 * 1. 先在本地执行 Markdown 纯文本转换并按快手实际合并口径计数；
 * 2. <= 500 字直接放行（0 次 API 调用）；
 * 3. > 500 字最多调用一次已配置的 AI API，绝不截断；
 * 4. 校验长度、稿件版本与网页未变化后，先保存原稿版本再应用压缩稿，由调用方继续原填入流程。
 */
export async function compressKuaishouPhotoIfNeeded(
  input: KuaishouCompressionInput
): Promise<KuaishouCompressionResult> {
  const plain = kuaishouPhotoPlainText(input.draft.title, input.draft.body);
  if (!plain.body.trim()) {
    return {
      status: 'failed',
      reason: 'empty_draft',
      message: '快手图文正文为空，未压缩也未写入。',
      apiCalls: 0
    };
  }

  if (plain.length <= KUAISHOU_PHOTO_CAPTION_MAX) {
    return {
      status: 'within_limit',
      draft: input.draft,
      plainLength: plain.length,
      apiCalls: 0
    };
  }

  if (input.getCurrentDraftKey() !== input.initialDraftKey) {
    return {
      status: 'failed',
      reason: 'draft_changed',
      message: '快手图文稿件已变化，已停止自动压缩与写入，原稿未改动。',
      apiCalls: 0
    };
  }

  if (input.initialPageKey !== null && input.getCurrentPageKey() !== input.initialPageKey) {
    return {
      status: 'failed',
      reason: 'page_changed',
      message: '快手编辑页已变化，已停止自动压缩与写入，原稿已保留。',
      apiCalls: 0
    };
  }

  input.onStatus?.(`正在智能压缩（当前 ${plain.length} 字，目标 ${KUAISHOU_PHOTO_COMPRESS_TARGET_MIN}～${KUAISHOU_PHOTO_COMPRESS_TARGET_MAX} 字）…`);

  let response: KuaishouCompressModelResponse;
  try {
    response = await input.callModel({
      system: COMPRESS_SYSTEM_PROMPT,
      user: JSON.stringify(
        {
          task: '快手图文智能精炼压缩',
          currentCombinedLength: plain.length,
          targetRange: `${KUAISHOU_PHOTO_COMPRESS_TARGET_MIN}-${KUAISHOU_PHOTO_COMPRESS_TARGET_MAX}`,
          hardLimit: KUAISHOU_PHOTO_CAPTION_MAX,
          countRule: 'title + "\\n" + body 的 UTF-16 字符总数（含换行和标点）',
          title: plain.title,
          body: plain.body
        },
        null,
        2
      ),
      maxTokens: 1600,
      json: true,
      ...(input.signal ? { signal: input.signal } : {})
    });
  } catch (err) {
    return {
      status: 'failed',
      reason: 'api_failed',
      message: `快手图文智能压缩调用失败（${err instanceof Error ? err.message : '网络或模型异常'}），已停止写入并保留原稿。`,
      apiCalls: 1
    };
  }

  if (!response.ok) {
    const isUnconfigured = response.code === 'model_unconfigured' || response.code === 'key_missing' || response.code === 'invalid_config';
    return {
      status: 'failed',
      reason: isUnconfigured ? 'model_unconfigured' : 'api_failed',
      message: isUnconfigured
        ? `${response.message}（快手图文原稿已保留，未写入网页）`
        : `快手图文智能压缩失败：${response.message}。已停止写入并保留原稿。`,
      apiCalls: isUnconfigured ? 0 : 1
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = parseModelJson(response.text);
  } catch {
    return {
      status: 'failed',
      reason: 'invalid_output',
      message: 'AI 压缩返回格式无效，未能解析压缩结果。已停止写入并保留原稿。',
      apiCalls: 1
    };
  }

  const rawTitle = typeof parsed.title === 'string' && parsed.title.trim()
    ? parsed.title.replace(/[\r\n]+/g, ' ').trim()
    : plain.title;
  const rawBody = typeof parsed.body === 'string' ? parsed.body.trim() : '';
  if (!rawBody) {
    return {
      status: 'failed',
      reason: 'invalid_output',
      message: 'AI 压缩未返回有效正文，已停止写入并保留原稿。',
      apiCalls: 1
    };
  }

  const compressedPlain = kuaishouPhotoPlainText(rawTitle, rawBody);
  if (!compressedPlain.body.trim()) {
    return {
      status: 'failed',
      reason: 'invalid_output',
      message: 'AI 压缩正文清洗后为空，已停止写入并保留原稿。',
      apiCalls: 1
    };
  }

  if (compressedPlain.length > KUAISHOU_PHOTO_CAPTION_MAX) {
    return {
      status: 'failed',
      reason: 'still_over_limit',
      message: `智能压缩后仍为 ${compressedPlain.length} 字（超过 ${KUAISHOU_PHOTO_CAPTION_MAX} 字上限），不会截断，已停止写入并保留原稿。`,
      apiCalls: 1
    };
  }

  if (input.getCurrentDraftKey() !== input.initialDraftKey) {
    return {
      status: 'failed',
      reason: 'draft_changed',
      message: '智能压缩期间本地稿件已被修改，已取消替换和写入，保留你的最新稿件。',
      apiCalls: 1
    };
  }

  if (input.initialPageKey !== null && input.getCurrentPageKey() !== input.initialPageKey) {
    return {
      status: 'failed',
      reason: 'page_changed',
      message: '智能压缩期间快手编辑页已发生变化，已停止写入并保留原稿。',
      apiCalls: 1
    };
  }

  const compressedDraft: PlatformDraft = {
    ...input.draft,
    title: compressedPlain.title,
    body: compressedPlain.body,
    updatedAt: new Date().toISOString(),
    generatedBy: 'llm',
    modelLabel: response.modelLabel ? `${response.modelLabel} · 智能压缩` : 'AI 智能压缩'
  };

  const committed = await input.commitCompressedDraft(compressedDraft);
  if (!committed.ok || !committed.originalRevisionId) {
    return {
      status: 'failed',
      reason: 'save_failed',
      message: committed.error || '未能保留原稿版本或保存压缩稿，已停止写入并保留原稿。',
      apiCalls: 1
    };
  }

  return {
    status: 'compressed',
    draft: compressedDraft,
    receipt: {
      originalRevisionId: committed.originalRevisionId,
      originalLength: plain.length,
      compressedLength: compressedPlain.length,
      modelLabel: response.modelLabel,
      effectiveDraftKey: committed.effectiveDraftKey ?? ''
    },
    apiCalls: 1
  };
}
