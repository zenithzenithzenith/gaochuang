import { contextBridge, ipcRenderer } from 'electron';
import type { OnboardingBridge, OnboardingView } from '../shared/onboarding-contract';
const bridge: OnboardingBridge = {
  act: action => ipcRenderer.invoke('first-run:onboarding', action),
  subscribe(listener) {
    const receive = (_event: Electron.IpcRendererEvent, view: OnboardingView) => listener(view);
    ipcRenderer.on('first-run:updated', receive);
    return () => ipcRenderer.removeListener('first-run:updated', receive);
  }
};
contextBridge.exposeInMainWorld('gaochuangOnboarding',bridge);
