import type {
  AgentSettings,
  DeliveryStageStatus,
  DraftRevision,
  FactCheckReport,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus,
  ReleaseMaterial
} from './types';
import type { TextPlatformId, NativeArticlePlatformId, VideoPlatformId } from './video-adapters';

export type { PlatformId, TextPlatformId, VideoPlatformId, NativeArticlePlatformId };

/* ============== 1. 工作区已打开平台卡片 ============== */

export const TEXT_PLATFORM_IDS: readonly TextPlatformId[] = ['xhs', 'csdn', 'juejin', 'zhihu'] as const;
export const VIDEO_PLATFORM_IDS: readonly VideoPlatformId[] = [
  'douyin',
  'youtube',
  'kuaishou',
  'bilibili',
  'wechat-channels',
  'tiktok'
] as const;
export const NATIVE_ARTICLE_PLATFORM_IDS: readonly NativeArticlePlatformId[] = ['wechat-mp', 'devto'] as const;
export const KNOWN_PLATFORM_IDS: readonly PlatformId[] = [
  'xhs',
  'csdn',
  'douyin',
  'youtube',
  'kuaishou',
  'bilibili',
  'wechat-mp',
  'wechat-channels',
  'devto',
  'juejin',
  'zhihu',
  'tiktok'
] as const;

export const PLATFORM_DISPLAY_NAMES: Record<PlatformId, string> = {
  xhs: '小红书',
  csdn: 'CSDN',
  douyin: '抖音',
  youtube: 'YouTube',
  kuaishou: '快手',
  bilibili: '哔哩哔哩',
  'wechat-mp': '公众号',
  'wechat-channels': '视频号',
  devto: 'DEV',
  juejin: '稀土掘金',
  zhihu: '知乎专栏',
  tiktok: 'TikTok'
};

export const PLATFORM_CONTENT_KIND: Record<PlatformId, 'article' | 'video'> = {
  xhs: 'article',
  csdn: 'article',
  douyin: 'video',
  youtube: 'video',
  kuaishou: 'video',
  bilibili: 'video',
  'wechat-mp': 'article',
  'wechat-channels': 'video',
  devto: 'article',
  juejin: 'article',
  zhihu: 'article',
  tiktok: 'video'
};

export const PLATFORM_CARD_MODE: Record<PlatformId, 'webview' | 'native-card'> = {
  xhs: 'webview',
  csdn: 'webview',
  douyin: 'webview',
  kuaishou: 'webview',
  bilibili: 'webview',
  'wechat-channels': 'webview',
  juejin: 'webview',
  zhihu: 'webview',
  youtube: 'native-card',
  'wechat-mp': 'native-card',
  devto: 'native-card',
  tiktok: 'native-card'
};

export function isPlatformId(value: unknown): value is PlatformId {
  return (
    value === 'xhs' ||
    value === 'csdn' ||
    value === 'douyin' ||
    value === 'youtube' ||
    value === 'kuaishou' ||
    value === 'bilibili' ||
    value === 'wechat-mp' ||
    value === 'wechat-channels' ||
    value === 'devto' ||
    value === 'juejin' ||
    value === 'zhihu' ||
    value === 'tiktok'
  );
}

export function isVideoPlatformId(value: unknown): value is VideoPlatformId {
  return (
    value === 'douyin' ||
    value === 'youtube' ||
    value === 'kuaishou' ||
    value === 'bilibili' ||
    value === 'wechat-channels' ||
    value === 'tiktok'
  );
}

export function isTextPlatformId(value: unknown): value is TextPlatformId {
  return value === 'xhs' || value === 'csdn' || value === 'juejin' || value === 'zhihu';
}

export function isNativeArticlePlatformId(value: unknown): value is NativeArticlePlatformId {
  return value === 'wechat-mp' || value === 'devto';
}

export interface WorkspacePlatformCard {
  /** 稳定平台 ID，严禁从页面标题推断 */
  platform: PlatformId;
  displayName: string;
  /** true 表示折叠为 54x54 Logo 块；折叠或移出视野均不算移除，仍可作为 AI 创作目标 */
  collapsed: boolean;
  /** 对应原生 WebContentsView 当前是否可见（折叠或移出视野时为 false，但不代表关闭） */
  visible: boolean;
  /** 画布叠加层级，数值越大越靠前 */
  zOrder: number;
  /** 窗口内容区坐标（DIP） */
  bounds: { x: number; y: number; width: number; height: number };
  pageState: PlatformPageStatus['state'];
}

