# 稿窗第二批契约设计（`creator-contract.md`）

> **适用范围**：稿窗第二批并行交付接口契约，面向 **OpenCode**（UI 生产模块）、**DeepAI**（独立模型服务）与 **Freebuff**（自动化测试断言）。
> **基线依据**：当前工作区基线 `4249b09`（Electron `BaseWindow + WebContentsView` + React 19 + TypeScript），结合第一批原型实机验证及 [antigravity-cli-notes.md](./antigravity-cli-notes.md) 旧版存档盘点。
> **不可逾越边界**：所有生成与改写结果**仅回传到本地编辑栏**；只有用户在编辑栏检视/修改后明确点击「填入编辑页」，才经现有 `adapter:fill` 填入对应平台真实页面；**全程严禁自动触碰任何平台「发布」按钮**。

---

## 1. 核心语义与现有接口的最少改动对照

### 1.1 四条产品不变量

1. **平台来源**：创作目标平台列表动态取自「工作区当前已打开的平台卡片集合」。**卡片折叠（`collapsed: true`）不算移除**，仍保留在可选目标与素材绑定关系中；仅当卡片被真正关闭/未打开时才不可选。
2. **一次创作输入**：一次创作请求包含 `instruction`（文本指令）、`materialIds`（选中的素材/便签 ID 集合）和 `platformIds`（已选目标平台 ID 集合，必须为当前已打开卡片的子集）。
3. **按平台回传与显式填入**：生成结果按平台独立回传到对应编辑栏草稿槽位，**绝不自动写入官方网页**；用户在编辑栏修改确认后，显式触发 `adapter:fill` 才填入右侧 `WebContentsView`。
4. **便签拖放零侵入**：左栏素材便签拖到右侧**空白画布**仅输出画布世界坐标 `{ canvasX, canvasY }`；拖到叠放最前的**真实平台卡片**仅输出 `{ platformId }`，**严禁向官方平台页面写入或注入任何 DOM/事件**。

### 1.2 与项目已有接口对照（最少改动方案）

| 现有模块 / 接口 | 当前位置 | 第二批策略 | 最少改动说明 |
| :--- | :--- | :--- | :--- |
| `PlatformId` | `src/shared/types.ts` | **保留兼容** | 首期值域仍为 `'xhs' \| 'csdn'`；新契约一律使用数组 `PlatformId[]` 与 `Partial<Record<PlatformId, T>>`，后续扩平台仅需扩展联合类型与适配器注册表。 |
| `ImageAsset` / `PlatformDraft` / `DraftRevision` / `DeliveryStageStatus` | `src/shared/types.ts` | **原样复用** | 作为编辑栏、事实核对、版本回退与三段交付状态的底层类型，不改现有字段名，确保现有 6 项核心测试零破坏。 |
| `AgentSettings` / `agent-settings.json` | `src/shared/types.ts`, `src/main/store.ts` | **原样复用** | 继续独立存储于 `<workspaceStoreDir>/agent-settings.json`，DeepAI 的模型服务直接消费该配置（可增量可选扩展超时/重试字段）。 |
| `adapter:inspect / fill / save-draft / verify-reopened / probe-input-echo` | `src/main/index.ts`, `src/main/preload.ts` | **零改动复用** | 严格保持「用户编辑后显式填入」的唯一网页写入通道。 |
| `agent:generate-drafts` / `agent:rewrite-draft` | `src/main/index.ts`, `src/main/agent.ts` | **保留薄兼容** | 在第二批新增 `creator:run` / `creator:cancel` 后，旧 IPC 保留为向后兼容壳层，待 OpenCode 完成迁移后再决定是否下线。 |
| `ProjectDocument` (`version: 1`) | `src/shared/types.ts`, `src/main/store.ts` | **向上演进至 `v2`** | 新增 `notes: MaterialNote[]`、`openPlatforms: PlatformId[]` 与 `version: 2`，保留 `material` / `drafts` / `revisions` / `status` 并在 `LocalStore.loadProject()` 前插入纯函数迁移器。 |
| `syncCardBounds` | `src/main/index.ts`, `WorkspaceCanvas.tsx` | **增量补充** | 保持原 `cards:sync-bounds` 驱动原生视图定位，新增 `workspace:sync-geometry` 同步 `camera`、`canvasRect` 与含 `collapsed` 标记的完整卡片列表。 |
| 悬浮视图层（`creatorPanelView` / `dragOverlayView`） | `src/main/index.ts` | **已在第一批原型验证** | 独立透明 `WebContentsView` + 背后原生 `View` 模糊层（复用 `dockView` 成熟模式），OpenCode 直接替换 `CreatorPanelApp.tsx` 生产组件即可。 |

