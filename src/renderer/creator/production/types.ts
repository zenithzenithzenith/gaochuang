import type {
  ModelDiscoveryResult,
  ConnectionTarget,
  ApiKeyInput,
  ConnectionInput,
  ConnectionTestSummary,
  ConnectionView,
  CreatorError,
  KeyStorage,
  ModelListEntry,
  ModelMode,
  ModelProtocol,
  ModelSettingsView,
  VisionSupport
} from '../../../shared/model-types';
import type {
  DraftRevision,
  FactCheckReport,
  ImageAsset,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus
} from '../../../shared/types';
import type { NotePaperTone } from '../../../shared/creator-contract';

/**
 * 正式组件的受控契约。
 *
 * 模型相关字段直接复用 `src/shared/model-types.ts`，避免再维护一套近似类型。
 * 所有组件只读取 props、只向外发回调，不调用 `window.gaoChuangApi` 或 IPC，
 * 也不自行发起模型请求。
 */

export type {
  ApiKeyInput,
  ConnectionInput,
  ConnectionTestSummary,
  ConnectionView,
  CreatorError,
  KeyStorage,
  ModelListEntry,
  ModelMode,
  ModelProtocol,
  ModelSettingsView,
  VisionSupport
};

export type WorkbenchSectionId = 'editor' | 'materials' | 'review' | 'models' | 'ai';

export interface WorkspacePlatformCard {
  platform: PlatformId;
  displayName: string;
  /** 折叠为 54×54 Logo 块时仍可作为创作目标。 */
  collapsed: boolean;
  visible: boolean;
  zOrder: number;
  bounds: { x: number; y: number; width: number; height: number };
  pageState: PlatformPageStatus['state'];
}

export type WorkbenchNoteKind = 'text' | 'link' | 'image' | 'video';

export type WorkbenchNoteTone = 'amber' | 'blue' | 'mint' | 'rose' | 'violet';

export type WorkbenchNotePlacement =
  | { kind: 'tray' }
  | { kind: 'canvas'; x: number; y: number }
  | { kind: 'platform-card'; platformId: PlatformId };

export interface WorkbenchNote {
  id: string;
  kind: WorkbenchNoteKind;
  tone: WorkbenchNoteTone;
  paperTone?: NotePaperTone;
  title: string;
  /** 文本正文、链接摘要、图片说明或视频描述。 */
  content: string;
  href: string | null;
  sourcePath: string | null;
  imageAssetId?: string;
  meta?: string;
  thumbnail?: string;
  placement: WorkbenchNotePlacement;
  /** 显式绑定平台；拖放到平台卡片时由宿主追加。 */
  boundPlatformIds: PlatformId[];
  createdAt: string;
  updatedAt: string;
}

export interface NoteDraftInput {
  kind: WorkbenchNoteKind;
  title: string;
  content: string;
  href?: string | null;
  tone?: WorkbenchNoteTone;
  meta?: string;
}

/** 供 Antigravity 宿主接管真实跨视图拖拽时消费的起点参数。 */
export interface NoteDragStartEvent {
  noteId: string;
  kind: WorkbenchNoteKind;
  title: string;
  pointer: { x: number; y: number } | null;
  placement: WorkbenchNotePlacement;
  boundPlatformIds: PlatformId[];
  transport: 'drag-event' | 'pointer';
}

export const NOTE_DRAG_MIME = 'application/x-gaochuang-note';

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
  platformEpoch: number;
  status: CreatorPlatformStatus;
  noChange?: boolean;
  modeUsed?: 'llm' | 'structured-local';
  modelLabel?: string;
  notice?: string;
  /** 仅 succeeded 时存在；只回传编辑栏，绝不自动填入平台网页。 */
  draft?: PlatformDraft;
  factCheck?: FactCheckReport;
  error?: CreatorError;
  conflictWithManualEdit?: boolean;
  startedAt: string;
  finishedAt?: string;
  latencyMs?: number;
}

