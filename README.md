# 稿窗（GaoChuang）v0.1.0 — Windows 桌面创作工作台

> **技术栈**：TypeScript + Electron (`BaseWindow + WebContentsView`) + React 19 + Vite 6  
> **功能范围**：12 个平台入口，覆盖创作、编辑页填稿、草稿核对和发布包导出。YouTube 提供私密上传，TikTok 提供收件箱上传入口。公开发布由作者在平台完成。

## 快速启动（Windows）

- **直接运行免安装版**：双击 `release\win-unpacked\GaoChuang.exe`。如果已下载源码，可在项目目录按下方命令运行。
- **源码构建运行**：
  ```powershell
  npm ci
  npm start
  ```
- **运行核心单元测试**：
  ```powershell
  npm run build
  npm test
  ```
- **打包免安装 Windows 目录版**：
  ```powershell
  npm run pack:dir
  ```

## 抖音和微信视频号登录

Windows 源码版使用微软 WebView2 承载这两张卡片，其他平台沿用原来的实现。首次构建需要 .NET 10 SDK 和 NuGet 开发包 Microsoft.Web.WebView2。运行需要 .NET 10 Desktop Runtime 和 WebView2 Runtime。可用 `npm run build:cards` 单独构建。免安装版需要重新打包才包含新组件。

- 在对应卡片完成平台要求的认证。如果停在后台首页，点「进入投稿页」。只有官方投稿地址和可用编辑控件同时出现，才会显示就绪。最终发布由作者手动操作。
- 会话保存在 `%LOCALAPPDATA%\GaoChuang\LoginProbe\douyin\profile` 和 `%LOCALAPPDATA%\GaoChuang\LoginProbe\wechat-channels\profile`。这两个目录是实际登录档案，不能当作测试缓存清理、提交或分享。系统浏览器登录不会同步。
- `--electron-cards` 可切回独立的 Electron 会话。未构建组件和普通的隔离 `--data-dir` 启动也走 Electron。`--webview2-cards` 会明确复用本机稿窗的两份真实档案，仅在需要检查真实会话时使用。旧的 Electron 诊断模式不读取 WebView2 档案。
- [登录测试说明](tools/login-probe/README.md)列出人工认证和只读复验方法。

## 已实现的核心演示流程与桌面能力

1. **素材导入**：导入本地 `.md`/`.txt` 发布说明与 1–9 张产品截图（或点击「加载示例素材」载入内置 `demo-assets/` 的 1 份发布说明 + 2 张截图），自动提取版本号、命令行与限制条件锚点。
2. **多平台 Agent 生成与定向改稿**：
   - 支持配置 OpenAI 兼容接口（DeepSeek / 通义千问 / OpenAI / Ollama）或 Google Gemini API；未配置 API Key 时透明使用「本地结构化生成器」并清晰标示来源。
   - 图文支持小红书、CSDN、公众号、DEV Community、稀土掘金和知乎专栏。视频支持抖音、快手、哔哩哔哩、YouTube、微信视频号和 TikTok。可单独选定平台或段落改写。
   - 自动比对事实保留情况（版本号、命令、限制条件）并维护本地版本历史快照。
3. **右侧白色柔焦工作区与平台卡片**：
   - **自由缩放卡片**：支持 8 方向（四边 + 四角）拖拽调整卡片大小，内置透明交互保护层防止向内缩小时被底层 `WebContentsView` 吞掉鼠标事件。
   - **右侧 80% 聚焦动态重算**：双击卡片标题栏或点「80%」聚焦到右侧可用宽度的 80%，在折叠/展开左栏和缩放主窗口时自动重算。
   - **CSDN 同卡重开草稿**：在 CSDN 草稿箱点击「编辑」自动拦截同站链接并回到所属 CSDN 卡片内重开；登录/微信授权弹窗保持独立子窗并共享登录态分区。
   - **保留小红书默认客户端标识**：不伪装 UA 去除停维横幅，如实记录默认标识下的实际可用能力，并在界面注明小红书图文草稿仅存当前本机浏览器配置。
