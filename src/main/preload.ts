import { contextBridge, ipcRenderer } from 'electron';
import type {
  CreatorCancelRequest,
  CreatorRetryPlatformRequest,
  CreatorRunEvent,
  CreatorRunSubmitInput,
  CreatorRuntimeState,
  MaterialNote,
  NoteCanvasPosition,
  WorkspaceLayoutState
} from '../shared/creator-contract';
import type {
  AdapterFillProgressEvent,
  CreatorContourPayload,
  CreatorPanelStatePayload,
  KuaishouCompressionNotice,
  NoteDragCancelEvent,
  NoteDragCancelReason,
  NoteDragPointerPayload,
  NoteDragStartPayload,
  NoteDropResult,
  WorkspaceGeometrySnapshot,
  WorkflowLayoutRequest,
  WorkflowWriteRequest,
  WorkflowWriteUpdate
} from '../shared/creator-prototype';
import type {
  AppMenuCommand,
  CardBoundsPayload,
  CardDblClickAction,
  DevtoAuthStatusView,
  DevtoConfigInput,
  DevtoExportBundleResult,
  DevtoSaveDraftRequest,
  DevtoSaveDraftResponse,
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
  TikTokAuthStatusView,
  TikTokBridgeConfigInput,
  TikTokStartOAuthResponse,
  TikTokUploadResponse,
  TitleMenuId,
  VideoPlatformId,
  WebArticlePlatformId,
  WechatMpAuthStatusView,
  WechatMpConfigInput,
  WechatMpGetDraftResponse,
  WechatMpSaveDraftRequest,
  WechatMpSaveDraftResponse,
  YouTubeAuthStatus,
  YouTubeOAuthConfigInput
} from '../shared/types';

