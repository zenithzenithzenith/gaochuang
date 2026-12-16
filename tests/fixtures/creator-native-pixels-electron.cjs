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
 const win=BaseWindow.getAllWindows()[0];win.show();win.restore();const {screen}=require('electron'), area=screen.getPrimaryDisplay().workArea;
 win.setBounds({x:area.x+42,y:area.y+40,width:Math.min(1120,area.width-100),height:Math.min(780,area.height-100)});
 win.setAlwaysOnTop(true);win.focus();
 const u=s=>wc.executeJavaScript(s);
 await u("gaoChuangApi.setPlatformCardOpen('xhs',false);gaoChuangApi.setPlatformCardOpen('csdn',false);gaoChuangApi.setDockState('hidden');true");
 for(const id of ['douyin','wechat-channels'])await u("gaoChuangApi.setPlatformCardOpen('"+id+"',true)");
 wc.send('workflow:arrange',{layoutId:'creator-native-pixel',platformIds:['douyin','wechat-channels'],dockWidth:40});
 await until(()=>cards.size===2&&Array.from(cards.values()).every(c=>JSON.parse(c.lastLayout||'{}').visible),'native layout');await wait(2600);
 const native=cards.get('channels.weixin.qq.com');await until(()=>native.executeJavaScript("!!document.querySelector('#qa-click')"),'independent white native fixture');
 const creator=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().includes('view=creator')),'creator');
 const z=screen.getDisplayMatching(win.getBounds()).scaleFactor;
 const layout=JSON.parse(native.lastLayout), host=win.getContentBounds();
 const scanX=Math.max(layout.x+30, Math.round(host.width*z*.6));
 const scanY=Math.min(layout.y+layout.height-25,Math.round((host.height-75)*z));
 const scanW=Math.min(layout.x+layout.width-30-scanX,Math.round(276*z));
 const scan=()=>native.request('qa-scan',{x:scanX,y:scanY,width:scanW});
 await creator.executeJavaScript("document.documentElement.dataset.theme='dark';document.querySelector('.creator-viewport-pass').style.pointerEvents='none';gaoChuangApi.setCreatorPanelOpen(false);true");
 await until(()=>creator.executeJavaScript("gaoChuangApi.getCreatorPanelState().then(s=>!s.open&&!s.motionId)"),'closed panel');
 const base=await scan(); assert.ok(base.safe&&base.values.every(x=>x>=248),'Baseline must be the white dummy page, and the isolated app must be foreground');
 let sampled=0,edgeFrames=0,maxBand=0,over3=0,maxGradient=[];
 async function measure(ms){
  const until=Date.now()+ms;
  do {
   const row=await scan();
   if(!row.safe)throw Error('Unsafe to sample the actual screen: isolated root lost foreground');
   let r=row.values.length-1;
   while(r>=0&&row.values[r]>=245)r--;
   const edge=r;let band=0;
   while(r>=0&&row.values[r]>65&&row.values[r]<245){r--;band++;}
   if(r>=0&&row.values[r]<=65){
     edgeFrames++;
     if(band>maxBand){maxBand=band;maxGradient=row.values.slice(Math.max(0,r-3),edge+4);}
     if(band>3)over3++;
   }
   sampled++;
   await wait(12);
  }while(Date.now()<until);
 }
 for(let i=0;i<16;i++){
  await creator.executeJavaScript("gaoChuangApi.setCreatorPanelOpen(true,'preview');true");
  await measure(i%3===0?210:470);
  await creator.executeJavaScript("gaoChuangApi.setCreatorPanelOpen(false,'preview');true");
  await measure(i%3===0?180:455);
 }
 record({stage:'isolated-exterior-native-pixels',cycles:16,sampled,edgeFrames,maxBand,over3,maxGradient});
 assert.ok(edgeFrames>50,'Did not sample enough bright native/dark sheet crossings');
 assert.ok(over3===0,'Pale exterior band was visible in '+over3+' samples');
 record({passed:true,realPlatformCalls:0});
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{record({error:e.stack});app.exit(1)});
