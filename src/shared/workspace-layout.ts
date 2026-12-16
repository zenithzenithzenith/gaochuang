import {
  KNOWN_PLATFORM_IDS,
  NOTE_CANVAS_LIMITS,
  PLATFORM_CARD_MODE,
  PLATFORM_DISPLAY_NAMES,
  type NoteCanvasPosition,
  type PlatformId,
  type SavedWorkspaceCamera,
  type SavedWorkspaceCardLayout,
  type WorkspaceLayoutState
} from './creator-contract';

export const TITLEBAR_CLIP_Y = 36;
export const TOP_SAFE_INSET = 44;

// A fixed screen-space target; on small boards it can't take over the content.
export function isWorkspaceFoldCorner(localX: number, localY: number, width: number, height: number): boolean {
  return localX >= 0 && localY >= 0 &&
    localX < Math.min(48, width / 2) && localY < Math.min(48, height / 2);
}
export const CARD_GAP = 18;
export const MIN_CARD_W = 320;
export const MIN_CARD_H = 240;
export const LOGO_TILE_SIZE = 54;
export const MIN_CAMERA_ZOOM = 0.2;
export const MAX_CAMERA_ZOOM = 2.0;
export const MIN_CARD_USER_ZOOM = 0.5;
export const MAX_CARD_USER_ZOOM = 2.0;
export const DEFAULT_NOTE_WIDTH = 248;
export const DEFAULT_NOTE_HEIGHT = 194;

export type WorkspaceResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface WorkflowBoardBounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
  maxX: number;
  maxY: number;
}

export interface WorkspaceCameraState {
  panX: number;
  panY: number;
  zoom: number;
}

export interface WorkspaceCardLayout {
  platform: PlatformId;
  displayName: string;
  left: number;
  top: number;
  width: number;
  height: number;
  expandedHeight: number;
  collapsed: boolean;
  zOrder: number;
  userZoom: number;
}

/** Fit only the current task's cards into the region not covered by the editor dock. */
export function arrangeWorkflowCards(
  targets: readonly PlatformId[], existing: readonly WorkspaceCardLayout[],
  viewportWidth: number, viewportHeight: number, dockWidth: number
): { cards: WorkspaceCardLayout[]; camera: WorkspaceCameraState } {
  const board = computeWorkflowBoardBounds(viewportWidth, viewportHeight);
  const margin = 12;
  const gap = 8;
  const lead = Math.min(dockWidth, Math.max(0, viewportWidth - 105)) + margin;
  const width = Math.max(1, viewportWidth - lead - margin);
  const top = TITLEBAR_CLIP_Y + margin;
  const height = Math.max(1, viewportHeight - top - margin);
  let best = { cols: 1, w: width, h: height, score: 0 };
  for (let cols = 1; cols <= targets.length; cols++) {
    const rows = Math.ceil(targets.length / cols);
    const w = (width - (cols - 1) * gap) / cols;
    const h = (height - (rows - 1) * gap) / rows;
    const score = Math.min(w / 430, h / 315);
    if (score > best.score) best = { cols, w, h, score };
  }
  const zoom = Math.max(MIN_CAMERA_ZOOM, Math.min(1, Math.floor(best.score * 1000) / 1000));
  const camera = clampCameraToBoard({ panX: 0, panY: TITLEBAR_CLIP_Y * (1 - zoom), zoom }, viewportWidth, viewportHeight, board);
  const unselected = existing.filter(card => !targets.includes(card.platform));
  const existingZoom = new Map(existing.map(card => [card.platform, card.userZoom]));
  const z = existing.reduce((max, card) => Math.max(max, card.zOrder), 20);
  const cards = targets.map((platform, i): WorkspaceCardLayout => {
    const row = Math.floor(i / best.cols);
    const col = i % best.cols;
    const inRow = Math.min(best.cols, targets.length - row * best.cols);
    const x = lead + (best.cols - inRow) * (best.w + gap) / 2 + col * (best.w + gap);
    const y = top + row * (best.h + gap);
    const width = Math.floor(best.w / zoom);
    const height = Math.floor(best.h / zoom);
    return {
      platform, displayName: PLATFORM_DISPLAY_NAMES[platform],
      left: (x - camera.panX) / zoom, top: (y - camera.panY) / zoom,
      width, height, expandedHeight: height, collapsed: false, zOrder: z + i + 1, userZoom: existingZoom.get(platform) ?? 1
    };
  });
  return { cards: [...unselected, ...cards], camera };
}

