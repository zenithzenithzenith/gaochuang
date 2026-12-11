import test from 'node:test';
import assert from 'node:assert/strict';
import { getNotePaperSheetCount, isNotePaperTone } from '../dist-electron/shared/creator-contract.js';
import { createDefaultProjectV3, migrateProjectDocument, syncReleaseMaterialToNotes } from '../dist-electron/shared/project-migration.js';

test('paper develops one to five visible layers, including multiline and CJK text', () => {
  assert.equal(getNotePaperSheetCount('录屏功能提示'), 1);
  assert.equal(getNotePaperSheetCount(Array(8).fill('第一行').join('\r\n')), 2);
  assert.equal(getNotePaperSheetCount('文'.repeat(350)), 3);
  assert.equal(getNotePaperSheetCount('text'.repeat(275)), 4);
  assert.equal(getNotePaperSheetCount('文'.repeat(2000)), 5);
});

test('only the five known paper tones are accepted', () => {
  assert.equal(isNotePaperTone('mint'), true);
  assert.equal(isNotePaperTone('transparent'), false);
  assert.equal(isNotePaperTone(null), false);
});

test('paper tone survives project migration and release-note regeneration without changing binding or placement', () => {
  const projectPath = 'project.json';
  const project = createDefaultProjectV3(projectPath);
  project.material.title = '发布说明';
  project.material.content = '短便签';
  const pos = { canvasX: 30, canvasY: 44 };
  project.notes = [{
    id: 'note_legacy_release', kind: 'text', title: '发布说明', content: '短便签', sourcePath: null,
    paperTone: 'mint', createdAt: '2026-12-10', updatedAt: '2026-12-10',
    placement: { kind: 'canvas', ...pos }, canvasPosition: pos, boundPlatformIds: ['xhs']
  }];
  const migrated = migrateProjectDocument(project, projectPath);
  assert.equal(migrated.ok, true);
  const [note] = migrated.document.notes;
  assert.equal(note.paperTone, 'mint');
  assert.deepEqual(note.canvasPosition, pos);
  assert.deepEqual(note.boundPlatformIds, ['xhs']);
  const synced = syncReleaseMaterialToNotes(migrated.document);
  assert.equal(synced.notes.find((item) => item.id === note.id).paperTone, 'mint');
  project.notes[0].paperTone = 'invalid';
  assert.equal(migrateProjectDocument(project, projectPath).document.notes[0].paperTone, undefined);
});
