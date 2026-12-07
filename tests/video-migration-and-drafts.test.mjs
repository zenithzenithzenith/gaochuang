// 七平台接入回归：v2 -> v4 迁移、v3 -> v4 迁移、未来版本只读保护、共用视频三平台独立稿件与单平台 AI 生成隔离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { CreatorOrchestrator } from '../dist-electron/main/creator-orchestrator.js';
import {
  migrateProjectDocument,
  restoreRevisionForPlatform
} from '../dist-electron/shared/project-migration.js';
import { classifyWindowOpen, resolveCardBackAction } from '../dist-electron/shared/navigation.js';
import { generatePlatformDrafts, rewritePlatformDraft } from '../dist-electron/main/agent.js';
import { createTempVideoFixtures } from './fixtures/video/sample-media.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_FIXTURE_PATH = path.join(HERE, 'fixtures', 'video', 'project-v2-legacy.json');
const V3_FIXTURE_PATH = path.join(HERE, 'fixtures', 'video', 'project-v3-legacy.json');
const V4_FIXTURE_PATH = path.join(HERE, 'fixtures', 'video', 'project-v4-legacy.json');
const V5_FIXTURE_PATH = path.join(HERE, 'fixtures', 'video', 'project-v5-legacy.json');
const V7_FIXTURE_PATH = path.join(HERE, 'fixtures', 'video', 'project-v7-future.json');

const LOCAL_ONLY_SETTINGS = {
  mode: 'structured-local',
  provider: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:1/v1',
  apiKey: '',
  model: ''
};

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('v2 -> v5 migration preserves XHS/CSDN drafts, revisions, canvas notes, bindings, receipts and writes .v2.bak before first v5 write', (t) => {
  const dir = makeTempDir(t, 'gaochuang-v2-to-v5-');
  const v2Raw = fs.readFileSync(V2_FIXTURE_PATH, 'utf8');
  const v2Parsed = JSON.parse(v2Raw);
  const projectFile = path.join(dir, 'project-workspace.json');
  fs.writeFileSync(projectFile, v2Raw, 'utf8');

  const store = new ProjectDiskStore(dir);
  const loaded = store.loadProjectWithMeta();
  assert.equal(loaded.meta.ok, true);
  assert.equal(loaded.meta.migratedFromVersion, 2);
  assert.equal(loaded.meta.readOnlyFutureVersion, false);
  assert.equal(loaded.project.version, 6);

  // XHS & CSDN drafts, revisions, canvas positions, bindings, receipts preserved 100%
  assert.deepEqual(loaded.project.drafts.xhs, v2Parsed.drafts.xhs);
  assert.deepEqual(loaded.project.drafts.csdn, v2Parsed.drafts.csdn);
  assert.equal(loaded.project.revisions.length, 1);
  assert.equal(loaded.project.revisions[0].id, 'rev_v2_init');
  assert.equal(loaded.project.status.xhsDraftId, 'xhs_v2_receipt_88');
  assert.equal(loaded.project.status.csdnDraftUrl, 'https://editor.csdn.net/md/?articleId=998877');
  const canvasNote = loaded.project.notes.find((n) => n.id === 'note_v2_release');
  assert.deepEqual(canvasNote.canvasPosition, { canvasX: 612, canvasY: 248, width: 260 });
  assert.deepEqual(canvasNote.boundPlatformIds, ['xhs', 'csdn']);

  // Video drafts + newly added v4 platform slots initialized cleanly
  assert.equal(loaded.project.drafts.douyin.platform, 'douyin');
  assert.equal(loaded.project.drafts.youtube.platform, 'youtube');
  assert.equal(loaded.project.drafts.kuaishou.platform, 'kuaishou');
  assert.equal(loaded.project.drafts.douyin.videoAssetId, null);
  assert.equal(loaded.project.drafts.youtube.coverAssetId, null);
  assert.equal(loaded.project.drafts.bilibili.platform, 'bilibili');
  assert.equal(loaded.project.drafts['wechat-channels'].platform, 'wechat-channels');
  assert.equal(loaded.project.drafts['wechat-mp'].platform, 'wechat-mp');
  assert.equal(loaded.project.status.bilibili.stage, 'idle');
  assert.equal(loaded.project.status['wechat-channels'].stage, 'idle');
  assert.equal(loaded.project.status.wechatMp.stage, 'idle');

  // Idempotency check
  const migAgain = migrateProjectDocument(loaded.project, projectFile);
  assert.equal(migAgain.ok, true);
  assert.equal(migAgain.migratedFromVersion, null);
  assert.deepEqual(migAgain.document, loaded.project);

  // First v5 write MUST preserve original v2 file bytes in .v2.bak
  const saved = store.saveProject(loaded.project, '首次升级保存 v5', 'all');
  assert.equal(saved.ok, true);
  const v2Bak = path.join(dir, 'project-workspace.v2.bak');
  assert.equal(fs.existsSync(v2Bak), true, '首次写入 v5 前必须保留 .v2.bak');
  assert.equal(fs.readFileSync(v2Bak, 'utf8'), v2Raw, '.v2.bak 必须与原 v2 文件逐字节一致');
  assert.equal(store.getMigrationMeta().legacyBackupPath, v2Bak);

  // Reload from fresh store instance confirms v5 persistence
  const reloaded = new ProjectDiskStore(dir).loadProjectWithMeta();
  assert.equal(reloaded.meta.migratedFromVersion, null);
  assert.equal(reloaded.project.version, 6);
  assert.deepEqual(reloaded.project.drafts.xhs, v2Parsed.drafts.xhs);
  assert.deepEqual(reloaded.project.drafts.csdn, v2Parsed.drafts.csdn);
  assert.deepEqual(
    reloaded.project.notes.find((n) => n.id === 'note_v2_release').canvasPosition,
    { canvasX: 612, canvasY: 248, width: 260 }
  );
});