/** Keep desktop web layout breakpoints such as the preview column inside a small work card. */
export function fitWorkflowWebViewport(width: number, height: number): number {
  return Math.max(MIN_CAMERA_ZOOM, Math.min(1, Math.floor(Math.min(width / 1360, height / 700) * 100) / 100));
}

export type FocusDockState = 'hidden' | 'pill' | 'expanded';

export interface FocusedCardTarget {
  camera: WorkspaceCameraState;
  card: WorkspaceCardLayout;
}

/**
 * Compute target camera and focused card geometry inside the existing canvas.
 * - Expanded left dock: leaves room for the expanded dock width (544px).
 * - Pill / hidden left dock: fills the full workspace (12px margin); pill floats above.
 * - Always preserves the top 36px titlebar and leaves clearance for the bottom resting arch.
 */
export function computeFocusedCardLayout(
  card: WorkspaceCardLayout,
  viewportWidth: number,
  viewportHeight: number,
  dockState: FocusDockState,
  topZOrder: number,
  expandedDockWidth = 544
): FocusedCardTarget {
  const safeW = Math.max(420, Math.round(viewportWidth || 1520));
  const safeH = Math.max(360, Math.round(viewportHeight || 940));
  const board = computeWorkflowBoardBounds(safeW, safeH);
  const leftInset = dockState === 'expanded' ? Math.min(expandedDockWidth, Math.max(12, safeW - 360)) : 12;
  const rightInset = 12;
  const topInset = TITLEBAR_CLIP_Y + 8;
  const bottomInset = 24;
  const width = Math.max(MIN_CARD_W, safeW - leftInset - rightInset);
  const height = Math.max(MIN_CARD_H, safeH - topInset - bottomInset);
  const camera = clampCameraToBoard({ panX: 0, panY: 0, zoom: 1 }, safeW, safeH, board);
  const focusedCard: WorkspaceCardLayout = {
    ...card,
    left: Math.round((leftInset - camera.panX) / camera.zoom),
    top: Math.round((topInset - camera.panY) / camera.zoom),
    width: Math.round(width / camera.zoom),
    height: Math.round(height / camera.zoom),
    expandedHeight: Math.round(height / camera.zoom),
    collapsed: false,
    zOrder: topZOrder,
    userZoom: 1
  };
  return { camera, card: focusedCard };
}

export interface WorkflowChoreographyTimings {
  cameraLeadDurationMs: number;
  cardStartOffsetMs: number;
  staggerMs: number;
  cardDurationMs: number;
  settleDurationMs: number;
  totalDurationMs: number;
}

/** Let each card land before the next one moves, even when all twelve are selected. */
export function computeWorkflowChoreographyTimings(platformCount: number): WorkflowChoreographyTimings {
  const count = Math.max(1, Math.floor(platformCount));
  const cardDurationMs = count <= 5 ? 820 : count <= 8 ? 700 : 620;
  const staggerMs = count === 1 ? 0 : cardDurationMs + 65;
  const cameraLeadDurationMs = 480;
  const cardStartOffsetMs = cameraLeadDurationMs + 70;
  const lastCardEnd = cardStartOffsetMs + (count - 1) * staggerMs + cardDurationMs;
  const settleDurationMs = 280;
  const totalDurationMs = Math.max(cameraLeadDurationMs + settleDurationMs, lastCardEnd + 220);
  return {
    cameraLeadDurationMs,
    cardStartOffsetMs,
    staggerMs,
    cardDurationMs,
    settleDurationMs,
    totalDurationMs
  };
}

