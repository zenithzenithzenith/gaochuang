# 稿窗平台能力核查：B 站投稿与微信公众号草稿

- **核查日期**：2026-12-06（UTC+8）
- **第二轮复核**：2026-12-07（UTC+8），补充分片/合片、开放平台示例、MIT 参考与桌面桥接实测边界
- **核查分支**：`ai/platform-capability-audit`
- **核查边界**：只读官方文档、公开页面与 GitHub；未登录真实账号、未上传真实素材、未发布、未提交审核。所有依赖登录态的行为统一标记「待实测」。
- **交付规则**：公开发布、群发、提交审核一律停在确认前；没有测试账号时只交付步骤、预期回执与证据缺口，不写「已验证」。

## 结论摘要

1. **B 站网页投稿有草稿箱，但当前 PC 端「存草稿」没有可引用的官方细文**。官方 2018 年文章确认移动端创作中心有「视频草稿箱」入口，2021 年官方文章给出 PC 稿件管理地址；按钮文案、视频文件是否随草稿保留、保留时长均需登录后实测。
2. **B 站开放平台没有「草稿」接口**。`/arcopen/fn/archive/add-by-utoken` 一旦调用即进入审核，属于「提交审核」动作；可自动化的安全边界停在「视频与封面上传完成、调用 `add-by-utoken` 之前」。
3. **微信公众号草稿三接口对公众号/服务号都开放**（`draft/add`、`draft/get`、`draft/update` 的适用范围均为「公众号 ✔ / 服务号 ✔」），但 `freepublish/submit` 仅认证公众号/服务号可调用，且 2025 年 7 月起个人主体、未认证主体会被回收发布权限。因此可以自动建草稿、读草稿、同稿更新，不能自动发布。
4. **微信服务端调用有两道硬门槛**：接口必须在服务器端调用；公众号的所有服务端 API 都受 IP 白名单限制，未加白名单返回 `40164`。AppID/AppSecret 与 IP 白名单入口已从公众平台迁移到微信开发者平台。
5. **B 站 OAuth 的 `expires_in` 是 UTC 时间戳，不是秒数**；投稿 scope 为 `ARC_BASE`，请求需 HMAC-SHA256 v2 签名。开放平台的「白名单」是按 UID 的接口白名单，默认关闭，不是 IP 白名单。
6. **可商用的 GitHub 参考只找到 `wechatpy`（MIT）**；B 站最流行的 `bilibili-API-collect` 无 LICENSE 且已归档，不能作为商用参考；其余候选要么只覆盖 H5/直播，要么许可证为 NOASSERTION。

---

## 1. B 站

### 1.1 官方投稿入口

- **网页投稿页**：`https://member.bilibili.com/platform/upload/video/frame`。页面标题为「创作中心」，未登录会进入登录流程。
- **官方路径**：PC 登录后点右上角「投稿」→「视频投稿」→「上传视频」→ 填分区、封面、标题、标签。来源为 B 站官方《UP 主入驻手册》。
- **结论**：入口可直接作为 WebContentsView 的初始 URL；登录、扫码、短信/滑块验证由作者完成，不做自动化。

### 1.2 网页版存草稿与退出后重开

当前可引用的官方证据只有两条：

- 2018 年官方改版文章明确「增加视频草稿箱入口」，「当有视频草稿时，会在首页出现视频草稿入口，能够快速找到之前还没有编辑完成的视频，继续完成投稿」。这是移动端创作中心，不是当前 PC 投稿页。
- 2021 年官方文章给出 PC 稿件管理地址：`https://member.bilibili.com/platform/upload-manager/article`，路径为「创作中心 → 内容管理 → 稿件管理」。

因此，**可交付的操作假设**是：

1. 登录后在投稿页填写标题、简介、分区、标签、封面并上传视频；
2. 页面存在「存草稿」按钮时点击，记录点击时间与页面提示；
3. 关闭卡片/窗口，回到 `https://member.bilibili.com/platform/upload-manager/article`；
4. 在「稿件管理」页找「草稿箱」页签，打开同一条草稿，逐项比对标题、简介、标签、封面、视频；
5. 只核对，不点「立即投稿」「发布」。

**必须标为待实测的点**：

- 当前 PC 投稿页是否仍有「存草稿」按钮，按钮文案与位置；
- 草稿是否保存视频文件本身，还是只保存标题/简介等元数据；
- 退出账号、换窗口、换机器后草稿是否仍在（预期在服务器，但未实测）；
- 草稿保留时长、是否有数量上限、是否会被自动清理。

第三方 2026 年教程描述「创作中心 → 稿件管理 → 草稿箱」可继续编辑，但它是非官方来源，只能作为路径假设，不能作为验收依据。

### 1.3 开放平台视频提交入口

B 站开放平台的投稿是**服务端 API 流程**，入口不是网页表单，而是开放平台控制台 + 接口：

