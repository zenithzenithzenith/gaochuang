import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgentSettings,
  AppMenuCommand,
  CardBoundsPayload,
  CardDblClickAction,
  DockState,
  GaoChuangApi,
  ImageAsset,
  PerfMetricEvent,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus,
  ProjectDocument,
  ShieldPointerEvent,
  ThemeMode,
  TitleMenuId
} from '../shared/types';

const api: GaoChuangApi = {
  getBootstrapInfo: () => ipcRenderer.invoke('app:get-bootstrap-info'),
  notifyUiFirstFrame: () => ipcRenderer.send('app:ui-first-frame'),

  loadProject: () => ipcRenderer.invoke('project:load'),
  saveProject: (project: ProjectDocument, revisionReason?: string, revisionPlatform?: PlatformId | 'both') =>
    ipcRenderer.invoke('project:save', { project, revisionReason, revisionPlatform }),
  importReleaseNoteFile: () => ipcRenderer.invoke('material:import-release-note'),
  importImageFiles: () => ipcRenderer.invoke('material:import-images'),
  loadDemoAssets: () => ipcRenderer.invoke('material:load-demo'),

  loadAgentSettings: () => ipcRenderer.invoke('agent:load-settings'),
  saveAgentSettings: (settings: AgentSettings) => ipcRenderer.invoke('agent:save-settings', settings),
  generateDrafts: (req) => ipcRenderer.invoke('agent:generate-drafts', req),
  rewriteDraft: (req) => ipcRenderer.invoke('agent:rewrite-draft', req),

  syncCardBounds: (cards: CardBoundsPayload[]) => ipcRenderer.send('cards:sync-bounds', cards),
  setDockState: (state: DockState) => ipcRenderer.send('dock:set-state', state),
  setInteractionShield: (active, cursor, bounds) =>
    ipcRenderer.send('cards:set-shield', { active, cursor, bounds }),
  setSelectionShield: (active, cursor) =>
    ipcRenderer.send('cards:set-selection-shield', { active, cursor }),
  navigateCard: (platform: PlatformId, url: string) => ipcRenderer.send('cards:navigate', { platform, url }),
  goBackCard: (platform: PlatformId) => ipcRenderer.send('cards:go-back', platform),
  reloadCard: (platform: PlatformId) => ipcRenderer.send('cards:reload', platform),
  setCardZoom: (platform: PlatformId, zoomFactor: number, anchor?: { localX: number; localY: number }) =>
    ipcRenderer.invoke('cards:set-zoom', { platform, zoomFactor, anchor }),
  focusPlatformCard: (platform: PlatformId) => ipcRenderer.send('cards:focus-webcontents', platform),
  notifyPlatformSelected: (platform: PlatformId) => ipcRenderer.send('cards:platform-selected', platform),

  inspectPlatformPage: (platform: PlatformId) => ipcRenderer.invoke('adapter:inspect', { platform }),
  fillPlatformDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) =>
    ipcRenderer.invoke('adapter:fill', { platform, draft, images }),
  savePlatformDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) =>
    ipcRenderer.invoke('adapter:save-draft', { platform, draft, images }),
  verifyReopenedDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) =>
    ipcRenderer.invoke('adapter:verify-reopened', { platform, draft, images }),
  probePlatformInputEcho: (platform: PlatformId) => ipcRenderer.invoke('adapter:probe-input-echo', { platform }),

  popupAppMenu: (menuId: TitleMenuId, x: number, y: number, isRecording?: boolean) =>
    ipcRenderer.send('app:popup-menu', { menuId, x, y, isRecording }),
  setTheme: (theme: ThemeMode) => ipcRenderer.invoke('app:set-theme', theme),
  copyText: (text: string) => ipcRenderer.invoke('util:copy-text', text),
  openPathInExplorer: (targetPath: string) => ipcRenderer.invoke('util:open-path', targetPath),
  getRecordingSource: () => ipcRenderer.invoke('recording:get-source'),
  saveRecordingChunk: (fileName: string, buffer: Uint8Array) =>
    ipcRenderer.invoke('recording:save-file', { fileName, buffer }),

  onMenuCommand: (cb: (command: AppMenuCommand) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, command: AppMenuCommand) => cb(command);
    ipcRenderer.on('app:menu-command', handler);
    return () => ipcRenderer.removeListener('app:menu-command', handler);
  },
  onCardStatusChanged: (cb: (status: PlatformPageStatus) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: PlatformPageStatus) => cb(payload);
    ipcRenderer.on('cards:status-changed', handler);
    return () => ipcRenderer.removeListener('cards:status-changed', handler);
  },
  onWindowResized: (cb: (bounds: { x: number; y: number; width: number; height: number }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, bounds: { x: number; y: number; width: number; height: number }) =>
      cb(bounds);
    ipcRenderer.on('window:resized', handler);
    return () => ipcRenderer.removeListener('window:resized', handler);
  },
  onPerfMetric: (cb: (metric: PerfMetricEvent) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, metric: PerfMetricEvent) => cb(metric);
    ipcRenderer.on('perf:metric', handler);
    return () => ipcRenderer.removeListener('perf:metric', handler);
  },
  onShieldPointer: (cb: (ev: ShieldPointerEvent) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, ev: ShieldPointerEvent) => cb(ev);
    ipcRenderer.on('shield:pointer', handler);
    return () => ipcRenderer.removeListener('shield:pointer', handler);
  },
  onCardZoomChanged: (cb: (payload: { platform: PlatformId; zoomFactor: number }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { platform: PlatformId; zoomFactor: number }) =>
      cb(payload);
    ipcRenderer.on('cards:zoom-changed', handler);
    return () => ipcRenderer.removeListener('cards:zoom-changed', handler);
  },
  onCtrlModeChanged: (cb: (active: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, active: boolean) => cb(active);
    ipcRenderer.on('canvas:ctrl-mode', handler);
    return () => ipcRenderer.removeListener('canvas:ctrl-mode', handler);
  },
  onShiftZoomModeChanged: (cb: (active: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, active: boolean) => cb(active);
    ipcRenderer.on('canvas:shift-zoom-mode', handler);
    return () => ipcRenderer.removeListener('canvas:shift-zoom-mode', handler);
  },
  onCardDblClickAction: (cb: (action: CardDblClickAction) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, action: CardDblClickAction) => cb(action);
    ipcRenderer.on('cards:dblclick-action', handler);
    return () => ipcRenderer.removeListener('cards:dblclick-action', handler);
  },
  onCanvasEscape: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('canvas:escape', handler);
    return () => ipcRenderer.removeListener('canvas:escape', handler);
  },
  onPlatformSelected: (cb: (platform: PlatformId) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, platform: PlatformId) => cb(platform);
    ipcRenderer.on('cards:platform-selected', handler);
    return () => ipcRenderer.removeListener('cards:platform-selected', handler);
  },
  onDockStateChanged: (cb: (state: DockState) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: DockState) => cb(state);
    ipcRenderer.on('dock:state-changed', handler);
    return () => ipcRenderer.removeListener('dock:state-changed', handler);
  }
};

contextBridge.exposeInMainWorld('gaoChuangApi', api);
