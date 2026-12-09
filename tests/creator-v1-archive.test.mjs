// 第二批：真实 version:1 存档回归（直接执行生产 LocalStore.loadProject / saveProject）。
//
// src/main/store.ts 顶层依赖 electron；这里用 tests/fixtures/creator/electron-stub-loader.mjs
// 仅把 nativeImage 替换为「无法解码图片」的离线桩，水合/合并/快照/落盘全部走生产代码。
// 不登录任何平台账号，不请求任何模型或网页。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

import { generatePlatformDrafts } from '../dist-electron/main/agent.js';
import {
  ASSETS_DIR,
  V1_STALE_IMAGE_PATH,
  makeTempDir,
  materializeV1Project,
  readV1TemplateRaw
} from './fixtures/creator/materialize-v1-project.mjs';

register(new URL('./fixtures/creator/electron-stub-loader.mjs', import.meta.url).href);
const { LocalStore, createDefaultProject } = await import('../dist-electron/main/store.js');

const OFFLINE_SETTINGS = JSON.parse(
  fs.readFileSync(new URL('./fixtures/creator/agent-settings.offline.json', import.meta.url), 'utf8')
);

function tempDir(t) {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withoutVolatileStatus(status) {
  const {
    localSavedAt: _savedAt,
    douyin: _dy,
    kuaishou: _ks,
    youtube: _yt,
    bilibili: _bi,
    'wechat-channels': _wxch,
    wechatMp: _wx,
    devto: _devto,
    juejin: _juejin,
    zhihu: _zhihu,
    tiktok: _tiktok,
    ...rest
  } = status;
  return rest;
}

function diskImages(images) {
  return images.map((img) => {
    assert.equal('previewDataUrl' in img, false, `落盘图片不应带 previewDataUrl：${img.id}`);
    return img;
  });
}

test('real v1 archive: production LocalStore keeps both manuscripts, history, stage receipts, CRLF content and a stale absolute image', (t) => {
  const base = tempDir(t);
  const materialized = materializeV1Project(base);
  const template = readV1TemplateRaw();

  // —— 夹具本身是真实 v1 形状 ——
  assert.equal(template.version, 1);
  assert.equal('schemaVersion' in template, false);
  assert.ok(template.material.content.includes('\r\n'), '素材正文应保留 CRLF');
  const note = fs.readFileSync(path.join(ASSETS_DIR, 'legacy-release-note.md'), 'utf8');
  assert.equal(
    template.material.content.replace(/\r\n/g, '\n'),
    note.replace(/\r\n/g, '\n'),
    'CRLF 夹具正文与 LF 发布说明应只有换行差异'
  );
  const staleImage = template.material.images.find((img) => img.id === 'img_v1_stale_receipt');
  assert.equal(staleImage.path, V1_STALE_IMAGE_PATH);
  assert.equal(path.win32.isAbsolute(staleImage.path), true);
  assert.equal(fs.existsSync(staleImage.path), false, '夹具应包含一条指向已不存在绝对路径的图片条目');
  assert.ok(JSON.stringify(template).includes('{{ASSETS_DIR}}'), '模板应保留占位符');
  assert.equal(materialized.serialized.includes('{{'), false, '落盘存档不应残留占位符');

  // —— 生产 loadProject ——
  const store = new LocalStore(base);
  const project = store.loadProject();

  assert.equal(project.version, 6);
  assert.equal(store.getMigrationMeta().migratedFromVersion, 1);
  assert.equal(project.projectName, template.projectName);
  assert.deepEqual(project.drafts.xhs, materialized.raw.drafts.xhs, '小红书手稿应逐字段原样读回');
  assert.deepEqual(project.drafts.csdn, materialized.raw.drafts.csdn, 'CSDN 手稿应逐字段原样读回');
  assert.equal(project.drafts.douyin.platform, 'douyin');
  assert.equal(project.drafts.youtube.platform, 'youtube');
  assert.equal(project.drafts.kuaishou.platform, 'kuaishou');
  assert.equal(project.drafts.xhs.platform, 'xhs');
  assert.equal(project.drafts.csdn.platform, 'csdn');
  assert.notDeepEqual(project.drafts.xhs.imageIds, project.drafts.csdn.imageIds);
  assert.deepEqual(project.revisions, materialized.raw.revisions, '历史快照顺序与内容应完整保留');

  // 素材：CRLF 原样、路径绝对、失效条目保留
  assert.equal(project.material.title, template.material.title);
  assert.equal(project.material.importedAt, template.material.importedAt);
  assert.equal(project.material.sourcePath, path.join(materialized.assetsDir, 'legacy-release-note.md'));
  assert.ok(project.material.content.includes('\r\n'), '生产读入不应改写 CRLF');
  assert.deepEqual(
    project.material.images.map((img) => img.id),
    ['img_v1_cover', 'img_v1_timeline', 'img_v1_stale_receipt']
  );
  for (const img of project.material.images.slice(0, 2)) {
    assert.equal(path.isAbsolute(img.path), true);
    assert.equal(fs.existsSync(img.path), true);
    assert.equal(fs.statSync(img.path).size, img.sizeBytes);
    assert.equal(img.name, path.basename(img.path));
  }
  assert.deepEqual(
    project.material.images[2],
    staleImage,
    '绝对路径失效的图片条目应原样保留，不静默删除'
  );

  // 交付阶段：已填入 / 已核对与另一侧未填入同时保留
  assert.deepEqual(withoutVolatileStatus(project.status), withoutVolatileStatus(materialized.raw.status));
  assert.equal(project.status.xhsDraftId, 'v1-fixture-xhs-draft');
  assert.equal(project.status.xhsVerifyMethod, 'indexeddb-receipt');
  assert.equal(project.status.xhsDraftVerifiedAt, '2026-11-30 21:52:10');
  assert.equal(project.status.csdnFilledAt, null);
  assert.equal(project.status.csdnVerifyMethod, 'none');
  assert.equal(project.status.localFilePath, materialized.projectFilePath);
});

test('CSDN-only generation then production save + reload: XHS stays byte-identical and delivery stages do not advance', async (t) => {
  const base = tempDir(t);
  const materialized = materializeV1Project(base);
  const store = new LocalStore(base);
  const project = store.loadProject();

  const xhsBefore = JSON.stringify(project.drafts.xhs);
  const csdnBefore = JSON.stringify(project.drafts.csdn);

  const res = await generatePlatformDrafts(
    { material: project.material, target: 'csdn', currentDrafts: project.drafts },
    OFFLINE_SETTINGS
  );
  assert.equal(res.ok, true);
  assert.equal(res.modeUsed, 'structured-local');
  assert.equal(res.xhs, undefined, '只选 CSDN 时不应返回小红书稿件');
  assert.ok(res.csdn?.title);
  assert.deepEqual(project.drafts.xhs, materialized.raw.drafts.xhs, '生成器不应就地修改入参（xhs）');
  assert.deepEqual(project.drafts.csdn, materialized.raw.drafts.csdn, '生成器不应就地修改入参（csdn）');

  // 与 DockApp.handleGenerate 相同的调用点合并（res 缺省平台沿用原稿）；保存/落盘/读回均为生产实现。
  const next = {
    ...project,
    drafts: {
      ...project.drafts,
      xhs: res.xhs ?? project.drafts.xhs,
      csdn: res.csdn ?? project.drafts.csdn
    }
  };
  const saved = store.saveProject(next, '重新生成 CSDN 稿件', 'csdn');
  assert.match(saved.savedAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

  // 新实例模拟重启
  const reloaded = new LocalStore(base).loadProject();
  assert.equal(JSON.stringify(reloaded.drafts.xhs), xhsBefore, '小红书手稿应逐字节不变（含字段顺序）');
  assert.notEqual(JSON.stringify(reloaded.drafts.csdn), csdnBefore);
  assert.equal(reloaded.drafts.csdn.platform, 'csdn');
  assert.deepEqual(reloaded.drafts.csdn.imageIds, project.material.images.map((img) => img.id));

  assert.equal(reloaded.revisions.length, project.revisions.length + 1);
  assert.equal(reloaded.revisions[0].platform, 'csdn');
  assert.equal(reloaded.revisions[0].reason, '重新生成 CSDN 稿件');
  assert.deepEqual(reloaded.revisions[0].xhs, project.drafts.xhs);
  assert.deepEqual(reloaded.revisions.slice(1), project.revisions);

  // 生成与保存不得推进「已填入 / 已核对」；只刷新 localSavedAt
  assert.deepEqual(withoutVolatileStatus(reloaded.status), withoutVolatileStatus(project.status));
  assert.equal(reloaded.status.xhsDraftVerifiedAt, project.status.xhsDraftVerifiedAt);
  assert.equal(reloaded.status.csdnFilledAt, null);
  assert.deepEqual(reloaded.material.images.slice(0, 2).map((img) => img.id), ['img_v1_cover', 'img_v1_timeline']);
  assert.equal(reloaded.material.images[2].id, 'img_v1_stale_receipt');
  assert.deepEqual(diskImages(reloaded.material.images).map((img) => img.id), reloaded.material.images.map((img) => img.id));
});

test('production save strips previewDataUrl, restart restores drafts/history/stages, and corrupt JSON falls back without throwing', (t) => {
  const base = tempDir(t);
  const materialized = materializeV1Project(base);
  const store = new LocalStore(base);
  const project = store.loadProject();

  const withPreview = {
    ...project,
    material: {
      ...project.material,
      images: project.material.images.map((img, index) =>
        index === 0 ? { ...img, previewDataUrl: 'data:image/png;base64,AAAA' } : img
      )
    }
  };
  store.saveProject(withPreview);

  const onDisk = JSON.parse(fs.readFileSync(materialized.projectFilePath, 'utf8'));
  assert.equal(onDisk.material.images.some((img) => 'previewDataUrl' in img), false);
  assert.deepEqual(onDisk.drafts, project.drafts);
  assert.deepEqual(onDisk.revisions, project.revisions);
  assert.deepEqual(onDisk.material.images[2], project.material.images[2]);

  const reloaded = new LocalStore(base).loadProject();
  assert.deepEqual(reloaded.drafts, project.drafts);
  assert.deepEqual(reloaded.revisions, project.revisions);
  assert.deepEqual(withoutVolatileStatus(reloaded.status), withoutVolatileStatus(onDisk.status));
  assert.deepEqual(reloaded.material.images.map((img) => img.id), project.material.images.map((img) => img.id));

  // 无 revisionReason 的保存不追加历史
  store.saveProject(reloaded);
  assert.equal(new LocalStore(base).loadProject().revisions.length, project.revisions.length);

  // 损坏 JSON：生产实现回退默认项目且不抛错
  const corruptText = '{ "version": 1, "drafts": ';
  fs.writeFileSync(materialized.projectFilePath, corruptText, 'utf8');
  const fallback = new LocalStore(base).loadProject();
  assert.deepEqual(fallback, createDefaultProject(materialized.projectFilePath));
  assert.equal(fallback.revisions.length, 0);
  assert.equal(fs.readFileSync(materialized.projectFilePath, 'utf8'), corruptText, '读入时保留原损坏文件');
  const corruptBackup = fs.readdirSync(base).find((name) => name.includes('.corrupt.') && name.endsWith('.bak'));
  assert.ok(corruptBackup);
  assert.equal(fs.readFileSync(path.join(base, corruptBackup), 'utf8'), corruptText);
});

test('production saveProject caps revision history at 25 newest-first entries across restarts', (t) => {
  const base = tempDir(t);
  const materialized = materializeV1Project(base);
  const store = new LocalStore(base);
  let project = store.loadProject();

  for (let index = 1; index <= 30; index += 1) {
    project = store.saveProject(project, `离线快照 ${index}`, 'csdn').project;
  }

  assert.equal(project.revisions.length, 25);
  assert.equal(project.revisions[0].reason, '离线快照 30');
  assert.equal(project.revisions[24].reason, '离线快照 6');
  assert.deepEqual(project.revisions[0].xhs, project.drafts.xhs);

  const reloaded = new LocalStore(base).loadProject();
  assert.equal(reloaded.revisions.length, 25);
  assert.equal(reloaded.revisions[0].id, project.revisions[0].id);
  assert.equal(reloaded.revisions[0].reason, '离线快照 30');
});