export interface CreatorWorkspaceSnapshot {
  canvasRect: { x: number; y: number; width: number; height: number };
  camera: { panX: number; panY: number; zoom: number };
  cards: WorkspacePlatformCard[];
}

/* ============== 2. 素材便签、画布位置与多目标平台绑定（分离存储） ============== */

export type MaterialNoteKind = 'text' | 'link' | 'image' | 'video';

/** 兼容第一批原型中的 'snippet' 类型，读写时统一归一为 'text' */
export type LegacyMaterialNoteKind = MaterialNoteKind | 'snippet';

export function normalizeMaterialNoteKind(raw: unknown): MaterialNoteKind {
  if (raw === 'link' || raw === 'image' || raw === 'video' || raw === 'text') {
    return raw;
  }
  // Legacy prototype 'snippet' maps to 'text'
  if (raw === 'snippet') {
    return 'text';
  }
  return 'text';
}

export interface NoteCanvasPosition {
  canvasX: number;
  canvasY: number;
  width?: number;
  height?: number;
  contentZoom?: number;
}

export interface NoteCanvasUpdate {
  noteId: string;
  position: NoteCanvasPosition;
}

export const NOTE_CANVAS_LIMITS = {
  minWidth: 150,
  minHeight: 104,
  maxSize: 2000,
  minZoom: 0.5,
  maxZoom: 2
} as const;

export function normalizeNoteCanvasPosition(position: NoteCanvasPosition): NoteCanvasPosition {
  const { canvasX, canvasY, width, height, contentZoom } = position;
  const { minWidth, minHeight, maxSize, minZoom, maxZoom } = NOTE_CANVAS_LIMITS;
  return {
    canvasX: Math.round(canvasX),
    canvasY: Math.round(canvasY),
    ...(typeof width === 'number' && Number.isFinite(width)
      ? { width: Math.round(Math.min(maxSize, Math.max(minWidth, width))) } : {}),
    ...(typeof height === 'number' && Number.isFinite(height)
      ? { height: Math.round(Math.min(maxSize, Math.max(minHeight, height))) } : {}),
    ...(typeof contentZoom === 'number' && Number.isFinite(contentZoom)
      ? { contentZoom: Math.round(Math.min(maxZoom, Math.max(minZoom, contentZoom)) * 100) / 100 } : {})
  };
}

/** 便签画布位置与多目标绑定分离存储；绑定不会移动已有便签 */
export type NotePlacement =
  | { kind: 'tray' }
  | { kind: 'canvas'; canvasX: number; canvasY: number };

export const NOTE_PAPER_TONES = ['rose', 'amber', 'mint', 'blue', 'lilac'] as const;
export type NotePaperTone = typeof NOTE_PAPER_TONES[number];

export function isNotePaperTone(value: unknown): value is NotePaperTone {
  return typeof value === 'string' && NOTE_PAPER_TONES.some((tone) => tone === value);
}

/** Estimate visible lines in a typical canvas note, including explicit line breaks. */
export function getNotePaperSheetCount(content: string): number {
  let rows = 0;
  for (const line of content.split(/\r\n?|\n/)) {
    let columns = 0;
    for (const char of line) columns += char.codePointAt(0)! > 0xff ? 2 : 1;
    rows += Math.max(1, Math.ceil(columns / 42));
    if (rows > 32) return 5;
  }
  return rows > 24 ? 4 : rows > 16 ? 3 : rows > 7 ? 2 : 1;
}

export interface MaterialNote {
  id: string;
  kind: MaterialNoteKind;
  title: string;
  /** 画布纸质便签的可选颜色；不改变素材内容、坐标或平台绑定。 */
  paperTone?: NotePaperTone;
  /** 文本正文、链接摘要、图片说明或视频备注 */
  content: string;
  /** kind === 'link' 时的公开链接地址（正文抓取留给集成阶段） */
  url?: string | null;
  sourcePath: string | null;
  /** kind === 'image' 时关联 ImageAsset.id，避免重复存二进制 */
  imageAssetId?: string;
  createdAt: string;
  updatedAt: string;
  /** 空间放置状态（托盘或画布坐标），与 boundPlatformIds 完全解耦 */
  placement: NotePlacement;
  /** 显式画布坐标存储；在托盘中为 null，绑定平台时不改变此字段 */
  canvasPosition: NoteCanvasPosition | null;
  /** 多目标显式绑定的平台 ID 列表（去重）；绑定操作绝不移动便签画布位置 */
  boundPlatformIds: PlatformId[];
}

