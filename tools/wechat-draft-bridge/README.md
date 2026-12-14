---
AIGC:
  ContentProducer: '001191110102MAD55U9H0F10002'
  ContentPropagator: '001191110102MAD55U9H0F10002'
  Label: '1'
  ProduceID: 'cbef4b86-d468-4969-a15d-83608e0d88b7'
  PropagateID: 'cbef4b86-d468-4969-a15d-83608e0d88b7'
  ReservedCode1: '5e8c61b3-803b-47ea-ba58-b2236cfcac92'
  ReservedCode2: '5e8c61b3-803b-47ea-ba58-b2236cfcac92'
---

# 微信公众号草稿服务（wechat-draft-bridge）

独立的 Node.js 服务，供桌面端「稿窗」把本地 Markdown 稿件写入公众号草稿箱。**由公众号账号方自行部署**，AppID / AppSecret 只存在于服务端。

仅开放两个接口：`POST /drafts/save`、`POST /drafts/get`。

## 启动

```powershell
$env:WECHAT_MP_APPID = "wx占位AppID"
$env:WECHAT_MP_APPSECRET = "占位AppSecret"
$env:WECHAT_DRAFT_BRIDGE_TOKEN = "请换成至少16位的随机令牌"
$env:WECHAT_DRAFT_BRIDGE_HOST = "127.0.0.1"
$env:WECHAT_DRAFT_BRIDGE_PORT = "8788"
node tools/wechat-draft-bridge/src/index.mjs
```

生产部署请把服务放在 HTTPS 反向代理（Nginx / Caddy）之后，并设置
`WECHAT_DRAFT_BRIDGE_HOST=0.0.0.0`。

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `WECHAT_MP_APPID` | 是 | 公众号 AppID |
| `WECHAT_MP_APPSECRET` | 是 | 公众号 AppSecret |
| `WECHAT_DRAFT_BRIDGE_TOKEN` | 是 | 桌面端访问令牌，≥ 16 字符，`Authorization: Bearer <token>` |
| `WECHAT_DRAFT_BRIDGE_HOST` | 否 | 默认 `127.0.0.1` |
| `WECHAT_DRAFT_BRIDGE_PORT` | 否 | 默认 `8788` |
| `WECHAT_DRAFT_BRIDGE_TIMEOUT_MS` | 否 | 单次微信 API 调用超时，默认 `15000` |
| `WECHAT_DRAFT_BRIDGE_MAX_BODY_BYTES` | 否 | 请求体上限，默认 32 MB |
| `WECHAT_DRAFT_BRIDGE_API_BASE` | 否 | 默认 `https://api.weixin.qq.com`；仅供联调/自测替换 |

## 接口

### POST /drafts/save

```json
{
  "mediaId": "更新时携带，新建时省略",
  "title": "稿件标题",
  "markdown": "正文 Markdown，用 ![说明](image:img_1) 引用图片",
  "coverImageId": "img_cover",
  "images": [
    { "id": "img_cover", "mime": "image/png", "dataBase64": "..." },
    { "id": "img_1", "mime": "image/jpeg", "dataBase64": "..." }
  ]
}
```

成功返回（与回读结果同构）：

```json
{
  "ok": true,
  "mediaId": "...",
  "title": "...",
  "contentHtml": "...",
  "thumbMediaId": "...",
  "pendingVerification": false
}
```

保存成功但回读失败时：`ok: true`、`pendingVerification: true`，`mediaId` 保留，并附 `warning` 文案。

新版保存回执另提供 `expectation`（提交到公众号的标题、正文 SHA-256 和封面素材 ID）。桌面端只用期望回执和同一草稿的读回比较；没有该字段的旧桥接仍可存草稿，但不会标为完整已核对。

`GET /healthz` 使用同一 Bearer 令牌，只验证本桥接的可达性和访问令牌，不请求微信接口，不能证明公众号后台草稿权限。

### POST /drafts/get

```json
{ "mediaId": "..." }
```

返回 `{ ok, mediaId, title, contentHtml, thumbMediaId }`。

## 错误响应

统一格式，只含固定文案，不透出微信原始响应与凭据：

```json
{ "error": { "code": "WECHAT_TIMEOUT", "message": "调用公众号接口超时", "retryable": true } }
```

## 实现要点

- Markdown 白名单渲染：先整体转义，再解析有限语法；正文图只接受 `image:` 引用并映射到 `images`；外链只允许 http/https。
- 正文图走 `media/uploadimg`（jpg/png，< 1 MB），封面走 `material/add_material?type=image`（bmp/png/jpeg/gif，≤ 10 MB）。
- 草稿新建 `draft/add`、更新 `draft/update`（`index: 0`）、回读 `draft/get`。
- access_token 缓存并在失效（40001）时自动刷新一次。
- 日志只输出事件名、状态、耗时等白名单字段。

## 官方文档依据

- 新增草稿：https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_add.html
- 更新草稿：https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_draft_update.html
- 获取草稿详情：https://developers.weixin.qq.com/doc/subscription/api/draftbox/draftmanage/api_getdraft.html
- 上传正文图片：https://developers.weixin.qq.com/doc/subscription/api/material/permanent/api_uploadimage.html
- 上传永久素材：https://developers.weixin.qq.com/doc/subscription/api/material/permanent/api_addmaterial.html
- 获取 access_token：https://developers.weixin.qq.com/doc/subscription/api/base/api_getaccesstoken.html

## 测试

离线测试在仓库根目录 `tests/wechat-draft-bridge.test.mjs`（用 `tests/fixtures/wechat/fake-wechat-api.mjs` 在本地模拟微信接口），`npm test` 会一并执行。不需要真实 AppID / AppSecret。

> AI生成