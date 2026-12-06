# 稿窗第二轮收尾交接

从当前工作树的 `ai/platform-capability-audit` 继续。这里已有你的调研、QoderWorkCN 的七平台集成版，以及 TeleAgent 的独立公众号草稿服务和桌面桥接客户端。实际剩余工作是把桥接客户端接到公众号卡片，补齐回归和打包验收。

## 1. 公众号草稿闭环

- 将应用正常入口接到 `src/main/services/wechat-draft-client.ts` 与 `tools/wechat-draft-bridge`。公众号配置页使用桥接服务地址和访问令牌。公众号 AppSecret 由桥接服务的运行环境提供，桌面端经系统安全存储保存桥接令牌。联调使用本地假微信服务。
- 从稿窗的素材绑定传入正文图片和所选封面。第一次保存时让服务上传图片并取得封面永久素材 ID，再用 `draft/add` 获得草稿 `media_id`。再次保存使用同一草稿 ID 更新。当前 `WechatMpCard.tsx` 会把草稿 ID 作为封面 ID，且所选封面仅用于预览，这两个问题要通过完整链路消除。
- 微信侧的 `draft/get` 走 POST 请求，从 `news_item` 读取。把「已保存，待核对」和「已核对」分别持久化。只有同一草稿 ID 的回读标题、正文和封面均符合预期时，才写入「已核对」。超时或回读不符时保留已知的草稿 ID，先核对再重试。校验要覆盖错误字段与测试素材原样保留。
- 无服务配置或缺少权限时，保留本地稿件并显示可操作的失败原因。发布与群发留给作者。业务入口切换完成后，清理原有公众号直连调用及对应的旧契约模拟，保留有价值的测试覆盖。

## 2. 回归与文档

- Freebuff 的成果在 `2a4b46d9eaaad46932b08459a8221298f234cf74`。按提交读取测试和验收脚本，适配当前 v4 存档、v5 未来版只读和七平台清单。保留旧五平台隔离、YouTube 缩放与确认、保存后重启恢复等场景。
- WorkBuddy 的完整 B 站用例和交接在 `852a086582d05a29633b8a3c965de9bb21ebc508`。将当前集成遗漏的 DOM 与回执用例纳入，保留集成分支已有改动。B 站保持网页填稿与上传，草稿入口存在才可存稿，重开后按实际信息核对，视频和封面待作者人工复核。拿不到真实账号时，交付明确的待测步骤。
- 更新既有调研文档。B 站分片与合片地址对照[分片文档](https://open.bilibili.com/doc/4/733a520a-c50f-7bb4-17cb-35338ba20500)和[开放平台示例](https://github.com/bilibili-openplatform/demo/blob/main/golang/main.go)。补充 [bili-open-mcp 的 MIT 示例](https://github.com/3810220770/bili-open-mcp-bilibili-mcp-server/blob/main/examples/video_upload.py)，仅供后续 API 开发参考。公众号草稿权限按账号实测，字数限制区分文档与实际返回。

## 3. 交付标准

运行 `npm ci`、`npm run build`、`npm test`、`npm run pack:dir`。用隔离的 `--data-dir` 启动 Windows 测试包，从公众号卡片实测带图创建、同稿更新、回读成功及回读失败。再验七个平台入口和原有流程。打包时明确桌面 EXE 和独立桥接服务各自的交付位置与启动方式。记录模拟、Windows 实窗与真实账号分别验证到哪一步。

只在豆包当前分支本地提交。回复提交哈希、测试通过数、实窗结果、测试包路径和仍需作者配合的真实账号项目。正式 EXE 和 GitHub 部署留给下一次集成验收。