test('v3 -> v5 migration preserves all five legacy platforms byte-for-byte and appends bilibili + wechat-channels + wechat-mp slots with .v3.bak backup', (t) => {
  const dir = makeTempDir(t, 'gaochuang-v3-to-v5-');
  const v3Raw = fs.readFileSync(V3_FIXTURE_PATH, 'utf8');
  const v3Parsed = JSON.parse(v3Raw);
  const projectFile = path.join(dir, 'project-workspace.json');
  fs.writeFileSync(projectFile, v3Raw, 'utf8');

  const store = new ProjectDiskStore(dir);
  const loaded = store.loadProjectWithMeta();
  assert.equal(loaded.meta.ok, true);
  assert.equal(loaded.meta.migratedFromVersion, 3);
  assert.equal(loaded.meta.readOnlyFutureVersion, false);
  assert.equal(loaded.project.version, 6);

  // All five v3 drafts preserved byte-for-byte
  for (const platform of ['xhs', 'csdn', 'douyin', 'youtube', 'kuaishou']) {
    assert.deepEqual(
      loaded.project.drafts[platform],
      v3Parsed.drafts[platform],
      `v3 -> v4 迁移必须逐字节保留 ${platform} 稿件`
    );
  }

  // Revision snapshot preserved
  assert.equal(loaded.project.revisions.length, 1);
  assert.equal(loaded.project.revisions[0].id, 'rev_v3_init');

  // Legacy receipts untouched
  assert.equal(loaded.project.status.xhsDraftId, 'xhs_v3_receipt_77');
  assert.equal(loaded.project.status.csdnDraftUrl, 'https://editor.csdn.net/md/?articleId=112233');
  assert.equal(loaded.project.status.douyin.stage, 'filled_awaiting_confirm');
  assert.equal(loaded.project.status.youtube.videoId, 'yt_v3_receipt_555');
  assert.equal(loaded.project.status.youtube.privacyVerified, true);
  assert.equal(loaded.project.status.kuaishou.stage, 'draft_save_requested');

  // New v5 platform slots initialized with defaults
  assert.equal(loaded.project.drafts.bilibili.platform, 'bilibili');
  assert.equal(loaded.project.drafts.bilibili.title, '');
  assert.equal(loaded.project.drafts['wechat-channels'].platform, 'wechat-channels');
  assert.equal(loaded.project.drafts['wechat-channels'].title, '');
  assert.equal(loaded.project.drafts['wechat-mp'].platform, 'wechat-mp');
  assert.equal(loaded.project.drafts['wechat-mp'].title, '');
  assert.equal(loaded.project.status.bilibili.stage, 'idle');
  assert.equal(loaded.project.status['wechat-channels'].stage, 'idle');
  assert.equal(loaded.project.status.wechatMp.stage, 'idle');
  assert.equal(loaded.project.status.wechatMp.mediaId, null);

  // openPlatforms retained (v3 array preserved as-is; new platforms not force-opened)
  assert.deepEqual(loaded.project.openPlatforms, v3Parsed.openPlatforms);

  // Idempotency check
  const migAgain = migrateProjectDocument(loaded.project, projectFile);
  assert.equal(migAgain.ok, true);
  assert.equal(migAgain.migratedFromVersion, null);
  assert.deepEqual(migAgain.document, loaded.project);

  // First v5 write MUST preserve original v3 file bytes in .v3.bak
  const saved = store.saveProject(loaded.project, '首次升级保存 v5', 'all');
  assert.equal(saved.ok, true);
  const v3Bak = path.join(dir, 'project-workspace.v3.bak');
  assert.equal(fs.existsSync(v3Bak), true, '首次写入 v5 前必须保留 .v3.bak');
  assert.equal(fs.readFileSync(v3Bak, 'utf8'), v3Raw, '.v3.bak 必须与原 v3 文件逐字节一致');
  assert.equal(store.getMigrationMeta().legacyBackupPath, v3Bak);

  // Reload confirms v5 persistence and all-platform preservation
  const reloaded = new ProjectDiskStore(dir).loadProjectWithMeta();
  assert.equal(reloaded.meta.migratedFromVersion, null);
  assert.equal(reloaded.project.version, 6);
  for (const platform of ['xhs', 'csdn', 'douyin', 'youtube', 'kuaishou']) {
    assert.deepEqual(reloaded.project.drafts[platform], v3Parsed.drafts[platform]);
  }
  assert.equal(reloaded.project.drafts.bilibili.platform, 'bilibili');
  assert.equal(reloaded.project.drafts['wechat-channels'].platform, 'wechat-channels');
  assert.equal(reloaded.project.drafts['wechat-mp'].platform, 'wechat-mp');
});

