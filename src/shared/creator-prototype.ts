import type {
  LegacyMaterialNoteKind,
  MaterialNoteKind,
  WorkspacePlatformCard
} from './creator-contract';
import type { AdapterResult, PlatformId, PlatformPageStatus, ProjectDocument } from './types';
import { clampNoteToBoard, computeWorkflowBoardBounds } from './workspace-layout';
export type {
  WorkflowWriteRequest,
  WorkflowWriteSelectionItem,
  WorkflowWriteSource
} from './workflow-batch';

export interface WorkflowLayoutRequest {
  layoutId: string;
  platformIds: PlatformId[];
  dockWidth: number;
}

export interface WorkflowWriteUpdate {
  requestId: string;
  platformId: PlatformId;
  state: 'queued' | 'compressing' | 'writing' | 'written' | 'partial' | 'blocked';
  draftKey: string;
  message: string;
  source?: 'workflow' | 'local-draft';
}

export interface AdapterFillProgressEvent {
  platform: PlatformId;
  phase: 'compressing' | 'filling';
  message: string;
}

export interface KuaishouCompressionNotice {
  originalRevisionId: string;
  originalLength: number;
  compressedLength: number;
  modelLabel: string;
  effectiveDraftKey: string;
}

/** Progress is shared by the painted sheet and the native WebView2 cut. */
export interface CreatorContourPayload {
  motionId: number;
  position: number;
}

export const CREATOR_SHOULDER_PERCENT = 28;
export const CREATOR_SHEET_RADIUS = 22;

export function computeCreatorMotionFrame(width: number, height: number, t: number) {
  const smooth = (start: number, end: number) => {
    const u = Math.max(0, Math.min(1, (t - start) / (end - start)));
    return u * u * (3 - 2 * u);
  };
  const sx = 1 - smooth(.14, 1) * (1 - Math.min(1, CREATOR_DROP.width / Math.max(1, width)));
  const sy = 1 - smooth(.02, .88) * (1 - Math.min(1, CREATOR_DROP.height / Math.max(1, height)));
  const round = smooth(.1, .9);
  const rx = CREATOR_SHEET_RADIUS * (1 - round) + width * CREATOR_SHOULDER_PERCENT / 100 * round;
  const ry = CREATOR_SHEET_RADIUS * (1 - round) + height * round;
  return { sx, sy, rx, ry };
}

/** A Douyin file handoff can have side effects even when the caption or
 * preview cannot be verified. Never resubmit that page as an empty one. */
export function editorWriteOutcome(result: AdapterResult): 'written' | 'partial' | 'blocked' {
  if (result.ok) return 'written';
  if (result.platform === 'douyin' && (
    result.details?.browserPhotoHandoff === true ||
    result.status === 'photo_preview_unverified' || result.status === 'photo_caption_pending' || result.status === 'photo_review_required' ||
    (result.status === 'photo_handoff_unverified' && result.details?.requested === true)
  )) return 'partial';
  return result.platform === 'wechat-channels' && result.status === 'upload_preview_only' &&
    result.details?.descriptionVerified === true && result.details?.videoUploadVerified === false &&
    result.details?.hasMediaPreview === true ? 'partial' : 'blocked';
}

export function isRecordedWorkflowWrite(state: WorkflowWriteUpdate['state'] | undefined): boolean {
  return state === 'written' || state === 'partial';
}

/** Local-only key. An earlier success applies only to the exact content and materials it sent. */
export function workflowWriteDraftKey(project: ProjectDocument, platform: PlatformId): string {
  const draft = project.drafts[platform];
  const imageIds = draft.imageIds;
  const image = (id: string) => {
    const asset = project.material.images.find(entry => entry.id === id);
    return [id, asset?.path ?? null, asset?.sizeBytes ?? null];
  };
  const video = draft.videoAssetId
    ? project.notes.find(note => note.id === draft.videoAssetId && note.kind === 'video')
    : undefined;
  return JSON.stringify([draft.title, draft.body, draft.topics, imageIds.map(image),
    draft.videoAssetId ?? null, video?.sourcePath ?? null,
    draft.coverAssetId ? image(draft.coverAssetId) : null,
    draft.canonicalUrl ?? null, draft.coverImageUrl ?? null]);
}

export const TITLEBAR_HEIGHT = 36;
export const PANEL_HOVER_LEAVE_DWELL_MS = 280;
// Extra paint space above and beside the panel, outside its hover target.
export const CREATOR_SHADOW_INSET = 14;
export const CREATOR_DROP = { width: 380, height: 18 } as const;

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CreatorPanelGeometry extends RectBounds {
  radius: number;
  compact: boolean;
  dpiScale: number;
}

export type FocusRestoreTarget = 'ui' | 'dock' | PlatformId;

export interface WorkspaceCardSnapshot {
  headerInset?: number;
  platform: PlatformId;
  displayName: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  collapsed: boolean;
  zOrder: number;
  pageState?: PlatformPageStatus['state'];
}

export interface WorkspaceCameraSnapshot {
  panX: number;
  panY: number;
  zoom: number;
}

