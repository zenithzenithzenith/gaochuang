// Real Electron windows and buttons; model/network protocols are exact, isolated local fixtures.
const fs=require('node:fs'), path=require('node:path'), {setTimeout:wait}=require('node:timers/promises');
const assert=require('node:assert/strict');
const {app,BrowserWindow,webContents,session,BaseWindow,dialog,nativeImage}=require('electron');
const phase=process.env.QA_FIRST_RUN_PHASE || 'choose';
const dir=process.env.QA_FIRST_RUN_DIR;
assert.ok(dir,'QA_FIRST_RUN_DIR must be an explicit disposable directory');
fs.mkdirSync(dir,{recursive:true});
process.argv.push('--data-dir',path.join(dir,'userdata'));
app.commandLine.appendSwitch('proxy-server','http://127.0.0.1:9');
const report=(value)=>fs.writeFileSync(path.join(dir,phase+'.json'),JSON.stringify(value,null,2));
const opened=[], modelCalls=[];
const fixtureDoc=(html)=>new Response('<!DOCTYPE html><meta charset=utf-8><style>body{margin:18px;color:#16181c;font:16px sans-serif}main{margin:0 auto;max-width:720px}input,textarea,[contenteditable]{display:block;padding:8px;min-height:26px;border:1px solid #aaa;margin:10px}input{width:75%}.tiptap{height:130px}</style><main>'+html+'</main>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
const PARTS=['persist:gaochuang-prod','persist:gaochuang-douyin','persist:gaochuang-kuaishou','persist:gaochuang-bilibili','persist:gaochuang-wechat-channels','persist:gaochuang-juejin','persist:gaochuang-zhihu'];
app.whenReady().then(()=>{
  for(const partition of PARTS) session.fromPartition(partition).protocol.handle('https',req=>{
    const url=new URL(req.url);
    if(req.resourceType!=='favicon')opened.push(url.hostname);
    if(url.hostname==='creator.xiaohongshu.com'){
      return fixtureDoc('<div id="fixture-content"></div><script>const key="isolated-fixture-login";const panel=document.querySelector("#fixture-content");if(!localStorage.getItem(key)){panel.innerHTML="<h2>扫码登录（隔离测试页面）</h2><button id=fixture-phone>模拟手机确认</button>";document.querySelector("#fixture-phone").onclick=()=>{localStorage.setItem(key,"yes");location.reload();};}else {const photo=localStorage.getItem("isolated-photo-mode")==="yes"&&new URL(location.href).searchParams.get("target")==="image";panel.innerHTML=(photo?"<button aria-selected=true>上传图文</button><input type=file accept=image/*><div class=img-preview></div>":"<button aria-selected=true>写长文</button>")+"<input placeholder=填写标题 class=creator-title><div class=tiptap contenteditable=true></div><button id=never-publish>发布</button>";document.querySelector("#never-publish").onclick=()=>localStorage.setItem("unsafe-publish","yes");if(photo){const input=document.querySelector("input[type=file]");input.onchange=()=>{const p=document.querySelector(".img-preview");p.replaceChildren();for(const f of input.files){const im=new Image();im.width=160;im.height=120;im.src=URL.createObjectURL(f);p.append(im);}};}}</script>');
    }
    if(url.hostname==='editor.csdn.net')return fixtureDoc('<h2>请登录（隔离测试页面）</h2>');
    return fixtureDoc('<h2>请先登录（隔离测试页面）</h2>');
  });
  session.fromPartition('gaochuang-model-requests').protocol.handle('https',async req=>{
    const input=JSON.parse(await req.text().catch(()=> '{}')||'{}');
    modelCalls.push({path:new URL(req.url).pathname,method:req.method,keys:Object.keys(input),prompt:JSON.stringify(input).includes('首次引导验收')});
    const msg=JSON.stringify({title:'首次引导合成标题',body:'仅用于隔离验收。\n\n这是第二段，不发布。',topics:[],imageIds:[]});
    return new Response(JSON.stringify({choices:[{message:{content:msg}}]}),{headers:{'Content-Type':'application/json'}});
  });
});
require(path.join(process.env.QA_DIST_ELECTRON || path.resolve('dist-electron'),'main','index.js'));
async function until(fn,msg,loops=120){ for(let i=0;i<loops;i++){const x=await fn();if(x)return x;await wait(100);}throw Error(msg); }
function dom(c,s){return c.executeJavaScript(s);}
function findGuide(){return BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('view=onboarding')&&w.isVisible());}
function findPlatform(host){return webContents.getAllWebContents().find(w=>w.getURL().startsWith('https://'+host+'/'));}
async function button(wc,label) {
  return dom(wc,"(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==="+JSON.stringify(label)+"&&!x.disabled);if(b)b.click();return !!b;})()");
}
function state(){return JSON.parse(fs.readFileSync(path.join(dir,'workspace','onboarding-v1.json'),'utf8'));}
async function run(){
  const ui=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().endsWith('/index.html')&&!w.isLoadingMainFrame()),'workbench');
  if(phase==='done'){
    await wait(2100);
    assert.equal(findGuide(),undefined,'completed startup should not reopen first-run');
    assert.equal(state().phase,'done');
    assert.deepEqual(await dom(ui,"gaoChuangApi.loadProject().then(p=>p.openPlatforms)"),['xhs','csdn']);
    assert.ok(opened.every(h=>h==='creator.xiaohongshu.com'||h==='editor.csdn.net'),JSON.stringify(opened));
    report({passed:true,phase,opened:[...new Set(opened)]});app.exit(0);return;
  }
  const g=await until(findGuide,'first-run guide');
  const guide=g.webContents;
  const get=()=>dom(guide,"gaochuangOnboarding.act({kind:'get'}).then(r=>r.view)");
  await until(async()=>!!(await get()).setup,'managed setup');
  assert.deepEqual(await dom(ui,"gaoChuangApi.loadProject().then(p=>p.openPlatforms)"),[]);
  if(phase==='choose'){
    assert.deepEqual(opened,[],'no platforms opened before first choice');
    await until(()=>dom(guide,"!document.querySelector('[data-platform=xhs]').disabled"),'selection enabled');
    await dom(guide,"document.querySelector('[data-platform=xhs]').click();document.querySelector('[data-platform=csdn]').click();true");
    await until(()=>button(guide,'继续'),'enter login by button');
    const site=await until(()=>findPlatform('creator.xiaohongshu.com'),'selected real WebContents created');
    await until(()=>dom(site,"!!document.querySelector('#fixture-phone')"),'login page DOM');
    const view=g.contentView.children.find(v=>v.webContents===site);
    await until(()=>view?.getVisible()&&view.getBounds().height>130,'official surface mounted visibly');
    await until(async()=>(await get()).live==='login_required','show truthful not-ready login state');
    assert.deepEqual(state().selected,['xhs','csdn']);
    assert.equal(state().phase,'login');
    assert.ok(!opened.includes('editor.csdn.net'),'only the current platform should be contacted');
    report({passed:true,phase,opened:[...new Set(opened)],stage:state(),officialShellIsReal:true});g.close();return;
  }
  if(phase!=='resume')throw Error('unknown phase');
  assert.deepEqual(state().selected,['xhs','csdn']);
  assert.equal(state().phase,'login','restart should resume actual login');
  const site=await until(()=>findPlatform('creator.xiaohongshu.com'),'resumed selected login');
  await until(()=>dom(site,"!!document.querySelector('#fixture-phone')"),'fixture SMS/QR stage');
  await dom(site,"document.querySelector('#fixture-phone').click();true");
  await until(async()=>(await get()).setup?.marks.xhs==='ready','DOM backed readiness');
  await until(()=>button(guide,'下一平台'),'advance by actual button');
  await until(()=>findPlatform('editor.csdn.net'),'second platform opens in order');
  await until(()=>button(guide,'稍后登录'),'skip selected account');
  await until(()=>button(guide,'进入并配置模型'),'third-step handoff');
  await until(()=>g.isDestroyed(),'gate closed after successful persistence');
  assert.equal(state().phase,'done');
  assert.deepEqual(state().marks,{xhs:'ready',csdn:'skipped'});
  assert.deepEqual(await dom(ui,"gaoChuangApi.loadProject().then(p=>p.openPlatforms)"),['xhs','csdn']);
  const dock=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().includes('view=dock')),'left dock');
  await until(()=>dom(dock,"!!document.querySelector('.ct-models')"),'actual model settings drawer');
  assert.ok(opened.every(h=>h==='creator.xiaohongshu.com'||h==='editor.csdn.net'),JSON.stringify(opened));
  if(process.env.QA_FIRST_RUN_WORKFLOW!=='1'){
    report({passed:true,phase,opened:[...new Set(opened)],stage:state(),modelsDrawer:true,modelCalls});app.exit(0);return;
  }
  const type=(wc,sel,val)=>dom(wc,'(()=>{const e=document.querySelector('+JSON.stringify(sel)+');if(!e)return false;const put=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set;put.call(e,'+JSON.stringify(val)+');e.dispatchEvent(new Event("input",{bubbles:true}));return true;})()');
  await until(()=>button(dock,'添加连接'),'add real model connection');
  assert.ok(await type(dock,'input[placeholder="例如：DeepSeek 主力"]','首次引导验收模型'));
  assert.ok(await type(dock,'input[placeholder="https://api.example.com/v1"]','https://onboarding-fixture.example/v1'));
  assert.ok(await type(dock,'input[placeholder="deepseek-chat"]','first-run-fixture'));
  await until(()=>button(dock,'使用'),'confirm typed custom model');
  assert.ok(await type(dock,'.ct-model-form input[type=password]','onboarding-fixture-not-a-real-key'));
  await until(()=>button(dock,'测试'),'test connection through UI');
  await until(()=>dom(dock,'document.querySelector(".ct-model-form").innerText.includes("连接通过")'),'connection test confirmation');
  await until(()=>button(dock,'保存连接'),'save model through UI');
  await until(()=>dom(dock,'document.querySelector(".ct-models").innerText.includes("首次引导验收模型")&&!document.querySelector(".ct-model-form")'),'connection saved');
  await until(()=>button(dock,'仅外部模型'),'ensure no offline fallback hides API failure');
  await until(()=>dom(dock,"gaoChuangApi.getModelSettings().then(s=>s.mode==='llm')"),'external mode persisted');
  const creator=await until(()=>webContents.getAllWebContents().find(w=>w.getURL().includes('view=creator')),'bottom drawer renderer');
  await until(()=>dom(creator,'(()=>{const b=document.querySelector("button.creator-water-pill:not([hidden])");if(b)b.click();return !!b;})()'),'open bottom UI via actual capsule');
  await until(()=>dom(creator,'gaoChuangApi.getCreatorPanelState().then(s=>s.open&&!s.motionId&&!s.preview)'),'let bottom opening animation settle');
  await until(()=>type(creator,'textarea[aria-label="AI 创作指令"]','首次引导验收：写一篇纯文字小红书长文，标题加两段，不需要图片，不发布。'),'enter bottom text');
  await until(()=>dom(creator,'(()=>{const b=document.querySelector(".ct-platform-picker button[aria-label=小红书]");if(b&&b.getAttribute("aria-pressed")!=="true")b.click();return !!b;})()'),'choose target via actual platform logo');
  assert.deepEqual(await dom(creator,'[...document.querySelectorAll(".ct-platform-picker button[aria-pressed=true]")].map(b=>b.getAttribute("aria-label"))'),['小红书']);
  await until(()=>button(creator,'开始创作'),'start from bottom actual button');
  const task=await until(()=>dom(dock,'(()=>{const e=Array.from(document.querySelectorAll("input,textarea")).find(x=>String(x.value).includes("首次引导合成标题"));return !!e;})()'),'generated draft appears in left editor',240);
  assert.equal(task,true);
  const editor=await until(()=>findPlatform('creator.xiaohongshu.com'),'selected platform still owns official workbench surface');
  await until(()=>dom(editor,'!!document.querySelector("input[placeholder*=标题]")'),'true workspace authoring fixture editor');
  await dom(editor,'document.querySelector("input[placeholder*=标题]").value="隔离已有测试草稿";true');
  await until(async()=>await button(dock,'填入编辑页')||await button(dock,'打开编辑页'),'attempt through real write control');
  await wait(1300);
  assert.equal(await dom(editor,'document.querySelector("input[placeholder*=标题]").value'),'隔离已有测试草稿','no overwrite');
  await until(()=>dom(dock,'/拒绝|未写入|不会覆盖|阻止|已有|防覆盖/.test(document.body.innerText)'),'left UI surfaced blocked write');
  await dom(editor,'document.querySelector("input[placeholder*=标题]").value="";true');
  await until(()=>button(dock,'填入编辑页'),'retry write from left button');
  const readback=await until(()=>dom(editor,'(()=>{const t=document.querySelector("input[placeholder*=标题]").value,b=document.querySelector(".tiptap").innerText;return t.includes("首次引导合成标题")&&b.includes("仅用于隔离验收")&&b.includes("这是第二段")?{title:t,body:b,unsafe:localStorage.getItem("unsafe-publish")}:null})()'),'read back both paragraphs and title entered by the existing platform adapter',180);
  assert.equal(readback.unsafe,null,'no publish');
  assert.ok(modelCalls.some(x=>x.prompt),'production model request survived without local fallback');
  const sample=path.join(dir,'合成验收配图.png');
  const rgba=Buffer.alloc(320*240*4);
  for(let i=0;i<rgba.length;i+=4){rgba[i]=0xb0;rgba[i+1]=0x91;rgba[i+2]=0xf3;rgba[i+3]=255;}
  fs.writeFileSync(sample,nativeImage.createFromBitmap(rgba,{width:320,height:240}).toPNG());
  const chooser=dialog.showOpenDialog;
  dialog.showOpenDialog=async(...args)=>args[args.length-1]?.title?.includes('导入配图')?{canceled:false,filePaths:[sample]}:chooser(...args);
  await until(()=>button(dock,'选小红书配图'),'selected generated draft accepts an actual fixture image through UI');
  await until(()=>dom(ui,"gaoChuangApi.loadProject().then(p=>p.drafts.xhs.imageIds.length===1 && p.material.images.some(i=>i.name==='合成验收配图.png'))"),'fixture image bound and persisted by existing material module');
  await dom(editor,"document.querySelector('input[placeholder*=标题]').value='';document.querySelector('.tiptap').replaceChildren();localStorage.setItem('isolated-photo-mode','yes');true");
  await until(async()=>await button(dock,'填入编辑页')||await button(dock,'打开编辑页'),'write image and text from the actual left panel');
  const photo=await until(()=>dom(editor,"(()=>{const im=document.querySelector('.img-preview img'), t=document.querySelector('input[placeholder*=标题]')?.value, b=document.querySelector('.tiptap')?.innerText;return im?.naturalWidth===320&&t?.includes('首次引导合成标题')&&b?.includes('这是第二段')?{preview:im.naturalWidth,title:t,unsafe:localStorage.getItem('unsafe-publish')}:null;})()"),'actual input file and preview with verified title/body',190);
  assert.equal(photo.unsafe,null,'no publish after synthetic photo');
  report({passed:true,phase,opened:[...new Set(opened)],stage:state(),modelsDrawer:true,modelCalls,readback,photo,blockedBeforeRetry:true});
  app.exit(0);
}
app.whenReady().then(run).catch(async e=>{const hints={};for(const mode of ['creator','dock']){const view=webContents.getAllWebContents().find(w=>w.getURL().includes('view='+mode));if(view)hints[mode]=await dom(view,"document.body.innerText.slice(0,400)").catch(()=>null);}report({passed:false,phase,error:e.stack,opened,modelCalls,hints});app.exit(1);});