test('v4 -> v5 migration preserves all seven legacy platforms byte-for-byte, appends wechat-channels slot, and writes .v4.bak backup', (t) => {
  const dir = makeTempDir(t, 'gaochuang-v4-to-v5-');
  const v4Raw = fs.readFileSync(V4_FIXTURE_PATH, 'utf8');
  const v4Parsed = JSON.parse(v4Raw);
  const projectFile = path.join(dir, 'project-workspace.json');
  fs.writeFileSync(projectFile, v4Raw, 'utf8');

  const store = new ProjectDiskStore(dir);
  const loaded = store.loadProjectWithMeta();
  assert.equal(loaded.meta.ok, true);
  assert.equal(loaded.meta.migratedFromVersion, 4);
  assert.equal(loaded.meta.readOnlyFutureVersion, false);
  assert.equal(loaded.project.version, 6);

  // All 7 v4 legacy platforms preserved byte-for-byte
  const legacySeven = ['xhs', 'csdn', 'douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-mp'];
  for (const platform of legacySeven) {
    assert.deepEqual(
      loaded.project.drafts[platform],
      v4Parsed.drafts[platform],
      `v4 -> v5 迁移必须逐字节保留 ${platform} 稿件`
    );
  }

  // Revisions, canvas notes, openPlatforms, and all 7 receipts preserved intact
  assert.equal(loaded.project.revisions.length, 1);
  assert.equal(loaded.project.revisions[0].id, 'rev_v4_init');
  assert.deepEqual(loaded.project.openPlatforms, v4Parsed.openPlatforms);
  assert.equal(loaded.project.status.xhsDraftId, 'xhs_v4_receipt_77');
  assert.equal(loaded.project.status.csdnDraftUrl, 'https://editor.csdn.net/md/?articleId=445566');
  assert.equal(loaded.project.status.douyin.stage, 'filled_awaiting_confirm');
  assert.equal(loaded.project.status.youtube.videoId, 'yt_v4_receipt_999');
  assert.equal(loaded.project.status.kuaishou.stage, 'draft_save_requested');
  assert.equal(loaded.project.status.bilibili.stage, 'filled_awaiting_confirm');
  assert.equal(loaded.project.status.wechatMp.mediaId, 'wxmp_v4_media_888');
  assert.equal(loaded.project.status.wechatMp.stage, 'saved_verified');

  // New v5 wechat-channels slot initialized cleanly
  assert.equal(loaded.project.drafts['wechat-channels'].platform, 'wechat-channels');
  assert.equal(loaded.project.drafts['wechat-channels'].title, '');
  assert.equal(loaded.project.drafts['wechat-channels'].videoAssetId, null);
  assert.equal(loaded.project.status['wechat-channels'].stage, 'idle');
  assert.equal(loaded.project.status['wechat-channels'].draftId ?? null, null);

  // Idempotency check
  const migAgain = migrateProjectDocument(loaded.project, projectFile);
  assert.equal(migAgain.ok, true);
  assert.equal(migAgain.migratedFromVersion, null);
  assert.deepEqual(migAgain.document, loaded.project);

  // First v5 write MUST create exact byte-for-byte .v4.bak before overwriting
  const saved = store.saveProject(loaded.project, '首次升级保存 v5', 'all');
  assert.equal(saved.ok, true);
  const v4Bak = path.join(dir, 'project-workspace.v4.bak');
  assert.equal(fs.existsSync(v4Bak), true, '首次写入 v5 前必须保留 .v4.bak');
  assert.equal(fs.readFileSync(v4Bak, 'utf8'), v4Raw, '.v4.bak 必须与原 v4 文件逐字节一致');
  assert.equal(store.getMigrationMeta().legacyBackupPath, v4Bak);

  // Reload confirms v5 persistence and all 7 legacy drafts intact
  const reloaded = new ProjectDiskStore(dir).loadProjectWithMeta();
  assert.equal(reloaded.meta.migratedFromVersion, null);
  assert.equal(reloaded.project.version, 6);
  for (const platform of legacySeven) {
    assert.deepEqual(reloaded.project.drafts[platform], v4Parsed.drafts[platform]);
  }
  assert.equal(reloaded.project.status.wechatMp.mediaId, 'wxmp_v4_media_888');
  assert.equal(reloaded.project.drafts['wechat-channels'].platform, 'wechat-channels');
});

