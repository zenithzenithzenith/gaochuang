import type { PlatformId } from './types';

export type WindowOpenRoute = 'in-card' | 'popup-window' | 'external';

export const PLATFORM_HOME_URLS: Record<PlatformId, string> = {
  xhs: 'https://creator.xiaohongshu.com/new/home',
  csdn: 'https://mp.csdn.net/mp_blog/creation/home',
  douyin: 'https://creator.douyin.com/creator-micro/content/upload',
  kuaishou: 'https://cp.kuaishou.com/article/publish/video',
  bilibili: 'https://member.bilibili.com/platform/upload/video/frame',
  youtube: 'https://studio.youtube.com/',
  'wechat-mp': 'https://mp.weixin.qq.com/',
  'wechat-channels': 'https://channels.weixin.qq.com/platform/post/create',
  devto: 'https://dev.to/dashboard',
  juejin: 'https://juejin.cn/editor/drafts/new?v=2',
  zhihu: 'https://zhuanlan.zhihu.com/write',
  tiktok: 'https://www.tiktok.com/tiktokstudio/upload'
};

export type CardBackAction =
  | { action: 'go-to-index'; index: number; url: string }
  | { action: 'navigate-home'; url: string }
  | { action: 'noop' };

const AUTH_HOST_PATTERNS = [
  /^passport\.csdn\.net$/i,
  /^passport\.kuaishou\.com$/i,
  /^sso\.douyin\.com$/i,
  /^open\.weixin\.qq\.com$/i,
  /^graph\.qq\.com$/i,
  /^api\.weibo\.com$/i,
  /^github\.com$/i,
  /^accounts\.google\.com$/i,
  /^login\./i,
  /^auth\./i
];

const AUTH_PATH_PATTERN = /(\/login\b|\/oauth\b|\/authorize\b|\/qrlogin\b|\/sso\b|\/passport\b)/i;

const CSDN_SAME_SITE_HOSTS = [
  /(^|\.)csdn\.net$/i
];

const XHS_SAME_SITE_HOSTS = [
  /(^|\.)xiaohongshu\.com$/i
];

const DOUYIN_SAME_SITE_HOSTS = [
  /(^|\.)douyin\.com$/i,
  /(^|\.)bytedance\.com$/i
];

const KUAISHOU_SAME_SITE_HOSTS = [
  /(^|\.)kuaishou\.com$/i
];

const BILIBILI_SAME_SITE_HOSTS = [
  /(^|\.)bilibili\.com$/i
];

const WECHAT_MP_SAME_SITE_HOSTS = [
  /(^|\.)weixin\.qq\.com$/i,
  /(^|\.)qq\.com$/i
];

const JUEJIN_SAME_SITE_HOSTS = [
  /(^|\.)juejin\.cn$/i
];

const ZHIHU_SAME_SITE_HOSTS = [
  /(^|\.)zhihu\.com$/i
];

const CARD_NAVIGATION_HOSTS: Partial<Record<PlatformId, RegExp[]>> = {
  xhs: XHS_SAME_SITE_HOSTS,
  csdn: CSDN_SAME_SITE_HOSTS,
  douyin: DOUYIN_SAME_SITE_HOSTS,
  kuaishou: KUAISHOU_SAME_SITE_HOSTS,
  bilibili: BILIBILI_SAME_SITE_HOSTS,
  'wechat-channels': [/(^|\.)weixin\.qq\.com$/i],
  juejin: JUEJIN_SAME_SITE_HOSTS,
  zhihu: ZHIHU_SAME_SITE_HOSTS
};

export function isAllowedPlatformCardUrl(platform: PlatformId, rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 4096) return false;

  try {
    const parsed = new URL(rawUrl);
    if (!Object.prototype.hasOwnProperty.call(CARD_NAVIGATION_HOSTS, platform)) return false;
    const allowedHosts = CARD_NAVIGATION_HOSTS[platform];
    return (
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      (parsed.port === '' || parsed.port === '443') &&
      !!allowedHosts?.some((pattern) => pattern.test(parsed.hostname))
    );
  } catch {
    return false;
  }
}

function hasExplicitPopupFeatures(features: string): boolean {
  const f = (features || '').toLowerCase();
  if (!f.trim()) return false;
  return /\b(popup|width=|height=|menubar=no|toolbar=no|dialog)\b/.test(f);
}