export interface CreatorRunSnapshot {
  requestId: string;
  instruction: string;
  materialIds: string[];
  platformIds: PlatformId[];
  createdAt: string;
  finishedAt: string | null;
  results: Partial<Record<PlatformId, CreatorPlatformResult>>;
}

/* ======================= 编辑 ======================= */

/** 每个平台的独立忙碌状态：填入、智能压缩、存草稿、重开互不阻塞。 */
export interface EditorPlatformBusy {
  fill?: boolean;
  compressing?: boolean;
  save?: boolean;
  reopen?: boolean;
}

export interface KuaishouRestoreBanner {
  originalRevisionId: string;
  originalLength: number;
  compressedLength: number;
  modelLabel?: string;
}

export interface DraftReopenRequest {
  platformId: PlatformId;
  /** 宿主在平台草稿箱或磁盘上看到的更新时间。 */
  savedAt: string;
  /** 当前编辑栏是否有未保存修改。 */
  hasUnsavedChanges: boolean;
  /** 例如「从草稿箱重新打开」或「另一窗口写入」。 */
  reason?: string;
}

/** 平台卡片内的操作：只转发宿主已有处理函数，不包含业务逻辑。 */
export interface EditorPlatformActions {
  disabled?: boolean;
  /** CSDN 核对状态；其它平台不展示。 */
  verifyState?: 'ok' | 'warn' | null;
  /** 视频平台元数据与动作（抖音 / 快手 / YouTube）。 */
  isVideoPlatform?: boolean;
  isYouTube?: boolean;
  /** 仅当官方创作页实际支持平台草稿能力时才为 true。 */
  draftSupported?: boolean;
  deliveryStageLabel?: string | null;
  deliveryStageTone?: 'ok' | 'warn' | 'err' | 'muted';
  onSaveWorkspaceDraft: () => void;
  onOpenDraftBox: () => void;
  onVerifyReopened: () => void;
  onCheckVideoUpload?: () => void;
  onOpenEditorPage: () => void;
  csdnRichActive?: boolean;
  onOpenCsdnRichEditor?: () => void;
  onCopyBody: () => void;
  onOpenReview: () => void;
  onRewrite: (instruction: string, paragraphIndex: number | null) => void;
  onExportPublishBundle?: () => void;
  onOpenOfficialCreatorPage?: () => void;
  onStartYouTubeOAuth?: () => void;
  onFocusYouTubeCard?: () => void;
  onFocusNativeCard?: () => void;
  onRetryYouTubeThumbnail?: () => void;
  canRetryYouTubeThumbnail?: boolean;
  youtubeVideoId?: string | null;
  youtubeChannelTitle?: string | null;
  youtubeAuthorized?: boolean;
}

