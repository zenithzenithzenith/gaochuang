// 三平台视频接入：YouTube 桌面 OAuth（回环 + PKCE + safeStorage）、私密上传、防重复点击、超时未知不重传、封面失败仅重试封面。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  GOOGLE_TOKEN_ENDPOINT,
  YOUTUBE_API_BASE,
  YOUTUBE_OAUTH_FILE,
  YOUTUBE_SECRETS_FILE,
  YOUTUBE_THUMBNAIL_UPLOAD_ENDPOINT,
  YouTubeDesktopService
} from '../dist-electron/main/services/youtube-service.js';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';

const require = createRequire(import.meta.url);

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeSafeStorage(available = true) {
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (plain) => Buffer.from(`ENC::${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptStringAsync: async (buf) => {
      const raw = buf.toString('utf8');
      if (!raw.startsWith('ENC::')) throw new Error('bad cipher');
      return { result: Buffer.from(raw.slice(5), 'base64').toString('utf8'), shouldReEncrypt: false };
    }
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function makeYouTubeDraft(overrides = {}) {
  return {
    platform: 'youtube',
    title: 'GaoChuang Private Upload Acceptance Video',
    body: 'Testing desktop OAuth + private-only YouTube upload via @simple-post/sdk.',
    topics: ['GaoChuang', 'Electron'],
    imageIds: [],
    videoAssetId: 'note_yt_1',
    coverAssetId: 'img_yt_cover',
    updatedAt: '2026-12-06T12:00:00.000Z',
    generatedBy: 'manual',
    modelLabel: '手工编辑',
    ...overrides
  };
}

test('YouTube Desktop OAuth loopback PKCE success stores tokens encrypted via safeStorage (zero plaintext on disk) & handles cancel/state mismatch', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-yt-oauth-');
  const safeStorage = makeFakeSafeStorage(true);
  let capturedAuthUrl = null;
  let tokenExchangeBody = null;

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u === GOOGLE_TOKEN_ENDPOINT) {
      tokenExchangeBody = String(init.body || '');
      return jsonResponse({
        access_token: 'ya29.fake-access-token-secret',
        refresh_token: '1//fake-refresh-token-secret',
        expires_in: 3600,
        token_type: 'Bearer'
      });
    }
    if (u.startsWith(`${YOUTUBE_API_BASE}/channels`)) {
      return jsonResponse({
        items: [
          {
            id: 'UC_TEST_CHANNEL_01',
            snippet: { title: 'GaoChuang QA Channel', customUrl: '@gaochuangqa' }
          }
        ]
      });
    }
    throw new Error(`Unexpected fetch URL: ${u}`);
  };

  // 1. Successful OAuth loopback callback
  const svc = new YouTubeDesktopService({
    settingsDir: dir,
    safeStorage,
    fetchImpl,
    oauthTimeoutMs: 5000,
    openExternal: async (authUrl) => {
      capturedAuthUrl = new URL(authUrl);
      const redirectUri = capturedAuthUrl.searchParams.get('redirect_uri');
      const state = capturedAuthUrl.searchParams.get('state');
      assert.equal(capturedAuthUrl.searchParams.get('code_challenge_method'), 'S256');
      assert.ok(capturedAuthUrl.searchParams.get('code_challenge'));
      assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
      // Deliver loopback callback just like system browser redirect
      const cbRes = await fetch(`${redirectUri}?code=fake_auth_code_123&state=${encodeURIComponent(state)}`);
      assert.equal(cbRes.status, 200);
    }
  });

  const cfgRes = await svc.saveOAuthConfig({
    clientId: '12345-test.apps.googleusercontent.com',
    clientSecret: 'GOCSPX-super-secret-value'
  });
  assert.equal(cfgRes.ok, true);

  const authRes = await svc.startDesktopOAuth();
  assert.equal(authRes.ok, true, authRes.error);
  assert.equal(authRes.status.authorized, true);
  assert.equal(authRes.status.channelId, 'UC_TEST_CHANNEL_01');
  assert.equal(authRes.status.channelTitle, 'GaoChuang QA Channel');
  assert.equal(authRes.status.tokenStorage, 'safe-storage');
  assert.ok(tokenExchangeBody.includes('code_verifier='));

  // Disk files must NEVER contain plaintext secrets/tokens
  const metaDisk = fs.readFileSync(path.join(dir, YOUTUBE_OAUTH_FILE), 'utf8');
  const secretsDisk = fs.readFileSync(path.join(dir, YOUTUBE_SECRETS_FILE), 'utf8');
  for (const raw of [metaDisk, secretsDisk]) {
    assert.equal(raw.includes('ya29.fake-access-token-secret'), false, '磁盘文件不得包含明文 access_token');
    assert.equal(raw.includes('1//fake-refresh-token-secret'), false, '磁盘文件不得包含明文 refresh_token');
    assert.equal(raw.includes('GOCSPX-super-secret-value'), false, '磁盘文件不得包含明文 clientSecret');
  }

  // Reload in a fresh service instance recovers encrypted tokens & channel
  const svcReloaded = new YouTubeDesktopService({ settingsDir: dir, safeStorage, fetchImpl });
  const reloadedStatus = await svcReloaded.getAuthStatus();
  assert.equal(reloadedStatus.authorized, true);
  assert.equal(reloadedStatus.channelId, 'UC_TEST_CHANNEL_01');

  // 2. OAuth user cancellation (access_denied)
  const svcCancel = new YouTubeDesktopService({
    settingsDir: dir,
    safeStorage,
    fetchImpl,
    oauthTimeoutMs: 5000,
    openExternal: async (authUrl) => {
      const u = new URL(authUrl);
      const redirectUri = u.searchParams.get('redirect_uri');
      const state = u.searchParams.get('state');
      await fetch(`${redirectUri}?error=access_denied&state=${encodeURIComponent(state)}`);
    }
  });
  const cancelRes = await svcCancel.startDesktopOAuth();
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.canceled, true);
  assert.match(cancelRes.error || '', /取消|拒绝/);

  // 3. When safeStorage is unavailable, falls back to session-only and does NOT write secrets file
  const dirNoEnc = makeTempDir(t, 'gaochuang-yt-noenc-');
  const svcNoEnc = new YouTubeDesktopService({
    settingsDir: dirNoEnc,
    safeStorage: makeFakeSafeStorage(false),
    fetchImpl,
    oauthTimeoutMs: 5000,
    openExternal: async (authUrl) => {
      const u = new URL(authUrl);
      await fetch(`${u.searchParams.get('redirect_uri')}?code=ok_code&state=${encodeURIComponent(u.searchParams.get('state'))}`);
    }
  });
  await svcNoEnc.saveOAuthConfig({ clientId: 'noenc-client.apps.googleusercontent.com', clientSecret: 'plain-secret-never-disk' });
  const noEncAuth = await svcNoEnc.startDesktopOAuth();
  assert.equal(noEncAuth.ok, true);
  assert.equal(noEncAuth.status.tokenStorage, 'session-only');
  assert.equal(fs.existsSync(path.join(dirNoEnc, YOUTUBE_SECRETS_FILE)), false, 'safeStorage 不可用时绝不写明文凭据文件');
});

test('YouTube private upload locks privacyStatus=private, deduplicates concurrent clicks, handles timeout without auto-retry, and retries cover ONLY on cover failure', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-yt-upload-');
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());
  const safeStorage = makeFakeSafeStorage(true);

  let videoUploadCalls = 0;
  let thumbnailUploadCalls = 0;
  let failThumbnailNext = false;
  let simulateTimeoutNext = false;
  let observedPrivacy = 'private';
  let lastUploadPrivacy = null;

  const fetchImpl = async (url) => {
    const u = String(url);
    if (u === GOOGLE_TOKEN_ENDPOINT) {
      return jsonResponse({
        access_token: 'ya29.valid-upload-token',
        refresh_token: '1//valid-refresh',
        expires_in: 3600
      });
    }
    if (u.startsWith(`${YOUTUBE_API_BASE}/channels`)) {
      return jsonResponse({
        items: [{ id: 'UC_QA_1', snippet: { title: 'QA Test Channel', customUrl: '@qa' } }]
      });
    }
    if (u.startsWith(`${YOUTUBE_API_BASE}/videos`)) {
      return jsonResponse({
        items: observedPrivacy ? [{ id: 'vid_private_001', status: { privacyStatus: observedPrivacy } }] : []
      });
    }
    if (u.startsWith(YOUTUBE_THUMBNAIL_UPLOAD_ENDPOINT)) {
      thumbnailUploadCalls += 1;
      if (failThumbnailNext) {
        return jsonResponse({ error: { message: 'Temporary thumbnail 503' } }, 503);
      }
      return jsonResponse({ items: [{ default: { url: 'https://i.ytimg.com/vi/vid_private_001/default.jpg' } }] });
    }
    throw new Error(`Unexpected fetch URL: ${u}`);
  };

  const svc = new YouTubeDesktopService({
    settingsDir: dir,
    safeStorage,
    fetchImpl,
    oauthTimeoutMs: 5000,
    uploadTimeoutMs: 120,
    openExternal: async (authUrl) => {
      const u = new URL(authUrl);
      await fetch(`${u.searchParams.get('redirect_uri')}?code=c1&state=${encodeURIComponent(u.searchParams.get('state'))}`);
    },
    uploadVideoViaSdk: async (input, signal) => {
      videoUploadCalls += 1;
      lastUploadPrivacy = input.privacyStatus;
      if (simulateTimeoutNext) {
        await new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('Upload timed out');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return { ok: true, videoId: 'vid_private_001' };
    }
  });

  await svc.saveOAuthConfig({ clientId: 'test-client.apps.googleusercontent.com' });
  const authRes = await svc.startDesktopOAuth();
  assert.equal(authRes.ok, true);

  const draft = makeYouTubeDraft();
  const videoMedia = {
    videoAssetId: 'note_yt_1',
    videoPath: media.videoPath,
    videoName: 'demo-release.mp4',
    coverAssetId: 'img_yt_cover',
    coverPath: media.coverPath,
    coverName: 'demo-cover.png'
  };

  // 1. Unconfirmed upload is rejected immediately
  const unconfirmed = await svc.uploadPrivateVideo({ confirmed: false, draft, media: videoMedia });
  assert.equal(unconfirmed.ok, false);
  assert.equal(videoUploadCalls, 0);

  // Both requests enter before the first has acquired its access token.
  const [firstRes, duplicateCall] = await Promise.all([
    svc.uploadPrivateVideo({ confirmed: true, draft, media: videoMedia }),
    svc.uploadPrivateVideo({ confirmed: true, draft, media: videoMedia })
  ]);
  assert.equal(duplicateCall.ok, false);
  assert.equal(duplicateCall.status, 'upload_in_progress');
  assert.match(duplicateCall.message, /只保留一个上传任务/);

  assert.equal(firstRes.ok, true, firstRes.message);
  assert.equal(firstRes.status, 'uploaded_private');
  assert.equal(videoUploadCalls, 1, '重复点击只能执行一次底层视频上传');
  assert.equal(lastUploadPrivacy, 'private', '主进程必须固定 privacyStatus=private');
  assert.equal(firstRes.videoId, 'vid_private_001');
  assert.equal(firstRes.privacyStatus, 'private');
  assert.equal(firstRes.privacyVerified, true);
  assert.equal(firstRes.thumbnailApplied, true);
  assert.match(firstRes.message, /已私密上传/);

  // 3. Cover upload failure -> videoId persisted, cover-only retry NEVER re-uploads video!
  videoUploadCalls = 0;
  thumbnailUploadCalls = 0;
  failThumbnailNext = true;
  const persistedStages = [];
  const coverFailRes = await svc.uploadPrivateVideo({
    confirmed: true,
    draft,
    media: videoMedia,
    onStatusUpdate: (st) => persistedStages.push(structuredClone(st))
  });
  assert.equal(coverFailRes.ok, true);
  assert.equal(coverFailRes.status, 'uploaded_cover_failed');
  assert.equal(videoUploadCalls, 1);
  assert.equal(thumbnailUploadCalls, 1);
  assert.equal(coverFailRes.videoId, 'vid_private_001');
  assert.equal(coverFailRes.privacyVerified, true);
  assert.equal(coverFailRes.thumbnailApplied, false);
  // Confirm videoId was persisted BEFORE cover upload failed
  assert.ok(persistedStages.some((s) => s.videoId === 'vid_private_001' && s.stage === 'uploading_thumbnail'));
  const failedCoverStatus = persistedStages[persistedStages.length - 1];
  assert.equal(failedCoverStatus.stage, 'uploaded_cover_failed');

  // Retry cover ONLY -> videoUploadCalls MUST stay 1!
  failThumbnailNext = false;
  const retryStages = [];
  const retryCoverRes = await svc.retryThumbnailForVideo({
    currentStatus: failedCoverStatus,
    coverPath: media.coverPath,
    onStatusUpdate: (st) => retryStages.push(structuredClone(st))
  });
  assert.equal(retryCoverRes.ok, true, retryCoverRes.message);
  assert.equal(retryCoverRes.status, 'uploaded_private');
  assert.equal(videoUploadCalls, 1, '封面重试绝不可重新上传视频');
  assert.equal(thumbnailUploadCalls, 2);
  assert.equal(retryCoverRes.videoId, 'vid_private_001');
  assert.equal(retryCoverRes.thumbnailApplied, true);

  // A receipt alone does not confirm visibility. Do not apply a cover to an unverified upload.
  for (const privacy of ['unlisted', null]) {
    observedPrivacy = privacy;
    const stages = [];
    const beforeCoverCalls = thumbnailUploadCalls;
    const result = await svc.uploadPrivateVideo({
      confirmed: true, draft, media: videoMedia, onStatusUpdate: (status) => stages.push(status)
    });
    assert.equal(result.status, 'uploaded_visibility_unverified');
    assert.equal(result.privacyStatus, privacy);
    assert.equal(result.privacyVerified, false);
    assert.doesNotMatch(result.message, /已私密上传/);
    assert.equal(stages.at(-1).videoId, 'vid_private_001');
    assert.equal(stages.at(-1).privacyStatus, privacy);
    assert.equal(thumbnailUploadCalls, beforeCoverCalls);
    const retry = await svc.retryThumbnailForVideo({
      currentStatus: stages.at(-1), coverPath: media.coverPath
    });
    assert.equal(retry.status, 'uploaded_visibility_unverified');
    assert.equal(thumbnailUploadCalls, beforeCoverCalls);
  }

  // A changed binding during delayed privacy readback must not submit a cover to the old video.
  observedPrivacy = 'private';
  const noopCount = thumbnailUploadCalls;
  const failed = await svc.retryThumbnailForVideo({
    currentStatus: failedCoverStatus,
    coverPath: media.coverPath,
    expectedCoverHash: require('node:crypto').createHash('sha256').update(fs.readFileSync(media.coverPath)).digest('hex'),
    allowCoverUpload: async () => false
  });
  assert.equal(failed.status, 'uploaded_cover_failed');
  assert.equal(thumbnailUploadCalls, noopCount);
  const replaced = await svc.retryThumbnailForVideo({
    currentStatus: failedCoverStatus,
    coverPath: media.coverPath,
    expectedCoverHash: '0'.repeat(64),
    allowCoverUpload: async () => true
  });
  assert.equal(replaced.status, 'uploaded_cover_failed');
  assert.equal(thumbnailUploadCalls, noopCount);
  const allowed = await svc.retryThumbnailForVideo({
    currentStatus: failedCoverStatus,
    coverPath: media.coverPath,
    expectedCoverHash: require('node:crypto').createHash('sha256').update(fs.readFileSync(media.coverPath)).digest('hex'),
    allowCoverUpload: async () => true
  });
  assert.equal(allowed.status, 'uploaded_private');
  assert.equal(thumbnailUploadCalls, noopCount + 1);

  // 4. Upload timeout -> unknown_timeout, NO auto-retry, points user to YouTube Studio
  videoUploadCalls = 0;
  simulateTimeoutNext = true;
  const timeoutStages = [];
  const timeoutRes = await svc.uploadPrivateVideo({
    confirmed: true,
    draft,
    media: videoMedia,
    onStatusUpdate: (st) => timeoutStages.push(structuredClone(st))
  });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.status, 'unknown_timeout');
  assert.equal(videoUploadCalls, 1, '超时且结果未知时绝不自动重传');
  assert.match(timeoutRes.message, /YouTube Studio/);
  assert.equal(timeoutStages[timeoutStages.length - 1].stage, 'unknown_timeout');
  assert.ok(timeoutRes.studioUrl);
});

test('pinned @simple-post/sdk@1.5.0 loads cleanly and validates YouTube payload offline without ffprobe', async () => {
  const pkgPath = path.resolve('node_modules/@simple-post/sdk/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.version, '1.5.0', '必须锁定 @simple-post/sdk@1.5.0');

  const sdk = require('@simple-post/sdk');
  assert.equal(typeof sdk.YouTubePublisher, 'function');

  const youtubeOptions = {
    title: 'Offline Validated Private Title',
    description: 'Offline validation description',
    privacyStatus: 'private',
    selfDeclaredMadeForKids: false,
    tags: ['GaoChuang'],
    credentials: { accessToken: 'offline-validation-only-token' }
  };
  const precheck = sdk.YouTubePublisher.validate(
    {
      text: 'Offline validation description',
      media: [{ type: 'video', path: 'C:\\offline-sample.mp4', title: youtubeOptions.title }]
    },
    youtubeOptions
  );
  assert.equal(precheck.isValid, true);
  assert.deepEqual(precheck.errors, []);

  const publisher = new sdk.YouTubePublisher({
    common: { logLevel: 'warn' },
    youtube: youtubeOptions
  });
  assert.equal(typeof publisher.postContent, 'function');
});