test('migration backup safety: write failure or conflicting existing .v4.bak aborts save without overwriting original archive, preserves pending state, and succeeds on retry', (t) => {
  // 场景 A：备份写入失败（模拟 EACCES/ENOSPC）
  const dirA = makeTempDir(t, 'gaochuang-v4-bak-fail-');
  const v4Bytes = fs.readFileSync(V4_FIXTURE_PATH);
  const projectFileA = path.join(dirA, 'project-workspace.json');
  const v4BakA = path.join(dirA, 'project-workspace.v4.bak');
  fs.writeFileSync(projectFileA, v4Bytes);

  let shouldFailBackup = true;
  const storeA = new ProjectDiskStore(dirA, {
    writeBackupBytes: (targetPath, content) => {
      if (shouldFailBackup) {
        const err = new Error('EACCES: permission denied while writing backup');
        err.code = 'EACCES';
        throw err;
      }
      fs.writeFileSync(targetPath, content);
    }
  });
  const loadedA = storeA.loadProjectWithMeta();
  assert.equal(loadedA.meta.migratedFromVersion, 4);
  assert.equal(storeA.hasPendingLegacyMigration(), true);

  const failedSave = storeA.saveProject(loadedA.project, '备份失败时尝试升级保存', 'all');
  assert.equal(failedSave.ok, false, '备份写入失败必须返回保存失败');
  assert.equal(failedSave.backupFailed, true);
  assert.equal(failedSave.backupPath, v4BakA);
  assert.ok(failedSave.error.includes(v4BakA), '错误提示必须包含备份路径');
  assert.match(failedSave.error, /EACCES|permission denied/, '错误提示必须包含具体失败原因');
  assert.equal(fs.readFileSync(projectFileA).equals(v4Bytes), true, '原 v4 存档字节必须完全未变');
  assert.equal(storeA.hasPendingLegacyMigration(), true, '失败后必须保留待迁移状态');

  // 恢复写入后重试保存：生成逐字节一致的 .v4.bak 并完成升级
  shouldFailBackup = false;
  const retrySave = storeA.saveProject(loadedA.project, '恢复写入后重试升级保存', 'all');
  assert.equal(retrySave.ok, true, retrySave.error);
  assert.equal(retrySave.legacyBackupPath, v4BakA);
  assert.equal(fs.readFileSync(v4BakA).equals(v4Bytes), true, '重试后 .v4.bak 必须与原 v4 字节完全一致');
  assert.equal(storeA.hasPendingLegacyMigration(), false);
  assert.equal(JSON.parse(fs.readFileSync(projectFileA, 'utf8')).version, 6);

  // 场景 B：已有冲突的 .v4.bak -> 拒绝覆盖原档并提示冲突；内容匹配时则直接复用
  const dirB = makeTempDir(t, 'gaochuang-v4-bak-conflict-');
  const projectFileB = path.join(dirB, 'project-workspace.json');
  const v4BakB = path.join(dirB, 'project-workspace.v4.bak');
  fs.writeFileSync(projectFileB, v4Bytes);
  fs.writeFileSync(v4BakB, '{"version":4,"projectName":"另一份冲突备份"}', 'utf8');

  const storeB = new ProjectDiskStore(dirB);
  const loadedB = storeB.loadProjectWithMeta();
  const conflictSave = storeB.saveProject(loadedB.project, '冲突备份测试', 'all');
  assert.equal(conflictSave.ok, false, '已有备份内容冲突时必须拒绝覆盖原档');
  assert.equal(conflictSave.backupFailed, true);
  assert.equal(conflictSave.backupPath, v4BakB);
  assert.ok(conflictSave.error.includes(v4BakB));
  assert.match(conflictSave.error, /冲突|不一致/);
  assert.equal(fs.readFileSync(projectFileB).equals(v4Bytes), true, '冲突时原 v4 文件字节必须完全未变');
  assert.equal(storeB.hasPendingLegacyMigration(), true);

  // 替换为内容匹配的已有备份 -> 直接复用并成功升级
  fs.writeFileSync(v4BakB, v4Bytes);
  const reusedSave = storeB.saveProject(loadedB.project, '复用匹配备份升级', 'all');
  assert.equal(reusedSave.ok, true, reusedSave.error);
  assert.equal(reusedSave.legacyBackupPath, v4BakB);
  assert.equal(fs.readFileSync(v4BakB).equals(v4Bytes), true);
  assert.equal(JSON.parse(fs.readFileSync(projectFileB, 'utf8')).version, 6);

  // 场景 C：备份目标位置被目录占据（真实文件系统错误 EISDIR）-> 拒绝覆写原档
  const dirC = makeTempDir(t, 'gaochuang-v4-bak-dir-');
  const projectFileC = path.join(dirC, 'project-workspace.json');
  const v4BakDirC = path.join(dirC, 'project-workspace.v4.bak');
  fs.writeFileSync(projectFileC, v4Bytes);
  fs.mkdirSync(v4BakDirC);

  const storeC = new ProjectDiskStore(dirC);
  const loadedC = storeC.loadProjectWithMeta();
  const dirBlockSave = storeC.saveProject(loadedC.project, '目录占位备份失败', 'all');
  assert.equal(dirBlockSave.ok, false);
  assert.equal(dirBlockSave.backupFailed, true);
  assert.equal(dirBlockSave.backupPath, v4BakDirC);
  assert.equal(fs.readFileSync(projectFileC).equals(v4Bytes), true);
  assert.equal(storeC.hasPendingLegacyMigration(), true);
});

