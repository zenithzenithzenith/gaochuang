import fs from 'node:fs';
import type { WebContents } from 'electron';
import {
  decideFillOnlyClick,
  JUEJIN_DRAFTBOX_URL,
  JUEJIN_EDITOR_URL,
  type AdapterResult,
  type ImageAsset,
  type PlatformDraft,
  type PlatformPageStatus
} from '../../shared/types';
import { pause } from './cdp';

/**
 * 稀土掘金（juejin）网页创作适配器。
 *
 * 参考 RyanYipeng/SyncCaster（MIT，commit 7ba05f4870b9ae25d55ca8acdf1bfeba08045802）的掘金 ByteMD / CodeMirror 编辑器实现：
 * - 入口：https://juejin.cn/editor/drafts/new?v=2，草稿箱：https://juejin.cn/creator/content/drafts；
 * - 仅填入标题与 Markdown 正文（完整保留围栏代码块）；封面、分类、标签保留官方网页人工入口；
 * - 绝不点击发布按钮（经 decideFillOnlyClick 守卫拦截）；
 * - 存稿只记录能唯一定位该稿的 draftId / draftEditUrl（拒绝 /editor/drafts/new）；
 * - 从草稿箱重开核对时要求：离开保存页 + 同一草稿身份匹配 + 标题与 Markdown 正文（含代码围栏）一致。
 */

export { JUEJIN_EDITOR_URL, JUEJIN_DRAFTBOX_URL };

export interface JuejinDomSnapshot {
  url: string;
  state: PlatformPageStatus['state'];
  hasTitleInput: boolean;
  hasMarkdownEditor: boolean;
  editorKind: 'codemirror' | 'textarea' | 'contenteditable' | 'none';
  hasSaveDraftButton: boolean;
  hasPublishButton: boolean;
  titleValue: string;
  markdownText: string;
  autosaveText: string;
  draftId: string | null;
  draftEditUrl: string | null;
  captchaRequired: boolean;
  samePageSaveToken: string | null;
}

export interface JuejinExpectedDraft {
  draftId?: string | null;
  draftEditUrl?: string | null;
  saveToken?: string | null;
}

const JUEJIN_ALLOWED_HOSTS = new Set(['juejin.cn', 'www.juejin.cn']);

export function extractJuejinDraftIdFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!JUEJIN_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const match = parsed.pathname.match(/\/editor\/drafts\/([A-Za-z0-9_-]{4,64})(?:\/|$)/i);
    if (match?.[1] && match[1].toLowerCase() !== 'new') {
      return match[1];
    }
    const qId = parsed.searchParams.get('draftId') || parsed.searchParams.get('draft_id');
    if (qId && qId.trim() && qId.trim().toLowerCase() !== 'new') {
      return qId.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export function extractJuejinUniqueEditUrl(rawUrl: string): string | null {
  const id = extractJuejinDraftIdFromUrl(rawUrl);
  if (!id) return null;
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return `https://juejin.cn/editor/drafts/${id}`;
  }
}

