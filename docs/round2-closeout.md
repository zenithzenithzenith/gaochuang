# 第二轮收尾结果（公众号桥接 + 七平台回归）

- **分支**：`ai/platform-capability-audit`
- **基线**：`924a710`（本轮开始时）
- **范围**：把 TeleAgent 的公众号桥接接入稿窗卡片；并入 Freebuff 回归与 WorkBuddy 的 B 站完整用例；修正调研文档；构建、全量测试、Windows 打包与隔离数据目录实窗。
- **未改动**：`main`、`origin/main`、正式 EXE、远端仓库；本轮只做本地分支提交。

## 1. 公众号桥接闭环

桌面端不再持有 `AppID` / `AppSecret`，也不直连 `api.weixin.qq.com`。实际链路：

1. 作者自建 `tools/wechat-draft-bridge`，在服务端环境变量中提供 `WECHAT_MP_APPID` / `WECHAT_MP_APPSECRET`，并把固定出口 IP 加入公众号 API IP 白名单。
2. 稿窗「公众号图文卡」只填写桥接服务地址与访问令牌；令牌经 `safeStorage` 加密。远程地址必须 HTTPS，`127.0.0.1` / 回环允许 HTTP。
3. 卡片把 `bodyImageIds` 与 `coverAssetId` 分开提交。主进程从 `project.material.images` 读取本地文件，正文图走 `media/uploadimg`，封面走 `material/add_material?type=image`，两条上传路径独立。
4. 首次保存：上传正文图与封面 → `draft/add` 取得草稿 `media_id` 与封面永久素材 ID。
5. 再次保存：携带同一草稿 `media_id` → `draft/update`（`index: 0`），不新建。
6. 保存后立即 `draft/get` 回读，分别比对标题、正文、封面素材 ID、草稿 ID。任一项不符或超时：
   - 保留已知草稿 ID；
   - 状态写为 `saved_pending_verify`；
   - 卡片显示「已存草稿 · 待核对」与「确认前不要重复新建」；
   - 不自动重试新建。
7. 发布/群发入口不接。卡片只提供「打开公众号官方页」，最终发布由作者本人完成。

关键文件：

- `src/main/services/wechat-draft-bridge-config.ts`：桥接配置与客户端管理器
- `src/main/services/wechat-draft-client.ts`：桥接 HTTP 客户端
- `src/main/index.ts`：`wechat-mp:*` IPC、图片读取、内容哈希、回读核对、状态持久化
- `src/shared/wechat-mp.ts`：共享契约
- `src/renderer/components/WechatMpCard.tsx`：桥接配置、封面/正文图分列、草稿 ID/封面素材 ID 分列、待核对提示
- `tools/wechat-draft-bridge/src/draft-service.mjs`：正文图/封面上传、`draft/add`/`draft/update`/`draft/get`、四项回读比对
- `electron-builder.json5`：把桥接服务复制到 `resources/wechat-draft-bridge`

桥接启动方式（打包版同样适用，Node 只依赖内置模块）：

```powershell
$env:WECHAT_MP_APPID = "wx..."
$env:WECHAT_MP_APPSECRET = "..."
$env:WECHAT_DRAFT_BRIDGE_TOKEN = "至少16位随机令牌"
$env:WECHAT_DRAFT_BRIDGE_HOST = "127.0.0.1"
$env:WECHAT_DRAFT_BRIDGE_PORT = "8788"
node release\win-unpacked\resources\wechat-draft-bridge\src\index.mjs
```

## 2. 回归与测试

| 命令 | 结果 |
|---|---|
| `npm ci` | 通过（此前已安装 494 包） |
| `npm run build` | 通过：主进程 `tsc`、渲染进程 `tsc --noEmit`、Vite 构建 |
| `npm test` | **152 / 152 通过**，0 失败 / 0 取消 / 0 跳过，约 11.6s |
| `node tests/round2-acceptance.mjs` | simulation **39 / 39**；Windows 打包实窗 **passed** |
| `npm run pack:dir` | 通过，输出 `release/win-unpacked/GaoChuang.exe` |

本轮并入/修正：

- Freebuff `2a4b46d` 的 `tests/round2-regression.test.mjs`（6 条）已适配到七平台、v4 存档、v5 未来版只读：
  - 平台清单扩为 `xhs, csdn, douyin, youtube, kuaishou, bilibili, wechat-mp`；
  - 单平台生成隔离覆盖其余六个平台；
  - 未来版本只读用例从 `version: 4` 改为 `version: 5`；
  - 保存后重启恢复覆盖七平台草稿、便签坐标、绑定与回执；
  - YouTube 原生卡片 Ctrl+滚轮布局契约改为当前 `isNativeCardPlatform` 实现。
