import { createTikTokBridgeServer, createTikTokBridgeService } from './bridge.mjs';

const host = process.env.TIKTOK_BRIDGE_HOST || process.env.HOST || '127.0.0.1';
const port = Number(process.env.TIKTOK_BRIDGE_PORT || process.env.PORT || 8790);
const accessToken = process.env.TIKTOK_BRIDGE_TOKEN || '';
const clientKey = process.env.TIKTOK_CLIENT_KEY || '';
const clientSecret = process.env.TIKTOK_CLIENT_SECRET || '';
const redirectUri = process.env.TIKTOK_REDIRECT_URI || 'http://127.0.0.1:8791/callback/';
const apiBase = process.env.TIKTOK_API_BASE || undefined;
const authorizeUrl = process.env.TIKTOK_AUTHORIZE_URL || undefined;
const tokenFilePath = process.env.TIKTOK_TOKEN_FILE || null;

const service = createTikTokBridgeService({
  clientKey,
  clientSecret,
  redirectUri,
  apiBase,
  authorizeUrl,
  tokenFilePath
});

const server = createTikTokBridgeServer({
  service,
  accessToken,
  log: (level, event, fields) => {
    console.log(new Date().toISOString(), level, event, JSON.stringify(fields || {}));
  }
});

server.listen(port, host, () => {
  console.log(`[tiktok-upload-bridge] listening on http://${host}:${port} (inbox video.upload only)`);
});
