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

// Disposable account-free login flow. Run after npm run build:
// node tests/fixtures/card-login-refresh-electron.mjs
try {
  const port = await poll(async () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1], 'No renderer debugger');
  const mainWs = await poll(async () => /Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\r\n ]+)/.exec(logs)?.[1], 'No main debugger');
  const targets = await poll(async () => {
    const t = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    return t.some(x => x.url.includes('view=creator')) && t.some(x => x.url.includes('/index.html') && !x.url.includes('view=')) && t;
  }, 'GUI missing');
  const c = (await connect(targets.find(t => t.url.includes('view=creator')))).evaluate;
  const u = (await connect(targets.find(t => t.url.includes('/index.html') && !t.url.includes('view=')))).evaluate;
  const m = (await connect({ webSocketDebuggerUrl: mainWs })).evaluate;
  await m(`(() => {
    const E = process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');
    const S = E.session.fromPartition('persist:gaochuang-douyin');
    globalThis.__refreshQA = { reads:0, concurrent:0, peak:0, navigating:0, confidence:0, answer:0, docs:0, page:null, mode:'loading' };
    const Q = __refreshQA;
    const doc = (html) => new Response('<!doctype html><meta charset=utf-8>'+html,{headers:{'Content-Type':'text/html'}});
    S.protocol.handle('https', request => {
      const url = new URL(request.url);
      if (url.host === 'sso.douyin.com') return doc('<p>扫码登录</p>');
      if (url.host !== 'creator.douyin.com') return new Response('',{status:404});
      Q.docs++;
      return doc('<main><p id="state">正在准备</p><input id="challenge" aria-label="test marker"><button id="open" onclick="window.open(\\'https://sso.douyin.com/login\\',\\'_blank\\',\\'popup,width=380,height=300\\')">打开窗口</button></main>');
    });
    E.app.on('web-contents-created', (_event, w) => {
      if (w.session !== S || Q.page) return;
      Q.page = w;
      const evaluate = w.executeJavaScript.bind(w);
      w.executeJavaScript = async (script, gesture) => {
        if (!script.includes('const loginMarkers')) return evaluate(script, gesture);
        Q.reads++;
        Q.peak = Math.max(Q.peak, ++Q.concurrent);
        try { return await evaluate(script, gesture); } finally { Q.concurrent--; }
      };
      w.on('did-navigate', ()=>Q.navigating++);
    });
    E.dialog.showMessageBox = async (...args) => {
      Q.confidence++;
      Q.prompt = args[1];
      return {response:Q.answer};
    };
    return true;
  })()`);
  const state = () => m("(() => { const {reads, peak, navigating, confidence, docs, prompt}=__refreshQA; return {reads, peak, navigating, confidence, docs, prompt}; })()");
  const page = (js) => m("__refreshQA.page.executeJavaScript(" + JSON.stringify(js) + ",true)");
  const card = "document.querySelector('[data-workspace-platform=douyin]')";
  const fold = () => u(`(()=>{ const b=${card}; const r=b.getBoundingClientRect(); b.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0,clientX:r.left+2,clientY:r.top+2})); return true; })()`);
  const unfold = () => u(`(()=>{ const b=${card}.querySelector('.card-logo-tile'); b.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0})); return true; })()`);

  assert.equal((await u("gaoChuangApi.setPlatformCardOpen('douyin',true)")).ok,true);
  await poll(() => u(`${card}?.classList.contains('is-expanded')`),'Opened Douyin card missing');
  await poll(async () => (await state()).reads >= 2,'No read-only status checks while expanded');
  await fold();
  await poll(() => u(`${card}?.classList.contains('is-minimized')`),'Fold did not reach UI');
  await delay(600); // drain any inspection already in flight
  const folded = await state();
  await u("gaoChuangApi.reloadCard('douyin')");
  assert.equal(await c("gaoChuangApi.refreshCreatorPlatformStatus('douyin')"),false);
  await delay(1000);
  assert.deepEqual(await state(),folded,'Folded page must not probe, prompt or navigate');
  await page("document.querySelector('#state').textContent='扫码登录'; document.querySelector('#challenge').value='preserve-login-session'; true");
  await unfold();
  await poll(async () => (await state()).reads > folded.reads,'Expanding did not resume checks');
  await delay(900);
  const login = await state();
  await delay(2600);
  const during = await state();
  assert.ok(during.reads > login.reads && during.reads - login.reads <= 3,
    'Visible login pages should use low-frequency read-only probes');
  assert.equal(during.docs, login.docs, 'Visible login probes must not reload the document');
  assert.equal(login.docs,1,'Status checks navigated away from login document');
  assert.equal(login.peak,1,'More than one status check was in flight');
  await u("gaoChuangApi.reloadCard('douyin')");
  await poll(async () => (await state()).confidence === 1,'Reload did not protect login');
  const prompt = (await state()).prompt;
  assert.equal(prompt.defaultId,0);
  assert.ok(prompt.detail.includes('扫码登录'));
  assert.equal(await page("document.querySelector('#challenge').value"),'preserve-login-session');
  assert.equal((await state()).docs,1);

  // A separate login window is protected even if the opener looks like an editor.
  await page("document.querySelector('#state').textContent=''; document.querySelector('main').insertAdjacentHTML('beforeend','<button>上传视频</button>'); history.pushState({},'',location.pathname+'?next=1'); true");
  await poll(async () => c("gaoChuangApi.refreshCreatorPlatformStatus('douyin')"),'Explicit editor status check failed');
  const opened = await page("document.querySelector('#open').click(); true");
  assert.equal(opened,true);
  await poll(() => m("process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron').webContents.getAllWebContents().some(w=>w.getURL().includes('sso.douyin.com'))"),'Partitioned auth popup missing');
  await u("gaoChuangApi.reloadCard('douyin')");
  await poll(async () => (await state()).confidence === 2,'Reload did not protect popup');
  assert.equal(await page("document.querySelector('#challenge').value"),'preserve-login-session');
  assert.equal((await state()).docs,1);

  await m('__refreshQA.answer=1; true');
  await u("gaoChuangApi.reloadCard('douyin')");
  await poll(async () => (await state()).docs === 2,'Explicitly confirmed reload failed');
  console.log(JSON.stringify({passed:true,foldedChecksStopped:true,expandedChecksResumed:true,automaticReloads:0,loginAndPopupPreservedOnCancel:true,maxConcurrentReads:1,confirmedReloadWorked:true}));
} finally {
  for (const socket of sockets) socket.close();
  child.kill();
}
