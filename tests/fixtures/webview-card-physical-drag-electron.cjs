// Isolated Windows WebView2 + Electron UI test. No real site or profile.
const {app, webContents, BaseWindow}=require('electron');
const assert=require('node:assert/strict'), fs=require('node:fs'),path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');
const dir=fs.mkdtempSync(path.join(app.getPath('temp'),'gaochuang-native-modifier-'));
process.env.LOCALAPPDATA=dir;
process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--proxy-server=http://127.0.0.1:9 --host-resolver-rules="MAP * ~NOTFOUND"';
app.commandLine.appendSwitch('proxy-server','http://127.0.0.1:9');
process.argv.push('--data-dir',path.join(dir,'userdata'),'--webview2-cards');
const out=path.join(dir,'result.jsonl');
console.log(out);
const cp=require('node:child_process'), spawn=cp.spawn;
if(process.env.QA_CARDHOST) cp.spawn=(file,...args)=>spawn(path.basename(file)==='GaoChuang.CardHost.exe'?process.env.QA_CARDHOST:file,...args);
const record=x=>fs.appendFileSync(out,JSON.stringify(x)+'\n');
const {WebViewCard}=require(path.join(process.env.QA_DIST_ELECTRON || path.resolve('dist-electron'),'main','webview-card.js'));
const cards=new Map(),load=WebViewCard.prototype.loadURL;
WebViewCard.prototype.loadURL=function(url){cards.set(new URL(url).hostname,this);return load.call(this,url)};
require(path.join(process.env.QA_DIST_ELECTRON || path.resolve('dist-electron'),'main','index.js'));
async function until(f,msg){
 for(let i=0;i<100;i++){try{const x=await f();if(x)return x}catch{} await wait(100)}
 throw Error(msg);
}

