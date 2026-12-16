import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DOUYIN_UPLOAD_URL, WECHAT_CHANNELS_UPLOAD_URL } from '../../shared/video-adapters';
import {
  KNOWN_PLATFORM_IDS,
  NOTE_CANVAS_LIMITS,
  PLATFORM_CARD_MODE,
  type MaterialNote,
  type NotePaperTone,
  type NoteCanvasPosition,
  type SavedWorkspaceCardLayout
} from '../../shared/creator-contract';
import {
  type NoteDropResult,
  isRecordedWorkflowWrite,
  workflowWriteDraftKey,
  type WorkflowWriteUpdate,
  type WorkspaceCardSnapshot
} from '../../shared/creator-prototype';
import {
  arrangeWorkflowCards,
  buildInitialCardsForViewport,
  buildWorkspaceLayoutSnapshot,
  clampCameraToBoard,
  clampCardResize,
  clampCardToBoard,
  clampGroupDragDelta,
  clampNoteResize,
  clampNoteToBoard,
  computeFocusedCardLayout,
  computeWorkflowBoardBounds,
  computeWorkflowChoreographyTimings,
  DEFAULT_NOTE_HEIGHT,
  DEFAULT_NOTE_WIDTH,
  fitWorkflowWebViewport,
  getCardWorldFootprint,
  isWorkspaceFoldCorner,
  LOGO_TILE_SIZE,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  MIN_CARD_H,
  placeSingleNewCardWithinBoard,
  TITLEBAR_CLIP_Y,
  toSavedCardLayout,
  type FocusDockState,
  type WorkflowBoardBounds,
  type WorkspaceCameraState,
  type WorkspaceCardLayout,
  type WorkspaceResizeDir
} from '../../shared/workspace-layout';
import type {
  CardBoundsPayload,
  CardDblClickAction,
  DevtoAuthStatusView,
  ImageAsset,
  PlatformId,
  PlatformPageStatus,
  ProjectDocument,
  ShieldPointerEvent,
  TikTokAuthStatusView,
  WechatMpAuthStatusView,
  YouTubeAuthStatus
} from '../../shared/types';
import { YouTubeCard } from './YouTubeCard';
import { WechatMpCard } from './WechatMpCard';
import { DevtoCard } from './DevtoCard';
import { TikTokCard } from './TikTokCard';
import { CanvasMaterialFace } from './CanvasMaterialFace';
import { PlatformBrandIcon } from './PlatformBrandIcon';

/** 原生渲染卡片（非 WebContentsView 覆盖）：YouTube 与公众号都在 renderer 内直接画。 */
function isNativeCardPlatform(platform: PlatformId): boolean {
  return PLATFORM_CARD_MODE[platform] === 'native-card';
}

type CardLayout = WorkspaceCardLayout;
type CameraState = WorkspaceCameraState;

interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type ResizeDir = WorkspaceResizeDir;

interface ActiveInteraction {
  kind: 'group-drag' | 'resize' | 'pan' | 'marquee';
  dir?: ResizeDir;
  platform?: PlatformId;
  startClientX: number;
  startClientY: number;
  movedEnough: boolean;
  origLeft: number;
  origTop: number;
  origWidth: number;
  origHeight: number;
  origPanX: number;
  origPanY: number;
  origZoom: number;
  groupOrigins?: Partial<Record<PlatformId, { left: number; top: number }>>;
  noteOrigins?: Record<string, NoteCanvasPosition>;
  noteDrafts?: Record<string, NoteCanvasPosition>;
  noteId?: string;
}

interface WorkspaceCanvasProps {
  pages: 'dual' | 'xhs' | 'csdn';
  project: ProjectDocument | null;
  youtubeAuth: YouTubeAuthStatus | null;
  wechatMpAuth: WechatMpAuthStatusView | null;
  devtoAuth: DevtoAuthStatusView | null;
  tiktokAuth: TikTokAuthStatusView | null;
  pageStatuses: Record<PlatformId, PlatformPageStatus>;
  notes: MaterialNote[];
  images: ImageAsset[];
  resetCameraTick: number;
  onSelectActivePlatform: (platform: PlatformId) => void;
  onRemoveNoteFromCanvas: (noteId: string) => void;
  onChangeNotePaperTone: (noteId: string, tone: NotePaperTone) => void;
  onNoteLayoutError: (message: string) => void;
  onShowToast: (message: string) => void;
}

interface FocusSession {
  platform: PlatformId;
  preFocusCamera: CameraState;
  preFocusCards: CardLayout[];
  preFocusCreatorOpen: boolean;
  preFocusWorkflowFramed: PlatformId[];
}

function easeInOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function easeOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return 1 - Math.pow(1 - u, 3);
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const Q_BOUNCE_EXPAND_MS = 450;
const Q_BOUNCE_COLLAPSE_MS = 430;
const RESIZE_DIRECTIONS: ResizeDir[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];

const RESIZE_CURSORS: Record<ResizeDir, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize'
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function rectsIntersect(a: ScreenRect, b: ScreenRect): boolean {
  return (
    a.left < b.left + b.width &&
    a.left + a.width > b.left &&
    a.top < b.top + b.height &&
    a.top + a.height > b.top
  );
}

function getNoteSize(position: NoteCanvasPosition) {
  return { width: position.width ?? DEFAULT_NOTE_WIDTH, height: position.height ?? DEFAULT_NOTE_HEIGHT };
}

function getNoteRect(position: NoteCanvasPosition, camera: CameraState): ScreenRect {
  const { width, height } = getNoteSize(position);
  return {
    left: Math.round(camera.panX + position.canvasX * camera.zoom),
    top: Math.round(camera.panY + position.canvasY * camera.zoom),
    width: Math.round(width * camera.zoom),
    height: Math.round(height * camera.zoom)
  };
}

function resolveTargetPlatforms(pages: 'dual' | 'xhs' | 'csdn', project: ProjectDocument | null): PlatformId[] {
  if (pages === 'xhs') return ['xhs'];
  if (pages === 'csdn') return ['csdn'];
  if (project && Array.isArray(project.openPlatforms)) {
    return project.openPlatforms;
  }
  return ['xhs', 'csdn'];
}


function createPlatformRecord<T>(value: T): Record<PlatformId, T> {
  return {
    xhs: value,
    csdn: value,
    douyin: value,
    youtube: value,
    kuaishou: value,
    bilibili: value,
    'wechat-channels': value,
    'wechat-mp': value,
    devto: value,
    juejin: value,
    zhihu: value,
    tiktok: value
  };
}

