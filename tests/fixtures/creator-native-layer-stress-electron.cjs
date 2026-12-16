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


async function run(){
 const wc=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().endsWith('/index.html')&&!w.isLoadingMainFrame()),'renderer');
 const win=BaseWindow.getAllWindows()[0];win.show();win.restore();
 const ui=s=>wc.executeJavaScript(s);
 await ui("gaoChuangApi.setPlatformCardOpen('douyin',true)");
 await ui("gaoChuangApi.setPlatformCardOpen('wechat-channels',true)");
 wc.send('workflow:arrange',{layoutId:'creator-stress',platformIds:['douyin','wechat-channels'],dockWidth:40});
 await until(()=>cards.size===2&&Array.from(cards.values()).every(c=>JSON.parse(c.lastLayout||'{}').visible),'native layout');
 await wait(2500);
 const creator=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().includes('view=creator')),'creator');
 const c=s=>creator.executeJavaScript(s);
 const dims=()=>win.contentView.children.filter(v=>v.webContents===creator);
 await c("window.measureSheet=true;window.anchorFrames=[];const tick=()=>{if(!measureSheet)return;const el=document.querySelector('.creator-sheet');if(el){const r=el.getBoundingClientRect();anchorFrames.push({bottom:r.bottom,viewH:innerHeight,left:r.left,right:r.right,viewW:innerWidth,h:r.height});}requestAnimationFrame(tick)};tick();true");
 let maxNativeAnchorError=0;
 for(let i=0;i<40;i++){
   await c("gaoChuangApi.setCreatorPanelOpen(true,'preview');true");
   await wait(45+(i%3)*25);
   if(i%8===0){win.setContentSize(920+i,680);win.moveTop();}
   if(i===11||i===23){win.maximize();}
   if(i===12||i===24){win.unmaximize();}
   if(i===27){win.hide();await wait(40);win.show();}
   assert.equal(dims().length,1,'More than one creator renderer was attached');
   const outer=win.getContentBounds(),host=dims()[0].getBounds();
   maxNativeAnchorError=Math.max(maxNativeAnchorError,Math.abs(host.y+host.height-outer.height));
   await c("gaoChuangApi.setCreatorPanelOpen(false,'preview');true");
   await wait(35+(i%3)*20);
   if(i%7===0) await until(()=>c("gaoChuangApi.getCreatorPanelState().then(s=>!s.open&&!s.motionId)"),'sheet settles after hover');
 }
 await c("gaoChuangApi.setCreatorPanelOpen(false);true");
 await until(()=>c("gaoChuangApi.getCreatorPanelState().then(s=>!s.open&&!s.motionId)"),'sheet settles');
 const frames=await c("window.measureSheet=false;anchorFrames");
 const maxBottom=Math.max(...frames.map(f=>Math.abs(f.bottom-f.viewH)));
 const maxCenter=Math.max(...frames.map(f=>Math.abs(f.left+f.right-f.viewW)));
 assert.ok(frames.length>130&&frames.some(f=>f.h>40)&&frames.some(f=>Math.abs(f.h-18)<1),'Transient shapes were not sampled');
 assert.ok(maxBottom<2 && maxCenter<2 && maxNativeAnchorError<=1,'Detached sheet or stale host size');
 record({passed:true,cycles:40,frames:frames.length,maxBottom,maxCenter,maxNativeAnchorError,realPlatformCalls:0,fullDesktopPixelCheck:false});
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{record({error:e.stack});app.exit(1)});
