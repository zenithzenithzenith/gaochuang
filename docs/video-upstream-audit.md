# 稿窗三平台视频接入：上游代码审计、字段契约与许可证清单

审计日期：2026-12-06（依据本机检出上游源码与 npm 包 `1.5.0` 实测核对）。

## 1. 上游引用与许可证总表

| 项目 | 地址 | 审计 Commit / 版本 | 许可证 | 本仓使用方式 | 发行包合规要求 |
|---|---|---|---|---|---|
| `huiguyy/douyin-fill` | https://github.com/huiguyy/douyin-fill | `3b6d1352761575bc6226583eda926722521f5ea5` | MIT + NOTICE | 参考抖音上传页 URL、表单选择器、上传完成三信号、封面弹窗步骤与 `policy.py` 只填不发守卫，用 TypeScript + Electron CDP 重写 | 保留 `licenses/douyin-fill-MIT.txt`、`licenses/douyin-fill-NOTICE.txt` |
| `huiguyy/kuaishou-fill` | https://github.com/huiguyy/kuaishou-fill | `f51e4ba0802815dccd828a6fad0732b1c98f54c7` | MIT + NOTICE | 参考快手上传页 URL、标题+简介合并单框与 `#tag` 规则、Ant Modal 封面弹窗与只填不发守卫，用 TypeScript + Electron CDP 重写 | 保留 `licenses/kuaishou-fill-MIT.txt`、`licenses/kuaishou-fill-NOTICE.txt` |
| `dreammis/social-auto-upload` | https://github.com/dreammis/social-auto-upload | `ea113097bd14956975129f0008ecccd221d02218` | MIT | 参考快手多策略「描述」区回退定位、抖音/快手登录态判定信号与上传页流转，以及微信视频号（`tencent_uploader`）Wujie 微前端选择器、实名验证弹窗拦截、短标题规范 | 保留 `licenses/SAU-MIT.txt` |
| `oil-oil/video-publisher-skill` | https://github.com/oil-oil/video-publisher-skill | `a3155191f8ade0f70ddb4456f7500ddf78dbb37e` | MIT | 参考微信视频号（`wechat-channels.mjs`）扫码状态检测、Wujie 激活、Shadow DOM 文件注入、上传完成判定、统一/旧版封面裁剪弹窗与发表/原创声明安全守卫，用 TypeScript + Electron CDP 重写 | 保留 `licenses/video-publisher-skill-MIT.txt` |
| `ZJU-REAL/Easel`（上游 NOTICE 引用） | https://github.com/ZJU-REAL/Easel | `011e10d86711c7ace3cbb01153f8915dbd018020` | Apache-2.0 | 上游 `douyin-fill`/`kuaishou-fill` 节拍设计来源；本仓未复制 Python 源码，按上游 NOTICE 一并保留许可文本 | 保留 `licenses/Easel-Apache-2.0.txt` |
| `@simple-post/sdk` | https://github.com/simple-post/core | npm `1.5.0`（锁定精确版本；HEAD `ac8025a6bf5d89e43ce4cabdcf7a178b8d14899a`） | MIT | 主进程直接调用 `YouTubePublisher.validate` 与 `YouTubePublisher.postContent` 完成 YouTube 私密视频上传 | 保留 `licenses/simple-post-sdk-MIT.txt` 与 `THIRD_PARTY_NOTICES.md` |

> **严格不复用项**：不引入 Python/Playwright 运行时、不复用任何自动登录/短信验证码自动化逻辑、不复用任何自动点击「发布 / 发布作品 / 确认发布 / 提交审核」的代码、不复用上游本地数据库与任务调度器。抖音当前官方 CLI 不作为投稿依赖。

---

## 2. 抖音（Douyin）页面流程、字段约束与填表要点

