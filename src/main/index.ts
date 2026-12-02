import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  BaseWindow,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  shell,
  View,
  WebContentsView,
  type MenuItemConstructorOptions
} from 'electron';
import {
  classifyWindowOpen,
  isCsdnEditorUrl,
  PLATFORM_HOME_URLS,
  resolveCardBackAction
} from '../shared/navigation';
import type {
  AgentSettings,
  AppMenuCommand,
  BootstrapInfo,
  CardBoundsPayload,
  DockState,
  GenerateDualRequest,
  ImageAsset,
  PerfMetricEvent,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus,
  ProjectDocument,
  RewriteParagraphRequest,
  ThemeMode,
  TitleMenuId
} from '../shared/types';
import { generatePlatformDrafts, rewritePlatformDraft } from './agent';
import { buildImageAsset, LocalStore } from './store';
import { resolveWindowRecordingSource, saveRecordingFile } from './recorder';
import {
  CSDN_EDITOR_URL,
  fillCsdnDraft,
  inspectCsdnPage,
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

interface LaunchOptions {
  pages: 'dual' | 'xhs' | 'csdn';
  perfLogPath: string | null;
  userDataDir: string;
  workspaceStoreDir: string;
  recordingsDir: string;
  launchEpochMs: number;
  devServerUrl: string | null;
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
    devServerUrl
  };
}

const options = parseLaunchOptions(process.argv.slice(1));
fs.mkdirSync(options.userDataDir, { recursive: true });
fs.mkdirSync(options.workspaceStoreDir, { recursive: true });
fs.mkdirSync(options.recordingsDir, { recursive: true });
app.setPath('userData', options.userDataDir);

const PARTITION = 'persist:gaochuang-prod';
const PLATFORM_INITIAL_URLS: Record<PlatformId, string> = {
  xhs: XHS_IMAGE_URL,
  csdn: CSDN_EDITOR_URL
};

const store = new LocalStore(options.workspaceStoreDir);
const UI_PREFS_PATH = path.join(options.workspaceStoreDir, 'ui-prefs.json');

function loadThemePref(): ThemeMode {
  try {
    if (fs.existsSync(UI_PREFS_PATH)) {
      const raw = JSON.parse(fs.readFileSync(UI_PREFS_PATH, 'utf8')) as { theme?: unknown };
      if (raw?.theme === 'dark' || raw?.theme === 'light') {
        return raw.theme;
      }
    }
  } catch {
    // Ignore malformed ui-prefs.json and fallback to light
  }
  return 'light';
}

function saveThemePref(theme: ThemeMode): void {
  try {
    fs.mkdirSync(options.workspaceStoreDir, { recursive: true });
    fs.writeFileSync(UI_PREFS_PATH, JSON.stringify({ theme }, null, 2), 'utf8');
  } catch {
    // Never crash on preference write failure
  }
}

let currentTheme: ThemeMode = loadThemePref();

let mainWindow: BaseWindow | null = null;
let uiView: WebContentsView | null = null;
let canvasClipView: View | null = null;
let dockBackdropView: View | null = null;
let dockView: WebContentsView | null = null;
let shieldView: WebContentsView | null = null;
let manualShieldActive = false;
let selectionShieldActive = false;
let ctrlCameraActive = false;
let shiftZoomActive = false;
let shiftHoldTimer: NodeJS.Timeout | null = null;
let currentDockState: DockState = 'hidden';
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
}

interface PlatformRuntime {
  view: WebContentsView;
  domVisibleReported: boolean;
  inputEchoReported: boolean;
  pollTimer: NodeJS.Timeout | null;
  pollInFlight: boolean;
  lastStatus: PlatformPageStatus;
}

const platforms = new Map<PlatformId, PlatformRuntime>();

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
  return Math.round(Math.min(2.5, Math.max(0.25, value)) * 100) / 100;
}

