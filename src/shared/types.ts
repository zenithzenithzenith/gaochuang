import type {
  CreatorCancelRequest,
  CreatorRetryPlatformRequest,
  CreatorRunEvent,
  CreatorRunSubmitInput,
  CreatorRunSubmitResponse,
  CreatorRuntimeState,
  MaterialNote,
  NoteCanvasPosition,
  NoteCanvasUpdate,
  ProjectDocumentV2,
  ProjectDocumentV3,
  ProjectDocumentV4,
  ProjectDocumentV5,
  ProjectDocumentV6,
  WorkspaceLayoutState
} from './creator-contract';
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
} from './creator-prototype';
import type {
  ArticleExportBundleResult,
  NativeArticlePlatformId,
  TextPlatformId,
  VideoExportBundleResult,
  VideoPlatformId,
  WebArticlePlatformId,
  WebArticlePlatformStatus,
  WebVideoPlatformStatus,
  YouTubeAuthStatus,
  YouTubeDeliveryStatus,
  YouTubeOAuthConfigInput,
  YouTubeUploadResponse
} from './video-adapters';
import type {
  WechatMpAuthStatusView,
  WechatMpConfigInput,
  WechatMpDeliveryStatus,
  WechatMpGetDraftResponse,
  WechatMpSaveDraftRequest,
  WechatMpSaveDraftResponse
} from './wechat-mp';
import type {
  DevtoAuthStatusView,
  DevtoConfigInput,
  DevtoDeliveryStatus,
  DevtoExportBundleResult,
  DevtoSaveDraftRequest,
  DevtoSaveDraftResponse
} from './devto';
import type {
  TikTokAuthStatusView,
  TikTokBridgeConfigInput,
  TikTokDeliveryStatus,
  TikTokStartOAuthResponse,
  TikTokUploadResponse
} from './tiktok';

export * from './creator-contract';
export * from './video-adapters';
export * from './wechat-mp';
export * from './devto';
export * from './tiktok';

import type { ConnectionInput, ConnectionTarget, ConnectionTestSummary, ModelDiscoveryResult, ModelMode, ModelSettingsView } from './model-types';

export type PlatformId = TextPlatformId | VideoPlatformId | NativeArticlePlatformId;

export type ModelSettingsAction =
  | { kind: 'mode'; mode: ModelMode }
  | { kind: 'select' | 'delete'; id: string }
  | { kind: 'save'; id: string | null; input: ConnectionInput };

export type ModelSettingsActionResult =
  | { ok: true; view: ModelSettingsView; notice?: string }
  | { ok: false; message: string };

export type ThemeMode = 'light' | 'dark';

export type DockState = 'hidden' | 'pill' | 'expanded';

export type TitleMenuId = 'file' | 'edit' | 'view' | 'platform' | 'window' | 'undo';

export type AppMenuCommand =
  | `undo-card-${PlatformId}`
  | 'import-note'
  | 'import-images'
  | 'load-demo'
  | 'save-project'
  | 'open-data-dir'
  | 'open-recordings-dir'
  | 'toggle-recording'
  | 'toggle-sidebar'
  | 'toggle-creator-panel'
  | 'reset-camera'
  | 'tab-material'
  | 'tab-draft'
  | 'tab-settings'
  | 'reload-xhs'
  | 'reload-csdn'
  | 'reload-douyin'
  | 'reload-kuaishou'
  | 'reload-bilibili'
  | 'reload-wechat-channels'
  | 'reload-juejin'
  | 'reload-zhihu'
  | 'toggle-platform-xhs'
  | 'toggle-platform-csdn'
  | 'toggle-platform-douyin'
  | 'toggle-platform-youtube'
  | 'toggle-platform-kuaishou'
  | 'toggle-platform-bilibili'
  | 'toggle-platform-wechat-mp'
  | 'toggle-platform-wechat-channels'
  | 'toggle-platform-devto'
  | 'toggle-platform-juejin'
  | 'toggle-platform-zhihu'
  | 'toggle-platform-tiktok'
  | 'theme-light'
  | 'theme-dark';

