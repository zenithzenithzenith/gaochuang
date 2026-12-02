// 离线假填入适配器：实现 adapter:inspect / fill / save-draft / verify-reopened / probe-input-echo
// 的返回形状（AdapterResult），并记录每一次调用。
//
// 仅用于断言「谁在什么时候调用了网页写入通道」；不打开平台页面、不读写 DOM、不发起网络请求。
// 生产适配器（src/main/adapters/*.ts）需要 WebContents，当前基线没有可注入入口。

const DEFAULT_OUTCOMES = {
  inspect: { ok: true, status: 'editor_ready', message: '离线桩：编辑页已就绪' },
  fill: { ok: true, status: 'filled', message: '离线桩：已填入标题、正文与话题' },
  saveDraft: { ok: true, status: 'draft_saved', message: '离线桩：草稿已保存' },
  verifyReopened: { ok: true, status: 'verified', message: '离线桩：重开页与本地手稿一致' },
  probeInputEcho: { ok: true, status: 'echo_ok', message: '离线桩：输入回显正常' }
};

function normalizeOutcome(platform, method, raw) {
  if (raw instanceof Error) {
    return {
      ok: false,
      platform,
      status: 'adapter_error',
      message: raw.message
    };
  }
  return {
    ok: raw.ok !== false,
    platform,
    status: raw.status || 'unknown',
    message: raw.message || '',
    ...(raw.details ? { details: { ...raw.details } } : {}),
    ...(raw.manualSteps ? { manualSteps: [...raw.manualSteps] } : {})
  };
}

/**
 * @param {object} [options]
 * @param {Record<string, object[]>} [options.outcomes] 键为 `${method}:${platform}`，按调用顺序消费
 */
export function createFakeFillAdapter(options = {}) {
  const scripts = {};
  for (const [key, steps] of Object.entries(options.outcomes || {})) {
    scripts[key] = steps.map((step) => ({ ...step }));
  }
  const calls = [];

  function invoke(method, platform, draft, images = []) {
    const entry = {
      seq: calls.length + 1,
      method,
      platform,
      title: draft?.title ?? null,
      bodyLength: typeof draft?.body === 'string' ? draft.body.length : 0,
      topics: Array.isArray(draft?.topics) ? [...draft.topics] : [],
      imageIds: Array.isArray(images) ? images.map((img) => img.id) : [],
      draftImageIds: Array.isArray(draft?.imageIds) ? [...draft.imageIds] : []
    };
    calls.push(entry);

    const key = `${method}:${platform}`;
    const step = scripts[key]?.shift();
    if (step) {
      return normalizeOutcome(platform, method, step);
    }
    const base = DEFAULT_OUTCOMES[method] || { ok: true, status: 'ok', message: '离线桩' };
    return normalizeOutcome(platform, method, base);
  }

  return {
    calls,
    inspect: (platform) => invoke('inspect', platform),
    fill: (platform, draft, images) => invoke('fill', platform, draft, images),
    saveDraft: (platform, draft, images) => invoke('saveDraft', platform, draft, images),
    verifyReopened: (platform, draft, images) => invoke('verifyReopened', platform, draft, images),
    probeInputEcho: (platform) => invoke('probeInputEcho', platform),
    countCalls(method) {
      return method ? calls.filter((c) => c.method === method).length : calls.length;
    }
  };
}
