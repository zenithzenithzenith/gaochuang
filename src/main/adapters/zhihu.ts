import fs from 'node:fs';
import type { WebContents } from 'electron';
import {
  decideFillOnlyClick,
  ZHIHU_DRAFTBOX_URL,
  ZHIHU_EDITOR_URL,
  type AdapterResult,
  type ImageAsset,
  type PlatformDraft,
  type PlatformPageStatus
} from '../../shared/types';
import { cdpSetFileInputFiles, pause } from './cdp';
import { renderMarkdownToRichHtml } from './article-export';

/**
 * 知乎专栏「写文章」（zhihu）网页创作适配器。
 *
 * 参考知乎创作者指南（https://event.zhihu.com/tech-creator-guide/）与
 * RyanYipeng/SyncCaster（MIT，commit 7ba05f4870b9ae25d55ca8acdf1bfeba08045802）的知乎富文本实现：
 * - 首版接「写文章」（https://zhuanlan.zhihu.com/write）；
 * - 填入标题与 Draft.js 富文本正文（支持 HTML 粘贴及 Markdown 粘贴后的格式解析确认，严禁点击发布）；
 * - 读回核对标题、段落、链接（<a href>）与代码块（<pre>/<code>）；
 * - 从知乎草稿箱重开同一草稿（/p/<id>/edit）验证身份与完整结构；
 * - 复杂排版（表格/公式）或图片填入失败时明确提示人工补充并提供导出发布包回退。
 */

export { ZHIHU_EDITOR_URL, ZHIHU_DRAFTBOX_URL };

export interface ZhihuDomSnapshot {
  url: string;
  state: PlatformPageStatus['state'];
  hasTitleInput: boolean;
  hasRichEditor: boolean;
  hasSaveDraftButton: boolean;
  titleValue: string;
  bodyText: string;
  paragraphs: string[];
  links: Array<{ text: string; href: string }>;
  codeBlocks: string[];
  imageCount: number;
  autosaveText: string;
  draftId: string | null;
  draftEditUrl: string | null;
  captchaRequired: boolean;
  clientUpgradeRequired?: boolean;
  samePageSaveToken: string | null;
}

export interface ZhihuExpectedDraft {
  draftId?: string | null;
  draftEditUrl?: string | null;
  saveToken?: string | null;
}

const ZHIHU_ALLOWED_HOSTS = new Set(['zhuanlan.zhihu.com', 'www.zhihu.com', 'zhihu.com']);

export function extractZhihuDraftIdFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!ZHIHU_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const editMatch = parsed.pathname.match(/\/p\/([A-Za-z0-9_-]{3,64})\/edit(?:\/|$)/i);
    if (editMatch?.[1]) return editMatch[1];
    const draftMatch = parsed.pathname.match(/\/drafts\/([A-Za-z0-9_-]{3,64})(?:\/|$)/i);
    if (draftMatch?.[1]) return draftMatch[1];
    const qId = parsed.searchParams.get('draftId') || parsed.searchParams.get('draft_id');
    if (qId && qId.trim()) return qId.trim();
    return null;
  } catch {
    return null;
  }
}

export function extractZhihuUniqueEditUrl(rawUrl: string): string | null {
  const id = extractZhihuDraftIdFromUrl(rawUrl);
  if (!id) return null;
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return `https://zhuanlan.zhihu.com/p/${id}/edit`;
  }
}