export interface ImageAsset {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  previewDataUrl?: string;
}

export interface ReleaseMaterial {
  title: string;
  sourcePath: string | null;
  content: string;
  importedAt: string | null;
  images: ImageAsset[];
}

export interface PlatformDraft {
  platform: PlatformId;
  title: string;
  body: string;
  topics: string[];
  imageIds: string[];
  /** 视频平台绑定的视频素材 ID（对应 MaterialNote.id，kind === 'video'），每平台独立保存 */
  videoAssetId?: string | null;
  /** 视频平台可选封面素材 ID（对应 ImageAsset.id），每平台独立保存 */
  coverAssetId?: string | null;
  /** 图文平台可选原文链接（如 DEV Community 的 canonical_url，须为公开 https:// 地址） */
  canonicalUrl?: string | null;
  /** 图文平台可选公开封面图链接（如 DEV Community 的 main_image，须为公开 https:// 地址） */
  coverImageUrl?: string | null;
  updatedAt: string | null;
  generatedBy: 'manual' | 'structured-local' | 'llm';
  modelLabel: string;
}

/** Referenced local media metadata at the time a version was saved; never copies the file bytes. */
export interface RevisionMediaFingerprint {
  kind: 'image' | 'video';
  id: string;
  sizeBytes: number;
  sha256: string;
  mode: 'full' | 'sampled';
  mtimeMs?: number;
}

export interface DraftRevisionMedia {
  images: ImageAsset[];
  notes: MaterialNote[];
  fingerprints?: RevisionMediaFingerprint[];
}

export interface RevisionMediaRecovery {
  restoredAssetCount: number;
  restoredNoteCount: number;
  missing: Array<{
    kind: 'image' | 'cover' | 'video';
    id: string;
    name: string;
    platformIds: PlatformId[];
    reason: 'metadata_missing' | 'file_missing' | 'conflicting_source' | 'file_changed';
  }>;
}

export interface DraftRevision {
  id: string;
  createdAt: string;
  reason: string;
  platform: PlatformId | 'both' | 'all';
  xhs: PlatformDraft;
  csdn: PlatformDraft;
  /** v3 扩展：按平台保存全部快照，兼容旧版 xhs / csdn 字段 */
  drafts?: Partial<Record<PlatformId, PlatformDraft>>;
  media?: DraftRevisionMedia;
}

export interface DeliveryStageStatus {
  csdnDraftSavedAt?: string;
  csdnSavedContent?: Pick<PlatformDraft, 'title' | 'body' | 'imageIds'>;
  csdnSavedImageSources?: string[];
  xhsSavedContent?: Pick<PlatformDraft, 'title' | 'body' | 'imageIds'>;
  xhsSavedImageSources?: string[];
  xhsSavedDraftUrl?: string;
  xhsFilledCreationType?: 'photo' | 'article' | 'video';
  xhsSavedCreationType?: 'photo' | 'article' | 'video';
  localSavedAt: string | null;
  localFilePath: string;
  xhsFilledAt: string | null;
  xhsFillSummary: string;
  xhsDraftVerifiedAt: string | null;
  xhsDraftId: string | null;
  xhsVerifyMethod: 'none' | 'indexeddb-receipt' | 'reopen-check' | 'manual';
  xhsBannerObserved: boolean;
  xhsBannerText: string;
  csdnFilledAt: string | null;
  csdnFillSummary: string;
  csdnDraftVerifiedAt: string | null;
  csdnDraftUrl: string | null;
  csdnVerifyMethod: 'none' | 'save-banner' | 'reopen-check' | 'manual';
  douyin?: WebVideoPlatformStatus;
  kuaishou?: WebVideoPlatformStatus;
  bilibili?: WebVideoPlatformStatus;
  'wechat-channels'?: WebVideoPlatformStatus;
  youtube?: YouTubeDeliveryStatus;
  wechatMp?: WechatMpDeliveryStatus;
  devto?: DevtoDeliveryStatus;
  juejin?: WebArticlePlatformStatus;
  zhihu?: WebArticlePlatformStatus;
  tiktok?: TikTokDeliveryStatus;
}