1. **入驻与建应用**：在 `https://open.bilibili.com/` 完成开发者入驻，创建应用，拿到 `client_id` / `app_secret`。
2. **申请权限**：视频稿件提交需要 `ARC_BASE` scope，官方标注「需要申请权限 / 需要用户授权」。应用审核与 scope 开通是前置条件。
3. **用户授权**：走 OAuth 2.0，用授权码换 `access_token`：`POST https://api.bilibili.com/x/account-oauth2/v1/token`。返回的 `expires_in` 是 **UTC 时间戳**（官方字段说明为「过期时间（UTC时间）」），不要按秒数处理。
4. **上传预处理**：`POST https://member.bilibili.com/arcopen/fn/archive/video/init`，`utype=1` 走单文件（≤100MB），`utype=0` 走分片；总上限 4GB、时长 <5 小时。
5. **分片上传/合片**：`POST https://openupos.bilivideo.com/video/v2/part/upload?upload_token=...&part_number=N`，body 为裸二进制、`Content-Type: application/octet-stream`；除最后一片外每片必须等大，官方建议 10MB，`part_number` 从 1 连续递增。全部上传后调用 `POST https://member.bilibili.com/arcopen/fn/archive/video/complete` 合片。
6. **封面上传**：`POST https://member.bilibili.com/arcopen/fn/archive/cover/upload`，`multipart/form-data`，字段 `file`；jpeg/png，≤5MB，最低 960×600，建议 ≥1146×717。
7. **稿件提交**：`POST https://member.bilibili.com/arcopen/fn/archive/add-by-utoken?upload_token=...`，body 含 `title`（<80 字）、`desc`（<250 字）、`tag`（英文逗号分隔，<200 字）、`tid`、`copyright`（1 原创 / 2 转载）、可选 `cover`。返回 `resource_id`（BV 号）。
8. **提交后**：稿件进入审核，期间不对外开放；非正式会员单日最多投递 5 个稿件。
9. **编辑**：`/arcopen/fn/archive/edit` 只能改标题、简介、封面、分区等元数据，不能换视频；编辑后重新审核。

**分片与合片地址对照**（2026-12-07 复核）：

| 阶段 | 地址 | 关键约束 |
|---|---|---|
| 上传预处理 | `POST https://member.bilibili.com/arcopen/fn/archive/video/init` | `utype=1` 单文件 ≤100MB；`utype=0` 分片；返回 `upload_token` |
| 分片上传 | `POST https://openupos.bilivideo.com/video/v2/part/upload` | 裸二进制；`part_number` 从 1 连续；除末片外等大，建议 10MB |
| 分片合片 | `POST https://member.bilibili.com/arcopen/fn/archive/video/complete` | 仅在全部片成功后调用；合片后不可再覆盖分片 |
| 单文件上传 | `POST https://openupos.bilivideo.com/video/v2/upload` | 仅 ≤100MB；同样走 `upload_token` |
| 封面上传 | `POST https://member.bilibili.com/arcopen/fn/archive/cover/upload` | `multipart/form-data`，字段 `file` |
| 提交审核 | `POST https://member.bilibili.com/arcopen/fn/archive/add-by-utoken` | 调用即进入审核，不是存草稿 |

官方示例代码（Go）见 `https://github.com/bilibili-openplatform/demo/blob/main/golang/main.go`。该示例只用于核对调用顺序与字段，不作为可商用代码库引用；许可证需按仓库当时状态另行确认。

**关键实现结论**：

- 开放平台**没有草稿接口**，`add-by-utoken` 就是「提交审核」。实现必须把「上传完成」和「提交审核」拆成两个阶段，后者只在作者明确确认后调用。
- **接口概览图与逐接口文档的路径不一致**：概览图仍写 `/video/part/init`、`/arcopen/fn/cover/upload`、`/arcopen/fn/archive/add`，逐接口文档则写 `/arcopen/fn/archive/video/init`、`/arcopen/fn/archive/cover/upload`、`/arcopen/fn/archive/add-by-utoken`。实现以逐接口文档为准，联调时再向平台确认一次。
- 请求需要 HMAC-SHA256 v2 公共签名头（`X-Bili-*`、`Authorization`、`Content-MD5` 等），不是简单的 Bearer token。
- 开放平台的「接口权限白名单」是按 UID 限制某个接口对哪些账号生效，默认关闭；它不是 IP 白名单，和微信公众号的 IP 白名单不是一回事。

### 1.4 B 站核查表

