# 稿窗第二批生产迁移用例清单与人工回归步骤

> **适用范围**：稿窗第二批 `v1 -> v2` 生产存档迁移、状态持久化保护，以及 Windows 11 桌面端「底部 AI 面板 / 左栏 / 跨视图便签拖放」人工回归验收。  
> **依据文档与源码**：  
> - 共享契约：[creator-contract.ts](../src/shared/creator-contract.ts)、[creator-contract.md](./creator-contract.md)  
> - 纯函数迁移器：[project-migration.ts](../src/shared/project-migration.ts)  
> - 旧版盘点与 `FIX-01`~`FIX-10` 夹具定义：[antigravity-cli-notes.md](./antigravity-cli-notes.md)  
> - 第一批交接与实机记录：[handoff-antigravity.md](./handoff-antigravity.md)、[handoff-freebuff.md](./handoff-freebuff.md)  
> - 第一批合成夹具：[project-legacy.json](../tests/fixtures/creator/project-legacy.json)、[load-legacy-project.mjs](../tests/fixtures/creator/load-legacy-project.mjs)

---

## 一、生产迁移用例矩阵

本矩阵严格区分**真实 `version: 1`（及 `v2` / 异常高版本）生产迁移用例**（`MIG-01` ~ `MIG-15`，共 16 条）与**第一批合成 `schemaVersion: 0` 夹具兼容用例**（`LEG-01` ~ `LEG-02`，共 2 条），合计 **18 条**。

### 1.1 真实 `version: 1` 生产迁移与保护用例（16 条）