export interface ProjectDocumentV1 {
  version: 1;
  projectName: string;
  material: ReleaseMaterial;
  drafts: {
    xhs: PlatformDraft;
    csdn: PlatformDraft;
  };
  revisions: DraftRevision[];
  status: DeliveryStageStatus;
}

export type ProjectDocument = ProjectDocumentV6;
export type { ProjectDocumentV2, ProjectDocumentV3, ProjectDocumentV4, ProjectDocumentV5, ProjectDocumentV6 };

export interface AgentSettings {
  mode: 'auto' | 'llm' | 'structured-local';
  provider: 'openai-compatible' | 'gemini';
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface FactCheckItem {
  kind: 'version' | 'command' | 'constraint';
  value: string;
  inXhs: boolean;
  inCsdn: boolean;
  /** 单平台核对结果：目标平台稿件是否包含该事实项（不以历史字段名 inXhs/inCsdn 当平台归属） */
  inTarget?: boolean;
}

export interface FactCheckReport {
  /** 单平台核对对应的目标平台 ID（双平台兼容调用时可为空） */
  platformId?: PlatformId;
  extractedVersions: string[];
  extractedCommands: string[];
  extractedConstraints: string[];
  /** 目标平台正文未原样包含的命令列表（保持原顺序） */
  missingCommands?: string[];
  /** 目标平台标题或正文未完整包含的版本列表 */
  missingVersions?: string[];
  items: FactCheckItem[];
}

export interface GenerateDualRequest {
  material: ReleaseMaterial;
  instruction?: string;
  target: 'both' | PlatformId;
  currentDrafts: {
    xhs: PlatformDraft;
    csdn: PlatformDraft;
  };
}

export interface RewriteParagraphRequest {
  platform: PlatformId;
  draft: PlatformDraft;
  material: ReleaseMaterial;
  paragraphIndex: number | null;
  instruction: string;
}

export interface AgentGenerationResult {
  ok: boolean;
  /** 为 true 表示本地改写规则未对内容产生实质变动，调用方不应触碰原稿、时间戳或版本快照 */
  noChange?: boolean;
  modeUsed: 'llm' | 'structured-local';
  modelLabel: string;
  notice?: string;
  xhs?: PlatformDraft;
  csdn?: PlatformDraft;
  draft?: PlatformDraft;
  factCheck: FactCheckReport;
  error?: string;
}

export interface CardBoundsPayload {
  platform: PlatformId;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  zOrder: number;
}

export interface PlatformPageStatus {
  webView2?: boolean;
  hostFailed?: boolean;
  platform: PlatformId;
  url: string;
  state: 'loading' | 'login_required' | 'editor_ready' | 'draftbox' | 'unknown';
  zoomFactor: number;
  bannerObserved?: boolean;
  bannerText?: string;
  loginPhase?: 'scan' | 'phone-confirmation' | 'expired' | 'access-limited' | 'verification';
  draftSupported?: boolean;
  uploadState?: 'idle' | 'uploading' | 'completed' | 'failed';
}

export interface AdapterResult {
  ok: boolean;
  status: string;
  message: string;
  platform: PlatformId;
  details?: Record<string, unknown>;
  manualSteps?: string[];
}

export interface PerfMetricEvent {
  event: 'window_show_requested' | 'ui_first_frame' | 'editor_dom_visible' | 'editor_input_echo';
  host: 'gaochuang-electron';
  platform?: PlatformId;
  state?: string;
  elapsed_ms: number;
  url?: string;
  timestamp_ms: number;
}

export interface BootstrapInfo {
  appVersion: string;
  electronVersion: string;
  defaultUserAgent: string;
  userDataDir: string;
  projectFilePath: string;
  recordingsDir: string;
  scaleFactor: number;
  contentBounds: { x: number; y: number; width: number; height: number };
  pages: 'dual' | 'xhs' | 'csdn';
  theme: ThemeMode;
}

export interface ShieldPointerEvent {
  type: 'down' | 'move' | 'up' | 'wheel' | 'dblclick';
  screenX: number;
  screenY: number;
  contentX: number;
  contentY: number;
  buttons: number;
  altKey?: boolean;
  deltaX?: number;
  deltaY?: number;
}

export interface CardDblClickAction {
  platform: PlatformId;
  zone: 'top-left' | 'body';
  contentX: number;
  contentY: number;
}

export interface RecordingSourceInfo {
  ok: boolean;
  sourceId?: string;
  sourceName?: string;
  recordingsDir: string;
  error?: string;
}

export interface GaoChuangApi {
  getBootstrapInfo: () => Promise<BootstrapInfo>;
  notifyUiFirstFrame: () => void;

