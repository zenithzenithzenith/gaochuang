/**
 * 独立启动入口：仅依赖 Node 内置模块。
 *
 *   WECHAT_MP_APPID=... WECHAT_MP_APPSECRET=... WECHAT_DRAFT_BRIDGE_TOKEN=... \
 *   node tools/wechat-draft-bridge/src/index.mjs
 */

import { loadConfig, logEvent } from './config.mjs';
import { WechatApi } from './wechat-api.mjs';
import { createDraftService } from './draft-service.mjs';
import { createDraftBridgeServer } from './server.mjs';

/** @param {Record<string, string | undefined>} [env] */
export function createBridge({ env = process.env, fetchImpl } = {}) {
  const config = loadConfig(env);
  const api = new WechatApi({
    appId: config.appId,
    appSecret: config.appSecret,
    apiBase: config.apiBase,
    timeoutMs: config.timeoutMs,
    fetchImpl
  });
  const service = createDraftService({ api, log: logEvent });
  const server = createDraftBridgeServer({
    service,
    accessToken: config.accessToken,
    maxBodyBytes: config.maxBodyBytes,
    log: logEvent
  });
  return { config, api, service, server };
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href;

if (isMain) {
  try {
    const { config, server } = createBridge();
    server.listen(config.port, config.host, () => {
      logEvent('info', 'bridge.listening', {
        host: config.host,
        port: config.port,
        apiBase: config.apiBase
      });
    });
    const shutdown = (signal) => {
      logEvent('info', 'bridge.shutdown', { signal });
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    logEvent('error', 'bridge.start_failed', { code: error?.code ?? 'UNKNOWN', message: error?.message });
    process.exitCode = 1;
  }
}