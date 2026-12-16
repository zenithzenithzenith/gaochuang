import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arrangeWorkflowCards,
  computeFocusedCardLayout,
  computeWorkflowChoreographyTimings,
  sampleWorkflowLanding,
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

test('工作流按平台逐张落位，12 张卡片在主进程等待期限内完成', () => {
  for (let count = 1; count <= 12; count++) {
    const t = computeWorkflowChoreographyTimings(count);
    assert.ok(t.cardDurationMs >= 620 && t.cardDurationMs <= 820);
    if (count > 1) assert.ok(t.staggerMs >= t.cardDurationMs + 60);
    const last = t.cardStartOffsetMs + (count - 1) * t.staggerMs + t.cardDurationMs;
    assert.ok(t.totalDurationMs >= last && t.totalDurationMs < 10000);
  }
});

test('逐卡落位从静止起步，最后约四分之一时长轻弹，不越八像素卡槽间距', () => {
  assert.deepEqual(sampleWorkflowLanding(0), {approach:0,reboundPx:0});
  assert.deepEqual(sampleWorkflowLanding(1), {approach:1,reboundPx:0});
  assert.equal(sampleWorkflowLanding(.76).approach,1);
  let prev=0, rebounded=false;
  for(let i=0;i<=100;i++){
    const f=sampleWorkflowLanding(i/100);
    assert.ok(f.approach>=prev); prev=f.approach;
    assert.ok(Math.abs(f.reboundPx)<5);
    if(Math.abs(f.reboundPx)>.5) rebounded=true;
  }
  assert.ok(rebounded);
});

test('重新排列保留用户已经手调的网页缩放', () => {
  const { cards }=arrangeWorkflowCards(['xhs','csdn'],[baseCard],1520,940,524);
  assert.equal(cards.find(c=>c.platform==='xhs').userZoom,.85);
  assert.equal(cards.find(c=>c.platform==='csdn').userZoom,1);
});