  // Project & material persistence (v3 with v1/v2 migration & original-file protection)
  loadProject: () => Promise<ProjectDocument>;
  getProjectMigrationMeta: () => Promise<{
    migratedFromVersion: number | null;
    warnings: string[];
    backupCreatedPath?: string;
    legacyBackupPath?: string;
    v1BackupPath?: string;
    readOnlyFutureVersion: boolean;
  }>;
  saveProject: (
    project: ProjectDocument,
    revisionReason?: string,
    revisionPlatform?: PlatformId | 'both' | 'all'
  ) => Promise<{
    ok: boolean;
    savedAt: string;
    project: ProjectDocument;
    readOnlyBlocked?: boolean;
    backupFailed?: boolean;
    backupPath?: string;
    error?: string;
  }>;
  restoreRevisionForPlatform: (
    revisionId: string,
    target: PlatformId | 'both' | 'all'
  ) => Promise<{
    ok: boolean;
    project: ProjectDocument;
    backupRevisionId?: string;
    mediaRecovery?: RevisionMediaRecovery;
    error?: string;
  }>;
  relinkRevisionMedia: (item: RevisionMediaRecovery['missing'][number]) => Promise<{ ok:boolean; canceled?:boolean; project?:ProjectDocument; error?:string }>;
  upsertNote: (note: MaterialNote) => Promise<{ ok: boolean; project: ProjectDocument; error?: string }>;
  setNotePaperTone: (noteId: string, tone: import('./creator-contract').NotePaperTone) => Promise<{ ok: boolean; error?: string }>;
  deleteNote: (noteId: string) => Promise<{ ok: boolean; project: ProjectDocument; error?: string }>;
  updateNotePlacement: (
    noteId: string,
    position: NoteCanvasPosition | null
  ) => Promise<{ ok: boolean; project: ProjectDocument; error?: string }>;
  updateCanvasNotes: (updates: NoteCanvasUpdate[]) => Promise<{ ok: boolean; error?: string }>;
  stageCanvasNotes: (updates: NoteCanvasUpdate[]) => void;
  saveWorkspaceLayout: (layout: WorkspaceLayoutState) => Promise<{ ok: boolean; error?: string }>;
  stageWorkspaceLayout: (layout: WorkspaceLayoutState) => void;
  bindNotePlatform: (
    noteId: string,
    platformId: PlatformId
  ) => Promise<{ ok: boolean; project: ProjectDocument; error?: string }>;
  unbindNotePlatform: (
    noteId: string,
    platformId: PlatformId
  ) => Promise<{ ok: boolean; project: ProjectDocument; error?: string }>;
  importReleaseNoteFile: () => Promise<{ canceled: boolean; title?: string; sourcePath?: string; content?: string; error?: string }>;
  importImageFiles: () => Promise<{ canceled: boolean; images: ImageAsset[]; error?: string }>;
  importVideoFiles: () => Promise<{ noteIds: string[]; error?: string }>;
  previewMaterialVideo: (noteId: string) => Promise<boolean>;
  getVideoPreviewUrl: (noteId: string) => Promise<{ ok: boolean; url?: string; fileName?: string; sizeBytes?: number; error?: string }>;
  setPlatformCardOpen: (platform: PlatformId, open: boolean) => Promise<{ ok: boolean; openPlatforms: PlatformId[] }>;
  loadDemoAssets: () => Promise<{ ok: boolean; title: string; sourcePath: string; content: string; images: ImageAsset[]; error?: string }>;