---

## 2. 第二批核心数据类型（TypeScript 契约）

> 建议第二批落地到 `src/shared/creator-contract.ts` 并由 `src/shared/types.ts` 统一 re-export。

```ts
import type {
  AgentSettings,
  DeliveryStageStatus,
  DraftRevision,
  FactCheckReport,
  ImageAsset,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus,
  ReleaseMaterial
} from './types';

/* ============== 1. 工作区已打开平台卡片 ============== */

export interface WorkspacePlatformCard {
  platform: PlatformId;
  displayName: string;
  /** true 表示折叠为 54x54 Logo 块；折叠不算移除，仍可作为 AI 创作目标 */
  collapsed: boolean;
  /** 对应原生 WebContentsView 当前是否可见 */
  visible: boolean;
  /** 画布叠加层级，数值越大越靠前 */
  zOrder: number;
  /** 窗口内容区坐标（DIP） */
  bounds: { x: number; y: number; width: number; height: number };
  pageState: PlatformPageStatus['state'];
}

export interface WorkspaceGeometrySnapshot {
  canvasRect: { x: number; y: number; width: number; height: number };
  camera: { panX: number; panY: number; zoom: number };
  cards: WorkspacePlatformCard[];
}

/* ============== 2. 素材便签与落点绑定 ============== */

export type MaterialNoteKind = 'text' | 'snippet' | 'image';

export type NotePlacement =
  | { kind: 'tray' }
  | { kind: 'canvas'; canvasX: number; canvasY: number }
  | { kind: 'platform-card'; platformId: PlatformId };

export interface MaterialNote {
  id: string;
  kind: MaterialNoteKind;
  title: string;
  /** 文本/片段正文；image 便签可存说明或摘要 */
  content: string;
  sourcePath: string | null;
  /** kind === 'image' 时关联 ImageAsset.id，避免重复存二进制 */
  imageAssetId?: string;
  createdAt: string;
  updatedAt: string;
  /** 当前空间位置：左侧托盘 / 画布坐标 / 平台卡片绑定 */
  placement: NotePlacement;
  /** 显式绑定的平台 ID 列表（去重）；拖到平台卡片时追加对应 platformId，折叠不移除 */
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
  /** 本次创作引用的素材便签 ID（可为空数组，但需与 instruction 二者至少一者有效） */
  materialIds: string[];
  /** 已选目标平台 ID（必须非空，且每一项都在工作区已打开卡片内；折叠卡片合法） */
  platformIds: PlatformId[];
  /** 可选：针对单平台段落改写时的附加参数 */
  rewriteScope?: {
    platform: PlatformId;
    paragraphIndex: number | null;
  };
}

export type CreatorPlatformStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'aborted'
  | 'stale';

export interface CreatorPlatformResult {
  requestId: string;
  platformId: PlatformId;
  /** 主进程为该平台分配的单调递增代次，用于丢弃迟到结果 */
  platformEpoch: number;
  status: CreatorPlatformStatus;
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

export interface CreatorRunSnapshot {
  requestId: string;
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

/* ============== 4. 项目文档 v2 与迁移结果 ============== */

export interface ProjectDocumentV2 {
  version: 2;
  projectName: string;
  /** 保留兼容字段，用于既有事实核对与图片池持久化（落盘仍剥离 previewDataUrl） */
  material: ReleaseMaterial;
  /** 新增：多素材便签（含画布落点与平台绑定） */
  notes: MaterialNote[];
  /** 新增：工作区已打开平台卡片列表（折叠不算移除） */
  openPlatforms: PlatformId[];
  /** 按平台槽位保存编辑栏草稿（兼容 v1 键名，未来可扩展更多 PlatformId） */
  drafts: Record<PlatformId, PlatformDraft>;
  revisions: DraftRevision[];
  status: DeliveryStageStatus;
}

export interface MigrationResult {
  ok: boolean;
  document: ProjectDocumentV2;
  migratedFromVersion: number | null;
  warnings: string[];
  /** 原始文件损坏或根节点非法时为 true，要求先写入 .corrupt.<ts>.bak 备份再落盘 */
  backupCreatedPath?: string;
  /** 遇到 version > 2 时为 true：主进程拒绝覆写磁盘，进入只读保护态 */
  readOnlyFutureVersion: boolean;
}
```

