import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeFocusedCardLayout,
  computeWorkflowChoreographyTimings,
  TITLEBAR_CLIP_Y
} from '../dist-electron/shared/workspace-layout.js';

const baseCard = {
  platform: 'xhs',
  displayName: '小红书',
  left: 120,
  top: 140,
  width: 560,
  height: 620,
  expandedHeight: 620,
  collapsed: false,
  zOrder: 12,
  userZoom: 0.85
};

test('聚焦模式在左侧栏展开、胶囊态、隐藏态下正确预留空间并保留顶栏与底栏净空', () => {
  const expanded = computeFocusedCardLayout(baseCard, 1520, 940, 'expanded', 40);
  assert.equal(expanded.camera.zoom, 1);
  assert.equal(expanded.card.collapsed, false);
  assert.equal(expanded.card.top, TITLEBAR_CLIP_Y + 8);
  assert.equal(expanded.card.left, 544);
  assert.equal(expanded.card.width, 1520 - 544 - 12);
  assert.equal(expanded.card.height, 940 - (TITLEBAR_CLIP_Y + 8) - 24);
  assert.equal(expanded.card.zOrder, 40);

  const pill = computeFocusedCardLayout(baseCard, 1520, 940, 'pill', 40);
  assert.equal(pill.card.left, 12);
  assert.equal(pill.card.width, 1520 - 24);
  assert.equal(pill.card.height, expanded.card.height);

  const hidden = computeFocusedCardLayout(baseCard, 1520, 940, 'hidden', 40);
  assert.equal(hidden.card.left, 12);
  assert.equal(hidden.card.width, 1520 - 24);

  // Original card object must never be mutated
  assert.equal(baseCard.left, 120);
  assert.equal(baseCard.width, 560);
});

test('工作流编排动画节奏在 1、4、7、12 个平台下均满足错开 50~80ms、单卡 400~600ms、总时长约 1~2s', () => {
  for (const count of [1, 4, 7, 12]) {
    const t = computeWorkflowChoreographyTimings(count);
    assert.ok(t.cardDurationMs >= 400 && t.cardDurationMs <= 600, `count=${count} cardDuration=${t.cardDurationMs}`);
    if (count > 1) {
      assert.ok(t.staggerMs >= 50 && t.staggerMs <= 80, `count=${count} stagger=${t.staggerMs}`);
    }
    // Combined with ~140ms main-process dock/bottom-bar lead, total sits cleanly inside ~1.0s..2.0s
    const totalWithLead = t.totalDurationMs + 140;
    assert.ok(totalWithLead >= 950 && totalWithLead <= 2100, `count=${count} totalWithLead=${totalWithLead}`);
  }
});