const api: GaoChuangApi = {
  getBootstrapInfo: () => ipcRenderer.invoke('app:get-bootstrap-info'),
  notifyUiFirstFrame: () => ipcRenderer.send('app:ui-first-frame'),

  loadProject: () => ipcRenderer.invoke('project:load'),
  getProjectMigrationMeta: () => ipcRenderer.invoke('project:get-migration-meta'),
  saveProject: (project: ProjectDocument, revisionReason?: string, revisionPlatform?: PlatformId | 'both' | 'all') =>
    ipcRenderer.invoke('project:save', { project, revisionReason, revisionPlatform }),
  restoreRevisionForPlatform: (revisionId: string, target: PlatformId | 'both' | 'all') =>
    ipcRenderer.invoke('project:restore-revision', { revisionId, target }),
  relinkRevisionMedia: (item) => ipcRenderer.invoke('project:relink-revision-media', item),
  upsertNote: (note: MaterialNote) => ipcRenderer.invoke('notes:upsert', { note }),
  setNotePaperTone: (noteId, tone) => ipcRenderer.invoke('notes:set-paper-tone', { noteId, tone }),
  deleteNote: (noteId: string) => ipcRenderer.invoke('notes:delete', { noteId }),
  updateNotePlacement: (noteId: string, position: NoteCanvasPosition | null) =>
    ipcRenderer.invoke('notes:update-placement', { noteId, position }),
  updateCanvasNotes: (updates) => ipcRenderer.invoke('notes:update-canvas-layouts', updates),
  stageCanvasNotes: (updates) => ipcRenderer.send('notes:stage-canvas-layouts', updates),
  saveWorkspaceLayout: (layout: WorkspaceLayoutState) => ipcRenderer.invoke('workspace:save-layout', layout),
  stageWorkspaceLayout: (layout: WorkspaceLayoutState) => ipcRenderer.send('workspace:stage-layout', layout),
  bindNotePlatform: (noteId: string, platformId: PlatformId) =>
    ipcRenderer.invoke('notes:bind-platform', { noteId, platformId }),
  unbindNotePlatform: (noteId: string, platformId: PlatformId) =>
    ipcRenderer.invoke('notes:unbind-platform', { noteId, platformId }),
  importReleaseNoteFile: () => ipcRenderer.invoke('material:import-release-note'),
  importImageFiles: () => ipcRenderer.invoke('material:import-images'),
  importVideoFiles: () => ipcRenderer.invoke('material:import-videos'),
  previewMaterialVideo: (noteId) => ipcRenderer.invoke('material:preview-video', noteId),
  getVideoPreviewUrl: (noteId) => ipcRenderer.invoke('material:get-video-preview-url', noteId),
  setPlatformCardOpen: (platform: PlatformId, open: boolean) =>
    ipcRenderer.invoke('cards:set-open', { platform, open }),
  loadDemoAssets: () => ipcRenderer.invoke('material:load-demo'),

  getModelSettings: () => ipcRenderer.invoke('models:get'),
  openModelSettings: () => ipcRenderer.send('models:open-settings'),
  onModelSettingsChanged: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, view: Parameters<typeof cb>[0]) => cb(view);
    ipcRenderer.on('models:settings-changed', handler);
    return () => ipcRenderer.removeListener('models:settings-changed', handler);
  },
  changeModelSettings: (action) => ipcRenderer.invoke('models:change', action),
  discoverModels: (id) => ipcRenderer.invoke('models:discover', id),
  testModelConnection: (id) => ipcRenderer.invoke('models:test', id),
  readPublicLink: (url) => ipcRenderer.invoke('material:read-public-link', url),

  getCreatorRuntimeState: () => ipcRenderer.invoke('creator:get-runtime-state'),
  runCreator: (req: CreatorRunSubmitInput) => ipcRenderer.invoke('creator:run', req),
  cancelCreatorRun: (req?: CreatorCancelRequest) => ipcRenderer.invoke('creator:cancel', req || {}),
  retryCreatorPlatform: (req: CreatorRetryPlatformRequest) => ipcRenderer.invoke('creator:retry-platform', req),
  markDraftEdited: (platformId: PlatformId, draft?: PlatformDraft) =>
    ipcRenderer.invoke('creator:mark-draft-edited', { platformId, draft }),
  acceptPendingCandidate: (platformId: PlatformId) =>
    ipcRenderer.invoke('creator:accept-candidate', { platformId }),
  dismissPendingCandidate: (platformId: PlatformId) =>
    ipcRenderer.invoke('creator:dismiss-candidate', { platformId }),
  openDockForPlatformReview: (platformId: PlatformId) =>
    ipcRenderer.send('creator:open-dock-review', { platformId }),

  syncCardBounds: (cards: CardBoundsPayload[]) => ipcRenderer.send('cards:sync-bounds', cards),
  syncWorkspaceGeometry: (snapshot: WorkspaceGeometrySnapshot) =>
    ipcRenderer.send('workspace:sync-geometry', snapshot),
  setDockState: (state: DockState) => ipcRenderer.send('dock:set-state', state),
  getCreatorPanelState: () => ipcRenderer.invoke('creator:get-state'),
  refreshCreatorPlatformStatus: (platform) => ipcRenderer.invoke('creator:refresh-platform-status', platform),
  getCreatorComposerDraft: () => ipcRenderer.invoke('creator:get-composer-draft'),
  saveCreatorComposerDraft: (input) => ipcRenderer.send('creator:save-composer-draft', input),
  setCreatorPanelOpen: (open: boolean, source?: string) =>
    ipcRenderer.send('creator:set-open', { open, source }),
  finishCreatorMotion: (id: number) => ipcRenderer.send('creator:motion-finished', id),
  updateCreatorContour: (contour: CreatorContourPayload | null) => ipcRenderer.send('creator:contour-frame', contour),
  passThroughCreatorPointer: (payload: { localX: number; localY: number; button: 'left' | 'right' }) =>
    ipcRenderer.send('creator:pass-through-pointer', payload),
  startNoteDrag: (payload: NoteDragStartPayload) => ipcRenderer.send('note-drag:start', payload),
  updateNoteDrag: (pointer?: NoteDragPointerPayload) => ipcRenderer.send('note-drag:move', pointer),
  endNoteDrag: (pointer?: NoteDragPointerPayload) => ipcRenderer.send('note-drag:end', pointer),
  cancelNoteDrag: (reason: NoteDragCancelReason) => ipcRenderer.send('note-drag:cancel', reason),
  setInteractionShield: (active, cursor, bounds) =>
    ipcRenderer.send('cards:set-shield', { active, cursor, bounds }),
  setSelectionShield: (active, cursor) =>
    ipcRenderer.send('cards:set-selection-shield', { active, cursor }),
  navigateCard: (platform: PlatformId, url: string) => ipcRenderer.send('cards:navigate', { platform, url }),
  goBackCard: (platform: PlatformId) => ipcRenderer.send('cards:go-back', platform),
  openPlatformLoginWindow: (platform: PlatformId) => ipcRenderer.invoke('cards:open-platform-login', platform),
  undoCardEdit: (platform: PlatformId) => ipcRenderer.invoke('cards:undo-edit', platform),
  reloadCard: (platform: PlatformId) => ipcRenderer.send('cards:reload', platform),
  setCardZoom: (platform: PlatformId, zoomFactor: number, anchor?: { localX: number; localY: number }) =>
    ipcRenderer.invoke('cards:set-zoom', { platform, zoomFactor, anchor }),
  focusPlatformCard: (platform: PlatformId) => ipcRenderer.send('cards:focus-webcontents', platform),
  notifyPlatformSelected: (platform: PlatformId) => ipcRenderer.send('cards:platform-selected', platform),

  inspectPlatformPage: (platform: PlatformId) => ipcRenderer.invoke('adapter:inspect', { platform }),
  checkDouyinVideoUpload: () => ipcRenderer.invoke('douyin:check-upload'),
  checkWechatChannelsUpload: () => ipcRenderer.invoke('wechat-channels:check-upload'),
  fillPlatformDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) =>
    ipcRenderer.invoke('adapter:fill', { platform, draft, images }),
  savePlatformDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) =>
    ipcRenderer.invoke('adapter:save-draft', { platform, draft, images }),
  verifyReopenedDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) =>
    ipcRenderer.invoke('adapter:verify-reopened', { platform, draft, images }),
  probePlatformInputEcho: (platform: PlatformId) => ipcRenderer.invoke('adapter:probe-input-echo', { platform }),
  exportVideoPublishBundle: (platform: VideoPlatformId) => ipcRenderer.invoke('video:export-bundle', { platform }),
  exportArticlePublishBundle: (platform: WebArticlePlatformId) =>
    ipcRenderer.invoke('article:export-bundle', { platform }),
  openOfficialCreatorPage: (platform: VideoPlatformId) => ipcRenderer.invoke('video:open-official-page', { platform }),

  getYouTubeAuthStatus: () => ipcRenderer.invoke('youtube:get-auth-status'),
  saveYouTubeOAuthConfig: (input: YouTubeOAuthConfigInput) => ipcRenderer.invoke('youtube:save-oauth-config', input),
  startYouTubeOAuth: () => ipcRenderer.invoke('youtube:start-oauth'),
  disconnectYouTube: () => ipcRenderer.invoke('youtube:disconnect'),
  uploadYouTubePrivate: (confirmed: boolean, draftDeliveryKey?: string) => ipcRenderer.invoke('youtube:upload-private', { confirmed, draftDeliveryKey }),
  retryYouTubeThumbnail: () => ipcRenderer.invoke('youtube:retry-thumbnail'),
  openExternalUrl: (url: string) => ipcRenderer.invoke('util:open-external', url),

  getWechatMpAuthStatus: (): Promise<WechatMpAuthStatusView> => ipcRenderer.invoke('wechat-mp:get-auth-status'),
  probeWechatMpBridge: (): Promise<WechatMpAuthStatusView> => ipcRenderer.invoke('wechat-mp:probe-status'),
  resolveWechatMpCreate: (mediaId?: string): Promise<WechatMpGetDraftResponse> =>
    ipcRenderer.invoke('wechat-mp:resolve-create', mediaId),
  saveWechatMpConfig: (input: WechatMpConfigInput): Promise<{ ok: boolean; status: WechatMpAuthStatusView; error?: string }> =>
    ipcRenderer.invoke('wechat-mp:save-config', input),
  disconnectWechatMp: (): Promise<{ ok: boolean; status: WechatMpAuthStatusView }> =>
    ipcRenderer.invoke('wechat-mp:disconnect'),
  wechatMpSaveDraft: (req: WechatMpSaveDraftRequest): Promise<WechatMpSaveDraftResponse> =>
    ipcRenderer.invoke('wechat-mp:save-draft', req),
  wechatMpGetDraft: (mediaId: string): Promise<WechatMpGetDraftResponse> =>
    ipcRenderer.invoke('wechat-mp:get-draft', mediaId),
  openWechatMpOfficialPage: (): Promise<boolean> => ipcRenderer.invoke('wechat-mp:open-official-page'),

  getDevtoAuthStatus: (): Promise<DevtoAuthStatusView> => ipcRenderer.invoke('devto:get-auth-status'),
  saveDevtoConfig: (input: DevtoConfigInput): Promise<{ ok: boolean; status: DevtoAuthStatusView; error?: string }> =>
    ipcRenderer.invoke('devto:save-config', input),
  disconnectDevto: (): Promise<{ ok: boolean; status: DevtoAuthStatusView }> =>
    ipcRenderer.invoke('devto:disconnect'),
  devtoSaveDraft: (req: DevtoSaveDraftRequest): Promise<DevtoSaveDraftResponse> =>
    ipcRenderer.invoke('devto:save-draft', req),
  devtoVerifyDraft: (): Promise<DevtoSaveDraftResponse> => ipcRenderer.invoke('devto:verify-draft'),
  devtoExportBundle: (): Promise<DevtoExportBundleResult> => ipcRenderer.invoke('devto:export-bundle'),
  openDevtoOfficialPage: (): Promise<boolean> => ipcRenderer.invoke('devto:open-official-page'),

  getTikTokAuthStatus: (): Promise<TikTokAuthStatusView> => ipcRenderer.invoke('tiktok:get-auth-status'),
  saveTikTokBridgeConfig: (
    input: TikTokBridgeConfigInput
  ): Promise<{ ok: boolean; status: TikTokAuthStatusView; error?: string }> =>
    ipcRenderer.invoke('tiktok:save-bridge-config', input),
  startTikTokOAuth: (): Promise<TikTokStartOAuthResponse> => ipcRenderer.invoke('tiktok:start-oauth'),
  completeTikTokOAuthPaste: (
    pastedRedirectUrl: string
  ): Promise<{ ok: boolean; status: TikTokAuthStatusView; message: string; error?: string }> =>
    ipcRenderer.invoke('tiktok:complete-oauth-paste', pastedRedirectUrl),
  disconnectTikTok: (): Promise<{ ok: boolean; status: TikTokAuthStatusView }> =>
    ipcRenderer.invoke('tiktok:disconnect'),
  uploadTikTokInbox: (confirmed: boolean, draftDeliveryKey?: string): Promise<TikTokUploadResponse> =>
    ipcRenderer.invoke('tiktok:upload-inbox', { confirmed, draftDeliveryKey }),
  checkTikTokUploadStatus: (): Promise<TikTokUploadResponse> => ipcRenderer.invoke('tiktok:check-status'),
  openTikTokStudio: (): Promise<boolean> => ipcRenderer.invoke('tiktok:open-studio'),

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
  onAltFocusModeChanged: (cb: (active: boolean) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, active: boolean) => cb(active);
    ipcRenderer.on('canvas:alt-focus-mode', handler);
    return () => ipcRenderer.removeListener('canvas:alt-focus-mode', handler);
  },
  onCanvasAltFocusCard: (cb: (platform: PlatformId) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, platform: PlatformId) => cb(platform);
    ipcRenderer.on('canvas:alt-focus-card', handler);
    return () => ipcRenderer.removeListener('canvas:alt-focus-card', handler);
  },
  onCanvasAltFold: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('canvas:alt-fold', handler);
    return () => ipcRenderer.removeListener('canvas:alt-fold', handler);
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
  },
  onCreatorPanelStateChanged: (cb: (state: CreatorPanelStatePayload) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: CreatorPanelStatePayload) => cb(state);
    ipcRenderer.on('creator:state-changed', handler);
    return () => ipcRenderer.removeListener('creator:state-changed', handler);
  },
  onCreatorPanelFocusInput: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('creator:focus-input', handler);
    return () => ipcRenderer.removeListener('creator:focus-input', handler);
  },
  onNoteDropped: (cb: (result: NoteDropResult) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, result: NoteDropResult) => cb(result);
    ipcRenderer.on('note-drag:dropped', handler);
    return () => ipcRenderer.removeListener('note-drag:dropped', handler);
  },
  onNoteDragCancelled: (cb: (event: NoteDragCancelEvent) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: NoteDragCancelEvent) => cb(event);
    ipcRenderer.on('note-drag:cancelled', handler);
    return () => ipcRenderer.removeListener('note-drag:cancelled', handler);
  },
  onProjectUpdated: (cb: (project: ProjectDocument) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, project: ProjectDocument) => cb(project);
    ipcRenderer.on('project:updated', handler);
    return () => ipcRenderer.removeListener('project:updated', handler);
  },
  onCreatorEvent: (cb: (event: CreatorRunEvent) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, event: CreatorRunEvent) => cb(event);
    ipcRenderer.on('creator:event', handler);
    return () => ipcRenderer.removeListener('creator:event', handler);
  },
  onCreatorRuntimeStateChanged: (cb: (state: CreatorRuntimeState) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: CreatorRuntimeState) => cb(state);
    ipcRenderer.on('creator:runtime-state', handler);
    return () => ipcRenderer.removeListener('creator:runtime-state', handler);
  },
  runCreatorWorkflow: (req: CreatorRunSubmitInput) => ipcRenderer.invoke('workflow:run', req),
  onWorkflowArrange: (cb: (request: WorkflowLayoutRequest) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, request: WorkflowLayoutRequest) => cb(request);
    ipcRenderer.on('workflow:arrange', listener);
    return () => ipcRenderer.removeListener('workflow:arrange', listener);
  },
  ackWorkflowLayout: (layoutId: string) => ipcRenderer.send('workflow:layout-ready', layoutId),
  writeCreatorWorkflow: (request: WorkflowWriteRequest) => ipcRenderer.invoke('workflow:write', request),
  onWorkflowWriteUpdate: (cb: (update: WorkflowWriteUpdate) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, update: WorkflowWriteUpdate) => cb(update);
    ipcRenderer.on('workflow:write-update', listener);
    return () => ipcRenderer.removeListener('workflow:write-update', listener);
  },
  onAdapterFillProgress: (cb: (event: AdapterFillProgressEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: AdapterFillProgressEvent) => cb(payload);
    ipcRenderer.on('adapter:fill-progress', listener);
    return () => ipcRenderer.removeListener('adapter:fill-progress', listener);
  },
  onKuaishouCompressed: (cb: (notice: KuaishouCompressionNotice) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: KuaishouCompressionNotice) => cb(payload);
    ipcRenderer.on('kuaishou:compressed', listener);
    return () => ipcRenderer.removeListener('kuaishou:compressed', listener);
  },
  onOpenPlatformReview: (cb: (platformId: PlatformId) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, platformId: PlatformId) => cb(platformId);
    ipcRenderer.on('creator:open-platform-review', handler);
    return () => ipcRenderer.removeListener('creator:open-platform-review', handler);
  },
  onYouTubeAuthChanged: (cb: (status: YouTubeAuthStatus) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: YouTubeAuthStatus) => cb(status);
    ipcRenderer.on('youtube:auth-changed', handler);
    return () => ipcRenderer.removeListener('youtube:auth-changed', handler);
  },
  onWechatMpAuthChanged: (cb: (status: WechatMpAuthStatusView) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: WechatMpAuthStatusView) => cb(status);
    ipcRenderer.on('wechat-mp:auth-changed', handler);
    return () => ipcRenderer.removeListener('wechat-mp:auth-changed', handler);
  },
  onDevtoAuthChanged: (cb: (status: DevtoAuthStatusView) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: DevtoAuthStatusView) => cb(status);
    ipcRenderer.on('devto:auth-changed', handler);
    return () => ipcRenderer.removeListener('devto:auth-changed', handler);
  },
  onTikTokAuthChanged: (cb: (status: TikTokAuthStatusView) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: TikTokAuthStatusView) => cb(status);
    ipcRenderer.on('tiktok:auth-changed', handler);
    return () => ipcRenderer.removeListener('tiktok:auth-changed', handler);
  },
  onPlatformCardToggleRequested: (cb: (payload: { platform: PlatformId; open: boolean }) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { platform: PlatformId; open: boolean }) => cb(payload);
    ipcRenderer.on('cards:toggle-requested', handler);
    return () => ipcRenderer.removeListener('cards:toggle-requested', handler);
  }
};

contextBridge.exposeInMainWorld('gaoChuangApi', api);
