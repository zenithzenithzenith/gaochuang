/**
 * 本地模拟微信 API：完全离线，只实现草稿桥接服务用到的 5 个端点。
 * 记录每个请求，供测试断言（不写入任何真实凭据）。
 */

import http from 'node:http';

export const FAKE_APPID = 'wx0000000000000000';
export const FAKE_APPSECRET = 'fake-appsecret-not-real-0000000000';
export const FAKE_TOKEN = 'fake-access-token-0001';

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * @param {object} [options]
 * @param {string} [options.tokenErrcode] 例如 '40164'：token 接口直接返回该 errcode
 * @param {string} [options.draftErrcode] 例如 '48001'：草稿接口返回该 errcode
 * @param {number} [options.uploadimgDelayMs] uploadimg 人为延迟，用于超时测试
 * @param {boolean} [options.readbackFail] draft/get 返回错误
 * @param {boolean} [options.readbackMismatch] draft/get 返回与提交不一致的标题/正文/封面
 * @param {{ started?: () => void, release: Promise<void> }} [options.readbackHold]
 *   命中 draft/get 时先通知 started，再等待 release；用于验证回读期间并行编辑不被覆盖
 * @param {number} [options.expiresIn]
 */
export function startFakeWechatApi(options = {}) {
  const state = {
    requests: [],
    drafts: new Map(),
    mediaCounter: 0,
    tokenCounter: 0,
    /** 记录每次 token 调用，便于验证复用 */
    tokenCalls: 0
  };
  let nextMediaId = 1;

  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const entry = {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      contentType: String(req.headers['content-type'] ?? ''),
      bodyLength: body.byteLength,
      bodyText: body.toString('utf8', 0, Math.min(body.byteLength, 4096))
    };
    state.requests.push(entry);

    const json = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    };

    if (url.pathname === '/cgi-bin/token') {
      state.tokenCalls += 1;
      if (options.tokenErrcode) {
        json(200, { errcode: Number(options.tokenErrcode), errmsg: 'invalid ip' });
        return;
      }
      if (url.searchParams.get('appid') !== FAKE_APPID || url.searchParams.get('secret') !== FAKE_APPSECRET) {
        json(200, { errcode: 40125, errmsg: 'invalid appsecret' });
        return;
      }
      json(200, { access_token: FAKE_TOKEN, expires_in: options.expiresIn ?? 7200 });
      return;
    }

    const token = url.searchParams.get('access_token');
    if (token !== FAKE_TOKEN) {
      json(200, { errcode: 40001, errmsg: 'invalid credential' });
      return;
    }

    if (url.pathname === '/cgi-bin/media/uploadimg') {
      if (options.uploadimgDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.uploadimgDelayMs));
      }
      if (options.draftErrcode) {
        json(200, { errcode: Number(options.draftErrcode), errmsg: 'no permission' });
        return;
      }
      state.mediaCounter += 1;
      json(200, { url: `https://mmbiz.qpic.cn/fake/${state.mediaCounter}`, errcode: 0, errmsg: 'ok' });
      return;
    }

    if (url.pathname === '/cgi-bin/material/add_material') {
      if (url.searchParams.get('type') !== 'image') {
        json(200, { errcode: 40004, errmsg: 'invalid media type' });
        return;
      }
      if (options.draftErrcode) {
        json(200, { errcode: Number(options.draftErrcode), errmsg: 'no permission' });
        return;
      }
      state.mediaCounter += 1;
      json(200, { media_id: `cover_media_${state.mediaCounter}`, url: 'https://mmbiz.qpic.cn/fake/cover' });
      return;
    }

    if (url.pathname === '/cgi-bin/draft/add') {
      if (options.draftErrcode) {
        json(200, { errcode: Number(options.draftErrcode), errmsg: 'no permission' });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch {
        json(400, { errcode: 47001, errmsg: 'invalid json' });
        return;
      }
      const article = payload?.articles?.[0];
      if (!article) {
        json(200, { errcode: 47001, errmsg: 'missing articles' });
        return;
      }
      const mediaId = `draft_media_${nextMediaId++}`;
      state.drafts.set(mediaId, {
        article_type: 'news',
        title: article.title,
        content: article.content,
        thumb_media_id: article.thumb_media_id,
        need_open_comment: article.need_open_comment ?? 0,
        only_fans_can_comment: article.only_fans_can_comment ?? 0
      });
      json(200, { media_id: mediaId });
      return;
    }

    if (url.pathname === '/cgi-bin/draft/update') {
      if (options.draftErrcode) {
        json(200, { errcode: Number(options.draftErrcode), errmsg: 'no permission' });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch {
        json(400, { errcode: 47001, errmsg: 'invalid json' });
        return;
      }
      if (!state.drafts.has(payload.media_id)) {
        json(200, { errcode: 40007, errmsg: 'invalid media_id' });
        return;
      }
      if (payload.index !== 0) {
        json(200, { errcode: 40114, errmsg: 'invalid index value' });
        return;
      }
      const article = payload.articles ?? {};
      state.drafts.set(payload.media_id, {
        article_type: 'news',
        title: article.title,
        content: article.content,
        thumb_media_id: article.thumb_media_id,
        need_open_comment: article.need_open_comment ?? 0,
        only_fans_can_comment: article.only_fans_can_comment ?? 0
      });
      json(200, { errcode: 0, errmsg: 'ok' });
      return;
    }

    if (url.pathname === '/cgi-bin/draft/get') {
      if (options.readbackHold) {
        options.readbackHold.started?.();
        await options.readbackHold.release;
      }
      if (options.readbackFail) {
        json(200, { errcode: -1, errmsg: 'system error' });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch {
        json(400, { errcode: 47001, errmsg: 'invalid json' });
        return;
      }
      const draft = state.drafts.get(payload.media_id);
      if (!draft) {
        json(200, { errcode: 40007, errmsg: 'invalid media_id' });
        return;
      }
      json(200, {
        news_item: [{
          ...draft,
          ...(options.readbackMismatch
            ? { title: `${draft.title}（远端改名）`, content: `<p>远端改写的正文</p>`, thumb_media_id: 'cover_other' }
            : {}),
          url: `https://mp.weixin.qq.com/s/fake-${payload.media_id}`
        }]
      });
      return;
    }

    json(404, { errcode: 404, errmsg: 'not found' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        apiBase: `http://127.0.0.1:${port}`,
        state,
        options,
        close: () => new Promise((done) => server.close(() => done())),
        getRequest: (path) => state.requests.filter((r) => r.path === path)
      });
    });
  });
}

/**
 * 生成 1x1 PNG / JPEG 的 base64（最小合法图像，避免依赖外部文件）。
 */
export const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export const TINY_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';