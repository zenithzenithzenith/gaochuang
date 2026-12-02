# 稿窗 v0.1.0 旧版存档字段盘点与第二批迁移夹具清单

> 本文档基于当前工作区实际源码盘点生成，覆盖本地持久化文件、v1 数据结构全字段、第二批演进（多素材便签、动态已打开平台卡片集合、创作任务与落点绑定）迁移映射、10 组标准/边界迁移夹具及迁移不变量。

---

## 1. 本地持久化文件与目录盘点

### 1.1 目录与路径派生规则

所有路径在主进程启动阶段由 `parseLaunchOptions(argv: string[])`（[src/main/index.ts](../src/main/index.ts#L73-L114)）解析，并在模块顶层（[src/main/index.ts](../src/main/index.ts#L116-L120)）同步创建目录并设置 `app.setPath('userData', options.userDataDir)`：

| 目录 / 路径 | 派生规则 | 源码出处 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `localAppData` | `process.env.LOCALAPPDATA \|\| app.getPath('appData')` | [index.ts](../src/main/index.ts#L99) | 系统本地应用数据根目录 |
| `rootDir` | 若传入 `--data-dir <dir>` 则取 `path.dirname(path.resolve(dir))`；否则为 `path.join(localAppData, 'GaoChuang')` | [index.ts](../src/main/index.ts#L87-L100) | 稿窗本地数据根路径（注意 `--data-dir` 取其父目录作为 `rootDir`） |
| `userDataDir` | `dataDirOverride \|\| path.join(rootDir, 'userdata')` | [index.ts](../src/main/index.ts#L101) | Electron `userData` 目录，承载 `persist:gaochuang-prod` 会话分区（Cookie、IndexedDB 等） |
| `workspaceStoreDir` | `path.join(rootDir, 'workspace')` | [index.ts](../src/main/index.ts#L102) | 稿窗业务 JSON 持久化目录（`LocalStore` 与 `ui-prefs.json` 所在目录） |
| `recordingsDir` | `recordingsDirOverride \|\| path.join(rootDir, 'recordings')`（支持 `--recordings-dir`） | [index.ts](../src/main/index.ts#L89-L103) | 演示录屏文件输出目录 |
| `perfLogPath` | 若传入 `--perf-log <path>` 则为 `path.resolve(path)`，否则 `null` | [index.ts](../src/main/index.ts#L85-L86) | 可选 NDJSON 性能事件追加日志（`emitPerfEvent` L194-204） |

### 1.2 落盘文件清单、读写时机、裁剪与降级行为

| 文件名 | 完整路径 | 源码出处 | 读写时机 | 落盘裁剪 / 回填逻辑 | 损坏与缺失降级行为 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `project-workspace.json` | `<workspaceStoreDir>/project-workspace.json` | `LocalStore` 构造（[store.ts](../src/main/store.ts#L133)）、`loadProject`（[store.ts](../src/main/store.ts#L137-L167)）、`saveProject`（[store.ts](../src/main/store.ts#L169-L214)） | **读**：`DockApp` 初始化通过 IPC `project:load` 调用（[index.ts](../src/main/index.ts#L1069)、[DockApp.tsx](../src/renderer/DockApp.tsx#L172)）。<br>**写**：`DockApp` 通过 `persistProject` -> IPC `project:save` 触发（导入说明/图片、加载示例、生成/改写草稿、恢复快照、填入编辑页前后、存草稿/核对回执、手动保存/Ctrl+S；注意输入框打字与检测到停维横幅仅更新内存 state，不立即写盘）。 | 1. **剥离 `previewDataUrl`**：写盘前将 `material.images` 映射为 `{ previewDataUrl: _omit, ...rest }`（[store.ts](../src/main/store.ts#L202-L209)），内存返回对象保留；读盘后 `hydrateImagePreviews`（[store.ts](../src/main/store.ts#L106-L125)）对磁盘仍存在的图片重算缩略图（宽 >360px 缩放至 360px）并保留原 `id`。<br>2. **`revisions` 25 条上限**：仅当传入非空 `revisionReason` 时 `unshift` 新快照，超过 25 条截断 `revisions.length = 25`（[store.ts](../src/main/store.ts#L177-L190)）。<br>3. **`localFilePath` 强制回填**：读与写均将 `status.localFilePath` 覆盖为当前实例 `this.projectFilePath`（[store.ts](../src/main/store.ts#L160,L198)）。<br>4. **`drafts.*.platform` 归一化**：读盘强制覆写为 `'xhs'` / `'csdn'`（[store.ts](../src/main/store.ts#L153-L154)）。 | 文件不存在或 `JSON.parse` / 合并阶段抛异常时，`catch` 静默返回 `createDefaultProject(this.projectFilePath)`（[store.ts](../src/main/store.ts#L164-L166)）。<br>**当前缺陷**：无损坏备份、无未知高版本拦截；若 `material.images` 非数组，`hydrateImagePreviews` 的 `for...of` 会抛错并被外层 `catch` 吞掉，导致整份存档退化为空白默认项目。 |
| `agent-settings.json` | `<workspaceStoreDir>/agent-settings.json` | `LocalStore` 构造（[store.ts](../src/main/store.ts#L134)）、`loadSettings`（[store.ts](../src/main/store.ts#L216-L226)）、`saveSettings`（[store.ts](../src/main/store.ts#L228-L231)） | **读**：`DockApp` 初始化通过 `agent:load-settings` 读取（[DockApp.tsx](../src/renderer/DockApp.tsx#L173)），且每次调用 `agent:generate-drafts` / `agent:rewrite-draft` 前重新读取（[index.ts](../src/main/index.ts#L1168-L1176)）。<br>**写**：`SettingsPanel` 点击「保存模型设置」经 `agent:save-settings` 写入。 | 无裁剪，原样 JSON 序列化；含明文 `apiKey`（仅存本机）。 | 文件不存在或 JSON 解析失败时，静默返回 `createDefaultSettings()`（[store.ts](../src/main/store.ts#L67-L75,L223-L225)）。 |
| `ui-prefs.json` | `<workspaceStoreDir>/ui-prefs.json` | `UI_PREFS_PATH`（[index.ts](../src/main/index.ts#L129)）、`loadThemePref`（[index.ts](../src/main/index.ts#L131-L143)）、`saveThemePref`（[index.ts](../src/main/index.ts#L145-L152)） | **读**：主进程模块顶层同步加载一次（[index.ts](../src/main/index.ts#L154)）。<br>**写**：`applyWindowTheme` 切换浅/深色主题时写入（[index.ts](../src/main/index.ts#L1585-L1587)）。 | 仅写入 `{ theme }` 单个字段。 | 文件不存在、JSON 损坏或 `theme` 非 `'light' \| 'dark'` 时静默回退 `'light'`；写入失败静默忽略。 |

---

## 2. v1 全字段盘点表与第二批迁移映射

### 2.1 `ProjectDocument`（`project-workspace.json`）

类型定义位于 [src/shared/types.ts](../src/shared/types.ts#L27-L92)，默认值工厂位于 `createDefaultProject` / `createEmptyDraft`（[src/main/store.ts](../src/main/store.ts#L19-L65)）。

| 字段路径 | TS 类型 | v1 默认值 | 业务语义 | 当前消费者 | 第二批演进迁移映射建议 | 兼容风险 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `version` | `1` | `1` | 文档 schema 版本号 | `types.ts`、`store.ts` | 迁移后升级为 `2`；迁移器仅在 `version === 1`（或缺省且结构匹配 v1）时转换，遇到 `version > 2` 拒绝覆盖并只读告警 | 当前 `loadProject` 未校验 `version`，若直接读取未来高版本会按 v1 结构覆写并丢失新字段 |
| `projectName` | `string` | `'默认发布项目'` | 工作区项目名称（加载示例时会改为发布说明标题） | `store.ts`、`DockApp.tsx` (`L147`) | 保留为顶层工作区名称，或映射为默认工作区标题 | 低风险；若为空串应回退默认名 |
| `material.title` | `string` | `''` | 原始发布说明标题 | `MaterialPanel.tsx`、`agent.ts` (`extractMaterialTitle`)、`DockApp.tsx` | **多素材便签**：映射为主便签 `notes[0].title`（若 `material` 全空则 `notes` 为空数组，不制造幽灵空便签） | 若用户仅编辑了草稿而 `material` 为空，不可用草稿反向伪造素材便签 |
| `material.sourcePath` | `string \| null` | `null` | 导入 `.md`/`.txt` 的本地路径 | `MaterialPanel.tsx`、`DockApp.tsx` | 映射为 `notes[0].sourcePath` | 跨机/移动目录后原路径可能失效，展示层需容错 |
| `material.content` | `string` | `''` | 发布说明正文（Markdown/纯文本） | `MaterialPanel.tsx`、`agent.ts`、`DraftAgentPanel.tsx` (`runFactCheck`) | 映射为 `notes[0].content`；`facts` 锚点仍按需从对应便签或任务绑定素材实时提取 | `canGenerate` 要求 `>= 10` 字，迁移保留原文即可 |
| `material.importedAt` | `string \| null` | `null` | 导入时间 | `DockApp.tsx` (`formatNowShort`)、`core.test.mjs` (`ISO`) | 映射为 `notes[0].importedAt` / `createdAt` | **格式不统一**：`DockApp` 写 `YYYY-MM-DD HH:mm:ss`，测试用 ISO 字符串，迁移器不可假设单一格式 |
| `material.images` | `ImageAsset[]` | `[]` | 导入配图列表（UI/IPC 上限 9 张） | `store.ts`、`MaterialPanel.tsx`、`DraftAgentPanel.tsx`、`index.ts` | 保留为项目级图片池（或挂入主素材便签 `notes[0].images`），保持 `id` 不变以维系 `draft.imageIds` 引用 | 若 `images` 缺失或非数组需归一为 `[]`；超过 9 张时迁移不应静默丢弃用户数据，仅在 UI 提示 |
| `material.images[].id` | `string` | `img_<sha1_12>` | 图片稳定唯一标识（用于 `draft.imageIds` 绑定） | `store.ts`、`DraftAgentPanel.tsx`、`agent.ts` | **原样保留**，作为 `imageIds` 唯一外键 | 若强行重算 `id`（例如路径失效或文件修改），会导致 `draft.imageIds` 全部悬空 |
| `material.images[].name` | `string` | — | 文件名（含扩展名） | `MaterialPanel.tsx`、`agent.ts` | 原样保留 | 含中文、空格等字符时需原样保留 |
| `material.images[].path` | `string` | — | 本地磁盘绝对路径 | `store.ts`、`MaterialPanel.tsx` | 原样保留；不因文件缺失而删除条目 | 磁盘文件缺失时 `hydrateImagePreviews` 无法生成缩略图，UI 需保留占位与路径提示 |
| `material.images[].sizeBytes` | `number` | — | 文件字节数 | `store.ts`、`MaterialPanel.tsx` | 原样保留（缺省兜底 `0`） | 旧测试/手改 JSON 可能缺失，需数字兜底 |
| `material.images[].width` | `number \| undefined` | `undefined` | 图片宽度（px） | `store.ts`、`MaterialPanel.tsx` | 原样保留（可选） | 文件缺失且无缓存时为 `undefined` |
| `material.images[].height` | `number \| undefined` | `undefined` | 图片高度（px） | `store.ts`、`MaterialPanel.tsx` | 原样保留（可选） | 同上 |
| `material.images[].previewDataUrl` | `string \| undefined` | `undefined` | 缩略图 Data URL（内存态，写盘被剥离） | `store.ts`、`MaterialPanel.tsx` | 落盘继续剥离；若旧文件意外残留该字段，读盘合并时先保留作兜底，磁盘存在则由 `hydrateImagePreviews` 刷新 | 若磁盘文件已删且无 `previewDataUrl`，面板显示「无缩略图」占位，不可报错崩溃 |
| `drafts.xhs` / `drafts.csdn` | `PlatformDraft` | 见下 | 固定双平台草稿对象 | `store.ts`、`DockApp.tsx`、`DraftAgentPanel.tsx`、`agent.ts` | **动态平台卡片与创作任务**：映射为初始两个创作任务/落点绑定（`platform: 'xhs'` 与 `'csdn'`）；同时可初始化已打开平台卡片集合 `['xhs', 'csdn']`（或仅在有内容/默认工作台时打开） | 若保留旧字段作只读兜底或迁移后删除，需确保历史 `revisions` 中的双平台快照仍可恢复 |
| `drafts.*.platform` | `'xhs' \| 'csdn'` | `'xhs'` / `'csdn'` | 所属平台标识 | `store.ts`、`agent.ts` | 映射为平台落点 ID（`PlatformId` 可扩展） | 必须与所在槽位一致，防串台 |
| `drafts.*.title` | `string` | `''` | 平台草稿标题（小红书要求单行 ≤20 Unicode 字符） | `DraftAgentPanel.tsx`、`agent.ts`、`fact-check.ts` | 迁移到对应任务草稿 `title`；**严禁在迁移时自动截断**用户手写超 20 字小红书标题 | 自动截断会静默破坏用户手稿，应原样迁移并在编辑校验时提示 |
| `drafts.*.body` | `string` | `''` | 草稿正文（CSDN 为 Markdown） | `DraftAgentPanel.tsx`、`agent.ts` | 原样迁移到对应任务草稿 `body` | 需保留换行符 `\n` / `\r\n` 与空行分段结构 |
| `drafts.*.topics` | `string[]` | xhs: `['独立开发', '效率工具']`<br>csdn: `[]` | 话题/标签数组（小红书校验 ≤10 个且无空白/换行） | `store.ts`、`DraftAgentPanel.tsx`、`agent.ts` | 原样迁移；若旧数据 `topics` 非数组（如 `null`/字符串），归一化为 `[]` 或拆分为数组 | 当前 `DraftAgentPanel.tsx` 直接调用 `draft.topics.length` 与 `.map`，非数组会直接白屏崩溃 |
| `drafts.*.imageIds` | `string[]` | `[]` | 绑定的 `ImageAsset.id` 有序列表 | `DraftAgentPanel.tsx`、`DockApp.tsx`、`agent.ts` | 原样迁移；保留与 `material.images` 中失效图片的绑定关系，避免用户重新选图丢失顺序 | 若 `imageIds` 非数组需兜底为 `[]` |
| `drafts.*.updatedAt` | `string \| null` | `null` | 草稿最后更新时间（`agent.ts` 写 ISO，手动编辑未更新） | `agent.ts`、`store.ts` | 原样迁移 | 手工编辑后 `updatedAt` 可能仍为 `null`，不能用它判断草稿是否为空 |
| `drafts.*.generatedBy` | `'manual' \| 'structured-local' \| 'llm'` | `'manual'` | 草稿来源标识 | `DraftAgentPanel.tsx`、`agent.ts` | 原样迁移；非法枚举值兜底为 `'manual'` | 影响 UI 来源徽标展示 |
| `drafts.*.modelLabel` | `string` | `'手工编辑'` | 模型或生成器显示名 | `DraftAgentPanel.tsx`、`agent.ts` | 原样迁移（缺省兜底 `''` 或 `'手工编辑'`） | 无 |
| `revisions` | `DraftRevision[]` | `[]` | 历史版本快照（最新在前，上限 25 条） | `store.ts`、`DraftAgentPanel.tsx`、`DockApp.tsx` | 保留为版本历史；每条快照可补充任务/平台映射元数据，或继续按 `xhs`/`csdn` 兼容结构保存以支持一键恢复 | 迁移若丢弃 `revisions` 会违背不丢历史版本不变量；恢复旧快照时需兼容映射回新草稿结构 |
| `revisions[].id` | `string` | `rev_<base36>` | 快照 ID | `store.ts`、`DraftAgentPanel.tsx` | 原样保留 | 若缺省可按索引补生成稳定 ID |
| `revisions[].createdAt` | `string` | — | 快照创建时间（`YYYY-MM-DD HH:mm:ss`） | `store.ts`、`DraftAgentPanel.tsx` | 原样保留 | 无 |
| `revisions[].reason` | `string` | — | 触发保存的原因说明 | `store.ts`、`DraftAgentPanel.tsx` | 原样保留 | 无 |
| `revisions[].platform` | `'xhs' \| 'csdn' \| 'both'` | `'both'` | 快照涉及的平台范围 | `store.ts` | 原样保留，可扩展支持多平台 ID | 缺省时兜底 `'both'` |
| `revisions[].xhs` / `csdn` | `PlatformDraft` | — | 快照时刻的双平台草稿深拷贝 | `store.ts`、`DockApp.tsx` (`handleRestoreRevision`) | 原样保留，确保旧快照可无损恢复 | 需对内部 `topics`、`imageIds` 做非数组容错 |
| `status.localSavedAt` | `string \| null` | `null` | 最近一次落盘时间（本地时间格式） | `store.ts`、`DraftAgentPanel.tsx` | 原样保留为工作区级落盘时间 | 不可清空，否则阶段①状态灯变灰 |
| `status.localFilePath` | `string` | `projectFilePath` | 当前项目文件磁盘路径 | `store.ts` | 读/写时回填为当前实际路径 | 低风险 |
| `status.xhsFilledAt` | `string \| null` | `null` | 最近一次填入小红书编辑页时间 | `DockApp.tsx`、`DraftAgentPanel.tsx` | 迁移至小红书落点投递状态（或保留兼容读） | 不可丢失阶段②时间 |
| `status.xhsFillSummary` | `string` | `''` | 填入小红书结果摘要 | `DockApp.tsx` | 迁移至小红书落点状态 | 无 |
| `status.xhsDraftVerifiedAt` | `string \| null` | `null` | 小红书草稿箱核对时间 | `DockApp.tsx`、`DraftAgentPanel.tsx` | 迁移至小红书落点核对状态 | 不可丢失阶段③核对时间 |
| `status.xhsDraftId` | `string \| null` | `null` | 小红书 IndexedDB 草稿回执 ID | `DockApp.tsx` | **高敏感回执字段**：必须原样保留并映射到小红书落点回执 | 丢失将导致无法追踪已核对的平台草稿 |
| `status.xhsVerifyMethod` | `'none' \| 'indexeddb-receipt' \| 'reopen-check' \| 'manual'` | `'none'` | 小红书草稿核对方式 | `DockApp.tsx`、`store.ts` | 原样保留（非法值兜底 `'none'`） | 需与 `xhsDraftVerifiedAt` 语义一致 |
| `status.xhsBannerObserved` | `boolean` | `false` | 是否观测到小红书桌面版停维横幅 | `DockApp.tsx`、`DraftAgentPanel.tsx` | 原样保留于平台运行时观测状态 | 丢失会隐藏默认 UA 观察提示 |
| `status.xhsBannerText` | `string` | `''` | 观测到的停维横幅文案 | `DockApp.tsx` | 原样保留 | 无 |
| `status.csdnFilledAt` | `string \| null` | `null` | 最近一次填入 CSDN 编辑页时间 | `DockApp.tsx`、`DraftAgentPanel.tsx` | 迁移至 CSDN 落点投递状态 | 不可丢失阶段②时间 |
| `status.csdnFillSummary` | `string` | `''` | 填入 CSDN 结果摘要 | `DockApp.tsx` | 迁移至 CSDN 落点状态 | 无 |
| `status.csdnDraftVerifiedAt` | `string \| null` | `null` | CSDN 草稿箱核对时间 | `DockApp.tsx`、`DraftAgentPanel.tsx` | 迁移至 CSDN 落点核对状态 | 不可丢失阶段③核对时间 |
| `status.csdnDraftUrl` | `string \| null` | `null` | CSDN 草稿编辑页 URL（含 `articleId`） | `DockApp.tsx` | **高敏感回执字段**：必须原样保留并映射到 CSDN 落点回执 | 丢失将失去同卡重开与文章 ID 追溯依据 |
| `status.csdnVerifyMethod` | `'none' \| 'save-banner' \| 'reopen-check' \| 'manual'` | `'none'` | CSDN 草稿核对方式 | `DockApp.tsx`、`store.ts` | 原样保留（非法值兜底 `'none'`） | 需与 `csdnDraftVerifiedAt` 语义一致 |

### 2.2 `AgentSettings`（`agent-settings.json`）

类型定义位于 [src/shared/types.ts](../src/shared/types.ts#L94-L100)，默认值位于 `createDefaultSettings`（[src/main/store.ts](../src/main/store.ts#L67-L75)）。

| 字段路径 | TS 类型 | v1 默认值 | 业务语义 | 当前消费者 | 迁移映射建议与兼容风险 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `mode` | `'auto' \| 'llm' \| 'structured-local'` | `'auto'` | Agent 生成模式（自动降级 / 强制 LLM / 仅本地） | `agent.ts`、`SettingsPanel.tsx` | 原样沿用，独立文件存储不受 `ProjectDocument` 升级影响 |
| `provider` | `'openai-compatible' \| 'gemini'` | `'openai-compatible'` | 接口协议选择 | `agent.ts`、`SettingsPanel.tsx` | 原样沿用 |
| `baseUrl` | `string` | `'https://api.openai.com/v1'` | OpenAI 兼容接口根地址 | `agent.ts`、`SettingsPanel.tsx` | 原样沿用 |
| `apiKey` | `string` | `''` | 本地保存的 API Key | `agent.ts`、`SettingsPanel.tsx` | 原样沿用，迁移不得覆盖或清空用户已填 Key |
| `model` | `string` | `'gpt-4o-mini'` | 模型名称（Gemini 切换默认 `gemini-2.5-flash`） | `agent.ts`、`SettingsPanel.tsx` | 原样沿用 |

### 2.3 `ui-prefs.json`

读写逻辑位于 [src/main/index.ts](../src/main/index.ts#L129-L154)。

| 字段路径 | TS 类型 | v1 默认值 | 业务语义 | 当前消费者 | 迁移映射建议与兼容风险 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `theme` | `'light' \| 'dark'` | `'light'` | 窗口与 Dock 界面主题 | `index.ts` (`loadThemePref` / `saveThemePref` / `applyWindowTheme`)、`DockApp.tsx` | 原样沿用；第二批若在 `ui-prefs.json` 新增 `openPlatformCards` 等全局界面偏好，需做浅合并防止丢失 `theme` |

---

## 3. 迁移夹具清单（Migration Fixture Catalog）

> 以下 10 组夹具严格依据 `src/shared/types.ts`、`src/main/store.ts` 与 `demo-assets/sample-release-note.md` 构造，可直接用于第二批迁移函数的单元测试与集成回归测试。

### Fixture 01 (`FIX-01-empty-dir`)：全新空目录无存档
- **场景说明**：首次启动或指定全新 `--data-dir`，`workspace/` 下不存在 `project-workspace.json`、`agent-settings.json`、`ui-prefs.json`。
- **v1 输入状态**：磁盘无任何 JSON 文件。
- **预期迁移输出与测试断言要点**：
  - 自动初始化目标版本默认项目：`projectName === '默认发布项目'`、`material.images` 为 `[]`、多素材便签为空或无幽灵内容。
  - 默认平台卡片集合包含 `['xhs', 'csdn']`（或符合第二批默认工作台定义），双平台草稿为空，`xhs.topics` 默认含 `['独立开发', '效率工具']`。
  - `status.localFilePath` 指向当前 `projectFilePath`，`status.localSavedAt === null`（未触发多余写盘）。
  - `AgentSettings` 回退 `mode: 'auto'`、`theme` 回退 `'light'`。

### Fixture 02 (`FIX-02-standard-v1-full`)：标准 v1 双平台完整项目
- **场景说明**：包含 `demo-assets/sample-release-note.md` 内容、2 张示例图片、双平台已生成草稿及 1 条 `revisions` 快照的标准项目。
- **v1 JSON 示例片段**：
```json
{
  "version": 1,
  "projectName": "稿窗 v0.1.0 预览版发布说明",
  "material": {
    "title": "稿窗 v0.1.0 预览版发布说明",
    "sourcePath": "D:\\work\\demo-assets\\sample-release-note.md",
    "content": "# 稿窗 v0.1.0 预览版发布说明\n\n当前基于 Electron 45.5.0 构建，仅支持 Windows x64。",
    "importedAt": "2026-12-01 10:30:00",
    "images": [
      { "id": "img_a1b2c3d4e5f6", "name": "demo-shot-1.png", "path": "D:\\work\\demo-assets\\demo-shot-1.png", "sizeBytes": 124560, "width": 1280, "height": 800 },
      { "id": "img_f6e5d4c3b2a1", "name": "demo-shot-2.png", "path": "D:\\work\\demo-assets\\demo-shot-2.png", "sizeBytes": 98210, "width": 1280, "height": 800 }
    ]
  },
  "drafts": {
    "xhs": {
      "platform": "xhs",
      "title": "稿窗 v0.1.0 实测",
      "body": "双编辑页并行承载小红书与 CSDN，首版停在草稿不自动点击发布。",
      "topics": ["Electron", "效率工具", "独立开发"],
      "imageIds": ["img_a1b2c3d4e5f6", "img_f6e5d4c3b2a1"],
      "updatedAt": "2026-12-01T02:35:00.000Z",
      "generatedBy": "structured-local",
      "modelLabel": "本地结构化生成器（未连接外部大模型）"
    },
    "csdn": {
      "platform": "csdn",
      "title": "稿窗 v0.1.0 预览版发布说明",
      "body": "# 稿窗 v0.1.0 预览版发布说明\n\n```bash\nnpm run build\nnpm start\n```",
      "topics": ["Electron", "桌面应用", "效率工具"],
      "imageIds": ["img_a1b2c3d4e5f6", "img_f6e5d4c3b2a1"],
      "updatedAt": "2026-12-01T02:35:00.000Z",
      "generatedBy": "structured-local",
      "modelLabel": "本地结构化生成器（未连接外部大模型）"
    }
  },
  "revisions": [
    {
      "id": "rev_m1abc123",
      "createdAt": "2026-12-01 10:35:00",
      "reason": "生成双平台初稿（本地结构化）",
      "platform": "both",
      "xhs": { "platform": "xhs", "title": "稿窗 v0.1.0 实测", "body": "...", "topics": ["Electron"], "imageIds": ["img_a1b2c3d4e5f6"], "updatedAt": "2026-12-01T02:35:00.000Z", "generatedBy": "structured-local", "modelLabel": "本地结构化生成器（未连接外部大模型）" },
      "csdn": { "platform": "csdn", "title": "稿窗 v0.1.0 预览版发布说明", "body": "...", "topics": ["Electron"], "imageIds": ["img_a1b2c3d4e5f6"], "updatedAt": "2026-12-01T02:35:00.000Z", "generatedBy": "structured-local", "modelLabel": "本地结构化生成器（未连接外部大模型）" }
    }
  ],
  "status": {
    "localSavedAt": "2026-12-01 10:35:00",
    "localFilePath": "C:\\OldUser\\AppData\\Local\\GaoChuang\\workspace\\project-workspace.json",
    "xhsFilledAt": null, "xhsFillSummary": "", "xhsDraftVerifiedAt": null, "xhsDraftId": null, "xhsVerifyMethod": "none", "xhsBannerObserved": false, "xhsBannerText": "",
    "csdnFilledAt": null, "csdnFillSummary": "", "csdnDraftVerifiedAt": null, "csdnDraftUrl": null, "csdnVerifyMethod": "none"
  }
}
```
- **预期迁移输出与测试断言要点**：
  - `material.content` 与 2 张 `images`（含原 `id`）无损进入素材便签/图片池；`status.localFilePath` 更新为当前实例路径。
  - 两个平台草稿及其 `imageIds` 顺序、话题、来源标识、`revisions[0]` 均完整保留。
  - `xhs` 与 `csdn` 均出现在已打开平台卡片与任务落点映射中。

### Fixture 03 (`FIX-03-manual-draft-empty-material`)：仅手工编辑草稿但 `material` 为空
- **场景说明**：用户未导入发布说明与图片，直接在草稿面板手写了小红书或 CSDN 标题正文并保存。
- **v1 JSON 示例片段**：
```json
{
  "version": 1,
  "projectName": "默认发布项目",
  "material": { "title": "", "sourcePath": null, "content": "", "importedAt": null, "images": [] },
  "drafts": {
    "xhs": {
      "platform": "xhs",
      "title": "手写备忘标题",
      "body": "这是用户在没有导入素材时直接手写的正文内容。",
      "topics": ["独立开发"],
      "imageIds": [],
      "updatedAt": null,
      "generatedBy": "manual",
      "modelLabel": "手工编辑"
    },
    "csdn": {
      "platform": "csdn",
      "title": "",
      "body": "",
      "topics": [],
      "imageIds": [],
      "updatedAt": null,
      "generatedBy": "manual",
      "modelLabel": "手工编辑"
    }
  },
  "revisions": [],
  "status": { "localSavedAt": "2026-12-01 11:00:00", "localFilePath": "" }
}
```
- **预期迁移输出与测试断言要点**：
  - 断言手写 `xhs.title` 与 `xhs.body` **一字不丢**，`generatedBy === 'manual'`。
  - 断言不会因为 `material.content === ''` 而判定项目为空并重置草稿，也不会把草稿内容反向写入素材便签。

### Fixture 04 (`FIX-04-single-platform-only`)：单平台已生成、另一平台为空草稿
- **场景说明**：用户仅对 `csdn` 执行了生成与改写，`xhs` 保持初始空草稿状态。
- **v1 JSON 示例片段**：
```json
{
  "version": 1,
  "projectName": "CSDN 单篇教程",
  "material": { "title": "CLI 工具发布", "sourcePath": null, "content": "新增 --data-dir 参数支持。", "importedAt": "2026-12-01 12:00:00", "images": [] },
  "drafts": {
    "xhs": {
      "platform": "xhs",
      "title": "",
      "body": "",
      "topics": ["独立开发", "效率工具"],
      "imageIds": [],
      "updatedAt": null,
      "generatedBy": "manual",
      "modelLabel": "手工编辑"
    },
    "csdn": {
      "platform": "csdn",
      "title": "CLI 工具发布：新增 --data-dir 参数",
      "body": "# CLI 工具发布\n\n支持自定义数据目录。",
      "topics": ["命令行", "效率工具"],
      "imageIds": [],
      "updatedAt": "2026-12-01T04:05:00.000Z",
      "generatedBy": "llm",
      "modelLabel": "gpt-4o-mini"
    }
  },
  "revisions": [],
  "status": { "localSavedAt": "2026-12-01 12:05:00", "localFilePath": "" }
}
```
- **预期迁移输出与测试断言要点**：
  - `csdn` 任务的 `title`、`body`、`generatedBy: 'llm'`、`modelLabel: 'gpt-4o-mini'` 完整保留。
  - `xhs` 保留默认空草稿与默认话题 `['独立开发', '效率工具']`，不报错且不覆盖 `csdn`。

### Fixture 05 (`FIX-05-missing-image-files`)：图片路径失效且含/不含残留 `previewDataUrl`
- **场景说明**：`material.images` 中包含两张图：一张磁盘文件已删除且无 `previewDataUrl`；另一张磁盘文件已删除但旧存档意外残留了 `previewDataUrl`。
- **v1 JSON 示例片段**：
```json
{
  "version": 1,
  "projectName": "失效图片测试",
  "material": {
    "title": "图片失效测试",
    "sourcePath": null,
    "content": "测试图片路径失效时的迁移与加载。",
    "importedAt": null,
    "images": [
      {
        "id": "img_dead00000001",
        "name": "deleted-no-preview.png",
        "path": "D:\\not-exist\\deleted-no-preview.png",
        "sizeBytes": 4096
      },
      {
        "id": "img_dead00000002",
        "name": "deleted-with-preview.png",
        "path": "D:\\not-exist\\deleted-with-preview.png",
        "sizeBytes": 8192,
        "width": 360,
        "height": 200,
        "previewDataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
      }
    ]
  },
  "drafts": {
    "xhs": { "platform": "xhs", "title": "测试", "body": "正文", "topics": [], "imageIds": ["img_dead00000001", "img_dead00000002"], "updatedAt": null, "generatedBy": "manual", "modelLabel": "手工编辑" },
    "csdn": { "platform": "csdn", "title": "", "body": "", "topics": [], "imageIds": ["img_dead00000002"], "updatedAt": null, "generatedBy": "manual", "modelLabel": "手工编辑" }
  },
  "revisions": [],
  "status": { "localSavedAt": "2026-12-01 13:00:00", "localFilePath": "" }
}
```
- **预期迁移输出与测试断言要点**：
  - 两张图片条目及其 `id`、`name`、`path`、`sizeBytes` 必须保留，**不得因文件不存在而静默删除**。
  - `drafts.xhs.imageIds` 仍为 `['img_dead00000001', 'img_dead00000002']`，`drafts.csdn.imageIds` 仍为 `['img_dead00000002']`。
  - `img_dead00000001` 的 `previewDataUrl` 为 `undefined`；`img_dead00000002` 在内存中保留残留 `previewDataUrl`（再次写盘时按规则剥离）。

### Fixture 06 (`FIX-06-receipts-and-xhs-banner`)：携带真实平台草稿箱核对回执与小红书停维横幅状态
- **场景说明**：已完成双平台填入、草稿箱重开核对回执记录，且观测到小红书桌面版停维提示横幅。
- **v1 JSON 示例片段**：
```json
{
  "version": 1,
  "projectName": "已核对项目",
  "material": { "title": "v0.1.0", "sourcePath": null, "content": "完整发布说明内容不少于十个字。", "importedAt": "2026-12-01 14:00:00", "images": [] },
  "drafts": {
    "xhs": { "platform": "xhs", "title": "稿窗实测", "body": "正文", "topics": ["效率工具"], "imageIds": [], "updatedAt": "2026-12-01T06:00:00.000Z", "generatedBy": "structured-local", "modelLabel": "本地结构化生成器（未连接外部大模型）" },
    "csdn": { "platform": "csdn", "title": "稿窗实测教程", "body": "# 稿窗实测", "topics": ["效率工具"], "imageIds": [], "updatedAt": "2026-12-01T06:00:00.000Z", "generatedBy": "structured-local", "modelLabel": "本地结构化生成器（未连接外部大模型）" }
  },
  "revisions": [],
  "status": {
    "localSavedAt": "2026-12-01 14:10:00",
    "localFilePath": "",
    "xhsFilledAt": "2026-12-01 14:05:00",
    "xhsFillSummary": "已填入小红书标题、正文与 1 个话题",
    "xhsDraftVerifiedAt": "2026-12-01 14:08:00",
    "xhsDraftId": "xhs_draft_6749a001",
    "xhsVerifyMethod": "indexeddb-receipt",
    "xhsBannerObserved": true,
    "xhsBannerText": "桌面版发布能力已停止维护，请使用网页端或移动端",
    "csdnFilledAt": "2026-12-01 14:06:00",
    "csdnFillSummary": "已填入 CSDN 标题与 Markdown 正文",
    "csdnDraftVerifiedAt": "2026-12-01 14:09:00",
    "csdnDraftUrl": "https://editor.csdn.net/md?articleId=144123456",
    "csdnVerifyMethod": "reopen-check"
  }
}
```
- **预期迁移输出与测试断言要点**：
  - `xhsDraftId === 'xhs_draft_6749a001'`、`xhsVerifyMethod === 'indexeddb-receipt'`、`xhsBannerObserved === true`、`xhsBannerText` 原样保留。
  - `csdnDraftUrl === 'https://editor.csdn.net/md?articleId=144123456'`、`csdnVerifyMethod === 'reopen-check'`、`csdnDraftVerifiedAt`、`csdnFilledAt`、`xhsFilledAt` 全部原样保留。

### Fixture 07 (`FIX-07-revisions-25-boundary`)：`revisions` 达到或超过 25 条上限边界
- **场景说明**：测试恰好 25 条以及外部构造 27 条历史快照的输入；并在迁移后若触发一次新保存时的截断行为。
- **v1 JSON 示例片段**：
```json
{
  "version": 1,
  "projectName": "版本上限边界",
  "material": { "title": "边界测试", "sourcePath": null, "content": "测试 revisions 上限 25 条。", "importedAt": null, "images": [] },
  "drafts": {
    "xhs": { "platform": "xhs", "title": "当前版本", "body": "最新正文", "topics": [], "imageIds": [], "updatedAt": null, "generatedBy": "manual", "modelLabel": "手工编辑" },
    "csdn": { "platform": "csdn", "title": "当前版本", "body": "最新正文", "topics": [], "imageIds": [], "updatedAt": null, "generatedBy": "manual", "modelLabel": "手工编辑" }
  },
  "revisions": [
    { "id": "rev_27", "createdAt": "2026-12-01 15:27:00", "reason": "第27次保存", "platform": "both", "xhs": { "platform": "xhs", "title": "v27", "body": "b27", "topics": [], "imageIds": [], "updatedAt": null, "generatedBy": "manual", "modelLabel": "手工编辑" }, "csdn": { "platform": "csdn", "title": "v27", "body": "b27", "topics": [], "imageIds": [], "updatedAt": null, "generatedBy": "manual", "modelLabel": "手工编辑" } }
    /* ... 共 25 条或 27 条，按最新在前排列至 rev_01 */
  ],
  "status": { "localSavedAt": "2026-12-01 15:27:00", "localFilePath": "" }
}
```
- **预期迁移输出与测试断言要点**：
  - 读盘迁移阶段：25 条全部保留且顺序不变（`rev_27` 在首）；若输入含 27 条，读盘迁移不丢失或按统一上限策略处理（若截断须保留最新的前 25 条）。
  - 迁移后带 `revisionReason` 再次调用 `saveProject`：新快照插入 `revisions[0]`，总长度严格 `<= 25`，最旧一条被淘汰。

### Fixture 08 (`FIX-08-partial-fields-degraded`)：局部字段缺失或旧格式退化
- **场景说明**：手改或早期原型遗留的残缺 JSON：缺少顶层 `version`、缺少 `status` 多个子字段、`drafts.xhs.topics` 退化为逗号分隔字符串或 `null`、`revisions` 为 `null`、`material.images` 缺失。
- **v1 JSON 示例片段**：
```json
{
  "projectName": "早期残缺存档",
  "material": {
    "title": "残缺标题",
    "content": "只有正文没有 sourcePath 和 images 字段的旧存档。"
  },
  "drafts": {
    "xhs": {
      "title": "旧版标题",
      "body": "旧版正文",
      "topics": "效率工具,独立开发"
    }
  },
  "revisions": null,
  "status": {
    "localSavedAt": "2026-11-20 09:00:00",
    "xhsDraftId": "legacy_id_1"
  }
}
```
- **预期迁移输出与测试断言要点**：
  - 缺 `version` 且结构符合 v1 时应被识别并迁移，不触发空白重置。
  - `material.sourcePath === null`、`material.images === []`、`drafts.xhs.platform === 'xhs'`、`drafts.csdn` 补全为默认空草稿、`revisions === []`。
  - `drafts.xhs.topics` 必须被归一化为字符串数组（如 `[]` 或拆分后的 `['效率工具', '独立开发']`），不可保留非数组导致渲染器 `.map` 崩溃。
  - `status.xhsDraftId === 'legacy_id_1'` 保留，其余缺失 `status` 子字段补全默认值（`xhsVerifyMethod: 'none'`、`xhsBannerObserved: false` 等）。

### Fixture 09 (`FIX-09-corrupted-or-future-version`)：损坏 JSON、非对象根节点或更高未知版本号防覆盖保护
- **场景说明**：包含三种高危输入子集：
  - `9a`：语法损坏的 JSON 文本（如 `{"version": 1, "projectName": "截断`）。
  - `9b`：合法 JSON 但根节点非普通对象（如 `[]`、`null`、`"hello"`、`123`）。
  - `9c`：未知高版本文档（`{"version": 99, "projectName": "未来版本", "futureField": {"keep": true}}`）。
- **v1/异常 JSON 示例片段**：
```json
{
  "version": 99,
  "projectName": "未来版本项目",
  "futureTasks": [{ "id": "task_1", "platform": "wechat_mp" }]
}
```
- **预期迁移输出与测试断言要点**：
  - `9a` / `9b`：迁移/加载前将原文件备份为带时间戳的 `.corrupt.<ts>.bak`（或 `.bak`），再返回默认空项目，**禁止静默覆盖原损坏文件**。
  - `9c`（`version: 99`）：**严禁按 v1 结构合并或覆写磁盘文件**；应返回只读告警/版本不兼容错误，原文件字节级保持不变，保护未来版本数据不被降级破坏。

### Fixture 10 (`FIX-10-nine-images-unicode-paths-xhs-over20`)：9 张图片上限 + 中文/空格路径 + 超 20 字小红书标题边界
- **场景说明**：`material.images` 达到 9 张上限，路径含中文目录、空格与括号；`drafts.xhs.title` 为 23 个 Unicode 字符（含 1 个 emoji 与 1 个换行符，超过 20 字单行上限，如用户手工输入或旧数据遗留）。
- **v1 JSON 示例片段**：
```json
{
  "version": 1,
  "projectName": "极限边界测试项目",
  "material": {
    "title": "多图与中文路径测试",
    "sourcePath": "D:\\我的文档\\稿窗 测试 (2026)\\发布说明 v1.0.md",
    "content": "测试 9 张配图上限、中文空格路径与超 20 字小红书标题。",
    "importedAt": "2026-12-01 18:00:00",
    "images": [
      { "id": "img_01", "name": "截图 01（总览）.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 01（总览）.png", "sizeBytes": 10240 },
      { "id": "img_02", "name": "截图 02.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 02.png", "sizeBytes": 10240 },
      { "id": "img_03", "name": "截图 03.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 03.png", "sizeBytes": 10240 },
      { "id": "img_04", "name": "截图 04.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 04.png", "sizeBytes": 10240 },
      { "id": "img_05", "name": "截图 05.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 05.png", "sizeBytes": 10240 },
      { "id": "img_06", "name": "截图 06.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 06.png", "sizeBytes": 10240 },
      { "id": "img_07", "name": "截图 07.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 07.png", "sizeBytes": 10240 },
      { "id": "img_08", "name": "截图 08.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 08.png", "sizeBytes": 10240 },
      { "id": "img_09", "name": "截图 09.png", "path": "D:\\我的文档\\稿窗 测试 (2026)\\截图 09.png", "sizeBytes": 10240 }
    ]
  },
  "drafts": {
    "xhs": {
      "platform": "xhs",
      "title": "这是一个超过二十个字的小红书测试标题🚀\n第二行",
      "body": "正文完整。",
      "topics": ["效率工具"],
      "imageIds": ["img_01", "img_02", "img_03", "img_04", "img_05", "img_06", "img_07", "img_08", "img_09"],
      "updatedAt": null,
      "generatedBy": "manual",
      "modelLabel": "手工编辑"
    },
    "csdn": {
      "platform": "csdn",
      "title": "正常 CSDN 长标题不受 20 字限制",
      "body": "# 正文",
      "topics": [],
      "imageIds": ["img_01"],
      "updatedAt": null,
      "generatedBy": "manual",
      "modelLabel": "手工编辑"
    }
  },
  "revisions": [],
  "status": { "localSavedAt": "2026-12-01 18:00:00", "localFilePath": "" }
}
```
- **预期迁移输出与测试断言要点**：
  - 9 张图片及中文/空格/括号 `path` 与 `name` 原样保留，不做 URL 编码或截断。
  - `xhs.title` **原样保留**（不自动截断或删除 `\n`），迁移后在 UI 校验层通过 `validateXhsDraft` 标红拦截填入，由用户决定如何精简。

---

## 4. 迁移不变量与风险清单

1. **迁移幂等性（Idempotency）**：
   - 对同一份合法 v1 存档多次执行迁移，或对已迁移为 v2 的存档再次经过加载管道，输出的业务数据（除运行期回填的 `status.localFilePath` 与图片 `previewDataUrl` 缓存外）必须完全一致；禁止重复生成额外的默认便签、重复追加 `revisions` 或重复改写 `updatedAt`。
2. **不丢用户手写稿件与历史版本**：
   - 当 `material` 为空但 `drafts.*.title/body` 非空时（`FIX-03`），迁移必须完整保留手写稿件。
   - 迁移不得自动截断超 20 字的小红书标题（`FIX-10`），也不得丢弃 `revisions`（`FIX-07`）及图片失效时的 `ImageAsset` 记录与 `imageIds` 绑定（`FIX-05`）。
3. **不破坏旧回执与观测字段**：
   - `xhsDraftId`、`xhsVerifyMethod`、`xhsDraftVerifiedAt`、`xhsFilledAt`、`xhsBannerObserved`、`xhsBannerText`、`csdnDraftUrl`、`csdnVerifyMethod`、`csdnDraftVerifiedAt`、`csdnFilledAt`、`localSavedAt` 必须精确映射到第二批对应落点状态，严禁在迁移时被重置为 `null`/`none`/`false`。
4. **损坏文件与未知高版本防覆盖保护（当前 v1 缺口）**：
   - 当前 `LocalStore.loadProject()`（[store.ts](../src/main/store.ts#L137-L167)）在 `JSON.parse` 失败或合并异常时静默返回默认项目，且未检查根节点类型与 `version` 上界，后续保存会直接覆写原文件。
   - 第二批迁移必须引入：**先备份再降级**（对损坏 JSON 或非对象根节点自动备份为 `.bak` 后再初始化默认项目），以及**高版本只读保护**（遇到 `version > 当前支持版本` 时拒绝迁移与覆盖写入，明确提示用户）。
5. **局部类型退化容错（当前 v1 缺口）**：
   - 当前 `loadProject()` 仅对顶层、`material`、`drafts.xhs/csdn`、`status` 做浅合并，未校验 `material.images`、`drafts.*.topics`、`drafts.*.imageIds` 是否为数组。第二批反序列化/迁移层必须对所有数组字段执行 `Array.isArray` 守卫（`FIX-08`），防止渲染器 `.map` 崩溃或整份存档被 `catch` 吞没。
6. **时间戳与路径格式兼容性**：
   - `importedAt`、`updatedAt`、`localSavedAt`、`createdAt` 在 v1 历史数据中同时存在本地时间（`YYYY-MM-DD HH:mm:ss`）与 ISO 8601（`...Z`）两种格式；迁移器应按不透明字符串保留或兼容解析，不可因格式校验失败丢弃时间戳。
   - `--data-dir <dir>` 派生 `workspaceStoreDir` 时取 `path.dirname(dataDirOverride)`（[index.ts](../src/main/index.ts#L100-L102)），迁移测试夹具若通过 `--data-dir` 隔离目录，需注意 `project-workspace.json` 实际位于 `<data-dir-parent>/workspace/` 下。