| 用例 ID | 覆盖主题 | 输入前提 | 操作 | 预期结果 | 核验方法 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `MIG-01` | `FIX-01-empty-dir` 全新空目录无存档 | 指定全新 `--data-dir`，`workspace/` 下无 `project-workspace.json`（`raw === undefined`） | 调用 `migrateProjectDocument(undefined, projectFilePath)` 或冷启动加载 | 返回 `ok: true`、`migratedFromVersion: null`、`readOnlyFutureVersion: false`；`projectName === '默认发布项目'`、`notes` 为 `[]`、`openPlatforms` 为 `['xhs', 'csdn']`、`xhs.topics` 为 `['独立开发', '效率工具']`、`status.localFilePath === projectFilePath`、`status.localSavedAt === null`，且不触发多余写盘 | 单元测试断言返回结构与 `deepStrictEqual(createDefaultProjectV2(...))`；检查磁盘确认未生成空项目文件 |
| `MIG-02` | `FIX-02-standard-v1-full` 标准 v1 双平台完整项目 | 合法 `version: 1` 项目，含非空 `material`（标题/正文/2 张图片）、双平台草稿、`revisions[0]` 与旧机 `status.localFilePath` | 执行 `migrateProjectDocument(raw, currentFilePath)` | `ok: true`、`migratedFromVersion: 1`、`document.version === 2`；生成 `note_legacy_release`（`kind: 'text'`、`placement: { kind: 'tray' }`）及 2 条 `note_img_<asset.id>`（`kind: 'image'`）；双平台 `drafts`、`imageIds` 顺序、`revisions[0]` 原样保留；`status.localFilePath` 更新为 `currentFilePath` | 断言 `notes.length === 3` 与 ID 稳定性；比对 `drafts.xhs/csdn`、`material.images[].id` 与 `revisions[0]` 字段级一致 |
| `MIG-03` | `FIX-03-manual-draft-empty-material` 仅手写草稿且 `material` 为空 | `version: 1`，`material.title === ''`、`material.content === ''`、`material.images === []`，`drafts.xhs` 含手写标题/正文（`generatedBy: 'manual'`、`updatedAt: null`） | 执行 `migrateProjectDocument(raw, projectFilePath)` | `drafts.xhs.title` 与 `drafts.xhs.body` 一字不丢、`generatedBy === 'manual'`；`notes` 保持 `[]`，严禁用草稿反向伪造素材便签 | 断言 `document.notes.length === 0` 且 `document.drafts.xhs` 与输入逐字段相等 |
| `MIG-04` | `FIX-04-single-platform-only` 单平台已生成、另一平台为空 | `version: 1`，`drafts.csdn` 为 `generatedBy: 'llm'`、`modelLabel: 'gpt-4o-mini'`，`drafts.xhs` 为初始空草稿 | 执行 `migrateProjectDocument(raw, projectFilePath)` | `csdn` 标题/正文/`generatedBy`/`modelLabel` 完整保留；`xhs` 保留默认空草稿与 `topics: ['独立开发', '效率工具']`，不覆盖 `csdn` | 断言 `drafts.csdn.generatedBy === 'llm'` 且 `drafts.xhs` 保持空草稿默认值 |
| `MIG-05` | `FIX-05-missing-image-files` 失效图片路径与残留 `previewDataUrl` | `version: 1`，`material.images` 含 2 张磁盘不存在的图片：图 1 无 `previewDataUrl`，图 2 残留合法 `data:image/png;base64,...`；`drafts.*.imageIds` 引用这两张图 | 先执行 `migrateProjectDocument(raw, projectFilePath)`，再执行 `prepareProjectForSave(doc, projectFilePath)` | 迁移后 2 张 `ImageAsset` 及 `id`/`name`/`path`/`sizeBytes` 全部保留，生成 `note_img_img_dead00000001` 与 `note_img_img_dead00000002`；`drafts.xhs.imageIds` 与 `drafts.csdn.imageIds` 顺序不变；图 2 内存中保留 `previewDataUrl`，但 `prepareProjectForSave().serializable` 已剥离 `previewDataUrl` | 断言 `serializable.material.images[1].previewDataUrl === undefined` 且原 `id` 与 `imageIds` 绑定完整 |
| `MIG-06` | `FIX-06-receipts-and-xhs-banner` 草稿箱回执与停维横幅保留 | `version: 1`，`status` 含 `xhsFilledAt`、`xhsDraftVerifiedAt`、`xhsDraftId`、`xhsVerifyMethod: 'indexeddb-receipt'`、`xhsBannerObserved: true`、`xhsBannerText`、`csdnFilledAt`、`csdnDraftVerifiedAt`、`csdnDraftUrl`、`csdnVerifyMethod: 'reopen-check'` | 执行 `migrateProjectDocument(raw, projectFilePath)` | 上述 10+ 项阶段②/③回执及停维横幅状态逐字段原样保留，不被重置为 `null`/`'none'`/`false`；仅 `localFilePath` 刷新为当前路径 | 逐字段断言 `status.xhsDraftId`、`status.xhsVerifyMethod`、`status.xhsBannerObserved`、`status.csdnDraftUrl`、`status.csdnVerifyMethod` 等与输入完全一致 |
| `MIG-07` | `FIX-07-revisions-25-boundary` `revisions` 25/27 条上限边界 | `version: 1`，`revisions` 含 25 条（或外部构造 27 条）快照，最新在前 | 执行 `migrateProjectDocument`，随后调用 `prepareProjectForSave(doc, path, '新保存', 'both')` | 读盘迁移保留输入快照顺序；带非空 `revisionReason` 调用 `prepareProjectForSave` 后，新快照插入 `revisions[0]`，总长度严格裁剪至 `<= 25`（`MAX_PROJECT_REVISIONS`），最旧条目被淘汰 | 断言 `saved.project.revisions.length === 25` 且 `saved.project.revisions[0].reason === '新保存'` |
| `MIG-08` | `FIX-08-partial-fields-degraded` 局部字段缺失与旧格式退化 | 缺失顶层 `version`（但含 `projectName`/`material`/`drafts`/`status`），`topics` 为 `"效率工具,独立开发"` 字符串，`revisions: null`，缺失 `material.images` / `sourcePath` / `drafts.csdn` | 执行 `migrateProjectDocument(raw, projectFilePath)` | 识别为 `migratedFromVersion: 1` 并附带缺 `version` 与 `topics`/`revisions` 归一化告警；`drafts.xhs.topics` 归一为 `['效率工具', '独立开发']`；`drafts.csdn` 补全空草稿；`material.images` 与 `revisions` 归一为 `[]`；`status.xhsDraftId` 保留且缺失子字段补默认值 | 断言 `Array.isArray(doc.drafts.xhs.topics)`、`doc.warnings.length >= 2`、`doc.status.xhsDraftId === 'legacy_id_1'`、`doc.status.xhsVerifyMethod === 'none'` |
| `MIG-09a` | `FIX-09a/b` 损坏 JSON 或非对象根节点保护 | 输入为截断 JSON 文本（持久化层解析失败）或非对象根节点（`null`、`[]`、`"str"`、`123`、`version: 0`、无有效结构键） | 调用 `migrateProjectDocument`（及持久化加载入口） | 返回 `ok: false`、`needsCorruptBackup: true`、`readOnlyFutureVersion: false` 与默认 `ProjectDocumentV2`；持久化层必须在初始化默认项目前将原文件备份为 `project-workspace.corrupt.<ts>.bak` | 断言 `result.ok === false && result.needsCorruptBackup === true`；集成测试验证磁盘存在 `.corrupt.*.bak` 且内容与原损坏文件字节一致 |
| `MIG-09b` | `FIX-09c` `version > 2` 未知高版本只读保护 | 输入 `{"version": 99, "projectName": "未来版本", "futureTasks": [...]}` | 调用 `migrateProjectDocument(raw, projectFilePath)`，并尝试触发保存/加载流程 | 返回 `ok: false`、`migratedFromVersion: 99`、`readOnlyFutureVersion: true`，`warnings` 明确提示高版本只读保护；主进程拒绝覆写磁盘原文件 | 断言 `readOnlyFutureVersion === true`；加载前后对比磁盘原文件字节哈希（SHA-256）100% 不变 |
| `MIG-10` | `FIX-10` 9 张图片 + 中文空格路径 + 超 20 字换行标题 | `version: 1`，`material.images` 含 9 张中文/空格/括号路径图片，`drafts.xhs.title` 为 23 个 Unicode 字符且含 emoji 与 `\n` 换行 | 执行 `migrateProjectDocument(raw, projectFilePath)` | 9 张图片及中文/空格/括号 `path`/`name` 原样保留不做编码或截断；`drafts.xhs.title` **原样保留**（不截断超 20 字，不剥离 `\n`），交由 UI 层 `validateXhsDraft` 标红提示 | 断言 `doc.material.images.length === 9`、`doc.drafts.xhs.title === raw.drafts.xhs.title`（含 `\n` 与完整字符数） |
| `MIG-11` | `v2` 幂等重读与缺失 `notes` 防御 | 已迁移的 `ProjectDocumentV2`（正常含 `notes`，以及异常缺失 `notes` 数组的退化 v2） | 对 `migrate(v1).document` 再次执行 `migrateProjectDocument(v2Doc, projectFilePath)`；另对无 `notes` 的 v2 执行迁移 | 正常 v2：`ok: true`、`migratedFromVersion: null`、`warnings: []`，输出与输入业务字段深度相等，不重复生成便签或追加 `revisions`；缺失 `notes` 的 v2：发出告警并按 `material` 回填便签 | `assert.deepStrictEqual(migrate(migrate(v1).document).document, migrate(v1).document)` |
| `MIG-12` | 便签画布坐标与多目标绑定分离（绑定不移动便签） | `v2` 便签：一则在画布 `(320, 180)`，一则带旧原型 `placement: { kind: 'platform-card', platformId: 'xhs' }`；另对画布便签执行 `applyNotePlatformBind` / `applyNotePlatformUnbind` | 执行 `migrateProjectDocument`、`applyNotePlatformBind(doc, noteId, 'csdn')`、`applyNotePlatformUnbind(doc, noteId, 'csdn')` | 绑定/解绑平台仅幂等增删 `boundPlatformIds`，**`placement` 与 `canvasPosition` 保持 `(320, 180)` 纹丝不动**；旧 `placement.kind === 'platform-card'` 迁移后归入 `boundPlatformIds: ['xhs']` 且 `placement` 归一为 `tray`（或保留既有 `canvasPosition`） | 断言绑定前后 `note.canvasPosition` 与 `note.placement` 深度相等、`boundPlatformIds` 无重复 |
| `MIG-13` | 旧原型 `snippet -> text` 与四类归一化 | `v2` `notes[]` 中分别包含 `kind: 'snippet'`、`'text'`、`'link'`（带 `url`）、`'image'`（带 `imageAssetId`）、`'video'` 及未知 `'audio'` | 执行 `migrateProjectDocument` 与 `normalizeMaterialNoteKind` | `'snippet'` 与未知值均归一为 `'text'`；`'text' \| 'link' \| 'image' \| 'video'` 原样保留；`'link'` 保留 `url` 字段 | 断言 `notes.map(n => n.kind)` 为 `['text', 'text', 'link', 'image', 'video', 'text']` 且 `link.url` 保留 |
| `MIG-14` | 原子替换与 `.v1.bak` / `.corrupt.<ts>.bak` 备份保护 | 磁盘存在有效 `v1` 存档（或损坏 JSON），持久化层执行迁移写盘或损坏降级 | 触发持久化层 `ProjectDiskStore`（[project-disk-store.ts](../src/main/project-disk-store.ts)）`loadProjectWithMeta` / `saveProject`（基于 `prepareProjectForSave` 产出的 `serializable`） | 首次从 `v1` 升级写盘前先保留原文件为 `project-workspace.v1.bak`（损坏文件先备份为 `project-workspace.corrupt.<ts>.bak`）；写盘采用同目录临时文件 `fsync` + `rename` 原子替换，防止半写入截断；写盘内容不含 `previewDataUrl` | 检查目录中存在对应 `.v1.bak` / `.corrupt.<ts>.bak` 备份文件，目标文件可被重新 `JSON.parse` 且无 `.tmp.*` 临时残留文件 |
| `MIG-15` | 按平台版本预览与恢复前自动保存当前稿 | `v2` 项目含至少 1 条 `revisions` 快照，且当前 `drafts.xhs` 与 `drafts.csdn` 均有未保存修改 | 分别调用 `restoreRevisionForPlatform(doc, revId, 'xhs')`、`restoreRevisionForPlatform(doc, revId, 'both')` 与无效 `revId` | 单平台恢复（`'xhs'`）：先生成 `rev_pre_restore_*` 快照（`reason` 含 `恢复前自动保存当前稿（小红书）`）并插至 `revisions[0]`（上限 25），仅覆盖 `drafts.xhs`，`drafts.csdn` 原样不变；`'both'` 同步恢复双平台并先存快照；无效 `revId` 返回 `{ ok: false }` 且不改动 `doc` | 断言 `revisions[0].id.startsWith('rev_pre_restore_')`、`revisions[0].xhs` 等于恢复前手稿、`drafts.csdn` 未变 |

