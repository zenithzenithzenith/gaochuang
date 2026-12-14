import fs from 'node:fs';
import type { WebContents, WebFrameMain } from 'electron';
import { BILIBILI_ARTICLE_URL, composeKuaishouCaption, type AdapterResult, type ImageAsset, type PlatformDraft } from '../../shared/types';
import { attachFileToInput, pause } from './video-web-common';

type Platform = 'kuaishou' | 'bilibili';
const LABELS: Record<Platform, string[]> = {
  kuaishou: ['上传图文', '图文投稿'],
  bilibili: ['专栏投稿', '图文投稿']
};
const ROUTE = { kuaishou: '图文', bilibili: '专栏' } as const;

function officialHost(platform: Platform, url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' &&
      (platform === 'kuaishou' ? parsed.hostname === 'cp.kuaishou.com' : parsed.hostname === 'member.bilibili.com');
  } catch { return false; }
}

/** Only a visible, exact editor-type tab may be activated. Never a final submission control. */
async function photoPage(wc: WebContents | WebFrameMain, platform: Platform, op: 'inspect' | 'open' | 'apply', draft?: PlatformDraft) {
  const payload = JSON.stringify({ platform, labels: LABELS[platform], op, title: draft?.title.trim() ?? '',
    text: platform === 'kuaishou' && draft ? composeKuaishouCaption(draft.title, draft.body) : draft?.body.trim() ?? '',
    body: draft?.body.trim() ?? '' });
  return await wc.executeJavaScript(`(() => {
    const p = ${payload};
    if (location.protocol !== 'https:' || location.hostname !== (p.platform === 'kuaishou' ? 'cp.kuaishou.com' : 'member.bilibili.com')) return { login: true };
    const visible = e => !!e && !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
    const compact = text => String(text || '').replace(/\\s+/g,'').trim();
    const clean = text => String(text || '').replace(/\\r\\n/g,'\\n').trim();
    const login = /\\/(login|signin)(?:[/?#]|$)/i.test(location.href) ||
      /请先登录|扫码登录|手机号登录|密码登录|安全验证/.test(document.body?.innerText || '');
    const tabs = [...document.querySelectorAll('[role="tab"], button, a, [role="button"], [class*="tab"], [class*="Tab"]')];
    const tab = tabs.find(e => visible(e) && p.labels.includes(compact(e.innerText))) || null;
    const tabParent = tab?.closest('[role="tab"],[class*="tab"],[class*="Tab"]') || tab;
    const active = [tab, tabParent, tabParent?.parentElement].some(e =>
      e && (e.getAttribute('aria-selected') === 'true' || e.getAttribute('aria-current') === 'page' ||
        e.getAttribute('data-state') === 'active' || /(?:^|[\\s_-])(?:active|selected|current|checked)(?:$|[\\s_-])/i.test(String(e.className))));
    const path = (location.pathname + location.search).toLowerCase();
    const imageInput = [...document.querySelectorAll('input[type="file"][accept]')].find(e =>
      /image|\\.(?:jpe?g|png|webp)/i.test(e.accept) && !/video|\\.mp4/i.test(e.accept)) || null;
    const bodyText = document.body?.innerText || '';
    const verification = p.platform === 'kuaishou' && [...document.querySelectorAll('iframe[src]')].some(frame => {
      try {
        const url = new URL(frame.src, location.href);
        const rect = frame.getBoundingClientRect();
        return url.origin === 'https://passport.kuaishou.com' && url.pathname === '/pc/identity/qrcode' &&
          rect.width > 0 && rect.height > 0 && visible(frame);
      } catch { return false; }
    });
    const photoClue = !!imageInput && /上传图片|添加图片|图文作品|图文描述|图片上传/.test(bodyText);
    const mode = p.platform === 'kuaishou' ? active || /photo|image|picture|graphic/.test(path) || photoClue :
      location.pathname === '/york/read-editor' || active || /\\/upload\\/(?:text|article)(?:[/?#]|$)/.test(path);
    if (p.op === 'open') {
      if (!login && !verification && !mode && tab && !tab.disabled && tab.getAttribute('aria-disabled') !== 'true') {
        tab.click();
        return { switched:true };
      }
      return { switched:false, mode, login, verification };
    }
    const writable = e => visible(e) && !e.readOnly && !e.disabled &&
      e.getAttribute('aria-readonly') !== 'true' && ('value' in e || e.isContentEditable);
    const first = (selectors, ok = writable) => selectors.flatMap(s => [...document.querySelectorAll(s)]).find(ok) || null;
    const title = first(['textarea.title-input__inner','input[placeholder*="标题"]','textarea[placeholder*="标题"]',
      '[contenteditable][data-placeholder*="标题"]']);
    const editor = 'textarea,[contenteditable]:not([contenteditable="false"])';
    const isCaption = e => e !== title && writable(e) && !e.closest('aside,header,nav,[role="dialog"]') &&
      !e.parentElement?.closest('[contenteditable]:not([contenteditable="false"])') &&
      !/标题|评论|搜索|话题|私信/.test([e.getAttribute('placeholder'),e.getAttribute('data-placeholder'),e.getAttribute('aria-label')].join(' '));
    const unique = root => {
      const fields = [...root.querySelectorAll(editor)].filter(isCaption);
      return fields.length === 1 ? fields[0] : null;
    };
    const captionByLabel = () => {
      for (const label of [...document.querySelectorAll('label,span,div')]) {
        if (!visible(label) || label.childElementCount || !/^(描述|作品描述|图文描述|添加描述|正文|配文)[：:]?$/.test(compact(label.innerText))) continue;
        if (label.control && isCaption(label.control)) return label.control;
        for (const group of [label.nextElementSibling,label.parentElement,label.parentElement?.parentElement]) {
          if (!group || group === document.body) continue;
          if (group.matches(editor) && isCaption(group)) return group;
          const field = unique(group);
          if (field) return field;
        }
      }
      return null;
    };
    const body = p.platform === 'bilibili'
      ? first(['.tiptap[contenteditable]','.ProseMirror[contenteditable]','textarea[placeholder*="正文"]','[contenteditable][data-placeholder*="正文"]'])
      : mode ? first(['textarea[placeholder*="图文"]','textarea[placeholder*="描述"]','textarea[placeholder*="正文"]',
        '[contenteditable][data-placeholder*="描述"]','[contenteditable][aria-label*="描述"]','[data-gc-kuaishou-desc="true"]'],
        isCaption) || captionByLabel() || unique(document) : null;
    const logicalParagraphs = e => {
      const blocks = [...e.childNodes].filter(n => (n.nodeType !== 3 || n.textContent.trim()) && !(n.nodeType === 1 && (n.matches('figure,.eva3-enhanced-image-wrapper,[data-type="image"],[data-type="imageBlock"]') || (n.querySelector('img') && !n.textContent.trim()))));
      if (!blocks.length || !blocks.every(n => n.nodeType === 1 && /^(P|DIV)$/.test(n.tagName))) return null;
      const inline = n => {
        if (n.nodeType === 3) return n.nodeValue;
        if (n.nodeType !== 1) return '';
        if (n.tagName === 'BR') return n.classList.contains('ProseMirror-trailingBreak') ? '' : '\\n';
        if (!/^(SPAN|STRONG|B|EM|I|U|S|DEL|CODE|A|MARK|SUB|SUP)$/.test(n.tagName)) return null;
        const parts = [...n.childNodes].map(inline);
        return parts.includes(null) ? null : parts.join('');
      };
      const rows = blocks.map(block => {
        if (block.childNodes.length === 1 && block.firstChild.nodeName === 'BR') return '';
        const parts = [...block.childNodes].map(inline);
        return parts.includes(null) ? null : parts.join('');
      });
      return rows.includes(null) ? null : rows.join('\\n');
    };
    const hasRichMedia = e => Boolean(e?.querySelector('img,video,audio,iframe,figure,table,hr,svg'));
    const contents = e => {
      if (!e) return '';
      if ('value' in e) return clean(e.value);
      const logical = p.platform === 'bilibili' && e === body ? logicalParagraphs(e) : null;
      return clean(logical ?? e.innerText ?? e.textContent).replace(/\\u00a0/g,' ');
    };
    const getLimit = e => {
      if (!e) return 0;
      const attribute = Number(e.getAttribute('maxlength') || e.getAttribute('data-maxlength'));
      if (attribute > 0) return attribute;
      const counter = e.parentElement?.parentElement?.innerText?.match(/\\b\\d{1,5}\\s*[/／]\\s*(\\d{2,5})\\b/);
      return counter ? Number(counter[1]) : 0;
    };
    const wantedTitle = title && title !== body ? p.title : '';
    const wantedBody = p.platform === 'kuaishou' && !wantedTitle ? p.text : p.body;
    const existing = Boolean(contents(title) || contents(body));
    const textMatches = () => contents(body) === clean(wantedBody).replace(/\\u00a0/g,' ') && (!wantedTitle || contents(title) === clean(wantedTitle));
    const bodyMatches = () => textMatches() && !hasRichMedia(body);
    const exact = Boolean(body && bodyMatches() && (!wantedTitle || contents(title) === clean(wantedTitle)));
    const editorReady = !!body && (p.platform === 'kuaishou' || Boolean(title));
    const imageCount = body?.querySelectorAll('img').length || 0;
    if (imageInput && mode) imageInput.setAttribute('data-gc-photo-file', 'true');

    if (p.op === 'apply') {
      if (!mode || login || verification || !editorReady || hasRichMedia(body) || (existing && !exact)) return { ok:false, existing, login };
      const bodyLimit = getLimit(body), titleLimit = getLimit(title);
      const exceeds = (v, l) => l && (Array.from(v).length > l || v.length > l);
      if (exceeds(wantedBody, bodyLimit) || exceeds(wantedTitle, titleLimit)) return { ok:false, limit: exceeds(wantedTitle, titleLimit) ? titleLimit : bodyLimit };
      const fill = (e,v) => {
        if (!e || contents(e) === clean(v)) return;
        if ('value' in e) {
          const native = Object.getOwnPropertyDescriptor(e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,'value');
          native.set.call(e,v);
        } else {
          e.focus();
          const range = document.createRange(); range.selectNodeContents(e);
          const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
          if (p.platform === 'bilibili' && e.matches('.tiptap, .ProseMirror') && v.includes('\\n')) {
            const escape = str => str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
            const html = v.split('\\n').map(line => '<p>' + (escape(line) || '<br>') + '</p>').join('');
            const data = new DataTransfer();
            data.setData('text/plain',v);
            data.setData('text/html','<div data-pm-slice="0 0 []">' + html + '</div>');
            const handled = !e.dispatchEvent(new ClipboardEvent('paste',{ bubbles:true, cancelable:true, clipboardData:data }));
            if (!handled && !contents(e)) document.execCommand('insertHTML',false,html);
          } else {
            document.execCommand('insertText',false,v);
          }
        }
        e.dispatchEvent(new Event('input',{ bubbles:true }));
        e.dispatchEvent(new Event('change',{ bubbles:true }));
      };
      if (wantedTitle) fill(title,wantedTitle);
      fill(body,wantedBody);
      return { ok:true, exact:bodyMatches() && (!wantedTitle || contents(title)===clean(wantedTitle)) };
    }
    return { mode, login, verification, editorReady, exact, existing, imageCount, textMatches:textMatches(),
      loadedImages:body ? [...body.querySelectorAll('img')].filter(img=>img.complete && img.naturalWidth>0).length : 0, hasImageInput:!!imageInput,
      photoFailed:/图片上传失败|上传失败|图片格式不支持|图片尺寸不符合|图片大小超出|图片大小不能超过/.test(bodyText),
      photoUploading:/图片上传中|正在上传|上传进度/.test(bodyText),
      photoCropping:/裁剪图片|图片裁剪|调整图片/.test(bodyText) && [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],[class*="modal"]')].some(visible),
      multiple:imageInput?.multiple === true, hasVideo:/正在上传视频|更换视频|重新上传视频/.test(bodyText) ||
        [...document.querySelectorAll('video')].some(visible), limit:getLimit(body) };
  })()`, true) as { switched?:boolean; mode?:boolean; login?:boolean; verification?:boolean; editorReady?:boolean; exact?:boolean; existing?:boolean;
    imageCount?:number; loadedImages?:number; textMatches?:boolean; hasImageInput?:boolean; multiple?:boolean; hasVideo?:boolean; limit?:number; ok?:boolean; photoFailed?:boolean; photoUploading?:boolean; photoCropping?:boolean };
}

