import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  KNOWN_PLATFORM_IDS,
  NOTE_CANVAS_LIMITS,
  PLATFORM_CARD_MODE,
  PLATFORM_DISPLAY_NAMES,
  type MaterialNote,
  type MaterialNoteKind,
  type NoteCanvasPosition
} from '../../shared/creator-contract';
import {
  accentForNoteKind,
  type NoteDropResult,
  type WorkspaceCardSnapshot
} from '../../shared/creator-prototype';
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

/** 原生渲染卡片（非 WebContentsView 覆盖）：YouTube 与公众号都在 renderer 内直接画。 */
function isNativeCardPlatform(platform: PlatformId): boolean {
  return PLATFORM_CARD_MODE[platform] === 'native-card';
}

function formatNoteKindLabel(kind: MaterialNoteKind): string {
  switch (kind) {
    case 'link':
      return '链接';
    case 'image':
      return '图片';
    case 'video':
      return '视频';
    case 'text':
    default:
      return '文本';
  }
}

interface CardLayout {
  platform: PlatformId;
  displayName: string;
  left: number; // world X
  top: number; // world Y
  width: number; // world width (expanded)
  height: number; // world height (expanded)
  expandedHeight: number;
  collapsed: boolean;
  zOrder: number;
  userZoom: number;
}

interface CameraState {
  panX: number;
  panY: number;
  zoom: number;
}

interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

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
  onNoteLayoutError: (message: string) => void;
  onTogglePlatformCard: (platform: PlatformId, open: boolean) => void;
  onShowToast: (message: string) => void;
}

const LOGO_TILE_SIZE = 54;
const CORNER_COLLAPSE_PX = 56;
const CARD_GAP = 18;
const TOP_SAFE_INSET = 44;
const TITLEBAR_CLIP_Y = 36;
const MIN_CARD_W = 320;
const MIN_CARD_H = 240;
const MIN_CAMERA_ZOOM = 0.4;
const MAX_CAMERA_ZOOM = 2.0;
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
  return { width: position.width ?? 248, height: position.height ?? 194 };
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

function createCardLayout(platform: PlatformId, idx: number, existingCards: CardLayout[]): CardLayout {
  const maxZ = existingCards.reduce((acc, c) => Math.max(acc, c.zOrder), 12);
  const offset = idx * 42;
  const width = isNativeCardPlatform(platform) ? 560 : 660;
  const height = 780;
  return {
    platform,
    displayName: PLATFORM_DISPLAY_NAMES[platform],
    left: 28 + offset,
    top: TOP_SAFE_INSET + (idx >= 2 ? 28 : 0),
    width,
    height,
    expandedHeight: height,
    collapsed: false,
    zOrder: maxZ + 1,
    userZoom: 1
  };
}

function createInitialCards(pages: 'dual' | 'xhs' | 'csdn', openPlatforms?: PlatformId[]): CardLayout[] {
  const targetPlatforms: PlatformId[] = [];
  if (pages === 'dual' || pages === 'xhs') targetPlatforms.push('xhs');
  if (pages === 'dual' || pages === 'csdn') targetPlatforms.push('csdn');
  if (Array.isArray(openPlatforms)) {
    for (const pid of openPlatforms) {
      if (!targetPlatforms.includes(pid)) targetPlatforms.push(pid);
    }
  }
  const list: CardLayout[] = [];
  targetPlatforms.forEach((platform, idx) => {
    list.push({
      platform,
      displayName: PLATFORM_DISPLAY_NAMES[platform],
      left: idx === 0 ? 28 : idx === 1 ? 706 : 28 + idx * 64,
      top: TOP_SAFE_INSET + (idx >= 2 ? 28 : 0),
      width: isNativeCardPlatform(platform) ? 560 : 660,
      height: 780,
      expandedHeight: 780,
      collapsed: false,
      zOrder: 11 + idx,
      userZoom: 1
    });
  });
  return list;
}

