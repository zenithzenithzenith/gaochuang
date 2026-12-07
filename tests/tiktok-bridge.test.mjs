import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  computeTikTokChunkPlan,
  getTikTokChunkSpan,
  parseTikTokReceivedBytes,
  TIKTOK_MIN_CHUNK_BYTES,
  TIKTOK_MAX_CHUNK_BYTES,
  TIKTOK_MAX_VIDEO_BYTES,
  validateTikTokDraft
} from '../dist-electron/shared/tiktok.js';
import { createTikTokService } from '../dist-electron/main/services/tiktok-service.js';
import { generateLocalDraftForPlatform } from '../dist-electron/main/agent.js';
import { exportVideoPublishBundle } from '../dist-electron/main/adapters/video-export.js';
import {
  createTikTokBridgeServer,
  createTikTokBridgeService,
  tikTokPkceChallenge
} from '../tools/tiktok-upload-bridge/src/bridge.mjs';
import { startFakeTikTokApi } from './fixtures/tiktok/fake-tiktok-api.mjs';

const BRIDGE_TOKEN = 'tiktok-test-bridge-token-9876543210';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

function makeFakeCipher() {
  return {
    isAvailable: () => true,
    encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
    decrypt: (encoded) => {
      const text = Buffer.isBuffer(encoded) ? encoded.toString('utf8') : Buffer.from(encoded, 'base64').toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('bad ciphertext');
      return text.slice(4);
    }
  };
}

