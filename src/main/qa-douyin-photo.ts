import fs from 'node:fs';
import path from 'node:path';
import type { PlatformDraft } from '../shared/types';
import { fillDouyinArticleDraft, inspectDouyinArticleEntry, isOfficialDouyinArticleEntry } from './adapters/douyin-article';
import type { AdapterWebContentsLike } from './adapters/video-adapter-contract';
import { summarizeEditorFill } from './editor-card-diagnostic';
import { observeEditorOperations } from './editor-document';

type Target = { wc: AdapterWebContentsLike; key: () => string | null; ready: () => boolean };
type Context = {
  enabled: boolean; latch: { used: boolean }; temp: string;
  lock: () => (() => void) | null; target: () => Target | null;
  testJpeg: () => Buffer;
  inspect?: typeof inspectDouyinArticleEntry; fill?: typeof fillDouyinArticleDraft;
};

const reasonNames = new Set([
  'filled_awaiting_confirm','photo_preview_unverified','photo_caption_pending','editor_unavailable',
  'editor_not_ready','photo_handoff_unverified','write_unconfirmed','field_fill_failed','invalid_draft'
]);

export async function runDouyinPhotoQa(ctx: Context) {
  if (!ctx.enabled || ctx.latch.used) return { stage: 'not_armed_or_used', attempted: false };
  ctx.latch.used = true;
  const unlock = ctx.lock();
  if (!unlock) return { stage: 'busy', attempted: false };
  let attempted = false;
  try {
    const t = ctx.target();
    if (!t || t.wc.isDestroyed() || !t.wc.debugger) return { stage: 'no_native_card', attempted };
    if (!t.ready()) return { stage: 'card_not_interactive', attempted };
    if (!isOfficialDouyinArticleEntry(t.wc.getURL(), 'upload')) return { stage: 'not_upload_route', attempted };
    const key = t.key();
    if (!key) return { stage: 'no_document', attempted };
    const state = await (ctx.inspect ?? inspectDouyinArticleEntry)(t.wc, 'photo');
    if (t.key() !== key || !t.ready() || !state.official || !state.visible ||
        state.entry !== 'photo_picker' || state.photoInputs !== 1 || state.nonblank ||
        state.verification || state.accessLimited) return { stage: 'not_blank_photo_picker', attempted };

    const bytes = ctx.testJpeg();
    if (bytes.length < 50 || bytes.length > 1_000_000 || bytes[0] !== 255 || bytes[1] !== 216 ||
        bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return { stage: 'invalid_synthetic_image', attempted };
    const folder = fs.mkdtempSync(path.join(ctx.temp, 'gaochuang-photo-qa-'));
    const file = path.join(folder, 'synthetic-solid.jpg');
    fs.writeFileSync(file, bytes, { flag: 'wx' });
    const img = { id: 'qa-solid-photo', name: 'synthetic-solid.jpg', path: file, sizeBytes: bytes.length };
    const draft: PlatformDraft = { platform: 'douyin', title: '稿窗单次图文测试',
      body: '这是一条合成的测试配文。\n\n检查空行与第二段是否完整。', imageIds: [img.id], topics: [],
      updatedAt: null, generatedBy: 'manual', modelLabel: '', videoAssetId: null };

    const debug = t.wc.debugger;
    let handedOff = false;
    const scope: AdapterWebContentsLike = {
      isDestroyed: () => t.wc.isDestroyed(),
      getURL: () => t.wc.getURL(),
      loadURL: async () => { throw new Error('QA cannot navigate'); },
      executeJavaScript: (code, gesture) => t.wc.executeJavaScript(code, gesture),
      debugger: {
        isAttached: () => debug.isAttached(),
        attach: version => debug.attach(version),
        detach: () => debug.detach(),
        sendCommand: async (method, args) => {
          if (!['DOM.enable','DOM.getDocument','DOM.querySelectorAll','DOM.setFileInputFiles'].includes(method)) throw new Error('QA command rejected');
          if (method === 'DOM.setFileInputFiles') {
            if (handedOff || t.key() !== key || !t.ready() ||
                !isOfficialDouyinArticleEntry(t.wc.getURL(), 'upload') ||
                !Array.isArray(args?.files) || args.files.length !== 1 || args.files[0] !== file) throw new Error('QA handoff rejected');
            handedOff = true;
          }
          return debug.sendCommand(method, args);
        }
      }
    };
    const observer = observeEditorOperations(scope, t.key);
    if (t.key() !== key || !t.ready()) return { stage: 'document_changed', attempted };
    attempted = true;
    const result = await (ctx.fill ?? fillDouyinArticleDraft)(observer.wc, draft, [img]).catch(() => null);
    const receipt = { stage: result ? 'adapter_returned' : 'adapter_interrupted', attempted, handedOff,
      status: result && reasonNames.has(result.status) ? result.status : 'other',
      ok: result?.ok === true && Boolean(observer.verifiedKey()),
      metrics: result ? summarizeEditorFill(result) : null };
    fs.writeFileSync(path.join(folder, 'receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx' });
    return receipt;
  } catch {
    return { stage: 'interrupted', attempted };
  } finally {
    unlock();
  }
}
