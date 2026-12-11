// 12 平台完整验收运行器（含阶段 1 修复、DEV、掘金、知乎、TikTok 与既有 8 平台）。
//
// 结果分三段写入 docs/round2-acceptance-results.json：
//   simulation：离线自动化（两处修复回归、12 平台隔离、v4/v5->v6 备份失败回滚与升级、
//               公众号/视频号/B 站/DEV/掘金/知乎/TikTok 完整闭环）。
//   windows：用 release/win-unpacked/GaoChuang.exe 启动真实窗口，独立 --data-dir；
//            - 注入真实 v5 八平台存档，验证升级到 v6 + 逐字节 .v5.bak + 既有 8 平台完整保留；
//            - 验证全部 12 个平台入口与卡片；
//            - 验证单平台 AI 生成（DEV / TikTok）且其余 11 平台逐字节不变；
//            - 复跑公众号「首次等待 draft/get 期间改发布说明标题，两次保存只有 1 次 add、第二次走 update」；
//            - 验证 DEV 本地假 Forem 服务创建/读回/同 ID 更新（恒为 published: false）；
//            - 验证 TikTok 本地桥接 + 假 TikTok API（OAuth + 分块上传 + SEND_TO_USER_INBOX 收件箱回执）；
//            - 校验打包产物随附的 MIT 许可文件与 TikTok 桥接服务资源。
//   realAccount：真实在线账号与应用审批验收状态，未具备真实凭据时全部诚实标记待实测。
//
// 用法：
//   node tests/round2-acceptance.mjs                 # 全部
//   node tests/round2-acceptance.mjs --skip-windows  # 仅 simulation + realAccount 记录
//   node tests/round2-acceptance.mjs --json <path>   # 自定义结果文件

import fs from 'node:fs';
import http from 'node:http';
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

const ALL_PLATFORMS = [
  'xhs',
  'csdn',
  'douyin',
  'youtube',
  'kuaishou',
  'bilibili',
  'wechat-channels',
  'wechat-mp',
  'devto',
  'juejin',
  'zhihu',
  'tiktok'
];
const LEGACY_V5_PLATFORMS = [
  'xhs',
  'csdn',
  'douyin',
  'youtube',
  'kuaishou',
  'bilibili',
  'wechat-channels',
  'wechat-mp'
];
const NEW_FOUR_PLATFORMS = ['devto', 'juejin', 'zhihu', 'tiktok'];
const PLATFORM_LABELS = [
  '小红书',
  'CSDN',
  '抖音',
  'YouTube',
  '快手',
  '哔哩哔哩',
  '视频号',
  '公众号',
  'DEV',
  '稀土掘金',
  '知乎专栏',
  'TikTok'
];

const WECHAT_BRIDGE_TOKEN = 'round2-bridge-token-123456';
const TIKTOK_BRIDGE_TOKEN = 'tiktok-win-bridge-token-99887766';
const DEVTO_API_KEY = 'devto_win_test_key_001122334455';
const PACKAGED_EXE = path.join(PROJECT_ROOT, 'release', 'win-unpacked', 'GaoChuang.exe');

const { ProjectDiskStore } = await import('../dist-electron/main/project-disk-store.js');
const { createDefaultProjectV3 } = await import('../dist-electron/shared/project-migration.js');
const { exportVideoPublishBundle } = await import('../dist-electron/main/adapters/video-export.js');
const { startFakeWechatApi } = await import('./fixtures/wechat/fake-wechat-api.mjs');
const { startFakeTikTokApi } = await import('./fixtures/tiktok/fake-tiktok-api.mjs');