/**
 * Decide how a target="_blank" or window.open() request from a platform card should be handled.
 * - OAuth / login / QR / explicit popup dialogs stay in a child popup BrowserWindow sharing the same session partition.
 * - CSDN draft-box "编辑" (mp.csdn.net -> editor.csdn.net/md?articleId=...) and Xiaohongshu creator links load inside the SAME card!
 */
export function classifyWindowOpen(
  platform: PlatformId,
  rawUrl: string,
  features = ''
): WindowOpenRoute {
  if (!rawUrl || rawUrl === 'about:blank') {
    return 'popup-window';
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return 'popup-window';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'external';
  }

  const host = parsed.hostname.toLowerCase();
  const pathAndQuery = `${parsed.pathname}${parsed.search}`;

  if (AUTH_HOST_PATTERNS.some((re) => re.test(host)) || AUTH_PATH_PATTERN.test(pathAndQuery)) {
    return 'popup-window';
  }

  if (hasExplicitPopupFeatures(features)) {
    return 'popup-window';
  }

  if (platform === 'csdn') {
    if (CSDN_SAME_SITE_HOSTS.some((re) => re.test(host))) {
      return 'in-card';
    }
    return 'external';
  }

  if (platform === 'xhs') {
    if (XHS_SAME_SITE_HOSTS.some((re) => re.test(host))) {
      return 'in-card';
    }
    return 'external';
  }

  if (platform === 'douyin') {
    if (DOUYIN_SAME_SITE_HOSTS.some((re) => re.test(host))) {
      return 'in-card';
    }
    return 'external';
  }

  if (platform === 'kuaishou') {
    if (KUAISHOU_SAME_SITE_HOSTS.some((re) => re.test(host))) {
      return 'in-card';
    }
    return 'external';
  }

  if (platform === 'bilibili') {
    if (BILIBILI_SAME_SITE_HOSTS.some((re) => re.test(host))) {
      return 'in-card';
    }
    return 'external';
  }

  if (platform === 'wechat-mp' || platform === 'wechat-channels') {
    if (WECHAT_MP_SAME_SITE_HOSTS.some((re) => re.test(host))) {
      return 'in-card';
    }
    return 'external';
  }

  if (platform === 'juejin') {
    if (JUEJIN_SAME_SITE_HOSTS.some((re) => re.test(host))) {
      return 'in-card';
    }
    return 'external';
  }

  if (platform === 'zhihu') {
    if (ZHIHU_SAME_SITE_HOSTS.some((re) => re.test(host))) {
      return 'in-card';
    }
    return 'external';
  }

  return 'external';
}

export function isCsdnEditorUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return /^editor\.csdn\.net$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

function isSkippableHistoryUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl === 'about:blank') return true;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    const host = parsed.hostname.toLowerCase();
    const pathAndQuery = `${parsed.pathname}${parsed.search}`;
    return (
      AUTH_HOST_PATTERNS.some((re) => re.test(host)) ||
      AUTH_PATH_PATTERN.test(pathAndQuery)
    );
  } catch {
    return true;
  }
}

function isPlatformHomeUrl(platform: PlatformId, rawUrl: string): boolean {
  try {
    const cur = new URL(rawUrl);
    const home = new URL(PLATFORM_HOME_URLS[platform]);
    return (
      cur.origin.toLowerCase() === home.origin.toLowerCase() &&
      cur.pathname.replace(/\/+$/, '') === home.pathname.replace(/\/+$/, '')
    );
  } catch {
    return false;
  }
}

/**
 * Resolve what the card's "返回" button should do:
 * 1. Walk backward through navigation history skipping login/passport/blank redirect hops.
 * 2. If a real prior page exists, jump directly to that history entry.
 * 3. If no valid prior page exists (already at earliest step or only login hops behind),
 *    navigate directly to the platform's creator home page instead of dead-clicking.
 */
export function resolveCardBackAction(
  platform: PlatformId,
  currentUrl: string,
  historyUrls: string[],
  activeIndex: number
): CardBackAction {
  const start = Math.min(activeIndex - 1, historyUrls.length - 1);
  for (let i = start; i >= 0; i -= 1) {
    const candidate = historyUrls[i] || '';
    if (candidate === currentUrl) continue;
    if (isSkippableHistoryUrl(candidate)) continue;
    return { action: 'go-to-index', index: i, url: candidate };
  }

  if (isPlatformHomeUrl(platform, currentUrl)) {
    return { action: 'noop' };
  }

  return { action: 'navigate-home', url: PLATFORM_HOME_URLS[platform] };
}