function normalizeText(value: string): string {
  return String(value || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeCodeBlock(value: string): string {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

function normalizeHref(href: string): string {
  try {
    return new URL(href).toString().replace(/\/+$/, '');
  } catch {
    return String(href || '').trim().replace(/\/+$/, '');
  }
}

function zhihuFallbackSteps(extraWarnings: string[] = []): string[] {
  return [
    ...extraWarnings,
    '在左侧编辑栏点击「导出发布包」（包含 article.md、article.html 与本地图片）或「复制正文」。',
    '在右侧知乎专栏卡片完成手动登录或安全验证，打开 https://zhuanlan.zhihu.com/write。',
    '复杂排版（表格/公式/图片）请在知乎编辑页人工微调，确认无误后再由作者本人手动发布。'
  ];
}

export function evaluateZhihuStructureMatch(
  expectedTitle: string,
  expectedBodyMarkdown: string,
  actual: Pick<ZhihuDomSnapshot, 'titleValue' | 'bodyText' | 'paragraphs' | 'links' | 'codeBlocks'>
): {
  ok: boolean;
  titleMatched: boolean;
  paragraphsMatched: boolean;
  linksMatched: boolean;
  codeBlocksMatched: boolean;
  missingParagraphs: string[];
  missingLinks: string[];
  missingCodeBlocks: string[];
} {
  const parsed = renderMarkdownToRichHtml(expectedBodyMarkdown);
  const titleMatched = normalizeText(actual.titleValue) === normalizeText(expectedTitle);

  const actualBodyNorm = normalizeText(actual.bodyText);
  const actualParaNorms = actual.paragraphs.map(normalizeText).filter(Boolean);

  const missingParagraphs: string[] = [];
  for (const para of parsed.paragraphs) {
    const pNorm = normalizeText(para);
    if (!pNorm) continue;
    const found =
      actualParaNorms.some((a) => a.includes(pNorm) || pNorm.includes(a)) ||
      actualBodyNorm.includes(pNorm);
    if (!found) {
      missingParagraphs.push(pNorm.slice(0, 60));
    }
  }
  const paragraphsMatched = missingParagraphs.length === 0;

  const actualLinkHrefs = new Set(actual.links.map((l) => normalizeHref(l.href)));
  const missingLinks: string[] = [];
  for (const link of parsed.links) {
    const norm = normalizeHref(link.href);
    if (!actualLinkHrefs.has(norm)) {
      missingLinks.push(link.href);
    }
  }
  const linksMatched = missingLinks.length === 0;

  const actualCodes = actual.codeBlocks.map(normalizeCodeBlock).filter(Boolean);
  const missingCodeBlocks: string[] = [];
  for (const code of parsed.codeBlocks) {
    const normCode = normalizeCodeBlock(code);
    if (!normCode) continue;
    const found = actualCodes.some((ac) => ac === normCode || ac.includes(normCode));
    if (!found) {
      missingCodeBlocks.push(normCode.slice(0, 60));
    }
  }
  const codeBlocksMatched = missingCodeBlocks.length === 0;

  return {
    ok: titleMatched && paragraphsMatched && linksMatched && codeBlocksMatched,
    titleMatched,
    paragraphsMatched,
    linksMatched,
    codeBlocksMatched,
    missingParagraphs,
    missingLinks,
    missingCodeBlocks
  };
}

export async function snapshotZhihuDom(wc: WebContents): Promise<ZhihuDomSnapshot> {
  const url = wc.getURL() || '';
  if (wc.isDestroyed()) {
    return {
      url,
      state: 'unknown',
      hasTitleInput: false,
      hasRichEditor: false,
      hasSaveDraftButton: false,
      titleValue: '',
      bodyText: '',
      paragraphs: [],
      links: [],
      codeBlocks: [],
      imageCount: 0,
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
      const bodyTextAll = (document.body && document.body.innerText) ? document.body.innerText : '';
      const isVisible = (el) => {
        if (!el) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };

      const captchaRequired = Boolean(
        document.querySelector('.Captcha, [class*="Captcha"], #captcha') ||
        /安全验证|请完成验证|人机验证|点击图中/.test(bodyTextAll)
      );
      const clientUpgradeRequired = location.hostname === 'oia.zhihu.com' ||
        /升级(?:到|至)?(?:最新版本|最新版|客户端)|当前(?:浏览器|客户端)版本过低|请在知乎[ ]*App[ ]*中打开/.test(bodyTextAll);
      const loginHit =
        /\\/signin(?:[/?#]|$)/i.test(href) ||
        /\\/login(?:[/?#]|$)/i.test(href) ||
        Boolean(document.querySelector('.SignFlow, .SignContainer-content')) ||
        (/密码登录|验证码登录|扫码登录/.test(bodyTextAll) && !document.querySelector('[contenteditable="true"]'));

      const titleSelectors = [
        'textarea[placeholder*="标题"]',
        'input[placeholder*="标题"]',
        '.WriteIndex-titleInput textarea',
        '.WriteIndex-titleInput input',
        '.PostEditor-titleInput textarea',
        '.PostEditor-titleInput input'
      ];
      let titleEl = null;
      for (const sel of titleSelectors) {
        const cand = document.querySelector(sel);
        if (cand) { titleEl = cand; break; }
      }

      const editorSelectors = [
        '.public-DraftEditor-content[contenteditable="true"]',
        '.DraftEditor-editorContainer [contenteditable="true"]',
        '.PostEditor-content [contenteditable="true"]',
        '[data-contents="true"]',
        '[contenteditable="true"]'
      ];
      let editorEl = null;
      for (const sel of editorSelectors) {
        const cand = document.querySelector(sel);
        if (cand) { editorEl = cand; break; }
      }

      const paragraphs = [];
      const links = [];
      const codeBlocks = [];
      let bodyText = '';
      let imageCount = 0;

      if (editorEl) {
        bodyText = String(editorEl.innerText || editorEl.textContent || '');
        const codeEls = [...editorEl.querySelectorAll('pre, .public-DraftStyleDefault-pre, [data-block="true"] pre')];
        const seenCode = new Set();
        for (const pre of codeEls) {
          const text = String(pre.innerText || pre.textContent || '').trim();
          if (text && !seenCode.has(text)) {
            seenCode.add(text);
            codeBlocks.push(text);
          }
        }
        const blockEls = [...editorEl.querySelectorAll('h1, h2, h3, p, li, blockquote, [data-block="true"]')];
        const seenPara = new Set();
        for (const b of blockEls) {
          if (b.closest('pre, .public-DraftStyleDefault-pre')) continue;
          const t = String(b.innerText || b.textContent || '').replace(/\\s+/g, ' ').trim();
          if (t && !seenPara.has(t)) {
            seenPara.add(t);
            paragraphs.push(t);
          }
        }
        for (const a of [...editorEl.querySelectorAll('a[href]')]) {
          const hrefVal = a.getAttribute('href') || a.href || '';
          const textVal = (a.innerText || a.textContent || '').trim();
          if (/^https?:\\/\\//i.test(hrefVal)) {
            links.push({ text: textVal, href: hrefVal });
          }
        }
        imageCount = editorEl.querySelectorAll('img').length;
      }

      const buttons = [...document.querySelectorAll('button, [role="button"]')].filter(isVisible);
      const hasSaveDraftButton = buttons.some((b) => {
        const t = (b.innerText || b.textContent || '').replace(/\\s+/g, '').trim();
        return /(保存草稿|存草稿|存为草稿)/.test(t) && !/(发布|发表|投稿)/.test(t);
      });

      const statusCandidates = [...document.querySelectorAll('.WriteIndex-status, .PostEditor-status, [class*="SaveStatus"], [class*="draft"], header span, header div')]
        .map((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim())
        .filter((t) => t.length > 0 && t.length <= 60 && /(草稿已保存|已保存|自动保存|保存于)/.test(t));
      const autosaveText = statusCandidates[0] || '';

      const domDraftIdEl = document.querySelector('[data-draft-id]');
      const domDraftId = domDraftIdEl ? (domDraftIdEl.getAttribute('data-draft-id') || '').trim() : '';

      const isDraftbox = (/\\/creator\\/manage\\/creation\\/article/i.test(href) || /\\/drafts(?:[/?#]|$)/i.test(href)) && !editorEl;
      let state = 'unknown';
      if (loginHit || captchaRequired || clientUpgradeRequired) state = 'login_required';
      else if (titleEl && editorEl) state = 'editor_ready';
      else if (isDraftbox) state = 'draftbox';

      return {
        url: href,
        state,
        hasTitleInput: Boolean(titleEl),
        hasRichEditor: Boolean(editorEl),
        hasSaveDraftButton,
        titleValue: titleEl ? String(titleEl.value || '') : '',
        bodyText,
        paragraphs,
        links,
        codeBlocks,
        imageCount,
        autosaveText,
        domDraftId,
        captchaRequired,
        clientUpgradeRequired,
        samePageSaveToken: typeof window.__gaochuangZhihuSaveToken === 'string' ? window.__gaochuangZhihuSaveToken : null
      };
    })()`)) as Omit<ZhihuDomSnapshot, 'draftId' | 'draftEditUrl'> & { domDraftId: string };

    const urlDraftId = extractZhihuDraftIdFromUrl(raw.url);
    const draftId = urlDraftId || (raw.domDraftId || null);
    const draftEditUrl = extractZhihuUniqueEditUrl(raw.url) || (draftId ? `https://zhuanlan.zhihu.com/p/${draftId}/edit` : null);
    return {
      url: raw.url,
      state: raw.state,
      hasTitleInput: raw.hasTitleInput,
      hasRichEditor: raw.hasRichEditor,
      hasSaveDraftButton: raw.hasSaveDraftButton,
      titleValue: raw.titleValue,
      bodyText: raw.bodyText,
      paragraphs: raw.paragraphs,
      links: raw.links,
      codeBlocks: raw.codeBlocks,
      imageCount: raw.imageCount,
      autosaveText: raw.autosaveText,
      draftId,
      draftEditUrl,
      captchaRequired: raw.captchaRequired,
      clientUpgradeRequired: raw.clientUpgradeRequired,
      samePageSaveToken: raw.samePageSaveToken
    };
  } catch {
    return {
      url,
      state: 'unknown',
      hasTitleInput: false,
      hasRichEditor: false,
      hasSaveDraftButton: false,
      titleValue: '',
      bodyText: '',
      paragraphs: [],
      links: [],
      codeBlocks: [],
      imageCount: 0,
      autosaveText: '',
      draftId: null,
      draftEditUrl: null,
      captchaRequired: false,
      samePageSaveToken: null
    };
  }
}

export async function inspectZhihuPage(wc: WebContents): Promise<AdapterResult> {
  const snap = await snapshotZhihuDom(wc);
  return {
    ok: snap.state === 'editor_ready',
    status: snap.state,
    platform: 'zhihu',
    message:
      snap.clientUpgradeRequired && snap.state !== 'editor_ready'
        ? '知乎停在客户端升级或跳转页，未进入写文章。可在浏览器打开知乎创作中心，或在卡片内完成网页登录。'
        : snap.state === 'editor_ready'
        ? '知乎专栏「写文章」富文本编辑页已就绪。'
        : snap.captchaRequired
          ? '知乎页面触发安全验证，请由作者本人在网页手动完成验证。'
          : snap.state === 'login_required'
            ? '知乎尚未登录，请在右侧独立会话卡片手动登录。'
            : '请先在知乎卡片打开「写文章」页面（https://zhuanlan.zhihu.com/write）。',
    details: { ...snap },
    manualSteps: snap.state === 'editor_ready' ? undefined : zhihuFallbackSteps()
  };
}

async function appendBoundZhihuImages(wc: WebContents, paths: string[], beforeCount: number): Promise<boolean> {
  if (!paths.length || paths.some(file => !fs.existsSync(file))) return false;
  const marked = await wc.executeJavaScript(`(() => {
    if (location.origin !== 'https://zhuanlan.zhihu.com' ||
        !(location.pathname === '/write' || /^\\/p\\/\\d+\\/edit\\/?$/.test(location.pathname))) return false;
    const matches = [...document.querySelectorAll('input[type=file][accept]')].filter(input =>
      input.accept.startsWith('image/webp,image/jpg,') && input.accept.includes('image/png') &&
      input.multiple && !input.disabled);
    const editor = document.querySelector('.public-DraftEditor-content[contenteditable=true],.PostEditor-content [contenteditable=true],.DraftEditor-editorContainer [contenteditable=true]');
    if (matches.length !== 1 || !editor?.getClientRects().length) return false;
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const select = window.getSelection();
    if (!select) return false;
    select.removeAllRanges();
    select.addRange(range);
    matches[0].setAttribute('data-gaochuang-zhihu-body-image','true');
    return true;
  })()`, true).catch(() => false);
  if (!marked) return false;
  const attached = await cdpSetFileInputFiles(wc, 'input[data-gaochuang-zhihu-body-image="true"]', paths, false);
  if (!attached.ok) return false;
  const until = Date.now() + 22000;
  let matches = 0;
  do {
    await pause(350);
    const state = await snapshotZhihuDom(wc);
    if (state.captchaRequired || state.state !== 'editor_ready') return false;
    matches = state.imageCount === beforeCount + paths.length ? matches + 1 : 0;
    if (matches === 2) return true;
  } while (Date.now() < until);
  return false;
}

export async function fillZhihuDraft(
  wc: WebContents,
  draft: PlatformDraft,
  images: ImageAsset[] = []
): Promise<AdapterResult> {
  const title = (draft.title || '').replace(/[\r\n]+/g, ' ').trim();
  const body = String(draft.body || '').replace(/\r\n?/g, '\n').trim();
  if (!title || !body) {
    return {
      ok: false,
      status: 'invalid_draft',
      platform: 'zhihu',
      message: '知乎专栏文章标题与正文不能为空。'
    };
  }

  const snap = await snapshotZhihuDom(wc);
  if (snap.clientUpgradeRequired && snap.state !== 'editor_ready') {
    return {
      ok: false, status: 'client_upgrade_required', platform: 'zhihu',
      message: '知乎停在「升级客户端」或 App 跳转页，没有可写入的编辑器。本地稿已保留。',
      manualSteps: ['在桌面浏览器打开知乎创作中心 → 写文章；若内嵌页仍被限制，可复制正文或导出发布包。']
    };
  }
  if (snap.captchaRequired) {
    return {
      ok: false,
      status: 'verification_required',
      platform: 'zhihu',
      message: '知乎页面出现安全验证，稿窗不绕过验证；请作者手动完成后重试或导出发布包。',
      details: { url: snap.url },
      manualSteps: zhihuFallbackSteps()
    };
  }
  if (snap.state === 'login_required') {
    return {
      ok: false,
      status: 'login_required',
      platform: 'zhihu',
      message: '知乎尚未登录，请作者在右侧独立会话卡片中手动登录后再填入。',
      details: { url: snap.url },
      manualSteps: zhihuFallbackSteps()
    };
  }
  if (snap.state !== 'editor_ready') {
    return {
      ok: false,
      status: 'editor_not_ready',
      platform: 'zhihu',
      message: '未检测到知乎「写文章」富文本编辑器（页面可能改版或不在写作页），可导出本地发布包（含 HTML 与图片）手动导入。',
      details: { url: snap.url },
      manualSteps: zhihuFallbackSteps()
    };
  }

  const parsed = renderMarkdownToRichHtml(body);
  const selectedIds = new Set(draft.imageIds ?? []);
  const boundLocalImages = images.filter((img) => selectedIds.has(img.id));
  const warnings = [...parsed.complexWarnings];
  const existingText = !!(snap.titleValue.trim() || snap.bodyText.trim());
  const sameText = existingText && evaluateZhihuStructureMatch(title, body, snap).ok;
  if ((existingText && !sameText) || snap.imageCount > 0) {
    return { ok:false, status:'existing_content', platform:'zhihu',
      message:'知乎编辑页已有其他内容或图片，未覆盖。请从空白编辑页写入，或手动合并。' };
  }
  if (selectedIds.size !== boundLocalImages.length || boundLocalImages.some(img => !fs.existsSync(img.path))) {
    return { ok:false, status:'image_file_missing', platform:'zhihu',
      message:'知乎稿件关联的本地图片已找不到，未写入。请重新关联素材。' };
  }

  const fillOutcome = (sameText ? { ok:true, usedFallbackDom:false, parseClicked:false } : await wc.executeJavaScript(`(() => {
    const titleVal = ${JSON.stringify(title)};
    const htmlVal = ${JSON.stringify(parsed.html)};
    const plainVal = ${JSON.stringify(body)};

    const titleSelectors = [
      'textarea[placeholder*="标题"]',
      'input[placeholder*="标题"]',
      '.WriteIndex-titleInput textarea',
      '.WriteIndex-titleInput input',
      '.PostEditor-titleInput textarea',
      '.PostEditor-titleInput input'
    ];
    let titleEl = null;
    for (const sel of titleSelectors) {
      const cand = document.querySelector(sel);
      if (cand) { titleEl = cand; break; }
    }
    if (!titleEl) return { ok: false, reason: 'missing_title_input' };

    const proto = titleEl.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    titleEl.focus();
    if (setter) setter.call(titleEl, titleVal);
    else titleEl.value = titleVal;
    titleEl.dispatchEvent(new Event('input', { bubbles: true }));
    titleEl.dispatchEvent(new Event('change', { bubbles: true }));

    const editorSelectors = [
      '.public-DraftEditor-content[contenteditable="true"]',
      '.DraftEditor-editorContainer [contenteditable="true"]',
      '.PostEditor-content [contenteditable="true"]',
      '[data-contents="true"]',
      '[contenteditable="true"]'
    ];
    let editorEl = null;
    for (const sel of editorSelectors) {
      const cand = document.querySelector(sel);
      if (cand) { editorEl = cand; break; }
    }
    if (!editorEl) return { ok: false, reason: 'missing_rich_editor' };

    editorEl.focus();
    let pasted = false;
    try {
      const dt = new DataTransfer();
      dt.setData('text/html', htmlVal);
      dt.setData('text/plain', plainVal);
      const pasteEvent = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
      if (!pasteEvent.clipboardData) {
        Object.defineProperty(pasteEvent, 'clipboardData', { get: () => dt, configurable: true });
      }
      editorEl.dispatchEvent(pasteEvent);
      pasted = (editorEl.innerText || '').trim().length > 0;
    } catch {
      pasted = false;
    }

    if (!pasted) {
      // Fallback for non-Draft.js or simplified contenteditable targets
      editorEl.innerHTML = htmlVal;
      editorEl.dispatchEvent(new Event('input', { bubbles: true }));
    }

    // 仅点击明确的 Markdown 格式解析确认按钮（绝不命中发布/发表/投稿！）
    let parseClicked = false;
    const allButtons = [...document.querySelectorAll('button, [role="button"]')];
    const parseBtn = allButtons.find((btn) => {
      const t = (btn.innerText || btn.textContent || '').replace(/\\s+/g, '').trim();
      if (/(发布|发表|投稿|提交)/.test(t)) return false;
      return t.includes('确认并解析') || t.includes('解析为') || (t.includes('Markdown') && t.includes('解析'));
    });
    if (parseBtn) {
      parseBtn.click();
      parseClicked = true;
    }

    return { ok: true, usedFallbackDom: !pasted, parseClicked };
  })()`)) as { ok: boolean; usedFallbackDom?: boolean; parseClicked?: boolean; reason?: string };

  if (!fillOutcome?.ok) {
    return {
      ok: false,
      status: 'fill_failed',
      platform: 'zhihu',
      message: `知乎富文本填入受阻（${fillOutcome?.reason || 'DOM 异常'}），请使用「导出发布包」人工粘贴。`,
      manualSteps: zhihuFallbackSteps(warnings)
    };
  }

  await pause(300);
  let after = await snapshotZhihuDom(wc);
  const check = evaluateZhihuStructureMatch(title, body, after);

  if (!check.ok) {
    const failedParts = [
      !check.titleMatched ? '标题' : null,
      !check.paragraphsMatched ? `段落（缺 ${check.missingParagraphs.length} 处）` : null,
      !check.linksMatched ? `链接（缺 ${check.missingLinks.length} 处）` : null,
      !check.codeBlocksMatched ? `代码块（缺 ${check.missingCodeBlocks.length} 处）` : null
    ].filter(Boolean);
    return {
      ok: false,
      status: 'partial_fill_needs_manual',
      platform: 'zhihu',
      message: `知乎富文本已尝试填入，但回读发现以下部分不完整：${failedParts.join('、')}。建议在编辑页人工补充或点击「导出发布包」使用 article.html 辅助粘贴。`,
      details: {
        ...check,
        warnings,
        url: after.url
      },
      manualSteps: zhihuFallbackSteps(warnings)
    };
  }

  if (boundLocalImages.length) {
    const imagesVerified = await appendBoundZhihuImages(wc, boundLocalImages.map(img => img.path), after.imageCount);
    after = await snapshotZhihuDom(wc);
    if (!imagesVerified || !evaluateZhihuStructureMatch(title, body, after).ok) {
      return { ok:false, status:'inline_images_unverified', platform:'zhihu',
        message:'知乎文字已填入，但未能核对全部配图和正文。请检查右侧编辑页，未重复上传或发布。' };
    }
    return { ok:true, status:'filled_verified', platform:'zhihu',
      message: '知乎标题、正文和 '+boundLocalImages.length+' 张段内图片已回读，未发布。',
      details: { ...check, imageCount: after.imageCount, warnings } };
  }

  return {
    ok: true,
    status: 'filled',
    platform: 'zhihu',
    message:
      warnings.length > 0
        ? `已填入知乎专栏富文本并核对通过（标题、${parsed.paragraphs.length} 段文字、${parsed.links.length} 个链接、${parsed.codeBlocks.length} 处代码块）。另有 ${warnings.length} 项复杂排版/图片需人工核对。`
        : `已填入知乎专栏富文本并核对通过（标题、${parsed.paragraphs.length} 段文字、${parsed.links.length} 个链接、${parsed.codeBlocks.length} 处代码块）。最终发布由作者手动确认。`,
    details: {
      ...check,
      paragraphCount: parsed.paragraphs.length,
      linkCount: parsed.links.length,
      codeBlockCount: parsed.codeBlocks.length,
      warnings,
      draftId: after.draftId,
      draftEditUrl: after.draftEditUrl,
      url: after.url
    },
    manualSteps:
      warnings.length > 0
        ? zhihuFallbackSteps(warnings)
        : ['可点击「保存平台草稿」后从知乎草稿箱重开同一草稿核对，最终发布由作者本人在网页确认。']
  };
}

export async function saveZhihuDraft(wc: WebContents, draft: PlatformDraft): Promise<AdapterResult> {
  const before = await snapshotZhihuDom(wc);
  if (before.captchaRequired || before.state === 'login_required') {
    return {
      ok: false,
      status: before.captchaRequired ? 'verification_required' : 'login_required',
      platform: 'zhihu',
      message: before.captchaRequired
        ? '知乎页面触发安全验证，请作者手动完成后再存稿。'
        : '知乎登录已失效，请作者重新登录。',
      details: { url: before.url },
      manualSteps: zhihuFallbackSteps()
    };
  }
  if (before.state !== 'editor_ready') {
    return {
      ok: false,
      status: 'not_in_editor',
      platform: 'zhihu',
      message: '当前不在知乎「写文章」编辑页，无法保存草稿。',
      details: { url: before.url },
      manualSteps: zhihuFallbackSteps()
    };
  }

  const buttonProbe = (await wc.executeJavaScript(`(() => {
    const btns = [...document.querySelectorAll('button, [role="button"]')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const found = btns.find((el) => {
      const t = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      return /(保存草稿|存草稿|存为草稿)/.test(t);
    });
    return found ? { found: true, text: (found.innerText || found.textContent || '').replace(/\\s+/g, ' ').trim() } : { found: false, text: '' };
  })()`)) as { found: boolean; text: string };

  let actionUsed: 'explicit-button' | 'autosave-trigger' = 'autosave-trigger';
  if (buttonProbe.found) {
    const decision = decideFillOnlyClick('save_draft', buttonProbe.text);
    if (!decision.allowed) {
      return {
        ok: false,
        status: 'publish_guard_blocked',
        platform: 'zhihu',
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
    await wc.executeJavaScript(`(() => {
      const ed = document.querySelector('.public-DraftEditor-content[contenteditable="true"], [contenteditable="true"]');
      if (ed) ed.dispatchEvent(new Event('input', { bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
  }

  const saveToken = `zhihu_save_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  let after = before;
  for (let i = 0; i < 6; i += 1) {
    await pause(120);
    after = await snapshotZhihuDom(wc);
    if (after.draftId || /草稿已保存|已保存/.test(after.autosaveText)) {
      break;
    }
  }

  await wc.executeJavaScript(`(() => { window.__gaochuangZhihuSaveToken = ${JSON.stringify(saveToken)}; })()`).catch(() => null);

  const hasIdentity = Boolean(after.draftId || after.draftEditUrl);
  return {
    ok: true,
    status: 'draft_save_requested',
    platform: 'zhihu',
    message: hasIdentity
      ? `已请求知乎专栏存稿并记录草稿身份（ID：${after.draftId || '编辑地址'}），请从知乎草稿箱重开同一草稿核对。`
      : '已触发知乎专栏存稿，但尚未拿到唯一草稿 ID（仍在 /write 页），状态为「已请求存稿 · 待核对」，请先在草稿箱打开该稿。',
    details: {
      actionUsed,
      draftId: after.draftId,
      draftEditUrl: after.draftEditUrl,
      saveToken,
      autosaveText: after.autosaveText,
      savedTitle: normalizeText(after.titleValue) || normalizeText(draft.title),
      savedBody: draft.body,
      url: after.url
    },
    manualSteps: [
      '点击「打开草稿箱」前往知乎创作中心草稿列表。',
      '点击对应草稿「编辑」进入 /p/<id>/edit 页面后，再点击「核对重开页」验证标题、段落、链接与代码块。'
    ]
  };
}

export async function verifyZhihuReopenedDraft(
  wc: WebContents,
  draft: PlatformDraft,
  expected?: ZhihuExpectedDraft
): Promise<AdapterResult> {
  const snap = await snapshotZhihuDom(wc);
  if (snap.state !== 'editor_ready') {
    return {
      ok: false,
      status: 'not_in_editor',
      platform: 'zhihu',
      message: '当前不在知乎专栏文章编辑页，请先从知乎草稿箱重开该稿后再核对。',
      details: { url: snap.url, state: snap.state }
    };
  }

  const expectedDraftId = expected?.draftId?.trim() || null;
  const expectedEditUrl = expected?.draftEditUrl?.trim() || null;
  if (!expectedDraftId && !expectedEditUrl) {
    return {
      ok: false,
      status: 'identity_unverified',
      platform: 'zhihu',
      message: '缺少本次保存记录的知乎草稿 ID 或编辑地址，同名/同文案不足以确认草稿身份；请先在编辑页获取草稿 ID 后再重开核对。',
      details: { url: snap.url, actualDraftId: snap.draftId, actualEditUrl: snap.draftEditUrl }
    };
  }

  if (expected?.saveToken && snap.samePageSaveToken === expected.saveToken) {
    return {
      ok: false,
      status: 'reopen_required',
      platform: 'zhihu',
      message: '当前仍停留在原保存页面，尚未从知乎草稿箱重新打开该稿，不能标记已核对。',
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
      platform: 'zhihu',
      message: `重开的不是同一条知乎草稿（期望 ID：${expectedDraftId || expectedEditUrl}，当前：${snap.draftId || snap.url}）。`,
      details: {
        expectedDraftId,
        actualDraftId: snap.draftId,
        expectedEditUrl,
        actualEditUrl: snap.draftEditUrl
      }
    };
  }

  const check = evaluateZhihuStructureMatch(draft.title, draft.body, snap);
  if (!check.ok) {
    const diffs = [
      !check.titleMatched ? '标题' : null,
      !check.paragraphsMatched ? '段落' : null,
      !check.linksMatched ? '链接' : null,
      !check.codeBlocksMatched ? '代码块' : null
    ].filter(Boolean);
    return {
      ok: false,
      status: 'reopen_mismatch',
      platform: 'zhihu',
      message: `已重开同一知乎草稿（ID：${snap.draftId}），但以下结构核对不通过：${diffs.join('、')}。`,
      details: {
        draftId: snap.draftId,
        draftEditUrl: snap.draftEditUrl,
        ...check
      }
    };
  }

  return {
    ok: true,
    status: 'reopen_verified',
    platform: 'zhihu',
    message: `知乎专栏同稿重开核对通过（ID：${snap.draftId}，标题、段落、链接与代码块均一致）。最终发布请由作者在网页确认。`,
    details: {
      draftId: snap.draftId,
      draftEditUrl: snap.draftEditUrl,
      ...check
    }
  };
}
