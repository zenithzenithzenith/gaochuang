import { type OnboardingAction, type OnboardingLive, type OnboardingPlatform, type OnboardingResponse, type OnboardingState, type OnboardingView } from '../shared/onboarding-contract';
import { acknowledgeOnboardingExplanation, canFinishOnboarding, loadOnboarding, normalizeOnboardingSelection, saveOnboarding, withOnboardingSelection } from './onboarding-state';
import { OnboardingLoginSurface, type OnboardingLoginSource } from './onboarding-login';
import { runDouyinPhotoQa } from './qa-douyin-photo';
import { captureEditorCards, compareCsdnViewport, summarizeEditorFill } from './editor-card-diagnostic';
import { loginDiagnosticHome, makeLoginNavigationTrace, observeLoginNavigation, observeLoginSession } from './login-navigation-trace';
import { nativeVideoDeliveryKey, nativeVideoReceiptMatches, youtubeVideoTargetKey } from '../shared/native-video-delivery';
import { hashNativeDeliveryFile } from './native-video-delivery-file';
import { assertRevisionRelinkTarget, relinkRevisionMedia } from './relink-revision-media';
import { observeEditorOperations, trackEditorDocument } from './editor-document';
import { WebViewCard, canStartNativeDraftFill, type NativeExcludeShape } from './webview-card';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  app,
  BaseWindow,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  View,
  WebContentsView,
  type MenuItemConstructorOptions
} from 'electron';
import {
  classifyWindowOpen,
  isAllowedPlatformCardUrl,
  isCsdnEditorUrl,
  PLATFORM_HOME_URLS,
  resolveCardBackAction
} from '../shared/navigation';
import type {
  AppMenuCommand,
  AdapterResult,
  BootstrapInfo,
  CardBoundsPayload,
  CreatorCancelRequest,
  CreatorRetryPlatformRequest,
  CreatorRunSubmitInput,
  DevtoAuthStatusView,
  DevtoConfigInput,
  DevtoSaveDraftRequest,
  DockState,
  ImageAsset,
  MaterialNote,
  ModelSettingsAction,
  ModelSettingsActionResult,
  NoteCanvasPosition,
  NoteCanvasUpdate,
  PerfMetricEvent,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus,
  ProjectDocument,
  ThemeMode,
  TikTokAuthStatusView,
  TikTokBridgeConfigInput,
  TikTokUploadResponse,
  TitleMenuId,
  VideoDraftMedia,
  VideoPlatformId,
  WebArticlePlatformId,
  WechatMpAuthStatusView,
  WechatMpConfigInput,
  WechatMpSaveDraftRequest,
  WorkspaceLayoutState,
  WorkspacePlatformCard,
  YouTubeOAuthConfigInput
} from '../shared/types';
import {
  createDefaultDevtoStatus,
  createDefaultTikTokStatus,
  createDefaultWebArticleStatus,
  createDefaultWebVideoStatus,
  createDefaultYouTubeStatus,
  DEVTO_HOME_URL,
  isPlatformId,
  isVideoPlatformId,
  JUEJIN_EDITOR_URL,
  KNOWN_PLATFORM_IDS,
  isNotePaperTone,
  normalizeMaterialNoteKind,
  OFFICIAL_CREATOR_URLS,
  PLATFORM_CARD_MODE,
  PLATFORM_DISPLAY_NAMES,
  TIKTOK_STUDIO_URL,
  WECHAT_MP_HOME_URL,
  ZHIHU_EDITOR_URL
} from '../shared/types';
import {
  applyNoteCanvasDrop,
  applyNoteCanvasUpdates,
  applyNotePlatformBind,
  applyNotePlatformUnbind,
  applyWorkspaceLayoutUpdate,
  deleteMaterialNote,
  upsertMaterialNote
} from '../shared/project-migration';
import {
  clampNoteToBoard,
  computeWorkflowBoardBounds,
  computeWorkflowChoreographyTimings,
  isWorkspaceFoldCorner,
  MIN_CAMERA_ZOOM
} from '../shared/workspace-layout';
import {
  computeCreatorPanelGeometry,
  computeCreatorMotionFrame,
  CREATOR_SHOULDER_PERCENT,
  CREATOR_SHADOW_INSET,
  creatorViewBounds,
  resolveNoteDropTarget,
  type CreatorContourPayload,
  type CreatorPanelStatePayload,
  type FocusRestoreTarget,
  type NoteDragCancelEvent,
  type NoteDragCancelReason,
  type NoteDragLiveState,
  type NoteDragPointerPayload,
  type NoteDragStartPayload,
  type NoteDropResult,
  type RectBounds,
  type ResolvedDropTarget,
  type WorkspaceGeometrySnapshot,
  editorWriteOutcome,
  workflowWriteDraftKey,
  type WorkflowWriteUpdate
} from '../shared/creator-prototype';
import {
  batchPageBlock,
  validateWorkflowBatchRequest,
  type WorkflowWriteRequest,
  type WorkflowWriteSource
} from '../shared/workflow-batch';
import { CreatorSessionStore } from './creator-session-store';
import {
  inferXhsDeliveryMode,
  inferXhsSavedReceiptMode,
  resolveXhsDeliveryDraft
} from '../shared/xhs-image-bindings';
import type { CreatorComposerDraft } from '../shared/creator-session';
import { createModelHost, type ModelHost } from './services/model-host';
import {
  compressKuaishouPhotoIfNeeded,
  KUAISHOU_PRE_COMPRESS_REVISION_REASON,
  type KuaishouCompressionReceipt
} from './services/kuaishou-compress';
import { createWindowsModelCipher } from './services/windows-model-cipher';
import { createSafeStorageCipher } from './services/model-store';
import { readPublicLink } from './services/link-reader';
import {
  createLocalStructuredExecutor,
  CreatorOrchestrator
} from './creator-orchestrator';
import { buildImageAsset, formatLocalTimestamp, LocalStore } from './store';
import { resolveWindowRecordingSource, saveRecordingFile } from './recorder';
import {
  CSDN_EDITOR_URL,
  CSDN_RICH_EDITOR_URL,
  fillCsdnDraft,
  inspectCsdnPage,
  isCsdnRichEditorRoute,
  openNewCsdnMarkdown,
  probeCsdnInputEcho,
  saveCsdnDraft,
  snapshotCsdnDom,
  verifyCsdnReopenedDraft
} from './adapters/csdn';
import {
  fillXhsDraft,
  inspectXhsPage,
  probeXhsInputEcho,
  saveXhsDraft,
  snapshotXhsDom,
  verifyXhsReopenedDraft,
  XHS_IMAGE_URL
} from './adapters/xhs';
import {
  DOUYIN_UPLOAD_URL,
  checkDouyinVideoUpload,
  fillDouyinDraft,
  inspectDouyinPage,
  saveDouyinDraft,
  snapshotDouyinDom,
  verifyDouyinReopenedDraft
} from './adapters/douyin';
import { fillDouyinArticleDraft, inspectDouyinArticleEntry } from './adapters/douyin-article';
import {
  canResumeKuaishouVideo,
  fillKuaishouDraft,
  inspectKuaishouPage,
  KUAISHOU_UPLOAD_URL,
  saveKuaishouDraft,
  snapshotKuaishouDom,
  verifyKuaishouReopenedDraft
} from './adapters/kuaishou';
import {
  BILIBILI_UPLOAD_URL,
  fillBilibiliDraft,
  inspectBilibiliPage,
  saveBilibiliDraft,
  snapshotBilibiliDom,
  verifyBilibiliReopenedDraft
} from './adapters/bilibili';
import {
  fillWechatChannelsDraft,
  inspectWechatChannelsPage,
  checkWechatChannelsUpload,
  saveWechatChannelsDraft,
  snapshotWechatChannelsDom,
  verifyWechatChannelsReopenedDraft,
  WECHAT_CHANNELS_UPLOAD_URL
} from './adapters/wechat-channels';
import {
  fillJuejinDraft,
  inspectJuejinPage,
  saveJuejinDraft,
  snapshotJuejinDom,
  verifyJuejinReopenedDraft
} from './adapters/juejin';
import {
  fillZhihuDraft,
  inspectZhihuPage,
  saveZhihuDraft,
  snapshotZhihuDom,
  verifyZhihuReopenedDraft
} from './adapters/zhihu';
import { fillSocialArticleDraft, hasEmptyArticleEntry } from './adapters/social-article';
import { exportArticlePublishBundle } from './adapters/article-export';
import { exportVideoPublishBundle } from './adapters/video-export';
import { YouTubeDesktopService } from './services/youtube-service';
import {
  createWechatDraftBridgeManager,
  type WechatDraftBridgeManager
} from './services/wechat-draft-bridge-config';
import type { WechatDraftImage, WechatDraftSaveInput } from './services/wechat-draft-client';
import {
  createWechatMpSessionController,
  type WechatMpSessionController
} from './services/wechat-mp-receipt';
import {
  createDevtoService,
  exportDevtoPublishBundle,
  hashDevtoContent,
  type DevtoService
} from './services/devto-service';
import {
  createTikTokService,
  type TikTokService
} from './services/tiktok-service';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'gaochuang-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true
    }
  }
]);

interface LaunchOptions {
  pages: 'dual' | 'xhs' | 'csdn';
  perfLogPath: string | null;
  userDataDir: string;
  workspaceStoreDir: string;
  recordingsDir: string;
  launchEpochMs: number;
  devServerUrl: string | null;
  loginDiagnostics: boolean;
  loginHomeFirst: boolean;
}

function parseLaunchOptions(argv: string[]): LaunchOptions {
  let pages: 'dual' | 'xhs' | 'csdn' = 'dual';
  let perfLogPath: string | null = null;
  let dataDirOverride: string | null = null;
  let recordingsDirOverride: string | null = null;
  let devServerUrl: string | null = process.env.VITE_DEV_SERVER_URL || null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pages' && i + 1 < argv.length) {
      const val = String(argv[++i]).toLowerCase();
      pages = val === 'xhs' || val === 'csdn' ? val : 'dual';
    } else if (arg === '--perf-log' && i + 1 < argv.length) {
      perfLogPath = path.resolve(argv[++i]);
    } else if (arg === '--data-dir' && i + 1 < argv.length) {
      dataDirOverride = path.resolve(argv[++i]);
    } else if (arg === '--recordings-dir' && i + 1 < argv.length) {
      recordingsDirOverride = path.resolve(argv[++i]);
    } else if (arg === '--dev-url' && i + 1 < argv.length) {
      devServerUrl = argv[++i];
    }
  }

  const envEpoch = Number(process.env.GAOCHUANG_LAUNCH_EPOCH_MS);
  const launchEpochMs = Number.isFinite(envEpoch) && envEpoch > 0 ? envEpoch : Date.now();

  const localAppData = process.env.LOCALAPPDATA || app.getPath('appData');
  const rootDir = dataDirOverride ? path.dirname(dataDirOverride) : path.join(localAppData, 'GaoChuang');
  const userDataDir = dataDirOverride || path.join(rootDir, 'userdata');
  const workspaceStoreDir = path.join(rootDir, 'workspace');
  const recordingsDir = recordingsDirOverride || path.join(rootDir, 'recordings');

  return {
    pages,
    perfLogPath,
    userDataDir,
    workspaceStoreDir,
    recordingsDir,
    launchEpochMs,
    devServerUrl,
    loginDiagnostics: Boolean(dataDirOverride && argv.includes('--login-diagnostics') && path.resolve(dataDirOverride).toLowerCase() !== path.resolve(localAppData, 'GaoChuang', 'userdata').toLowerCase()),
    loginHomeFirst: argv.includes('--login-home-first')
  };
}

const options = parseLaunchOptions(process.argv.slice(1));
const desktopIcon = path.join(__dirname, '../../assets/gaochuang.png');
if (process.platform === 'win32') app.setAppUserModelId('com.gaochuang.desktop');
fs.mkdirSync(options.userDataDir, { recursive: true });
fs.mkdirSync(options.workspaceStoreDir, { recursive: true });
fs.mkdirSync(options.recordingsDir, { recursive: true });
app.setPath('userData', options.userDataDir);
const loginTrace = options.loginDiagnostics ? makeLoginNavigationTrace(line => {
  try {
    fs.appendFileSync(path.join(options.userDataDir, 'login-navigation.jsonl'), line, 'utf8');
  } catch { /* Diagnostics must not interrupt app behavior. */ }
}) : undefined;
const ownsWorkspaceInstance = app.requestSingleInstanceLock();

type WebViewPlatformId =
  | 'xhs'
  | 'csdn'
  | 'douyin'
  | 'kuaishou'
  | 'bilibili'
  | 'wechat-channels'
  | 'juejin'
  | 'zhihu';

function isWebViewPlatform(platform: PlatformId): platform is WebViewPlatformId {
  return PLATFORM_CARD_MODE[platform] === 'webview';
}

const PLATFORM_PARTITIONS: Record<WebViewPlatformId, string> = {
  xhs: 'persist:gaochuang-prod',
  csdn: 'persist:gaochuang-prod',
  douyin: 'persist:gaochuang-douyin',
  kuaishou: 'persist:gaochuang-kuaishou',
  bilibili: 'persist:gaochuang-bilibili',
  'wechat-channels': 'persist:gaochuang-wechat-channels',
  juejin: 'persist:gaochuang-juejin',
  zhihu: 'persist:gaochuang-zhihu'
};

const PLATFORM_INITIAL_URLS: Record<WebViewPlatformId, string> = {
  xhs: XHS_IMAGE_URL,
  csdn: CSDN_EDITOR_URL,
  douyin: DOUYIN_UPLOAD_URL,
  kuaishou: KUAISHOU_UPLOAD_URL,
  bilibili: BILIBILI_UPLOAD_URL,
  'wechat-channels': WECHAT_CHANNELS_UPLOAD_URL,
  juejin: JUEJIN_EDITOR_URL,
  zhihu: ZHIHU_EDITOR_URL
};

const articleSaveTokens = new Map<WebArticlePlatformId, string>();

function resolveVideoDraftMedia(project: ProjectDocument, draft: PlatformDraft): VideoDraftMedia {
  const videoNote = draft.videoAssetId
    ? project.notes.find((n) => n.id === draft.videoAssetId && n.kind === 'video')
    : undefined;
  const coverImage = draft.coverAssetId
    ? project.material.images.find((img) => img.id === draft.coverAssetId)
    : undefined;
  return {
    videoAssetId: videoNote?.id ?? draft.videoAssetId ?? null,
    videoPath: videoNote?.sourcePath ?? null,
    videoName: videoNote?.title ?? null,
    coverAssetId: coverImage?.id ?? draft.coverAssetId ?? null,
    coverPath: coverImage?.path ?? null,
    coverName: coverImage?.name ?? null
  };
}

const store = new LocalStore(options.workspaceStoreDir);
const UI_PREFS_PATH = path.join(options.workspaceStoreDir, 'ui-prefs.json');
const FIRST_RUN_PATH = path.join(options.workspaceStoreDir,'onboarding-v1.json');
const onboardingDiagnosing = options.pages!=='dual' || options.loginDiagnostics ||
  process.argv.some(arg=>arg.startsWith('--qa-')||arg.startsWith('--verify-'));
// A browser partition or isolated LoginProbe folder alone can be created before any workspace is used.
const existingWorkspace = [store.projectFilePath, store.settingsFilePath, UI_PREFS_PATH].some(name=>fs.existsSync(name));
let firstRunState: OnboardingState | null = null;
let currentProject: ProjectDocument | null = null;
let wechatSession: WechatMpSessionController | null = null;

function ensureProjectLoaded(): ProjectDocument {
  if (!currentProject) {
    const loaded=store.loadProject();
    currentProject = isFirstRunPending() ? {...loaded,openPlatforms:[]} : loaded;
  }
  return currentProject;
}

function saveProjectPreservingWechatReceipt(
  project: ProjectDocument,
  revisionReason?: string,
  revisionPlatform?: PlatformId | 'both' | 'all'
) {
  const prepared = wechatSession ? wechatSession.prepareOrdinaryProjectSave(project) : project;
  try {
    const saved = store.saveProject(prepared, revisionReason, revisionPlatform);
    if (saved.ok && wechatSession) {
      wechatSession.syncSavedProject(saved.project);
    }
    return saved;
  } catch (err) {
    return {
      ok: false,
      savedAt: '',
      project: prepared,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

interface SavedWindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

interface UiPrefsData {
  theme: ThemeMode;
  windowBounds?: SavedWindowBounds;
}

function sanitizeSavedWindowBounds(raw: unknown): SavedWindowBounds | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const width = typeof rec.width === 'number' && Number.isFinite(rec.width) ? Math.round(rec.width) : 0;
  const height = typeof rec.height === 'number' && Number.isFinite(rec.height) ? Math.round(rec.height) : 0;
  if (width < 720 || height < 540) return undefined;
  const x = typeof rec.x === 'number' && Number.isFinite(rec.x) ? Math.round(rec.x) : undefined;
  const y = typeof rec.y === 'number' && Number.isFinite(rec.y) ? Math.round(rec.y) : undefined;
  const maximized = rec.maximized === true;
  return {
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    width,
    height,
    ...(maximized ? { maximized: true } : {})
  };
}

function loadUiPrefs(): UiPrefsData {
  try {
    if (fs.existsSync(UI_PREFS_PATH)) {
      const raw = JSON.parse(fs.readFileSync(UI_PREFS_PATH, 'utf8')) as {
        theme?: unknown;
        windowBounds?: unknown;
      };
      const theme: ThemeMode = raw?.theme === 'dark' || raw?.theme === 'light' ? raw.theme : 'light';
      const windowBounds = sanitizeSavedWindowBounds(raw?.windowBounds);
      return {
        theme,
        ...(windowBounds ? { windowBounds } : {})
      };
    }
  } catch {
    // Ignore malformed ui-prefs.json and fallback to defaults
  }
  return { theme: 'light' };
}

const initialUiPrefs = loadUiPrefs();
let currentTheme: ThemeMode = initialUiPrefs.theme;
let savedWindowBounds: SavedWindowBounds | undefined = initialUiPrefs.windowBounds;
let windowBoundsSaveTimer: NodeJS.Timeout | null = null;
let pendingWorkspaceLayout: WorkspaceLayoutState | null = null;
let pendingWorkspaceLayoutTimer: NodeJS.Timeout | null = null;
const pendingCanvasNoteUpdates = new Map<string, NoteCanvasPosition>();
let pendingCanvasNotesTimer: NodeJS.Timeout | null = null;

function saveUiPrefsNow(): void {
  try {
    fs.mkdirSync(options.workspaceStoreDir, { recursive: true });
    const payload: UiPrefsData = {
      theme: currentTheme,
      ...(savedWindowBounds ? { windowBounds: savedWindowBounds } : {})
    };
    fs.writeFileSync(UI_PREFS_PATH, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Never crash on preference write failure
  }
}

function saveThemePref(theme: ThemeMode): void {
  currentTheme = theme;
  saveUiPrefsNow();
}

function captureWindowBounds(win: BaseWindow): void {
  if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  const maximized = win.isMaximized();
  if (!maximized) {
    const b = win.getBounds();
    if (b.width >= 720 && b.height >= 540) {
      savedWindowBounds = {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.round(b.width),
        height: Math.round(b.height),
        maximized: false
      };
    }
  } else {
    savedWindowBounds = {
      ...(savedWindowBounds ? savedWindowBounds : { width: 1520, height: 940 }),
      maximized: true
    };
  }
}

function scheduleWindowBoundsSave(): void {
  if (windowBoundsSaveTimer) {
    clearTimeout(windowBoundsSaveTimer);
  }
  windowBoundsSaveTimer = setTimeout(() => {
    windowBoundsSaveTimer = null;
    saveUiPrefsNow();
  }, 250);
}

function flushWindowBoundsSave(): void {
  if (windowBoundsSaveTimer) {
    clearTimeout(windowBoundsSaveTimer);
    windowBoundsSaveTimer = null;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    captureWindowBounds(mainWindow);
  }
  if (savedWindowBounds) {
    saveUiPrefsNow();
  }
}

function flushPendingCanvasPersistence(broadcast = true): void {
  if (pendingWorkspaceLayoutTimer) {
    clearTimeout(pendingWorkspaceLayoutTimer);
    pendingWorkspaceLayoutTimer = null;
  }
  if (pendingCanvasNotesTimer) {
    clearTimeout(pendingCanvasNotesTimer);
    pendingCanvasNotesTimer = null;
  }

  const noteEntries = Array.from(pendingCanvasNoteUpdates.entries()).map(([noteId, position]) => ({
    noteId,
    position
  }));
  pendingCanvasNoteUpdates.clear();

  const layoutSnapshot = pendingWorkspaceLayout;
  pendingWorkspaceLayout = null;

  if (noteEntries.length === 0 && !layoutSnapshot) {
    return;
  }

  let nextProject = ensureProjectLoaded();
  let changed = false;

  if (noteEntries.length > 0) {
    const withNotes = applyNoteCanvasUpdates(nextProject, noteEntries);
    if (withNotes !== nextProject) {
      nextProject = withNotes;
      changed = true;
    }
  }

  if (layoutSnapshot) {
    const withLayout = applyWorkspaceLayoutUpdate(nextProject, layoutSnapshot);
    if (withLayout !== nextProject) {
      nextProject = withLayout;
      changed = true;
    }
  }

  if (!changed) return;

  const saved = saveProjectPreservingWechatReceipt(nextProject);
  if (saved.ok) {
    currentProject = saved.project;
    if (broadcast) {
      broadcastToUiViews('project:updated', currentProject);
    }
  }
}

const photoQaEnabled = process.argv.includes('--qa-douyin-photo-fill');
const photoQaLatch = { used: false };
const editorFillDiagnostics = new Map<string, ReturnType<typeof summarizeEditorFill>>();
let mainWindow: BaseWindow | null = null;
let onboardingWindow: BrowserWindow | null = null;
let uiView: WebContentsView | null = null;
let canvasClipView: View | null = null;
let dockBackdropView: View | null = null;
let dockView: WebContentsView | null = null;
let creatorPanelView: WebContentsView | null = null;
let dragOverlayView: WebContentsView | null = null;
let shieldView: WebContentsView | null = null;
let manualShieldActive = false;
let canvasDragSequence = 0;
let canvasDragLease: { ticket: number; owner: WebViewCard; armed: boolean } | null = null;

function beginCanvasDragLease(): void {
  if (canvasDragLease) return;
  const owner = [...platforms.values()].find(rt => rt.nativeVisible && rt.native && !rt.native.isDestroyed())?.native;
  if (!owner) return;
  const ticket = ++canvasDragSequence;
  canvasDragLease = { ticket, owner, armed: false };
  owner.setCanvasDrag(ticket);
}

function endCanvasDragLease(notifyRenderer = false): void {
  const lease = canvasDragLease;
  if (!lease) return;
  canvasDragLease = null;
  lease.owner.setCanvasDrag(0);
  if (notifyRenderer && lease.armed && uiView && !uiView.webContents.isDestroyed()) {
    uiView.webContents.send('shield:pointer', { type: 'up', buttons: 0, contentX: 0, contentY: 0, screenX: 0, screenY: 0 });
  }
}
let selectionShieldActive = false;
let ctrlCameraActive = false;
let shiftZoomActive = false;
let altFocusActive = false;
let shiftHoldTimer: NodeJS.Timeout | null = null;
let currentDockState: DockState = 'hidden';
const creatorSession = new CreatorSessionStore(options.workspaceStoreDir);
let creatorPanelOpen = creatorSession.open;
let creatorPreview = false;
let creatorMotionSequence = 0;
let creatorMotionPosition = creatorPanelOpen ? 0 : 1;
let liveDockBackdrop: { x: number; y: number; width: number; height: number; radius: number } | null = null;
let workflowLayout: { id: string; targets: PlatformId[]; acknowledged: boolean; finish: (ready: boolean) => void } | null = null;
function completeWorkflowLayoutIfVisible() {
  const pending=workflowLayout;
  if(pending?.acknowledged && !workspaceGeometry.settling && pending.targets.every(id=>workspaceGeometry.cards.some(card=>card.platform===id&&!card.collapsed&&card.visible))) pending.finish(true);
}
let workflowWriting = false;
type PageFillReceipt = { draftKey: string; pageKey: string; requestId: string; state: 'written' | 'partial' };
let workflowWritten: { requestId: string; keys: Map<PlatformId, PageFillReceipt> } | null = null;
const lastPageFills = new Map<PlatformId, PageFillReceipt>();
const activePageWrites = new Set<PlatformId>();
let candidateCheckpointWarning: string | undefined;

function invalidatePageFill(platform: PlatformId, reason: 'navigation' | 'undo' = 'navigation'): void {
  // Undoing a caption does not revoke a file already handed to the browser.
  if (reason === 'undo' && platform === 'douyin' && isPartialOnCurrentPage(platform)) return;
  const receipts = new Set([lastPageFills.get(platform), workflowWritten?.keys.get(platform)]);
  lastPageFills.delete(platform);
  workflowWritten?.keys.delete(platform);
  for (const previous of receipts) {
    if (!previous) continue;
    broadcastToUiViews('workflow:write-update', {
      requestId: previous.requestId, platformId: platform, draftKey: previous.draftKey,
      state: 'blocked', message: '网页已变化，旧写入结果不再有效。可核对右侧并重新写入。'
    } satisfies WorkflowWriteUpdate);
  }
}

function verifiedWorkflowPage(platform: PlatformId, receipt: PageFillReceipt | undefined, draftKey: string): boolean {
  return Boolean(receipt && receipt.draftKey === draftKey && receipt.pageKey === platforms.get(platform)?.editorDocument.key());
}
function isPartialOnCurrentPage(platform: PlatformId): boolean {
  const receipt = lastPageFills.get(platform);
  return receipt?.state === 'partial' && receipt.pageKey === platforms.get(platform)?.editorDocument.key();
}
let workflowPreparing = false;
let creatorMotion: { id: number; timeout: NodeJS.Timeout } | undefined;
let lastNonCreatorFocus: FocusRestoreTarget = 'ui';
let workspaceGeometryReceived = false;
let workspaceGeometry: WorkspaceGeometrySnapshot = {
  canvasRect: { x: 0, y: 0, width: 1520, height: 940 },
  camera: { panX: 0, panY: 0, zoom: 1 },
  cards: []
};
let activeNoteDrag: {
  note: NoteDragStartPayload;
  lastTarget: ResolvedDropTarget | null;
  lastPoint: { contentX: number; contentY: number } | null;
  initialOsCursor: { x: number; y: number };
  osCursorMoved: boolean;
  pollTimer: NodeJS.Timeout | null;
} | null = null;
let dockAnimTimer: NodeJS.Timeout | null = null;
let dockDelayTimer: NodeJS.Timeout | null = null;
let lastZOrderKey = '';
let showRequestedLogged = false;
let uiFirstFrameLogged = false;

function broadcastToUiViews(channel: string, payload?: unknown): void {
  if (uiView && !uiView.webContents.isDestroyed()) {
    uiView.webContents.send(channel, payload);
  }
  if (dockView && !dockView.webContents.isDestroyed()) {
    dockView.webContents.send(channel, payload);
  }
  if (creatorPanelView && !creatorPanelView.webContents.isDestroyed()) {
    creatorPanelView.webContents.send(channel, payload);
  }
}

function getCurrentWindowDpiScale(): number {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const display = screen.getDisplayMatching(mainWindow.getBounds());
      if (display && Number.isFinite(display.scaleFactor) && display.scaleFactor > 0) {
        return display.scaleFactor;
      }
    }
    return screen.getPrimaryDisplay().scaleFactor || 1;
  } catch {
    return 1;
  }
}

interface PlatformRuntime {
  view: WebContentsView;
  native?: WebViewCard;
  nativeVisible?: boolean;
  editorDocument: ReturnType<typeof trackEditorDocument>;
  requestedZoom?: number;
  domVisibleReported: boolean;
  inputEchoReported: boolean;
  pollTimer: NodeJS.Timeout | null;
  pollInFlight: boolean;
  statusVisible: boolean;
  authPopups: Set<Electron.WebContents>;
  reloadPending: boolean;
  verificationActive: boolean;
  lastStatus: PlatformPageStatus;
}

const platforms = new Map<PlatformId, PlatformRuntime>();

const cardHost = path.join(app.isPackaged ? path.join(process.resourcesPath, 'webview-card')
  : path.resolve(__dirname, '../../tools/webview-card/bin/Release/net10.0-windows'), 'GaoChuang.CardHost.exe');
const normalData = path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'GaoChuang');
function nativeCardProfile(platform: 'douyin'|'wechat-channels') {
  return path.join(path.dirname(options.userDataDir),'LoginProbe',platform,'profile');
}
function useNativeCard(platform: PlatformId): boolean {
  return (platform === 'douyin' || platform === 'wechat-channels') && process.platform === 'win32' &&
    !options.loginDiagnostics && !process.argv.includes('--electron-cards') && fs.existsSync(cardHost) &&
    (options.userDataDir === path.join(normalData, 'userdata') || process.argv.includes('--webview2-cards'));
}

// Native child windows sit above the Chromium compositor. Exclude overlying
// cards, title bar, floating panels and input shields in physical pixels,
// using shaped regions so curved/rounded contours never carve rectangular holes.
function layoutNativeCards() {
  if (!mainWindow || mainWindow.isDestroyed() || ![...platforms.values()].some(rt => rt.native)) return;
  const scale = getCurrentWindowDpiScale();
  const px = (v: number) => Math.round(v * scale);
  const pxCeil = (v: number) => Math.ceil(v * scale);
  const viewport = mainWindow.getContentBounds();

  const overlayShapes: NativeExcludeShape[] = [];

  // 1. Strict top titlebar exclusion (ceil to prevent 1px bleed at fractional DPI)
  overlayShapes.push({
    k: 'r',
    l: 0,
    t: 0,
    r: pxCeil(viewport.width),
    b: pxCeil(TITLEBAR_HEIGHT)
  });

  // 2. Active full/partial input shields and drag overlay
  // Input-only Electron shields never punch holes in the native page pixels.
  const shieldBounds = shieldView?.getVisible() ? shieldView.getBounds() : null;
  const canvasMouseCapture = Boolean(shieldBounds?.width && shieldBounds.height &&
    (ctrlCameraActive || shiftZoomActive || altFocusActive || selectionShieldActive || manualShieldActive));
  const canvasCaptureBounds = shieldBounds && {
    l: px(shieldBounds.x), t: px(shieldBounds.y),
    r: px(shieldBounds.x + shieldBounds.width), b: px(shieldBounds.y + shieldBounds.height)
  };
  for (const v of [dragOverlayView]) {
    if (!v?.getVisible()) continue;
    const b = v.getBounds();
    if (b.width > 0 && b.height > 0) {
      overlayShapes.push({ k: 'r', l: px(b.x), t: px(b.y), r: px(b.x + b.width), b: px(b.y + b.height) });
    }
  }

  // A late geometry frame must not bring the blue glass back after release.
  const selection = manualShieldActive ? workspaceGeometry.marqueeRect : undefined;
  const marquee = selection && selection.width > 1 && selection.height > 1 ? {
    l: px(selection.x), t: px(selection.y),
    r: px(selection.x+selection.width), b: px(selection.y+selection.height),
    stroke: Math.max(1, px(1))
  } : undefined;

  // 3. Left dock rounded pill/panel (exact rounded region, no square corner cutouts)
  if (dockView?.getVisible() && currentDockState !== 'hidden') {
    const dockGeo = liveDockBackdrop ?? getDockBackdropGeometry(currentDockState);
    if (dockGeo.width > 0 && dockGeo.height > 0) {
      const r = px(dockGeo.radius);
      overlayShapes.push({
        k: 'rr',
        l: px(dockGeo.x),
        t: px(dockGeo.y),
        r: px(dockGeo.x + dockGeo.width),
        b: px(dockGeo.y + dockGeo.height),
        rx: r,
        ry: r
      });
    }
  }

  // The CSS sheet and the native cut use the same bottom-centered motion geometry.
  if (creatorPanelView?.getVisible()) {
    const host = creatorPanelView.getBounds();
    // The committed host size is the renderer's physical clipping boundary.
    // Do not recompute it from a newer resize than the host has received.
    const g = computeCreatorPanelGeometry(viewport, creatorPanelOpen, scale, !!creatorMotion);
    const sheetWidth = Math.max(0, host.width - 2 * CREATOR_SHADOW_INSET);
    const sheetHeight = Math.max(0, host.height - CREATOR_SHADOW_INSET);
    const f = creatorMotion
      ? computeCreatorMotionFrame(sheetWidth, sheetHeight, creatorMotionPosition)
      : { sx: 1, sy: 1, rx: creatorPanelOpen ? g.radius : g.width * CREATOR_SHOULDER_PERCENT / 100, ry: creatorPanelOpen ? g.radius : g.height };
    const w = sheetWidth * f.sx;
    const h = sheetHeight * f.sy;
    const left = host.x + (host.width - w) / 2;
    const bottom = host.y + host.height;
    // Shrink by one device pixel in motion: a small overlap is preferable to
    // exposing an unpainted crescent if Chromium commits a frame after the HWND.
    const edge = creatorMotion ? Math.max(2, px(2)) : 0;
    overlayShapes.push({
      k: 'arch', l: px(left) + edge, t: px(bottom - h) + edge,
      r: px(left + w) - edge, b: px(bottom),
      rx: Math.max(0, px(f.rx * f.sx) - edge), ry: Math.max(0, px(f.ry * f.sy) - edge)
    });
  }

  for (const [id, rt] of platforms) {
    if (!rt.native) continue;
    const bounds = rt.view.getBounds();
    const y = bounds.y + TITLEBAR_HEIGHT;
    if (!canRefreshPlatformCard(id, rt) || !bounds.width || !bounds.height || mainWindow.isMinimized() ||
        bounds.x >= viewport.width || y >= viewport.height || bounds.x + bounds.width <= 0 || y + bounds.height <= TITLEBAR_HEIGHT) {
      rt.native.layout({ visible: false });
      continue;
    }
    const z = workspaceGeometry.cards.find(c => c.platform === id)?.zOrder ?? 0;
    const coverShapes: NativeExcludeShape[] = workspaceGeometry.cards
      .filter(c => (c.visible || c.collapsed) && c.zOrder > z)
      .map(c => ({ ...c, y: c.y - (c.headerInset ?? 0), height: c.height + (c.headerInset ?? 0) }))
      .filter(b => b.width > 0 && b.height > 0)
      .map(b => ({
        k: 'rr' as const,
        l: px(b.x),
        t: px(b.y),
        r: px(b.x + b.width),
        b: px(b.y + b.height),
        rx: px(12),
        ry: px(12)
      }));
    const exclude = [...overlayShapes, ...coverShapes];
    rt.native.layout({ visible: true, x: px(bounds.x), y: px(y), width: px(bounds.width), height: px(bounds.height), exclude, canvasMouseCapture, canvasCaptureBounds, marquee });
  }
}

function emitPerfEvent(event: PerfMetricEvent): void {
  if (options.perfLogPath) {
    try {
      fs.mkdirSync(path.dirname(options.perfLogPath), { recursive: true });
      fs.appendFileSync(options.perfLogPath, `${JSON.stringify(event)}\n`, 'utf8');
    } catch {
      // Never crash the app on benchmark log failure
    }
  }
  broadcastToUiViews('perf:metric', event);
}