---

## 3. IPC 所有权与跨视图通信矩阵

稿窗主窗口由 5 类视图组成，**主进程（Main）是唯一状态权威与跨视图路由中枢**，任何两个渲染视图不得直接互操作，**平台视图（XHS / CSDN）严禁暴露特权 API 且严禁在 AI 生成或便签拖放期间被写入**。

| IPC 通道 | 模式 | 发起方（Caller） | 权威处理方（Owner） | 广播接收方（Subscribers） | 职责与所有权约束 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `workspace:sync-geometry` | `send` | `uiView` (`WorkspaceCanvas`) | `main` | `creatorPanelView`（精简卡片列表） | `uiView` 拥有画布相机与卡片布局；主进程缓存用于权威命中判定与已打开平台集合校验（折叠卡保留）。 |
| `creator:get-state` / `creator:set-open` | `invoke` / `send` | `creatorPanelView` / `uiView` / `dockView` | `main` | `uiView`, `dockView`, `creatorPanelView` | 主进程拥有 `creatorPanelView` 几何定位（150% DPI 与窄窗自适应）、叠放顺序与关闭后焦点恢复（`lastNonCreatorFocus`）。 |
| `creator:run` | `invoke` -> `{ accepted, requestId, rejectedReason? }` | `creatorPanelView` / `dockView` | `main`（调度 DeepAI 服务） | 全本地视图通过 `creator:event` 订阅 | 主进程校验 `platformIds` 均属于已打开卡片、递增 `platformEpoch`、中止同平台在途请求并按平台并行派发。 |
| `creator:cancel` | `invoke` (`{ requestId, platformIds? }`) | `creatorPanelView` / `dockView` | `main` | 全本地视图通过 `creator:event` 订阅 | 中止指定运行或单平台 `AbortController`，标记 `aborted`。 |
| `creator:event` | `main -> renderer` | `main` | `main` | `creatorPanelView`, `dockView`, `uiView` | 逐平台推送 `CreatorRunEvent`；**只更新编辑栏草稿与运行态，绝不触发 `adapter:fill`**。 |
| `note-drag:start` / `move` / `end` / `cancel` | `send` | `dockView`（及 `dragOverlayView` 兜底） | `main` | `dragOverlayView`（live ghost）、全本地视图（`note-drag:dropped` / `note-drag:cancelled`） | 主进程持有 `dragOverlayView` 生命周期与唯一命中判定；结束/取消时 0ms 隐藏遮罩并广播结果。 |
| `notes:update-placement` / `notes:bind-platform` | `invoke` | `dockView` / `uiView` | `main` (`LocalStore`) | `dockView`, `uiView`, `creatorPanelView` | 持久化便签落点与平台绑定，写盘原子更新 `ProjectDocumentV2`。 |
| `adapter:fill` / `save-draft` / `verify-reopened` | `invoke` | `dockView`（编辑栏显式按钮） | `main`（平台适配器） | 返回 `AdapterResult` | **唯一允许写入官方网页的通道**，必须由用户在编辑栏显式点击触发，且严禁触碰「发布」。 |

---

## 4. 素材便签落点及平台绑定规则

### 4.1 命中优先级与坐标口径

主进程使用纯函数 `resolveNoteDropTarget(contentX, contentY, windowSize, workspaceSnapshot, dockRect)`（第一批已实现于 `src/shared/creator-prototype.ts`）执行判定，统一采用 **DIP（窗口内容区坐标系）**：

1. **`outside-window`**（优先级 1）：`contentX < 0 || contentX > winW || contentY < 36 || contentY > winH`（含标题栏区域）。松手取消，原因 `drag-out-of-window`。
2. **`dock-origin`**（优先级 2）：左栏展开且指针位于左栏面板矩形内。松手取消，原因 `dock-origin`，避免误放。
3. **`platform-card`**（优先级 3）：遍历 `cards` 按 **`zOrder` 降序**（同 `zOrder` 按数组倒序，与 Electron `contentView` 绘制顺序一致），跳过 `collapsed === true || !visible` 的卡片。首个包含 `(contentX, contentY)` 的卡片即为命中目标：
   - **严格输出**：`{ kind: 'platform-card', noteId, platformId }`（**仅输出平台 ID，不含画布坐标，不向官方网页写入任何内容**）。
   - **平台绑定语义**：将 `platformId` 追加到该便签的 `boundPlatformIds`（幂等去重），更新 `placement = { kind: 'platform-card', platformId }`；当 AI 创作针对该平台生成时，模型上下文自动携带该平台的绑定便签 + 本次请求显式勾选的 `materialIds`。
   - **视觉反馈**：拖拽悬停期间由顶层透明 `dragOverlayView` 在命中卡片矩形上绘制高亮框与「不写入官方页」徽标；松手后 0ms 隐藏 `dragOverlayView`，在 `uiView` 卡片外框闪烁外发光环并更新日志/提示。