- **独立会话分区**：`persist:gaochuang-douyin`（与小红书/CSDN `persist:gaochuang-prod` 及快手隔离，作者自行扫码或验证登录）。
- **上传页 URL**：`https://creator.douyin.com/creator-micro/content/upload`
- **作品/草稿管理页 URL**：`https://creator.douyin.com/creator-micro/content/manage`
- **字段校验约束**（依据 `douyin-fill/scripts/fillup_core/contract.py`）：
  - 标题：必填，单行，≤ 30 字符。
  - 简介 + 话题（按 `#tag ` 计入）：总长 ≤ 2000 字符。
  - 话题：≤ 10 个，单个 ≤ 50 字符，无逗号/换行。
  - 视频：必填本地视频文件（`.mp4` 等）。封面：可选图片文件（`.png` / `.jpg` / `.jpeg` / `.webp`）。
- **核心选择器与顺序**：
  1. 账号与风控检测：检测 `passport.` / `/login` 及 `扫码登录 / 验证码登录 / 手机号登录 / 立即登录`；检测 `安全验证 / 拖动滑块 / 接收短信验证码 / 身份验证`。若命中则立即停步，保留稿件，提示人工完成登录/验证或导出发布包。
  2. 视频注入：`input.upload-btn-input`、`input[type="file"][accept*="video"]`、`div[class^='container'] input[accept]`、`input[type="file"]`（CDP `DOM.setFileInputFiles`）。
  3. 标题输入框：`input[placeholder*="填写作品标题"]`、`input[placeholder*="作品标题"]`、`input[placeholder*="标题"]`、`.title-input input`。
  4. 简介富文本区：`.editor-kit-editor-container [contenteditable="true"]`、`div.zone-container[contenteditable="true"]`、`div[data-placeholder*="简介"]`、`div[contenteditable="true"]`、`textarea[placeholder*="简介"]`。
  5. 话题追加：光标移至简介末尾，逐条输入 ` #tag ` 后按 `Escape` 收起联想，并回读确认正文与话题顺序一致。
  6. 上传完成判定（只读检测，绝不点击发布）：同时满足未出现 `上传中 / 正在上传 / 转码中`、未出现 `上传失败 / 上传错误`、出现完成文本（`上传完成 / 上传成功 / 重新上传 / 更换视频`）、存在可见视频预览、且「发布 / 发布作品」按钮可见可用。
  7. 可选封面设置：仅当稿件绑定了 `coverAssetId` 时，点 `编辑封面 / 选择封面 / 设置封面` -> 在 `div.dy-creator-content-modal` / `.semi-modal-content` 中向 `input[type="file"]` 注入封面 -> 等待「完成」按钮可用后点击 -> 若弹出二次确认（「仍然完成 / 确认 / 确定」）点击确认 -> 核验弹窗关闭。
- **草稿支持边界**：抖音创作页是否提供「存草稿 / 保存草稿」按钮取决于账号与页面版本。适配器仅在页面 DOM 实测存在明确草稿按钮（不含「发布」）时才上报 `draftSupported: true` 并开放草稿按钮；不支持时停留在「已填入，待人工确认」，由作者在官方页面自行发布或使用「导出发布包」。

---

## 3. 快手（Kuaishou）页面流程、字段约束与填表要点

- **独立会话分区**：`persist:gaochuang-kuaishou`（复用与抖音相同的素材模型和会话结构，保留独立页面适配器）。
- **上传页 URL**：`https://cp.kuaishou.com/article/publish/video`
- **作品管理页 URL**：`https://cp.kuaishou.com/article/manage/video?status=2&from=publish`
- **字段校验约束**（依据 `kuaishou-fill/scripts/fillup_core/contract.py`）：
  - 标题必填；快手无独立标题框，按实际表单将**标题与简介合并**（`${title}\n${description}`）填入同一个「描述」富文本编辑框。
  - 合并后文案 + 话题（`#tag `）总长 ≤ 1000 字符。
  - 话题：≤ 3 个，单个 ≤ 50 字符，无逗号/换行。
