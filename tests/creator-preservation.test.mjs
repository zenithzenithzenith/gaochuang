// 第一批 Freebuff 回归夹具测试：合成旧版项目 + 「只选 CSDN 不覆盖小红书」基线回归。
// 夹具与断言说明见 tests/fixtures/creator/ 下的合成样例。
// 说明：本文件只读取离线夹具（apiKey 为空、mode=structured-local），不登录真实账号，不请求真实模型。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { generatePlatformDrafts } from '../dist-electron/main/agent.js';
import { extractMaterialFacts, validateXhsDraft } from '../dist-electron/shared/fact-check.js';
import {
  LEGACY_PROJECT_PATH,
  LEGACY_RELEASE_NOTE_PATH,
  loadLegacyProject,
  readLegacyRaw,
  readOfflineSettings
} from './fixtures/creator/load-legacy-project.mjs';

const OFFLINE_SETTINGS = readOfflineSettings();
const LOCAL_MODEL_LABEL = '本地结构化生成器（未连接外部大模型）';

// 镜像 DockApp.handleGenerate 的合并规则（res.xhs / res.csdn 缺省时保留原稿），
// 以及 LocalStore.saveProject 的历史快照行为。store.ts 依赖 electron，无法在 node:test 中直接导入，
// 因此这里只镜像这两段纯逻辑；待共享持久化接口落定后改为调用共享实现（见 handoff 文档）。
function applyGeneration(project, res, revisionReason, revisionPlatform) {
  const savedAt = '2026-12-02 00:00:00';
  const mergedDrafts = {
    xhs: res.xhs ? res.xhs : project.drafts.xhs,
    csdn: res.csdn ? res.csdn : project.drafts.csdn
  };
  const revisions = [
    {
      id: 'rev_fixture_apply',
      createdAt: savedAt,
      reason: revisionReason,
      platform: revisionPlatform,
      xhs: structuredClone(mergedDrafts.xhs),
      csdn: structuredClone(mergedDrafts.csdn)
    },
    ...project.revisions
  ].slice(0, 25);

  return {
    ...project,
    drafts: mergedDrafts,
    revisions,
    status: { ...project.status, localSavedAt: savedAt }
  };
}

function withoutLocalSavedAt(status) {
  const { localSavedAt: _ignored, ...rest } = status;
  return rest;
}

test('creator fixture: legacy project carries two independent manuscripts, bound images, history and delivery state', () => {
  const raw = readLegacyRaw();
  assert.equal(raw.schemaVersion, 0);
  assert.equal(raw.version, undefined);
  assert.equal(raw.drafts.xhs.modelLabel, undefined, '旧版手稿不应带 modelLabel');
  assert.equal(raw.status.xhsVerifyMethod, undefined, '旧版状态不应带 xhsVerifyMethod');
  assert.equal(raw.status.csdnVerifyMethod, undefined, '旧版状态不应带 csdnVerifyMethod');

  const project = loadLegacyProject();
  assert.equal(project.version, 1);

  // 两份手稿完全独立
  assert.equal(project.drafts.xhs.platform, 'xhs');
  assert.equal(project.drafts.csdn.platform, 'csdn');
  assert.notEqual(project.drafts.xhs.title, project.drafts.csdn.title);
  assert.notEqual(project.drafts.xhs.body, project.drafts.csdn.body);
  assert.equal(validateXhsDraft(project.drafts.xhs).valid, true);

  // 图片绑定：手稿引用的 id 都能在素材里找到，磁盘文件与记录的字节数一致
  assert.ok(project.material.images.length >= 2);
  const imageIds = new Set(project.material.images.map((img) => img.id));
  for (const id of [...project.drafts.xhs.imageIds, ...project.drafts.csdn.imageIds]) {
    assert.ok(imageIds.has(id), `手稿引用了未绑定的图片 ${id}`);
  }
  assert.notDeepEqual(project.drafts.xhs.imageIds, project.drafts.csdn.imageIds);
  for (const img of project.material.images) {
    assert.equal(fs.statSync(img.path).size, img.sizeBytes, `图片大小与夹具记录不一致：${img.id}`);
  }

  // 素材正文与磁盘上的虚构发布说明一致，事实锚点可提取
  const releaseNote = fs.readFileSync(LEGACY_RELEASE_NOTE_PATH, 'utf8');
  assert.equal(project.material.content.replace(/\r\n/g, '\n'), releaseNote.replace(/\r\n/g, '\n'));
  const facts = extractMaterialFacts(project.material.content);
  assert.ok(facts.versions.includes('v3.2.0'));
  assert.ok(facts.commands.includes('npm run fixture:check'));
  assert.ok(facts.constraints.some((c) => c.includes('仅支持 Windows x64')));

  // 历史快照与草稿状态
  assert.equal(project.revisions.length, 2);
  assert.deepEqual(project.revisions.map((rev) => rev.platform), ['csdn', 'both']);
  assert.ok(project.revisions.every((rev) => rev.xhs?.platform === 'xhs' && rev.csdn?.platform === 'csdn'));
  assert.equal(project.status.xhsDraftId, 'fixture-xhs-draft-001');
  assert.equal(project.status.xhsFilledAt, '2026-11-18 10:20:00');
  assert.equal(project.status.csdnFilledAt, null);
  assert.equal(project.status.localFilePath, LEGACY_PROJECT_PATH);
  // 旧版缺失字段由水合补默认值
  assert.equal(project.status.xhsVerifyMethod, 'none');
  assert.equal(project.status.csdnVerifyMethod, 'none');
  assert.equal(project.status.csdnDraftUrl, null);
});