function applyZoom(
  platform: PlatformId,
  nextFactor: number,
  anchor?: { localX: number; localY: number }
): number {
  const runtime = platforms.get(platform);
  const clamped = clampZoom(nextFactor);
  if (!runtime || runtime.view.webContents.isDestroyed()) return clamped;
  const wc = runtime.view.webContents;
  const oldZoom = wc.getZoomFactor() || 1;
  wc.setZoomFactor(clamped);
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
  const anyShield = manualShieldActive || selectionShieldActive || ctrlCameraActive || shiftZoomActive;
  const shieldAboveDock = manualShieldActive || ctrlCameraActive || shiftZoomActive;

  if (anyShield && !shieldAboveDock && shieldView && !shieldView.webContents.isDestroyed()) {
    mainWindow.contentView.addChildView(shieldView);
  }
  if (dockBackdropView) {
    mainWindow.contentView.addChildView(dockBackdropView);
  }
  if (dockView && !dockView.webContents.isDestroyed()) {
    mainWindow.contentView.addChildView(dockView);
  }
  if (shieldAboveDock && shieldView && !shieldView.webContents.isDestroyed()) {
    mainWindow.contentView.addChildView(shieldView);
  }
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
  return { x: 12, y: TITLEBAR_HEIGHT + 6, width: 392, height: Math.max(360, surfaceH - 18), radius: 16 };
}