async function startLocalBridge(t, fakeApiBase, tokenFilePath, redirectUri) {
  const service = createTikTokBridgeService({
    clientKey: 'fake_tt_client_key',
    clientSecret: 'fake_tt_client_secret',
    redirectUri,
    apiBase: fakeApiBase,
    authorizeUrl: 'https://www.tiktok.com/v2/auth/authorize/',
    tokenFilePath
  });
  const server = createTikTokBridgeServer({
    service,
    accessToken: BRIDGE_TOKEN
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    service,
    server
  };
}

async function authorizeViaLoopback(service, waitAuthorizedPromise) {
  const startRes = await service.startOAuth();
  assert.equal(startRes.ok, true, `startOAuth failed: ${JSON.stringify(startRes)}`);
  const authorizedStatus = await waitAuthorizedPromise;
  assert.equal(authorizedStatus.authorized, true);
  return { startRes, authorizedStatus };
}

test('tiktok PKCE & chunk plan: SHA-256 hex challenge, official chunk rules, and 416 range parsing', () => {
  // TikTok Desktop Login Kit requires lowercase hex SHA-256 (not base64url).
  const expectedAbcSha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(tikTokPkceChallenge('abc'), expectedAbcSha256);
  assert.match(tikTokPkceChallenge('verifier-123'), /^[0-9a-f]{64}$/);

  // Small video (< 5 MiB): single chunk matching exact size.
  const small = computeTikTokChunkPlan(120_000);
  assert.deepEqual(small, { size: 120_000, chunkSize: 120_000, totalChunkCount: 1 });
  assert.deepEqual(getTikTokChunkSpan(small, 0), { from: 0, to: 120_000 });

  // Multi-chunk with trailing remainder absorbed into last chunk (< 128 MiB).
  const size25MiB = 25 * 1024 * 1024 + 777;
  const plan = computeTikTokChunkPlan(size25MiB, 10 * 1024 * 1024);
  assert.equal(plan.chunkSize, 10 * 1024 * 1024);
  assert.equal(plan.totalChunkCount, 2);
  assert.deepEqual(getTikTokChunkSpan(plan, 0), { from: 0, to: 10 * 1024 * 1024 });
  assert.deepEqual(getTikTokChunkSpan(plan, 1), { from: 10 * 1024 * 1024, to: size25MiB });

  // Chunk size clamped to [5 MiB, 64 MiB] in production mode.
  const clampedMin = computeTikTokChunkPlan(12 * 1024 * 1024, 1024);
  assert.equal(clampedMin.chunkSize, TIKTOK_MIN_CHUNK_BYTES);
  const clampedMax = computeTikTokChunkPlan(150 * 1024 * 1024, 200 * 1024 * 1024);
  assert.equal(clampedMax.chunkSize, TIKTOK_MAX_CHUNK_BYTES);

  // Oversized file > 4 GiB rejected.
  assert.throws(() => computeTikTokChunkPlan(TIKTOK_MAX_VIDEO_BYTES + 1), /4 GiB/);

  // 416 Content-Range parsing (both RFC `bytes */N` and `bytes 0-M/total`).
  assert.equal(parseTikTokReceivedBytes('bytes */10485760'), 10485760);
  assert.equal(parseTikTokReceivedBytes('bytes 0-10485759/25000000'), 10485760);
  assert.equal(parseTikTokReceivedBytes(null), null);
});

test('tiktok bridge + desktop service: OAuth (video.upload only), token refresh on HTTP 200 expired, multi-chunk upload with 416 resync, and SEND_TO_USER_INBOX gating', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-tiktok-e2e-');
  const fakeApi = await startFakeTikTokApi({
    forceTokenExpiredOnce: true,
    force416OnceOnChunkIndex: 1,
    statusSequence: ['PROCESSING_UPLOAD', 'SEND_TO_USER_INBOX']
  });
  t.after(() => fakeApi.close());

  const callbackPort = await getFreePort();
  const redirectUri = `http://127.0.0.1:${callbackPort}/callback/`;
  const tokenFile = path.join(dir, 'bridge-tokens.json');
  const bridge = await startLocalBridge(t, fakeApi.apiBase, tokenFile, redirectUri);

  let resolveAuthorized;
  const waitAuthorized = new Promise((resolve) => {
    resolveAuthorized = resolve;
  });

  let openedAuthUrl = null;
  const service = createTikTokService({
    storageDir: path.join(dir, 'desktop'),
    cipher: makeFakeCipher(),
    fetchImpl: globalThis.fetch,
    onAuthChanged: (st) => {
      if (st.authorized) resolveAuthorized(st);
    },
    openExternal: async (url) => {
      openedAuthUrl = url;
      const parsed = new URL(url);
      const cbUri = parsed.searchParams.get('redirect_uri');
      const state = parsed.searchParams.get('state');
      const scope = parsed.searchParams.get('scope');
      assert.equal(scope, 'user.info.basic,video.upload', 'must request ONLY user.info.basic,video.upload');
      assert.ok(!scope.includes('video.publish'), 'must NEVER request video.publish');
      assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
      assert.match(parsed.searchParams.get('code_challenge') || '', /^[0-9a-f]{64}$/);
      // Callback listener is guaranteed ready before openExternal runs.
      const cbRes = await fetch(`${cbUri}?code=fake_oauth_code_123&state=${encodeURIComponent(state || '')}`);
      assert.equal(cbRes.status, 200);
    },
    statusPollAttempts: 3,
    statusPollIntervalMs: 15,
    preferredChunkBytes: 4096,
    allowSmallTestChunk: true
  });

  // 1. Save bridge config — verify desktop config file NEVER stores plaintext bridge token or TikTok secrets.
  const cfgStatus = await service.saveConfig({ baseUrl: bridge.baseUrl, accessToken: BRIDGE_TOKEN });
  assert.equal(cfgStatus.configured, true);
  assert.equal(cfgStatus.authorized, false);
  const desktopCfgRaw = fs.readFileSync(path.join(dir, 'desktop', 'tiktok-upload-bridge.json'), 'utf8');
  assert.equal(desktopCfgRaw.includes(BRIDGE_TOKEN), false, 'bridge access token must be encrypted via safeStorage');
  assert.equal(desktopCfgRaw.includes('fake_tt_client_secret'), false, 'client_secret must never reach desktop');

  // 2. Desktop system-browser OAuth -> bridge exchanges code & custodies tokens on server.
  const { authorizedStatus } = await authorizeViaLoopback(service, waitAuthorized);
  assert.ok(openedAuthUrl, 'system browser openExternal must be invoked');
  assert.deepEqual(authorizedStatus.scopes, ['user.info.basic', 'video.upload']);
  assert.equal(authorizedStatus.openId, 'tt_open_id_demo_001');
  assert.equal(fakeApi.state.oauthTokenCalls.length, 1);
  assert.equal(fakeApi.state.oauthTokenCalls[0].grantType, 'authorization_code');
  assert.ok(fs.existsSync(tokenFile), 'bridge server persists tokens server-side');

  // 3. Create a 10 KiB test MP4 (2 chunks: 4 KiB + 6 KiB remainder absorbed into last chunk).
  const videoPath = path.join(dir, 'demo.mp4');
  const videoBytes = crypto.randomBytes(10 * 1024);
  fs.writeFileSync(videoPath, videoBytes);

  const persistedPublishIds = [];
  const uploadRes = await service.uploadToInbox({
    videoPath,
    videoAssetId: 'vid_tiktok_01',
    onPersistPublishId: (info) => {
      persistedPublishIds.push(info);
    }
  });

  assert.equal(uploadRes.ok, true, `uploadToInbox failed: ${JSON.stringify(uploadRes)}`);
  assert.equal(uploadRes.stage, 'sent_to_inbox');
  assert.equal(uploadRes.uploadStatus, 'SEND_TO_USER_INBOX');
  assert.equal(uploadRes.deliveredToInbox, true);
  assert.match(uploadRes.message, /已送达收件箱/);

  // Verify token auto-refreshed on HTTP 200 access_token_invalid!
  assert.equal(
    fakeApi.state.oauthTokenCalls.filter((c) => c.grantType === 'refresh_token').length,
    1,
    'bridge should auto-refresh once on HTTP 200 access_token_invalid'
  );
  // Verify publish_id persisted BEFORE chunk upload and matches uploaded bytes exactly.
  assert.equal(persistedPublishIds.length, 1);
  assert.equal(persistedPublishIds[0].publishId, uploadRes.publishId);
  const uploadedTask = fakeApi.state.uploads.get(uploadRes.publishId);
  assert.ok(uploadedTask);
  assert.equal(uploadedTask.complete, true);
  assert.equal(Buffer.compare(uploadedTask.buffer, videoBytes), 0, 'uploaded chunk bytes must match source file byte-for-byte');
  assert.equal(fakeApi.state.directPublishCalls, 0, 'direct publish endpoint must NEVER be called');
});