| 项目 | 来源 | 核查日期 | 结论 | 状态 |
|---|---|---|---|---|
| 官方网页投稿入口 | https://member.bilibili.com/platform/upload/video/frame ；https://activity.hdslb.com/blackboard/static/20220725/73f7903303a636af3cd44d1bd5a985f8/PL3Uyv17aE.pdf | 2026-12-06 | 登录后进入创作中心视频投稿页；入口可直接打开 | 入口已核对；登录后待实测 |
| 网页存草稿 | https://www.bilibili.com/read/mobile?id=959920&opus_fallback=1 ；https://m.oppozhijia.com/wz/1088341.html（第三方，仅路径假设） | 2026-12-06 | 官方确认存在视频草稿箱；当前 PC 按钮/保留规则无官方细文 | 待实测 |
| 退出后重开 | https://www.bilibili.com/opus/553085732098194313 | 2026-12-06 | 创作中心 → 内容管理 → 稿件管理；草稿箱应在该页；需同一账号 | 路径已核对；重开待实测 |
| 开放平台入驻/授权 | https://open.bilibili.com/doc ；https://bilibili.apifox.cn/doc-7492454.md | 2026-12-06 | 需入驻、建应用、申请 ARC_BASE、用户 OAuth；token 接口为 `/x/account-oauth2/v1/token` | 文档已核对；控制台待实测 |
| 接口白名单 | https://bilibili.apifox.cn/doc-7492513.md | 2026-12-06 | 按 UID 的接口白名单，默认关闭，可选 | 已核对 |
| 上传预处理 | https://bilibili.apifox.cn/api-23693239.md | 2026-12-06 | `utype=1` ≤100MB 单文件；否则分片；总上限 4GB、<5 小时 | 已核对 |
| 分片上传 | https://open.bilibili.com/doc/4/733a520a-c50f-7bb4-17cb-35338ba20500 | 2026-12-07 | `openupos.../video/v2/part/upload`；裸二进制；`part_number` 从 1 连续；除末片外等大，建议 10MB | 已核对 |
| 分片合片 | https://github.com/bilibili-openplatform/demo/blob/main/golang/main.go | 2026-12-07 | `member.bilibili.com/arcopen/fn/archive/video/complete`；全部分片成功后调用 | 官方示例已核对；逐接口页未单独存档 |
| 开放平台示例 | https://github.com/bilibili-openplatform/demo/blob/main/golang/main.go | 2026-12-07 | Go 示例覆盖 init → 单文件/分片 → complete → cover → add-by-utoken 顺序 | 仅作调用顺序参考 |
| 封面上传 | https://open.bilibili.com/doc/4/8243399e-50e3-4058-7f01-1ebe4c632cf8 ；https://bilibili.apifox.cn/api-23705555 | 2026-12-06 | jpeg/png ≤5MB；最低 960×600，建议 ≥1146×717 | 已核对 |
| 稿件提交 | https://open.bilibili.com/doc/4/f7fc57dd-55a1-5cb1-cba4-61fb2994bf0f | 2026-12-06 | `add-by-utoken`；ARC_BASE；提交即审核；返回 `resource_id`；无草稿接口 | 已核对 |
| 稿件编辑 | https://openhome.bilibili.com/doc/4/ddfbe54d-b4ab-340e-c698-933b9a3c619c | 2026-12-06 | 只能改元数据，不能换视频；编辑后重审 | 已核对 |

---

## 2. 微信公众号

### 2.1 官方获取凭据

- **普通凭据**：`GET https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=APPID&secret=APPSECRET`，返回 `access_token` 与 `expires_in`（目前 7200 秒内）。
- **稳定版凭据（推荐）**：`POST https://api.weixin.qq.com/cgi-bin/stable_token`，普通模式在有效期内重复调用不会刷新 token；强制刷新模式会让旧 token 失效。
- **调用位置**：官方明确「接口应在服务器端调用，不可在前端（小程序、网页、APP 等）直接调用」。
- **刷新策略**：token 全局唯一，重复获取会让旧 token 失效；官方建议中控服务器统一获取/刷新，其他业务服务器从存储读取，不要各自刷新。
- **凭据位置变化**：AppID/AppSecret 与 IP 白名单已从「微信公众平台 - 开发接口管理 - 基础配置」迁移到「微信开发者平台 - 我的业务 - 公众号/服务号 - 基础信息 - 开发密钥」。

### 2.2 账号接口权限

- `draft/add`、`draft/get`、`draft/update` 的「适用范围」表均为「公众号 ✔ / 服务号 ✔」，没有写「仅认证」。
- `freepublish/submit` 的适用范围为「公众号：仅认证 / 服务号：✔」；「仅认证」表示仅企业主体已认证账号可调用。
- 官方在发布接口页脚补充：**2025 年 7 月起，个人主体账号、企业主体未认证账号及不支持认证的账号将被回收调用权限**。
- 接口权限的实际开通情况要到「微信开发者平台 - 我的业务 - 公众号/服务号 - 接口管理 - 接口权限与额度」查看。

**结论**：草稿能力可以作为默认可用路径；发布能力必须按账号主体与认证状态判断，不能假设所有公众号都能 `freepublish`。

**权限按账号实测**：官方「适用范围」只说明公众号/服务号产品线可调用，不等于具体账号已经开通。真实账号必须看「微信开发者平台 → 我的业务 → 公众号/服务号 → 接口管理 → 接口权限与额度」，并以实际调用返回为准；缺权限通常表现为 `48001 api unauthorized`，桥接层统一映射为 `WECHAT_PERMISSION_DENIED`。未拿到账号前，这一项保持「待实测」，不把文档范围表当成账号已授权。

### 2.3 服务端调用与 IP 白名单