/** Glide to the slot, then absorb at most five screen pixels of damped landing motion. */
export function sampleWorkflowLanding(progress: number): { approach: number; reboundPx: number } {
  const p = clamp(progress, 0, 1);
  const a = Math.min(1, p / 0.76);
  const q = clamp((p - 0.76) / 0.24, 0, 1);
  // Quintic ease-in/out softly releases cards without a discrete velocity jump.
  const approach = a * a * a * (a * (a * 6 - 15) + 10);
  const reboundPx = q <= 0 || q >= 1 ? 0 : 5 * Math.sin(q * Math.PI * 2) * (1 - q) ** 2 * Math.min(1, q * 9);
  return { approach, reboundPx };
}

export interface WorldBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function defaultCardWidth(platform: PlatformId): number {
  return PLATFORM_CARD_MODE[platform] === 'native-card' ? 560 : 660;
}

/**
 * Compute the maximum world-space workflow board rectangle corresponding to the canvas viewport
 * zoomed all the way out to MIN_CAMERA_ZOOM (20%).
 *
 * At zoom = 0.2:
 *   board.width * 0.2 === viewportWidth
 *   board.height * 0.2 === viewportHeight - TITLEBAR_CLIP_Y
 * so the entire workflow background board fills the visible canvas below the titlebar exactly.
 */
export function computeWorkflowBoardBounds(
  viewportWidth: number,
  viewportHeight: number
): WorkflowBoardBounds {
  const safeViewW = Math.max(320, Math.round(Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1520));
  const safeViewH = Math.max(
    TITLEBAR_CLIP_Y + 240,
    Math.round(Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 940)
  );
  const playableH = Math.max(240, safeViewH - TITLEBAR_CLIP_Y);
  const width = Math.round(safeViewW / MIN_CAMERA_ZOOM);
  const height = Math.round(playableH / MIN_CAMERA_ZOOM);
  const minX = 0;
  const minY = TITLEBAR_CLIP_Y;
  return {
    minX,
    minY,
    width,
    height,
    maxX: minX + width,
    maxY: minY + height
  };
}

/**
 * Clamp camera zoom to [20%, 200%] and pan so the visible canvas viewport never leaves the workflow board.
 */
export function clampCameraToBoard(
  camera: WorkspaceCameraState,
  viewportWidth: number,
  viewportHeight: number,
  board?: WorkflowBoardBounds
): WorkspaceCameraState {
  const safeViewW = Math.max(320, Math.round(Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1520));
  const safeViewH = Math.max(
    TITLEBAR_CLIP_Y + 240,
    Math.round(Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 940)
  );
  const b = board ?? computeWorkflowBoardBounds(safeViewW, safeViewH);
  const rawZoom = Number.isFinite(camera.zoom) ? camera.zoom : 1;
  const zoom = Math.round(clamp(rawZoom, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM) * 1000) / 1000;

  const maxPanX = -b.minX * zoom;
  const minPanX = safeViewW - b.maxX * zoom;
  const rawPanX = Number.isFinite(camera.panX) ? camera.panX : 0;
  const clampedPanX = minPanX > maxPanX ? (minPanX + maxPanX) / 2 : clamp(rawPanX, minPanX, maxPanX);

  const maxPanY = TITLEBAR_CLIP_Y - b.minY * zoom;
  const minPanY = safeViewH - b.maxY * zoom;
  const rawPanY = Number.isFinite(camera.panY) ? camera.panY : 0;
  const clampedPanY = minPanY > maxPanY ? (minPanY + maxPanY) / 2 : clamp(rawPanY, minPanY, maxPanY);

  const panX = Math.round(clampedPanX * 10) / 10;
  const panY = Math.round(clampedPanY * 10) / 10;
  return {
    panX: Object.is(panX, -0) ? 0 : panX,
    panY: Object.is(panY, -0) ? 0 : panY,
    zoom
  };
}

