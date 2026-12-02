import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  PLATFORM_DISPLAY_NAMES,
  type MaterialNote,
  type MaterialNoteKind
} from '../../shared/creator-contract';
import {
  accentForNoteKind,
  type NoteDropResult,
  type WorkspaceCardSnapshot
} from '../../shared/creator-prototype';
import type {
  CardBoundsPayload,
  CardDblClickAction,
  PlatformId,
  PlatformPageStatus,
  ShieldPointerEvent
} from '../../shared/types';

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
}

interface WorkspaceCanvasProps {
  pages: 'dual' | 'xhs' | 'csdn';
  pageStatuses: Record<PlatformId, PlatformPageStatus>;
  notes: MaterialNote[];
  resetCameraTick: number;
  onSelectActivePlatform: (platform: PlatformId) => void;
  onRemoveNoteFromCanvas: (noteId: string) => void;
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

function createInitialCards(pages: 'dual' | 'xhs' | 'csdn'): CardLayout[] {
  const list: CardLayout[] = [];
  if (pages === 'dual' || pages === 'xhs') {
    list.push({
      platform: 'xhs',
      displayName: '小红书',
      left: 28,
      top: TOP_SAFE_INSET,
      width: 660,
      height: 780,
      expandedHeight: 780,
      collapsed: false,
      zOrder: 11,
      userZoom: 1
    });
  }
  if (pages === 'dual' || pages === 'csdn') {
    list.push({
      platform: 'csdn',
      displayName: 'CSDN',
      left: 706,
      top: TOP_SAFE_INSET,
      width: 660,
      height: 780,
      expandedHeight: 780,
      collapsed: false,
      zOrder: 12,
      userZoom: 1
    });
  }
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

export const WorkspaceCanvas: React.FC<WorkspaceCanvasProps> = ({
  pages,
  pageStatuses,
  notes,
  resetCameraTick,
  onSelectActivePlatform,
  onRemoveNoteFromCanvas
}) => {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const bodySlotRefs = useRef<Record<PlatformId, HTMLDivElement | null>>({ xhs: null, csdn: null });
  const zCounterRef = useRef(20);
  const interactionRef = useRef<ActiveInteraction | null>(null);
  const lastAppliedZoomRef = useRef<Record<PlatformId, number>>({ xhs: 1, csdn: 1 });
  const lastSelectionCursorRef = useRef<string>('default');
  const bounceTimersRef = useRef<Record<PlatformId, number | null>>({ xhs: null, csdn: null });

  const [cards, setCards] = useState<CardLayout[]>(() => createInitialCards(pages));
  const [camera, setCamera] = useState<CameraState>({ panX: 0, panY: 0, zoom: 1 });
  const [ctrlMode, setCtrlMode] = useState(false);
  const [shiftZoomMode, setShiftZoomMode] = useState(false);
  const [shiftHoveredPlatform, setShiftHoveredPlatform] = useState<PlatformId | null>(null);
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>([]);
  const [marqueeRect, setMarqueeRect] = useState<ScreenRect | null>(null);
  const [isDraggingSelection, setIsDraggingSelection] = useState(false);
  const [qBouncing, setQBouncing] = useState<Record<PlatformId, boolean>>({ xhs: false, csdn: false });
  const [workspaceSize, setWorkspaceSize] = useState({ width: 0, height: 0 });
  const [dropHitPlatform, setDropHitPlatform] = useState<PlatformId | null>(null);
  const dropHitTimerRef = useRef<number | null>(null);
  const initializedLayoutRef = useRef(false);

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
  const qBouncingRef = useRef(qBouncing);
  qBouncingRef.current = qBouncing;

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
    return () => {
      for (const p of ['xhs', 'csdn'] as PlatformId[]) {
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
        pageState: pageStatusesRef.current[card.platform]?.state || 'unknown'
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
    window.gaoChuangApi.syncCardBounds(payload);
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
  }, [getCardScreenRect]);

  // Sync WebContentsView bounds and combined zoom (card.userZoom * camera.zoom) after layout updates
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      syncNativeBounds(cards);
      for (const card of cards) {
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
      const hit = findTopBoardAt(clientX, clientY);
      if (!hit || hit.card.collapsed) {
        setShiftHoveredPlatform(null);
        return;
      }

      setShiftHoveredPlatform(hit.card.platform);
      const primaryDelta = Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX;
      if (Math.abs(primaryDelta) < 0.5) return;

      const zoomFactor = Math.exp(-primaryDelta * 0.0016);
      const nextUserZoom = Math.round(clamp(hit.card.userZoom * zoomFactor, 0.5, 2.0) * 100) / 100;
      if (Math.abs(nextUserZoom - hit.card.userZoom) < 0.005) return;

      const combinedZoom = Math.round(clamp(nextUserZoom * cameraRef.current.zoom, 0.25, 2.5) * 100) / 100;
      lastAppliedZoomRef.current[hit.card.platform] = combinedZoom;
      void window.gaoChuangApi.setCardZoom(hit.card.platform, combinedZoom, {
        localX: hit.localX,
        localY: hit.localY
      });

      setCards((prev) =>
        prev.map((c) => (c.platform === hit.card.platform ? { ...c, userZoom: nextUserZoom } : c))
      );
    },
    [findTopBoardAt]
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
    [getCardScreenRect]
  );

  const endInteraction = useCallback(() => {
    const cur = interactionRef.current;
    if (!cur) return;
    interactionRef.current = null;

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
  }, []);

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
      }
    });

    const offEscape = window.gaoChuangApi.onCanvasEscape(() => {
      setSelectedPlatforms([]);
      setMarqueeRect(null);
      setIsDraggingSelection(false);
      if (interactionRef.current?.kind === 'marquee' || interactionRef.current?.kind === 'group-drag') {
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
      }
    });

    const onMouseMove = (e: MouseEvent) => {
      if (shiftZoomModeRef.current && !interactionRef.current) {
        const hit = findTopBoardAt(e.clientX, e.clientY);
        setShiftHoveredPlatform(hit && !hit.card.collapsed ? hit.card.platform : null);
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
        const hit = findTopBoardAt(ev.contentX, ev.contentY);
        if (!hit) return;
        if (hit.card.collapsed) {
          setSelectedPlatforms([]);
          expandBoard(hit.card.platform);
          return;
        }
        if (hit.localX <= CORNER_COLLAPSE_PX && hit.localY <= CORNER_COLLAPSE_PX) {
          collapseBoard(hit.card.platform);
          return;
        }
        // Double-click body of an already-selected board -> exit move mode straight back to content editing
        setSelectedPlatforms([]);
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
          const hit = findTopBoardAt(ev.contentX, ev.contentY);
          if (hit && selectedPlatformsRef.current.includes(hit.card.platform)) {
            bringToFront(hit.card.platform);
            const cam = cameraRef.current;
            const origins: Partial<Record<PlatformId, { left: number; top: number }>> = {};
            for (const p of selectedPlatformsRef.current) {
              const card = cardsRef.current.find((c) => c.platform === p);
              if (card) origins[p] = { left: card.left, top: card.top };
            }
            interactionRef.current = {
              kind: 'group-drag',
              platform: hit.card.platform,
              startClientX: ev.contentX,
              startClientY: ev.contentY,
              movedEnough: false,
              origLeft: hit.card.left,
              origTop: hit.card.top,
              origWidth: hit.card.width,
              origHeight: hit.card.height,
              origPanX: cam.panX,
              origPanY: cam.panY,
              origZoom: cam.zoom,
              groupOrigins: origins
            };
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
          const hit = findTopBoardAt(ev.contentX, ev.contentY);
          setShiftHoveredPlatform(hit && !hit.card.collapsed ? hit.card.platform : null);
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
    collapseBoard,
    endInteraction,
    expandBoard,
    findTopBoardAt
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

  const handleCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const isCtrl = e.ctrlKey || ctrlModeRef.current;
    const isShift = e.shiftKey || shiftZoomModeRef.current;
    if (isCtrl) {
      e.preventDefault();
      applyCameraWheel(e.clientX, e.clientY, e.deltaX, e.deltaY);
      return;
    }
    if (isShift) {
      e.preventDefault();
      applyHoveredCardWheelZoom(e.clientX, e.clientY, e.deltaX, e.deltaY);
    }
  };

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
        onWheel={handleCanvasWheel}
        onMouseMove={handleCanvasMouseMove}
        onMouseLeave={handleCanvasMouseLeave}
      >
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
                    className="card-board-surface"
                  >
                    {isBouncing && (
                      <div className="card-expand-splash">
                        <div className={`card-logo-tile platform-${card.platform}`} style={{ width: 54, height: 54 }}>
                          {renderPlatformLogo(card.platform, 54)}
                        </div>
                      </div>
                    )}
                    <span className="card-corner-hint" />
                  </div>

                  {(['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'] as ResizeDir[]).map((dir) => (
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

        {notes
          .filter((note): note is MaterialNote & { canvasPosition: { canvasX: number; canvasY: number } } =>
            Boolean(note.canvasPosition)
          )
          .map((note) => {
            const sx = Math.round(camera.panX + note.canvasPosition.canvasX * camera.zoom);
            const sy = Math.round(camera.panY + note.canvasPosition.canvasY * camera.zoom);
            const accent = accentForNoteKind(note.kind);
            const excerpt =
              note.kind === 'link' && note.url
                ? note.content || note.url
                : note.content || note.sourcePath || '';
            return (
              <article
                key={note.id}
                data-note-id={note.id}
                className={`canvas-sticky-note accent-${accent}`}
                style={{ left: sx, top: sy }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="canvas-sticky-head">
                  <strong>{note.title}</strong>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span className="sticky-note-tag">{formatNoteKindLabel(note.kind)}</span>
                    <button
                      type="button"
                      className="canvas-sticky-close"
                      title="移回左侧素材托盘（保留便签内容与平台绑定）"
                      aria-label={`移回托盘：${note.title}`}
                      onClick={() => onRemoveNoteFromCanvas(note.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>
                {excerpt && <p className="canvas-sticky-excerpt">{excerpt}</p>}
                <div className="canvas-sticky-coords">
                  <span>
                    画布 ({note.canvasPosition.canvasX}, {note.canvasPosition.canvasY})
                  </span>
                  {note.boundPlatformIds.length > 0 && (
                    <span>
                      {' · 绑定: '}
                      {note.boundPlatformIds.map((pid) => PLATFORM_DISPLAY_NAMES[pid]).join('/')}
                    </span>
                  )}
                </div>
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

        {selectedPlatforms.length > 0 && !marqueeRect && (
          <div className="selection-hud-pill">
            已选中 {selectedPlatforms.length} 个工作区 · 拖拽移动 · 点空白处 / 双击退出
          </div>
        )}

        {(cameraModified || ctrlMode || shiftZoomMode) && (
          <button
            type="button"
            className="camera-hud-pill"
            onClick={() => setCamera({ panX: 0, panY: 0, zoom: 1 })}
            title="Ctrl+滚轮缩放画布 / Shift+滚轮缩放悬停工作页排版；点击复位 100%"
          >
            {shiftZoomMode
              ? (() => {
                  const targetCard = shiftHoveredPlatform
                    ? cards.find((c) => c.platform === shiftHoveredPlatform)
                    : null;
                  if (targetCard) {
                    return `Shift 排版缩放 · ${targetCard.displayName} ${Math.round(targetCard.userZoom * 100)}%`;
                  }
                  return 'Shift 排版缩放 · 悬停工作页滚轮';
                })()
              : `${ctrlMode ? '画布视角 · ' : ''}${Math.round(camera.zoom * 100)}%${cameraModified ? ' · 复位' : ''}`}
          </button>
        )}
      </div>
    </div>
  );
};
