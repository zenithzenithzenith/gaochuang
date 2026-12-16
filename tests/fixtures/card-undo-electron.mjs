// Run after npm run build on Windows: node tests/fixtures/card-undo-electron.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const data = await mkdtemp(path.join(process.env.TEMP || process.cwd(), 'gaochuang-card-undo-'));
const electron = path.resolve('node_modules/electron/dist/electron.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [
  '.', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0','--inspect=127.0.0.1:0','--disable-backgrounding-occluded-windows',
  '--proxy-server=http://127.0.0.1:9', '--data-dir', path.join(data, 'userdata')
], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', (chunk) => { logs += chunk; });
child.stderr.on('data', (chunk) => { logs += chunk; });
const sockets = [];

async function poll(check, message, timeout = 12000) {
  const start = Date.now();
  do {
    const value = await check();
    if (value) return value;
    await delay(130);
  } while (Date.now() - start < timeout);
  throw new Error(message);
}

async function connect(target, onEvent) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  sockets.push(socket);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params?.exceptionDetails?.exception?.description);
    if (msg.method && onEvent) void onEvent(msg, send);
    if (!pending.has(msg.id)) return;
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  });
  const send = async (method, params) => {
    const key = ++id;
    const response = new Promise((resolve) => pending.set(key, resolve));
    socket.send(JSON.stringify({ id: key, method, params }));
    const message = await response;
    if (message.error) throw new Error(message.error.message);
    return message.result;
  };
  await send('Runtime.enable');
  return {
    errors,
    send,
    async evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
      return result.result.value;
    }
  };
}