test('tiktok manual callback paste fallback & state mismatch rejection', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-tiktok-paste-');
  const fakeApi = await startFakeTikTokApi({});
  t.after(() => fakeApi.close());

  // Use remote https redirect_uri so loopback listener is bypassed and paste fallback is exercised.
  const bridge = await startLocalBridge(t, fakeApi.apiBase, path.join(dir, 'tokens.json'), 'https://example.invalid/tiktok/cb');
  let capturedState = null;
  const service = createTikTokService({
    storageDir: path.join(dir, 'desktop'),
    cipher: makeFakeCipher(),
    fetchImpl: globalThis.fetch,
    openExternal: (url) => {
      capturedState = new URL(url).searchParams.get('state');
    }
  });

  await service.saveConfig({ baseUrl: bridge.baseUrl, accessToken: BRIDGE_TOKEN });
  const start = await service.startOAuth();
  assert.equal(start.ok, true);
  assert.ok(capturedState);

  // Wrong state must be rejected cleanly.
  const bad = await service.completeOAuthPaste('https://example.invalid/tiktok/cb?code=abc&state=wrong-state');
  assert.equal(bad.ok, false);
  assert.equal(bad.status.authorized, false);

  // Start fresh and paste exact matching callback URL -> succeeds!
  const start2 = await service.startOAuth();
  assert.equal(start2.ok, true);
  const good = await service.completeOAuthPaste(
    `https://example.invalid/tiktok/cb?code=paste_code_99&state=${encodeURIComponent(capturedState)}`
  );
  assert.equal(good.ok, true, `completeOAuthPaste failed: ${JSON.stringify(good)}`);
  assert.equal(good.status.authorized, true);
});

