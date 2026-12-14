import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';

import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const data = await mkdtemp(path.join(process.env.TEMP || process.env.TMPDIR || process.cwd(), 'gaochuang-login-refresh-'));

const electron = path.resolve('node_modules/electron/dist/electron.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [
  '.',  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0','--inspect=127.0.0.1:0','--disable-backgrounding-occluded-windows',
  '--proxy-server=http://127.0.0.1:9', '--data-dir', path.join(data, 'userdata'), '--login-diagnostics', '--login-home-first'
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
 await m("(()=>{const E=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');const S=E.session.fromPartition('persist:gaochuang-wechat-channels');globalThis.Q={requests:0,prompts:0,w:null,external:[]}; E.shell.openExternal=async(url)=>{Q.external.push(url)}; S.protocol.handle('https',req=>{Q.requests++;const url=new URL(req.url);if(url.pathname==='/fixture-nav') return Response.redirect('https://channels.weixin.qq.com/platform?test=PRIVATE_MARKER_193',302);return new Response(url.hostname==='channels.weixin.qq.com'?('<!doctype html><meta charset=utf-8>'+ "+JSON.stringify(login)+"):'',{headers:{'Content-Type':'text/html'}})});E.app.on('web-contents-created',(_e,w)=>{if(w.session===S&&!Q.w)Q.w=w});E.dialog.showMessageBox=async(_w,p)=>{Q.prompts++;Q.prompt=p;return {response:0}};})()");
 assert.equal((await u("gaoChuangApi.setPlatformCardOpen('wechat-channels',true)")).ok,true);
 const page=s=>m("Q.w?.executeJavaScript("+JSON.stringify(s)+")");
 await poll(()=>page("Boolean(document.querySelector('#confirm'))").catch(()=>false),'Official-origin fixture missing');
 const toolbar=()=>u("document.querySelector('[data-workspace-platform=wechat-channels] .workspace-card-toolbar-label')?.textContent");
 const snapshot=()=>m("process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('./dist-electron/main/adapters/wechat-channels.js').snapshotWechatChannelsDom(Q.w)");
 assert.equal((await snapshot()).state,'login_required');
 await poll(async()=> (await toolbar())?.includes('等待微信扫码'),'Missing scan status');
 const browserButton = "document.querySelector('[aria-label=在浏览器打开视频号创作中心]')";
 assert.equal(await m('Q.external.length'), 0, 'Never open the browser automatically');
 await u(browserButton + '.click()');
 await poll(() => m('Q.external.length===1'), 'Browser fallback did not invoke the external opener');
 assert.deepEqual(await m('Q.external'), ['https://channels.weixin.qq.com/']);
 assert.equal(await m('Q.requests'), 1, 'Opening browser must not reload the embedded view');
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
 assert.equal((await snapshot()).state, 'unknown', 'Home page is not the editor');
 await page("history.pushState(null, '', '/platform/post/create');true");
 await poll(async()=> (await snapshot()).state==='editor_ready','Editor not detected on actual create route');
 await poll(async()=> (await toolbar())==='视频号','Toolbar stale after editor became available');
 assert.equal(await m('Q.requests'),1);
 assert.equal(await u('Boolean(' + browserButton + ')'), false, 'Browser login fallback should hide once editor is ready');
 const trace = async () => {
   const raw = await readFile(path.join(data, 'userdata', 'login-navigation.jsonl'), 'utf8');
   assert.doesNotMatch(raw, /https?:|PRIVATE_MARKER_193|qrcode|二维码/i);
   return raw.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.platform === 'wechat-channels');
 };

 // A mock first-party session survives the same-view navigation before explicit deletion.
 await page("document.cookie='PRIVATE_MARKER_193=PRIVATE_MARKER_193; Path=/; Secure; SameSite=Lax'; true");
 await poll(async () => (await trace()).some(e => e.event === 'cookie-added' && e.cookieScope === 'session' && e.cookieCause === 'inserted'), 'Session cookie addition missing');
 const initial = await trace();
 assert.deepEqual(initial.slice(0, 2).map(e => [e.event, e.route]), [
   ['app-view-create', 'backend-entry'], ['app-open', 'backend-entry']
 ]);
 assert.equal(initial.some(e => e.event === 'app-reload'), false, 'Declined refresh is not an app reload');
 await page("setTimeout(() => { location.href = '/fixture-nav?test=PRIVATE_MARKER_193'; }, 0); true");
 await poll(async () => {
   const entries = await trace();
   return entries.slice(initial.length).some(e => e.event === 'commit' && e.route === 'backend-entry');
 }, 'Backend redirect did not commit');
 assert.equal(await page("document.cookie.includes('PRIVATE_MARKER_193=PRIVATE_MARKER_193')"), true, 'Mock first-party session lost on navigation');
 assert.equal((await trace()).some(e => e.event === 'cookie-removed'), false);
 await page("document.cookie='PRIVATE_MARKER_193=; Path=/; Secure; Max-Age=0'; true");
 await poll(async () => (await trace()).some(e => e.event === 'cookie-removed' && e.cookieScope === 'session'), 'Session cookie removal missing');
 assert.equal(await page("document.cookie.includes('PRIVATE_MARKER_193=PRIVATE_MARKER_193')"), false);
 await page("history.pushState(null, '', '/platform/post/create#PRIVATE_MARKER_193'); true");
 await poll(async () => (await trace()).some(e => e.event === 'in-page' && e.route === 'editor'), 'In-page transition missing');
 await u("gaoChuangApi.navigateCard('wechat-channels','https://channels.weixin.qq.com/login.html?fixture=PRIVATE_MARKER_193')");
 await poll(async () => (await trace()).some(e => e.event === 'commit' && e.route === 'login'), 'App navigation did not commit');
 const entries = await trace();
 const redirect = entries.findIndex(e => e.event === 'redirect' && e.route === 'backend-entry');
 const inPage = entries.findIndex((e, i) => i > redirect && e.event === 'in-page' && e.route === 'editor');
 const appOpen = entries.findIndex(e => e.event === 'app-open' && e.route === 'login');
 const loginCommit = entries.findIndex(e => e.event === 'commit' && e.route === 'login');
 assert.ok(redirect >= 0 && redirect < inPage && inPage < appOpen && appOpen < loginCommit);
 assert.equal(new Set(entries.map(e => e.view)).size, 1, 'Same embedded view used throughout');
 const startIndependent = "document.querySelector('[aria-label=视频号独立登录]')";
 await poll(() => u('Boolean(' + startIndependent + ')'), 'Independent login button missing on login page');
 const requestsBeforePopup = await m('Q.requests');
 await u(startIndependent + '.click()');
 const popup = "process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron').BrowserWindow.getAllWindows().find(win=>win.webContents.session===Q.w.session && win.webContents!==Q.w)";
 await poll(() => m(`Boolean((${popup})?.webContents.getURL().startsWith('https://channels.weixin.qq.com/'))`), 'Independent login window did not open');
 assert.ok((await m('Q.requests')) > requestsBeforePopup);
 assert.equal(await m(`(${popup}).webContents.session===Q.w.session`), true, 'Popup must use the identical platform session');
 assert.equal(await m(`(${popup}).webContents.getLastWebPreferences().sandbox`), true);
 const setMockSignIn = "document.cookie='PRIVATE_MARKER_193=PRIVATE_MARKER_193; Path=/; Secure; SameSite=Lax'; true";
 await m(`(${popup}).webContents.executeJavaScript(${JSON.stringify(setMockSignIn)})`);
 const beforeClose = await m('Q.requests');
 await m(`(${popup}).close();true`);
 const checkLogin = "document.querySelector('[aria-label=视频号检查登录]')";
 await poll(() => u('Boolean(' + checkLogin + ')'), 'Missing explicit post-popup check');
 assert.equal(await m('Q.requests'), beforeClose, 'Closing the popup must not auto-reload the embedded view');
 assert.equal(await page("document.cookie.includes('PRIVATE_MARKER_193=PRIVATE_MARKER_193')"), true, 'The originating card did not see the synthetic login state');
 await u(checkLogin + '.click()');
 await poll(async () => (await m('Q.requests')) > beforeClose, 'Explicit check did not open the creation page');
 await poll(() => page("location.pathname === '/platform/post/create'"), 'Check must use the creation page');
 await poll(async () => (await toolbar())?.includes('等待微信扫码'), 'A login wall on the creation route must not pass');
 await poll(() => page("document.cookie.includes('PRIVATE_MARKER_193=PRIVATE_MARKER_193')"), 'Session not retained after card navigation');
 assert.equal((await trace()).every(e => !Object.hasOwn(e, 'cookieName') && !Object.hasOwn(e, 'cookieValue')), true);
 console.log(JSON.stringify({independentLoginWindow:true,sameSession:true,automaticReload:false,explicitReturn:true}));
 console.log(JSON.stringify({loginTrace:true, homeFirst:true, redirect:true, inPage:true, appOpen:true, sensitiveDataRecorded:false,sessionTimeline:true}));
 console.log(JSON.stringify({passed:true,qrWaitsForPhone:true,declinedManualRefreshDoesNotNavigate:true,confirmedEditorRecognized:true,documentRequests:1,realAccountActions:0}));
} finally {for (const socket of sockets) socket.close();child.kill();}
