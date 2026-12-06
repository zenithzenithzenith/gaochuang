# 公众号存稿二次修复

在豆包工作树的 `ai/platform-capability-audit` 上继续完成两项修复。复现来自 `7c2291d` 的 Windows 测试包，使用独立数据目录和本地模拟微信，基础 152 项测试及 39 项模拟验收均通过。

## 1. 存稿回执覆盖并行编辑

- 复现：在模拟 `draft/get` 收到请求后暂缓回包。等待期间在同一项目修改 CSDN 标题并保存，确认新标题已经落盘。放行公众号回包，CSDN 标题被恢复到旧值。
- 入口：`src/main/index.ts` 的 `wechat-mp:save-draft`、`wechat-mp:get-draft` 与 `persistWechatStatus`。目前异步操作结束后会用起始项目快照整份写盘。写回时对当前项目重新取值，合并本次公众号回执。项目已切换时，回执只能归属原项目，避免覆盖当前打开的项目。同步检查成功、失败和待核对分支。
- 验收：扩展 `tests/round2-acceptance.mjs`，让模拟服务明确卡住回读，请求到达后保存 CSDN 修改并确认已落盘，再释放响应。断言回执更新成功，同时 CSDN 的新标题在界面和磁盘上都保留。用明确的等待条件控制顺序。

## 2. 同一张图当封面和正文图时，正文漏图

- 复现：在「编辑」勾选一张正文素材，再在公众号卡片选同一张图作封面。正文不放手写图片占位符。保存后模拟微信收到封面上传，正文图上传为零，保存后的正文没有图片，应用仍显示「已核对」。
- 入口：`src/main/index.ts` 的 `buildWechatDraftBridgeInput` 和 `addAsset`。封面先写入 `bridgeImages`，正文遍历遇到同一个 ID 就提前返回。把素材字节去重和正文占位符补齐分开处理。正文已有对应占位符时保留其位置。桥接仍按两种用途分别上传并保留封面素材 ID。
- 验收：从应用保存入口选用同一素材，断言模拟微信各收到一次正文图与封面上传，已保存 HTML 包含正文图片，并收到单独的封面素材 ID。同时覆盖已有正文占位符不重复插图。

## 交付

运行 `npm run build`、`npm test` 和 `npm run pack:dir`。用隔离的 `--data-dir` 跑打包版的两条新增回归，并复验首次带图保存、同一草稿 ID 更新与回读不一致时的待核对状态。在当前分支本地提交，回复提交哈希、测试通过数、两条实窗结果和测试包路径。正式部署和远端推送留给下一次交付。

## 修复结果（2026-12-07）

### 1. 存稿回执合并当前项目

`persistWechatStatus` 不再用请求开始时的整份项目快照写盘，而是：

1. 重新读取 `currentProject`（没有则从磁盘加载）；
2. 用 `material.importedAt`、`material.title`、`status.localFilePath` 判断是否仍是同一项目；
3. 同一项目只合并 `status.wechatMp`，保留等待期间保存的 CSDN 标题、正文、便签等所有其他字段；
4. 项目已切换时返回 `false`，不把回执写入当前打开的另一项目。

成功、失败、待核对三个分支都走同一合并函数。

### 2. 同一张图同时作封面与正文图

`buildWechatDraftBridgeInput` 的 `addAsset` 拆成两件事：

- 素材字节按图片 id 去重，同一张图只读一次、只放进 `bridgeImages` 一次；
- 正文占位符按“正文引用”独立补齐，并用 `appendedBodyIds` 防重复。

因此同一张图既作封面又作正文图时，桥接仍会分别执行一次正文图上传和一次封面素材上传；正文已有 `![...](image:id)` 时不再追加第二张。

### 验收

- `npm test`：152 / 152 通过。
- `node tests/round2-acceptance.mjs`：simulation 39 / 39；Windows 打包实窗通过。
- 同一张图：正文图上传 +1、封面上传 +1、正文 `<img>` 数量 = 1，草稿 ID `draft_media_1` 与封面素材 ID 分开。
- 已有正文占位符：正文 `<img>` 数量 = 1，未重复补图。
- 并行编辑：卡住 `draft/get` 后保存 CSDN 新标题「并行编辑保留的 CSDN 标题」，放行回读后磁盘和 renderer 收到的项目状态都保留新标题，公众号草稿 ID 仍为 `draft_media_1`。
- 测试包：`release/win-unpacked/GaoChuang.exe`
- SHA-256：`41ac8831f7ca3fe1aa44fc63723d098e2fd8c84d6b1590d6b0fd6077983ece5d`