- 每个服务端 API 文档页都写明「接口应在服务器端调用，不可在前端直接调用」。
- 公众号的 IP 白名单规则比小程序更严：**只有白名单内的 IP 可以调用服务端 API，不局限于参数为 AppSecret 的接口**。
- 未加白名单的典型错误码是 `40164`（调用接口的 IP 地址不在白名单中）；第三方平台场景才是 `61004`。
- 配置路径：微信开发者平台 → 我的业务 → 公众号/服务号 → 基础信息 → 开发密钥 → API IP 白名单。
- 可能存在风险调用确认流程：平台返回 `89503` 并向管理员下发模板消息，管理员确认该 IP 后才能继续调用；管理员拒绝后 1 小时内该 IP 不能再次调用。

**实现要求**：调用方必须是固定出口 IP 的服务端；桌面端不能直接持有 AppSecret 调微信接口。若稿窗只做桌面端，应把微信调用放到作者自建/授权的中转服务，或明确标注「需要作者提供服务器与白名单 IP」。

### 2.4 正文图与封面上传

- **正文图**：`POST https://api.weixin.qq.com/cgi-bin/media/uploadimg?access_token=ACCESS_TOKEN`，`multipart/form-data`，字段 `media`；仅 jpg/png，**≤1MB**；返回 `url`（`mmbiz.qpic.cn`）。正文里的外部图片 URL 会被过滤，必须先用这个接口换成微信 URL。
- **封面/缩略图**：`POST https://api.weixin.qq.com/cgi-bin/material/add_material?access_token=ACCESS_TOKEN&type=thumb`，字段 `media`；官方限制 **缩略图 64KB，仅 JPG**；返回永久 `media_id`。
- **封面路径**：`type=thumb` 官方限制缩略图 64KB、仅 JPG，返回永久 `media_id`；`type=image` 支持 bmp/png/jpeg/jpg/gif、≤10MB，返回的也是永久 `media_id`。`draft/add` 的 `thumb_media_id` 只写「必须是永久 MediaID」，未明确允许 `type=image` 的 id 直接当封面。当前桥接先用 `type=image`（10MB 更适合现有封面），把真实账号是否接受列为待实测；若被拒，再降级为 `type=thumb` 的 ≤64KB JPG。
- **封面裁剪**：`draft/add` 支持 `cover_info.crop_percent_list`，图文消息支持 `2.35_1` 与 `1_1` 两种比例；不传则由平台处理。

**当前桌面桥接的选择**：桥接服务封面走 `material/add_material?type=image`，把返回的永久 `media_id` 作为 `thumb_media_id`，限制 10MB、支持 jpg/png。理由是 `type=image` 的 10MB 上限更适合作者现有封面；`type=thumb` 的 64KB JPG 严格程度仍按账号实测，若真实账号拒收 `type=image` 的 id，再降级为 `type=thumb`。正文图仍走 `media/uploadimg`，jpg/png ≤1MB。

**字数与大小限制，文档与实际返回分开记录**：

| 字段 | 官方文档 | 当前实现 | 仍需实测 |
|---|---|---|---|
| `title` | 总长度不超过 32 个字（2026-11-02 文档） | 生成器与桥接均按 32 字截断/拒绝；超出返回 `TITLE_TOO_LONG` | 真实接口对 32 字边界、emoji/组合字符的计数口径 |
| `content` | 少于 2 万字符、小于 1MB，JS 会被去除 | 桥接按 2 万字符与 1MB 预检；超出 `CONTENT_TOO_LONG` / `CONTENT_TOO_LARGE` | 微信实际返回是 `45002`、`45166` 还是静默截断 |
| `author` / `digest` | ≤16 / ≤120 字 | 当前不单独填写，使用平台默认 | 是否需要补 author/digest |
| 正文图 | jpg/png ≤1MB | 上传前按 MIME 与字节数拒绝 | `uploadimg` 对 1MB 边界是否严格 |
| 封面 | `type=image` ≤10MB；`type=thumb` 64KB JPG | 使用 `type=image`，≤10MB | `type=image` 的 id 能否稳定作为 `thumb_media_id` |

### 2.5 `draft/add`、`draft/get`、`draft/update`

**新增草稿 `draft/add`**

- `POST https://api.weixin.qq.com/cgi-bin/draft/add?access_token=ACCESS_TOKEN`
- body：`articles` 数组；`title` 必填、≤32 字；`author` ≤16 字；`digest` ≤120 字；`content` 必填、<2 万字符且 <1MB；`thumb_media_id` 在 `article_type=news` 时必填；`content_source_url` ≤1KB。
- 返回 `media_id`；草稿会出现在公众平台官网「草稿箱」，被群发或发布后从草稿箱移除。
- 正文图片必须来自 `media/uploadimg`，否则会被过滤。

**获取草稿 `draft/get`**

- `POST https://api.weixin.qq.com/cgi-bin/draft/get?access_token=ACCESS_TOKEN`
- body：`media_id`。
- 返回 `news_item` 数组，含 `title`、`author`、`digest`、`content`、`thumb_media_id`、`url`（草稿临时链接）等；可用于「草稿箱重开」比对。
- 每日限额 500 次（新注册账号）。

