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
    [DllImport("user32.dll", SetLastError = true)] static extern nint SetWindowsHookEx(int kind, MouseHook fn, nint module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(nint hook);
    [DllImport("user32.dll")] static extern nint CallNextHookEx(nint hook, int code, nint message, nint data);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool GetClientRect(nint window, out Rect bounds);
    readonly System.Windows.Forms.Timer dragTimer = new() { Interval = 12 };
    int dragTicket;
    Point dragLast;
    bool dragHasPoint;

    // One explicit, press-to-release lease samples real OS pointer state for
    // the whole app, independent of which child HWND happens to be hit.
    void SetCanvasDrag(int ticket)
    {
        dragTimer.Stop();
        dragTicket = 0;
        dragHasPoint = false;
        if (ticket < 1 || !KeyIsDown(1) || !PointerBelongsToApp(out dragLast)) return;
        dragHasPoint = true;
        dragTicket = ticket;
        Send(new { kind = "drag-armed", ticket });
        dragTimer.Start();
    }

    bool PointerBelongsToApp(out Point point)
    {
        point = default;
        var root = GetAncestor(Handle, 2);
        if (root == 0 || root != GetAncestor(GetForegroundWindow(), 2) ||
            !GetCursorPos(out point) || !GetClientRect(root, out var bounds)) return false;
        var client = point;
        return ScreenToClient(root, ref client) && client.X >= 0 && client.Y >= 0 &&
            client.X < bounds.right && client.Y < bounds.bottom;
    }

    void SampleCanvasDrag()
    {
        var ticket = dragTicket;
        if (ticket == 0) return;
        if (!KeyIsDown(1) || GetAncestor(Handle, 2) != GetAncestor(GetForegroundWindow(), 2)) {
            if (PointerBelongsToApp(out var released)) {
                if (!dragHasPoint || released != dragLast) {
                    Send(new { kind = "canvas-pointer", ticket, type = "move", x = released.X, y = released.Y, buttons = 1 });
                }
                dragLast = released;
                dragHasPoint = true;
            }
            if (dragHasPoint) Send(new { kind = "canvas-pointer", ticket, type = "up", x = dragLast.X, y = dragLast.Y, buttons = 0 });
            SetCanvasDrag(0);
            return;
        }
        if (!PointerBelongsToApp(out var point) || (dragHasPoint && point == dragLast)) return;
        dragLast = point;
        dragHasPoint = true;
        Send(new { kind = "canvas-pointer", ticket, type = "move", x = point.X, y = point.Y, buttons = 1 });
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern nint GetModuleHandle(string? name);
    delegate nint MouseHook(int code, nint message, nint data);
    [StructLayout(LayoutKind.Sequential)]
    struct MousePacket { public Point pt; public uint mouseData, flags, time; public nuint extraInfo; }
    readonly MouseHook mouseProc;
    nint canvasMouseHook;
    bool controlHeld, shiftHeld, leftAltHeld, canvasDown;
    Point lastCanvasPoint, previousClickPoint;
    long previousClickTick;
    bool secondClick;
    Rect canvasCaptureBounds;
    MarqueeGlass? marqueeGlass;
    Rect? marqueeBounds;
    int marqueeStroke;
    void DrawMarquee()
    {
        if (!marqueeBounds.HasValue || Handle == 0 || !IsWindowVisible(Handle)) { marqueeGlass?.Hide(); return; }
        try {
            marqueeGlass ??= new MarqueeGlass(GetAncestor(Handle, 2));
            marqueeGlass.Draw(Handle,lastNativeBounds,marqueeBounds.Value,marqueeStroke,lastNativeRegion);
        } catch { marqueeGlass?.Hide(); }
    }
    Rect lastNativeBounds;
    string lastNativeRegion = "";

    void SetCanvasMouseCapture(bool enabled)
    {
        if (enabled && canvasMouseHook == 0) canvasMouseHook = SetWindowsHookEx(14, mouseProc, GetModuleHandle(null), 0);
        else if (!enabled && canvasMouseHook != 0) {
            UnhookWindowsHookEx(canvasMouseHook);
            canvasMouseHook = 0;
            canvasDown = false;
            previousClickTick = 0;
            secondClick = false;
        }
    }

    // Ignore all input outside the active app's own WebView2 subtree; the hook
    // exists only while the app is in a canvas gesture mode.
    nint OnCanvasMouse(int code, nint message, nint data)
    {
        if (code < 0 || canvasMouseHook == 0 || Handle == 0 ||
            GetAncestor(GetForegroundWindow(), 2) != GetAncestor(Handle, 2))
            return CallNextHookEx(canvasMouseHook, code, message, data);
        var m = Marshal.PtrToStructure<MousePacket>(data);
        var hit = WindowFromPoint(m.pt);
        var kind = (int)message switch {
            0x200 => "move", 0x201 => "down", 0x202 => "up",
            0x20A or 0x20E => "wheel", _ => ""
        };
        var relative = m.pt;
        var insideShield = ScreenToClient(GetAncestor(Handle, 2), ref relative) &&
            relative.X >= canvasCaptureBounds.left && relative.X < canvasCaptureBounds.right &&
            relative.Y >= canvasCaptureBounds.top && relative.Y < canvasCaptureBounds.bottom;
        bool inCard = insideShield && (hit == Handle || IsChild(Handle, hit));
        if (kind == "" || (!inCard && !(canvasDown && kind == "up")))
            return CallNextHookEx(canvasMouseHook, code, message, data);
        int buttons = kind == "down" ? 1 : kind == "up" ? 0 : (KeyIsDown(1) ? 1 : 0);
        if (inCard) lastCanvasPoint = m.pt;
        if (kind == "down") {
            var tick = Environment.TickCount64;
            var tolerance = SystemInformation.DoubleClickSize;
            secondClick = previousClickTick > 0 && tick - previousClickTick <= SystemInformation.DoubleClickTime &&
                Math.Abs(relative.X - previousClickPoint.X) <= tolerance.Width / 2 &&
                Math.Abs(relative.Y - previousClickPoint.Y) <= tolerance.Height / 2;
            previousClickTick = secondClick ? 0 : tick;
            previousClickPoint = relative;
            canvasDown = true;
        } else if (kind == "up") canvasDown = false;
        bool doubleClick = inCard && kind == "up" && secondClick;
        var point = lastCanvasPoint;
        int delta = unchecked((short)(m.mouseData >> 16));
        if (!dispatcher.IsDisposed)
            dispatcher.BeginInvoke(() => {
                Send(new { kind = "canvas-pointer", type = kind, x = point.X, y = point.Y, buttons,
                    deltaX = (int)message == 0x20E ? delta : 0, deltaY = (int)message == 0x20A ? -delta : 0 });
                if (doubleClick) Send(new { kind = "canvas-pointer", type = "dblclick", x = point.X, y = point.Y, buttons });
            });
        // Low-level move suppression stops the system cursor itself. Never
        // swallow moves (or release), even when Electron owns this gesture.
        return inCard && (kind is "down" or "wheel") ? 1 : CallNextHookEx(canvasMouseHook, code, message, data);
    }


    // The blue tint is a separate per-pixel-alpha, non-activating popup over
    // only the native card's visible region. It has no child HWND to catch input.
    sealed class MarqueeGlass(nint owner) : NativeWindow, IDisposable
    {
        [DllImport("user32.dll")] static extern int GetWindowRgn(nint hwnd, nint region);
        [DllImport("user32.dll")] static extern nint GetDC(nint hwnd);
        [DllImport("user32.dll")] static extern int ReleaseDC(nint hwnd, nint dc);
        [DllImport("gdi32.dll")] static extern nint CreateCompatibleDC(nint dc);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(nint dc);
        [DllImport("gdi32.dll")] static extern nint SelectObject(nint dc, nint obj);
        [StructLayout(LayoutKind.Sequential)]
        struct Blend { public byte op, flags, opacity, alpha; }
        [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(nint hwnd, nint dst, ref Point origin,
            ref Size size, nint src, ref Point source, uint key, ref Blend blend, uint flags);

        string painted = "";
        public void Hide()
        {
            if (Handle != 0 && IsWindowVisible(Handle)) ShowWindow(Handle, 0);
            painted = "";
        }
        public void Draw(nint card, Rect cardBox, Rect marquee, int stroke, string regionKey)
        {
            int x = Math.Max(0, marquee.left - cardBox.left), y = Math.Max(0, marquee.top - cardBox.top);
            int tailX = Math.Min(cardBox.right, marquee.right - cardBox.left);
            int tailY = Math.Min(cardBox.bottom, marquee.bottom - cardBox.top);
            if (tailX <= x || tailY <= y || !GetWindowRect(card, out var screen) ||
                !IsWindowVisible(card) || (GetAncestor(GetForegroundWindow(), 2) != owner)) { Hide(); return; }
            string key = $"{screen.left}:{screen.top}:{x}:{y}:{tailX}:{tailY}:{marquee.left}:{marquee.top}:{marquee.right}:{marquee.bottom}:{stroke}:{regionKey}";
            if (painted == key) return;
            if (Handle == 0) {
                CreateHandle(new CreateParams {
                    Parent = owner, Style = unchecked((int)0x80000000), // owned popup, not a child
                    ExStyle = 0x80000 | 0x20 | 0x8000000 | 0x80 // layered, transparent, no activate, tool window
                });
            }
            using var image = new Bitmap(tailX - x, tailY - y, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            using (var graphics = Graphics.FromImage(image)) {
                nint nativeRegion = CreateRectRgn(0, 0, cardBox.right, cardBox.bottom);
                try {
                    if (GetWindowRgn(card, nativeRegion) != 0) {
                        using var clip = Region.FromHrgn(nativeRegion);
                        clip.Translate(-x, -y);
                        graphics.SetClip(clip,System.Drawing.Drawing2D.CombineMode.Replace);
                    }
                } finally { DeleteObject(nativeRegion); }
                graphics.CompositingMode = System.Drawing.Drawing2D.CompositingMode.SourceCopy;
                using var tint = new SolidBrush(Color.FromArgb(46,59,130,246));
                using var rim = new SolidBrush(Color.FromArgb(255,100,166,251));
                int l = marquee.left - cardBox.left - x, t = marquee.top - cardBox.top - y;
                int w = marquee.right - marquee.left, h = marquee.bottom - marquee.top;
                graphics.FillRectangle(tint,l,t,w,h);
                graphics.FillRectangle(rim,l,t,w,stroke);
                graphics.FillRectangle(rim,l,t+h-stroke,w,stroke);
                graphics.FillRectangle(rim,l,t,stroke,h);
                graphics.FillRectangle(rim,l+w-stroke,t,stroke,h);
            }
            Point origin = new(screen.left+x, screen.top+y), from = default;
            Size size = image.Size;
            Blend blend = new() { opacity=255, alpha=1 };
            nint screenDC = GetDC(0), memory = 0, bitmap = 0, previous = 0;
            try {
                memory = CreateCompatibleDC(screenDC);
                bitmap = image.GetHbitmap(Color.FromArgb(0));
                previous = SelectObject(memory, bitmap);
                if (!UpdateLayeredWindow(Handle,screenDC,ref origin,ref size,memory,ref from,0,ref blend,2)) { Hide(); return; }
                if (!IsWindowVisible(Handle)) SetWindowPos(Handle,0,0,0,0,0,0x53);
                painted = key;
            } finally {
                if (previous != 0) SelectObject(memory,previous);
                if (bitmap != 0) DeleteObject(bitmap);
                if (memory != 0) DeleteDC(memory);
                if (screenDC != 0) ReleaseDC(0,screenDC);
            }
        }
        public void Dispose() { if (Handle != 0) DestroyHandle(); }
    }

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

    static bool KeyIsDown(int vk) => (GetAsyncKeyState(vk) & 0x8000) != 0;
    void UpdateModifier(ref bool held, string code, bool down)
    {
        if (held == down) return;
        held = down;
        Send(new { kind = "key", code, down });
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
        mouseProc = OnCanvasMouse;
        dragTimer.Tick += (_, _) => SampleCanvasDrag();
        platform = id;
        dispatcher.CreateControl();
        CreateHandle(new CreateParams {
            Parent = parent, Width = 1, Height = 1,
            Style = 0x40000000 | 0x02000000 | 0x04000000 // CHILD, CLIPCHILDREN, CLIPSIBLINGS
        });
    }

    void ReassertCardOrder()
    {
        if (!controller.IsVisible || Handle == 0) return;
        GetWindowThreadProcessId(GetAncestor(Handle, 2), out int owner);
        for (nint prev = GetWindow(Handle, 3); prev != 0; prev = GetWindow(prev, 3)) {
            GetWindowThreadProcessId(prev, out int pid);
            if (pid == owner && IsWindowVisible(prev)) {
                SetWindowPos(Handle, 0, 0, 0, 0, 0, 0x13);
                return;
            }
        }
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
            using var order = new System.Windows.Forms.Timer { Interval = 45 };
            order.Tick += (_, _) => {
                if (controlHeld && !KeyIsDown(0x11)) UpdateModifier(ref controlHeld, "Control", false);
                if (shiftHeld && !KeyIsDown(0x10)) UpdateModifier(ref shiftHeld, "Shift", false);
                if (leftAltHeld && !IsLeftAltDown()) {
                    leftAltHeld = false;
                    Send(new { kind = "key", code = "AltLeft", down = false });
                }
                ReassertCardOrder();
                if (marqueeBounds.HasValue) DrawMarquee();
            };
            order.Start();
            controller.AcceleratorKeyPressed += (_, e) => {
                const int VK_MENU = 0x12;
                const int VK_ESCAPE = 0x1B;
                const int VK_M = 0x4D;
                bool isDown = e.KeyEventKind is CoreWebView2KeyEventKind.KeyDown or CoreWebView2KeyEventKind.SystemKeyDown;
                bool isUp = e.KeyEventKind is CoreWebView2KeyEventKind.KeyUp or CoreWebView2KeyEventKind.SystemKeyUp;
                // Forward lone modifier state without preventing browser shortcuts or IME.
                if (e.VirtualKey is 0x11 or 0xA2 or 0xA3) {
                    if (isUp || (isDown && !KeyIsDown(VK_MENU) && GetAncestor(GetForegroundWindow(), 2) == GetAncestor(Handle, 2)))
                        UpdateModifier(ref controlHeld, "Control", isDown);
                } else if (e.VirtualKey is 0x10 or 0xA0 or 0xA1) {
                    if (isUp || (isDown && !KeyIsDown(0x11) && !KeyIsDown(VK_MENU) && GetAncestor(GetForegroundWindow(), 2) == GetAncestor(Handle, 2)))
                        UpdateModifier(ref shiftHeld, "Shift", isDown);
                } else if (e.VirtualKey == VK_MENU) {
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
            // Ctrl+wheel is a canvas command. Still allow the app's explicit
            // per-card zoom through controller.ZoomFactor (Shift+wheel).
            page.Settings.IsZoomControlEnabled = false;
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
        finally { marqueeGlass?.Dispose(); SetCanvasDrag(0); dragTimer.Dispose(); SetCanvasMouseCapture(false); Application.ExitThread(); }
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
            case "canvas-drag": SetCanvasDrag(q.GetProperty("ticket").GetInt32()); break;
            case "reassert-order": ReassertCardOrder(); break;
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
                    hit = IsChild(Handle, hit), canvasMouseCapture = canvasMouseHook != 0, electron = hitPid == rootPid, cls = cls.ToString(), region, covered, top, child };
            case "focus": controller.MoveFocus(CoreWebView2MoveFocusReason.Programmatic); break;
            case "move": controller.NotifyParentWindowPositionChanged(); DrawMarquee(); break;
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
            SetCanvasMouseCapture(false);
            marqueeBounds=null;
            marqueeGlass?.Hide();
            controller.IsVisible = false;
            SetWindowPos(Handle, 0, 0, 0, 0, 0, 0x97); // hide, no activate/move/size/reorder
            return;
        }
        int x = q.GetProperty("x").GetInt32(), y = q.GetProperty("y").GetInt32();
        int w = q.GetProperty("width").GetInt32(), h = q.GetProperty("height").GetInt32();
        bool capture = q.TryGetProperty("canvasMouseCapture", out var flag) && flag.GetBoolean() &&
            q.TryGetProperty("canvasCaptureBounds", out _) && q.GetProperty("canvasCaptureBounds").ValueKind == JsonValueKind.Object;
        if (capture) {
            var area = q.GetProperty("canvasCaptureBounds");
            canvasCaptureBounds = new Rect { left = area.GetProperty("l").GetInt32(), top = area.GetProperty("t").GetInt32(),
                right = area.GetProperty("r").GetInt32(), bottom = area.GetProperty("b").GetInt32() };
        }
        SetCanvasMouseCapture(capture);
        var clips = q.GetProperty("exclude").EnumerateArray().Where(clip => {
            int l, t, r, b;
            if (clip.ValueKind == JsonValueKind.Array && clip.GetArrayLength() >= 4) {
                l = clip[0].GetInt32(); t = clip[1].GetInt32(); r = clip[2].GetInt32(); b = clip[3].GetInt32();
            } else if (clip.ValueKind == JsonValueKind.Object) {
                l = clip.GetProperty("l").GetInt32(); t = clip.GetProperty("t").GetInt32();
                r = clip.GetProperty("r").GetInt32(); b = clip.GetProperty("b").GetInt32();
            } else return false;
            return r > x && b > y && l < x + w && t < y + h;
        }).ToArray();
        var regionKey = $"{w}:{h}";
        if (clips.Length > 0) regionKey += $":{x}:{y}:" + string.Join(";", clips.Select(c => c.GetRawText()));
        if (regionKey != lastNativeRegion) {
        var region = CreateRectRgn(0, 0, w, h);
        foreach (var clip in clips) {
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
        else lastNativeRegion = regionKey;
        }
        bool sizeChanged = lastNativeBounds.right != w || lastNativeBounds.bottom != h;
        if (!IsWindowVisible(Handle) || sizeChanged || lastNativeBounds.left != x || lastNativeBounds.top != y) {
            SetWindowPos(Handle, 0, x, y, w, h, 0x50);
            lastNativeBounds = new Rect { left = x, top = y, right = w, bottom = h };
        }
        if (sizeChanged) controller.Bounds = new Rectangle(0, 0, w, h);
        if (!IsWindowVisible(Handle)) ShowWindow(Handle, 4);
        if (!controller.IsVisible) controller.IsVisible = true;
        if (q.TryGetProperty("marquee", out var m) && m.ValueKind == JsonValueKind.Object) {
            marqueeBounds = new Rect { left=m.GetProperty("l").GetInt32(), top=m.GetProperty("t").GetInt32(),
                right=m.GetProperty("r").GetInt32(), bottom=m.GetProperty("b").GetInt32() };
            marqueeStroke = Math.Clamp(m.GetProperty("stroke").GetInt32(), 1, 4);
        } else marqueeBounds=null;
        DrawMarquee();
    }
}