export function getCardWorldFootprint(card: Pick<WorkspaceCardLayout, 'width' | 'height' | 'collapsed'>): {
  width: number;
  height: number;
} {
  if (card.collapsed) {
    return { width: LOGO_TILE_SIZE, height: LOGO_TILE_SIZE };
  }
  return { width: card.width, height: card.height };
}

/**
 * Clamp a platform card's size and position strictly within the workflow board boundary.
 */
export function clampCardToBoard<T extends WorkspaceCardLayout>(card: T, board: WorkflowBoardBounds): T {
  const maxW = Math.max(MIN_CARD_W, board.width);
  const maxH = Math.max(MIN_CARD_H, board.height);
  const width = Math.round(clamp(Number.isFinite(card.width) ? card.width : defaultCardWidth(card.platform), MIN_CARD_W, maxW));
  const rawExpandedH = Number.isFinite(card.expandedHeight) ? card.expandedHeight : card.height;
  const expandedHeight = Math.round(clamp(Number.isFinite(rawExpandedH) ? rawExpandedH : 780, MIN_CARD_H, maxH));
  const height = Math.round(clamp(Number.isFinite(card.height) ? card.height : expandedHeight, MIN_CARD_H, maxH));

  const footW = card.collapsed ? LOGO_TILE_SIZE : width;
  const footH = card.collapsed ? LOGO_TILE_SIZE : height;
  const maxLeft = Math.max(board.minX, board.maxX - footW);
  const maxTop = Math.max(board.minY, board.maxY - footH);
  const left = Math.round(clamp(Number.isFinite(card.left) ? card.left : board.minX, board.minX, maxLeft));
  const top = Math.round(clamp(Number.isFinite(card.top) ? card.top : board.minY, board.minY, maxTop));
  const userZoom =
    Math.round(
      clamp(Number.isFinite(card.userZoom) ? card.userZoom : 1, MIN_CARD_USER_ZOOM, MAX_CARD_USER_ZOOM) * 100
    ) / 100;

  if (
    left === card.left &&
    top === card.top &&
    width === card.width &&
    height === card.height &&
    expandedHeight === card.expandedHeight &&
    userZoom === card.userZoom
  ) {
    return card;
  }

  return {
    ...card,
    left,
    top,
    width,
    height,
    expandedHeight,
    userZoom
  };
}

/**
 * Clamp a canvas sticky note's position & dimensions strictly within the workflow board boundary.
 */
export function clampNoteToBoard(
  position: NoteCanvasPosition,
  board: WorkflowBoardBounds
): NoteCanvasPosition {
  const { minWidth, minHeight, maxSize, minZoom, maxZoom } = NOTE_CANVAS_LIMITS;
  const maxW = Math.max(minWidth, Math.min(maxSize, board.width));
  const maxH = Math.max(minHeight, Math.min(maxSize, board.height));

  const width =
    typeof position.width === 'number' && Number.isFinite(position.width)
      ? Math.round(clamp(position.width, minWidth, maxW))
      : undefined;
  const height =
    typeof position.height === 'number' && Number.isFinite(position.height)
      ? Math.round(clamp(position.height, minHeight, maxH))
      : undefined;

  const footW = width ?? DEFAULT_NOTE_WIDTH;
  const footH = height ?? DEFAULT_NOTE_HEIGHT;
  const maxX = Math.max(board.minX, board.maxX - footW);
  const maxY = Math.max(board.minY, board.maxY - footH);

  const canvasX = Math.round(clamp(Number.isFinite(position.canvasX) ? position.canvasX : board.minX, board.minX, maxX));
  const canvasY = Math.round(clamp(Number.isFinite(position.canvasY) ? position.canvasY : board.minY, board.minY, maxY));

  const contentZoom =
    typeof position.contentZoom === 'number' && Number.isFinite(position.contentZoom)
      ? Math.round(clamp(position.contentZoom, minZoom, maxZoom) * 100) / 100
      : undefined;

  return {
    canvasX,
    canvasY,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(contentZoom !== undefined ? { contentZoom } : {})
  };
}