function nowIso() {
  return new Date().toISOString();
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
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

async function startFakeForemApi(expectedKey) {
  let nextId = 8000;
  const articles = new Map();
  const requests = [];

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
      res.end(JSON.stringify(data));
    };

    const key = req.headers['api-key'];
    requests.push({ method: req.method, path: url.pathname, bodyText });
    if (key !== expectedKey) {
      send(401, { error: 'unauthorized', status: 401 });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/users/me') {
      send(200, { id: 42, username: 'gaochuang_win', name: 'GaoChuang Win Tester' });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/articles/me/unpublished') {
      send(200, [...articles.values()]);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/articles') {
      const payload = JSON.parse(bodyText || '{}')?.article || {};
      if (payload.published !== false) {
        send(400, { error: 'published must be false' });
        return;
      }
      nextId += 1;
      const record = {
        id: nextId,
        title: String(payload.title || ''),
        body_markdown: String(payload.body_markdown || ''),
        published: false,
        tag_list: Array.isArray(payload.tags) ? payload.tags : [],
        canonical_url: payload.canonical_url || null,
        cover_image: payload.main_image || null,
        url: `https://dev.to/gaochuang_win/draft-${nextId}`
      };
      articles.set(nextId, record);
      send(201, record);
      return;
    }

    const putMatch = url.pathname.match(/^\/api\/articles\/(\d+)$/);
    if (req.method === 'PUT' && putMatch) {
      const id = Number(putMatch[1]);
      const existing = articles.get(id);
      if (!existing) {
        send(404, { error: 'not found' });
        return;
      }
      const payload = JSON.parse(bodyText || '{}')?.article || {};
      if (payload.published !== false) {
        send(400, { error: 'published must be false' });
        return;
      }
      const updated = {
        ...existing,
        title: String(payload.title || existing.title),
        body_markdown: String(payload.body_markdown || existing.body_markdown),
        published: false,
        tag_list: Array.isArray(payload.tags) ? payload.tags : existing.tag_list
      };
      articles.set(id, updated);
      send(200, updated);
      return;
    }

    send(404, { error: 'not found' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  return {
    apiBase: `http://127.0.0.1:${port}`,
    port,
    articles,
    requests,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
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
    Buffer.from('isomiso2avc1mp41', 'ascii'),
    Buffer.alloc(4096, 0x2a)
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

function seedV5Project(root, media) {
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
    boundPlatformIds: ['douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-channels']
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

  // 写入真实 v5 八平台原档，验证打包版 GaoChuang.exe 启动时自动 v5→v6 迁移、
  // 首次写盘保留逐字节 .v5.bak 原档备份，并保留既有 8 个平台稿件、素材、历史与回执。
  const legacyV5Project = {
    version: 5,
    projectName: 'v5 八平台→v6 十二平台实窗升级工作区',
    material: {
      title: '稿窗十二平台 Windows 实窗回归',
      sourcePath: null,
      content:
        '# Windows 实窗回归\n\n仅使用本地素材与模拟响应，不访问真实平台。版本 v0.2.0，命令 npm test。限制：所有平台公开发布均由作者手动确认。',
      importedAt: '2026-12-07 09:00:00',
      images: [cover, bodyImage]
    },
    notes: [videoNote],
    openPlatforms: [...LEGACY_V5_PLATFORMS],
    drafts: {
      xhs: { ...initial.drafts.xhs, title: '实窗小红书 v5 原稿', body: '实窗小红书 v5 正文' },
      csdn: { ...initial.drafts.csdn, title: '实窗 CSDN v5 原稿', body: '## 实窗 CSDN v5 正文' },
      douyin: {
        ...initial.drafts.douyin,
        title: '实窗抖音 v5 标题',
        body: '实窗抖音 v5 简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      youtube: {
        ...initial.drafts.youtube,
        title: 'Windows v5 YouTube Title Preserved',
        body: 'Windows v5 YouTube description.',
        videoAssetId: videoNote.id,
        coverAssetId: null
      },
      kuaishou: {
        ...initial.drafts.kuaishou,
        title: '实窗快手 v5 标题',
        body: '实窗快手 v5 简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      bilibili: {
        ...initial.drafts.bilibili,
        title: '实窗 B 站 v5 标题',
        body: '实窗 B 站 v5 简介',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      'wechat-channels': {
        ...initial.drafts['wechat-channels'],
        title: '实窗视频号 v5 标题',
        body: '实窗视频号 v5 描述',
        videoAssetId: videoNote.id,
        coverAssetId: cover.id
      },
      'wechat-mp': {
        ...initial.drafts['wechat-mp'],
        title: '实窗公众号 v5 草稿',
        body: '<p>这是公众号桥接实窗验收正文。</p><p>版本 v0.2.0，命令 npm test。</p>![正文图](image:img_round2_body)',
        imageIds: [bodyImage.id],
        coverAssetId: cover.id
      }
    },
    revisions: [
      {
        id: 'rev_v5_snapshot_1',
        createdAt: '2026-12-07 08:55:00',
        reason: 'v5 既有八平台历史快照',
        platform: 'all',
        xhs: { ...initial.drafts.xhs, title: 'v5 历史小红书', body: 'v5 历史正文' },
        csdn: { ...initial.drafts.csdn, title: 'v5 历史 CSDN', body: '## v5 历史 CSDN' }
      }
    ],
    status: {
      ...initial.status,
      localSavedAt: '2026-12-07 09:00:00',
      xhsDraftId: 'xhs_v5_receipt_preserved',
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
      'wechat-channels': {
        stage: 'draft_save_requested',
        filledAt: '2026-12-07 09:03:00',
        fillSummary: '已请求存稿，待从视频号草稿箱重开核对。',
        filledFields: ['视频', '描述'],
        draftSupported: true,
        draftSaveRequestedAt: '2026-12-07 09:03:00',
        draftTextVerifiedAt: null,
        draftId: 'wxch_v5_receipt_001',
        draftEditUrl: 'https://channels.weixin.qq.com/platform/post/create?feedId=wxch_v5_receipt_001',
        mediaVerified: false,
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
  delete legacyV5Project.status.devto;
  delete legacyV5Project.status.juejin;
  delete legacyV5Project.status.zhihu;
  delete legacyV5Project.status.tiktok;

  const v5Raw = JSON.stringify(legacyV5Project, null, 2);
  fs.writeFileSync(store.projectFilePath, v5Raw, 'utf8');
  return {
    workspaceDir,
    projectFilePath: store.projectFilePath,
    v5Raw,
    legacyV5Drafts: legacyV5Project.drafts,
    legacyV5RevisionId: 'rev_v5_snapshot_1'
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
    'tests/wechat-mp-receipt.test.mjs',
    'tests/devto-service.test.mjs',
    'tests/juejin-zhihu-adapters.test.mjs',
    'tests/tiktok-bridge.test.mjs'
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

function startNodeService(scriptPath, env) {
  const child = spawn(process.execPath, [scriptPath], {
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
            }, 20000);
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
  const wx = document.querySelector('.wxmp-card:not(.devto-card):not(.tiktok-card)');
  const devto = document.querySelector('.devto-card');
  const tiktok = document.querySelector('.tiktok-card');
  return {
    chipCount: chips.length,
    chips,
    cardCount: cards.length,
    cards,
    wxFound: Boolean(wx),
    wxStage: wx?.querySelector('.wxmp-stage-pill')?.textContent?.trim() || null,
    wxTitle: wx?.querySelector('.wxmp-summary-grid dd')?.textContent?.trim() || null,
    wxMediaId: wx ? [...wx.querySelectorAll('.wxmp-summary-grid dd')][4]?.textContent?.trim() : null,
    wxCoverMediaId: wx ? [...wx.querySelectorAll('.wxmp-summary-grid dd')][5]?.textContent?.trim() : null,
    devtoFound: Boolean(devto),
    devtoStage: devto?.querySelector('.wxmp-stage-pill')?.textContent?.trim() || null,
    tiktokFound: Boolean(tiktok),
    tiktokStage: tiktok?.querySelector('.wxmp-stage-pill')?.textContent?.trim() || null,
    wxConfirmOpen: Boolean(wx?.querySelector('dialog.wxmp-confirm-dialog[open]'))
  };
})()`;

const OPEN_WECHAT_CONFIG = `(() => {
  const wx = document.querySelector('.wxmp-card:not(.devto-card):not(.tiktok-card)');
  const btn = [...(wx?.querySelectorAll('.wxmp-section button') || [])].find((b) => /配置桥接|修改配置/.test(b.textContent));
  if (!btn) return { ok: false, reason: 'config button not found' };
  btn.click();
  return { ok: true };
})()`;

const FILL_WECHAT_CONFIG = (baseUrl, token) => `(() => {
  const wx = document.querySelector('.wxmp-card:not(.devto-card):not(.tiktok-card)');
  const setVal = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const base = wx?.querySelector('input[name="baseUrl"]');
  const token = wx?.querySelector('input[name="accessToken"]');
  if (!base || !token) return { ok: false, reason: 'config inputs not found' };
  setVal(base, ${JSON.stringify(baseUrl)});
  setVal(token, ${JSON.stringify(token)});
  const form = base.closest('form');
  if (!form) return { ok: false, reason: 'config form not found' };
  form.requestSubmit();
  return { ok: true };
})()`;

const SAVE_WECHAT = `(() => {
  const wx = document.querySelector('.wxmp-card:not(.devto-card):not(.tiktok-card)');
  const btn = [...(wx?.querySelectorAll('.wxmp-upload-actions button') || [])].find((b) => /存入公众号草稿箱|更新同一公众号草稿/.test(b.textContent));
  if (!btn || btn.disabled) return { ok: false, reason: btn ? 'disabled' : 'not found' };
  btn.click();
  return { ok: true };
})()`;

const CONFIRM_WECHAT = `(() => {
  const wx = document.querySelector('.wxmp-card:not(.devto-card):not(.tiktok-card)');
  const btn = wx?.querySelector('dialog.wxmp-confirm-dialog[open] button[value="confirm"]');
  if (!btn) return { ok: false, reason: 'confirm dialog not open' };
  btn.click();
  return { ok: true };
})()`;

function verifyPackagedResources() {
  const resDir = path.join(PROJECT_ROOT, 'release', 'win-unpacked', 'resources');
  const expectedFiles = [
    path.join(resDir, 'licenses', 'THIRD_PARTY_NOTICES.md'),
    path.join(resDir, 'licenses', 'devto-client-MIT.txt'),
    path.join(resDir, 'licenses', 'SyncCaster-MIT.txt'),
    path.join(resDir, 'licenses', 'pointman-tiktok-MIT.txt'),
    path.join(resDir, 'tiktok-upload-bridge', 'src', 'bridge.mjs'),
    path.join(resDir, 'tiktok-upload-bridge', 'src', 'index.mjs')
  ];
  const entries = expectedFiles.map((filePath) => ({
    file: path.relative(resDir, filePath).replace(/\\/g, '/'),
    exists: fs.existsSync(filePath)
  }));
  return { ok: entries.every((e) => e.exists), entries };
}

async function runWindows() {
  if (!fs.existsSync(PACKAGED_EXE)) {
    throw new Error(`packaged exe missing: ${PACKAGED_EXE} (run npm run pack:dir first)`);
  }
  const resourcesCheck = verifyPackagedResources();
  const root = makeRoot('gaochuang-12plat-win-');
  const media = seedMedia(root);
  const seeded = seedV5Project(root, media);

  // Local fake WeChat API + WeChat draft bridge
  const fakeWechat = await startFakeWechatApi({});
  const fakeWechatPort = Number(new URL(fakeWechat.apiBase).port);
  const wechatBridgePort = await getFreePort();
  const wechatBridge = startNodeService(
    path.join(PROJECT_ROOT, 'tools', 'wechat-draft-bridge', 'src', 'index.mjs'),
    {
      WECHAT_MP_APPID: 'wx0000000000000000',
      WECHAT_MP_APPSECRET: 'fake-appsecret-not-real-0000000000',
      WECHAT_DRAFT_BRIDGE_TOKEN: WECHAT_BRIDGE_TOKEN,
      WECHAT_DRAFT_BRIDGE_HOST: '127.0.0.1',
      WECHAT_DRAFT_BRIDGE_PORT: String(wechatBridgePort),
      WECHAT_DRAFT_BRIDGE_API_BASE: `http://127.0.0.1:${fakeWechatPort}`,
      WECHAT_DRAFT_BRIDGE_TIMEOUT_MS: '8000'
    }
  );
  await waitForPort(wechatBridgePort, 15000);

  // Local fake Forem (DEV) API
  const fakeForem = await startFakeForemApi(DEVTO_API_KEY);

  // Local fake TikTok API + packaged TikTok upload bridge
  const fakeTikTok = await startFakeTikTokApi({
    statusSequence: ['SEND_TO_USER_INBOX']
  });
  const tiktokBridgePort = await getFreePort();
  const tiktokBridgeScript = fs.existsSync(
    path.join(PROJECT_ROOT, 'release', 'win-unpacked', 'resources', 'tiktok-upload-bridge', 'src', 'index.mjs')
  )
    ? path.join(PROJECT_ROOT, 'release', 'win-unpacked', 'resources', 'tiktok-upload-bridge', 'src', 'index.mjs')
    : path.join(PROJECT_ROOT, 'tools', 'tiktok-upload-bridge', 'src', 'index.mjs');
  const tiktokBridge = startNodeService(tiktokBridgeScript, {
    TIKTOK_CLIENT_KEY: 'fake_tt_client_key',
    TIKTOK_CLIENT_SECRET: 'fake_tt_client_secret',
    TIKTOK_REDIRECT_URI: 'https://example.invalid/tiktok/callback',
    TIKTOK_BRIDGE_TOKEN: TIKTOK_BRIDGE_TOKEN,
    HOST: '127.0.0.1',
    PORT: String(tiktokBridgePort),
    TIKTOK_BRIDGE_HOST: '127.0.0.1',
    TIKTOK_BRIDGE_PORT: String(tiktokBridgePort),
    TIKTOK_API_BASE: fakeTikTok.apiBase,
    TIKTOK_TOKEN_FILE: path.join(root, 'tiktok-bridge-tokens.json')
  });
  await waitForPort(tiktokBridgePort, 15000);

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
    packagedResources: resourcesCheck,
    remoteDebuggingPort: port,
    started: false,
    uiFirstFrame: false,
    v5ToV6Migration: null,
    twelvePlatforms: null,
    singlePlatformGeneration: null,
    wechatMpRegression: null,
    devtoLiveWindow: null,
    tiktokLiveWindow: null,
    fatalStderr: [],
    status: 'failed',
    startedAt: nowIso()
  };

  try {
    if (!resourcesCheck.ok) {
      throw new Error(`missing packaged resources: ${JSON.stringify(resourcesCheck.entries)}`);
    }
    const ui = await waitForUiTarget(port, 40000);
    result.started = true;
    const cdp = await connectCdp(ui.webSocketDebuggerUrl);
    try {
      // 1. Initial boot with v5 8-platform archive -> verify top platform chip bar is removed & 8 open cards render
      await poll(async () => {
        const p = await cdp.evaluate(UI_PROBE);
        return p?.wxFound && p?.chipCount === 0 && p?.cardCount === 8 ? p : null;
      }, 30000, 'initial 8 legacy cards with top platform bar removed');
      result.uiFirstFrame = true;

      // 2. Open all 4 new cards (devto, juejin, zhihu, tiktok) -> triggers first v5->v6 save + .v5.bak
      for (const pid of NEW_FOUR_PLATFORMS) {
        const openRes = await cdp.evaluate(`window.gaoChuangApi.setPlatformCardOpen(${JSON.stringify(pid)}, true)`);
        if (!openRes?.ok) throw new Error(`open ${pid} card failed: ${JSON.stringify(openRes)}`);
      }
      const probe12 = await poll(async () => {
        const p = await cdp.evaluate(UI_PROBE);
        return p?.wxFound && p?.devtoFound && p?.tiktokFound && p?.chipCount === 0 && p?.cardCount === 12 ? p : null;
      }, 25000, 'all 12 platform cards open');

      const v5BakPath = path.join(seeded.workspaceDir, 'project-workspace.v5.bak');
      const v6Disk = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      const v5BakMatches = fs.existsSync(v5BakPath) && fs.readFileSync(v5BakPath, 'utf8') === seeded.v5Raw;
      const legacyEightDraftsPreserved = LEGACY_V5_PLATFORMS.every(
        (pid) => v6Disk.drafts?.[pid]?.title === seeded.legacyV5Drafts[pid].title
      );
      const legacyRevisionPreserved = Array.isArray(v6Disk.revisions) && v6Disk.revisions.some((r) => r.id === seeded.legacyV5RevisionId);
      const legacyReceiptsPreserved =
        v6Disk.status?.xhsDraftId === 'xhs_v5_receipt_preserved' &&
        v6Disk.status?.['wechat-channels']?.draftId === 'wxch_v5_receipt_001' &&
        v6Disk.status?.douyin?.stage === 'draft_save_requested';

      result.v5ToV6Migration = {
        diskVersion: v6Disk.version,
        v5BackupExists: fs.existsSync(v5BakPath),
        v5BackupExactBytes: v5BakMatches,
        legacyEightDraftsPreserved,
        legacyRevisionPreserved,
        legacyReceiptsPreserved
      };
      if (v6Disk.version !== 6) throw new Error(`expected v6 on disk, got ${v6Disk.version}`);
      if (!v5BakMatches) throw new Error('.v5.bak missing or bytes do not match original v5 archive');
      if (!legacyEightDraftsPreserved || !legacyRevisionPreserved || !legacyReceiptsPreserved) {
        throw new Error(`v5 -> v6 migration lost legacy data: ${JSON.stringify(result.v5ToV6Migration)}`);
      }

      result.twelvePlatforms = {
        chipCount: probe12.chipCount,
        cardCount: probe12.cardCount,
        labels: PLATFORM_LABELS.map((label) => ({
          label,
          present: probe12.chips.some((text) => text.includes(label)) || probe12.cards.some((text) => text.includes(label))
        }))
      };
      if (result.twelvePlatforms.labels.some((item) => !item.present)) {
        throw new Error(`missing platform labels: ${JSON.stringify(result.twelvePlatforms.labels)}`);
      }

      // 3. Single-platform AI generation inside real packaged window (devto & tiktok) + 11-platform isolation check
      await poll(async () => {
        const rt = await cdp.evaluate(`window.gaoChuangApi.getCreatorRuntimeState()`);
        return rt?.openPlatforms?.length === 12 ? rt : null;
      }, 15000, 'all 12 open platforms synced to orchestrator');

      const beforeDevtoGen = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      const runDevto = await cdp.evaluate(
        `window.gaoChuangApi.runCreator(${JSON.stringify({
          instruction: 'Generate an English DEV Community walkthrough',
          materialIds: ['note_round2_mp4'],
          platformIds: ['devto']
        })})`
      );
      if (!runDevto?.accepted) throw new Error(`devto single-platform run rejected: ${JSON.stringify(runDevto)}`);
      const diskAfterDevtoAi = await poll(async () => {
        const d = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
        return d.drafts?.devto?.title && d.drafts.devto.title !== beforeDevtoGen.drafts.devto.title ? d : null;
      }, 15000, 'devto AI draft persisted');
      const devtoOther11Untouched = ALL_PLATFORMS.filter((p) => p !== 'devto').every(
        (pid) => JSON.stringify(diskAfterDevtoAi.drafts[pid]) === JSON.stringify(beforeDevtoGen.drafts[pid])
      );
      if (!devtoOther11Untouched) throw new Error('devto AI generation modified one of the other 11 platforms');

      // Bind video & cover for TikTok, then run single-platform TikTok generation
      diskAfterDevtoAi.drafts.tiktok = {
        ...diskAfterDevtoAi.drafts.tiktok,
        videoAssetId: 'note_round2_mp4',
        coverAssetId: 'img_round2_cover'
      };
      const ttBindSaved = await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(diskAfterDevtoAi)})`);
      if (!ttBindSaved?.ok) throw new Error(`save tiktok binding failed: ${JSON.stringify(ttBindSaved)}`);

      const beforeTtGen = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      const runTt = await cdp.evaluate(
        `window.gaoChuangApi.runCreator(${JSON.stringify({
          instruction: 'Generate a concise TikTok short-video caption',
          materialIds: ['note_round2_mp4'],
          platformIds: ['tiktok']
        })})`
      );
      if (!runTt?.accepted) throw new Error(`tiktok single-platform run rejected: ${JSON.stringify(runTt)}`);
      const diskAfterTtAi = await poll(async () => {
        const d = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
        return d.drafts?.tiktok?.title && d.drafts.tiktok.title !== beforeTtGen.drafts.tiktok.title ? d : null;
      }, 15000, 'tiktok AI draft persisted');
      const ttOther11Untouched = ALL_PLATFORMS.filter((p) => p !== 'tiktok').every(
        (pid) => JSON.stringify(diskAfterTtAi.drafts[pid]) === JSON.stringify(beforeTtGen.drafts[pid])
      );
      if (!ttOther11Untouched) throw new Error('tiktok AI generation modified one of the other 11 platforms');
      if (diskAfterTtAi.drafts.tiktok.videoAssetId !== 'note_round2_mp4') {
        throw new Error('tiktok videoAssetId lost after AI generation');
      }

      const ttBundle = await exportVideoPublishBundle(
        'tiktok',
        diskAfterTtAi.drafts.tiktok,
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
      if (!ttBundle.ok || !ttBundle.videoFilePath || !ttBundle.captionFilePath) {
        throw new Error(`tiktok bundle export failed: ${JSON.stringify(ttBundle)}`);
      }
      result.singlePlatformGeneration = {
        devtoGeneratedTitle: diskAfterDevtoAi.drafts.devto.title,
        devtoOther11Untouched,
        tiktokGeneratedTitle: diskAfterTtAi.drafts.tiktok.title,
        tiktokOther11Untouched: ttOther11Untouched,
        tiktokVideoBindingPreserved: diskAfterTtAi.drafts.tiktok.videoAssetId === 'note_round2_mp4',
        tiktokBundleExported: ttBundle.ok
      };

      // 4. WeChat MP duplicate-draft regression in packaged window:
      //    Hold draft/get -> edit release material.title -> release -> second save MUST go draft/update (draftAdds === 1)!
      const configOpen = await cdp.evaluate(OPEN_WECHAT_CONFIG);
      if (!configOpen?.ok) throw new Error(`open wechat bridge config failed: ${JSON.stringify(configOpen)}`);
      await poll(
        async () => Boolean(await cdp.evaluate(`Boolean(document.querySelector('.wxmp-card:not(.devto-card):not(.tiktok-card) input[name="baseUrl"]'))`)),
        8000,
        'wechat bridge config inputs'
      );
      const wxBridgeUrl = `http://127.0.0.1:${wechatBridgePort}`;
      const configStart = await cdp.evaluate(FILL_WECHAT_CONFIG(wxBridgeUrl, WECHAT_BRIDGE_TOKEN));
      if (!configStart?.ok) throw new Error(`configure wechat bridge failed: ${JSON.stringify(configStart)}`);
      await poll(async () => {
        const connected = await cdp.evaluate(
          `(() => document.querySelector('.wxmp-card:not(.devto-card):not(.tiktok-card) .wxmp-channel-info strong')?.textContent || '')()`
        );
        return connected.includes('已连接桥接服务') ? connected : null;
      }, 15000, 'wechat bridge configured');

      let releaseFirstReadback;
      let markFirstReadbackStarted;
      const firstReadbackRelease = new Promise((resolve) => {
        releaseFirstReadback = resolve;
      });
      const firstReadbackStarted = new Promise((resolve) => {
        markFirstReadbackStarted = resolve;
      });
      fakeWechat.options.readbackHold = { started: markFirstReadbackStarted, release: firstReadbackRelease };

      const firstClick = await cdp.evaluate(SAVE_WECHAT);
      if (!firstClick?.ok) throw new Error(`wechat first save click failed: ${JSON.stringify(firstClick)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxConfirmOpen, 8000, 'wechat first confirm dialog');
      const firstConfirm = await cdp.evaluate(CONFIRM_WECHAT);
      if (!firstConfirm?.ok) throw new Error(`wechat first confirm failed: ${JSON.stringify(firstConfirm)}`);
      await Promise.race([
        firstReadbackStarted,
        new Promise((_, reject) => setTimeout(() => reject(new Error('first draft/get was not held')), 15000))
      ]);

      const parallelBlock = await cdp.evaluate(
        `window.gaoChuangApi.wechatMpSaveDraft(${JSON.stringify({
          title: '并行首次保存应被拦住',
          body: '<p>并行首次保存</p>',
          bodyImageIds: ['img_round2_body'],
          coverAssetId: 'img_round2_cover'
        })})`
      );
      if (parallelBlock?.errcode !== 'local_save_in_flight') {
        throw new Error(`parallel first save not blocked: ${JSON.stringify(parallelBlock)}`);
      }

      const editedReleaseTitle = '等待读回时修改的发布说明标题';
      const parallelProj = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      parallelProj.material.title = editedReleaseTitle;
      const parallelSaveRes = await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(parallelProj)})`);
      if (!parallelSaveRes?.ok) throw new Error(`parallel release-title save failed: ${JSON.stringify(parallelSaveRes)}`);

      releaseFirstReadback();
      fakeWechat.options.readbackHold = null;

      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxStage === '已核对', 20000, 'wechat first save verified');
      const firstMediaId = [...fakeWechat.state.drafts.keys()][0];
      const diskAfterFirstWx = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      if (diskAfterFirstWx.material.title !== editedReleaseTitle || diskAfterFirstWx.status.wechatMp.mediaId !== firstMediaId) {
        throw new Error('wechat first save lost edited release title or mediaId');
      }

      // Second save -> must update same mediaId (draftAdds stays 1, draftUpdates === 1)
      diskAfterFirstWx.drafts['wechat-mp'].title = '实窗公众号第二次保存更新同一草稿';
      await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(diskAfterFirstWx)})`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxTitle?.includes('第二次保存'), 10000, 'wechat updated title');

      const secondClick = await cdp.evaluate(SAVE_WECHAT);
      if (!secondClick?.ok) throw new Error(`wechat second save click failed: ${JSON.stringify(secondClick)}`);
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxConfirmOpen, 8000, 'wechat second confirm dialog');
      const secondConfirm = await cdp.evaluate(CONFIRM_WECHAT);
      if (!secondConfirm?.ok) throw new Error(`wechat second confirm failed: ${JSON.stringify(secondConfirm)}`);
      await poll(async () => fakeWechat.state.requests.some((r) => r.path.endsWith('/draft/update')), 15000, 'wechat draft/update');
      await poll(async () => (await cdp.evaluate(UI_PROBE)).wxStage === '已核对', 15000, 'wechat update verified');

      const wxDraftAdds = fakeWechat.state.requests.filter((r) => r.path.endsWith('/draft/add')).length;
      const wxDraftUpdates = fakeWechat.state.requests.filter((r) => r.path.endsWith('/draft/update')).length;
      result.wechatMpRegression = {
        parallelFirstSaveBlocked: parallelBlock.errcode === 'local_save_in_flight',
        releaseTitlePreserved: diskAfterFirstWx.material.title === editedReleaseTitle,
        draftAdds: wxDraftAdds,
        draftUpdates: wxDraftUpdates,
        fakeDraftCount: fakeWechat.state.drafts.size,
        mediaId: firstMediaId
      };
      if (wxDraftAdds !== 1 || wxDraftUpdates !== 1 || fakeWechat.state.drafts.size !== 1) {
        throw new Error(`wechat duplicate-draft regression failed: ${JSON.stringify(result.wechatMpRegression)}`);
      }

      // 5. DEV Community live-window test against local fake Forem API (always published: false)
      const devCfg = await cdp.evaluate(
        `window.gaoChuangApi.saveDevtoConfig(${JSON.stringify({ apiKey: DEVTO_API_KEY, baseUrl: fakeForem.apiBase })})`
      );
      if (!devCfg?.ok || !devCfg.status?.authorized) {
        throw new Error(`devto config failed: ${JSON.stringify(devCfg)}`);
      }
      const devDraftProj1 = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      devDraftProj1.drafts.devto.title = 'Packaged Window DEV Draft v1';
      devDraftProj1.drafts.devto.body = '## Draft v1\n\nSaved as unpublished via Forem API.';
      devDraftProj1.drafts.devto.topics = ['electron', 'typescript'];
      await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(devDraftProj1)})`);

      const devCreate = await cdp.evaluate(
        `window.gaoChuangApi.devtoSaveDraft(${JSON.stringify({
          title: devDraftProj1.drafts.devto.title,
          bodyMarkdown: devDraftProj1.drafts.devto.body,
          tags: devDraftProj1.drafts.devto.topics,
          canonicalUrl: null,
          coverImageUrl: null
        })})`
      );
      if (!devCreate?.ok || !devCreate.articleId || devCreate.published !== false) {
        throw new Error(`devto create failed: ${JSON.stringify(devCreate)}`);
      }

      const devDraftProj2 = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      devDraftProj2.drafts.devto.title = 'Packaged Window DEV Draft v2';
      devDraftProj2.drafts.devto.body = '## Draft v2\n\nUpdated same unpublished ID.';
      await cdp.evaluate(`window.gaoChuangApi.saveProject(${JSON.stringify(devDraftProj2)})`);

      const devUpdate = await cdp.evaluate(
        `window.gaoChuangApi.devtoSaveDraft(${JSON.stringify({
          articleId: devCreate.articleId,
          title: devDraftProj2.drafts.devto.title,
          bodyMarkdown: devDraftProj2.drafts.devto.body,
          tags: devDraftProj2.drafts.devto.topics,
          canonicalUrl: null,
          coverImageUrl: null
        })})`
      );
      if (!devUpdate?.ok || devUpdate.articleId !== devCreate.articleId || devUpdate.published !== false) {
        throw new Error(`devto update failed: ${JSON.stringify(devUpdate)}`);
      }
      const devVerify = await cdp.evaluate(`window.gaoChuangApi.devtoVerifyDraft()`);
      if (!devVerify?.ok || !devVerify.verified) {
        throw new Error(`devto verify failed: ${JSON.stringify(devVerify)}`);
      }
      const probeAfterDev = await poll(async () => {
        const p = await cdp.evaluate(UI_PROBE);
        return p?.devtoStage?.includes('已核对') ? p : null;
      }, 10000, 'devto card stage 已核对');
      result.devtoLiveWindow = {
        articleId: devCreate.articleId,
        articlesCount: fakeForem.articles.size,
        publishedAlwaysFalse: [...fakeForem.articles.values()].every((a) => a.published === false),
        verified: Boolean(devVerify?.verified),
        cardStage: probeAfterDev.devtoStage
      };
      if (fakeForem.articles.size !== 1 || !result.devtoLiveWindow.publishedAlwaysFalse) {
        throw new Error(`devto live-window invariant failed: ${JSON.stringify(result.devtoLiveWindow)}`);
      }

      // 6. TikTok live-window test against local fake TikTok API + packaged bridge
      // Complete bridge-side OAuth PKCE exchange via bridge HTTP endpoints (so no external browser tab pops up on host desktop),
      // then connect packaged GaoChuang.exe to the bridge, run uploadTikTokInbox(true), and verify TikTokCard renders 「已送达收件箱」.
      const ttBridgeBase = `http://127.0.0.1:${tiktokBridgePort}`;
      const ttOauthStartRes = await fetch(`${ttBridgeBase}/oauth/start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TIKTOK_BRIDGE_TOKEN}`,
          'Content-Type': 'application/json'
        },
        body: '{}'
      });
      const ttOauthStart = await ttOauthStartRes.json();
      if (!ttOauthStartRes.ok || !ttOauthStart.authorizeUrl || !ttOauthStart.sessionId) {
        throw new Error(`tiktok bridge /oauth/start failed: ${JSON.stringify(ttOauthStart)}`);
      }
      const parsedTtAuth = new URL(ttOauthStart.authorizeUrl);
      const ttState = parsedTtAuth.searchParams.get('state');
      const ttScope = parsedTtAuth.searchParams.get('scope');
      if (ttScope !== 'user.info.basic,video.upload') {
        throw new Error(`tiktok scope mismatch: ${ttScope}`);
      }
      const ttOauthExchangeRes = await fetch(`${ttBridgeBase}/oauth/exchange`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TIKTOK_BRIDGE_TOKEN}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          sessionId: ttOauthStart.sessionId,
          code: 'win_tt_code_01',
          state: ttState
        })
      });
      if (!ttOauthExchangeRes.ok) {
        throw new Error(`tiktok bridge /oauth/exchange failed: ${await ttOauthExchangeRes.text()}`);
      }

      const ttCfg = await cdp.evaluate(
        `window.gaoChuangApi.saveTikTokBridgeConfig(${JSON.stringify({
          baseUrl: ttBridgeBase,
          accessToken: TIKTOK_BRIDGE_TOKEN
        })})`
      );
      if (!ttCfg?.ok || !ttCfg.status?.configured || !ttCfg.status?.authorized) {
        throw new Error(`tiktok bridge config failed: ${JSON.stringify(ttCfg)}`);
      }
      const ttUpload = await cdp.evaluate(`window.gaoChuangApi.uploadTikTokInbox(true)`);
      if (!ttUpload?.ok || !ttUpload.deliveredToInbox || ttUpload.uploadStatus !== 'SEND_TO_USER_INBOX') {
        throw new Error(`tiktok uploadTikTokInbox failed: ${JSON.stringify(ttUpload)}`);
      }
      const probeAfterTt = await poll(async () => {
        const p = await cdp.evaluate(UI_PROBE);
        return p?.tiktokStage === '已送达收件箱' ? p : null;
      }, 10000, 'tiktok card stage 已送达收件箱');
      const finalDisk = JSON.parse(fs.readFileSync(seeded.projectFilePath, 'utf8'));
      result.tiktokLiveWindow = {
        scope: ttScope,
        publishId: ttUpload.publishId,
        uploadStatus: ttUpload.uploadStatus,
        deliveredToInbox: ttUpload.deliveredToInbox,
        directPublishCalls: fakeTikTok.state.directPublishCalls,
        cardStage: probeAfterTt.tiktokStage,
        persistedStage: finalDisk.status?.tiktok?.stage ?? null,
        persistedPublishId: finalDisk.status?.tiktok?.publishId ?? null
      };
      if (fakeTikTok.state.directPublishCalls !== 0) {
        throw new Error('tiktok direct publish endpoint must never be called');
      }

      result.status = 'passed';
    } finally {
      cdp.close();
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    result.fatalStderr = stderr.join('').split(/\r?\n/).filter(Boolean).slice(-25);
  } finally {
    stopProcessTree(child.pid);
    wechatBridge.child.kill();
    tiktokBridge.child.kill();
    await fakeWechat.close();
    await fakeForem.close();
    await fakeTikTok.close();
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
    reason:
      '当前环境未提供作者本人的各平台真实账号、DEV Community API Key、TikTok 开放平台应用及 video.upload 审批凭据，所有真实在线存稿与收件箱上传均诚实标为待实测。',
    platforms: {
      'wechat-channels': '待实测（需作者在独立会话扫码登录并实测草稿箱重开核对）',
      devto: '待实测（需作者配置真实 DEV API Key 后实测 Forem 未发布草稿与列表核对）',
      juejin: '待实测（需作者在独立会话登录稀土掘金并实测编辑器填稿与草稿重开核对）',
      zhihu: '待实测（需作者在独立会话登录知乎「写文章」并实测富文本填入与草稿重开核对）',
      tiktok: '待实测（需部署 TikTok 桥接服务、具备通过审批的 Login Kit + Content Posting video.upload 应用并由作者授权后实测收件箱送达）',
      'wechat-mp': '待实测（需真实测试公众号 AppID/AppSecret 与固定出口 IP 白名单）',
      bilibili: '待实测（需作者扫码登录实测）',
      douyin: '待实测（需作者扫码登录实测）',
      kuaishou: '待实测（需作者扫码登录实测）',
      youtube: '待实测（需作者提供 Google Desktop OAuth Client）'
    }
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
