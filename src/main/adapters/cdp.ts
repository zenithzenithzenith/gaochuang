import type { WebContents } from 'electron';

const activeLocks = new WeakMap<WebContents, Promise<void>>();

/**
 * Run a callback with an attached in-process CDP (1.3) debugger session on a WebContents,
 * serialized per WebContents so concurrent requests never clash on attach/detach.
 */
export async function withCdpSession<T>(
  wc: WebContents,
  fn: (send: <R = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<R>) => Promise<T>
): Promise<T> {
  if (wc.isDestroyed()) {
    throw new Error('目标平台视图已关闭或销毁。');
  }

  const prev = activeLocks.get(wc) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  activeLocks.set(wc, prev.then(() => next));

  await prev;

  const dbg = wc.debugger;
  const attachedByUs = !dbg.isAttached();
  try {
    if (attachedByUs) {
      dbg.attach('1.3');
    }
    const send = <R = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<R> =>
      dbg.sendCommand(method, params) as Promise<R>;
    return await fn(send);
  } finally {
    if (attachedByUs) {
      try {
        if (!wc.isDestroyed() && dbg.isAttached()) {
          dbg.detach();
        }
      } catch {
        // Ignore benign detach errors
      }
    }
    release();
  }
}

export async function cdpSetFileInputFiles(
  wc: WebContents,
  selector: string,
  filePaths: string[],
  pickLast = false
): Promise<{ ok: boolean; nodeCount: number; error?: string }> {
  return withCdpSession(wc, async (send) => {
    await send('DOM.enable');
    const doc = await send<{ root: { nodeId: number } }>('DOM.getDocument', { depth: -1, pierce: true });
    const queried = await send<{ nodeIds: number[] }>('DOM.querySelectorAll', {
      nodeId: doc.root.nodeId,
      selector
    });
    const ids = queried.nodeIds || [];
    if (ids.length === 0) {
      return { ok: false, nodeCount: 0, error: `未找到文件上传控件（${selector}）` };
    }
    const nodeId = pickLast ? ids[ids.length - 1] : ids[0];
    await send('DOM.setFileInputFiles', {
      nodeId,
      files: filePaths
    });
    return { ok: true, nodeCount: ids.length };
  });
}

export async function cdpClickAccessibleButton(
  wc: WebContents,
  exactLabel: string
): Promise<{ ok: boolean; matchCount: number; error?: string }> {
  return withCdpSession(wc, async (send) => {
    const tree = await send<{
      nodes?: Array<{
        ignored?: boolean;
        role?: { value?: string };
        name?: { value?: string };
        backendDOMNodeId?: number;
      }>;
    }>('Accessibility.getFullAXTree');

    const nodes = tree.nodes || [];
    const buttons = nodes.filter(
      (node) =>
        !node.ignored &&
        node.role?.value === 'button' &&
        node.name?.value === exactLabel &&
        typeof node.backendDOMNodeId === 'number'
    );

    if (buttons.length !== 1) {
      return {
        ok: false,
        matchCount: buttons.length,
        error:
          buttons.length === 0
            ? `AXTree 中未找到「${exactLabel}」按钮`
            : `AXTree 中找到 ${buttons.length} 个「${exactLabel}」按钮，为防误触已停止`
      };
    }

    const resolved = await send<{ object?: { objectId?: string } }>('DOM.resolveNode', {
      backendNodeId: buttons[0].backendDOMNodeId
    });
    if (!resolved.object?.objectId) {
      return { ok: false, matchCount: 1, error: '无法解析按钮 DOM 节点对象' };
    }

    const clicked = await send<{
      exceptionDetails?: unknown;
      result?: { value?: boolean };
    }>('Runtime.callFunctionOn', {
      objectId: resolved.object.objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        if (!this.isConnected || this.disabled || this.getAttribute('aria-disabled') === 'true') return false;
        if ((this.textContent || '').trim() !== ${JSON.stringify(exactLabel)}) return false;
        if (!this.getClientRects || !this.getClientRects().length) return false;
        this.click();
        return true;
      }`
    });

    if (clicked.exceptionDetails || clicked.result?.value !== true) {
      return { ok: false, matchCount: 1, error: `按钮「${exactLabel}」当前不可点击或已禁用` };
    }
    return { ok: true, matchCount: 1 };
  });
}

export async function cdpInsertText(wc: WebContents, text: string): Promise<void> {
  await withCdpSession(wc, async (send) => {
    await send('Input.insertText', { text });
  });
}

export async function cdpPressShortcut(
  wc: WebContents,
  key: string,
  code: string,
  windowsVirtualKeyCode: number,
  modifiers = 0
): Promise<void> {
  await withCdpSession(wc, async (send) => {
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      modifiers
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      modifiers
    });
  });
}

export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
