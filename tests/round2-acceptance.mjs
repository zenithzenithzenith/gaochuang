// 七平台 + 公众号桥接的 Windows 验收运行器（round 2 收尾）。
//
// 结果分三段写入 docs/round2-acceptance-results.json：
//   simulation：离线自动化（七平台隔离、B 站完整用例、公众号桥接闭环与配置）。
//   windows：用 release/win-unpacked/GaoChuang.exe 启动真实窗口，独立 --data-dir；
//            - 检查七个平台入口；
//            - 从公众号卡片配置本地桥接服务，带正文图与封面创建草稿；
//            - 用同一草稿 ID 更新；
//            - 把假微信接口切到 readbackMismatch，确认保留草稿 ID 并显示「待核对」。
//   realAccount：真实 B 站/公众号账号验证，没有测试账号时记录 not-run，不伪造通过。
//
// 所有远端平台都通过 --host-resolver-rules 阻断；桥接与假微信只监听 127.0.0.1。
//
// 用法：
//   node tests/round2-acceptance.mjs                 # 全部
//   node tests/round2-acceptance.mjs --skip-windows  # 仅 simulation + realAccount 记录
//   node tests/round2-acceptance.mjs --json <path>   # 自定义结果文件

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const skipWindows = args.includes('--skip-windows');
const jsonIndex = args.indexOf('--json');
const REPORT_PATH = path.resolve(
  PROJECT_ROOT,
  jsonIndex >= 0 && args[jsonIndex + 1] ? args[jsonIndex + 1] : 'docs/round2-acceptance-results.json'
);

const ALL_PLATFORMS = ['xhs', 'csdn', 'douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-channels', 'wechat-mp'];
const LEGACY_V4_PLATFORMS = ['xhs', 'csdn', 'douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-mp'];
const PLATFORM_LABELS = ['小红书', 'CSDN', '抖音', 'YouTube', '快手', '哔哩哔哩', '视频号', '公众号'];
const BRIDGE_TOKEN = 'round2-bridge-token-123456';
const PACKAGED_EXE = path.join(PROJECT_ROOT, 'release', 'win-unpacked', 'GaoChuang.exe');

const { ProjectDiskStore } = await import('../dist-electron/main/project-disk-store.js');
const { createDefaultProjectV3 } = await import('../dist-electron/shared/project-migration.js');
const { exportVideoPublishBundle } = await import('../dist-electron/main/adapters/video-export.js');
const { startFakeWechatApi } = await import('./fixtures/wechat/fake-wechat-api.mjs');

function nowIso() {
  return new Date().toISOString();
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function waitForPort(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error(`port ${port} not ready`));
        else setTimeout(attempt, 120);
      });
    };
    attempt();
  });
}

function stopProcessTree(pid) {
  if (!pid) return;
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
}

function seedMedia(root) {
  const mediaDir = path.join(root, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const coverSource = path.join(HERE, 'fixtures', 'creator', 'assets', 'fixture-cover.png');
  const coverPath = path.join(mediaDir, 'round2-cover.png');
  const bodyPath = path.join(mediaDir, 'round2-body.png');
  fs.copyFileSync(coverSource, coverPath);
  fs.copyFileSync(coverSource, bodyPath);
  const videoPath = path.join(mediaDir, 'round2-demo-release.mp4');
  const ftyp = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom', 'ascii'),
    Buffer.from([0x00, 0x00, 0x02, 0x00]),
    Buffer.from('isomiso2avc1mp41', 'ascii')
  ]);
  fs.writeFileSync(videoPath, ftyp);
  return {
    coverPath,
    coverSizeBytes: fs.statSync(coverPath).size,
    bodyPath,
    bodySizeBytes: fs.statSync(bodyPath).size,
    videoPath
  };
}