---

### 1.2 第一批合成 `schemaVersion: 0` 夹具兼容边界与断言（2 条）

> **边界说明**：[project-legacy.json](../tests/fixtures/creator/project-legacy.json) 是第一批测试为回归合成的 `schemaVersion: 0` 虚构夹具（不含真实账号/产品），与真实生产 `version: 1` 存档存在结构差异（用 `schemaVersion: 0` 替代 `version: 1`、图片用相对 `file` + `bytes` 替代绝对 `path` + `sizeBytes`、手稿缺 `modelLabel`、状态缺 `xhsVerifyMethod`/`csdnVerifyMethod`/`csdnDraftUrl`）。

| 用例 ID | 覆盖主题 | 输入前提 | 操作 | 预期结果 | 核验方法 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `LEG-01` | `project-legacy.json` 直接迁移至 `v2` | 读取 [project-legacy.json](../tests/fixtures/creator/project-legacy.json) 原始 JSON，`baseDir` 设为 `tests/fixtures/creator` | 调用 `migrateProjectDocument(raw, projectFilePath, { baseDir })` | `ok: true`、`migratedFromVersion: 0`、`document.version === 2`、带 `schemaVersion: 0` 兼容告警；`material.images` 2 张图片相对 `file` 解析为基于 `baseDir` 的路径且 `bytes -> sizeBytes` 等于 `70`；生成 `note_legacy_release` 与 2 张 `note_img_*`；双平台独立手稿（含补全 `modelLabel: '手工编辑'`）、2 条 `revisions`（`['csdn', 'both']`）与 `xhsDraftId: 'fixture-xhs-draft-001'`、`xhsBannerObserved: true`、`csdnFilledAt: null` 全部保留 | 运行测试断言 `migratedFromVersion === 0`、`notes.length === 3`、`drafts.xhs.title !== drafts.csdn.title`、`revisions.map(r => r.platform)` 为 `['csdn', 'both']`、`status.xhsVerifyMethod === 'none'` |
| `LEG-02` | `load-legacy-project.mjs` 投影器与夹具形状守卫边界 | 夹具目录含 `assets/legacy-release-note.md` 与两张 70 字节 1×1 PNG；`project-legacy.json` 保持 `schemaVersion: 0` 且无 `version` | 调用 [load-legacy-project.mjs](../tests/fixtures/creator/load-legacy-project.mjs) 的 `loadLegacyProject()`，再将结果传入 `migrateProjectDocument` | `loadLegacyProject()` 严格校验 `schemaVersion === 0 && version === undefined` 及 PNG 文件存在且 `stat.size === 70`，投影为 `version: 1` 对象；再经 `migrateProjectDocument` 升级为 `v2` 后，业务字段与 `LEG-01` 直接迁移结果一致（仅 `migratedFromVersion` 为 `1` 且无 `v0` 告警） | 断言夹具形状守卫在 `version` 被人为添加时抛错，且两路径产出的 `document.drafts`/`material.images`/`status` 一致 |

