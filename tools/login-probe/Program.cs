using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        if (args.Length == 0 || args[0] is not ("douyin" or "wechat-channels")) return 2;
        using var form = new Probe(args[0], args.Contains("--baseline"), args.Contains("--editor"));
        Application.Run(form);
        return form.ExitCode;
    }
}

sealed class Probe : Form
{
    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    readonly Label status = new() { AutoSize = true, Margin = new Padding(14, 10, 0, 0) };
    readonly System.Windows.Forms.Timer poll = new() { Interval = 1250 };
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly string home, editor, platform, directory, logfile, script;
    readonly bool baseline, startEditor;
    int lines, generation, consecutive;
    bool busy;
    string last = "";
    public int ExitCode { get; private set; } = 1;

    public Probe(string platform, bool baseline, bool startEditor)
    {
        this.platform = platform;
        this.baseline = baseline;
        this.startEditor = startEditor;
        bool dy = platform == "douyin";
        home = dy ? "https://creator.douyin.com/creator-micro/home" : "https://channels.weixin.qq.com/";
        editor = dy ? "https://creator.douyin.com/creator-micro/content/upload" : "https://channels.weixin.qq.com/platform/post/create";
        directory = baseline ? Directory.CreateTempSubdirectory("gaochuang-webview2-" + platform + "-").FullName
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "GaoChuang", "LoginProbe", platform);
        Directory.CreateDirectory(directory);
        logfile = Path.Combine(directory, $"probe-{DateTime.Now:yyyyMMdd-HHmmss}-{Environment.ProcessId}.jsonl");
        using var reader = new StreamReader(typeof(Probe).Assembly.GetManifestResourceStream("GaoChuang.LoginProbe.probe.js")!);
        script = reader.ReadToEnd();
        Text = "稿窗  /  WebView2 独立验证  /  " + (dy ? "抖音" : "微信视频号助手");
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1180, 800);
        MinimumSize = new Size(820, 540);
        Font = new Font("Microsoft YaHei UI", 10);
        var bar = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 54, Padding = new Padding(8, 4, 0, 0), BackColor = Color.White };
        var open = new Button { Text = "官方首页", AutoSize = true, Enabled = false };
        var check = new Button { Text = "检查投稿页", AutoSize = true, Enabled = false };
        var inspect = new Button { Text = "仅检查当前页", AutoSize = true, Enabled = false };
        open.Click += (_, _) => Navigate(home);
        check.Click += (_, _) => Navigate(editor);
        inspect.Click += async (_, _) => await Inspect();
        bar.Controls.AddRange([open, check, inspect, status]);
        Controls.Add(web);
        Controls.Add(bar);
        status.Text = "正在启动独立档案…";
        if (baseline) { Opacity = 0; ShowInTaskbar = false; }
        poll.Tick += async (_, _) => await Inspect();
        FormClosed += (_, _) => { poll.Stop(); poll.Dispose(); };
        Shown += async (_, _) => {
            Log("start", baseline ? "baseline" : "manual");
            try {
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(directory, "profile"));
                if (IsDisposed) return;
                await web.EnsureCoreWebView2Async(env);
                if (IsDisposed) return;
                var core = web.CoreWebView2;
                core.NavigationStarting += (_, e) => {
                    if (!Allowed(e.Uri)) { e.Cancel = true; Log("blocked", "other"); return; }
                    Reset();
                    Log("start-navigation", Route(e.Uri));
                };
                core.SourceChanged += (_, _) => { Reset(); Log("source", Route(core.Source)); };
                core.NavigationCompleted += (_, e) => {
                    Log("navigation", e.IsSuccess ? Route(core.Source) : e.WebErrorStatus.ToString(), e.HttpStatusCode);
                };
                core.NewWindowRequested += (_, e) => {
                    e.Handled = true;
                    Log("popup", "blocked");
                    status.Text = "页面请求弹窗，独立测试未打开该弹窗";
                };
                core.WebResourceResponseReceived += (_, e) => {
                    if (!Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var uri) || uri.Scheme != "https") return;
                    var code = e.Response.StatusCode;
                    if (uri.Host != new Uri(home).Host && code < 400) return;
                    if (code >= 400 || !Path.HasExtension(uri.AbsolutePath) || uri.AbsolutePath.EndsWith(".html"))
                        Log("http", Route(e.Request.Uri), code);
                };
                if (!baseline) open.Enabled = check.Enabled = inspect.Enabled = true;
                Navigate(startEditor ? editor : home);
                poll.Start();
                if (baseline) {
                    await Task.Delay(16000);
                    if (!IsDisposed) Close();
                }
            } catch (Exception ex) {
                Log("startup-failed", ex.GetType().Name);
                if (!IsDisposed) {
                    status.Text = "启动失败，请检查 WebView2 运行时";
                    if (baseline) Close();
                }
            }
        };
    }

    void Reset()
    {
        generation++;
        consecutive = 0;
        last = "";
        status.Text = "正在检查页面…";
    }

    void Navigate(string target)
    {
        Log("app-open", Route(target));
        web.CoreWebView2.Navigate(target);
    }

    bool Allowed(string raw)
    {
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var url) || url.Scheme != "https" ||
            !url.IsDefaultPort || url.UserInfo.Length != 0) return false;
        bool Site(string domain) => url.Host == domain || url.Host.EndsWith("." + domain, StringComparison.OrdinalIgnoreCase);
        return platform == "douyin" ? Site("douyin.com") || Site("bytedance.com") :
            Site("weixin.qq.com") || url.Host == "graph.qq.com";
    }

    string Route(string raw)
    {
        if (!Allowed(raw)) return "other";
        var uri = new Uri(raw);
        string p = uri.AbsolutePath.ToLowerInvariant();
        if (p.Contains("login") || p.Contains("passport") || p.Contains("auth") ||
            uri.Host is "open.weixin.qq.com" or "sso.douyin.com") return "login";
        if (uri.Host != new Uri(home).Host) return "other";
        if (p == "/" || p == "/platform" || p == "/creator-micro/home") return "entry";
        if (p == new Uri(editor).AbsolutePath) return "editor";
        return "platform";
    }

    async Task Inspect()
    {
        if (busy || IsDisposed || web.CoreWebView2 == null) return;
        busy = true;
        int start = generation;
        try {
            string result = await web.CoreWebView2.ExecuteScriptAsync(script);
            if (IsDisposed || generation != start) return;
            string state = JsonSerializer.Deserialize<string>(result) ?? "pending";
            if (state is not ("entry" or "login" or "verification" or "limited" or "pending" or "controls" or "other")) return;
            if (state == "controls") {
                if (++consecutive < 3) state = "pending";
            } else consecutive = 0;
            if (last != state) Log("page-status", state);
            last = state;
            ExitCode = state == "other" ? 1 : 0;
            status.Text = state switch {
                "login" => "等待官方登录，请在下方操作",
                "limited" => "平台提示访问或操作频繁，请停止重试",
                "verification" => "请在官方页面完成人工验证",
                "entry" => "尚未核验投稿页。进入后台后点击「检查投稿页」",
                "controls" => "已持续检测到投稿控件，请人工确认可操作性",
                "pending" => "尚未确认投稿控件可用",
                _ => "尚未确认当前页面"
            };
        } catch (Exception ex) {
            if (!IsDisposed) Log("inspection-failed", ex.GetType().Name);
        } finally { busy = false; }
    }

    void Log(string action, string state, int? http = null)
    {
        if (++lines > 1200) return;
        var row = new { ms = clock.ElapsedMilliseconds, platform, action, state, http };
        try { File.AppendAllText(logfile, JsonSerializer.Serialize(row) + "\n"); }
        catch (IOException) { /* Logging must not interrupt login. */ }
    }
}