function getDockWebViewGeometry(state: DockState): { x: number; y: number; width: number; height: number } {
  const content = mainWindow && !mainWindow.isDestroyed()
    ? mainWindow.getContentBounds()
    : { x: 0, y: 0, width: 1520, height: 940 };
  const h = Math.max(420, content.height);
  const surfaceH = Math.max(360, h - TITLEBAR_HEIGHT);
  // Keep x=0, y=TITLEBAR_HEIGHT, height=surfaceH invariant across ALL states so the droplet NEVER jumps vertically!
  const width = state === 'hidden' ? 18 : state === 'pill' ? 82 : 416;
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
      dockBackdropView.setBackgroundColor(currentTheme === 'dark' ? 'rgba(24, 24, 26, 0.22)' : 'rgba(238, 241, 246, 0.20)');
      dockBackdropView.setBackgroundBlur(22);
      dockBackdropView.setVisible(true);
    } else {
      dockBackdropView.setBackgroundColor(currentTheme === 'dark' ? 'rgba(20, 20, 22, 0.24)' : 'rgba(226, 234, 244, 0.24)');
      dockBackdropView.setBackgroundBlur(24);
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

      if (rawT >= 1) {
        if (dockAnimTimer) clearInterval(dockAnimTimer);
        dockAnimTimer = null;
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
  if (ctrlCameraActive || shiftZoomActive || selectionShieldActive) {
    const content = mainWindow.getContentBounds();
    const sv = ensureShieldView();
    sv.setBounds({
      x: 0,
      y: TITLEBAR_HEIGHT,
      width: Math.max(1, content.width),
      height: Math.max(1, content.height - TITLEBAR_HEIGHT)
    });
    sv.setVisible(true);
    const cursor = overrideCursor || (ctrlCameraActive ? 'grab' : shiftZoomActive ? 'zoom-in' : 'default');
    sv.webContents.executeJavaScript(`document.documentElement.style.cursor = ${JSON.stringify(cursor)};`).catch(() => null);
    raiseTopmostViews();
  } else if (!manualShieldActive && shieldView && !shieldView.webContents.isDestroyed()) {
    shieldView.setVisible(false);
    shieldView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  }
}

function setSelectionShield(active: boolean, cursor?: string): void {
  selectionShieldActive = active;
  if (!active && !ctrlCameraActive && !shiftZoomActive && !manualShieldActive) {
    if (shieldView && !shieldView.webContents.isDestroyed()) {
      shieldView.setVisible(false);
      shieldView.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    }
    return;
  }
  updateModifierShield(cursor);
}

function setCtrlCameraMode(active: boolean): void {
  if (ctrlCameraActive === active) return;
  ctrlCameraActive = active;
  broadcastToUiViews('canvas:ctrl-mode', active);
  updateModifierShield();
}

function clearShiftHoldTimer(): void {
  if (shiftHoldTimer) {
    clearTimeout(shiftHoldTimer);
    shiftHoldTimer = null;
  }
}

function setShiftZoomMode(active: boolean): void {
  if (!active) {
    clearShiftHoldTimer();
  }
  if (shiftZoomActive === active) return;
  shiftZoomActive = active;
  broadcastToUiViews('canvas:shift-zoom-mode', active);
  updateModifierShield();
}

function attachCtrlCameraListener(wc: Electron.WebContents): void {
  wc.on('before-input-event', (_event, input) => {
    if (input.key === 'Control') {
      if (input.type === 'keyDown' && !input.alt && !input.shift) {
        setShiftZoomMode(false);
        setCtrlCameraMode(true);
      } else if (input.type === 'keyUp') {
        setCtrlCameraMode(false);
      }
      return;
    }

    if (input.key === 'Shift') {
      if (input.type === 'keyDown' && !input.alt && !input.control && !input.meta) {
        if (!shiftZoomActive && !shiftHoldTimer) {
          // Require a deliberate Shift long-press (>=180ms) so quick IME toggle or uppercase typing never triggers zoom
          shiftHoldTimer = setTimeout(() => {
            shiftHoldTimer = null;
            setShiftZoomMode(true);
          }, 180);
        }
      } else if (input.type === 'keyUp') {
        setShiftZoomMode(false);
      }
      return;
    }

    if (input.type === 'keyDown' && input.key === 'Escape') {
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
      window.shieldBridge.sendPointer({ type: 'down', screenX: e.screenX, screenY: e.screenY, buttons: e.buttons });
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
    window.addEventListener('blur', () => {
      window.shieldBridge.sendPointer({ type: 'up', screenX: 0, screenY: 0, buttons: 0 });
    });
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
  const sv = ensureShieldView();

  if (!active) {
    if (!ctrlCameraActive && !shiftZoomActive && !selectionShieldActive) {
      sv.setVisible(false);
      sv.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    } else if (selectionShieldActive || ctrlCameraActive || shiftZoomActive) {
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

function startDomVisibilityPolling(platform: PlatformId, runtime: PlatformRuntime): void {
  if (runtime.pollTimer) return;
  const startedAt = Date.now();

  runtime.pollTimer = setInterval(async () => {
    if (runtime.view.webContents.isDestroyed() || Date.now() - startedAt > 25000) {
      if (runtime.pollTimer) clearInterval(runtime.pollTimer);
      runtime.pollTimer = null;
      return;
    }
    if (runtime.pollInFlight) return;
    runtime.pollInFlight = true;

    try {
      const wc = runtime.view.webContents;
      if (platform === 'xhs') {
        const snap = await snapshotXhsDom(wc);
        runtime.lastStatus = {
          platform: 'xhs',
          url: snap.url,
          state: snap.state,
          zoomFactor: wc.getZoomFactor(),
          bannerObserved: snap.bannerObserved,
          bannerText: snap.bannerText
        };
        sendCardStatus(runtime.lastStatus);

        if (!runtime.domVisibleReported && (snap.state === 'editor_ready' || snap.state === 'login_required')) {
          runtime.domVisibleReported = true;
          emitPerfEvent({
            event: 'editor_dom_visible',
            host: 'gaochuang-electron',
            platform: 'xhs',
            state: snap.state,
            elapsed_ms: Math.max(0, Date.now() - options.launchEpochMs),
            url: snap.url,
            timestamp_ms: Date.now()
          });
          if (runtime.pollTimer) {
            clearInterval(runtime.pollTimer);
            runtime.pollTimer = null;
          }
        }
      } else {
        const snap = await snapshotCsdnDom(wc);
        runtime.lastStatus = {
          platform: 'csdn',
          url: snap.url,
          state: snap.state,
          zoomFactor: wc.getZoomFactor()
        };
        sendCardStatus(runtime.lastStatus);

        if (!runtime.domVisibleReported && (snap.state === 'editor_ready' || snap.state === 'login_required')) {
          runtime.domVisibleReported = true;
          emitPerfEvent({
            event: 'editor_dom_visible',
            host: 'gaochuang-electron',
            platform: 'csdn',
            state: snap.state,
            elapsed_ms: Math.max(0, Date.now() - options.launchEpochMs),
            url: snap.url,
            timestamp_ms: Date.now()
          });
          if (runtime.pollTimer) {
            clearInterval(runtime.pollTimer);
            runtime.pollTimer = null;
          }
        }
      }
    } catch {
      // Ignore transient navigation errors
    } finally {
      runtime.pollInFlight = false;
    }
  }, 350);
}

async function refreshPlatformStatusOnce(platform: PlatformId): Promise<void> {
  const runtime = platforms.get(platform);
  if (!runtime || runtime.view.webContents.isDestroyed()) return;
  const wc = runtime.view.webContents;
  if (platform === 'xhs') {
    const snap = await snapshotXhsDom(wc);
    runtime.lastStatus = {
      platform: 'xhs',
      url: snap.url,
      state: snap.state,
      zoomFactor: wc.getZoomFactor(),
      bannerObserved: snap.bannerObserved,
      bannerText: snap.bannerText
    };
  } else {
    const snap = await snapshotCsdnDom(wc);
    runtime.lastStatus = {
      platform: 'csdn',
      url: snap.url,
      state: snap.state,
      zoomFactor: wc.getZoomFactor()
    };
  }
  sendCardStatus(runtime.lastStatus);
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

function createPlatformView(platform: PlatformId): WebContentsView {
  // Strictly sandboxed & context-isolated; platform-preload exposes ZERO globals to remote sites
  // and only forwards double-click screen coordinates for frameless board collapse/selection.
  // Default Electron User-Agent is intentionally preserved (no UA spoofing).
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'platform-preload.js'),
      partition: PARTITION,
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
    domVisibleReported: false,
    inputEchoReported: false,
    pollTimer: null,
    pollInFlight: false,
    lastStatus: {
      platform,
      url: PLATFORM_INITIAL_URLS[platform],
      state: 'loading',
      zoomFactor: 1
    }
  };
  platforms.set(platform, runtime);

  const wc = view.webContents;

  // Smart window-open routing: CSDN draft-box "编辑" returns into the same CSDN card;
  // OAuth / QR login popups open a parented child window sharing the same partition.
  wc.setWindowOpenHandler((details) => {
    const route = classifyWindowOpen(platform, details.url, details.features || '');
    if (route === 'in-card') {
      wc.loadURL(details.url).catch(() => null);
      return { action: 'deny' };
    }
    if (route === 'external') {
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
          partition: PARTITION,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false
        }
      }
    };
  });

  // Keep card zoom independent; while holding Ctrl, Ctrl+Wheel controls the canvas camera instead
  wc.setVisualZoomLevelLimits(1, 3).catch(() => null);
  attachCtrlCameraListener(wc);
  wc.on('zoom-changed', (_event, zoomDirection) => {
    if (ctrlCameraActive) return;
    const current = wc.getZoomFactor();
    const delta = zoomDirection === 'in' ? 0.1 : -0.1;
    applyZoom(platform, current + delta);
  });

  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt) {
      if (input.key === '=' || input.key === '+') {
        event.preventDefault();
        applyZoom(platform, wc.getZoomFactor() + 0.1);
        return;
      }
      if (input.key === '-') {
        event.preventDefault();
        applyZoom(platform, wc.getZoomFactor() - 0.1);
        return;
      }
      if (input.key === '0') {
        event.preventDefault();
        applyZoom(platform, 1.0);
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

  wc.on('did-navigate', (_e, url) => {
    runtime.lastStatus = { ...runtime.lastStatus, url };
    sendCardStatus(runtime.lastStatus);
    if (platform === 'csdn') {
      installCsdnEditorBackBridge(wc);
    }
    setTimeout(() => void refreshPlatformStatusOnce(platform), 500);
  });
  wc.on('did-navigate-in-page', (_e, url) => {
    runtime.lastStatus = { ...runtime.lastStatus, url };
    sendCardStatus(runtime.lastStatus);
  });
  wc.on('did-finish-load', () => {
    if (platform === 'csdn') {
      installCsdnEditorBackBridge(wc);
    }
    startDomVisibilityPolling(platform, runtime);
    void refreshPlatformStatusOnce(platform);
  });

  (canvasClipView || mainWindow!.contentView).addChildView(view);
  view.setBounds({ x: 380, y: 24, width: 480, height: 620 });
  wc.loadURL(PLATFORM_INITIAL_URLS[platform]).catch(() => null);
  return view;
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:get-bootstrap-info', (): BootstrapInfo => {
    const primaryDisplay = screen.getPrimaryDisplay();
    const contentBounds = mainWindow ? mainWindow.getContentBounds() : { x: 0, y: 0, width: 1500, height: 920 };
    return {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron || 'unknown',
      defaultUserAgent: app.userAgentFallback,
      userDataDir: options.userDataDir,
      projectFilePath: store.projectFilePath,
      recordingsDir: options.recordingsDir,
      scaleFactor: primaryDisplay.scaleFactor,
      contentBounds,
      pages: options.pages,
      theme: currentTheme
    };
  });

  ipcMain.handle('app:set-theme', (_event, theme: ThemeMode) => {
    const next: ThemeMode = theme === 'dark' ? 'dark' : 'light';
    applyWindowTheme(next);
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

  // Project & materials
  ipcMain.handle('project:load', () => store.loadProject());

  ipcMain.handle(
    'project:save',
    (
      _event,
      payload: { project: ProjectDocument; revisionReason?: string; revisionPlatform?: PlatformId | 'both' }
    ) => {
      const saved = store.saveProject(payload.project, payload.revisionReason, payload.revisionPlatform);
      return { ok: true, savedAt: saved.savedAt, project: saved.project };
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
    for (const filePath of res.filePaths.slice(0, 9)) {
      const asset = buildImageAsset(filePath);
      if (asset) images.push(asset);
    }
    return { canceled: false, images };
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

  // Agent settings & generation
  ipcMain.handle('agent:load-settings', () => store.loadSettings());
  ipcMain.handle('agent:save-settings', (_event, settings: AgentSettings) => {
    store.saveSettings(settings);
    return { ok: true };
  });

  ipcMain.handle('agent:generate-drafts', async (_event, req: GenerateDualRequest) => {
    const settings = store.loadSettings();
    return generatePlatformDrafts(req, settings);
  });

  ipcMain.handle('agent:rewrite-draft', async (_event, req: RewriteParagraphRequest) => {
    const settings = store.loadSettings();
    return rewritePlatformDraft(req, settings);
  });

  // Card bounds & resize/drag shield
  ipcMain.on('cards:sync-bounds', (_event, cards: CardBoundsPayload[]) => {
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

      if (zChanged) {
        hostView.addChildView(runtime.view);
      }
      runtime.view.setBounds({
        x: Math.round(item.x || 0),
        y: Math.round(item.y || 0) - yOffset,
        width: Math.max(0, Math.round(item.width || 0)),
        height: Math.max(0, Math.round(item.height || 0))
      });
      runtime.view.setVisible(Boolean(item.visible));
    }

    if (zChanged) {
      raiseTopmostViews();
    }
  });

  ipcMain.on('dock:set-state', (_event, state: DockState) => {
    if (state === 'hidden' || state === 'pill' || state === 'expanded') {
      animateDockToState(state, false);
    }
  });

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
      const viewBounds = matchedView.getBounds();
      const yOffset = canvasClipView ? TITLEBAR_HEIGHT : 0;
      const contentX = Math.round(payload.screenX - content.x);
      const contentY = Math.round(payload.screenY - content.y);
      const localX = contentX - viewBounds.x;
      const localY = contentY - (viewBounds.y + yOffset);
      const zone: 'top-left' | 'body' = localX <= 56 && localY <= 56 ? 'top-left' : 'body';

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
      _event,
      payload: {
        type: 'down' | 'move' | 'up' | 'wheel' | 'dblclick';
        screenX: number;
        screenY: number;
        buttons: number;
        deltaX?: number;
        deltaY?: number;
      }
    ) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const content = mainWindow.getContentBounds();
      const contentX = Math.round(payload.screenX - content.x);
      const contentY = Math.round(payload.screenY - content.y);

      if (
        !ctrlCameraActive &&
        !shiftZoomActive &&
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
          deltaX: payload.deltaX,
          deltaY: payload.deltaY
        });
      }
    }
  );

  ipcMain.on('cards:navigate', (_event, payload: { platform: PlatformId; url: string }) => {
    const runtime = platforms.get(payload.platform);
    if (runtime && !runtime.view.webContents.isDestroyed() && typeof payload.url === 'string') {
      runtime.view.webContents.loadURL(payload.url).catch(() => null);
    }
  });

  ipcMain.on('cards:go-back', (_event, platform: PlatformId) => {
    const runtime = platforms.get(platform);
    if (!runtime || runtime.view.webContents.isDestroyed()) return;
    const wc = runtime.view.webContents;
    const nav = wc.navigationHistory;
    const entries = nav.getAllEntries().map((entry) => entry.url);
    const activeIdx = nav.getActiveIndex();
    const decision = resolveCardBackAction(platform, wc.getURL(), entries, activeIdx);

    if (decision.action === 'go-to-index') {
      nav.goToIndex(decision.index);
    } else if (decision.action === 'navigate-home') {
      wc.loadURL(decision.url).catch(() => null);
    }
  });

  ipcMain.on('cards:reload', (_event, platform: PlatformId) => {
    const runtime = platforms.get(platform);
    if (runtime && !runtime.view.webContents.isDestroyed()) {
      runtime.view.webContents.reload();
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
      runtime.view.webContents.focus();
    }
  });

  // Platform Adapters (NEVER click Publish; strictly draft boundary)
  ipcMain.handle('adapter:inspect', async (_event, payload: { platform: PlatformId }) => {
    const runtime = platforms.get(payload.platform);
    if (!runtime || runtime.view.webContents.isDestroyed()) {
      return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
    }
    const res =
      payload.platform === 'xhs'
        ? await inspectXhsPage(runtime.view.webContents)
        : await inspectCsdnPage(runtime.view.webContents);
    await refreshPlatformStatusOnce(payload.platform);
    return res;
  });

  ipcMain.handle(
    'adapter:fill',
    async (_event, payload: { platform: PlatformId; draft: PlatformDraft; images: ImageAsset[] }) => {
      const runtime = platforms.get(payload.platform);
      if (!runtime || runtime.view.webContents.isDestroyed()) {
        return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
      }
      const res =
        payload.platform === 'xhs'
          ? await fillXhsDraft(runtime.view.webContents, payload.draft, payload.images)
          : await fillCsdnDraft(runtime.view.webContents, payload.draft, payload.images);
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
      await refreshPlatformStatusOnce(payload.platform);
      return res;
    }
  );

  ipcMain.handle(
    'adapter:save-draft',
    async (_event, payload: { platform: PlatformId; draft: PlatformDraft; images: ImageAsset[] }) => {
      const runtime = platforms.get(payload.platform);
      if (!runtime || runtime.view.webContents.isDestroyed()) {
        return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
      }
      const res =
        payload.platform === 'xhs'
          ? await saveXhsDraft(runtime.view.webContents, payload.draft, payload.images)
          : await saveCsdnDraft(runtime.view.webContents, payload.draft);
      await refreshPlatformStatusOnce(payload.platform);
      return res;
    }
  );

  ipcMain.handle(
    'adapter:verify-reopened',
    async (_event, payload: { platform: PlatformId; draft: PlatformDraft; images: ImageAsset[] }) => {
      const runtime = platforms.get(payload.platform);
      if (!runtime || runtime.view.webContents.isDestroyed()) {
        return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
      }
      const res =
        payload.platform === 'xhs'
          ? await verifyXhsReopenedDraft(runtime.view.webContents, payload.draft, payload.images)
          : await verifyCsdnReopenedDraft(runtime.view.webContents, payload.draft, payload.images);
      await refreshPlatformStatusOnce(payload.platform);
      return res;
    }
  );

  ipcMain.handle('adapter:probe-input-echo', async (_event, payload: { platform: PlatformId }) => {
    const runtime = platforms.get(payload.platform);
    if (!runtime || runtime.view.webContents.isDestroyed()) {
      return { ok: false, platform: payload.platform, status: 'view_missing', message: '目标平台视图未创建。' };
    }
    return payload.platform === 'xhs'
      ? probeXhsInputEcho(runtime.view.webContents)
      : probeCsdnInputEcho(runtime.view.webContents);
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
          { label: '折叠 / 展开左侧工作台', click: () => sendMenuCommand('toggle-sidebar') },
          { label: '重置画布视角 (100%)', click: () => sendMenuCommand('reset-camera') },
          { type: 'separator' },
          { label: '切换到「素材导入」', click: () => sendMenuCommand('tab-material') },
          { label: '切换到「稿件与交付」', click: () => sendMenuCommand('tab-draft') },
          { label: '切换到「设置与自检」', click: () => sendMenuCommand('tab-settings') },
          { type: 'separator' },
          { label: '刷新小红书页面', click: () => sendMenuCommand('reload-xhs') },
          { label: '刷新 CSDN 页面', click: () => sendMenuCommand('reload-csdn') },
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
        color: theme === 'dark' ? '#000000' : '#00000000',
        symbolColor: theme === 'dark' ? '#E5E5E7' : '#152947',
        height: 36
      });
    } catch {
      // setTitleBarOverlay is Windows/macOS specific
    }
  }
  applyDockGlassSurface(currentDockState);
}

