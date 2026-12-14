# 登录复验

所有命令从 app 目录执行。测试工具只检查页面，不操作登录验证，不填稿或发布。日志只有时间、平台、页面分类和诊断字段。不要分享 WebView2 的 profile 子目录。

## 正常使用

通过项目根目录的启动稿窗.bat 启动，打开视频号或抖音卡片。首次登录由作者在官方页完成。确认能看到官方视频上传区后折叠并展开卡片，完全退出稿窗再重启，各检查一次。平台可能要求重新验证。

## 只读实机检查

使用已登录的稿窗档案，另建临时空工程。先退出其它使用这两份档案的测试程序。运行期间请让测试窗口保持可见。脚本短暂置顶并自动退出。

~~~powershell
npm.cmd run build
.\node_modules\electron\dist\electron.exe tests/fixtures/webview-card-live.cjs --webview2-cards
~~~

在 %TEMP%\gaochuang-card-live-*\result.jsonl 中查看本次结果。要求两家同时达到 editor_ready，官方地址和控件检查通过，窗口与网页可见，窗口中心命中对应子窗口，折叠隐藏并恢复后再次通过。重启验证需要在第一次退出后再执行一次。该脚本不验证实际文件上传、存草稿、发布或长期会话有效期。

重启时可在同一命令末尾加 `--restart-only`，让网页先在最小化窗口加载，再自动还原窗口并检查两次可见性、鼠标命中和编辑器状态。

## 开发诊断

- 无需扫码的未登录基线用隔离新档案。Electron 执行下方第一条命令。WebView2 先构建，再分别传入平台名称和 --baseline。
- 人工对比可去掉 --baseline。此时会使用日常稿窗该平台的专属档案，打开首页。加 --editor 直接访问投稿页。窗口里「仅检查当前页」不会重新导航。请勿同时开多个认证窗口。
- 独立测试程序只提供认证和控件检查，会拦截新弹窗。其 HTTP 分类和 Electron 的请求分类粒度不同。状态码 200 和后台首页均不足以判定登录。独立窗口的验证无法代替主程序实测。

~~~powershell
.\node_modules\electron\dist\electron.exe tools/login-probe/electron-baseline.cjs
dotnet build tools/login-probe/LoginProbe.csproj -c Release
$probe = '.\tools\login-probe\bin\Release\net10.0-windows\GaoChuang.LoginProbe.exe'
& $probe wechat-channels --baseline
& $probe douyin --baseline
~~~