test('v5 -> v6 migration preserves all eight legacy platforms, assets, revisions, receipts, writes .v5.bak, and protects v5 bytes on backup failure', (t) => {
  const dir = makeTempDir(t, 'gaochuang-v5-to-v6-');
  const v5Bytes = fs.readFileSync(V5_FIXTURE_PATH);
  const v5Parsed = JSON.parse(v5Bytes.toString('utf8'));
  const projectFile = path.join(dir, 'project-workspace.json');
  const v5Bak = path.join(dir, 'project-workspace.v5.bak');
  fs.writeFileSync(projectFile, v5Bytes);

  let failWrite = true;
  const store = new ProjectDiskStore(dir, {
    writeBackupBytes: (targetPath, content) => {
      if (failWrite) {
        const err = new Error('ENOSPC: no space left on device');
        err.code = 'ENOSPC';
        throw err;
      }
      fs.writeFileSync(targetPath, content);
    }
  });
  const loaded = store.loadProjectWithMeta();
  assert.equal(loaded.meta.ok, true);
  assert.equal(loaded.meta.migratedFromVersion, 5);
  assert.equal(loaded.project.version, 6);
  assert.equal(store.hasPendingLegacyMigration(), true);

  // All 8 v5 legacy platforms preserved intact
  const legacyEight = ['xhs', 'csdn', 'douyin', 'youtube', 'kuaishou', 'bilibili', 'wechat-mp', 'wechat-channels'];
  for (const platform of legacyEight) {
    assert.deepEqual(loaded.project.drafts[platform], v5Parsed.drafts[platform], `v5 -> v6 must preserve ${platform}`);
  }
  assert.equal(loaded.project.revisions.length, 1);
  assert.equal(loaded.project.revisions[0].id, 'rev_v5_init');
  assert.equal(loaded.project.status.wechatMp.mediaId, 'wxmp_v5_media_888');
  assert.equal(loaded.project.status['wechat-channels'].draftId, 'wch_v5_draft_42');
  assert.equal(loaded.project.status['wechat-channels'].stage, 'draft_text_verified');
  assert.equal(loaded.project.drafts.devto.platform, 'devto');
  assert.equal(loaded.project.status.devto.stage, 'idle');

  // Backup write failure MUST abort before overwriting original v5 file
  const failed = store.saveProject(loaded.project, '模拟 v5 备份失败', 'all');
  assert.equal(failed.ok, false);
  assert.equal(failed.backupFailed, true);
  assert.equal(failed.backupPath, v5Bak);
  assert.ok(failed.error.includes(v5Bak));
  assert.match(failed.error, /ENOSPC/);
  assert.equal(fs.readFileSync(projectFile).equals(v5Bytes), true, '原 v5 文件字节必须完全未变');
  assert.equal(store.hasPendingLegacyMigration(), true);

  // Recover backup write -> creates byte-exact .v5.bak and upgrades to v6
  failWrite = false;
  const okSave = store.saveProject(loaded.project, '重试 v5 -> v6 升级', 'all');
  assert.equal(okSave.ok, true, okSave.error);
  assert.equal(okSave.legacyBackupPath, v5Bak);
  assert.equal(fs.readFileSync(v5Bak).equals(v5Bytes), true, '.v5.bak 必须与原 v5 字节完全一致');
  assert.equal(store.hasPendingLegacyMigration(), false);

  const reloaded = new ProjectDiskStore(dir).loadProjectWithMeta();
  assert.equal(reloaded.meta.migratedFromVersion, null);
  assert.equal(reloaded.project.version, 6);
  for (const platform of legacyEight) {
    assert.deepEqual(reloaded.project.drafts[platform], v5Parsed.drafts[platform]);
  }
  assert.equal(reloaded.project.status['wechat-channels'].draftId, 'wch_v5_draft_42');
  assert.equal(reloaded.project.drafts.devto.platform, 'devto');
});