function normalizeText(value: string): string {
  return String(value || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
}

function normalizeMarkdownForCompare(text: string): string {
  const lines = normalizeText(text).split('\n');
  const kept: string[] = [];
  let inFence = false;
  for (const raw of lines) {
    const trimmed = raw.replace(/[ \t]+$/g, '');
    if (/^\s*(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      kept.push(trimmed);
      continue;
    }
    if (inFence) {
      kept.push(trimmed);
      continue;
    }
    if (trimmed.trim()) {
      kept.push(trimmed.replace(/[ \t]{2,}/g, ' '));
    }
  }
  return kept.join('\n');
}

export function extractFencedCodeBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const regex = /(^|\n)[ \t]*(```+|~~~+)[^\n]*\n([\s\S]*?)\n[ \t]*\2(?=\n|$)/g;
  const norm = normalizeText(markdown);
  let m: RegExpExecArray | null;
  while ((m = regex.exec(norm)) !== null) {
    blocks.push(m[3].replace(/[ \t]+$/gm, '').trim());
  }
  return blocks;
}

function juejinFallbackSteps(): string[] {
  return [
    '在左侧编辑栏点击「复制正文」或「导出发布包」保留本地 Markdown 与配图。',
    '在右侧稀土掘金卡片完成手动登录或验证，并打开 https://juejin.cn/editor/drafts/new?v=2。',
    '填入标题与 Markdown 后，封面、分类、标签与最终发布均由作者在稀土掘金网页手动完成。'
  ];
}

export async function snapshotJuejinDom(wc: WebContents): Promise<JuejinDomSnapshot> {
  const url = wc.getURL() || '';
  if (wc.isDestroyed()) {
    return {
      url,
      state: 'unknown',
      hasTitleInput: false,
      hasMarkdownEditor: false,
      editorKind: 'none',
      hasSaveDraftButton: false,
      hasPublishButton: false,
      titleValue: '',
      markdownText: '',
      autosaveText: '',
      draftId: null,
      draftEditUrl: null,
      captchaRequired: false,
      samePageSaveToken: null
    };
  }
  try {
    const raw = (await wc.executeJavaScript(`(() => {
      const href = location.href || '';
      const bodyText = (document.body && document.body.innerText) ? document.body.innerText : '';
      const isVisible = (el) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };

      const captchaRequired = Boolean(
        document.querySelector('.secsdk-captcha-drag-wrapper, #captcha_container, [class*="captcha-verify"]') ||
        /滑动验证|安全验证|人机验证/.test(bodyText)
      );
      const loginHit =
        /\\/login(?:[/?#]|$)/i.test(href) ||
        Boolean(document.querySelector('.auth-modal-box, .login-guide-popup')) ||
        (/登录掘金|手机登录|微信扫码登录/.test(bodyText) && !document.querySelector('.CodeMirror, .bytemd-editor'));

      const titleEl = document.querySelector('.title-input input, input.title-input, input[placeholder*="输入文章标题"], input[placeholder*="标题"]');
      const cmEl = document.querySelector('.CodeMirror');
      const cmInst = cmEl && cmEl.CodeMirror ? cmEl.CodeMirror : null;
      const taEl = document.querySelector('.bytemd-editor textarea, textarea.md-editor, textarea[placeholder*="正文"], textarea[placeholder*="Markdown"]');
      const ceEl = document.querySelector('.bytemd-editor [contenteditable="true"], .markdown-editor [contenteditable="true"]');

      let editorKind = 'none';
      let markdownText = '';
      if (cmInst && typeof cmInst.getValue === 'function') {
        editorKind = 'codemirror';
        markdownText = String(cmInst.getValue() || '');
      } else if (taEl) {
        editorKind = 'textarea';
        markdownText = String(taEl.value || '');
      } else if (ceEl) {
        editorKind = 'contenteditable';
        markdownText = String(ceEl.innerText || ceEl.textContent || '');
      }

      const buttons = [...document.querySelectorAll('button, [role="button"]')].filter(isVisible);
      const hasSaveDraftButton = buttons.some((b) => {
        const t = (b.innerText || b.textContent || '').replace(/\\s+/g, '').trim();
        return /(保存草稿|存草稿|存为草稿)/.test(t) && !/(发布|发表)/.test(t);
      });
      const hasPublishButton = buttons.some((b) => {
        const t = (b.innerText || b.textContent || '').replace(/\\s+/g, '').trim();
        return /^(发布|确认并发布|发表)$/.test(t);
      });

      const statusCandidates = [...document.querySelectorAll('.status-text, .save-status, [class*="status"], [class*="draft-tip"], header span, header div')]
        .map((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim())
        .filter((t) => t.length > 0 && t.length <= 60 && /(保存|草稿|saving|saved)/i.test(t));
      const autosaveText = statusCandidates[0] || '';

      const domDraftIdEl = document.querySelector('[data-draft-id]');
      const domDraftId = domDraftIdEl ? (domDraftIdEl.getAttribute('data-draft-id') || '').trim() : '';

      const isDraftbox = /\\/creator\\/content\\/drafts/i.test(href) && !titleEl;
      let state = 'unknown';
      if (loginHit || captchaRequired) state = 'login_required';
      else if (titleEl && editorKind !== 'none') state = 'editor_ready';
      else if (isDraftbox) state = 'draftbox';

      return {
        url: href,
        state,
        hasTitleInput: Boolean(titleEl),
        hasMarkdownEditor: editorKind !== 'none',
        editorKind,
        hasSaveDraftButton,
        hasPublishButton,
        titleValue: titleEl ? String(titleEl.value || '') : '',
        markdownText,
        autosaveText,
        domDraftId,
        captchaRequired,
        samePageSaveToken: typeof window.__gaochuangJuejinSaveToken === 'string' ? window.__gaochuangJuejinSaveToken : null
      };
    })()`)) as Omit<JuejinDomSnapshot, 'draftId' | 'draftEditUrl'> & { domDraftId: string };

    const urlDraftId = extractJuejinDraftIdFromUrl(raw.url);
    const draftId = urlDraftId || (raw.domDraftId && raw.domDraftId !== 'new' ? raw.domDraftId : null);
    const draftEditUrl = extractJuejinUniqueEditUrl(raw.url) || (draftId ? `https://juejin.cn/editor/drafts/${draftId}` : null);
    return {
      url: raw.url,
      state: raw.state,
      hasTitleInput: raw.hasTitleInput,
      hasMarkdownEditor: raw.hasMarkdownEditor,
      editorKind: raw.editorKind,
      hasSaveDraftButton: raw.hasSaveDraftButton,
      hasPublishButton: raw.hasPublishButton,
      titleValue: raw.titleValue,
      markdownText: raw.markdownText,
      autosaveText: raw.autosaveText,
      draftId,
      draftEditUrl,
      captchaRequired: raw.captchaRequired,
      samePageSaveToken: raw.samePageSaveToken
    };
  } catch {
    return {
      url,
      state: 'unknown',
      hasTitleInput: false,
      hasMarkdownEditor: false,
      editorKind: 'none',
      hasSaveDraftButton: false,
      hasPublishButton: false,
      titleValue: '',
      markdownText: '',
      autosaveText: '',
      draftId: null,
      draftEditUrl: null,
      captchaRequired: false,
      samePageSaveToken: null
    };
  }
}

export async function inspectJuejinPage(wc: WebContents): Promise<AdapterResult> {
  const snap = await snapshotJuejinDom(wc);
  return {
    ok: snap.state === 'editor_ready',
    status: snap.state,
    platform: 'juejin',
    message:
      snap.state === 'editor_ready'
        ? `稀土掘金 Markdown 编辑页已就绪（${snap.editorKind}）。`
        : snap.captchaRequired
          ? '稀土掘金页面触发安全验证，请由作者本人在网页手动完成验证。'
          : snap.state === 'login_required'
            ? '稀土掘金尚未登录，请在右侧卡片手动扫码或登录。'
            : '请先在稀土掘金卡片打开文章编辑页（https://juejin.cn/editor/drafts/new?v=2）。',
    details: { ...snap },
    manualSteps: snap.state === 'editor_ready' ? undefined : juejinFallbackSteps()
  };
}

async function pasteJuejinImages(wc: WebContents, paths: string[], title: string, body: string) {
  let current = (await snapshotJuejinDom(wc)).markdownText.replace(/\r\n?/g,'\n').trim();
  const original = current;
  for (const path of paths) {
    const ext = path.split('.').at(-1)?.toLowerCase();
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const data = fs.readFileSync(path).toString('base64');
    const handled = await wc.executeJavaScript(`((contents,mime)=>{
      if(location.origin!=='https://juejin.cn' || !location.pathname.startsWith('/editor/drafts/')) return false;
      const cm = document.querySelector('.CodeMirror');
      const instance = cm?.CodeMirror;
      const target = cm?.querySelector('textarea');
      if (!target || !instance?.setCursor) return false;
      instance.focus();
      const line = instance.lastLine();
      instance.setCursor(line, instance.getLine(line).length);
      const bytes=Uint8Array.from(atob(contents),c=>c.charCodeAt(0));
      const dt=new DataTransfer();
      dt.items.add(new File([bytes],'稿窗配图.'+mime.split('/')[1],{type:mime}));
      return !target.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
    })(...__GC_ARGS__)`.replace('__GC_ARGS__', () => JSON.stringify([data,mime])), true).catch(()=>false);
    if (handled !== true) return false;
    const until = Date.now()+17000;
    let got = false;
    do {
      await pause(350);
      const sn = await snapshotJuejinDom(wc);
      if (sn.state !== 'editor_ready' || sn.captchaRequired || normalizeText(sn.titleValue)!==normalizeText(title)) return false;
      const next = sn.markdownText.replace(/\r\n?/g,'\n').trim();
      const suffix = next.startsWith(current) ? next.slice(current.length).trim() : '';
      if (/^!\[[^\]\n]*\]\(https:\/\/[^\s)]+\)$/.test(suffix)) {
        current = next;
        got = true;
        break;
      }
    } while (Date.now()<until);
    if (!got) return false;
  }
  return normalizeMarkdownForCompare(original) === normalizeMarkdownForCompare(body);
}

export async function fillJuejinDraft(wc: WebContents, draft: PlatformDraft, images: ImageAsset[] = []): Promise<AdapterResult> {
  const title = (draft.title || '').replace(/[\r\n]+/g, ' ').trim();
  const body = String(draft.body || '').replace(/\r\n?/g, '\n').trim();
  if (!title || !body) {
    return {
      ok: false,
      status: 'invalid_draft',
      platform: 'juejin',
      message: '稀土掘金文章标题与 Markdown 正文不能为空。'
    };
  }

  const snap = await snapshotJuejinDom(wc);
  if (snap.captchaRequired) {
    return {
      ok: false,
      status: 'verification_required',
      platform: 'juejin',
      message: '稀土掘金页面出现人机/安全验证，稿窗不绕过验证；请作者手动验证后重试，或导出发布包。',
      details: { url: snap.url },
      manualSteps: juejinFallbackSteps()
    };
  }
  if (snap.state === 'login_required') {
    return {
      ok: false,
      status: 'login_required',
      platform: 'juejin',
      message: '稀土掘金尚未登录，请作者在右侧独立会话卡片中手动登录后再填入。',
      details: { url: snap.url },
      manualSteps: juejinFallbackSteps()
    };
  }
  if (snap.state !== 'editor_ready') {
    return {
      ok: false,
      status: 'editor_not_ready',
      platform: 'juejin',
      message: '未检测到稀土掘金 Markdown 编辑器（页面可能改版或尚未打开编辑页），可导出本地发布包手动粘贴。',
      details: { url: snap.url, editorKind: snap.editorKind },
      manualSteps: juejinFallbackSteps()
    };
  }

  const paths = [...new Set(draft.imageIds ?? [])].map(id => images.find(img => img.id === id)?.path ?? '');
  if (paths.some(file => !/\.(png|jpe?g|webp)$/i.test(file) || !fs.existsSync(file)) ||
      paths.reduce((total,file)=>total+fs.statSync(file).size,0)>16*1024*1024) {
    return {ok:false,platform:'juejin',status:'image_unavailable',message:'掘金配图文件缺失、格式不受支持或合计大于 16 MB，未写入。'};
  }
  const existing = Boolean(snap.titleValue.trim() || snap.markdownText.trim());
  const same = existing && normalizeText(snap.titleValue)===normalizeText(title) &&
    normalizeMarkdownForCompare(snap.markdownText)===normalizeMarkdownForCompare(body);
  if (existing && !same) return {ok:false,platform:'juejin',status:'existing_content',
    message:'掘金编辑页已有内容，未覆盖。请打开空白文章或手动合并。'};

  const fillRes = (same ? {ok:true,filledVia:snap.editorKind} : await wc.executeJavaScript(`(() => {
    const titleVal = ${JSON.stringify(title)};
    const bodyVal = ${JSON.stringify(body)};
    const titleEl = document.querySelector('.title-input input, input.title-input, input[placeholder*="输入文章标题"], input[placeholder*="标题"]');
    if (!titleEl) return { ok: false, reason: 'missing_title_input' };

    const nativeInputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    titleEl.focus();
    if (nativeInputSetter) nativeInputSetter.call(titleEl, titleVal);
    else titleEl.value = titleVal;
    titleEl.dispatchEvent(new Event('input', { bubbles: true }));
    titleEl.dispatchEvent(new Event('change', { bubbles: true }));

    const cmEl = document.querySelector('.CodeMirror');
    const cmInst = cmEl && cmEl.CodeMirror ? cmEl.CodeMirror : null;
    const taEl = document.querySelector('.bytemd-editor textarea, textarea.md-editor, textarea[placeholder*="正文"], textarea[placeholder*="Markdown"]');
    const ceEl = document.querySelector('.bytemd-editor [contenteditable="true"], .markdown-editor [contenteditable="true"]');

    let filledVia = 'none';
    if (cmInst && typeof cmInst.setValue === 'function') {
      cmInst.focus();
      cmInst.setValue(bodyVal);
      if (cmEl) cmEl.dispatchEvent(new Event('input', { bubbles: true }));
      filledVia = 'codemirror';
    } else if (taEl) {
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      taEl.focus();
      if (taSetter) taSetter.call(taEl, bodyVal);
      else taEl.value = bodyVal;
      taEl.dispatchEvent(new Event('input', { bubbles: true }));
      taEl.dispatchEvent(new Event('change', { bubbles: true }));
      filledVia = 'textarea';
    } else if (ceEl) {
      ceEl.focus();
      ceEl.textContent = bodyVal;
      ceEl.dispatchEvent(new Event('input', { bubbles: true }));
      filledVia = 'contenteditable';
    } else {
      return { ok: false, reason: 'missing_markdown_editor' };
    }
    return { ok: true, filledVia };
  })()`)) as { ok: boolean; filledVia?: string; reason?: string };

  if (!fillRes?.ok) {
    return {
      ok: false,
      status: 'fill_failed',
      platform: 'juejin',
      message: `稀土掘金自动填入受阻（${fillRes?.reason || 'DOM 异常'}），本地稿件已保留，可导出发布包或手动粘贴。`,
      manualSteps: juejinFallbackSteps()
    };
  }

  await pause(250);
  const after = await snapshotJuejinDom(wc);
  const titleMatched = normalizeText(after.titleValue) === normalizeText(title);
  const expectedFences = extractFencedCodeBlocks(body);
  const actualFences = extractFencedCodeBlocks(after.markdownText);
  const fencesPreserved =
    expectedFences.length === 0 ||
    (actualFences.length === expectedFences.length &&
      expectedFences.every((code, idx) => actualFences[idx] === code));
  const bodyMatched =
    normalizeMarkdownForCompare(after.markdownText) === normalizeMarkdownForCompare(body) &&
    fencesPreserved;

  if (!titleMatched || !bodyMatched) {
    return {
      ok: false,
      status: 'fill_readback_mismatch',
      platform: 'juejin',
      message: '已向稀土掘金编辑器写入内容，但回读检测到标题、正文或代码围栏不完整，请核对或导出发布包手动粘贴。',
      details: {
        titleMatched,
        bodyMatched,
        fencesPreserved,
        expectedCodeBlocks: expectedFences.length,
        actualCodeBlocks: actualFences.length,
        url: after.url
      },
      manualSteps: juejinFallbackSteps()
    };
  }

  if (paths.length) {
    if (!await pasteJuejinImages(wc,paths,title,body).catch(()=>false)) return {
      ok:false,platform:'juejin',status:'inline_images_unverified',
      message:'掘金文字已写入，但未能核对全部图片链接；请查看编辑器，未发布。'
    };
    return {ok:true,platform:'juejin',status:'filled_verified',
      message:'已回读掘金标题、正文和 '+paths.length+' 张正文图片链接，未发布。'};
  }

  return {
    ok: true,
    status: 'filled',
    platform: 'juejin',
    message: `已填入稀土掘金标题与 Markdown 正文（通过 ${fillRes.filledVia}，保留 ${expectedFences.length} 处代码围栏）。封面、分类、标签与最终发布请由作者在网页手动操作。`,
    details: {
      filledVia: fillRes.filledVia,
      codeBlockCount: expectedFences.length,
      draftId: after.draftId,
      draftEditUrl: after.draftEditUrl,
      url: after.url
    },
    manualSteps: [
      '封面图、文章分类和标签保留在稀土掘金编辑页右上角「发布」面板中由作者手动选择。',
      '如需先入草稿箱，可点击「保存平台草稿」等待自动保存或草稿 ID 生成，再从草稿箱重开核对。'
    ]
  };
}

export async function saveJuejinDraft(wc: WebContents, draft: PlatformDraft): Promise<AdapterResult> {
  const before = await snapshotJuejinDom(wc);
  if (before.captchaRequired || before.state === 'login_required') {
    return {
      ok: false,
      status: before.captchaRequired ? 'verification_required' : 'login_required',
      platform: 'juejin',
      message: before.captchaRequired
        ? '稀土掘金出现安全验证，请作者手动验证后再保存草稿。'
        : '稀土掘金登录已失效，请作者重新登录。',
      details: { url: before.url },
      manualSteps: juejinFallbackSteps()
    };
  }
  if (before.state !== 'editor_ready') {
    return {
      ok: false,
      status: 'not_in_editor',
      platform: 'juejin',
      message: '当前不在稀土掘金文章编辑页，无法保存草稿。',
      details: { url: before.url },
      manualSteps: juejinFallbackSteps()
    };
  }

  // 检查页面上是否有显式「保存草稿」按钮；使用只填不发白名单守卫，严禁命中任何发布按钮
  const buttonProbe = (await wc.executeJavaScript(`(() => {
    const btns = [...document.querySelectorAll('button, [role="button"]')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const found = btns.find((el) => {
      const t = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      return /(保存草稿|存草稿|存为草稿)/.test(t);
    });
    if (!found) return { found: false, text: '' };
    return { found: true, text: (found.innerText || found.textContent || '').replace(/\\s+/g, ' ').trim() };
  })()`)) as { found: boolean; text: string };

  let actionUsed: 'explicit-button' | 'autosave-trigger' = 'autosave-trigger';
  if (buttonProbe.found) {
    const decision = decideFillOnlyClick('save_draft', buttonProbe.text);
    if (!decision.allowed) {
      return {
        ok: false,
        status: 'publish_guard_blocked',
        platform: 'juejin',
        message: decision.reason || '已拦截疑似发布按钮。',
        details: { buttonText: buttonProbe.text }
      };
    }
    await wc.executeJavaScript(`(() => {
      const btns = [...document.querySelectorAll('button, [role="button"]')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const found = btns.find((el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() === ${JSON.stringify(buttonProbe.text)});
      if (found) found.click();
    })()`);
    actionUsed = 'explicit-button';
  } else {
    // 稀土掘金默认通过编辑事件触发自动保存至草稿箱，触发一次温和的 input 事件与 Ctrl+S（绝不点击发布）
    await wc.executeJavaScript(`(() => {
      const titleEl = document.querySelector('.title-input input, input.title-input, input[placeholder*="标题"]');
      if (titleEl) titleEl.dispatchEvent(new Event('input', { bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
  }

  const saveToken = `juejin_save_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  let after = before;
  for (let i = 0; i < 6; i += 1) {
    await pause(120);
    after = await snapshotJuejinDom(wc);
    if (after.draftId || /已保存|保存成功|自动保存至草稿箱/.test(after.autosaveText)) {
      break;
    }
  }

  await wc.executeJavaScript(`(() => { window.__gaochuangJuejinSaveToken = ${JSON.stringify(saveToken)}; })()`).catch(() => null);

  const hasIdentity = Boolean(after.draftId || after.draftEditUrl);
  const currentTitle = normalizeText(after.titleValue) || normalizeText(draft.title);
  const currentBody = normalizeText(after.markdownText) || normalizeText(draft.body);

  return {
    ok: true,
    status: 'draft_save_requested',
    platform: 'juejin',
    message: hasIdentity
      ? `已请求稀土掘金存稿并记录草稿身份（ID：${after.draftId || '编辑地址'}），请从草稿箱重开同一草稿核对。`
      : '已触发稀土掘金自动保存，但尚未拿到唯一草稿 ID（仍在新建页），状态为「已请求存稿 · 待核对」，请先在草稿箱打开该稿。',
    details: {
      actionUsed,
      draftId: after.draftId,
      draftEditUrl: after.draftEditUrl,
      saveToken,
      autosaveText: after.autosaveText,
      savedTitle: currentTitle,
      savedBody: currentBody,
      url: after.url
    },
    manualSteps: [
      '点击「打开草稿箱」前往 https://juejin.cn/creator/content/drafts。',
      '点击对应草稿「编辑」重新加载编辑页后，再点击「核对重开页」验证同一草稿与代码围栏。'
    ]
  };
}

export async function verifyJuejinReopenedDraft(
  wc: WebContents,
  draft: PlatformDraft,
  expected?: JuejinExpectedDraft
): Promise<AdapterResult> {
  const snap = await snapshotJuejinDom(wc);
  if (snap.state !== 'editor_ready') {
    return {
      ok: false,
      status: 'not_in_editor',
      platform: 'juejin',
      message: '当前不在稀土掘金文章编辑页，请先从草稿箱点击对应草稿「编辑」后再核对。',
      details: { url: snap.url, state: snap.state }
    };
  }

  const expectedDraftId = expected?.draftId?.trim() || null;
  const expectedEditUrl = expected?.draftEditUrl?.trim() || null;
  if (!expectedDraftId && !expectedEditUrl) {
    return {
      ok: false,
      status: 'identity_unverified',
      platform: 'juejin',
      message: '缺少本次保存记录的稀土掘金草稿 ID 或编辑地址，同名/同文案不足以确认草稿身份；请先在编辑页确认生成草稿 ID 后再重开核对。',
      details: { url: snap.url, actualDraftId: snap.draftId, actualEditUrl: snap.draftEditUrl }
    };
  }

  if (expected?.saveToken && snap.samePageSaveToken === expected.saveToken) {
    return {
      ok: false,
      status: 'reopen_required',
      platform: 'juejin',
      message: '当前仍停留在原保存页面，尚未从稀土掘金草稿箱重新打开该稿，不能标记已核对。',
      details: { url: snap.url, draftId: snap.draftId }
    };
  }

  const idMatched = Boolean(expectedDraftId && snap.draftId && snap.draftId === expectedDraftId);
  const urlMatched = Boolean(
    expectedEditUrl && snap.draftEditUrl && snap.draftEditUrl.replace(/\/+$/, '') === expectedEditUrl.replace(/\/+$/, '')
  );
  if (!idMatched && !urlMatched) {
    return {
      ok: false,
      status: 'reopen_mismatch',
      platform: 'juejin',
      message: `重开的不是同一条稀土掘金草稿（期望 ID：${expectedDraftId || expectedEditUrl}，当前：${snap.draftId || snap.url}）。`,
      details: {
        expectedDraftId,
        actualDraftId: snap.draftId,
        expectedEditUrl,
        actualEditUrl: snap.draftEditUrl
      }
    };
  }

  const titleMatched = normalizeText(snap.titleValue) === normalizeText(draft.title);
  const expectedFences = extractFencedCodeBlocks(draft.body);
  const actualFences = extractFencedCodeBlocks(snap.markdownText);
  const fencesMatched =
    expectedFences.length === actualFences.length &&
    expectedFences.every((code, idx) => actualFences[idx] === code);
  const bodyMatched =
    normalizeMarkdownForCompare(snap.markdownText) === normalizeMarkdownForCompare(draft.body) &&
    fencesMatched;

  if (!titleMatched || !bodyMatched) {
    return {
      ok: false,
      status: 'reopen_mismatch',
      platform: 'juejin',
      message: `已重开同一稀土掘金草稿（ID：${snap.draftId}），但读回内容不完全一致（标题：${titleMatched ? '一致' : '不一致'}，正文与代码围栏：${bodyMatched ? '一致' : '不一致'}）。`,
      details: {
        draftId: snap.draftId,
        draftEditUrl: snap.draftEditUrl,
        titleMatched,
        bodyMatched,
        fencesMatched,
        expectedCodeBlocks: expectedFences.length,
        actualCodeBlocks: actualFences.length
      }
    };
  }

  return {
    ok: true,
    status: 'reopen_verified',
    platform: 'juejin',
    message: `稀土掘金同稿重开核对通过（ID：${snap.draftId}，标题、Markdown 正文与 ${expectedFences.length} 处代码围栏一致）。封面、分类、标签与发布请由作者手动完成。`,
    details: {
      draftId: snap.draftId,
      draftEditUrl: snap.draftEditUrl,
      titleMatched: true,
      bodyMatched: true,
      fencesMatched: true,
      codeBlockCount: expectedFences.length
    }
  };
}
