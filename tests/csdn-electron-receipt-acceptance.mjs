// Windows Electron acceptance after npm run build. Run:
// node tests/csdn-electron-receipt-acceptance.mjs
// Remote navigation is blocked by the dead proxy; CSDN HTML is provided by a
// process-local protocol handler. Each run uses a disposable application profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const data = await mkdtemp(path.join(process.env.TEMP, 'gaochuang-csdn-receipt-'));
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
 const port=await poll(()=>/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1],'No renderer debugger');
 const mainWs=await poll(()=>/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\r\n ]+)/.exec(logs)?.[1],'No main debugger');
 const ts=await poll(async()=>{const t=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();return t.some(x=>x.url.includes('view=dock'))&&t.some(x=>x.url.includes('/index.html')&&!x.url.includes('view='))&&t;},'GUI missing');
 const d=(await connect(ts.find(t=>t.url.includes('view=dock')))).evaluate;
 const u=(await connect(ts.find(t=>t.url.includes('/index.html')&&!t.url.includes('view=')))).evaluate;
 const m=(await connect({webSocketDebuggerUrl:mainWs})).evaluate;
 const title='CSDN synthetic receipt';
 const initial='第一段含 <标签>& 符号。\n\n第二段保留两处空行。\n\n\n  保留缩进与末行。';
 const webBody='第一段：右侧手改版。\n\n第二段含 <标签>&。\n\n```js\n  console.log("保留缩进");\n```\n\n![测试图](https://offline.invalid/article-a.png)\n\n末段不能丢。';
 const doc='<!doctype html><meta charset=utf-8><style>.editor__inner{min-height:60px;white-space:pre-wrap}</style><input placeholder="标题搜索" value="非标题输入"><input class="article-bar__title" style="display:none" value="隐藏旧稿"><input class="article-bar__title" id="actualTitle"><div class="editor__inner" contenteditable=true></div><button class="btn-save">保存草稿</button><button id="publish">发布文章</button><span id="receipt"></span><script>document.querySelector("#actualTitle").value='+JSON.stringify(title)+';document.querySelector(".editor__inner").textContent='+JSON.stringify(webBody)+';window.__saveCount=0; window.__publishCount=0;document.querySelector(".btn-save").onclick=()=>{window.__saveCount++;history.replaceState(null,"","?articleId=7001");document.querySelector("#receipt").textContent="文章已保存";};document.querySelector("#publish").onclick=()=>window.__publishCount++;if(new URL(location.href).searchParams.get("from")==="blank"){document.querySelector("#actualTitle").value="";document.querySelector(".editor__inner").textContent=String.fromCharCode(8203,65279,160);document.querySelector(".editor__inner").style.whiteSpace="normal";}</script>';
 await m('(async()=>{const {session,webContents}=process.getBuiltinModule("module").createRequire(process.cwd()+"/package.json")("electron");globalThis.__csdn=()=>webContents.getAllWebContents().find(w=>w.getURL().includes("editor.csdn.net"));await session.fromPartition("persist:gaochuang-prod").protocol.handle("https",r=>new Response(new URL(r.url).hostname==="editor.csdn.net"?'+JSON.stringify(doc)+':"<!doctype html><p>Offline fixture</p>",{headers:{"Content-Type":"text/html; charset=utf-8"}}));return true;})()');
 await u("gaoChuangApi.setPlatformCardOpen('csdn',true)");
 await poll(()=>m('Boolean(__csdn())'),'CSDN view missing');
 // A distinct first navigation avoids reusing Chromium's startup proxy-failure page.
 await m("__csdn().loadURL('https://editor.csdn.net/md/?qa=receipt-fixture')");
 const read=(expr)=>m('__csdn().executeJavaScript('+JSON.stringify(expr)+')');
 assert.equal(await read('document.querySelector(".editor__inner").innerText'),webBody);
 assert.ok(await u('(async()=>{const p=await gaoChuangApi.loadProject();p.drafts.csdn={...p.drafts.csdn,title:"Local synthetic article",body:'+JSON.stringify(initial)+'};return (await gaoChuangApi.saveProject(p)).ok;})()'));
 await d("gaoChuangApi.setDockState('expanded');gaoChuangApi.notifyPlatformSelected('csdn')");
 const button=(label)=>'[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+'&&!b.disabled)';
 const click=async(label)=>{await poll(()=>d('Boolean('+button(label)+')'),'No enabled button: '+label);await d('('+button(label)+').click()');};
 const receipt=()=>d("gaoChuangApi.loadProject().then(p=>p.status)");
 await click('存网页草稿');
 const saved=await poll(async()=>{const status=await receipt();return status.csdnDraftSavedAt&&status;},'No save receipt');
 assert.match(saved.csdnDraftUrl??'',/articleId=7001/);
 assert.deepEqual(saved.csdnSavedImageSources,['https://offline.invalid/article-a.png']);
 assert.equal(saved.csdnSavedContent.body,webBody);
 assert.equal(await read('window.__saveCount'),1);
 assert.equal(await read('window.__publishCount'),0);
 const open=async id=>m("__csdn().loadURL('https://editor.csdn.net/md/?articleId="+id+"')");
 await open(7001);
 await click('核对重开页');
 const verified=await poll(async()=>{const status=await receipt();return status.csdnDraftVerifiedAt&&status;},'First Dock verification failed');
 assert.equal(verified.csdnDraftUrl,saved.csdnDraftUrl,'successful verification must not erase the save identity');
 assert.deepEqual(verified.csdnSavedImageSources,saved.csdnSavedImageSources,'successful verification must not erase image identity');
 await open(7001);
 await click('核对重开页');
 await poll(()=>d('document.body.innerText.includes("同一草稿、完整标题与正文")'),'Second Dock verification failed');
 const check=async(id, replacement)=>{
  await open(id);
  if(replacement) await read('document.querySelector(".editor__inner").textContent='+JSON.stringify(replacement));
  return d('(async()=>{const p=await gaoChuangApi.loadProject();return gaoChuangApi.verifyReopenedDraft("csdn",{...p.drafts.csdn,...p.status.csdnSavedContent},p.material.images);})()');
 };
 const other=await check(7002);
 assert.equal(other.status,'reopen_mismatch'); assert.equal(other.details.identityMismatch,true);
 const photo=await check(7001,webBody.replace('article-a.png','article-b.png'));
 assert.equal(photo.status,'reopen_mismatch'); assert.equal(photo.details.imageMatch,false);
 const body=await check(7001,webBody.replace('末段不能丢。',''));
 assert.equal(body.status,'reopen_mismatch'); assert.equal(body.details.bodyMatch,false);
 const indentation=await check(7001,webBody.replace('  console','console'));
 assert.equal(indentation.status,'reopen_mismatch'); assert.equal(indentation.details.bodyMatch,false);
 assert.equal(await read('window.__publishCount'),0);
 assert.equal(await d('gaoChuangApi.loadProject().then(p=>p.drafts.csdn.body)'),initial);

 // Styling must not alter the logical Markdown held by these Chromium line boxes.
 const assertMultilineMarkup=async()=>{
  const markup=await read('document.querySelector(".editor__inner").innerHTML');
  assert.match(markup, /<div><br><\/div>/);
  assert.ok(markup.includes('末行'));
 };

 // Hold the real CSDN adapter result until a reload at the same URL has finished.
 const blankUrl='https://editor.csdn.net/md/?from=blank';
 await m('__csdn().loadURL('+JSON.stringify(blankUrl)+')');
 await m(`(()=>{
  const req=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json');
  const csdn=req('./dist-electron/main/adapters/csdn.js');
  const fill=csdn.fillCsdnDraft;
  globalThis.__csdnFillCount=0;
  csdn.fillCsdnDraft=async (...args)=>{
   const result=await fill(...args);
   if (++globalThis.__csdnFillCount===1 && result.ok)
     await new Promise(resolve=>{globalThis.__releaseCsdn=resolve;});
   return result;
  };
 })()`);
 const fillExpression='(async()=>{const p=await gaoChuangApi.loadProject();return gaoChuangApi.fillPlatformDraft("csdn",p.drafts.csdn,[]);})()';
 const late=d(fillExpression);
 late.catch(()=>{});
 await poll(()=>m('Boolean(globalThis.__releaseCsdn)'),'CSDN writing never reached readback barrier');
 await assertMultilineMarkup();
 const old=await read('performance.timeOrigin');
 await read('setTimeout(()=>location.reload(),0)');
 await poll(async()=>await read('performance.timeOrigin').catch(()=>null)!==old && (await read('document.querySelector(".editor__inner")?.innerText').catch(()=>null))?.replace(/[\u200B\uFEFF\u00a0]/g,'')==='', 'same-URL reload did not replace the written CSDN page');
 assert.equal(await read('location.href'),blankUrl);
 await m('globalThis.__releaseCsdn()');
 assert.equal((await late).status,'editor_changed');
 assert.equal((await read('document.querySelector(".editor__inner").innerText')).replace(/[\u200B\uFEFF\u00a0]/g,''),'');
 assert.equal((await d(fillExpression)).ok,true);
 await assertMultilineMarkup();

 console.log(JSON.stringify({passed:true,multilineMarkdownVerified:true,sameUrlLateReceiptRejected:true,explicitRetryWroteNewDocument:true,dockSave:true,capturedRightPageEdits:true,sameIdReopenedTwice:true,differentIdRejected:true,differentPhotoRejected:true,lostParagraphRejected:true,lostMarkdownIndentationRejected:true,localDraftUnchanged:true,publishClicks:0}));
} finally {
 for(const s of sockets)s.close();
 child.kill();
}
