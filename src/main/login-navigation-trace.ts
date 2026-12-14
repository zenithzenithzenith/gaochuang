import type { WebContents } from 'electron';

type LoginPlatform = 'douyin' | 'wechat-channels';
type TraceAction = 'app-view-create' | 'app-open' | 'app-reload' | 'app-back' |
  'app-popup' | 'app-external' | 'view-closed' | 'page-start' | 'page-navigation' |
  'redirect' | 'commit' | 'in-page' | 'load-error' | 'page-status' | 'cookie-added' | 'cookie-removed' |
  'response' | 'network-error' | 'http-redirect' | 'console-error';

const knownRoutes: Record<LoginPlatform, { host: string; home: string; editor: string }> = {
  douyin: { host: 'creator.douyin.com', home: '/creator-micro/home', editor: '/creator-micro/content/upload' },
  'wechat-channels': { host: 'channels.weixin.qq.com', home: '/', editor: '/platform/post/create' }
};

export function loginDiagnosticHome(platform: string): string | undefined {
  if (!isLoginPlatform(platform)) return undefined;
  const { host, home } = knownRoutes[platform];
  return `https://${host}${home}`;
}

function isLoginPlatform(platform: string): platform is LoginPlatform {
  return platform === 'douyin' || platform === 'wechat-channels';
}

export function loginRouteClass(platform: LoginPlatform, raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return 'unknown';
    if (url.hostname === (platform === 'douyin' ? 'sso.douyin.com' : 'open.weixin.qq.com')) return 'login';
    if (url.hostname !== knownRoutes[platform].host) return 'unknown';
    const route = url.pathname.toLowerCase().replace(/\/$/, '') || '/';
    if (/(?:^|\/)(?:login|qrlogin|oauth|authorize|sso|passport)(?:[/.]|$)/.test(route)) return 'login';
    if (route === knownRoutes[platform].editor || route.startsWith(knownRoutes[platform].editor + '/')) return 'editor';
    if (route === '/' || route === knownRoutes[platform].home ||
        (platform === 'wechat-channels' && route === '/platform')) return 'backend-entry';
    return 'other-platform';
  } catch {
    return 'unknown';
  }
}

const states = new Set(['loading', 'login_required', 'editor_ready', 'unknown', 'unknown_page', 'unsupported_page']);
const phases = new Set(['scan', 'phone-confirmation', 'expired', 'access-limited', 'verification']);
const cookieCauses = new Set(['inserted', 'inserted-no-change-overwrite', 'inserted-no-value-change-overwrite', 'explicit', 'overwrite', 'expired', 'evicted', 'expired-overwrite']);

type RequestMeta = { resourceType: string; statusCode?: number; error?: string };
function classifyRequest(platform: LoginPlatform, raw: string, meta: RequestMeta) {
  let group = 'other';
  try {
    const u = new URL(raw);
    if (u.hostname === knownRoutes[platform].host) {
      group = /login|passport|oauth|qrcode|qrconnect|auth/i.test(u.pathname) ? 'auth'
        : /account|user|profile|session/i.test(u.pathname) ? 'account' : 'creator';
    } else if (loginRouteClass(platform, raw) === 'login') group = 'auth';
    else if (/(^|\.)(?:badjs|report|monitor|log|ping|beacon|trace)\./.test(u.hostname)) group = 'telemetry';
    else if (/(^|\.)(?:weixin\.qq\.com|wechat\.com|weixin\.com)$/.test(u.hostname)) group = 'wechat-service';
    else if (/(^|\.)(?:qq\.com|qpic\.cn|qlogo\.cn|gtimg\.com)$/.test(u.hostname)) group = 'tencent';
  } catch { /* Unrecognized destinations remain anonymous. */ }
  const resource = ['mainFrame', 'subFrame', 'xhr', 'script'].includes(meta.resourceType) ? meta.resourceType : 'other';
  const code = meta.statusCode;
  const error = meta.error === 'net::OK' ? undefined : meta.error;
  return {
    group, resource,
    http: code && Number.isInteger(code) && code >= 100 && code < 600 ? code : undefined,
    failure: !error ? undefined : /NAME_NOT_RESOLVED|DNS/.test(error) ? 'dns' :
      /CERT|SSL/.test(error) ? 'tls' : /TIMED_OUT/.test(error) ? 'timeout' :
      /ABORTED/.test(error) ? 'cancelled' : /BLOCKED/.test(error) ? 'blocked' :
      /CONNECTION|PROXY|TUNNEL/.test(error) ? 'connection' : 'other'
  };
}

