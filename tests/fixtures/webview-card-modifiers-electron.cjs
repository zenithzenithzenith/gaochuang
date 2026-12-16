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
const {WebViewCard}=require('../../dist-electron/main/webview-card');
const cards=new Map(),load=WebViewCard.prototype.loadURL;
WebViewCard.prototype.loadURL=function(url){cards.set(new URL(url).hostname,this);return load.call(this,url)};
require('../../dist-electron/main/index');
async function until(f,msg){
 for(let i=0;i<100;i++){try{const x=await f();if(x)return x}catch{} await wait(100)}
 throw Error(msg);
}
async function run(){
 const wc=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().endsWith('/index.html')&&!w.isLoadingMainFrame()),'renderer');
 const win=BaseWindow.getAllWindows()[0];
 win.show(); win.restore(); win.setSize(1280,850); win.center(); win.setAlwaysOnTop(true); win.focus();
 const ui=s=>wc.executeJavaScript(s);
 await ui("window.ctrl=false;window.shift=false;window.pointerSeen=[];gaoChuangApi.onShieldPointer(e=>window.pointerSeen.push(e.type));gaoChuangApi.onCtrlModeChanged(v=>window.ctrl=v);gaoChuangApi.onShiftZoomModeChanged(v=>window.shift=v);true");
 for(const id of ['douyin','wechat-channels']) await ui("gaoChuangApi.setPlatformCardOpen('"+id+"',true)");
 wc.send('workflow:arrange',{layoutId:'native-modifier-fixture',platformIds:['csdn','douyin','wechat-channels'],dockWidth:60});
 await until(()=>cards.size===2&&Array.from(cards.values()).every(c=>JSON.parse(c.lastLayout||'{}').visible),'native layout');
 await wait(2700); win.show(); win.focus();
 const creator=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().includes('view=creator')),'creator panel');
 // This fixture targets the selection/input layers; do not let mouse position outside the fixture
 // expand the bottom-sheet and legitimately clip the lower native card.
 await creator.executeJavaScript("document.querySelector('.creator-viewport-pass').style.pointerEvents='none';gaoChuangApi.setCreatorPanelOpen(false);true");
 await until(()=>ui("gaoChuangApi.getCreatorPanelState().then(s=>!s.open&&!s.motionId)"),'closed creator panel');
 await wait(240);
 async function surfaces(stage,pass){
   assert.ok(win.isVisible()&&!win.isMinimized(),'The test window is not visible');
   const result=await Promise.all(Array.from(cards.entries()).map(async ([id,c])=>({id,layout:JSON.parse(c.lastLayout),native:await c.request('visibility',{})})));
   record({stage,result,electronFocused:win.isFocused()});
   assert.ok(result.every(x=>x.native.controller&&x.native.region>1&&x.native.canvasMouseCapture===pass),stage+': native controller/region');
   if (process.env.QA_REQUIRE_INTERACTIVE === '1') {
     assert.ok(result.every(x=>x.native.handle&&!x.native.covered),stage+': foreground HWND');
     assert.ok(result.every(x=>x.native.hit),stage+': physical hit target');
   }
 }
 const down=(key,mods={})=>wc.emit('before-input-event',{preventDefault(){}},{type:'keyDown',key,...mods});
 const up=(key,mods={})=>wc.emit('before-input-event',{preventDefault(){}},{type:'keyUp',key,...mods});
 async function modes(ctrl,shift){await until(()=>ui('window.ctrl==='+ctrl+'&&window.shift==='+shift),'keyboard mode');await wait(350);}
 async function wheel(drag=false){
   const bounds=win.getContentBounds(), n=require('electron').screen.dipToScreenPoint({x:bounds.x+Math.round(bounds.width*.26),y:bounds.y+Math.round(bounds.height*.45)});
   const handle=win.getNativeWindowHandle();
   const hwnd=handle.length===8?handle.readBigUInt64LE():BigInt(handle.readUInt32LE());
   await ui('window.pointerSeen=[];true');
   const script=['Add-Type @"','using System;using System.Runtime.InteropServices;public static class QAMouse{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);[DllImport("user32.dll")]public static extern bool GetCursorPos(out System.Drawing.Point p);[DllImport("user32.dll")]public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);}', '"@ -ReferencedAssemblies System.Drawing',
     'if ([QAMouse]::GetForegroundWindow().ToInt64() -ne '+hwnd+') {exit 6}',
     '$prior=New-Object System.Drawing.Point; [QAMouse]::GetCursorPos([ref]$prior)|Out-Null',
     'try { [QAMouse]::SetCursorPos('+n.x+','+n.y+')|Out-Null; Start-Sleep -Milliseconds 35;',
     drag?'[QAMouse]::mouse_event(2,0,0,0,0); Start-Sleep -Milliseconds 45; [QAMouse]::SetCursorPos('+(n.x+48)+','+(n.y+48)+')|Out-Null; Start-Sleep -Milliseconds 55; [QAMouse]::mouse_event(4,0,0,0,0);':
       '[QAMouse]::mouse_event(2048,0,0,120,0);',
     'Start-Sleep -Milliseconds 80 } finally { [QAMouse]::SetCursorPos($prior.X,$prior.Y)|Out-Null }'].join('\n');
   await new Promise((resolve,reject)=>{
     const p=cp.spawn('powershell.exe',['-NoProfile','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,stdio:'ignore'});
     p.on('exit',c=>c===0?resolve():reject(Error('Win32 pointer fixture not available: '+c)));
     p.on('error',reject);
   });
   await until(()=>ui("window.pointerSeen.includes('"+(drag?'up':'wheel')+"')"),'Native mouse was not routed from the physical WebView2 hit target');
 }
 await surfaces('baseline',false);
 async function selectCard(id){
   const r=await ui("JSON.stringify(document.querySelector('[data-workspace-platform="+id+"]').getBoundingClientRect().toJSON())").then(JSON.parse);
   const point=(x,y)=>({x:Math.round(x),y:Math.round(y)});
   const a=point(r.left+15,r.top+15),b=point(r.left+55,r.top+55);
   await ui("document.querySelector('.workspace-canvas').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0,buttons:1,clientX:"+a.x+",clientY:"+a.y+"}));true");
   await ui("window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,buttons:1,clientX:"+b.x+",clientY:"+b.y+"}));true");
   await wait(120);
   await ui("window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0,buttons:0,clientX:"+b.x+",clientY:"+b.y+"}));true");
   await until(()=>ui("document.querySelector('[data-workspace-platform="+id+"]').classList.contains('is-selected')"),'Failed to select '+id);
   await wait(170);
 }
 async function shieldPointer(type,point,buttons){
   const shield=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().startsWith('data:text/html')&&decodeURIComponent(w.getURL()).includes('shieldBridge')),'pointer shield');
   const c=win.getContentBounds();
   await shield.executeJavaScript("window.shieldBridge.sendPointer("+JSON.stringify({type,screenX:c.x+point.x,screenY:c.y+point.y,buttons})+");true");
   await wait(75);
 }
 async function clearSelection(){
   down('Escape');
   await until(()=>ui("document.querySelectorAll('.card-board.is-selected').length===0"),'Escape did not clear selection');
   await wait(170);
 }
 await selectCard('csdn');await surfaces('ordinary-selected',true);
 const ordinaryLeft=await ui("document.querySelector('[data-workspace-platform=csdn]').getBoundingClientRect().left");
 const ordinary=await ui("JSON.stringify(document.querySelector('[data-workspace-platform=csdn]').getBoundingClientRect().toJSON())").then(JSON.parse);
 const a={x:ordinary.left+35,y:ordinary.top+35}, b={x:ordinary.left+19,y:ordinary.top+49};
 await shieldPointer('down',a,1);await shieldPointer('move',b,1);await surfaces('ordinary-dragging',true);await shieldPointer('up',b,0);
 assert.notEqual(await ui("document.querySelector('[data-workspace-platform=csdn]').getBoundingClientRect().left"),ordinaryLeft);
 await clearSelection();await surfaces('ordinary-selection-cleared',false);
 await selectCard('douyin');await surfaces('native-selected',true);
 await clearSelection();await surfaces('native-selection-cleared',false);
 down('Control'); await modes(true,false); await surfaces('ctrl',true); if (process.env.QA_REQUIRE_PHYSICAL_MOUSE === '1') await wheel(true);
 const first=()=>cards.get('creator.douyin.com');
 const rect=()=>ui("JSON.stringify(document.querySelector('[data-workspace-platform=douyin]').getBoundingClientRect().toJSON())").then(JSON.parse);
 async function hostedPointer(type, fraction, buttons, deltaY=0) {
   const b=win.getContentBounds(), r=await rect();
   const p=require('electron').screen.dipToScreenPoint({x:Math.round(b.x+r.left+r.width*.45+fraction),y:Math.round(b.y+r.top+r.height*.4)});
   first().receive({kind:'canvas-pointer',type,x:p.x,y:p.y,buttons,deltaX:0,deltaY});
   await wait(80);
 }
 const uProbe=()=>ui('window.pointerSeen');
 const beforePan=await rect();
 await hostedPointer('down',0,1);await hostedPointer('move',-60,1);await hostedPointer('up',0,0);
 assert.ok(Math.abs((await rect()).left-beforePan.left)>10,'The routed Ctrl drag did not pan the workspace: '+JSON.stringify(await uProbe()));
 const ctrlZoom=first().getZoomFactor();
 const widthBeforeCtrl=(await rect()).width;
 await hostedPointer('wheel',0,0,-120);
 assert.notEqual((await rect()).width,widthBeforeCtrl,'Ctrl wheel did not zoom the canvas');
 assert.equal(first().getZoomFactor(),ctrlZoom,'Ctrl must not change the actual page zoom');
 down('Shift',{control:true}); await modes(true,false); await surfaces('ctrl+shift',true); up('Shift',{control:true});up('Control');
 await modes(false,false);await surfaces('ctrl-release',false);
 down('Shift');await modes(false,true);await surfaces('shift',true);if (process.env.QA_REQUIRE_PHYSICAL_MOUSE === '1') await wheel();
 const zoom=first().getZoomFactor();await hostedPointer('wheel',0,0,-120);
 assert.ok(first().getZoomFactor()>zoom,'The routed Shift wheel did not zoom the hovered WebView2');
 up('Shift');await modes(false,false);await surfaces('shift-release',false);
 down('Shift');await modes(false,true);await surfaces('shift-first',true);
 down('Control',{shift:true});await modes(true,false);up('Shift',{control:true});await surfaces('ctrl-after-shift',true);
 const afterShiftZoom=first().getZoomFactor();await hostedPointer('wheel',0,0,120);
 assert.equal(first().getZoomFactor(),afterShiftZoom);
 up('Control');await modes(false,false);await surfaces('restored',false);
 record({passed:true,appNetworkDisabled:true,hardwareHitChecked:process.env.QA_REQUIRE_INTERACTIVE==='1',physicalMouseChecked:process.env.QA_REQUIRE_PHYSICAL_MOUSE==='1'});
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{record({error:e.stack});app.exit(1)});