---

## 二、底部 / 左栏 / 跨视图拖拽原型人工回归步骤（Windows 11 桌面端）

> **前置条件**：
> - 在**已解锁的交互式 Windows 11 桌面**执行（锁屏下 OS 级 `SetCursorPos`/物理鼠标/IME 无法生效）。
> - 测试全程**严禁点击任何平台真实「发布」按钮**；若当前为未登录隔离环境，官方页面将停留在登录页，仍可完整验证零写入与 UI/拖拽行为。

| 步骤 ID | 回归项 | 可复现操作步骤 | 预期结果与通过标准 |
| :--- | :--- | :--- | :--- |
| `REG-01` | 独立 `--data-dir` 启动 | 在 PowerShell 执行：<br>`npm.cmd start -- --data-dir "$env:LOCALAPPDATA\GaoChuang-dev\regression\userdata"`<br>观察窗口启动与 `<parent>\workspace\` 目录生成。 | 应用正常启动，加载小红书与 CSDN 双平台卡片；`workspace/` 下按需生成独立配置/存档，不污染默认 `%LOCALAPPDATA%\GaoChuang` 生产数据。 |
| `REG-02` | 150% DPI 与窄窗底部 AI 面板 | 1. 将 Windows 11 显示缩放设为 **150%**。<br>2. 按 `Ctrl+J` 或点击底部正中 AI 胶囊展开面板，确认 `compact` 布局不遮挡全部双卡。<br>3. 保持 AI 面板打开，拖动其中一张平台卡片边缘缩放并拖动位置。<br>4. 将主窗口缩窄至接近最小尺寸（约 `766×573`，不小于 `720×540`），再次展开 AI 面板。 | AI 面板始终清晰叠放于双卡上方（非模态 `aria-modal="false"`）；打开期间卡片缩放与拖动不卡顿、不丢帧；窄窗下输入框、平台选择、提交与关闭按钮完整可见，无裁切或重叠。 |
| `REG-03` | 底部输入 → 只选单平台（含折叠/移出视野卡片）→ 左侧审稿与未选平台零改动 | 1. 在左栏/草稿区先为 XHS 与 CSDN 各写入一段可区分的既有手稿。<br>2. 在画布上折叠其中一张卡片（如将 XHS 折叠为 54×54 Logo 块，或将其拖出画布当前视野）。<br>3. 打开底部 AI 面板，确认折叠/移出视野的卡片仍在可选列表（标示「已折叠」且可选）。<br>4. 仅勾选该单个平台 + 勾选 1 条素材便签，输入创作指令并提交。 | 仅所选平台的左栏草稿槽位收到新生成结果并可审稿；**未选平台草稿的标题、正文、话题与配图绑定保持零改动**；折叠卡片不会从可选列表或绑定关系中丢失。 |
| `REG-04` | 生成中手动编辑冲突候选接受/拒绝 | 1. 在底部 AI 面板选择平台并提交生成（需有网络模型或耗时模拟，使状态停留在 `running`）。<br>2. 在结果返回前，立即切换到左栏对应平台编辑框手动修改正文。<br>3. 等待 AI 结果返回。<br>4. 先测试一次点击「保留当前手稿」，再复现一次点击「采纳 AI 候选稿（先自动备份手稿）」。 | AI 返回时**绝不静默覆盖**刚手写的正文，编辑栏顶部弹出冲突提示条；点「保留当前手稿」保留手稿并清除候选；点「采纳 AI 候选稿（先自动备份手稿）」先在版本历史生成快照再应用 AI 稿。 |
| `REG-05` | 取消与重试 | 1. 提交生成后，在 `running` 状态点击单平台「取消」（或全局取消）。<br>2. 模拟单平台失败（如 `mode: 'llm'` 下清空/填错 API Key 或断网后触发生成），观察失败态后恢复有效配置并点击该平台「仅重试」。 | 取消后状态变为 `aborted`，既有草稿不被清空；失败时保留原草稿并展示可读错误与重试按钮；点击单平台重试后仅更新该平台结果，不影响另一平台。 |
| `REG-06` | 真实素材 ID 便签拖至空白画布与叠放顶层卡片（及重启持久化） | 1. 展开左栏素材便签托盘，按住一条带真实素材 ID 的便签向右拖出（超过 4px 阈值）至**右侧空白画布**，观察绿色准星与坐标徽标后松手。<br>2. 拖拽画布平移/缩放，确认便签随画布联动。<br>3. 拖动两张平台卡片形成重叠区域，再将该画布便签（或另一条便签）拖至**重叠公共区域**并松手；随后点击下层卡片置顶翻牌，在同一点再拖放一次。<br>4. 关闭应用并以同一 `--data-dir` 重新启动。 | 1. 拖至空白画布输出 `{ canvasX, canvasY }`（无 `platformId`），并在画布渲染便签卡片。<br>2. 拖至重叠卡片仅高亮并输出**顶层 `zOrder` 卡片**的 `{ platformId }`（含「不写入官方页」提示），翻牌后同一点切换命中平台；**已有画布便签绑定平台后，其画布坐标 `canvasX`/`canvasY` 不发生移动**。<br>3. 重启后画布便签坐标与 `boundPlatformIds` 完整保留。 |
| `REG-07` | `Escape` / 失焦 `Alt+Tab` / 拖出窗口恢复 | 1. 拖拽便签悬停画布期间按 `Esc`。<br>2. 再次拖拽悬停期间按 `Alt+Tab` 切到其他窗口，再切回稿窗。<br>3. 再次拖拽便签至窗口外边缘（或顶部标题栏 `y < 36` 区域），观察顶部红色警示条后松手。<br>4. 打开底部 AI 面板后按 `Esc`。 | 1/2/3 均立即取消拖拽并 `0ms` 隐藏透明遮罩（分别为 `escape`、`window-blur`、`drag-out-of-window`），松手不产生幽灵落点，切回后双卡、左栏与底部 AI 面板立即可点；4 收起 AI 面板并将焦点恢复至先前活跃视图。 |
| `REG-08` | 中文 IME 保护 | 将输入法切换为 Windows 11 微软拼音，在底部 AI 面板输入框（以及左栏草稿输入框）键入拼音进入候选组合态（`isComposing === true`）：<br>1. 候选态下按 `Enter`。<br>2. 再次进入候选态按 `Esc`。 | 候选态按 `Enter` 仅上屏/确认英文，**不误触发 AI 提交**；候选态按 `Esc` 仅取消拼音候选框，**不误关闭 AI 面板**。 |
| `REG-09` | 显式填入与草稿核对状态分离 | 1. 完成一次 AI 生成或左栏手稿修改后，检查交付阶段状态灯。<br>2. 仅在用户检视草稿后，显式点击编辑栏「填入编辑页」按钮（需已登录对应平台编辑页方可成功填入）。 | AI 生成或本地保存仅推进阶段①（`localSavedAt`），**绝不自动推进阶段②（`FilledAt`）或阶段③（`DraftVerifiedAt`）**；只有显式点击「填入编辑页」才调用 `adapter:fill` 推进阶段②，且阶段③需单独核对。 |
| `REG-10` | 严禁触碰真实发布按钮与零写入官网检查 | 在执行 `REG-02` ~ `REG-09`（不含 `REG-09` 第 2 步显式填入）全流程前后，对比右侧小红书与 CSDN `WebContentsView` 页面的 URL、页面标题与所有可编辑输入框内容；全程检查无任何点击「发布」的动作或脚本。 | AI 生成、取消、重试、便签拖放至平台卡片全过程中，官方网页 DOM 与输入值**100% 零写入**，全程未触碰任何平台真实「发布」按钮。 |
| `REG-11` | 不可测边界记录与人工补测声明 | 核对当前测试环境是否具备真实账号登录态、多显示器与真实 LLM Key；对不具备条件的项登记为不可测边界，不在离线报告中伪造通过。 | 明确标记边界条件，确保回归结论与真实证据一一对应（详见下节）。 |

---

## 三、不可测边界说明

以下场景在**离线 / 隔离 `--data-dir` / 单屏 / 无真实平台账号**的回归环境下属于不可测或受限边界，需在具备对应前置条件的实机环境中单独补测：

1. **已登录真实平台草稿箱与 `adapter:fill` / `save-draft` / `verify-reopened`**：使用独立 `--data-dir` 启动时，小红书与 CSDN 均处于未登录状态；真实编辑器的 DOM 填入、防风控校验、草稿箱重开回执（`xhsDraftId` / `csdnDraftUrl`）仅能在持有测试账号的已登录桌面会话中人工验证（且仍严禁点击「发布」）。
2. **实体鼠标拖拽与 `Alt+Tab`（锁屏/无头限制）**：若在锁屏桌面或远程无头环境中通过 CDP 合成事件测试，OS 级物理指针捕获、`Alt+Tab` 失焦与微软拼音 IME 候选态均无法真实覆盖，必须由测试人员在**已解锁的交互式 Windows 11 桌面**用物理键鼠复测。
3. **跨显示器动态 DPI 切换**：单屏 150% DPI 环境无法覆盖「将窗口从 100% 缩放显示器拖入 150% 缩放显示器」时的动态重排（`moved` + `screen.getDisplayMatching`），需在双屏异构 DPI 环境下补测。
4. **真实外部 LLM 并发与超时降级**：无有效 `apiKey` 或离线环境下，仅能覆盖本地结构化回退（`structured-local`）与 `mode: 'llm'` 失败报错；真实模型流式/并发超时（45s `AbortSignal.timeout`）与 HTTP 429 限流需在线测试或 Mock 服务验证。
