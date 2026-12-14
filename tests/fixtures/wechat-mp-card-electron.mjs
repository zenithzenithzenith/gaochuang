// Run on Windows after npm run build: uses a disposable profile and local fake bridge.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const data = await mkdtemp(path.join(process.env.TEMP, 'gaochuang-wechat-mp-ui-'));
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





// Production renderer; the only configured bridge is the disposable listener below.
const coverPath = path.join(data, 'cover.png');
await writeFile(coverPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const hits=[];
const bridge = http.createServer(async(req,res) => {
  const pathname=new URL(req.url,'http://127.0.0.1').pathname;
  hits.push([req.method,pathname]);
  for await (const chunk of req) {}
  res.setHeader('Content-Type','application/json');
  if(req.headers.authorization!=='Bearer synthetic-bridge-token-123456'){res.statusCode=401;res.end('{}');return;}
  if(pathname==='/healthz'){res.end(JSON.stringify({ok:true,service:'gaochuang-wechat-draft-bridge'}));return;}
  if(pathname==='/drafts/save'){res.statusCode=504;res.end(JSON.stringify({error:{code:'WECHAT_TIMEOUT',message:'fixture response lost',retryable:true}}));return;}
  res.statusCode=404;res.end('{}');
});
await new Promise(resolve=>bridge.listen(0,'127.0.0.1',resolve));
try {
 const port=await poll(()=>/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1],'No renderer debugger');
 const mainWs=await poll(()=>/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\r\n ]+)/.exec(logs)?.[1],'No main debugger');
 const ts=await poll(async()=>{const t=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();return t.some(x=>x.url.includes('/index.html')&&!x.url.includes('view='))&&t;},'GUI missing');
 const u=(await connect(ts.find(t=>t.url.includes('/index.html')&&!t.url.includes('view=')))).evaluate;
 const m=(await connect({webSocketDebuggerUrl:mainWs})).evaluate;
 await m("(async()=>{const e=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron');const s=e.session.fromPartition('gaochuang-model-requests');s.protocol.handle('https',()=>new Response('offline fixture',{status:404}));await s.setProxy({mode:'direct'});})()");
 const cfg={baseUrl:'http://127.0.0.1:'+bridge.address().port,accessToken:'synthetic-bridge-token-123456'};
 const configured=await u("gaoChuangApi.saveWechatMpConfig("+JSON.stringify(cfg)+")");
 assert.equal(configured.status.connection,'unchecked');
 assert.equal(configured.status.authorized,false);
 assert.equal(hits.length,0);
 const cover={id:'fixture-cover',name:'cover.png',path:coverPath,sizeBytes:(await stat(coverPath)).size};
 await u("(async()=>{const p=await gaoChuangApi.loadProject();p.material.images.push("+JSON.stringify(cover)+");p.drafts['wechat-mp']={...p.drafts['wechat-mp'],title:'Synthetic title',body:'Synthetic test only',coverAssetId:'fixture-cover'};return (await gaoChuangApi.saveProject(p)).ok;})()");
 assert.equal((await u("gaoChuangApi.setPlatformCardOpen('wechat-mp',true)")).ok,true);
 const card="[data-workspace-platform='wechat-mp']";
 await poll(()=>u("Boolean(document.querySelector("+JSON.stringify(card)+"))"),'No Wechat MP platform card');
 await u("document.querySelector("+JSON.stringify(card+" .card-logo-tile")+")?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0}));true");
 const text=()=>u("document.querySelector("+JSON.stringify(card)+")?.textContent");
 const click=label=>u("(()=>{const b=[...document.querySelectorAll("+JSON.stringify(card+" button")+")].find(x=>x.textContent.trim()==="+JSON.stringify(label)+");if(!b||b.disabled)return false;b.click();return true;})()");
 await poll(async()=>((await text())||'').includes('已配置桥接，尚未检测连接'),'No honest configured label');
 assert.equal(await click('检测桥接'),true);
 await poll(async()=>((await text())||'').includes('桥接可达，访问令牌有效'),'No authenticated bridge label');
 assert.match(await text(),/公众号权限：待核实/);
 assert.equal(await click('存入公众号草稿箱'),true);
 await poll(()=>u("!!document.querySelector("+JSON.stringify(card+" dialog[open]")+")"),'Save confirmation absent');
 assert.equal(await click('确认存入草稿箱'),true);
 await poll(async()=>((await text())||'').includes('上次新建结果未知，稿窗已锁定重复新建'),'No durable lock UI');
 assert.equal(await click('存入公众号草稿箱'),false);
 const latest=await u("gaoChuangApi.loadProject()");
 assert.ok(latest.status.wechatMp.firstCreatePendingAt);
 assert.equal(latest.status.wechatMp.mediaId,null);
 assert.deepEqual(hits,[['GET','/healthz'],['POST','/drafts/save']]);
 console.log(JSON.stringify({passed:true,uncheckedUntilExplicitProbe:true,bridgeReachableButPermissionUnverified:true,nativeConfirmedMockSave:true,newCreateDisabledAfterUncertainResult:true,firstCreateDurableMarker:true,liveRequests:0}));
} finally {
 for(const socket of sockets) socket.close();
 child.kill();
 await new Promise(resolve=>bridge.close(resolve));
}