test('existing v3 receipts retain IDs and timestamps while downgrading unverified status claims', () => {
  const fixture = JSON.parse(fs.readFileSync(V2_FIXTURE_PATH, 'utf8'));
  fixture.version = 3;
  const requestedAt = '2026-12-06 14:13:00';
  fixture.status.douyin = { stage: 'draft_verified', draftSavedAt: requestedAt, fillSummary: '已核对全部素材' };
  fixture.status.kuaishou = { stage: 'draft_saved', draftSavedAt: requestedAt };
  fixture.status.youtube = {
    stage: 'uploaded_cover_failed', videoId: 'receipt', privacyStatus: 'private',
    privacyVerified: false, lastSummary: '已私密上传'
  };
  const { status } = migrateProjectDocument(fixture, V2_FIXTURE_PATH).document;
  for (const platform of ['douyin', 'kuaishou']) {
    assert.equal(status[platform].stage, 'draft_save_requested');
    assert.equal(status[platform].draftSaveRequestedAt, requestedAt);
    assert.equal(status[platform].draftTextVerifiedAt, null);
  }
  assert.equal(status.youtube.stage, 'uploaded_visibility_unverified');
  assert.equal(status.youtube.videoId, 'receipt');
  assert.equal(status.youtube.privacyStatus, null);
  assert.doesNotMatch(status.youtube.lastSummary, /已私密上传/);
});

test('version > 6 future archive enters read-only protection and refuses disk overwrite', (t) => {
  const dir = makeTempDir(t, 'gaochuang-v7-readonly-');
  const v7Raw = fs.readFileSync(V7_FIXTURE_PATH, 'utf8');
  const projectFile = path.join(dir, 'project-workspace.json');
  fs.writeFileSync(projectFile, v7Raw, 'utf8');

  const store = new ProjectDiskStore(dir);
  const loaded = store.loadProjectWithMeta();
  assert.equal(loaded.meta.ok, false);
  assert.equal(loaded.meta.readOnlyFutureVersion, true);
  assert.equal(loaded.meta.migratedFromVersion, 7);

  const attempt = store.saveProject(loaded.project, '试图写入未来版本', 'all');
  assert.equal(attempt.ok, false);
  assert.equal(attempt.readOnlyBlocked, true);
  assert.equal(fs.readFileSync(projectFile, 'utf8'), v7Raw, 'version > 6 原文件字节必须完全不变');
});