export function makeLoginNavigationTrace(sink: (line: string) => void) {
  const started = performance.now();
  let count = 0;
  let requests = 0;
  return (platform: string, view: number, event: TraceAction, url = '', state?: string, phase?: string, verification?: boolean, cookieScope?: 'persistent' | 'session', cookieCause?: string, meta?: RequestMeta) => {
    if (!isLoginPlatform(platform) || count >= 1200) return;
    if ((meta || event === 'console-error') && ++requests > 800) return;
    count++;
    sink(JSON.stringify({
      ms: Math.round(performance.now() - started), platform, view, event,
      route: loginRouteClass(platform, url),
      ...(meta ? classifyRequest(platform, url, meta) : {}),
      state: state && states.has(state) ? state : undefined,
      phase: phase && phases.has(phase) ? phase : undefined,
      verification,
      cookieScope,
      cookieCause: cookieCause && cookieCauses.has(cookieCause) ? cookieCause : undefined
    }) + '\n');
  };
}

export type LoginNavigationTrace = ReturnType<typeof makeLoginNavigationTrace>;

// One passive observer per isolated partition, including child windows. Electron
// only supports one listener per webRequest event. No headers, body or raw URLs in the sink.
const observed = new WeakSet<Electron.Session>();
export function observeLoginRequests(trace: LoginNavigationTrace, platform: string, session: Electron.Session) {
  if (!isLoginPlatform(platform) || observed.has(session)) return;
  observed.add(session);
  const record = (event: 'response' | 'http-redirect' | 'network-error',
    d: RequestMeta & { webContentsId?: number; url: string }) => {
    if (!d.url.startsWith('https:') || !['mainFrame', 'subFrame', 'xhr', 'script'].includes(d.resourceType)) return;
    if (d.resourceType === 'script' && event === 'response' && (d.statusCode ?? 0) < 400) return;
    const meta = { resourceType: d.resourceType, statusCode: d.statusCode, error: event === 'network-error' ? d.error : undefined };
    trace(platform, d.webContentsId ?? 0, event, d.url, undefined, undefined, undefined, undefined, undefined, meta);
  };
  session.webRequest.onCompleted(d => record('response', d));
  session.webRequest.onBeforeRedirect(d => record('http-redirect', d));
  session.webRequest.onErrorOccurred(d => record('network-error', d));
}

// Listen only on the isolated platform session. We deliberately never read cookie names or values.
export function observeLoginSession(trace: LoginNavigationTrace, platform: string, wc: WebContents) {
  if (!isLoginPlatform(platform)) return;
  const cookies = wc.session.cookies;
  observeLoginRequests(trace, platform, wc.session);
  const id = wc.id;
  const suffixes = platform === 'douyin' ? ['douyin.com', 'bytedance.com'] : ['weixin.qq.com', 'qq.com'];
  const onChanged = (_event: Electron.Event, metadata: Electron.Cookie, cause: string, removed: boolean) => {
    const domain = metadata.domain?.replace(/^\./, '').toLowerCase();
    if (!domain || !suffixes.some(suffix => domain === suffix || domain.endsWith('.' + suffix))) return;
    trace(platform, id, removed ? 'cookie-removed' : 'cookie-added', '', undefined, undefined, undefined,
      metadata.session ? 'session' : 'persistent', cause);
  };
  cookies.on('changed', onChanged);
  wc.once('destroyed', () => cookies.removeListener('changed', onChanged));
}

export function observeLoginNavigation(trace: LoginNavigationTrace, platform: string, wc: WebContents) {
  if (!isLoginPlatform(platform)) return;
  const id = wc.id;
  wc.on('console-message', event => {
    if (event.level === 'error') trace(platform, id, 'console-error', wc.getURL());
  });
  wc.on('did-start-navigation', (_event, url, _inPlace, mainFrame) => {
    if (mainFrame) trace(platform, id, 'page-start', url);
  });
  wc.on('will-navigate', (_event, url, _inPlace, mainFrame) => {
    if (mainFrame) trace(platform, id, 'page-navigation', url);
  });
  wc.on('did-redirect-navigation', (_event, url, _inPlace, mainFrame) => {
    if (mainFrame) trace(platform, id, 'redirect', url);
  });
  wc.on('did-navigate', (_event, url) => trace(platform, id, 'commit', url));
  wc.on('did-navigate-in-page', (_event, url, mainFrame) => {
    if (mainFrame) trace(platform, id, 'in-page', url);
  });
  wc.on('did-fail-load', (_event, _code, _description, url, mainFrame) => {
    if (mainFrame) trace(platform, id, 'load-error', url);
  });
  wc.once('destroyed', () => trace(platform, id, 'view-closed'));
}
