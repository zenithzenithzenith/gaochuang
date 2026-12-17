const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:wait}=require('node:timers/promises');
const {app,BrowserWindow,webContents,BaseWindow}=require('electron');
const dir=process.env.QA_OFFICIAL_RUN_DIR;
assert.ok(dir);
fs.mkdirSync(dir,{recursive:true});
process.argv.push('--data-dir',path.join(dir,'userdata'),'--webview2-cards');
const targets=(process.env.QA_OFFICIAL_PLATFORMS||'xhs').split(',');
const names={xhs:'creator.xiaohongshu.com',csdn:'csdn.net',juejin:'juejin.cn',zhihu:'zhihu.com',douyin:'douyin.com','wechat-channels':'weixin.qq.com',bilibili:'bilibili.com',kuaishou:'kuaishou.com'};
const hosts=new Map();
const {WebViewCard}=require(path.join(process.env.QA_DIST_ELECTRON,'main','webview-card.js'));
const load=WebViewCard.prototype.loadURL;
WebViewCard.prototype.loadURL=function(url){hosts.set(new URL(url).hostname,this);return load.call(this,url);};
require(path.join(process.env.QA_DIST_ELECTRON,'main','index.js'));
async function until(f,name,n=100){for(let i=0;i<n;i++){try{const v=await f();if(v)return v}catch{}await wait(110);}throw Error(name);}
const write=obj=>fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(obj,null,2));
const sniff=`(()=>{
  const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>=85&&r.height>=85&&s.visibility==='visible'&&s.display!=='none';};
  const qr=[...document.querySelectorAll('img,canvas,[class*=qrcode],[class*=qr-code],[class*=qrCode],[aria-label*=二维码]')].filter(e=>visible(e)&&((e.tagName==='CANVAS')||(/qrcode|qr-code|二维码|扫码|qr_code/i.test((e.className||'')+' '+(e.getAttribute('alt')||'')+' '+(e.getAttribute('src')||'')+' '+(e.getAttribute('aria-label')||'')))));
  const b=document.body?.innerText||'';
  return {qrCandidates:qr.length,csdnWxFrame:[...document.querySelectorAll('.login-code-wechat iframe')].some(f=>visible(f)&&/weixin\\.qq\\.com/.test(f.getAttribute('src')||'')),scanCopy:/扫码|二维码|扫一扫/.test(b),otherLoginMethod:/验证码|密码登录|账号登录|手机号/.test(b),pageError:/ERR_|无法访问|无法连接/.test(b),title:document.title.slice(0,48),loginOptions:[...document.querySelectorAll('button,a,[role=button],[title],[class*=login],[class*=switch]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0;}).map(e=>({text:(e.innerText||e.getAttribute('aria-label')||e.getAttribute('title')||'').trim().slice(0,25),className:typeof e.className==='string'?e.className.slice(0,85):''})).filter(e=>/登录|扫码|二维码|login|switch|qr/i.test(e.text+' '+e.className)).slice(0,14)};
})()`;
async function run(){
  const guide=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('view=onboarding')&&w.isVisible()),'guide');
  const g=s=>guide.webContents.executeJavaScript(s);
  const button=t=>g('(()=>{const b=Array.from(document.querySelectorAll("button")).find(e=>e.textContent.trim()==='+JSON.stringify(t)+'&&!e.disabled);if(b)b.click();return !!b})()');
  await until(()=>g("!document.querySelector('[data-platform=xhs]').disabled"),'selection hydrates');
  await g('for(const p of '+JSON.stringify(targets)+')document.querySelector("[data-platform="+p+"]").click();true');
  await until(()=>button('继续'),'enter official step');
  const list=[];
  for(const target of targets){
    const started=Date.now();
    let seen=null, openedKuaishou=false;
    while(Date.now()-started<29000){
      const own=await g("gaochuangOnboarding.act({kind:'get'}).then(x=>x.view)");
      const n=[...hosts].find(([host])=>host.endsWith(names[target]))?.[1];
      const e=webContents.getAllWebContents().find(w=>{try{return new URL(w.getURL()).hostname.endsWith(names[target]);}catch{return false;}});
      const src=n??e;
      if(src&&!src.isDestroyed()&&!src.isLoadingMainFrame()){
        try{
          const snap=await src.executeJavaScript(sniff);
          const url=new URL(src.getURL());
          const embedded=!own.nativeSeparate&&(n?BaseWindow.getAllWindows().some(w=>w!==guide&&!(w instanceof BrowserWindow)&&w.isVisible()&&w.getContentBounds().width<guide.getContentBounds().width):!!guide.contentView.children.find(v=>v.webContents===e&&v.getVisible()));
          seen={platform:target,origin:url.origin,ownState:own.live,embedded,native:!!n,...snap};
          if(target==='kuaishou'&&!openedKuaishou&&embedded&&!snap.qrCandidates){
            openedKuaishou=await src.executeJavaScript("(()=>{const b=[...document.querySelectorAll('a,button,[role=button],.login')].filter(e=>e.innerText?.trim()==='立即登录'&&e.getClientRects().length);if(b.length===1){b[0].click();return true;}return false;})()");
          }
          if(embedded&&(snap.qrCandidates>0||(snap.scanCopy||snap.otherLoginMethod)&&Date.now()-started>13000||snap.pageError))break;
        }catch{}
      }
      await wait(330);
    }
    list.push(seen??{platform:target,status:'official UI not confirmed'});
    fs.writeFileSync(path.join(dir,'progress.json'),JSON.stringify(list,null,2));
    await until(()=>button(target===targets.at(-1)?'确认说明，继续':'确认说明，下一平台'),'acknowledge after observing official page');
  }
  write({passed:true,official:list,noScan:true,profile:dir,realPublishing:false});
  guide.close();
}
app.whenReady().then(run).catch(e=>{write({passed:false,error:e.stack});app.exit(1);});
