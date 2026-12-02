import type {
  DraftRevision,
  FactCheckReport,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus
} from '../../../shared/types';

/**
 * 第二批正式组件的局部受控契约。
 *
 * 共享类型尚未完全落地的字段在这里保持结构兼容，方便主进程或宿主在
 * `src/shared/creator-contract.ts` 落地后直接替换：
 * - `WorkspacePlatformCard` ↔ creator-contract §2.1
 * - `WorkbenchNote` ↔ `MaterialNote`（额外补了 link / video 两种 UI 便签）
 * - `CreatorRunSnapshot` / `CreatorPlatformResult` ↔ creator-contract §2.3
 * - `AgentSettingsV2View` / `ModelConnectionView` ↔ model-provider-contract §2
 *
 * 所有组件只读取 props、只向外发回调，不调用 `window.gaoChuangApi` 或 IPC。
 */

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
  title: string;
  /** 文本正文、链接摘要、图片说明或视频描述。 */
  content: string;
  href: string | null;
  sourcePath: string | null;
  imageAssetId?: string;
  meta?: string;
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
  transport: 'drag-event';
}

export const NOTE_DRAG_MIME = 'application/x-gaochuang-note';

export type CreatorPlatformStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'aborted'
  | 'stale';

export interface CreatorError {
  code:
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
  message: string;
  retryable: boolean;
  httpStatus?: number;
}

export interface CreatorPlatformResult {
  requestId: string;
  platformId: PlatformId;
  platformEpoch: number;
  status: CreatorPlatformStatus;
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

export interface EditorModuleProps {
  platforms: WorkspacePlatformCard[];
  drafts: Partial<Record<PlatformId, PlatformDraft>>;
  notes: WorkbenchNote[];
  activeRun: CreatorRunSnapshot | null;
  /** 仅当用户在生成期间继续编辑、需要显式接受候选时存在。 */
  pendingCandidates: Partial<Record<PlatformId, PlatformDraft>>;
  onEditDraft: (platformId: PlatformId, next: PlatformDraft) => void;
  onToggleNoteBinding: (noteId: string, platformId: PlatformId) => void;
  onAcceptCandidate: (platformId: PlatformId) => void;
  onDismissCandidate: (platformId: PlatformId) => void;
  /** 必须由用户显式点击，组件绝不自动调用。 */
  onExplicitFillWebpage: (platformId: PlatformId) => void;
  onRetryPlatform?: (platformId: PlatformId) => void;
  onCancelPlatform?: (platformId: PlatformId) => void;
  onOpenMaterials?: () => void;
  onOpenReview?: () => void;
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
  onSelectPlatform: (platformId: PlatformId) => void;
  onSelectRevision: (revisionId: string | null) => void;
  onRestoreRevision: (revisionId: string) => void;
  onOpenEditor?: (platformId: PlatformId) => void;
}

/* ======================= 模型配置 ======================= */

export type ProviderProtocol = 'openai-compatible' | 'gemini';

export type VisionSupport = 'unknown' | 'yes' | 'no';

export interface ModelEntry {
  id: string;
  source: 'remote' | 'manual';
  vision: VisionSupport;
  displayName?: string;
}

export interface ConnectionTestSummary {
  at: string;
  ok: boolean;
  model: string;
  latencyMs?: number;
  errorKind?: string;
  message: string;
}

/** 渲染进程可见的连接视图：不含任何明文 Key。 */
export interface ModelConnectionView {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  models: ModelEntry[];
  hasApiKey: boolean;
  apiKeyHint: string | null;
  keyStorage: 'encrypted' | 'session-only' | 'none';
  keyError?: 'decrypt-failed';
  lastTest?: ConnectionTestSummary;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSettingsV2View {
  version: 2;
  mode: 'auto' | 'llm' | 'structured-local';
  activeConnectionId: string | null;
  connections: ModelConnectionView[];
}

export type ApiKeyAction =
  | { action: 'keep' }
  | { action: 'set'; value: string }
  | { action: 'clear' };

export interface ConnectionFormInput {
  name: string;
  protocol: ProviderProtocol;
  baseUrl?: string;
  model: string;
  models?: ModelEntry[];
  apiKey?: ApiKeyAction;
}

export type ConnectionFormPatch = Partial<Omit<ConnectionFormInput, 'protocol'>> & {
  protocol?: ProviderProtocol;
};

export type ConnectionTarget =
  | { kind: 'saved'; id: string }
  | { kind: 'draft'; baseId?: string; input: ConnectionFormInput };

export interface ModelPendingAction {
  kind: 'test' | 'list-models';
  connectionId: string | null;
}

export interface ModelsModuleProps {
  settings: AgentSettingsV2View;
  pendingAction: ModelPendingAction | null;
  onSetMode: (mode: AgentSettingsV2View['mode']) => void;
  onSelectConnection: (connectionId: string | null) => void;
  onCreateConnection: (input: ConnectionFormInput) => void;
  onUpdateConnection: (connectionId: string, patch: ConnectionFormPatch) => void;
  onDeleteConnection: (connectionId: string) => void;
  onListRemoteModels: (target: ConnectionTarget) => void;
  onTestConnection: (target: ConnectionTarget) => void;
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
  selectedPlatformIds: PlatformId[];
  availableNotes: WorkbenchNote[];
  selectedMaterialIds: string[];
  /** 输入由父组件持有，组件自身不保存草稿文本。 */
  instruction: string;
  attachments: ComposerAttachment[];
  activeRun: CreatorRunSnapshot | null;
  onToggleOpen: (open: boolean) => void;
  onChangeInstruction: (value: string) => void;
  onTogglePlatform: (platformId: PlatformId) => void;
  onToggleMaterial: (noteId: string) => void;
  onAddAttachment: () => void;
  onRemoveAttachment: (attachmentId: string) => void;
  /** 只发事件；真实生成由主进程 / 宿主调度。 */
  onSubmitRun: () => void;
  onCancelRun: (platformId?: PlatformId) => void;
  onRetryPlatform: (platformId: PlatformId) => void;
  onClose: (reason: 'escape' | 'close-button') => void;
}

/* ======================= 工作台外壳 ======================= */

export interface WorkbenchExtraSection {
  id: string;
  label: string;
  hint: string;
  description?: string;
  badge?: string;
  content: import('react').ReactNode;
}

export interface CreatorWorkbenchProps {
  activeSection: string;
  onSectionChange: (sectionId: string) => void;
  editor: EditorModuleProps;
  materials: MaterialsModuleProps;
  review: ReviewModuleProps;
  models: ModelsModuleProps;
  composer: CreatorComposerProps;
  /** 第一批样板工作区等调试入口，不会被正式应用默认挂载。 */
  extraSections?: WorkbenchExtraSection[];
  notice?: string;
  theme?: 'light' | 'dark';
  onToggleTheme?: () => void;
  reduceMotion?: boolean;
  onToggleReduceMotion?: () => void;
  buildBadge?: string;
}