export const WorkspaceCanvas: React.FC<WorkspaceCanvasProps> = ({
  pages,
  project,
  youtubeAuth,
  wechatMpAuth,
  devtoAuth,
  tiktokAuth,
  pageStatuses,
  notes,
  images,
  resetCameraTick,
  onSelectActivePlatform,
  onRemoveNoteFromCanvas,
  onChangeNotePaperTone,
  onNoteLayoutError,
  onShowToast
}) => {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const workflowLayoutAck = useRef<string | null>(null);
  const workflowFramedCards = useRef(new Set<PlatformId>());
  const [workflowFitVersion, setWorkflowFitVersion] = useState(0);
  const [workflowWrites, setWorkflowWrites] = useState<Partial<Record<PlatformId, WorkflowWriteUpdate>>>({});
  const bodySlotRefs = useRef<Record<PlatformId, HTMLDivElement | null>>(createPlatformRecord(null));
  const zCounterRef = useRef(20);
  const interactionRef = useRef<ActiveInteraction | null>(null);
  const lastAppliedZoomRef = useRef<Record<PlatformId, number>>(createPlatformRecord(1));
  const lastSelectionCursorRef = useRef<string>('default');
  const bounceTimersRef = useRef<Record<PlatformId, number | null>>(createPlatformRecord(null));
  const rememberedCardsRef = useRef<Partial<Record<PlatformId, SavedWorkspaceCardLayout>>>(
    project?.workspaceLayout?.cards ? { ...project.workspaceLayout.cards } : {}
  );

  const [cards, setCards] = useState<CardLayout[]>(() => {
    const initialW = typeof window !== 'undefined' ? window.innerWidth || 1520 : 1520;
    const initialH = typeof window !== 'undefined' ? window.innerHeight || 940 : 940;
    return buildInitialCardsForViewport(
      resolveTargetPlatforms(pages, project),
      project?.workspaceLayout?.cards,
      initialW,
      initialH
    );
  });
  const [camera, setCamera] = useState<CameraState>(() => {
    const initialW = typeof window !== 'undefined' ? window.innerWidth || 1520 : 1520;
    const initialH = typeof window !== 'undefined' ? window.innerHeight || 940 : 940;
    const savedCam = project?.workspaceLayout?.camera;
    return clampCameraToBoard(savedCam ?? { panX: 0, panY: 0, zoom: 1 }, initialW, initialH);
  });
  const [ctrlMode, setCtrlMode] = useState(false);
  const [shiftZoomMode, setShiftZoomMode] = useState(false);
  const [altFocusMode, setAltFocusMode] = useState(false);
  const [focusedPlatform, setFocusedPlatform] = useState<PlatformId | null>(null);
  const focusSessionRef = useRef<FocusSession | null>(null);
  const lastAltFocusAtRef = useRef(0);
  const dockStateRef = useRef<FocusDockState>('hidden');
  const creatorOpenRef = useRef(false);
  const motionRafRef = useRef<number | null>(null);
  const motionTokenRef = useRef(0);
  const [shiftHoveredPlatform, setShiftHoveredPlatform] = useState<PlatformId | null>(null);
  const [shiftHoveredNoteId, setShiftHoveredNoteId] = useState<string | null>(null);
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>([]);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [notePreviews, setNotePreviews] = useState<Record<string, NoteCanvasPosition>>({});
  const [marqueeRect, setMarqueeRect] = useState<ScreenRect | null>(null);
  const [isDraggingSelection, setIsDraggingSelection] = useState(false);
  const [qBouncing, setQBouncing] = useState<Record<PlatformId, boolean>>(createPlatformRecord(false));
  const [workspaceSize, setWorkspaceSize] = useState({ width: 0, height: 0 });
  const [dropHitPlatform, setDropHitPlatform] = useState<PlatformId | null>(null);
  const dropHitTimerRef = useRef<number | null>(null);
  const hydratedProjectLayoutRef = useRef(false);
  const workspaceSizeRef = useRef(workspaceSize);
  workspaceSizeRef.current = workspaceSize;
  const projectRef = useRef(project);
  projectRef.current = project;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const [loginWindowStage, setLoginWindowStage] = useState<Partial<Record<PlatformId, 'open' | 'returned'>>>({});
  const pageStatusesRef = useRef(pageStatuses);
  pageStatusesRef.current = pageStatuses;
  const ctrlModeRef = useRef(ctrlMode);
  ctrlModeRef.current = ctrlMode;
  const shiftZoomModeRef = useRef(shiftZoomMode);
  shiftZoomModeRef.current = shiftZoomMode;
  const altFocusModeRef = useRef(altFocusMode);
  altFocusModeRef.current = altFocusMode;
  const selectedPlatformsRef = useRef(selectedPlatforms);
  selectedPlatformsRef.current = selectedPlatforms;
  const selectedNoteIdsRef = useRef(selectedNoteIds);
  selectedNoteIdsRef.current = selectedNoteIds;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const notePreviewsRef = useRef(notePreviews);
  const noteLayoutErrorRef = useRef(onNoteLayoutError);
  noteLayoutErrorRef.current = onNoteLayoutError;
  const noteZoomTimersRef = useRef(new Map<string, number>());
  const qBouncingRef = useRef(qBouncing);
  qBouncingRef.current = qBouncing;

  const getViewportDimensions = useCallback(() => {
    const el = canvasRef.current;
    const width = el?.clientWidth || workspaceSizeRef.current.width || window.innerWidth || 1520;
    const height = el?.clientHeight || workspaceSizeRef.current.height || window.innerHeight || 940;
    return { width, height };
  }, []);

  const getCurrentBoard = useCallback((): WorkflowBoardBounds => {
    const { width, height } = getViewportDimensions();
    return computeWorkflowBoardBounds(width, height);
  }, [getViewportDimensions]);

  const persistWorkspaceLayout = useCallback(
    (nextCards: readonly CardLayout[], nextCamera: CameraState, immediate: boolean) => {
      // Never pollute persisted layout with temporary focus mode coordinates.
      if (focusSessionRef.current) return;
      const board = getCurrentBoard();
      for (const card of nextCards) {
        rememberedCardsRef.current[card.platform] = toSavedCardLayout(card);
      }
      const snapshot = buildWorkspaceLayoutSnapshot(
        nextCards,
        rememberedCardsRef.current,
        nextCamera,
        board
      );
      if (immediate) {
        void window.gaoChuangApi.saveWorkspaceLayout(snapshot).catch(() => null);
      } else {
        window.gaoChuangApi.stageWorkspaceLayout(snapshot);
      }
    },
    [getCurrentBoard]
  );

  const cancelWorkspaceMotion = useCallback(() => {
    motionTokenRef.current += 1;
    if (motionRafRef.current !== null) {
      cancelAnimationFrame(motionRafRef.current);
      motionRafRef.current = null;
    }
  }, []);

  const updateNotePreviews = useCallback((updates: Record<string, NoteCanvasPosition>) => {
    const next = { ...notePreviewsRef.current, ...updates };
    notePreviewsRef.current = next;
    setNotePreviews(next);
  }, []);

  const clearNotePreviews = useCallback((updates: Record<string, NoteCanvasPosition> | undefined) => {
    if (!updates) return;
    const next = { ...notePreviewsRef.current };
    for (const id of Object.keys(updates)) {
      if (next[id] === updates[id]) delete next[id];
    }
    notePreviewsRef.current = next;
    setNotePreviews(next);
  }, []);

  const saveNoteLayouts = useCallback((noteIds: string[]) => {
    const board = getCurrentBoard();
    const committed: Record<string, NoteCanvasPosition> = {};
    for (const id of noteIds) {
      const timer = noteZoomTimersRef.current.get(id);
      if (timer !== undefined) window.clearTimeout(timer);
      noteZoomTimersRef.current.delete(id);
      const preview = notePreviewsRef.current[id];
      if (preview) committed[id] = clampNoteToBoard(preview, board);
    }
    const updates = Object.entries(committed).map(([noteId, position]) => ({ noteId, position }));
    if (!updates.length) return;
    void window.gaoChuangApi.updateCanvasNotes(updates).then((result) => {
      if (!result.ok) noteLayoutErrorRef.current(result.error || '便签布局保存失败。');
    }).catch(() => {
      noteLayoutErrorRef.current('便签布局保存失败。');
    }).finally(() => clearNotePreviews(committed));
  }, [clearNotePreviews, getCurrentBoard]);

  useEffect(() => {
    const timers = noteZoomTimersRef.current;
    const flushOnUnload = () => {
      const board = getCurrentBoard();
      const pendingNotes = Object.entries(notePreviewsRef.current).map(([noteId, position]) => ({
        noteId,
        position: clampNoteToBoard(position, board)
      }));
      if (pendingNotes.length > 0) {
        window.gaoChuangApi.stageCanvasNotes(pendingNotes);
      }
      const activeInter = interactionRef.current;
      if (activeInter && activeInter.movedEnough && activeInter.kind !== 'marquee') {
        persistWorkspaceLayout(cardsRef.current, cameraRef.current, false);
      }
    };
    window.addEventListener('beforeunload', flushOnUnload);
    window.addEventListener('pagehide', flushOnUnload);
    return () => {
      cancelWorkspaceMotion();
      window.removeEventListener('beforeunload', flushOnUnload);
      window.removeEventListener('pagehide', flushOnUnload);
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, [cancelWorkspaceMotion, getCurrentBoard, persistWorkspaceLayout]);

  // Keep native selection shield in sync with selectedPlatforms so selected boards can be dragged smoothly over WebContentsViews
  useEffect(() => {
    const active = selectedPlatforms.length > 0;
    lastSelectionCursorRef.current = 'default';
    window.gaoChuangApi.setSelectionShield(active, 'default');
    return () => {
      if (active) {
        window.gaoChuangApi.setSelectionShield(false);
      }
    };
  }, [selectedPlatforms.length > 0]);

  useEffect(() => {
    const offDrop = window.gaoChuangApi.onNoteDropped((res: NoteDropResult) => {
      if (res.kind === 'platform-card') {
        setDropHitPlatform(res.output.platformId);
        if (dropHitTimerRef.current !== null) {
          window.clearTimeout(dropHitTimerRef.current);
        }
        dropHitTimerRef.current = window.setTimeout(() => {
          dropHitTimerRef.current = null;
          setDropHitPlatform(null);
        }, 1600);
      }
    });

    return () => {
      offDrop();
      if (dropHitTimerRef.current !== null) {
        window.clearTimeout(dropHitTimerRef.current);
      }
    };
  }, []);

  // Hydrate saved cards & camera ONCE when both project and real viewport size are ready (never overwrites saved positions)
  useEffect(() => {
    if (!project || workspaceSize.width <= 0 || workspaceSize.height <= 0 || hydratedProjectLayoutRef.current) {
      return;
    }
    hydratedProjectLayoutRef.current = true;
    const savedCards = project.workspaceLayout?.cards;
    if (savedCards) {
      rememberedCardsRef.current = { ...savedCards };
    }
    const board = computeWorkflowBoardBounds(workspaceSize.width, workspaceSize.height);
    const targetPlatforms = resolveTargetPlatforms(pages, project);
    const hydratedCards = buildInitialCardsForViewport(
      targetPlatforms,
      savedCards,
      workspaceSize.width,
      workspaceSize.height,
      board
    );
    zCounterRef.current = hydratedCards.reduce((acc, c) => Math.max(acc, c.zOrder), 20);
    cardsRef.current = hydratedCards;
    setCards(hydratedCards);

    const nextCam = clampCameraToBoard(
      project.workspaceLayout?.camera ?? { panX: 0, panY: 0, zoom: 1 },
      workspaceSize.width,
      workspaceSize.height,
      board
    );
    cameraRef.current = nextCam;
    setCamera(nextCam);
  }, [pages, project, workspaceSize.height, workspaceSize.width]);

  useEffect(() => {
    const offToggle = window.gaoChuangApi.onPlatformCardToggleRequested(({ platform, open }) => {
      const board = getCurrentBoard();
      const prev = cardsRef.current;
      const existing = prev.find((c) => c.platform === platform);
      let nextCards = prev;
      let changed = false;

      if (open) {
        zCounterRef.current += 1;
        const nextZ = zCounterRef.current;
        if (existing) {
          nextCards = prev.map((c) =>
            c.platform === platform
              ? clampCardToBoard({ ...c, collapsed: false, zOrder: nextZ }, board)
              : c
          );
          changed = true;
        } else {
          const card = placeSingleNewCardWithinBoard(
            platform,
            prev,
            rememberedCardsRef.current[platform],
            nextZ,
            board
          );
          nextCards = [...prev, card];
          changed = true;
        }
        onSelectActivePlatform(platform);
      } else if (existing) {
        rememberedCardsRef.current[platform] = toSavedCardLayout(existing);
        nextCards = prev.filter((c) => c.platform !== platform);
        changed = true;
        setSelectedPlatforms((sel) => sel.filter((p) => p !== platform));
      }

      if (changed) {
        cardsRef.current = nextCards;
        setCards(nextCards);
        persistWorkspaceLayout(nextCards, cameraRef.current, true);
      }
    });
    return () => offToggle();
  }, [getCurrentBoard, onSelectActivePlatform, persistWorkspaceLayout]);

  useEffect(() => {
    return () => {
      for (const p of KNOWN_PLATFORM_IDS) {
        const t = bounceTimersRef.current[p];
        if (t !== null) window.clearTimeout(t);
      }
    };
  }, []);

  const getCardScreenRect = useCallback((card: CardLayout, cam?: CameraState): ScreenRect => {
    const c = cam || cameraRef.current;
    const left = Math.round(c.panX + card.left * c.zoom);
    const top = Math.round(c.panY + card.top * c.zoom);
    if (card.collapsed) {
      const tile = Math.max(28, Math.round(LOGO_TILE_SIZE * c.zoom));
      const b = getCurrentBoard();
      const minLeft = Math.round(c.panX + b.minX * c.zoom);
      const maxLeft = Math.max(minLeft, Math.round(c.panX + b.maxX * c.zoom) - tile);
      const minTop = Math.round(c.panY + b.minY * c.zoom);
      const maxTop = Math.max(minTop, Math.round(c.panY + b.maxY * c.zoom) - tile);
      return { left: clamp(left, minLeft, maxLeft), top: clamp(top, minTop, maxTop), width: tile, height: tile };
    }
    if (isNativeCardPlatform(card.platform)) {
      return { left, top, width: card.width * c.zoom, height: card.height * c.zoom };
    }
    return {
      left,
      top,
      width: Math.max(48, Math.round(card.width * c.zoom)),
      height: Math.max(36, Math.round(card.height * c.zoom))
    };
  }, [getCurrentBoard]);

  const syncNativeBounds = useCallback((snapshot?: CardLayout[]) => {
    const list = snapshot || cardsRef.current;
    const bouncing = qBouncingRef.current;
    const canvasEl = canvasRef.current;
    const viewW = canvasEl ? canvasEl.clientWidth : window.innerWidth;
    const viewH = canvasEl ? canvasEl.clientHeight : window.innerHeight;

    const canvasRectDom = canvasEl
      ? canvasEl.getBoundingClientRect()
      : { left: 0, top: 0, width: viewW, height: viewH };

    const geometryCards: WorkspaceCardSnapshot[] = [];
    const payload: CardBoundsPayload[] = list.map((card) => {
      const slot = bodySlotRefs.current[card.platform];
      const fallbackRect = getCardScreenRect(card, cameraRef.current);
      const rect = slot
        ? slot.getBoundingClientRect()
        : {
            left: canvasRectDom.left + fallbackRect.left,
            top: canvasRectDom.top + fallbackRect.top,
            right: canvasRectDom.left + fallbackRect.left + fallbackRect.width,
            bottom: canvasRectDom.top + fallbackRect.top + fallbackRect.height,
            width: fallbackRect.width,
            height: fallbackRect.height
          };

      const w = Math.max(0, Math.round(rect.width));
      const h = Math.max(0, Math.round(rect.height));
      const visible =
        !card.collapsed &&
        !bouncing[card.platform] &&
        rect.width > 12 &&
        rect.height > 12 &&
        rect.right > 0 &&
        rect.left < viewW &&
        rect.bottom > TITLEBAR_CLIP_Y &&
        rect.top < viewH;

      const pageState =
        card.platform === 'youtube'
          ? youtubeAuth?.authorized
            ? 'editor_ready'
            : 'login_required'
          : card.platform === 'wechat-mp'
            ? wechatMpAuth?.configured
              ? 'unknown'
              : 'login_required'
            : card.platform === 'devto'
              ? devtoAuth?.authorized
                ? 'editor_ready'
                : 'login_required'
              : card.platform === 'tiktok'
                ? tiktokAuth?.authorized
                  ? 'editor_ready'
                  : 'login_required'
                : pageStatusesRef.current[card.platform]?.state || 'unknown';

      geometryCards.push({
        platform: card.platform,
        displayName: card.displayName,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: w,
        height: h,
        visible,
        collapsed: card.collapsed,
        zOrder: card.zOrder,
        pageState
      });

      return {
        platform: card.platform,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: w,
        height: h,
        visible,
        zOrder: card.zOrder
      };
    });
    window.gaoChuangApi.syncCardBounds(payload.filter((item) => PLATFORM_CARD_MODE[item.platform] === 'webview'));
    window.gaoChuangApi.syncWorkspaceGeometry({
      canvasRect: {
        x: Math.round(canvasRectDom.left),
        y: Math.round(canvasRectDom.top),
        width: Math.round(canvasRectDom.width),
        height: Math.round(canvasRectDom.height)
      },
      camera: { ...cameraRef.current },
      cards: geometryCards
    });
  }, [getCardScreenRect, youtubeAuth?.authorized, wechatMpAuth?.authorized, wechatMpAuth?.configured, devtoAuth?.authorized, tiktokAuth?.authorized]);

  useEffect(() => {
    let active = true;
    void window.gaoChuangApi.getCreatorRuntimeState().then(({ activeRun }) => {
      if (!active || workflowFramedCards.current.size || !activeRun?.workspaceWorkflow) return;
      workflowFramedCards.current = new Set(activeRun.platformIds);
      setWorkflowFitVersion(v => v + 1);
    }).catch(() => {});
    const offArrange = window.gaoChuangApi.onWorkflowArrange(({ layoutId, platformIds, dockWidth }) => {
      cancelWorkspaceMotion();
      // If Focus Mode was active, cleanly clear it before choreographing into workflow grid
      if (focusSessionRef.current) {
        focusSessionRef.current = null;
        setFocusedPlatform(null);
      }
      if (workflowLayoutAck.current) {
        window.gaoChuangApi.ackWorkflowLayout(workflowLayoutAck.current);
        workflowLayoutAck.current = null;
      }

      const { width, height } = getViewportDimensions();
      const startCards = cardsRef.current;
      const startCamera = { ...cameraRef.current };
      const target = arrangeWorkflowCards(platformIds, startCards, width, height, dockWidth);

      for (const id of platformIds) {
        const timer = bounceTimersRef.current[id];
        if (timer !== null) window.clearTimeout(timer);
        bounceTimersRef.current[id] = null;
        lastAppliedZoomRef.current[id] = 0;
      }
      setQBouncing(createPlatformRecord(false));
      setSelectedPlatforms([]);
      setSelectedNoteIds([]);
      setWorkflowWrites({});
      workflowFramedCards.current = new Set(platformIds);
      zCounterRef.current = target.cards.reduce((z, card) => Math.max(z, card.zOrder), 20);

      const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced) {
        workflowLayoutAck.current = layoutId;
        cameraRef.current = target.camera;
        cardsRef.current = target.cards;
        setCamera(target.camera);
        setCards(target.cards);
        persistWorkspaceLayout(target.cards, target.camera, true);
        return;
      }

      // Build continuous start geometry for existing cards & gentle rise-in for newly spawned cards
      const existingMap = new Map(startCards.map((c) => [c.platform, c]));
      const targetOrder = new Map(platformIds.map((pid, idx) => [pid, idx]));
      const startMap = new Map<PlatformId, { left: number; top: number; width: number; height: number }>();
      for (const card of target.cards) {
        const prev = existingMap.get(card.platform);
        if (prev) {
          const foot = getCardWorldFootprint(prev);
          startMap.set(card.platform, { left: prev.left, top: prev.top, width: foot.width, height: foot.height });
        } else {
          const spawnW = Math.round(card.width * 0.88);
          const spawnH = Math.round(card.height * 0.88);
          startMap.set(card.platform, {
            left: card.left + Math.round((card.width - spawnW) / 2),
            top: card.top + Math.round(86 / Math.max(0.25, target.camera.zoom)),
            width: spawnW,
            height: spawnH
          });
        }
      }

      const timings = computeWorkflowChoreographyTimings(platformIds.length);
      const token = ++motionTokenRef.current;
      const startedAt = performance.now();
      const midCamera: CameraState = {
        panX: lerpNum(startCamera.panX, target.camera.panX, 0.92),
        panY: lerpNum(startCamera.panY, target.camera.panY, 0.92),
        zoom: lerpNum(startCamera.zoom, target.camera.zoom, 0.92)
      };
      const settleStart = Math.max(timings.cameraLeadDurationMs, timings.totalDurationMs - timings.settleDurationMs);

      const step = (now: number) => {
        if (motionTokenRef.current !== token) return;
        const elapsed = Math.max(0, now - startedAt);
        const done = elapsed >= timings.totalDurationMs;

        // Overlapping camera choreography: smooth lead move + final gentle framing micro-settle
        let frameCamera: CameraState;
        if (done) {
          frameCamera = target.camera;
        } else if (elapsed <= timings.cameraLeadDurationMs) {
          const ct = easeInOutCubic(elapsed / timings.cameraLeadDurationMs);
          frameCamera = {
            panX: lerpNum(startCamera.panX, midCamera.panX, ct),
            panY: lerpNum(startCamera.panY, midCamera.panY, ct),
            zoom: lerpNum(startCamera.zoom, midCamera.zoom, ct)
          };
        } else if (elapsed < settleStart) {
          frameCamera = midCamera;
        } else {
          const st = easeOutCubic((elapsed - settleStart) / Math.max(1, timings.totalDurationMs - settleStart));
          frameCamera = {
            panX: lerpNum(midCamera.panX, target.camera.panX, st),
            panY: lerpNum(midCamera.panY, target.camera.panY, st),
            zoom: lerpNum(midCamera.zoom, target.camera.zoom, st)
          };
        }

        const frameCards = done
          ? target.cards
          : target.cards.map((card) => {
              const idx = targetOrder.get(card.platform);
              if (idx === undefined) return card;
              const origin = startMap.get(card.platform);
              if (!origin) return card;
              const cardStart = timings.cardStartOffsetMs + idx * timings.staggerMs;
              const rawT = (elapsed - cardStart) / timings.cardDurationMs;
              const t = easeInOutCubic(rawT);
              return {
                ...card,
                collapsed: false,
                left: lerpNum(origin.left, card.left, t),
                top: lerpNum(origin.top, card.top, t),
                width: Math.max(LOGO_TILE_SIZE, lerpNum(origin.width, card.width, t)),
                height: Math.max(LOGO_TILE_SIZE, lerpNum(origin.height, card.height, t))
              };
            });

        cameraRef.current = frameCamera;
        cardsRef.current = frameCards;
        setCamera(frameCamera);
        setCards(frameCards);

        if (!done) {
          motionRafRef.current = requestAnimationFrame(step);
        } else {
          motionRafRef.current = null;
          workflowLayoutAck.current = layoutId;
          setWorkflowFitVersion((v) => v + 1);
          persistWorkspaceLayout(target.cards, target.camera, true);
        }
      };

      motionRafRef.current = requestAnimationFrame(step);
    });
    const offWrite = window.gaoChuangApi.onWorkflowWriteUpdate((update) => {
      if (update.requestId) setWorkflowWrites((prior) => ({ ...prior, [update.platformId]: update }));
    });
    return () => { active = false; offArrange(); offWrite(); };
  }, [cancelWorkspaceMotion, getViewportDimensions, persistWorkspaceLayout]);

  const animateCardsAndCamera = useCallback(
    (
      toCamera: CameraState,
      toCards: CardLayout[],
      durationMs: number,
      onDone?: () => void
    ) => {
      cancelWorkspaceMotion();
      const fromCamera = { ...cameraRef.current };
      const fromMap = new Map(
        cardsRef.current.map((c) => {
          const foot = getCardWorldFootprint(c);
          return [c.platform, { left: c.left, top: c.top, width: foot.width, height: foot.height, collapsed: c.collapsed }];
        })
      );
      const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced || durationMs <= 0) {
        cameraRef.current = toCamera;
        cardsRef.current = toCards;
        setCamera(toCamera);
        setCards(toCards);
        onDone?.();
        return;
      }

      const token = ++motionTokenRef.current;
      const startedAt = performance.now();
      const tick = (now: number) => {
        if (motionTokenRef.current !== token) return;
        const rawT = (now - startedAt) / durationMs;
        const done = rawT >= 1;
        const t = done ? 1 : easeInOutCubic(rawT);
        const frameCamera: CameraState = done
          ? toCamera
          : {
              panX: lerpNum(fromCamera.panX, toCamera.panX, t),
              panY: lerpNum(fromCamera.panY, toCamera.panY, t),
              zoom: lerpNum(fromCamera.zoom, toCamera.zoom, t)
            };
        const frameCards = done
          ? toCards
          : toCards.map((card) => {
              const from = fromMap.get(card.platform);
              if (!from) return card;
              const targetFoot = getCardWorldFootprint(card);
              const keepExpandedDuringAnim = !(from.collapsed && card.collapsed);
              return {
                ...card,
                collapsed: !keepExpandedDuringAnim,
                left: lerpNum(from.left, card.left, t),
                top: lerpNum(from.top, card.top, t),
                width: Math.max(LOGO_TILE_SIZE, lerpNum(from.width, targetFoot.width, t)),
                height: Math.max(LOGO_TILE_SIZE, lerpNum(from.height, targetFoot.height, t))
              };
            });

        cameraRef.current = frameCamera;
        cardsRef.current = frameCards;
        setCamera(frameCamera);
        setCards(frameCards);
        if (!done) {
          motionRafRef.current = requestAnimationFrame(tick);
        } else {
          motionRafRef.current = null;
          onDone?.();
        }
      };
      motionRafRef.current = requestAnimationFrame(tick);
    },
    [cancelWorkspaceMotion]
  );

  const exitFocusMode = useCallback(() => {
    const session = focusSessionRef.current;
    if (!session) return;
    focusSessionRef.current = null;
    setFocusedPlatform(null);
    workflowFramedCards.current = new Set(session.preFocusWorkflowFramed);

    // Restore pre-focus coordinates while respecting any platform opened/closed during focus
    const preMap = new Map(session.preFocusCards.map((c) => [c.platform, c]));
    const restoredCards = cardsRef.current.map((current) => preMap.get(current.platform) ?? current);
    const { width, height } = getViewportDimensions();
    const board = computeWorkflowBoardBounds(width, height);
    const restoredCam = clampCameraToBoard(session.preFocusCamera, width, height, board);
    const clampedCards = restoredCards.map((c) => clampCardToBoard(c, board));

    if (session.preFocusCreatorOpen) {
      window.gaoChuangApi.setCreatorPanelOpen(true, 'focus-restore');
    }

    animateCardsAndCamera(restoredCam, clampedCards, 520, () => {
      lastAppliedZoomRef.current = createPlatformRecord(0);
      setWorkflowFitVersion((v) => v + 1);
    });
  }, [animateCardsAndCamera, getViewportDimensions]);

  const resetCameraToDefault = useCallback(() => {
    if (focusSessionRef.current) {
      exitFocusMode();
      return;
    }
    const { width, height } = getViewportDimensions();
    const board = computeWorkflowBoardBounds(width, height);
    const nextCamera = clampCameraToBoard({ panX: 0, panY: 0, zoom: 1 }, width, height, board);
    cameraRef.current = nextCamera;
    setCamera(nextCamera);
    persistWorkspaceLayout(cardsRef.current, nextCamera, true);
  }, [exitFocusMode, getViewportDimensions, persistWorkspaceLayout]);

  useEffect(() => {
    if (resetCameraTick > 0) {
      resetCameraToDefault();
    }
  }, [resetCameraTick, resetCameraToDefault]);

  const enterFocusMode = useCallback(
    (platform: PlatformId) => {
      const now = performance.now();
      if (now - lastAltFocusAtRef.current < 160) return;
      lastAltFocusAtRef.current = now;
      const existingSession = focusSessionRef.current;
      if (existingSession?.platform === platform) {
        exitFocusMode();
        return;
      }

      const targetCard = cardsRef.current.find((c) => c.platform === platform);
      if (!targetCard) return;

      // Cancel any ongoing drag/resize/marquee interaction cleanly
      if (interactionRef.current) {
        interactionRef.current = null;
        setMarqueeRect(null);
        setIsDraggingSelection(false);
        window.gaoChuangApi.setInteractionShield(false);
      }
      setSelectedPlatforms([]);
      setSelectedNoteIds([]);

      const session: FocusSession = existingSession
        ? { ...existingSession, platform }
        : {
            platform,
            preFocusCamera: { ...cameraRef.current },
            preFocusCards: cardsRef.current.map((c) => ({ ...c })),
            preFocusCreatorOpen: creatorOpenRef.current,
            preFocusWorkflowFramed: [...workflowFramedCards.current]
          };

      focusSessionRef.current = session;
      setFocusedPlatform(platform);

      if (!existingSession && creatorOpenRef.current) {
        window.gaoChuangApi.setCreatorPanelOpen(false, 'focus-mode');
      }

      const { width, height } = getViewportDimensions();
      const maxZ = cardsRef.current.reduce((m, c) => Math.max(m, c.zOrder), 20);
      const focused = computeFocusedCardLayout(targetCard, width, height, dockStateRef.current, maxZ + 12);

      // When switching directly from card A to card B, return card A to its pre-focus slot while enlarging card B
      const preMap = new Map(session.preFocusCards.map((c) => [c.platform, c]));
      const nextCards = cardsRef.current.map((c) => {
        if (c.platform === platform) return focused.card;
        if (existingSession && c.platform === existingSession.platform) {
          return preMap.get(c.platform) ?? c;
        }
        return c;
      });

      workflowFramedCards.current.delete(platform);
      lastAppliedZoomRef.current[platform] = 0;
      onSelectActivePlatform(platform);

      animateCardsAndCamera(focused.camera, nextCards, 540, () => {
        if (PLATFORM_CARD_MODE[platform] === 'webview') {
          window.gaoChuangApi.focusPlatformCard(platform);
        }
      });
    },
    [animateCardsAndCamera, exitFocusMode, getViewportDimensions, onSelectActivePlatform]
  );

  // Sync left dock & creator panel state for Focus Mode responsiveness
  useEffect(() => {
    void window.gaoChuangApi.getCreatorPanelState().then((st) => {
      creatorOpenRef.current = Boolean(st?.open);
    }).catch(() => {});

    const offDock = window.gaoChuangApi.onDockStateChanged((nextDock) => {
      dockStateRef.current = nextDock;
      const session = focusSessionRef.current;
      if (!session) return;
      const focusedCard = cardsRef.current.find((c) => c.platform === session.platform);
      if (!focusedCard) return;
      const { width, height } = getViewportDimensions();
      const target = computeFocusedCardLayout(focusedCard, width, height, nextDock, focusedCard.zOrder);
      const nextCards = cardsRef.current.map((c) => (c.platform === session.platform ? target.card : c));
      animateCardsAndCamera(target.camera, nextCards, 440);
    });

    const offCreator = window.gaoChuangApi.onCreatorPanelStateChanged((st) => {
      creatorOpenRef.current = Boolean(st?.open);
    });

    return () => {
      offDock();
      offCreator();
    };
  }, [animateCardsAndCamera, getViewportDimensions]);

  // Sync WebContentsView bounds immediately before paint (useLayoutEffect) so animations stay 100% locked to card frames
  React.useLayoutEffect(() => {
    syncNativeBounds(cards);
    if (workflowLayoutAck.current) {
      const ackId = workflowLayoutAck.current;
      workflowLayoutAck.current = null;
      requestAnimationFrame(() => {
        syncNativeBounds(cardsRef.current);
        window.gaoChuangApi.ackWorkflowLayout(ackId);
      });
    }
    for (const card of cards) {
      if (PLATFORM_CARD_MODE[card.platform] !== 'webview') continue;
      const slot = bodySlotRefs.current[card.platform]?.getBoundingClientRect();
      const targetZoom = workflowFramedCards.current.has(card.platform) && !card.collapsed && slot
        ? Math.round(clamp(fitWorkflowWebViewport(slot.width, slot.height) * card.userZoom, MIN_CAMERA_ZOOM, 2.5) * 100) / 100
        : Math.round(clamp(card.userZoom * camera.zoom, MIN_CAMERA_ZOOM, 2.5) * 100) / 100;
      if (Math.abs(lastAppliedZoomRef.current[card.platform] - targetZoom) >= 0.02) {
        lastAppliedZoomRef.current[card.platform] = targetZoom;
        void window.gaoChuangApi.setCardZoom(card.platform, targetZoom);
      }
    }
  }, [cards, camera, qBouncing, workspaceSize, syncNativeBounds, workflowWrites, workflowFitVersion]);

  const bringToFront = useCallback(
    (platform: PlatformId) => {
      zCounterRef.current += 1;
      const nextZ = zCounterRef.current;
      const nextCards = cardsRef.current.map((c) => (c.platform === platform ? { ...c, zOrder: nextZ } : c));
      cardsRef.current = nextCards;
      setCards(nextCards);
      persistWorkspaceLayout(nextCards, cameraRef.current, false);
      onSelectActivePlatform(platform);
    },
    [onSelectActivePlatform, persistWorkspaceLayout]
  );

  const triggerQBounce = useCallback((platform: PlatformId, durationMs: number) => {
    const prevTimer = bounceTimersRef.current[platform];
    if (prevTimer !== null) {
      window.clearTimeout(prevTimer);
    }
    setQBouncing((prev) => ({ ...prev, [platform]: true }));
    bounceTimersRef.current[platform] = window.setTimeout(() => {
      bounceTimersRef.current[platform] = null;
      setQBouncing((prev) => ({ ...prev, [platform]: false }));
    }, durationMs);
  }, []);

  const expandBoard = useCallback(
    (platform: PlatformId) => {
      bringToFront(platform);
      // Enable CSS Q-bounce transition first, then expand on next frame so Chromium always animates 54x54 -> WxH smoothly
      triggerQBounce(platform, Q_BOUNCE_EXPAND_MS);
      requestAnimationFrame(() => {
        const board = getCurrentBoard();
        const nextCards = cardsRef.current.map((c) =>
          c.platform === platform
            ? clampCardToBoard(
                { ...c, collapsed: false, height: Math.max(MIN_CARD_H, c.expandedHeight) },
                board
              )
            : c
        );
        cardsRef.current = nextCards;
        setCards(nextCards);
        persistWorkspaceLayout(nextCards, cameraRef.current, true);
      });
    },
    [bringToFront, getCurrentBoard, persistWorkspaceLayout, triggerQBounce]
  );

  const collapseBoard = useCallback(
    (platform: PlatformId) => {
      if (focusSessionRef.current?.platform === platform) {
        exitFocusMode();
        return;
      }
      setSelectedPlatforms((prev) => prev.filter((p) => p !== platform));
      // Hide WebContentsView & enable CSS Q-bounce transition first, then collapse WxH -> 54x54 on next frame
      triggerQBounce(platform, Q_BOUNCE_COLLAPSE_MS);
      requestAnimationFrame(() => {
        const board = getCurrentBoard();
        const nextCards = cardsRef.current.map((c) =>
          c.platform === platform
            ? clampCardToBoard({ ...c, collapsed: true, expandedHeight: c.height }, board)
            : c
        );
        cardsRef.current = nextCards;
        setCards(nextCards);
        persistWorkspaceLayout(nextCards, cameraRef.current, true);
      });
    },
    [exitFocusMode, getCurrentBoard, persistWorkspaceLayout, triggerQBounce]
  );

  // Track viewport size; clamp camera & modules to the 20% workflow board on resize without overwriting saved layouts
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const handleResize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w <= 0 || h <= 0) return;
      workspaceSizeRef.current = { width: w, height: h };
      setWorkspaceSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));

      if (hydratedProjectLayoutRef.current) {
        const session = focusSessionRef.current;
        if (session) {
          const focusedCard = cardsRef.current.find((c) => c.platform === session.platform);
          if (focusedCard) {
            const target = computeFocusedCardLayout(focusedCard, w, h, dockStateRef.current, focusedCard.zOrder);
            const nextCards = cardsRef.current.map((c) => (c.platform === session.platform ? target.card : c));
            cameraRef.current = target.camera;
            cardsRef.current = nextCards;
            setCamera(target.camera);
            setCards(nextCards);
          }
          return;
        }
        const board = computeWorkflowBoardBounds(w, h);
        const clampedCam = clampCameraToBoard(cameraRef.current, w, h, board);
        if (
          clampedCam.panX !== cameraRef.current.panX ||
          clampedCam.panY !== cameraRef.current.panY ||
          clampedCam.zoom !== cameraRef.current.zoom
        ) {
          cameraRef.current = clampedCam;
          setCamera(clampedCam);
        }
        const prevCards = cardsRef.current;
        const clampedCards = prevCards.map((c) => clampCardToBoard(c, board));
        if (clampedCards.some((c, i) => c !== prevCards[i])) {
          cardsRef.current = clampedCards;
          setCards(clampedCards);
        }
      }
    };

    const ro = new ResizeObserver(handleResize);
    ro.observe(el);
    handleResize();

    const offWinResize = window.gaoChuangApi.onWindowResized(() => {
      requestAnimationFrame(handleResize);
    });

    return () => {
      ro.disconnect();
      offWinResize();
    };
  }, []);

  // Hit-test topmost board (minimized OR expanded) at canvas-relative point (clientX, clientY)
  const findTopBoardAt = useCallback(
    (clientX: number, clientY: number) => {
      const sorted = [...cardsRef.current].sort((a, b) => b.zOrder - a.zOrder);
      for (const card of sorted) {
        const rect = getCardScreenRect(card);
        if (
          clientX >= rect.left &&
          clientX <= rect.left + rect.width &&
          clientY >= rect.top &&
          clientY <= rect.top + rect.height
        ) {
          return {
            card,
            rect,
            localX: clientX - rect.left,
            localY: clientY - rect.top
          };
        }
      }
      return null;
    },
    [getCardScreenRect]
  );

  const findNoteAt = useCallback((clientX: number, clientY: number) => {
    const board = findTopBoardAt(clientX, clientY);
    if (board && !board.card.collapsed) return null;
    const target = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('.canvas-sticky-note');
    if (!target?.dataset.noteId) return null;
    return notesRef.current.find((note) => note.id === target.dataset.noteId && note.canvasPosition) ?? null;
  }, [findTopBoardAt]);

  const startGroupDrag = useCallback((
    clientX: number,
    clientY: number,
    platformIds: PlatformId[],
    noteIds: string[]
  ) => {
    const cam = cameraRef.current;
    const groupOrigins: ActiveInteraction['groupOrigins'] = {};
    const noteOrigins: Record<string, NoteCanvasPosition> = {};
    for (const card of cardsRef.current) {
      if (platformIds.includes(card.platform)) groupOrigins[card.platform] = { left: card.left, top: card.top };
    }
    for (const note of notesRef.current) {
      if (!noteIds.includes(note.id) || !note.canvasPosition) continue;
      noteOrigins[note.id] = notePreviewsRef.current[note.id] ?? note.canvasPosition;
    }
    saveNoteLayouts(noteIds.filter((id) => noteZoomTimersRef.current.has(id)));
    interactionRef.current = {
      kind: 'group-drag',
      startClientX: clientX,
      startClientY: clientY,
      movedEnough: false,
      origLeft: 0,
      origTop: 0,
      origWidth: 0,
      origHeight: 0,
      origPanX: cam.panX,
      origPanY: cam.panY,
      origZoom: cam.zoom,
      groupOrigins,
      noteOrigins
    };
  }, [saveNoteLayouts]);

  const startNoteResize = useCallback((
    clientX: number,
    clientY: number,
    note: MaterialNote,
    dir: ResizeDir
  ) => {
    if (!note.canvasPosition) return;
    const position = notePreviewsRef.current[note.id] ?? note.canvasPosition;
    const { width, height } = getNoteSize(position);
    const cam = cameraRef.current;
    if (noteZoomTimersRef.current.has(note.id)) saveNoteLayouts([note.id]);
    setSelectedNoteIds([note.id]);
    setSelectedPlatforms([]);
    interactionRef.current = {
      kind: 'resize',
      noteId: note.id,
      dir,
      startClientX: clientX,
      startClientY: clientY,
      movedEnough: false,
      origLeft: position.canvasX,
      origTop: position.canvasY,
      origWidth: width,
      origHeight: height,
      origPanX: cam.panX,
      origPanY: cam.panY,
      origZoom: cam.zoom,
      noteOrigins: { [note.id]: position }
    };
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect) {
      const y = Math.max(TITLEBAR_CLIP_Y, rect.top);
      window.gaoChuangApi.setInteractionShield(true, RESIZE_CURSORS[dir], {
        x: rect.left, y, width: rect.width, height: Math.max(1, rect.bottom - y)
      });
    }
  }, [saveNoteLayouts]);

  const updateShiftHover = useCallback((clientX: number, clientY: number) => {
    const note = findNoteAt(clientX, clientY);
    const hit = note ? null : findTopBoardAt(clientX, clientY);
    setShiftHoveredNoteId(note?.id ?? null);
    setShiftHoveredPlatform(hit && !hit.card.collapsed ? hit.card.platform : null);
  }, [findNoteAt, findTopBoardAt]);

  // Zoom overall canvas camera anchored smoothly at cursor position (Ctrl + Wheel), bounded by the 20% workflow board
  const applyCameraWheel = useCallback((clientX: number, clientY: number, deltaX: number, deltaY: number) => {
    const el = canvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    const prev = cameraRef.current;
    const board = computeWorkflowBoardBounds(rect.width, rect.height);

    const zoomFactor = Math.exp(-deltaY * 0.0014);
    const nextZoom = Math.round(clamp(prev.zoom * zoomFactor, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM) * 1000) / 1000;
    const worldX = (cx - prev.panX) / prev.zoom;
    const worldY = (cy - prev.panY) / prev.zoom;
    const nextPanX = cx - worldX * nextZoom - deltaX * 0.85;
    const nextPanY = cy - worldY * nextZoom;
    const nextCamera = clampCameraToBoard(
      { panX: nextPanX, panY: nextPanY, zoom: nextZoom },
      rect.width,
      rect.height,
      board
    );
    if (
      nextCamera.panX === prev.panX &&
      nextCamera.panY === prev.panY &&
      nextCamera.zoom === prev.zoom
    ) {
      return;
    }
    cameraRef.current = nextCamera;
    setCamera(nextCamera);
    persistWorkspaceLayout(cardsRef.current, nextCamera, false);
  }, [persistWorkspaceLayout]);

  // Shift long-press + Wheel over an expanded work page: zoom ONLY that page's internal layout centered at cursor
  const applyHoveredCardWheelZoom = useCallback(
    (clientX: number, clientY: number, deltaX: number, deltaY: number) => {
      if (interactionRef.current) return;
      const primaryDelta = Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX;
      const note = findNoteAt(clientX, clientY);
      if (note?.canvasPosition) {
        setShiftHoveredNoteId(note.id);
        setShiftHoveredPlatform(null);
        if (Math.abs(primaryDelta) < 0.5) return;
        const position = notePreviewsRef.current[note.id] ?? note.canvasPosition;
        const contentZoom = position.contentZoom ?? 1;
        const { minZoom, maxZoom } = NOTE_CANVAS_LIMITS;
        const zoom = Math.round(clamp(contentZoom * Math.exp(-primaryDelta * 0.0016), minZoom, maxZoom) * 100) / 100;
        if (zoom === contentZoom) return;
        const nextPos = clampNoteToBoard({ ...position, contentZoom: zoom }, getCurrentBoard());
        updateNotePreviews({ [note.id]: nextPos });
        window.gaoChuangApi.stageCanvasNotes([{ noteId: note.id, position: nextPos }]);
        const previousTimer = noteZoomTimersRef.current.get(note.id);
        if (previousTimer !== undefined) window.clearTimeout(previousTimer);
        noteZoomTimersRef.current.set(note.id, window.setTimeout(() => saveNoteLayouts([note.id]), 160));
        return;
      }
      setShiftHoveredNoteId(null);
      const hit = findTopBoardAt(clientX, clientY);
      if (!hit || hit.card.collapsed) {
        setShiftHoveredPlatform(null);
        return;
      }

      setShiftHoveredPlatform(hit.card.platform);
      if (Math.abs(primaryDelta) < 0.5) return;

      const zoomFactor = Math.exp(-primaryDelta * 0.0016);
      const nextUserZoom = Math.round(clamp(hit.card.userZoom * zoomFactor, 0.5, 2.0) * 100) / 100;
      if (Math.abs(nextUserZoom - hit.card.userZoom) < 0.005) return;

      const slot = bodySlotRefs.current[hit.card.platform]?.getBoundingClientRect();
      const base = workflowFramedCards.current.has(hit.card.platform) && slot && PLATFORM_CARD_MODE[hit.card.platform] === 'webview'
        ? fitWorkflowWebViewport(slot.width, slot.height) : cameraRef.current.zoom;
      const combinedZoom = Math.round(clamp(nextUserZoom * base, MIN_CAMERA_ZOOM, 2.5) * 100) / 100;
      lastAppliedZoomRef.current[hit.card.platform] = combinedZoom;
      if (PLATFORM_CARD_MODE[hit.card.platform] === 'webview') {
        void window.gaoChuangApi.setCardZoom(hit.card.platform, combinedZoom, {
          localX: hit.localX,
          localY: hit.localY
        });
      }

      const nextCards = cardsRef.current.map((c) =>
        c.platform === hit.card.platform ? { ...c, userZoom: nextUserZoom } : c
      );
      cardsRef.current = nextCards;
      setCards(nextCards);
      persistWorkspaceLayout(nextCards, cameraRef.current, false);
    },
    [findNoteAt, findTopBoardAt, getCurrentBoard, persistWorkspaceLayout, saveNoteLayouts, updateNotePreviews]
  );

  const applyInteractionPoint = useCallback(
    (clientX: number, clientY: number) => {
      const inter = interactionRef.current;
      if (!inter) return;

      const dx = clientX - inter.startClientX;
      const dy = clientY - inter.startClientY;
      const { width: viewW, height: viewH } = getViewportDimensions();
      const board = computeWorkflowBoardBounds(viewW, viewH);

      if (inter.kind === 'pan') {
        if (!inter.movedEnough && Math.hypot(dx, dy) >= 1) {
          inter.movedEnough = true;
        }
        const nextCamera = clampCameraToBoard(
          {
            panX: Math.round(inter.origPanX + dx),
            panY: Math.round(inter.origPanY + dy),
            zoom: cameraRef.current.zoom
          },
          viewW,
          viewH,
          board
        );
        cameraRef.current = nextCamera;
        setCamera(nextCamera);
        return;
      }

      if (inter.kind === 'marquee') {
        if (!inter.movedEnough && Math.hypot(dx, dy) < 4) return;
        inter.movedEnough = true;
        const box: ScreenRect = {
          left: Math.min(inter.startClientX, clientX),
          top: Math.min(inter.startClientY, clientY),
          width: Math.abs(dx),
          height: Math.abs(dy)
        };
        setMarqueeRect(box);

        // Windows-style live marquee intersection: can select 1 or multiple boards (minimized or expanded!)
        const hitPlatforms = cardsRef.current
          .filter((card) => rectsIntersect(box, getCardScreenRect(card)))
          .map((card) => card.platform);
        setSelectedPlatforms(hitPlatforms);
        setSelectedNoteIds(notesRef.current.filter((note) => {
          const position = note.canvasPosition && (notePreviewsRef.current[note.id] ?? note.canvasPosition);
          return position && rectsIntersect(box, getNoteRect(clampNoteToBoard(position, board), cameraRef.current));
        }).map((note) => note.id));
        return;
      }

      const z = inter.origZoom || 1;
      const wdx = dx / z;
      const wdy = dy / z;

      if (inter.kind === 'group-drag' && inter.groupOrigins) {
        if (!inter.movedEnough && Math.hypot(dx, dy) < 3) return;
        if (!inter.movedEnough) {
          inter.movedEnough = true;
          setIsDraggingSelection(true);
          window.gaoChuangApi.setInteractionShield(true, 'grabbing');
        }
        const origins = inter.groupOrigins;
        const noteEntries = Object.entries(inter.noteOrigins ?? {});
        const groupBoxes = [
          ...cardsRef.current.flatMap((c) => {
            const orig = origins[c.platform];
            if (!orig) return [];
            const foot = getCardWorldFootprint(c);
            return [{ left: orig.left, top: orig.top, width: foot.width, height: foot.height }];
          }),
          ...noteEntries.map(([, origin]) => {
            const size = getNoteSize(origin);
            return { left: origin.canvasX, top: origin.canvasY, width: size.width, height: size.height };
          })
        ];
        const { dx: clampedDx, dy: clampedDy } = clampGroupDragDelta(wdx, wdy, groupBoxes, board);

        if (Object.keys(origins).length > 0) {
          const nextCards = cardsRef.current.map((c) => {
            const orig = origins[c.platform];
            if (!orig) return c;
            return clampCardToBoard(
              {
                ...c,
                left: Math.round(orig.left + clampedDx),
                top: Math.round(orig.top + clampedDy)
              },
              board
            );
          });
          cardsRef.current = nextCards;
          setCards(nextCards);
        }

        if (noteEntries.length) {
          inter.noteDrafts = Object.fromEntries(
            noteEntries.map(([id, origin]) => [
              id,
              clampNoteToBoard(
                {
                  ...origin,
                  canvasX: Math.round(origin.canvasX + clampedDx),
                  canvasY: Math.round(origin.canvasY + clampedDy)
                },
                board
              )
            ])
          );
          updateNotePreviews(inter.noteDrafts);
        }
        return;
      }

      if (inter.kind === 'resize' && inter.noteId && inter.dir) {
        const dir = inter.dir;
        const origin = inter.noteOrigins?.[inter.noteId];
        if (!origin) return;
        const resized = clampNoteResize(
          { left: inter.origLeft, top: inter.origTop, width: inter.origWidth, height: inter.origHeight },
          dir,
          wdx,
          wdy,
          board
        );
        inter.movedEnough = true;
        inter.noteDrafts = {
          [inter.noteId]: clampNoteToBoard(
            {
              ...origin,
              canvasX: resized.left,
              canvasY: resized.top,
              width: resized.width,
              height: resized.height
            },
            board
          )
        };
        updateNotePreviews(inter.noteDrafts);
        return;
      }

      if (inter.kind === 'resize' && inter.platform && inter.dir) {
        const dir = inter.dir;
        const resized = clampCardResize(
          { left: inter.origLeft, top: inter.origTop, width: inter.origWidth, height: inter.origHeight },
          dir,
          wdx,
          wdy,
          board
        );
        inter.movedEnough = true;
        const nextCards = cardsRef.current.map((c) =>
          c.platform === inter.platform
            ? clampCardToBoard(
                {
                  ...c,
                  left: resized.left,
                  top: resized.top,
                  width: resized.width,
                  height: resized.height,
                  expandedHeight: resized.height
                },
                board
              )
            : c
        );
        cardsRef.current = nextCards;
        setCards(nextCards);
      }
    },
    [getCardScreenRect, getViewportDimensions, updateNotePreviews]
  );

  const endInteraction = useCallback(() => {
    const cur = interactionRef.current;
    if (!cur) return;
    interactionRef.current = null;
    if (cur.noteDrafts) saveNoteLayouts(Object.keys(cur.noteDrafts));

    if (cur.kind === 'marquee') {
      setMarqueeRect(null);
      window.gaoChuangApi.setInteractionShield(false);
      return;
    }

    if (cur.kind === 'group-drag') {
      setIsDraggingSelection(false);
      window.gaoChuangApi.setInteractionShield(false);
      if (cur.movedEnough && cur.groupOrigins && Object.keys(cur.groupOrigins).length > 0) {
        persistWorkspaceLayout(cardsRef.current, cameraRef.current, true);
      }
      return;
    }

    if (cur.kind === 'pan') {
      if (cur.movedEnough) {
        persistWorkspaceLayout(cardsRef.current, cameraRef.current, true);
      }
      return;
    }

    if (cur.kind === 'resize' && cur.platform && cur.movedEnough) {
      persistWorkspaceLayout(cardsRef.current, cameraRef.current, true);
    }

    window.gaoChuangApi.setInteractionShield(false);
  }, [persistWorkspaceLayout, saveNoteLayouts]);

  // Subscribe to Ctrl camera mode, Shift long-press page zoom, platform double-click actions, Esc, & shield pointer events
  useEffect(() => {
    const offCtrl = window.gaoChuangApi.onCtrlModeChanged((active) => {
      ctrlModeRef.current = active;
      setCtrlMode(active);
      if (!active && interactionRef.current?.kind === 'pan') {
        endInteraction();
      }
    });

    const offShiftZoom = window.gaoChuangApi.onShiftZoomModeChanged((active) => {
      shiftZoomModeRef.current = active;
      setShiftZoomMode(active);
      if (!active) {
        setShiftHoveredPlatform(null);
        setShiftHoveredNoteId(null);
      }
    });

    const offAltFocus = window.gaoChuangApi.onAltFocusModeChanged((active) => {
      altFocusModeRef.current = active;
      setAltFocusMode(active);
    });

    const offAltFocusCard = window.gaoChuangApi.onCanvasAltFocusCard((platform) => {
      enterFocusMode(platform);
    });

    const offAltFold = window.gaoChuangApi.onCanvasAltFold(() => {
      if (interactionRef.current || focusSessionRef.current) return;
      const selected = selectedPlatformsRef.current.filter((platform) =>
        cardsRef.current.some((card) => card.platform === platform && !card.collapsed)
      );
      if (selected.length > 0) {
        selected.forEach(collapseBoard);
      }
    });

    const offEscape = window.gaoChuangApi.onCanvasEscape(() => {
      if (focusSessionRef.current) {
        exitFocusMode();
        return;
      }
      setSelectedPlatforms([]);
      setSelectedNoteIds([]);
      setMarqueeRect(null);
      setIsDraggingSelection(false);
      const interaction = interactionRef.current;
      if (interaction && interaction.kind !== 'pan') {
        clearNotePreviews(interaction.noteDrafts);
        interactionRef.current = null;
        window.gaoChuangApi.setInteractionShield(false);
      }
    });

    // Double-click inside an expanded WebContentsView (forwarded by isolated platform-preload.js)
    const offDblClick = window.gaoChuangApi.onCardDblClickAction((action: CardDblClickAction) => {
      const target = cardsRef.current.find((c) => c.platform === action.platform);
      if (!target || target.collapsed) return;

      if (action.zone === 'top-left') {
        const hit = findTopBoardAt(action.contentX, action.contentY);
        if (hit?.card.platform === action.platform && !findNoteAt(action.contentX, action.contentY)) {
          collapseBoard(action.platform);
          return;
        }
      }
      bringToFront(action.platform);
      setSelectedPlatforms([action.platform]);
      setSelectedNoteIds([]);
    });

    const onMouseMove = (e: MouseEvent) => {
      if (shiftZoomModeRef.current && !interactionRef.current) {
        updateShiftHover(e.clientX, e.clientY);
        return;
      }
      if (!interactionRef.current) return;
      if (e.buttons === 0) {
        endInteraction();
        return;
      }
      applyInteractionPoint(e.clientX, e.clientY);
    };
    const onMouseUp = () => endInteraction();
    const onFoldShortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.code !== 'KeyM' ||
        !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || interactionRef.current ||
        (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable]'))) return;
      const selected = selectedPlatformsRef.current.filter((platform) =>
        cardsRef.current.some((card) => card.platform === platform && !card.collapsed)
      );
      if (selected.length === 0) return;
      e.preventDefault();
      selected.forEach(collapseBoard);
    };

    window.addEventListener('keydown', onFoldShortcut);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    const offShield = window.gaoChuangApi.onShieldPointer((ev: ShieldPointerEvent) => {
      if (ev.type === 'wheel') {
        if (shiftZoomModeRef.current) {
          applyHoveredCardWheelZoom(ev.contentX, ev.contentY, ev.deltaX || 0, ev.deltaY || 0);
          return;
        }
        if (ctrlModeRef.current) {
          applyCameraWheel(ev.contentX, ev.contentY, ev.deltaX || 0, ev.deltaY || 0);
        }
        return;
      }

      if (ev.type === 'dblclick') {
        if (findNoteAt(ev.contentX, ev.contentY)) return;
        const hit = findTopBoardAt(ev.contentX, ev.contentY);
        if (!hit) return;
        if (hit.card.collapsed) {
          setSelectedPlatforms([]);
          setSelectedNoteIds([]);
          expandBoard(hit.card.platform);
          return;
        }
        if (!ctrlModeRef.current && !shiftZoomModeRef.current &&
          isWorkspaceFoldCorner(hit.localX, hit.localY, hit.rect.width, hit.rect.height)) {
          collapseBoard(hit.card.platform);
          return;
        }
        // Double-click body of an already-selected board -> exit move mode straight back to content editing
        setSelectedPlatforms([]);
        setSelectedNoteIds([]);
        window.gaoChuangApi.focusPlatformCard(hit.card.platform);
        return;
      }

      if (ev.type === 'down') {
        if ((ev.buttons & 1) === 0) return;

        if ((altFocusModeRef.current || ev.altKey) && !ctrlModeRef.current && !shiftZoomModeRef.current) {
          const hit = findTopBoardAt(ev.contentX, ev.contentY);
          if (hit) {
            enterFocusMode(hit.card.platform);
          }
          return;
        }

        if (ctrlModeRef.current) {
          const cam = cameraRef.current;
          interactionRef.current = {
            kind: 'pan',
            startClientX: ev.contentX,
            startClientY: ev.contentY,
            movedEnough: false,
            origLeft: 0,
            origTop: 0,
            origWidth: 0,
            origHeight: 0,
            origPanX: cam.panX,
            origPanY: cam.panY,
            origZoom: cam.zoom
          };
          return;
        }

        if (selectedPlatformsRef.current.length > 0) {
          const note = findNoteAt(ev.contentX, ev.contentY);
          if (note) {
            const target = document.elementFromPoint(ev.contentX, ev.contentY);
            const dir = target?.closest<HTMLElement>('[data-note-resize]')?.dataset.noteResize as ResizeDir | undefined;
            if (dir) {
              startNoteResize(ev.contentX, ev.contentY, note, dir);
            } else if (target?.closest('button')) {
              target.closest<HTMLButtonElement>('button')?.click();
            } else {
              const alreadySelected = selectedNoteIdsRef.current.includes(note.id);
              const platformIds = alreadySelected ? selectedPlatformsRef.current : [];
              const noteIds = alreadySelected ? selectedNoteIdsRef.current : [note.id];
              setSelectedPlatforms(platformIds);
              setSelectedNoteIds(noteIds);
              startGroupDrag(ev.contentX, ev.contentY, platformIds, noteIds);
            }
            return;
          }
          const hit = findTopBoardAt(ev.contentX, ev.contentY);
          if (hit && selectedPlatformsRef.current.includes(hit.card.platform)) {
            bringToFront(hit.card.platform);
            startGroupDrag(ev.contentX, ev.contentY, selectedPlatformsRef.current, selectedNoteIdsRef.current);
            return;
          }

          // Clicked outside selected boards -> deselect & allow starting a fresh Windows marquee box seamlessly
          const canvasEl = canvasRef.current;
          const canvasRect = canvasEl ? canvasEl.getBoundingClientRect() : null;
          window.gaoChuangApi.setInteractionShield(true, 'default', canvasRect ? {
            x: canvasRect.left,
            y: Math.max(TITLEBAR_CLIP_Y, canvasRect.top),
            width: canvasRect.width,
            height: Math.max(1, canvasRect.height - TITLEBAR_CLIP_Y)
          } : undefined);
          setSelectedPlatforms([]);
          setSelectedNoteIds([]);
          const cam = cameraRef.current;
          interactionRef.current = {
            kind: 'marquee',
            startClientX: ev.contentX,
            startClientY: ev.contentY,
            movedEnough: false,
            origLeft: 0,
            origTop: 0,
            origWidth: 0,
            origHeight: 0,
            origPanX: cam.panX,
            origPanY: cam.panY,
            origZoom: cam.zoom
          };
        }
        return;
      }

      if (ev.type === 'up') {
        endInteraction();
        return;
      }

      if (ev.type === 'move') {
        if (shiftZoomModeRef.current && !interactionRef.current) {
          updateShiftHover(ev.contentX, ev.contentY);
          return;
        }
        if (interactionRef.current) {
          if (ev.buttons === 0) {
            endInteraction();
            return;
          }
          applyInteractionPoint(ev.contentX, ev.contentY);
          return;
        }
        // While selected boards are idle, reflect 'move' cursor when hovering a selected board
        if (selectedPlatformsRef.current.length > 0 && !ctrlModeRef.current) {
          const hit = findTopBoardAt(ev.contentX, ev.contentY);
          const nextCursor = hit && selectedPlatformsRef.current.includes(hit.card.platform) ? 'move' : 'default';
          if (nextCursor !== lastSelectionCursorRef.current) {
            lastSelectionCursorRef.current = nextCursor;
            window.gaoChuangApi.setSelectionShield(true, nextCursor);
          }
        }
      }
    });

    return () => {
      offCtrl();
      offShiftZoom();
      offAltFocus();
      offAltFocusCard();
      offAltFold();
      offEscape();
      offDblClick();
      offShield();
      window.removeEventListener('keydown', onFoldShortcut);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [
    applyCameraWheel,
    applyHoveredCardWheelZoom,
    applyInteractionPoint,
    bringToFront,
    clearNotePreviews,
    collapseBoard,
    endInteraction,
    enterFocusMode,
    exitFocusMode,
    expandBoard,
    findNoteAt,
    findTopBoardAt,
    startGroupDrag,
    startNoteResize,
    updateShiftHover
  ]);

  const startCardResize = (e: React.MouseEvent, card: CardLayout, dir: ResizeDir) => {
    if (e.button !== 0 || ctrlModeRef.current || card.collapsed || focusSessionRef.current?.platform === card.platform) return;
    e.preventDefault();
    e.stopPropagation();

    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const canvasRect = canvasEl.getBoundingClientRect();

    bringToFront(card.platform);
    const cam = cameraRef.current;
    interactionRef.current = {
      kind: 'resize',
      dir,
      platform: card.platform,
      startClientX: e.clientX,
      startClientY: e.clientY,
      movedEnough: true,
      origLeft: card.left,
      origTop: card.top,
      origWidth: card.width,
      origHeight: card.height,
      origPanX: cam.panX,
      origPanY: cam.panY,
      origZoom: cam.zoom
    };

    window.gaoChuangApi.setInteractionShield(true, RESIZE_CURSORS[dir], {
      x: canvasRect.left,
      y: Math.max(TITLEBAR_CLIP_Y, canvasRect.top),
      width: canvasRect.width,
      height: Math.max(1, canvasRect.height - TITLEBAR_CLIP_Y)
    });
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const cam = cameraRef.current;

    if (e.ctrlKey || ctrlModeRef.current) {
      e.preventDefault();
      interactionRef.current = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        movedEnough: false,
        origLeft: 0,
        origTop: 0,
        origWidth: 0,
        origHeight: 0,
        origPanX: cam.panX,
        origPanY: cam.panY,
        origZoom: cam.zoom
      };
      return;
    }

    if (e.shiftKey || shiftZoomModeRef.current) return;

    // Only start Windows marquee selection when pressing on empty canvas background (not inside a logo button)
    if (e.target !== canvasRef.current) return;

    e.preventDefault();
    setSelectedPlatforms([]);
    setSelectedNoteIds([]);
    const canvasRect = canvasRef.current.getBoundingClientRect();
    interactionRef.current = {
      kind: 'marquee',
      startClientX: e.clientX,
      startClientY: e.clientY,
      movedEnough: false,
      origLeft: 0,
      origTop: 0,
      origWidth: 0,
      origHeight: 0,
      origPanX: cam.panX,
      origPanY: cam.panY,
      origZoom: cam.zoom
    };
    window.gaoChuangApi.setInteractionShield(true, 'default', {
      x: canvasRect.left,
      y: Math.max(TITLEBAR_CLIP_Y, canvasRect.top),
      width: canvasRect.width,
      height: Math.max(1, canvasRect.height - TITLEBAR_CLIP_Y)
    });
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || ctrlModeRef.current) {
        e.preventDefault();
        applyCameraWheel(e.clientX, e.clientY, e.deltaX, e.deltaY);
      } else if (e.shiftKey || shiftZoomModeRef.current) {
        e.preventDefault();
        applyHoveredCardWheelZoom(e.clientX, e.clientY, e.deltaX, e.deltaY);
      }
    };
    canvas?.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas?.removeEventListener('wheel', onWheel);
  }, [applyCameraWheel, applyHoveredCardWheelZoom]);

  const handleCanvasMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = canvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);
    el.style.setProperty('--mx', `${x}px`);
    el.style.setProperty('--my', `${y}px`);
    el.dataset.spotlight = 'on';
  }, []);

  const handleCanvasMouseLeave = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    el.dataset.spotlight = 'off';
  }, []);

  const cameraModified =
    Math.abs(camera.zoom - 1) > 0.005 || Math.abs(camera.panX) > 2 || Math.abs(camera.panY) > 2;
  const board = computeWorkflowBoardBounds(
    workspaceSize.width || window.innerWidth || 1520,
    workspaceSize.height || window.innerHeight || 940
  );

  return (
    <div className="main-area">
      <div
        ref={canvasRef}
        className={`workspace-canvas ${ctrlMode ? 'ctrl-pan-mode' : ''} ${altFocusMode ? 'alt-focus-mode' : ''} ${focusedPlatform ? 'has-focused-card' : ''}`}
        style={
          {
            '--grid-size': '24px',
            '--grid-x': `${Math.round(camera.panX)}px`,
            '--grid-y': `${Math.round(camera.panY)}px`
          } as React.CSSProperties
        }
        onMouseDown={handleCanvasMouseDown}
        onMouseMove={handleCanvasMouseMove}
        onMouseLeave={handleCanvasMouseLeave}
      >
        <div
          className="workspace-board-boundary"
          aria-hidden="true"
          style={{
            left: Math.round(camera.panX + board.minX * camera.zoom),
            top: Math.round(camera.panY + board.minY * camera.zoom),
            width: Math.round(board.width * camera.zoom),
            height: Math.round(board.height * camera.zoom)
          }}
        />

        {cards.map((card) => {
          const rect = getCardScreenRect(card, camera);
          const isSelected = selectedPlatforms.includes(card.platform);
          const isBouncing = qBouncing[card.platform];
          const isDropHit = dropHitPlatform === card.platform;
          const pageStatus = pageStatuses[card.platform];
          const browserLoginUrl = !pageStatus?.webView2 && pageStatus?.state === 'login_required'
            ? card.platform === 'wechat-channels' ? 'https://channels.weixin.qq.com/'
              : card.platform === 'douyin' ? 'https://creator.douyin.com/' : null
            : null;
          const loginPhase = pageStatus?.loginPhase;
          const loginHint = pageStatus?.hostFailed ? 'WebView2 未启动，请重新打开卡片'
            : loginPhase === 'access-limited' ? '访问或操作频繁，已暂停'
            : loginPhase === 'verification' ? '请完成身份验证'
            : loginPhase === 'phone-confirmation' ? '已扫码，请在手机确认登录'
            : loginPhase === 'expired' ? '二维码已过期'
            : loginPhase === 'scan' ? '等待微信扫码' : browserLoginUrl || (pageStatus?.webView2 && pageStatus.state === 'login_required') ? '需要登录' : null;
          const previous = !card.collapsed ? workflowWrites[card.platform] : undefined;
          const stale = previous && isRecordedWorkflowWrite(previous.state) && project &&
            previous.draftKey !== workflowWriteDraftKey(project, card.platform);
          const write = stale ? { ...previous, state:'blocked', message:'本地稿已修改，旧版回执不计入当前写入。' } : previous;

          return (
            <section
              key={card.platform}
              className={[
                'card-board',
                card.collapsed ? 'is-minimized' : 'is-expanded',
                focusedPlatform === card.platform ? 'is-focused' : '',
                isBouncing ? 'is-q-bouncing' : '',
                isSelected ? 'is-selected' : '',
                isSelected && isDraggingSelection ? 'is-dragging' : '',
                isDropHit ? `is-drop-hit hit-${card.platform}` : '',
                write ? 'has-workflow-write' : ''
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height,
                zIndex: card.zOrder
              }}
              onMouseDownCapture={(e) => {
                if ((e.altKey || altFocusModeRef.current) && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
                  e.preventDefault();
                  e.stopPropagation();
                  enterFocusMode(card.platform);
                }
              }}
              onDoubleClickCapture={(e) => {
                if (card.collapsed || isBouncing || e.button !== 0 || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
                if (e.target instanceof Element && e.target.closest(
                  'button, input, select, textarea, a[href], [contenteditable]:not([contenteditable="false"]), [role="button"]'
                )) return;
                const rect = e.currentTarget.getBoundingClientRect();
                if (!isWorkspaceFoldCorner(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height)) return;
                // Native card content may swallow the bubbling double-click.
                e.preventDefault();
                e.stopPropagation();
                collapseBoard(card.platform);
              }}
              onDoubleClick={(e) => {
                if (card.collapsed || !isNativeCardPlatform(card.platform) ||
                  !(e.target instanceof Element && e.target.closest('.card-board-surface'))) return;
                e.stopPropagation();
                bringToFront(card.platform);
                setSelectedPlatforms([card.platform]);
                setSelectedNoteIds([]);
              }}
              data-workspace-platform={card.platform}
              aria-label={`${card.displayName}工作板`}
            >
              {card.collapsed ? (
                <button
                  type="button"
                  className={`card-logo-tile platform-${card.platform}`}
                  title={`双击展开${card.displayName}工作页`}
                  aria-label={`双击展开${card.displayName}`}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    expandBoard(card.platform);
                  }}
                >
                  <PlatformBrandIcon platform={card.platform} />
                </button>
              ) : (
                <>
                  {(!isNativeCardPlatform(card.platform) || write || focusedPlatform === card.platform) && (
                    <div className="workspace-card-toolbar">
                      {loginHint ? (
                        <span className="workspace-card-toolbar-label" role="status" title={loginHint}>
                          {card.displayName} · {loginHint}
                        </span>
                      ) : write ? (
                        <div className="workspace-write-badge" data-state={write.state} role="status" title={write.message}>
                          {card.displayName} · {previous?.state === 'partial' && card.platform === 'douyin' ? '图片待核对' : stale ? '待重新写入' : write.state === 'queued' ? '等待' : write.state === 'compressing' ? '智能压缩中' : write.state === 'writing' ? '写入中' : write.state === 'written' ? '已写入' : write.state === 'partial' ? '文案已写入 · 视频待确认' : '待处理'}
                        </div>
                      ) : <span className="workspace-card-toolbar-label">{card.displayName}</span>}
                      {focusedPlatform === card.platform && (
                        <button
                          type="button"
                          className="workspace-card-undo workspace-card-focus-exit"
                          title="按 Esc 或左 Alt + 单击恢复原画布布局"
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            exitFocusMode();
                          }}
                        >
                          退出聚焦 · Esc
                        </button>
                      )}
                      {pageStatus?.webView2 && pageStatus.state === 'unknown' && !loginHint && (
                        <button type="button" className="workspace-card-undo"
                          onMouseDown={event => event.stopPropagation()}
                          onClick={event => {
                            event.stopPropagation();
                            window.gaoChuangApi.navigateCard(card.platform, card.platform === 'douyin' ? DOUYIN_UPLOAD_URL : WECHAT_CHANNELS_UPLOAD_URL);
                          }}>进入投稿页</button>
                      )}
                      {browserLoginUrl && (
                        <button
                          type="button"
                          className="workspace-card-undo"
                          aria-label={`${card.displayName}${loginWindowStage[card.platform] === 'returned' ? '检查登录' : '独立登录'}`}
                          title={loginWindowStage[card.platform] === 'returned'
                            ? '在卡片中打开官方投稿页，检查编辑器是否可用'
                            : '在稿窗的独立窗口完成官方验证，然后关闭该窗口'}
                          disabled={loginWindowStage[card.platform] === 'open'}
                          onMouseDown={event => event.stopPropagation()}
                          onClick={event => {
                            event.stopPropagation();
                            const platform = card.platform;
                            if (loginWindowStage[platform] === 'returned') {
                              setLoginWindowStage(previous => ({ ...previous, [platform]: undefined }));
                              window.gaoChuangApi.navigateCard(platform, platform === 'douyin' ? DOUYIN_UPLOAD_URL : WECHAT_CHANNELS_UPLOAD_URL);
                              return;
                            }
                            setLoginWindowStage(previous => ({ ...previous, [platform]: 'open' }));
                            void window.gaoChuangApi.openPlatformLoginWindow(platform).then(opened => {
                              setLoginWindowStage(previous => ({ ...previous, [platform]: opened ? 'returned' : undefined }));
                              if (!opened) onShowToast('暂时无法打开独立登录窗口。');
                            }).catch(() => {
                              setLoginWindowStage(previous => ({ ...previous, [platform]: undefined }));
                              onShowToast('暂时无法打开独立登录窗口。');
                            });
                          }}
                        >
                          {loginWindowStage[card.platform] === 'returned' ? '检查登录'
                            : loginWindowStage[card.platform] === 'open' ? '登录中' : '独立登录'}
                        </button>
                      )}
                      {browserLoginUrl ? (
                        <button
                          type="button"
                          className="workspace-card-undo"
                          aria-label={`在浏览器打开${card.displayName}创作中心`}
                          title="用系统浏览器继续；浏览器登录不会同步到稿窗"
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            void window.gaoChuangApi.openExternalUrl(browserLoginUrl).then((ok) => {
                              if (!ok) onShowToast('无法打开系统浏览器。');
                            }).catch(() => onShowToast('无法打开系统浏览器。'));
                          }}
                        >
                          <span>浏览器打开</span>
                        </button>
                      ) : !isNativeCardPlatform(card.platform) && (
                        <button
                          type="button"
                          className="workspace-card-undo"
                          aria-label={`撤销 ${card.displayName} 网页编辑`}
                          title="撤销网页编辑（Ctrl+Z）"
                          disabled={Boolean(isBouncing || write?.state === 'writing' || write?.state === 'queued')}
                          onMouseDown={(event) => {
                            event.stopPropagation();
                            // A mouse click must not move focus out of the embedded editor.
                            event.preventDefault();
                          }}
                          onClick={(event) => {
                            event.stopPropagation();
                            void window.gaoChuangApi.undoCardEdit(card.platform).then((ok) => {
                              if (!ok) onShowToast('网页未就绪或正在写入，暂不能撤销。');
                            }).catch(() => onShowToast('暂时无法撤销网页编辑。'));
                          }}
                        >
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M9 6 4 11l5 5M4 11h10a5 5 0 0 1 5 5v2" />
                          </svg>
                          <span>撤销</span>
                        </button>
                      )}
                    </div>
                  )}
                  <div
                    ref={(node) => {
                      bodySlotRefs.current[card.platform] = node;
                    }}
                    className={`card-board-surface ${isNativeCardPlatform(card.platform) ? 'is-native-card' : ''}`}
                    data-native-glass={pageStatus?.webView2 && !pageStatus.hostFailed && !isBouncing &&
                      !altFocusMode && !ctrlMode && !shiftZoomMode && !selectedPlatforms.length ? 'true' : undefined}
                  >
                    {isNativeCardPlatform(card.platform) && !isBouncing && (
                      <div style={{
                        // Lay out the native card in world coordinates before scaling it with the canvas.
                        width: card.width / card.userZoom,
                        height: card.height / card.userZoom,
                        transform: `scale(${camera.zoom * card.userZoom})`,
                        transformOrigin: 'top left'
                      }}>
                        {card.platform === 'youtube' ? (
                          <YouTubeCard
                            project={project}
                            authStatus={youtubeAuth}
                            onShowToast={onShowToast}
                          />
                        ) : card.platform === 'devto' ? (
                          <DevtoCard
                            project={project}
                            authStatus={devtoAuth}
                            onShowToast={onShowToast}
                          />
                        ) : card.platform === 'tiktok' ? (
                          <TikTokCard
                            project={project}
                            authStatus={tiktokAuth}
                            onShowToast={onShowToast}
                          />
                        ) : (
                          <WechatMpCard
                            project={project}
                            authStatus={wechatMpAuth}
                            onShowToast={onShowToast}
                          />
                        )}
                      </div>
                    )}
                    {isBouncing && (
                      <div className="card-expand-splash">
                        <div className={`card-logo-tile platform-${card.platform}`} style={{ width: 54, height: 54 }}>
                          <PlatformBrandIcon platform={card.platform} />
                        </div>
                      </div>
                    )}
                  </div>
                  {RESIZE_DIRECTIONS.map((dir) => (
                    <div
                      key={dir}
                      className={`resize-handle ${dir}`}
                      onMouseDown={(e) => startCardResize(e, card, dir)}
                    />
                  ))}
                </>
              )}
            </section>
          );
        })}

        {notes.map((note) => {
            if (!note.canvasPosition) return null;
            const position = clampNoteToBoard(notePreviews[note.id] ?? note.canvasPosition, board);
            const noteWorldSize = getNoteSize(position);
            const rect = getNoteRect(position, camera);
            const selected = selectedNoteIds.includes(note.id);
            const image = note.kind === 'image'
              ? images.find(({ id }) => id === note.imageAssetId)
              : undefined;
            const isMedia = note.kind === 'image' || note.kind === 'video';
            return (
              <article
                key={note.id}
                data-note-id={note.id}
                className={`canvas-sticky-note ${isMedia ? 'is-media' : 'is-paper'}${selected ? ' is-selected' : ''}`}
                style={rect}
                onMouseDown={(e) => {
                  if (e.button !== 0 || e.ctrlKey || ctrlModeRef.current || e.shiftKey || shiftZoomModeRef.current) return;
                  e.stopPropagation();
                  if ((e.target as HTMLElement).closest('button')) return;
                  e.preventDefault();
                  const nextNotes = selected ? selectedNoteIds : [note.id];
                  const nextPlatforms = selected ? selectedPlatforms : [];
                  setSelectedNoteIds(nextNotes);
                  setSelectedPlatforms(nextPlatforms);
                  startGroupDrag(e.clientX, e.clientY, nextPlatforms, nextNotes);
                }}
              >
                <CanvasMaterialFace
                  note={note}
                  image={image}
                  width={noteWorldSize.width}
                  height={noteWorldSize.height}
                  scale={camera.zoom}
                  contentZoom={position.contentZoom ?? 1}
                  onChangeTone={(tone) => onChangeNotePaperTone(note.id, tone)}
                  onReturn={() => {
                    setSelectedNoteIds((previous) => previous.filter((id) => id !== note.id));
                    onRemoveNoteFromCanvas(note.id);
                  }}
                />
                {selected && RESIZE_DIRECTIONS.map((dir) => (
                  <div
                    key={dir}
                    className={`resize-handle ${dir}`}
                    data-note-resize={dir}
                    onMouseDown={(e) => {
                      if (e.button !== 0 || e.ctrlKey || ctrlModeRef.current || e.shiftKey || shiftZoomModeRef.current) return;
                      e.stopPropagation();
                      e.preventDefault();
                      startNoteResize(e.clientX, e.clientY, note, dir);
                    }}
                  />
                ))}
              </article>
            );
          })}

        {marqueeRect && (
          <div
            className="marquee-selection-box"
            style={{
              left: marqueeRect.left,
              top: marqueeRect.top,
              width: marqueeRect.width,
              height: marqueeRect.height
            }}
          />
        )}

        {selectedPlatforms.length + selectedNoteIds.length > 0 && !marqueeRect && (
          <div className="selection-hud-pill">
            已选中 {[selectedPlatforms.length > 0 && `${selectedPlatforms.length} 个工作区`,
              selectedNoteIds.length > 0 && `${selectedNoteIds.length} 张便签`].filter(Boolean).join('、')} · 拖拽移动
          </div>
        )}

        {(cameraModified || ctrlMode || shiftZoomMode) && (
          <button
            type="button"
            className="camera-hud-pill"
            onClick={resetCameraToDefault}
            title="Ctrl+滚轮缩放画布（最小 20% 完整工作板） / Shift+滚轮缩放悬停工作页或便签内容；点击复位 100%"
          >
            {shiftZoomMode
              ? (() => {
                  const targetNote = notes.find((note) => note.id === shiftHoveredNoteId);
                  if (targetNote?.canvasPosition) {
                    const position = notePreviews[targetNote.id] ?? targetNote.canvasPosition;
                    return `Shift 内容缩放 · ${targetNote.title} ${Math.round((position.contentZoom ?? 1) * 100)}%`;
                  }
                  const targetCard = shiftHoveredPlatform
                    ? cards.find((c) => c.platform === shiftHoveredPlatform)
                    : null;
                  if (targetCard) {
                    return `Shift 排版缩放 · ${targetCard.displayName} ${Math.round(targetCard.userZoom * 100)}%`;
                  }
                  return 'Shift 内容缩放 · 悬停工作页或便签';
                })()
              : `${ctrlMode ? '画布视角 · ' : ''}${Math.round(camera.zoom * 100)}%${cameraModified ? ' · 复位' : ''}`}
          </button>
        )}
      </div>
    </div>
  );
};