4. **`canvas-blank`**（优先级 4）：未命中任何展开可见卡片时，按当前相机做逆变换：
   ```ts
   canvasX = Math.round((contentX - canvasRect.x - camera.panX) / camera.zoom);
   canvasY = Math.round((contentY - canvasRect.y - camera.panY) / camera.zoom);
   ```
   - **严格输出**：`{ kind: 'canvas-blank', noteId, canvasX, canvasY }`（不含 `platformId`）。
   - **语义**：更新 `placement = { kind: 'canvas', canvasX, canvasY }`，在画布世界坐标处渲染便签卡片（随画布平移/缩放联动），不强制绑定单一平台。

### 4.2 异常中断与交互恢复契约

| 中断场景 | 触发来源 | 恢复动作（必须满足） |
| :--- | :--- | :--- |
| 按 `Esc` | 任意视图 `before-input-event` 或 `dragOverlayView` `keydown` | 立即隐藏 `dragOverlayView`（`visible=false`, `0×0`），广播 `note-drag:cancelled (escape)`，释放左栏拖拽态，后续鼠标抬起不得触发幽灵落点。 |
| 窗口失焦 / 最小化 / 隐藏 | `mainWindow` `blur` / `minimize` / `hide` | 同上，原因 `window-blur`；恢复前台后双卡、左栏与底部 AI 面板立即可点。 |
| 拖出窗口松手 | 指针坐标越界（`outside-window`） | 悬停期展示「已拖出窗口 · 松手将取消」顶部警示；松手后取消，原因 `drag-out-of-window`，绝不按裁剪坐标误落点。 |
| 捕获丢失 / 异常抬起 | `pointercancel` 或 `dragOverlayView` 收到 `buttons === 0` / 异常 `mousedown` | **跨视图交接注意（第一批实机发现）**：当 `dragOverlayView` 覆在 `dockView` 上方接管拖拽时，Chromium 可能向 `dockView` 派发 `pointercancel`；因此左栏在 `session.started === true` 后不得因本地 `pointercancel` 提前中止拖拽，而由 `dragOverlayView` 的 `mouseup` / `buttons === 0` 与主进程 `Esc` / `blur` 统一兜底并 0ms 隐藏遮罩，确保透明遮罩永不卡死截断页面交互。 |

---

## 5. 旧项目（v1 -> v2）迁移契约

依据已核验的 [antigravity-cli-notes.md](./antigravity-cli-notes.md)（含全部字段盘点与 `FIX-01` 至 `FIX-10` 夹具），第二批在 `src/main/store.ts`（或独立纯模块 `src/shared/project-migration.ts`）实现 `migrateProjectDocument(raw, projectFilePath)`：

### 5.1 映射规则

1. **版本分流**：
   - `raw` 缺失（文件不存在）：返回默认 `ProjectDocumentV2`（`notes: []`, `openPlatforms: ['xhs', 'csdn']`, `status.localSavedAt: null`），不写盘。
   - `raw` 非普通对象（`null` / 数组 / 原始类型）或 JSON 解析失败：先将原文件备份为 `project-workspace.corrupt.<timestamp>.bak`，再返回默认 `ProjectDocumentV2`（禁止静默覆盖原损坏文件）。
   - `raw.version === 2`：执行字段防御归一（数组字段 `Array.isArray` 守卫、`localFilePath` 回填）后原样返回（**幂等**）。
   - `raw.version === 1` 或 `raw.version === undefined` 且结构符合 v1（含 `material` / `drafts` / `projectName` 任一键）：执行 v1 -> v2 迁移。
   - `typeof raw.version === 'number' && raw.version > 2`：返回 `{ ok: false, readOnlyFutureVersion: true }`，**严禁覆写磁盘文件**，界面提示用户升级客户端。