test('tiktok strict inbox gating: PROCESSING_UPLOAD must NOT show sent_to_inbox until SEND_TO_USER_INBOX arrives', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-tiktok-processing-');
  const fakeApi = await startFakeTikTokApi({
    statusSequence: ['PROCESSING_UPLOAD', 'PROCESSING_UPLOAD', 'SEND_TO_USER_INBOX']
  });
  t.after(() => fakeApi.close());

  const callbackPort = await getFreePort();
  const bridge = await startLocalBridge(t, fakeApi.apiBase, path.join(dir, 'tokens.json'), `http://127.0.0.1:${callbackPort}/callback/`);

  let resolveAuthorized;
  const waitAuthorized = new Promise((resolve) => {
    resolveAuthorized = resolve;
  });
  const service = createTikTokService({
    storageDir: path.join(dir, 'desktop'),
    cipher: makeFakeCipher(),
    fetchImpl: globalThis.fetch,
    onAuthChanged: (st) => {
      if (st.authorized) resolveAuthorized(st);
    },
    openExternal: async (url) => {
      const parsed = new URL(url);
      await fetch(`${parsed.searchParams.get('redirect_uri')}?code=code_proc&state=${encodeURIComponent(parsed.searchParams.get('state') || '')}`);
    },
    statusPollAttempts: 2,
    statusPollIntervalMs: 10,
    preferredChunkBytes: 4096,
    allowSmallTestChunk: true
  });

  await service.saveConfig({ baseUrl: bridge.baseUrl, accessToken: BRIDGE_TOKEN });
  await authorizeViaLoopback(service, waitAuthorized);

  const videoPath = path.join(dir, 'clip.mp4');
  fs.writeFileSync(videoPath, crypto.randomBytes(3000));

  // First upload polls twice and sees only PROCESSING_UPLOAD -> must NOT mark sent_to_inbox!
  const first = await service.uploadToInbox({ videoPath, videoAssetId: 'vid_proc' });
  assert.equal(first.deliveredToInbox, false);
  assert.equal(first.stage, 'processing_inbox');
  assert.equal(first.uploadStatus, 'PROCESSING_UPLOAD');
  assert.ok(!first.message.includes('已送达收件箱'), 'PROCESSING_UPLOAD must not claim 已送达收件箱');

  // Subsequent explicit status check receives SEND_TO_USER_INBOX -> NOW marks sent_to_inbox!
  const checked = await service.checkStatus(first.publishId);
  assert.equal(checked.ok, true);
  assert.equal(checked.deliveredToInbox, true);
  assert.equal(checked.stage, 'sent_to_inbox');
  assert.equal(checked.uploadStatus, 'SEND_TO_USER_INBOX');
  assert.match(checked.message, /已送达收件箱/);
});

test('tiktok timeout anti-duplicate guard: chunk timeout preserves publish_id, and retry queries existing publish_id instead of calling /inbox/init again', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-tiktok-timeout-');
  const fakeApi = await startFakeTikTokApi({
    delayChunkIndex: 1,
    delayChunkMs: 350,
    statusSequence: ['SEND_TO_USER_INBOX']
  });
  t.after(() => fakeApi.close());

  const callbackPort = await getFreePort();
  const bridge = await startLocalBridge(t, fakeApi.apiBase, path.join(dir, 'tokens.json'), `http://127.0.0.1:${callbackPort}/callback/`);

  let resolveAuthorized;
  const waitAuthorized = new Promise((resolve) => {
    resolveAuthorized = resolve;
  });
  const service = createTikTokService({
    storageDir: path.join(dir, 'desktop'),
    cipher: makeFakeCipher(),
    fetchImpl: globalThis.fetch,
    onAuthChanged: (st) => {
      if (st.authorized) resolveAuthorized(st);
    },
    openExternal: async (url) => {
      const parsed = new URL(url);
      await fetch(`${parsed.searchParams.get('redirect_uri')}?code=code_timeout&state=${encodeURIComponent(parsed.searchParams.get('state') || '')}`);
    },
    chunkTimeoutMs: 80,
    statusPollAttempts: 2,
    statusPollIntervalMs: 10,
    preferredChunkBytes: 4096,
    allowSmallTestChunk: true
  });

  await service.saveConfig({ baseUrl: bridge.baseUrl, accessToken: BRIDGE_TOKEN });
  await authorizeViaLoopback(service, waitAuthorized);

  const videoPath = path.join(dir, 'timeout-demo.mp4');
  fs.writeFileSync(videoPath, crypto.randomBytes(10 * 1024));

  let savedPublishInfo = null;
  const timedOut = await service.uploadToInbox({
    videoPath,
    videoAssetId: 'vid_timeout',
    onPersistPublishId: (info) => {
      savedPublishInfo = info;
    }
  });

  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.stage, 'timeout_pending_status');
  assert.equal(timedOut.deliveredToInbox, false);
  assert.ok(timedOut.publishId, 'publish_id must be returned on timeout');
  assert.ok(savedPublishInfo && savedPublishInfo.publishId === timedOut.publishId);
  assert.equal(fakeApi.state.initCalls.length, 1);

  // Retry uploadToInbox with persisted existingStatus -> MUST query existing publish_id, NOT init a duplicate upload!
  const retryRes = await service.uploadToInbox({
    videoPath,
    videoAssetId: 'vid_timeout',
    existingStatus: {
      stage: 'timeout_pending_status',
      publishId: savedPublishInfo.publishId,
      uploadStatus: null,
      videoAssetId: 'vid_timeout',
      videoFileFingerprint: savedPublishInfo.videoFileFingerprint,
      uploadedAt: '2026-12-07 12:00:00',
      inboxDeliveredAt: null,
      failReason: null,
      lastExportDir: null,
      lastError: timedOut.message,
      lastSummary: timedOut.message
    }
  });

  assert.equal(fakeApi.state.initCalls.length, 1, 'retry after timeout must NOT invoke /inbox/init a second time');
  assert.equal(retryRes.reusedExistingTask, true, 'must flag reusedExistingTask');
  assert.equal(retryRes.publishId, savedPublishInfo.publishId);
  assert.equal(retryRes.deliveredToInbox, true);
  assert.equal(retryRes.stage, 'sent_to_inbox');
  assert.equal(fakeApi.state.statusCalls.length, 1);
  assert.equal(fakeApi.state.statusCalls[0].publishId, savedPublishInfo.publishId);
});