/**
 * Rigid-body group-drag delta clamping across any mix of platform cards and sticky notes.
 * Stops the whole group cleanly as soon as any selected item touches one of the 4 board edges,
 * preserving the relative layout of multi-selected modules.
 */
export function clampGroupDragDelta(
  requestedDx: number,
  requestedDy: number,
  items: readonly WorldBox[],
  board: WorkflowBoardBounds
): { dx: number; dy: number } {
  if (items.length === 0) {
    return { dx: 0, dy: 0 };
  }
  let minDx = -Infinity;
  let maxDx = Infinity;
  let minDy = -Infinity;
  let maxDy = Infinity;

  for (const item of items) {
    minDx = Math.max(minDx, board.minX - item.left);
    maxDx = Math.min(maxDx, board.maxX - item.width - item.left);
    minDy = Math.max(minDy, board.minY - item.top);
    maxDy = Math.min(maxDy, board.maxY - item.height - item.top);
  }

  const dx = minDx <= maxDx ? clamp(requestedDx, minDx, maxDx) : 0;
  const dy = minDy <= maxDy ? clamp(requestedDy, minDy, maxDy) : 0;
  return { dx, dy };
}

/**
 * Clamp an 8-direction resize of a platform card strictly within the workflow board.
 */
export function clampCardResize(
  orig: WorldBox,
  dir: WorkspaceResizeDir,
  wdx: number,
  wdy: number,
  board: WorkflowBoardBounds
): WorldBox {
  const rightEdge = Math.min(board.maxX, orig.left + orig.width);
  const bottomEdge = Math.min(board.maxY, orig.top + orig.height);

  let nextLeft = orig.left;
  let nextTop = orig.top;
  let nextW = orig.width;
  let nextH = orig.height;

  if (dir.includes('e')) {
    const maxW = Math.max(MIN_CARD_W, board.maxX - orig.left);
    nextW = clamp(orig.width + wdx, MIN_CARD_W, maxW);
  }
  if (dir.includes('s')) {
    const maxH = Math.max(MIN_CARD_H, board.maxY - orig.top);
    nextH = clamp(orig.height + wdy, MIN_CARD_H, maxH);
  }
  if (dir.includes('w')) {
    const maxLeft = Math.max(board.minX, rightEdge - MIN_CARD_W);
    const proposedLeft = clamp(orig.left + wdx, board.minX, maxLeft);
    nextLeft = proposedLeft;
    nextW = Math.max(MIN_CARD_W, rightEdge - proposedLeft);
  }
  if (dir.includes('n')) {
    const maxTop = Math.max(board.minY, bottomEdge - MIN_CARD_H);
    const proposedTop = clamp(orig.top + wdy, board.minY, maxTop);
    nextTop = proposedTop;
    nextH = Math.max(MIN_CARD_H, bottomEdge - proposedTop);
  }

  const width = Math.round(clamp(nextW, MIN_CARD_W, Math.max(MIN_CARD_W, board.width)));
  const height = Math.round(clamp(nextH, MIN_CARD_H, Math.max(MIN_CARD_H, board.height)));
  const left = Math.round(clamp(nextLeft, board.minX, Math.max(board.minX, board.maxX - width)));
  const top = Math.round(clamp(nextTop, board.minY, Math.max(board.minY, board.maxY - height)));
  return { left, top, width, height };
}

/**
 * Clamp an 8-direction resize of a sticky note strictly within BOTH NOTE_CANVAS_LIMITS and the workflow board.
 */