2. **字段转换**：
   - `material` -> `notes`：
     - 若 `material.title.trim()` 或 `material.content.trim()` 非空，生成主文本便签 `{ id: 'note_legacy_release', kind: 'text', title: material.title || '历史发布说明', content: material.content, sourcePath: material.sourcePath ?? null, placement: { kind: 'tray' }, boundPlatformIds: [], createdAt: material.importedAt ?? legacyFallbackTs, updatedAt: material.importedAt ?? legacyFallbackTs }`。
     - 若 `material` 全空（如 `FIX-03` 仅有手工草稿），`notes` 保持 `[]`，**禁止用草稿反向伪造素材便签**。
     - `material.images` 保持原数组顺序与全部 `ImageAsset.id` 不变（即使磁盘文件已删也不删除条目，如 `FIX-05`），写盘前继续剥离 `previewDataUrl`，读盘后按需 `hydrateImagePreviews`；可按需为每张图生成稳定 ID 的图片便签 `note_img_<asset.id>`（或直接由图片池驱动，须保证重复迁移幂等）。
   - `openPlatforms`：初始化为 `['xhs', 'csdn']`（或基于现有 `drafts` 键集合去重补齐）。
   - `drafts.xhs` / `drafts.csdn`：
     - 原样保留手写与已生成内容，**严禁在迁移期自动截断超 20 字或含换行的小红书标题**（`FIX-10` 交由 `validateXhsDraft` 在 UI 层拦截提示）。
     - 对 `topics` / `imageIds` 做类型容错：非数组且为非空字符串时按逗号/换行拆分，其他非法类型归一为 `[]`，防止渲染器 `.map` 崩溃（`FIX-08`）。
     - `generatedBy` 非法枚举回退 `'manual'`；保留原始 `updatedAt`（允许 `null`、本地时间与 ISO 混合格式，不做破坏性改写）。
   - `revisions`：完整保留原数组顺序与内容（`FIX-07`；若外部构造超过 25 条，下次带 `revisionReason` 保存时按既有规则保留最新 25 条），对每条快照内 `xhs` / `csdn` 的数组字段同样做容错守卫。
   - `status`：**逐字段原样保留**所有阶段回执与横幅状态（`localSavedAt`、`xhsFilledAt`、`xhsDraftVerifiedAt`、`xhsDraftId`、`xhsVerifyMethod`、`xhsBannerObserved`、`xhsBannerText`、`csdnFilledAt`、`csdnDraftVerifiedAt`、`csdnDraftUrl`、`csdnVerifyMethod`），仅刷新 `localFilePath` 为当前实例路径。

### 5.2 必须满足的迁移不变量（供 Freebuff 断言）

- **幂等性**：`migrate(migrate(v1).document)` 与 `migrate(v1)` 在业务字段上深度相等，不重复生成便签或追加 `revisions`。
- **零数据损失**：手稿、`revisions`、失效图片条目与 `imageIds` 顺序、所有草稿箱回执字段 100% 保留。
- **损坏与高版本保护**：损坏文件必有备份；`version: 99` 原文件字节级不变。

---

## 6. 局部失败、并发取消与迟到结果处理

### 6.1 按平台独立派发与局部失败隔离

当一次 `CreatorRunRequest` 同时选择多个平台（如 `['xhs', 'csdn']`）时：

1. 主进程**不为整个批次使用单个 `Promise.all` 全败逻辑**，而是对每个 `platformId` 独立启动子任务（等价 `Promise.allSettled` + 逐平台实时推送 `platform-updated`）。
2. **局部失败隔离**：
   - 假设 `xhs` 成功返回而 `csdn` 发生 HTTP 429 / 超时 / JSON 缺失字段：
     - `xhs` 立即进入 `status: 'succeeded'`，回传到小红书编辑栏，用户可立刻编辑并手动填入小红书页面。
     - `csdn` 在 `settings.mode === 'auto'` 时可降级为 `structured-local` 并附带 `notice` 说明原因；在 `settings.mode === 'llm'` 时进入 `status: 'failed'`，**保留 CSDN 原有草稿不被清空**，并在 CSDN 槽位展示 `error.message` 与「仅重试 CSDN」动作（`retryable` 决定是否高亮重试）。
   - `run-finished` 的 `snapshot.results` 同时完整记录成功与失败平台，不因单平台失败掩盖另一平台成功结果。