function sendCardStatus(status: PlatformPageStatus): void {
  broadcastToUiViews('cards:status-changed', status);
  broadcastCreatorRuntimeState();
  broadcastCreatorPanelState();
}

function resolveDemoAssetsDir(): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'demo-assets'),
    path.resolve(__dirname, '../../demo-assets'),
    path.resolve(process.cwd(), 'demo-assets')
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return candidates[1];
}

const TITLEBAR_HEIGHT = 36;

function syncUiViewBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !uiView || uiView.webContents.isDestroyed()) {
    return;
  }
  const { width, height } = mainWindow.getContentBounds();
  uiView.setBounds({ x: 0, y: 0, width, height });
  if (canvasClipView) {
    canvasClipView.setBounds({
      x: 0,
      y: TITLEBAR_HEIGHT,
      width: Math.max(1, width),
      height: Math.max(1, height - TITLEBAR_HEIGHT)
    });
  }
}

function clampZoom(value: number): number {
  return Math.round(Math.min(2.5, Math.max(MIN_CAMERA_ZOOM, value)) * 100) / 100;
}

function applyZoom(
  platform: PlatformId,
  nextFactor: number,
  anchor?: { localX: number; localY: number }
): number {
  const runtime = platforms.get(platform);
  const clamped = clampZoom(nextFactor);
  if (!runtime || runtime.view.webContents.isDestroyed()) return clamped;
  const wc = runtime.native ?? runtime.view.webContents;
  const oldZoom = wc.getZoomFactor() || 1;
  wc.setZoomFactor(clamped);
  runtime.requestedZoom = clamped;
  runtime.lastStatus = { ...runtime.lastStatus, zoomFactor: clamped };

  if (
    anchor &&
    Number.isFinite(anchor.localX) &&
    Number.isFinite(anchor.localY) &&
    Math.abs(clamped - oldZoom) >= 0.005
  ) {
    const lx = Math.max(0, Math.round(anchor.localX));
    const ly = Math.max(0, Math.round(anchor.localY));
    const script = `(() => {
      try {
        const lx = ${lx};
        const ly = ${ly};
        const oldZ = ${oldZoom};
        const newZ = ${clamped};
        const dx = lx * (1 / oldZ - 1 / newZ);
        const dy = ly * (1 / oldZ - 1 / newZ);
        const hit = document.elementFromPoint(lx / newZ, ly / newZ);
        let scroller = null;
        let el = hit;
        while (el && el !== document.body && el !== document.documentElement) {
          const st = getComputedStyle(el);
          const canY = (st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 4;
          const canX = (st.overflowX === 'auto' || st.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 4;
          if (canY || canX) { scroller = el; break; }
          el = el.parentElement;
        }
        const target = scroller || document.scrollingElement || document.documentElement;
        if (target) {
          target.scrollLeft += dx;
          target.scrollTop += dy;
        }
      } catch {}
    })();`;
    wc.executeJavaScript(script).catch(() => null);
  }

  if (uiView && !uiView.webContents.isDestroyed()) {
    uiView.webContents.send('cards:zoom-changed', { platform, zoomFactor: clamped });
  }
  return clamped;
}

function solveCubicBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sampleDX = (u: number) => (3 * ax * u + 2 * bx) * u + cx;
  let u = x;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(u) - x;
    const d = sampleDX(u);
    if (Math.abs(err) < 1e-5 || Math.abs(d) < 1e-6) break;
    u -= err / d;
  }
  u = Math.min(1, Math.max(0, u));
  return ((ay * u + by) * u + cy) * u;
}

function raiseTopmostViews(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const anyShield = manualShieldActive || selectionShieldActive || ctrlCameraActive || shiftZoomActive || altFocusActive;
  const shieldAboveDock = manualShieldActive || ctrlCameraActive || shiftZoomActive;

  const layers: View[] = [];
  const append = (view: View | null) => { if (view) layers.push(view); };
  const appendWeb = (view: WebContentsView | null) => {
    if (view && !view.webContents.isDestroyed()) layers.push(view);
  };
  if (anyShield && !shieldAboveDock) appendWeb(shieldView);
  append(dockBackdropView);
  appendWeb(dockView);
  appendWeb(creatorPanelView);
  if (shieldAboveDock) appendWeb(shieldView);
  if (activeNoteDrag) appendWeb(dragOverlayView);

  const children = mainWindow.contentView.children;
  const first = children.length - layers.length;
  const changeOrder = first < 0 || layers.some((layer, i) => children[first + i] !== layer);
  if (changeOrder) for (const layer of layers) mainWindow.contentView.addChildView(layer);
  layoutNativeCards();
  // Do not reparent the creator or input view on each animation/layout callback.
  // Cross-compositor z-order only needs a native repair when the order changed.
  if (changeOrder) for (const runtime of platforms.values()) {
    if (runtime.nativeVisible) runtime.native?.reassertOrder();
  }
}

function getOpenPlatformCards(): WorkspacePlatformCard[] {
  if (workspaceGeometry.cards.length > 0) {
    const seen = new Set<PlatformId>();
    const list: WorkspacePlatformCard[] = [];
    for (const card of workspaceGeometry.cards) {
      if (!isPlatformId(card.platform) || seen.has(card.platform)) continue;
      seen.add(card.platform);
      const rt = platforms.get(card.platform);
      list.push({
        platform: card.platform,
        displayName: PLATFORM_DISPLAY_NAMES[card.platform] || card.displayName,
        collapsed: Boolean(card.collapsed),
        visible: Boolean(card.visible),
        zOrder: card.zOrder,
        bounds: {
          x: Math.round(card.x || 0),
          y: Math.round(card.y || 0),
          width: Math.max(0, Math.round(card.width || 0)),
          height: Math.max(0, Math.round(card.height || 0))
        },
        pageState: rt?.lastStatus.state || card.pageState || 'unknown'
      });
    }
    return list;
  }

  // Fallback before first renderer geometry sync: use strictly created platform WebContentsViews (stable IDs, never inferred from page title)
  const fallback: WorkspacePlatformCard[] = [];
  for (const [platform, rt] of platforms.entries()) {
    const b = rt.view.getBounds();
    fallback.push({
      platform,
      displayName: PLATFORM_DISPLAY_NAMES[platform],
      collapsed: false,
      visible: rt.nativeVisible ?? rt.view.getVisible(),
      zOrder: platform === 'xhs' ? 11 : 12,
      bounds: { x: b.x, y: b.y + TITLEBAR_HEIGHT, width: b.width, height: b.height },
      pageState: rt.lastStatus.state
    });
  }
  return fallback;
}

// [Codex Integration Hook]
// Replace `createLocalStructuredExecutor()` below with DeepAI's single-platform model service
// (`CreatorModelService.generateForPlatform` from `src/main/services/creator-model-service.ts`)
// when integrating external model providers.
const creatorOrchestrator = new CreatorOrchestrator({
  shareArticleInBatch: true,
  getOpenPlatforms: () => getOpenPlatformCards(),
  getProject: () => ensureProjectLoaded(),
  // Publish live project state only via onProjectUpdated after the operation decides to apply it.
  saveProject: saveProjectPreservingWechatReceipt,
  getSettings: () => ({ mode: 'structured-local', provider: 'openai-compatible', baseUrl: '', apiKey: '', model: '' }),
  getMigrationInfo: () => {
    const meta = store.getMigrationMeta();
    return {
      readOnlyFutureVersion: meta.readOnlyFutureVersion,
      warnings: meta.warnings
    };
  },
  executor: createLocalStructuredExecutor(),
  onEvent: (event) => {
    broadcastToUiViews('creator:event', event);
  },
  onProjectUpdated: (project) => {
    currentProject = project;
    broadcastToUiViews('project:updated', project);
  },
  onRuntimeStateChanged: (state) => {
    if (state.activeRun) {
      const durable = creatorSession.setRun(creatorOrchestrator.getSessionCheckpoint(state.activeRun));
      candidateCheckpointWarning = durable ? undefined : '候选稿恢复记录未能写入磁盘。退出前请复制候选稿，或等磁盘可写后再采纳；目前只能在本次运行查看。';
    }
    broadcastToUiViews('creator:runtime-state', { ...state, candidateCheckpointWarning });
  }
});

function broadcastCreatorRuntimeState(): void {
  broadcastToUiViews('creator:runtime-state', creatorOrchestrator.getRuntimeState());
}

function buildCreatorPanelState(restoredFocusTarget: FocusRestoreTarget | null = null): CreatorPanelStatePayload {
  const windowBounds =
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow.getContentBounds()
      : { x: 0, y: 0, width: 1520, height: 940 };
  const dpiScale = getCurrentWindowDpiScale();
  const bounds = computeCreatorPanelGeometry(windowBounds, creatorPanelOpen, dpiScale, !!creatorMotion);
  return {
    open: creatorPanelOpen,
    preview: creatorPreview,
    motionId: creatorMotion?.id,
    bounds,
    windowBounds,
    dpiScale,
    lastFocusTarget: lastNonCreatorFocus,
    restoredFocusTarget,
    openPlatforms: getOpenPlatformCards(),
    restrictToOpenPlatforms: firstRunState !== null
  };
}

function broadcastCreatorPanelState(restoredFocusTarget: FocusRestoreTarget | null = null): void {
  broadcastToUiViews('creator:state-changed', buildCreatorPanelState(restoredFocusTarget));
}

const LIGHT_PILL_BACKDROP = 'rgba(238, 241, 246, 0.20)';
const DARK_PILL_BACKDROP = 'rgba(24, 24, 26, 0.22)';
const PILL_BLUR = 22;

// The material and shadow live in one renderer. No sibling blur layer can lag behind on resize.
function syncCreatorPanelGeometry(broadcast = true, restoredFocusTarget: FocusRestoreTarget | null = null): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const state = buildCreatorPanelState(restoredFocusTarget);

  if (creatorPanelView && !creatorPanelView.webContents.isDestroyed()) {
    const next = creatorViewBounds(state.bounds);
    const previous = creatorPanelView.getBounds();
    if (next.x !== previous.x || next.y !== previous.y || next.width !== previous.width || next.height !== previous.height) {
      creatorPanelView.setBounds(next);
    }
    if (!creatorPanelView.getVisible()) creatorPanelView.setVisible(true);
  }
  raiseTopmostViews();
  if (broadcast) {
    broadcastToUiViews('creator:state-changed', state);
  }
}

function restoreFocusAfterCreatorClose(): FocusRestoreTarget {
  const tryFocusPlatform = (platform: PlatformId): boolean => {
    const rt = platforms.get(platform);
    const cardMeta = workspaceGeometry.cards.find((c) => c.platform === platform);
    const cardVisible = cardMeta ? !cardMeta.collapsed && cardMeta.visible : true;
    if (rt && !rt.view.webContents.isDestroyed() && cardVisible) {
      (rt.native ?? rt.view.webContents).focus();
      return true;
    }
    return false;
  };

  if (isPlatformId(lastNonCreatorFocus)) {
    if (tryFocusPlatform(lastNonCreatorFocus)) {
      return lastNonCreatorFocus;
    }
    // Fallback to topmost visible expanded platform card if prior card was collapsed
    const visibleTop = [...workspaceGeometry.cards]
      .filter((c) => !c.collapsed && c.visible)
      .sort((a, b) => b.zOrder - a.zOrder)[0];
    if (visibleTop && tryFocusPlatform(visibleTop.platform)) {
      return visibleTop.platform;
    }
  } else if (lastNonCreatorFocus === 'dock') {
    if (currentDockState === 'expanded' && dockView && !dockView.webContents.isDestroyed()) {
      dockView.webContents.focus();
      return 'dock';
    }
  }

  if (uiView && !uiView.webContents.isDestroyed()) {
    uiView.webContents.focus();
  }
  return 'ui';
}

function finishCreatorMotion(id: number): void {
  if (!creatorMotion || creatorMotion.id !== id) return;
  clearTimeout(creatorMotion.timeout);
  creatorMotion = undefined;
  creatorMotionPosition = creatorPanelOpen ? 0 : 1;
  syncCreatorPanelGeometry();
}

function setCreatorPanelOpen(nextOpen: boolean, intent: 'explicit' | 'preview' | 'pin' = 'explicit'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wasOpen = creatorPanelOpen;
  const wasPreview = creatorPreview;
  // An old mouse leave must never dismiss a click or keyboard activation.
  if (intent === 'preview' && (nextOpen ? wasOpen : !wasPreview)) return;
  if (intent === 'pin' && !wasPreview) return;
  creatorPanelOpen = nextOpen;
  creatorPreview = nextOpen && intent === 'preview';
  const persistOpen = nextOpen && !creatorPreview;
  if (creatorSession.open !== persistOpen) creatorSession.setOpen(persistOpen);
  if (wasOpen !== nextOpen) {
    if (creatorMotion) clearTimeout(creatorMotion.timeout);
    // Keep the previous committed position until the renderer paints this motion.
    const id = ++creatorMotionSequence;
    // Release the expanded hit area even if the renderer reloads or stops painting.
    creatorMotion = { id, timeout: setTimeout(() => finishCreatorMotion(id), 1200) };
  }

  if (nextOpen) {
    syncCreatorPanelGeometry(true, null);
    // Hover leaves the current editor alone. A click should focus the actual control.
    if (intent === 'explicit' && creatorPanelView && !creatorPanelView.webContents.isDestroyed()) {
      creatorPanelView.webContents.focus();
      creatorPanelView.webContents.send('creator:focus-input');
    }
    return;
  }

  // Return keyboard control immediately, even while the panel is draining.
  syncCreatorPanelGeometry(false, null);
  const restoredTarget = wasOpen && !wasPreview ? restoreFocusAfterCreatorClose() : null;
  broadcastCreatorPanelState(restoredTarget);
}

function ensureDragOverlayView(): WebContentsView {
  if (dragOverlayView && !dragOverlayView.webContents.isDestroyed()) {
    return dragOverlayView;
  }

  dragOverlayView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'drag-overlay-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  dragOverlayView.setBackgroundColor('#00000000');

  const overlayHtml = `<!doctype html>
  <html lang="zh-CN"><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0;}
    html,body{width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif;user-select:none;-webkit-user-select:none;cursor:grabbing;}
    #root{position:relative;width:100%;height:100%;}
    .card-hit-frame{position:absolute;border-radius:14px;border:3px solid #2563eb;background:rgba(37,99,235,0.12);box-shadow:0 0 0 4px rgba(37,99,235,0.22),inset 0 0 24px rgba(37,99,235,0.14);pointer-events:none;display:none;}
    .card-hit-frame.is-xhs{border-color:#e11d48;background:rgba(225,29,72,0.12);box-shadow:0 0 0 4px rgba(225,29,72,0.24),inset 0 0 24px rgba(225,29,72,0.14);}
    .card-hit-badge{position:absolute;top:12px;left:50%;transform:translateX(-50%);padding:6px 14px;border-radius:999px;font-size:12px;font-weight:700;color:#fff;background:#1e293b;box-shadow:0 8px 24px rgba(0,0,0,0.28);white-space:nowrap;}
    .card-hit-frame.is-xhs .card-hit-badge{background:#e11d48;}
    .card-hit-frame.is-csdn .card-hit-badge{background:#2563eb;}
    .card-hit-frame.is-douyin{border-color:#fe2c55;background:rgba(254,44,85,0.12);box-shadow:0 0 0 4px rgba(254,44,85,0.22),inset 0 0 24px rgba(254,44,85,0.12);}
    .card-hit-frame.is-douyin .card-hit-badge{background:#111827;}
    .card-hit-frame.is-youtube{border-color:#dc2626;background:rgba(220,38,38,0.12);box-shadow:0 0 0 4px rgba(220,38,38,0.22),inset 0 0 24px rgba(220,38,38,0.12);}
    .card-hit-frame.is-youtube .card-hit-badge{background:#dc2626;}
    .card-hit-frame.is-kuaishou{border-color:#ff4906;background:rgba(255,73,6,0.12);box-shadow:0 0 0 4px rgba(255,73,6,0.22),inset 0 0 24px rgba(255,73,6,0.12);}
    .card-hit-frame.is-kuaishou .card-hit-badge{background:#ff4906;}
    .card-hit-frame.is-bilibili{border-color:#fb7299;background:rgba(251,114,153,0.12);box-shadow:0 0 0 4px rgba(251,114,153,0.22),inset 0 0 24px rgba(251,114,153,0.12);}
    .card-hit-frame.is-bilibili .card-hit-badge{background:#fb7299;}
    .card-hit-frame.is-wechat-channels{border-color:#fa9d3b;background:rgba(250,157,59,0.12);box-shadow:0 0 0 4px rgba(250,157,59,0.22),inset 0 0 24px rgba(250,157,59,0.12);}
    .card-hit-frame.is-wechat-channels .card-hit-badge{background:#fa9d3b;}
    .card-hit-frame.is-tiktok{border-color:#fe2c55;background:rgba(15,23,42,0.12);box-shadow:0 0 0 4px rgba(37,244,238,0.24),inset 0 0 24px rgba(254,44,85,0.12);}
    .card-hit-frame.is-tiktok .card-hit-badge{background:#0f172a;}
    .canvas-reticle{position:absolute;width:20px;height:20px;margin-left:-10px;margin-top:-10px;border-radius:50%;border:2px solid #059669;background:rgba(16,185,129,0.24);box-shadow:0 0 0 6px rgba(16,185,129,0.16);display:none;pointer-events:none;}
    .canvas-coord-badge{position:absolute;padding:5px 10px;border-radius:8px;background:#065f46;color:#ecfdf5;font-size:11.5px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;box-shadow:0 8px 20px rgba(0,0,0,0.24);display:none;pointer-events:none;}
    .outside-banner{position:fixed;top:46px;left:50%;transform:translateX(-50%);padding:7px 16px;border-radius:999px;background:rgba(220,38,38,0.94);color:#fff;font-size:12px;font-weight:700;box-shadow:0 10px 26px rgba(220,38,38,0.34);display:none;pointer-events:none;}
    .ghost-note{position:absolute;width:214px;padding:10px 12px;border-radius:12px;background:rgba(255,251,235,0.95);border:1.5px solid #f59e0b;color:#1e293b;box-shadow:0 16px 36px rgba(15,23,42,0.24);pointer-events:none;display:none;}
    .ghost-note.accent-sky{background:rgba(240,249,255,0.95);border-color:#0ea5e9;}
    .ghost-note.accent-rose{background:rgba(255,241,242,0.95);border-color:#f43f5e;}
    .ghost-note.accent-violet{background:rgba(245,243,255,0.95);border-color:#8b5cf6;}
    .ghost-title{font-size:12px;font-weight:700;margin-bottom:4px;display:flex;justify-content:space-between;gap:6px;}
    .ghost-tag{font-size:10px;padding:1px 6px;border-radius:999px;background:rgba(15,23,42,0.08);color:#334155;}
    .ghost-excerpt{font-size:11px;line-height:1.4;color:#475569;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
    .ghost-hint{margin-top:6px;padding-top:5px;border-top:1px dashed rgba(15,23,42,0.16);font-size:10.5px;font-weight:600;color:#0f172a;}
  </style></head><body><div id="root">
    <div id="cardFrame" class="card-hit-frame"><div id="cardBadge" class="card-hit-badge"></div></div>
    <div id="reticle" class="canvas-reticle"></div>
    <div id="coordBadge" class="canvas-coord-badge"></div>
    <div id="outsideBanner" class="outside-banner">已拖出窗口 · 松手将取消拖放并恢复交互</div>
    <div id="ghost" class="ghost-note">
      <div class="ghost-title"><span id="ghostTitle"></span><span id="ghostTag" class="ghost-tag"></span></div>
      <div id="ghostExcerpt" class="ghost-excerpt"></div>
      <div id="ghostHint" class="ghost-hint"></div>
    </div>
  </div><script>
    const cardFrame = document.getElementById('cardFrame');
    const cardBadge = document.getElementById('cardBadge');
    const reticle = document.getElementById('reticle');
    const coordBadge = document.getElementById('coordBadge');
    const outsideBanner = document.getElementById('outsideBanner');
    const ghost = document.getElementById('ghost');
    const ghostTitle = document.getElementById('ghostTitle');
    const ghostTag = document.getElementById('ghostTag');
    const ghostExcerpt = document.getElementById('ghostExcerpt');
    const ghostHint = document.getElementById('ghostHint');

    window.dragOverlayBridge.onDragUpdate((state) => {
      if (!state || !state.active || !state.note) {
        cardFrame.style.display = 'none';
        reticle.style.display = 'none';
        coordBadge.style.display = 'none';
        outsideBanner.style.display = 'none';
        ghost.style.display = 'none';
        return;
      }

      const t = state.target;
      ghost.className = 'ghost-note accent-' + (state.note.accent || 'amber');
      ghostTitle.textContent = state.note.title || '素材便签';
      ghostTag.textContent =
        state.note.kind === 'image'
          ? '图片便签'
          : state.note.kind === 'link'
            ? '链接便签'
            : state.note.kind === 'video'
              ? '视频便签'
              : '文本便签';
      ghostExcerpt.textContent = state.note.excerpt || '';

      const gx = Math.max(8, Math.min(window.innerWidth - 224, state.contentX + 16));
      const gy = Math.max(42, Math.min(window.innerHeight - 108, state.contentY + 14));
      ghost.style.left = gx + 'px';
      ghost.style.top = gy + 'px';
      ghost.style.display = 'block';

      cardFrame.style.display = 'none';
      reticle.style.display = 'none';
      coordBadge.style.display = 'none';
      outsideBanner.style.display = 'none';

      if (t && t.kind === 'platform-card') {
        cardFrame.className = 'card-hit-frame is-' + t.platformId;
        cardFrame.style.left = t.cardRect.x + 'px';
        cardFrame.style.top = t.cardRect.y + 'px';
        cardFrame.style.width = t.cardRect.width + 'px';
        cardFrame.style.height = t.cardRect.height + 'px';
        cardFrame.style.display = 'block';
        cardBadge.textContent = '命中真实卡片：' + t.displayName + ' · 输出 platformId="' + t.platformId + '"（不写入官方页）';
        ghostHint.textContent = '松手输出平台 ID：' + t.platformId + '（Esc 取消）';
      } else if (t && t.kind === 'canvas-blank') {
        reticle.style.left = t.contentX + 'px';
        reticle.style.top = t.contentY + 'px';
        reticle.style.display = 'block';
        coordBadge.style.left = Math.max(8, Math.min(window.innerWidth - 230, t.contentX + 16)) + 'px';
        coordBadge.style.top = Math.max(42, t.contentY - 32) + 'px';
        coordBadge.textContent = '画布空白处 · (' + t.canvasX + ', ' + t.canvasY + ')';
        coordBadge.style.display = 'block';
        ghostHint.textContent = '松手输出画布坐标 (' + t.canvasX + ', ' + t.canvasY + ')';
      } else if (t && t.kind === 'outside-window') {
        outsideBanner.style.display = 'block';
        ghostHint.textContent = '已拖出窗口 · 松手将自动取消';
      } else {
        ghostHint.textContent = '向右拖至空白画布或真实平台卡片（Esc 取消）';
      }
    });

    window.addEventListener('mousemove', (e) => {
      window.dragOverlayBridge.sendPointer({
        type: 'move',
        buttons: e.buttons,
        contentX: Math.round(e.clientX),
        contentY: Math.round(e.clientY)
      });
    });
    window.addEventListener('mouseup', (e) => {
      window.dragOverlayBridge.sendPointer({
        type: 'up',
        buttons: e.buttons,
        contentX: Math.round(e.clientX),
        contentY: Math.round(e.clientY)
      });
    });
    window.addEventListener('mousedown', () => {
      window.dragOverlayBridge.sendCancel('pointer-cancel');
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        window.dragOverlayBridge.sendCancel('escape');
      }
    });
  </script></body></html>`;

  attachCtrlCameraListener(dragOverlayView.webContents);
  dragOverlayView.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(overlayHtml)}`);
  dragOverlayView.setVisible(false);
  dragOverlayView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  return dragOverlayView;
}

function getCurrentDockHitRect(): RectBounds | null {
  if (currentDockState !== 'expanded') return null;
  const g = getDockBackdropGeometry('expanded');
  return { x: g.x, y: g.y, width: g.width, height: g.height };
}

function pushDragOverlayState(state: NoteDragLiveState): void {
  if (dragOverlayView && !dragOverlayView.webContents.isDestroyed()) {
    dragOverlayView.webContents.send('note-drag:overlay-update', state);
  }
}

function hideDragOverlay(): void {
  if (activeNoteDrag?.pollTimer) {
    clearInterval(activeNoteDrag.pollTimer);
    activeNoteDrag.pollTimer = null;
  }
  activeNoteDrag = null;
  if (dragOverlayView && !dragOverlayView.webContents.isDestroyed()) {
    pushDragOverlayState({ active: false, note: null, contentX: 0, contentY: 0, target: null });
    dragOverlayView.setVisible(false);
    dragOverlayView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  }
  raiseTopmostViews();
}

function refreshActiveNoteDragPosition(pointer?: NoteDragPointerPayload): ResolvedDropTarget | null {
  if (!activeNoteDrag || !mainWindow || mainWindow.isDestroyed()) return null;
  const content = mainWindow.getContentBounds();
  const osCursor = screen.getCursorScreenPoint();
  if (
    Math.abs(osCursor.x - activeNoteDrag.initialOsCursor.x) > 1 ||
    Math.abs(osCursor.y - activeNoteDrag.initialOsCursor.y) > 1
  ) {
    activeNoteDrag.osCursorMoved = true;
  }

  let contentX: number;
  let contentY: number;
  if (activeNoteDrag.osCursorMoved) {
    contentX = Math.round(osCursor.x - content.x);
    contentY = Math.round(osCursor.y - content.y);
  } else if (
    pointer &&
    typeof pointer.contentX === 'number' &&
    typeof pointer.contentY === 'number' &&
    Number.isFinite(pointer.contentX) &&
    Number.isFinite(pointer.contentY)
  ) {
    contentX = Math.round(pointer.contentX);
    contentY = Math.round(pointer.contentY);
  } else if (activeNoteDrag.lastPoint) {
    contentX = activeNoteDrag.lastPoint.contentX;
    contentY = activeNoteDrag.lastPoint.contentY;
  } else {
    contentX = Math.round(osCursor.x - content.x);
    contentY = Math.round(osCursor.y - content.y);
  }

  activeNoteDrag.lastPoint = { contentX, contentY };
  const target = resolveNoteDropTarget(
    contentX,
    contentY,
    { width: content.width, height: content.height },
    workspaceGeometry,
    getCurrentDockHitRect()
  );
  activeNoteDrag.lastTarget = target;
  pushDragOverlayState({
    active: true,
    note: activeNoteDrag.note,
    contentX,
    contentY,
    target
  });
  return target;
}

function startNoteDragSession(note: NoteDragStartPayload): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (activeNoteDrag) {
    cancelNoteDragSession('pointer-cancel');
  }
  const content = mainWindow.getContentBounds();
  const initialOsCursor = screen.getCursorScreenPoint();
  const overlay = ensureDragOverlayView();
  overlay.setBounds({
    x: 0,
    y: 0,
    width: Math.max(1, content.width),
    height: Math.max(1, content.height)
  });
  overlay.setVisible(true);

  const initialPoint =
    typeof note.contentX === 'number' && typeof note.contentY === 'number'
      ? { contentX: Math.round(note.contentX), contentY: Math.round(note.contentY) }
      : null;

  activeNoteDrag = {
    note,
    lastTarget: null,
    lastPoint: initialPoint,
    initialOsCursor,
    osCursorMoved: false,
    pollTimer: null
  };
  raiseTopmostViews();
  refreshActiveNoteDragPosition(initialPoint || undefined);

  activeNoteDrag.pollTimer = setInterval(() => {
    if (!activeNoteDrag || !mainWindow || mainWindow.isDestroyed()) {
      hideDragOverlay();
      return;
    }
    const osCursor = screen.getCursorScreenPoint();
    if (
      activeNoteDrag.osCursorMoved ||
      Math.abs(osCursor.x - activeNoteDrag.initialOsCursor.x) > 1 ||
      Math.abs(osCursor.y - activeNoteDrag.initialOsCursor.y) > 1
    ) {
      refreshActiveNoteDragPosition();
    }
  }, 16);
}

function cancelNoteDragSession(reason: NoteDragCancelReason): void {
  if (!activeNoteDrag) return;
  const note = activeNoteDrag.note;
  hideDragOverlay();
  const eventPayload: NoteDragCancelEvent = {
    noteId: note.noteId,
    noteTitle: note.title,
    reason,
    timestamp: formatLocalTimestamp()
  };
  broadcastToUiViews('note-drag:cancelled', eventPayload);
}

function finishNoteDragSession(pointer?: NoteDragPointerPayload): void {
  if (!activeNoteDrag) return;
  const note = activeNoteDrag.note;
  const target = refreshActiveNoteDragPosition(pointer);
  hideDragOverlay();

  if (!target || target.kind === 'outside-window') {
    const cancelEv: NoteDragCancelEvent = {
      noteId: note.noteId,
      noteTitle: note.title,
      reason: 'drag-out-of-window',
      timestamp: formatLocalTimestamp()
    };
    broadcastToUiViews('note-drag:cancelled', cancelEv);
    return;
  }

  if (target.kind === 'dock-origin') {
    const cancelEv: NoteDragCancelEvent = {
      noteId: note.noteId,
      noteTitle: note.title,
      reason: 'dock-origin',
      timestamp: formatLocalTimestamp()
    };
    broadcastToUiViews('note-drag:cancelled', cancelEv);
    return;
  }

  const timestamp = formatLocalTimestamp();
  const dropResult: NoteDropResult =
    target.kind === 'platform-card'
      ? {
          kind: 'platform-card',
          noteId: note.noteId,
          noteTitle: note.title,
          excerpt: note.excerpt,
          accent: note.accent,
          output: { platformId: target.platformId },
          timestamp
        }
      : {
          kind: 'canvas-blank',
          noteId: note.noteId,
          noteTitle: note.title,
          excerpt: note.excerpt,
          accent: note.accent,
          output: { canvasX: target.canvasX, canvasY: target.canvasY },
          timestamp
        };

  // Persist real note canvas coordinates OR multi-target platform binding (strictly separated; binding NEVER moves canvas coordinates, NEVER writes to official webpage!)
  const proj = ensureProjectLoaded();
  let dropPosition: NoteCanvasPosition | null = null;
  if (target.kind === 'canvas-blank') {
    const existingNote = proj.notes.find((n) => n.id === note.noteId);
    const board = computeWorkflowBoardBounds(
      workspaceGeometry.canvasRect.width || (mainWindow && !mainWindow.isDestroyed() ? mainWindow.getContentBounds().width : 1520),
      workspaceGeometry.canvasRect.height || (mainWindow && !mainWindow.isDestroyed() ? mainWindow.getContentBounds().height : 940)
    );
    dropPosition = clampNoteToBoard(
      {
        ...(existingNote?.canvasPosition ?? {}),
        canvasX: target.canvasX,
        canvasY: target.canvasY
      },
      board
    );
    if (dropResult.kind === 'canvas-blank') {
      dropResult.output.canvasX = dropPosition.canvasX;
      dropResult.output.canvasY = dropPosition.canvasY;
    }
  }
  const nextProj =
    target.kind === 'platform-card'
      ? applyNotePlatformBind(proj, note.noteId, target.platformId, timestamp)
      : applyNoteCanvasDrop(proj, note.noteId, dropPosition, timestamp);
  if (nextProj !== proj) {
    const saved = saveProjectPreservingWechatReceipt(nextProj);
    currentProject = saved.ok ? saved.project : nextProj;
    broadcastToUiViews('project:updated', currentProject);
  }

  broadcastToUiViews('note-drag:dropped', dropResult);
}

function getDockBackdropGeometry(state: DockState): { x: number; y: number; width: number; height: number; radius: number } {
  const content = mainWindow && !mainWindow.isDestroyed()
    ? mainWindow.getContentBounds()
    : { x: 0, y: 0, width: 1520, height: 940 };
  const h = Math.max(420, content.height);
  const surfaceH = Math.max(360, h - TITLEBAR_HEIGHT);
  const midLocalY = Math.round((surfaceH + TITLEBAR_HEIGHT) / 2) - TITLEBAR_HEIGHT;

  if (state === 'hidden') {
    const localTop = Math.max(8, midLocalY - 26);
    return { x: 6, y: TITLEBAR_HEIGHT + localTop, width: 5, height: 52, radius: 3 };
  }
  if (state === 'pill') {
    const pillH = Math.min(372, Math.max(280, surfaceH - 60));
    const localTop = Math.max(8, Math.round(midLocalY - pillH / 2));
    return { x: 14, y: TITLEBAR_HEIGHT + localTop, width: 52, height: pillH, radius: 26 };
  }
  return { x: 12, y: TITLEBAR_HEIGHT + 6, width: 524, height: Math.max(360, surfaceH - 18), radius: 16 };
}

function getDockWebViewGeometry(state: DockState): { x: number; y: number; width: number; height: number } {
  const content = mainWindow && !mainWindow.isDestroyed()
    ? mainWindow.getContentBounds()
    : { x: 0, y: 0, width: 1520, height: 940 };
  const h = Math.max(420, content.height);
  const surfaceH = Math.max(360, h - TITLEBAR_HEIGHT);
  // Keep x=0, y=TITLEBAR_HEIGHT, height=surfaceH invariant across ALL states so the droplet NEVER jumps vertically!
  const width = state === 'hidden' ? 18 : state === 'pill' ? 82 : 548;
  return { x: 0, y: TITLEBAR_HEIGHT, width, height: surfaceH };
}

function applyDockGlassSurface(state: DockState): void {
  // Never call setBackgroundBlur/setBorderRadius on dockView; keep it pure transparent once at creation.
  // Never call setBackgroundBlur(0) on dockBackdropView either: keep its blur layer persistent and only
  // toggle visibility, then ALWAYS re-raise dockView ABOVE dockBackdropView!
  if (!dockBackdropView) return;
  try {
    if (state === 'hidden') {
      dockBackdropView.setVisible(false);
    } else if (state === 'pill') {
      dockBackdropView.setBackgroundColor(currentTheme === 'dark' ? DARK_PILL_BACKDROP : LIGHT_PILL_BACKDROP);
      dockBackdropView.setBackgroundBlur(PILL_BLUR);
      dockBackdropView.setVisible(true);
    } else {
      dockBackdropView.setBackgroundColor(currentTheme === 'dark' ? DARK_PILL_BACKDROP : 'rgba(226, 234, 244, 0.24)');
      dockBackdropView.setBackgroundBlur(currentTheme === 'dark' ? PILL_BLUR : 24);
      dockBackdropView.setVisible(true);
    }
  } catch {
    // Graceful fallback if platform compositor ignores blur
  }
  raiseTopmostViews();
}

function animateDockToState(nextState: DockState, instant = false): void {
  const prevState = currentDockState;
  currentDockState = nextState;
  broadcastToUiViews('dock:state-changed', nextState);

  if (!dockView || dockView.webContents.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  if (dockAnimTimer) {
    clearInterval(dockAnimTimer);
    dockAnimTimer = null;
  }
  if (dockDelayTimer) {
    clearTimeout(dockDelayTimer);
    dockDelayTimer = null;
  }

  const targetBackdrop = getDockBackdropGeometry(nextState);
  const targetWebView = getDockWebViewGeometry(nextState);

  if (instant || prevState === nextState) {
    if (dockBackdropView) {
      dockBackdropView.setBounds({
        x: targetBackdrop.x,
        y: targetBackdrop.y,
        width: targetBackdrop.width,
        height: targetBackdrop.height
      });
      try {
        dockBackdropView.setBorderRadius(targetBackdrop.radius);
      } catch {}
    }
    dockView.setBounds(targetWebView);
    applyDockGlassSurface(nextState);
    return;
  }

  // On expand, widen dockView ONCE upfront (x=0, y=36, height invariant -> ZERO pixel jump!).
  // On collapse to hidden, keep dockView wide until the full liquid deflation settles back into the 5x52 droplet!
  if (nextState !== 'hidden') {
    dockView.setBounds(targetWebView);
    applyDockGlassSurface(nextState);
  } else {
    raiseTopmostViews();
  }

  const startDelayMs = prevState === 'expanded' && nextState === 'hidden' ? 120 : 0;
  const durationMs =
    nextState === 'pill'
      ? 460
      : nextState === 'expanded'
        ? 440
        : prevState === 'expanded'
          ? 420
          : 400;

  if (!dockBackdropView) {
    if (nextState === 'hidden') {
      dockDelayTimer = setTimeout(() => {
        dockDelayTimer = null;
        if (dockView && !dockView.webContents.isDestroyed()) {
          dockView.setBounds(targetWebView);
        }
      }, startDelayMs + durationMs + 20);
    }
    return;
  }

  const prevBackdrop = getDockBackdropGeometry(prevState);
  const curBounds = dockBackdropView.getVisible() ? dockBackdropView.getBounds() : null;
  const startRect =
    prevState === 'hidden' || !curBounds || curBounds.width < 4
      ? prevBackdrop
      : {
          x: curBounds.x,
          y: curBounds.y,
          width: curBounds.width,
          height: curBounds.height,
          radius: prevState === 'pill' ? 26 : 16
        };

  const endRect = targetBackdrop;
  dockBackdropView.setBounds({
    x: startRect.x,
    y: startRect.y,
    width: startRect.width,
    height: startRect.height
  });
  try {
    dockBackdropView.setBorderRadius(startRect.radius);
  } catch {}
  dockBackdropView.setVisible(true);
  raiseTopmostViews();

  // Exact matching CSS cubic-bezier curves so native blur & CSS glass shell swell as ONE single liquid droplet
  const bezier: [number, number, number, number] =
    nextState === 'pill'
      ? [0.28, 1.18, 0.34, 1]
      : nextState === 'expanded'
        ? [0.24, 1.05, 0.30, 1]
        : prevState === 'expanded'
          ? [0.36, 0, 0.2, 1]
          : [0.4, 0, 0.2, 1];

  const runInterpolation = () => {
    const startedAt = performance.now();

    dockAnimTimer = setInterval(() => {
      if (!dockBackdropView || !dockView || dockView.webContents.isDestroyed()) {
        if (dockAnimTimer) clearInterval(dockAnimTimer);
        dockAnimTimer = null;
        return;
      }

      const rawT = Math.min(1, (performance.now() - startedAt) / durationMs);
      const ease = solveCubicBezier(bezier[0], bezier[1], bezier[2], bezier[3], rawT);

      const lerp = (a: number, b: number) => Math.round(a + (b - a) * ease);
      const width = Math.max(5, lerp(startRect.width, endRect.width));
      const height = Math.max(44, lerp(startRect.height, endRect.height));
      const x = Math.max(4, lerp(startRect.x, endRect.x));
      const y = Math.max(TITLEBAR_HEIGHT + 2, lerp(startRect.y, endRect.y));
      const maxSafeRadius = Math.floor(Math.min(width, height) / 2);
      const radius = Math.min(maxSafeRadius, Math.max(2, lerp(startRect.radius, endRect.radius)));

      dockBackdropView.setBounds({ x, y, width, height });
      try {
        dockBackdropView.setBorderRadius(radius);
      } catch {}
      liveDockBackdrop = { x, y, width, height, radius };
      layoutNativeCards();

      if (rawT >= 1) {
        if (dockAnimTimer) clearInterval(dockAnimTimer);
        dockAnimTimer = null;
        liveDockBackdrop = null;
        dockBackdropView.setBounds({
          x: targetBackdrop.x,
          y: targetBackdrop.y,
          width: targetBackdrop.width,
          height: targetBackdrop.height
        });
        try {
          dockBackdropView.setBorderRadius(targetBackdrop.radius);
        } catch {}
        if (nextState === 'hidden') {
          dockView.setBounds(targetWebView);
        }
        applyDockGlassSurface(nextState);
      }
    }, 16);
  };

  if (startDelayMs > 0) {
    dockDelayTimer = setTimeout(() => {
      dockDelayTimer = null;
      runInterpolation();
    }, startDelayMs);
  } else {
    runInterpolation();
  }
}

function updateModifierShield(overrideCursor?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (ctrlCameraActive || shiftZoomActive || altFocusActive || selectionShieldActive) {
    const content = mainWindow.getContentBounds();
    const sv = ensureShieldView();
    sv.setBounds({
      x: 0,
      y: TITLEBAR_HEIGHT,
      width: Math.max(1, content.width),
      height: Math.max(1, content.height - TITLEBAR_HEIGHT)
    });
    sv.setVisible(true);
    const cursor = overrideCursor || (ctrlCameraActive ? 'grab' : shiftZoomActive ? 'zoom-in' : altFocusActive ? 'pointer' : 'default');
    sv.webContents.executeJavaScript(`document.documentElement.style.cursor = ${JSON.stringify(cursor)};`).catch(() => null);
    raiseTopmostViews();
  } else if (!manualShieldActive && shieldView && !shieldView.webContents.isDestroyed()) {
    shieldView.setVisible(false);
    shieldView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    layoutNativeCards();
  }
}

function setSelectionShield(active: boolean, cursor?: string): void {
  selectionShieldActive = active;
  if (!active && !ctrlCameraActive && !shiftZoomActive && !altFocusActive && !manualShieldActive) {
    if (shieldView && !shieldView.webContents.isDestroyed()) {
      shieldView.setVisible(false);
      shieldView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      layoutNativeCards();
    }
    return;
  }
  updateModifierShield(cursor);
}

function setCtrlCameraMode(active: boolean): void {
  if (ctrlCameraActive === active) return;
  ctrlCameraActive = active;
  if (active) setAltFocusMode(false);
  broadcastToUiViews('canvas:ctrl-mode', active);
  updateModifierShield();
}

function clearShiftHoldTimer(): void {
  if (shiftHoldTimer) {
    clearTimeout(shiftHoldTimer);
    shiftHoldTimer = null;
  }
}

function scheduleShiftZoom(): void {
  if (shiftZoomActive || shiftHoldTimer) return;
  // Ignore quick IME toggles or uppercase typing.
  shiftHoldTimer = setTimeout(() => {
    shiftHoldTimer = null;
    setShiftZoomMode(true);
  }, 180);
}

function setShiftZoomMode(active: boolean): void {
  if (!active) {
    clearShiftHoldTimer();
  }
  if (shiftZoomActive === active) return;
  shiftZoomActive = active;
  if (active) setAltFocusMode(false);
  broadcastToUiViews('canvas:shift-zoom-mode', active);
  updateModifierShield();
}

function setAltFocusMode(active: boolean): void {
  if (altFocusActive === active) return;
  altFocusActive = active;
  broadcastToUiViews('canvas:alt-focus-mode', active);
  updateModifierShield();
}

function attachCtrlCameraListener(wc: Electron.WebContents): void {
  wc.on('before-input-event', (event, input) => {
    if (
      input.type === 'keyDown' &&
      (input.control || input.meta) &&
      !input.alt &&
      !input.shift &&
      input.key.toLowerCase() === 'j'
    ) {
      event.preventDefault();
      setCreatorPanelOpen(!creatorPanelOpen);
      return;
    }

    if (input.key === 'Control') {
      if (input.type === 'keyDown' && !input.alt) {
        setShiftZoomMode(false);
        setCtrlCameraMode(true);
      } else if (input.type === 'keyUp') {
        setCtrlCameraMode(false);
      }
      return;
    }

    if (input.key === 'Shift') {
      if (input.type === 'keyDown' && !input.alt && !input.control && !input.meta) {
        scheduleShiftZoom();
      } else if (input.type === 'keyUp') {
        setShiftZoomMode(false);
      }
      return;
    }

    if (input.code === 'AltLeft' || (input.key === 'Alt' && input.code !== 'AltRight')) {
      if (input.type === 'keyDown' && !input.control && !input.meta && !input.shift) {
        event.preventDefault();
        setAltFocusMode(true);
      } else if (input.type === 'keyUp') {
        if (altFocusActive) event.preventDefault();
        setAltFocusMode(false);
      }
      return;
    }

    if (input.type === 'keyDown' && input.alt && !input.control && !input.meta && !input.shift && input.code === 'KeyM') {
      event.preventDefault();
      setAltFocusMode(false);
      if (uiView && !uiView.webContents.isDestroyed()) {
        uiView.webContents.send('canvas:alt-fold');
      }
      return;
    }

    if (input.type === 'keyDown' && altFocusActive && input.code !== 'AltLeft' && input.key !== 'Alt') {
      // Any key combo like Alt+Tab or Alt+F4 immediately releases the Alt focus shield
      setAltFocusMode(false);
    }

    if (input.type === 'keyDown' && input.key === 'Escape') {
      if (activeNoteDrag) {
        event.preventDefault();
        cancelNoteDragSession('escape');
        return;
      }
      if (creatorPanelOpen && creatorPanelView && !creatorPanelView.webContents.isDestroyed()) {
        if (wc !== creatorPanelView.webContents) {
          event.preventDefault();
          setCreatorPanelOpen(false);
          return;
        }
      }
      if (uiView && !uiView.webContents.isDestroyed()) {
        uiView.webContents.send('canvas:escape');
      }
      return;
    }

    // Any other key pressed while waiting for Shift long-press (e.g. Shift+A / Shift+:) cancels pending zoom
    if (input.type === 'keyDown' && shiftHoldTimer) {
      clearShiftHoldTimer();
    }
  });
}

function ensureShieldView(): WebContentsView {
  if (shieldView && !shieldView.webContents.isDestroyed()) {
    return shieldView;
  }

  shieldView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'shield-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });

  // Fully transparent ARGB background so drag/resize/selection/Ctrl-pan capture never obscures live webpages
  shieldView.setBackgroundColor('#00000000');

  const shieldHtml = `<!doctype html>
  <html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;user-select:none;-webkit-user-select:none;}
  </style></head><body><script>
    window.addEventListener('mousedown', (e) => {
      window.shieldBridge.sendPointer({ type: 'down', screenX: e.screenX, screenY: e.screenY, buttons: e.buttons, altKey: e.altKey });
    });
    window.addEventListener('mousemove', (e) => {
      window.shieldBridge.sendPointer({ type: 'move', screenX: e.screenX, screenY: e.screenY, buttons: e.buttons });
    });
    window.addEventListener('mouseup', (e) => {
      window.shieldBridge.sendPointer({ type: 'up', screenX: e.screenX, screenY: e.screenY, buttons: e.buttons });
    });
    window.addEventListener('dblclick', (e) => {
      window.shieldBridge.sendPointer({ type: 'dblclick', screenX: e.screenX, screenY: e.screenY, buttons: e.buttons });
    });
    window.addEventListener('wheel', (e) => {
      e.preventDefault();
      window.shieldBridge.sendPointer({ type: 'wheel', screenX: e.screenX, screenY: e.screenY, buttons: e.buttons, deltaX: e.deltaX, deltaY: e.deltaY });
    }, { passive: false });
  </script></body></html>`;

  attachCtrlCameraListener(shieldView.webContents);
  shieldView.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(shieldHtml)}`);
  shieldView.setVisible(false);
  shieldView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  return shieldView;
}