export function clampNoteResize(
  orig: WorldBox,
  dir: WorkspaceResizeDir,
  wdx: number,
  wdy: number,
  board: WorkflowBoardBounds
): WorldBox {
  const { minWidth, minHeight, maxSize } = NOTE_CANVAS_LIMITS;
  const maxW = Math.max(minWidth, Math.min(maxSize, board.width));
  const maxH = Math.max(minHeight, Math.min(maxSize, board.height));
  const rightEdge = Math.min(board.maxX, orig.left + orig.width);
  const bottomEdge = Math.min(board.maxY, orig.top + orig.height);

  let nextLeft = orig.left;
  let nextTop = orig.top;
  let nextW = orig.width;
  let nextH = orig.height;

  if (dir.includes('e')) {
    const availW = Math.max(minWidth, Math.min(maxW, board.maxX - orig.left));
    nextW = clamp(orig.width + wdx, minWidth, availW);
  }
  if (dir.includes('s')) {
    const availH = Math.max(minHeight, Math.min(maxH, board.maxY - orig.top));
    nextH = clamp(orig.height + wdy, minHeight, availH);
  }
  if (dir.includes('w')) {
    const minLeft = Math.max(board.minX, rightEdge - maxW);
    const maxLeft = Math.max(minLeft, rightEdge - minWidth);
    const proposedLeft = clamp(orig.left + wdx, minLeft, maxLeft);
    nextLeft = proposedLeft;
    nextW = clamp(rightEdge - proposedLeft, minWidth, maxW);
  }
  if (dir.includes('n')) {
    const minTop = Math.max(board.minY, bottomEdge - maxH);
    const maxTop = Math.max(minTop, bottomEdge - minHeight);
    const proposedTop = clamp(orig.top + wdy, minTop, maxTop);
    nextTop = proposedTop;
    nextH = clamp(bottomEdge - proposedTop, minHeight, maxH);
  }

  const width = Math.round(clamp(nextW, minWidth, maxW));
  const height = Math.round(clamp(nextH, minHeight, maxH));
  const left = Math.round(clamp(nextLeft, board.minX, Math.max(board.minX, board.maxX - width)));
  const top = Math.round(clamp(nextTop, board.minY, Math.max(board.minY, board.maxY - height)));
  return { left, top, width, height };
}

export function toSavedCardLayout(card: WorkspaceCardLayout): SavedWorkspaceCardLayout {
  return {
    left: Math.round(card.left),
    top: Math.round(card.top),
    width: Math.round(card.width),
    height: Math.round(card.height),
    expandedHeight: Math.round(card.expandedHeight),
    collapsed: Boolean(card.collapsed),
    zOrder: Math.round(card.zOrder),
    userZoom: Math.round(clamp(card.userZoom, MIN_CARD_USER_ZOOM, MAX_CARD_USER_ZOOM) * 100) / 100
  };
}

export function fromSavedCardLayout(
  platform: PlatformId,
  saved: SavedWorkspaceCardLayout,
  board: WorkflowBoardBounds
): WorkspaceCardLayout {
  return clampCardToBoard(
    {
      platform,
      displayName: PLATFORM_DISPLAY_NAMES[platform],
      left: saved.left,
      top: saved.top,
      width: saved.width,
      height: saved.height,
      expandedHeight: saved.expandedHeight,
      collapsed: Boolean(saved.collapsed),
      zOrder: Number.isFinite(saved.zOrder) ? Math.round(saved.zOrder) : 11,
      userZoom: Number.isFinite(saved.userZoom) ? saved.userZoom : 1
    },
    board
  );
}

/**
 * Build an initial card list for the given open platforms, preserving any previously saved card layouts
 * verbatim (clamped to board bounds) and laying out only unsaved cards cleanly inside the workflow board.
 */