async function addBilibiliImages(frame: WebContents | WebFrameMain, paths: string[]) {
  for (const path of paths) {
    const suffix = path.split('.').at(-1)?.toLowerCase();
    const mime = suffix === 'png' ? 'image/png' : suffix === 'gif' ? 'image/gif' : suffix === 'webp' ? 'image/webp' : 'image/jpeg';
    const data = fs.readFileSync(path).toString('base64');
    const handled = await frame.executeJavaScript(`((photo,mime) => {
      if (location.origin !== 'https://member.bilibili.com' || location.pathname !== '/york/read-editor') return false;
      const editor = document.querySelector('.tiptap[contenteditable=true],.ProseMirror[contenteditable=true]');
      if (!editor?.getClientRects().length) return false;
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);range.collapse(false);
      const selection = window.getSelection();
      if (!selection) return false;
      selection.removeAllRanges();selection.addRange(range);
      const bytes = Uint8Array.from(atob(photo), c => c.charCodeAt(0));
      const clip = new DataTransfer();
      clip.items.add(new File([bytes], '稿窗配图.' + mime.split('/')[1], {type:mime}));
      return !editor.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:clip}));
    })(...__GC_PHOTO_ARGS__)`.replace('__GC_PHOTO_ARGS__', () => JSON.stringify([data,mime])), true).catch(() => false);
    if (handled !== true) return false;
    await pause(350);
  }
  return true;
}

