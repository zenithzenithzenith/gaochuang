# Third-Party Notices and Licenses (稿窗 / GaoChuang)

This distribution incorporates or references the following third-party open-source projects. The root LICENSE applies only to GaoChuang Team-owned original contributions. File paths below identify affected or related repository code; a reference does not mean every listed file is a verbatim copy of upstream code. Full license texts and upstream notices are preserved in this `licenses/` directory and shipped alongside the packaged Windows application.

## Runtime Dependency

1. **@simple-post/sdk** (`1.5.0`, pinned exact)
   - Repository: https://github.com/simple-post/core (reference HEAD at audit: `ac8025a6bf5d89e43ce4cabdcf7a178b8d14899a`)
   - License: MIT (`simple-post-sdk-MIT.txt`)
   - Usage: YouTube Data API v3 private-only video upload and metadata validation in the Electron main process.
   - Affected files: src/main/services/youtube-service.ts; dependency metadata: package.json and package-lock.json.

## Referenced Upstream Form Flows & Fill-Only Guard Concepts (Rewritten in TypeScript)

The Douyin, Kuaishou, Bilibili, and WeChat Channels (`wechat-channels`) adapters in `src/main/adapters/` are clean TypeScript implementations for Electron `WebContentsView` + CDP without Playwright, Python, auto-login, original-declaration clicks, or publish-click code. Selector sets, Shadow DOM / Wujie traversal, upload-completion checks, field limits, and the fill-only click allowlist policy reference the following MIT-licensed projects:

2. **huiguyy/douyin-fill**
   - Repository: https://github.com/huiguyy/douyin-fill
   - Audited commit: `3b6d1352761575bc6226583eda926722521f5ea5`
   - Related code: src/main/adapters/douyin.ts.
   - License & Notice: MIT (`douyin-fill-MIT.txt`), Notice (`douyin-fill-NOTICE.txt`)

3. **huiguyy/kuaishou-fill**
   - Repository: https://github.com/huiguyy/kuaishou-fill
   - Audited commit: `f51e4ba0802815dccd828a6fad0732b1c98f54c7`
   - Related code: src/main/adapters/kuaishou.ts.
   - License & Notice: MIT (`kuaishou-fill-MIT.txt`), Notice (`kuaishou-fill-NOTICE.txt`)

4. **dreammis/social-auto-upload**
   - Repository: https://github.com/dreammis/social-auto-upload
   - Audited commit: `ea113097bd14956975129f0008ecccd221d02218`
   - Related code: src/main/adapters/douyin.ts, src/main/adapters/kuaishou.ts, and src/main/adapters/wechat-channels.ts.
   - License: MIT (`SAU-MIT.txt`)
   - Usage: Referenced for Kuaishou fallback selectors, login/verification signals, and WeChat Channels (`channels.weixin.qq.com`) Wujie micro-frontend editor selectors, real-name verification dialog checks, and short-title constraints.

5. **oil-oil/video-publisher-skill**
   - Repository: https://github.com/oil-oil/video-publisher-skill
   - Audited commit: `a3155191f8ade0f70ddb4456f7500ddf78dbb37e`
   - Related code: src/main/adapters/wechat-channels.ts.
   - License: MIT (`video-publisher-skill-MIT.txt`)
   - Usage: Referenced for WeChat Channels (`wechat-channels`) QR scan state detection, Wujie lifecycle activation, Shadow DOM file injection, upload readiness signals, unified/legacy cover crop modal flows, and final publish/original-declaration safety guardrails.

6. **ZJU-REAL/Easel** (acknowledged via `douyin-fill` / `kuaishou-fill` NOTICE)
   - Repository: https://github.com/ZJU-REAL/Easel
   - Referenced revision in upstream NOTICE: `011e10d86711c7ace3cbb01153f8915dbd018020`
   - License: Apache License 2.0 (`Easel-Apache-2.0.txt`)

7. **svyatov/devto-client**
   - Repository: https://github.com/svyatov/devto-client
   - Audited commit: `a7e5b1e4df074bf8c4b29831361e80f4dd091d80`
   - Affected file: src/main/services/devto-service.ts.
   - License: MIT (`devto-client-MIT.txt`)
   - Usage: Referenced for Forem API v1 request headers (`api-key`, `Accept: application/vnd.forem.api-v1+json`), unpublished article listing (`/api/articles/me/unpublished`), create/update payload conventions, and response parsing in `src/main/services/devto-service.ts`.

8. **RyanYipeng/SyncCaster**
   - Repository: https://github.com/RyanYipeng/SyncCaster
   - Audited commit: `7ba05f4870b9ae25d55ca8acdf1bfeba08045802`
   - Related code: src/main/adapters/juejin.ts and src/main/adapters/zhihu.ts.
   - License: MIT (`SyncCaster-MIT.txt`)
   - Usage: Referenced for Juejin (`juejin.cn/editor/drafts/new?v=2`, ByteMD / CodeMirror 5 editor selectors) and Zhihu (`zhuanlan.zhihu.com/write`, Draft.js rich-text editor selectors, HTML vs Markdown paste strategy, and format-parse confirmation guard) in `src/main/adapters/juejin.ts` and `src/main/adapters/zhihu.ts`.

9. **jamescalam/pointman-tiktok**
   - Repository: https://github.com/jamescalam/pointman-tiktok
   - Audited commit: `847c3b117ed1bea04c39e6327786b49d53a1788e`
   - Related code: src/shared/tiktok.ts, src/main/services/tiktok-service.ts, and tools/tiktok-upload-bridge/src/bridge.mjs.
   - License: MIT (`pointman-tiktok-MIT.txt`)
   - Usage: Referenced for TikTok Login Kit for Desktop PKCE hex SHA-256 `code_challenge`, redirect URL parsing, Content Posting Upload API (`video.upload`) chunking plan (`5 MiB..64 MiB`, trailing remainder up to `128 MiB`, `416` `Content-Range` resync), and `SEND_TO_USER_INBOX` status handling in `src/shared/tiktok.ts`, `src/main/services/tiktok-service.ts`, and `tools/tiktok-upload-bridge/`.

## Platform Trademarks

Douyin (抖音), Kuaishou (快手), Bilibili (哔哩哔哩), YouTube, Xiaohongshu (小红书), CSDN, WeChat Official Accounts (公众号), WeChat Channels (微信视频号), DEV Community / Forem, Juejin (稀土掘金), Zhihu (知乎专栏), and TikTok are trademarks of their respective owners. GaoChuang is an independent desktop authoring tool and is not affiliated with or endorsed by any of these platforms.
