import assert from 'node:assert/strict';
import test from 'node:test';
import traceModule from '../dist-electron/main/login-navigation-trace.js';

const { loginDiagnosticHome, loginRouteClass, makeLoginNavigationTrace } = traceModule;

test('login comparison uses official home entries, not publishing pages', () => {
  assert.equal(loginDiagnosticHome('douyin'), 'https://creator.douyin.com/creator-micro/home');
  assert.equal(loginDiagnosticHome('wechat-channels'), 'https://channels.weixin.qq.com/');
  assert.equal(loginDiagnosticHome('wechat-mp'), undefined);
  assert.equal(loginRouteClass('douyin', 'https://creator.douyin.com/creator-micro/content/upload?a=private'), 'editor');
  assert.equal(loginRouteClass('wechat-channels', 'https://channels.weixin.qq.com/platform'), 'backend-entry');
  assert.equal(loginRouteClass('wechat-channels', 'https://channels.weixin.qq.com/login.html'), 'login');
  assert.equal(loginRouteClass('douyin', 'https://sso.douyin.com/authorize'), 'login');
  assert.equal(loginRouteClass('douyin', 'https://creator.douyin.com.example.com/login'), 'unknown');
});

test('diagnostic sink emits only allowlisted route, status and phase values', () => {
  const lines = [];
  const trace = makeLoginNavigationTrace(line => lines.push(line));
  trace('xhs', 2, 'app-open', 'https://example.com');
  trace('douyin', 5, 'page-status', 'https://creator.douyin.com/creator-micro/home?token=secret-marker#secret-marker', 'secret-marker', 'secret-marker', true);
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /secret-marker|https|creator\.douyin\.com/);
  const { ms, ...entry } = JSON.parse(lines[0]);
  assert.ok(ms >= 0);
  assert.deepEqual(entry, { platform: 'douyin', view: 5, event: 'page-status', route: 'backend-entry', verification: true });
});
