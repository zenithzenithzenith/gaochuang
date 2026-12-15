import test from 'node:test';
import assert from 'node:assert/strict';
import { CreatorOrchestrator } from '../dist-electron/main/creator-orchestrator.js';
import { createDefaultProjectV3, createEmptyDraft } from '../dist-electron/shared/project-migration.js';

const date = '2026-12-13T09:10:00.000Z';
const manyPlatforms = ['csdn', 'xhs', 'kuaishou', 'bilibili', 'zhihu', 'juejin', 'douyin', 'devto'];

function fixture(platforms = manyPlatforms) {
  let project = createDefaultProjectV3('test-workflow-scope.gaochuang.json');
  const calls = [];
  const img = (id, name) => ({ id, name, path: 'qa/' + name, sizeBytes: 12, width: 2, height: 2 });
  const note = (id, kind, title, content, imageAssetId, boundPlatformIds = []) => ({
    id, kind, title, content, sourcePath: kind === 'video' ? 'qa/' + id + '.mp4' : null,
    ...(imageAssetId ? { imageAssetId } : {}),
    createdAt: date, updatedAt: date, placement: 'tray', canvasPosition: null, boundPlatformIds
  });

  project.openPlatforms = platforms;
  project.notes = [
    note('selected-a', 'image', 'Selected A', '', 'a'),
    note('selected-video', 'video', 'Selected video', ''),
    note('history-b', 'image', 'Historical B', '', 'b', platforms),
    note('history-video', 'video', 'Historical video', '', undefined, platforms),
    note('history-text', 'text', 'Historical text', 'UNSELECTED_NOTE_MARKER', undefined, platforms)
  ];
  project.material = { ...project.material, title: 'Historical release', content: 'UNSELECTED_RELEASE_MARKER',
    images: [img('a', 'selected-a.png'), img('b', 'historical-b.png')] };
  for (const platform of platforms) {
    project.drafts[platform] = {
      ...project.drafts[platform], title: 'UNSELECTED_DRAFT_TITLE', body: 'UNSELECTED_DRAFT_MARKER',
      imageIds: ['b'], coverAssetId: 'b', videoAssetId: 'history-video', coverImageUrl: 'https://example.invalid/old.jpg'
    };
  }

  const orch = new CreatorOrchestrator({
    shareArticleInBatch: true,
    getProject: () => project,
    getOpenPlatforms: () => platforms.map(platform => ({ platform, visible: true, collapsed: false })),
    getSettings: () => ({ mode: 'structured-local', provider: 'openai-compatible', baseUrl: '', apiKey: '', model: '' }),
    executor: async input => {
      calls.push({ materials: structuredClone(input.materials), availableImageIds: [...input.availableImageIds],
        currentDraft: structuredClone(input.currentDraft) });
      return { ok: true, modeUsed: 'llm', modelLabel: 'offline scope fixture', platformId: input.platformId, latencyMs: 0,
        draft: { ...createEmptyDraft(input.platformId), title: '新一轮文本', body: '批量创作正文。',
          imageIds: ['b', 'a'], videoAssetId: 'history-video', coverAssetId: 'b',
          coverImageUrl: 'https://example.invalid/old.jpg' } };
    },
    saveProject: (next) => ({ ok: true, project: next, savedAt: date }),
    onProjectUpdated: next => { project = next; }
  });
  return { orch, calls, get project() { return project; } };
}

async function submit(f, platformIds, materialIds) {
  const run = f.orch.submitRun({
    workspaceWorkflow: true, instruction: '起草一篇新稿', platformIds, materialIds
  });
  assert.equal(run.accepted, true, JSON.stringify(run));
  const done = await f.orch.waitForRun(run.requestId);
  assert.ok(platformIds.every(id => done.results[id]?.status === 'succeeded'), JSON.stringify(done.results));
  return done;
}

test('shared workspace batch sends one article request with only selected material and clears old media on every target', async () => {
  const f = fixture();
  await submit(f, manyPlatforms, ['selected-a']);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].materials.map(m => m.id), ['selected-a']);
  assert.deepEqual(f.calls[0].availableImageIds, ['a']);
  assert.doesNotMatch(JSON.stringify(f.calls[0]), /UNSELECTED|historical-b/);
  for (const platform of manyPlatforms) {
    const draft = f.project.drafts[platform];
    assert.deepEqual(draft.imageIds, ['a'], platform);
    assert.equal(draft.videoAssetId, null, platform);
    assert.equal(draft.coverAssetId, null, platform);
    assert.equal(draft.coverImageUrl, null, platform);
  }
});

test('an explicit empty workspace selection excludes all legacy project material and historic selections', async () => {
  const f = fixture();
  await submit(f, manyPlatforms, []);
  assert.deepEqual(f.calls[0].materials, []);
  assert.deepEqual(f.calls[0].availableImageIds, []);
  assert.doesNotMatch(JSON.stringify(f.calls[0]), /UNSELECTED|historical-b/);
  for (const platform of manyPlatforms) {
    assert.deepEqual(f.project.drafts[platform].imageIds, []);
    assert.equal(f.project.drafts[platform].videoAssetId, null);
    assert.equal(f.project.drafts[platform].coverAssetId, null);
  }
});

test('a single-workspace target also starts with no old draft context or historical attachments', async () => {
  const f = fixture(['csdn']);
  await submit(f, ['csdn'], ['selected-a']);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].materials.map(m => m.id), ['selected-a']);
  assert.deepEqual(f.calls[0].availableImageIds, ['a']);
  assert.doesNotMatch(JSON.stringify(f.calls[0]), /UNSELECTED|historical-b/);
  assert.deepEqual(f.project.drafts.csdn.imageIds, ['a']);
  assert.equal(f.project.drafts.csdn.videoAssetId, null);
  assert.equal(f.project.drafts.csdn.coverAssetId, null);
});

test('explicit video and image selections replace prior attachments and cover where supported', async () => {
  const f = fixture();
  await submit(f, manyPlatforms, ['selected-video', 'selected-a']);
  assert.deepEqual(f.calls[0].materials.map(m => m.id), ['selected-video', 'selected-a']);
  for (const platform of ['kuaishou','bilibili','douyin']) {
    assert.equal(f.project.drafts[platform].videoAssetId, 'selected-video');
    assert.equal(f.project.drafts[platform].coverAssetId, 'a');
  }
  for (const platform of ['xhs','zhihu','juejin']) {
    assert.equal(f.project.drafts[platform].videoAssetId, 'selected-video');
    assert.equal(f.project.drafts[platform].coverAssetId, null);
  }
  assert.equal(f.project.drafts.csdn.videoAssetId, 'selected-video');
  assert.equal(f.project.drafts.csdn.coverAssetId, null);
});

test('without an instruction or valid selection, a workspace run rejects rather than picking historic bindings', () => {
  const f = fixture();
  const run = f.orch.submitRun({ workspaceWorkflow: true, instruction: '', platformIds: ['csdn','xhs'],
    materialIds: ['missing-id'] });
  assert.equal(run.accepted, false);
  assert.equal(run.rejectedReason, 'INVALID_REQUEST');
  assert.equal(f.calls.length, 0);
});