export function buildInitialCardsForViewport(
  targetPlatforms: readonly PlatformId[],
  savedCards: Partial<Record<PlatformId, SavedWorkspaceCardLayout>> | undefined,
  viewportWidth: number,
  viewportHeight: number,
  board?: WorkflowBoardBounds
): WorkspaceCardLayout[] {
  const safeViewW = Math.max(320, Math.round(viewportWidth || 1520));
  const safeViewH = Math.max(TITLEBAR_CLIP_Y + 240, Math.round(viewportHeight || 940));
  const b = board ?? computeWorkflowBoardBounds(safeViewW, safeViewH);

  const margin = 24;
  const defaultCardH = Math.round(clamp(safeViewH - TOP_SAFE_INSET - CARD_GAP, 420, b.height));
  const unsavedPlatforms = targetPlatforms.filter((pid) => !savedCards?.[pid]);
  const allUnsaved = unsavedPlatforms.length === targetPlatforms.length;

  const unsavedPositions = new Map<PlatformId, WorkspaceCardLayout>();

  if (allUnsaved && unsavedPlatforms.length === 1) {
    const pid = unsavedPlatforms[0];
    const cardW = Math.max(MIN_CARD_W, Math.min(b.width - margin * 2, safeViewW - margin * 2));
    unsavedPositions.set(
      pid,
      clampCardToBoard(
        {
          platform: pid,
          displayName: PLATFORM_DISPLAY_NAMES[pid],
          left: margin,
          top: TOP_SAFE_INSET,
          width: cardW,
          height: defaultCardH,
          expandedHeight: defaultCardH,
          collapsed: false,
          zOrder: 11,
          userZoom: 1
        },
        b
      )
    );
  } else if (allUnsaved && unsavedPlatforms.length === 2) {
    const eachW = Math.max(MIN_CARD_W, Math.floor((safeViewW - margin * 2 - CARD_GAP) / 2));
    unsavedPlatforms.forEach((pid, idx) => {
      unsavedPositions.set(
        pid,
        clampCardToBoard(
          {
            platform: pid,
            displayName: PLATFORM_DISPLAY_NAMES[pid],
            left: margin + idx * (eachW + CARD_GAP),
            top: TOP_SAFE_INSET,
            width: eachW,
            height: defaultCardH,
            expandedHeight: defaultCardH,
            collapsed: false,
            zOrder: 11 + idx,
            userZoom: 1
          },
          b
        )
      );
    });
  } else {
    // Multi-card wrapped grid strictly inside the workflow board so even 12 cards never overflow the 20% boundary
    let cursorX = margin;
    let cursorY = TOP_SAFE_INSET;
    let rowMaxH = 0;
    const baseZ = 11;

    unsavedPlatforms.forEach((pid, idx) => {
      const cardW = Math.min(defaultCardWidth(pid), Math.max(MIN_CARD_W, b.width - margin * 2));
      const cardH = Math.min(780, Math.max(MIN_CARD_H, Math.min(defaultCardH, b.height - margin * 2)));
      if (cursorX > margin && cursorX + cardW > b.maxX - margin) {
        cursorX = margin;
        cursorY += rowMaxH + CARD_GAP;
        rowMaxH = 0;
      }
      if (cursorY + cardH > b.maxY - margin) {
        // Cascade safely inside the top-left region if rows exceed board height
        const cascadeStep = 36;
        const maxStepsX = Math.max(1, Math.floor((b.width - margin * 2 - cardW) / cascadeStep));
        const maxStepsY = Math.max(1, Math.floor((b.height - margin * 2 - cardH) / cascadeStep));
        cursorX = margin + (idx % maxStepsX) * cascadeStep;
        cursorY = TOP_SAFE_INSET + (idx % maxStepsY) * cascadeStep;
      }
      unsavedPositions.set(
        pid,
        clampCardToBoard(
          {
            platform: pid,
            displayName: PLATFORM_DISPLAY_NAMES[pid],
            left: cursorX,
            top: cursorY,
            width: cardW,
            height: cardH,
            expandedHeight: cardH,
            collapsed: false,
            zOrder: baseZ + idx,
            userZoom: 1
          },
          b
        )
      );
      cursorX += cardW + CARD_GAP;
      rowMaxH = Math.max(rowMaxH, cardH);
    });
  }

  return targetPlatforms.map((pid, idx) => {
    const saved = savedCards?.[pid];
    if (saved) {
      return fromSavedCardLayout(pid, saved, b);
    }
    return (
      unsavedPositions.get(pid) ??
      clampCardToBoard(
        {
          platform: pid,
          displayName: PLATFORM_DISPLAY_NAMES[pid],
          left: margin + idx * 42,
          top: TOP_SAFE_INSET,
          width: defaultCardWidth(pid),
          height: 780,
          expandedHeight: 780,
          collapsed: false,
          zOrder: 11 + idx,
          userZoom: 1
        },
        b
      )
    );
  });
}