### 6.2 迟到结果（Late / Stale Results）与手动编辑防覆盖

1. **按平台单调代次（`platformEpoch`）**：
   - 主进程维护 `latestEpochByPlatform: Map<PlatformId, number>` 与 `activeAbortByPlatform: Map<PlatformId, { requestId: string; epoch: number; controller: AbortController }>`。
   - 每次对平台 `p` 发起新请求（包括单平台重试或重新生成）：
     1. 若 `p` 存在在途请求，先调用其 `controller.abort('superseded')`。
     2. 递增 `nextEpoch = (latestEpochByPlatform.get(p) ?? 0) + 1` 并写入 `latestEpochByPlatform`。
   - 当任何在途异步任务 resolve / reject 时（即使底层 SDK 未及时响应 `AbortSignal` 导致旧响应晚于新响应到达）：
     - 若 `taskEpoch !== latestEpochByPlatform.get(p)`：**判定为迟到结果**，立即丢弃（可发一条 `status: 'stale'` 审计事件供测试断言），**绝不更新草稿、绝不覆盖更新的成功或失败态、绝不触发保存**！
2. **等待期间用户手动编辑防覆盖**：
   - 主进程或渲染端记录 `draftEditSeqByPlatform[p]`（用户在编辑栏每改一个字递增）。请求发起时快照 `baseEditSeq = draftEditSeqByPlatform[p]`。
   - 结果回传时若 `draftEditSeqByPlatform[p] !== baseEditSeq`：
     - 标记 `conflictWithManualEdit = true`；**禁止静默覆盖用户刚写好的文本**。
     - UI 在该平台编辑栏顶部展示对比/采纳提示条（「AI 新稿已就绪 · 你在等待期间修改了正文」-> 提供「采纳 AI 稿（自动先存快照）」与「保留当前手稿」两个显式按钮）。
3. **飞行期间卡片折叠 vs 关闭**：
   - 卡片在生成期间被**折叠**：不算移除，正常接收结果写入编辑栏。
   - 卡片在生成期间被**真正关闭**：主进程调用该平台 `AbortController.abort('platform-closed')`，后续迟到响应按 `stale` 丢弃。

---

## 7. 下游三方直接对接契约

### 7.1 OpenCode（UI 生产模块 Props 契约）

OpenCode 可在 `src/renderer/CreatorPanelApp.tsx`（替换第一批原型主体）及 `MaterialPanel` / `DraftAgentPanel` 中直接接入以下受控 Props，无需改动 `src/main/index.ts` 的原生窗口叠放与焦点恢复逻辑：

```ts
export interface CreatorComposerProps {
  open: boolean;
  compact: boolean;
  dpiScale: number;
  windowBounds: { width: number; height: number };
  lastFocusTarget: 'ui' | 'dock' | PlatformId;
  /** 动态来自工作区已打开卡片（含 collapsed=true 的卡片） */
  openPlatforms: WorkspacePlatformCard[];
  selectedPlatformIds: PlatformId[];
  /** 可选素材便签（含画布落点与平台绑定信息） */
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
```

**UI 约束提醒（第一批已实机验证）**：
- 底部 AI 面板保持非模态语义（`role="dialog" aria-modal="false"`），打开时不可遮挡全部双卡；在 `compact === true`（窄窗或 150% DPI）下自动切换紧凑间距与可滚动 body，确保输入框、提交与关闭按钮始终可见。
- 输入框必须保留中文 IME 保护（`e.nativeEvent.isComposing || e.keyCode === 229` 时 `Enter` 与 `Esc` 不误触发提交/关闭）。

### 7.2 DeepAI（独立模型服务契约）

DeepAI 在 `src/main/services/creator-model-service.ts`（纯 Node/TS，**零 `electron` 模块导入**，便于单测直接运行）交付以下服务接口：