test('single local MP4 bound across Douyin, YouTube, Kuaishou with independent drafts & single-platform AI generation isolation', async (t) => {
  const dir = makeTempDir(t, 'gaochuang-3video-');
  const media = createTempVideoFixtures();
  t.after(() => media.cleanup());

  const store = new ProjectDiskStore(dir);
  const initial = store.loadProjectWithMeta().project;

  const videoNote = {
    id: 'note_shared_mp4',
    kind: 'video',
    title: 'demo-release.mp4',
    content: '演示视频：介绍稿窗 v3.0 三平台视频文案独立编辑与私密上传流程。',
    sourcePath: media.videoPath,
    createdAt: '2026-12-06 10:00:00',
    updatedAt: '2026-12-06 10:00:00',
    placement: { kind: 'tray' },
    canvasPosition: null,
    boundPlatformIds: ['douyin', 'youtube', 'kuaishou']
  };

  const coverImage = {
    id: 'img_cover_shared',
    name: 'demo-cover.png',
    path: media.coverPath,
    sizeBytes: media.coverSizeBytes
  };

  let project = {
    ...initial,
    material: {
      title: '稿窗 v3.0 三平台视频发布演示',
      sourcePath: null,
      content: '# 稿窗 v3.0\n\n同一段 MP4 生成抖音、YouTube、快手三份独立文案。运行 `npm test` 核对。限制：首版仅私密上传 YouTube。',
      importedAt: '2026-12-06 10:00:00',
      images: [coverImage]
    },
    notes: [videoNote],
    openPlatforms: ['xhs', 'csdn', 'douyin', 'youtube', 'kuaishou'],
    drafts: {
      ...initial.drafts,
      xhs: {
        ...initial.drafts.xhs,
        title: '保留的小红书原稿',
        body: '小红书原稿正文，绝不可被视频平台生成改写。',
        topics: ['小红书原话题']
      },
      csdn: {
        ...initial.drafts.csdn,
        title: '保留的 CSDN 原稿',
        body: '## CSDN 原稿\n\nCSDN 原稿正文，绝不可被视频平台生成改写。',
        topics: ['CSDN原标签']
      },
      douyin: {
        ...initial.drafts.douyin,
        title: '初始抖音标题',
        body: '初始抖音简介',
        videoAssetId: videoNote.id,
        coverAssetId: coverImage.id
      },
      youtube: {
        ...initial.drafts.youtube,
        title: 'Initial YouTube Title',
        body: 'Initial YouTube Description',
        videoAssetId: videoNote.id,
        coverAssetId: null
      },
      kuaishou: {
        ...initial.drafts.kuaishou,
        title: '初始快手标题',
        body: '初始快手简介',
        videoAssetId: videoNote.id,
        coverAssetId: coverImage.id
      }
    }
  };
  project = store.saveProject(project, '初始三平台视频绑定', 'all').project;

  const xhsSnap = JSON.stringify(project.drafts.xhs);
  const csdnSnap = JSON.stringify(project.drafts.csdn);
  const ytSnapBefore = JSON.stringify(project.drafts.youtube);
  const ksSnapBefore = JSON.stringify(project.drafts.kuaishou);

  const openPlatforms = [
    { platform: 'xhs', displayName: '小红书', visible: true, collapsed: false, zOrder: 1, bounds: { x: 0, y: 0, width: 400, height: 400 }, pageState: 'editor_ready' },
    { platform: 'csdn', displayName: 'CSDN', visible: true, collapsed: false, zOrder: 2, bounds: { x: 420, y: 0, width: 400, height: 400 }, pageState: 'editor_ready' },
    { platform: 'douyin', displayName: '抖音', visible: true, collapsed: false, zOrder: 3, bounds: { x: 840, y: 0, width: 400, height: 400 }, pageState: 'editor_ready' },
    { platform: 'youtube', displayName: 'YouTube', visible: true, collapsed: false, zOrder: 4, bounds: { x: 0, y: 420, width: 400, height: 400 }, pageState: 'editor_ready' },
    { platform: 'kuaishou', displayName: '快手', visible: true, collapsed: false, zOrder: 5, bounds: { x: 420, y: 420, width: 400, height: 400 }, pageState: 'editor_ready' }
  ];

  const orchestrator = new CreatorOrchestrator({
    getProject: () => project,
    saveProject: (next, reason, platform) => {
      const saved = store.saveProject(next, reason, platform);
      project = saved.project;
      return saved;
    },
    getOpenPlatforms: () => openPlatforms,
    getSettings: () => LOCAL_ONLY_SETTINGS,
    isReadOnlyFutureVersion: () => false
  });

  orchestrator.handleOpenPlatformsChanged(openPlatforms);

  // 1. Generate ONLY Douyin -> XHS, CSDN, YouTube, Kuaishou must stay byte-identical; Douyin keeps video/cover binding
  const dyRun = orchestrator.submitRun({
    instruction: '生成抖音短视频口播风文案',
    materialIds: [videoNote.id],
    platformIds: ['douyin']
  });
  assert.equal(dyRun.accepted, true);
  await orchestrator.waitForRun(dyRun.requestId);

  assert.equal(JSON.stringify(project.drafts.xhs), xhsSnap, '仅生成抖音时小红书稿件必须逐字节不变');
  assert.equal(JSON.stringify(project.drafts.csdn), csdnSnap, '仅生成抖音时 CSDN 稿件必须逐字节不变');
  assert.equal(JSON.stringify(project.drafts.youtube), ytSnapBefore, '仅生成抖音时 YouTube 稿件必须逐字节不变');
  assert.equal(JSON.stringify(project.drafts.kuaishou), ksSnapBefore, '仅生成抖音时快手稿件必须逐字节不变');
  assert.notEqual(project.drafts.douyin.title, '初始抖音标题');
  assert.equal(project.drafts.douyin.videoAssetId, videoNote.id, '生成后仍保留抖音视频素材绑定');
  assert.equal(project.drafts.douyin.coverAssetId, coverImage.id, '生成后仍保留抖音封面素材绑定');

  // 2. Generate ONLY YouTube -> Douyin, Kuaishou, XHS, CSDN stay byte-identical
  const dySnapAfter = JSON.stringify(project.drafts.douyin);
  const ytRun = orchestrator.submitRun({
    instruction: 'Generate clean YouTube video title and description with chapters',
    materialIds: [videoNote.id],
    platformIds: ['youtube']
  });
  assert.equal(ytRun.accepted, true);
  await orchestrator.waitForRun(ytRun.requestId);

  assert.equal(JSON.stringify(project.drafts.xhs), xhsSnap);
  assert.equal(JSON.stringify(project.drafts.csdn), csdnSnap);
  assert.equal(JSON.stringify(project.drafts.douyin), dySnapAfter);
  assert.equal(JSON.stringify(project.drafts.kuaishou), ksSnapBefore);
  assert.notEqual(project.drafts.youtube.title, 'Initial YouTube Title');
  assert.equal(project.drafts.youtube.videoAssetId, videoNote.id);
  assert.equal(project.drafts.youtube.coverAssetId, null);

  // 3. Generate ONLY Kuaishou -> other 4 platforms stay byte-identical
  const ytSnapAfter = JSON.stringify(project.drafts.youtube);
  const ksRun = orchestrator.submitRun({
    instruction: '生成快手简洁版文案',
    materialIds: [videoNote.id],
    platformIds: ['kuaishou']
  });
  assert.equal(ksRun.accepted, true);
  await orchestrator.waitForRun(ksRun.requestId);

  assert.equal(JSON.stringify(project.drafts.xhs), xhsSnap);
  assert.equal(JSON.stringify(project.drafts.csdn), csdnSnap);
  assert.equal(JSON.stringify(project.drafts.douyin), dySnapAfter);
  assert.equal(JSON.stringify(project.drafts.youtube), ytSnapAfter);
  assert.notEqual(project.drafts.kuaishou.title, '初始快手标题');
  assert.equal(project.drafts.kuaishou.videoAssetId, videoNote.id);
  assert.equal(project.drafts.kuaishou.coverAssetId, coverImage.id);

  // 4. Reload from disk: all 3 video drafts keep independent copy & same shared videoAssetId
  const reloaded = new ProjectDiskStore(dir).loadProjectWithMeta().project;
  assert.equal(reloaded.drafts.douyin.videoAssetId, videoNote.id);
  assert.equal(reloaded.drafts.youtube.videoAssetId, videoNote.id);
  assert.equal(reloaded.drafts.kuaishou.videoAssetId, videoNote.id);
  assert.notEqual(reloaded.drafts.douyin.body, reloaded.drafts.youtube.body);
  assert.notEqual(reloaded.drafts.douyin.body, reloaded.drafts.kuaishou.body);

  // 5. Per-platform revision restore restores ONLY Douyin without affecting YouTube/Kuaishou/XHS/CSDN
  const initRev = reloaded.revisions.find((r) => r.reason === '初始三平台视频绑定');
  assert.ok(initRev);
  const restored = restoreRevisionForPlatform(reloaded, initRev.id, 'douyin');
  assert.equal(restored.ok, true);
  assert.equal(restored.project.drafts.douyin.title, '初始抖音标题');
  assert.deepEqual(restored.project.drafts.youtube, JSON.parse(ytSnapAfter));
  assert.deepEqual(restored.project.drafts.xhs, JSON.parse(xhsSnap));
});

