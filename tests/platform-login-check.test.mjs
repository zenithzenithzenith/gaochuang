import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { inspectDouyinPage } from '../dist-electron/main/adapters/douyin.js';
import { inspectWechatChannelsPage } from '../dist-electron/main/adapters/wechat-channels.js';
import { makeLoginNavigationTrace, observeLoginRequests } from '../dist-electron/main/login-navigation-trace.js';

const script = fs.readFileSync(new URL('../tools/login-probe/probe.js', import.meta.url), 'utf8');
const dy = 'https://creator.douyin.com/creator-micro/content/upload';
const wx = 'https://channels.weixin.qq.com/platform/post/create';

function page(url, text = '', accept = '', disabled = false) {
  const file = {
    tagName: 'INPUT', accept, disabled, isConnected: true, getAttribute: () => null,
    closest: () => null, matches: () => disabled
  };
  const querySelectorAll = sel => accept && (sel === '*' || sel === 'input[type=file]' ||
    sel === 'input[type="file"]' || (sel.includes('accept*=') && accept === 'video/mp4')) ? [file] : [];
  const document = { body: { innerText: text }, querySelectorAll, querySelector: sel => querySelectorAll(sel)[0] ?? null };
  const run = code => vm.runInNewContext(code, { document, location: new URL(url), window: {}, URL });
  const wc = { getURL: () => url, isDestroyed: () => false, executeJavaScript: async source => run(source) };
  return { inspect: () => (url.includes('douyin.com') ? inspectDouyinPage : inspectWechatChannelsPage)(wc), probe: () => run(script) };
}

for (const url of [dy, wx]) {
  test(new URL(url).hostname + ' requires the official editor and a usable control', async () => {
    for (const [href, accept, disabled] of [
      [new URL(url).origin + '/', 'video/mp4', false], [url, 'image/png', false],
      [url, 'video/mp4', true], [url, '', false], [url.replace('https://', 'https://other.'), 'video/mp4', false]
    ]) {
      const p = page(href, '', accept, disabled);
      assert.equal((await p.inspect()).ok, false);
      assert.notEqual(p.probe(), 'controls');
    }
    const good = page(url, '', 'video/mp4');
    assert.equal((await good.inspect()).status, 'editor_ready');
    assert.equal(good.probe(), 'controls');
  });
  test(new URL(url).hostname + ' verification and login overlay block readiness', async () => {
    for (const text of ['身份验证', '扫码登录 身份验证', '扫码登录']) {
      const p = page(url, text, 'video/mp4');
      const result = await p.inspect();
      assert.equal(result.ok, false);
      assert.equal(result.status, text.includes('身份验证') ? 'manual_verification_required' : 'login_required');
      assert.equal(p.probe(), text.includes('身份验证') ? 'verification' : 'login');
    }
  });
}

test('Douyin explicitly distinguishes a frequency notice from a verification challenge', async () => {
  for (const text of ['访问频繁', '扫码登录 访问过于频繁', '操作太频繁']) {
    const p = page(dy, text, 'video/mp4');
    const r = await p.inspect();
    assert.equal(r.status, 'access_limited');
    assert.equal(r.ok, false);
    assert.equal(p.probe(), 'limited');
  }
});

test('session network observer records popup id and coarse HTTP outcomes only', () => {
  const lines = [], handlers = {};
  const trace = makeLoginNavigationTrace(line => lines.push(JSON.parse(line)));
  const session = { webRequest: Object.fromEntries(['onCompleted', 'onBeforeRedirect', 'onErrorOccurred']
    .map(name => [name, f => { assert.equal(handlers[name], undefined); handlers[name] = f; }])) };
  observeLoginRequests(trace, 'wechat-channels', session);
  observeLoginRequests(trace, 'wechat-channels', session);
  const event = { webContentsId: 84, url: 'https://channels.weixin.qq.com/account/PRIVATE?secret=PRIVATE',
    responseHeaders: { private: ['PRIVATE'] }, resourceType: 'xhr', statusCode: 200, error: 'net::OK' };
  handlers.onCompleted(event);
  handlers.onBeforeRedirect({ ...event, statusCode: 302, redirectURL: 'PRIVATE' });
  handlers.onErrorOccurred({ ...event, statusCode: 0, error: 'net::ERR_CONNECTION_REFUSED PRIVATE' });
  assert.deepEqual(lines.map(e => [e.view, e.group, e.http, e.failure]), [
    [84,'account',200,undefined], [84,'account',302,undefined], [84,'account',undefined,'connection']
  ]);
  assert.doesNotMatch(JSON.stringify(lines), /PRIVATE|https|qq\.com|secret/i);
});
