import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';

import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const data = await mkdtemp(path.join(process.env.TEMP || process.env.TMPDIR || process.cwd(), 'gaochuang-upload-check-ui-'));

const electron = path.resolve('node_modules/electron/dist/electron.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [
  '.',  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0','--inspect=127.0.0.1:0','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding',
  '--proxy-server=http://127.0.0.1:9', '--data-dir', path.join(data, 'userdata'), '--electron-cards'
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
 const target=async predicate=>await poll(async()=>(await list()).find(predicate),'Missing GUI view');
 const u=(await connect(await target(x=>x.url.endsWith('/index.html')))).evaluate;
 const d=(await connect(await target(x=>x.url.includes('view=dock')))).evaluate;
 const m=(await connect({webSocketDebuggerUrl:mainWs})).evaluate;
 const html='<!doctype html><meta charset=utf-8><input type=file accept=video/mp4><div class=input-editor contenteditable=true>原有文案不得改动</div><video style="width:200px;height:100px" src="data:video/mp4;base64,AA=="></video><div role=status id=state>更换视频</div><button id=save>保存草稿</button><button id=publish>发表</button><script>window.touches=0;document.addEventListener("click",()=>touches++);document.addEventListener("change",()=>touches++);document.addEventListener("input",()=>touches++);</script>';
 await m("(()=>{const E=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');globalThis.Q={e:E,requests:0,w:null}; const s=E.session.fromPartition('persist:gaochuang-wechat-channels'); s.protocol.handle('https',req=>{Q.requests++; return new Response("+JSON.stringify(html)+",{headers:{'Content-Type':'text/html'}})}); E.app.on('web-contents-created',(_e,w)=>{if(w.session===s){Q.w=w;w.setBackgroundThrottling(false)}}); for(const w of E.webContents.getAllWebContents())if(w.getURL().includes('/index.html'))w.setBackgroundThrottling(false); return true;})()");
 await poll(()=>u("!!document.querySelector('.workspace-canvas')"),'Workspace not mounted');
 assert.equal((await u("gaoChuangApi.setPlatformCardOpen('wechat-channels',true)")).ok,true);
 await poll(()=>u("!!document.querySelector('[data-workspace-platform=wechat-channels]')"),'Workspace card missing');
 await m("Q.e.webContents.getAllWebContents().find(w=>w.getURL().endsWith('/index.html')).send('workflow:arrange',{layoutId:'check-upload-fixture',platformIds:['wechat-channels'],dockWidth:60});true");
 const page=s=>m("Q.w?.executeJavaScript("+JSON.stringify(s)+")");
 await poll(()=>page("Boolean(document.querySelector('#state'))").catch(()=>false),'Fixture page missing');
 if(await page("location.pathname !== '/platform/post/create'")){
   await page("history.pushState(null,'','/platform/post/create');true");
 }
 await m("(()=>{const w=Q.e.BaseWindow.getAllWindows()[0];if(w.isMinimized())w.restore();w.showInactive();return w.isVisible()})()");
 await poll(()=>m('Q.e.BaseWindow.getAllWindows()[0].isVisible()'),'Actual offline fixture window did not become visible',4500);
 await u("gaoChuangApi.openDockForPlatformReview('wechat-channels');true");
 const button="Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='核对视频上传')";
 await poll(()=>d("Boolean("+button+")"),'No independent upload-check button');
 const click=()=>d("(()=>{const b="+button+";if(!b||b.disabled)return false;b.click();return true;})()");
 const assertResult=async (message)=>{
   await poll(click,'Button unexpectedly disabled');
   try {
     await poll(()=>d("document.body.innerText.includes("+JSON.stringify(message)+")"),'Result missing: '+message,6500);
   } catch (error) {
     console.error(JSON.stringify({
       feedback: (await d("document.body.innerText")).split('\n').slice(-22),
       snapshot: await m("process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('./dist-electron/main/adapters/wechat-channels.js').snapshotWechatChannelsDom(Q.w).then(x=>({state:x.state,upload:x.uploadState,preview:x.hasMediaPreview}))"),
       pageVisible: await page("document.visibilityState"),
       windowVisible: await m("Q.e.BaseWindow.getAllWindows()[0].isVisible()"),
       current: await d("gaoChuangApi.checkWechatChannelsUpload()")
     }));
     throw error;
   }
 };
 const initialRequests=await m('Q.requests');
 assert.ok(initialRequests>=1);
 await assertResult('当前页已有视频预览，但尚无明确的上传完成提示');
 await page("document.querySelector('#state').textContent='视频上传成功';true");
 await assertResult('当前页有视频预览和明确的上传完成提示');
 await page("document.querySelector('#state').textContent='上传失败';true");
 await assertResult('页面提示视频上传失败');
 await page("document.querySelector('#state').textContent='正在上传';true");
 await assertResult('当前视频仍在上传或处理中');
 await m('Q.e.BaseWindow.getAllWindows()[0].hide();true');
 const hidden = await d('gaoChuangApi.checkWechatChannelsUpload()');
 assert.equal(hidden.status,'editor_not_ready','Hidden host must not report the page status');
 assert.equal(await m('Q.requests'),initialRequests,'Checking must not reload the card');
 assert.equal(await page('window.touches'),0,'Checking must not send click/input/change to the editor');
 assert.equal(await page("document.querySelector('.input-editor').textContent"),'原有文案不得改动');
 assert.equal(await page("document.querySelector('input[type=file]').files.length"),0);
 const fromWrongView=await u('gaoChuangApi.checkWechatChannelsUpload()');
 assert.equal(fromWrongView.status,'editor_not_ready','Only the editor dock may request the check');
 console.log(JSON.stringify({passed:true,checks:['preview_only','complete','failed','uploading','hidden_host_rejected','wrong_sender_rejected'],platformPageClicks:0,fileSelections:0,reloads:0,realAccountActions:0}));
} finally {for(const socket of sockets)socket.close();child.kill();}
