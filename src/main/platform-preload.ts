import { ipcRenderer } from 'electron';

// Runs strictly inside Electron's isolated preload world; exposes ZERO globals to remote sites.
// Only forwards double-click screen coordinates so the workbench can detect top-left collapse
// and board move-selection without adding a chrome header bar.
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