test('selecting only CSDN leaves the existing XHS manuscript untouched (baseline regression)', async () => {
  const project = loadLegacyProject();
  const inputSnapshot = structuredClone(project);
  const xhsSerialized = JSON.stringify(project.drafts.xhs);
  const csdnSerialized = JSON.stringify(project.drafts.csdn);

  const res = await generatePlatformDrafts(
    { material: project.material, target: 'csdn', currentDrafts: project.drafts },
    OFFLINE_SETTINGS
  );

  assert.equal(res.ok, true);
  assert.equal(res.modeUsed, 'structured-local');
  assert.equal(res.modelLabel, LOCAL_MODEL_LABEL);
  assert.equal(res.xhs, undefined, '只选 CSDN 时不应返回小红书稿件');
  assert.ok(res.csdn?.title, '只选 CSDN 时应返回 CSDN 稿件');
  // 生成器不得就地修改传入的项目
  assert.deepEqual(project, inputSnapshot);

  const next = applyGeneration(project, res, '重新生成 CSDN 稿件', 'csdn');

  // 小红书手稿逐字段、逐序列化顺序都与旧版一致
  assert.equal(JSON.stringify(next.drafts.xhs), xhsSerialized);
  assert.deepEqual(next.drafts.xhs, project.drafts.xhs);
  // CSDN 手稿确实更新，且图片仍绑定到素材
  assert.notEqual(JSON.stringify(next.drafts.csdn), csdnSerialized);
  assert.equal(next.drafts.csdn.platform, 'csdn');
  assert.deepEqual(next.drafts.csdn.imageIds, project.material.images.map((img) => img.id));

  // 历史快照记录本次 CSDN 生成，并完整保留未受影响的小红书手稿
  assert.equal(next.revisions.length, project.revisions.length + 1);
  assert.equal(next.revisions[0].platform, 'csdn');
  assert.equal(next.revisions[0].reason, '重新生成 CSDN 稿件');
  assert.deepEqual(next.revisions[0].xhs, project.drafts.xhs);
  assert.deepEqual(next.revisions.slice(1), project.revisions);

  // 生成动作不推进「已填入 / 已核对」交付阶段
  assert.deepEqual(withoutLocalSavedAt(next.status), withoutLocalSavedAt(project.status));
  // 素材保持不变
  assert.deepEqual(next.material, project.material);
});

test('selecting only XHS leaves the existing CSDN manuscript untouched (reverse check)', async () => {
  const project = loadLegacyProject();
  const inputSnapshot = structuredClone(project);
  const csdnSerialized = JSON.stringify(project.drafts.csdn);
  const xhsSerialized = JSON.stringify(project.drafts.xhs);

  const res = await generatePlatformDrafts(
    { material: project.material, target: 'xhs', currentDrafts: project.drafts },
    OFFLINE_SETTINGS
  );

  assert.equal(res.ok, true);
  assert.equal(res.modeUsed, 'structured-local');
  assert.equal(res.csdn, undefined, '只选小红书时不应返回 CSDN 稿件');
  assert.ok(res.xhs?.title, '只选小红书时应返回小红书稿件');
  assert.deepEqual(project, inputSnapshot);

  const next = applyGeneration(project, res, '重新生成 小红书 稿件', 'xhs');

  assert.equal(JSON.stringify(next.drafts.csdn), csdnSerialized);
  assert.deepEqual(next.drafts.csdn, project.drafts.csdn);
  assert.notEqual(JSON.stringify(next.drafts.xhs), xhsSerialized);
  assert.equal(next.drafts.xhs.platform, 'xhs');
  assert.ok(Array.from(next.drafts.xhs.title).length <= 20);
  assert.equal(validateXhsDraft(next.drafts.xhs).valid, true);
  assert.deepEqual(next.drafts.xhs.imageIds, project.material.images.map((img) => img.id));

  assert.equal(next.revisions[0].platform, 'xhs');
  assert.deepEqual(next.revisions[0].csdn, project.drafts.csdn);
  assert.deepEqual(next.revisions.slice(1), project.revisions);
  assert.deepEqual(withoutLocalSavedAt(next.status), withoutLocalSavedAt(project.status));
  assert.deepEqual(next.material, project.material);
});