function createDockView(): WebContentsView {
  // Initialize dockBackdropView's blur layer BEFORE adding dockView so dockView always composites cleanly on top
  dockBackdropView = new View();
  try {
    dockBackdropView.setBackgroundColor(currentTheme === 'dark' ? 'rgba(24, 24, 26, 0.22)' : 'rgba(238, 241, 246, 0.20)');
    dockBackdropView.setBackgroundBlur(22);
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

function createMainWindow(): void {
  mainWindow = new BaseWindow({
    width: 1520,
    height: 940,
    minWidth: 1020,
    minHeight: 680,
    center: true,
    show: false,
    backgroundColor: currentTheme === 'dark' ? '#121212' : '#F4F6F9',
    title: '稿窗',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: currentTheme === 'dark' ? '#000000' : '#00000000',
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
  mainWindow.contentView.addChildView(canvasClipView);
  syncUiViewBounds();

  if (options.devServerUrl) {
    uiView.webContents.loadURL(options.devServerUrl).catch(() => null);
  } else {
    uiView.webContents.loadFile(path.resolve(__dirname, '../../dist-renderer/index.html')).catch(() => null);
  }

  if (options.pages === 'dual' || options.pages === 'xhs') {
    createPlatformView('xhs');
  }
  if (options.pages === 'dual' || options.pages === 'csdn') {
    createPlatformView('csdn');
  }
  createDockView();

  const notifyResize = () => {
    syncUiViewBounds();
    animateDockToState(currentDockState, true);
    if (mainWindow && !mainWindow.isDestroyed() && uiView && !uiView.webContents.isDestroyed()) {
      uiView.webContents.send('window:resized', mainWindow.getContentBounds());
    }
  };

  mainWindow.on('resize', () => {
    notifyResize();
    setImmediate(notifyResize);
  });

  mainWindow.on('blur', () => {
    setCtrlCameraMode(false);
    setShiftZoomMode(false);
  });

  mainWindow.on('show', () => {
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
      mainWindow.show();
    }
  });

  mainWindow.on('closed', () => {
    clearShiftHoldTimer();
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
    for (const rt of platforms.values()) {
      if (rt.pollTimer) clearInterval(rt.pollTimer);
    }
    platforms.clear();
    canvasClipView = null;
    dockBackdropView = null;
    dockView = null;
    shieldView = null;
    uiView = null;
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  nativeTheme.themeSource = currentTheme;
  Menu.setApplicationMenu(null);
  registerIpcHandlers();
  createMainWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});
