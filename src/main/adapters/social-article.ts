import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { WebContents, WebFrameMain } from 'electron';
import { BILIBILI_ARTICLE_URL, composeKuaishouCaption, type AdapterResult, type ImageAsset, type PlatformDraft } from '../../shared/types';
import { kuaishouPhotoCaptionLength, KUAISHOU_PHOTO_CAPTION_MAX } from '../../shared/kuaishou-photo';
import { preparePlainTextDraftForPlatform } from '../../shared/markdown-plain';
import { pause } from './video-web-common';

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

/** Only call this on actual notifications/associated errors, never all page text. */
export function classifyKuaishouPhotoFeedback(messages: { text:string; associated?:boolean }[]) {
  const state = { photoFormatRejected:false, photoRejected:false, photoFailed:false, photoUploading:false };
  for (const { text, associated } of messages) {
    const value = text.replace(/\s+/g, '').trim();
    if (!value || value.length > 160) continue;
    // Generic messages are only attributable to the photo flow when the
    // site associates them directly with that input.
    const photo = associated || /图片|照片|图文/.test(value);
    if (!photo) continue;
    if (/(?:格式(?:不支持|错误|不正确|不符合)|不支持(?:的)?(?:图片|照片)?格式|文件类型(?:不支持|错误|不符合))/.test(value)) state.photoFormatRejected = true;
    if (/(?:尺寸|大小|分辨率).{0,7}(?:过大|过小|过高|过低|错误|超出|不符合)|(?:图片|照片)校验失败|(?:图片|照片)(?:大于|小于|超过).{0,14}(?:MB|KB|像素)/i.test(value)) state.photoRejected = true;
    if (/上传失败|上传出错/.test(value)) state.photoFailed = true;
    if (/上传中|正在上传|上传进度/.test(value)) state.photoUploading = true;
  }
  return state;
}