- WorkBuddy `852a086` 的完整 B 站用例已恢复，**11 / 11 通过**：登录受限、验证页、上传中/失败、草稿按钮缺失、存草稿→重开核对、无独立标签框回退等。
- 新增 `tests/wechat-draft-bridge-config.test.mjs`，**6 / 6 通过**：地址/令牌加密落盘、无安全存储仅会话、远程 HTTP 拒绝、令牌留空保留、断开清理、无配置不发请求。
- 修复 `src/main/services/link-reader.ts`：原 `AbortSignal.timeout()` 定时器不保持事件循环，Node 22 下超时用例被取消；改为显式 `AbortController + setTimeout` 并在 `finally` 清理，现 `16 / 16` 通过。
- 发现并修复公众号单平台生成落入错误分支：`CreatorOrchestrator` 原先把 `wechat-mp` 当通用平台，只从 `xhs/csdn` 结果取稿，导致生成失败。已增加 `wechat-mp` 本地结构化分支。
- 公众号标题上限与官方文档对齐为 32 字（生成器与桥接一致），避免生成 33–64 字后被桥接拒绝。

## 3. Windows 实窗结果

运行器：`tests/round2-acceptance.mjs`。

- 用 `release/win-unpacked/GaoChuang.exe` 启动，`--data-dir` 指向 `mkdtemp` 新建目录；项目存档在其同级 `workspace`。
- 远端域名通过代理阻断；桥接与假微信只监听 `127.0.0.1`，未访问真实平台或账号。
- 结果：
  - 七个平台入口：`chipCount=7`、`cardCount=7`，小红书 / CSDN / 抖音 / YouTube / 快手 / 哔哩哔哩 / 公众号全部存在。
  - 公众号首次保存：`media/uploadimg` 1 次、`material/add_material` 1 次、`draft/add` 1 次、`draft/get` 1 次；草稿 ID `draft_media_1`，封面素材 ID `cover_media_2`，两者不同；状态「已核对」。
  - 同稿更新：`draft/update` 1 次，`draft/add` 仍为 1 次，假微信草稿数仍为 1；持久化 `mediaId=draft_media_1`，封面素材 ID 更新为 `cover_media_4`。
  - 回读不一致：假微信返回改过的标题/正文/封面；界面「已存草稿 · 待核对」，保留 `draft_media_1`，`pendingVerification=true`，错误指出标题、正文、封面素材 ID 不一致。
- 完整结果：`docs/round2-acceptance-results.json`。

测试包：

- SHA-256：`41ac8831f7ca3fe1aa44fc63723d098e2fd8c84d6b1590d6b0fd6077983ece5d`
- 桥接服务：`release\win-unpacked\resources\wechat-draft-bridge\src\index.mjs`
- 该目录是未签名 unpacked 包，不是正式发布 EXE。

## 4. 真实账号待验项（必须作者本人配合）

当前环境没有 B 站账号、公众号 AppID/AppSecret、固定出口 IP、开放平台应用、抖音/快手账号或 Google OAuth 凭据，以下全部标记「待实测」，没有伪造通过：

1. **B 站网页**：作者扫码登录；确认当前 PC 投稿页是否有「存草稿」按钮、文案与位置；存稿后关闭卡片，从 `https://member.bilibili.com/platform/upload-manager/article` 的草稿箱重开，核对标题/简介/标签/封面/视频；确认草稿是否保留视频文件、保留时长与数量上限。出现滑块、短信、实名或人脸立即停下。
2. **B 站开放平台**：完成开发者入驻、建应用、申请 `ARC_BASE`、完成 OAuth；按 `video/init → 分片/单文件 → video/complete → cover/upload` 跑到上传完成，**停在 `add-by-utoken` 之前**，不产生 `resource_id`。确认签名、scope、封面返回字段与图片验证（123050/123051）。
3. **公众号凭据与权限**：提供测试公众号 AppID/AppSecret；固定出口 IP 加入 API IP 白名单；确认「接口权限与额度」里草稿/素材权限实际开通。缺权限通常返回 `48001`，未加白名单返回 `40164`。
4. **公众号封面路径**：确认 `material/add_material?type=image` 返回的永久素材 ID 能否直接作为 `thumb_media_id`；若真实接口拒绝，改用 `type=thumb` 的 ≤64KB JPG 封面并补测。
5. **公众号草稿闭环**：用真实账号跑 W-01～W-03：`draft/add` → `draft/get` → 同 `media_id` 的 `draft/update` → 再 `draft/get`；核对标题 32 字边界、正文 2 万字符/1MB、正文图 1MB、封面 10MB 的真实返回。
6. **抖音/快手**：作者扫码登录，确认当前版本是否有草稿按钮；有按钮走 `draft_save_requested → 重开核对`，没有按钮只导出发布包，不点发布。
7. **YouTube**：提供 Google Desktop OAuth Client，确认频道是作者指定频道；只在作者明确确认后上传，隐私固定 `private`，用 `videos.list` 复核可见性，不把「上传成功」当成「已私密」。

统一停机规则见 `docs/platform-capability-audit-bilibili-wechat.md` 第 4.4 节：登录验证、账号/主体不符、发布/群发/提交审核、凭据/白名单、内容合规、结果不确定、真实未公开数据，任一出现即停止并保留本地稿件与已知 ID。