const winScreen = require('electron').screen;
const list = ['douyin','wechat-channels','csdn'];
const observed=[];const receive=WebViewCard.prototype.receive;
WebViewCard.prototype.receive=function(msg){if(msg.kind==='canvas-pointer'&&msg.ticket) observed.push([msg.ticket,msg.type,msg.x,msg.y]);return receive.call(this,msg)};
async function run(){
  const wc=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().endsWith('/index.html')&&!w.isLoadingMainFrame()),'renderer');
  const win=BaseWindow.getAllWindows()[0];
  win.show(); win.restore();const monitor=winScreen.getPrimaryDisplay().workArea;win.setBounds({x:monitor.x+55,y:monitor.y+50,width:Math.min(1120,monitor.width-120),height:Math.min(780,monitor.height-100)});win.setAlwaysOnTop(true); win.focus();
  const ui=s=>wc.executeJavaScript(s);
  await ui("window.qaPointer=[];document.addEventListener('mousedown',e=>qaPointer.push(['down',e.clientX,e.clientY,e.target.className,e.isTrusted]),true);window.gaoChuangApi.onShieldPointer(e=>{if(e.type==='down'||e.type==='up')qaPointer.push([e.type,e.contentX,e.contentY,e.buttons])});true");
  await ui("gaoChuangApi.setPlatformCardOpen('xhs',false); gaoChuangApi.setDockState('hidden');true");
  for(const id of list) await ui("gaoChuangApi.setPlatformCardOpen('"+id+"',true)");
  wc.send('workflow:arrange',{layoutId:'native-drag-fixture',platformIds:list,dockWidth:35});
  await until(()=>cards.size===2&&Array.from(cards.values()).every(c=>JSON.parse(c.lastLayout||'{}').visible),'native layout');
  await wait(3100);
  const creator=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().includes('view=creator')),'creator');
  await creator.executeJavaScript("document.querySelector('.creator-viewport-pass').style.pointerEvents='none';gaoChuangApi.setCreatorPanelOpen(false);true");
  await until(()=>ui("gaoChuangApi.getCreatorPanelState().then(s=>!s.open&&!s.motionId)"),'closed creator');
  const bounds = win.getContentBounds();
  assert.ok(win.isVisible()&&!win.isMinimized()&&bounds.width>0&&bounds.height>0,'Isolated window was hidden or minimized; no input sent');
  const handle=win.getNativeWindowHandle();
  const hwnd=handle.length===8?handle.readBigUInt64LE():BigInt(handle.readUInt32LE());
  const rect=id=>ui("JSON.stringify(document.querySelector('[data-workspace-platform="+id+"]').getBoundingClientRect().toJSON())").then(JSON.parse);
  async function physical(points,ctrl=false,tag='drag', press=true){
    const title={x:Math.round(bounds.width*.52),y:15}; // blank draggable titlebar, never a menu button
    const screenPoints=points.map(([x,y])=>({x:Math.round(x),y:Math.round(y)}));
    const actions=screenPoints.map((p,i)=>'[GaoDragQa]::'+(i===0?'StartupMove':'Move')+'('+p.x+','+p.y+'); '+(i===0&&press?'Start-Sleep -Milliseconds 100; [GaoDragQa]::Button(2); $ours=$true;':'')+' Start-Sleep -Milliseconds 240');
    const code=['$ErrorActionPreference="Stop"', 'Add-Type @"',
      'using System;using System.Runtime.InteropServices; public static class GaoDragQa {',
      '[StructLayout(LayoutKind.Sequential)] struct R { public int l,t,r,b; }',
      '[StructLayout(LayoutKind.Sequential)] struct Pt { public int X,Y; public Pt(int x,int y){X=x;Y=y;} }',
      '[DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Pt pt); [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();',
      '[DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out R b); [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Pt p);',
      '[DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags); [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);',
      '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);',
      '[DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] static extern bool GetCursorPos(out Pt p);',
      '[DllImport("user32.dll")] static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);',
      '[DllImport("user32.dll")] static extern void keybd_event(byte vk,byte scan,uint flags,UIntPtr extra);',
      'static Pt before; public static IntPtr Root; public static void Save(){GetCursorPos(out before);} public static void Restore(){SetCursorPos(before.X,before.Y);}',
      'public static int ViewW,ViewH; public static bool Owned(IntPtr h){return GetAncestor(h,2)==Root||GetAncestor(h,3)==Root;} public static bool Foreground(){return Owned(GetForegroundWindow());}',
      'static Pt Map(int x,int y) { R b; Pt o=new Pt(0,0); if(!GetClientRect(Root,out b)||!ClientToScreen(Root,ref o)) throw new Exception("Fixture client unavailable"); return new Pt(o.X+(int)Math.Round(x*(double)b.r/ViewW),o.Y+(int)Math.Round(y*(double)b.b/ViewH)); }',
      'public static void StartupMove(int x,int y){ Pt dst=Map(x,y);x=dst.X;y=dst.Y; if(!Owned(WindowFromPoint(new Pt(x,y)))) throw new Exception("Target point not owned by fixture: "+x+","+y); if (!SetCursorPos(x,y)) throw new Exception("Cannot move test cursor");}',
      'public static void Move(int x,int y){ Pt dst=Map(x,y);x=dst.X;y=dst.Y; if(!Foreground()||!Owned(WindowFromPoint(new Pt(x,y))))throw new Exception("Target point not owned by fixture: "+x+","+y); Pt start; GetCursorPos(out start); for(int attempt=0;attempt<5;attempt++){ Pt pos; GetCursorPos(out pos); int dx=x-pos.X,dy=y-pos.Y;if(Math.Abs(dx)<=3&&Math.Abs(dy)<=3)return; if(attempt==0&&Math.Abs(dx)<=25&&Math.Abs(dy)<=25)mouse_event(1,unchecked((uint)dx),unchecked((uint)dy),0,UIntPtr.Zero); else {var sx=GetSystemMetrics(76);var sy=GetSystemMetrics(77);var sw=GetSystemMetrics(78);var sh=GetSystemMetrics(79);mouse_event(0xC001,(uint)((long)(x-sx)*65535/(sw-1)),(uint)((long)(y-sy)*65535/(sh-1)),0,UIntPtr.Zero);} System.Threading.Thread.Sleep(75); } Pt end; GetCursorPos(out end); if(Math.Abs(end.X-x)>6||Math.Abs(end.Y-y)>6) throw new Exception("Hardware MOVE stuck: origin "+start.X+","+start.Y+" target "+x+","+y+" actual "+end.X+","+end.Y); }',
      'public static void Button(uint op){ mouse_event(op,0,0,0,UIntPtr.Zero); } public static void Ctrl(bool down){keybd_event(0x11,0,down?0u:2u,UIntPtr.Zero);}', '}','"@',
      '[GaoDragQa]::SetThreadDpiAwarenessContext([IntPtr](-4))|Out-Null; [GaoDragQa]::Root=[IntPtr]'+hwnd+';[GaoDragQa]::ViewW='+bounds.width+';[GaoDragQa]::ViewH='+bounds.height,
      '[GaoDragQa]::Save(); $ours=$false; $oursCtrl=$false',
      'try {',
      'if (-not [GaoDragQa]::Foreground()) { [GaoDragQa]::SetForegroundWindow([GaoDragQa]::Root)|Out-Null; Start-Sleep -Milliseconds 200 };',
      'if (-not [GaoDragQa]::Foreground()) { [GaoDragQa]::StartupMove('+title.x+','+title.y+'); [GaoDragQa]::Button(2); [GaoDragQa]::Button(4); Start-Sleep -Milliseconds 250 };',
      'if (-not [GaoDragQa]::Foreground()) {throw "Fixture does not own foreground; no drag input sent"};',
      (ctrl?'[GaoDragQa]::Ctrl($true); $oursCtrl=$true; Start-Sleep -Milliseconds 200;':''),
      ...actions,
      (press?'[GaoDragQa]::Button(4); $ours=$false; Start-Sleep -Milliseconds 250;':''),
      '} finally { if($ours){[GaoDragQa]::Button(4)}; if($oursCtrl){[GaoDragQa]::Ctrl($false)}; [GaoDragQa]::Restore() }'].join('\n');
    await new Promise((resolve,reject)=>{
      let log='';
      const p=cp.spawn('powershell.exe',['-NoProfile','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,stdio:['ignore','pipe','pipe']});
      p.stdout.on('data',s=>log+=s);p.stderr.on('data',s=>log+=s);
      p.on('exit',c=>c===0?resolve():reject(Error(tag+': '+log)));
      p.on('error',reject);
    });
  }
  await ui("window.samples=[]; const sample=()=>{const b=document.querySelector('.marquee-selection-box')?.getBoundingClientRect();if(b) samples.push({ right:b.right, bottom:b.bottom });if(window.keepSampling)requestAnimationFrame(sample)};window.keepSampling=true;sample();true");
  const [left,right,ordinary]=await Promise.all(list.map(rect));
  assert.ok(Math.abs(left.top-right.top)<8&& left.left<right.left,'Native cards must be side by side');
  const y=left.top+Math.min(135,left.height/2), start=18, far=right.right+2;
  record({stage:'path',bounds,left,right});
  assert.equal(await ui("document.elementFromPoint("+start+","+(y-40)+")===document.querySelector('.workspace-canvas')"),true,'Marquee must begin on empty canvas DOM');
  const row=[[start,y-40],[left.left-6,y],[left.left+8,y],[left.left+60,y],[left.right-25,y+20],[right.left-4,y+40],[right.left+8,y+40],[right.left+65,y+40],[right.right-25,y+55],[far,y+65],[far,right.bottom+65]];
  if(process.env.QA_WALL_ONLY==='1'){
    await ui("gaoChuangApi.setSelectionShield(true,'default');true");await wait(450);
    const captures=await Promise.all([...cards.values()].map(c=>c.request('visibility',{})));
    assert.ok(captures.every(v=>v.canvasMouseCapture&&v.handle&&v.controller));
    await physical(row,false,'Win32 locked-edge check',false);
    record({stage:'hardware-wall',passed:true,windowCount:captures.length});
    return;
  }
  if(process.env.QA_BLUE_ONLY==='1'){
    await physical([[start,y-40]],false,'activate isolated pixel fixture',false);
    const scale=winScreen.getDisplayMatching(win.getBounds()).scaleFactor;
    const pointsForScan=[['creator.douyin.com',left],['channels.weixin.qq.com',right]].map(([domain,box])=>
      [domain,{x:Math.round((box.left+box.width*.28)*scale),y:Math.round((y+28)*scale),width:20}]);
    const scan=()=>Promise.all(pointsForScan.map(async ([domain,point])=>[domain,await cards.get(domain).request('qa-scan',point)]));
    const before=await scan();
    assert.ok(before.every(([,s])=>s.safe&&s.rgb?.every(([r,g,b])=>r>=245&&g>=245&&b>=245)),'Underlying embedded control must start white and unobscured');
    for(const [direction,plan] of [['left-to-right',row],['right-to-left',[[right.right+3,y-40],[right.right-20,y+20],[right.left+65,y+40],[left.right-25,y+55],[left.left+65,y+60],[start,right.bottom+65]]]]){
      const [p0,...moves]=plan;
      await ui("document.querySelector('.workspace-canvas').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0,buttons:1,clientX:"+p0[0]+",clientY:"+p0[1]+"}));true");
      for(const p of moves) {
        await ui("window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,buttons:1,clientX:"+p[0]+",clientY:"+p[1]+"}));true");
        await wait(65);
      }
      const rows=await scan();
      record({stage:'isolated-native-blue-pixels',direction,firstPixels:rows.map(([d,s])=>[d,s.safe,s.rgb?.[0]])});
      assert.ok(rows.every(([,s])=>s.safe&&s.rgb?.some(([r,g,b])=>r>=160&&r<245&&g-r>=5&&b-r>=15)),'Native WebView2 blue fill was not painted');
      await ui("window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0,buttons:0}));true");
      await until(async()=>(await scan()).every(([,s])=>s.safe&&s.rgb?.every(([r,g,b])=>r>=245&&g>=245&&b>=245)),'Tint not cleared after release');
      record({stage:'native-white-restored',direction});
    }
    wc.emit('before-input-event',{preventDefault(){}},{type:'keyDown',key:'Escape'});
    await wait(260);
    for(const [domain,id] of [['creator.douyin.com','douyin'],['channels.weixin.qq.com','wechat-channels']]) {
      const native=cards.get(domain), g=JSON.parse(native.lastLayout);
      assert.ok(g.visible&&!g.canvasMouseCapture);
      await physical([[(g.x+g.width/2)/scale,(g.y+g.height/2)/scale]],false,'native button after cleared selection: '+id);
      await until(()=>native.executeJavaScript("document.querySelector('#qa-click').dataset.clicked==='1'"),'native button mouse delivery');
      record({stage:'native-button-after-blue-fill',platform:id,passed:true});
    }
    record({stage:'isolated-native-blue-pixels',passed:true,realPlatformCalls:0});
    return;
  }
  async function sweep(points,tag) {
    let working=true, evidence=new Set();
    const sampler=process.env.QA_PIXEL_BLUE==='1' ? (async()=>{
      const scale=winScreen.getDisplayMatching(win.getBounds()).scaleFactor;
      const nativeRow=Math.round((y+9)*scale);
      while(working){
        for(const [domain,box] of [['creator.douyin.com',left],['channels.weixin.qq.com',right]]){
          const q=await cards.get(domain).request('qa-scan',{x:Math.round((box.left+box.width*.28)*scale),y:nativeRow,width:20});
          if(q.safe&&q.rgb?.some(([r,g,b])=>r>=160&&r<245&&g-r>=5&&b-r>=15)) evidence.add(domain);
        }
        await wait(25);
      }
    })() : Promise.resolve();
    try { await physical(points,false,tag); } finally { working=false; await sampler; }
    if(process.env.QA_PIXEL_BLUE==='1'){
      assert.equal(evidence.size,2,'Translucent blue fill did not appear on both native pages: '+Array.from(evidence));
      record({stage:'blue-native-fill',direction:tag,seen:[...evidence]});
    }
  }
  try { await sweep(row,'left-to-right'); } catch (e) { record({marqueeBeforeFailure:(await ui('samples')).slice(-4),domPointer:await ui('qaPointer')}); throw e; }
  const selected=await ui("Array.from(document.querySelectorAll('.card-board.is-selected'),x=>x.dataset.workspacePlatform)");
  const seen=await ui('samples');
  if(!selected.includes('douyin')||!selected.includes('wechat-channels')) record({selected,tail:seen.slice(-5),observed,domPointer:await ui('qaPointer')});
  assert.ok(selected.includes('douyin')&&selected.includes('wechat-channels'),'Marquee did not select both native cards: '+selected);
  assert.ok(Math.max(0,...seen.map(x=>x.right))>right.right,'Box did not extend past far native edge');
  assert.ok(Math.max(0,...seen.map(s=>s.bottom))>right.bottom+30,'Box did not continue into the far blank canvas');
  record({stage:'marquee',selected,maxRight:Math.max(...seen.map(s=>s.right)),nativeRight:right.right,farBlankBottom:Math.max(...seen.map(s=>s.bottom))});
  wc.emit('before-input-event',{preventDefault(){}},{type:'keyDown',key:'Escape'});
  await wait(250);
  await ui('samples.length=0;true');
  const reverse=[[right.right+3,y-40],[right.right+3,y],[right.right-10,y+4],[right.left+60,y+36],
    [right.left-4,y+46],[left.right-8,y+62],[left.left+25,y+88],[start,y+105]];
  await sweep(reverse,'right-to-left');
  const reversed=await ui("Array.from(document.querySelectorAll('.card-board.is-selected'),x=>x.dataset.workspacePlatform)");
  assert.ok(reversed.includes('douyin')&&reversed.includes('wechat-channels'),'Reverse slow sweep did not select both: '+reversed);
  record({stage:'marquee-reverse',selected:reversed});
  // Select the regular card from empty canvas, then drag through and release over the right-hand native card.
  await physical([[ordinary.left-7,ordinary.top+10],[ordinary.left+30,ordinary.top+44]],false,'select regular');
  await until(()=>ui("document.querySelector('[data-workspace-platform=csdn]').classList.contains('is-selected')"),'ordinary card selection');
  const before=await rect('csdn'), nativeBefore=await rect('wechat-channels');
  await physical([[before.left+55,before.top+70],[left.left+100,y],[right.left+100,y+20],[right.right-90,y+100]],false,'group drag across both');
  const after=await rect('csdn');
  assert.ok(Math.abs(after.top-before.top)>30,'Selected regular card did not move across the native area');
  assert.equal(await ui("document.querySelector('.is-dragging')===null"),true,'Group drag stuck after release');
  record({stage:'group-drag',ordinaryY:[before.top,after.top]});
  const ctrlY=Math.max(60,Math.floor(y-5));
  await physical([[right.right+5,ctrlY],[right.left+70,ctrlY],[left.left+65,ctrlY],[start,ctrlY]],true,'ctrl pan across both');
  const afterCtrl=await rect('wechat-channels');
  assert.ok(Math.abs(afterCtrl.left-nativeBefore.left)>20,'Ctrl pan did not travel across native cards');
  assert.equal(await ui("document.querySelector('.workspace-canvas').classList.contains('ctrl-pan-mode')"),false);
  record({stage:'ctrl-pan',nativeX:[nativeBefore.left,afterCtrl.left]});
  await ui('window.keepSampling=false');
  if(process.env.QA_SYNTHETIC_NATIVE === '1'){
    wc.send('workflow:arrange',{layoutId:'native-drag-normal-click',platformIds:list,dockWidth:35});
    await wait(3500);
    for(const [domain,id] of [['creator.douyin.com','douyin'],['channels.weixin.qq.com','wechat-channels']]){
      const native=cards.get(domain);
      assert.equal(await native.executeJavaScript("typeof document.querySelector('#qa-click')"),'object');
      await until(()=>native.executeJavaScript("!!document.querySelector('#qa-click')"),'synthetic native button');
      const g=JSON.parse(native.lastLayout);const scale=winScreen.getDisplayMatching(win.getBounds()).scaleFactor;
      assert.ok(g.visible&&!g.canvasMouseCapture,'Native selection shield did not release: '+id);
      await physical([[(g.x+g.width/2)/scale,(g.y+g.height/2)/scale]],false,'normal native button click: '+id);
      await until(()=>native.executeJavaScript("document.querySelector('#qa-click').dataset.clicked==='1'"),'normal WebView2 button did not receive the real click: '+id);
      record({stage:'normal-native-click',platform:id,passed:true});
    }
  }
  const nativeStates=await Promise.all([...cards.values()].map(c=>c.request('visibility',{})));
  assert.ok(new Set(observed.filter(p=>p[1]==='up').map(p=>p[0])).size>=3,'OS drags did not release independent native leases');
  record({stage:'released',nativeStates,physicalWin32:true,leaseMoves:observed.filter(p=>p[1]==='move').length,leaseUps:observed.filter(p=>p[1]==='up').length,passed:true});
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{record({error:e.stack});app.exit(1)});