/** Only a visible, exact editor-type tab may be activated. Never a final submission control. */
async function photoPage(wc: WebContents | WebFrameMain, platform: Platform, op: 'inspect' | 'open' | 'apply' | 'claim-photo', draft?: PlatformDraft,
  claim?: { token: string; accept: string; multiple: boolean }) {
  const payload = JSON.stringify({ platform, labels: LABELS[platform], op, title: draft?.title.trim() ?? '',
    text: platform === 'kuaishou' && draft ? composeKuaishouCaption(draft.title, draft.body) : draft?.body.trim() ?? '',
    body: draft?.body.trim() ?? '', claim });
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
    const imageInputs = [...document.querySelectorAll('input[type="file"][accept]')].filter(e =>
      e.isConnected && !e.disabled && e.getAttribute('aria-disabled') !== 'true' &&
      !e.closest('[inert],[role="tabpanel"][aria-hidden="true"],[role="tabpanel"][hidden],[role="dialog"],[aria-modal="true"]') &&
      /image|\\.(?:jpe?g|png|webp)/i.test(e.accept) && !/video|\\.mp4/i.test(e.accept));
    const photoPanels = tabParent?.id ? [...document.querySelectorAll('[role="tabpanel"][aria-labelledby]')]
      .filter(e => visible(e) && e.getAttribute('aria-labelledby')?.split(/\\s+/).includes(tabParent.id)) : [];
    const controlled = tabParent?.getAttribute('aria-controls');
    const panel = controlled ? document.getElementById(controlled) : null;
    const ownedInputs = imageInputs.filter(e =>
      (panel?.matches('[role="tabpanel"]') && visible(panel) && panel.contains(e)) ||
      photoPanels.some(owner => owner.contains(e)));
    const matchingInputs = ownedInputs.length ? ownedInputs : imageInputs;
    const imageInput = matchingInputs.length === 1 ? matchingInputs[0] : null;
    const photoHandoff = document.documentElement.__gcPhotoHandoff;
    const bodyText = document.body?.innerText || '';
    const verification = p.platform === 'kuaishou' && [...document.querySelectorAll('iframe[src]')].some(frame => {
      try {
        const url = new URL(frame.src, location.href);
        const rect = frame.getBoundingClientRect();
        return url.origin === 'https://passport.kuaishou.com' && url.pathname === '/pc/identity/qrcode' &&
          rect.width > 0 && rect.height > 0 && visible(frame);
      } catch { return false; }
    });
    const photoClue = imageInputs.length > 0 && /上传图片|添加图片|图文作品|图文描述|图片上传/.test(bodyText);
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

    // A confirmed photo handoff can reveal the caption with a placeholder mentioning
    // topics. Only accept the current creator's unique, scoped, writable description.
    const scopedPhotoBodies = p.platform === 'kuaishou' && mode && photoHandoff?.inputEvent && photoHandoff.observedFiles > 0
      ? [...document.querySelectorAll('[class*=_edit-desc-container_] > div[contenteditable=true][class*=_description_]')]
        .filter(e => writable(e) && e !== title && !e.closest('aside,header,nav,[role=dialog],[aria-modal=true]'))
      : [];

    const body = p.platform === 'bilibili'
      ? first(['.tiptap[contenteditable]','.ProseMirror[contenteditable]','textarea[placeholder*="正文"]','[contenteditable][data-placeholder*="正文"]'])
      : mode ? (scopedPhotoBodies.length === 1 ? scopedPhotoBodies[0] : null) || first(['textarea[placeholder*="图文"]','textarea[placeholder*="描述"]','textarea[placeholder*="正文"]',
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
      const logical = e === body && (p.platform === 'bilibili' || scopedPhotoBodies.includes(e)) ? logicalParagraphs(e) : null;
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
    // Some uploader previews are CSS backgrounds rather than <img>s. Restrict
    // evidence to visible upload/preview tiles, not incidental avatars/icons.
    const photoPreviewCount = p.platform === 'kuaishou' && mode
      ? new Set([...document.querySelectorAll('[class*="preview"],[class*="thumbnail"],[class*="picture-item"],[class*="image-item"],[class*="photo-item"],[class*="upload-list"]')]
        .filter(e => visible(e) && !e.closest('aside,header,nav,[role="dialog"],[aria-modal="true"]'))
        .flatMap(e => [e, ...e.querySelectorAll('img,[style*="background"]')])
        .filter(e => visible(e) && e.getBoundingClientRect().width >= 48 && e.getBoundingClientRect().height >= 48)
        .flatMap(e => {
          if (e.tagName === 'IMG') return e.complete && e.naturalWidth > 0 ? [e.currentSrc || e.src] : [];
          const src = getComputedStyle(e).backgroundImage.match(/^url\\(["']?(.*?)["']?\\)$/)?.[1];
          return src && /^(?:blob:|data:image\\/|https:\\/\\/[^/]+\\/.+\\.(?:jpe?g|png|webp)(?:[?#]|$))/i.test(src) ? [src] : [];
        }).filter(Boolean)).size
      : 0;
    const photoNotifications = [];
    if (p.platform === 'kuaishou' && mode) {
      const input = photoHandoff?.control?.isConnected ? photoHandoff.control : imageInput;
      const explicitErrorIds = input?.getAttribute('aria-errormessage') || '';
      const describedErrorIds = input?.getAttribute('aria-invalid') === 'true' ? input.getAttribute('aria-describedby') || '' : '';
      for (const id of (explicitErrorIds + ' ' + describedErrorIds).split(/\\s+/).filter(Boolean)) {
        const el = document.getElementById(id);
        if (visible(el)) photoNotifications.push({ text: el.innerText || '', associated:true });
      }
      for (const el of document.querySelectorAll('[role="alert"],[role="status"],[aria-live="assertive"],[class*="toast"],.ant-message-notice')) {
        if (visible(el) && !el.closest('aside,header,nav,[contenteditable],textarea')) {
          photoNotifications.push({ text: el.innerText || '' });
        }
      }
    }
    const feedback = (${classifyKuaishouPhotoFeedback.toString()})(photoNotifications);
    const { photoFormatRejected, photoRejected, photoFailed } = feedback;
    const photoUploading = feedback.photoUploading || (p.platform === 'kuaishou' && mode &&
      [...document.querySelectorAll('[role="progressbar"],progress')].some(e => visible(e) && e.closest('[class*="picture"],[class*="photo"]')));
    const photoCropping = p.platform === 'kuaishou' && mode &&
      [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],[class*="cropper"]')].some(el =>
        visible(el) && (/裁剪图片|图片裁剪|调整图片|裁剪照片/.test(el.innerText || '') ||
          Boolean(el.querySelector('canvas') && el.querySelector('[class*="crop"]'))));

    if (p.op === 'claim-photo') {
      if (!mode || login || verification || !imageInput || !imageInput.isConnected ||
        !p.claim || p.claim.accept !== imageInput.accept || p.claim.multiple !== imageInput.multiple ||
        imageInput.files?.length || photoPreviewCount || photoCropping || photoUploading ||
        photoFailed || photoFormatRejected || photoRejected || photoHandoff) return { ok:false };
      for (const old of document.querySelectorAll('[data-gc-photo-file]')) old.removeAttribute('data-gc-photo-file');
      imageInput.setAttribute('data-gc-photo-file', p.claim.token);
      const handoff = { observedFiles:0, inputEvent:false, control:imageInput };
      document.documentElement.__gcPhotoHandoff = handoff;
      const observe = e => {
        if (!e.isTrusted || e.target !== imageInput) return;
        handoff.inputEvent = true;
        handoff.observedFiles = Math.max(handoff.observedFiles, imageInput.files?.length || 0);
      };
      // Window capture runs before a site handler can synchronously reset the input.
      const listener = new AbortController();
      window.addEventListener('input', observe, { capture:true, signal:listener.signal });
      window.addEventListener('change', observe, { capture:true, signal:listener.signal });
      window.setTimeout(() => listener.abort(), 30000);
      return { ok:true };
    }
    if (p.op === 'apply') {
      if (!mode || login || verification || !editorReady || hasRichMedia(body) || (existing && !exact) ||
        (p.platform === 'kuaishou' && (photoFailed || photoFormatRejected || photoRejected || photoUploading || photoCropping))) return { ok:false, existing, login };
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
          if (p.platform === 'kuaishou' && scopedPhotoBodies.includes(e) && v.includes('\\n')) {
            const esc = str => str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
            const html = v.split('\\n').map(line => '<p>' + (esc(line) || '<br>') + '</p>').join('');
            document.execCommand('insertHTML',false,html);
          } else if (p.platform === 'bilibili' && e.matches('.tiptap, .ProseMirror') && v.includes('\\n')) {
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
      photoFailed, photoFormatRejected, photoRejected, photoUploading, photoCropping, photoPreviewCount, photoAccept: imageInput?.accept || '',
      selectedInFileControl: imageInput?.files?.length || 0, photoInputAmbiguous: matchingInputs.length > 1,
      photoHandoff: photoHandoff ? { observedFiles:Math.max(photoHandoff.observedFiles, photoHandoff.control?.files?.length || 0),
        inputEvent: photoHandoff.inputEvent, replaced:!photoHandoff.control?.isConnected,
        cleared: Boolean(photoHandoff.observedFiles && photoHandoff.control?.isConnected && !photoHandoff.control.files?.length) } : undefined,
      multiple:imageInput?.multiple === true, hasVideo:/正在上传视频|更换视频|重新上传视频/.test(bodyText) ||
        [...document.querySelectorAll('video')].some(visible), limit:getLimit(body) };
  })()`, true) as { switched?:boolean; mode?:boolean; login?:boolean; verification?:boolean; editorReady?:boolean; exact?:boolean; existing?:boolean;
    imageCount?:number; loadedImages?:number; textMatches?:boolean; hasImageInput?:boolean; multiple?:boolean; hasVideo?:boolean; limit?:number; ok?:boolean; photoFailed?:boolean; photoUploading?:boolean; photoCropping?:boolean;
    photoFormatRejected?:boolean; photoRejected?:boolean; photoPreviewCount?:number; photoAccept?:string; selectedInFileControl?:number;
    photoInputAmbiguous?:boolean; photoHandoff?:{ observedFiles:number; inputEvent:boolean; replaced:boolean; cleared:boolean } };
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

// Browser MIME selection follows the filename. Where a recognized image was
// imported with the wrong suffix, use a byte-preserving temporary copy.
function prepareKuaishouPhotos(paths: string[], accept: string) {
  const rules = accept.split(',').map(value => value.trim().toLowerCase());
  const formats = paths.map(file => {
    const buffer = Buffer.alloc(16);
    const fd = fs.openSync(file, 'r');
    let size = 0;
    try { size = fs.readSync(fd, buffer, 0, buffer.length, 0); } finally { fs.closeSync(fd); }
    const bytes = buffer.subarray(0, size);
    const kind = size >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      ? 'jpeg' : size >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
        ? 'png' : size >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
          ? 'webp' : null;
    const extensions = kind === 'jpeg' ? ['.jpg', '.jpeg'] : kind ? ['.' + kind] : [];
    if (!kind || (rules.some(Boolean) && !rules.some(rule =>
      rule === 'image/*' || rule === 'image/' + kind || extensions.includes(rule)))) return null;
    const original = path.extname(file).toLowerCase();
    return { file, suffix: rules.find(rule => extensions.includes(rule)) ?? extensions[0],
      correct: extensions.includes(original) && (!rules.some(rule => extensions.includes(rule)) || rules.includes(original)) };
  });
  if (formats.some(format => !format)) return null;
  const copies: string[] = [];
  let directory: string | undefined;
  const clean = () => {
    for (const file of copies) { try { fs.unlinkSync(file); } catch { /* best effort */ } }
    if (directory) { try { fs.rmdirSync(directory); } catch { /* best effort */ } }
  };
  try {
    const prepared = formats.map((format, index) => {
      if (format!.correct) return format!.file;
      directory ??= fs.mkdtempSync(path.join(os.tmpdir(), 'gaochuang-photo-'));
      const dest = path.join(directory, 'image-' + (index + 1) + format!.suffix);
      copies.push(dest);
      fs.copyFileSync(format!.file, dest, fs.constants.COPYFILE_EXCL);
      return dest;
    });
    // The webpage may decode its File after this action returns.
    if (copies.length) setTimeout(clean, 10 * 60 * 1000).unref();
    return { paths: prepared, normalized: copies.length > 0 };
  } catch (error) { clean(); throw error; }
}


/** The desktop creator only starts a photo upload after its own choose button runs. */
async function attachKuaishouPhotoPicker(wc: WebContents, token: string, files: string[]): Promise<boolean> {
  const url = wc.getURL();
  const dbg = wc.debugger;
  if (!officialHost('kuaishou', url) || new URL(url).pathname !== '/article/publish/video' ||
      wc.isDestroyed() || !dbg || dbg.isAttached() || !files.length) return false;

  let listener: ((event: unknown, method: string, params: { backendNodeId?: number }) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attached = false;
  try {
    dbg.attach('1.3');
    attached = true;
    await dbg.sendCommand('Page.enable');
    await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
    const opened = new Promise<number | undefined>((resolve) => {
      listener = (_event, method, params) => {
        if (method === 'Page.fileChooserOpened') resolve(params?.backendNodeId);
      };
      dbg.on('message', listener);
      timer = setTimeout(() => resolve(undefined), 2400);
    });
    const clicked = await wc.executeJavaScript('(' + function photoPickerButton(expected: string) {
      if (location.origin !== 'https://cp.kuaishou.com' || location.pathname !== '/article/publish/video' ||
          document.visibilityState !== 'visible') return false;
      const hit = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(e =>
        e.getClientRects().length > 0 && getComputedStyle(e).visibility === 'visible' &&
        e.innerText.trim() === '上传图片' && !e.disabled);
      const claimed = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=file][data-gc-photo-file]'))
        .filter(e => e.dataset.gcPhotoFile === expected && !e.disabled && !e.files?.length);
      if (hit.length !== 1 || claimed.length !== 1) return false;
      hit[0].click();
      return true;
    }.toString() + ')(' + JSON.stringify(token) + ')', true);
    if (clicked !== true) return false;
    const backendNodeId = await opened;
    if (!backendNodeId || wc.isDestroyed() || wc.getURL() !== url) return false;
    const { node } = await dbg.sendCommand('DOM.describeNode', { backendNodeId });
    const attrs = Array.isArray(node?.attributes) ? node.attributes : [];
    const values = new Map<string, string>();
    for (let i = 0; i + 1 < attrs.length; i += 2) values.set(attrs[i], attrs[i + 1]);
    if (node?.nodeName !== 'INPUT' || values.get('type') !== 'file' ||
        values.get('data-gc-photo-file') !== token || !/image|png|jpe?g|webp/i.test(values.get('accept') ?? '') ||
        wc.isDestroyed() || wc.getURL() !== url) return false;
    await dbg.sendCommand('DOM.setFileInputFiles', { backendNodeId, files });
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    if (listener) dbg.removeListener('message', listener);
    if (attached && dbg.isAttached()) {
      await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => null);
      if (dbg.isAttached()) { try { dbg.detach(); } catch { /* already closed */ } }
    }
  }
}

function findBiliFrame(wc: WebContents, expected: '/york/read-draft' | '/york/read-editor') {
  return wc.mainFrame?.framesInSubtree.find(frame => {
    try {
      const url = new URL(frame.url);
      return !frame.detached && url.origin === 'https://member.bilibili.com' && url.pathname === expected;
    } catch {
      return false;
    }
  });
}

/** Video status can be unknown on a separate photo or article editor. */
export async function hasEmptyArticleEntry(wc: WebContents, platform: Platform): Promise<boolean> {
  if (wc.isDestroyed() || !officialHost(platform, wc.getURL())) return false;
  const target = platform === 'bilibili' ? findBiliFrame(wc, '/york/read-editor') ?? wc : wc;
  const page = await photoPage(target, platform, 'inspect');
  if (page.login || page.verification || page.existing || page.hasVideo || page.imageCount) return false;
  if (platform === 'bilibili') return !!(page.mode && (page.editorReady || findBiliFrame(wc, '/york/read-draft')));
  return !!(page.mode && (page.editorReady || page.hasImageInput) && !page.photoUploading &&
    !page.photoInputAmbiguous && !page.photoHandoff && !page.photoPreviewCount && !page.selectedInFileControl);
}

export async function fillSocialArticleDraft(
  wc: WebContents, platform: Platform, draft: PlatformDraft, images: ImageAsset[],
  compress?: (stillReady: () => Promise<boolean>) => Promise<PlatformDraft | AdapterResult>
): Promise<AdapterResult> {
  let deliveryDraft = preparePlainTextDraftForPlatform(platform, draft);
  const fail = (status: string, message: string): AdapterResult => ({ ok:false, platform, status, message });
  const ready = () => !wc.isDestroyed() && officialHost(platform,wc.getURL());
  if (!ready()) return fail('editor_not_ready', `官方${ROUTE[platform]}页面未就绪；请先在卡片内登录，稿件仍在本地。`);
  if (!deliveryDraft.body.trim()) return fail('invalid_draft', '正文为空，未写入。');
  const overLimit = platform === 'kuaishou' &&
    kuaishouPhotoCaptionLength(deliveryDraft.title, deliveryDraft.body) > KUAISHOU_PHOTO_CAPTION_MAX;
  if (overLimit && !compress) {
    return fail('over_limit', '快手图文（含标题）超过 500 字，当前未能自动压缩或已停止写入。原稿已保留，未选图、未写入。');
  }
  const biliFrame = (expected: '/york/read-draft' | '/york/read-editor') => {
    if (platform !== 'bilibili' || wc.isDestroyed()) return undefined;
    return findBiliFrame(wc, expected);
  };
  const editorTarget = () => biliFrame('/york/read-editor') ?? wc;
  const inspect = () => photoPage(editorTarget(), platform, 'inspect', deliveryDraft);
  const verificationRequired = () => fail('verification_required','快手要求扫码身份验证。请在右侧卡片完成验证，再点写入。本地稿件已保留。');
  let page = await inspect();
  if (page.verification) return verificationRequired();
  if (page.login) return fail('login_required','页面要求登录或安全验证，请在工作卡片内手动完成。');
  if (!page.mode) {
    if (page.existing || page.hasVideo || page.imageCount) return fail('existing_content','当前页已有草稿或媒体，未切换编辑类型。');
    let nav = await photoPage(wc,platform,'open',deliveryDraft).catch(() => ({ switched: false, mode: false, login: false, verification: false }));
    if (platform === 'kuaishou' && !nav.switched && !nav.mode && !nav.login && !nav.verification) {
      const navExpires = Date.now() + 5500;
      do {
        await pause(220);
        if (!ready()) break;
        nav = await photoPage(wc,platform,'open',deliveryDraft).catch(() => ({ switched: false, mode: false, login: false, verification: false }));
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
  const photoIssue = (snap: Awaited<ReturnType<typeof photoPage>>) => {
    if (snap.photoCropping) return fail('image_needs_crop', '快手需要裁剪图片：请在右侧完成裁剪并确认，然后重试写入。');
    if (snap.photoFormatRejected) return fail('image_format_rejected', '快手网页拒绝了图片格式。请从原图重新导出为右侧提示支持的格式，未写入正文。');
    if (snap.photoRejected) return fail('image_rejected', '快手网页提示图片大小、尺寸或分辨率不符合要求。请按右侧提示调整，未写入正文。');
    if (snap.photoFailed) return fail('image_upload_failed', '快手网页提示上传失败，请查看右侧提示。未重新上传或写入正文。');
    if (snap.photoUploading) return fail('image_processing', '快手还在处理图片，未重复上传。完成后再点写入。');
    return null;
  };
  if (platform === 'kuaishou') {
    const issue = photoIssue(page);
    if (issue) return issue;
  }
  let uploadedInThisRun = 0;
  if (page.exact && !articlePaths.length && (platform !== 'kuaishou' || !draft.imageIds.length || page.photoPreviewCount)) return { ok:true, platform, status:'filled_verified', message:'已核对该编辑页上的文本与本地稿一致，未重复写入。' };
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

  // Charge for compression only after the real editor (or a usable empty
  // photo picker) and its media have passed the same checks as delivery.
  const compressBeforeWrite = async (): Promise<AdapterResult | null> => {
    if (!overLimit || !compress) return null;
    const stillReady = async () => {
      if (!ready()) return false;
      const current = await inspect().catch(() => null);
      if (!current?.mode || current.login || current.verification || current.existing || current.hasVideo ||
          current.imageCount || photoIssue(current) || current.editorReady !== page.editorReady) return false;
      if (current.editorReady) return !draft.imageIds.length || !!current.photoPreviewCount;
      return !!current.hasImageInput && !current.photoInputAmbiguous && !current.photoPreviewCount &&
        !current.selectedInFileControl && !current.photoHandoff &&
        current.photoAccept === page.photoAccept && current.multiple === page.multiple;
    };
    if (!await stillReady()) return fail('editor_not_ready', '快手图文页或素材尚未就绪，未调用智能压缩。');
    const result = await compress(stillReady);
    if ('ok' in result) return result;
    if (!result.body.trim() || kuaishouPhotoCaptionLength(result.title, result.body) > KUAISHOU_PHOTO_CAPTION_MAX) {
      return fail('over_limit', '压缩稿为空或仍超过 500 字，未上传或写入。');
    }
    deliveryDraft = { ...deliveryDraft, title: result.title, body: result.body };
    return null;
  };
  if (platform === 'kuaishou' && !page.editorReady) {
    if (page.photoPreviewCount) return fail('image_preview_only', '已检测到快手图文图片预览，但正文框尚不可用。请在右侧完成确认，不会重复上传。');
    if (page.selectedInFileControl) return fail('image_acceptance_unverified', '快手图片选择框已收到文件，网页尚无可核验预览。请查看右侧提示，未重复上传。');
    const paths = [...new Set(draft.imageIds.map(id => images.find(asset => asset.id === id)?.path || ''))];
    if (paths.some(file => !file || !fs.existsSync(file))) return fail('image_unavailable', '所选图片缺失，未向快手上传。请重新选图。');
    if (!paths.length) return fail('image_required','快手「上传图文」需要至少 1 张图片才会显示正文框。请在左侧快手页勾选图片，或在右侧快手网页添加，再点写入。不会转成视频。');
    if (page.photoInputAmbiguous) return fail('image_control_ambiguous','快手显示了多个图片选择框，无法确认哪一个属于当前图文。未上传；请在右侧图文页手动选择。');
    if (!page.hasImageInput || (paths.length>1 && !page.multiple)) return fail('image_required','快手没有可确认的批量图片选择框；请在已打开的图文页添加图片后再试。');
    const prepared = (() => {
      try { return prepareKuaishouPhotos(paths, page.photoAccept || 'image/*'); }
      catch { return null; }
    })();
    if (!prepared) return fail('image_format_unsupported', '图片无法读取，或实际文件格式不符合快手图文选择框要求。请重新导出为快手支持的 JPEG、PNG 或 WebP，再试。');
    const failure = await compressBeforeWrite();
    if (failure) return failure;
    const token = randomUUID();
    const claim = await photoPage(wc,platform,'claim-photo',deliveryDraft,
      { token, accept:page.photoAccept || '', multiple:page.multiple === true }).catch(() => ({ ok:false }));
    if (!claim.ok) return fail('image_acceptance_unverified', '快手图文页面已变化或已经尝试上传。请在右侧确认预览或手动选图，稿窗不会重复上传。');
    if (!await attachKuaishouPhotoPicker(wc, token, prepared.paths)) {
      return fail('image_picker_unverified','未能确认快手图文页的原生选图控件，没有重复上传；请在右侧核对。');
    }
    uploadedInThisRun = paths.length;
    const photoExpires = Date.now() + 20000;
    do {
      await pause(250);
      if (!ready()) break;
      page = await inspect().catch(() => ({ mode: false, login: false, editorReady: false }));
      if ((page.editorReady && !page.photoUploading && (page.photoPreviewCount ?? 0) >= uploadedInThisRun) ||
        page.login || page.verification || page.photoFailed || page.photoCropping || page.photoFormatRejected || page.photoRejected) break;
    } while (Date.now() < photoExpires);
    if (page.verification) return verificationRequired();
    if (page.login) return fail('login_required', '快手要求登录或安全验证，未写入正文。');
    const issue = photoIssue(page);
    if (issue) return issue;
    if ((page.photoPreviewCount ?? 0) < uploadedInThisRun) {
      const handoff = page.photoHandoff;
      if (handoff?.observedFiles && (handoff.cleared || handoff.replaced)) {
        return fail('image_acceptance_unverified', '快手页面收到文件选择后清空或更换了选图控件，但没有留下可核验的图片预览。不能确认接收结果；请在右侧核对，不会重复上传或写入正文。');
      }
      return fail('image_acceptance_unverified', handoff?.observedFiles
        ? '浏览器的快手选图控件收到了文件，但快手没有显示足够的图片预览。请在右侧查看校验提示；未写入正文，不会自动重试。'
        : '已尝试交付图片，但没有看到选图控件收到文件或完整图片预览。请在右侧检查；未写入正文，不会自动重试。');
    }
    if (!page.editorReady) return fail('image_preview_only', '已检测到图片预览，但未检测到正文框。请在右侧确认后再点写入。');
  }
  if (platform === 'kuaishou' && !uploadedInThisRun) {
    const failure = await compressBeforeWrite();
    if (failure) return failure;
  }
  if (!ready() || !page.editorReady) return fail('editor_not_ready', '当前编辑页已变化，未写入正文。');
  if (platform === 'kuaishou' && draft.imageIds.length && !page.photoPreviewCount) {
    return fail('image_acceptance_unverified', '快手正文框已就绪，但未发现可核验的配图预览。请先在右侧添加或确认配图，本地稿件仍在。');
  }
  const result = await photoPage(editorTarget(),platform,'apply',deliveryDraft);
  if (result.limit) return fail('over_limit',`当前页面限制 ${result.limit} 字。原稿已保留，未截断或写入，请先精简后重试。`);
  if (!result.ok) return fail('existing_content','写入前页面或草稿已变化，未覆盖。');
  let stableReads = 0;
  const verifyExpires = Date.now() + 3200;
  do {
    await pause(220);
    if (!ready()) break;
    const after = await inspect().catch(() => ({ exact: false }));
    stableReads = after.exact && (!uploadedInThisRun || (('photoPreviewCount' in after ? after.photoPreviewCount : 0) ?? 0) >= uploadedInThisRun) ? stableReads + 1 : 0;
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
  return { ok:true, platform, status:'filled_verified', message:uploadedInThisRun
    ? `已核对快手正文及 ${uploadedInThisRun} 张图片的网页预览；未确认服务器草稿，未发布。`
    : `已写入${ROUTE[platform]}并核对正文，未发布。` };
}
