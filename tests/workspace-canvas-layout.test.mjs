import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { KNOWN_PLATFORM_IDS } from '../dist-electron/shared/creator-contract.js';
import { resolveNoteDropTarget } from '../dist-electron/shared/creator-prototype.js';
import {
  applyWorkspaceLayoutUpdate,
  migrateProjectDocument,
  sanitizeWorkspaceLayout
} from '../dist-electron/shared/project-migration.js';
import {
  buildInitialCardsForViewport,
  buildWorkspaceLayoutSnapshot,
  clampCameraToBoard,
  clampCardResize,
  clampCardToBoard,
  clampGroupDragDelta,
  clampNoteResize,
  clampNoteToBoard,
  computeWorkflowBoardBounds,
  DEFAULT_NOTE_HEIGHT,
  DEFAULT_NOTE_WIDTH,
  isWorkspaceFoldCorner,
  LOGO_TILE_SIZE,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  MIN_CARD_H,
  MIN_CARD_W,
  placeSingleNewCardWithinBoard,
  TITLEBAR_CLIP_Y
} from '../dist-electron/shared/workspace-layout.js';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';

test('the invisible fold corner stays screen-sized without taking over a small card', () => {
  for (const zoom of [0.21, 1, 2]) {
    assert.equal(isWorkspaceFoldCorner(12, 12, 560 * zoom, 460 * zoom), true);
    assert.equal(isWorkspaceFoldCorner(48, 15, 560 * zoom, 460 * zoom), false);
    assert.equal(isWorkspaceFoldCorner(15, 48, 560 * zoom, 460 * zoom), false);
  }
  assert.equal(isWorkspaceFoldCorner(-1, 5, 560, 460), false);
  assert.equal(isWorkspaceFoldCorner(5, -1, 560, 460), false);
  assert.equal(isWorkspaceFoldCorner(32, 24, 64, 48), false);
  assert.equal(isWorkspaceFoldCorner(31, 23, 64, 48), true);
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_CANVAS_SOURCE = path.join(HERE, '..', 'src', 'renderer', 'components', 'WorkspaceCanvas.tsx');
const STYLES_SOURCE = path.join(HERE, '..', 'src', 'renderer', 'styles.css');

function makeTempDir(t, prefix = 'gaochuang-layout-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('top workspace platform chip bar UI is removed from WorkspaceCanvas and styles.css', () => {
  const canvasSrc = fs.readFileSync(WORKSPACE_CANVAS_SOURCE, 'utf8');
  const cssSrc = fs.readFileSync(STYLES_SOURCE, 'utf8');
  assert.doesNotMatch(canvasSrc, /workspace-platform-bar|ws-platform-chip/);
  assert.doesNotMatch(cssSrc, /\.workspace-platform-bar\b|\.ws-platform-chip\b/);
});

test('minimum camera zoom is 20% and 20% viewport defines the exact workflow board boundary', () => {
  assert.equal(MIN_CAMERA_ZOOM, 0.2);
  assert.equal(MAX_CAMERA_ZOOM, 2.0);

  const vw = 1520;
  const vh = 940;
  const board = computeWorkflowBoardBounds(vw, vh);

  assert.equal(board.minX, 0);
  assert.equal(board.minY, TITLEBAR_CLIP_Y);
  assert.equal(board.width, vw / MIN_CAMERA_ZOOM);
  assert.equal(board.height, (vh - TITLEBAR_CLIP_Y) / MIN_CAMERA_ZOOM);
  assert.equal(board.maxX, board.minX + board.width);
  assert.equal(board.maxY, board.minY + board.height);

  // Attempting to zoom below 20% clamps cleanly to 20%, and the entire board fills the viewport exactly
  const zoomedOut = clampCameraToBoard({ panX: -99999, panY: 99999, zoom: 0.05 }, vw, vh, board);
  assert.equal(zoomedOut.zoom, 0.2);
  assert.equal(zoomedOut.panX, 0);
  // Top of board projects to TITLEBAR_CLIP_Y; bottom projects to vh
  assert.ok(Math.abs(zoomedOut.panY + board.minY * zoomedOut.zoom - TITLEBAR_CLIP_Y) < 0.2);
  assert.ok(Math.abs(zoomedOut.panY + board.maxY * zoomedOut.zoom - vh) < 0.2);

  // At 100%, default { panX: 0, panY: 0, zoom: 1 } is valid and panning cannot escape board bounds
  const reset = clampCameraToBoard({ panX: 0, panY: 0, zoom: 1 }, vw, vh, board);
  assert.deepEqual(reset, { panX: 0, panY: 0, zoom: 1 });

  const overLeft = clampCameraToBoard({ panX: 500, panY: 500, zoom: 1 }, vw, vh, board);
  assert.equal(overLeft.panX, 0);
  assert.equal(overLeft.panY, 0);

  const overRight = clampCameraToBoard({ panX: -99999, panY: -99999, zoom: 1 }, vw, vh, board);
  assert.equal(overRight.panX, vw - board.maxX);
  assert.equal(overRight.panY, vh - board.maxY);

  // At 200%, board top aligns right below titlebar when panned all the way up
  const zoomedInTop = clampCameraToBoard({ panX: 500, panY: 500, zoom: 2.0 }, vw, vh, board);
  assert.equal(zoomedInTop.zoom, 2.0);
  assert.equal(zoomedInTop.panX, 0);
  assert.equal(zoomedInTop.panY + board.minY * zoomedInTop.zoom, TITLEBAR_CLIP_Y);
});

test('no platform card, collapsed tile, sticky note, drag, resize, or drop can exceed the 20% board boundary', () => {
  const vw = 1520;
  const vh = 940;
  const board = computeWorkflowBoardBounds(vw, vh);

  // 1. Expanded card clamped on all 4 sides and oversized dimensions capped
  const badCard = {
    platform: 'xhs',
    displayName: '小红书',
    left: -500,
    top: -100,
    width: 99999,
    height: 99999,
    expandedHeight: 99999,
    collapsed: false,
    zOrder: 15,
    userZoom: 5
  };
  const clampedCard = clampCardToBoard(badCard, board);
  assert.equal(clampedCard.left, board.minX);
  assert.equal(clampedCard.top, board.minY);
  assert.equal(clampedCard.width, board.width);
  assert.equal(clampedCard.height, board.height);
  assert.equal(clampedCard.userZoom, 2);

  const farBottomRight = clampCardToBoard({ ...badCard, left: 99999, top: 99999, width: 660, height: 780 }, board);
  assert.equal(farBottomRight.left + farBottomRight.width, board.maxX);
  assert.equal(farBottomRight.top + farBottomRight.height, board.maxY);

  // 2. Collapsed tile stays strictly inside board
  const farCollapsed = clampCardToBoard(
    { ...badCard, left: 99999, top: 99999, width: 660, height: 780, collapsed: true },
    board
  );
  assert.equal(farCollapsed.left + LOGO_TILE_SIZE, board.maxX);
  assert.equal(farCollapsed.top + LOGO_TILE_SIZE, board.maxY);

  // 3. Sticky note clamped on all 4 sides
  const clampedNoteMin = clampNoteToBoard({ canvasX: -400, canvasY: -200 }, board);
  assert.equal(clampedNoteMin.canvasX, board.minX);
  assert.equal(clampedNoteMin.canvasY, board.minY);

  const clampedNoteMax = clampNoteToBoard({ canvasX: 99999, canvasY: 99999, width: 300, height: 220 }, board);
  assert.equal(clampedNoteMax.canvasX + 300, board.maxX);
  assert.equal(clampedNoteMax.canvasY + 220, board.maxY);

  // 4. Rigid-body group drag preserves relative offset and halts at board boundary
  const boxes = [
    { left: 100, top: 100, width: 660, height: 780 },
    { left: 900, top: 100, width: 248, height: 194 }
  ];
  const leftStop = clampGroupDragDelta(-5000, -5000, boxes, board);
  assert.equal(boxes[0].left + leftStop.dx, board.minX);
  assert.equal(boxes[0].top + leftStop.dy, board.minY);
  assert.equal((boxes[1].left + leftStop.dx) - (boxes[0].left + leftStop.dx), 800);

  const rightStop = clampGroupDragDelta(50000, 50000, boxes, board);
  assert.equal(boxes[1].left + rightStop.dx + boxes[1].width, board.maxX);
  assert.equal(boxes[0].top + rightStop.dy + boxes[0].height, board.maxY);

  // 5. 8-direction card & note resize stays strictly inside board
  for (const dir of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
    const rCard = clampCardResize({ left: 100, top: 100, width: 660, height: 780 }, dir, -99999, -99999, board);
    assert.ok(rCard.left >= board.minX && rCard.left + rCard.width <= board.maxX);
    assert.ok(rCard.top >= board.minY && rCard.top + rCard.height <= board.maxY);
    assert.ok(rCard.width >= MIN_CARD_W && rCard.height >= MIN_CARD_H);

    const rCardPos = clampCardResize({ left: 100, top: 100, width: 660, height: 780 }, dir, 99999, 99999, board);
    assert.ok(rCardPos.left >= board.minX && rCardPos.left + rCardPos.width <= board.maxX);
    assert.ok(rCardPos.top >= board.minY && rCardPos.top + rCardPos.height <= board.maxY);

    const rNote = clampNoteResize({ left: 200, top: 200, width: 248, height: 194 }, dir, 99999, 99999, board);
    assert.ok(rNote.left >= board.minX && rNote.left + rNote.width <= board.maxX);
    assert.ok(rNote.top >= board.minY && rNote.top + rNote.height <= board.maxY);
  }

  // 6. All 12 initial cards fit cleanly inside the 20% board
  const initial12 = buildInitialCardsForViewport(KNOWN_PLATFORM_IDS, undefined, vw, vh, board);
  assert.equal(initial12.length, 12);
  for (const card of initial12) {
    assert.ok(card.left >= board.minX, `${card.platform} left >= minX`);
    assert.ok(card.top >= board.minY, `${card.platform} top >= minY`);
    assert.ok(card.left + card.width <= board.maxX, `${card.platform} right <= maxX`);
    assert.ok(card.top + card.height <= board.maxY, `${card.platform} bottom <= maxY`);
  }

  // 7. Dropping a sticky note near the extreme bottom-right edge at 20% zoom stays inside board
  const zoomedOutCam = clampCameraToBoard({ panX: 0, panY: 0, zoom: 0.2 }, vw, vh, board);
  const dropAtEdge = resolveNoteDropTarget(
    vw - 2,
    vh - 2,
    { width: vw, height: vh },
    { canvasRect: { x: 0, y: 0, width: vw, height: vh }, camera: zoomedOutCam, cards: [] },
    null
  );
  assert.equal(dropAtEdge.kind, 'canvas-blank');
  assert.ok(dropAtEdge.canvasX >= board.minX);
  assert.ok(dropAtEdge.canvasY >= board.minY);
  assert.ok(dropAtEdge.canvasX + DEFAULT_NOTE_WIDTH <= board.maxX);
  assert.ok(dropAtEdge.canvasY + DEFAULT_NOTE_HEIGHT <= board.maxY);
});

test('workspace card layouts and camera auto-save survive disk reload without resetting positions', (t) => {
  const dir = makeTempDir(t);
  const store1 = new ProjectDiskStore(dir);
  const initial = store1.loadProject();
  assert.equal(initial.workspaceLayout, undefined, 'fresh project omits workspaceLayout until user changes layout');

  const vw = 1520;
  const vh = 940;
  const board = computeWorkflowBoardBounds(vw, vh);

  const customCards = [
    {
      platform: 'xhs',
      displayName: '小红书',
      left: 1420,
      top: 640,
      width: 720,
      height: 810,
      expandedHeight: 810,
      collapsed: false,
      zOrder: 33,
      userZoom: 0.85
    },
    {
      platform: 'csdn',
      displayName: 'CSDN',
      left: 2380,
      top: 1120,
      width: 680,
      height: 760,
      expandedHeight: 760,
      collapsed: true,
      zOrder: 34,
      userZoom: 1.15
    },
    {
      platform: 'douyin',
      displayName: '抖音',
      left: 4100,
      top: 2200,
      width: 660,
      height: 780,
      expandedHeight: 780,
      collapsed: false,
      zOrder: 35,
      userZoom: 1
    }
  ];
  const rememberedClosed = {
    youtube: {
      left: 5200,
      top: 900,
      width: 560,
      height: 780,
      expandedHeight: 780,
      collapsed: false,
      zOrder: 29,
      userZoom: 1
    }
  };
  const customCamera = clampCameraToBoard({ panX: -320, panY: -180, zoom: 0.35 }, vw, vh, board);
  const layout = buildWorkspaceLayoutSnapshot(customCards, rememberedClosed, customCamera, board);

  const updated = applyWorkspaceLayoutUpdate(
    { ...initial, openPlatforms: ['xhs', 'csdn', 'douyin'] },
    layout
  );
  const saved = store1.saveProject(updated);
  assert.equal(saved.ok, true);

  // Reopen with a brand-new ProjectDiskStore instance (simulates app restart)
  const store2 = new ProjectDiskStore(dir);
  const reloaded = store2.loadProject();
  assert.deepEqual(reloaded.openPlatforms, ['xhs', 'csdn', 'douyin']);
  assert.deepEqual(reloaded.workspaceLayout?.camera, customCamera);
  assert.equal(reloaded.workspaceLayout?.cards?.xhs?.left, 1420);
  assert.equal(reloaded.workspaceLayout?.cards?.xhs?.top, 640);
  assert.equal(reloaded.workspaceLayout?.cards?.xhs?.width, 720);
  assert.equal(reloaded.workspaceLayout?.cards?.xhs?.userZoom, 0.85);
  assert.equal(reloaded.workspaceLayout?.cards?.csdn?.collapsed, true);
  assert.equal(reloaded.workspaceLayout?.cards?.douyin?.left, 4100);
  assert.equal(reloaded.workspaceLayout?.cards?.youtube?.left, 5200);

  // Hydrating cards for viewport preserves every saved position verbatim
  const restored = buildInitialCardsForViewport(
    reloaded.openPlatforms,
    reloaded.workspaceLayout?.cards,
    vw,
    vh,
    board
  );
  assert.deepEqual(
    restored.map(({ platform, left, top, width, height, collapsed, zOrder, userZoom }) => ({
      platform, left, top, width, height, collapsed, zOrder, userZoom
    })),
    customCards.map(({ platform, left, top, width, height, collapsed, zOrder, userZoom }) => ({
      platform, left, top, width, height, collapsed, zOrder, userZoom
    }))
  );

  // Reopening previously closed youtube card restores its remembered coordinates
  const reopenedYt = placeSingleNewCardWithinBoard(
    'youtube',
    restored,
    reloaded.workspaceLayout?.cards?.youtube,
    40,
    board
  );
  assert.equal(reopenedYt.left, 5200);
  assert.equal(reopenedYt.top, 900);
  assert.equal(reopenedYt.collapsed, false);

  // Migration idempotency check
  const mig1 = migrateProjectDocument(reloaded, store2.projectFilePath);
  const mig2 = migrateProjectDocument(mig1.document, store2.projectFilePath);
  assert.deepEqual(mig2.document, mig1.document);
  assert.deepEqual(sanitizeWorkspaceLayout(reloaded.workspaceLayout), reloaded.workspaceLayout);
});