try {
 const port=await poll(async()=>/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1],'No renderer debugger');
 const mainWs=await poll(async()=>/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\r\n ]+)/.exec(logs)?.[1],'No main debugger');
 const list=()=>fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
 const uiTarget=await poll(async()=>(await list()).find(x=>x.url.includes('/index.html')&&!x.url.includes('view=')),'GUI missing');
 const ui=await connect(uiTarget); const md=await connect({webSocketDebuggerUrl:mainWs});
 const u=ui.evaluate, m=md.evaluate;
 await m("(()=>{ const e=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron'); globalThis.pages=()=>e.webContents.getAllWebContents(); globalThis.win=()=>e.BaseWindow.getAllWindows()[0]; e.Menu.prototype.popup=function(){ globalThis.undoMenu=this; }; })()");
 for(const [id,host] of [['csdn','editor.csdn.net'],['kuaishou','cp.kuaishou.com']]) {
   await u("gaoChuangApi.setPlatformCardOpen('"+id+"',true)");
   await poll(()=>m("pages().some(w=>w.getURL().includes('"+host+"'))"),'No WebContents '+host);
   const url='data:text/html,'+encodeURIComponent('<title>'+host+'</title><main><input class=article-bar__title><textarea id=editor></textarea></main>');
   await m("pages().find(w=>w.getURL().includes('"+host+"')).loadURL("+JSON.stringify(url)+").then(()=>true)");
 }
 await m("pages().find(w=>w.getURL().includes('/index.html')&&!w.getURL().includes('view=')).send('workflow:arrange',{layoutId:'undo-fixture',platformIds:['csdn','kuaishou','devto'],dockWidth:60})");
 const selector=id=>"[data-workspace-platform='"+id+"']";
 await poll(()=>u("!!document.querySelector('[data-workspace-platform=devto].is-expanded')"),'Third card missing');
 await delay(1000);
 assert.deepEqual(await u("Array.from(document.querySelectorAll('.menubar-trigger'),x=>x.textContent)"),['文件','编辑','视图','平台','窗口','撤回']);
 assert.equal(await u("document.querySelectorAll('.workspace-card-toolbar,.workspace-write-badge').length"),0);
 async function menu(){
   await m('globalThis.undoMenu=null');
   await u("document.querySelectorAll('.menubar-trigger')[5].click()");
   return poll(()=>m("globalThis.undoMenu?.items.map(x=>({label:x.label,enabled:x.enabled}))"),'No native undo menu');
 }
 async function undo(){
   const items=await menu();
   assert.equal(items.find(i=>i.label.includes('CSDN'))?.enabled,true);
   assert.ok(!items.some(i=>i.label.includes('DEV')));
   await m("undoMenu.items.find(x=>x.label.includes('CSDN')).click();true");
 }
 const [csdn,other]=await Promise.all(['editor.csdn.net','cp.kuaishou.com'].map(async host=>connect(await poll(async()=>(await list()).find(x=>x.url.includes(host)),'No page '+host))));
 await poll(()=>csdn.evaluate("!!document.querySelector('#editor')").catch(()=>false),"CSDN fixture not ready"); await poll(()=>other.evaluate("!!document.querySelector('#editor')").catch(()=>false),"Other fixture not ready");
 const q=()=>csdn.evaluate("document.querySelector('#editor').value");
 await other.evaluate("document.querySelector('#editor').value='OTHER-CARD'");
 await csdn.evaluate("document.querySelector('#editor').focus()");
 await csdn.send('Input.insertText',{text:'undo this text'});
 assert.equal(await q(),'undo this text');
 await undo();
 await poll(async()=>await q()==='', 'The toolbar click did not undo the right embedded editor');
 await csdn.send('Input.insertText',{text:'shortcut edit'});
 assert.equal(await q(),'shortcut edit');
 await csdn.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'z',code:'KeyZ',modifiers:2,windowsVirtualKeyCode:90,nativeVirtualKeyCode:90});
 await csdn.send('Input.dispatchKeyEvent',{type:'keyUp',key:'z',code:'KeyZ',modifiers:2,windowsVirtualKeyCode:90,nativeVirtualKeyCode:90});
 await poll(async()=>await q()==='', 'Ctrl+Z did not undo embedded editor');
 await csdn.evaluate("window.__customUndo=false;document.querySelector('#editor').addEventListener('keydown',e=>{if(e.ctrlKey&&e.key.toLowerCase()==='z'){e.preventDefault();window.__customUndo=true;}},{once:true});");
 await undo();
 await poll(()=>csdn.evaluate('window.__customUndo'), 'The toolbar did not reach the custom undo handler');
 assert.equal(await other.evaluate("document.querySelector('#editor').value"),'OTHER-CARD');
 await u("(()=>{const el=document.querySelector("+JSON.stringify(selector('csdn'))+");const r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0,clientX:r.left+3,clientY:r.top+3}));return true;})()");
 await poll(()=>u("Boolean(document.querySelector("+JSON.stringify(selector('csdn')+".is-minimized")+"))"),'Fold failed');
 assert.ok(!(await menu()).some(x=>x.label.includes('CSDN')));
 assert.equal(await u("gaoChuangApi.undoCardEdit('csdn')"),false);
 const creator=await connect(await poll(async()=>(await list()).find(x=>x.url.includes('view=creator')),'Creator missing'));
 const checkSheet=async(open)=>{
   await poll(()=>creator.evaluate("gaoChuangApi.getCreatorPanelState().then(s=>s.open==="+open+"&&!s.motionId)"),'Motion incomplete');
   await poll(()=>creator.evaluate("(()=>{const a=document.querySelectorAll('.creator-sheet');const b=a[0]?.getBoundingClientRect();return a.length===1&&Math.abs(b.bottom-innerHeight)<1&&Math.abs(b.left+b.right-innerWidth)<2&&"+(open?"b.height>160":"b.height===18")+"})()"),'Detached creator sheet');
   assert.equal(await m("(()=>{const w=win();const v=w.contentView.children.filter(v=>v.webContents?.getURL().includes('view=creator'));const b=v[0].getBounds(),p=w.getContentBounds();return v.length===1&&b.y+b.height===p.height&&Math.abs(b.x*2+b.width-p.width)<=1})()"),true);
 };
 await creator.evaluate("gaoChuangApi.setCreatorPanelOpen(false)"); await checkSheet(false);
 await creator.evaluate("gaoChuangApi.setCreatorPanelOpen(true,'preview')");
 await delay(90);
 await m("win().unmaximize();win().setContentSize(940,660);true");
 await creator.evaluate("gaoChuangApi.setCreatorPanelOpen(true,'pin')"); await checkSheet(true);
 await creator.evaluate("gaoChuangApi.setCreatorPanelOpen(false)"); await delay(85);
 await m("win().setContentSize(1120,740);win().hide();win().show();true"); await checkSheet(false);
 await ui.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 await m("pages().find(w=>w.getURL().includes('/index.html')&&!w.getURL().includes('view=')).send('workflow:arrange',{layoutId:'reduced',platformIds:['csdn','kuaishou','devto'],dockWidth:60})");
 await poll(()=>u("document.querySelectorAll('.card-board.is-expanded').length>=3&&!document.querySelector('[data-workspace-platform=csdn].is-minimized')"),'Reduced layout not applied',700);
 // Run the normal button through workflow:run, replacing ONLY the model boundary in this disposable process.
 await ui.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
 await m("(()=>{const req=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json'); const {CreatorOrchestrator}=req('./dist-electron/main/creator-orchestrator.js'); CreatorOrchestrator.prototype.submitRun=function(q){globalThis.qaSubmitted=q.platformIds;return {accepted:false,message:'offline end of test'}};return true})()");
 await u("gaoChuangApi.setDockState('hidden')");
 await creator.evaluate("gaoChuangApi.setCreatorPanelOpen(true)"); await checkSheet(true);
 await creator.evaluate("document.querySelector('.ct-ai-textarea').focus()");
 await creator.send('Input.insertText',{text:'Offline workflow fixture'});
 await creator.evaluate("Array.from(document.querySelectorAll('.ct-platform-logo-toggle')).forEach(b=>{if((b.getAttribute('aria-pressed')==='true')!==/CSDN|快手|DEV/i.test(b.getAttribute('aria-label'))) b.click()});true");
 await poll(()=>creator.evaluate("document.querySelectorAll('.ct-platform-logo-toggle[aria-pressed=true]').length===3&&!document.querySelector('.ct-send-btn').disabled"),'Could not select three platforms');
 await u("window.timeline=[];const log=k=>{if(!timeline.some(x=>x[0]===k))timeline.push([k,Math.round(performance.now())])};gaoChuangApi.onCreatorPanelStateChanged(s=>{if(!s.open&&!s.motionId)log('closed')});gaoChuangApi.onDockStateChanged(log);gaoChuangApi.onWorkflowArrange(()=>log('arrange'));true");
 await u("window.framesSeen=[];const snapshot=()=>{if(!window.measureLayout)return; window.framesSeen.push([performance.now(),...['csdn','kuaishou','devto'].map(p=>document.querySelector('[data-workspace-platform='+p+']')?.getBoundingClientRect().top??null)]);requestAnimationFrame(snapshot)};gaoChuangApi.onWorkflowArrange(()=>{window.measureLayout=true;requestAnimationFrame(snapshot)});true");
 await creator.evaluate("document.querySelector('.ct-send-btn').click()");
 await poll(()=>m("globalThis.qaSubmitted?.length===3"),'Workflow did not arrive at stubbed model boundary');
 await u("window.measureLayout=false");
 const frames=await u("framesSeen");
 const moving=frames.filter(f=>f[0]>frames[0][0]+520);
 assert.ok(moving.length>80,'Too few rendered samples during the three-card animation');
 const starts=[1,2,3].map(i=>moving.findIndex((f,j)=>j>0&&f[i]!==null&&Math.abs(f[i]-moving[j-1][i])>=1));
 assert.ok(starts.every(i=>i>=0),'Each target must visibly move: '+starts);
 assert.ok(starts[0]<starts[1]&&starts[1]<starts[2],'Cards did not start visibly in target order: '+starts);
 const separation=[moving[starts[1]][0]-moving[starts[0]][0],moving[starts[2]][0]-moving[starts[1]][0]];
 assert.ok(separation.every(ms=>ms>680),'Targets moved too close together: '+separation);
 const frameGaps=moving.slice(1).map((f,i)=>f[0]-moving[i][0]).sort((a,b)=>a-b);
 const frameP95Ms=Math.round(frameGaps[Math.floor(frameGaps.length*.95)]);

 const timeline=await u("timeline");
 const stages=timeline.filter(([key])=>['closed','pill','expanded','arrange'].includes(key));
 assert.deepEqual(stages.map(x=>x[0]),['closed','pill','expanded','arrange']);
 console.log(JSON.stringify({stages,separation,frameP95Ms,modelCalls:0,passed:true,threeCards:true,reducedMotion:true,creatorGeometry:true,menuUndidCsdn:true,ctrlZUndidCsdn:true,otherCardUnchanged:true,hiddenButtonAndNoIpcOnCollapse:true,realUploads:0}));
} finally {
 for(const socket of sockets) socket.close();
 child.kill();
}