**更新草稿 `draft/update`**

- `POST https://api.weixin.qq.com/cgi-bin/draft/update?access_token=ACCESS_TOKEN`
- body：`media_id`、`index`（第一篇为 0）、`articles`（整篇图文对象）。
- 返回 `errcode`/`errmsg`；`media_id` 不变，属于同稿更新。
- 实现上按「全量重传」处理：未修改的字段也传原值，避免可选字段被清空；官方未承诺省略字段会保留。
- 每日限额 1000 次（新注册账号）；`draft/add` 也是 1000 次/日。

**发布接口（只核查，不调用）**

- `POST https://api.weixin.qq.com/cgi-bin/freepublish/submit?access_token=ACCESS_TOKEN`，body `media_id`。
- 返回 `errcode=0` 只代表「发布任务提交成功」，不代表发布完成；结果通过 `PUBLISHJOBFINISH` 事件推送，`publish_status` 可能为 0 成功、1 发布中、2 原创失败、3 常规失败、4 平台审核不通过等。
- 适用范围为「公众号：仅认证 / 服务号：✔」，且 2025 年 7 月起未认证主体会被回收权限。

### 2.6 桌面桥接的落地边界（2026-12-07）

稿窗桌面端不再持有公众号 AppID/AppSecret，也不直连 `api.weixin.qq.com`。实际链路是：

1. 作者自建 `tools/wechat-draft-bridge`，在服务端环境变量里放 `WECHAT_MP_APPID` / `WECHAT_MP_APPSECRET`，并把出口 IP 加进公众号 API IP 白名单。
2. 桌面端公众号卡片只填写桥接服务地址与访问令牌；令牌经 `safeStorage` 加密，地址要求远程 HTTPS、回环允许 HTTP。
3. 卡片把 `bodyImageIds` 与 `coverAssetId` 分开传给主进程；主进程读本地素材、转 base64，正文图与封面上传是两条独立路径。
4. 第一次保存返回草稿 `media_id` 与封面永久素材 ID；再次保存携带同一 `media_id` 走 `draft/update`，不新建。
5. 保存后立即 `draft/get` 回读，分别比对标题、正文、封面素材 ID、草稿 ID；任一项不符或超时，保留已知草稿 ID 并标记「待核对」，不自动重试新建。
6. 发布/群发入口不接；卡片只提供「打开公众号官方页」，由作者本人完成最终发布。

本地假微信服务（`tests/fixtures/wechat/fake-wechat-api.mjs`）只模拟 `token`、`uploadimg`、`add_material`、`draft/add`、`draft/update`、`draft/get` 六个端点，用于自动化验收，不代表真实账号权限。

### 2.7 微信公众号核查表

| 项目 | 来源 | 核查日期 | 结论 | 状态 |
|---|---|---|---|---|
| 获取普通凭据 | https://developers.weixin.qq.com/doc/service/api/base/api_getaccesstoken.html | 2026-12-06 | `GET /cgi-bin/token`；7200 秒；必须服务端调用 | 已核对 |
| 获取稳定版凭据 | https://developers.weixin.qq.com/doc/subscription/api/base/api_getstableaccesstoken.html | 2026-12-06 | `POST /cgi-bin/stable_token`；推荐；普通/强制刷新两种模式 | 已核对 |
| 凭据与白名单迁移 | https://developers.weixin.qq.com/doc/subscription/guide/dev/migration.html | 2026-12-06 | AppSecret、IP 白名单迁到微信开发者平台；未加白名单返回 40164 | 已核对 |
| 账号接口权限 | https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html ；https://developers.weixin.qq.com/doc/subscription/api/public/api_freepublish_submit.html | 2026-12-06 | 草稿接口公众号/服务号均可；发布仅认证公众号/服务号；2025-07 起未认证主体回收发布权限 | 已核对 |
| 服务端调用 | 同上各 API 文档页 | 2026-12-06 | 接口应在服务器端调用，不可在前端直接调用 | 已核对 |
| IP 白名单 | https://developers.weixin.qq.com/doc/oplatform/developers/dev/api/ ；https://developers.weixin.qq.com/doc/subscription/guide/dev/migration.html | 2026-12-06 | 公众号所有服务端 API 受 IP 白名单限制；路径与 40164 | 已核对 |
| 正文图上传 | https://developers.weixin.qq.com/doc/subscription/api/material/permanent/api_uploadimage.html | 2026-12-06 | `media/uploadimg`；jpg/png ≤1MB；返回 mmbiz URL；外部图被过滤 | 已核对 |
| 封面上传 | https://developers.weixin.qq.com/doc/subscription/api/material/permanent/api_addmaterial | 2026-12-06 | `type=thumb` 64KB JPG；`type=image` 10MB；`thumb_media_id` 需永久 MediaID | 已核对；64KB 严格程度待实测 |
| 新增草稿 | https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html | 2026-12-06 | title≤32、author≤16、digest≤120、content<2 万字符/<1MB；返回 media_id | 已核对 |
| 获取草稿 | https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_getdraft.html | 2026-12-06 | `draft/get`；返回 news_item 与临时 url；500 次/日 | 已核对 |
| 更新草稿 | https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_update.html | 2026-12-06 | `draft/update`；media_id + index + articles；同稿更新；1000 次/日 | 已核对 |
| 发布草稿 | https://developers.weixin.qq.com/doc/subscription/api/public/api_freepublish_submit.html | 2026-12-06 | 仅认证公众号/服务号；异步结果；属于「发布」，必须停在确认前 | 已核对；不调用 |

