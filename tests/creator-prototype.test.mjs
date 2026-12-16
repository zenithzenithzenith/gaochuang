import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeCreatorPanelGeometry,
  computeCreatorMotionFrame,
  CREATOR_DROP,
  creatorViewBounds,
  CREATOR_SHADOW_INSET,
  formatStrictDropOutput,
  resolveNoteDropTarget,
  TITLEBAR_HEIGHT
} from '../dist-electron/shared/creator-prototype.js';

test('creator cut and paint interpolate from the settled sheet to the bottom drop without overshoot', () => {
  for (const [w,h] of [[640,410],[550,280],[580,388]]) {
    let priorW=w, priorH=h;
    for (let i=0;i<=100;i++) {
      const f=computeCreatorMotionFrame(w,h,i/100);
      assert.ok(w*f.sx <= priorW+1e-6 && h*f.sy <= priorH+1e-6);
      assert.ok(f.rx <= w/2 && f.ry <= h);
      priorW=w*f.sx; priorH=h*f.sy;
    }
    assert.ok(Math.abs(priorW-CREATOR_DROP.width)<1e-6);
    assert.ok(Math.abs(priorH-CREATOR_DROP.height)<1e-6);
  }
});
function makeWorkspaceSnapshot(overrides = {}) {
  return {
    canvasRect: { x: 0, y: 0, width: 1520, height: 940 },
    camera: { panX: 0, panY: 0, zoom: 1 },
    cards: [
      {
        platform: 'xhs',
        displayName: '小红书',
        x: 24,
        y: 44,
        width: 700,
        height: 820,
        visible: true,
        collapsed: false,
        zOrder: 11
      },
      {
        platform: 'csdn',
        displayName: 'CSDN',
        x: 742,
        y: 44,
        width: 700,
        height: 820,
        visible: true,
        collapsed: false,
        zOrder: 12
      }
    ],
    ...overrides
  };
}

test('creator remains flush with the bottom edge when resting and open', () => {
  // Standard desktop 1520x940 @ 100% DPI
  const collapsed = computeCreatorPanelGeometry({ width: 1520, height: 940 }, false, 1);
  const expanded = computeCreatorPanelGeometry({ width: 1520, height: 940 }, true, 1);
  assert.equal(Math.abs(collapsed.x + collapsed.width / 2 - 760) <= 1, true);
  assert.equal(Math.abs(expanded.x + expanded.width / 2 - 760) <= 1, true);
  assert.deepEqual([collapsed.width, collapsed.height], [380, 18]);
  assert.equal(collapsed.y + collapsed.height, 940);
  assert.equal(expanded.y + expanded.height, 940);
  assert.ok(expanded.y >= TITLEBAR_HEIGHT + 8);
  assert.equal(expanded.compact, false);

  // 1920x1080 @ 150% Windows DPI => ~1280x680 logical work area
  const dpi150 = computeCreatorPanelGeometry({ width: 1280, height: 680 }, true, 1.5);
  assert.equal(dpi150.compact, true);
  assert.equal(dpi150.dpiScale, 1.5);
  assert.ok(dpi150.x >= 14);
  assert.ok(dpi150.x + dpi150.width <= 1280 - 14);
  assert.ok(dpi150.y >= TITLEBAR_HEIGHT + 8);
  assert.equal(dpi150.y + dpi150.height, 680);

  // Narrow window 740x560 @ 150% DPI
  const narrow = computeCreatorPanelGeometry({ width: 740, height: 560 }, true, 1.5);
  assert.equal(narrow.compact, true);
  assert.ok(narrow.width <= 740 - 28);
  assert.ok(narrow.x >= 14);
  assert.ok(narrow.y >= TITLEBAR_HEIGHT + 8);
  assert.equal(narrow.y + narrow.height, 560);
});

test('creator shadow fits outside the active area without lifting the base or crossing window edges', () => {
  for (const size of [{ width: 320, height: 360 }, { width: 720, height: 540 }, { width: 1520, height: 940 }]) {
    for (const open of [false, true]) {
      const panel = computeCreatorPanelGeometry(size, open);
      const view = creatorViewBounds(panel);
      assert.ok(view.x >= 0 && view.x + view.width <= size.width);
      assert.ok(view.y >= TITLEBAR_HEIGHT);
      assert.equal(view.y + view.height, size.height);
      assert.equal(panel.x - view.x, CREATOR_SHADOW_INSET);
      assert.equal(panel.y - view.y, CREATOR_SHADOW_INSET);
      assert.equal(view.width, panel.width + 2 * CREATOR_SHADOW_INSET);
    }
  }
});