function seedProject(root, media) {
  const workspaceDir = path.join(root, 'workspace');
  fs.mkdirSync(workspaceDir, { recursive: true });
  const store = new ProjectDiskStore(workspaceDir);
  const initial = createDefaultProjectV3(store.projectFilePath);
  const videoNote = {
    id: 'note_round2_mp4',
    kind: 'video',
    title: 'round2-demo-release.mp4',
    content: 'Windows 实窗本地测试视频素材。',
    sourcePath: media.videoPath,
    createdAt: '2026-12-07 09:00:00',
    updatedAt: '2026-12-07 09:00:00',
    placement: { kind: 'canvas', canvasX: 320, canvasY: 180 },
    canvasPosition: { canvasX: 320, canvasY: 180, width: 260, height: 180 },
    boundPlatformIds: ['douyin', 'youtube', 'kuaishou', 'bilibili']
  };
  const cover = {
    id: 'img_round2_cover',
    name: 'round2-cover.png',
    path: media.coverPath,
    sizeBytes: media.coverSizeBytes
  };
  const bodyImage = {
    id: 'img_round2_body',
    name: 'round2-body.png',
    path: media.bodyPath,
    sizeBytes: media.bodySizeBytes
  };
  // 写入真实 v4 七平台原档，验证打包版 GaoChuang.exe 启动时自动 v4→v5 迁移、
  // 首次写盘保留 .v4.bak 原档备份，并逐字节保留既有七个平台稿件。
  const legacyV4Project = {
    version: 4,
    projectName: 'round2 Windows 七平台→八平台实窗工作区',
    material: {
      title: '稿窗八平台 Windows 实窗回归',
      sourcePath: null,
      content: '# Windows 实窗回归\n\n仅使用本地素材与模拟响应，不访问真实平台。版本 v0.1.0，命令 npm test。限制：视频号登录验证、原创声明与最终发表由作者操作。',
      importedAt: '2026-12-07 09:00:00',
      images: [cover, bodyImage]
    },
    notes: [videoNote],
    openPlatforms: [...LEGACY_V4_PLATFORMS],
    drafts: {
      xhs: { ...initial.drafts.xhs, title: '实窗小红书稿', body: '实窗小红书正文' },
      csdn: { ...initial.drafts.csdn, title: '实窗 CSDN 稿', body: '## 实窗 CSDN 正文' },
      douyin: {
        ...initial.drafts.douyin,
        title: '实窗抖音标题',
        body: '实窗抖音简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      youtube: {
        ...initial.drafts.youtube,
        title: 'Windows 实窗 YouTube 私密上传布局回归：这是一段特意写得很长的标题，用于确认 Ctrl 滚轮缩放时卡片内部文字不会随宽度变化而重新换行。',
        body: 'Windows 实窗 YouTube 简介，仅本地测试。',
        videoAssetId: videoNote.id,
        coverAssetId: null
      },
      kuaishou: {
        ...initial.drafts.kuaishou,
        title: '实窗快手标题',
        body: '实窗快手简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      bilibili: {
        ...initial.drafts.bilibili,
        title: '实窗 B 站标题',
        body: '实窗 B 站简介，仅本地测试。',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      'wechat-mp': {
        ...initial.drafts['wechat-mp'],
        title: '实窗公众号草稿',
        body: '<p>这是公众号桥接实窗验收正文。</p><p>版本 v0.1.0，命令 npm test。</p>![正文图](image:img_round2_body)',
        imageIds: [bodyImage.id],
        coverAssetId: cover.id
      }
    },
    revisions: [],
    status: {
      ...initial.status,
      localSavedAt: '2026-12-07 09:00:00',
      douyin: {
        stage: 'draft_save_requested',
        filledAt: '2026-12-07 09:01:00',
        fillSummary: '保存结果待核实，请从草稿箱重开核对。',
        filledFields: ['视频', '标题', '简介'],
        draftSupported: true,
        draftSaveRequestedAt: '2026-12-07 09:01:00',
        draftTextVerifiedAt: null,
        lastExportDir: null,
        lastError: null
      },
      kuaishou: {
        stage: 'draft_save_requested',
        filledAt: '2026-12-07 09:02:00',
        fillSummary: '保存结果待核实，请从草稿箱重开核对。',
        filledFields: ['视频', '描述'],
        draftSupported: true,
        draftSaveRequestedAt: '2026-12-07 09:02:00',
        draftTextVerifiedAt: null,
        lastExportDir: null,
        lastError: null
      },
      wechatMp: {
        ...initial.status.wechatMp,
        stage: 'idle',
        mediaId: null,
        coverMediaId: null,
        pendingVerification: false
      }
    }
  };
  delete legacyV4Project.status['wechat-channels'];
  const v4Raw = JSON.stringify(legacyV4Project, null, 2);
  fs.writeFileSync(store.projectFilePath, v4Raw, 'utf8');
  return {
    workspaceDir,
    projectFilePath: store.projectFilePath,
    v4Raw,
    legacyV4Drafts: legacyV4Project.drafts
  };
}

async function runSimulation() {
  const files = [
    'tests/round2-regression.test.mjs',
    'tests/video-migration-and-drafts.test.mjs',
    'tests/bilibili-adapter.test.mjs',
    'tests/wechat-channels-adapter.test.mjs',
    'tests/wechat-draft-bridge.test.mjs',
    'tests/wechat-draft-bridge-config.test.mjs',
    'tests/wechat-mp-receipt.test.mjs'
  ];
  const res = spawnSync(process.execPath, ['--test', '--test-reporter', 'tap', ...files], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024
  });
  const output = `${res.stdout || ''}\n${res.stderr || ''}`;
  const num = (name) => {
    const m = output.match(new RegExp(`^# ${name} (\\d+)$`, 'm'));
    return m ? Number(m[1]) : null;
  };
  return {
    command: `node --test ${files.join(' ')}`,
    exitCode: res.status,
    tests: num('tests'),
    pass: num('pass'),
    fail: num('fail'),
    cancelled: num('cancelled'),
    skipped: num('skipped'),
    failedTests: [...output.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]),
    files,
    outputTail: output.split(/\r?\n/).slice(-30).join('\n')
  };
}

function startBridge(env) {
  const child = spawn(process.execPath, [path.join(PROJECT_ROOT, 'tools', 'wechat-draft-bridge', 'src', 'index.mjs')], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, ...env },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(String(chunk)));
  child.stdout.on('data', () => {});
  return { child, stderr };
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let nextId = 1;
    const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000);
    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      if (msg.error) waiter.rej(new Error(msg.error.message || 'CDP error'));
      else waiter.res(msg.result ?? {});
    });
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
            setTimeout(() => {
              if (pending.has(id)) {
                pending.delete(id);
                rej(new Error(`CDP ${method} timeout`));
              }
            }, 15000);
          });
        },
        evaluate(expression) {
          return this.send('Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: true,
            userGesture: true
          }).then((result) => {
            if (result.exceptionDetails) {
              throw new Error(result.exceptionDetails.text || 'Runtime.evaluate exception');
            }
            return result.result?.value;
          });
        },
        close() {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      });
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP WebSocket error'));
    });
  });
}

async function waitForUiTarget(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const targets = await res.json();
        const ui = targets.find(
          (t) => t.type === 'page' && typeof t.url === 'string' && t.url.includes('dist-renderer/index.html') && !t.url.includes('view=')
        );
        if (ui?.webSocketDebuggerUrl) return ui;
      }
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('renderer UI target not found');
}