/**
 * Place a single newly opened platform card inside the workflow board.
 * If the user previously positioned this platform before closing it, restores that remembered layout.
 */
export function placeSingleNewCardWithinBoard(
  platform: PlatformId,
  existingCards: readonly WorkspaceCardLayout[],
  rememberedLayout: SavedWorkspaceCardLayout | undefined,
  zOrder: number,
  board: WorkflowBoardBounds
): WorkspaceCardLayout {
  if (rememberedLayout) {
    return clampCardToBoard(
      {
        ...fromSavedCardLayout(platform, rememberedLayout, board),
        collapsed: false,
        zOrder
      },
      board
    );
  }
  const margin = 28;
  const width = Math.min(defaultCardWidth(platform), Math.max(MIN_CARD_W, board.width - margin * 2));
  const height = Math.min(780, Math.max(MIN_CARD_H, board.height - margin * 2));
  const stepX = 48;
  const stepY = 32;
  const idx = existingCards.length;
  const availX = Math.max(1, board.width - margin * 2 - width);
  const availY = Math.max(1, board.height - margin * 2 - height);
  const left = board.minX + margin + ((idx * stepX) % availX);
  const top = board.minY + Math.max(TOP_SAFE_INSET - board.minY, 8) + ((idx * stepY) % availY);

  return clampCardToBoard(
    {
      platform,
      displayName: PLATFORM_DISPLAY_NAMES[platform],
      left,
      top,
      width,
      height,
      expandedHeight: height,
      collapsed: false,
      zOrder,
      userZoom: 1
    },
    board
  );
}

/**
 * Serialize current open cards + any remembered closed-card layouts + camera into WorkspaceLayoutState.
 */
export function buildWorkspaceLayoutSnapshot(
  openCards: readonly WorkspaceCardLayout[],
  rememberedCards: Partial<Record<PlatformId, SavedWorkspaceCardLayout>>,
  camera: SavedWorkspaceCamera,
  board: WorkflowBoardBounds
): WorkspaceLayoutState {
  const cards: Partial<Record<PlatformId, SavedWorkspaceCardLayout>> = {};
  for (const pid of KNOWN_PLATFORM_IDS) {
    const remembered = rememberedCards[pid];
    if (remembered) {
      cards[pid] = { ...remembered };
    }
  }
  for (const card of openCards) {
    cards[card.platform] = toSavedCardLayout(card);
  }
  const panX = Math.round(camera.panX * 10) / 10;
  const panY = Math.round(camera.panY * 10) / 10;
  return {
    camera: {
      panX: Object.is(panX, -0) ? 0 : panX,
      panY: Object.is(panY, -0) ? 0 : panY,
      zoom: Math.round(clamp(camera.zoom, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM) * 1000) / 1000
    },
    cards,
    boardWidth: board.width,
    boardHeight: board.height
  };
}