test('both motion directions cover the editor and the entire resting drop', () => {
  for (const size of [{ width: 1520, height: 940 }, { width: 761, height: 560 }, { width: 320, height: 360 }]) {
    const drop = computeCreatorPanelGeometry(size, false, 1.5);
    const editor = computeCreatorPanelGeometry(size, true, 1.5);
    const motion = computeCreatorPanelGeometry(size, false, 1.5, true);
    assert.deepEqual(motion, computeCreatorPanelGeometry(size, true, 1.5, true));
    assert.equal(motion.y, editor.y);
    assert.equal(motion.y + motion.height, size.height);
    assert.equal(drop.y + drop.height, size.height);
    assert.ok(motion.x <= drop.x && motion.x + motion.width >= drop.x + drop.width);
  }
});

test('resolveNoteDropTarget hits blank canvas with camera transform, topmost overlapping card, ignores collapsed cards, and handles outside/dock', () => {
  const dockExpanded = { x: 12, y: 42, width: 392, height: 880 };

  // 1. Inside expanded left dock -> dock-origin
  const onDock = resolveNoteDropTarget(
    200,
    240,
    { width: 1520, height: 940 },
    makeWorkspaceSnapshot(),
    dockExpanded
  );
  assert.equal(onDock.kind, 'dock-origin');

  // 2. Outside window & inside titlebar -> outside-window
  assert.equal(
    resolveNoteDropTarget(-5, 300, { width: 1520, height: 940 }, makeWorkspaceSnapshot(), null).kind,
    'outside-window'
  );
  assert.equal(
    resolveNoteDropTarget(500, 20, { width: 1520, height: 940 }, makeWorkspaceSnapshot(), null).kind,
    'outside-window'
  );
  assert.equal(
    resolveNoteDropTarget(1525, 300, { width: 1520, height: 940 }, makeWorkspaceSnapshot(), null).kind,
    'outside-window'
  );

  // 3. Blank canvas gap between cards (x=730, y=500) -> outputs canvas coordinates with camera pan/zoom
  const pannedSnap = makeWorkspaceSnapshot({
    camera: { panX: 100, panY: 50, zoom: 0.5 }
  });
  const onBlank = resolveNoteDropTarget(730, 500, { width: 1520, height: 940 }, pannedSnap, dockExpanded);
  assert.equal(onBlank.kind, 'canvas-blank');
  assert.equal(onBlank.canvasX, 1260); // (730 - 100) / 0.5
  assert.equal(onBlank.canvasY, 900); // (500 - 50) / 0.5
  assert.deepEqual(formatStrictDropOutput(onBlank), { canvasX: 1260, canvasY: 900 });

  // 4. Overlapping cards: CSDN above XHS -> hits CSDN and outputs ONLY platformId
  const overlapCsdnTop = makeWorkspaceSnapshot({
    cards: [
      {
        platform: 'xhs',
        displayName: '小红书',
        x: 420,
        y: 80,
        width: 520,
        height: 600,
        visible: true,
        collapsed: false,
        zOrder: 20
      },
      {
        platform: 'csdn',
        displayName: 'CSDN',
        x: 520,
        y: 120,
        width: 520,
        height: 600,
        visible: true,
        collapsed: false,
        zOrder: 25
      }
    ]
  });
  const hitCsdn = resolveNoteDropTarget(600, 300, { width: 1520, height: 940 }, overlapCsdnTop, dockExpanded);
  assert.equal(hitCsdn.kind, 'platform-card');
  assert.equal(hitCsdn.platformId, 'csdn');
  assert.deepEqual(formatStrictDropOutput(hitCsdn), { platformId: 'csdn' });
  assert.deepEqual(Object.keys(formatStrictDropOutput(hitCsdn)), ['platformId']);

  // 5. Overlapping cards: XHS brought above CSDN -> hits XHS
  const overlapXhsTop = makeWorkspaceSnapshot({
    cards: [
      { ...overlapCsdnTop.cards[0], zOrder: 30 },
      { ...overlapCsdnTop.cards[1], zOrder: 25 }
    ]
  });
  const hitXhs = resolveNoteDropTarget(600, 300, { width: 1520, height: 940 }, overlapXhsTop, dockExpanded);
  assert.equal(hitXhs.kind, 'platform-card');
  assert.equal(hitXhs.platformId, 'xhs');
  assert.deepEqual(formatStrictDropOutput(hitXhs), { platformId: 'xhs' });

  // 6. Topmost card collapsed -> falls through to underlying visible card or blank canvas
  const xhsCollapsed = makeWorkspaceSnapshot({
    cards: [
      { ...overlapXhsTop.cards[0], collapsed: true, visible: false },
      { ...overlapXhsTop.cards[1], zOrder: 25 }
    ]
  });
  const hitBehind = resolveNoteDropTarget(600, 300, { width: 1520, height: 940 }, xhsCollapsed, dockExpanded);
  assert.equal(hitBehind.kind, 'platform-card');
  assert.equal(hitBehind.platformId, 'csdn');
});