/** 跨视图拖放完成后的严格落点输出 */
export type NoteDropOutput =
  | { kind: 'canvas-blank'; noteId: string; canvasX: number; canvasY: number }
  | { kind: 'platform-card'; noteId: string; platformId: PlatformId };

export type NoteDragCancelReason =
  | 'escape'
  | 'window-blur'
  | 'drag-out-of-window'
  | 'dock-origin'
  | 'pointer-cancel';

export function setNoteCanvasPosition(
  note: MaterialNote,
  position: NoteCanvasPosition | null,
  updatedAt?: string
): MaterialNote {
  if (position && Number.isFinite(position.canvasX) && Number.isFinite(position.canvasY)) {
    const canvasPosition = normalizeNoteCanvasPosition({ ...note.canvasPosition, ...position });
    const { canvasX, canvasY } = canvasPosition;
    return {
      ...note,
      placement: { kind: 'canvas', canvasX, canvasY },
      canvasPosition,
      ...(updatedAt ? { updatedAt } : {})
    };
  }
  return {
    ...note,
    placement: { kind: 'tray' },
    canvasPosition: null,
    ...(updatedAt ? { updatedAt } : {})
  };
}

export function bindNoteToPlatform(
  note: MaterialNote,
  platformId: PlatformId,
  updatedAt?: string
): MaterialNote {
  const alreadyBound = note.boundPlatformIds.includes(platformId);
  const nextBound = alreadyBound ? note.boundPlatformIds : [...note.boundPlatformIds, platformId];
  // Strictly preserve placement & canvasPosition: binding NEVER moves an existing note!
  return {
    ...note,
    boundPlatformIds: nextBound,
    ...(updatedAt ? { updatedAt } : {})
  };
}

export function unbindNoteFromPlatform(
  note: MaterialNote,
  platformId: PlatformId,
  updatedAt?: string
): MaterialNote {
  if (!note.boundPlatformIds.includes(platformId)) {
    return note;
  }
  return {
    ...note,
    boundPlatformIds: note.boundPlatformIds.filter((id) => id !== platformId),
    ...(updatedAt ? { updatedAt } : {})
  };
}

/* ============== 3. AI 创作请求与按平台回传结果 ============== */

export type CreatorErrorCode =
  | 'INVALID_REQUEST'
  | 'NO_OPEN_PLATFORM'
  | 'PLATFORM_NOT_OPEN'
  | 'AUTH_MISSING'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'INVALID_MODEL_OUTPUT'
  | 'ABORTED'
  | 'INTERNAL_ERROR';

export interface CreatorError {
  code: CreatorErrorCode;
  message: string;
  retryable: boolean;
  httpStatus?: number;
}

export interface CreatorRunRequest {
  /** 调用方或主进程生成的唯一运行 ID（幂等与追踪键） */
  requestId: string;
  /** 用户在底部 AI 面板输入的文本指令 */
  instruction: string;
  /** 本次创作引用的真实素材便签 ID（可为空数组，但需与 instruction 或既有素材至少一者有效） */
  materialIds: string[];
  /** 已选目标平台 ID（必须非空，且每一项都在工作区已打开卡片内；折叠或移出视野卡片合法） */
  platformIds: PlatformId[];
  /** 可选：针对单平台段落改写时的附加参数 */
  workspaceWorkflow?: boolean;
  rewriteScope?: {
    platform: PlatformId;
    paragraphIndex: number | null;
  };
}

export type CreatorRunSubmitInput = Omit<CreatorRunRequest, 'requestId'> & {
  requestId?: string;
};

export interface CreatorRunSubmitResponse {
  accepted: boolean;
  requestId: string;
  rejectedReason?: CreatorErrorCode;
  message?: string;
  snapshot?: CreatorRunSnapshot;
}

export interface CreatorCancelRequest {
  requestId?: string;
  platformIds?: PlatformId[];
}

export interface CreatorRetryPlatformRequest {
  platformId: PlatformId;
  requestId?: string;
}

export type CreatorPlatformStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'unchanged'
  | 'failed'
  | 'aborted'
  | 'stale';