---

## 3. 可商用的 GitHub 参考

| 仓库 | 具体提交 | LICENSE | 能借鉴的部分 | 不采用/限制 |
|---|---|---|---|---|
| `wechatpy/wechatpy` | `a695b89891e0473113c946a3a44d948fcf217404`（2026-03-07） | MIT（LICENSE 文本已核对） | `wechatpy/client/api/draft.py` 的 `add/get/update/count/batchget` 方法划分、`draft/add` 的 `articles` 组装、`draft/update` 的 `media_id + index + articles` 参数形态、`draft/get` 的 media_id 请求方式；可作为 TypeScript 客户端接口设计的对照 | 其 `draft.py` 仍只组装旧字段（title/author/digest/content/content_source_url/thumb_media_id/need_open_comment/only_fans_can_comment），没有 `article_type`、`cover_info`、`image_info`；不能直接满足 2026 文档。仅参考结构与命名，不复制 Python 运行时 |
| `SocialSisterYi/bilibili-API-collect` | 仓库已归档（默认分支 `deprecated`） | **无 LICENSE**（GitHub API `license: null`） | 无 | **排除**：无许可证不能商用；且它覆盖的是社区 Web API，不是开放平台投稿 |
| `shynome/openapi-bilibili` | `15d58019fbc19f6486d63d5771104e9644da04e6`（2026-08-10） | MIT | Go 客户端的请求/响应封装可读 | **不适用**：仓库只有 H5/直播相关接口，没有开放平台 `archive` 投稿链路 |
| `Jannchie/bilibili-openapi` | 仓库已归档 | NOASSERTION（非标准许可证） | 无 | **排除**：许可证不明确，且只是 OpenAPI 定义，不是投稿实现 |
| `3810220770/bili-open-mcp-bilibili-mcp-server` | `33ec025b50a65da7255952d80717d9d3206106fd`（main，2026-12-07 查询） | MIT（LICENSE 已核对） | `examples/video_upload.py` 的完整调用顺序：`video/init` 取 `upload_token` → 单文件 ≤100MB 或 10MB 等大分片、`part_number` 从 1 → `video/complete` 合片 → `cover/upload` 取 `data.url` → `add-by-utoken` 提交；`archive/cover` 的 multipart 字段名与响应取值 | 只借鉴流程与字段，不复制 Python/MCP 运行时；示例直接调用 `add-by-utoken`，本实现必须停在提交审核前等作者确认；未见分片失败重试与断点续传细节 |

**结论**：微信公众号有可商用参考（`wechatpy`，MIT），但需要按 2026 文档补齐字段；B 站新增一个可商用参考 `3810220770/bili-open-mcp-bilibili-mcp-server`（MIT），只能借鉴 `video_upload.py` 的调用顺序与字段，不能直接复用其提交审核行为。其余 B 站仓库要么无许可证、要么不覆盖开放平台投稿。

---

## 4. 真人验收表

### 4.1 统一测试素材

| 编号 | 素材 | 要求 |
|---|---|---|
| M1 | 验收视频 | 20–30 秒、1080p、H.264/AAC 的 MP4；文件 <100MB（兼顾 B 站单文件上传路径）；画面含可识别的「稿窗验收」字样 |
| M2 | B 站封面 | 1146×717 JPG，<5MB；另备一张 960×600 最低尺寸图 |
| M3 | 微信图片 | 封面 2.35:1 与 1:1 各一张；`thumb` 用 JPG ≤64KB；正文图 2 张 JPG ≤1MB |
| M4 | 验收文案 | 标题含日期与平台名；正文含版本号 `v0.1.0`、命令 `npm test`、限制「仅 Windows」；用于核对事实保留与回读一致性 |

### 4.2 授权代号

| 代号 | 授权/前置 |
|---|---|
| A-BW | 作者本人的 B 站账号扫码登录；使用独立会话分区，不共享其他平台登录态 |
| A-BO | B 站开放平台入驻 + 创建应用 + 申请 `ARC_BASE` + 作者完成 OAuth 授权；与 A-BW 的网页登录态不是一回事 |
| A-WX | 公众号管理员/开发者权限；AppID/AppSecret；固定出口 IP 已加入 API IP 白名单 |
| A-DY | 作者本人的抖音创作者账号扫码登录 |
| A-KS | 作者本人的快手创作者账号扫码登录 |
| A-YT | 作者本人的 Google 账号 + Google Desktop OAuth Client ID/Secret；OAuth 同意屏可完成授权 |