- **核心选择器与顺序**：
  1. 账号与风控检测：检测 `passport.kuaishou.com`、`/login`、「立即登录」/「扫码登录」及滑块/短信二次验证。
  2. 视频注入：优先定位 `input[type="file"][accept*="video"]` 或 `input[type="file"]` 注入本地 MP4；若需点击上传区触发，遵循 `choose_media` 白名单。
  3. 合并文案框定位（结合 `kuaishou-fill` 与 `social-auto-upload` 回退链）：锚定包含「描述」的标签后的相邻 `div` / `div[contenteditable="true"]` / 容器内 `[contenteditable="true"]`，填入 `composeKuaishouCaption(title, description)` 并追加 `#tag`，回读确认未超 1000 字且文本一致。
  4. 上传完成判定：同抖音三信号模型（完成文本 + `.progress-div video / img / video` 预览 + 发布按钮就绪且绝不点击），核对上传后停留在官方页面。
  5. 可选封面设置：锚定 `封面设置` 相邻区域打开 `div[role="document"].ant-modal` -> 点「上传封面」-> 向弹窗 `input[type="file"]` 注入封面 -> 点「确认」-> 核验弹窗关闭。
- **草稿支持边界**：快手默认发布页通常以直接发布为主；仅当页面实际存在明确的草稿按钮时才显示草稿动作，否则状态明确显示「已填入，待人工确认」。

---

## 4. 只填不发守卫（Fill-Only Policy）与失败回退

- 所有抖音/快手页面点击动作必须经过统一白名单守卫 `decideFillOnlyClick(intent, elementText)`（对应上游 `fillup_core/policy.py`）：
  - 白名单意图仅限：`focus_field`、`choose_media`、`open_cover`、`select_cover_tab`、`confirm_cover`、`save_draft`、`dismiss_overlay`。
  - 任何文本以 `发布`、`确认发布`、`提交发布`、`立即发布` 开头，或等于 `提交`、`发表`、`发表作品`、`提交审核`，或包含 `并发布` 的控件一律硬拒绝。
- **失败回退**：遇到内嵌登录受限、登录过期、风控验证、页面改版缺少控件或上传失败时，**完整保留本地稿件**，并始终提供：
  1. **打开官方创作页**（在系统默认浏览器打开官方创作页 URL）；
  2. **导出发布包**（导出包含原视频、可选封面、UTF-8 `caption.txt` 与 `manifest.json` 的本地文件夹，供人工上传）。

---

## 5. YouTube 桌面 OAuth 与 `@simple-post/sdk@1.5.0` 实测要点

- **源码实核结论（`node_modules/@simple-post/sdk/dist/index.cjs` v1.5.0）**：
  - `YouTubePublisher` 支持传入 `{ youtube: { credentials: { accessToken } } }` 或 `{ clientId, clientSecret, refreshToken }`。
  - `YouTubePublisher.post()` 会在上传前调用 `validatePostMedia` -> 本地 `ffprobe`，在未安装 `ffprobe` 的 Windows 机器上会报 `media_unavailable`；而 `YouTubePublisher.validate(content, options)` 与 `YouTubePublisher.postContent(content, options)` 直接走纯 JS 校验与 `googleapis` `youtube.videos.insert` 流式上传，不强依赖本机 `ffprobe`。
  - 主进程封装层：
    1. 走 Google 桌面应用 OAuth 2.0（系统浏览器 + `127.0.0.1` 临时回环端口 + PKCE `S256` + `state` 防 CSRF），令牌经 Electron `safeStorage` 加密存储（不可用时降级仅会话内存、不落明文）。
    2. 固定 `privacyStatus: 'private'`，拒绝外部覆写为 `public` / `unlisted`。
    3. 并发防重入锁：同一上传任务进行中重复点击直接拦回，只保留一个上传任务。
    4. 先调用 `@simple-post/sdk` 的 `YouTubePublisher.postContent` 上传视频（不带封面参数），拿到 `videoId` 后立即调用 `videos.list(part=status)` 核实 `privacyStatus === 'private'` 并落盘记录 `videoId`，随后再单独上传可选封面 (`thumbnails.set`)。封面失败时保留已确认的 `videoId`，提供「仅重试封面」动作，绝不重传视频。
    5. 上传超时或连接中断导致结果未知时，记录 `unknown_timeout` 状态，**禁止自动重传**，提示作者直接前往 YouTube Studio 核对。