export interface EditorModuleProps {
  deliveryFeedback?: Partial<Record<PlatformId, import('../../../shared/editor-delivery').EditorDeliveryFeedback>>;
  onOpenWorkspaceCard?: (platformId: PlatformId) => void;
  platforms: WorkspacePlatformCard[];
  /** Dock: render only this platform, without an accordion. */
  singlePlatformId?: PlatformId;
  drafts: Partial<Record<PlatformId, PlatformDraft>>;
  notes: WorkbenchNote[];
  videoNotes?: WorkbenchNote[];
  images?: ImageAsset[];
  activeRun: CreatorRunSnapshot | null;
  /** 各平台最近一次运行结果（包含 factCheck 诊断与 unchanged 状态） */
  latestResults?: Partial<Record<PlatformId, CreatorPlatformResult>>;
  /** 当前项目发布说明正文（用于单平台审稿诊断核对） */
  materialContent?: string;
  /** 仅当用户在生成期间继续编辑、需要显式接受候选时存在。 */
  pendingCandidates: Partial<Record<PlatformId, PlatformDraft>>;
  /** 已审稿件时间由父组件持有，组件只展示。 */
  reviewedAt?: Partial<Record<PlatformId, string | null>>;
  /** 按平台区分的填入 / 存草稿 / 重开忙碌状态。 */
  busyByPlatform?: Partial<Record<PlatformId, EditorPlatformBusy>>;
  /** 宿主检测到更新的本地草稿时提供，确认前不覆盖当前编辑。 */
  reopenRequests?: Partial<Record<PlatformId, DraftReopenRequest>>;
  onEditDraft: (platformId: PlatformId, next: PlatformDraft) => void;
  onToggleNoteBinding: (noteId: string, platformId: PlatformId) => void;
  onAcceptCandidate: (platformId: PlatformId) => void;
  onDismissCandidate: (platformId: PlatformId) => void;
  /** 必须由用户显式点击，组件绝不自动调用。 */
  onExplicitFillWebpage: (platformId: PlatformId) => void;
  /** 保存到稿窗本地草稿，和填入平台网页是两个独立动作。 */
  onSaveDraft: (platformId: PlatformId) => void;
  /** 请求宿主读取本地草稿；确认前不得覆盖当前编辑。 */
  onRequestReopenDraft?: (platformId: PlatformId) => void;
  onConfirmReopenDraft?: (platformId: PlatformId) => void;
  onCancelReopenDraft?: (platformId: PlatformId) => void;
  onRetryPlatform?: (platformId: PlatformId) => void;
  onCancelPlatform?: (platformId: PlatformId) => void;
  onOpenMaterials?: () => void;
  onImportVideo?: () => void;
  onImportImages?: () => void;
  onImportXhsImages?: () => void;
  /** 平台卡片内的草稿/核对/改写操作，按平台提供。 */
  platformActions?: Partial<Record<PlatformId, EditorPlatformActions>>;
  /** 快手图文智能压缩后的恢复原文提示与回调 */
  kuaishouRestore?: KuaishouRestoreBanner | null;
  onRestoreKuaishouOriginal?: (revisionId: string) => void;
  /** 宿主的通用反馈，只显示在当前关注的平台卡片内。 */
  notice?: string | null;
  noticePlatform?: PlatformId | null;
  noticeOk?: boolean;
  noticeLocalPreview?: boolean;
}

/* ======================= 素材 ======================= */

export interface MaterialsModuleProps {
  notes: WorkbenchNote[];
  platforms: WorkspacePlatformCard[];
  /** 键盘 Enter / Space 绑定时使用的目标平台；null 表示尚未指定。 */
  selectedPlatformId: PlatformId | null;
  onSelectTargetPlatform: (platformId: PlatformId | null) => void;
  onCreateNote: (input: NoteDraftInput) => void;
  onUpdateNote: (noteId: string, input: NoteDraftInput) => void;
  onDeleteNote: (noteId: string) => void;
  onToggleBinding: (noteId: string, platformId: PlatformId) => void;
  onNoteDragStart: (event: NoteDragStartEvent) => void;
  onNoteDragMove?: (x: number, y: number) => void;
  onNoteDragEnd?: (x: number, y: number) => void;
  onPreviewVideo?: (noteId: string) => void;
  onOpenEditor?: (platformId: PlatformId) => void;
}

/* ======================= 核对与版本 ======================= */

export interface ReviewModuleProps {
  platforms: WorkspacePlatformCard[];
  drafts: Partial<Record<PlatformId, PlatformDraft>>;
  notes: WorkbenchNote[];
  revisions: DraftRevision[];
  currentRevisionId: string | null;
  selectedPlatformId: PlatformId | null;
  selectedRevisionId: string | null;
  latestResults?: Partial<Record<PlatformId, CreatorPlatformResult>>;
  materialContent?: string;
  onSelectPlatform: (platformId: PlatformId) => void;
  onSelectRevision: (revisionId: string | null) => void;
  onRestoreRevision: (revisionId: string, platformId: PlatformId) => void | Promise<void>;
  onOpenEditor?: (platformId: PlatformId) => void;
}

/* ======================= 模型配置 ======================= */

/** 已保存连接的 id，或尚未保存的表单草稿。 */
export type { ConnectionTarget } from '../../../shared/model-types';
export type ModelFormSaveResult = { ok: true; notice?: string } | { ok: false; message: string };

export interface ModelPendingAction {
  kind: 'test' | 'discover';
  connectionId: string | null;
}

