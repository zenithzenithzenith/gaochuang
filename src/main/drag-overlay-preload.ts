import { contextBridge, ipcRenderer } from 'electron';
import type { NoteDragLiveState } from '../shared/creator-prototype';

contextBridge.exposeInMainWorld('dragOverlayBridge', {
  onDragUpdate: (cb: (state: NoteDragLiveState) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: NoteDragLiveState) => cb(state);
    ipcRenderer.on('note-drag:overlay-update', handler);
    return () => ipcRenderer.removeListener('note-drag:overlay-update', handler);
  },
  sendPointer: (payload: {
    type: 'move' | 'up';
    buttons: number;
    contentX?: number;
    contentY?: number;
  }) => {
    ipcRenderer.send('note-drag:overlay-pointer', payload);
  },
  sendCancel: (reason: 'escape' | 'window-blur' | 'pointer-cancel') => {
    ipcRenderer.send('note-drag:cancel', reason);
  }
});