export interface CreatorPlatformResult {
  requestId: string;
  platformId: PlatformId;
  /** 主进程为该平台分配的单调递增代次，用于丢弃迟到结果 */
  platformEpoch: number;
  status: CreatorPlatformStatus;
  /** 本地规则未产生实质改动时为 true（status === 'unchanged'），不写入稿件或历史快照 */
  noChange?: boolean;
  modeUsed?: 'llm' | 'structured-local';
  modelLabel?: string;
  notice?: string;
  /** 仅 status === 'succeeded' 时存在；回传至编辑栏，绝不自动填入网页 */
  draft?: PlatformDraft;
  factCheck?: FactCheckReport;
  error?: CreatorError;
  /** 若该平台编辑栏在生成等待期间被用户手动编辑，则为 true，UI 须提示避免静默覆写 */
  conflictWithManualEdit?: boolean;
  startedAt: string;
  finishedAt?: string;
  latencyMs?: number;
}

export interface PendingDraftCandidate {
  requestId: string;
  platformId: PlatformId;
  platformEpoch: number;
  draft: PlatformDraft;
  factCheck?: FactCheckReport;
  modeUsed: 'llm' | 'structured-local';
  modelLabel: string;
  notice?: string;
  createdAt: string;
  instruction: string;
}

export interface CreatorRunSnapshot {
  requestId: string;
  workspaceWorkflow?: boolean;
  instruction: string;
  materialIds: string[];
  platformIds: PlatformId[];
  createdAt: string;
  finishedAt: string | null;
  /** 按平台聚合状态，互不阻塞 */
  results: Partial<Record<PlatformId, CreatorPlatformResult>>;
}

export type CreatorRunEvent =
  | { type: 'run-started'; snapshot: CreatorRunSnapshot }
  | { type: 'platform-updated'; result: CreatorPlatformResult }
  | { type: 'run-finished'; snapshot: CreatorRunSnapshot }
  | { type: 'run-cancelled'; requestId: string; platformIds: PlatformId[] };

export interface CreatorRuntimeState {
  openPlatforms: WorkspacePlatformCard[];
  activeRun: CreatorRunSnapshot | null;
  latestResultsByPlatform: Partial<Record<PlatformId, CreatorPlatformResult>>;
  pendingCandidatesByPlatform: Partial<Record<PlatformId, PendingDraftCandidate>>;
  draftEditSeqByPlatform: Record<PlatformId, number>;
  readOnlyFutureVersion: boolean;
  migrationWarnings: string[];
  candidateCheckpointWarning?: string;
}

/* ============== 4. 项目文档 v2 / v3 与迁移结果 ============== */

export interface ProjectDocumentV2 {
  version: 2;
  projectName: string;
  /** 保留兼容字段，用于既有事实核对与图片池持久化（落盘仍剥离 previewDataUrl） */
  material: ReleaseMaterial;
  /** 多素材便签（含分离存储的画布坐标与多目标平台绑定） */
  notes: MaterialNote[];
  /** 工作区已打开平台卡片列表（折叠或移出视野不算移除） */
  openPlatforms: PlatformId[];
  /** 按平台槽位保存编辑栏草稿 */
  drafts: Record<TextPlatformId, PlatformDraft> & Partial<Record<VideoPlatformId, PlatformDraft>>;
  revisions: DraftRevision[];
  status: DeliveryStageStatus;
}

export interface SavedWorkspaceCardLayout {
  left: number;
  top: number;
  width: number;
  height: number;
  expandedHeight: number;
  collapsed: boolean;
  zOrder: number;
  userZoom: number;
}

export interface SavedWorkspaceCamera {
  panX: number;
  panY: number;
  zoom: number;
}

export interface WorkspaceLayoutState {
  camera?: SavedWorkspaceCamera;
  cards?: Partial<Record<PlatformId, SavedWorkspaceCardLayout>>;
  boardWidth?: number;
  boardHeight?: number;
}

export interface ProjectDocumentV6 {
  version: 6;
  projectName: string;
  /** 保留兼容字段，用于既有事实核对与图片池持久化（落盘仍剥离 previewDataUrl） */
  material: ReleaseMaterial;
  /** 多素材便签（含分离存储的画布坐标与多目标平台绑定） */
  notes: MaterialNote[];
  /** 工作区已打开平台卡片列表（折叠或移出视野不算移除） */
  openPlatforms: PlatformId[];
  /** 按平台槽位保存编辑栏草稿（既有八平台 + DEV 等新平台独立稿件） */
  drafts: Record<PlatformId, PlatformDraft>;
  revisions: DraftRevision[];
  status: DeliveryStageStatus;
  /** 工作区画布自动保存状态（平台卡片位置/尺寸/折叠/层级/内缩放与画布相机视角） */
  workspaceLayout?: WorkspaceLayoutState;
}