async function poll(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)}`);
}

const UI_PROBE = `(() => {
  const chips = [...document.querySelectorAll('.ws-platform-chip')].map((el) => el.textContent.trim());
  const cards = [...document.querySelectorAll('.card-board')].map((el) => el.getAttribute('aria-label') || '');
  const wx = document.querySelector('.wxmp-card');
  return {
    chipCount: chips.length,
    chips,
    cardCount: cards.length,
    cards,
    wxFound: Boolean(wx),
    wxStage: document.querySelector('.wxmp-stage-pill')?.textContent?.trim() || null,
    wxTitle: wx?.querySelector('.wxmp-summary-grid dd')?.textContent?.trim() || null,
    wxMediaId: wx ? [...wx.querySelectorAll('.wxmp-summary-grid dd')][4]?.textContent?.trim() : null,
    wxCoverMediaId: wx ? [...wx.querySelectorAll('.wxmp-summary-grid dd')][5]?.textContent?.trim() : null,
    wxHint: wx?.querySelector('.wxmp-inline-alert.is-ok, .wxmp-inline-alert.is-warn')?.textContent?.trim() || null,
    confirmOpen: Boolean(document.querySelector('dialog.wxmp-confirm-dialog[open]'))
  };
})()`;

const OPEN_WECHAT_CONFIG = `(() => {
  const btn = [...document.querySelectorAll('.wxmp-section button')].find((b) => /配置桥接|修改配置/.test(b.textContent));
  if (!btn) return { ok: false, reason: 'config button not found' };
  btn.click();
  return { ok: true };
})()`;

const FILL_WECHAT_CONFIG = (baseUrl, token) => `(() => {
  const setVal = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const base = document.querySelector('input[name="baseUrl"]');
  const token = document.querySelector('input[name="accessToken"]');
  if (!base || !token) return { ok: false, reason: 'config inputs not found' };
  setVal(base, ${JSON.stringify(baseUrl)});
  setVal(token, ${JSON.stringify(token)});
  const form = base.closest('form');
  if (!form) return { ok: false, reason: 'config form not found' };
  form.requestSubmit();
  return { ok: true };
})()`;

const SAVE_WECHAT = `(() => {
  const btn = [...document.querySelectorAll('.wxmp-upload-actions button')].find((b) => /存入公众号草稿箱|更新同一公众号草稿/.test(b.textContent));
  if (!btn || btn.disabled) return { ok: false, reason: btn ? 'disabled' : 'not found' };
  btn.click();
  return { ok: true };
})()`;

const CONFIRM_WECHAT = `(() => {
  const btn = document.querySelector('dialog.wxmp-confirm-dialog[open] button[value="confirm"]');
  if (!btn) return { ok: false, reason: 'confirm dialog not open' };
  btn.click();
  return { ok: true };
})()`;

const SETUP_CSDN_PROJECT_LISTENER = `(() => {
  window.__round2CsdnTitles = [];
  window.__round2OffProjectUpdated = window.gaoChuangApi.onProjectUpdated((project) => {
    window.__round2CsdnTitles.push(project?.drafts?.csdn?.title ?? null);
  });
  return true;
})()`;

const READ_LAST_CSDN_TITLE = `(() => {
  const titles = window.__round2CsdnTitles || [];
  return titles.length ? titles[titles.length - 1] : null;
})()`;

async function runWindows() {
  if (!fs.existsSync(PACKAGED_EXE)) {
    throw new Error(`packaged exe missing: ${PACKAGED_EXE} (run npm run pack:dir first)`);
  }
  const root = makeRoot('gaochuang-round2-win-');
  const media = seedMedia(root);
  const seeded = seedProject(root, media);
  const fake = await startFakeWechatApi({});
  const fakePort = Number(new URL(fake.apiBase).port);
  const bridgePort = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const bridge = startBridge({
    WECHAT_MP_APPID: 'wx0000000000000000',
    WECHAT_MP_APPSECRET: 'fake-appsecret-not-real-0000000000',
    WECHAT_DRAFT_BRIDGE_TOKEN: BRIDGE_TOKEN,
    WECHAT_DRAFT_BRIDGE_HOST: '127.0.0.1',
    WECHAT_DRAFT_BRIDGE_PORT: String(bridgePort),
    WECHAT_DRAFT_BRIDGE_API_BASE: `http://127.0.0.1:${fakePort}`,
    WECHAT_DRAFT_BRIDGE_TIMEOUT_MS: '8000'
  });
  await waitForPort(bridgePort, 15000);

  const port = 39200 + Math.floor(Math.random() * 500);
  const child = spawn(
    PACKAGED_EXE,
    [
      '--data-dir', path.join(root, 'userdata'),
      `--remote-debugging-port=${port}`,
      '--proxy-server=http://127.0.0.1:9',
      '--proxy-bypass-list=127.0.0.1',
      '--disable-features=CalculateNativeWinOcclusion'
    ],
    {
      cwd: path.dirname(PACKAGED_EXE),
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(String(chunk)));
  child.stdout.on('data', () => {});

  const result = {
    exe: PACKAGED_EXE,
    dataDir: path.join(root, 'userdata'),
    workspaceProject: seeded.projectFilePath,
    fakeWechatPort: fakePort,
    bridgePort,
    bridgeUrl: `http://127.0.0.1:${bridgePort}`,
    remoteDebuggingPort: port,
    started: false,
    uiFirstFrame: false,
    v4ToV5Migration: null,
    eightPlatforms: null,
    wechatChannels: null,
    wechat: {
      configured: false,
      firstSave: null,
      parallelFirstSaveBlocked: null,
      ordinarySavePreservedReceipt: null,
      update: null,
      sameImage: null,
      concurrentEdit: null,
      readbackMismatch: null
    },
    fatalStderr: [],
    status: 'failed',
    startedAt: nowIso()
  };

  try {
    const ui = await waitForUiTarget(port, 40000);
    result.started = true;
    const cdp = await connectCdp(ui.webSocketDebuggerUrl);
    try {
      const initialProbe = await poll(async () => {
        const p = await cdp.evaluate(UI_PROBE);
        return p?.wxFound && p?.chipCount === 8 && p?.cardCount === 7 ? p : null;
      }, 30000, 'initial seven legacy cards + 8 platform chips + WeChat card');
      result.uiFirstFrame = true;

      // 打开第 8 张卡片（微信视频号），同时触发首次 v5 落盘并生成 .v4.bak 原档备份
      const openWxCh = await cdp.evaluate(`window.gaoChuangApi.setPlatformCardOpen('wechat-channels', true)`);
      if (!openWxCh?.ok) throw new Error(`open wechat-channels card failed: ${JSON.stringify(openWxCh)}`);
      const probe = await poll(async () => {
        const p = await cdp.evaluate(UI_PROBE);
        return p?.wxFound && p?.chipCount === 8 && p?.cardCount === 8 ? p : null;
      }, 20000, 'all eight platform cards including wechat-channels');

      const v4BakPath = path.join(seeded.workspaceDir, 'project-workspace.v4.bak');
      const v5DiskAfterOpen = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      const v4BakMatches = fs.existsSync(v4BakPath) && fs.readFileSync(v4BakPath, 'utf8') === seeded.v4Raw;
      const preservedSeven = LEGACY_V4_PLATFORMS.every(
        (pid) => v5DiskAfterOpen.drafts?.[pid]?.title === seeded.legacyV4Drafts[pid].title
      );
      result.v4ToV5Migration = {
        diskVersion: v5DiskAfterOpen.version,
        v4BackupExists: fs.existsSync(v4BakPath),
        v4BackupExactBytes: v4BakMatches,
        legacySevenPreserved: preservedSeven
      };
      if (v5DiskAfterOpen.version !== 5) throw new Error(`expected v5 archive on disk, got ${v5DiskAfterOpen.version}`);
      if (!v4BakMatches) throw new Error('.v4.bak missing or does not match original v4 archive bytes');
      if (!preservedSeven) throw new Error('v4 -> v5 migration failed to preserve all 7 legacy platforms');

      result.eightPlatforms = {
        chipCount: probe.chipCount,
        cardCount: probe.cardCount,
        labels: PLATFORM_LABELS.map((label) => ({
          label,
          present: probe.chips.some((text) => text.includes(label)) || probe.cards.some((text) => text.includes(label))
        }))
      };
      if (result.eightPlatforms.labels.some((item) => !item.present)) {
        throw new Error(`missing platform labels in live window: ${JSON.stringify(result.eightPlatforms.labels)}`);
      }

      // 验证视频号独立 WebContentsView、视频+封面绑定、单平台 AI 生成及发布包导出
      const beforeWxChOthers = Object.fromEntries(
        LEGACY_V4_PLATFORMS.map((pid) => [pid, JSON.stringify(v5DiskAfterOpen.drafts[pid])])
      );
      v5DiskAfterOpen.drafts['wechat-channels'] = {
        ...v5DiskAfterOpen.drafts['wechat-channels'],
        videoAssetId: 'note_round2_mp4',
        coverAssetId: 'img_round2_cover'
      };
      const bindSaved = await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(v5DiskAfterOpen)})`);
      if (!bindSaved?.ok) throw new Error(`save wechat-channels binding failed: ${JSON.stringify(bindSaved)}`);

      await poll(async () => {
        const rt = await cdp.evaluate(`window.gaoChuangApi.getCreatorRuntimeState()`);
        return rt?.openPlatforms?.some((p) => p.platform === 'wechat-channels') ? rt : null;
      }, 10000, 'wechat-channels registered in creator runtime openPlatforms');

      const runWxCh = await cdp.evaluate(
        `window.gaoChuangApi.runCreator(${JSON.stringify({
          instruction: '生成微信视频号口语简介与短标题',
          materialIds: ['note_round2_mp4'],
          platformIds: ['wechat-channels']
        })})`
      );
      if (!runWxCh?.accepted) throw new Error(`wechat-channels AI run rejected: ${JSON.stringify(runWxCh)}`);

      const diskAfterWxChAi = await poll(async () => {
        const d = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
        return d.drafts?.['wechat-channels']?.title ? d : null;
      }, 15000, 'wechat-channels AI draft persisted');

      const otherSevenUntouched = LEGACY_V4_PLATFORMS.every(
        (pid) => JSON.stringify(diskAfterWxChAi.drafts[pid]) === beforeWxChOthers[pid]
      );
      if (!otherSevenUntouched) {
        throw new Error('wechat-channels AI generation modified one of the other 7 platforms');
      }
      const wxChDraft = diskAfterWxChAi.drafts['wechat-channels'];
      if (wxChDraft.videoAssetId !== 'note_round2_mp4' || wxChDraft.coverAssetId !== 'img_round2_cover') {
        throw new Error(`wechat-channels media binding lost after AI generation: ${JSON.stringify(wxChDraft)}`);
      }

      const wxChBundle = await exportVideoPublishBundle(
        'wechat-channels',
        wxChDraft,
        {
          videoAssetId: 'note_round2_mp4',
          videoPath: media.videoPath,
          videoName: 'round2-demo-release.mp4',
          coverAssetId: 'img_round2_cover',
          coverPath: media.coverPath,
          coverName: 'round2-cover.png'
        },
        path.join(seeded.workspaceDir, 'exports')
      );
      if (!wxChBundle.ok || !wxChBundle.videoFilePath || !wxChBundle.coverFilePath) {
        throw new Error(`wechat-channels bundle export failed: ${JSON.stringify(wxChBundle)}`);
      }
      result.wechatChannels = {
        cardOpened: true,
        aiGeneratedTitle: wxChDraft.title,
        videoAssetId: wxChDraft.videoAssetId,
        coverAssetId: wxChDraft.coverAssetId,
        otherSevenUntouched,
        bundleExported: true,
        bundleFiles: {
          video: fs.existsSync(wxChBundle.videoFilePath),
          cover: fs.existsSync(wxChBundle.coverFilePath),
          caption: fs.existsSync(wxChBundle.captionFilePath),
          manifest: fs.existsSync(wxChBundle.manifestFilePath)
        },
        liveOnlineDraftSave: '待实测（无真实视频号账号）'
      };

      const configOpen = await cdp.evaluate(OPEN_WECHAT_CONFIG);
      if (!configOpen?.ok) throw new Error(`open bridge config failed: ${JSON.stringify(configOpen)}`);
      await poll(async () => Boolean(await cdp.evaluate(`Boolean(document.querySelector('input[name="baseUrl"]'))`)), 8000, 'bridge config inputs');
      const configStart = await cdp.evaluate(FILL_WECHAT_CONFIG(result.bridgeUrl, BRIDGE_TOKEN));
      if (!configStart?.ok) throw new Error(`configure bridge failed: ${JSON.stringify(configStart)}`);
      try {
        await poll(async () => {
          const connected = await cdp.evaluate(`(() => document.querySelector('.wxmp-channel-info strong')?.textContent || '')()`);
          return connected.includes('已连接桥接服务') ? connected : null;
        }, 15000, 'bridge configured');
      } catch (err) {
        const p = await cdp.evaluate(UI_PROBE);
        const formText = await cdp.evaluate(`(() => document.querySelector('.wxmp-config-form')?.innerText || document.body.innerText.slice(0, 1200))()`);
        throw new Error(`${err.message}; probe=${JSON.stringify(p)}; ui=${JSON.stringify(formText)}; stderr=${stderr.join('').slice(-800)}`);
      }
      result.wechat.configured = true;

      // 第一次保存：带正文图 + 封面，走 draft/add；
      // 刻意卡住首次保存的 draft/get：
      // 1) 触发一次并行首次保存，确认主进程直接拦住、不产生第二次 draft/add；
      // 2) 修改「发布说明标题」（material.title）并保存项目；
      // 3) 放行 draft/get，确认发布说明标题与草稿 mediaId 同时保留；
      // 4) 再用 mediaId=null 的旧快照做一次普通项目保存，确认主进程保留已记录的回执。
      let releaseFirstReadback;
      let markFirstReadbackStarted;
      const firstReadbackRelease = new Promise((resolve) => {
        releaseFirstReadback = resolve;
      });
      const firstReadbackStarted = new Promise((resolve) => {
        markFirstReadbackStarted = resolve;
      });
      fake.options.readbackHold = { started: markFirstReadbackStarted, release: firstReadbackRelease };

      const firstClick = await cdp.evaluate(SAVE_WECHAT);
      if (!firstClick?.ok) throw new Error(`first save click failed: ${JSON.stringify(firstClick)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).confirmOpen, 8000, 'first confirm dialog');
      const firstConfirm = await cdp.evaluate(CONFIRM_WECHAT);
      if (!firstConfirm?.ok) throw new Error(`first confirm failed: ${JSON.stringify(firstConfirm)}`);
      await Promise.race([
        firstReadbackStarted,
        new Promise((_, reject) => setTimeout(() => reject(new Error('first draft/get was not held')), 15000))
      ]);

      // 并行首次保存必须被主进程拦住，且 draft/add 仍为 1 次
      const parallelFirstResp = await cdp.evaluate(
        `window.gaoChuangApi.wechatMpSaveDraft(${JSON.stringify({
          title: '并行首次保存应被拦住',
          body: '<p>并行首次保存</p>',
          bodyImageIds: ['img_round2_body'],
          coverAssetId: 'img_round2_cover'
        })})`
      );
      result.wechat.parallelFirstSaveBlocked = {
        errcode: parallelFirstResp?.errcode ?? null,
        stage: parallelFirstResp?.stage ?? null,
        message: parallelFirstResp?.message ?? null,
        draftAddsWhileHeld: fake.state.requests.filter((r) => r.path.endsWith('/draft/add')).length
      };
      if (parallelFirstResp?.errcode !== 'local_save_in_flight') {
        throw new Error(`parallel first save was not blocked: ${JSON.stringify(parallelFirstResp)}`);
      }
      if (result.wechat.parallelFirstSaveBlocked.draftAddsWhileHeld !== 1) {
        throw new Error(`parallel first save triggered extra draft/add: ${result.wechat.parallelFirstSaveBlocked.draftAddsWhileHeld}`);
      }

      // 等待首次 draft/get 期间修改「发布说明标题」并落盘
      const editedReleaseTitle = '首次存稿等待期间修改的发布说明标题';
      const firstParallelProject = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      firstParallelProject.material.title = editedReleaseTitle;
      const firstParallelSaved = await cdp.evaluate(
        `window.gaoChuangApi.saveProject(${JSON.stringify(firstParallelProject)})`
      );
      if (!firstParallelSaved?.ok) {
        throw new Error(`parallel release-title save failed: ${JSON.stringify(firstParallelSaved)}`);
      }
      await poll(
        async () => JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8')).material.title === editedReleaseTitle,
        8000,
        'edited release title on disk during first draft/get'
      );

      releaseFirstReadback();
      fake.options.readbackHold = null;

      try {
        await poll(async () => {
          const p = await cdp.evaluate(UI_PROBE);
          return p.wxStage === '已核对' ? p : null;
        }, 20000, 'first save readback verified');
      } catch (err) {
        const p = await cdp.evaluate(UI_PROBE);
        const persisted = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
        throw new Error(`${err.message}; probe=${JSON.stringify(p)}; persisted=${JSON.stringify(persisted.status.wechatMp)}; requests=${JSON.stringify(fake.state.requests.map((r) => ({ p: r.path, status: r.status })))}; bridgeErr=${bridge.stderr.join('').slice(-1200)}`);
      }
      await poll(async () => fake.state.drafts.size === 1, 10000, 'fake WeChat draft created');
      const firstProbe = await cdp.evaluate(UI_PROBE);
      const firstDraftId = [...fake.state.drafts.keys()][0];
      const diskAfterFirst = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      result.wechat.firstSave = {
        stage: firstProbe.wxStage,
        mediaIdShown: firstProbe.wxMediaId,
        coverMediaIdShown: firstProbe.wxCoverMediaId,
        fakeMediaId: firstDraftId,
        persistedMediaId: diskAfterFirst.status.wechatMp.mediaId,
        releaseTitleOnDisk: diskAfterFirst.material.title,
        requestPaths: fake.state.requests.map((r) => r.path),
        bodyUploads: fake.state.requests.filter((r) => r.path.endsWith('/media/uploadimg')).length,
        coverUploads: fake.state.requests.filter((r) => r.path.endsWith('/material/add_material')).length,
        draftAdds: fake.state.requests.filter((r) => r.path.endsWith('/draft/add')).length
      };
      if (firstProbe.wxStage !== '已核对') throw new Error('first save did not reach 已核对');
      if (diskAfterFirst.material.title !== editedReleaseTitle) {
        throw new Error(`edited release title lost after first readback: ${diskAfterFirst.material.title}`);
      }
      if (diskAfterFirst.status.wechatMp.mediaId !== firstDraftId) {
        throw new Error(`first save lost mediaId after release title edit: ${diskAfterFirst.status.wechatMp.mediaId}`);
      }
      if (!firstProbe.wxMediaId || firstProbe.wxMediaId === firstProbe.wxCoverMediaId) {
        throw new Error('draft id and cover media id must be distinct');
      }

      // 普通项目保存携带旧的空回执（mediaId: null, stage: idle），主进程必须保留已记录的回执。
      const staleOrdinaryProject = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      const ordinaryTitle = '普通项目保存保留回执验证标题';
      staleOrdinaryProject.material.title = ordinaryTitle;
      staleOrdinaryProject.status.wechatMp = {
        ...staleOrdinaryProject.status.wechatMp,
        stage: 'idle',
        mediaId: null,
        coverMediaId: null,
        lastSavedAt: null,
        lastVerifiedAt: null
      };
      const ordinarySaved = await cdp.evaluate(
        `window.gaoChuangApi.saveProject(${JSON.stringify(staleOrdinaryProject)})`
      );
      if (!ordinarySaved?.ok) throw new Error(`ordinary stale save failed: ${JSON.stringify(ordinarySaved)}`);
      const diskAfterOrdinary = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      result.wechat.ordinarySavePreservedReceipt = {
        releaseTitleOnDisk: diskAfterOrdinary.material.title,
        persistedMediaId: diskAfterOrdinary.status.wechatMp.mediaId,
        persistedStage: diskAfterOrdinary.status.wechatMp.stage
      };
      if (diskAfterOrdinary.material.title !== ordinaryTitle) {
        throw new Error('ordinary project save did not persist updated release title');
      }
      if (diskAfterOrdinary.status.wechatMp.mediaId !== firstDraftId) {
        throw new Error(`ordinary project save dropped recorded mediaId: ${diskAfterOrdinary.status.wechatMp.mediaId}`);
      }

      // 同稿更新：直接通过项目保存改标题/正文，再点“更新同一公众号草稿”。
      const diskProject = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      diskProject.drafts['wechat-mp'].title = '实窗公众号更新稿';
      diskProject.drafts['wechat-mp'].body = '<p>这是更新后的公众号正文。</p><p>版本 v0.1.0，命令 npm test。</p>![正文图](image:img_round2_body)';
      const saved = await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(diskProject)})`);
      if (!saved?.ok) throw new Error(`update project failed: ${JSON.stringify(saved)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxTitle?.includes('更新稿'), 10000, 'updated title in card');

      const updateClick = await cdp.evaluate(SAVE_WECHAT);
      if (!updateClick?.ok) throw new Error(`update click failed: ${JSON.stringify(updateClick)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).confirmOpen, 8000, 'update confirm dialog');
      const updateConfirm = await cdp.evaluate(CONFIRM_WECHAT);
      if (!updateConfirm?.ok) throw new Error(`update confirm failed: ${JSON.stringify(updateConfirm)}`);
      await poll(async () => fake.state.requests.some((r) => r.path.endsWith('/draft/update')), 15000, 'draft/update request');
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxStage === '已核对', 15000, 'update readback verified');
      const updateProbe = await cdp.evaluate(UI_PROBE);
      const afterUpdate = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      result.wechat.update = {
        stage: updateProbe.wxStage,
        mediaIdShown: updateProbe.wxMediaId,
        coverMediaIdShown: updateProbe.wxCoverMediaId,
        fakeDraftCount: fake.state.drafts.size,
        draftAdds: fake.state.requests.filter((r) => r.path.endsWith('/draft/add')).length,
        draftUpdates: fake.state.requests.filter((r) => r.path.endsWith('/draft/update')).length,
        persistedMediaId: afterUpdate.status.wechatMp.mediaId,
        persistedCoverMediaId: afterUpdate.status.wechatMp.coverMediaId
      };
      if (fake.state.drafts.size !== 1) throw new Error('update created a second draft');
      if (afterUpdate.status.wechatMp.mediaId !== firstDraftId) throw new Error('media id changed during update');
      if (afterUpdate.status.wechatMp.coverMediaId === afterUpdate.status.wechatMp.mediaId) {
        throw new Error('cover media id equals draft id after update');
      }

      // 同一张图既当封面又当正文图：正文没有占位符时自动补一张，且正文图/封面各上传一次。
      const countRequests = (suffix) => fake.state.requests.filter((r) => r.path.endsWith(suffix)).length;
      const beforeSameBody = countRequests('/media/uploadimg');
      const beforeSameCover = countRequests('/material/add_material');
      const beforeSameUpdates = countRequests('/draft/update');
      const sameImageProject = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      sameImageProject.drafts['wechat-mp'].title = '同图封面正文测试';
      sameImageProject.drafts['wechat-mp'].body = '<p>同一张图作为封面和正文图，正文不写占位符。</p>';
      sameImageProject.drafts['wechat-mp'].imageIds = ['img_round2_body'];
      sameImageProject.drafts['wechat-mp'].coverAssetId = 'img_round2_body';
      const sameImageSaved = await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(sameImageProject)})`);
      if (!sameImageSaved?.ok) throw new Error(`same-image project save failed: ${JSON.stringify(sameImageSaved)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxTitle?.includes('同图封面正文测试'), 10000, 'same-image project save reflected');

      const sameImageClick = await cdp.evaluate(SAVE_WECHAT);
      if (!sameImageClick?.ok) throw new Error(`same-image save click failed: ${JSON.stringify(sameImageClick)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).confirmOpen, 8000, 'same-image confirm dialog');
      const sameImageConfirm = await cdp.evaluate(CONFIRM_WECHAT);
      if (!sameImageConfirm?.ok) throw new Error(`same-image confirm failed: ${JSON.stringify(sameImageConfirm)}`);
      await poll(async () => countRequests('/draft/update') > beforeSameUpdates, 15000, 'same-image draft/update request');
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxStage === '已核对', 20000, 'same-image readback verified');
      const sameImageProbe = await cdp.evaluate(UI_PROBE);
      const sameImageDisk = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      const sameImageDraft = fake.state.drafts.get(firstDraftId);
      const sameImageTags = (String(sameImageDraft?.content ?? '').match(/<img\b/g) || []).length;
      result.wechat.sameImage = {
        stage: sameImageProbe.wxStage,
        bodyUploadsDelta: countRequests('/media/uploadimg') - beforeSameBody,
        coverUploadsDelta: countRequests('/material/add_material') - beforeSameCover,
        imageTags: sameImageTags,
        mediaId: sameImageDisk.status.wechatMp.mediaId,
        coverMediaId: sameImageDisk.status.wechatMp.coverMediaId,
        draftCount: fake.state.drafts.size
      };
      if (result.wechat.sameImage.bodyUploadsDelta !== 1) throw new Error('same image did not upload body image exactly once');
      if (result.wechat.sameImage.coverUploadsDelta !== 1) throw new Error('same image did not upload cover exactly once');
      if (sameImageTags !== 1) throw new Error(`same image body should contain exactly one image, got ${sameImageTags}`);
      if (sameImageDisk.status.wechatMp.coverMediaId === sameImageDisk.status.wechatMp.mediaId) {
        throw new Error('same image cover media id equals draft id');
      }

      // 正文已有占位符时保留原位置，不重复补图。
      const beforePlaceholderBody = countRequests('/media/uploadimg');
      const beforePlaceholderCover = countRequests('/material/add_material');
      const beforePlaceholderUpdates = countRequests('/draft/update');
      const placeholderProject = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      placeholderProject.drafts['wechat-mp'].title = '占位符不重复测试';
      placeholderProject.drafts['wechat-mp'].body = '<p>正文已有图片占位符。</p>![正文图](image:img_round2_body)';
      placeholderProject.drafts['wechat-mp'].imageIds = ['img_round2_body'];
      placeholderProject.drafts['wechat-mp'].coverAssetId = 'img_round2_body';
      const placeholderSaved = await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(placeholderProject)})`);
      if (!placeholderSaved?.ok) throw new Error(`placeholder project save failed: ${JSON.stringify(placeholderSaved)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxTitle?.includes('占位符不重复测试'), 10000, 'placeholder project save reflected');

      const placeholderClick = await cdp.evaluate(SAVE_WECHAT);
      if (!placeholderClick?.ok) throw new Error(`placeholder save click failed: ${JSON.stringify(placeholderClick)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).confirmOpen, 8000, 'placeholder confirm dialog');
      const placeholderConfirm = await cdp.evaluate(CONFIRM_WECHAT);
      if (!placeholderConfirm?.ok) throw new Error(`placeholder confirm failed: ${JSON.stringify(placeholderConfirm)}`);
      await poll(async () => countRequests('/draft/update') > beforePlaceholderUpdates, 15000, 'placeholder draft/update request');
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxStage === '已核对', 20000, 'placeholder readback verified');
      const placeholderDraft = fake.state.drafts.get(firstDraftId);
      const placeholderTags = (String(placeholderDraft?.content ?? '').match(/<img\b/g) || []).length;
      result.wechat.placeholder = {
        bodyUploadsDelta: countRequests('/media/uploadimg') - beforePlaceholderBody,
        coverUploadsDelta: countRequests('/material/add_material') - beforePlaceholderCover,
        imageTags: placeholderTags
      };
      if (placeholderTags !== 1) throw new Error(`existing placeholder must not duplicate image, got ${placeholderTags}`);
      if (result.wechat.placeholder.bodyUploadsDelta !== 1) throw new Error('placeholder body image upload count mismatch');
      if (result.wechat.placeholder.coverUploadsDelta !== 1) throw new Error('placeholder cover upload count mismatch');

      // 回读期间并行编辑：卡住 draft/get，保存 CSDN 新标题，再放行回读；CSDN 标题不得被旧快照覆盖。
      await cdp.evaluate(SETUP_CSDN_PROJECT_LISTENER);
      let releaseReadback;
      let markReadbackStarted;
      const readbackRelease = new Promise((resolve) => {
        releaseReadback = resolve;
      });
      const readbackStarted = new Promise((resolve) => {
        markReadbackStarted = resolve;
      });
      fake.options.readbackHold = { started: markReadbackStarted, release: readbackRelease };
      const beforeConcurrentSavedAt = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8')).status.wechatMp.lastSavedAt;
      const concurrentClick = await cdp.evaluate(SAVE_WECHAT);
      if (!concurrentClick?.ok) throw new Error(`concurrent save click failed: ${JSON.stringify(concurrentClick)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).confirmOpen, 8000, 'concurrent confirm dialog');
      const concurrentConfirm = await cdp.evaluate(CONFIRM_WECHAT);
      if (!concurrentConfirm?.ok) throw new Error(`concurrent confirm failed: ${JSON.stringify(concurrentConfirm)}`);
      await Promise.race([
        readbackStarted,
        new Promise((_, reject) => setTimeout(() => reject(new Error('draft/get was not held')), 15000))
      ]);

      const parallelTitle = '并行编辑保留的 CSDN 标题';
      const parallelProject = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      parallelProject.drafts.csdn.title = parallelTitle;
      parallelProject.drafts.csdn.body = '并行编辑后的 CSDN 正文，必须保留。';
      const parallelSaved = await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(parallelProject)})`);
      if (!parallelSaved?.ok) throw new Error(`parallel CSDN save failed: ${JSON.stringify(parallelSaved)}`);
      await poll(
        async () => JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8')).drafts.csdn.title === parallelTitle,
        8000,
        'parallel CSDN title on disk before releasing readback'
      );

      releaseReadback();
      fake.options.readbackHold = null;
      await poll(
        async () =>
          JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8')).status.wechatMp.lastSavedAt !==
          beforeConcurrentSavedAt,
        20000,
        'concurrent readback persisted'
      );
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxStage === '已核对', 20000, 'concurrent readback completed');
      const concurrentDisk = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      try {
        await poll(async () => (await cdp.evaluate(READ_LAST_CSDN_TITLE)) === parallelTitle, 10000, 'parallel CSDN title in renderer state');
      } catch (err) {
        const dump = await cdp.evaluate(`(() => ({
          seen: (window.__round2CsdnTitles || []).slice(-8),
          body: document.body.innerText.slice(0, 1200)
        }))()`);
        throw new Error(`${err.message}; dump=${JSON.stringify(dump)}`);
      }
      const concurrentUiTitle = await cdp.evaluate(READ_LAST_CSDN_TITLE);
      await cdp.evaluate(`(() => { window.__round2OffProjectUpdated?.(); return true; })()`);
      result.wechat.concurrentEdit = {
        stage: (await cdp.evaluate(UI_PROBE)).wxStage,
        csdnTitleOnDisk: concurrentDisk.drafts.csdn.title,
        csdnTitleInUi: concurrentUiTitle,
        wechatMediaId: concurrentDisk.status.wechatMp.mediaId,
        pendingVerification: concurrentDisk.status.wechatMp.pendingVerification
      };
      if (concurrentDisk.drafts.csdn.title !== parallelTitle) throw new Error('parallel CSDN title was overwritten on disk');
      if (concurrentUiTitle !== parallelTitle) throw new Error('parallel CSDN title was overwritten in UI');
      if (concurrentDisk.status.wechatMp.mediaId !== firstDraftId) throw new Error('concurrent receipt lost draft id');

      // 回读不一致：切到 readbackMismatch，点更新，必须保留同一草稿 ID 并显示待核对。
      fake.options.readbackMismatch = true;
      const mismatchClick = await cdp.evaluate(SAVE_WECHAT);
      if (!mismatchClick?.ok) throw new Error(`mismatch click failed: ${JSON.stringify(mismatchClick)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).confirmOpen, 8000, 'mismatch confirm dialog');
      const mismatchConfirm = await cdp.evaluate(CONFIRM_WECHAT);
      if (!mismatchConfirm?.ok) throw new Error(`mismatch confirm failed: ${JSON.stringify(mismatchConfirm)}`);
      try {
        await poll(async () => {
          const p = await cdp.evaluate(UI_PROBE);
          return p.wxStage?.includes('待核对') ? p : null;
        }, 20000, 'readback mismatch pending');
      } catch (err) {
        const p = await cdp.evaluate(UI_PROBE);
        const persisted = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
        throw new Error(`${err.message}; probe=${JSON.stringify(p)}; persisted=${JSON.stringify(persisted.status.wechatMp)}; requests=${JSON.stringify(fake.state.requests.map((r) => ({ p: r.path, body: r.bodyText?.slice(0, 200) })))}; bridgeErr=${bridge.stderr.join('').slice(-1200)}`);
      }
      const mismatchProbe = await cdp.evaluate(UI_PROBE);
      const afterMismatch = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      result.wechat.readbackMismatch = {
        stage: mismatchProbe.wxStage,
        hint: mismatchProbe.wxHint,
        mediaIdShown: mismatchProbe.wxMediaId,
        persistedMediaId: afterMismatch.status.wechatMp.mediaId,
        pendingVerification: afterMismatch.status.wechatMp.pendingVerification,
        lastError: afterMismatch.status.wechatMp.lastError,
        fakeDraftCount: fake.state.drafts.size
      };
      if (!mismatchProbe.wxStage?.includes('待核对')) throw new Error('mismatch did not show 待核对');
      if (afterMismatch.status.wechatMp.mediaId !== firstDraftId) throw new Error('mismatch lost known draft id');
      if (afterMismatch.status.wechatMp.pendingVerification !== true) throw new Error('mismatch not persisted pendingVerification');

      result.status = 'passed';
    } finally {
      cdp.close();
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    result.fatalStderr = stderr.join('').split(/\r?\n/).filter(Boolean).slice(-20);
  } finally {
    stopProcessTree(child.pid);
    bridge.child.kill();
    await fake.close();
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    } catch {
      // Windows Electron subprocesses can briefly hold temp handles after taskkill
    }
  }
  return result;
}

