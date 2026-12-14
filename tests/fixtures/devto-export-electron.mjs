// Offline Windows smoke: npm run build && node tests/fixtures/devto-export-electron.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = await mkdtemp(path.join(os.tmpdir(), 'gaochuang-devto-window-'));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const electron = spawn(path.resolve('node_modules/electron/dist/electron.exe'), [
  '.', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--inspect=127.0.0.1:0',
  '--proxy-server=http://127.0.0.1:9', '--data-dir', path.join(root, 'userdata')
], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
electron.stdout.on('data', chunk => { logs += chunk; });
electron.stderr.on('data', chunk => { logs += chunk; });
const sockets = [];

async function poll(fn, label) {
  for (let i = 0; i < 120; i += 1) {
    const value = await fn();
    if (value) return value;
    await delay(100);
  }
  throw new Error(label);
}

async function evaluateAt(url) {
  const socket = new WebSocket(url);
  sockets.push(socket);
  const pending = new Map();
  let id = 0;
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', ({ data }) => {
    const response = JSON.parse(data);
    pending.get(response.id)?.(response);
    pending.delete(response.id);
  });
  return async expression => {
    const response = await new Promise(resolve => {
      pending.set(++id, resolve);
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
    if (response.error || response.result?.exceptionDetails) {
      throw new Error(response.error?.message ?? response.result.exceptionDetails.exception?.description ?? 'Evaluation failed');
    }
    return response.result.result.value;
  };
}

try {
  const devtools = await poll(() => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1], 'No desktop DevTools');
  const mainUrl = await poll(() => /Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\r\n ]+)/.exec(logs)?.[1], 'No main inspector');
  const target = await poll(async () => {
    const all = await (await fetch('http://127.0.0.1:' + devtools + '/json/list')).json();
    return all.find(tab => tab.url.includes('/index.html') && !tab.url.includes('view='));
  }, 'No desktop renderer');
  const main = await evaluateAt(mainUrl);
  const renderer = await evaluateAt(target.webSocketDebuggerUrl);
  await main("(()=>{ const E=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron'); globalThis.__devtoOpened = []; E.shell.openPath=async p=>{__devtoOpened.push(p);return ''}; return true; })()");

  const fixture = { title: 'Electron DEV regression fixture', body: 'Original  \nNext', topics: ['electron'], imageIds: ['fixture-removed'] };
  assert.equal((await renderer('gaoChuangApi.setPlatformCardOpen("devto",true)')).ok, true);
  await poll(() => renderer('Boolean(document.querySelector(".devto-card"))'), 'DEV card did not mount');
  const seed = draft => renderer('(async()=>{ const result=await gaoChuangApi.loadProject(); const p=result.project ?? result; p.drafts.devto={...p.drafts.devto,...' + JSON.stringify(draft) + '}; return gaoChuangApi.saveProject(p); })()');
  const click = () => renderer('(()=>{ const b=[...document.querySelectorAll(".devto-card button")].find(n=>n.textContent.trim()==="导出发布包"); if (!b || b.disabled) return false; b.click();return true; })()');
  assert.equal((await seed(fixture)).ok, true);
  await poll(click, 'Export button not ready');
  await poll(() => main('__devtoOpened.length === 1'), 'Partial export did not expose available folder');
  assert.equal(await renderer('document.querySelector(".devto-card").textContent.includes("发布包不完整")'), true);
  const partialDir = await main('__devtoOpened[0]');
  const partial = JSON.parse(await readFile(path.join(partialDir, 'manifest.json'), 'utf8'));
  assert.equal(partial.status, 'partial');
  assert.equal(partial.missingAssets[0].id, 'fixture-removed');
  assert.equal(await renderer('(async()=>{ const result=await gaoChuangApi.loadProject(); return (result.project??result).status.devto.lastExportDir; })()'), null);

  assert.equal((await seed({ ...fixture, imageIds: [] })).ok, true);
  await poll(click, 'Export button did not re-enable');
  await poll(() => main('__devtoOpened.length === 2'), 'Complete export did not expose folder');
  const fullDir = await main('__devtoOpened[1]');
  assert.notEqual(fullDir, partialDir);
  assert.equal(JSON.parse(await readFile(path.join(fullDir, 'manifest.json'), 'utf8')).status, 'complete');
  assert.equal(await renderer('(async()=>{ const result=await gaoChuangApi.loadProject(); return (result.project??result).status.devto.lastExportDir; })()'), fullDir);
  console.log('DEV desktop export: missing image warning, accessible partial folder, no false receipt, clean complete receipt.');
} finally {
  for (const socket of sockets) socket.close();
  electron.kill();
  await delay(500);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