```ts
export interface CreatorModelPlatformInput {
  requestId: string;
  platformId: PlatformId;
  instruction: string;
  /** 已按 materialIds + boundPlatformIds 解析好的有序素材快照（不含 Cookie/登录态） */
  materials: Array<{
    id: string;
    kind: MaterialNoteKind;
    title: string;
    content: string;
    imageNames?: string[];
  }>;
  currentDraft: PlatformDraft;
  availableImageIds: string[];
  rewriteScope?: { paragraphIndex: number | null };
  settings: AgentSettings;
  signal: AbortSignal;
}

export interface CreatorModelPlatformOutput {
  ok: boolean;
  platformId: PlatformId;
  modeUsed: 'llm' | 'structured-local';
  modelLabel: string;
  draft?: PlatformDraft;
  factCheck?: FactCheckReport;
  notice?: string;
  error?: CreatorError;
  latencyMs: number;
}

export interface CreatorModelService {
  /** 单平台独立生成/改写；主进程按需并行调用多平台，避免单点失败连坐 */
  generateForPlatform(input: CreatorModelPlatformInput): Promise<CreatorModelPlatformOutput>;
}
```

**服务实现要求**：
- 严格遵守 `input.signal`（将 `signal` 透传至 `fetch` 并组合超时 `AbortSignal.any([signal, AbortSignal.timeout(45_000)])`），中止时返回 `{ ok: false, error: { code: 'ABORTED', retryable: true, ... } }`。
- 小红书结果自动遵守 `validateXhsDraft` 约束（单行 ≤20 字符、≤10 话题），CSDN 输出规范 Markdown，并调用既有 `runFactCheck` 计算事实核对。
- `settings.mode === 'auto'` 且外部请求失败（非 `ABORTED`）时可降级至现有本地结构化生成器并返回 `notice`；`settings.mode === 'llm'` 失败时必须返回 `ok: false` 与准确 `CreatorErrorCode`，不得静默降级。
- 严禁读取或外发任何 Electron `session`、Cookie 或平台账号凭据。

### 7.3 Freebuff（自动化测试与断言清单）

Freebuff 可直接基于本契约与 [antigravity-cli-notes.md](./antigravity-cli-notes.md) 编写以下 6 组确定性断言：

1. **已打开平台与折叠语义断言**：
   - 打开双卡并折叠 `xhs` -> `openPlatforms` 仍包含 `xhs`（`collapsed: true`），`creator:run` 指定 `platformIds: ['xhs']` 必须被接受并成功回传至 `drafts.xhs`。
   - 指定未打开的平台 ID -> 主进程返回 `{ accepted: false, rejectedReason: 'PLATFORM_NOT_OPEN' }`。
2. **便签落点严格输出与恢复断言**：
   - 拖到空白画布（含平移缩放相机）-> `output` 键集严格等于 `['canvasX', 'canvasY']`，无 `platformId`。
   - 拖到重叠双卡公共区域 -> 仅命中 `zOrder` 更高卡片，翻牌后同一点切换命中结果；`output` 键集严格等于 `['platformId']`，且目标平台 `WebContentsView` DOM/输入值字节级无变化。
   - 拖拽中触发 `Escape` / `window-blur` / `drag-out-of-window` -> 均收到对应 `note-drag:cancelled`，`drops` 计数不增，`dragOverlayView` 恢复隐藏（`0×0`），窗口立即可交互。
3. **局部失败隔离断言**：
   - Mock `CreatorModelService` 使 `xhs` 成功、`csdn` 在 `mode: 'llm'` 下抛 `RATE_LIMITED` -> 断言 `results.xhs.status === 'succeeded'` 且写入编辑栏，`results.csdn.status === 'failed'` 且 `drafts.csdn` 保持原有内容不被清空。
4. **迟到结果（Stale）与手稿冲突断言**：
   - 请求 R1（慢，300ms）与请求 R2（快，50ms）先后发往 `xhs` -> R2 先到写入编辑栏；随后 R1 迟到到达 -> 断言 R1 被标记 `stale` 丢弃，最终编辑栏保持 R2 内容。
   - 请求 R3 飞行期间用户编辑 `drafts.xhs.body` -> R3 到达后断言 `conflictWithManualEdit === true` 且未静默覆盖用户文本。
5. **显式填入与零发布门禁断言**：
   - 完成 `creator:run` 后断言 `adapter:fill` 调用次数为 `0`；仅在显式触发编辑栏填入动作后才调用 `adapter:fill` 1 次，且全程无任何发布按钮点击调用。
6. **旧版存档 v1 -> v2 迁移断言**：
   - 完整覆盖 [antigravity-cli-notes.md](./antigravity-cli-notes.md) 的 `FIX-01` 至 `FIX-10` 全部 10 组夹具，验证幂等性、手稿与 25 条历史保留、失效图片与 `imageIds` 保留、草稿箱回执保留、损坏文件 `.bak` 备份与 `version: 99` 只读防覆写。
