// Offline Windows fixture. Launch this through Electron; uses a disposable workspace and the actual View menu.
const { app, BrowserWindow, BaseWindow, Menu, nativeImage, webContents } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const qa = fs.mkdtempSync(path.join(app.getPath('temp'), 'gaochuang-guide-qa-'));
fs.writeFileSync(path.join(qa, 'started.json'), JSON.stringify({ qa }));
fs.mkdirSync(path.join(qa,'workspace'),{recursive:true});
fs.writeFileSync(path.join(qa,'workspace','ui-prefs.json'),'{}');
const report = data => fs.writeFileSync(path.join(qa, 'result.json'), JSON.stringify(data, null, 2));
app.commandLine.appendSwitch('proxy-server', 'http://127.0.0.1:9');
process.argv.push('--data-dir', path.join(qa, 'userdata'));
let menu;
Menu.prototype.popup = function () { menu = this; };
require(path.join(process.env.QA_DIST_ELECTRON || path.resolve('dist-electron'), 'main', 'index.js'));
async function until(fn, description) {
  for (let i=0;i<90;i++) {
    const val=await fn();
    if(val)return val;
    await wait(95);
  }
  throw new Error(description);
}
async function run() {
  const page=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().endsWith('/index.html')&&!w.isLoadingMainFrame()),'main UI');
  const ui=s=>page.executeJavaScript(s);
  assert.equal(BrowserWindow.getAllWindows().length,0,'existing/default workspace must open without an onboarding takeover');
  const projectBefore=await ui("gaoChuangApi.loadProject().then(p=>p.openPlatforms)");
  await ui("Array.from(document.querySelectorAll('.menubar-trigger')).find(b=>b.textContent==='视图').click();true");
  const item=await until(()=>menu?.items.find(i=>i.label==='新手引导'),'real View menu entry');
  item.click();
  const guide=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('view=onboarding')&&!w.webContents.isLoadingMainFrame()&&w.isVisible()),'guide window');
  const g=s=>guide.webContents.executeJavaScript(s);
  const parent=BaseWindow.getAllWindows().find(w=>w!==guide);
  assert.ok(parent);
  const bounds=guide.getContentBounds(), base=parent.getContentBounds();
  const start={x:bounds.x-base.x+Math.round(bounds.width*.53),y:bounds.y-base.y+Math.round(bounds.height*.75)};
  const width=Math.round(bounds.width*.40);
  await ui("(()=>{const block=document.createElement('div');block.id='qa-private-local-article';block.style='position:fixed;pointer-events:none;z-index:26000;left:"+start.x+"px;top:"+start.y+"px;width:"+width+"px;color:#141319;font:700 23px/34px Segoe UI,sans-serif;background:transparent;text-align:left';block.textContent='TikTok 原生视频卡';for(const line of ['DEV Community 图文卡','English Markdown 草稿摘要']) { const row=document.createElement('div');row.textContent=line;block.append(row); } document.body.append(block);})();true");
  await wait(230);
  const source=await ui("(()=>{const b=document.querySelector('#qa-private-local-article'),r=b.getBoundingClientRect();return {font:getComputedStyle(b).fontSize,color:getComputedStyle(b).color,width:r.width,height:r.height};})()");
  assert.deepEqual(source,{font:'23px',color:'rgb(20, 19, 25)',width,height:102});
  assert.ok(await ui("document.querySelector('#qa-private-local-article').textContent.includes('TikTok 原生视频卡')"));
  await until(()=>g("document.querySelectorAll('.welcome-platform').length===12"),'real logo grid');
  assert.equal(await g("document.querySelector('.welcome-next').disabled"),true);
  const tiles=await g("Array.from(document.querySelectorAll('.welcome-platform img')).every(i=>i.complete&&i.naturalWidth>0)");
  assert.equal(tiles,true);
  const unavailable=await g("Array.from(document.querySelectorAll('.welcome-platform:disabled'), b=>[b.dataset.platform,b.querySelector('small').textContent,b.getAttribute('aria-pressed')]).sort((a,b)=>a[0].localeCompare(b[0]))");
  assert.deepEqual(unavailable,['devto','tiktok','wechat-mp','youtube'].map(id=>[id,'敬请期待',null]));
  assert.match(await g("document.querySelector('.welcome-count').textContent"),/^0 \/ 8 已选$/);
  await g("Array.from(document.querySelectorAll('.welcome-platform:disabled')).forEach(b=>{b.focus();b.click();b.dispatchEvent(new MouseEvent('click',{bubbles:true}));});true");
  assert.equal(await g("document.activeElement.matches('.welcome-platform:disabled')"),false);
  assert.equal(await g("document.querySelectorAll('.welcome-platform[aria-pressed=true]').length"),0);
  await g("document.querySelector('.welcome-platform').focus()");
  guide.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});guide.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});
  await until(()=>g("document.querySelectorAll('[aria-pressed=true]').length===1"),'keyboard selection');
  await g("Array.from(document.querySelectorAll('.welcome-platform')).filter(b=>/抖音|CSDN/.test(b.textContent)).forEach(b=>b.click());true");
  assert.equal(await g("document.querySelectorAll('[aria-pressed=true]').length"),3);
  await g("document.activeElement?.blur();true");
  const pngs={};
  let frost, liveBackdrop;
  const previous={};
  for(const theme of ['light','dark']) {
    await g("if(document.documentElement.dataset.theme!=="+JSON.stringify(theme)+")document.querySelector('.welcome-window-actions button').click();true");
    await wait(690);
    assert.equal(await g("document.documentElement.dataset.theme"),theme);
    if (theme==='dark') await until(()=>g("(()=>{const img=document.querySelector('.welcome-workspace-backdrop img');return img.complete&&img.naturalWidth>0})()"),'app-owned actual backdrop');
    const capture=await guide.webContents.capturePage();
    assert.ok(!capture.isEmpty());
    const geometry=await g("(()=>{const s=document.querySelector('.welcome-stage'),r=s.getBoundingClientRect();return [r.x,r.y,r.width,r.height,innerWidth,innerHeight,!!document.querySelector('.welcome-shell'),getComputedStyle(document.querySelector('#root')).backgroundColor];})()");
    assert.deepEqual(geometry.slice(0,2),[0,0]);
    assert.ok(Math.abs(geometry[2]-geometry[4])<=1 && Math.abs(geometry[3]-geometry[5])<=1, JSON.stringify(geometry));
    assert.deepEqual(geometry.slice(6),[false,'rgba(0, 0, 0, 0)']);
    const dib=capture.toBitmap();
    assert.equal(dib[3],0,'top left corner alpha');
    assert.equal(dib[dib.length-1],0,'bottom right corner alpha');
    if(theme==='dark') {
      assert.equal(await g("document.querySelector('#welcome-frost feGaussianBlur').getAttribute('stdDeviation')"),'42');
      const initial=await g("document.querySelector('.welcome-workspace-backdrop img').getAttribute('src')");
      const visualBounds=await g("(()=>{const i=document.querySelector('.welcome-workspace-backdrop img');return {w:i.naturalWidth,h:i.naturalHeight,left:i.style.left,top:i.style.top};})()");
      assert.ok(visualBounds.w>0 && visualBounds.w<=Math.ceil((bounds.width+40)/12),JSON.stringify(visualBounds));
      assert.ok(visualBounds.h>0 && visualBounds.h<=Math.ceil((bounds.height+40)/12),JSON.stringify(visualBounds));
      assert.match(initial,/^data:image\/png;base64,/);
      fs.writeFileSync(path.join(qa,'fixture-subsampled.png'),Buffer.from(initial.split(',')[1],'base64'));
      fs.writeFileSync(path.join(qa,'fixture-guide.png'),capture.toPNG());
      await ui("document.querySelector('#qa-private-local-article').style.visibility='hidden';true");
      await until(async()=>{const next=await g("document.querySelector('.welcome-workspace-backdrop img').getAttribute('src')");return next&&next!==initial},'live source change changed aligned dark backdrop');
      const noType=(await guide.webContents.capturePage()).toBitmap();
      await ui("document.querySelector('#qa-private-local-article').style.visibility='visible';true");
      await until(async()=>await g("document.querySelector('.welcome-workspace-backdrop img').getAttribute('src')")===initial,'same text paints same blurred pixels');
      const {width:w,height:h}=capture.getSize();
      let softLuma=0,softEdge=0,samples=0;const deltaAt=(x,y)=>dib[(y*w+x)*4+1]-noType[(y*w+x)*4+1];
      for(let y=Math.floor(h*.758);y<Math.floor(h*.899);y++){for(let x=Math.floor(w*.535);x<Math.floor(w*.78);x++){
        const d=deltaAt(x,y); softLuma=Math.max(Math.abs(d),softLuma);softEdge=Math.max(softEdge,Math.abs(d-deltaAt(x-1,y)));if(Math.abs(d)>=2)samples++;
      }}
      liveBackdrop={visualBounds,softLuma,softEdge,samples,source};
      assert.ok(softLuma>=3&&softEdge<=8&&samples>=200,JSON.stringify(liveBackdrop));
      const roi=async()=>String(await g("document.querySelector('.welcome-workspace-backdrop img').dataset.source")).split(',').map(Number);
      const origin=await roi();
      assert.ok(origin.every(Number.isFinite));
      guide.setPosition(bounds.x+33,bounds.y-19);
      await until(async()=>{const [x,y]=await roi();return Math.abs(x-origin[0]-33)<=2&&Math.abs(y-origin[1]+19)<=2;},'moving guide samples new underlying coordinates');
      guide.setPosition(bounds.x,bounds.y);
      await until(()=>{const rect=guide.getContentBounds();return Math.abs(rect.x-bounds.x)<=1 && Math.abs(rect.y-bounds.y)<=1;},'original window coordinates after move');
      await until(async()=>{const [x,y]=await roi();return Math.abs(x-origin[0])<=2&&Math.abs(y-origin[1])<=2;},'round trip capture realigned');
      await wait(200);
      const alignedShot=await guide.webContents.capturePage();
      const aligned=alignedShot.toBitmap(), alignedSize=alignedShot.getSize();
      fs.writeFileSync(path.join(qa,'fixture-return.png'),alignedShot.toPNG());
      let alignmentError=0, alignmentSamples=0;
      for(let y=Math.floor(h*.77);y<Math.floor(h*.88);y+=5)for(let x=Math.floor(w*.55);x<Math.floor(w*.76);x+=5) {
        const p=(y*w+x)*4+1;
        const q=(Math.round(y/h*alignedSize.height)*alignedSize.width+Math.round(x/w*alignedSize.width))*4+1;
        alignmentError+=Math.abs(aligned[q]-dib[p]);alignmentSamples++;
      }
      liveBackdrop.returnAlignmentError=alignmentError/alignmentSamples;
      liveBackdrop.sizes=[{w,h},alignedSize];
      assert.ok(liveBackdrop.returnAlignmentError<3,JSON.stringify(liveBackdrop));
      await g("const testStyle=document.createElement('style');testStyle.id='qa-no-frost';testStyle.textContent='.welcome-stage::before,.welcome-sidebar::before {filter:none !important}';document.head.append(testStyle);true");
      await wait(130);
      const without=(await guide.webContents.capturePage()).toBitmap();
      await g("document.querySelector('#qa-no-frost').remove();true");
      assert.equal(without.length,aligned.length);
      let maxAlphaDelta=0,changedPigment=0,alphaDifferent=0;
      for(let p=0;p<aligned.length;p+=4){
        const alphaDelta=Math.abs(aligned[p+3]-without[p+3]);
        maxAlphaDelta=Math.max(maxAlphaDelta,alphaDelta);
        if(alphaDelta>2)alphaDifferent++;
        if(Math.max(...[0,1,2].map(c=>Math.abs(aligned[p+c]-without[p+c])))>2) changedPigment++;
      }
      frost={maxAlphaDelta,changedPigment,alphaDifferent,pixels:aligned.length/4};
      // GPU rasterization rounds a few corner edge samples differently when the filter is disabled.
      assert.ok(maxAlphaDelta<=12 && alphaDifferent<frost.pixels*.0005,JSON.stringify(frost));
      assert.ok(changedPigment>100,JSON.stringify(frost));
    }
    const out=path.join(qa, 'gao-onboarding-'+theme+'.png');
    fs.writeFileSync(out,capture.toPNG());pngs[theme]=out;
    if(theme==='light' && process.env.QA_ONBOARDING_PREVIOUS_DIR) {
      const source=path.join(process.env.QA_ONBOARDING_PREVIOUS_DIR,'gao-onboarding-'+theme+'.png');
      const prior=nativeImage.createFromPath(source).toBitmap();
      const next=nativeImage.createFromBuffer(capture.toPNG()).toBitmap();
      assert.equal(prior.length,dib.length,'previous review capture matches viewport');
      let alphaDifferent=0,pigmentChanged=0,meanLightnessDelta=0,plateSamples=0,platePigmentChanged=0;
      const width=capture.getSize().width;
      for(let p=0;p<next.length;p+=4) {
        if(Math.abs(next[p+3]-prior[p+3])>2)alphaDifferent++;
        const changed=Math.abs(next[p]-prior[p])>5||Math.abs(next[p+1]-prior[p+1])>5||Math.abs(next[p+2]-prior[p+2])>5;
        if(changed)pigmentChanged++;
        const x=(p/4)%width,y=Math.floor(p/(4*width)),height=next.length/(4*width);
        // Bare band above the footer deliberately excludes the selection animations and controls.
        if(x>width*.28&&x<width*.96&&y>height*.77&&y<height*.88){plateSamples++;if(changed)platePigmentChanged++;}
        meanLightnessDelta+=0.0722*(next[p]-prior[p])+0.7152*(next[p+1]-prior[p+1])+0.2126*(next[p+2]-prior[p+2]);
      }
      const pixels=dib.length/4;
      previous[theme]={alphaDifferent,pigmentChanged,pixels,plateSamples,platePigmentChanged,meanLightnessDelta:meanLightnessDelta/pixels};
      assert.ok(alphaDifferent<pixels*.0005, theme+" "+JSON.stringify(previous[theme]));
      assert.ok(platePigmentChanged<plateSamples*.01, theme+" "+JSON.stringify(previous[theme]));
      assert.ok(theme!=='dark'||previous[theme].meanLightnessDelta>=-1, theme+" "+JSON.stringify(previous[theme]));
    }
  }

  await g("document.querySelector('.welcome-next').click();true");
  assert.equal(await g("document.querySelector('.welcome-pane').matches('[data-leaving]')"),true);
  await until(()=>g("!!document.querySelector('.welcome-login-top')"),'login guidance');
  assert.match(await g("document.querySelector('.welcome-status').textContent"),/未在指南中验证/);
  assert.deepEqual(await g("Array.from(document.querySelectorAll('.welcome-login-list button'),b=>b.getAttribute('aria-label'))"),['小红书','抖音','CSDN']);
  assert.equal(await g("document.activeElement.id"),'welcome-heading');
  await g("document.querySelector('.welcome-next').click();true");
  await until(()=>g("document.querySelector('.welcome-login-top strong').textContent.includes('抖音')"),'sequential login guidance');
  await g("Array.from(document.querySelectorAll('.welcome-quiet')).find(b=>b.textContent.includes('跳过')).click();true");
  await until(()=>g("document.querySelectorAll('.welcome-preview-flow>div').length===3"),'skip reaches workbench introduction');
  assert.deepEqual(await ui("gaoChuangApi.loadProject().then(p=>p.openPlatforms)"),projectBefore);

  guide.setSize(630,490);
  await wait(380);
  const narrow=await g("(()=>{const root=document.documentElement, f=document.querySelector('.welcome-footer').getBoundingClientRect();return {horizontal:root.scrollWidth-innerWidth,footerVisible:f.bottom<=innerHeight+1};})()");
  assert.ok(narrow.horizontal<=1&&narrow.footerVisible, JSON.stringify(narrow));
  await guide.webContents.debugger.attach('1.3');
  await guide.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.equal(await g("getComputedStyle(document.querySelector('.welcome-pane')).animationName"),'none');
  await g("document.querySelector('.welcome-next').click();true");
  await until(()=>guide.isDestroyed(),'finish closes guide');
  item.click();
  const reopened=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('view=onboarding')&&!w.webContents.isLoadingMainFrame()),'reopen');
  await until(()=>reopened.webContents.executeJavaScript("document.querySelectorAll('.welcome-platform').length===12"),'clean reopened UI');
  assert.equal(await reopened.webContents.executeJavaScript("document.querySelectorAll('[aria-pressed=true]').length"),0);
  reopened.close();
  report({passed:true,pngs,narrow,platforms:12,eligible:8,unavailable,frost,liveBackdrop,previous,transparentCorners:true,keyboard:true,reducedMotion:true,guideReopened:true,projectUnchanged:true,networkBlocked:true});
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{report({passed:false,error:e.stack});app.exit(1)});