function setShieldState(
  active: boolean,
  cursor?: string,
  bounds?: { x: number; y: number; width: number; height: number }
): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  manualShieldActive = active;
  if (active) beginCanvasDragLease();
  else {
    endCanvasDragLease();
    if (workspaceGeometry.marqueeRect) workspaceGeometry = { ...workspaceGeometry, marqueeRect: undefined };
  }
  const sv = ensureShieldView();

  if (!active) {
    if (!ctrlCameraActive && !shiftZoomActive && !altFocusActive && !selectionShieldActive) {
      sv.setVisible(false);
      sv.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      layoutNativeCards();
    } else if (selectionShieldActive || ctrlCameraActive || shiftZoomActive || altFocusActive) {
      updateModifierShield();
    }
    return;
  }

  const content = mainWindow.getContentBounds();
  const targetBounds = bounds
    ? {
        x: Math.max(0, Math.round(bounds.x)),
        y: Math.max(0, Math.round(bounds.y)),
        width: Math.max(1, Math.round(bounds.width)),
        height: Math.max(1, Math.round(bounds.height))
      }
    : { x: 0, y: 36, width: content.width, height: Math.max(1, content.height - 36) };

  sv.setBounds(targetBounds);
  sv.setVisible(true);
  raiseTopmostViews();

  if (cursor) {
    sv.webContents
      .executeJavaScript(`document.documentElement.style.cursor = ${JSON.stringify(cursor)};`)
      .catch(() => null);
  }
}

/** A folded or off-canvas card keeps its document (including any login state), but is never refreshed. */
function canRefreshPlatformCard(platform: PlatformId, runtime = platforms.get(platform)): runtime is PlatformRuntime {
  if (!runtime || platforms.get(platform) !== runtime || runtime.view.webContents.isDestroyed() ||
      !(runtime.nativeVisible ?? runtime.view.getVisible())) {
    return false;
  }
  if (!workspaceGeometryReceived) return false;
  const card = workspaceGeometry.cards.find((entry) => entry.platform === platform);
  return Boolean(card?.visible && !card.collapsed);
}

function stopDomVisibilityPolling(runtime: PlatformRuntime): void {
  if (runtime.pollTimer) clearInterval(runtime.pollTimer);
  runtime.pollTimer = null;
}

function startDomVisibilityPolling(platform: PlatformId, runtime: PlatformRuntime): void {
  if (runtime.pollTimer || !canRefreshPlatformCard(platform, runtime)) return;
  const startedAt = Date.now();
  let lastProbeAt = 0;
  const timer = setInterval(() => void poll(), 350);
  const poll = async () => {
    if (runtime.pollTimer !== timer) return;
    const waitingForLogin = (platform === 'wechat-channels' || platform === 'douyin') &&
      (runtime.lastStatus.state === 'login_required' || runtime.verificationActive);
    const now = Date.now();
    if (!canRefreshPlatformCard(platform, runtime) || now - startedAt > (waitingForLogin ? 180000 : 25000)) {
      stopDomVisibilityPolling(runtime);
      return;
    }
    // The QR panel may update in place. Read it at low frequency while visible, without navigation.
    if (waitingForLogin && now - lastProbeAt < 1200) return;
    lastProbeAt = now;
    try {
      if (!await refreshPlatformStatusOnce(platform) || runtime.pollTimer !== timer) return;
      const { state, url } = runtime.lastStatus;
      if (state === 'editor_ready' || state === 'login_required' || state === 'draftbox' || runtime.verificationActive) {
        if ((platform !== 'wechat-channels' && platform !== 'douyin') ||
            (state !== 'login_required' && !runtime.verificationActive)) {
          stopDomVisibilityPolling(runtime);
        }
        if (!runtime.domVisibleReported && (state === 'editor_ready' || state === 'login_required')) {
          runtime.domVisibleReported = true;
          emitPerfEvent({
            event: 'editor_dom_visible',
            host: 'gaochuang-electron',
            platform,
            state,
            elapsed_ms: Math.max(0, Date.now() - options.launchEpochMs),
            url,
            timestamp_ms: Date.now()
          });
        }
      }
    } catch {
      // A transient navigation will be inspected again only while the card is expanded.
    }
  };
  runtime.pollTimer = timer;
  void poll();
}

async function refreshPlatformStatusOnce(platform: PlatformId): Promise<boolean> {
  const runtime = platforms.get(platform);
  if (!canRefreshPlatformCard(platform, runtime) || runtime.pollInFlight) return false;
  const wc = runtime.view.webContents;
  const source = runtime.native ?? wc;
  if (source.isDestroyed() || source.isLoadingMainFrame()) return false;
  const documentKey = runtime.editorDocument.key();
  if (!documentKey) return false;
  runtime.pollInFlight = true;
  try {
    const receipt = lastPageFills.get(platform);
    if (receipt && receipt.pageKey !== runtime.editorDocument.key()) invalidatePageFill(platform);
    const url = source.getURL();
    let status: Omit<PlatformPageStatus, 'zoomFactor'>;
    let verificationActive = false;
    if (platform === 'xhs') {
      const snap = await snapshotXhsDom(wc);
      status = {
        platform: 'xhs',
        url: snap.url,
        state: snap.state,
        bannerObserved: snap.bannerObserved,
        bannerText: snap.bannerText
      };
    } else if (platform === 'csdn') {
      const snap = await snapshotCsdnDom(wc);
      status = {
        platform: 'csdn',
        url: snap.url,
        state: snap.state
      };
    } else if (platform === 'douyin' || platform === 'kuaishou' || platform === 'bilibili' || platform === 'wechat-channels') {
      const snap =
        platform === 'douyin'
          ? await snapshotDouyinDom(source)
          : platform === 'kuaishou'
            ? await snapshotKuaishouDom(wc)
            : platform === 'bilibili'
              ? await snapshotBilibiliDom(wc)
              : await snapshotWechatChannelsDom(source);
      verificationActive = snap.manualVerificationRequired || !!snap.accessLimited;
      const loginPhase = snap.accessLimited ? 'access-limited'
        : snap.manualVerificationRequired ? 'verification'
        : platform === 'wechat-channels' && snap.state === 'login_required' && 'qrScanned' in snap
        ? ('qrExpired' in snap && snap.qrExpired ? 'expired' : snap.qrScanned ? 'phone-confirmation' : 'scan')
        : undefined;
      const douyinDraft = platform === 'douyin' ? currentProject?.drafts.douyin : undefined;
      let articleReady = false;
      if ((platform === 'kuaishou' || platform === 'bilibili') && !currentProject?.drafts[platform].videoAssetId &&
          snap.state === 'unknown' && !verificationActive) {
        articleReady = await hasEmptyArticleEntry(wc, platform).catch(() => false);
      }
      if (douyinDraft && !douyinDraft.videoAssetId && snap.state === 'unknown' && !verificationActive) {
        const mode = douyinDraft.imageIds.length ? 'photo' : 'text';
        const candidate = await inspectDouyinArticleEntry(source, mode).catch(() => null);
        articleReady = !!(candidate?.official && candidate.visible && !candidate.accessLimited && !candidate.verification &&
          (candidate.entry === 'creative_home' && candidate.modeSwitchAvailable ||
            mode === 'text' && (candidate.entry === 'article_landing' || candidate.entry === 'article_editor') ||
            mode === 'photo' && (candidate.entry === 'photo_picker' || candidate.entry === 'photo_editor')));
      }
      status = {
        platform,
        url: snap.url,
        state: articleReady ? 'editor_ready' : snap.state,
        loginPhase,
        draftSupported: articleReady ? false : snap.hasDraftButton,
        uploadState: snap.uploadState
      };
    } else if (platform === 'juejin' || platform === 'zhihu') {
      const snap = platform === 'juejin' ? await snapshotJuejinDom(wc) : await snapshotZhihuDom(wc);
      status = {
        platform,
        url: snap.url,
        state: snap.state,
        draftSupported: true
      };
    } else {
      return false;
    }
    if (!canRefreshPlatformCard(platform, runtime) || runtime.editorDocument.key() !== documentKey || source.getURL() !== url) {
      return false;
    }
    const previous = runtime.lastStatus;
    if (previous.state !== status.state || previous.loginPhase !== status.loginPhase || runtime.verificationActive !== verificationActive) {
      loginTrace?.(platform, wc.id, 'page-status', status.url, status.state, status.loginPhase, verificationActive);
    }
    runtime.verificationActive = verificationActive;
    runtime.lastStatus = { ...status, url: source.getURL(), zoomFactor: source.getZoomFactor(), webView2: !!runtime.native };
    if (JSON.stringify(previous) !== JSON.stringify(runtime.lastStatus)) sendCardStatus(runtime.lastStatus);
    return true;
  } finally {
    runtime.pollInFlight = false;
  }
}

function installCsdnEditorBackBridge(wc: Electron.WebContents): void {
  if (wc.isDestroyed()) return;
  const currentUrl = wc.getURL() || '';
  if (!isCsdnEditorUrl(currentUrl)) return;

  const homeUrl = PLATFORM_HOME_URLS.csdn;
  wc.executeJavaScript(`(() => {
    if (window.__gaochuangCsdnBackPatched) return;
    window.__gaochuangCsdnBackPatched = true;
    const HOME_URL = ${JSON.stringify(homeUrl)};
    const BACK_RE = /^[<‹←〈\\s]*返回$/;

    function findCsdnBackButton(startEl) {
      let cur = startEl;
      for (let depth = 0; depth < 6 && cur && cur !== document.body && cur !== document.documentElement; depth += 1) {
        const rect = cur.getBoundingClientRect();
        if (rect.width > 0 && rect.width <= 200 && rect.height > 0 && rect.height <= 68 && rect.top < 110 && rect.left < 460) {
          const label = (cur.textContent || '').replace(/\\s+/g, ' ').trim();
          if (BACK_RE.test(label)) {
            return cur;
          }
        }
        cur = cur.parentElement;
      }
      return null;
    }

    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.editor__inner, [contenteditable="true"], .el-message-box, .el-dialog, [role="dialog"]')) {
        return;
      }

      const backEl = findCsdnBackButton(target);
      if (!backEl) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      window.location.assign(HOME_URL);
    }, true);
  })()`, true).catch(() => null);
}

function createPlatformView(platform: WebViewPlatformId, waitForLayout = false): WebContentsView {
  const existing = platforms.get(platform);
  if (existing && !existing.view.webContents.isDestroyed()) {
    return existing.view;
  }

  const partition = PLATFORM_PARTITIONS[platform];
  // Strictly sandboxed & context-isolated; platform-preload exposes ZERO globals to remote sites
  // and only forwards double-click screen coordinates for frameless board collapse/selection.
  // Default Electron User-Agent is intentionally preserved (no UA spoofing).
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'platform-preload.js'),
      partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  try {
    view.setBorderRadius(14);
  } catch {
    // Graceful fallback if border radius unsupported
  }

  const runtime: PlatformRuntime = {
    view,
    editorDocument: trackEditorDocument(view.webContents, platform === 'bilibili', () => { if (platforms.get(platform)?.view === view) invalidatePageFill(platform); }),
    domVisibleReported: false,
    inputEchoReported: false,
    pollTimer: null,
    pollInFlight: false,
    statusVisible: false,
    authPopups: new Set(),
    reloadPending: false,
    verificationActive: false,
    lastStatus: {
      platform,
      url: PLATFORM_INITIAL_URLS[platform],
      state: 'loading',
      zoomFactor: 1
    }
  };
  platforms.set(platform, runtime);

  const wc = view.webContents;
  if ((platform === 'douyin' || platform === 'wechat-channels') && useNativeCard(platform)) {
    // The empty Electron view supplies canvas geometry and lifetime only.
    // The remote page runs exclusively in its dedicated WebView2 profile.
    view.setVisible(false);
    runtime.nativeVisible = false;
    const profile = nativeCardProfile(platform);
    // A blank geometry placeholder has no editor frame. Track navigation on
    // the WebView2 document itself, including same-page route changes.
    let revision = 0;
    runtime.editorDocument = {
      key: () => runtime.native?.isDestroyed() ? null : 'wv2:' + wc.id + ':' + revision,
      invalidate: () => { revision++; invalidatePageFill(platform); }
    };
    runtime.native = new WebViewCard(cardHost, platform, mainWindow!.getNativeWindowHandle(), profile, kind => {
      const native = runtime.native;
      if (!native || platforms.get(platform) !== runtime) return;
      if (kind !== 'zoom') runtime.editorDocument.invalidate();
      if (kind === 'error') stopDomVisibilityPolling(runtime);
      runtime.lastStatus = kind === 'zoom' ? { ...runtime.lastStatus, zoomFactor: native.getZoomFactor() } : {
        platform, webView2: true, hostFailed: kind === 'error', url: native.getURL(),
        state: kind === 'error' ? 'unknown' : 'loading', zoomFactor: native.getZoomFactor()
      };
      sendCardStatus(runtime.lastStatus);
      if (kind === 'ready') startDomVisibilityPolling(platform, runtime);
    }, (keyEv) => {
      if (keyEv.code === 'Control') {
        if (keyEv.down && mainWindow?.isVisible() && !mainWindow.isMinimized()) {
          setShiftZoomMode(false);
          setCtrlCameraMode(true);
        } else if (!keyEv.down) setCtrlCameraMode(false);
      } else if (keyEv.code === 'Shift') {
        if (keyEv.down && mainWindow?.isVisible() && !mainWindow.isMinimized() && !ctrlCameraActive) scheduleShiftZoom();
        else if (!keyEv.down) setShiftZoomMode(false);
      } else if (keyEv.code === 'AltLeft') {
        setAltFocusMode(keyEv.down);
      } else if (keyEv.code === 'AltClick' && keyEv.down) {
        setAltFocusMode(false);
        if (uiView && !uiView.webContents.isDestroyed()) {
          uiView.webContents.send('canvas:alt-focus-card', platform);
        }
      } else if (keyEv.code === 'AltM' && keyEv.down) {
        setAltFocusMode(false);
        if (uiView && !uiView.webContents.isDestroyed()) {
          uiView.webContents.send('canvas:alt-fold');
        }
      } else if (keyEv.code === 'Escape' && keyEv.down) {
        if (creatorPanelOpen) {
          setCreatorPanelOpen(false);
        } else if (uiView && !uiView.webContents.isDestroyed()) {
          uiView.webContents.send('canvas:escape');
        }
      }
    }, (pointer) => {
      if (pointer.ticket) {
        if (canvasDragLease?.ticket !== pointer.ticket || canvasDragLease.owner !== runtime.native) return;
        if (pointer.type === 'up') endCanvasDragLease();
      } else if (canvasDragLease?.armed && (pointer.type === 'move' || pointer.type === 'up')) return;
      if ((!ctrlCameraActive && !shiftZoomActive && !altFocusActive && !selectionShieldActive && !manualShieldActive) ||
        !mainWindow || mainWindow.isMinimized() || !mainWindow.isVisible() || !uiView || uiView.webContents.isDestroyed()) return;
      const dip = screen.screenToDipPoint({ x: pointer.x, y: pointer.y });
      const content = mainWindow.getContentBounds();
      uiView.webContents.send('shield:pointer', {
        type: pointer.type, screenX: dip.x, screenY: dip.y, contentX: dip.x - content.x, contentY: dip.y - content.y,
        buttons: pointer.buttons, altKey: altFocusActive, deltaX: pointer.deltaX, deltaY: pointer.deltaY
      });
    }, (ticket) => {
      if (canvasDragLease?.ticket === ticket && canvasDragLease.owner === runtime.native) canvasDragLease.armed = true;
    });
    void runtime.native.loadURL(PLATFORM_INITIAL_URLS[platform]).catch(() => {});
    return view;
  }
  const initialUrl = loginTrace && options.loginHomeFirst ? loginDiagnosticHome(platform) ?? PLATFORM_INITIAL_URLS[platform] : PLATFORM_INITIAL_URLS[platform];
  if (loginTrace) {
    observeLoginNavigation(loginTrace, platform, wc);
    observeLoginSession(loginTrace, platform, wc);
    loginTrace(platform, wc.id, 'app-view-create', initialUrl);
  }

  // Smart window-open routing: same-site creator links stay in-card;
  // OAuth / QR login popups open a parented child window sharing THIS platform's independent partition.
  wc.setWindowOpenHandler((details) => {
    const route = classifyWindowOpen(platform, details.url, details.features || '');
    if (route === 'in-card') {
      loginTrace?.(platform, wc.id, 'app-open', details.url);
      wc.loadURL(details.url).catch(() => null);
      return { action: 'deny' };
    }
    if (route === 'external') {
      loginTrace?.(platform, wc.id, 'app-external', details.url);
      shell.openExternal(details.url).catch(() => null);
      return { action: 'deny' };
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 980,
        height: 740,
        parent: mainWindow || undefined,
        autoHideMenuBar: true,
        webPreferences: {
          partition,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false
        }
      }
    };
  });

  // Protect the opener when OAuth/QR has moved to a child sharing the card's session.
  wc.on('did-create-window', (child) => {
    runtime.authPopups.add(child.webContents);
    if (loginTrace) {
      observeLoginNavigation(loginTrace, platform, child.webContents);
      loginTrace(platform, child.webContents.id, 'app-popup', child.webContents.getURL());
    }
    child.once('closed', () => runtime.authPopups.delete(child.webContents));
  });

  // Keep card zoom independent; while holding Ctrl, Ctrl+Wheel controls the canvas camera instead
  wc.setVisualZoomLevelLimits(1, 1).catch(() => null);
  attachCtrlCameraListener(wc);
  wc.on('focus', () => {
    lastNonCreatorFocus = platform;
    broadcastCreatorPanelState(null);
  });
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt) {
      if (!input.shift && input.key.toLowerCase() === 'z') {
        if (workflowWriting || activePageWrites.has(platform)) {
          event.preventDefault();
          return;
        }
        // Keep the page's own Ctrl+Z path (including richer editors) and retire the old write receipt.
        invalidatePageFill(platform, 'undo');
      }
      if (['=', '+', '-', '0'].includes(input.key)) {
        // Browser zoom must not share the Ctrl canvas modifier.
        event.preventDefault();
        return;
      }
    }

    // Record honest editor_input_echo only when real keyboard typing occurs on an editor_ready page
    if (
      input.type === 'keyDown' &&
      !runtime.inputEchoReported &&
      runtime.lastStatus.state === 'editor_ready' &&
      input.key.length === 1 &&
      !input.control &&
      !input.meta
    ) {
      runtime.inputEchoReported = true;
      emitPerfEvent({
        event: 'editor_input_echo',
        host: 'gaochuang-electron',
        platform,
        state: 'user_key_echo',
        elapsed_ms: Math.max(0, Date.now() - options.launchEpochMs),
        url: wc.getURL(),
        timestamp_ms: Date.now()
      });
    }
  });

  wc.on('did-start-navigation', (_event, url, _inPlace, mainFrame) => {
    if (!mainFrame || (platform !== 'douyin' && platform !== 'wechat-channels')) return;
    runtime.lastStatus = { platform, url, state: 'loading', zoomFactor: wc.getZoomFactor() };
    sendCardStatus(runtime.lastStatus);
  });
  wc.on('did-navigate', (_e, url) => {
    runtime.lastStatus = { ...runtime.lastStatus, url };
    sendCardStatus(runtime.lastStatus);
    if (platform === 'csdn') {
      installCsdnEditorBackBridge(wc);
    }
  });
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (!isMainFrame) return;
    runtime.lastStatus = { ...runtime.lastStatus, url };
    sendCardStatus(runtime.lastStatus);
    startDomVisibilityPolling(platform, runtime);
  });
  wc.on('did-finish-load', () => {
    if (runtime.requestedZoom != null) wc.setZoomFactor(runtime.requestedZoom);
    if (platform === 'csdn') {
      installCsdnEditorBackBridge(wc);
    }
    startDomVisibilityPolling(platform, runtime);
  });

  if (waitForLayout) view.setVisible(false);
  (canvasClipView || mainWindow!.contentView).addChildView(view);
  view.setBounds({ x: 380, y: 24, width: 480, height: 620 });
  loginTrace?.(platform, wc.id, 'app-open', initialUrl);
  wc.loadURL(initialUrl).catch(() => null);
  raiseTopmostViews();
  return view;
}

