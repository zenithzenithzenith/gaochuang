# Third-Party Notices and Licenses (稿窗 / GaoChuang)

This distribution incorporates or references the following third-party open-source projects. Full license texts and upstream notices are preserved in this `licenses/` directory and shipped alongside the packaged Windows application.

## Runtime Dependency

1. **@simple-post/sdk** (`1.5.0`, pinned exact)
   - Repository: https://github.com/simple-post/core (reference HEAD at audit: `ac8025a6bf5d89e43ce4cabdcf7a178b8d14899a`)
   - License: MIT (`simple-post-sdk-MIT.txt`)
   - Usage: YouTube Data API v3 private-only video upload and metadata validation in the Electron main process.

## Referenced Upstream Form Flows & Fill-Only Guard Concepts (Rewritten in TypeScript)

The Douyin and Kuaishou adapters in `src/main/adapters/` are clean TypeScript implementations for Electron `WebContentsView` + CDP without Playwright, Python, auto-login, or publish-click code. Selector sets, upload-completion checks, field limits, and the fill-only click allowlist policy reference the following MIT-licensed projects:

2. **huiguyy/douyin-fill**
   - Repository: https://github.com/huiguyy/douyin-fill
   - Audited commit: `3b6d1352761575bc6226583eda926722521f5ea5`
   - License & Notice: MIT (`douyin-fill-MIT.txt`), Notice (`douyin-fill-NOTICE.txt`)

3. **huiguyy/kuaishou-fill**
   - Repository: https://github.com/huiguyy/kuaishou-fill
   - Audited commit: `f51e4ba0802815dccd828a6fad0732b1c98f54c7`
   - License & Notice: MIT (`kuaishou-fill-MIT.txt`), Notice (`kuaishou-fill-NOTICE.txt`)

4. **dreammis/social-auto-upload**
   - Repository: https://github.com/dreammis/social-auto-upload
   - Audited commit: `ea113097bd14956975129f0008ecccd221d02218`
   - License: MIT (`SAU-MIT.txt`)

5. **ZJU-REAL/Easel** (acknowledged via `douyin-fill` / `kuaishou-fill` NOTICE)
   - Repository: https://github.com/ZJU-REAL/Easel
   - Referenced revision in upstream NOTICE: `011e10d86711c7ace3cbb01153f8915dbd018020`
   - License: Apache License 2.0 (`Easel-Apache-2.0.txt`)

## Platform Trademarks

Douyin (抖音), Kuaishou (快手), YouTube, Xiaohongshu (小红书), and CSDN are trademarks of their respective owners. GaoChuang is an independent desktop authoring tool and is not affiliated with or endorsed by any of these platforms.
