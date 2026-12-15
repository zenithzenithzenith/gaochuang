// Opt-in read-only Windows acceptance. The project is disposable. Only the
// two existing app-owned WebView2 profiles persist between runs.
const { app, webContents, BaseWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
if (!process.argv.includes('--webview2-cards')) throw new Error('Explicit --webview2-cards required');
const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'gaochuang-card-live-'));
process.argv.push('--data-dir', path.join(dir, 'userdata'));
const report = data => fs.appendFileSync(path.join(dir, 'result.jsonl'), JSON.stringify(data) + '\n');
const ids = ['wechat-channels', 'douyin'];
const restartOnly = process.argv.includes('--restart-only');
const { WebViewCard } = require('../../dist-electron/main/webview-card');
const windows = new Map();
const originalLoad = WebViewCard.prototype.loadURL;
WebViewCard.prototype.loadURL = function(url) {
  windows.set(new URL(url).hostname === 'creator.douyin.com' ? ids[1] : ids[0], this);
  return originalLoad.call(this, url);
};
require('../../dist-electron/main/index');
const deadline = setTimeout(() => { report({ timeout: true }); app.exit(1); }, 68000);

async function run() {
  let wc;
  for (let i=0; i<80; i++) {
    wc = webContents.getAllWebContents().find(w => w.getURL().endsWith('/index.html') && !w.isLoadingMainFrame());
    if (wc) break;
    await wait(200);
  }
  if (!wc) throw new Error('ui');
  const ui = code => wc.executeJavaScript(code);
  await wait(700);
  const main = BaseWindow.getAllWindows()[0];
  if (restartOnly) main?.minimize();
  else { main?.focus(); main?.moveTop(); main?.setAlwaysOnTop(true); }
  await ui("window.cardEvents={}; gaoChuangApi.onCardStatusChanged(s=>{window.cardEvents[s.platform]=[s.state,!!s.webView2,!!s.hostFailed]}); true");
  for (const id of ids) await ui("gaoChuangApi.setPlatformCardOpen('"+id+"',true).then(r=>r.ok)");
  wc.send('workflow:arrange',{layoutId:'real-card-check',platformIds:ids,dockWidth:60});
  await wait(1000);
  report({boards: await ui("Array.from(document.querySelectorAll('[data-workspace-platform]'),el=>[el.dataset.workspacePlatform,el.clientWidth,el.clientHeight])")});
  function windowForegroundState() {
    return { visible: main?.isVisible() ?? false, minimized: main?.isMinimized() ?? false };
  }
  let interrupted = false;
  async function check(stage) {
    const before = windowForegroundState();
    if (!before.visible || before.minimized) {
      interrupted = true;
      report({stage, unresolved:'parent-window-not-visible', window:before});
      return false;
    }
    const rows = await Promise.all(ids.map(async id => {
      const w = windows.get(id);
      const status = await ui("gaoChuangApi.inspectPlatformPage('"+id+"').then(r=>({status:r.status,upload:!!r.details?.hasVideoInput,edit:!!r.details?.hasDescriptionEditor}))");
      const events = await ui("window.cardEvents['"+id+"']");
      const control = await w?.executeJavaScript("({width:innerWidth,height:innerHeight,visible:document.visibilityState==='visible',editor:/^\\/(platform\\/post\\/(create|edit)|creator-micro\\/content\\/(upload|publish))/.test(location.pathname),file:[...document.querySelectorAll('input[type=file]')].some(el=>!el.disabled && /video|\\.mp4/i.test(el.accept))})").catch(()=>null);
      return {id,events,...status,control,layout:w?.lastLayout && JSON.parse(w.lastLayout),loading:w?.isLoadingMainFrame(),native:await w?.request('visibility',{})};
    }));
    const after = windowForegroundState();
    report({stage, rows, window:after});
    if (!after.visible || after.minimized) {
      interrupted = true;
      return false;
    }
    return rows.every(r => r.events?.[0] === 'editor_ready' && r.events[1] && r.native?.handle && r.native.controller && r.native.hit && r.control?.visible && r.control.editor &&
      r.control.width > 100 && r.control.height > 100 && r.status === 'editor_ready' && (r.upload || r.edit));
  }
  if (restartOnly) {
    // Keep the foreground check short while the two sites load independently.
    for (let i=0; i<12; i++) {
      await wait(1400);
      const states = await Promise.all(ids.map(id => ui("gaoChuangApi.inspectPlatformPage('"+id+"').then(r=>r.status)")));
      if (states.every(state => state === 'editor_ready')) break;
    }
    main.restore();
    main.focus();
    main.setAlwaysOnTop(true);
    await wait(1100);
    const ready = await check('restart');
    await wait(1000);
    const stable = await check('restart-stable');
    report({pass:ready && stable, outcome:ready && stable ? 'pass' : interrupted ? 'inconclusive-window-hidden' : 'fail'});
    if (!ready || !stable) process.exitCode = interrupted ? 2 : 1;
    return;
  }
  let ready = false;
  for (let i=0; i<5; i++) {
    await wait(1600);
    if (await check('opening')) { ready = true; break; }
  }
  let pass = ready && await check('opened');
  if (ready) {
    for (const id of ids) {
      const selector = '[data-workspace-platform="'+id+'"]';
      await ui("(()=>{const el=document.querySelector('"+selector+"');const r=el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,clientX:r.left+5,clientY:r.top+6}));return true})()");
      await wait(1000);
      const folded = await ui("!!document.querySelector('"+selector+" .card-logo-tile')");
      const hidden = await windows.get(id).executeJavaScript("document.hidden");
      const native = await windows.get(id).request('visibility',{});
      report({id,folded,hidden,native});
      pass &&= folded && hidden && !native.handle && !native.controller;
      await ui("document.querySelector('"+selector+" .card-logo-tile')?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));true");
      await wait(1700);
      const restored = await check('restored-'+id);
      pass &&= restored;
    }
  }
  await wait(1800);
  const stable = await check('final');
  report({pass:pass && stable, outcome:pass && stable ? 'pass' : interrupted ? 'inconclusive-window-hidden' : 'fail'});
  if (!pass || !stable) process.exitCode = interrupted ? 2 : 1;
}
app.whenReady().then(run).catch(e => { process.exitCode = 1; report({failed:e.name}); }).finally(() => {
  clearTimeout(deadline);
  app.exit(process.exitCode ?? 0);
});
