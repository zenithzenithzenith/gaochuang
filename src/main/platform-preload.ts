import { ipcRenderer } from 'electron';

// Runs strictly inside Electron's isolated preload world; exposes ZERO globals to remote sites.
// Only forwards double-click screen coordinates so the workbench can detect top-left collapse
// and board move-selection without adding a chrome header bar.
window.addEventListener(
  'dblclick',
  (e: MouseEvent) => {
    if (e.button !== 0) return;
    ipcRenderer.send('platform:dblclick', {
      screenX: e.screenX,
      screenY: e.screenY
    });
  },
  true
);
