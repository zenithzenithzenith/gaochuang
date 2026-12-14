// Run with the local Electron executable after building the main process.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { loginDiagnosticHome, makeLoginNavigationTrace, observeLoginSession, observeLoginNavigation } =
  require('../../dist-electron/main/login-navigation-trace');
const { snapshotDouyinDom } = require('../../dist-electron/main/adapters/douyin');
const { snapshotWechatChannelsDom } = require('../../dist-electron/main/adapters/wechat-channels');

const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'gaochuang-electron-baseline-'));
app.setPath('userData', dir);
const log = path.join(dir, 'baseline.jsonl');
const trace = makeLoginNavigationTrace(line => fs.appendFileSync(log, line));
console.log(log);

async function baseline(platform, read) {
  const win = new BrowserWindow({
    width: 1100, height: 800, show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'persist:gaochuang-' + platform }
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  observeLoginNavigation(trace, platform, wc);
  observeLoginSession(trace, platform, wc);
  const home = loginDiagnosticHome(platform);
  trace(platform, wc.id, 'app-open', home);
  void wc.loadURL(home).catch(() => {});
  let state = '';
  for (let i = 0; i < 16; i++) {
    await delay(1000);
    if (wc.isLoadingMainFrame()) continue;
    const snap = await Promise.race([read(wc), delay(1500).then(() => null)]);
    if (!snap) continue;
    const phase = snap.accessLimited ? 'access-limited' : snap.manualVerificationRequired ? 'verification' : undefined;
    if (state !== JSON.stringify([snap.state, phase])) {
      trace(platform, wc.id, 'page-status', snap.url, snap.state, phase, snap.manualVerificationRequired);
      state = JSON.stringify([snap.state, phase]);
    }
  }
  win.destroy();
  return state !== '';
}

app.whenReady().then(async () => {
  const ok = await Promise.all([baseline('wechat-channels', snapshotWechatChannelsDom), baseline('douyin', snapshotDouyinDom)]);
  app.exit(ok.every(Boolean) ? 0 : 1);
}).catch(() => app.exit(2));