export async function fillSocialArticleDraft(
  wc: WebContents, platform: Platform, draft: PlatformDraft, images: ImageAsset[]
): Promise<AdapterResult> {
  const fail = (status: string, message: string): AdapterResult => ({ ok:false, platform, status, message });
  const ready = () => !wc.isDestroyed() && officialHost(platform,wc.getURL());
  if (!ready()) return fail('editor_not_ready', `官方${ROUTE[platform]}页面未就绪；请先在卡片内登录，稿件仍在本地。`);
  if (!draft.body.trim()) return fail('invalid_draft', '正文为空，未写入。');
  const biliFrame = (expected: '/york/read-draft' | '/york/read-editor') => {
    if (platform !== 'bilibili' || wc.isDestroyed()) return undefined;
    return wc.mainFrame?.framesInSubtree.find(frame => {
      try {
        const url = new URL(frame.url);
        return url.origin === 'https://member.bilibili.com' && url.pathname === expected;
      } catch {
        return false;
      }
    });
  };
  const editorTarget = () => biliFrame('/york/read-editor') ?? wc;
  const inspect = () => photoPage(editorTarget(), platform, 'inspect', draft);
  const verificationRequired = () => fail('verification_required','快手要求扫码身份验证。请在右侧卡片完成验证，再点写入。本地稿件已保留。');
  let page = await inspect();
  if (page.verification) return verificationRequired();
  if (page.login) return fail('login_required','页面要求登录或安全验证，请在工作卡片内手动完成。');
  if (!page.mode) {
    if (page.existing || page.hasVideo || page.imageCount) return fail('existing_content','当前页已有草稿或媒体，未切换编辑类型。');
    let nav = await photoPage(wc,platform,'open',draft).catch(() => ({ switched: false, mode: false, login: false, verification: false }));
    if (platform === 'kuaishou' && !nav.switched && !nav.mode && !nav.login && !nav.verification) {
      const navExpires = Date.now() + 5500;
      do {
        await pause(220);
        if (!ready()) break;
        nav = await photoPage(wc,platform,'open',draft).catch(() => ({ switched: false, mode: false, login: false, verification: false }));
        if (nav.switched || nav.mode || nav.login || nav.verification) break;
      } while (Date.now() < navExpires);
    }
    if (nav.verification) return verificationRequired();
    if (nav.login) return fail('login_required', '平台要求登录或安全验证，未写入。');
    if (!nav.mode && !nav.switched && platform === 'bilibili') {
      await wc.loadURL(BILIBILI_ARTICLE_URL);
    } else if (!nav.mode && !nav.switched) {
      return fail('editor_not_ready','快手没有显示可用的「上传图文」入口，未转入视频；本地正文仍在。');
    }
    for (let i=0;i<14;i++) {
      await pause(180);
      if (!ready()) continue;
      page = await inspect().catch(() => ({ mode: false, login: false, editorReady: false }));
      if (page.mode || page.login || page.verification) break;
    }
  }
  if (page.verification) return verificationRequired();
  if (!ready() || page.login) return fail('login_required','图文页面要求登录；请在工作卡片内完成，未写入。');
  if (!page.mode) return fail('editor_not_ready',`未能确认已打开${ROUTE[platform]}编辑器，未写入。`);
  const articlePaths = platform === 'bilibili' ? [...new Set(draft.imageIds)].map(id => images.find(asset => asset.id === id)?.path ?? '') : [];
  if (articlePaths.some(path => !/\.(png|jpe?g|webp|gif)$/i.test(path) || !fs.existsSync(path)) ||
      articlePaths.reduce((total, path) => total + fs.statSync(path).size, 0) > 16 * 1024 * 1024) {
    return fail('image_unavailable', 'B 站稿件关联的图片缺失、格式未支持或合计大于 16 MB；请在网页手动配图，未改写正文。');
  }
  if (page.exact && !articlePaths.length) return { ok:true, platform, status:'filled_verified', message:'已核对该编辑页上的文本与本地稿一致，未重复写入。' };
  if ((page.existing && !page.exact) || page.imageCount) return fail('existing_content','编辑页已有手稿或图片，未覆盖。');

  if (platform === 'bilibili' && !page.editorReady) {
    // The outer /upload/text route can be ready before its same-origin draft
    // frame or action has mounted. Poll both frames, not just the outer route.
    let opened = false;
    const expires = Date.now() + 8500;
    do {
      if (!ready()) break;
      page = await inspect().catch(() => ({ mode: false, login: false, editorReady: false }));
      if (page.editorReady || page.login) break;
      const gallery = biliFrame('/york/read-draft');
      if (!gallery) {
        await pause(220);
        continue;
      }
      opened = (await gallery.executeJavaScript(`(() => {
        if (location.origin !== 'https://member.bilibili.com' || location.pathname !== '/york/read-draft') return false;
        const compact = text => String(text || '').replace(/^[\\s+＋]+/, '').replace(/\\s+/g, '');
        const button = [...document.querySelectorAll('button.new-creation_button, button, [role="button"]')].find(b =>
          b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' &&
          !b.disabled && b.getAttribute('aria-disabled') !== 'true' &&
          (compact(b.innerText) === '新的创作' || compact(b.getAttribute('aria-label')) === '新的创作'));
        if (!button) return false;
        button.click();
        return true;
      })()`, true).catch(() => false)) === true;
      if (opened) break;
      await pause(220);
    } while (Date.now() < expires);

    if (opened) {
      const editorExpires = Date.now() + 10000;
      do {
        await pause(220);
        if (!ready()) break;
        page = await inspect().catch(() => ({ mode: false, login: false, editorReady: false }));
        if (page.editorReady || page.login) break;
      } while (Date.now() < editorExpires);
    }
    if (page.login) return fail('login_required', 'B 站要求登录或安全验证，请在卡片内手动完成。');
    if (!ready() || !page.editorReady) {
      return fail('editor_not_ready', opened
        ? 'B 站已点「新的创作」，但标题或正文框仍未加载。等编辑页显示后再点写入，本地稿已保留。'
        : 'B 站未进入专栏编辑器。可在卡片点击「新的创作」，等标题和正文框出现后重试，无需重新生成。');
    }
  }

  if (platform === 'kuaishou' && !page.editorReady) {
    if (page.photoUploading) return fail('image_processing', '快手还在处理图片，本次未重复上传。完成后再点写入。');
    if (page.photoCropping) return fail('image_needs_crop', '请先在右侧快手网页完成裁剪和确认，然后重试写入。');
    const paths=[...new Set(images.filter(i=>draft.imageIds.includes(i.id) && fs.existsSync(i.path)).map(i=>i.path))];
    if (!paths.length) return fail('image_required','快手「上传图文」需要至少 1 张图片才会显示正文框。请在左侧快手页勾选图片，或在右侧快手网页添加，再点写入。不会转成视频。');
    if (!page.hasImageInput || (paths.length>1 && !page.multiple)) return fail('image_required','快手没有可确认的批量图片选择框；请在已打开的图文页添加图片后再试。');
    const upload = await attachFileToInput(wc,['input[data-gc-photo-file="true"]'],paths);
    if (!upload.ok) return fail('image_required','图片未能填入快手图文页，请在右侧手动添加图片后再试。');
    const photoExpires = Date.now() + 20000;
    do {
      await pause(250);
      if (!ready()) break;
      page = await inspect().catch(() => ({ mode: false, login: false, editorReady: false }));
      if (page.editorReady || page.login || page.verification || page.photoFailed || page.photoCropping) break;
    } while (Date.now() < photoExpires);
    if (page.verification) return verificationRequired();
    if (page.login) return fail('login_required', '快手要求登录或安全验证，未写入正文。');
    if (page.photoCropping) return fail('image_needs_crop', '快手打开了图片裁剪，请完成裁剪后重试写入。');
    if (page.photoFailed) return fail('image_upload_failed', '快手网页提示图片上传失败。请查看右侧提示或换一张图片；未写入正文。');
    if (page.photoUploading && !page.editorReady) return fail('image_processing', '快手还在处理图片。图片上传完成后可直接重试，不用重新生成。');
    if (!page.editorReady) return fail('editor_not_ready', '图片已交给快手网页，但未检测到正文框。请查看右侧是否停在裁剪、上传或图片校验提示；未写入正文。');
  }
  if (!ready() || !page.editorReady) return fail('editor_not_ready', '当前编辑页已变化，未写入正文。');
  const result = await photoPage(editorTarget(),platform,'apply',draft);
  if (result.limit) return fail('over_limit',`当前页面限制 ${result.limit} 字。原稿已保留，未截断或写入，请先精简后重试。`);
  if (!result.ok) return fail('existing_content','写入前页面或草稿已变化，未覆盖。');
  let stableReads = 0;
  const verifyExpires = Date.now() + 3200;
  do {
    await pause(220);
    if (!ready()) break;
    const after = await inspect().catch(() => ({ exact: false }));
    stableReads = after.exact ? stableReads + 1 : 0;
    if (stableReads === 2) break;
  } while (Date.now() < verifyExpires);
  if (stableReads < 2) {
    return fail('filled_partial','网页未保留完整标题或正文，未确认写入成功。本地原稿仍在，没有自动重写或发布。');
  }
  if (articlePaths.length) {
    const applied = await addBilibiliImages(editorTarget(), articlePaths).catch(() => false);
    if (!applied) return fail('inline_images_unverified','B 站标题和正文已核对，但网页没有接收全部配图。请检查编辑器，未发布。');
    const expires = Date.now() + 15000;
    do {
      await pause(350);
      if (!ready()) break;
      const check = await inspect().catch(() => ({ textMatches:false, loadedImages:0, imageCount:0 }));
      if (check.textMatches && check.imageCount === articlePaths.length && check.loadedImages === articlePaths.length) {
        return { ok:true, platform, status:'filled_verified',
          message:'已在 B 站专栏编辑器回读标题、正文和 '+articlePaths.length+' 张图片预览。未核验远端草稿，未发布。' };
      }
    } while (Date.now() < expires);
    return fail('inline_images_unverified','B 站配图已尝试填入，但未能核对完整正文和图片预览；未发布。');
  }
  return { ok:true, platform, status:'filled_verified', message:`已写入${ROUTE[platform]}并核对正文，未发布。` };
}