test('tiktok local draft generation, validation, and publish bundle export', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-tiktok-bundle-');
  const videoPath = path.join(dir, 'sample.mp4');
  const coverPath = path.join(dir, 'cover.png');
  fs.writeFileSync(videoPath, Buffer.from('fake-mp4-bytes'));
  fs.writeFileSync(coverPath, Buffer.from('fake-png-bytes'));

  const draft = generateLocalDraftForPlatform('tiktok', {
    title: 'GaoChuang v0.2.0',
    sourcePath: null,
    content: '# GaoChuang v0.2.0\n\nDesktop workbench with Electron and TypeScript.\nRun `npm run build`.',
    importedAt: null,
    images: []
  });
  assert.equal(draft.platform, 'tiktok');
  assert.ok(draft.title.length > 0);
  assert.ok(draft.body.length > 0);

  const missingVideoCheck = validateTikTokDraft(draft, {
    videoAssetId: null,
    videoPath: null,
    coverAssetId: null,
    coverPath: null
  });
  assert.equal(missingVideoCheck.valid, false);

  const validCheck = validateTikTokDraft(draft, {
    videoAssetId: 'vid_1',
    videoPath,
    coverAssetId: 'img_1',
    coverPath
  });
  assert.equal(validCheck.valid, true);

  const bundle = await exportVideoPublishBundle(
    'tiktok',
    draft,
    {
      videoAssetId: 'vid_1',
      videoPath,
      videoName: 'sample.mp4',
      coverAssetId: 'img_1',
      coverPath,
      coverName: 'cover.png'
    },
    path.join(dir, 'exports')
  );
  assert.equal(bundle.ok, true);
  assert.ok(fs.existsSync(bundle.videoFilePath));
  assert.ok(fs.existsSync(bundle.coverFilePath));
  assert.ok(fs.existsSync(bundle.captionFilePath));
  assert.ok(fs.existsSync(bundle.manifestFilePath));
  const caption = fs.readFileSync(bundle.captionFilePath, 'utf8');
  assert.match(caption, /TikTok 合并文案/);
  assert.match(caption, /video\.upload/);
  const manifest = JSON.parse(fs.readFileSync(bundle.manifestFilePath, 'utf8'));
  assert.equal(manifest.platform, 'tiktok');
  assert.equal(manifest.publishMode, 'manual_by_author');
  assert.ok(typeof manifest.tiktokCaption === 'string' && manifest.tiktokCaption.length > 0);
});