function realAccountStatus() {
  return {
    status: 'not-run',
    reason: '当前环境没有作者本人的微信视频号账号、B 站账号、公众号 AppID/AppSecret、固定出口 IP 白名单，也没有开放平台应用。',
    wechatChannels: {
      status: 'not-run',
      note: '无真实微信视频号账号，真实在线存稿与重开核对标为待实测。'
    },
    requiredFromAuthor: [
      '微信视频号：作者在独立会话卡片（persist:gaochuang-wechat-channels）扫码登录，实测发表页视频/封面/描述/短标题填入、保存草稿及从草稿箱重开同一条草稿的读回核对；登录验证、原创声明与最终发表由作者本人操作。',
      'B 站：作者扫码登录网页投稿页，确认登录态、存草稿按钮、退出后草稿箱重开路径与保留规则。',
      'B 站开放平台：完成开发者入驻、创建应用、申请 ARC_BASE、完成 OAuth；确认停在 add-by-utoken 之前。',
      '公众号：提供测试公众号 AppID/AppSecret 与固定出口 IP，并加入 API IP 白名单；确认草稿与素材权限实际开通。',
      '公众号：确认 type=image 的永久素材 ID 能否作为 thumb_media_id；若不行，提供 ≤64KB JPG 封面用于 type=thumb。',
      '抖音/快手：作者扫码登录，确认当前版本是否有草稿按钮；没有按钮时只导出发布包。',
      'YouTube：提供 Google Desktop OAuth Client，确认频道与 private 可见性。'
    ],
    steps: [
      '按 docs/platform-capability-audit-bilibili-wechat.md 第 4.3 节逐项执行 B-01～B-05、W-01～W-04、D-01～D-02、K-01～K-02、Y-01。',
      '每一步记录页面提示、接口返回码、草稿 ID/素材 ID、重开核对结果；不点发布、群发、提交审核。',
      '出现登录验证、IP 白名单、权限 48001、内容审核或结果不确定时立即停止，保留本地稿件与已知 ID。'
    ]
  };
}

async function main() {
  const report = {
    generatedAt: nowIso(),
    branch: spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: PROJECT_ROOT, encoding: 'utf8' }).stdout?.trim() || null,
    head: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: PROJECT_ROOT, encoding: 'utf8' }).stdout?.trim() || null,
    packageHash: fs.existsSync(PACKAGED_EXE) ? sha256File(PACKAGED_EXE) : null,
    simulation: null,
    windows: null,
    realAccount: realAccountStatus()
  };

  console.log('== simulation ==');
  report.simulation = await runSimulation();
  console.log(`tests=${report.simulation.tests} pass=${report.simulation.pass} fail=${report.simulation.fail}`);

  if (!skipWindows) {
    console.log('== windows packaged ==');
    report.windows = await runWindows();
    console.log(`windows.status=${report.windows.status}`);
    if (report.windows.error) console.log(`windows.error=${report.windows.error}`);
  } else {
    report.windows = { status: 'skipped', reason: '--skip-windows' };
  }

  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
  console.log(`report=${REPORT_PATH}`);

  if (report.simulation.fail !== 0 || report.simulation.exitCode !== 0) process.exitCode = 1;
  if (report.windows.status === 'failed') process.exitCode = 1;
}

await main();
