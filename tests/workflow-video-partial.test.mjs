import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { editorWriteOutcome, isRecordedWorkflowWrite } from '../dist-electron/shared/creator-prototype.js';

const partial = {
  ok: false, platform: 'wechat-channels', status: 'upload_preview_only', message: '',
  details: { descriptionVerified: true, videoUploadVerified: false, hasMediaPreview: true }
};
test('confirmed Channels caption and preview is recorded but not a successful upload', () => {
  assert.equal(editorWriteOutcome(partial), 'partial');
  assert.equal(isRecordedWorkflowWrite('partial'), true);
  assert.equal(isRecordedWorkflowWrite('written'), true);
  for (const state of [undefined, 'queued', 'writing', 'blocked']) assert.equal(isRecordedWorkflowWrite(state), false);
  assert.equal(editorWriteOutcome({ ...partial, ok: true, status: 'filled' }), 'written');
  assert.equal(editorWriteOutcome({ ...partial, platform: 'douyin' }), 'blocked');
  assert.equal(editorWriteOutcome({ ...partial, status: 'editor_changed' }), 'blocked');
  for (const key of Object.keys(partial.details)) {
    const details = { ...partial.details, [key]: undefined };
    assert.equal(editorWriteOutcome({ ...partial, details }), 'blocked');
  }
});

test('workflow records partial on matching page, skips that receipt on retry, counts full receipts separately', () => {
  const main = fs.readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8');
  const batch = fs.readFileSync(new URL('../src/shared/workflow-batch.ts', import.meta.url), 'utf8');
  assert.match(main, /validateWorkflowBatchRequest\(request,/);
  assert.match(main, /isPartialOnCurrentPage:/);
  assert.match(main, /receipt\.draftKey === draftKey && receipt\.pageKey === platforms\.get\(platform\)\?\.editorDocument\.key\(\)/);
  assert.match(main, /state !== 'blocked' && result\.editorKey && result\.editorKey === platforms\.get\(platform\)\?\.editorDocument\.key\(\)/);
  assert.match(main, /selectedReceipts\.filter\(\(receipt\) => receipt\.state === 'written'\)/);
  assert.match(main, /ok: pending === 0 && partial === 0/);
  assert.match(batch, /if \(ctx\.isPartialOnCurrentPage\(platformId\)\)/);
  assert.match(batch, /receiptForCurrentRun\?\.state === 'partial'/);
  assert.match(batch, /isRecordedWorkflowWrite\(receiptForCurrentRun\.state\)/);
});
