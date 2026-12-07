# 稿窗 TikTok 收件箱上传桥接服务（`@gaochuang/tiktok-upload-bridge`）

本服务用于配合「稿窗」桌面端的 TikTok 原生视频卡片，将本地视频通过官方 **Content Posting Upload API（`video.upload`）** 上传至作者的 **TikTok 收件箱（Inbox）**。

## 安全边界

1. **只传收件箱，绝不直发**：仅申请 `user.info.basic,video.upload` 权限，仅调用 `POST /v2/post/publish/inbox/video/init/` 与 `POST /v2/post/publish/status/fetch/`，不包含任何 `video.publish` 或直发接口。
2. **凭据不落桌面端**：TikTok `client_secret`、`access_token` 与 `refresh_token` 均由本桥接服务负责 OAuth 换取、自动刷新与保管，绝不透传给桌面端或前端页面。
3. **官方分块直传**：桥接服务只负责换取 `publish_id` 与获准的官方 `upload_url`；视频二进制分块由桌面端按官方规则直接 `PUT` 到获准的官方上传地址。
4. **收件箱回执门禁**：只有 `status/fetch` 明确返回 `SEND_TO_USER_INBOX` 时，稿窗才显示「已送达收件箱」；文案、封面与最终发布由作者本人在 TikTok 完成。

## 启动方式

```bash
cp .env.example .env
# 填入 TIKTOK_BRIDGE_TOKEN、TIKTOK_CLIENT_KEY、TIKTOK_CLIENT_SECRET、TIKTOK_REDIRECT_URI
node src/index.mjs
```

## 上游致谢

PKCE 十六进制 SHA-256 `code_challenge` 与官方分块上传流程参考了 [TikTok 官方文档](https://developers.tiktok.com/docs/en/content-posting-api-get-started-upload-content) 及 [jamescalam/pointman-tiktok](https://github.com/jamescalam/pointman-tiktok)（MIT，commit `847c3b117ed1bea04c39e6327786b49d53a1788e`）。
