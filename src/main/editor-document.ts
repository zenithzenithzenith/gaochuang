import type { WebContents, WebFrameMain } from 'electron';
import type { AdapterWebContentsLike } from './adapters/video-adapter-contract';

const comparableUrl = (value: string) => value.split('#')[0];
const isBiliEditor = (value: string) => {
  try {
    const url = new URL(value);
    return url.origin === 'https://member.bilibili.com' && url.pathname === '/york/read-editor';
  } catch { return false; }
};

/** An in-memory editor instance, not a platform/server draft ID. */
export function trackEditorDocument(wc: WebContents, watchBiliFrame: boolean, onChanged: () => void) {
  let generation = 0;
  let topUrl = '';
  const invalidate = () => { generation++; onChanged(); };
  const readFrame = () => watchBiliFrame
    ? wc.mainFrame.framesInSubtree.find(f => !f.detached && isBiliEditor(f.url))
    : undefined;
  const key = () => {
    try {
      if (wc.isDestroyed()) return null;
      const child = readFrame();
      return [wc.id, generation, wc.mainFrame.frameTreeNodeId,
        child?.frameTreeNodeId ?? '', child ? comparableUrl(child.url) : ''].join(':');
    } catch { return null; }
  };
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame) {
      const next = comparableUrl(details.url);
      if (!details.isSameDocument || (topUrl && next !== topUrl)) invalidate();
      topUrl = next;
    } else if (watchBiliFrame &&
      (isBiliEditor(details.url) || Boolean(details.frame && isBiliEditor(details.frame.url)))) {
      invalidate();
    }
  });
  wc.on('render-process-gone', invalidate);
  wc.once('destroyed', invalidate);
  return { key, invalidate };
}

/**
 * Stamp the last successful DOM operation before its promise returns.
 * This permits expected navigation before the adapter reaches an editor, but
 * a late adapter return can never attach success to a newly loaded document.
 * Do not inject eval wrappers into third-party pages.
 */
export function observeEditorOperations<W extends WebContents | AdapterWebContentsLike>(wc: W, key: () => string | null) {
  let lastKey: string | null = null;
  const nested = new WeakMap<object, object>();
  function observe<T extends WebContents | WebFrameMain | AdapterWebContentsLike>(target: T): T {
    const cached = nested.get(target);
    if (cached) return cached as T;
    const wrapped = new Proxy(target, {
      get(self, prop) {
        if (prop === 'executeJavaScript') return async (script: string, userGesture?: boolean) => {
          const before = key();
          const value = await self.executeJavaScript(script, userGesture);
          lastKey = before;
          return value;
        };
        const value = Reflect.get(self, prop, self);
        if (prop === 'mainFrame' && value) return observe(value as unknown as WebFrameMain);
        if (prop === 'framesInSubtree' && Array.isArray(value)) return value.map(frame => observe(frame));
        return typeof value === 'function' ? value.bind(self) : value;
      }
    });
    nested.set(target, wrapped);
    return wrapped;
  }
  return { wc: observe(wc), verifiedKey: () => lastKey && lastKey === key() ? lastKey : null };
}
