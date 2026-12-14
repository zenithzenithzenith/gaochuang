// Return a fixed state only. Never return page content or credentials to the host.
(() => {
  const dy = location.origin === 'https://creator.douyin.com';
  if (!dy && location.origin !== 'https://channels.weixin.qq.com') return 'other';
  const roots = new Set([document]);
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.add(el.shadowRoot);
      if (el.tagName === 'IFRAME' && el.contentDocument) roots.add(el.contentDocument);
    }
  }
  const all = sel => [...roots].flatMap(root => [...root.querySelectorAll(sel)]);
  const visible = el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 &&
    getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0';
  const usable = el => !el.matches(':disabled') && !el.readOnly && !el.closest('[inert],[aria-disabled="true"]');
  const text = [...roots].map(root => (root.body || root.host)?.innerText || '').join('\n');
  if (/访问(?:过于|太)?频繁|操作(?:过于|太)?频繁/.test(text)) return 'limited';
  if (/身份验证|安全验证|实名验证|请拖动滑块|为确保是本人操作/.test(text)) return 'verification';
  if (/\/login(?:\.html|\/|$)/.test(location.pathname) ||
      /登录视频号助手|微信扫码登录|扫码登录|验证码登录|密码登录|手机号登录|创作者登录|立即登录/.test(text) ||
      all('iframe[src*="login-for-iframe"],iframe[src*="open.weixin.qq.com/connect/qrconnect"]').some(visible)) return 'login';
  const route = dy ? /^\/creator-micro\/content\/(?:upload|publish|edit)(?:\/|$)/ :
    /^\/platform\/post\/(?:create|edit|draft)(?:\/|$)/;
  if (!route.test(location.pathname)) return 'entry';
  if (/页面初始化中/.test(text)) return 'pending';
  const upload = all('input[type=file]').some(el => usable(el) && /video|\.mp4/i.test(el.accept));
  const edit = all('textarea[placeholder*="简介"],textarea[placeholder*="描述"],.input-editor,[contenteditable=true]')
    .some(el => usable(el) && visible(el) && (el.isContentEditable || el.tagName === 'TEXTAREA') &&
      !/chatInput/i.test(el.className));
  return upload || edit ? 'controls' : 'pending';
})()