function renderPlatformLogo(platform: PlatformId, tilePx = 54) {
  if (platform === 'xhs') {
    const fontSize = Math.max(10, Math.round(tilePx * 0.255));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 800,
          letterSpacing: '-0.03em',
          lineHeight: 1,
          color: '#ffffff',
          fontFamily: '"PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif'
        }}
      >
        小红书
      </span>
    );
  }
  if (platform === 'douyin') {
    const fontSize = Math.max(11, Math.round(tilePx * 0.29));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 800,
          lineHeight: 1,
          color: '#ffffff',
          textShadow: '-1px -1px 0 #00f2ea, 1px 1px 0 #ff0050'
        }}
      >
        抖音
      </span>
    );
  }
  if (platform === 'youtube') {
    const svgSize = Math.max(22, Math.round(tilePx * 0.56));
    return (
      <svg width={svgSize} height={svgSize} viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <rect x="4" y="8" width="28" height="20" rx="6" fill="#ffffff" />
        <polygon points="15,13 24,18 15,23" fill="#dc2626" />
      </svg>
    );
  }
  if (platform === 'kuaishou') {
    const fontSize = Math.max(11, Math.round(tilePx * 0.29));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 800,
          lineHeight: 1,
          color: '#ffffff'
        }}
      >
        快手
      </span>
    );
  }
  if (platform === 'bilibili') {
    const fontSize = Math.max(10, Math.round(tilePx * 0.28));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 800,
          lineHeight: 1,
          color: '#ffffff',
          letterSpacing: '-0.5px'
        }}
      >
        bilibili
      </span>
    );
  }
  if (platform === 'wechat-channels') {
    const fontSize = Math.max(10, Math.round(tilePx * 0.26));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 800,
          lineHeight: 1,
          color: '#ffffff',
          letterSpacing: '-0.02em'
        }}
      >
        视频号
      </span>
    );
  }
  if (platform === 'wechat-mp') {
    const svgSize = Math.max(22, Math.round(tilePx * 0.56));
    return (
      <svg width={svgSize} height={svgSize} viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <ellipse cx="14" cy="14" rx="9" ry="7" fill="#2aae67" />
        <circle cx="11" cy="13" r="1.2" fill="#ffffff" />
        <circle cx="16.5" cy="13" r="1.2" fill="#ffffff" />
        <path d="M10 20 L8 23 L12.5 21.5 Z" fill="#2aae67" />
        <ellipse cx="24" cy="23" rx="7" ry="5.5" fill="#4cc97f" />
        <circle cx="22" cy="22.5" r="1" fill="#ffffff" />
        <circle cx="26" cy="22.5" r="1" fill="#ffffff" />
        <path d="M28 27 L30 29.5 L26 28.5 Z" fill="#4cc97f" />
      </svg>
    );
  }
  if (platform === 'devto') {
    const fontSize = Math.max(11, Math.round(tilePx * 0.30));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 900,
          letterSpacing: '0.02em',
          lineHeight: 1,
          color: '#ffffff',
          fontFamily: '"JetBrains Mono", "Consolas", "Segoe UI", monospace'
        }}
      >
        DEV
      </span>
    );
  }
  if (platform === 'juejin') {
    const fontSize = Math.max(11, Math.round(tilePx * 0.28));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 800,
          lineHeight: 1,
          color: '#ffffff'
        }}
      >
        掘金
      </span>
    );
  }
  if (platform === 'zhihu') {
    const fontSize = Math.max(11, Math.round(tilePx * 0.28));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 800,
          lineHeight: 1,
          color: '#ffffff'
        }}
      >
        知乎
      </span>
    );
  }
  if (platform === 'tiktok') {
    const fontSize = Math.max(10, Math.round(tilePx * 0.27));
    return (
      <span
        style={{
          fontSize,
          fontWeight: 900,
          lineHeight: 1,
          letterSpacing: '-0.02em',
          color: '#ffffff',
          textShadow: '-1px -1px 0 #25f4ee, 1px 1px 0 #fe2c55'
        }}
      >
        TikTok
      </span>
    );
  }
  const svgSize = Math.max(22, Math.round(tilePx * 0.56));
  return (
    <svg width={svgSize} height={svgSize} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <path
        d="M25.6 11.4C23.7 9.4 21.0 8.2 18.0 8.2C12.3 8.2 7.8 12.6 7.8 18C7.8 23.4 12.3 27.8 18.0 27.8C21.1 27.8 23.8 26.5 25.7 24.4"
        stroke="#ffffff"
        strokeWidth="4.2"
        strokeLinecap="round"
      />
      <circle cx="24.5" cy="18" r="2.6" fill="#ffffff" />
    </svg>
  );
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
  onNoteLayoutError,
  onTogglePlatformCard,
  onShowToast
}) => {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const bodySlotRefs = useRef<Record<PlatformId, HTMLDivElement | null>>(createPlatformRecord(null));
  const zCounterRef = useRef(20);
  const interactionRef = useRef<ActiveInteraction | null>(null);
  const lastAppliedZoomRef = useRef<Record<PlatformId, number>>(createPlatformRecord(1));
  const lastSelectionCursorRef = useRef<string>('default');
  const bounceTimersRef = useRef<Record<PlatformId, number | null>>(createPlatformRecord(null));

  const [cards, setCards] = useState<CardLayout[]>(() => createInitialCards(pages, project?.openPlatforms));
  const [camera, setCamera] = useState<CameraState>({ panX: 0, panY: 0, zoom: 1 });
  const [ctrlMode, setCtrlMode] = useState(false);
  const [shiftZoomMode, setShiftZoomMode] = useState(false);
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
  const initializedLayoutRef = useRef(false);
  const syncedInitialOpenPlatformsRef = useRef(false);

  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const pageStatusesRef = useRef(pageStatuses);
  pageStatusesRef.current = pageStatuses;
  const ctrlModeRef = useRef(ctrlMode);
  ctrlModeRef.current = ctrlMode;
  const shiftZoomModeRef = useRef(shiftZoomMode);
  shiftZoomModeRef.current = shiftZoomMode;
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
    const committed: Record<string, NoteCanvasPosition> = {};
    for (const id of noteIds) {
      const timer = noteZoomTimersRef.current.get(id);
      if (timer !== undefined) window.clearTimeout(timer);
      noteZoomTimersRef.current.delete(id);
      const preview = notePreviewsRef.current[id];
      if (preview) committed[id] = preview;
    }
    const updates = Object.entries(committed).map(([noteId, position]) => ({ noteId, position }));
    if (!updates.length) return;
    void window.gaoChuangApi.updateCanvasNotes(updates).then((result) => {
      if (!result.ok) noteLayoutErrorRef.current(result.error || '便签布局保存失败。');
    }).catch(() => {
      noteLayoutErrorRef.current('便签布局保存失败。');
    }).finally(() => clearNotePreviews(committed));
  }, [clearNotePreviews]);

  useEffect(() => {
    const timers = noteZoomTimersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (resetCameraTick > 0) {
      setCamera({ panX: 0, panY: 0, zoom: 1 });
    }
  }, [resetCameraTick]);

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

  useEffect(() => {
    if (!project || syncedInitialOpenPlatformsRef.current) return;
    syncedInitialOpenPlatformsRef.current = true;
    const desired = project.openPlatforms || [];
    if (desired.length === 0) return;
    setCards((prev) => {
      const next = [...prev];
      desired.forEach((pid, idx) => {
        if (!next.some((c) => c.platform === pid)) {
          next.push(createCardLayout(pid, idx, next));
        }
      });
      return next;
    });
  }, [project]);

  useEffect(() => {
    const offToggle = window.gaoChuangApi.onPlatformCardToggleRequested(({ platform, open }) => {
      setCards((prev) => {
        const exists = prev.some((c) => c.platform === platform);
        if (open) {
          if (exists) {
            zCounterRef.current += 1;
            const nextZ = zCounterRef.current;
            return prev.map((c) =>
              c.platform === platform ? { ...c, collapsed: false, zOrder: nextZ } : c
            );
          }
          zCounterRef.current += 1;
          const card = createCardLayout(platform, prev.length, prev);
          card.zOrder = zCounterRef.current;
          return [...prev, card];
        }
        if (!exists) return prev;
        return prev.filter((c) => c.platform !== platform);
      });
      if (!open) {
        setSelectedPlatforms((prev) => prev.filter((p) => p !== platform));
      } else {
        onSelectActivePlatform(platform);
      }
    });
    return () => offToggle();
  }, [onSelectActivePlatform]);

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
      const tile = Math.max(38, Math.round(LOGO_TILE_SIZE * c.zoom));
      return { left, top, width: tile, height: tile };
    }
    if (isNativeCardPlatform(card.platform)) {
      return { left, top, width: card.width * c.zoom, height: card.height * c.zoom };
    }
    return {
      left,
      top,
      width: Math.max(240, Math.round(card.width * c.zoom)),
      height: Math.max(160, Math.round(card.height * c.zoom))
    };
  }, []);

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
            ? wechatMpAuth?.authorized
              ? 'editor_ready'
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
        // Keep native WebContentsView hidden during the 400ms Q-bounce expand/collapse so webpage never reflows mid-animation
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

  // Sync WebContentsView bounds and combined zoom (card.userZoom * camera.zoom) after layout updates
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      syncNativeBounds(cards);
      for (const card of cards) {
        if (PLATFORM_CARD_MODE[card.platform] !== 'webview') continue;
        const targetZoom = Math.round(clamp(card.userZoom * camera.zoom, 0.25, 2.5) * 100) / 100;
        if (Math.abs(lastAppliedZoomRef.current[card.platform] - targetZoom) >= 0.02) {
          lastAppliedZoomRef.current[card.platform] = targetZoom;
          void window.gaoChuangApi.setCardZoom(card.platform, targetZoom);
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [cards, camera, qBouncing, workspaceSize, syncNativeBounds]);

  const bringToFront = useCallback(
    (platform: PlatformId) => {
      zCounterRef.current += 1;
      const nextZ = zCounterRef.current;
      setCards((prev) => prev.map((c) => (c.platform === platform ? { ...c, zOrder: nextZ } : c)));
      onSelectActivePlatform(platform);
    },
    [onSelectActivePlatform]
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
        setCards((prev) =>
          prev.map((c) =>
            c.platform === platform
              ? { ...c, collapsed: false, height: Math.max(MIN_CARD_H, c.expandedHeight) }
              : c
          )
        );
      });
    },
    [bringToFront, triggerQBounce]
  );

  const collapseBoard = useCallback(
    (platform: PlatformId) => {
      setSelectedPlatforms((prev) => prev.filter((p) => p !== platform));
      // Hide WebContentsView & enable CSS Q-bounce transition first, then collapse WxH -> 54x54 on next frame
      triggerQBounce(platform, Q_BOUNCE_COLLAPSE_MS);
      requestAnimationFrame(() => {
        setCards((prev) =>
          prev.map((c) =>
            c.platform === platform ? { ...c, collapsed: true, expandedHeight: c.height } : c
          )
        );
      });
    },
    [triggerQBounce]
  );

  // Initialize initial dual-card placement once on mount; never squeeze canvas on sidebar toggle
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const handleResize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w <= 0 || h <= 0) return;
      setWorkspaceSize({ width: w, height: h });

      if (!initializedLayoutRef.current) {
        initializedLayoutRef.current = true;
        setCards((prev) => {
          const cardH = Math.max(420, h - TOP_SAFE_INSET - CARD_GAP);
          const margin = 24;
          if (prev.length === 1) {
            const cardW = Math.max(MIN_CARD_W, w - margin * 2);
            return prev.map((c) => ({
              ...c,
              left: margin,
              top: TOP_SAFE_INSET,
              width: cardW,
              height: cardH,
              expandedHeight: cardH
            }));
          }
          const eachW = Math.max(MIN_CARD_W, Math.floor((w - margin * 2 - CARD_GAP) / 2));
          return prev.map((c, idx) => ({
            ...c,
            left: margin + idx * (eachW + CARD_GAP),
            top: TOP_SAFE_INSET,
            width: eachW,
            height: cardH,
            expandedHeight: cardH
          }));
        });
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

  // Zoom overall canvas camera anchored smoothly at cursor position (Ctrl + Wheel)
  const applyCameraWheel = useCallback((clientX: number, clientY: number, deltaX: number, deltaY: number) => {
    const el = canvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;

    setCamera((prev) => {
      const zoomFactor = Math.exp(-deltaY * 0.0014);
      const nextZoom = Math.round(clamp(prev.zoom * zoomFactor, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM) * 1000) / 1000;
      const worldX = (cx - prev.panX) / prev.zoom;
      const worldY = (cy - prev.panY) / prev.zoom;
      const nextPanX = cx - worldX * nextZoom - deltaX * 0.85;
      const nextPanY = cy - worldY * nextZoom;
      return {
        panX: Math.round(nextPanX * 10) / 10,
        panY: Math.round(nextPanY * 10) / 10,
        zoom: nextZoom
      };
    });
  }, []);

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
        updateNotePreviews({ [note.id]: { ...position, contentZoom: zoom } });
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

      const combinedZoom = Math.round(clamp(nextUserZoom * cameraRef.current.zoom, 0.25, 2.5) * 100) / 100;
      lastAppliedZoomRef.current[hit.card.platform] = combinedZoom;
      if (PLATFORM_CARD_MODE[hit.card.platform] === 'webview') {
        void window.gaoChuangApi.setCardZoom(hit.card.platform, combinedZoom, {
          localX: hit.localX,
          localY: hit.localY
        });
      }

      setCards((prev) =>
        prev.map((c) => (c.platform === hit.card.platform ? { ...c, userZoom: nextUserZoom } : c))
      );
    },
    [findNoteAt, findTopBoardAt, saveNoteLayouts, updateNotePreviews]
  );

  const applyInteractionPoint = useCallback(
    (clientX: number, clientY: number) => {
      const inter = interactionRef.current;
      if (!inter) return;

      const dx = clientX - inter.startClientX;
      const dy = clientY - inter.startClientY;

      if (inter.kind === 'pan') {
        setCamera((prev) => ({
          ...prev,
          panX: Math.round(inter.origPanX + dx),
          panY: Math.round(inter.origPanY + dy)
        }));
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
          return position && rectsIntersect(box, getNoteRect(position, cameraRef.current));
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
        const minWorldTop = (TITLEBAR_CLIP_Y - cameraRef.current.panY) / z;
        setCards((prev) =>
          prev.map((c) => {
            const orig = origins[c.platform];
            if (!orig) return c;
            return {
              ...c,
              left: Math.round(orig.left + wdx),
              top: Math.round(Math.max(minWorldTop, orig.top + wdy))
            };
          })
        );
        const notes = Object.entries(inter.noteOrigins ?? {});
        if (notes.length) {
          const minNoteTop = Math.min(...notes.map(([, position]) => position.canvasY));
          const noteDeltaY = Math.max(wdy, Math.min(0, minWorldTop - minNoteTop));
          inter.noteDrafts = Object.fromEntries(notes.map(([id, origin]) => [id, {
            ...origin,
            canvasX: Math.round(origin.canvasX + wdx),
            canvasY: Math.round(origin.canvasY + noteDeltaY)
          }]));
          updateNotePreviews(inter.noteDrafts);
        }
        return;
      }

      if (inter.kind === 'resize' && inter.noteId && inter.dir) {
        const dir = inter.dir;
        const origin = inter.noteOrigins?.[inter.noteId];
        if (!origin) return;
        const { minWidth, minHeight, maxSize } = NOTE_CANVAS_LIMITS;
        const width = clamp(inter.origWidth + (dir.includes('w') ? -wdx : dir.includes('e') ? wdx : 0), minWidth, maxSize);
        const height = clamp(inter.origHeight + (dir.includes('n') ? -wdy : dir.includes('s') ? wdy : 0), minHeight, maxSize);
        inter.noteDrafts = {
          [inter.noteId]: {
            ...origin,
            canvasX: Math.round(inter.origLeft + (dir.includes('w') ? inter.origWidth - width : 0)),
            canvasY: Math.round(inter.origTop + (dir.includes('n') ? inter.origHeight - height : 0)),
            width: Math.round(width),
            height: Math.round(height)
          }
        };
        updateNotePreviews(inter.noteDrafts);
        return;
      }

      if (inter.kind === 'resize' && inter.platform && inter.dir) {
        const dir = inter.dir;
        let nextLeft = inter.origLeft;
        let nextTop = inter.origTop;
        let nextW = inter.origWidth;
        let nextH = inter.origHeight;

        if (dir.includes('e')) {
          nextW = Math.max(MIN_CARD_W, inter.origWidth + wdx);
        }
        if (dir.includes('s')) {
          nextH = Math.max(MIN_CARD_H, inter.origHeight + wdy);
        }
        if (dir.includes('w')) {
          const maxLeft = inter.origLeft + inter.origWidth - MIN_CARD_W;
          const proposedLeft = Math.min(maxLeft, inter.origLeft + wdx);
          nextW = inter.origWidth + (inter.origLeft - proposedLeft);
          nextLeft = proposedLeft;
        }
        if (dir.includes('n')) {
          const minWorldTop = (TITLEBAR_CLIP_Y - cameraRef.current.panY) / z;
          const maxTop = inter.origTop + inter.origHeight - MIN_CARD_H;
          const proposedTop = Math.max(minWorldTop, Math.min(maxTop, inter.origTop + wdy));
          nextH = inter.origHeight + (inter.origTop - proposedTop);
          nextTop = proposedTop;
        }

        setCards((prev) =>
          prev.map((c) =>
            c.platform === inter.platform
              ? {
                  ...c,
                  left: Math.round(nextLeft),
                  top: Math.round(nextTop),
                  width: Math.round(nextW),
                  height: Math.round(nextH),
                  expandedHeight: Math.round(nextH)
                }
              : c
          )
        );
      }
    },
    [getCardScreenRect, updateNotePreviews]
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
      return;
    }

    if (cur.kind !== 'pan') {
      window.gaoChuangApi.setInteractionShield(false);
    }
  }, [saveNoteLayouts]);

  // Subscribe to Ctrl camera mode, Shift long-press page zoom, platform double-click actions, Esc, & shield pointer events
  useEffect(() => {
    const offCtrl = window.gaoChuangApi.onCtrlModeChanged((active) => {
      setCtrlMode(active);
      if (!active && interactionRef.current?.kind === 'pan') {
        interactionRef.current = null;
      }
    });

    const offShiftZoom = window.gaoChuangApi.onShiftZoomModeChanged((active) => {
      setShiftZoomMode(active);
      if (!active) {
        setShiftHoveredPlatform(null);
        setShiftHoveredNoteId(null);
      }
    });

    const offEscape = window.gaoChuangApi.onCanvasEscape(() => {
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
        collapseBoard(action.platform);
      } else {
        bringToFront(action.platform);
        setSelectedPlatforms([action.platform]);
        setSelectedNoteIds([]);
      }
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
        if (hit.localX <= CORNER_COLLAPSE_PX && hit.localY <= CORNER_COLLAPSE_PX) {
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
            } else if (target?.closest('.canvas-sticky-close')) {
              target.closest<HTMLButtonElement>('.canvas-sticky-close')?.click();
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
      offEscape();
      offDblClick();
      offShield();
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
    expandBoard,
    findNoteAt,
    findTopBoardAt,
    startGroupDrag,
    startNoteResize,
    updateShiftHover
  ]);

  const startCardResize = (e: React.MouseEvent, card: CardLayout, dir: ResizeDir) => {
    if (e.button !== 0 || ctrlModeRef.current || card.collapsed) return;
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

  return (
    <div className="main-area">
      <div
        ref={canvasRef}
        className={`workspace-canvas ${ctrlMode ? 'ctrl-pan-mode' : ''}`}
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
        <nav
          className="workspace-platform-bar"
          aria-label="工作区平台卡片开关"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {KNOWN_PLATFORM_IDS.map((pid) => {
            const card = cards.find((c) => c.platform === pid);
            const isOpen = Boolean(card);
            return (
              <span key={pid} className={`ws-platform-chip ${isOpen ? 'is-open' : ''}`}>
                <button
                  type="button"
                  className="ws-platform-chip-main"
                  aria-pressed={isOpen}
                  title={isOpen ? `聚焦 ${PLATFORM_DISPLAY_NAMES[pid]} 卡片` : `打开 ${PLATFORM_DISPLAY_NAMES[pid]} 卡片`}
                  onClick={() => {
                    if (!isOpen) {
                      onTogglePlatformCard(pid, true);
                    } else if (card?.collapsed) {
                      expandBoard(pid);
                    } else {
                      bringToFront(pid);
                    }
                  }}
                >
                  <span className={`ws-platform-dot platform-${pid}`} aria-hidden="true" />
                  <span>{PLATFORM_DISPLAY_NAMES[pid]}</span>
                </button>
                {isOpen && (
                  <button
                    type="button"
                    className="ws-platform-chip-close"
                    aria-label={`关闭 ${PLATFORM_DISPLAY_NAMES[pid]} 卡片`}
                    title={`关闭 ${PLATFORM_DISPLAY_NAMES[pid]} 卡片（本地稿件会保留）`}
                    onClick={() => onTogglePlatformCard(pid, false)}
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
        </nav>

        {cards.map((card) => {
          const rect = getCardScreenRect(card, camera);
          const isSelected = selectedPlatforms.includes(card.platform);
          const isBouncing = qBouncing[card.platform];
          const isDropHit = dropHitPlatform === card.platform;

          return (
            <section
              key={card.platform}
              className={[
                'card-board',
                card.collapsed ? 'is-minimized' : 'is-expanded',
                isBouncing ? 'is-q-bouncing' : '',
                isSelected ? 'is-selected' : '',
                isSelected && isDraggingSelection ? 'is-dragging' : '',
                isDropHit ? `is-drop-hit hit-${card.platform}` : ''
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
                  {renderPlatformLogo(card.platform, rect.width)}
                </button>
              ) : (
                <>
                  <div
                    ref={(node) => {
                      bodySlotRefs.current[card.platform] = node;
                    }}
                    className={`card-board-surface ${isNativeCardPlatform(card.platform) ? 'is-native-card' : ''}`}
                    onDoubleClick={
                      isNativeCardPlatform(card.platform)
                        ? (e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            if (e.clientX - r.left <= CORNER_COLLAPSE_PX && e.clientY - r.top <= CORNER_COLLAPSE_PX) {
                              collapseBoard(card.platform);
                            } else {
                              bringToFront(card.platform);
                              setSelectedPlatforms([card.platform]);
                              setSelectedNoteIds([]);
                            }
                          }
                        : undefined
                    }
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
                          {renderPlatformLogo(card.platform, 54)}
                        </div>
                      </div>
                    )}
                    <span className="card-corner-hint" />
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
            const position = notePreviews[note.id] ?? note.canvasPosition;
            const rect = getNoteRect(position, camera);
            const accent = accentForNoteKind(note.kind);
            const selected = selectedNoteIds.includes(note.id);
            const image = note.kind === 'image'
              ? images.find(({ id }) => id === note.imageAssetId)
              : undefined;
            const excerpt = note.content || (note.kind === 'link' ? note.url : '');
            const zoom = position.contentZoom ?? 1;
            return (
              <article
                key={note.id}
                data-note-id={note.id}
                className={`canvas-sticky-note accent-${accent}${selected ? ' is-selected' : ''}`}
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
                <div className="canvas-sticky-head">
                  <strong title={note.title}>{note.title}</strong>
                  <div className="canvas-sticky-actions">
                    <span className="sticky-note-tag">{formatNoteKindLabel(note.kind)}</span>
                    <button
                      type="button"
                      className="canvas-sticky-close"
                      title="移回左侧素材托盘（保留便签内容与平台绑定）"
                      aria-label={`移回托盘：${note.title}`}
                      onClick={() => {
                        setSelectedNoteIds((previous) => previous.filter((id) => id !== note.id));
                        onRemoveNoteFromCanvas(note.id);
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div className="canvas-sticky-body" style={{ fontSize: 13 * zoom * camera.zoom }}>
                  {image?.previewDataUrl ? (
                    <img
                      src={image.previewDataUrl}
                      alt={note.title}
                      draggable={false}
                      style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}
                    />
                  ) : (
                    <p className="canvas-sticky-excerpt">
                      {excerpt || (note.kind === 'image' ? '暂无图片预览' : '')}
                    </p>
                  )}
                </div>
                {note.boundPlatformIds.length > 0 && (
                  <div className="canvas-sticky-bindings">
                    {note.boundPlatformIds.map((pid) => PLATFORM_DISPLAY_NAMES[pid]).join(' · ')}
                  </div>
                )}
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
            onClick={() => setCamera({ panX: 0, panY: 0, zoom: 1 })}
            title="Ctrl+滚轮缩放画布 / Shift+滚轮缩放悬停工作页或便签内容；点击复位 100%"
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
