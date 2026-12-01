import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CardBoundsPayload, PlatformId, PlatformPageStatus, ShieldPointerEvent } from '../../shared/types';

interface CardLayout {
  platform: PlatformId;
  displayName: string;
  draftsUrl: string;
  left: number; // world X
  top: number; // world Y
  width: number; // world width
  height: number; // world height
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

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface ActiveInteraction {
  kind: 'drag' | 'resize' | 'pan';
  dir?: ResizeDir;
  platform?: PlatformId;
  startClientX: number;
  startClientY: number;
  origLeft: number;
  origTop: number;
  origWidth: number;
  origHeight: number;
  origPanX: number;
  origPanY: number;
  origZoom: number;
}

interface WorkspaceCanvasProps {
  pages: 'dual' | 'xhs' | 'csdn';
  pageStatuses: Record<PlatformId, PlatformPageStatus>;
  resetCameraTick: number;
  onSelectActivePlatform: (platform: PlatformId) => void;
}

const CARD_HEADER_HEIGHT = 38;
const CARD_GAP = 18;
const TOP_SAFE_INSET = 44;
const TITLEBAR_CLIP_Y = 36;
const MIN_CARD_W = 320;
const MIN_CARD_H = 240;
const MIN_CAMERA_ZOOM = 0.4;
const MAX_CAMERA_ZOOM = 2.0;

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

function createInitialCards(pages: 'dual' | 'xhs' | 'csdn'): CardLayout[] {
  const list: CardLayout[] = [];
  if (pages === 'dual' || pages === 'xhs') {
    list.push({
      platform: 'xhs',
      displayName: '小红书创作',
      draftsUrl: 'https://creator.xiaohongshu.com/new/note-manager',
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
      displayName: 'CSDN 创作',
      draftsUrl: 'https://mp.csdn.net/mp_blog/manage/article',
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

export const WorkspaceCanvas: React.FC<WorkspaceCanvasProps> = ({
  pages,
  pageStatuses,
  resetCameraTick,
  onSelectActivePlatform
}) => {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const bodySlotRefs = useRef<Record<PlatformId, HTMLDivElement | null>>({ xhs: null, csdn: null });
  const zCounterRef = useRef(20);
  const interactionRef = useRef<ActiveInteraction | null>(null);
  const lastAppliedZoomRef = useRef<Record<PlatformId, number>>({ xhs: 1, csdn: 1 });

  const [cards, setCards] = useState<CardLayout[]>(() => createInitialCards(pages));
  const [camera, setCamera] = useState<CameraState>({ panX: 0, panY: 0, zoom: 1 });
  const [ctrlMode, setCtrlMode] = useState(false);
  const [shiftZoomMode, setShiftZoomMode] = useState(false);
  const [shiftHoveredPlatform, setShiftHoveredPlatform] = useState<PlatformId | null>(null);
  const [workspaceSize, setWorkspaceSize] = useState({ width: 0, height: 0 });
  const initializedLayoutRef = useRef(false);

  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const ctrlModeRef = useRef(ctrlMode);
  ctrlModeRef.current = ctrlMode;
  const shiftZoomModeRef = useRef(shiftZoomMode);
  shiftZoomModeRef.current = shiftZoomMode;

  useEffect(() => {
    if (resetCameraTick > 0) {
      setCamera({ panX: 0, panY: 0, zoom: 1 });
    }
  }, [resetCameraTick]);

  const syncNativeBounds = useCallback((snapshot?: CardLayout[]) => {
    const list = snapshot || cardsRef.current;
    const canvasEl = canvasRef.current;
    const viewW = canvasEl ? canvasEl.clientWidth : window.innerWidth;
    const viewH = canvasEl ? canvasEl.clientHeight : window.innerHeight;

    const payload: CardBoundsPayload[] = list.map((card) => {
      const slot = bodySlotRefs.current[card.platform];
      const rect = slot ? slot.getBoundingClientRect() : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };

      const w = Math.max(0, Math.round(rect.width));
      const h = Math.max(0, Math.round(rect.height));

      return {
        platform: card.platform,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: w,
        height: h,
        visible:
          !card.collapsed &&
          rect.width > 12 &&
          rect.height > 12 &&
          rect.right > 0 &&
          rect.left < viewW &&
          rect.bottom > TITLEBAR_CLIP_Y &&
          rect.top < viewH,
        zOrder: card.zOrder
      };
    });
    window.gaoChuangApi.syncCardBounds(payload);
  }, []);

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
  }, [cards, camera, workspaceSize, syncNativeBounds]);

  const bringToFront = useCallback(
    (platform: PlatformId) => {
      zCounterRef.current += 1;
      const nextZ = zCounterRef.current;
      setCards((prev) => prev.map((c) => (c.platform === platform ? { ...c, zOrder: nextZ } : c)));
      onSelectActivePlatform(platform);
    },
    [onSelectActivePlatform]
  );

  const toggleCollapsed = useCallback((platform: PlatformId) => {
    setCards((prev) =>
      prev.map((c) => {
        if (c.platform !== platform) return c;
        if (!c.collapsed) {
          return { ...c, collapsed: true, expandedHeight: c.height };
        }
        return { ...c, collapsed: false, height: Math.max(MIN_CARD_H, c.expandedHeight) };
      })
    );
  }, []);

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

  // Hit-test topmost non-collapsed work page card containing (clientX, clientY)
  const findHoveredCardAt = useCallback((clientX: number, clientY: number) => {
    const sorted = [...cardsRef.current].sort((a, b) => b.zOrder - a.zOrder);
    for (const card of sorted) {
      if (card.collapsed) continue;
      const slot = bodySlotRefs.current[card.platform];
      if (!slot) continue;
      const rect = slot.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return {
          card,
          localX: clientX - rect.left,
          localY: clientY - rect.top
        };
      }
    }
    return null;
  }, []);

  // Shift long-press + Wheel over a work page card: zoom ONLY that page's internal webpage layout centered at cursor
  const applyHoveredCardWheelZoom = useCallback(
    (clientX: number, clientY: number, deltaX: number, deltaY: number) => {
      const hit = findHoveredCardAt(clientX, clientY);
      if (!hit) {
        setShiftHoveredPlatform(null);
        return;
      }

      setShiftHoveredPlatform(hit.card.platform);
      // Windows/Chromium maps Shift + vertical wheel into deltaX; support both vertical & horizontal wheel seamlessly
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
    [findHoveredCardAt]
  );

  const applyInteractionPoint = useCallback((clientX: number, clientY: number) => {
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

    const z = inter.origZoom || 1;
    const wdx = dx / z;
    const wdy = dy / z;

    if (inter.kind === 'drag' && inter.platform) {
      const nextLeft = Math.round(inter.origLeft + wdx);
      const minWorldTop = (TITLEBAR_CLIP_Y - cameraRef.current.panY) / z;
      const nextTop = Math.round(Math.max(minWorldTop, inter.origTop + wdy));

      setCards((prev) =>
        prev.map((c) =>
          c.platform === inter.platform ? { ...c, left: nextLeft, top: nextTop } : c
        )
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
  }, []);

  const endInteraction = useCallback(() => {
    const cur = interactionRef.current;
    if (!cur) return;
    interactionRef.current = null;
    if (cur.kind !== 'pan') {
      window.gaoChuangApi.setInteractionShield(false);
    }
  }, []);

  // Subscribe to global Ctrl camera mode, Shift long-press hovered-page wheel zoom & shield pointer/wheel events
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

    const onMouseMove = (e: MouseEvent) => {
      if (shiftZoomModeRef.current && !interactionRef.current) {
        const hit = findHoveredCardAt(e.clientX, e.clientY);
        setShiftHoveredPlatform(hit ? hit.card.platform : null);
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

      if (ev.type === 'down') {
        if (ctrlModeRef.current && (ev.buttons & 1) !== 0) {
          const cam = cameraRef.current;
          interactionRef.current = {
            kind: 'pan',
            startClientX: ev.contentX,
            startClientY: ev.contentY,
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
          // Track which work page is hovered for HUD feedback; NEVER zoom on pointer movement!
          const hit = findHoveredCardAt(ev.contentX, ev.contentY);
          setShiftHoveredPlatform(hit ? hit.card.platform : null);
          return;
        }
        if (!interactionRef.current) return;
        if (ev.buttons === 0) {
          endInteraction();
          return;
        }
        applyInteractionPoint(ev.contentX, ev.contentY);
      }
    });

    return () => {
      offCtrl();
      offShiftZoom();
      offShield();
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [applyCameraWheel, applyHoveredCardWheelZoom, applyInteractionPoint, endInteraction, findHoveredCardAt]);

  const startCardInteraction = (
    e: React.MouseEvent,
    kind: 'drag' | 'resize',
    card: CardLayout,
    dir?: ResizeDir
  ) => {
    if (e.button !== 0 || ctrlModeRef.current) return;
    e.preventDefault();
    e.stopPropagation();

    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const canvasRect = canvasEl.getBoundingClientRect();

    bringToFront(card.platform);

    const cam = cameraRef.current;
    interactionRef.current = {
      kind,
      dir,
      platform: card.platform,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origLeft: card.left,
      origTop: card.top,
      origWidth: card.width,
      origHeight: card.collapsed ? CARD_HEADER_HEIGHT : card.height,
      origPanX: cam.panX,
      origPanY: cam.panY,
      origZoom: cam.zoom
    };

    const cursor = kind === 'drag' ? 'grabbing' : RESIZE_CURSORS[dir!];
    window.gaoChuangApi.setInteractionShield(true, cursor, {
      x: canvasRect.left,
      y: Math.max(TITLEBAR_CLIP_Y, canvasRect.top),
      width: canvasRect.width,
      height: Math.max(1, canvasRect.height - TITLEBAR_CLIP_Y)
    });
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (!e.ctrlKey && !ctrlModeRef.current)) return;
    e.preventDefault();
    const cam = cameraRef.current;
    interactionRef.current = {
      kind: 'pan',
      startClientX: e.clientX,
      startClientY: e.clientY,
      origLeft: 0,
      origTop: 0,
      origWidth: 0,
      origHeight: 0,
      origPanX: cam.panX,
      origPanY: cam.panY,
      origZoom: cam.zoom
    };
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

  const adjustCardUserZoom = (platform: PlatformId, nextUserZoom: number) => {
    const clamped = Math.round(clamp(nextUserZoom, 0.5, 2.0) * 100) / 100;
    setCards((prev) => prev.map((c) => (c.platform === platform ? { ...c, userZoom: clamped } : c)));
  };

  const stateLabel = (st: PlatformPageStatus['state']) => {
    if (st === 'editor_ready') return '编辑页';
    if (st === 'login_required') return '需登录';
    if (st === 'draftbox') return '草稿箱';
    if (st === 'loading') return '加载中';
    return '页面';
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
          const st = pageStatuses[card.platform];
          const zoomPct = Math.round(card.userZoom * 100);
          const screenLeft = Math.round(camera.panX + card.left * camera.zoom);
          const screenTop = Math.round(camera.panY + card.top * camera.zoom);
          const screenWidth = Math.max(240, Math.round(card.width * camera.zoom));
          const screenHeight = card.collapsed
            ? CARD_HEADER_HEIGHT
            : Math.max(160, Math.round(card.height * camera.zoom));

          return (
            <section
              key={card.platform}
              className={`card-shell ${card.collapsed ? 'collapsed' : ''}`}
              style={{
                left: screenLeft,
                top: screenTop,
                width: screenWidth,
                height: screenHeight,
                zIndex: card.zOrder
              }}
              aria-label={`${card.displayName}卡片`}
            >
              <div
                className="card-header"
                onMouseDown={(e) => startCardInteraction(e, 'drag', card)}
              >
                <div className="card-header-left">
                  <span className={`platform-dot ${card.platform}`} />
                  <span className="card-name">{card.displayName}</span>
                  <span
                    className={`badge ${
                      st.state === 'editor_ready'
                        ? 'ok'
                        : st.state === 'login_required'
                          ? 'warn'
                          : ''
                    }`}
                  >
                    {stateLabel(st.state)}
                  </span>
                  <span className="card-url" title={st.url}>
                    {st.url}
                  </span>
                </div>

                <div
                  className="card-actions"
                  onMouseDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <div className="zoom-chip" title="卡片内网页缩放">
                    <button
                      type="button"
                      onClick={() => adjustCardUserZoom(card.platform, card.userZoom - 0.1)}
                      aria-label="缩小页面"
                    >
                      −
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustCardUserZoom(card.platform, 1)}
                      aria-label="重置缩放"
                    >
                      {zoomPct}%
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustCardUserZoom(card.platform, card.userZoom + 0.1)}
                      aria-label="放大页面"
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn btn-xs"
                    title="返回上一页；若无历史步骤则回到平台创作主页"
                    onClick={() => window.gaoChuangApi.goBackCard(card.platform)}
                  >
                    返回
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => window.gaoChuangApi.reloadCard(card.platform)}
                  >
                    刷新
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => window.gaoChuangApi.navigateCard(card.platform, card.draftsUrl)}
                  >
                    草稿箱
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => toggleCollapsed(card.platform)}
                  >
                    {card.collapsed ? '展开' : '收起'}
                  </button>
                </div>
              </div>

              <div
                ref={(node) => {
                  bodySlotRefs.current[card.platform] = node;
                }}
                className="card-body-slot"
              />

              {(['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'] as ResizeDir[]).map((dir) => (
                <div
                  key={dir}
                  className={`resize-handle ${dir}`}
                  onMouseDown={(e) => startCardInteraction(e, 'resize', card, dir)}
                />
              ))}
            </section>
          );
        })}

        {(cameraModified || ctrlMode || shiftZoomMode) && (
          <button
            type="button"
            className="camera-hud-pill"
            onClick={() => setCamera({ panX: 0, panY: 0, zoom: 1 })}
            title="按住 Ctrl 拖拽平移/滚轮缩放整体画布；长按 Shift 悬停工作页滚轮以鼠标为中心缩放该页排版"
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
              : `${ctrlMode ? '视角控制中 · ' : ''}${Math.round(camera.zoom * 100)}%${cameraModified ? ' · 复位' : ''}`}
          </button>
        )}
      </div>
    </div>
  );
};