test('navigation routes Douyin & Kuaishou creator pages, auth popups, and safe back actions', () => {
  assert.equal(
    classifyWindowOpen('douyin', 'https://creator.douyin.com/creator-micro/content/upload', 'foreground-tab'),
    'in-card'
  );
  assert.equal(
    classifyWindowOpen('douyin', 'https://sso.douyin.com/login', 'new-window'),
    'popup-window'
  );
  assert.equal(
    classifyWindowOpen('kuaishou', 'https://cp.kuaishou.com/article/publish/video', 'foreground-tab'),
    'in-card'
  );
  assert.equal(
    classifyWindowOpen('kuaishou', 'https://passport.kuaishou.com/pc/account/login', 'new-window'),
    'popup-window'
  );
  assert.equal(
    classifyWindowOpen('douyin', 'https://example.com/docs', 'foreground-tab'),
    'external'
  );

  const backDy = resolveCardBackAction('douyin', ['https://sso.douyin.com/login'], 0);
  assert.equal(backDy.action, 'navigate-home');
  assert.match(backDy.url, /creator\.douyin\.com/);

  const backKs = resolveCardBackAction('kuaishou', ['https://passport.kuaishou.com/pc/account/login'], 0);
  assert.equal(backKs.action, 'navigate-home');
  assert.match(backKs.url, /cp\.kuaishou\.com/);
});