/** Web-only edits are not stored in the left-hand local draft. Ask before discarding them. */
async function allowDiscardingCardPage(platform: PlatformId, action: '刷新' | '关闭'): Promise<boolean> {
  const runtime = platforms.get(platform);
  if (!runtime || runtime.view.webContents.isDestroyed()) return true;
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (workflowWriting || activePageWrites.has(platform)) {
    await dialog.showMessageBox(mainWindow, { type:'info', buttons:['知道了'],
      message:'正在写入编辑页', detail:'请等写入结束，再刷新或关闭平台卡片。' });
    return false;
  }
  const wc = runtime.view.webContents;
  let protectLogin = action === '刷新' && (runtime.lastStatus.state === 'login_required' ||
    runtime.verificationActive || runtime.authPopups.size > 0 || (runtime.native ?? wc).isLoadingMainFrame());
  const observedPage = runtime.editorDocument.key();
  if (action === '刷新' && platform === 'wechat-channels' && !protectLogin) {
    // Cover clicks immediately after the QR screen appears, before the scheduled probe arrives.
    const snap = await snapshotWechatChannelsDom(runtime.native ?? wc);
    protectLogin = snap.state === 'login_required' || snap.manualVerificationRequired;
  }
  let hasEditorContent = lastPageFills.has(platform);
  if (!hasEditorContent) {
    const sources = [runtime.native ?? wc, ...(platform === 'bilibili'
      ? wc.mainFrame.framesInSubtree.filter(f => !f.detached && /^https:\/\/member\.bilibili\.com\/york\/read-editor(?:[/?#]|$)/.test(f.url)) : [])];
    const observed = await Promise.all(sources.map(source => source.executeJavaScript(
      `(() => [...document.querySelectorAll('input[placeholder*="标题"],textarea,[contenteditable="true"],.CodeMirror,.cm-content,video,[class*="upload-preview"] img')].some(el => {
  if (!el.getClientRects().length || el.closest('header,nav,aside,[role="dialog"]')) return false;
  if (/搜索|评论|话题/.test(el.getAttribute('placeholder') || '')) return false;
  if (el.tagName === 'VIDEO' || el.tagName === 'IMG') return Boolean(el.currentSrc || el.getAttribute('src'));
  return Boolean(String(el.CodeMirror?.getValue?.() ?? ('value' in el ? el.value : el.innerText || '')).trim());
}))()`, true).catch(() => null)));
    hasEditorContent = observed.some(value => value === true);
    // Failure to inspect a known open editor isn't proof that the page is empty.
    if (observed.every(value => value === null) && runtime.lastStatus.state === 'editor_ready') hasEditorContent = true;
  }
  if (!observedPage || platforms.get(platform) !== runtime || wc.isDestroyed() ||
    runtime.editorDocument.key() !== observedPage) return false;
  if (!hasEditorContent && !protectLogin) return true;
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type:'warning', buttons:['取消', '仍然'+action], defaultId:0, cancelId:0, noLink:true,
    message: '要'+action+PLATFORM_DISPLAY_NAMES[platform]+'网页吗？',
    detail:protectLogin
      ? '平台可能正在加载、扫码登录或安全验证。刷新可能中断当前会话，建议先完成后再刷新。'
      : '右侧网页里未保存的文字或素材可能丢失。左侧本地稿件仍会保留；刚才的网页写入回执将失效。'
  });
  return confirmation.response === 1 && !workflowWriting && !activePageWrites.has(platform) &&
    platforms.get(platform) === runtime && !wc.isDestroyed() && runtime.editorDocument.key() === observedPage;
}

function destroyPlatformView(platform: PlatformId): void {
  const runtime = platforms.get(platform);
  if (!runtime) return;
  if (runtime.pollTimer) {
    clearInterval(runtime.pollTimer);
    runtime.pollTimer = null;
  }
  invalidatePageFill(platform);
  platforms.delete(platform);
  runtime.native?.close();
  try {
    runtime.view.setVisible(false);
    runtime.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    if (!runtime.native) (canvasClipView || mainWindow?.contentView)?.removeChildView(runtime.view);
    if (!runtime.view.webContents.isDestroyed()) {
      runtime.view.webContents.close();
    }
  } catch {
    // ignore cleanup failures
  }
}

function registerIpcHandlers(
  modelHost: ModelHost,
  youtubeService: YouTubeDesktopService,
  wechatBridge: WechatDraftBridgeManager,
  devtoService: DevtoService,
  tiktokService: TikTokService
): void {
  ipcMain.handle('app:get-bootstrap-info', (): BootstrapInfo => {
    const contentBounds = mainWindow ? mainWindow.getContentBounds() : { x: 0, y: 0, width: 1500, height: 920 };
    return {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron || 'unknown',
      defaultUserAgent: app.userAgentFallback,
      userDataDir: options.userDataDir,
      projectFilePath: store.projectFilePath,
      recordingsDir: options.recordingsDir,
      scaleFactor: getCurrentWindowDpiScale(),
      contentBounds,
      pages: options.pages,
      theme: currentTheme
    };
  });

  ipcMain.handle('app:set-theme', (_event, theme: ThemeMode) => {
    const next: ThemeMode = theme === 'dark' ? 'dark' : 'light';
    applyWindowTheme(next);
    broadcastToUiViews('app:menu-command', next === 'dark' ? 'theme-dark' : 'theme-light');
    return { theme: currentTheme };
  });

  ipcMain.on('app:ui-first-frame', () => {
    if (uiFirstFrameLogged) return;
    uiFirstFrameLogged = true;
    emitPerfEvent({
      event: 'ui_first_frame',
      host: 'gaochuang-electron',
      elapsed_ms: Math.max(0, Date.now() - options.launchEpochMs),
      timestamp_ms: Date.now()
    });
  });

  // Project & materials (v2 with v1 migration & original-file protection)
  ipcMain.handle('project:load', () => {
    return ensureProjectLoaded();
  });

  ipcMain.handle('project:get-migration-meta', () => {
    ensureProjectLoaded();
    return store.getMigrationMeta();
  });

  ipcMain.handle(
    'project:save',
    (
      event,
      payload: { project: ProjectDocument; revisionReason?: string; revisionPlatform?: PlatformId | 'both' | 'all' }
    ) => {
      flushPendingCanvasPersistence(false);
      const existing = ensureProjectLoaded();
      const preserveCanvasLayout =
        existing.workspaceLayout &&
        (event.sender !== uiView?.webContents || !payload.project.workspaceLayout);
      const mergedProject: ProjectDocument = preserveCanvasLayout
        ? { ...payload.project, workspaceLayout: existing.workspaceLayout }
        : payload.project;
      const saved = saveProjectPreservingWechatReceipt(
        mergedProject,
        payload.revisionReason,
        payload.revisionPlatform
      );
      if (saved.ok) {
        currentProject = saved.project;
        broadcastToUiViews('project:updated', currentProject);
      }
      return {
        ok: saved.ok,
        savedAt: saved.savedAt,
        project: saved.project,
        readOnlyBlocked: saved.readOnlyBlocked,
        backupFailed: saved.backupFailed,
        backupPath: saved.backupPath,
        error: saved.error
      };
    }
  );

  ipcMain.handle(
    'project:restore-revision',
    (_event, payload: { revisionId: string; target: PlatformId | 'both' | 'all' }) => {
      const cur = ensureProjectLoaded();
      const restored = store.restoreRevisionForPlatform(cur, payload.revisionId, payload.target);
      if (restored.ok) {
        currentProject = restored.project;
        if (payload.target === 'all') {
          for (const pid of KNOWN_PLATFORM_IDS) creatorOrchestrator.markDraftEdited(pid);
        } else if (payload.target === 'both') {
          creatorOrchestrator.markDraftEdited('xhs');
          creatorOrchestrator.markDraftEdited('csdn');
        } else {
          creatorOrchestrator.markDraftEdited(payload.target);
        }
        broadcastToUiViews('project:updated', currentProject);
      }
      return {
        ok: restored.ok,
        project: restored.project,
        backupRevisionId: restored.backupRevisionId,
        mediaRecovery: restored.mediaRecovery,
        error: restored.error
      };
    }
  );

  ipcMain.handle('project:relink-revision-media', async (event, item: import('../shared/types').RevisionMediaRecovery['missing'][number]) => {
    if (event.sender !== dockView?.webContents || event.senderFrame !== event.sender.mainFrame ||
      !item || !['image','cover','video'].includes(item.kind) || typeof item.id !== 'string' ||
      !Array.isArray(item.platformIds) || !item.platformIds.every(id => isPlatformId(id))) {
      return { ok:false, error:'素材或操作窗口无效。' };
    }
    try { assertRevisionRelinkTarget(ensureProjectLoaded(), item); } catch (error) {
      return { ok:false, error:error instanceof Error ? error.message : '失联素材记录已失效。' };
    }
    const optionsForFile: Electron.OpenDialogOptions = {
      title:'选择替代的本地素材文件', properties:['openFile'],
      filters: item.kind === 'video' ? [{ name:'视频', extensions:['mp4','mov','webm','m4v'] }] :
        [{ name:'图片', extensions:['png','jpg','jpeg','webp','gif'] }]
    };
    const picked = mainWindow ? await dialog.showOpenDialog(mainWindow, optionsForFile) : await dialog.showOpenDialog(optionsForFile);
    if (picked.canceled || !picked.filePaths.length) return {ok:false,canceled:true};
    try {
      const current = ensureProjectLoaded();
      const result = await relinkRevisionMedia(current, item, picked.filePaths[0], path.join(options.workspaceStoreDir,'assets'));
      if (current !== ensureProjectLoaded()) {
        await fs.promises.unlink(result.createdFilePath).catch(() => null);
        return {ok:false,error:'选文件期间项目发生变化，请重新关联。'};
      }
      const saved = saveProjectPreservingWechatReceipt(result.project, '重新关联恢复稿素材');
      if (!saved.ok) {
        await fs.promises.unlink(result.createdFilePath).catch(() => null);
        return {ok:false,error:saved.error};
      }
      currentProject = saved.project;
      broadcastToUiViews('project:updated', currentProject);
      return {ok:true,project:currentProject};
    } catch (error) {
      return {ok:false,error:error instanceof Error ? error.message : '无法重新关联素材。'};
    }
  });

  ipcMain.handle('notes:upsert', (_event, payload: { note: MaterialNote }) => {
    const cur = ensureProjectLoaded();
    if (!payload?.note?.id) {
      return { ok: false, project: cur, error: '无效的素材便签数据。' };
    }
    const cleanNote: MaterialNote = {
      ...payload.note,
      kind: normalizeMaterialNoteKind(payload.note.kind),
      boundPlatformIds: Array.from(new Set((payload.note.boundPlatformIds || []).filter(isPlatformId)))
    };
    const nextProj = upsertMaterialNote(cur, cleanNote);
    const saved = saveProjectPreservingWechatReceipt(nextProj);
    currentProject = saved.ok ? saved.project : nextProj;
    broadcastToUiViews('project:updated', currentProject);
    return { ok: saved.ok, project: currentProject, error: saved.error };
  });

  ipcMain.handle('notes:set-paper-tone', (event, payload: { noteId: string; tone: unknown }) => {
    if (event.sender !== uiView?.webContents) return { ok: false, error: '无效的便签颜色操作。' };
    flushPendingCanvasPersistence(false);
    const cur = ensureProjectLoaded();
    const note = cur.notes.find((item) => item.id === payload?.noteId);
    const tone = payload?.tone;
    if (!note || (note.kind !== 'text' && note.kind !== 'link') || !isNotePaperTone(tone)) {
      return { ok: false, error: '无效的便签颜色。' };
    }
    if (note.paperTone === tone) return { ok: true };
    const next = { ...cur, notes: cur.notes.map((item) => item.id === note.id ? { ...item, paperTone: tone } : item) };
    const saved = saveProjectPreservingWechatReceipt(next);
    if (saved.ok) {
      currentProject = saved.project;
      broadcastToUiViews('project:updated', currentProject);
    }
    return { ok: saved.ok, error: saved.error };
  });

  ipcMain.handle('notes:delete', (_event, payload: { noteId: string }) => {
    const cur = ensureProjectLoaded();
    const nextProj = deleteMaterialNote(cur, payload?.noteId || '');
    const saved = saveProjectPreservingWechatReceipt(nextProj);
    currentProject = saved.ok ? saved.project : nextProj;
    broadcastToUiViews('project:updated', currentProject);
    return { ok: saved.ok, project: currentProject, error: saved.error };
  });

  ipcMain.handle(
    'notes:update-placement',
    (_event, payload: { noteId: string; position: NoteCanvasPosition | null }) => {
      const cur = ensureProjectLoaded();
      const nextProj = applyNoteCanvasDrop(cur, payload?.noteId || '', payload?.position ?? null);
      const saved = saveProjectPreservingWechatReceipt(nextProj);
      currentProject = saved.ok ? saved.project : nextProj;
      broadcastToUiViews('project:updated', currentProject);
      return { ok: saved.ok, project: currentProject, error: saved.error };
    }
  );

  ipcMain.handle('notes:update-canvas-layouts', (event, updates: NoteCanvasUpdate[]) => {
    if (event.sender !== uiView?.webContents || !Array.isArray(updates)) {
      return { ok: false, error: '无效的画布布局更新。' };
    }
    for (const item of updates) {
      if (typeof item?.noteId === 'string') {
        pendingCanvasNoteUpdates.delete(item.noteId);
      }
    }
    const cur = ensureProjectLoaded();
    const nextProject = applyNoteCanvasUpdates(cur, updates);
    if (cur === nextProject) return { ok: true };
    const saved = saveProjectPreservingWechatReceipt(nextProject);
    if (!saved.ok) return { ok: false, error: saved.error };
    currentProject = saved.project;
    broadcastToUiViews('project:updated', currentProject);
    return { ok: true };
  });

  ipcMain.on('notes:stage-canvas-layouts', (event, updates: NoteCanvasUpdate[]) => {
    if (event.sender !== uiView?.webContents || !Array.isArray(updates)) return;
    let added = false;
    for (const item of updates) {
      if (
        typeof item?.noteId === 'string' &&
        item.position &&
        Number.isFinite(item.position.canvasX) &&
        Number.isFinite(item.position.canvasY)
      ) {
        pendingCanvasNoteUpdates.set(item.noteId, item.position);
        added = true;
      }
    }
    if (!added) return;
    if (pendingCanvasNotesTimer) {
      clearTimeout(pendingCanvasNotesTimer);
    }
    pendingCanvasNotesTimer = setTimeout(() => {
      pendingCanvasNotesTimer = null;
      flushPendingCanvasPersistence(true);
    }, 200);
  });

  ipcMain.handle('workspace:save-layout', (event, layout: WorkspaceLayoutState) => {
    if (event.sender !== uiView?.webContents || !layout || typeof layout !== 'object') {
      return { ok: false, error: '无效的工作区布局更新。' };
    }
    if (pendingWorkspaceLayoutTimer) {
      clearTimeout(pendingWorkspaceLayoutTimer);
      pendingWorkspaceLayoutTimer = null;
    }
    pendingWorkspaceLayout = null;
    const cur = ensureProjectLoaded();
    const nextProject = applyWorkspaceLayoutUpdate(cur, layout);
    if (cur === nextProject) return { ok: true };
    const saved = saveProjectPreservingWechatReceipt(nextProject);
    if (!saved.ok) return { ok: false, error: saved.error };
    currentProject = saved.project;
    broadcastToUiViews('project:updated', currentProject);
    return { ok: true };
  });

  ipcMain.on('workspace:stage-layout', (event, layout: WorkspaceLayoutState) => {
    if (event.sender !== uiView?.webContents || !layout || typeof layout !== 'object') return;
    pendingWorkspaceLayout = layout;
    if (pendingWorkspaceLayoutTimer) {
      clearTimeout(pendingWorkspaceLayoutTimer);
    }
    pendingWorkspaceLayoutTimer = setTimeout(() => {
      pendingWorkspaceLayoutTimer = null;
      flushPendingCanvasPersistence(true);
    }, 220);
  });

  ipcMain.handle(
    'notes:bind-platform',
    (_event, payload: { noteId: string; platformId: PlatformId }) => {
      const cur = ensureProjectLoaded();
      if (!isPlatformId(payload?.platformId)) {
        return { ok: false, project: cur, error: '无效的平台 ID。' };
      }
      const nextProj = applyNotePlatformBind(cur, payload.noteId, payload.platformId);
      const saved = saveProjectPreservingWechatReceipt(nextProj);
      currentProject = saved.ok ? saved.project : nextProj;
      broadcastToUiViews('project:updated', currentProject);
      return { ok: saved.ok, project: currentProject, error: saved.error };
    }
  );

  ipcMain.handle(
    'notes:unbind-platform',
    (_event, payload: { noteId: string; platformId: PlatformId }) => {
      const cur = ensureProjectLoaded();
      if (!isPlatformId(payload?.platformId)) {
        return { ok: false, project: cur, error: '无效的平台 ID。' };
      }
      let nextProj = applyNotePlatformUnbind(cur, payload.noteId, payload.platformId);
      if (payload.platformId === 'xhs') {
        const note = cur.notes.find((item) => item.id === payload.noteId && item.kind === 'image');
        if (note?.imageAssetId) {
          const xhs = nextProj.drafts.xhs;
          nextProj = { ...nextProj, drafts: { ...nextProj.drafts,
            xhs: { ...xhs, imageIds: xhs.imageIds.filter((id) => id !== note.imageAssetId) }
          } };
        }
      }
      const saved = saveProjectPreservingWechatReceipt(nextProj);
      currentProject = saved.ok ? saved.project : nextProj;
      broadcastToUiViews('project:updated', currentProject);
      return { ok: saved.ok, project: currentProject, error: saved.error };
    }
  );

  ipcMain.handle('material:import-release-note', async () => {
    const dialogOpts: Electron.OpenDialogOptions = {
      title: '导入产品发布说明（Markdown / 文本）',
      properties: ['openFile'],
      filters: [
        { name: '发布说明文档', extensions: ['md', 'markdown', 'txt'] },
        { name: '全部文件', extensions: ['*'] }
      ]
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true };
    }
    const filePath = res.filePaths[0];
    try {
      const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      const title = path.basename(filePath, path.extname(filePath));
      return { canceled: false, title, sourcePath: filePath, content };
    } catch (err) {
      return { canceled: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('material:import-images', async () => {
    const dialogOpts: Electron.OpenDialogOptions = {
      title: '导入配图/产品截图（支持多选，最多 9 张）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true, images: [] };
    }
    const images: ImageAsset[] = [];
    const ownedImages = path.join(options.workspaceStoreDir, 'assets', 'images');
    await fs.promises.mkdir(ownedImages, { recursive: true });
    for (const filePath of res.filePaths.slice(0, 9)) {
      const extension = path.extname(filePath).toLowerCase();
      if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extension)) continue;
      const target = path.join(ownedImages, `${randomUUID()}${extension}`);
      try {
        await fs.promises.copyFile(filePath, target, fs.constants.COPYFILE_EXCL);
        const asset = buildImageAsset(target);
        if (asset) images.push({ ...asset, name: path.basename(filePath) });
      } catch {
        continue;
      }
    }
    return { canceled: false, images };
  });

  ipcMain.handle('material:import-videos', async (event) => {
    if (
      event.sender !== dockView?.webContents &&
      event.sender !== creatorPanelView?.webContents &&
      event.sender !== uiView?.webContents
    ) {
      return { noteIds: [] };
    }
    if (store.getMigrationMeta().readOnlyFutureVersion) return { noteIds: [], error: '当前项目为只读。' };
    const picker: Electron.OpenDialogOptions = {
      title: '导入视频素材',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '视频文件', extensions: ['mp4', 'webm', 'mov', 'm4v', 'mkv'] }]
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, picker) : await dialog.showOpenDialog(picker);
    if (res.canceled) return { noteIds: [] };
    const dir = path.join(options.workspaceStoreDir, 'assets', 'videos');
    const notes: MaterialNote[] = [];
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      for (const sourcePath of res.filePaths.slice(0, 9)) {
        const extension = path.extname(sourcePath).toLowerCase();
        if (!['.mp4', '.webm', '.mov', '.m4v', '.mkv'].includes(extension)) continue;
        const id = `video_${randomUUID()}`;
        const managedPath = path.join(dir, `${id}${extension}`);
        await fs.promises.copyFile(sourcePath, managedPath, fs.constants.COPYFILE_EXCL);
        const now = formatLocalTimestamp();
        notes.push({
          id, kind: 'video', title: path.basename(sourcePath), content: '', sourcePath: managedPath,
          placement: { kind: 'tray' }, canvasPosition: null, boundPlatformIds: [], createdAt: now, updatedAt: now
        });
      }
      const project = currentProject ?? store.loadProject();
      const result = saveProjectPreservingWechatReceipt({ ...project, notes: [...project.notes, ...notes] });
      if (!result.ok) throw new Error('video project save failed');
      currentProject = result.project;
      broadcastToUiViews('project:updated', currentProject);
      return { noteIds: notes.map((note) => note.id) };
    } catch {
      await Promise.allSettled(notes.flatMap((note) => note.sourcePath ? [fs.promises.unlink(note.sourcePath)] : []));
      return { noteIds: [], error: '视频导入失败，请检查可用空间后重试。' };
    }
  });

  ipcMain.handle('material:preview-video', async (event, noteId: string) => {
    if (event.sender !== dockView?.webContents && event.sender !== uiView?.webContents) return false;
    const note = ensureProjectLoaded().notes.find((item) => item.id === noteId && item.kind === 'video');
    if (!note?.sourcePath) return false;
    const filePath = path.resolve(note.sourcePath);
    if (!fs.existsSync(filePath)) return false;
    return (await shell.openPath(filePath)) === '';
  });

  ipcMain.handle('material:get-video-preview-url', (_event, noteId: string) => {
    if (typeof noteId !== 'string' || !noteId.trim()) {
      return { ok: false, error: '无效的视频素材 ID。' };
    }
    const note = ensureProjectLoaded().notes.find((item) => item.id === noteId && item.kind === 'video');
    if (!note?.sourcePath) {
      return { ok: false, error: '未找到该视频素材。' };
    }
    const filePath = path.resolve(note.sourcePath);
    if (!fs.existsSync(filePath)) {
      return { ok: false, error: `视频文件不存在：${filePath}` };
    }
    const stat = fs.statSync(filePath);
    return {
      ok: true,
      url: `gaochuang-media://video/${encodeURIComponent(note.id)}`,
      fileName: note.title || path.basename(filePath),
      sizeBytes: stat.size
    };
  });

  ipcMain.handle('cards:set-open', async (_event, payload: { platform: PlatformId; open: boolean }) => {
    flushPendingCanvasPersistence(false);
    if (!isPlatformId(payload?.platform)) {
      return { ok: false, openPlatforms: ensureProjectLoaded().openPlatforms };
    }
    if(isFirstRunPending()) return {ok:false,openPlatforms:[]};
    const platform = payload.platform;
    const open = Boolean(payload.open);
    if (!open && isWebViewPlatform(platform) && !await allowDiscardingCardPage(platform, '关闭')) {
      return { ok:false, openPlatforms:ensureProjectLoaded().openPlatforms };
    }
    const cur = ensureProjectLoaded();

    if (open) {
      if (isWebViewPlatform(platform) && mainWindow && !mainWindow.isDestroyed()) {
        createPlatformView(platform);
      }
    } else if (isWebViewPlatform(platform)) {
      destroyPlatformView(platform);
    }

    const nextOpenPlatforms = open
      ? cur.openPlatforms.includes(platform)
        ? cur.openPlatforms
        : [...cur.openPlatforms, platform]
      : cur.openPlatforms.filter((id) => id !== platform);

    const nextProject: ProjectDocument = {
      ...cur,
      openPlatforms: nextOpenPlatforms
    };
    const saved = saveProjectPreservingWechatReceipt(nextProject);
    currentProject = saved.ok ? saved.project : nextProject;
    broadcastToUiViews('project:updated', currentProject);
    broadcastToUiViews('cards:toggle-requested', { platform, open });
    broadcastCreatorPanelState(null);
    broadcastCreatorRuntimeState();
    return { ok: true, openPlatforms: currentProject.openPlatforms };
  });

  ipcMain.handle('material:load-demo', () => {
    const demoDir = resolveDemoAssetsDir();
    const notePath = path.join(demoDir, 'sample-release-note.md');
    if (!fs.existsSync(notePath)) {
      return {
        ok: false,
        title: '',
        sourcePath: notePath,
        content: '',
        images: [],
        error: `未找到示例素材文件：${notePath}`
      };
    }

    const content = fs.readFileSync(notePath, 'utf8').replace(/^\uFEFF/, '');
    const imgNames = ['demo-shot-1.png', 'demo-shot-2.png'];
    const images: ImageAsset[] = [];
    for (const name of imgNames) {
      const imgPath = path.join(demoDir, name);
      if (fs.existsSync(imgPath)) {
        const asset = buildImageAsset(imgPath);
        if (asset) images.push(asset);
      }
    }

    return {
      ok: true,
      title: '稿窗 v0.1.0 预览版发布说明',
      sourcePath: notePath,
      content,
      images
    };
  });

  ipcMain.handle('models:get', () => modelHost.getSettings());
  ipcMain.on('models:open-settings', (event) => {
    const fromComposer = event.sender === creatorPanelView?.webContents;
    if (!fromComposer && event.sender !== dockView?.webContents) return;
    if (event.senderFrame !== event.sender.mainFrame) return;
    if (fromComposer) setCreatorPanelOpen(false);
    animateDockToState('expanded', false);
    broadcastToUiViews('app:menu-command', 'tab-settings');
    dockView?.webContents.focus();
  });
  ipcMain.handle('models:change', async (_event, action: ModelSettingsAction): Promise<ModelSettingsActionResult> => {
    const publishChange = (result: ModelSettingsActionResult): ModelSettingsActionResult => {
      if (result.ok) broadcastToUiViews('models:settings-changed', result.view);
      return result;
    };
    try {
      switch (action.kind) {
        case 'mode': return publishChange(await modelHost.setMode(action.mode));
        case 'select': return publishChange(await modelHost.setActiveConnection(action.id));
        case 'delete': return publishChange(await modelHost.deleteConnection(action.id));
        case 'save': {
          const result = await modelHost.saveConnection(action.id, action.input);
          return publishChange(result.ok
            ? { ok: true, view: result.view, notice: result.notice }
            : { ok: false, message: result.message });
        }
      }
    } catch {
      return { ok: false, message: '模型配置未能保存，请检查设置目录后重试。' };
    }
    return { ok: false, message: '无法识别模型配置操作。' };
  });
  ipcMain.handle('models:discover', (_event, target: Parameters<ModelHost['discoverModels']>[0]) => modelHost.discoverModels(target));
  ipcMain.handle('models:test', (_event, target: Parameters<ModelHost['testConnection']>[0]) => modelHost.testConnection(target));
  ipcMain.handle('material:read-public-link', (event, url: string) => {
    if (event.sender !== dockView?.webContents || typeof url !== 'string' || url.length > 4096) {
      return { ok: false, error: { message: '无法读取该链接。' } };
    }
    return readPublicLink(url);
  });

  // Card bounds & resize/drag shield
  const applyCardBounds = (cards: CardBoundsPayload[]) => {
    if (!mainWindow || mainWindow.isDestroyed() || !Array.isArray(cards)) return;

    const ordered = [...cards].sort((a, b) => (a.zOrder || 0) - (b.zOrder || 0));
    const zKey = ordered.map((c) => `${c.platform}:${c.zOrder || 0}`).join('|');
    const zChanged = zKey !== lastZOrderKey;
    if (zChanged) {
      lastZOrderKey = zKey;
    }

    const hostView = canvasClipView || mainWindow.contentView;
    const yOffset = canvasClipView ? TITLEBAR_HEIGHT : 0;

    for (const item of ordered) {
      const runtime = platforms.get(item.platform);
      if (!runtime || runtime.view.webContents.isDestroyed()) continue;

      if (zChanged && !runtime.native) {
        hostView.addChildView(runtime.view);
      }
      const bounds = {
        x: Math.round(item.x || 0), y: Math.round(item.y || 0) - yOffset,
        width: Math.max(0, Math.round(item.width || 0)), height: Math.max(0, Math.round(item.height || 0))
      };
      const old = runtime.view.getBounds();
      if (old.x !== bounds.x || old.y !== bounds.y || old.width !== bounds.width || old.height !== bounds.height) runtime.view.setBounds(bounds);
      if (runtime.native) runtime.nativeVisible = Boolean(item.visible);
      else if (runtime.view.getVisible() !== Boolean(item.visible)) runtime.view.setVisible(Boolean(item.visible));
    }
    if (zChanged) raiseTopmostViews();
    else layoutNativeCards();
  };
  ipcMain.on('cards:sync-bounds', (_event, cards: CardBoundsPayload[]) => applyCardBounds(cards));

  ipcMain.on('workspace:sync-geometry', (event, snapshot: WorkspaceGeometrySnapshot) => {
    if (event.sender!==uiView?.webContents || !snapshot || !Array.isArray(snapshot.cards)) return;
    workspaceGeometry = snapshot;
    workspaceGeometryReceived = true;
    applyCardBounds(snapshot.cards.filter(card => isWebViewPlatform(card.platform)));
    for (const [platform, runtime] of platforms) {
      const visible = canRefreshPlatformCard(platform, runtime);
      if (visible === runtime.statusVisible) continue;
      runtime.statusVisible = visible;
      if (visible) startDomVisibilityPolling(platform, runtime);
      else stopDomVisibilityPolling(runtime);
    }
    if (snapshot.settling) return;
    completeWorkflowLayoutIfVisible();
    const openCards = getOpenPlatformCards();
    if (currentProject && !workflowLayout) {
      currentProject = {
        ...currentProject,
        openPlatforms: openCards.map((c) => c.platform)
      };
    }
    creatorOrchestrator.handleOpenPlatformsChanged(openCards);
    broadcastCreatorPanelState(null);
    broadcastCreatorRuntimeState();
    if (activeNoteDrag) {
      refreshActiveNoteDragPosition();
    }
  });

  ipcMain.on('dock:set-state', (_event, state: DockState) => {
    if (state === 'hidden' && workflowPreparing) return;
    if (state === 'hidden' || state === 'pill' || state === 'expanded') {
      animateDockToState(state, false);
    }
  });

  ipcMain.handle('creator:get-state', () => buildCreatorPanelState(null));
  ipcMain.handle('creator:refresh-platform-status', async (event, platform: unknown) => {
    if (!isPlatformId(platform) ||
      (event.sender !== creatorPanelView?.webContents && !(event.sender === dockView?.webContents && isWebViewPlatform(platform))) ||
      !getOpenPlatformCards().some((card) => card.platform === platform && !card.collapsed && card.visible)) return false;

    let authorized: boolean;
    switch (platform) {
      case 'youtube': {
        const status = await youtubeService.getAuthStatus();
        broadcastToUiViews('youtube:auth-changed', status);
        authorized = status.authorized;
        break;
      }
      case 'wechat-mp': {
        const status = await wechatBridge.probeStatus();
        broadcastToUiViews('wechat-mp:auth-changed', status);
        // A successful bridge handshake is not proof of公众号 draft permissions.
        workspaceGeometry = {
          ...workspaceGeometry,
          cards: workspaceGeometry.cards.map((card) => card.platform === platform ?
            { ...card, pageState: status.configured ? 'unknown' : 'login_required' } : card)
        };
        broadcastCreatorRuntimeState();
        broadcastCreatorPanelState();
        return true;
      }
      case 'devto': {
        const status = await devtoService.getStatus();
        broadcastToUiViews('devto:auth-changed', status);
        authorized = status.authorized;
        break;
      }
      case 'tiktok': {
        const status = await tiktokService.getStatus();
        broadcastToUiViews('tiktok:auth-changed', status);
        authorized = status.authorized;
        break;
      }
      default: {
        const refreshed = await refreshPlatformStatusOnce(platform).catch(() => false);
        const current = platforms.get(platform);
        if (refreshed && current && event.sender === dockView?.webContents) {
          event.sender.send('cards:status-changed', current.lastStatus);
        }
        return refreshed;
      }
    }

    const state = authorized ? 'editor_ready' : 'login_required';
    workspaceGeometry = {
      ...workspaceGeometry,
      cards: workspaceGeometry.cards.map((card) => card.platform === platform ? { ...card, pageState: state } : card)
    };
    broadcastCreatorRuntimeState();
    broadcastCreatorPanelState();
    return true;
  });
  ipcMain.handle('creator:get-composer-draft', (event) =>
    event.sender === creatorPanelView?.webContents ? creatorSession.draft : null);
  ipcMain.on('creator:save-composer-draft', (event, input: CreatorComposerDraft) => {
    if (event.sender === creatorPanelView?.webContents) creatorSession.setDraft(input);
  });

  ipcMain.on('creator:set-open', (event, payload: { open: boolean; source?: string }) => {
    if (payload?.source === 'preview' || payload?.source === 'pin') {
      if (event.sender === creatorPanelView?.webContents) {
        if (payload.source === 'preview' && payload.open && workflowPreparing) return;
        setCreatorPanelOpen(payload.source === 'pin' || payload.open, payload.source);
      }
      return;
    }
    setCreatorPanelOpen(Boolean(payload?.open));
  });

  ipcMain.on('creator:motion-finished', (event, id: number) => {
    if (event.sender === creatorPanelView?.webContents) finishCreatorMotion(id);
  });

  ipcMain.on('creator:contour-frame', (event, contour: CreatorContourPayload | null) => {
    if (event.sender !== creatorPanelView?.webContents) return;
    if (!creatorMotion || !contour || contour.motionId !== creatorMotion.id ||
        !Number.isFinite(contour.position) || contour.position < 0 || contour.position > 1) return;
    creatorMotionPosition = contour.position;
    layoutNativeCards();
  });

  ipcMain.on('creator:pass-through-pointer', (event, payload: { localX: number; localY: number; button: 'left' | 'right' }) => {
    if (event.sender !== creatorPanelView?.webContents || !creatorPanelView || !mainWindow || mainWindow.isDestroyed()) return;
    const vb = creatorPanelView.getBounds();
    const contentX = Math.round(vb.x + (payload?.localX ?? 0));
    const contentY = Math.round(vb.y + (payload?.localY ?? 0));
    const button: 'left' | 'right' = payload?.button === 'right' ? 'right' : 'left';
    // Find topmost visible Electron platform card under the point; otherwise forward to uiView.
    const sorted = [...workspaceGeometry.cards]
      .filter((c) => !c.collapsed && c.visible && isWebViewPlatform(c.platform))
      .sort((a, b) => b.zOrder - a.zOrder);
    for (const card of sorted) {
      if (contentX >= card.x && contentX <= card.x + card.width && contentY >= card.y && contentY <= card.y + card.height) {
        const rt = platforms.get(card.platform);
        if (rt && !rt.native && !rt.view.webContents.isDestroyed()) {
          const lx = Math.max(0, contentX - card.x);
          const ly = Math.max(0, contentY - card.y);
          rt.view.webContents.focus();
          rt.view.webContents.sendInputEvent({ type: 'mouseDown', x: lx, y: ly, button, clickCount: 1 });
          rt.view.webContents.sendInputEvent({ type: 'mouseUp', x: lx, y: ly, button, clickCount: 1 });
          return;
        }
      }
    }
    if (uiView && !uiView.webContents.isDestroyed()) {
      uiView.webContents.focus();
      uiView.webContents.sendInputEvent({ type: 'mouseDown', x: contentX, y: contentY, button, clickCount: 1 });
      uiView.webContents.sendInputEvent({ type: 'mouseUp', x: contentX, y: contentY, button, clickCount: 1 });
    }
  });

  ipcMain.handle('creator:get-runtime-state', () => ({ ...creatorOrchestrator.getRuntimeState(), candidateCheckpointWarning }));

  ipcMain.handle('creator:run', (_event, req: CreatorRunSubmitInput) => {
    return creatorOrchestrator.submitRun({ ...req, workspaceWorkflow: false });
  });

  ipcMain.on('workflow:layout-ready', (event, layoutId: string) => {
    if (event.sender === uiView?.webContents && workflowLayout?.id === layoutId) {
      workflowLayout.acknowledged=true;
      completeWorkflowLayoutIfVisible();
    }
  });

  ipcMain.handle('workflow:run', async (event, req: CreatorRunSubmitInput) => {
    const reject = (message: string) => ({ accepted: false, requestId: req?.requestId ?? '', message });
    if (event.sender !== creatorPanelView?.webContents || !uiView || uiView.webContents.isDestroyed()) return reject('工作区没有准备好。');
    const run = creatorOrchestrator.getRuntimeState().activeRun;
    if (workflowPreparing || workflowWriting || (run && !run.finishedAt)) return reject('已有任务正在执行，请等它完成。');
    if (store.getMigrationMeta().readOnlyFutureVersion) return reject('当前项目只读，无法写入稿件。');
    if (!req || !Array.isArray(req.platformIds) || !Array.isArray(req.materialIds) || typeof req.instruction !== 'string') return reject('创作输入不完整。');
    const targetIds = [...new Set(req.platformIds.filter(isPlatformId))];
    if (!targetIds.length || (!req.instruction.trim() && !req.materialIds.length)) return reject('请选择平台并输入指令或选择素材。');
    if (options.pages !== 'dual' && targetIds.some(id => id !== options.pages)) return reject('当前为单平台启动模式，请在完整工作台执行多平台创作。');
    workflowPreparing = true;
    const canvasContents=uiView.webContents;
    const priorThrottle=canvasContents.getBackgroundThrottling();
    canvasContents.setBackgroundThrottling(false);
    try {
      const pauseStage = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
      // Let the composer drain before opening the dock, then cue the canvas.
      setCreatorPanelOpen(false);
      // Wait for the actual closing frame (or its bounded watchdog), not a timer racing the renderer.
      const closingId = creatorMotion?.id;
      while (closingId && creatorMotion?.id === closingId) await pauseStage(16);
      const reduced = await event.sender.executeJavaScript(
        "matchMedia('(prefers-reduced-motion: reduce)').matches"
      ).catch(() => false);
      if (currentDockState === 'hidden' && !reduced) {
        animateDockToState('pill');
        await pauseStage(480);
      }
      if (currentDockState !== 'expanded') {
        animateDockToState('expanded', reduced);
        if (!reduced) await pauseStage(460);
      }
      if (!mainWindow || mainWindow.isDestroyed()) return reject('窗口已关闭，未调用模型。');

      flushPendingCanvasPersistence(false);
      const current = ensureProjectLoaded();
      const next = { ...current, openPlatforms: [...new Set([...current.openPlatforms, ...targetIds])] };
      const saved = saveProjectPreservingWechatReceipt(next);
      if (!saved.ok) {
        setCreatorPanelOpen(true);
        return reject(saved.error || '无法保存工作区，未调用模型。');
      }
      currentProject = saved.project;
      for (const platform of targetIds) if (isWebViewPlatform(platform)) createPlatformView(platform, true);
      broadcastToUiViews('project:updated', currentProject);

      if (!mainWindow || mainWindow.isDestroyed()) return reject('窗口已关闭，未调用模型。');

      const id = randomUUID();
      const ready = await new Promise<boolean>((resolve) => {
        const budget = computeWorkflowChoreographyTimings(targetIds.length).totalDurationMs + 2600;
        const timer = setTimeout(() => resolve(false), budget);
        workflowLayout = { id, targets:targetIds, acknowledged:false, finish: (value) => { clearTimeout(timer); resolve(value); } };
        uiView?.webContents.send('workflow:arrange', {
          layoutId: id, platformIds: targetIds, dockWidth: getDockWebViewGeometry('expanded').width
        });
      }).finally(() => { if (workflowLayout?.id === id) workflowLayout = null; });
      if (!ready || targetIds.some(pid => !workspaceGeometry.cards.some(card => card.platform === pid && !card.collapsed && card.visible))) {
        setCreatorPanelOpen(true);
        return reject('工作区未能摆齐所选平台，未调用模型，可重试。');
      }
      const result = creatorOrchestrator.submitRun({ ...req, platformIds: targetIds, workspaceWorkflow: true });
      if (!result.accepted) setCreatorPanelOpen(true);
      return result;
    } finally {
      workflowPreparing = false;
      if(!canvasContents.isDestroyed())canvasContents.setBackgroundThrottling(priorThrottle);
    }
  });

  ipcMain.handle('creator:cancel', (_event, req?: CreatorCancelRequest) => {
    return creatorOrchestrator.cancelRun(req);
  });

  ipcMain.handle('creator:retry-platform', (_event, req: CreatorRetryPlatformRequest) => {
    return creatorOrchestrator.retryPlatform(req);
  });

  ipcMain.handle(
    'creator:mark-draft-edited',
    (_event, payload: { platformId: PlatformId; draft?: PlatformDraft }) => {
      if (!isPlatformId(payload?.platformId)) {
        return { editSeq: 0 };
      }
      if (payload.draft) {
        const cur = ensureProjectLoaded();
        currentProject = {
          ...cur,
          drafts: {
            ...cur.drafts,
            [payload.platformId]: {
              ...payload.draft,
              platform: payload.platformId
            }
          }
        };
      }
      return { editSeq: creatorOrchestrator.markDraftEdited(payload.platformId) };
    }
  );

  ipcMain.handle('creator:accept-candidate', (_event, payload: { platformId: PlatformId }) => {
    return creatorOrchestrator.acceptPendingCandidate(payload.platformId);
  });

  ipcMain.handle('creator:dismiss-candidate', (_event, payload: { platformId: PlatformId }) => {
    return creatorOrchestrator.dismissPendingCandidate(payload.platformId);
  });

  ipcMain.on('creator:open-dock-review', (event, payload: { platformId: PlatformId }) => {
    if (!isPlatformId(payload?.platformId)) return;
    if (event.sender === creatorPanelView?.webContents) setCreatorPanelOpen(false);
    animateDockToState('expanded', false);
    broadcastToUiViews('creator:open-platform-review', payload.platformId);
    if (event.sender === creatorPanelView?.webContents) dockView?.webContents.focus();
  });

  ipcMain.on('note-drag:start', (_event, payload: NoteDragStartPayload) => {
    if (!payload || !payload.noteId) return;
    startNoteDragSession(payload);
  });

  ipcMain.on('note-drag:move', (_event, pointer?: NoteDragPointerPayload) => {
    if (!activeNoteDrag) return;
    refreshActiveNoteDragPosition(pointer);
  });

  ipcMain.on('note-drag:end', (_event, pointer?: NoteDragPointerPayload) => {
    finishNoteDragSession(pointer);
  });

  ipcMain.on('note-drag:cancel', (_event, reason: NoteDragCancelReason) => {
    cancelNoteDragSession(reason || 'pointer-cancel');
  });

  ipcMain.on(
    'note-drag:overlay-pointer',
    (
      _event,
      payload: { type: 'move' | 'up'; buttons: number; contentX?: number; contentY?: number }
    ) => {
      if (!activeNoteDrag) return;
      const pointer =
        typeof payload.contentX === 'number' && typeof payload.contentY === 'number'
          ? { contentX: payload.contentX, contentY: payload.contentY }
          : undefined;
      if (payload.type === 'up' || (payload.type === 'move' && payload.buttons === 0)) {
        finishNoteDragSession(pointer);
        return;
      }
      refreshActiveNoteDragPosition(pointer);
    }
  );

  ipcMain.on('cards:platform-selected', (_event, platform: PlatformId) => {
    broadcastToUiViews('cards:platform-selected', platform);
  });

  ipcMain.on(
    'cards:set-shield',
    (
      _event,
      payload: {
        active: boolean;
        cursor?: string;
        bounds?: { x: number; y: number; width: number; height: number };
      }
    ) => {
      setShieldState(Boolean(payload?.active), payload?.cursor, payload?.bounds);
    }
  );

  ipcMain.on(
    'cards:set-selection-shield',
    (_event, payload: { active: boolean; cursor?: string }) => {
      setSelectionShield(Boolean(payload?.active), payload?.cursor);
    }
  );

  ipcMain.on(
    'platform:alt-focus-click',
    (event) => {
      if (!mainWindow || mainWindow.isDestroyed() || !uiView || uiView.webContents.isDestroyed()) return;
      for (const [platform, runtime] of platforms.entries()) {
        if (!runtime.view.webContents.isDestroyed() && runtime.view.webContents === event.sender) {
          setAltFocusMode(false);
          uiView.webContents.send('canvas:alt-focus-card', platform);
          return;
        }
      }
    }
  );

  ipcMain.on(
    'platform:dblclick',
    (event, payload: { screenX: number; screenY: number }) => {
      if (!mainWindow || mainWindow.isDestroyed() || !uiView || uiView.webContents.isDestroyed()) return;
      let matchedPlatform: PlatformId | null = null;
      let matchedView: WebContentsView | null = null;
      for (const [platform, runtime] of platforms.entries()) {
        if (!runtime.view.webContents.isDestroyed() && runtime.view.webContents === event.sender) {
          matchedPlatform = platform;
          matchedView = runtime.view;
          break;
        }
      }
      if (!matchedPlatform || !matchedView) return;

      const content = mainWindow.getContentBounds();
      const contentX = Math.round(payload.screenX - content.x);
      const contentY = Math.round(payload.screenY - content.y);
      if (!Number.isFinite(contentX) || !Number.isFinite(contentY) || !matchedView.getVisible()) return;
      const card = workspaceGeometry.cards.find(({ platform }) => platform === matchedPlatform);
      const zone = card && !card.collapsed && isWorkspaceFoldCorner(
        contentX - card.x, contentY - card.y, card.width, card.height
      ) ? 'top-left' : 'body';
      uiView.webContents.send('cards:dblclick-action', {
        platform: matchedPlatform,
        zone,
        contentX,
        contentY
      });
    }
  );

  ipcMain.on(
    'shield:pointer-event',
    (
      event,
      payload: {
        type: 'down' | 'move' | 'up' | 'wheel' | 'dblclick';
        screenX: number;
        screenY: number;
        buttons: number;
        altKey?: boolean;
        deltaX?: number;
        deltaY?: number;
      }
    ) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (event.sender !== shieldView?.webContents ||
        (canvasDragLease?.armed && (payload.type === 'move' || payload.type === 'up'))) return;
      const content = mainWindow.getContentBounds();
      const contentX = Math.round(payload.screenX - content.x);
      const contentY = Math.round(payload.screenY - content.y);

      if (
        !ctrlCameraActive &&
        !shiftZoomActive &&
        !altFocusActive &&
        !selectionShieldActive &&
        (payload.type === 'up' || (payload.type === 'move' && payload.buttons === 0))
      ) {
        setShieldState(false);
      }
      if (uiView && !uiView.webContents.isDestroyed()) {
        uiView.webContents.send('shield:pointer', {
          type: payload.type,
          screenX: payload.screenX,
          screenY: payload.screenY,
          contentX,
          contentY,
          buttons: payload.buttons,
          altKey: Boolean(payload.altKey || altFocusActive),
          deltaX: payload.deltaX,
          deltaY: payload.deltaY
        });
      }
    }
  );

  ipcMain.handle('cards:open-platform-login', async (event, platform: unknown): Promise<boolean> => {
    if (event.sender !== uiView?.webContents || event.senderFrame !== event.sender.mainFrame ||
        (platform !== 'douyin' && platform !== 'wechat-channels')) return false;
    const runtime = platforms.get(platform);
    if (!canRefreshPlatformCard(platform, runtime) || runtime.native || runtime.lastStatus.state !== 'login_required' ||
        workflowWriting || activePageWrites.has(platform)) return false;
    const existing = [...runtime.authPopups].map(contents => BrowserWindow.fromWebContents(contents))
      .find(popup => popup && !popup.isDestroyed());
    if (existing) {
      existing.focus();
      return false;
    }

    const home = loginDiagnosticHome(platform);
    if (!home) return false;
    const display = platform === 'douyin' ? '抖音' : '视频号';
    const child = new BrowserWindow({
      icon: desktopIcon,
      width: 1024, height: 758, show: false, autoHideMenuBar: true,
      title: `稿窗 · ${display}独立登录`,
      webPreferences: {
        session: runtime.view.webContents.session,
        contextIsolation: true, sandbox: true, nodeIntegration: false,
      }
    });
    child.removeMenu();
    const allowed = (raw: string) => {
      try {
        const u = new URL(raw);
        return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
          (platform === 'douyin' ? /(^|\.)(douyin\.com|bytedance\.com)$/i.test(u.hostname)
            : /(^|\.)weixin\.qq\.com$/i.test(u.hostname) || u.hostname === 'graph.qq.com');
      } catch { return false; }
    };
    const protect = (wc: Electron.WebContents) => {
      wc.on('will-navigate', (nav, url) => { if (!allowed(url)) nav.preventDefault(); });
      wc.on('will-redirect', (nav, url) => { if (!allowed(url)) nav.preventDefault(); });
      wc.setWindowOpenHandler(details => allowed(details.url)
        ? { action: 'allow', overrideBrowserWindowOptions: {
          autoHideMenuBar: true, parent: child, webPreferences: {
            session: child.webContents.session, contextIsolation: true, sandbox: true, nodeIntegration: false
          }
        } }
        : { action: 'deny' });
      wc.on('did-create-window', secondary => {
        secondary.removeMenu();
        protect(secondary.webContents);
      });
    };
    protect(child.webContents);
    const authContents = child.webContents;
    runtime.authPopups.add(authContents);
    if (loginTrace) {
      observeLoginNavigation(loginTrace, platform, authContents);
      loginTrace(platform, authContents.id, 'app-popup', home);
    }
    const owner = mainWindow;
    const closeOrphan = () => { if (!child.isDestroyed()) child.close(); };
    owner?.once('closed', closeOrphan);
    return new Promise<boolean>(resolve => {
      let failed = false;
      child.once('closed', () => {
        runtime.authPopups.delete(authContents);
        owner?.removeListener('closed', closeOrphan);
        resolve(!failed);
      });
      child.show();
      loginTrace?.(platform, authContents.id, 'app-open', home);
      void child.loadURL(home).catch(() => {
        if (child.isDestroyed()) return;
        failed = true;
        child.close();
      });
    });
  });

  let csdnNavigationConfirmationPending = false;
  ipcMain.on('cards:navigate', async (event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;

    const request = payload as { platform?: unknown; url?: unknown };
    if (typeof request.platform !== 'string') return;

    const platform = request.platform as PlatformId;
    const trustedRenderer = [uiView, dockView, creatorPanelView].some(
      (view) => !!view && !view.webContents.isDestroyed() && view.webContents === event.sender
    );
    if (
      !trustedRenderer ||
      event.senderFrame !== event.sender.mainFrame ||
      !isAllowedPlatformCardUrl(platform, request.url)
    ) {
      return;
    }

    const runtime = platforms.get(platform);
    if (!runtime || runtime.view.webContents.isDestroyed()) return;
    const currentUrl = runtime.view.webContents.getURL();
    const toRich = request.url === CSDN_RICH_EDITOR_URL;
    if (platform === 'csdn' && (toRich || isCsdnEditorUrl(currentUrl) || isCsdnRichEditorRoute(currentUrl))) {
      if (!mainWindow || mainWindow.isDestroyed() || csdnNavigationConfirmationPending ||
          workflowWriting || activePageWrites.has('csdn')) return;
      const key = runtime.editorDocument.key();
      if (!key) return;
      csdnNavigationConfirmationPending = true;
      try {
        // A missing or collapsed title cannot prove that the right-hand draft is blank.
        // Use an explicit confirmation rather than reading or discarding any draft.
        const answer = await dialog.showMessageBox(mainWindow, {
          type: 'warning', message: toRich ? '要打开 CSDN 富文本备用页吗？' : '要离开当前 CSDN 编辑页吗？',
          detail: (toRich ? '只支持纯文字或一张正文图，不转换 Markdown，不支持多图、内联图片、封面或视频。切换后需另点「填入编辑页」。\n' : '') +
            '右侧未保存的内容可能丢失。左侧稿窗本地稿件不会改变。',
          buttons: ['取消', '仍然切换'], cancelId: 0, defaultId: 0, noLink: true
        });
        if (answer.response !== 1 || workflowWriting || activePageWrites.has('csdn') ||
            platforms.get(platform) !== runtime || runtime.view.webContents.isDestroyed() ||
            runtime.editorDocument.key() !== key) return;
        const wc = runtime.view.webContents;
        if (wc.getURL() !== currentUrl) return;
        if (request.url === CSDN_EDITOR_URL && /^https:\/\/editor\.csdn\.net\/md\/?(?:[?#]|$)/.test(currentUrl)) {
          const opened = await openNewCsdnMarkdown(wc);
          if (platforms.get(platform) === runtime && !wc.isDestroyed()) {
            if (opened) startDomVisibilityPolling('csdn', runtime);
            else if (mainWindow && !mainWindow.isDestroyed()) {
              void dialog.showMessageBox(mainWindow, {
                message: '未确认新建 Markdown 文章',
                detail: '已取消或未识别到新的空白文件。请核对右侧页面，稿窗没有写入内容。'
              });
            }
          }
          return;
        }
        // Electron cancels CSDN's beforeunload by default. Honour only this
        // explicitly confirmed switch, never a later navigation or window close.
        const confirmed = (event: Electron.Event) => {
          if (!workflowWriting && !activePageWrites.has('csdn') && platforms.get(platform) === runtime &&
              !wc.isDestroyed() && wc.getURL() === currentUrl && runtime.editorDocument.key() === key) event.preventDefault();
        };
        if (toRich || request.url === CSDN_EDITOR_URL) wc.once('will-prevent-unload', confirmed);
        try {
          await wc.loadURL(request.url);
        } finally {
          wc.removeListener('will-prevent-unload', confirmed);
        }
        return;
      } catch {
        return;
      } finally {
        csdnNavigationConfirmationPending = false;
      }
    }
    loginTrace?.(platform, runtime.view.webContents.id, 'app-open', request.url);
    void (runtime.native ?? runtime.view.webContents).loadURL(request.url).catch(() => null);
  });

  ipcMain.handle('cards:undo-edit', async (event, platform: unknown): Promise<boolean> => {
    if (event.sender !== uiView?.webContents || event.senderFrame !== event.sender.mainFrame ||
      !isPlatformId(platform) || workflowPreparing || workflowWriting || activePageWrites.has(platform) ||
      !workspaceGeometry.cards.some(card => card.platform === platform && !card.collapsed && card.visible)) return false;
    const view = platforms.get(platform)?.view;
    if (!view || !(platforms.get(platform)?.nativeVisible ?? view.getVisible()) || view.webContents.isDestroyed()) return false;
    // Use the actual shortcut so custom web editors can run their own undo history.
    const wc = view.webContents;
    const native = platforms.get(platform)?.native;
    if (native) {
      native.focus();
      invalidatePageFill(platform, 'undo');
      return native.executeJavaScript<boolean>("document.execCommand('undo')").catch(() => false);
    }
    wc.focus();
    const modifiers: NonNullable<Electron.KeyboardInputEvent['modifiers']> = [process.platform === 'darwin' ? 'meta' : 'control'];
    wc.sendInputEvent({ type: 'rawKeyDown', keyCode: 'Z', modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Z', modifiers });
    invalidatePageFill(platform, 'undo');
    return true;
  });

  ipcMain.on('cards:go-back', (_event, platform: PlatformId) => {
    const runtime = platforms.get(platform);
    if (!runtime || runtime.view.webContents.isDestroyed()) return;
    const wc = runtime.view.webContents;
    if (runtime.native) { runtime.native.back(); return; }
    const nav = wc.navigationHistory;
    const entries = nav.getAllEntries().map((entry) => entry.url);
    const activeIdx = nav.getActiveIndex();
    const decision = resolveCardBackAction(platform, wc.getURL(), entries, activeIdx);

    if (decision.action === 'go-to-index') {
      loginTrace?.(platform, wc.id, 'app-back', decision.url);
      nav.goToIndex(decision.index);
    } else if (decision.action === 'navigate-home') {
      loginTrace?.(platform, wc.id, 'app-back', decision.url);
      wc.loadURL(decision.url).catch(() => null);
    }
  });

  ipcMain.on('cards:reload', async (_event, platform: PlatformId) => {
    const runtime = platforms.get(platform);
    if (!canRefreshPlatformCard(platform, runtime) || runtime.reloadPending) return;
    runtime.reloadPending = true;
    try {
      if (await allowDiscardingCardPage(platform, '刷新') && canRefreshPlatformCard(platform, runtime)) {
        invalidatePageFill(platform);
        loginTrace?.(platform, runtime.view.webContents.id, 'app-reload', runtime.view.webContents.getURL());
        (runtime.native ?? runtime.view.webContents).reload();
      }
    } finally {
      runtime.reloadPending = false;
    }
  });

  ipcMain.handle(
    'cards:set-zoom',
    (
      _event,
      payload: { platform: PlatformId; zoomFactor: number; anchor?: { localX: number; localY: number } }
    ) => ({
      zoomFactor: applyZoom(payload.platform, payload.zoomFactor, payload.anchor)
    })
  );

  ipcMain.on('cards:focus-webcontents', (_event, platform: PlatformId) => {
    const runtime = platforms.get(platform);
    if (runtime && !runtime.view.webContents.isDestroyed()) {
      (runtime.native ?? runtime.view.webContents).focus();
    }
  });

  // Platform Adapters (NEVER click Publish; strictly draft / fill-only boundary)
  ipcMain.handle('adapter:inspect', async (_event, payload: { platform: PlatformId }) => {
    if (payload.platform === 'youtube') {
      const auth = await youtubeService.getAuthStatus();
      return {
        ok: auth.authorized,
        platform: 'youtube',
        status: auth.authorized ? 'editor_ready' : 'login_required',
        message: auth.authorized
          ? `YouTube 已授权频道：${auth.channelTitle || auth.channelId || '未知频道'}（仅私密上传）。`
          : 'YouTube 尚未完成系统浏览器桌面授权。',
        details: auth as unknown as Record<string, unknown>
      };
    }
    if (payload.platform === 'tiktok') {
      const auth = await tiktokService.getStatus();
      return {
        ok: auth.authorized,
        platform: 'tiktok',
        status: auth.authorized ? 'editor_ready' : 'login_required',
        message: auth.authorized
          ? `TikTok 已通过桥接服务授权（${auth.displayName || auth.openId || '已连接'}，仅收件箱 video.upload）。`
          : auth.configured
            ? 'TikTok 桥接服务已配置，但尚未完成系统浏览器授权。'
            : 'TikTok 尚未配置上传桥接服务；仍可本地创作、导出发布包或打开 TikTok Studio。',
        details: auth as unknown as Record<string, unknown>
      };
    }
    const runtime = platforms.get(payload.platform);
    if (!runtime || runtime.view.webContents.isDestroyed()) {
      return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
    }
    const res =
      payload.platform === 'xhs'
        ? await inspectXhsPage(runtime.view.webContents)
        : payload.platform === 'csdn'
          ? await inspectCsdnPage(runtime.view.webContents)
          : payload.platform === 'douyin'
            ? await inspectDouyinPage(runtime.native ?? runtime.view.webContents)
            : payload.platform === 'kuaishou'
              ? await inspectKuaishouPage(runtime.view.webContents)
              : payload.platform === 'bilibili'
                ? await inspectBilibiliPage(runtime.view.webContents)
                : payload.platform === 'juejin'
                  ? await inspectJuejinPage(runtime.view.webContents)
                  : payload.platform === 'zhihu'
                    ? await inspectZhihuPage(runtime.view.webContents)
                    : await inspectWechatChannelsPage(runtime.native ?? runtime.view.webContents);
    await refreshPlatformStatusOnce(payload.platform);
    return res;
  });

  for (const platform of ['douyin', 'wechat-channels'] as const) ipcMain.handle(`${platform}:check-upload`, async (event): Promise<AdapterResult> => {
    const runtime = platforms.get(platform);
    const unavailable: AdapterResult = { ok: false, platform, status: 'editor_not_ready',
      message: '请保持稿窗窗口可见，完整展开对应平台工作卡，再核对当前视频。' };
    if (event.sender !== dockView?.webContents || !runtime || !canRefreshPlatformCard(platform, runtime)) return unavailable;
    if (workflowWriting || activePageWrites.has(platform)) return {
      ok: false, platform, status: 'busy', message: '正在写入编辑页，结束后再核对当前视频。'
    };
    const wc = runtime.native ?? runtime.view.webContents;
    const pageKey = runtime.editorDocument.key();
    const isCurrent = () => Boolean(pageKey && pageKey === runtime.editorDocument.key() &&
      !workflowWriting && !activePageWrites.has(platform) && canRefreshPlatformCard(platform, runtime) && mainWindow?.isVisible() && !mainWindow?.isMinimized());
    const pageVisible = () => wc.executeJavaScript("document.visibilityState === 'visible'").catch(() => false);
    if (!isCurrent() || !await pageVisible() || !isCurrent()) return unavailable;
    const result = await (platform === 'douyin' ? checkDouyinVideoUpload(wc) : checkWechatChannelsUpload(wc));
    if (!isCurrent() || !await pageVisible() || !isCurrent()) return {
      ok: false, platform, status: 'editor_changed', message: '核对期间编辑页已切换或不可见，旧页面结果未采用。'
    };
    return result;
  });

  const fillEditorPage = async (
    payload: {
      platform: PlatformId;
      draft: PlatformDraft;
      images: ImageAsset[];
      onProgress?: (phase: 'compressing' | 'filling', message: string) => void;
    }
  ): Promise<AdapterResult & { editorKey?: string; effectiveDraftKey?: string; kuaishouCompression?: KuaishouCompressionReceipt }> => {
      if (payload.platform === 'youtube') {
        return {
          ok: false,
          platform: 'youtube',
          status: 'use_youtube_upload',
          message: 'YouTube 通过稿窗内「确认并私密上传」流程交付，不使用网页填表。'
        };
      }
      if (payload.platform === 'tiktok') {
        return {
          ok: false,
          platform: 'tiktok',
          status: 'use_tiktok_inbox_upload',
          message: 'TikTok 通过稿窗原生视频卡片上传至 TikTok 收件箱或导出发布包，不使用网页填表。'
        };
      }
      const runtime = platforms.get(payload.platform);
      if (!runtime || runtime.view.webContents.isDestroyed()) {
        return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
      }
      if (payload.platform === 'douyin' && isPartialOnCurrentPage('douyin')) {
        return { ok:false, platform:'douyin', status:'photo_review_required', editorKey:runtime.editorDocument.key() ?? undefined,
          message:'本页已有未核实的图片交接。请核对右侧，如需重新填入请先打开新的空白编辑页。' };
      }
      if (runtime.native) {
        const isAvailable = (pageVisible: boolean) => canStartNativeDraftFill(
          Boolean(mainWindow?.isVisible()), Boolean(mainWindow?.isMinimized()),
          canRefreshPlatformCard(payload.platform, runtime), pageVisible
        );
        const before = runtime.editorDocument.key();
        const pageVisible = isAvailable(true) && await runtime.native.executeJavaScript<boolean>(
          "document.visibilityState === 'visible'"
        ).catch(() => false);
        if (!before || before !== runtime.editorDocument.key() || !isAvailable(pageVisible === true)) {
          return { ok: false, platform: payload.platform, status: 'editor_not_ready',
            message: '请恢复稿窗窗口并让平台卡片完整展开在画布内，再填入。页面尚不可见或已切换，未选择文件、未写入网页。' };
        }
      }
      const observer = observeEditorOperations(runtime.view.webContents, runtime.editorDocument.key);
      const nativeObserver = runtime.native && observeEditorOperations(runtime.native, runtime.editorDocument.key);
      const editor = observer.wc;
      const finalize = async (result: AdapterResult): Promise<AdapterResult & { editorKey?: string }> => {
        await refreshPlatformStatusOnce(payload.platform).catch(() => false);
        if (editorWriteOutcome(result) === 'blocked') return result;
        const editorKey = (nativeObserver ?? observer).verifiedKey() ??
          (result.platform === 'douyin' && editorWriteOutcome(result) === 'partial' ? runtime.editorDocument.key() : null);
        return editorKey ? { ...result, editorKey } : { ok:false, platform:payload.platform, status:'editor_changed',
          message:'写入期间网页已变化，不能确认当前页已写入；请核对右侧，再重试。' };
      };
      const curProj = ensureProjectLoaded();
      const resumeManualKuaishou = payload.platform === 'kuaishou' && !workflowWriting &&
        canResumeKuaishouVideo(await snapshotKuaishouDom(editor));
      if (!resumeManualKuaishou && (payload.platform === 'kuaishou' || payload.platform === 'bilibili') && !payload.draft.videoAssetId) {
        const activeDraft = payload.draft;
        const compression: { receipt?: KuaishouCompressionReceipt } = {};
        const photoDraft = payload.platform === 'kuaishou' && !workflowWriting ? {
          ...activeDraft,
          imageIds: [...new Set([...activeDraft.imageIds, ...curProj.notes.flatMap(note =>
            note.kind === 'image' && note.imageAssetId && note.boundPlatformIds.includes('kuaishou') ? [note.imageAssetId] : [])])]
        } : activeDraft;
        const article = await fillSocialArticleDraft(
          editor, payload.platform, photoDraft, curProj.material.images,
          async (stillReady) => {
            const initialDraftKey = workflowWriteDraftKey(curProj, 'kuaishou');
            const initialPageKey = runtime.editorDocument.key();
            const canCompress = async () => {
              const current = await snapshotKuaishouDom(editor);
              return !!initialPageKey && current.state !== 'login_required' && current.state !== 'loading' &&
                current.state !== 'draftbox' && !current.manualVerificationRequired && !current.accessLimited &&
                await stillReady() && initialPageKey === platforms.get('kuaishou')?.editorDocument.key();
            };
            if (!await canCompress()) {
              return { ok: false, platform: 'kuaishou', status: 'editor_not_ready',
                message: '请核对快手登录状态和图文编辑页，尚未调用智能压缩。' };
            }
            const compressed = await compressKuaishouPhotoIfNeeded({
              draft: activeDraft,
              initialDraftKey,
              getCurrentDraftKey: () => workflowWriteDraftKey(ensureProjectLoaded(), 'kuaishou'),
              initialPageKey,
              getCurrentPageKey: () => platforms.get('kuaishou')?.editorDocument.key() ?? null,
              callModel: (req) => modelHost.callConfiguredModelText(req),
              onStatus: (message) => {
                payload.onProgress?.('compressing', message);
                broadcastToUiViews('adapter:fill-progress', {
                  platform: 'kuaishou',
                  phase: 'compressing',
                  message
                });
              },
              commitCompressedDraft: async (nextDraft) => {
                if (!await canCompress()) {
                  return { ok: false, error: '压缩期间快手图文页或登录状态已变化，未改动原稿。' };
                }
                const latest = ensureProjectLoaded();
                if (workflowWriteDraftKey(latest, 'kuaishou') !== initialDraftKey) {
                  return { ok: false, error: '智能压缩期间本地稿件已被修改，未覆盖你的最新内容。' };
                }
                const savedOriginal = saveProjectPreservingWechatReceipt(
                  latest,
                  KUAISHOU_PRE_COMPRESS_REVISION_REASON,
                  'kuaishou'
                );
                if (!savedOriginal.ok) {
                  return { ok: false, error: savedOriginal.error || '未能保留原稿版本，已停止写入。' };
                }
                const originalRevisionId = savedOriginal.project.revisions[0]?.id;
                if (!originalRevisionId) {
                  return { ok: false, error: '未能生成原稿版本记录，已停止写入。' };
                }
                const withCompressed: ProjectDocument = {
                  ...savedOriginal.project,
                  drafts: {
                    ...savedOriginal.project.drafts,
                    kuaishou: nextDraft
                  }
                };
                const savedCompressed = saveProjectPreservingWechatReceipt(withCompressed);
                if (!savedCompressed.ok) {
                  return { ok: false, error: savedCompressed.error || '未能保存压缩稿件，原稿已保留。' };
                }
                currentProject = savedCompressed.project;
                broadcastToUiViews('project:updated', currentProject);
                return {
                  ok: true,
                  originalRevisionId,
                  effectiveDraftKey: workflowWriteDraftKey(currentProject, 'kuaishou')
                };
              }
            });
            if (compressed.status === 'failed') {
              return {
                ok: false,
                platform: 'kuaishou',
                status: compressed.reason === 'still_over_limit' ? 'over_limit' : `compress_${compressed.reason}`,
                message: compressed.message
              };
            }
            if (compressed.status === 'compressed') {
              compression.receipt = compressed.receipt;
              broadcastToUiViews('kuaishou:compressed', compressed.receipt);
              const resumeMsg = `已智能压缩至 ${compressed.receipt.compressedLength} 字，正在继续填入快手图文编辑页…`;
              payload.onProgress?.('filling', resumeMsg);
              broadcastToUiViews('adapter:fill-progress', {
                platform: 'kuaishou',
                phase: 'filling',
                message: resumeMsg
              });
            }
            return compressed.draft;
          }
        );
        const kuaishouCompression = compression.receipt;
        const effectiveDraftKey = kuaishouCompression?.effectiveDraftKey;
        const enrichedArticle: AdapterResult = kuaishouCompression
          ? {
              ...article,
              message: article.ok
                ? `已智能压缩至 ${kuaishouCompression.compressedLength} 字（原稿已保留）并${article.message}`
                : `已智能压缩至 ${kuaishouCompression.compressedLength} 字（原稿已保留），但填入未完成：${article.message}`,
              details: {
                ...(article.details ?? {}),
                kuaishouCompression
              }
            }
          : article;
        const finalized = await finalize(enrichedArticle);
        return {
          ...finalized,
          ...(effectiveDraftKey ? { effectiveDraftKey } : {}),
          ...(kuaishouCompression ? { kuaishouCompression } : {})
        };
      }
      const boundPlatformVideoId = payload.draft.videoAssetId ??
        curProj.notes.find(note => note.kind === 'video' && note.boundPlatformIds.includes(payload.platform))?.id ??
        null;
      const articleDraftWithVideo = boundPlatformVideoId && !payload.draft.videoAssetId &&
        (payload.platform === 'csdn' || payload.platform === 'zhihu' || payload.platform === 'juejin')
        ? { ...payload.draft, videoAssetId: boundPlatformVideoId }
        : payload.draft;
      const res =
        payload.platform === 'xhs'
          ? await fillXhsDraft(editor, (workflowWriting ? payload.draft : resolveXhsDeliveryDraft(curProj, payload.draft)), curProj.material.images, resolveVideoDraftMedia(curProj, payload.draft).videoPath)
          : payload.platform === 'csdn'
            ? await fillCsdnDraft(editor, articleDraftWithVideo, payload.images)
            : payload.platform === 'douyin'
              ? payload.draft.videoAssetId
                ? await fillDouyinDraft(nativeObserver?.wc ?? editor, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                : await fillDouyinArticleDraft(nativeObserver?.wc ?? editor, payload.draft, curProj.material.images)
              : payload.platform === 'kuaishou'
                ? await fillKuaishouDraft(editor, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                : payload.platform === 'bilibili'
                  ? await fillBilibiliDraft(editor, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                  : payload.platform === 'juejin'
                    ? await fillJuejinDraft(editor, payload.draft, curProj.material.images)
                    : payload.platform === 'zhihu'
                      ? await fillZhihuDraft(editor, payload.draft, payload.images)
                      : await fillWechatChannelsDraft(nativeObserver?.wc ?? editor, payload.draft, resolveVideoDraftMedia(curProj, payload.draft));
      if (payload.platform === 'csdn' || payload.platform === 'douyin') {
        editorFillDiagnostics.set(payload.platform, summarizeEditorFill(res));
      }
      if (res.ok && !runtime.inputEchoReported) {
        runtime.inputEchoReported = true;
        emitPerfEvent({
          event: 'editor_input_echo',
          host: 'gaochuang-electron',
          platform: payload.platform,
          state: 'adapter_fill_readback',
          elapsed_ms: Math.max(0, Date.now() - options.launchEpochMs),
          url: runtime.view.webContents.getURL(),
          timestamp_ms: Date.now()
        });
      }
      if (res.ok && boundPlatformVideoId && (payload.platform === 'zhihu' || payload.platform === 'juejin' || payload.platform === 'csdn')) {
        return { ...res, ok:false, status:'manual_video_pending',
          message: payload.platform === 'zhihu'
            ? '知乎文字和已验证的图片已填入；视频尚未插入正文，请在右侧「视频」入口完成封面与插入。本地视频仍在。'
            : payload.platform === 'juejin'
              ? '掘金文字和已验证的图片已填入；视频尚未插入正文，请在右侧视频入口选择上传或视频链接。本地视频仍在。'
              : 'CSDN 标题、正文与已选图片已填入，但视频未填入（当前未接入 CSDN 视频上传或正文插视频）。本地视频仍在。' };
      }
      return finalize(res);
  };

  ipcMain.handle('adapter:fill', async (_event, payload: { platform: PlatformId; draft: PlatformDraft; images: ImageAsset[] }) => {
    if (!isPlatformId(payload?.platform) || workflowWriting || activePageWrites.has(payload.platform)) {
      return { ok:false, platform:payload?.platform, status:'busy', message:'正在写入或工作卡无效。' };
    }
    const platform = payload.platform;
    activePageWrites.add(platform);
    const activeRun = creatorOrchestrator.getRuntimeState().activeRun;
    const activeWorkflowId = activeRun?.workspaceWorkflow && activeRun.finishedAt ? activeRun.requestId : null;
    const activeSource: WorkflowWriteSource =
      activeRun?.platformIds.includes(platform) ? 'workflow' : 'local-draft';
    const emitSync = (state: WorkflowWriteUpdate['state'], message: string, draftKey: string) => {
      if (!activeWorkflowId) return;
      broadcastToUiViews('workflow:write-update', {
        requestId: activeWorkflowId,
        platformId: platform,
        state,
        message,
        draftKey,
        source: activeSource
      } satisfies WorkflowWriteUpdate);
    };
    try {
      const draftKey = workflowWriteDraftKey(ensureProjectLoaded(), platform);
      if (activeWorkflowId) {
        if (workflowWritten?.requestId !== activeWorkflowId) {
          workflowWritten = { requestId: activeWorkflowId, keys: new Map() };
        }
        emitSync('writing', '正在写入编辑页，不会发布。', draftKey);
      }
      const result = await fillEditorPage({
        ...payload,
        onProgress: (phase, message) => {
          emitSync(
            phase === 'compressing' ? 'compressing' : 'writing',
            message,
            workflowWriteDraftKey(ensureProjectLoaded(), platform)
          );
        }
      });
      const effectiveDraftKey = result.effectiveDraftKey ?? draftKey;
      const state = editorWriteOutcome(result);
      const pageStillMatches = Boolean(
        result.editorKey && result.editorKey === platforms.get(platform)?.editorDocument.key()
      );
      if (state !== 'blocked' && pageStillMatches && result.editorKey) {
        const receipt: PageFillReceipt = {
          draftKey: effectiveDraftKey,
          pageKey: result.editorKey,
          requestId: activeWorkflowId ?? '',
          state
        };
        lastPageFills.set(platform, receipt);
        if (activeWorkflowId && workflowWritten?.requestId === activeWorkflowId) {
          workflowWritten.keys.set(platform, receipt);
        }
        emitSync(state, result.message, effectiveDraftKey);
      } else {
        if (activeWorkflowId && workflowWritten?.requestId === activeWorkflowId) {
          workflowWritten.keys.delete(platform);
        }
        emitSync(
          'blocked',
          state !== 'blocked'
            ? '网页已变化，请重新核对并写入。'
            : [result.message, ...(result.manualSteps ?? [])].join(' '),
          effectiveDraftKey
        );
      }
      return result;
    } finally { activePageWrites.delete(platform); }
  });

  const workflowPageAlreadyHasDraft = async (platform: PlatformId): Promise<boolean> => {
    const runtime = platforms.get(platform);
    const wc = runtime?.view.webContents;
    if (!wc || wc.isDestroyed()) return false;
    if (platform === 'juejin') {
      const page = await snapshotJuejinDom(wc);
      return Boolean(page.titleValue.trim() || page.markdownText.trim());
    }
    if (platform === 'zhihu') {
      const page = await snapshotZhihuDom(wc);
      return Boolean(page.titleValue.trim() || page.bodyText.trim() || page.imageCount);
    }
    const page = platform === 'douyin' ? await snapshotDouyinDom(runtime?.native ?? wc) :
      platform === 'kuaishou' ? await snapshotKuaishouDom(wc) :
      platform === 'bilibili' ? await snapshotBilibiliDom(wc) :
      platform === 'wechat-channels' ? await snapshotWechatChannelsDom(runtime?.native ?? wc) : null;
    // CSDN and XHS already guard manual drafts inside their own fill adapters.
    return Boolean(page && (page.titleValue.trim() || page.descriptionText.trim() ||
      page.tags.length || page.hasMediaPreview || page.uploadState === 'uploading' || page.uploadState === 'completed'));
  };

  ipcMain.handle('workflow:write', async (event, request: WorkflowWriteRequest) => {
    const runtime = creatorOrchestrator.getRuntimeState();
    const run = runtime.activeRun;
    const requestId = typeof request?.requestId === 'string' ? request.requestId : '';
    if (event.sender !== dockView?.webContents || workflowWriting || activePageWrites.size > 0 || workflowPreparing || !run?.workspaceWorkflow ||
        !run.finishedAt || run.requestId !== requestId || runtime.readOnlyFutureVersion) {
      return { ok: false, message: '本次任务尚不可写入，或已有写入正在执行。' };
    }
    if (workflowWritten?.requestId !== requestId) workflowWritten = { requestId, keys: new Map() };
    const written = workflowWritten.keys;
    const initial = ensureProjectLoaded();
    const validation = validateWorkflowBatchRequest(request, {
      requestId,
      run,
      project: initial,
      pendingCandidatesByPlatform: runtime.pendingCandidatesByPlatform,
      pageStatus: platform => platforms.get(platform)?.lastStatus,
      isAlreadyVerified: (platform, dk) =>
        verifiedWorkflowPage(platform, written.get(platform), dk) && written.get(platform)?.state === 'written',
      isPartialOnCurrentPage: isPartialOnCurrentPage
    });
    if (!validation.ok) {
      return { ok: false, message: validation.error || '请先选择至少一个待填入的平台。' };
    }

    workflowWriting = true;
    const send = (
      platformId: PlatformId,
      state: WorkflowWriteUpdate['state'],
      message: string,
      source: WorkflowWriteSource,
      draftKey = workflowWriteDraftKey(ensureProjectLoaded(), platformId)
    ) =>
      broadcastToUiViews('workflow:write-update', {
        requestId,
        platformId,
        state,
        message,
        draftKey,
        source
      } satisfies WorkflowWriteUpdate);

    const queued: Array<{ platform: PlatformId; source: WorkflowWriteSource; draft: PlatformDraft; draftKey: string }> = [];
    try {
      for (const decision of validation.decisions) {
        if (decision.action === 'skip-already-written') {
          send(decision.platformId, 'written', decision.reason || '当前版本已完整写入且有效。', decision.source, decision.draftKey);
          continue;
        }
        if (decision.action === 'block') {
          send(decision.platformId, isPartialOnCurrentPage(decision.platformId) ? 'partial' : 'blocked',
            decision.reason || '该平台暂不可自动填入。', decision.source, decision.draftKey);
          continue;
        }
        written.delete(decision.platformId);
        send(decision.platformId, 'queued', '等待写入', decision.source, decision.draftKey);
        queued.push({
          platform: decision.platformId,
          source: decision.source,
          draft: structuredClone(initial.drafts[decision.platformId]),
          draftKey: decision.draftKey
        });
      }
      if (queued.length) {
        flushPendingCanvasPersistence(false);
        const saved = saveProjectPreservingWechatReceipt(ensureProjectLoaded());
        if (!saved.ok) {
          for (const { platform, source } of queued) {
            send(platform, 'blocked', '本地保存失败，未写入网页。', source);
          }
          return { ok: false, message: saved.error || '本地保存失败，未写入网页。' };
        }
        currentProject = saved.project;
        broadcastToUiViews('project:updated', currentProject);
      }
      for (const { platform, source, draft, draftKey } of queued) {
        const checked = await refreshPlatformStatusOnce(platform).catch(() => false);
        const current = ensureProjectLoaded();
        if (!current.openPlatforms.includes(platform) || workflowWriteDraftKey(current, platform) !== draftKey) {
          send(platform, 'blocked', '卡片已关闭或本地稿已变化，请确认后再写入。', source);
          continue;
        }
        const block = batchPageBlock(checked ? platforms.get(platform)?.lastStatus : undefined);
        if (block) {
          send(platform, 'blocked', block.reason, source, draftKey);
          continue;
        }
        send(platform, 'writing', '正在写入编辑页，不会发布。', source, draftKey);
        try {
          const photoOrArticle = (platform === 'kuaishou' || platform === 'bilibili' || platform === 'douyin') && !draft.videoAssetId;
          if (!photoOrArticle && await workflowPageAlreadyHasDraft(platform)) {
            send(platform, 'blocked', '该编辑页已有稿件或素材，未覆盖。请先处理现有稿件并打开空白编辑页，再重试。', source, draftKey);
            continue;
          }
          const result = await fillEditorPage({
            platform,
            draft,
            images: current.material.images,
            onProgress: (phase, message) => {
              send(
                platform,
                phase === 'compressing' ? 'compressing' : 'writing',
                message,
                source,
                workflowWriteDraftKey(ensureProjectLoaded(), platform)
              );
            }
          });
          const effectiveDraftKey = result.effectiveDraftKey ?? draftKey;
          const state = editorWriteOutcome(result);
          if (state !== 'partial' && workflowWriteDraftKey(ensureProjectLoaded(), platform) !== effectiveDraftKey) {
            send(platform, 'blocked', '写入期间本地稿已修改，网页回执只对应旧版。请先核对右侧，再重试；不会覆盖旧稿。', source);
          } else if (state !== 'blocked' && result.editorKey && result.editorKey === platforms.get(platform)?.editorDocument.key()) {
            const receipt = { draftKey: effectiveDraftKey, pageKey: result.editorKey, requestId, state };
            written.set(platform, receipt);
            lastPageFills.set(platform, receipt);
            send(platform, state, result.message, source, effectiveDraftKey);
          } else {
            send(platform, 'blocked', state !== 'blocked' ? '网页已变化，请重新核对并写入。' : [result.message, ...(result.manualSteps ?? [])].join(' '), source, effectiveDraftKey);
          }
        } catch {
          send(platform, 'blocked', '写入中断，请检查对应编辑页后重试；不会自动发布。', source);
        }
      }
      const current = ensureProjectLoaded();
      const selectedPlatforms = validation.decisions.map((d) => d.platformId);
      const selectedReceipts = selectedPlatforms.flatMap((platform) => {
        const receipt = written.get(platform);
        return receipt && verifiedWorkflowPage(platform, receipt, workflowWriteDraftKey(current, platform)) ? [receipt] : [];
      });
      const confirmed = selectedReceipts.filter((receipt) => receipt.state === 'written').length;
      const partial = selectedReceipts.filter((receipt) => receipt.state === 'partial').length;
      const pending = selectedPlatforms.length - confirmed - partial;
      return {
        ok: pending === 0 && partial === 0,
        message:
          `本次已处理所选 ${confirmed}/${selectedPlatforms.length} 个编辑页` +
          (partial ? `；${partial} 个平台的素材或文案待核对` : '') +
          (pending ? `；${pending} 个需处理` : '') +
          '。未发布。'
      };
    } finally {
      workflowWriting = false;
    }
  });

  ipcMain.handle(
    'adapter:save-draft',
    async (_event, payload: { platform: PlatformId; draft: PlatformDraft; images: ImageAsset[] }) => {
      if (payload.platform === 'youtube') {
        return { ok: false, platform: 'youtube', status: 'unsupported', message: 'YouTube 请使用私密上传。' };
      }
      if (payload.platform === 'tiktok') {
        return { ok: false, platform: 'tiktok', status: 'unsupported', message: 'TikTok 请在视频卡片中上传至 TikTok 收件箱。' };
      }
      const runtime = platforms.get(payload.platform);
      if (!runtime || runtime.view.webContents.isDestroyed()) {
        return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
      }
      const curProj = ensureProjectLoaded();
      const res =
        payload.platform === 'xhs'
          ? await saveXhsDraft(runtime.view.webContents, resolveXhsDeliveryDraft(curProj, payload.draft), curProj.material.images)
          : payload.platform === 'csdn'
            ? await saveCsdnDraft(runtime.view.webContents, payload.draft)
            : payload.platform === 'douyin'
              ? payload.draft.videoAssetId
                ? await saveDouyinDraft(runtime.native ?? runtime.view.webContents, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                : { ok: false, platform: 'douyin', status: 'draft_unsupported', message: '抖音文章和图文仅填入并核对，不自动存稿。' } as AdapterResult
              : payload.platform === 'kuaishou'
                ? await saveKuaishouDraft(runtime.view.webContents, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                : payload.platform === 'bilibili'
                  ? await saveBilibiliDraft(runtime.view.webContents, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                  : payload.platform === 'juejin'
                    ? await saveJuejinDraft(runtime.view.webContents, payload.draft)
                    : payload.platform === 'zhihu'
                      ? await saveZhihuDraft(runtime.view.webContents, payload.draft)
                      : await saveWechatChannelsDraft(runtime.native ?? runtime.view.webContents, payload.draft, resolveVideoDraftMedia(curProj, payload.draft));
      if ((payload.platform === 'juejin' || payload.platform === 'zhihu') && res.ok) {
        const latest = ensureProjectLoaded();
        const prev = latest.status[payload.platform] ?? createDefaultWebArticleStatus();
        const now = formatLocalTimestamp();
        const nextDraftId =
          typeof res.details?.draftId === 'string' && res.details.draftId.trim()
            ? res.details.draftId.trim()
            : null;
        const nextDraftEditUrl =
          typeof res.details?.draftEditUrl === 'string' && res.details.draftEditUrl.trim()
            ? res.details.draftEditUrl.trim()
            : null;
        if (typeof res.details?.saveToken === 'string' && res.details.saveToken) {
          articleSaveTokens.set(payload.platform, res.details.saveToken);
        }
        const nextProject: ProjectDocument = {
          ...latest,
          status: {
            ...latest.status,
            [payload.platform]: {
              ...prev,
              stage: 'draft_save_requested',
              draftId: nextDraftId,
              draftEditUrl: nextDraftEditUrl,
              draftSaveRequestedAt: now,
              draftVerifiedAt: null,
              savedContent: {
                title: typeof res.details?.savedTitle === 'string' ? res.details.savedTitle : payload.draft.title,
                body: typeof res.details?.savedBody === 'string' ? res.details.savedBody : payload.draft.body
              },
              fillSummary: res.message,
              lastError: null
            }
          }
        };
        const saved = saveProjectPreservingWechatReceipt(nextProject);
        currentProject = saved.ok ? saved.project : nextProject;
        broadcastToUiViews('project:updated', currentProject);
      }
      if (payload.platform === 'wechat-channels' && res.ok) {
        const latest = ensureProjectLoaded();
        const prev = latest.status['wechat-channels'] ?? createDefaultWebVideoStatus();
        const now = formatLocalTimestamp();
        const nextDraftId =
          typeof res.details?.draftId === 'string' && res.details.draftId.trim()
            ? res.details.draftId.trim()
            : null;
        const nextDraftEditUrl =
          typeof res.details?.draftEditUrl === 'string' && res.details.draftEditUrl.trim()
            ? res.details.draftEditUrl.trim()
            : null;
        // 当前保存拿不到身份凭据时必须清空上一稿凭据，严禁沿用旧 draftId/draftEditUrl
        const nextProject: ProjectDocument = {
          ...latest,
          status: {
            ...latest.status,
            'wechat-channels': {
              ...prev,
              stage: 'draft_save_requested',
              draftSupported: true,
              draftSaveRequestedAt: now,
              draftTextVerifiedAt: null,
              draftId: nextDraftId,
              draftEditUrl: nextDraftEditUrl,
              mediaVerified: false,
              savedContent:
                (res.details?.savedContent as typeof prev.savedContent) ?? prev.savedContent ?? null,
              fillSummary: res.message,
              lastError: null
            }
          }
        };
        const saved = saveProjectPreservingWechatReceipt(nextProject);
        currentProject = saved.ok ? saved.project : nextProject;
        broadcastToUiViews('project:updated', currentProject);
      }
      await refreshPlatformStatusOnce(payload.platform);
      return res;
    }
  );

  ipcMain.handle(
    'adapter:verify-reopened',
    async (_event, payload: { platform: PlatformId; draft: PlatformDraft; images: ImageAsset[] }) => {
      if (payload.platform === 'youtube') {
        return { ok: false, platform: 'youtube', status: 'unsupported', message: 'YouTube 请在 YouTube Studio 核对私密状态。' };
      }
      if (payload.platform === 'tiktok') {
        return { ok: false, platform: 'tiktok', status: 'unsupported', message: 'TikTok 请在视频卡片点击「查询收件箱状态」核对 SEND_TO_USER_INBOX。' };
      }
      const runtime = platforms.get(payload.platform);
      if (!runtime || runtime.view.webContents.isDestroyed()) {
        return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
      }
      const curProj = ensureProjectLoaded();
      const res =
        payload.platform === 'xhs'
          ? await (() => {
              const expectedCreationType = inferXhsDeliveryMode(curProj, payload.draft);
              const savedReceiptCreationType = inferXhsSavedReceiptMode(curProj.status);
              const sameModeReceipt = Boolean(
                savedReceiptCreationType && savedReceiptCreationType === expectedCreationType
              );
              return verifyXhsReopenedDraft(runtime.view.webContents, payload.draft, curProj.material.images, {
                creationType: expectedCreationType,
                savedReceiptCreationType: sameModeReceipt ? savedReceiptCreationType : undefined,
                draftId: sameModeReceipt ? curProj.status.xhsDraftId : null,
                draftEditUrl: sameModeReceipt ? curProj.status.xhsSavedDraftUrl : null,
                imageSources: sameModeReceipt ? curProj.status.xhsSavedImageSources : undefined
              });
            })()
          : payload.platform === 'csdn'
            ? await verifyCsdnReopenedDraft(runtime.view.webContents, payload.draft, payload.images, {
                draftEditUrl: curProj.status.csdnDraftUrl,
                imageSources: curProj.status.csdnSavedImageSources
              })
            : payload.platform === 'douyin'
              ? payload.draft.videoAssetId
                ? await verifyDouyinReopenedDraft(runtime.native ?? runtime.view.webContents, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                : { ok: false, platform: 'douyin', status: 'draft_unsupported', message: '抖音文章和图文没有草稿回执，请在右页核对文字或图片。' } as AdapterResult
              : payload.platform === 'kuaishou'
                ? await verifyKuaishouReopenedDraft(runtime.view.webContents, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                : payload.platform === 'bilibili'
                  ? await verifyBilibiliReopenedDraft(runtime.view.webContents, payload.draft, resolveVideoDraftMedia(curProj, payload.draft))
                  : payload.platform === 'juejin'
                    ? await verifyJuejinReopenedDraft(runtime.view.webContents, payload.draft, {
                        draftId: curProj.status.juejin?.draftId ?? null,
                        draftEditUrl: curProj.status.juejin?.draftEditUrl ?? null,
                        saveToken: articleSaveTokens.get('juejin') ?? null
                      })
                    : payload.platform === 'zhihu'
                      ? await verifyZhihuReopenedDraft(runtime.view.webContents, payload.draft, {
                          draftId: curProj.status.zhihu?.draftId ?? null,
                          draftEditUrl: curProj.status.zhihu?.draftEditUrl ?? null,
                          saveToken: articleSaveTokens.get('zhihu') ?? null
                        })
                      : await verifyWechatChannelsReopenedDraft(
                          runtime.native ?? runtime.view.webContents,
                          payload.draft,
                          resolveVideoDraftMedia(curProj, payload.draft),
                          curProj.status['wechat-channels']
                        );
      if ((payload.platform === 'juejin' || payload.platform === 'zhihu') && res.ok) {
        const latest = ensureProjectLoaded();
        const prev = latest.status[payload.platform] ?? createDefaultWebArticleStatus();
        const now = formatLocalTimestamp();
        const nextProject: ProjectDocument = {
          ...latest,
          status: {
            ...latest.status,
            [payload.platform]: {
              ...prev,
              stage: 'draft_verified',
              draftVerifiedAt: now,
              draftId:
                typeof res.details?.draftId === 'string' && res.details.draftId.trim()
                  ? res.details.draftId.trim()
                  : prev.draftId,
              draftEditUrl:
                typeof res.details?.draftEditUrl === 'string' && res.details.draftEditUrl.trim()
                  ? res.details.draftEditUrl.trim()
                  : prev.draftEditUrl,
              fillSummary: res.message,
              lastError: null
            }
          }
        };
        const saved = saveProjectPreservingWechatReceipt(nextProject);
        currentProject = saved.ok ? saved.project : nextProject;
        broadcastToUiViews('project:updated', currentProject);
      }
      if (payload.platform === 'wechat-channels' && res.ok) {
        const latest = ensureProjectLoaded();
        const prev = latest.status['wechat-channels'] ?? createDefaultWebVideoStatus();
        const now = formatLocalTimestamp();
        const nextProject: ProjectDocument = {
          ...latest,
          status: {
            ...latest.status,
            'wechat-channels': {
              ...prev,
              stage: 'draft_text_verified',
              draftTextVerifiedAt: now,
              draftId:
                typeof res.details?.draftId === 'string' && res.details.draftId.trim()
                  ? res.details.draftId.trim()
                  : prev.draftId ?? null,
              draftEditUrl:
                typeof res.details?.draftEditUrl === 'string' && res.details.draftEditUrl.trim()
                  ? res.details.draftEditUrl.trim()
                  : prev.draftEditUrl ?? null,
              mediaVerified: Boolean(res.details?.mediaVerified),
              fillSummary: res.message,
              lastError: null
            }
          }
        };
        const saved = saveProjectPreservingWechatReceipt(nextProject);
        currentProject = saved.ok ? saved.project : nextProject;
        broadcastToUiViews('project:updated', currentProject);
      }
      await refreshPlatformStatusOnce(payload.platform);
      return res;
    }
  );

  ipcMain.handle('adapter:probe-input-echo', async (_event, payload: { platform: PlatformId }) => {
    const runtime = platforms.get(payload.platform);
    if (!runtime || runtime.view.webContents.isDestroyed()) {
      return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
    }
    if (payload.platform === 'xhs') return probeXhsInputEcho(runtime.view.webContents);
    if (payload.platform === 'csdn') return probeCsdnInputEcho(runtime.view.webContents);
    if (payload.platform === 'douyin') return inspectDouyinPage(runtime.native ?? runtime.view.webContents);
    if (payload.platform === 'kuaishou') return inspectKuaishouPage(runtime.view.webContents);
    if (payload.platform === 'bilibili') return inspectBilibiliPage(runtime.view.webContents);
    if (payload.platform === 'juejin') return inspectJuejinPage(runtime.view.webContents);
    if (payload.platform === 'zhihu') return inspectZhihuPage(runtime.view.webContents);
    return inspectWechatChannelsPage(runtime.native ?? runtime.view.webContents);
  });

  ipcMain.handle('article:export-bundle', async (_event, payload: { platform: WebArticlePlatformId }) => {
    const target = payload?.platform;
    if (target !== 'juejin' && target !== 'zhihu') {
      return { ok: false, platform: 'juejin' as WebArticlePlatformId, message: '无效的文章平台 ID。' };
    }
    const cur = ensureProjectLoaded();
    const exportsDir = path.join(options.workspaceStoreDir, 'exports');
    const res = await exportArticlePublishBundle(target, cur.drafts[target], cur.material.images, exportsDir, resolveVideoDraftMedia(cur, cur.drafts[target]));
    if (res.ok && res.bundleDir) {
      const latest = ensureProjectLoaded();
      const prev = latest.status[target] ?? createDefaultWebArticleStatus();
      const saved = saveProjectPreservingWechatReceipt({
        ...latest,
        status: {
          ...latest.status,
          [target]: {
            ...prev,
            stage: prev.stage === 'idle' || prev.stage === 'failed' ? 'fallback_exported' : prev.stage,
            lastExportDir: res.bundleDir,
            fillSummary: res.message
          }
        }
      });
      if (saved.ok) {
        currentProject = saved.project;
        broadcastToUiViews('project:updated', currentProject);
      }
    }
    return res;
  });

  ipcMain.handle('video:export-bundle', async (_event, payload: { platform: VideoPlatformId }) => {
    if (!isVideoPlatformId(payload?.platform)) {
      return { ok: false, platform: 'douyin' as VideoPlatformId, message: '无效的视频平台 ID。' };
    }
    const curProj = ensureProjectLoaded();
    const draft = curProj.drafts[payload.platform];
    const media = resolveVideoDraftMedia(curProj, draft);
    const exportsDir = path.join(options.workspaceStoreDir, 'exports');
    const result = await exportVideoPublishBundle(payload.platform, draft, media, exportsDir);
    if (result.ok && result.bundleDir) {
      if (
        payload.platform === 'douyin' ||
        payload.platform === 'kuaishou' ||
        payload.platform === 'bilibili' ||
        payload.platform === 'wechat-channels'
      ) {
        const latestProj = ensureProjectLoaded();
        const prev = latestProj.status[payload.platform] ?? createDefaultWebVideoStatus();
        const nextProject: ProjectDocument = {
          ...latestProj,
          status: {
            ...latestProj.status,
            [payload.platform]: {
              ...prev,
              stage: prev.stage === 'draft_text_verified' || prev.stage === 'draft_save_requested'
                ? prev.stage
                : 'fallback_exported',
              lastExportDir: result.bundleDir
            }
          }
        };
        const saved = saveProjectPreservingWechatReceipt(nextProject);
        currentProject = saved.ok ? saved.project : nextProject;
        broadcastToUiViews('project:updated', currentProject);
      } else if (payload.platform === 'tiktok') {
        const latestProj = ensureProjectLoaded();
        const prev = latestProj.status.tiktok ?? createDefaultTikTokStatus();
        const nextProject: ProjectDocument = {
          ...latestProj,
          status: {
            ...latestProj.status,
            tiktok: {
              ...prev,
              lastExportDir: result.bundleDir,
              lastSummary: result.message
            }
          }
        };
        const saved = saveProjectPreservingWechatReceipt(nextProject);
        currentProject = saved.ok ? saved.project : nextProject;
        broadcastToUiViews('project:updated', currentProject);
      }
      shell.openPath(result.bundleDir).catch(() => null);
    }
    return result;
  });

  ipcMain.handle('video:open-official-page', async (_event, payload: { platform: VideoPlatformId }) => {
    if (!isVideoPlatformId(payload?.platform)) return false;
    await shell.openExternal(OFFICIAL_CREATOR_URLS[payload.platform]);
    return true;
  });

  ipcMain.handle('youtube:get-auth-status', () => youtubeService.getAuthStatus());

  ipcMain.handle('youtube:save-oauth-config', (_event, input: YouTubeOAuthConfigInput) =>
    youtubeService.saveOAuthConfig(input)
  );

  ipcMain.handle('youtube:start-oauth', async () => {
    const res = await youtubeService.startDesktopOAuth();
    if (res.ok) {
      const curProj = ensureProjectLoaded();
      const prevYt = curProj.status.youtube ?? createDefaultYouTubeStatus();
      const nextProj: ProjectDocument = {
        ...curProj,
        status: {
          ...curProj.status,
          youtube: {
            ...prevYt,
            channelId: res.status.channelId,
            channelTitle: res.status.channelTitle
          }
        }
      };
      const saved = saveProjectPreservingWechatReceipt(nextProj);
      currentProject = saved.ok ? saved.project : nextProj;
      broadcastToUiViews('project:updated', currentProject);
    }
    return res;
  });

  ipcMain.handle('youtube:disconnect', () => youtubeService.disconnect());

  const captureNativeVideoDelivery = async (platform: 'youtube' | 'tiktok') => {
    const archive = store.projectFilePath;
    const project = ensureProjectLoaded();
    const draft = project.drafts[platform];
    const media = resolveVideoDraftMedia(project, draft);
    const key = nativeVideoDeliveryKey(project, platform);
    const archiveStillOpen = () => store.projectFilePath === archive;
    const draftStillCurrent = () =>
      archiveStillOpen() && key === nativeVideoDeliveryKey(ensureProjectLoaded(), platform);
    if (!key) return null;
    const [videoContentHash, coverContentHash] = await Promise.all([
      hashNativeDeliveryFile(media.videoPath),
      platform === 'youtube' ? hashNativeDeliveryFile(media.coverPath) : Promise.resolve(null)
    ]);
    if (!videoContentHash || (platform === 'youtube' && media.coverPath && !coverContentHash) ||
        !draftStillCurrent()) return null;
    return {
      draft, media, project, archiveStillOpen, draftStillCurrent,
      binding: { draftDeliveryKey: key, videoTargetKey: platform === 'youtube' ? youtubeVideoTargetKey(project) : null,
        videoContentHash, coverContentHash },
      videoStillMatches: async () => draftStillCurrent() &&
        await hashNativeDeliveryFile(media.videoPath) === videoContentHash && draftStillCurrent()
    };
  };

  ipcMain.handle('youtube:upload-private', async (_event, payload: { confirmed: boolean; draftDeliveryKey?: string }) => {
    if (!payload?.confirmed) {
      return { ok: false, status: 'invalid_draft', message: '请先确认频道、标题和私密上传。' };
    }
    const context = await captureNativeVideoDelivery('youtube');
    if (!context || context.binding.draftDeliveryKey !== payload.draftDeliveryKey) {
      return { ok: false, status: 'invalid_draft', message: '稿件或素材已变化，或文件不可读取。请重新核对后上传。' };
    }
    const { draft, media, binding } = context;
    return youtubeService.uploadPrivateVideo({
      confirmed: true,
      draft,
      media,
      expectedCoverHash: binding.coverContentHash,
      canStart: context.draftStillCurrent,
      allowCoverUpload: context.videoStillMatches,
      onStatusUpdate: (status) => {
        if (!context.archiveStillOpen()) return;
        const latest = ensureProjectLoaded();
        const nextProject = { ...latest, status: { ...latest.status, youtube: { ...status, ...binding } } };
        const saved = saveProjectPreservingWechatReceipt(nextProject);
        currentProject = saved.ok ? saved.project : nextProject;
        broadcastToUiViews('project:updated', currentProject);
      }
    });
  });

  ipcMain.handle('youtube:retry-thumbnail', async () => {
    const initialStatus = ensureProjectLoaded().status.youtube;
    const targetKey = youtubeVideoTargetKey(ensureProjectLoaded());
    const rejected = { ok: false, status: 'invalid_draft' as const,
      message: '封面重试无法确认这条上传回执属于当前稿件和素材。请在 YouTube Studio 核对历史视频。' };
    if (!initialStatus?.videoId || !initialStatus.channelId || !targetKey ||
        initialStatus.videoTargetKey !== targetKey || !initialStatus.videoContentHash) return rejected;
    const context = await captureNativeVideoDelivery('youtube');
    if (!context?.binding.coverContentHash || context.binding.videoTargetKey !== targetKey ||
        context.binding.videoContentHash !== initialStatus.videoContentHash) return rejected;
    const sameReceipt = () => {
      if (!context.draftStillCurrent()) return false;
      const current = ensureProjectLoaded().status.youtube;
      return current?.videoId === initialStatus.videoId &&
        current.videoTargetKey === initialStatus.videoTargetKey &&
        current.videoContentHash === initialStatus.videoContentHash && current.channelId === initialStatus.channelId;
    };
    if (!sameReceipt()) return rejected;
    const result = await youtubeService.retryThumbnailForVideo({
      currentStatus: { ...initialStatus, thumbnailApplied: false },
      coverPath: context.media.coverPath,
      expectedCoverHash: context.binding.coverContentHash,
      allowCoverUpload: async () => await context.videoStillMatches() && sameReceipt(),
      onStatusUpdate: (status) => {
        if (!sameReceipt()) return;
        const latest = ensureProjectLoaded();
        const nextProject = { ...latest, status: { ...latest.status, youtube: { ...status, ...context.binding } } };
        const saved = saveProjectPreservingWechatReceipt(nextProject);
        currentProject = saved.ok ? saved.project : nextProject;
        broadcastToUiViews('project:updated', currentProject);
      }
    });
    return context.draftStillCurrent() ? result : rejected;
  });

  // WeChat MP (公众号) draft bridge — desktop never holds AppID/AppSecret or access_token.
  function wechatImageMime(filePath: string): string | null {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.png') return 'image/png';
    if (ext === '.gif') return 'image/gif';
    if (ext === '.bmp') return 'image/bmp';
    return null;
  }

  function buildWechatDraftBridgeInput(
    project: ProjectDocument,
    req: WechatMpSaveDraftRequest
  ): WechatDraftSaveInput {
    const title = String(req.title ?? '').trim();
    if (!title) throw new Error('公众号草稿缺少标题');
    const body = typeof req.body === 'string' ? req.body : '';
    const images = project.material.images ?? [];
    const byId = new Map(images.map((asset) => [asset.id, asset]));

    const cover = byId.get(req.coverAssetId);
    if (!cover) throw new Error('封面素材不存在或已被移除，请重新选择封面图');

    const referenced = new Set<string>();
    const inlineRefs = new Set<string>();
    for (const match of body.matchAll(/!\[[^\]]*\]\(image:([^)\s]+)\)/g)) {
      inlineRefs.add(match[1]);
      referenced.add(match[1]);
    }
    for (const id of Array.isArray(req.bodyImageIds) ? req.bodyImageIds : []) {
      if (typeof id === 'string' && id.trim()) referenced.add(id.trim());
    }

    const baseDir = project.status.localFilePath
      ? path.dirname(project.status.localFilePath)
      : process.cwd();
    const bridgeImages = new Map<string, WechatDraftImage>();
    const appendToBody: string[] = [];
    const appendedBodyIds = new Set<string>();

    const addAsset = (id: string, role: 'body' | 'cover') => {
      const asset = byId.get(id);
      if (!asset) {
        throw new Error(`${role === 'cover' ? '封面' : '正文'}图片素材不存在：${id}`);
      }
      // 素材字节按 id 去重，但“是否补齐正文占位符”必须独立判断：
      // 同一张图既作封面又作正文图时，封面先登记字节，正文仍要补占位符。
      if (!bridgeImages.has(id)) {
        const absPath = path.isAbsolute(asset.path) ? asset.path : path.resolve(baseDir, asset.path);
        const mime = wechatImageMime(absPath);
        if (!mime) throw new Error(`图片格式不受支持（仅 jpg/png/gif/bmp）：${asset.name}`);
        let buffer: Buffer;
        try {
          buffer = fs.readFileSync(absPath);
        } catch {
          throw new Error(`无法读取图片文件：${asset.name}`);
        }
        if (buffer.byteLength === 0) throw new Error(`图片文件为空：${asset.name}`);
        bridgeImages.set(id, { id, mime, dataBase64: buffer.toString('base64') });
      }
      if (role === 'body' && !inlineRefs.has(id) && !appendedBodyIds.has(id)) {
        const alt = String(asset.name ?? '正文图片').replace(/[[\]]/g, '').slice(0, 60);
        appendToBody.push(`![${alt}](image:${id})`);
        appendedBodyIds.add(id);
      }
    };

    addAsset(cover.id, 'cover');
    for (const id of referenced) addAsset(id, 'body');

    const markdown = appendToBody.length > 0 ? `${body}\n\n${appendToBody.join('\n\n')}` : body;
    return {
      ...(typeof req.mediaId === 'string' && req.mediaId.trim() ? { mediaId: req.mediaId.trim() } : {}),
      title,
      markdown,
      coverImageId: cover.id,
      images: [...bridgeImages.values()]
    };
  }

  wechatSession = createWechatMpSessionController({
    getStoreArchivePath: () => store.projectFilePath,
    getCurrentProject: () => ensureProjectLoaded(),
    setCurrentProject: (nextProj) => {
      currentProject = nextProj;
    },
    saveProjectToDisk: (nextProj, revisionReason, revisionPlatform) =>
      store.saveProject(nextProj, revisionReason, revisionPlatform),
    broadcastProjectUpdated: (nextProj) => {
      broadcastToUiViews('project:updated', nextProj);
    },
    wechatBridge,
    buildBridgeInput: buildWechatDraftBridgeInput
  });

  ipcMain.handle('wechat-mp:get-auth-status', async (): Promise<WechatMpAuthStatusView> => {
    return wechatBridge.getStatus();
  });

  ipcMain.handle(
    'wechat-mp:save-config',
    async (
      _event,
      input: WechatMpConfigInput
    ): Promise<{ ok: boolean; status: WechatMpAuthStatusView; error?: string }> => {
      try {
        const status = await wechatBridge.saveConfig(input);
        broadcastToUiViews('wechat-mp:auth-changed', status);
        return { ok: true, status };
      } catch (err) {
        const status = await wechatBridge.getStatus();
        broadcastToUiViews('wechat-mp:auth-changed', status);
        return { ok: false, status, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle(
    'wechat-mp:disconnect',
    async (): Promise<{ ok: boolean; status: WechatMpAuthStatusView }> => {
      const status = await wechatBridge.disconnect();
      broadcastToUiViews('wechat-mp:auth-changed', status);
      return { ok: true, status };
    }
  );

  ipcMain.handle('wechat-mp:probe-status', async (event) => {
    if (event.sender !== uiView?.webContents || event.senderFrame !== event.sender.mainFrame) return wechatBridge.getStatus();
    const status = await wechatBridge.probeStatus();
    broadcastToUiViews('wechat-mp:auth-changed', status);
    return status;
  });

  ipcMain.handle('wechat-mp:resolve-create', async (event, mediaId?: unknown) => {
    const pending = () => ({ stage: 'saved_pending_verify' as const, pendingVerification: true, message: '未解除新建锁定。' });
    if (event.sender !== uiView?.webContents || event.senderFrame !== event.sender.mainFrame ||
      !mainWindow || mainWindow.isDestroyed() || (mediaId !== undefined && typeof mediaId !== 'string')) return pending();
    const archivePath = store.projectFilePath;
    const marker = ensureProjectLoaded().status.wechatMp?.firstCreatePendingAt;
    if (!marker) return pending();
    const replayMessage = mediaId === undefined ? '确认官方草稿箱里没有刚才新建的草稿？'
      : '确认已在官方草稿箱核对并找到这一条草稿？';
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: ['取消', mediaId === undefined ? '确认未创建' : '确认核对并绑定'],
      defaultId: 0, cancelId: 0, message: replayMessage,
      detail: mediaId === undefined ? '如果稿件已在官方草稿箱，解除后再次新建会产生重复草稿。' : '稿窗将回读这个 ID 核对标题，不会上传或发布。'
    });
    if (response !== 1 || store.projectFilePath !== archivePath || ensureProjectLoaded().status.wechatMp?.firstCreatePendingAt !== marker) return pending();
    return wechatSession!.resolveFirstCreate(typeof mediaId === 'string' ? mediaId : undefined);
  });

  ipcMain.handle('wechat-mp:save-draft', async (_event, req: WechatMpSaveDraftRequest) => {
    return wechatSession!.saveDraft(req);
  });

  ipcMain.handle('wechat-mp:get-draft', async (_event, mediaId: string) => {
    return wechatSession!.getDraft(mediaId);
  });

  ipcMain.handle('wechat-mp:open-official-page', async () => {
    await shell.openExternal(WECHAT_MP_HOME_URL);
    return true;
  });

  ipcMain.handle('devto:get-auth-status', async (): Promise<DevtoAuthStatusView> => {
    return devtoService.getStatus();
  });

  ipcMain.handle(
    'devto:save-config',
    async (
      _event,
      input: DevtoConfigInput
    ): Promise<{ ok: boolean; status: DevtoAuthStatusView; error?: string }> => {
      try {
        const status = await devtoService.saveConfig(input);
        const cur = ensureProjectLoaded();
        const prevDevto = cur.status.devto ?? createDefaultDevtoStatus();
        if (prevDevto.stage === 'idle' || prevDevto.stage === 'failed') {
          const saved = saveProjectPreservingWechatReceipt({
            ...cur,
            status: {
              ...cur.status,
              devto: {
                ...prevDevto,
                stage: 'configured',
                lastError: null
              }
            }
          });
          if (saved.ok) {
            currentProject = saved.project;
            broadcastToUiViews('project:updated', currentProject);
          }
        }
        broadcastToUiViews('devto:auth-changed', status);
        return { ok: true, status };
      } catch (err) {
        const status = await devtoService.getStatus();
        broadcastToUiViews('devto:auth-changed', status);
        return { ok: false, status, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle(
    'devto:disconnect',
    async (): Promise<{ ok: boolean; status: DevtoAuthStatusView }> => {
      const status = await devtoService.disconnect();
      broadcastToUiViews('devto:auth-changed', status);
      return { ok: true, status };
    }
  );

  ipcMain.handle('devto:save-draft', async (_event, req: DevtoSaveDraftRequest) => {
    const startArchivePath = store.projectFilePath;
    const initialProj = ensureProjectLoaded();
    const initialDevto = initialProj.status.devto ?? createDefaultDevtoStatus();
    const effectiveArticleId =
      typeof req.articleId === 'number' && Number.isInteger(req.articleId) && req.articleId > 0
        ? req.articleId
        : initialDevto.articleId;
    const shouldPrecheckUnpublished =
      effectiveArticleId === null &&
      (req.checkUnpublishedBeforeCreate === true || initialDevto.pendingVerification);

    const res = await devtoService.saveUnpublishedDraft({
      ...req,
      articleId: effectiveArticleId,
      checkUnpublishedBeforeCreate: shouldPrecheckUnpublished
    });

    if (store.projectFilePath === startArchivePath) {
      const latest = ensureProjectLoaded();
      const prevDevto = latest.status.devto ?? createDefaultDevtoStatus();
      const now = formatLocalTimestamp();
      const nextArticleId = res.articleId ?? prevDevto.articleId;
      const nextDevto = {
        ...prevDevto,
        stage: res.stage,
        articleId: nextArticleId,
        articleUrl: res.articleUrl ?? prevDevto.articleUrl,
        published: false as const,
        titleSnapshot: req.title,
        bodyHash: hashDevtoContent(req.title, req.bodyMarkdown),
        lastSavedAt: res.ok || res.articleId ? now : prevDevto.lastSavedAt,
        lastVerifiedAt: res.verified ? now : prevDevto.lastVerifiedAt,
        lastError: res.ok ? null : res.message,
        lastSummary: res.message,
        pendingVerification: res.pendingVerification
      };
      const saved = saveProjectPreservingWechatReceipt({
        ...latest,
        status: {
          ...latest.status,
          devto: nextDevto
        }
      });
      if (saved.ok) {
        currentProject = saved.project;
        broadcastToUiViews('project:updated', currentProject);
      } else {
        currentProject = {
          ...latest,
          status: { ...latest.status, devto: nextDevto }
        };
        broadcastToUiViews('project:updated', currentProject);
        res.warning = `远端草稿状态已保留在本次会话（ID ${nextArticleId ?? '无'}），但写入本地项目失败：${saved.error || '未知错误'}`;
      }
      const nextAuth = await devtoService.getStatus();
      broadcastToUiViews('devto:auth-changed', nextAuth);
    }
    return res;
  });

  ipcMain.handle('devto:verify-draft', async () => {
    const startArchivePath = store.projectFilePath;
    const proj = ensureProjectLoaded();
    const prevDevto = proj.status.devto ?? createDefaultDevtoStatus();
    const draft = proj.drafts.devto;
    if (!prevDevto.articleId) {
      return {
        ok: false,
        stage: prevDevto.stage,
        articleId: null,
        articleUrl: null,
        published: false as const,
        verified: false,
        pendingVerification: prevDevto.pendingVerification,
        message: '尚未记录 DEV 草稿 ID，请先存入未发布草稿后再核对未发布列表。',
        errorCode: 'MISSING_ARTICLE_ID'
      };
    }
    const res = await devtoService.verifyUnpublishedDraft({
      articleId: prevDevto.articleId,
      title: draft.title,
      bodyMarkdown: draft.body,
      tags: draft.topics,
      canonicalUrl: draft.canonicalUrl,
      coverImageUrl: draft.coverImageUrl
    });
    if (store.projectFilePath === startArchivePath) {
      const latest = ensureProjectLoaded();
      const curDevto = latest.status.devto ?? createDefaultDevtoStatus();
      const now = formatLocalTimestamp();
      const nextDevto = {
        ...curDevto,
        stage: res.stage,
        articleUrl: res.articleUrl ?? curDevto.articleUrl,
        published: false as const,
        lastVerifiedAt: res.verified ? now : curDevto.lastVerifiedAt,
        lastError: res.verified ? null : res.message,
        lastSummary: res.message,
        pendingVerification: res.pendingVerification
      };
      const saved = saveProjectPreservingWechatReceipt({
        ...latest,
        status: {
          ...latest.status,
          devto: nextDevto
        }
      });
      if (saved.ok) {
        currentProject = saved.project;
        broadcastToUiViews('project:updated', currentProject);
      }
    }
    return res;
  });

  ipcMain.handle('devto:export-bundle', async () => {
    const cur = ensureProjectLoaded();
    const exportsDir = path.join(options.workspaceStoreDir, 'exports');
    const res = await exportDevtoPublishBundle(cur.drafts.devto, cur.material.images, exportsDir);
    if (res.ok && res.bundleDir) {
      const latest = ensureProjectLoaded();
      const prevDevto = latest.status.devto ?? createDefaultDevtoStatus();
      const saved = saveProjectPreservingWechatReceipt({
        ...latest,
        status: {
          ...latest.status,
          devto: {
            ...prevDevto,
            lastExportDir: res.bundleDir,
            lastSummary: res.message
          }
        }
      });
      if (saved.ok) {
        currentProject = saved.project;
        broadcastToUiViews('project:updated', currentProject);
      }
    }
    return res;
  });

  ipcMain.handle('devto:open-official-page', async () => {
    await shell.openExternal(DEVTO_HOME_URL);
    return true;
  });

  // TikTok Content Posting Upload API (video.upload -> inbox only, via configurable bridge)
  ipcMain.handle('tiktok:get-auth-status', async (): Promise<TikTokAuthStatusView> => {
    return tiktokService.getStatus();
  });

  ipcMain.handle(
    'tiktok:save-bridge-config',
    async (
      _event,
      input: TikTokBridgeConfigInput
    ): Promise<{ ok: boolean; status: TikTokAuthStatusView; error?: string }> => {
      try {
        const status = await tiktokService.saveConfig(input);
        const cur = ensureProjectLoaded();
        const prev = cur.status.tiktok ?? createDefaultTikTokStatus();
        if (prev.stage === 'idle' || prev.stage === 'failed') {
          const saved = saveProjectPreservingWechatReceipt({
            ...cur,
            status: {
              ...cur.status,
              tiktok: {
                ...prev,
                stage: status.authorized ? 'authorized' : 'configured',
                lastError: null
              }
            }
          });
          if (saved.ok) {
            currentProject = saved.project;
            broadcastToUiViews('project:updated', currentProject);
          }
        }
        broadcastToUiViews('tiktok:auth-changed', status);
        return { ok: true, status };
      } catch (err) {
        const status = await tiktokService.getStatus();
        broadcastToUiViews('tiktok:auth-changed', status);
        return { ok: false, status, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  ipcMain.handle('tiktok:start-oauth', async () => {
    const res = await tiktokService.startOAuth();
    if (res.ok && res.status.authorized) {
      const latest = ensureProjectLoaded();
      const prev = latest.status.tiktok ?? createDefaultTikTokStatus();
      if (prev.stage === 'idle' || prev.stage === 'configured' || prev.stage === 'failed') {
        const saved = saveProjectPreservingWechatReceipt({
          ...latest,
          status: {
            ...latest.status,
            tiktok: {
              ...prev,
              stage: 'authorized',
              lastError: null,
              lastSummary: res.message
            }
          }
        });
        if (saved.ok) {
          currentProject = saved.project;
          broadcastToUiViews('project:updated', currentProject);
        }
      }
    }
    return res;
  });

  ipcMain.handle('tiktok:complete-oauth-paste', async (_event, pastedRedirectUrl: string) => {
    const res = await tiktokService.completeOAuthPaste(pastedRedirectUrl);
    if (res.ok && res.status.authorized) {
      const latest = ensureProjectLoaded();
      const prev = latest.status.tiktok ?? createDefaultTikTokStatus();
      if (prev.stage === 'idle' || prev.stage === 'configured' || prev.stage === 'failed') {
        const saved = saveProjectPreservingWechatReceipt({
          ...latest,
          status: {
            ...latest.status,
            tiktok: {
              ...prev,
              stage: 'authorized',
              lastError: null,
              lastSummary: res.message
            }
          }
        });
        if (saved.ok) {
          currentProject = saved.project;
          broadcastToUiViews('project:updated', currentProject);
        }
      }
    }
    return res;
  });

  ipcMain.handle(
    'tiktok:disconnect',
    async (): Promise<{ ok: boolean; status: TikTokAuthStatusView }> => {
      const status = await tiktokService.disconnect();
      broadcastToUiViews('tiktok:auth-changed', status);
      return { ok: true, status };
    }
  );

  ipcMain.handle('tiktok:upload-inbox', async (_event, payload: { confirmed: boolean; draftDeliveryKey?: string }) => {
    const reject = (errorCode: string, message: string): TikTokUploadResponse => ({
      ok: false, stage: 'failed', publishId: null, uploadStatus: null, deliveredToInbox: false, message, errorCode
    });
    if (!payload?.confirmed) {
      return reject('CONFIRMATION_REQUIRED', '需作者在确认弹窗点击确认后才会把视频上传至 TikTok 收件箱。');
    }
    if (!resolveVideoDraftMedia(ensureProjectLoaded(), ensureProjectLoaded().drafts.tiktok).videoPath) {
      return reject('MISSING_VIDEO', '请先在 TikTok 卡片绑定本地视频文件，再上传至 TikTok 收件箱。');
    }
    const context = await captureNativeVideoDelivery('tiktok');
    if (!context?.media.videoPath || context.binding.draftDeliveryKey !== payload.draftDeliveryKey) {
      return reject('DRAFT_CHANGED', '稿件确认后素材已变化，或未找到本地视频。请重新核对再上传。');
    }
    const { media, binding } = context;
    const original = ensureProjectLoaded().status.tiktok ?? createDefaultTikTokStatus();
    const matching = nativeVideoReceiptMatches(binding.draftDeliveryKey, original) &&
      original.videoContentHash === binding.videoContentHash;
    if (!matching && original.publishId && original.videoAssetId === media.videoAssetId &&
        (!original.draftDeliveryKey || original.draftDeliveryKey === binding.draftDeliveryKey) &&
        ['uploading', 'processing_inbox', 'timeout_pending_status'].includes(original.stage)) {
      return reject('HISTORICAL_UPLOAD_PENDING', '这条历史任务的素材无法核实，未重复提交。请先在 TikTok 核对原任务。');
    }

    let currentOperationId = original.publishId;
    const res = await tiktokService.uploadToInbox({
      videoPath: context.media.videoPath,
      videoAssetId: media.videoAssetId,
      existingStatus: matching ? original : null,
      contentFingerprint: binding.videoContentHash,
      canStart: context.draftStillCurrent,
      onPersistPublishId: ({ publishId, videoAssetId, videoFileFingerprint }) => {
        if (!context.archiveStillOpen()) throw new Error('当前项目已切换，未继续上传分块。');
        const latest = ensureProjectLoaded();
        const prev = latest.status.tiktok ?? createDefaultTikTokStatus();
        currentOperationId = publishId;
        const nextTikTok = {
          ...createDefaultTikTokStatus(), ...binding,
          ...{ lastExportDir: prev.lastExportDir },
          stage: 'uploading' as const, publishId, uploadStatus: 'PROCESSING_UPLOAD',
          videoAssetId, videoFileFingerprint, uploadedAt: formatLocalTimestamp(),
          lastSummary: `已取得任务编号（${publishId}），等待 TikTok 收件箱回执。`
        };
        const next = { ...latest, status: { ...latest.status, tiktok: nextTikTok } };
        const saved = saveProjectPreservingWechatReceipt(next);
        currentProject = saved.ok ? saved.project : next;
        broadcastToUiViews('project:updated', currentProject);
        if (!saved.ok) throw new Error('TikTok 任务编号尚未保存到本地，已暂停上传以防重复。');
        if (!context.draftStillCurrent()) throw new Error('稿件已变化，未继续上传分块；已保留原任务编号。');
      }
    }).catch((err) => reject('UPLOAD_INTERRUPTED', err instanceof Error ? err.message : '上传中断。'));

    if (context.archiveStillOpen() && res.publishId && res.errorCode !== 'UPLOAD_IN_PROGRESS') {
      const latest = ensureProjectLoaded();
      const prev = latest.status.tiktok ?? createDefaultTikTokStatus();
      if (prev.publishId === currentOperationId && res.publishId === currentOperationId) {
        const now = formatLocalTimestamp();
        const delivered = res.deliveredToInbox && res.uploadStatus === 'SEND_TO_USER_INBOX';
        const nextTikTok = {
          ...prev, ...binding,
          stage: delivered ? ('sent_to_inbox' as const) : res.stage === 'sent_to_inbox' ? ('processing_inbox' as const) : res.stage,
          publishId: res.publishId, uploadStatus: res.uploadStatus ?? prev.uploadStatus,
          videoAssetId: media.videoAssetId, uploadedAt: prev.uploadedAt ?? now,
          inboxDeliveredAt: delivered ? now : prev.inboxDeliveredAt,
          failReason: res.failReason ?? (delivered ? null : prev.failReason),
          lastError: res.ok ? null : res.message, lastSummary: res.message
        };
        const next = { ...latest, status: { ...latest.status, tiktok: nextTikTok } };
        const saved = saveProjectPreservingWechatReceipt(next);
        currentProject = saved.ok ? saved.project : next;
        broadcastToUiViews('project:updated', currentProject);
      }
    }
    return context.draftStillCurrent() ? res : reject('DRAFT_CHANGED', '原任务结果只对应旧视频；当前选择尚未上传。');
  });

  ipcMain.handle('tiktok:check-status', async () => {
    const previous = ensureProjectLoaded().status.tiktok;
    const historical = {
      ok: false, stage: 'failed' as const, publishId: null, uploadStatus: null, deliveredToInbox: false,
      message: '无法确认原任务属于当前视频，未将旧回执用于当前稿件。请在 TikTok 核对选中的视频。',
      errorCode: 'DRAFT_CHANGED'
    };
    if (!previous?.publishId) return { ...historical, errorCode: 'MISSING_PUBLISH_ID', message: '尚未记录 TikTok 上传任务编号。' };
    const context = await captureNativeVideoDelivery('tiktok');
    if (!context || !nativeVideoReceiptMatches(context.binding.draftDeliveryKey, previous) ||
        context.binding.videoContentHash !== previous.videoContentHash) return historical;
    const id = previous.publishId;
    const sameTask = () => {
      if (!context.draftStillCurrent()) return false;
      const status = ensureProjectLoaded().status.tiktok;
      return status?.publishId === id && nativeVideoReceiptMatches(context.binding.draftDeliveryKey, status) &&
        status.videoContentHash === context.binding.videoContentHash;
    };
    if (!sameTask()) return historical;
    const res = await tiktokService.checkStatus(id);
    if (!sameTask()) return historical;
    const latest = ensureProjectLoaded();
    const cur = latest.status.tiktok ?? createDefaultTikTokStatus();
    const delivered = res.deliveredToInbox && res.uploadStatus === 'SEND_TO_USER_INBOX';
    const nextTikTok = {
      ...cur,
      stage: delivered ? ('sent_to_inbox' as const) : res.stage === 'sent_to_inbox' ? ('processing_inbox' as const) : res.stage,
      publishId: id, uploadStatus: res.uploadStatus ?? cur.uploadStatus,
      inboxDeliveredAt: delivered ? formatLocalTimestamp() : cur.inboxDeliveredAt,
      failReason: res.failReason ?? (delivered ? null : cur.failReason),
      lastError: res.ok ? null : res.message, lastSummary: res.message
    };
    const next = { ...latest, status: { ...latest.status, tiktok: nextTikTok } };
    const saved = saveProjectPreservingWechatReceipt(next);
    currentProject = saved.ok ? saved.project : next;
    broadcastToUiViews('project:updated', currentProject);
    return res;
  });

  ipcMain.handle('tiktok:open-studio', async () => {
    await shell.openExternal(TIKTOK_STUDIO_URL);
    return true;
  });

  ipcMain.handle('util:open-external', async (_event, rawUrl: string) => {
    if (typeof rawUrl !== 'string') return false;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      await shell.openExternal(parsed.toString());
      return true;
    } catch {
      return false;
    }
  });

  // Utilities, Native Chinese Menu Popup & Recording
  const sendMenuCommand = (cmd: AppMenuCommand) => {
    broadcastToUiViews('app:menu-command', cmd);
  };

  ipcMain.on(
    'app:popup-menu',
    (_event, payload: { menuId: TitleMenuId; x: number; y: number; isRecording?: boolean }) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const { menuId, x, y, isRecording } = payload || {};
      let template: MenuItemConstructorOptions[] = [];

      if (menuId === 'file') {
        template = [
          { label: '导入产品发布说明...', click: () => sendMenuCommand('import-note') },
          { label: '导入配图 / 截图...', click: () => sendMenuCommand('import-images') },
          { label: '加载内置示例素材', click: () => sendMenuCommand('load-demo') },
          { type: 'separator' },
          { label: '保存本地版本', click: () => sendMenuCommand('save-project') },
          { label: '打开浏览器配置目录', click: () => sendMenuCommand('open-data-dir') },
          { label: '打开演示录屏目录', click: () => sendMenuCommand('open-recordings-dir') },
          { type: 'separator' },
          { label: '退出稿窗', click: () => app.quit() }
        ];
      } else if (menuId === 'edit') {
        template = [
          { label: '撤销', role: 'undo' },
          { label: '重做', role: 'redo' },
          { type: 'separator' },
          { label: '剪切', role: 'cut' },
          { label: '复制', role: 'copy' },
          { label: '粘贴', role: 'paste' },
          { label: '全选', role: 'selectAll' },
          { type: 'separator' },
          {
            label: isRecording ? '停止录制演示视频' : '开始录制演示视频',
            click: () => sendMenuCommand('toggle-recording')
          }
        ];
      } else if (menuId === 'view') {
        template = [
          { label: '新手引导', click: openOnboardingWindow },
          { type: 'separator' },
          { label: '折叠 / 展开左侧工作台', click: () => sendMenuCommand('toggle-sidebar') },
          {
            label: creatorPanelOpen ? '收起底部 AI 创作面板 (Ctrl+J)' : '展开底部 AI 创作面板 (Ctrl+J)',
            click: () => setCreatorPanelOpen(!creatorPanelOpen)
          },
          { label: '重置画布视角 (100%)', click: () => sendMenuCommand('reset-camera') },
          { type: 'separator' },
          { label: '切换到「素材导入」', click: () => sendMenuCommand('tab-material') },
          { label: '切换到「稿件与交付」', click: () => sendMenuCommand('tab-draft') },
          { label: '切换到「设置与自检」', click: () => sendMenuCommand('tab-settings') },
          { type: 'separator' },
          {
            label: '浅色主题',
            type: 'radio',
            checked: currentTheme === 'light',
            click: () => {
              applyWindowTheme('light');
              sendMenuCommand('theme-light');
            }
          },
          {
            label: '深色主题',
            type: 'radio',
            checked: currentTheme === 'dark',
            click: () => {
              applyWindowTheme('dark');
              sendMenuCommand('theme-dark');
            }
          },
          { type: 'separator' },
          {
            label: mainWindow.isFullScreen() ? '退出全屏' : '进入全屏',
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.setFullScreen(!mainWindow.isFullScreen());
              }
            }
          },
          {
            label: '开发者工具（工作台）',
            click: () => {
              if (uiView && !uiView.webContents.isDestroyed()) {
                uiView.webContents.toggleDevTools();
              }
            }
          }
        ];
      } else if (menuId === 'platform') {
        template = [
          {
            label: '只读检查 CSDN / 抖音编辑页',
            click: () => {
              const csdn = platforms.get('csdn');
              const douyin = platforms.get('douyin');
              void captureEditorCards(app.getPath('temp'), {
                csdn: canRefreshPlatformCard('csdn', csdn) ? csdn.view.webContents : undefined,
                douyin: canRefreshPlatformCard('douyin', douyin) ? douyin.native ?? douyin.view.webContents : undefined
              }, editorFillDiagnostics).then(
                () => dialog.showMessageBox({ message: '检查记录已存本机', detail: '只记录输入框类型、数量和失败阶段，不会写入网页或读取稿件正文。' }),
                () => dialog.showMessageBox({ type: 'error', message: '无法保存本机检查记录', detail: '没有操作网页。' })
              );
            }
          },
          {
            label: '刷新平台页面',
            submenu: [
              { label: '刷新小红书页面', enabled: canRefreshPlatformCard('xhs'), click: () => sendMenuCommand('reload-xhs') },
              { label: '刷新 CSDN 页面', enabled: canRefreshPlatformCard('csdn'), click: () => sendMenuCommand('reload-csdn') },
              { label: '刷新抖音页面', enabled: canRefreshPlatformCard('douyin'), click: () => sendMenuCommand('reload-douyin') },
              { label: '刷新快手页面', enabled: canRefreshPlatformCard('kuaishou'), click: () => sendMenuCommand('reload-kuaishou') },
              { label: '刷新哔哩哔哩页面', enabled: canRefreshPlatformCard('bilibili'), click: () => sendMenuCommand('reload-bilibili') },
              { label: '刷新视频号页面', enabled: canRefreshPlatformCard('wechat-channels'), click: () => sendMenuCommand('reload-wechat-channels') },
              { label: '刷新稀土掘金页面', enabled: canRefreshPlatformCard('juejin'), click: () => sendMenuCommand('reload-juejin') },
              { label: '刷新知乎专栏页面', enabled: canRefreshPlatformCard('zhihu'), click: () => sendMenuCommand('reload-zhihu') }
            ]
          },
          ...(photoQaEnabled ? [{
            label: '单次测试：抖音图文（只用合成图）',
            enabled: !photoQaLatch.used,
            click: () => {
              void dialog.showMessageBox({ type: 'warning',
                message: '只测试当前空白抖音图文上传页？',
                detail: '将上传一张新生成的纯色图，并填入合成测试文字。不读本地草稿，不存稿，不发布。',
                buttons: ['取消', '执行一次'], defaultId: 0, cancelId: 0
              }).then(async ({ response }) => {
                if (response !== 1) return;
                if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
                  mainWindow.focus();
                }
                // TaskDialog closes before Windows always restores keyboard focus.
                // Wait for the normal focus event, but preserve the foreground gate.
                for (let i = 0; i < 12 && !mainWindow?.isFocused(); i++) {
                  await new Promise(resolve => setTimeout(resolve, 100));
                }
                return runDouyinPhotoQa({
                  enabled: photoQaEnabled, latch: photoQaLatch, temp: app.getPath('temp'),
                  lock: () => {
                    if (activePageWrites.has('douyin') || workflowWriting || workflowPreparing) return null;
                    activePageWrites.add('douyin');
                    return () => { activePageWrites.delete('douyin'); };
                  },
                  target: () => {
                    const rt = platforms.get('douyin');
                    const wc = rt?.native;
                    if (!rt || !wc) return null;
                    return { wc, key: rt.editorDocument.key, ready: () =>
                      Boolean(mainWindow?.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused()) &&
                      canRefreshPlatformCard('douyin', rt) && !manualShieldActive && !selectionShieldActive &&
                      !ctrlCameraActive && !shiftZoomActive && !activeNoteDrag };
                  },
                  testJpeg: () => nativeImage.createFromBitmap(Buffer.alloc(192 * 192 * 4).fill(Buffer.from('a06b34ff', 'hex')),
                    { width: 192, height: 192 }).toJPEG(88)
                }).then(result => dialog.showMessageBox({
                  message: result.attempted ? '单次抖音测试结束' : '未执行抖音测试',
                  detail: '阶段：' + result.stage + '。未存稿或发布；执行后可查看本机脱敏记录。'
                }));
              }).catch(() => undefined);
            }
          }] : []),
          { type: 'separator' },
          ...(() => {
            const openSet = new Set(ensureProjectLoaded().openPlatforms);
            const items: Array<{ id: PlatformId; label: string }> = [
              { id: 'xhs', label: '切换「小红书」创作卡片' },
              { id: 'csdn', label: '切换「CSDN」创作卡片' },
              { id: 'douyin', label: '切换「抖音」视频卡片' },
              { id: 'youtube', label: '切换「YouTube」视频卡片' },
              { id: 'kuaishou', label: '切换「快手」视频卡片' },
              { id: 'bilibili', label: '切换「哔哩哔哩」视频卡片' },
              { id: 'wechat-channels', label: '切换「视频号」视频卡片' },
              { id: 'wechat-mp', label: '切换「公众号」图文卡片' },
              { id: 'devto', label: '切换「DEV」图文卡片' },
              { id: 'juejin', label: '切换「稀土掘金」创作卡片' },
              { id: 'zhihu', label: '切换「知乎专栏」创作卡片' },
              { id: 'tiktok', label: '切换「TikTok」视频卡片' }
            ];
            return items.map((item) => ({
              label: item.label,
              type: 'checkbox' as const,
              checked: openSet.has(item.id),
              click: () => sendMenuCommand(`toggle-platform-${item.id}` as AppMenuCommand)
            }));
          })()
        ];
      } else if (menuId === 'undo') {
        // Explicit targets: opening a native menu transfers focus away from the editor.
        template = workspaceGeometry.cards
          .filter(card => isWebViewPlatform(card.platform) && !card.collapsed && card.visible)
          .sort((a, b) => b.zOrder - a.zOrder)
          .map(({ platform }) => ({
            label: '撤回 · ' + PLATFORM_DISPLAY_NAMES[platform],
            enabled: !workflowPreparing && !workflowWriting && !activePageWrites.has(platform) &&
              canRefreshPlatformCard(platform),
            click: () => sendMenuCommand(('undo-card-' + platform) as AppMenuCommand)
          }));
        if (!template.length) template = [{ label: '请先展开网页卡片', enabled: false }];
      } else if (menuId === 'window') {
      template = [
        { label: '最小化', click: () => mainWindow?.minimize() },
        {
          label: mainWindow.isMaximized() ? '还原窗口大小' : '最大化',
          click: () => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            if (mainWindow.isMaximized()) mainWindow.unmaximize();
            else mainWindow.maximize();
          }
        },
        { type: 'separator' },
        { label: '关闭窗口', click: () => mainWindow?.close() }
      ];
    }

    if (template.length === 0) return;
    const menu = Menu.buildFromTemplate(template);
    menu.popup({
      window: mainWindow,
      x: Math.max(0, Math.round(x || 0)),
      y: Math.max(0, Math.round(y || 36))
    });
  });

  ipcMain.handle('util:copy-text', (_event, text: string) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('util:open-path', async (_event, targetPath: string) => {
    if (!targetPath) return false;
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }
    const err = await shell.openPath(resolved);
    return !err;
  });

  ipcMain.handle('recording:get-source', () =>
    resolveWindowRecordingSource(mainWindow, options.recordingsDir)
  );

  ipcMain.handle('recording:save-file', (_event, payload: { fileName: string; buffer: Uint8Array }) =>
    saveRecordingFile(options.recordingsDir, payload.fileName, payload.buffer)
  );
}

function applyWindowTheme(theme: ThemeMode): void {
  currentTheme = theme;
  saveThemePref(theme);
  nativeTheme.themeSource = theme;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(theme === 'dark' ? '#121212' : '#F4F6F9');
    try {
      mainWindow.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: theme === 'dark' ? '#E5E5E7' : '#152947',
        height: 36
      });
    } catch {
      // setTitleBarOverlay is Windows/macOS specific
    }
  }
  applyDockGlassSurface(currentDockState);
  syncCreatorPanelGeometry(false);
}

function createCreatorPanelView(): WebContentsView {
  creatorPanelView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  creatorPanelView.setBackgroundColor('#00000000');
  creatorPanelView.setVisible(false);
  attachCtrlCameraListener(creatorPanelView.webContents);

  if (options.devServerUrl) {
    const sep = options.devServerUrl.includes('?') ? '&' : '?';
    creatorPanelView.webContents.loadURL(`${options.devServerUrl}${sep}view=creator`).catch(() => null);
  } else {
    creatorPanelView.webContents
      .loadFile(path.resolve(__dirname, '../../dist-renderer/index.html'), { query: { view: 'creator' } })
      .catch(() => null);
  }

  mainWindow!.contentView.addChildView(creatorPanelView);
  syncCreatorPanelGeometry(false);
  return creatorPanelView;
}

function createDockView(): WebContentsView {
  // Initialize dockBackdropView's blur layer BEFORE adding dockView so dockView always composites cleanly on top
  dockBackdropView = new View();
  try {
    dockBackdropView.setBackgroundColor(currentTheme === 'dark' ? DARK_PILL_BACKDROP : LIGHT_PILL_BACKDROP);
    dockBackdropView.setBackgroundBlur(PILL_BLUR);
    dockBackdropView.setBorderRadius(16);
  } catch {
    // Graceful fallback
  }
  dockBackdropView.setVisible(false);
  mainWindow!.contentView.addChildView(dockBackdropView);

  dockView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  // Set pure transparent background ONCE; never call setBackgroundBlur/setBorderRadius on dockView
  dockView.setBackgroundColor('#00000000');

  attachCtrlCameraListener(dockView.webContents);
  dockView.webContents.on('focus', () => {
    lastNonCreatorFocus = 'dock';
    broadcastCreatorPanelState(null);
  });

  if (options.devServerUrl) {
    const sep = options.devServerUrl.includes('?') ? '&' : '?';
    dockView.webContents.loadURL(`${options.devServerUrl}${sep}view=dock`).catch(() => null);
  } else {
    dockView.webContents
      .loadFile(path.resolve(__dirname, '../../dist-renderer/index.html'), { query: { view: 'dock' } })
      .catch(() => null);
  }

  mainWindow!.contentView.addChildView(dockView);
  animateDockToState('hidden', true);
  return dockView;
}

// Only sample the first-party canvas renderer. Nothing is captured from the desktop or websites,
// and only an irreversibly coarse copy leaves the main process. The guide always occludes sharp input.
function trackOnboardingBackdrop(guide: BrowserWindow, parent: BaseWindow): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let inFlight = false;
  let invalidated = 0;
  let throttle: { contents: WebContentsView['webContents']; before: boolean } | undefined;
  function releaseThrottle() {
    if (throttle && !throttle.contents.isDestroyed()) throttle.contents.setBackgroundThrottling(throttle.before);
    throttle = undefined;
  }
  const schedule = (delay: number) => {
    clearTimeout(timer);
    if (!closed) timer = setTimeout(() => { void paint(); }, delay);
  };
  const invalidate = () => { invalidated++; schedule(25); };
  async function showFrame(frame: { src: string; left: number; top: number; width: number; height: number; sourceX: number; sourceY: number } | null) {
    const key = JSON.stringify(frame);
    if (closed || guide.isDestroyed()) return;
    await guide.webContents.executeJavaScript(
      '(() => { const image = document.querySelector(".welcome-workspace-backdrop img"); ' +
      'if (!image) return false; const frame = ' + key + '; ' +
      'if (!frame || document.documentElement.dataset.theme !== "dark") { image.removeAttribute("src"); return false; } ' +
      'for (const part of ["left","top","width","height"]) image.style[part] = frame[part] + "%"; ' +
      'image.dataset.source = frame.sourceX + "," + frame.sourceY; image.src = frame.src; return true; })()'
    );
  }
  async function paint() {
    if (closed || guide.isDestroyed() || parent.isDestroyed()) return;
    if (inFlight) { schedule(60); return; }
    inFlight = true;
    const ticket = invalidated;
    try {
      if (!guide.isVisible() || !parent.isVisible() || parent.isMinimized()) { releaseThrottle(); return; }
      const dark = await guide.webContents.executeJavaScript('document.documentElement.dataset.theme === "dark"');
      if (!dark) { releaseThrottle(); return; }
      const view = uiView;
      if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()) { releaseThrottle(); await showFrame(null); return; }
      if (throttle?.contents !== view.webContents) {
        releaseThrottle();
        throttle = { contents: view.webContents, before: view.webContents.getBackgroundThrottling() };
        view.webContents.setBackgroundThrottling(false);
      }
      const container = parent.getContentBounds(), source = view.getBounds(), target = guide.getContentBounds();
      const x = container.x + source.x, y = container.y + source.y;
      // Grain outside the rounded clip supplies the blur kernel at the edges; without it the sample fades to a halo.
      const margin = 20;
      const left = Math.max(target.x - margin, x), top = Math.max(target.y - margin, y);
      const width = Math.min(target.x + target.width + margin, x + source.width) - left;
      const height = Math.min(target.y + target.height + margin, y + source.height) - top;
      if (width <= 0 || height <= 0) { await showFrame(null); return; }
      const pixels = await view.webContents.capturePage({ x: left - x, y: top - y, width, height });
      if (closed || ticket !== invalidated || uiView !== view || guide.isDestroyed()) return;
      if (pixels.isEmpty()) return; // A temporary compositor miss does not discard the last safely blurred frame.
      const coarse = pixels.resize({ width: Math.max(1, Math.ceil(width / 12)), height: Math.max(1, Math.ceil(height / 12)), quality: 'best' });
      await showFrame({ src: coarse.toDataURL(),
        left: 100 * (left - target.x) / target.width, top: 100 * (top - target.y) / target.height,
        width: 100 * width / target.width, height: 100 * height / target.height, sourceX: left - x, sourceY: top - y });
    } catch {
      // During a compositor restart or resize, retain only the last coarse frame; never reveal sharp source pixels.
    } finally {
      inFlight = false;
      schedule(ticket === invalidated ? 700 : 35);
    }
  }
  guide.on('move', invalidate); guide.on('resize', invalidate);
  parent.on('move', invalidate); parent.on('resize', invalidate);
  guide.on('show', invalidate);
  guide.on('hide', releaseThrottle);
  guide.once('closed', () => {
    closed = true; clearTimeout(timer); releaseThrottle();
    parent.removeListener('move', invalidate); parent.removeListener('resize', invalidate);
  });
}


let stageOnboardingHost: OnboardingLoginSurface | null = null;
let stageOnboardingTimer: ReturnType<typeof setInterval> | undefined;
let stageOnboardingTick = false;
let stageOnboardingLive: OnboardingLive = 'idle';
let stageOnboardingBusy = false;
let stageResumeClose: Promise<void> | null = null;

function isFirstRunPending() { return firstRunState !== null && firstRunState.phase !== 'done'; }
function setFirstRun(next: OnboardingState) { saveOnboarding(FIRST_RUN_PATH, next); firstRunState=next; }
function onboardingView(active = true): OnboardingView {
  const setup=active&&isFirstRunPending()?firstRunState:null;
  return {setup,live:setup?stageOnboardingLive:'idle',nativeSeparate:!!stageOnboardingHost?.separate,nativeSupported:!!stageOnboardingHost?.nativeSupported};
}
function pushOnboardingView() {
  const guide=onboardingWindow;
  if(guide&&!guide.isDestroyed())guide.webContents.send('first-run:updated', onboardingView());
}
async function closeStageOnboardingHost() {
  const old=stageOnboardingHost; stageOnboardingHost=null;
  clearInterval(stageOnboardingTimer);stageOnboardingTimer=undefined;
  if(old)stageResumeClose=old.close();
  if(stageResumeClose){await stageResumeClose;stageResumeClose=null;}
}
async function readOnboardingEditor(platform: OnboardingPlatform, source: OnboardingLoginSource): Promise<OnboardingLive> {
  const electron=source as WebContentsView['webContents'];
  const scanner = platform==='xhs' ? () => snapshotXhsDom(electron) : platform==='csdn' ? () => snapshotCsdnDom(electron) :
    platform==='douyin' ? () => snapshotDouyinDom(source) : platform==='wechat-channels' ? () => snapshotWechatChannelsDom(source) :
    platform==='kuaishou' ? () => snapshotKuaishouDom(electron) : platform==='bilibili' ? () => snapshotBilibiliDom(electron) :
    platform==='juejin' ? () => snapshotJuejinDom(electron) : () => snapshotZhihuDom(electron);
  const reading=await scanner();
  if (('accessLimited' in reading && reading.accessLimited) || ('manualVerificationRequired' in reading && reading.manualVerificationRequired)) return 'verification';
  if (reading.state==='editor_ready') return 'editor_ready';
  if (reading.state==='login_required') return 'login_required';
  return 'loading';
}
function queueOnboardingProbe() {
  if(stageOnboardingTick)return;
  const surface=stageOnboardingHost, state=firstRunState;
  if(!surface||state?.phase!=='login'||!state.active)return;
  if(!onboardingWindow?.isVisible())return;
  stageOnboardingTick=true;
  void surface.probe().then(async next=>{
    if(surface!==stageOnboardingHost||firstRunState?.phase!=='login'||firstRunState.active!==state.active)return;
    if(next==='editor_ready'){
      if(firstRunState.marks[state.active!]!=='ready')setFirstRun({...firstRunState,marks:{...firstRunState.marks,[state.active!]: 'ready'}});
      if(surface.separate) await closeStageOnboardingHost();
    }
    if(stageOnboardingLive!==next||next==='editor_ready'){ stageOnboardingLive=next;pushOnboardingView(); }
  }).catch(()=>{ stageOnboardingLive='unavailable';pushOnboardingView(); }).finally(()=>{stageOnboardingTick=false;});
}
async function showStageOnboardingPlatform(guide: BrowserWindow, platform: OnboardingPlatform) {
  await closeStageOnboardingHost();
  if(guide.isDestroyed() || firstRunState?.phase!=='login' || firstRunState.active!==platform)return;
  stageOnboardingLive='loading';
  const native = useNativeCard(platform)&& (platform==='douyin'||platform==='wechat-channels')
    ? {exe:cardHost,profile:nativeCardProfile(platform)} : undefined;
  const host=new OnboardingLoginSurface({
    guide,platform,label:platform==='wechat-channels'?'微信视频号':platform==='douyin'?'抖音':platform,
    partition:PLATFORM_PARTITIONS[platform],url:PLATFORM_INITIAL_URLS[platform],native,
    changed:queueOnboardingProbe,probe:source=>readOnboardingEditor(platform,source)
  });
  stageOnboardingHost=host;
  host.start();
  stageOnboardingTimer=setInterval(queueOnboardingProbe,950);
  pushOnboardingView();
}
function safeOnboardingRect(value: unknown, guide: BrowserWindow) {
  if(!value||typeof value!=='object')return null;
  const rect=value as {x:number;y:number;width:number;height:number};
  if(![rect.x,rect.y,rect.width,rect.height].every(Number.isFinite))return null;
  const win=guide.getContentBounds();
  const x=Math.max(0,Math.floor(rect.x)), y=Math.max(52,Math.floor(rect.y));
  const width=Math.floor(Math.min(rect.x+rect.width,win.width)-x);
  const height=Math.floor(Math.min(rect.y+rect.height,win.height-50)-y);
  return width>=180&&height>=130?{x,y,width,height}:null;
}
function registerFirstRunOnboarding() {
  // Local atomic persistence makes the platform toggle durable even if the user closes immediately.
  ipcMain.on('first-run:selection', (event, value: unknown) => {
    const guide = onboardingWindow, state = firstRunState;
    if (!guide || guide.isDestroyed() || event.sender !== guide.webContents ||
        event.senderFrame !== event.sender.mainFrame || state?.phase !== 'choose' || stageOnboardingBusy) {
      event.returnValue = { ok: false, error: '当前不能修改平台选择。' };
      return;
    }
    try {
      setFirstRun(withOnboardingSelection(state, normalizeOnboardingSelection(value)));
      event.returnValue = { ok: true };
    } catch {
      event.returnValue = { ok: false, error: '平台选择未保存，请检查存储后重试。' };
    }
  });
  ipcMain.handle('first-run:onboarding', async (event, raw: OnboardingAction): Promise<OnboardingResponse> => {
    const guide=onboardingWindow;
    const denied=()=>({view:onboardingView(false),error:'当前窗口不能操作首次配置。'});
    if(!guide||guide.isDestroyed()||event.sender!==guide.webContents||event.senderFrame!==event.sender.mainFrame||!raw||typeof raw!=='object')return denied();
    const result=(error?:string)=>({view:onboardingView(),...(error?{error}:{})});
    if(raw.kind==='get')return result();
    const state=firstRunState;
    if(!state||state.phase==='done')return denied();
    if(raw.kind==='bounds'){stageOnboardingHost?.layout(safeOnboardingRect(raw.rect,guide));return result();}
    if(stageOnboardingBusy)return result('正在切换平台，请稍候。');
    stageOnboardingBusy=true;
    try{
      if(raw.kind==='begin'&&state.phase==='choose'){
        const selected=normalizeOnboardingSelection(raw.selected);
        if(!selected.length)return result('请先选择至少一个可用平台。');
        const next=withOnboardingSelection(state,selected);
        const active=selected.find(id=>!next.explained.includes(id))??selected[0];
        setFirstRun({...next,phase:'login',active});
        await showStageOnboardingPlatform(guide,active);
      }else if(raw.kind==='activate'&&state.phase==='login'&&state.selected.includes(raw.platform)){
        if(state.active===raw.platform&&stageOnboardingHost)return result();
        setFirstRun({...state,active:raw.platform});
        await showStageOnboardingPlatform(guide,raw.platform);
      }else if(raw.kind==='resume'&&state.active&&state.phase==='login'){
        if(!stageOnboardingHost)await showStageOnboardingPlatform(guide,state.active);
      }else if(raw.kind==='open-official'&&state.phase==='login'&&stageOnboardingHost?.nativeSupported){
        await stageOnboardingHost.openIndependentNative();queueOnboardingProbe();
      }else if(raw.kind==='retry'&&state.phase==='login'&&state.active){
        if(!stageOnboardingHost)await showStageOnboardingPlatform(guide,state.active);
        stageOnboardingLive='loading';pushOnboardingView();
        await stageOnboardingHost?.retry();queueOnboardingProbe();
      }else if(raw.kind==='next'&&state.phase==='login'&&!('skip' in raw)){
        const next=acknowledgeOnboardingExplanation(state);
        if(!next)return result('请先查看当前平台的登录说明。');
        setFirstRun(next);
        await closeStageOnboardingHost();
        stageOnboardingLive='idle';
        if(next.phase==='login'&&next.active)await showStageOnboardingPlatform(guide,next.active);
      }else if(raw.kind==='back'&&state.phase==='login'){
        setFirstRun({...state,phase:'choose'});
        await closeStageOnboardingHost();stageOnboardingLive='idle';
      }else if(raw.kind==='back'&&state.phase==='finish'&&state.active){
        setFirstRun({...state,phase:'login'});
        await showStageOnboardingPlatform(guide,state.active);
      }else if(raw.kind==='finish'&&state.phase==='finish'&&canFinishOnboarding(state)){
        await closeStageOnboardingHost();
        if(guide.isDestroyed())return result('引导窗口已关闭，未进入工作台。');
        const project={...ensureProjectLoaded(),openPlatforms:[...state.selected]};
        const saved=saveProjectPreservingWechatReceipt(project);
        if(!saved.ok)return result(saved.error || '工作台尚未写入磁盘，请重试。');
        setFirstRun({...state,phase:'done'});
        currentProject=saved.project;
        // Only now create the workspace and its dock/creator/card renderers.
        createMainWindow();
        guide.close();
        const dock=dockView;
        if(raw.openModel===true&&dock&&!dock.webContents.isDestroyed()){
          const openModel=()=>setTimeout(()=>{
            if(dock===dockView&&!dock.webContents.isDestroyed())broadcastToUiViews('app:menu-command','tab-settings');
          },160);
          if(dock.webContents.isLoadingMainFrame())dock.webContents.once('did-finish-load',openModel);
          else openModel();
        }
      }else return result('当前步骤不支持此操作。');
      pushOnboardingView();
      return result();
    }catch(err){return result(err instanceof Error?err.message:'引导操作未完成，请重试。');}
    finally{stageOnboardingBusy=false;}
  });
}

function openOnboardingWindow(): void {
  const pending = isFirstRunPending();
  const parent = !pending && mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  if (!pending && !parent) return;
  if (onboardingWindow && !onboardingWindow.isDestroyed()) {
    if (onboardingWindow.isVisible()) onboardingWindow.focus();
    return;
  }
  const window = new BrowserWindow({
    icon: desktopIcon,
    ...(parent ? { parent } : { center: true }), width: 1010, height: 640, minWidth: 620, minHeight: 480,
    frame: false, transparent: true, hasShadow: false, show: false, title: '稿窗 · 工作台指南',
    backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'gaochuang-guide', backgroundThrottling: false, preload: path.join(__dirname,'onboarding-preload.js') }
  });
  onboardingWindow = window;
  if (parent) trackOnboardingBackdrop(window, parent);
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.once('did-finish-load', () => {
    // In a resumed profile, wait for the saved step before showing the first frame.
    void window.webContents.executeJavaScript(
      'new Promise(resolve => { let attempts = 0; const present = () => { ' +
      'if (document.querySelector(".welcome-stage[data-onboarding-ready]")) requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); ' +
      'else if (++attempts < 90) setTimeout(present, 30); else resolve(false); }; present(); })'
    ).then(ready => {
      if (!window.isDestroyed()) { if (ready) window.show(); else window.close(); }
    }).catch(() => { if (!window.isDestroyed()) window.close(); });
  });
  window.on('closed', () => {
    if(onboardingWindow!==window)return;
    onboardingWindow=null;
    void closeStageOnboardingHost().catch(()=>undefined).finally(()=>{if(isFirstRunPending())app.quit();});
  });
  const query = { view: 'onboarding', theme: currentTheme, ...(pending ? { phase: firstRunState!.phase } : {}) };
  if (options.devServerUrl) {
    const url = new URL(options.devServerUrl);
    Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));
    void window.loadURL(url.toString()).catch(() => window.close());
  } else {
    void window.loadFile(path.resolve(__dirname, '../../dist-renderer/index.html'), { query }).catch(() => window.close());
  }
}

function createMainWindow(): void {
  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  const defaultWidth = Math.min(1520, Math.max(760, primaryWorkArea.width - 36));
  const defaultHeight = Math.min(940, Math.max(580, primaryWorkArea.height - 36));

  let initialWidth = defaultWidth;
  let initialHeight = defaultHeight;
  let initialX: number | undefined;
  let initialY: number | undefined;
  const shouldMaximizeOnShow = Boolean(savedWindowBounds?.maximized);

  if (savedWindowBounds) {
    const displays = screen.getAllDisplays();
    const targetDisplay =
      savedWindowBounds.x !== undefined && savedWindowBounds.y !== undefined
        ? displays.find((d) => {
            const wa = d.workArea;
            const cx = savedWindowBounds!.x! + savedWindowBounds!.width / 2;
            const cy = savedWindowBounds!.y! + savedWindowBounds!.height / 2;
            return cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height;
          })
        : undefined;
    const refWorkArea = targetDisplay?.workArea ?? primaryWorkArea;
    if (shouldMaximizeOnShow) {
      initialWidth = Math.max(720, refWorkArea.width);
      initialHeight = Math.max(540, refWorkArea.height);
      initialX = refWorkArea.x;
      initialY = refWorkArea.y;
    } else {
      initialWidth = Math.min(refWorkArea.width, Math.max(720, savedWindowBounds.width));
      initialHeight = Math.min(refWorkArea.height, Math.max(540, savedWindowBounds.height));
      if (targetDisplay && savedWindowBounds.x !== undefined && savedWindowBounds.y !== undefined) {
        initialX = Math.max(refWorkArea.x, Math.min(refWorkArea.x + refWorkArea.width - initialWidth, savedWindowBounds.x));
        initialY = Math.max(refWorkArea.y, Math.min(refWorkArea.y + refWorkArea.height - initialHeight, savedWindowBounds.y));
      }
    }
  }

  mainWindow = new BaseWindow({
    icon: desktopIcon,
    width: initialWidth,
    height: initialHeight,
    ...(initialX !== undefined && initialY !== undefined ? { x: initialX, y: initialY } : { center: true }),
    minWidth: 720,
    minHeight: 540,
    show: false,
    backgroundColor: currentTheme === 'dark' ? '#121212' : '#F4F6F9',
    title: '稿窗',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: currentTheme === 'dark' ? '#E5E5E7' : '#152947',
      height: 36
    }
  });
  mainWindow.setMenuBarVisibility(false);

  uiView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  attachCtrlCameraListener(uiView.webContents);
  uiView.webContents.on('focus', () => {
    lastNonCreatorFocus = 'ui';
    broadcastCreatorPanelState(null);
  });

  // Scoped strictly to trusted local uiView session: allows built-in 1-click window recording via getDisplayMedia
  uiView.webContents.session.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 160, height: 100 }
      });
      const mediaSourceId = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getMediaSourceId() : '';
      const title = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getTitle() : '稿窗';
      const matched =
        sources.find((s) => mediaSourceId && s.id === mediaSourceId) ||
        sources.find((s) => s.name === title) ||
        sources.find((s) => s.name.includes('稿窗')) ||
        sources[0];
      if (matched) {
        callback({ video: matched });
      } else {
        callback({});
      }
    } catch {
      callback({});
    }
  });

  mainWindow.contentView.addChildView(uiView);
  canvasClipView = new View();
  canvasClipView.setBackgroundColor('#00000000');
  try {
    // Enable Chromium layer masksToBounds so child WebContentsViews dragged above y=0 NEVER bleed over the 36px titlebar
    canvasClipView.setBorderRadius(1);
  } catch {}
  mainWindow.contentView.addChildView(canvasClipView);
  syncUiViewBounds();

  if (options.devServerUrl) {
    uiView.webContents.loadURL(options.devServerUrl).catch(() => null);
  } else {
    uiView.webContents.loadFile(path.resolve(__dirname, '../../dist-renderer/index.html')).catch(() => null);
  }

  const initialProject = ensureProjectLoaded();
  const initialOpenWebviews: PlatformId[] =
    options.pages === 'xhs'
      ? ['xhs']
      : options.pages === 'csdn'
        ? ['csdn']
        : initialProject.openPlatforms;
  for (const pid of initialOpenWebviews) {
    if (isWebViewPlatform(pid)) {
      createPlatformView(pid);
    }
  }
  createDockView();
  createCreatorPanelView();

  const notifyResize = () => {
    syncUiViewBounds();
    animateDockToState(currentDockState, true);
    syncCreatorPanelGeometry(true);
    if (activeNoteDrag && dragOverlayView && !dragOverlayView.webContents.isDestroyed() && mainWindow && !mainWindow.isDestroyed()) {
      const c = mainWindow.getContentBounds();
      dragOverlayView.setBounds({ x: 0, y: 0, width: Math.max(1, c.width), height: Math.max(1, c.height) });
      refreshActiveNoteDragPosition();
    }
    if (mainWindow && !mainWindow.isDestroyed() && uiView && !uiView.webContents.isDestroyed()) {
      uiView.webContents.send('window:resized', mainWindow.getContentBounds());
    }
  };

  mainWindow.on('resize', () => {
    notifyResize();
    setImmediate(notifyResize);
    if (mainWindow && !mainWindow.isDestroyed()) {
      captureWindowBounds(mainWindow);
      scheduleWindowBoundsSave();
    }
  });

  mainWindow.on('moved', () => {
    for (const rt of platforms.values()) rt.native?.moved();
    syncCreatorPanelGeometry(true);
    if (mainWindow && !mainWindow.isDestroyed()) {
      captureWindowBounds(mainWindow);
      scheduleWindowBoundsSave();
    }
  });

  mainWindow.on('maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      captureWindowBounds(mainWindow);
      scheduleWindowBoundsSave();
    }
  });

  mainWindow.on('unmaximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      captureWindowBounds(mainWindow);
      scheduleWindowBoundsSave();
    }
  });

  mainWindow.on('blur', () => {
    if (!canvasDragLease?.armed) endCanvasDragLease(true);
    if (creatorPreview) setCreatorPanelOpen(false, 'preview');
    setCtrlCameraMode(false);
    setShiftZoomMode(false);
    setAltFocusMode(false);
    if (activeNoteDrag) {
      cancelNoteDragSession('window-blur');
    }
  });

  mainWindow.on('minimize', () => {
    layoutNativeCards();
    if (activeNoteDrag) {
      cancelNoteDragSession('window-blur');
    }
  });

  // A hidden CSDN editor rejects fills. Re-evaluate it on return even if
  // the original load poll has already stopped.
  const refreshCsdnOnReturn = () => {
    const card = platforms.get('csdn');
    if (card && card.lastStatus.state !== 'editor_ready' && !activePageWrites.has('csdn') && !workflowWriting) {
      startDomVisibilityPolling('csdn', card);
    }
  };
  mainWindow.on('focus', refreshCsdnOnReturn);
  mainWindow.on('restore', refreshCsdnOnReturn);
  mainWindow.on('restore', () => syncCreatorPanelGeometry());
  mainWindow.on('hide', () => {
    if (activeNoteDrag) {
      cancelNoteDragSession('window-blur');
    }
  });

  mainWindow.on('show', () => {
    syncCreatorPanelGeometry();
    if (showRequestedLogged) return;
    showRequestedLogged = true;
    emitPerfEvent({
      event: 'window_show_requested',
      host: 'gaochuang-electron',
      elapsed_ms: Math.max(0, Date.now() - options.launchEpochMs),
      timestamp_ms: Date.now()
    });
  });

  uiView.webContents.once('did-finish-load', () => {
    syncUiViewBounds();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (shouldMaximizeOnShow) {
        mainWindow.maximize();
        syncUiViewBounds();
      } else {
        mainWindow.show();
      }
    }
  });

  mainWindow.on('close', () => {
    flushPendingCanvasPersistence(false);
    flushWindowBoundsSave();
  });

  mainWindow.on('closed', () => {
    clearShiftHoldTimer();
    endCanvasDragLease();
    shiftZoomActive = false;
    ctrlCameraActive = false;
    selectionShieldActive = false;
    if (dockAnimTimer) {
      clearInterval(dockAnimTimer);
      dockAnimTimer = null;
    }
    if (dockDelayTimer) {
      clearTimeout(dockDelayTimer);
      dockDelayTimer = null;
    }
    if (activeNoteDrag?.pollTimer) {
      clearInterval(activeNoteDrag.pollTimer);
    }
    activeNoteDrag = null;
    if (creatorMotion) clearTimeout(creatorMotion.timeout);
    creatorMotion = undefined;
    creatorPanelOpen = false;
    creatorPreview = false;
    for (const rt of platforms.values()) {
      rt.native?.close();
      if (rt.native && !rt.view.webContents.isDestroyed()) rt.view.webContents.close();
      if (rt.pollTimer) clearInterval(rt.pollTimer);
    }
    platforms.clear();
    workspaceGeometry = { ...workspaceGeometry, cards: [] };
    workspaceGeometryReceived = false;
    canvasClipView = null;
    dockBackdropView = null;
    creatorMotionPosition = creatorPanelOpen ? 0 : 1;
    dockView = null;
    creatorPanelView = null;
    dragOverlayView = null;
    shieldView = null;
    uiView = null;
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  if (isFirstRunPending()) {
    if (onboardingWindow?.isVisible()) onboardingWindow.focus();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  if (!ownsWorkspaceInstance) {
    app.quit();
    return;
  }
  if (!onboardingDiagnosing) {
    try {
      firstRunState=loadOnboarding(FIRST_RUN_PATH,existingWorkspace);
      if(firstRunState&&isFirstRunPending())saveOnboarding(FIRST_RUN_PATH,firstRunState);
    } catch {
      dialog.showErrorBox('稿窗无法开始首次设置', '无法安全读取或保存首次引导记录。请检查存储权限，或使用支持该记录版本的稿窗。原项目未改动。');
      app.quit();
      return;
    }
  }
  nativeTheme.themeSource = currentTheme;
  Menu.setApplicationMenu(null);

  // Local media streaming protocol for YouTube native card <video> preview (Range supported, scoped to project video notes)
  protocol.handle('gaochuang-media', (request) => {
    try {
      const parsed = new URL(request.url);
      if (parsed.hostname !== 'video') {
        return new Response('Not Found', { status: 404 });
      }
      const noteId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
      const note = ensureProjectLoaded().notes.find((item) => item.id === noteId && item.kind === 'video');
      if (!note?.sourcePath) {
        return new Response('Not Found', { status: 404 });
      }
      const filePath = path.resolve(note.sourcePath);
      if (!fs.existsSync(filePath)) {
        return new Response('Not Found', { status: 404 });
      }
      const stat = fs.statSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const mime =
        ext === '.webm'
          ? 'video/webm'
          : ext === '.mov'
            ? 'video/quicktime'
            : ext === '.mkv'
              ? 'video/x-matroska'
              : 'video/mp4';

      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
        if (match) {
          const start = match[1] ? parseInt(match[1], 10) : 0;
          const end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
          if (start <= end && start < stat.size) {
            const chunkSize = end - start + 1;
            const stream = fs.createReadStream(filePath, { start, end });
            return new Response(Readable.toWeb(stream) as ReadableStream, {
              status: 206,
              headers: {
                'Content-Type': mime,
                'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': String(chunkSize)
              }
            });
          }
        }
      }

      const stream = fs.createReadStream(filePath);
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(stat.size)
        }
      });
    } catch {
      return new Response('Internal Error', { status: 500 });
    }
  });

  const modelSession = session.fromPartition('gaochuang-model-requests');
  const modelHost = await createModelHost({
    settingsDir: options.workspaceStoreDir,
    safeStorage,
    ...(process.platform === 'win32' ? { wrapCipher: createWindowsModelCipher } : {}),
    fetchImpl: (url, init) => modelSession.fetch(url, init)
  });
  const youtubeService = new YouTubeDesktopService({
    settingsDir: options.workspaceStoreDir,
    safeStorage,
    fetchImpl: (url, init) => modelSession.fetch(url, init),
    openExternal: (url) => shell.openExternal(url),
    onAuthChanged: (status) => broadcastToUiViews('youtube:auth-changed', status)
  });
  const wechatBridge = createWechatDraftBridgeManager({
    storageDir: options.workspaceStoreDir,
    cipher: safeStorage ? createSafeStorageCipher(safeStorage) : null,
    fetchImpl: (url, init) => modelSession.fetch(url, init)
  });
  const devtoService = createDevtoService({
    storageDir: options.workspaceStoreDir,
    cipher: safeStorage ? createSafeStorageCipher(safeStorage) : null,
    fetchImpl: (url, init) => modelSession.fetch(url, init)
  });
  const tiktokService = createTikTokService({
    storageDir: options.workspaceStoreDir,
    cipher: safeStorage ? createSafeStorageCipher(safeStorage) : null,
    fetchImpl: (url, init) => modelSession.fetch(url, init),
    openExternal: (url) => shell.openExternal(url),
    onAuthChanged: (status) => broadcastToUiViews('tiktok:auth-changed', status)
  });
  creatorOrchestrator.setExecutor((input) =>
    modelHost.executePlatform({
      ...input,
      materials: input.materials.map(({ id, kind, title, content, imageNames }) => ({
        id, kind: kind === 'link' ? 'text' : kind, title, content, imageNames
      }))
    }, async () => {
      const selectedImageIds = input.materials.flatMap((item) => item.imageAssetId ? [item.imageAssetId] : []);
      const project = ensureProjectLoaded();
      const images = project.material.images
        .filter((asset) => selectedImageIds.includes(asset.id))
        .slice(0, 8)
        .flatMap((asset) => {
          const image = nativeImage.createFromPath(asset.path);
          if (image.isEmpty()) return [];
          const { width, height } = image.getSize();
          const scale = Math.min(1, 1280 / Math.max(width, height));
          const resized = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)) }) : image;
          return [{ id: asset.id, name: asset.name, mimeType: 'image/jpeg' as const, base64: resized.toJPEG(78).toString('base64') }];
        });
      return { availableImageIds: input.availableImageIds, selectedImageIds, images };
    })
  );
  const lastCreatorRun = creatorSession.lastRun;
  if (lastCreatorRun) creatorOrchestrator.restoreSessionCheckpoint(lastCreatorRun);
  registerFirstRunOnboarding();
  registerIpcHandlers(modelHost, youtubeService, wechatBridge, devtoService, tiktokService);
  if(isFirstRunPending())openOnboardingWindow();
  else createMainWindow();
  const csdnSyntheticSingleImage = process.argv.includes('--qa-csdn-rich-single-image-once');
  const runCsdnSyntheticFill = csdnSyntheticSingleImage || process.argv.includes('--qa-csdn-rich-fill-once');
  if (runCsdnSyntheticFill || process.argv.includes('--verify-csdn-rich-readonly')) {
    setTimeout(async () => {
      // Explicit launch only. Never navigate the workspace card or inject field values.
      const check = new BrowserWindow({ width: 1050, height: 780, show: true, title: csdnSyntheticSingleImage ? 'CSDN 富文本单图测试' : runCsdnSyntheticFill ? 'CSDN 富文本合成文字测试' : 'CSDN 富文本只读检查',
        webPreferences: { partition: PLATFORM_PARTITIONS.csdn, sandbox: true, contextIsolation: true, nodeIntegration: false } });
      check.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      const close = () => { if (!check.isDestroyed()) check.close(); };
      const timeout = setTimeout(close, csdnSyntheticSingleImage ? 55_000 : 25_000);
      try {
        await check.loadURL(CSDN_RICH_EDITOR_URL).catch(() => undefined);
        if (!check.isDestroyed()) { check.showInactive(); check.moveTop(); }
        await new Promise(resolve => setTimeout(resolve, 2_000));
        if (!runCsdnSyntheticFill) {
          if (!check.isDestroyed()) {
            await captureEditorCards(app.getPath('temp'), { csdn: check.webContents }, new Map());
          }
          return;
        }
        const folder = fs.mkdtempSync(path.join(app.getPath('temp'), 'gaochuang-csdn-rich-qa-'));
        const receipt = (value: Record<string, unknown>) =>
          fs.writeFileSync(path.join(folder, 'receipt.json'), JSON.stringify(value, null, 2), 'utf8');
        if (check.isDestroyed() || check.webContents.getURL() !== CSDN_RICH_EDITOR_URL) {
          receipt({ attempted: false, stage: 'not_exact_fresh_rich_route' }); return;
        }
        const wc = check.webContents;
        const key = trackEditorDocument(wc, false, () => undefined).key;
        const before = key();
        const snap = await snapshotCsdnDom(wc);
        if (!before || key() !== before || wc.getURL() !== CSDN_RICH_EDITOR_URL ||
            snap.state !== 'editor_ready' || snap.richEditor?.isNewEditorUrl !== true ||
            snap.richEditor.isBlank !== true || snap.richEditor.rejectReason) {
          receipt({ attempted: false, stage: 'not_verified_blank_rich_editor',
            ready: snap.state === 'editor_ready', blank: snap.richEditor?.isBlank === true }); return;
        }
        const fixture = csdnSyntheticSingleImage ? (() => {
          const body = nativeImage.createFromBitmap(Buffer.alloc(480 * 640 * 4).fill(Buffer.from('a06b34ff', 'hex')),
            { width: 480, height: 640 }).toJPEG(88);
          const imagePath = path.join(folder, 'synthetic-solid.jpg');
          fs.writeFileSync(imagePath, body, { flag: 'wx' });
          return [{ id: 'synthetic-image', name: 'synthetic-solid.jpg', path: imagePath, sizeBytes: body.length }];
        })() : [];
        // If interrupted after this receipt, do not repeat the online operation.
        receipt({ attempted: true, stage: 'starting_single_synthetic_fill', syntheticSingleImage: csdnSyntheticSingleImage });
        const synthetic: PlatformDraft = {
          platform: 'csdn', title: '稿窗富文本测试（不发布）',
          body: '这是一段合成测试文字。\n\n这是第二段，用于核对空行是否保留。',
          topics: [], imageIds: fixture.map(image => image.id), updatedAt: null, generatedBy: 'manual', modelLabel: ''
        };
        const observer = observeEditorOperations(wc, key);
        const result = await fillCsdnDraft(observer.wc, synthetic, fixture);
        const details = result.details ?? {};
        receipt({ attempted: true, stage: 'adapter_returned', sameDocument: key() === before && Boolean(observer.verifiedKey()),
          adapterOk: result.ok, titleVerified: details.titleVerified === true, bodyVerified: details.bodyVerified === true,
          syntheticSingleImage: csdnSyntheticSingleImage,
          imageVerified: csdnSyntheticSingleImage ? details.imageVerified === true : null,
          preservedBlankLine: details.blankLineCount === 1 || (csdnSyntheticSingleImage && details.bodyVerified === true),
          appSaved: false, appPublished: false });
      } catch { /* Silent diagnostic failure; never alter the workspace. */ }
      finally { clearTimeout(timeout); close(); }
    }, 1500).unref();
  }
  if (process.argv.includes('--csdn-viewport-check-once')) {
    setTimeout(() => {
      const runtime = platforms.get('csdn');
      const key = runtime?.editorDocument.key();
      if (!runtime || !key) return;
      const wc = runtime.view.webContents;
      const stillSame = () => !!mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized() &&
        !workflowWriting && !activePageWrites.has('csdn') && platforms.get('csdn') === runtime &&
        !wc.isDestroyed() && runtime.view.getVisible() && runtime.editorDocument.key() === key;
      void compareCsdnViewport(app.getPath('temp'), wc, stillSame).catch(() => undefined);
    }, 12500).unref();
  }
  if (process.argv.includes('--read-only-editor-check')) {
    // Explicit local diagnostic run. Do not navigate, open a card, or change focus.
    setTimeout(() => {
      const csdn = platforms.get('csdn');
      const douyin = platforms.get('douyin');
      void captureEditorCards(app.getPath('temp'), {
        csdn: csdn && !csdn.view.webContents.isDestroyed() && csdn.view.getVisible() ? csdn.view.webContents : undefined,
        douyin: douyin && !douyin.view.webContents.isDestroyed() &&
          (douyin.nativeVisible ?? douyin.view.getVisible()) ? douyin.native ?? douyin.view.webContents : undefined
      }, editorFillDiagnostics).catch(() => undefined);
    }, 9000).unref();
  }
});

app.on('before-quit', () => {
  if (!ownsWorkspaceInstance) return;
  creatorSession.flush();
  flushPendingCanvasPersistence(false);
  flushWindowBoundsSave();
});

app.on('window-all-closed', () => {
  app.quit();
});
