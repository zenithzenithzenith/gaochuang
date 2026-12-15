import test from 'node:test';
import assert from 'node:assert/strict';
import { canStartNativeDraftFill } from '../dist-electron/main/webview-card.js';

test('native filling only starts in a visible card and a visible current document', () => {
  assert.equal(canStartNativeDraftFill(true, false, true, true), true);
  assert.equal(canStartNativeDraftFill(false, false, true, true), false);
  assert.equal(canStartNativeDraftFill(true, true, true, true), false);
  assert.equal(canStartNativeDraftFill(true, false, false, true), false);
  assert.equal(canStartNativeDraftFill(true, false, true, false), false);
});