  // Agent settings & legacy generation compatibility
  getModelSettings: () => Promise<ModelSettingsView>;
  openModelSettings: () => void;
  onModelSettingsChanged: (cb: (view: ModelSettingsView) => void) => () => void;
  changeModelSettings: (action: ModelSettingsAction) => Promise<ModelSettingsActionResult>;
  discoverModels: (target: string | ConnectionTarget) => Promise<ModelDiscoveryResult>;
  testModelConnection: (target: string | ConnectionTarget) => Promise<ConnectionTestSummary>;
  readPublicLink: (url: string) => Promise<{ ok: true; url: string; title: string; text: string; truncated: boolean } | { ok: false; error: { message: string } }>;

  // Phase 2 Creator Run Orchestration (per-platform dispatch, epoch, cancel, retry, manual-edit conflict)
  getCreatorRuntimeState: () => Promise<CreatorRuntimeState>;
  runCreator: (req: CreatorRunSubmitInput) => Promise<CreatorRunSubmitResponse>;
  cancelCreatorRun: (req?: CreatorCancelRequest) => Promise<{ ok: boolean; cancelledPlatforms: PlatformId[] }>;
  retryCreatorPlatform: (req: CreatorRetryPlatformRequest) => Promise<CreatorRunSubmitResponse>;
  markDraftEdited: (platformId: PlatformId, draft?: PlatformDraft) => Promise<{ editSeq: number }>;
  acceptPendingCandidate: (
    platformId: PlatformId
  ) => Promise<{ ok: boolean; project: ProjectDocument; error?: string }>;
  dismissPendingCandidate: (platformId: PlatformId) => Promise<{ ok: boolean }>;
  openDockForPlatformReview: (platformId: PlatformId) => void;

  // Workspace cards, topmost dockView & native WebContentsView sync
  syncCardBounds: (cards: CardBoundsPayload[]) => void;
  syncWorkspaceGeometry: (snapshot: WorkspaceGeometrySnapshot) => void;
  setDockState: (state: DockState) => void;
  getCreatorPanelState: () => Promise<CreatorPanelStatePayload>;
  refreshCreatorPlatformStatus: (platform: PlatformId) => Promise<boolean>;
  getCreatorComposerDraft: () => Promise<import('./creator-session').CreatorComposerDraft>;
  saveCreatorComposerDraft: (input: import('./creator-session').CreatorComposerDraft) => void;
  setCreatorPanelOpen: (open: boolean, source?: string) => void;
  finishCreatorMotion: (id: number) => void;
  updateCreatorContour: (contour: CreatorContourPayload | null) => void;
  passThroughCreatorPointer: (payload: { localX: number; localY: number; button: 'left' | 'right' }) => void;
  startNoteDrag: (payload: NoteDragStartPayload) => void;
  updateNoteDrag: (pointer?: NoteDragPointerPayload) => void;
  endNoteDrag: (pointer?: NoteDragPointerPayload) => void;
  cancelNoteDrag: (reason: NoteDragCancelReason) => void;
  setInteractionShield: (active: boolean, cursor?: string, bounds?: { x: number; y: number; width: number; height: number }) => void;
  setSelectionShield: (active: boolean, cursor?: string) => void;
  navigateCard: (platform: PlatformId, url: string) => void;
  goBackCard: (platform: PlatformId) => void;
  openPlatformLoginWindow: (platform: PlatformId) => Promise<boolean>;
  undoCardEdit: (platform: PlatformId) => Promise<boolean>;
  reloadCard: (platform: PlatformId) => void;
  setCardZoom: (
    platform: PlatformId,
    zoomFactor: number,
    anchor?: { localX: number; localY: number }
  ) => Promise<{ zoomFactor: number }>;
  focusPlatformCard: (platform: PlatformId) => void;
  notifyPlatformSelected: (platform: PlatformId) => void;