export interface WorkspaceGeometrySnapshot {
  settling?: boolean;
  marqueeRect?: RectBounds;
  canvasRect: RectBounds;
  camera: WorkspaceCameraSnapshot;
  cards: WorkspaceCardSnapshot[];
}

export interface CreatorPanelStatePayload {
  restrictToOpenPlatforms?: boolean;
  open: boolean;
  /** A hover preview does not take keyboard focus or persist across launches. */
  preview: boolean;
  motionId?: number;
  bounds: CreatorPanelGeometry;
  windowBounds: RectBounds;
  dpiScale: number;
  lastFocusTarget: FocusRestoreTarget;
  restoredFocusTarget?: FocusRestoreTarget | null;
  openPlatforms: WorkspacePlatformCard[];
}

export type NoteAccent = 'amber' | 'sky' | 'rose' | 'violet';

export function accentForNoteKind(kind: LegacyMaterialNoteKind): NoteAccent {
  switch (kind) {
    case 'link':
      return 'sky';
    case 'image':
      return 'rose';
    case 'video':
      return 'violet';
    case 'snippet':
      return 'sky';
    case 'text':
    default:
      return 'amber';
  }
}

export interface PrototypeStickyNote {
  id: string;
  title: string;
  kind: MaterialNoteKind | 'snippet';
  excerpt: string;
  accent: NoteAccent;
}

export const PROTOTYPE_TEST_NOTES: PrototypeStickyNote[] = [
  {
    id: 'note_release_core',
    title: '版本亮点便签',
    kind: 'text',
    excerpt: '双真实编辑页并行承载小红书与 CSDN，支持自由缩放与 80% 聚焦。',
    accent: 'amber'
  },
  {
    id: 'note_cli_cmds',
    title: '实操命令便签',
    kind: 'text',
    excerpt: 'npm run build && npm start（便携版直接运行 GaoChuang.exe）',
    accent: 'sky'
  },
  {
    id: 'note_demo_shot_1',
    title: '工作台总览截图便签',
    kind: 'image',
    excerpt: '测试素材：demo-shot-1.png（不写入官方页，仅验证命中反馈）',
    accent: 'rose'
  }
];

export interface NoteDragStartPayload {
  noteId: string;
  title: string;
  kind: LegacyMaterialNoteKind;
  excerpt: string;
  accent: NoteAccent;
  contentX?: number;
  contentY?: number;
}

export interface NoteDragPointerPayload {
  contentX?: number;
  contentY?: number;
}

export type NoteDragCancelReason =
  | 'escape'
  | 'window-blur'
  | 'drag-out-of-window'
  | 'dock-origin'
  | 'pointer-cancel';

export type ResolvedDropTarget =
  | {
      kind: 'outside-window';
      contentX: number;
      contentY: number;
    }
  | {
      kind: 'dock-origin';
      contentX: number;
      contentY: number;
    }
  | {
      kind: 'platform-card';
      platformId: PlatformId;
      displayName: string;
      cardRect: RectBounds;
      zOrder: number;
    }
  | {
      kind: 'canvas-blank';
      canvasX: number;
      canvasY: number;
      contentX: number;
      contentY: number;
    };

export interface NoteDragLiveState {
  active: boolean;
  note: NoteDragStartPayload | null;
  contentX: number;
  contentY: number;
  target: ResolvedDropTarget | null;
}

export type NoteDropResult =
  | {
      kind: 'canvas-blank';
      noteId: string;
      noteTitle: string;
      excerpt: string;
      accent: NoteAccent;
      output: { canvasX: number; canvasY: number };
      timestamp: string;
    }
  | {
      kind: 'platform-card';
      noteId: string;
      noteTitle: string;
      excerpt: string;
      accent: NoteAccent;
      output: { platformId: PlatformId };
      timestamp: string;
    };

