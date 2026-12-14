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
 await m("(()=>{ const e=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron'); globalThis.pages=()=>e.webContents.getAllWebContents(); })()");
 for(const [id,host] of [['csdn','editor.csdn.net'],['kuaishou','cp.kuaishou.com']]) {
   await u("gaoChuangApi.setPlatformCardOpen('"+id+"',true)");
   await poll(()=>m("pages().some(w=>w.getURL().includes('"+host+"'))"),'No WebContents '+host);
   const url='data:text/html,'+encodeURIComponent('<title>'+host+'</title><main><input class=article-bar__title><textarea id=editor></textarea></main>');
   await m("pages().find(w=>w.getURL().includes('"+host+"')).loadURL("+JSON.stringify(url)+").then(()=>true)");
 }
 await m("pages().find(w=>w.getURL().includes('/index.html')&&!w.getURL().includes('view=')).send('workflow:arrange',{layoutId:'undo-fixture',platformIds:['csdn','kuaishou'],dockWidth:60})");
 const selector=id=>"[data-workspace-platform='"+id+"']";
 const btn=id=>selector(id)+" .workspace-card-undo";
 async function expand(id){
   await poll(()=>u("Boolean(document.querySelector("+JSON.stringify(selector(id))+"))"),id+' missing');
   await u("document.querySelector("+JSON.stringify(selector(id)+" .card-logo-tile")+")?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0})); true");
   await poll(()=>u("(()=>{const b=document.querySelector("+JSON.stringify(btn(id))+");return !!b&&!b.disabled;})()"),'No undo button for '+id);
 }
 await expand('csdn'); await expand('kuaishou');
 const [csdn,other]=await Promise.all(['editor.csdn.net','cp.kuaishou.com'].map(async host=>connect(await poll(async()=>(await list()).find(x=>x.url.includes(host)),'No page '+host))));
 await poll(()=>csdn.evaluate("!!document.querySelector('#editor')").catch(()=>false),"CSDN fixture not ready"); await poll(()=>other.evaluate("!!document.querySelector('#editor')").catch(()=>false),"Other fixture not ready");
 const q=()=>csdn.evaluate("document.querySelector('#editor').value");
 await other.evaluate("document.querySelector('#editor').value='OTHER-CARD'");
 await csdn.evaluate("document.querySelector('#editor').focus()");
 await csdn.send('Input.insertText',{text:'undo this text'});
 assert.equal(await q(),'undo this text');
 const xy=await u("(()=>{const b=document.querySelector("+JSON.stringify(btn('csdn'))+");const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()");
 await u("window.__undoClicks=0;document.querySelector("+JSON.stringify(btn('csdn'))+").addEventListener('click',()=>window.__undoClicks++)");
 for(const type of ['mousePressed','mouseReleased']) await ui.send('Input.dispatchMouseEvent',{type,...xy,button:'left',clickCount:1});
 assert.equal(await u('window.__undoClicks'),1);
 await poll(async()=>await q()==='', 'The toolbar click did not undo the right embedded editor');
 await csdn.send('Input.insertText',{text:'shortcut edit'});
 assert.equal(await q(),'shortcut edit');
 await csdn.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'z',code:'KeyZ',modifiers:2,windowsVirtualKeyCode:90,nativeVirtualKeyCode:90});
 await csdn.send('Input.dispatchKeyEvent',{type:'keyUp',key:'z',code:'KeyZ',modifiers:2,windowsVirtualKeyCode:90,nativeVirtualKeyCode:90});
 await poll(async()=>await q()==='', 'Ctrl+Z did not undo embedded editor');
 await csdn.evaluate("window.__customUndo=false;document.querySelector('#editor').addEventListener('keydown',e=>{if(e.ctrlKey&&e.key.toLowerCase()==='z'){e.preventDefault();window.__customUndo=true;}},{once:true});");
 for(const type of ['mousePressed','mouseReleased']) await ui.send('Input.dispatchMouseEvent',{type,...xy,button:'left',clickCount:1});
 await poll(()=>csdn.evaluate('window.__customUndo'), 'The toolbar did not reach the custom undo handler');
 assert.equal(await other.evaluate("document.querySelector('#editor').value"),'OTHER-CARD');
 await u("(()=>{const el=document.querySelector("+JSON.stringify(selector('csdn'))+");const r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0,clientX:r.left+3,clientY:r.top+3}));return true;})()");
 await poll(()=>u("Boolean(document.querySelector("+JSON.stringify(selector('csdn')+".is-minimized")+"))"),'Fold failed');
 assert.equal(await u("Boolean(document.querySelector("+JSON.stringify(btn('csdn'))+"))"),false);
 assert.equal(await u("gaoChuangApi.undoCardEdit('csdn')"),false);
 console.log(JSON.stringify({passed:true,toolbarUndidCsdn:true,ctrlZUndidCsdn:true,otherCardUnchanged:true,hiddenButtonAndNoIpcOnCollapse:true,realUploads:0}));
} finally {
 for(const socket of sockets) socket.close();
 child.kill();
}