  // Platform draft adapters (explicit per-platform delivery, NEVER publish)
  inspectPlatformPage: (platform: PlatformId) => Promise<AdapterResult>;
  checkDouyinVideoUpload: () => Promise<AdapterResult>;
  checkWechatChannelsUpload: () => Promise<AdapterResult>;
  fillPlatformDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) => Promise<AdapterResult>;
  savePlatformDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) => Promise<AdapterResult>;
  verifyReopenedDraft: (platform: PlatformId, draft: PlatformDraft, images: ImageAsset[]) => Promise<AdapterResult>;
  probePlatformInputEcho: (platform: PlatformId) => Promise<AdapterResult>;
  exportVideoPublishBundle: (platform: VideoPlatformId) => Promise<VideoExportBundleResult>;
  exportArticlePublishBundle: (platform: WebArticlePlatformId) => Promise<ArticleExportBundleResult>;
  openOfficialCreatorPage: (platform: VideoPlatformId) => Promise<boolean>;

  // YouTube Desktop OAuth & Private Upload
  getYouTubeAuthStatus: () => Promise<YouTubeAuthStatus>;
  saveYouTubeOAuthConfig: (input: YouTubeOAuthConfigInput) => Promise<{ ok: boolean; status: YouTubeAuthStatus; error?: string }>;
  startYouTubeOAuth: () => Promise<{ ok: boolean; status: YouTubeAuthStatus; canceled?: boolean; error?: string }>;
  disconnectYouTube: () => Promise<{ ok: boolean; status: YouTubeAuthStatus }>;
  uploadYouTubePrivate: (confirmed: boolean, draftDeliveryKey?: string) => Promise<YouTubeUploadResponse>;
  retryYouTubeThumbnail: () => Promise<YouTubeUploadResponse>;
  openExternalUrl: (url: string) => Promise<boolean>;

  // WeChat MP (公众号) draft API + safe credential storage (never any plaintext secret / token across IPC)
  getWechatMpAuthStatus: () => Promise<WechatMpAuthStatusView>;
  probeWechatMpBridge: () => Promise<WechatMpAuthStatusView>;
  resolveWechatMpCreate: (mediaId?: string) => Promise<WechatMpGetDraftResponse>;
  saveWechatMpConfig: (
    input: WechatMpConfigInput
  ) => Promise<{ ok: boolean; status: WechatMpAuthStatusView; error?: string }>;
  disconnectWechatMp: () => Promise<{ ok: boolean; status: WechatMpAuthStatusView }>;
  wechatMpSaveDraft: (req: WechatMpSaveDraftRequest) => Promise<WechatMpSaveDraftResponse>;
  wechatMpGetDraft: (mediaId: string) => Promise<WechatMpGetDraftResponse>;
  openWechatMpOfficialPage: () => Promise<boolean>;

  // DEV Community (Forem API v1, unpublished draft only)
  getDevtoAuthStatus: () => Promise<DevtoAuthStatusView>;
  saveDevtoConfig: (
    input: DevtoConfigInput
  ) => Promise<{ ok: boolean; status: DevtoAuthStatusView; error?: string }>;
  disconnectDevto: () => Promise<{ ok: boolean; status: DevtoAuthStatusView }>;
  devtoSaveDraft: (req: DevtoSaveDraftRequest) => Promise<DevtoSaveDraftResponse>;
  devtoVerifyDraft: () => Promise<DevtoSaveDraftResponse>;
  devtoExportBundle: () => Promise<DevtoExportBundleResult>;
  openDevtoOfficialPage: () => Promise<boolean>;

  // TikTok Content Posting Upload API (video.upload -> inbox only, via configurable bridge)
  getTikTokAuthStatus: () => Promise<TikTokAuthStatusView>;
  saveTikTokBridgeConfig: (
    input: TikTokBridgeConfigInput
  ) => Promise<{ ok: boolean; status: TikTokAuthStatusView; error?: string }>;
  startTikTokOAuth: () => Promise<TikTokStartOAuthResponse>;
  completeTikTokOAuthPaste: (pastedRedirectUrl: string) => Promise<{ ok: boolean; status: TikTokAuthStatusView; message: string; error?: string }>;
  disconnectTikTok: () => Promise<{ ok: boolean; status: TikTokAuthStatusView }>;
  uploadTikTokInbox: (confirmed: boolean, draftDeliveryKey?: string) => Promise<TikTokUploadResponse>;
  checkTikTokUploadStatus: () => Promise<TikTokUploadResponse>;
  openTikTokStudio: () => Promise<boolean>;

  // Utilities, Native Menu & Recording
  popupAppMenu: (menuId: TitleMenuId, x: number, y: number, isRecording?: boolean) => void;
  setTheme: (theme: ThemeMode) => Promise<{ theme: ThemeMode }>;
  copyText: (text: string) => Promise<boolean>;
  openPathInExplorer: (targetPath: string) => Promise<boolean>;
  getRecordingSource: () => Promise<RecordingSourceInfo>;
  saveRecordingChunk: (fileName: string, buffer: Uint8Array) => Promise<{ ok: boolean; savedPath?: string; error?: string }>;

  // Events from main
  onMenuCommand: (cb: (command: AppMenuCommand) => void) => () => void;
  onCardStatusChanged: (cb: (status: PlatformPageStatus) => void) => () => void;
  onWindowResized: (cb: (bounds: { x: number; y: number; width: number; height: number }) => void) => () => void;
  onPerfMetric: (cb: (metric: PerfMetricEvent) => void) => () => void;
  onShieldPointer: (cb: (ev: ShieldPointerEvent) => void) => () => void;
  onCardZoomChanged: (cb: (payload: { platform: PlatformId; zoomFactor: number }) => void) => () => void;
  onCtrlModeChanged: (cb: (active: boolean) => void) => () => void;
  onShiftZoomModeChanged: (cb: (active: boolean) => void) => () => void;
  onAltFocusModeChanged: (cb: (active: boolean) => void) => () => void;
  onCanvasAltFocusCard: (cb: (platform: PlatformId) => void) => () => void;
  onCanvasAltFold: (cb: () => void) => () => void;
  onCardDblClickAction: (cb: (action: CardDblClickAction) => void) => () => void;
  onCanvasEscape: (cb: () => void) => () => void;
  onPlatformSelected: (cb: (platform: PlatformId) => void) => () => void;
  onDockStateChanged: (cb: (state: DockState) => void) => () => void;
  onCreatorPanelStateChanged: (cb: (state: CreatorPanelStatePayload) => void) => () => void;
  onCreatorPanelFocusInput: (cb: () => void) => () => void;
  onNoteDropped: (cb: (result: NoteDropResult) => void) => () => void;
  onNoteDragCancelled: (cb: (event: NoteDragCancelEvent) => void) => () => void;
  onProjectUpdated: (cb: (project: ProjectDocument) => void) => () => void;
  onCreatorEvent: (cb: (event: CreatorRunEvent) => void) => () => void;
  onCreatorRuntimeStateChanged: (cb: (state: CreatorRuntimeState) => void) => () => void;
  runCreatorWorkflow: (req: CreatorRunSubmitInput) => Promise<CreatorRunSubmitResponse>;
  onWorkflowArrange: (cb: (request: WorkflowLayoutRequest) => void) => () => void;
  ackWorkflowLayout: (layoutId: string) => void;
  writeCreatorWorkflow: (request: WorkflowWriteRequest) => Promise<{ ok: boolean; message: string }>;
  onWorkflowWriteUpdate: (cb: (update: WorkflowWriteUpdate) => void) => () => void;
  onAdapterFillProgress: (cb: (event: AdapterFillProgressEvent) => void) => () => void;
  onKuaishouCompressed: (cb: (notice: KuaishouCompressionNotice) => void) => () => void;
  onOpenPlatformReview: (cb: (platformId: PlatformId) => void) => () => void;
  onYouTubeAuthChanged: (cb: (status: YouTubeAuthStatus) => void) => () => void;
  onWechatMpAuthChanged: (cb: (status: WechatMpAuthStatusView) => void) => () => void;
  onDevtoAuthChanged: (cb: (status: DevtoAuthStatusView) => void) => () => void;
  onTikTokAuthChanged: (cb: (status: TikTokAuthStatusView) => void) => () => void;
  onPlatformCardToggleRequested: (cb: (payload: { platform: PlatformId; open: boolean }) => void) => () => void;
}