### 4.3 验收表

| 编号 | 平台·动作 | 授权/前置 | 测试素材 | 操作步骤 | 预期回执 | 必须停下等待作者 | 当前状态 |
|---|---|---|---|---|---|---|---|
| B-01 | B 站·登录 | A-BW | 无 | 打开 B 站卡片 → 扫码/验证码登录 → 回到投稿页 | 页面显示头像/昵称，状态为 `editor_ready`；未出现登录弹窗 | 出现滑块、短信、实名、人脸或账号不是作者指定账号 | 待实测（无账号） |
| B-02 | B 站·填稿 | A-BW | M1+M2+M4 | 填标题、简介、分区、标签、封面；不点投稿 | 标题/简介/标签/分区回读一致；封面预览可见；`publishClickCount=0` | 出现风控/内容校验/分区不可选 | 待实测 |
| B-03 | B 站·上传视频 | A-BW | M1 | 选择本地 MP4 → 等待上传/转码 | 出现上传完成/预览；无「上传中/转码中/上传失败」；不点「立即投稿」 | 上传失败、转码失败、超过 4GB 或 5 小时 | 待实测 |
| B-04 | B 站·存草稿→退出→重开 | A-BW | M1+M2+M4 | 点「存草稿」（若存在）→ 关闭卡片 → 重开 `https://member.bilibili.com/platform/upload-manager/article` → 稿件管理 → 草稿箱 → 打开同一条 | 草稿箱出现条目；标题/封面/分区一致；重开后字段仍一致；记录草稿时间与页面提示 | 页面没有草稿按钮、草稿箱为空、视频丢失、重开后内容不一致 | 待实测；按钮与保留规则是证据缺口 |
| B-05 | B 站开放平台·上传到提交前 | A-BO | M1+M2+M4 | 建应用并授权 → `video/init` 拿 `upload_token` → 分片/合片 → 封面上传 | 拿到 `upload_token` 与封面 URL；**停在 `add-by-utoken` 之前**，不产生 `resource_id` | 应用未审核、scope 未开通、签名失败、投稿需要图片验证（123050/123051） | 待实测（无开放平台应用） |
| W-01 | 公众号·创建草稿 | A-WX | M3+M4 | 获取 token → `media/uploadimg` 上传 2 张正文图 → `material/add_material?type=thumb` 上传封面 → `draft/add` | 返回 `media_id`；官网草稿箱可见；`draft/get` 的 title/content/thumb_media_id 与写入一致 | IP 未加白名单（40164）、token 失效、封面超 64KB、正文图超 1MB、内容校验失败 | 待实测（无测试公众号） |
| W-02 | 公众号·草稿箱重开 | A-WX | W-01 产物 | 用 `draft/get` 读取同一 `media_id`；同时在官网草稿箱打开 | `news_item[0]` 的标题、正文、封面 id 与写入一致；记录临时 `url` | `40007 invalid media_id`、正文图变成外链、封面丢失 | 待实测 |
| W-03 | 公众号·同稿更新 | A-WX | W-01 产物 + 修改后的 M4 | `draft/update` 传同一 `media_id`、`index=0`、完整 `articles`；再 `draft/get` | `errcode=0`；`media_id` 不变；重读显示新标题/新正文；旧段落不残留 | `40114 invalid index`、`45166 invalid content`、更新后又生成新草稿 | 待实测 |
| W-04 | 公众号·凭据与白名单自检 | A-WX | 无 | 从固定出口 IP 调 `stable_token`；记录返回码 | 成功返回 `access_token`；若 `40164`，记录出口 IP 并请作者加白名单 | 出现 `40164`/`89503`；作者未提供固定出口 IP | 待实测；需作者配置 |
| D-01 | 抖音·填稿 | A-DY | M1+M2+M4 | 打开抖音创作页 → 上传视频 → 填标题/简介/话题 → 不点发布 | 字段回读一致；`stage=filled_awaiting_confirm`；`publishClickCount=0` | 扫码/滑块/短信验证；页面改版；上传失败 | 待实测（无账号） |
| D-02 | 抖音·存稿路径 | A-DY | D-01 产物 | 页面有明确「存草稿」按钮时点击 → 退出 → 打开 `https://creator.douyin.com/creator-micro/content/manage` → 重开草稿核对 | 有按钮：`draft_save_requested` → 重开后 `draft_text_verified`；无按钮：`fallback_exported`，导出含 `manifest.json` 与 `caption.txt` | 没有草稿按钮、草稿箱不显示、重开后文案不一致 | 待实测；按钮随账号/版本变化 |
| K-01 | 快手·填稿 | A-KS | M1+M2+M4 | 打开快手发布页 → 上传视频 → 填合并「描述」（标题+简介+话题）→ 不点发布 | 合并文案 ≤1000 字、话题 ≤3 个；回读一致；`stage=filled_awaiting_confirm` | 登录/滑块/短信；页面改版；超长 | 待实测（无账号） |
| K-02 | 快手·存稿路径 | A-KS | K-01 产物 | 有草稿按钮时保存 → 退出 → 打开 `https://cp.kuaishou.com/article/manage/video?status=2&from=publish` → 重开核对 | 有按钮：`draft_save_requested` → `draft_text_verified`；无按钮：`fallback_exported` | 没有草稿按钮、草稿箱为空、重开后文案不一致 | 待实测；按钮随账号/版本变化 |
| Y-01 | YouTube·确认后私密上传 | A-YT | M1+M2+M4 | 配置 OAuth Client → 系统浏览器授权 → 回显频道 → 确认标题与「私密」→ 上传 → 查可见性 → 可选封面 | 返回 `videoId`；`videos.list` 的 `privacyStatus=private` 且 `privacyVerified=true`；封面成功则 `thumbnailApplied=true`；记录 Studio URL | 频道不是作者指定频道；隐私不是 private；`unknown_timeout`；OAuth 未授权/被拒 | 待实测（无 OAuth 凭据） |