/** 兼容旧名：v6 起当前文档即 ProjectDocumentV6；ProjectDocumentV5 / V4 / V3 指向同一结构。 */
export type ProjectDocumentV5 = ProjectDocumentV6;
export type ProjectDocumentV4 = ProjectDocumentV6;
export type ProjectDocumentV3 = ProjectDocumentV6;

export interface MigrationResult {
  ok: boolean;
  document: ProjectDocumentV6;
  migratedFromVersion: number | null;
  warnings: string[];
  /** 原始文件损坏或根节点非法时写入 .corrupt.<ts>.bak 后的路径 */
  backupCreatedPath?: string;
  /** 遇到 version > CURRENT_PROJECT_VERSION 时为 true：主进程拒绝覆写磁盘，进入只读保护态 */
  readOnlyFutureVersion: boolean;
}

/* ============== 5. 下游契约 §7.1：OpenCode UI 受控组件 Props ============== */

export interface CreatorComposerProps {
  open: boolean;
  compact: boolean;
  dpiScale: number;
  windowBounds: { width: number; height: number };
  lastFocusTarget: 'ui' | 'dock' | PlatformId;
  /** 动态来自工作区已打开卡片（含 collapsed=true 或移出视野的卡片） */
  openPlatforms: WorkspacePlatformCard[];
  selectedPlatformIds: PlatformId[];
  /** 可选真实素材便签（含画布位置与多目标平台绑定信息） */
  availableNotes: MaterialNote[];
  selectedMaterialIds: string[];
  instruction: string;
  activeRun: CreatorRunSnapshot | null;
  onChangeInstruction: (value: string) => void;
  onTogglePlatform: (platformId: PlatformId) => void;
  onToggleMaterial: (noteId: string) => void;
  onSubmitRun: () => void;
  onCancelRun: (platformId?: PlatformId) => void;
  onRetryPlatform: (platformId: PlatformId) => void;
  onClose: (reason: 'escape' | 'close-button') => void;
}

export interface PlatformDraftSlotProps {
  platformId: PlatformId;
  draft: PlatformDraft;
  runResult: CreatorPlatformResult | null;
  /** 仅当 conflictWithManualEdit === true 时展示，避免静默覆盖手稿 */
  pendingCandidateDraft: PlatformDraft | null;
  onEditDraft: (next: PlatformDraft) => void;
  onAcceptCandidate: () => void;
  onDismissCandidate: () => void;
  /** 显式填入右侧真实网页（必须由用户点击，绝不由 AI 回调自动调用） */
  onExplicitFillWebpage: () => void;
}

/* ============== 6. 下游契约 §7.2：DeepAI 独立模型服务 / 可注入单平台执行器 ============== */

export interface CreatorModelMaterialItem {
  id: string;
  kind: MaterialNoteKind;
  title: string;
  content: string;
  url?: string | null;
  sourcePath?: string | null;
  imageAssetId?: string;
  imageNames?: string[];
}

export interface CreatorModelPlatformInput {
  requestId: string;
  platformId: PlatformId;
  instruction: string;
  /** 已按 materialIds + boundPlatformIds 解析好的有序素材快照（不含 Cookie/登录态） */
  materials: CreatorModelMaterialItem[];
  currentDraft: PlatformDraft;
  availableImageIds: string[];
  rewriteScope?: { paragraphIndex: number | null };
  sharedArticle?: boolean;
  settings: AgentSettings;
  signal: AbortSignal;
}

export interface CreatorModelPlatformOutput {
  ok: boolean;
  /** 本地改写未产生实质内容变动时为 true */
  noChange?: boolean;
  platformId: PlatformId;
  modeUsed: 'llm' | 'structured-local';
  modelLabel: string;
  draft?: PlatformDraft;
  factCheck?: FactCheckReport;
  notice?: string;
  error?: CreatorError;
  latencyMs: number;
}

export type CreatorPlatformExecutor = (
  input: CreatorModelPlatformInput
) => Promise<CreatorModelPlatformOutput>;

export interface CreatorModelService {
  /** 单平台独立生成/改写；主进程按需并行调用多平台，避免单点失败连坐 */
  generateForPlatform: CreatorPlatformExecutor;
}