export interface NoteDragCancelEvent {
  noteId: string;
  noteTitle: string;
  reason: NoteDragCancelReason;
  timestamp: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Compute bottom-center upward AI creator panel bounds in DIPs.
 * Guarantees horizontal centering, upward growth from bottom edge, safe clearance below titlebar,
 * and usable layout across 150% DPI (e.g. 1280x680 logical) and narrow windows (e.g. 720-960px wide).
 */
export function computeCreatorPanelGeometry(
  contentBounds: { width: number; height: number },
  open: boolean,
  dpiScale = 1,
  moving = false
): CreatorPanelGeometry {
  const safeW = Math.max(320, Math.round(contentBounds.width || 1280));
  const safeH = Math.max(360, Math.round(contentBounds.height || 720));
  const availH = Math.max(200, safeH - TITLEBAR_HEIGHT);
  const safeScale = Number.isFinite(dpiScale) && dpiScale > 0 ? dpiScale : 1;

  if (!open && !moving) {
    const width = Math.min(CREATOR_DROP.width, safeW - 32);
    const height = CREATOR_DROP.height;
    const x = Math.max(8, Math.round((safeW - width) / 2));
    const y = safeH - height;
    return {
      x,
      y,
      width,
      height,
      radius: 0,
      compact: safeW < 920 || safeH < 660 || safeScale >= 1.4,
      dpiScale: safeScale
    };
  }

  const sideMargin = safeW < 820 ? CREATOR_SHADOW_INSET : 24;
  const maxAllowedW = safeW - sideMargin * 2;
  const preferredW = safeW < 980 ? Math.round(safeW * 0.84) : 640;
  const width = Math.round(clamp(preferredW, Math.min(CREATOR_DROP.width, maxAllowedW), Math.min(660, maxAllowedW)));

  const compact = width < 560 || safeH < 680 || safeScale >= 1.4;
  const topClearance = compact ? 44 : 64;
  const maxAllowedH = Math.max(220, availH - topClearance);
  const preferredH = compact
    ? Math.min(388, Math.round(availH * 0.64))
    : Math.min(410, Math.round(availH * 0.54));
  const height = Math.round(clamp(preferredH, Math.min(256, maxAllowedH), maxAllowedH));

  const x = Math.max(sideMargin, Math.round((safeW - width) / 2));
  const y = safeH - height;

  return {
    x,
    y,
    width,
    height,
    radius: 22,
    compact,
    dpiScale: safeScale
  };
}

/** Electron clips paint to the WebContentsView. Keep the sheet's bottom at the window edge. */
export function creatorViewBounds({ x, y, width, height }: RectBounds): RectBounds {
  const inset = CREATOR_SHADOW_INSET;
  return { x: x - inset, y: y - inset, width: width + 2 * inset, height: height + inset };
}

function pointInRect(x: number, y: number, rect: RectBounds): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

/**
 * Resolve cross-view note drop target from window-content coordinates (DIPs).
 * Precedence:
 * 1. Outside window content area (or inside top titlebar) -> outside-window
 * 2. Inside currently expanded left dock panel -> dock-origin (cancel on release)
 * 3. Topmost expanded visible platform card (highest zOrder first) -> platform-card (platformId only)
 * 4. Blank workspace canvas -> canvas-blank (world canvasX, canvasY)
 */
export function resolveNoteDropTarget(
  contentX: number,
  contentY: number,
  windowSize: { width: number; height: number },
  snapshot: WorkspaceGeometrySnapshot,
  dockRect: RectBounds | null
): ResolvedDropTarget {
  const winW = Math.max(1, windowSize.width);
  const winH = Math.max(1, windowSize.height);

  if (
    !Number.isFinite(contentX) ||
    !Number.isFinite(contentY) ||
    contentX < 0 ||
    contentX > winW ||
    contentY < TITLEBAR_HEIGHT ||
    contentY > winH
  ) {
    return {
      kind: 'outside-window',
      contentX: Math.round(contentX),
      contentY: Math.round(contentY)
    };
  }

  if (dockRect && dockRect.width > 0 && dockRect.height > 0 && pointInRect(contentX, contentY, dockRect)) {
    return {
      kind: 'dock-origin',
      contentX: Math.round(contentX),
      contentY: Math.round(contentY)
    };
  }

  // Sort by zOrder DESC, tie-breaking by later index (painted on top in Electron contentView)
  const sortedCards = snapshot.cards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => {
      if (b.card.zOrder !== a.card.zOrder) {
        return b.card.zOrder - a.card.zOrder;
      }
      return b.index - a.index;
    });

  for (const { card } of sortedCards) {
    if (card.collapsed || !card.visible || card.width <= 0 || card.height <= 0) {
      continue;
    }
    const rect: RectBounds = {
      x: card.x,
      y: card.y,
      width: card.width,
      height: card.height
    };
    if (pointInRect(contentX, contentY, rect)) {
      return {
        kind: 'platform-card',
        platformId: card.platform,
        displayName: card.displayName,
        cardRect: rect,
        zOrder: card.zOrder
      };
    }
  }

  const zoom = snapshot.camera.zoom > 0 ? snapshot.camera.zoom : 1;
  const localX = contentX - snapshot.canvasRect.x;
  const localY = contentY - snapshot.canvasRect.y;
  const rawCanvasX = Math.round((localX - snapshot.camera.panX) / zoom);
  const rawCanvasY = Math.round((localY - snapshot.camera.panY) / zoom);
  const board = computeWorkflowBoardBounds(
    snapshot.canvasRect.width || winW,
    snapshot.canvasRect.height || winH
  );
  const clampedNote = clampNoteToBoard({ canvasX: rawCanvasX, canvasY: rawCanvasY }, board);

  return {
    kind: 'canvas-blank',
    canvasX: clampedNote.canvasX,
    canvasY: clampedNote.canvasY,
    contentX: Math.round(contentX),
    contentY: Math.round(contentY)
  };
}

/**
 * Format strict prototype drop output:
 * - Blank canvas -> { canvasX, canvasY }
 * - Platform card -> { platformId } ONLY
 */
export function formatStrictDropOutput(
  target: Extract<ResolvedDropTarget, { kind: 'canvas-blank' | 'platform-card' }>
): { canvasX: number; canvasY: number } | { platformId: PlatformId } {
  if (target.kind === 'platform-card') {
    return { platformId: target.platformId };
  }
  return {
    canvasX: target.canvasX,
    canvasY: target.canvasY
  };
}