---

## 6. 微信视频号（`wechat-channels`）页面流程、Shadow DOM 与边界约束

- **独立会话分区**：`persist:gaochuang-wechat-channels`（与小红书/CSDN、抖音、快手、B 站会话完全隔离，支持独立扫码登录与登录态保留）。
- **官方页面 URL**：
  - 首页：`https://channels.weixin.qq.com/platform`
  - 发表编辑页：`https://channels.weixin.qq.com/platform/post/create`
  - 动态/草稿列表页：`https://channels.weixin.qq.com/platform/post/list`
- **参考来源与重写边界**：
  - 参考 `dreammis/social-auto-upload`（MIT，`ea113097bd14956975129f0008ecccd221d02218`）与 `oil-oil/video-publisher-skill`（MIT，`a3155191f8ade0f70ddb4456f7500ddf78dbb37e`），完全复用稿窗 TypeScript + Electron `WebContentsView` + CDP 与现有视频平台卡片架构，不引入 Python/Playwright。
  - **绝不自动化项（必须由作者本人操作）**：登录验证（扫码/实名验证/管理员扫码/安全验证）、原创声明（`声明原创` / `原创声明`）、最终发表（`发表` / `发表动态` / `定时发表`）。`decideFillOnlyClick` 硬性拦截以上所有控件。
- **核心技术要点**：
  1. **Wujie 微前端 Shadow DOM 遍历与激活**：发表页位于 `<wujie-app>` 开放 Shadow DOM 或同源 iframe 内；所有查询递归收集 `document`、`shadowRoot` 与同源 `iframe.contentDocument`，并在检查/填表前通过 CDP `Page.bringToFront`、`Page.setWebLifecycleState`、`Emulation.setFocusEmulationEnabled` 激活子应用生命周期。
  2. **Shadow DOM 文件注入**：视频与封面文件优先通过 CDP `Runtime.evaluate` 获取精确 `objectId` 再调用 `DOM.setFileInputFiles({ objectId, files })`，避开 `DOM.getDocument(pierce: true)` 在 Wujie 中遗漏文件框的问题。
  3. **字段规则与回读**：视频描述与标题合并填入 `div.input-editor` 并追加 `#tag`（合计 ≤ 1000 字，话题 ≤ 10 个）；短标题仅当标题清洗后满足 6–16 字时填入短标题框，不足 6 字绝不编造补字。
  4. **上传完成与封面裁剪**：上传完成要求无 `%` / `取消上传` / `处理中` / `生成中` / `页面初始化中`，存在视频或封面预览且「发表」按钮只读可用（绝不点击）。自定义封面兼容新版「个人主页和分享卡片(3:4)」与旧版 `.vertical-cover-wrap` / `.horizon-cover-wrap`、`直接编辑` 浮层及「裁剪封面图 → 确定」+「确认」双弹窗。
  5. **草稿存稿与重开核对**：点击明确「保存草稿」仅进入 `draft_save_requested`（待重开核对）并记录 `draftId` 与 `savedContent` 并在当前编辑节点打同页标记；只有离开保存页、从草稿箱重开**同一条草稿**且读回描述、话题、短标题（若存在）及媒体预览全部匹配后，才标记 `draft_text_verified`（已核对）。
- **实测状态**：当前无真实微信视频号账号，适配器逻辑已通过模拟 Wujie Shadow DOM 单测与打包实窗冒烟验收；真实微信视频号在线存稿标为**待实测**。