export interface ModelsModuleProps {
  settings: ModelSettingsView;
  pendingAction: ModelPendingAction | null;
  onSetMode: (mode: ModelMode) => void;
  onSelectConnection: (connectionId: string | null) => void;
  onCreateConnection: (input: ConnectionInput) => void | Promise<ModelFormSaveResult>;
  onUpdateConnection: (connectionId: string, input: ConnectionInput) => void | Promise<ModelFormSaveResult>;
  onDeleteConnection: (connectionId: string) => void;
  /** 只发发现请求；真实网络调用由宿主 / 主进程执行。 */
  onDiscoverModels: (target: ConnectionTarget) => void | Promise<ModelDiscoveryResult>;
  /** 只发测试请求；真实网络调用由宿主 / 主进程执行。 */
  onTestConnection: (target: ConnectionTarget) => void | Promise<ConnectionTestSummary>;
}

/* ======================= 底部创作输入器 ======================= */

export interface ComposerAttachment {
  id: string;
  name: string;
  kind: 'note' | 'image' | 'link' | 'video';
  meta?: string;
}

export interface CreatorComposerProps {
  open: boolean;
  compact?: boolean;
  /** 动态来自工作区已打开卡片，包含 collapsed=true 的卡片。 */
  openPlatforms: WorkspacePlatformCard[];
  /** 尚未在工作区打开的视频平台，允许用户在底部一键开启并选中。 */
  unopenedVideoPlatforms?: PlatformId[];
  selectedPlatformIds: PlatformId[];
  availableNotes: WorkbenchNote[];
  selectedMaterialIds: string[];
  /** 输入由父组件持有，组件自身不保存草稿文本。 */
  instruction: string;
  attachments: ComposerAttachment[];
  activeRun: CreatorRunSnapshot | null;
  modelAccess?: import('./model-experience').ComposerModelAccess;
  onOpenModelSettings?: () => void;
  loadingDemo?: boolean;
  onLoadDemoAssets?: () => void;
  submitting?: boolean;
  readOnly?: boolean;
  onReviewDraft?: (platformId: PlatformId) => void;
  onToggleOpen: (open: boolean) => void;
  onChangeInstruction: (value: string) => void;
  onTogglePlatform: (platformId: PlatformId) => void;
  onRefreshPlatformStatus?: (platformId: PlatformId) => Promise<boolean>;
  onOpenPlatformCard?: (platformId: PlatformId) => void;
  onToggleMaterial: (noteId: string) => void;
  onAddAttachment: () => void;
  onImportVideo?: () => void;
  onRemoveAttachment: (attachmentId: string) => void;
  /** 只发事件；真实生成由主进程 / 宿主调度。 */
  onSubmitRun: () => void;
  onCancelRun: (platformId?: PlatformId) => void;
  onRetryPlatform: (platformId: PlatformId) => void;
  onClose: (reason: 'escape' | 'close-button') => void;
}

/* ======================= 左栏面板 ======================= */

/**
 * 直接挂到真实窄悬浮左栏的入口。只渲染五个正式入口和对应面板，
 * 不包含顶栏、工作区外壳或底部输入器。
 */
export interface CreatorDockPanelProps {
  activeSection: WorkbenchSectionId;
  onSectionChange: (section: WorkbenchSectionId) => void;
  editor: EditorModuleProps;
  materials: MaterialsModuleProps;
  review: ReviewModuleProps;
  models: ModelsModuleProps;
  /** 输入器状态只用于「AI 创作」页的摘要；输入器本体由宿主单独挂载。 */
  composer: Pick<CreatorComposerProps, 'open' | 'compact' | 'openPlatforms' |
    'selectedPlatformIds' | 'availableNotes' | 'selectedMaterialIds' |
    'instruction' | 'attachments' | 'activeRun' | 'onToggleOpen'>;
  notice?: string;
  /** 是否在展开面板内显示内置竖向导航轨（默认 false，由外层悬浮边栏激活切换）。 */
  showRail?: boolean;
  /** 是否在展开面板顶部显示标题与说明卡片（默认 false，保持精简）。 */
  showHeader?: boolean;
}