**桌面桥接的模拟验收与真人验收分开**：W-01～W-03 在本地假微信服务上已经能跑通“带图创建 → 同稿更新 → 回读成功/失败”，但这只证明桥接协议与桌面卡片正确，不证明作者账号有草稿权限、IP 已加白名单、封面 `type=image` 被真实接口接受。真实账号仍按 W-01～W-04 由作者配合执行；没有账号时交付步骤、预期回执和证据缺口，不写“已验证”。

### 4.4 统一停机规则

以下情况必须停止自动化，保留本地稿件，等待作者本人处理：

1. **登录/身份**：扫码、短信、滑块、实名、人脸、账号被限制。
2. **账号/主体选择**：B 站投稿账号、微信公众号主体、YouTube 频道不是作者指定对象。
3. **发布/审核**：任何「发布」「立即投稿」「群发」「提交审核」「Publish」「Post」按钮；B 站 `add-by-utoken`；微信 `freepublish/submit`；抖音/快手发布按钮。
4. **凭据/白名单**：AppSecret 获取、IP 白名单配置、管理员确认（89503）、开放平台应用审核/scope 开通。
5. **内容合规**：平台提示封面不合规、正文图片被过滤、内容审核不通过、原创声明失败。
6. **结果不确定**：上传超时、网络中断、接口超时且无法确认是否成功；先到平台核对，禁止自动重试。
7. **真实数据**：涉及作者未公开的产品、客户素材、真实账号数据时，先确认授权范围。

### 4.5 证据缺口

- **B 站网页草稿**：当前 PC 投稿页「存草稿」按钮是否存在、文案、位置；草稿是否保留视频文件；保留时长与数量上限；跨窗口/跨机器重开是否一致。
- **B 站开放平台**：应用审核时长、`ARC_BASE` 实际开通结果、沙盒环境是否可用、封面上传返回字段、投稿是否触发图片验证（123050/123051）、非正式会员 5 篇/日的实际计数口径。
- **微信公众号**：测试号是否支持草稿三接口；`type=image` 的 `media_id` 能否直接作为 `thumb_media_id`；64KB 封面限制是否严格执行；`draft/update` 省略可选字段是否保留；IP 白名单生效延迟；作者账号是否受 2025-07 发布权限回收影响。
- **抖音/快手**：草稿按钮是否出现完全取决于账号与页面版本；没有真实账号无法确认当前版本；草稿箱重开后视频/封面是否保留。
- **YouTube**：OAuth Client 是否处于测试模式、测试用户是否已添加；私密上传后 `videos.list` 的可见性回执；封面是否被拒。

---

## 5. 对实现的直接影响

1. **B 站要拆成两条链路**：网页链路只做「填入 + 存草稿 + 重开核对」；开放平台链路只做「上传 + 封面 + 停在提交审核前」。不要把 `add-by-utoken` 包装成「保存草稿」。
2. **微信公众号按「草稿优先」设计**：`draft/add` 成功即交付；`draft/get` 作为重开凭证；`draft/update` 用同一 `media_id` 做同稿更新；发布接口不接。
3. **微信桌面端不能直连**：AppSecret 和 IP 白名单决定了调用必须落在固定出口 IP 的服务端；桌面端只保存草稿内容与回执，不保存明文密钥。当前实现把调用收口到 `tools/wechat-draft-bridge`，桌面端只配置桥接地址与加密令牌。
4. **图片管线要先做约束**：微信正文图 ≤1MB、封面 thumb ≤64KB JPG；B 站封面 ≤5MB 且 ≥960×600。上传前先压缩/裁剪，失败时给出可操作的提示，不要静默换图。
5. **B 站 token 过期时间按时间戳处理**：`expires_in` 是 UTC 时间戳，不是 7200 秒；刷新逻辑要用 `refresh_token`，且每个 refresh_token 只能使用一次。
6. **所有平台统一「只填不发」守卫**：发布/提交审核按钮一律硬拒绝；结果不确定时进入 `unknown_timeout`，只核对、不重试。