4. **三段独立状态与内置录屏**：
   - 明确分离「① 已保存到稿窗」「② 已填入平台编辑页」「③ 已在平台草稿箱核对」。
   - 右上角内置「录制演示视频」按钮，一键将「稿窗」主窗口录为 `.webm` 保存到本地 `recordings/` 目录。
5. **视频接入**：
   - **抖音、快手、哔哩哔哩**支持准备视频、封面和文案，填入各自的官方创作页，也可导出发布包。支持草稿的页面可以请求保存，重开后核对文案和话题，再由作者检查视频及封面。
   - **YouTube**提供本地视频预览，使用 Google 桌面 OAuth 通过系统浏览器授权。作者确认频道和内容后可私密上传。获取视频 ID 后核对实际可见性，封面失败时可单独重试。
   - **微信视频号**使用独立登录会话承载官方创作者页。能识别并重开同一条草稿时核对文字，视频和封面可在平台人工检查。
   - **TikTok**提供视频、封面和文案的发布包导出。收件箱上传需要[桥接服务](tools/tiktok-upload-bridge/README.md)、获批的 `video.upload` 权限及作者授权，真实账号链路待验收。
6. **微信公众号草稿**：连接由账号方运行的[公众号草稿桥接服务](tools/wechat-draft-bridge/README.md)，即可随稿上传正文图和封面、创建及更新同一草稿，并回读核对。Windows 模拟实窗验证了首次存稿期间编辑标题后，后续仍可更新原草稿。真实账号需要确认素材和草稿权限、出口 IP 白名单及封面素材兼容性。
7. **DEV、稀土掘金和知乎专栏**：DEV 使用作者 API Key 保存未发布稿。掘金和知乎各自在独立登录会话中承载官方编辑页，支持准备稿件和导出。DEV 和 TikTok 已通过 Windows 实窗与本地模拟服务联调。新增平台的真实账号链路待验收。

## 仍需人工接手的步骤

1. **账号登录与安全验证**：首次使用或登录过期（如小红书约 2 端并发限制）时，由作者在右侧真实卡片内扫码或验证码登录。
2. **小红书默认客户端标识受限或风控兜底**：若平台在默认标识下限制发布页组件或触发滑块/风控，本地稿件完整保留，可通过「复制标题/正文」在官方支持流程继续操作。
3. **冷门话题补选与改版降级**：未自动命中的小红书话题或 CSDN 上传弹窗结构变动时，系统列出具体遗漏项供人工补全。
4. **最终确认与正式发布**：由作者在官方平台检查并发布。YouTube 上传前在稿窗确认目标频道和私密设置。
5. **平台回执待确认**：写入响应丢失时，先到官方草稿箱或收件箱确认已有结果，再决定是否重试。

## 许可与权利归属

本仓库整体不按 MIT 或其他开源许可证发布。GaoChuang Team 持有的稿窗原创代码与资料适用根目录 [LICENSE](LICENSE) 并保留所有权利；其他贡献者拥有的原创内容仍归各自权利人。公开仓库中的查看或 GitHub fork 权利，不构成对原创部分的商业使用或再分发授权。

第三方项目、其在本仓库中的相关文件及各自原许可证，见 [licenses/THIRD_PARTY_NOTICES.md](licenses/THIRD_PARTY_NOTICES.md)；完整许可证文本保存在 licenses/ 目录。

## 第三方许可与既有资产复核说明

- **分发署名**：打包目录 `release/win-unpacked/` 保留 Electron 和 Chromium 的许可文件。视频适配器与 SDK 的声明随包放在 `resources/licenses/`。
- **洁净室隔离**：严格未复制或链接 `wechatsync/Wechatsync`（`GPL-3.0`）任何代码；所有平台适配逻辑均为本仓独立 TypeScript 实现。
- **既有「小红书创作助手」资产复核**：参考了作者自有项目 `zenithw-xhs-note-writer`（`v3.1.0-alpha.2`）中已验证的小红书字段约束（单行 ≤20 字标题、≤10 话题）、TipTap/Closed Shadow DOM 按钮触发机制与 `draft-database-v1` IndexedDB 回读思路，已重写为不依赖 `playwright-core` 的 Electron 同进程 CDP 适配器（`src/main/adapters/xhs.ts`）。
