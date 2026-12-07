import http from 'node:http';

function readBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function startFakeTikTokApi(initialOptions = {}) {
  const options = {
    expectedClientKey: 'fake_tt_client_key',
    expectedClientSecret: 'fake_tt_client_secret',
    forceTokenExpiredOnce: false,
    force416OnceOnChunkIndex: -1,
    delayChunkIndex: -1,
    delayChunkMs: 0,
    statusSequence: null,
    ...initialOptions
  };

  let tokenSeq = 0;
  let publishSeq = 0;
  let activeAccessToken = null;
  let activeRefreshToken = null;

  const state = {
    oauthTokenCalls: [],
    initCalls: [],
    uploadChunks: [],
    statusCalls: [],
    uploads: new Map(),
    directPublishCalls: 0
  };

  let statusPollIdx = 0;

  const server = http.createServer(async (req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsed.pathname;

    const sendJson = (status, payload, extraHeaders = {}) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        Connection: 'close',
        ...extraHeaders
      });
      res.end(JSON.stringify(payload));
    };

    try {
      if (req.method === 'POST' && pathname === '/v2/oauth/token/') {
        const raw = (await readBuffer(req)).toString('utf8');
        const params = new URLSearchParams(raw);
        const grantType = params.get('grant_type');
        const clientKey = params.get('client_key');
        const clientSecret = params.get('client_secret');
        const codeVerifier = params.get('code_verifier');
        state.oauthTokenCalls.push({
          grantType,
          clientKey,
          hasClientSecret: Boolean(clientSecret),
          code: params.get('code'),
          codeVerifier,
          refreshToken: params.get('refresh_token')
        });

        if (clientKey !== options.expectedClientKey || clientSecret !== options.expectedClientSecret) {
          sendJson(401, { error: 'invalid_client', error_description: 'client credentials mismatch' });
          return;
        }
        if (grantType === 'authorization_code') {
          if (!params.get('code') || !codeVerifier) {
            sendJson(400, { error: 'invalid_grant', error_description: 'missing code or code_verifier' });
            return;
          }
          tokenSeq += 1;
          activeAccessToken = `tt_access_token_${tokenSeq}`;
          activeRefreshToken = `tt_refresh_token_${tokenSeq}`;
          sendJson(200, {
            open_id: 'tt_open_id_demo_001',
            scope: 'user.info.basic,video.upload',
            access_token: activeAccessToken,
            expires_in: 86400,
            refresh_token: activeRefreshToken,
            refresh_expires_in: 31536000,
            token_type: 'Bearer'
          });
          return;
        }
        if (grantType === 'refresh_token') {
          if (!activeRefreshToken || params.get('refresh_token') !== activeRefreshToken) {
            sendJson(401, { error: 'invalid_grant', error_description: 'refresh token mismatch' });
            return;
          }
          tokenSeq += 1;
          activeAccessToken = `tt_access_token_${tokenSeq}`;
          activeRefreshToken = `tt_refresh_token_${tokenSeq}`;
          sendJson(200, {
            open_id: 'tt_open_id_demo_001',
            scope: 'user.info.basic,video.upload',
            access_token: activeAccessToken,
            expires_in: 86400,
            refresh_token: activeRefreshToken,
            token_type: 'Bearer'
          });
          return;
        }
        sendJson(400, { error: 'unsupported_grant_type' });
        return;
      }

      if (req.method === 'POST' && pathname === '/v2/post/publish/video/init/') {
        state.directPublishCalls += 1;
        sendJson(403, {
          error: { code: 'scope_not_authorized', message: 'Direct publish endpoint must never be called' }
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/v2/post/publish/inbox/video/init/') {
        const auth = String(req.headers.authorization || '');
        if (!activeAccessToken || auth !== `Bearer ${activeAccessToken}`) {
          sendJson(401, { error: { code: 'access_token_invalid', message: 'invalid access token' } });
          return;
        }
        if (options.forceTokenExpiredOnce) {
          options.forceTokenExpiredOnce = false;
          // TikTok often returns HTTP 200 with error.code = access_token_invalid!
          sendJson(200, { error: { code: 'access_token_invalid', message: 'simulated expired access token' } });
          return;
        }
        const raw = (await readBuffer(req)).toString('utf8');
        const body = JSON.parse(raw || '{}');
        const src = body.source_info || {};
        publishSeq += 1;
        const publishId = `v_inbox_file~v2.fake_${publishSeq}`;
        const port = server.address().port;
        const uploadUrl = `http://127.0.0.1:${port}/upload/${encodeURIComponent(publishId)}`;
        const entry = {
          publishId,
          videoSize: Number(src.video_size),
          chunkSize: Number(src.chunk_size),
          totalChunkCount: Number(src.total_chunk_count),
          receivedBytes: 0,
          chunks: [],
          buffer: Buffer.alloc(Number(src.video_size)),
          complete: false
        };
        state.uploads.set(publishId, entry);
        state.initCalls.push({ publishId, sourceInfo: src, tokenUsed: activeAccessToken });
        sendJson(200, {
          data: { publish_id: publishId, upload_url: uploadUrl },
          error: { code: 'ok', message: '', log_id: `log_${publishSeq}` }
        });
        return;
      }

      if (req.method === 'PUT' && pathname.startsWith('/upload/')) {
        const publishId = decodeURIComponent(pathname.slice('/upload/'.length));
        const entry = state.uploads.get(publishId);
        if (!entry) {
          sendJson(404, { error: 'unknown upload task' });
          return;
        }
        const range = String(req.headers['content-range'] || '');
        const match = range.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
        if (!match) {
          sendJson(400, { error: 'missing or invalid Content-Range' });
          return;
        }
        const start = Number(match[1]);
        const end = Number(match[2]);
        const total = Number(match[3]);
        const bodyBuf = await readBuffer(req);
        const chunkIdx = entry.chunks.length;

        if (options.delayChunkIndex >= 0 && chunkIdx === options.delayChunkIndex && options.delayChunkMs > 0) {
          options.delayChunkIndex = -1;
          await new Promise((r) => setTimeout(r, options.delayChunkMs));
        }

        if (options.force416OnceOnChunkIndex >= 0 && chunkIdx === options.force416OnceOnChunkIndex) {
          options.force416OnceOnChunkIndex = -1;
          res.writeHead(416, {
            'Content-Range': `bytes */${entry.receivedBytes}`,
            Connection: 'close'
          });
          res.end();
          return;
        }

        if (start !== entry.receivedBytes || total !== entry.videoSize || bodyBuf.byteLength !== end - start + 1) {
          res.writeHead(416, {
            'Content-Range': `bytes */${entry.receivedBytes}`,
            Connection: 'close'
          });
          res.end();
          return;
        }

        bodyBuf.copy(entry.buffer, start);
        entry.receivedBytes = end + 1;
        entry.chunks.push({ start, end, length: bodyBuf.byteLength, contentType: req.headers['content-type'] });
        state.uploadChunks.push({ publishId, start, end, total, length: bodyBuf.byteLength });

        const done = entry.receivedBytes >= entry.videoSize;
        if (done) entry.complete = true;
        res.writeHead(done ? 201 : 206, {
          'Content-Range': `bytes 0-${entry.receivedBytes - 1}/${entry.videoSize}`,
          Connection: 'close'
        });
        res.end();
        return;
      }

      if (req.method === 'POST' && pathname === '/v2/post/publish/status/fetch/') {
        const auth = String(req.headers.authorization || '');
        if (!activeAccessToken || auth !== `Bearer ${activeAccessToken}`) {
          sendJson(401, { error: { code: 'access_token_invalid', message: 'invalid access token' } });
          return;
        }
        const raw = (await readBuffer(req)).toString('utf8');
        const body = JSON.parse(raw || '{}');
        const publishId = String(body.publish_id || '');
        const entry = state.uploads.get(publishId);
        state.statusCalls.push({ publishId, tokenUsed: activeAccessToken });
        if (!entry) {
          sendJson(200, {
            data: { status: 'FAILED', fail_reason: 'publish_id_not_found' },
            error: { code: 'ok', message: '' }
          });
          return;
        }

        let status = entry.complete ? 'SEND_TO_USER_INBOX' : 'PROCESSING_UPLOAD';
        let failReason = '';
        if (Array.isArray(options.statusSequence) && options.statusSequence.length > 0) {
          const item = options.statusSequence[Math.min(statusPollIdx, options.statusSequence.length - 1)];
          statusPollIdx += 1;
          if (typeof item === 'string') {
            status = item;
          } else if (item && typeof item === 'object') {
            status = item.status;
            failReason = item.failReason || '';
          }
        }

        sendJson(200, {
          data: {
            status,
            ...(failReason ? { fail_reason: failReason } : {}),
            uploaded_bytes: entry.receivedBytes
          },
          error: { code: 'ok', message: '' }
        });
        return;
      }

      sendJson(404, { error: { code: 'not_found', message: pathname } });
    } catch (err) {
      sendJson(500, { error: { code: 'internal_error', message: err instanceof Error ? err.message : String(err) } });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const port = server.address().port;
  return {
    apiBase: `http://127.0.0.1:${port}`,
    port,
    options,
    state,
    resetStatusPoll() {
      statusPollIdx = 0;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
