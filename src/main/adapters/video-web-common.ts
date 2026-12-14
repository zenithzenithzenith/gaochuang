import {
  decideFillOnlyClick,
  OFFICIAL_CREATOR_URLS,
  PLATFORM_DISPLAY_NAMES,
  type AdapterResult,
  type SafeFillClickIntent,
  type WebVideoPlatformId
} from '../../shared/types';
import type {
  AdapterWebContentsLike,
  WebVideoDomSnapshot,
  WebVideoFillOptions
} from './video-adapter-contract';

export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeInlineText(text: string): string {
  return (text || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function fallbackManualSteps(platform: WebVideoPlatformId): string[] {
  const name = PLATFORM_DISPLAY_NAMES[platform];
  return [
    `本地${name}稿件已完整保留，未触发任何发布动作`,
    `可点击「导出发布包」生成视频、可选封面与 UTF-8 文案文件夹`,
    `再点击「打开官方创作页」（${OFFICIAL_CREATOR_URLS[platform]}）在系统浏览器手动上传并发布`
  ];
}

export async function attachFileToInput(
  wc: AdapterWebContentsLike,
  selectors: readonly string[],
  filePaths: string[],
  options?: WebVideoFillOptions,
  pickLast = false
): Promise<{ ok: boolean; matchedSelector?: string; error?: string }> {
  if (options?.attachFiles) {
    for (const selector of selectors) {
      const res = await options.attachFiles(selector, filePaths, pickLast);
      if (res.ok) return { ok: true, matchedSelector: selector };
    }
    return { ok: false, error: `未找到可用的文件上传控件（尝试 ${selectors.length} 组选择器）` };
  }

  const dbg = wc.debugger;
  if (!dbg) {
    return { ok: false, error: '当前视图不支持 CDP 文件注入，请使用导出发布包在官方页手动上传。' };
  }

  const attachedByUs = !dbg.isAttached();
  try {
    if (attachedByUs) {
      dbg.attach('1.3');
    }
    await dbg.sendCommand('DOM.enable');
    const doc = (await dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true })) as {
      root?: { nodeId?: number };
    };
    const rootId = doc?.root?.nodeId;
    if (!rootId) {
      return { ok: false, error: '无法获取页面 DOM 根节点' };
    }

    for (const selector of selectors) {
      try {
        const queried = (await dbg.sendCommand('DOM.querySelectorAll', {
          nodeId: rootId,
          selector
        })) as { nodeIds?: number[] };
        const ids = queried?.nodeIds || [];
        if (ids.length === 0) continue;
        const nodeId = pickLast ? ids[ids.length - 1] : ids[0];
        await dbg.sendCommand('DOM.setFileInputFiles', { nodeId, files: filePaths });
        return { ok: true, matchedSelector: selector };
      } catch {
        continue;
      }
    }

    return { ok: false, error: '未在页面上找到匹配的文件上传输入框（页面可能已改版）。' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (attachedByUs) {
      try {
        if (!wc.isDestroyed() && dbg.isAttached()) dbg.detach();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Clicks an element matching CSS selectors or exact button labels ONLY after passing `decideFillOnlyClick`.
 * Guarantees no publish / submit button can ever be clicked.
 */
export async function guardedClickControl(
  wc: AdapterWebContentsLike,
  intent: SafeFillClickIntent,
  target: {
    selectors?: readonly string[];
    exactLabels?: readonly string[];
    containerSelectors?: readonly string[];
  }
): Promise<{ ok: boolean; label?: string; blockedByGuard?: boolean; error?: string }> {
  const probe = (await wc.executeJavaScript(
    `(() => {
      const containerSelectors = ${JSON.stringify(target.containerSelectors || [])};
      const selectors = ${JSON.stringify(target.selectors || [])};
      const exactLabels = ${JSON.stringify(target.exactLabels || [])};
      let root = document;
      for (const cs of containerSelectors) {
        const c = document.querySelector(cs);
        if (c && c.getBoundingClientRect().width > 0 && c.getBoundingClientRect().height > 0) {
          root = c;
          break;
        }
      }
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      let found = null;
      for (const sel of selectors) {
        const list = [...root.querySelectorAll(sel)];
        found = list.find((el) => isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true') || null;
        if (found) break;
      }
      if (!found && exactLabels.length > 0) {
        const candidates = [...root.querySelectorAll('button, [role="button"], span, div, a')];
        for (const label of exactLabels) {
          found = candidates.find((el) => {
            if (!isVisible(el)) return false;
            if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
            const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
            return txt === label;
          }) || null;
          if (found) break;
        }
      }
      if (!found) return { found: false, label: '' };
      const label = (found.innerText || found.textContent || found.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
      window.__gcLastGuardedEl = found;
      return { found: true, label };
    })()`,
    true
  )) as { found?: boolean; label?: string };

  if (!probe?.found) {
    return { ok: false, error: `未找到可执行 ${intent} 的可见控件` };
  }

  const decision = decideFillOnlyClick(intent, probe.label || '');
  if (!decision.allowed) {
    return {
      ok: false,
      label: probe.label,
      blockedByGuard: true,
      error: decision.reason || '被只填不发安全守卫拦截'
    };
  }

  const clicked = (await wc.executeJavaScript(
    `(() => {
      const el = window.__gcLastGuardedEl;
      window.__gcLastGuardedEl = null;
      if (!el || !el.isConnected) return false;
      el.click();
      return true;
    })()`,
    true
  )) as boolean;

  return clicked
    ? { ok: true, label: probe.label }
    : { ok: false, label: probe.label, error: `控件「${probe.label || intent}」点击失败` };
}

export async function dismissKnownOverlays(wc: AdapterWebContentsLike): Promise<void> {
  for (const label of ['我知道了', '跳过', '关闭']) {
    try {
      await guardedClickControl(wc, 'dismiss_overlay', { exactLabels: [label] });
    } catch {
      // ignore benign overlay dismissal failures
    }
  }
}

export async function fillStandardInput(
  wc: AdapterWebContentsLike,
  selectors: readonly string[],
  value: string,
  fieldLabel: string
): Promise<{ ok: boolean; readback?: string; error?: string }> {
  const res = (await wc.executeJavaScript(
    `(() => {
      const selectors = ${JSON.stringify(selectors)};
      const nextVal = ${JSON.stringify(value)};
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      let input = null;
      for (const sel of selectors) {
        const list = [...document.querySelectorAll(sel)];
        input = list.find(isVisible) || null;
        if (input) break;
      }
      if (!input) return { ok: false, error: 'not_found' };
      input.focus();
      const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(input, nextVal);
      else input.value = nextVal;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, readback: String(input.value || '') };
    })()`,
    true
  )) as { ok: boolean; readback?: string; error?: string };

  if (!res?.ok) {
    return { ok: false, error: `未找到可见的${fieldLabel}输入框` };
  }
  if (normalizeInlineText(res.readback || '') !== normalizeInlineText(value)) {
    return {
      ok: false,
      readback: res.readback,
      error: `${fieldLabel}回读校验不一致（页面未保留填入值）`
    };
  }
  return { ok: true, readback: res.readback };
}

export async function fillRichTextEditorWithTags(
  wc: AdapterWebContentsLike,
  selectors: readonly string[],
  mainText: string,
  tags: readonly string[],
  options?: WebVideoFillOptions
): Promise<{ ok: boolean; readback?: string; error?: string }> {
  const cleanTags = tags.map((t) => t.replace(/^#+/, '').trim()).filter(Boolean);
  const fullText = cleanTags.length > 0
    ? `${mainText}${mainText ? ' ' : ''}${cleanTags.map((t) => `#${t}`).join(' ')}`
    : mainText;

  // Focus and populate via DOM + events (works cleanly across Draft.js/Slate/ProseMirror/plain contenteditable and offline tests)
  const focusRes = (await wc.executeJavaScript(
    `(() => {
      const selectors = ${JSON.stringify(selectors)};
      const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      let editor = null;
      for (const sel of selectors) {
        const list = [...document.querySelectorAll(sel)];
        editor = list.find(isVisible) || null;
        if (editor) break;
      }
      if (!editor) return { ok: false, isTextarea: false };
      editor.focus();
      editor.click();
      window.__gcActiveVideoEditor = editor;
      return { ok: true, isTextarea: editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT' };
    })()`,
    true
  )) as { ok: boolean; isTextarea: boolean };

  if (!focusRes?.ok) {
    return { ok: false, error: '未找到可见的简介/文案编辑区' };
  }

  if (focusRes.isTextarea) {
    return fillStandardInput(wc, selectors, fullText, '简介文案');
  }

  // Clear editor then insert main text & tags
  const writeRes = (await wc.executeJavaScript(
    `(() => {
      const editor = window.__gcActiveVideoEditor;
      if (!editor || !editor.isConnected) return { ok: false, readback: '' };
      editor.focus();
      try {
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(editor);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {}
      const textToWrite = ${JSON.stringify(fullText)};
      if (typeof document.execCommand === 'function') {
        try {
          document.execCommand('delete', false);
          if (textToWrite) document.execCommand('insertText', false, textToWrite);
        } catch {}
      }
      const afterExec = (editor.innerText || editor.textContent || '').replace(/\\u00a0/g, ' ').trim();
      const expected = textToWrite.replace(/\\u00a0/g, ' ').trim();
      if (afterExec !== expected) {
        editor.innerText = textToWrite;
      }
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: textToWrite }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      window.__gcActiveVideoEditor = null;
      return { ok: true, readback: String(editor.innerText || editor.textContent || '') };
    })()`,
    true
  )) as { ok: boolean; readback?: string };

  if (options?.pressKey) {
    await options.pressKey('Escape').catch(() => null);
  }

  if (!writeRes?.ok) {
    return { ok: false, error: '简介编辑区写入失败' };
  }

  const normalizedActual = normalizeInlineText(writeRes.readback || '');
  const normalizedExpected = normalizeInlineText(fullText);
  if (normalizedExpected && !normalizedActual.includes(normalizeInlineText(mainText))) {
    return {
      ok: false,
      readback: writeRes.readback,
      error: '简介正文回读校验失败（页面未保留填入内容）'
    };
  }
  for (const tag of cleanTags) {
    if (!normalizedActual.includes(`#${tag}`)) {
      return {
        ok: false,
        readback: writeRes.readback,
        error: `话题 #${tag} 回读校验未命中`
      };
    }
  }
  return { ok: true, readback: writeRes.readback };
}

export async function waitForUploadReadiness(
  wc: AdapterWebContentsLike,
  platform: WebVideoPlatformId,
  snapshotFn: (wc: AdapterWebContentsLike) => Promise<WebVideoDomSnapshot>,
  options?: WebVideoFillOptions,
  isPlatformReady?: (snapshot: WebVideoDomSnapshot) => boolean
): Promise<{ ok: boolean; snapshot: WebVideoDomSnapshot; status?: string; error?: string }> {
  const timeoutMs = options?.uploadTimeoutMs ?? 120_000;
  const pollIntervalMs = options?.pollIntervalMs ?? 1500;
  const requiredStable = options?.requiredStablePolls ?? 2;
  const deadline = Date.now() + timeoutMs;
  let stable = 0;
  let lastSnap = await snapshotFn(wc);

  while (Date.now() <= deadline) {
    lastSnap = await snapshotFn(wc);
    if (lastSnap.accessLimited) {
      return { ok: false, snapshot: lastSnap, status: 'access_limited', error: '平台提示访问或操作频繁，已暂停。' };
    }
    if (lastSnap.state === 'login_required') {
      return {
        ok: false,
        snapshot: lastSnap,
        status: 'login_required',
        error: `${PLATFORM_DISPLAY_NAMES[platform]}登录态已失效，请在页面重新登录后重试或导出发布包。`
      };
    }
    if (lastSnap.manualVerificationRequired) {
      return {
        ok: false,
        snapshot: lastSnap,
        status: 'manual_verification_required',
        error: `${PLATFORM_DISPLAY_NAMES[platform]}触发安全验证，请先在页面手动完成验证（稿窗绝不绕过验证码）。`
      };
    }
    if (lastSnap.uploadState === 'failed') {
      return {
        ok: false,
        snapshot: lastSnap,
        status: 'upload_failed',
        error: `${PLATFORM_DISPLAY_NAMES[platform]}页面提示视频上传失败，未触发任何发布动作。`
      };
    }
    const readyNow = isPlatformReady?.(lastSnap) || (
      lastSnap.uploadState === 'completed' &&
      lastSnap.hasMediaPreview &&
      lastSnap.publishButtonEnabled);
    stable = readyNow ? stable + 1 : 0;
    if (stable >= requiredStable) {
      return { ok: true, snapshot: lastSnap };
    }
    await pause(pollIntervalMs);
  }

  return {
    ok: false,
    snapshot: lastSnap,
    status: 'upload_timeout',
    error: `等待${PLATFORM_DISPLAY_NAMES[platform]}视频上传完成超时（未同时满足上传完成提示、视频预览与发布按钮就绪）。页面已保持打开，未触发发布。`
  };
}

export async function saveWebVideoPlatformDraft(
  wc: AdapterWebContentsLike,
  platform: WebVideoPlatformId,
  snapshotFn: (wc: AdapterWebContentsLike) => Promise<WebVideoDomSnapshot>
): Promise<AdapterResult> {
  const name = PLATFORM_DISPLAY_NAMES[platform];
  const snap = await snapshotFn(wc);
  if (snap.accessLimited) return { ok: false, platform, status: 'access_limited', message: '平台提示访问或操作频繁，未请求存稿。' };
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform,
      status: 'login_required',
      message: `${name}尚未登录或登录已过期，本地稿件已保留。`,
      manualSteps: fallbackManualSteps(platform)
    };
  }
  if (snap.manualVerificationRequired) {
    return {
      ok: false,
      platform,
      status: 'manual_verification_required',
      message: `${name}页面需要人工完成安全验证。`,
      manualSteps: fallbackManualSteps(platform)
    };
  }
  if (!snap.hasDraftButton || !snap.draftButtonLabel) {
    return {
      ok: false,
      platform,
      status: 'draft_unsupported',
      message: `${name}当前页面未检测到可用的草稿保存按钮，当前状态保持「已填入，待人工确认」，请由作者在官方页确认发布或导出发布包。`,
      details: { draftSupported: false, url: snap.url },
      manualSteps: fallbackManualSteps(platform)
    };
  }

  const clicked = await guardedClickControl(wc, 'save_draft', {
    exactLabels: [snap.draftButtonLabel]
  });
  if (!clicked.ok) {
    return {
      ok: false,
      platform,
      status: clicked.blockedByGuard ? 'fill_only_guard' : 'draft_save_failed',
      message: clicked.error || `未能点击${name}草稿按钮`,
      details: { draftSupported: snap.hasDraftButton, label: snap.draftButtonLabel }
    };
  }

  return {
    ok: true,
    platform,
    status: 'draft_save_requested',
    message: `已点击${name}「${snap.draftButtonLabel}」，保存结果待核实。请从平台草稿箱重新打开目标草稿。`,
    details: {
      draftSupported: true,
      draftButtonLabel: snap.draftButtonLabel,
      url: wc.getURL()
    }
  };
}

export async function verifyReopenedWebVideoDraft(
  wc: AdapterWebContentsLike,
  platform: WebVideoPlatformId,
  expected: { title: string; body: string; tags: string[]; mergedCaption?: string },
  snapshotFn: (wc: AdapterWebContentsLike) => Promise<WebVideoDomSnapshot>
): Promise<AdapterResult> {
  const name = PLATFORM_DISPLAY_NAMES[platform];
  const snap = await snapshotFn(wc);
  if (snap.accessLimited) return { ok: false, platform, status: 'access_limited', message: '平台提示访问或操作频繁，无法核对。' };
  if (snap.state === 'login_required') {
    return {
      ok: false,
      platform,
      status: 'login_required',
      message: `${name}登录已失效，无法核对草稿箱重开页。`,
      manualSteps: fallbackManualSteps(platform)
    };
  }
  if (snap.state !== 'editor_ready' || (!snap.hasDescriptionEditor && !snap.hasTitleInput)) {
    return {
      ok: false,
      platform,
      status: 'not_in_editor',
      message: `当前位于${name}列表/草稿箱页，请先点开目标草稿进入编辑页后再点击「核对重开页」。`,
      details: { url: snap.url, state: snap.state }
    };
  }

  const mismatches: string[] = [];
  const actualTitle = normalizeInlineText(snap.titleValue);
  const actualDesc = normalizeInlineText(snap.descriptionText);
  const pageWords = actualDesc.split(' ');
  const allowedTrailingTags = new Set(expected.tags.map((tag) => `#${tag.replace(/^#+/, '').trim().toLowerCase()}`));
  const expectedCaption = normalizeInlineText(expected.mergedCaption ?? expected.body);
  while (pageWords.join(' ') !== expectedCaption && allowedTrailingTags.has(pageWords.at(-1)?.toLowerCase() ?? '')) {
    pageWords.pop();
  }
  const matchesCaption = pageWords.join(' ') === expectedCaption;

  if (expected.mergedCaption !== undefined) {
    if (!matchesCaption) {
      mismatches.push('合并文案（标题+简介）与保存稿不一致');
    }
  } else {
    const expTitle = normalizeInlineText(expected.title);
    if (expTitle && actualTitle !== expTitle) {
      mismatches.push(`标题不一致（页面：「${actualTitle || '空'}」）`);
    }
    if (!matchesCaption) {
      mismatches.push('简介正文与保存稿不一致');
    }
  }

  for (const rawTag of expected.tags) {
    const tag = rawTag.replace(/^#+/, '').trim();
    if (!tag) continue;
    const hitInTags = snap.tags.some((t) => normalizeInlineText(t).toLowerCase() === tag.toLowerCase());
    const hitInDesc = actualDesc.toLowerCase().split(' ').includes(`#${tag.toLowerCase()}`);
    if (!hitInTags && !hitInDesc) {
      mismatches.push(`缺少话题 #${tag}`);
    }
  }

  if (!snap.hasMediaPreview && snap.uploadState !== 'completed') {
    mismatches.push('未检测到已加载的视频素材预览');
  }

  if (mismatches.length > 0) {
    return {
      ok: false,
      platform,
      status: 'reopen_mismatch',
      message: `${name}草稿箱重开核对发现差异：${mismatches.join('；')}。`,
      details: { mismatches, url: snap.url, actualTitle, hasMediaPreview: snap.hasMediaPreview }
    };
  }

  return {
    ok: true,
    platform,
    status: 'reopen_text_verified',
    message: `${name}编辑页文案和话题已核对。请确认当前是从草稿箱重开的目标稿件，并人工检查视频和封面。`,
    details: { url: snap.url, actualTitle, hasMediaPreview: snap.hasMediaPreview }
  };
}
