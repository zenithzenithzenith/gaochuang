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
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
    [DllImport("gdi32.dll")] static extern nint CreateRectRgn(int l, int t, int r, int b);
    [DllImport("gdi32.dll")] static extern nint CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);
    [DllImport("gdi32.dll")] static extern int CombineRgn(nint dst, nint src, nint other, int op);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(nint obj);
    bool leftAltHeld;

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

    static bool IsLeftAltDown() =>
        (GetAsyncKeyState(0xA4) & 0x8000) != 0 ||
        ((GetAsyncKeyState(0x12) & 0x8000) != 0 && (GetAsyncKeyState(0xA5) & 0x8000) == 0);

    protected override void WndProc(ref Message m)
    {
        const int WM_PARENTNOTIFY = 0x0210;
        const int WM_LBUTTONDOWN = 0x0201;
        if (m.Msg == WM_PARENTNOTIFY && (((int)m.WParam) & 0xFFFF) == WM_LBUTTONDOWN && IsLeftAltDown()) {
            Send(new { kind = "key", code = "AltClick", down = true });
        }
        base.WndProc(ref m);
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
            using var order = new System.Windows.Forms.Timer { Interval = 160 };
            order.Tick += (_, _) => {
                if (leftAltHeld && !IsLeftAltDown()) {
                    leftAltHeld = false;
                    Send(new { kind = "key", code = "AltLeft", down = false });
                }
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
            controller.AcceleratorKeyPressed += (_, e) => {
                const int VK_MENU = 0x12;
                const int VK_ESCAPE = 0x1B;
                const int VK_M = 0x4D;
                bool isDown = e.KeyEventKind is CoreWebView2KeyEventKind.KeyDown or CoreWebView2KeyEventKind.SystemKeyDown;
                bool isUp = e.KeyEventKind is CoreWebView2KeyEventKind.KeyUp or CoreWebView2KeyEventKind.SystemKeyUp;
                if (e.VirtualKey == VK_MENU) {
                    bool leftDown = IsLeftAltDown();
                    if (isDown && leftDown && !leftAltHeld) {
                        leftAltHeld = true;
                        e.Handled = true;
                        Send(new { kind = "key", code = "AltLeft", down = true });
                    } else if (isUp && leftAltHeld && !leftDown) {
                        leftAltHeld = false;
                        e.Handled = true;
                        Send(new { kind = "key", code = "AltLeft", down = false });
                    }
                } else if (e.VirtualKey == VK_M && isDown && (GetAsyncKeyState(VK_MENU) & 0x8000) != 0) {
                    e.Handled = true;
                    Send(new { kind = "key", code = "AltM", down = true });
                } else if (e.VirtualKey == VK_ESCAPE && isDown) {
                    Send(new { kind = "key", code = "Escape", down = true });
                }
            };
            page.Settings.AreHostObjectsAllowed = false;
            page.Settings.IsWebMessageEnabled = false;
            // Suppress webpage links/buttons/file-pickers during Left-Alt + Left-Click Focus Mode (zero bridge exposed).
            await page.AddScriptToExecuteOnDocumentCreatedAsync(
                "(function(){var t=0;" +
                "window.addEventListener('mousedown',function(e){if(e.isTrusted&&e.altKey&&e.button===0&&!e.ctrlKey&&!e.shiftKey&&!e.metaKey){t=Date.now()+500;e.preventDefault();e.stopImmediatePropagation();}},true);" +
                "window.addEventListener('click',function(e){if(e.isTrusted&&(e.altKey||Date.now()<=t)){e.preventDefault();e.stopImmediatePropagation();}},true);" +
                "})();"
            );
            if (!dy) page.WebResourceResponseReceived += (_, e) => ObserveChannelsVideoTransfer(e);
            page.NewWindowRequested += (_, e) => {
                e.Handled = true;
                if (e.IsUserInitiated && Allowed(e.Uri)) page.Navigate(e.Uri);
            };
            page.NavigationStarting += (_, e) => {
                if (!Allowed(e.Uri)) { e.Cancel = true; return; }
                transferStarted = transferVerified = false;
                transferUntil = default;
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

    string transferPage = "", transferDigest = "", transferToken = "";
    long transferBytes;
    DateTime transferUntil;
    bool transferStarted, transferVerified;

    bool IsChannelsTransferPage() => !dy && OnCreator() &&
        new Uri(page.Source).AbsolutePath.StartsWith("/platform/post/", StringComparison.Ordinal);

    void ObserveChannelsVideoTransfer(CoreWebView2WebResourceResponseReceivedEventArgs e)
    {
        try {
            if (!transferStarted || transferVerified || DateTime.UtcNow > transferUntil ||
                !IsChannelsTransferPage() || page.Source != transferPage || e.Request.Method != "PUT" ||
                e.Response.StatusCode is < 200 or >= 300 ||
                !Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var u) || u.Scheme != "https" || !u.IsDefaultPort || u.UserInfo != "")
                return;
            bool Site(string d) => u.Host == d || u.Host.EndsWith("." + d, StringComparison.Ordinal);
            if (!(Site("qq.com") || Site("qcloud.com") || Site("myqcloud.com") || Site("gtimg.com") || Site("tencent.com"))) return;
            var path = u.AbsolutePath;
            if (!path.Contains("upload", StringComparison.OrdinalIgnoreCase) &&
                !path.Contains("transfer", StringComparison.OrdinalIgnoreCase) &&
                !path.Contains("tos/", StringComparison.OrdinalIgnoreCase)) return;
            var req = e.Request.Headers;
            var res = e.Response.Headers;
            if (!req.Contains("Content-Type") || !req.Contains("Content-Length") || !res.Contains("ETag") ||
                !long.TryParse(req.GetHeader("Content-Length"), out var bytes) || bytes != transferBytes) return;
            var mime = req.GetHeader("Content-Type").Split(';')[0].Trim();
            if (!mime.StartsWith("video/", StringComparison.OrdinalIgnoreCase) &&
                !mime.Equals("application/octet-stream", StringComparison.OrdinalIgnoreCase)) return;
            // An exact storage receipt, not a platform processing/publish receipt.
            // No endpoint, request body, authentication header or hash is returned.
            transferVerified = res.GetHeader("ETag").Trim('"').Equals(transferDigest, StringComparison.OrdinalIgnoreCase);
        } catch { /* Optional evidence must never change the upload. */ }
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

    // Only the two fixed, read/observe file-input operations from the
    // Channels adapter may call a function on the resolved DOM object.
    static bool AllowedFileHandoffCall(JsonElement args)
    {
        if (args.ValueKind != JsonValueKind.Object ||
            !args.TryGetProperty("functionDeclaration", out var declaration) || declaration.ValueKind != JsonValueKind.String ||
            !args.TryGetProperty("objectId", out var objectId) || objectId.ValueKind != JsonValueKind.String ||
            string.IsNullOrWhiteSpace(objectId.GetString()) || objectId.GetString()!.Length > 256 ||
            !args.TryGetProperty("returnByValue", out var byValue) || byValue.ValueKind != JsonValueKind.True)
            return false;
        foreach (var prop in args.EnumerateObject())
            if (prop.Name is not ("functionDeclaration" or "objectId" or "returnByValue" or "arguments")) return false;
        var digest = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            Encoding.UTF8.GetBytes(declaration.GetString()!.Replace("\r\n", "\n"))));
        const string armHash = "5DC7715D0E1D6D25F47B6198355F4AEFE499799D305B39D4D3F5BAC2D6A2373B";
        const string readHash = "829BD56D7F1A0A60AED4685883F4680B8867512966D388219B036BF8FF2DB6AB";
        if (digest == readHash)
            return !args.TryGetProperty("arguments", out var empty) ||
                (empty.ValueKind == JsonValueKind.Array && empty.GetArrayLength() == 0);
        if (digest != armHash || !args.TryGetProperty("arguments", out var items) ||
            items.ValueKind != JsonValueKind.Array || items.GetArrayLength() != 2) return false;
        var a = items[0]; var b = items[1];
        if (a.ValueKind != JsonValueKind.Object || b.ValueKind != JsonValueKind.Object ||
            a.EnumerateObject().Count() != 1 || b.EnumerateObject().Count() != 1 ||
            !a.TryGetProperty("value", out var filename) || filename.ValueKind != JsonValueKind.String ||
            !b.TryGetProperty("value", out var bytes) || bytes.ValueKind != JsonValueKind.Number ||
            !bytes.TryGetInt64(out var length) || length <= 0) return false;
        var name = filename.GetString()!;
        return name.Length is > 0 and <= 260 && name.IndexOfAny(new[] { '/', '\\', ':', '\0' }) < 0;
    }

    async Task<object?> Run(JsonElement q)
    {
        switch (q.GetProperty("op").GetString()) {
            case "channels-transfer-arm":
                if (!IsChannelsTransferPage() ||
                    !q.TryGetProperty("bytes", out var bytesElement) ||
                    !bytesElement.TryGetInt64(out var bytes) || bytes < 1 || bytes > 64L * 1024 * 1024 ||
                    !q.TryGetProperty("md5", out var digestElement) || digestElement.ValueKind != JsonValueKind.String ||
                    !q.TryGetProperty("token", out var tokenElement) || tokenElement.ValueKind != JsonValueKind.String)
                    return false;
                var digest = digestElement.GetString()!;
                var token = tokenElement.GetString()!;
                if (digest.Length != 32 || !digest.All(Uri.IsHexDigit) || !Guid.TryParseExact(token, "D", out _)) return false;
                transferPage = page.Source; transferDigest = digest; transferToken = token; transferBytes = bytes;
                transferUntil = DateTime.UtcNow.AddMinutes(2);
                transferStarted = transferVerified = false;
                return true;
            case "channels-transfer-verified":
                return !dy && transferVerified && DateTime.UtcNow <= transferUntil && IsChannelsTransferPage() &&
                    page.Source == transferPage && q.TryGetProperty("token", out var verifyToken) &&
                    verifyToken.ValueKind == JsonValueKind.String && verifyToken.GetString() == transferToken;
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
                var path = new Uri(page.Source).AbsolutePath;
                if (!path.StartsWith(dy ? "/creator-micro/content/" : "/platform/post/", StringComparison.Ordinal))
                    throw new InvalidOperationException();
                var args = q.GetProperty("args");
                if (method == "Runtime.callFunctionOn") {
                    if (dy || !AllowedFileHandoffCall(args)) throw new InvalidOperationException();
                } else if (method is not ("DOM.enable" or "DOM.getDocument" or "DOM.querySelectorAll" or
                    "DOM.setFileInputFiles" or "Runtime.evaluate")) throw new InvalidOperationException();
                if (!dy && method == "DOM.setFileInputFiles" && transferPage == page.Source &&
                    DateTime.UtcNow <= transferUntil && args.TryGetProperty("files", out var selectedFiles) &&
                    selectedFiles.ValueKind == JsonValueKind.Array && selectedFiles.GetArrayLength() == 1)
                    transferStarted = true;
                var result = await page.CallDevToolsProtocolMethodAsync(method, args.GetRawText());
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
            nint cut = 0;
            if (clip.ValueKind == JsonValueKind.Array && clip.GetArrayLength() >= 4) {
                cut = CreateRectRgn(clip[0].GetInt32()-x, clip[1].GetInt32()-y, clip[2].GetInt32()-x, clip[3].GetInt32()-y);
            } else if (clip.ValueKind == JsonValueKind.Object) {
                int l = clip.GetProperty("l").GetInt32() - x;
                int t = clip.GetProperty("t").GetInt32() - y;
                int r = clip.GetProperty("r").GetInt32() - x;
                int b = clip.GetProperty("b").GetInt32() - y;
                if (r > l && b > t) {
                    string kind = clip.TryGetProperty("k", out var kp) ? (kp.GetString() ?? "r") : "r";
                    int rx = clip.TryGetProperty("rx", out var rxp) ? Math.Clamp(rxp.GetInt32(), 0, (r - l) / 2) : 0;
                    int ry = clip.TryGetProperty("ry", out var ryp) ? Math.Clamp(ryp.GetInt32(), 0, kind == "arch" ? (b - t) : (b - t) / 2) : 0;
                    if (kind == "arch" && (rx > 0 || ry > 0)) {
                        // Top-elliptic arch / rounded top shoulders with flat bottom edge.
                        var rr = CreateRoundRectRgn(l, t, r + 1, b + ry + 1, Math.Max(1, rx * 2), Math.Max(1, ry * 2));
                        var box = CreateRectRgn(l, t, r, b);
                        cut = CreateRectRgn(0, 0, 0, 0);
                        CombineRgn(cut, rr, box, 1); // RGN_AND
                        DeleteObject(rr);
                        DeleteObject(box);
                    } else if (kind == "rr" && (rx > 0 || ry > 0)) {
                        var rr = CreateRoundRectRgn(l, t, r + 1, b + 1, Math.Max(1, rx * 2), Math.Max(1, ry * 2));
                        var box = CreateRectRgn(l, t, r, b);
                        cut = CreateRectRgn(0, 0, 0, 0);
                        CombineRgn(cut, rr, box, 1); // RGN_AND
                        DeleteObject(rr);
                        DeleteObject(box);
                    } else {
                        cut = CreateRectRgn(l, t, r, b);
                    }
                }
            }
            if (cut != 0) {
                CombineRgn(region, region, cut, 4);
                DeleteObject(cut);
            }
        }
        if (SetWindowRgn(Handle, region, true) == 0) DeleteObject(region);
        SetWindowPos(Handle, 0, x, y, w, h, 0x50); // show without stealing focus
        if (!IsWindowVisible(Handle)) ShowWindow(Handle, 4);
        controller.Bounds = new Rectangle(0, 0, w, h);
        controller.IsVisible = true;
    }
}
