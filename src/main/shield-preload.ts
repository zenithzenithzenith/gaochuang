import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('shieldBridge', {
  sendPointer: (payload: {
    type: 'down' | 'move' | 'up' | 'wheel' | 'dblclick';
    screenX: number;
    screenY: number;
    buttons: number;
    deltaX?: number;
    deltaY?: number;
  }) => {
    ipcRenderer.send('shield:pointer-event', payload);
  }
});
