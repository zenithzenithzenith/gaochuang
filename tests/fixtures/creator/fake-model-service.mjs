// 离线假生成器：实现 docs/creator-contract.md §7.2 的 CreatorModelService 形状。
//
// - 不读取任何真实账号、Cookie 或密钥，不发起任何网络请求（不引用 fetch）。
// - 每个平台的脚本按调用顺序消费：成功 / RATE_LIMITED / TIMEOUT / INVALID_MODEL_OUTPUT。
// - 支持 delayMs 与 AbortSignal，用于「取消 / 迟到结果 / 等待期间手稿编辑」场景。
// 说明：这是接口级 fake，不是生产实现；生产 runner 落定后应改为注入本 fake 调用生产派发逻辑。

export const FAKE_MODEL_LABEL = 'fake-model-service（离线桩）';

function emptyDraft(platform) {
  return {
    platform,
    title: '',
    body: '',
    topics: [],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: ''
  };
}

function abortedResult(platform, startedAt) {
  return {
    ok: false,
    platformId: platform,
    modeUsed: 'llm',
    modelLabel: FAKE_MODEL_LABEL,
    error: { code: 'ABORTED', message: '生成已取消（离线桩）', retryable: true },
    latencyMs: Date.now() - startedAt
  };
}

function waitWithSignal(delayMs, signal) {
  return new Promise((resolve) => {
    if (!delayMs || delayMs <= 0) {
      resolve('done');
      return;
    }
    if (signal?.aborted) {
      resolve('aborted');
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve('done');
    }, delayMs);
    function onAbort() {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      resolve('aborted');
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * @param {object} options
 * @param {Record<string, object[]>} [options.scripts] 按平台排列的脚本队列
 * @param {string} [options.modeUsed] 返回的 modeUsed，默认 'structured-local'
 */
export function createFakeModelService(options = {}) {
  const scripts = {};
  for (const [platform, steps] of Object.entries(options.scripts || {})) {
    scripts[platform] = steps.map((step) => ({ ...step }));
  }
  const calls = [];
  let inFlight = 0;

  async function generateForPlatform(input) {
    const platform = input.platformId;
    const startedAt = Date.now();
    calls.push({
      requestId: input.requestId,
      platformId: platform,
      instruction: input.instruction,
      materialIds: (input.materials || []).map((m) => m.id),
      availableImageIds: [...(input.availableImageIds || [])],
      baseDraftTitle: input.currentDraft ? input.currentDraft.title : null,
      rewriteScope: input.rewriteScope ?? null,
      startedAt
    });

    if (input.signal?.aborted) {
      return abortedResult(platform, startedAt);
    }

    const step = scripts[platform]?.shift() || {};
    inFlight += 1;
    try {
      const outcome = await waitWithSignal(step.delayMs ?? 0, input.signal);
      if (outcome === 'aborted') {
        return abortedResult(platform, startedAt);
      }
    } finally {
      inFlight -= 1;
    }

    if (step.error) {
      return {
        ok: false,
        platformId: platform,
        modeUsed: 'llm',
        modelLabel: step.modelLabel || FAKE_MODEL_LABEL,
        error: { ...step.error },
        latencyMs: Date.now() - startedAt
      };
    }

    const base = input.currentDraft || emptyDraft(platform);
    const draft = {
      ...base,
      platform,
      title: step.title || (platform === 'xhs' ? '假想小红书标题' : '假想 CSDN 标题'),
      body: step.body || `${base.body}\n\n[fake-model-service 生成于 request ${input.requestId}]`,
      topics: step.topics || base.topics,
      imageIds: step.imageIds || base.imageIds,
      updatedAt: new Date().toISOString(),
      generatedBy: 'llm',
      modelLabel: step.modelLabel || FAKE_MODEL_LABEL
    };

    return {
      ok: true,
      platformId: platform,
      modeUsed: options.modeUsed || 'structured-local',
      modelLabel: draft.modelLabel,
      draft,
      notice: step.notice,
      latencyMs: Date.now() - startedAt
    };
  }

  return {
    calls,
    get inFlight() {
      return inFlight;
    },
    remaining(platform) {
      return scripts[platform]?.length ?? 0;
    },
    generateForPlatform
  };
}
