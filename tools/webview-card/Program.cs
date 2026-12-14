using Microsoft.Web.WebView2.Core;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

// An actual child HWND, clipped to the Electron canvas. No debug port, HTTP
// listener or JavaScript bridge exposed to the remote document.
sealed class Card : NativeWindow
{
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint window, out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(nint window, out Rect bounds);
    [DllImport("user32.dll")] static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern nint GetAncestor(nint window, uint flags);
    [DllImport("user32.dll")] static extern nint GetWindow(nint window, uint command);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(nint window, StringBuilder name, int count);
    [DllImport("user32.dll")] static extern int GetWindowRgnBox(nint window, out Rect bounds);
    [DllImport("user32.dll")] static extern nint ChildWindowFromPointEx(nint window, Point p, uint flags);
    [DllImport("user32.dll")] static extern bool ScreenToClient(nint window, ref Point p);
    [DllImport("user32.dll")] static extern bool IsChild(nint parent, nint window);
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] static extern bool ShowWindow(nint window, int command);
    [DllImport("user32.dll")] static extern bool SetWindowPos(nint window, nint after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern int SetWindowRgn(nint window, nint region, bool redraw);
    [DllImport("gdi32.dll")] static extern nint CreateRectRgn(int l, int t, int r, int b);
    [DllImport("gdi32.dll")] static extern int CombineRgn(nint dst, nint src, nint other, int op);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(nint obj);

    readonly string platform;
    readonly Control dispatcher = new();
    readonly StreamWriter output = new(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    CoreWebView2Controller controller = null!;
    CoreWebView2 page => controller.CoreWebView2;
    bool dy => platform == "douyin";
    string domain => dy ? "creator.douyin.com" : "channels.weixin.qq.com";

    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length != 4 || args[0] is not ("wechat-channels" or "douyin") ||
            !long.TryParse(args[1], out var window) || !int.TryParse(args[2], out int pid) ||
            GetWindowThreadProcessId((nint)window, out int parent) == 0 || pid != parent) return;
        ApplicationConfiguration.Initialize();
        var card = new Card(args[0], (nint)window);
        card.Start(args[3]);
        Application.Run();
        card.controller?.Close();
        card.dispatcher.Dispose();
        if (card.Handle != 0) card.DestroyHandle();
    }

    Card(string id, nint parent)
    {
        platform = id;
        dispatcher.CreateControl();
        CreateHandle(new CreateParams {
            Parent = parent, Width = 1, Height = 1,
            Style = 0x40000000 | 0x02000000 | 0x04000000 // CHILD, CLIPCHILDREN, CLIPSIBLINGS
        });
    }

    void Send(object packet) => output.WriteLine(JsonSerializer.Serialize(packet));
    async void Start(string folder)
    {
        try {
            var env = await CoreWebView2Environment.CreateAsync(null, Path.GetFullPath(folder));
            controller = await env.CreateCoreWebView2ControllerAsync(Handle);
            controller.IsVisible = false;
            // Chromium may raise a transparent input HWND after repositioning a
            // sibling. Reassert our position only when an Electron child is above us.
            using var order = new System.Windows.Forms.Timer { Interval = 300 };
            order.Tick += (_, _) => {
                if (!controller.IsVisible || Handle == 0) return;
                GetWindowThreadProcessId(GetAncestor(Handle, 2), out int owner);
                for (nint prev = GetWindow(Handle, 3); prev != 0; prev = GetWindow(prev, 3)) {
                    GetWindowThreadProcessId(prev, out int pid);
                    if (pid == owner && IsWindowVisible(prev)) {
                        SetWindowPos(Handle, 0, 0, 0, 0, 0, 0x13);
                        break;
                    }
                }
            };
            order.Start();
            page.Settings.AreHostObjectsAllowed = false;
            page.Settings.IsWebMessageEnabled = false;
            page.NewWindowRequested += (_, e) => {
                e.Handled = true;
                if (e.IsUserInitiated && Allowed(e.Uri)) page.Navigate(e.Uri);
            };
            page.NavigationStarting += (_, e) => {
                if (!Allowed(e.Uri)) { e.Cancel = true; return; }
                Send(new { kind = "starting", url = Clean(e.Uri) });
            };
            page.SourceChanged += (_, _) => Send(new { kind = "source", url = Clean(page.Source) });
            page.NavigationCompleted += (_, e) => Send(new { kind = "loaded", url = Clean(page.Source), ok = e.IsSuccess });
            page.ProcessFailed += (_, e) => {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    Application.ExitThread();
            };
            controller.ZoomFactorChanged += (_, _) => Send(new { kind = "zoom", value = controller.ZoomFactor });
            Send(new { kind = "ready" });
            using var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
            while (await input.ReadLineAsync() is string line) {
                if (line.Length > 4_000_000) break;
                using var doc = JsonDocument.Parse(line);
                var q = doc.RootElement;
                int id = q.GetProperty("id").GetInt32();
                try {
                    var value = await Run(q);
                    if (id != 0) Send(new { id, ok = true, value });
                } catch {
                    if (id != 0) Send(new { id, ok = false });
                }
            }
        } catch { Environment.ExitCode = 1; }
        finally { Application.ExitThread(); }
    }

    bool Allowed(string s)
    {
        if (!Uri.TryCreate(s, UriKind.Absolute, out var u) || u.Scheme != "https" ||
            !u.IsDefaultPort || u.UserInfo != "") return false;
        bool Site(string d) => u.Host == d || u.Host.EndsWith("." + d, StringComparison.Ordinal);
        return dy ? Site("douyin.com") || Site("bytedance.com") : Site("weixin.qq.com") || u.Host == "graph.qq.com";
    }

    string Clean(string url) => Allowed(url) ? new Uri(url).GetLeftPart(UriPartial.Path) : "";
    bool OnCreator() => Allowed(page.Source) && new Uri(page.Source).Host == domain;

    async Task<object?> Run(JsonElement q)
    {
        switch (q.GetProperty("op").GetString()) {
            case "layout": Layout(q); break;
            case "visibility":
                GetWindowRect(Handle, out var r);
                var point = new Point((r.left+r.right)/2, (r.top+r.bottom)/2);
                var hit = WindowFromPoint(point);
                var root = GetAncestor(Handle, 2);
                bool covered = GetAncestor(hit, 2) != root;
                GetWindowThreadProcessId(hit, out int hitPid);
                GetWindowThreadProcessId(root, out int rootPid);
                ScreenToClient(root, ref point);
                bool top = ChildWindowFromPointEx(root, point, 7) == Handle;
                bool child = IsChild(Handle, ChildWindowFromPointEx(Handle, new Point((r.right-r.left)/2, (r.bottom-r.top)/2), 7));
                var cls = new StringBuilder(100);
                if (!covered) GetClassName(hit, cls, 100);
                int region = GetWindowRgnBox(Handle, out _);
                return new { handle = IsWindowVisible(Handle), controller = controller.IsVisible,
                    hit = IsChild(Handle, hit), electron = hitPid == rootPid, cls = cls.ToString(), region, covered, top, child };
            case "focus": controller.MoveFocus(CoreWebView2MoveFocusReason.Programmatic); break;
            case "move": controller.NotifyParentWindowPositionChanged(); break;
            case "zoom": controller.ZoomFactor = Math.Clamp(q.GetProperty("value").GetDouble(), 0.1, 2.5); break;
            case "back": if (page.CanGoBack) page.GoBack(); break;
            case "reload": page.Reload(); break;
            case "navigate":
                var url = q.GetProperty("url").GetString()!;
                if (!Allowed(url)) throw new InvalidOperationException();
                page.Navigate(url);
                break;
            case "script":
                if (!OnCreator()) throw new InvalidOperationException();
                return JsonSerializer.Deserialize<JsonElement>(await page.ExecuteScriptAsync(q.GetProperty("code").GetString()!));
            case "adapter":
                if (!OnCreator()) throw new InvalidOperationException();
                var method = q.GetProperty("method").GetString();
                if (method is not ("DOM.enable" or "DOM.getDocument" or "DOM.querySelectorAll" or
                    "DOM.setFileInputFiles" or "Runtime.evaluate")) throw new InvalidOperationException();
                var path = new Uri(page.Source).AbsolutePath;
                if (!path.StartsWith(dy ? "/creator-micro/content/" : "/platform/post/", StringComparison.Ordinal))
                    throw new InvalidOperationException();
                var result = await page.CallDevToolsProtocolMethodAsync(method, q.GetProperty("args").GetRawText());
                // The file selector adapter needs only the root id, never the page tree.
                if (method == "DOM.getDocument") {
                    using var doc = JsonDocument.Parse(result);
                    return new { root = new { nodeId = doc.RootElement.GetProperty("root").GetProperty("nodeId").GetInt32() } };
                }
                return JsonSerializer.Deserialize<JsonElement>(result);
            default: throw new InvalidOperationException();
        }
        return null;
    }

    void Layout(JsonElement q)
    {
        if (!q.GetProperty("visible").GetBoolean()) {
            controller.IsVisible = false;
            SetWindowPos(Handle, 0, 0, 0, 0, 0, 0x97); // hide, no activate/move/size/reorder
            return;
        }
        int x = q.GetProperty("x").GetInt32(), y = q.GetProperty("y").GetInt32();
        int w = q.GetProperty("width").GetInt32(), h = q.GetProperty("height").GetInt32();
        var region = CreateRectRgn(0, 0, w, h);
        foreach (var clip in q.GetProperty("exclude").EnumerateArray()) {
            var cut = CreateRectRgn(clip[0].GetInt32()-x, clip[1].GetInt32()-y, clip[2].GetInt32()-x, clip[3].GetInt32()-y);
            CombineRgn(region, region, cut, 4);
            DeleteObject(cut);
        }
        if (SetWindowRgn(Handle, region, true) == 0) DeleteObject(region);
        SetWindowPos(Handle, 0, x, y, w, h, 0x50); // show without stealing focus
        if (!IsWindowVisible(Handle)) ShowWindow(Handle, 4);
        controller.Bounds = new Rectangle(0, 0, w, h);
        controller.IsVisible = true;
    }
}
