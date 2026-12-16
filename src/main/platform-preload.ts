import { ipcRenderer } from 'electron';

// Runs strictly inside Electron's isolated preload world; exposes ZERO globals to remote sites.
// Only forwards double-click screen coordinates so the workbench can detect top-left collapse
// and board move-selection without adding a chrome header bar.
let suppressNextAltClickUntil = 0;

window.addEventListener(
  'mousedown',
  (e: MouseEvent) => {
    if (!e.isTrusted || e.button !== 0 || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
    suppressNextAltClickUntil = Date.now() + 500;
    e.preventDefault();
    e.stopImmediatePropagation();
    ipcRenderer.send('platform:alt-focus-click', {
      screenX: e.screenX,
      screenY: e.screenY
    });
  },
  true
);

window.addEventListener(
  'click',
  (e: MouseEvent) => {
    if (!e.isTrusted) return;
    if (e.altKey || Date.now() <= suppressNextAltClickUntil) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  },
  true
);

window.addEventListener(
  'dblclick',
  (e: MouseEvent) => {
    if (!e.isTrusted || e.button !== 0 || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
    if (e.composedPath().some((node) => node instanceof Element &&
      node.matches('button, input, select, textarea, a[href], [contenteditable]:not([contenteditable="false"]), [role="button"]'))) return;
    ipcRenderer.send('platform:dblclick', {
      screenX: e.screenX,
      screenY: e.screenY
    });
  },
  true
);
