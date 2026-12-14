import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';

import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const data = await mkdtemp(path.join(process.env.TEMP || process.env.TMPDIR || process.cwd(), 'gaochuang-login-refresh-'));

const electron = path.resolve('node_modules/electron/dist/electron.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [
  '.',  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0','--inspect=127.0.0.1:0','--disable-backgrounding-occluded-windows',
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
 const targets=await poll(async()=>{const t=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();return t.some(x=>x.url.includes('view=creator'))&&t.some(x=>x.url.includes('/index.html')&&!x.url.includes('view='))&&t;},'GUI missing');
 const c=(await connect(targets.find(t=>t.url.includes('view=creator')))).evaluate;
 const u=(await connect(targets.find(t=>t.url.includes('/index.html')&&!t.url.includes('view=')))).evaluate;
 const m=(await connect({webSocketDebuggerUrl:mainWs})).evaluate;
 const login='<main><h1>登录视频号助手</h1><div style="width:70px;height:70px">fixture QR (not a real QR)</div><p id="confirm"></p></main>';
 await m("(()=>{const E=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');const S=E.session.fromPartition('persist:gaochuang-wechat-channels');globalThis.Q={requests:0,prompts:0,w:null}; S.protocol.handle('https',req=>{Q.requests++;const url=new URL(req.url);return new Response(url.hostname==='channels.weixin.qq.com'?('<!doctype html><meta charset=utf-8>'+ "+JSON.stringify(login)+"):'',{headers:{'Content-Type':'text/html'}})});E.app.on('web-contents-created',(_e,w)=>{if(w.session===S&&!Q.w)Q.w=w});E.dialog.showMessageBox=async(_w,p)=>{Q.prompts++;Q.prompt=p;return {response:0}};})()");
 assert.equal((await u("gaoChuangApi.setPlatformCardOpen('wechat-channels',true)")).ok,true);
 const page=s=>m("Q.w?.executeJavaScript("+JSON.stringify(s)+")");
 await poll(()=>page("Boolean(document.querySelector('#confirm'))").catch(()=>false),'Official-origin fixture missing');
 const toolbar=()=>u("document.querySelector('[data-workspace-platform=wechat-channels] .workspace-card-toolbar-label')?.textContent");
 const snapshot=()=>m("process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('./dist-electron/main/adapters/wechat-channels.js').snapshotWechatChannelsDom(Q.w)");
 assert.equal((await snapshot()).state,'login_required');
 await poll(async()=> (await toolbar())?.includes('等待微信扫码'),'Missing scan status');
 await page("document.querySelector('#confirm').textContent='二维码已过期'; true");
 await poll(async()=> (await toolbar())?.includes('二维码已过期'),'Missing expired status');
 await page("document.querySelector('#confirm').textContent=''; true");
 await poll(async()=> (await toolbar())?.includes('等待微信扫码'),'Inline QR renewal did not resume waiting');
 await page("document.querySelector('#confirm').textContent='已扫码，请在手机上确认'; true");
 const scanned=await snapshot();
 assert.equal(scanned.qrScanned,true);assert.equal(scanned.state,'login_required');
 await poll(async()=> (await toolbar())?.includes('已扫码，请在手机确认登录'),'No same-page login update');
 await m("process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron').webContents.getAllWebContents().find(w=>w.getURL().includes('/index.html')&&!w.getURL().includes('view=')).send('workflow:arrange',{layoutId:'qr-fixture',platformIds:['wechat-channels'],dockWidth:60})");
 await poll(()=>c("gaoChuangApi.refreshCreatorPlatformStatus('wechat-channels')"),'Expanded card status not acknowledged');
 await u("gaoChuangApi.reloadCard('wechat-channels')");
 await poll(()=>m('Q.prompts===1'),'Login reload lacked confirmation');
 assert.equal(await m('Q.prompt.defaultId'),0);
 assert.equal(await m('Q.requests'),1);
 await page("document.body.innerHTML='<main><label>发表动态<input type=file accept=video/mp4></label><div class=qrcode-wrap style=width:70px;height:70px>预览二维码</div></main>';true");
 await poll(async()=> (await toolbar())==='视频号','Toolbar stale after editor became available');
 assert.equal(await m('Q.requests'),1);
 console.log(JSON.stringify({passed:true,qrWaitsForPhone:true,declinedManualRefreshDoesNotNavigate:true,confirmedEditorRecognized:true,documentRequests:1,realAccountActions:0}));
} finally {for (const socket of sockets) socket.close();child.kill();}