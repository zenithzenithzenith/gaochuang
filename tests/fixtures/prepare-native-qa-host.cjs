// Build a disposable, offline-only CardHost. No production files/build outputs are replaced.
// Usage: node tests/fixtures/prepare-native-qa-host.cjs
// Use the emitted exe as QA_CARDHOST and leave the normal workspace bin untouched.
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), cp=require('node:child_process');
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'gaochuang-mock-cardhost-'));
const source=path.resolve(__dirname,'../../tools/webview-card');
fs.copyFileSync(path.join(source,'CardHost.csproj'),path.join(scratch,'CardHost.csproj'));
let cs=fs.readFileSync(path.join(source,'Program.cs'),'utf8');
function replace(a,b){if(!cs.includes(a))throw Error('QA hook no longer available: '+a);cs=cs.replace(a,b)}
const synthetic="            page.AddWebResourceRequestedFilter(\"*\", CoreWebView2WebResourceContext.Document);\n            page.WebResourceRequested += (_, e) => {\n                var html = \"<!doctype html><meta charset=utf-8><style>html,body{background:white;margin:0;height:100%;overflow:hidden}button{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:220px;height:120px;padding:16px}</style><button id=qa-click onclick=\\\"this.dataset.clicked=Number(this.dataset.clicked||0)+1\\\">Offline fixture</button>\";\n                e.Response = env.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(html)), 200, \"OK\", \"Content-Type: text/html; charset=utf-8\");\n            };";
replace('            page.Settings.IsZoomControlEnabled = false;', '            page.Settings.IsZoomControlEnabled = false;\n'+synthetic);
const scan="\n    [DllImport(\"user32.dll\")] static extern bool ClientToScreen(nint window, ref Point point);\n    object QaScan(JsonElement q)\n    {\n        var root = GetAncestor(Handle, 2);\n        if (root == 0 || root != GetAncestor(GetForegroundWindow(), 2) || !GetClientRect(root, out var b)) return new { safe=false };\n        int x=q.GetProperty(\"x\").GetInt32(), y=q.GetProperty(\"y\").GetInt32(), width=q.GetProperty(\"width\").GetInt32();\n        if (x < 0 || y < 0 || y >= b.bottom || width < 2 || width > 500 || x + width > b.right) return new { safe=false };\n        var origin = new Point(x,y);\n        if(!ClientToScreen(root, ref origin)) return new { safe=false };\n        if (GetAncestor(WindowFromPoint(new Point(origin.X + width - 2, origin.Y)), 2) != root) return new { safe=false };\n        using var bmp = new Bitmap(width,1);\n        using var gfx = Graphics.FromImage(bmp);\n        gfx.CopyFromScreen(origin.X,origin.Y,0,0,new Size(width,1));\n        var values = new int[width]; var rgb = new int[width][];\n        for(int i=0;i<width;i++){var p=bmp.GetPixel(i,0); values[i]=(p.R+p.G+p.B)/3; rgb[i]=new int[]{p.R,p.G,p.B};}\n        return new { safe=true, values, rgb };\n    }\n";
replace('    async Task<object?> Run(JsonElement q)',scan+'\n    async Task<object?> Run(JsonElement q)');
replace('            case "visibility":','            case "qa-scan": return QaScan(q);\n            case "visibility":');
fs.writeFileSync(path.join(scratch,'Program.cs'),cs);
const out=path.join(scratch,'bin-qa');
const result=cp.spawnSync('dotnet',['build',path.join(scratch,'CardHost.csproj'),'-c','Release','-o',out,'-p:NuGetAudit=false','--ignore-failed-sources'],{encoding:'utf8',windowsHide:true});
if(result.status!==0){console.error(result.stdout,result.stderr);process.exit(result.status||1)}
console.log(JSON.stringify({exe:path.join(out,'GaoChuang.CardHost.exe'),scratch}));
