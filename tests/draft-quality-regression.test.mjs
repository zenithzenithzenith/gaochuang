// 稿窗 v0.1 质量回归与验收测试（G01-G06）：
// - G01/G02：标题限长与原子版本保护（不切断版本、单词或 Unicode 代理对）
// - G03/G04：快手命令原样保留与超限审稿诊断（正文合法、不塞提示、缺项逐条可核对）
// - G05/G06：本地段落改写诚实处理 no-op、有效改写保留分隔符、越界/真实失败不伪装为 no-op

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  generateLocalDraftForPlatform,
  rewritePlatformDraft
} from '../dist-electron/main/agent.js';
import {
  createLocalStructuredExecutor,
  CreatorOrchestrator
} from '../dist-electron/main/creator-orchestrator.js';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { generateForPlatform } from '../dist-electron/main/services/creator-model.js';
import { createModelHost } from '../dist-electron/main/services/model-host.js';
import { KNOWN_PLATFORM_IDS } from '../dist-electron/shared/creator-contract.js';
import {
  extractMaterialFacts,
  validateXhsDraft
} from '../dist-electron/shared/fact-check.js';
import { createDefaultProjectV2 } from '../dist-electron/shared/project-migration.js';
import {
  composeStructuredTitle,
  normalizeSingleLineTitle
} from '../dist-electron/shared/title-normalizer.js';
import {
  DOUYIN_LIMITS,
  KUAISHOU_LIMITS,
  WECHAT_CHANNELS_LIMITS,
  deriveWechatChannelsShortTitle,
  validateKuaishouDraft
} from '../dist-electron/shared/video-adapters.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEMO_NOTE_PATH = path.resolve(HERE, '..', 'demo-assets', 'sample-release-note.md');
const DEMO_NOTE_CONTENT = fs.readFileSync(DEMO_NOTE_PATH, 'utf8');

const LOCAL_SETTINGS = {
  mode: 'structured-local',
  provider: 'openai-compatible',
  baseUrl: '',
  apiKey: '',
  model: ''
};

function makeDemoMaterial() {
  return {
    title: '稿窗 v0.1.0 预览版发布说明',
    sourcePath: DEMO_NOTE_PATH,
    content: DEMO_NOTE_CONTENT,
    importedAt: '2026-12-09 09:00:00',
    images: [
      { id: 'img_demo_1', name: 'workspace-overview.png', path: 'demo-assets/workspace-overview.png', sizeBytes: 1024 },
      { id: 'img_demo_2', name: 'draftbox-reopen.png', path: 'demo-assets/draftbox-reopen.png', sizeBytes: 2048 }
    ]
  };
}

function makeTempDir(prefix = 'gaochuang-quality-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeOpenCards(platforms) {
  return platforms.map((platform, idx) => ({
    platform,
    displayName: platform,
    collapsed: false,
    visible: true,
    zOrder: idx + 1,
    bounds: { x: 20 + idx * 40, y: 40, width: 640, height: 760 },
    pageState: 'editor_ready'
  }));
}

/**
 * 按完整 token 检查标题是否残留被截断的 Electron 版本片段（如 Electron 4、Electron 45.5、Electr），
 * 绝不把合法完整 token「Electron 45.5.0」误判为「Electron 4」。
 */
function hasTruncatedElectronToken(title) {
  const withoutFull = title.replace(/\bElectron\s+45\.5\.0\b/g, '');
  if (/\bElectron\s+45\.5\b/.test(withoutFull)) return true;
  if (/\bElectron\s+45\b/.test(withoutFull)) return true;
  if (/\bElectron\s+4\b/.test(withoutFull)) return true;
  if (/\bElectr(?:o)?\b/.test(withoutFull)) return true;
  return false;
}

function hasLoneSurrogate(text) {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}

test('G01 title regression: demo release note never produces truncated Electron version fragments on xhs, douyin, or wechat-channels', () => {
  const material = makeDemoMaterial();
  const instruction = '根据示例发布说明，准备初稿并保留版本和命令。';

  const xhs = generateLocalDraftForPlatform('xhs', material, instruction);
  const douyin = generateLocalDraftForPlatform('douyin', material, instruction);
  const wxch = generateLocalDraftForPlatform('wechat-channels', material, instruction);

  // XHS: non-empty, single line, <= 20 chars
  assert.equal(validateXhsDraft(xhs).valid, true, `XHS title invalid: ${JSON.stringify(xhs.title)}`);
  assert.ok(Array.from(xhs.title).length <= 20);
  assert.equal(hasTruncatedElectronToken(xhs.title), false, `XHS title truncated version: ${JSON.stringify(xhs.title)}`);
  assert.equal(hasLoneSurrogate(xhs.title), false);
  assert.ok(xhs.body.includes('Electron 45.5.0'), 'XHS 正文仍应包含完整 Electron 45.5.0');

  // Douyin: non-empty, single line, <= 30 chars
  assert.ok(douyin.title.trim().length > 0 && !/[\r\n]/.test(douyin.title));
  assert.ok(Array.from(douyin.title).length <= DOUYIN_LIMITS.maxTitleChars);
  assert.equal(hasTruncatedElectronToken(douyin.title), false, `Douyin title truncated version: ${JSON.stringify(douyin.title)}`);
  assert.equal(hasLoneSurrogate(douyin.title), false);
  assert.ok(douyin.body.includes('Electron 45.5.0'), '抖音正文仍应包含完整 Electron 45.5.0');

  // WeChat Channels: non-empty, single line, <= 16 chars
  assert.ok(wxch.title.trim().length > 0 && !/[\r\n]/.test(wxch.title));
  assert.ok(Array.from(wxch.title).length <= WECHAT_CHANNELS_LIMITS.maxShortTitleChars);
  assert.equal(hasTruncatedElectronToken(wxch.title), false, `WeChat Channels title truncated version: ${JSON.stringify(wxch.title)}`);
  assert.equal(hasLoneSurrogate(wxch.title), false);
  assert.ok(wxch.body.includes('Electron 45.5.0'), '视频号正文仍应包含完整 Electron 45.5.0');
});

test('G03 Kuaishou command preservation: demo commands, parameterized commands, and command-free material', () => {
  const demo = makeDemoMaterial();
  const instruction = '根据示例发布说明，准备初稿并保留版本和命令。';
  const ksDemo = generateLocalDraftForPlatform('kuaishou', demo, instruction);

  assert.equal(validateKuaishouDraft(ksDemo).valid, true, `快手示例稿不合法: ${validateKuaishouDraft(ksDemo).errors.join(';')}`);
  assert.ok(ksDemo.body.includes('npm run build'), `快手正文未包含 npm run build：\n${ksDemo.body}`);
  assert.ok(ksDemo.body.includes('npm start'), `快手正文未包含 npm start：\n${ksDemo.body}`);
  assert.ok(
    ksDemo.body.indexOf('npm run build') < ksDemo.body.indexOf('npm start'),
    '快手正文命令应保持原始顺序'
  );

  // Parameterized commands with exact flags, case, and order
  const paramCmd1 = 'npm run build -- --mode staging --TargetDir DistOut';
  const paramCmd2 = 'node scripts/verify-release.mjs --env Staging --strict';
  const paramMaterial = {
    title: '预发环境构建说明',
    sourcePath: null,
    content: [
      '# 预发环境构建说明',
      '',
      '基于 Node 24 执行以下命令完成构建与校验：',
      '',
      '```bash',
      paramCmd1,
      paramCmd2,
      '```'
    ].join('\n'),
    importedAt: null,
    images: []
  };
  const ksParam = generateLocalDraftForPlatform('kuaishou', paramMaterial, '保留所有命令参数');
  assert.equal(validateKuaishouDraft(ksParam).valid, true);
  assert.ok(ksParam.body.includes(paramCmd1), `缺少带参数命令 1:\n${ksParam.body}`);
  assert.ok(ksParam.body.includes(paramCmd2), `缺少带参数命令 2:\n${ksParam.body}`);
  assert.ok(ksParam.body.indexOf(paramCmd1) < ksParam.body.indexOf(paramCmd2), '带参数命令顺序不得被改变');

  // Command-free material must NOT fabricate commands or treat plain program names as commands
  const noCmdMaterial = {
    title: '桌面端日常排版心得',
    sourcePath: null,
    content: [
      '# 桌面端日常排版心得',
      '',
      '平时使用 `Electron` 桌面应用配合 `Node` 和 `settings.json` 管理创作流程。',
      '- 先梳理段落重点，再做配图核对。',
      '- 注意保持短句可读，不自动发布。'
    ].join('\n'),
    importedAt: null,
    images: []
  };
  assert.deepEqual(extractMaterialFacts(noCmdMaterial.content).commands, []);
  const ksNoCmd = generateLocalDraftForPlatform('kuaishou', noCmdMaterial, '整理为快手简介');
  assert.equal(validateKuaishouDraft(ksNoCmd).valid, true);
  assert.doesNotMatch(ksNoCmd.body, /\bnpm\s+run\b|\bnpm\s+start\b|常用命令/);
});

test('G04 Kuaishou over-budget command list: body stays valid without inline warnings and review diagnostics list exact missing commands', async (t) => {
  const tmp = makeTempDir('gaochuang-ks-overbudget-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Construct 18 distinct parameterized commands (> 1200 chars total, guaranteed over Kuaishou's 1000-char cap)
  const allCommands = Array.from({ length: 18 }, (_, i) => {
    const idx = String(i + 1).padStart(2, '0');
    return `npm run step-${idx} -- --profile release-channel-${idx} --output dist/stage-${idx}`;
  });
  const totalCmdChars = allCommands.join('\n').length;
  assert.ok(totalCmdChars > KUAISHOU_LIMITS.maxCaptionWithTagsChars, '测试夹具命令总长度必须超过快手 1000 字上限');

  const overBudgetContent = [
    '# 全链路构建命令清单 v2.4.0',
    '',
    '请按顺序执行下列构建命令：',
    '',
    '```bash',
    ...allCommands,
    '```'
  ].join('\n');

  const store = new ProjectDiskStore(tmp);
  let project = createDefaultProjectV2(store.projectFilePath);
  project.material.title = '全链路构建命令清单 v2.4.0';
  project.material.content = overBudgetContent;

  const orchestrator = new CreatorOrchestrator({
    getOpenPlatforms: () => makeOpenCards(['kuaishou']),
    getProject: () => project,
    saveProject: (next, reason, platform) => {
      const saved = store.saveProject(next, reason, platform);
      project = saved.project;
      return saved;
    },
    getSettings: () => LOCAL_SETTINGS,
    executor: createLocalStructuredExecutor()
  });

  const submit = orchestrator.submitRun({
    instruction: '生成快手稿并保留命令',
    materialIds: [],
    platformIds: ['kuaishou']
  });
  assert.equal(submit.accepted, true);
  const done = await orchestrator.waitForRun(submit.requestId);
  const ksResult = done.results.kuaishou;
  assert.equal(ksResult?.status, 'succeeded');

  const ksDraft = project.drafts.kuaishou;
  // 1. Body + title + tags must stay within Kuaishou 1000-char limit
  const validation = validateKuaishouDraft(ksDraft);
  assert.equal(validation.valid, true, `快手超限稿件校验必须通过：${validation.errors.join('；')}`);

  // 2. Body must NOT contain diagnostic messages or half-truncated commands
  assert.doesNotMatch(ksDraft.body, /正文未包含|未放入|已省略|字数上限/);

  const included = allCommands.filter((cmd) => ksDraft.body.includes(cmd));
  const actuallyMissing = allCommands.filter((cmd) => !ksDraft.body.includes(cmd));
  assert.ok(included.length > 0, '快手正文应放入可容纳的完整命令');
  assert.ok(actuallyMissing.length > 0, '超预算列表应存在未放入正文的命令');
  // Ensure no half-truncated fragment of a missing command leaked into body
  for (const missingCmd of actuallyMissing) {
    const stepToken = missingCmd.slice(0, 16); // e.g. "npm run step-15 "
    assert.equal(ksDraft.body.includes(stepToken), false, `正文不应出现被截断的半条命令：${stepToken}`);
  }

  // 3. Review diagnostics on factCheck must match exact missing commands and NEVER report missing items as passed
  assert.ok(ksResult.factCheck, '应返回快手审稿 factCheck 诊断');
  assert.equal(ksResult.factCheck.platformId, 'kuaishou');
  assert.deepEqual(ksResult.factCheck.missingCommands, actuallyMissing);
  for (const missingCmd of actuallyMissing) {
    const item = ksResult.factCheck.items.find((i) => i.kind === 'command' && i.value === missingCmd);
    assert.ok(item, `factCheck.items 缺少命令条目：${missingCmd}`);
    assert.equal(item.inTarget, false, `缺失命令不得显示为通过：${missingCmd}`);
  }
});

test('G05 & G06 local paragraph rewrite: honest no-op, clean substantive rewrite, and out-of-bounds error isolation', async (t) => {
  const tmp = makeTempDir('gaochuang-rewrite-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const material = makeDemoMaterial();
  const originalBody = '前段。\n\n这段已经很短。\n\n后段。';
  const originalUpdatedAt = '2026-12-09T01:00:00.000Z';

  // --- Direct offline API check for G05 no-op ---
  const baseDraft = {
    platform: 'csdn',
    title: 'CSDN 原始标题',
    body: originalBody,
    topics: ['Electron'],
    imageIds: ['img_demo_1'],
    updatedAt: originalUpdatedAt,
    generatedBy: 'manual',
    modelLabel: '手工编辑'
  };

  const noopRes = await rewritePlatformDraft(
    {
      platform: 'csdn',
      draft: baseDraft,
      material,
      paragraphIndex: 1,
      instruction: '用更简短的表达改写第二段，保留事实。'
    },
    LOCAL_SETTINGS
  );
  assert.equal(noopRes.ok, true);
  assert.equal(noopRes.noChange, true, '无实质改写应显式返回 noChange: true');
  assert.equal(noopRes.draft?.body, originalBody, 'no-op 正文必须逐字节不变');
  assert.equal(noopRes.draft?.updatedAt, originalUpdatedAt, 'no-op 不得刷新 updatedAt');
  assert.doesNotMatch(noopRes.draft?.body ?? '', /已按「|优化表述/);
  assert.match(noopRes.notice ?? '', /未改动/);

  // --- Orchestrator + ModelHost check for G05 no-op ---
  const store = new ProjectDiskStore(tmp);
  let project = createDefaultProjectV2(store.projectFilePath);
  project.material = material;
  project.drafts.csdn = structuredClone(baseDraft);
  project.drafts.xhs = {
    ...project.drafts.xhs,
    title: '小红书锁定原稿',
    body: '小红书原正文',
    updatedAt: '2026-12-09T01:00:00.000Z'
  };
  project = store.saveProject(project, '初始基线快照', 'all').project;

  const modelHost = await createModelHost({ settingsDir: tmp, safeStorage: null });
  await modelHost.setMode('structured-local');

  const orchestrator = new CreatorOrchestrator({
    getOpenPlatforms: () => makeOpenCards(['xhs', 'csdn']),
    getProject: () => project,
    saveProject: (next, reason, platform) => {
      const saved = store.saveProject(next, reason, platform);
      project = saved.project;
      return saved;
    },
    getSettings: () => LOCAL_SETTINGS,
    executor: (input) =>
      modelHost.executePlatform({
        ...input,
        materials: input.materials.map(({ id, kind, title, content, imageNames }) => ({
          id,
          kind: kind === 'link' ? 'text' : kind,
          title,
          content,
          imageNames
        }))
      })
  });

  const revisionsBefore = project.revisions.length;
  const xhsBefore = JSON.stringify(project.drafts.xhs);
  const csdnBefore = JSON.stringify(project.drafts.csdn);

  const noopRun = orchestrator.submitRun({
    instruction: '用更简短的表达改写第二段，保留事实。',
    materialIds: [],
    platformIds: ['csdn'],
    rewriteScope: { platform: 'csdn', paragraphIndex: 1 }
  });
  const noopDone = await orchestrator.waitForRun(noopRun.requestId);
  assert.equal(noopDone.results.csdn?.status, 'unchanged', 'no-op 不得冒充 succeeded，也不得伪装为 failed');
  assert.equal(noopDone.results.csdn?.noChange, true);
  assert.match(noopDone.results.csdn?.notice ?? '', /未改动/);
  assert.equal(JSON.stringify(project.drafts.csdn), csdnBefore, 'CSDN 稿件（含正文、updatedAt、绑定）必须逐字节不变');
  assert.equal(JSON.stringify(project.drafts.xhs), xhsBefore, '其他平台稿件必须逐字节不变');
  assert.equal(project.revisions.length, revisionsBefore, 'no-op 不得产生新版本快照');
  assert.equal(orchestrator.getRuntimeState().pendingCandidatesByPlatform.csdn, undefined, 'no-op 不得生成假候选稿');

  // --- G06: valid substantive rewrite of 4-sentence middle paragraph + preserve custom CRLF/blank separator ---
  const fourSentenceBody =
    '前段保持原样。\r\n\r\n第一句讲背景。第二句讲实现细节。第三句讲验证方法。第四句讲补充说明。\r\n\r\n后段保持原样。';
  project = {
    ...project,
    drafts: {
      ...project.drafts,
      csdn: { ...project.drafts.csdn, body: fourSentenceBody }
    }
  };
  project = store.saveProject(project, '写入四句中段', 'csdn').project;
  const revAfterSeed = project.revisions.length;

  const validRun = orchestrator.submitRun({
    instruction: '用更简短的表达改写第二段，保留事实。',
    materialIds: [],
    platformIds: ['csdn'],
    rewriteScope: { platform: 'csdn', paragraphIndex: 1 }
  });
  const validDone = await orchestrator.waitForRun(validRun.requestId);
  assert.equal(validDone.results.csdn?.status, 'succeeded');
  assert.notEqual(project.drafts.csdn.body, fourSentenceBody);
  assert.ok(project.drafts.csdn.body.startsWith('前段保持原样。\r\n\r\n'), '前段与原始 CRLF 分隔符必须保持不变');
  assert.ok(project.drafts.csdn.body.endsWith('\r\n\r\n后段保持原样。'), '后段与原始 CRLF 分隔符必须保持不变');
  assert.equal(JSON.stringify(project.drafts.xhs), xhsBefore);
  assert.equal(project.revisions.length, revAfterSeed + 1, '有效改写应落盘并生成新快照');

  // --- G06: out-of-bounds paragraph index 999 fails clearly, does not touch draft or revisions, not treated as no-op ---
  const csdnBeforeOob = JSON.stringify(project.drafts.csdn);
  const revBeforeOob = project.revisions.length;
  const oobRun = orchestrator.submitRun({
    instruction: '用更简短的表达改写第二段，保留事实。',
    materialIds: [],
    platformIds: ['csdn'],
    rewriteScope: { platform: 'csdn', paragraphIndex: 999 }
  });
  const oobDone = await orchestrator.waitForRun(oobRun.requestId);
  assert.equal(oobDone.results.csdn?.status, 'failed', '越界请求必须报告 failed，不能当作 no-op');
  assert.notEqual(oobDone.results.csdn?.noChange, true);
  assert.match(oobDone.results.csdn?.error?.message ?? '', /超出范围/);
  assert.equal(JSON.stringify(project.drafts.csdn), csdnBeforeOob);
  assert.equal(project.revisions.length, revBeforeOob);
});

test('G02 title boundaries: short title untouched, exact limit, +1 char, emoji/CJK/generic versions, versionless long title, and fallback', () => {
  // 1. Legal short title must NOT be altered needlessly
  assert.equal(normalizeSingleLineTitle('稿窗上手指南', '版本更新速览', 20), '稿窗上手指南');
  const shortNoVerMaterial = {
    title: '稿窗上手指南',
    sourcePath: null,
    content: '这是一段不包含任何版本号的普通图文介绍内容，用于验证合法短标题不被改动。',
    importedAt: null,
    images: []
  };
  assert.equal(generateLocalDraftForPlatform('xhs', shortNoVerMaterial).title, '稿窗上手指南');
  assert.equal(generateLocalDraftForPlatform('douyin', shortNoVerMaterial).title, '稿窗上手指南');
  assert.equal(generateLocalDraftForPlatform('wechat-channels', shortNoVerMaterial).title, '稿窗上手指南');

  // 2. Exact limit (20 Unicode code points including astral emoji 🚀) stays intact
  const exact20 = '一二三四五六七八九十一二三四五六七八九🚀';
  assert.equal(Array.from(exact20).length, 20);
  assert.equal(normalizeSingleLineTitle(exact20, '版本更新速览', 20), exact20);
  const exactDraft = generateLocalDraftForPlatform('xhs', {
    title: exact20,
    sourcePath: null,
    content: '正文没有版本号，测试刚好达到二十字符上限。',
    importedAt: null,
    images: []
  });
  assert.equal(exactDraft.title, exact20);
  assert.equal(validateXhsDraft(exactDraft).valid, true);

  // 3. Over by 1 char: emoji at char #20 vs #21 must NEVER split UTF-16 surrogate pairs
  const over21KeepEmoji = `${exact20}多`;
  const normKeepEmoji = normalizeSingleLineTitle(over21KeepEmoji, '版本更新速览', 20);
  assert.equal(normKeepEmoji, exact20);
  assert.equal(hasLoneSurrogate(normKeepEmoji), false);

  const over21DropEmoji = '一二三四五六七八九十一二三四五六七八九十🚀';
  const normDropEmoji = normalizeSingleLineTitle(over21DropEmoji, '版本更新速览', 20);
  assert.equal(normDropEmoji, '一二三四五六七八九十一二三四五六七八九十');
  assert.equal(Array.from(normDropEmoji).length, 20);
  assert.equal(hasLoneSurrogate(normDropEmoji), false);

  // Over by 1 char where a version crosses the boundary -> omit whole version, never leave partial version
  const crossingVersion = '独立开发者多端稿件管理 v2.3.4'; // 11 CJK + 1 space + 6 version = 18; make it 21 chars
  const crossing21 = '独立开发者多端稿件同步助手 v2.3.4'; // 13 + 1 + 6 = 20; add 1 char -> 21
  const crossing21Plus = '独立开发者多端稿件同步小助手 v2.3.4'; // 14 + 1 + 6 = 21
  assert.equal(Array.from(crossing21).length, 20);
  assert.equal(normalizeSingleLineTitle(crossing21, '版本更新速览', 20), crossing21);
  const trimmedCrossing = normalizeSingleLineTitle(crossing21Plus, '版本更新速览', 20);
  assert.ok(Array.from(trimmedCrossing).length <= 20);
  assert.doesNotMatch(trimmedCrossing, /\bv2(?:\.3)?\b/, '越界版本必须整体省略，不能留下 v2 或 v2.3 残片');
  assert.equal(trimmedCrossing, '独立开发者多端稿件同步小助手');
  assert.equal(normalizeSingleLineTitle(crossingVersion, '版本更新速览', 20), crossingVersion);

  // 4. Long mixed emoji + CJK + NON-Electron generic versions (proves rule is generic, not Electron-hardcoded)
  const genericMaterial = {
    title: '🎉桌面工作流助手🚀支持多平台同步指南',
    sourcePath: null,
    content: '本次升级基于 Python 3.12.2 与 Next.js v15.2.0-rc.1 构建，提升多端排版效率。',
    importedAt: null,
    images: []
  };
  const genericXhs = generateLocalDraftForPlatform('xhs', genericMaterial);
  const genericDouyin = generateLocalDraftForPlatform('douyin', genericMaterial);
  const genericWxch = generateLocalDraftForPlatform('wechat-channels', genericMaterial);

  for (const [label, draft, limit] of [
    ['xhs', genericXhs, 20],
    ['douyin', genericDouyin, 30],
    ['wechat-channels', genericWxch, 16]
  ]) {
    assert.ok(draft.title.trim().length > 0 && !/[\r\n]/.test(draft.title), `${label} 标题应非空单行`);
    assert.ok(Array.from(draft.title).length <= limit, `${label} 标题超限: ${draft.title}`);
    assert.equal(hasLoneSurrogate(draft.title), false, `${label} 标题不得切断代理对`);
    const strippedPython = draft.title.replace(/\bPython\s+3\.12\.2\b/gi, '');
    assert.doesNotMatch(strippedPython, /\bPython\s+3(?:\.12)?\b|\bPyth\w?\b/i, `${label} 标题不应残留半截 Python 版本: ${draft.title}`);
  }

  // 5. Versionless long title: readable fallback within limit and NEVER fabricates any version
  const noVersionLongMaterial = {
    title: '面向独立开发者的多平台桌面创作工作台图文同步效率实战全流程记录',
    sourcePath: null,
    content: '本文分享日常多平台内容同步的排版技巧、封面构图建议和审稿清单，不涉及特定软件版本。',
    importedAt: null,
    images: []
  };
  const noVerXhs = generateLocalDraftForPlatform('xhs', noVersionLongMaterial);
  const noVerDouyin = generateLocalDraftForPlatform('douyin', noVersionLongMaterial);
  const noVerWxch = generateLocalDraftForPlatform('wechat-channels', noVersionLongMaterial);
  assert.equal(validateXhsDraft(noVerXhs).valid, true);
  assert.ok(Array.from(noVerDouyin.title).length <= 30);
  assert.ok(Array.from(noVerWxch.title).length <= 16);
  for (const d of [noVerXhs, noVerDouyin, noVerWxch]) {
    assert.doesNotMatch(d.title, /\bv\d+|\d+\.\d+|Electron/i, `无版本输入不得凭空新增版本: ${d.title}`);
    assert.doesNotMatch(d.body, /\bv\d+\.\d+|Electron/i, `无版本输入正文也不得编造版本`);
  }

  // 6. Unsplittable oversized single ASCII token safely falls back to readable fallbackTitle
  const fb = normalizeSingleLineTitle('SuperUltraLongSingleIdentifierExceedingLimit', '新版本实测分享', 20);
  assert.equal(fb, '新版本实测分享');
  assert.equal(
    composeStructuredTitle({
      baseTitle: 'SuperUltraLongSingleIdentifierExceedingLimit',
      maxChars: 20,
      fallbackTitle: '新版本实测分享'
    }),
    '新版本实测分享'
  );

  // 7. deriveWechatChannelsShortTitle never slices an English word into half-word like Electr
  const derivedShort = deriveWechatChannelsShortTitle('稿窗桌面版本实战 Electron 45.5.0');
  assert.ok(derivedShort !== null && Array.from(derivedShort).length <= 16);
  assert.doesNotMatch(derivedShort, /\bElectr\b/i);
});

test('C-extra: no-op stays distinct from manual-edit conflict, cancel, real failure, and existing legacy text is never bulk-stripped', async (t) => {
  const tmp = makeTempDir('gaochuang-rewrite-states-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const store = new ProjectDiskStore(tmp);
  let project = createDefaultProjectV2(store.projectFilePath);
  // Pre-existing legacy paragraph with old phrasing MUST NOT be silently altered/deleted by other operations
  const legacyBody = '旧段落保留（已按「历史要求」优化表述）。\n\n第一句。第二句。第三句。第四句。\n\n尾段保持不变。';
  project.drafts.csdn = {
    ...project.drafts.csdn,
    title: '历史稿件',
    body: legacyBody,
    updatedAt: '2026-12-01T00:00:00.000Z'
  };
  project = store.saveProject(project, '基线', 'csdn').project;

  // 1. Rewriting paragraph 1 leaves paragraph 0 (containing legacy text) byte-identical
  const localOrch = new CreatorOrchestrator({
    getOpenPlatforms: () => makeOpenCards(['csdn']),
    getProject: () => project,
    saveProject: (next, reason, platform) => {
      const saved = store.saveProject(next, reason, platform);
      project = saved.project;
      return saved;
    },
    getSettings: () => LOCAL_SETTINGS,
    executor: createLocalStructuredExecutor()
  });

  const rw = localOrch.submitRun({
    instruction: '用更简短的表达改写第二段',
    materialIds: [],
    platformIds: ['csdn'],
    rewriteScope: { platform: 'csdn', paragraphIndex: 1 }
  });
  const rwDone = await localOrch.waitForRun(rw.requestId);
  assert.equal(rwDone.results.csdn?.status, 'succeeded');
  assert.ok(project.drafts.csdn.body.startsWith('旧段落保留（已按「历史要求」优化表述）。\n\n'), '不得批量删除历史稿件中已有类似字样');
  assert.ok(project.drafts.csdn.body.endsWith('\n\n尾段保持不变。'));

  // 2. Mid-flight manual edit during a substantive rewrite creates pending candidate (conflict protection intact)
  const slowOrch = new CreatorOrchestrator({
    getOpenPlatforms: () => makeOpenCards(['csdn']),
    getProject: () => project,
    saveProject: (next, reason, platform) => {
      const saved = store.saveProject(next, reason, platform);
      project = saved.project;
      return saved;
    },
    getSettings: () => LOCAL_SETTINGS,
    executor: async (input) => {
      await new Promise((r) => setTimeout(r, 40));
      return createLocalStructuredExecutor()(input);
    }
  });

  project.drafts.csdn = {
    ...project.drafts.csdn,
    body: '前。\n\n一。二。三。四。\n\n后。'
  };
  const conflictRun = slowOrch.submitRun({
    instruction: '精简第二段',
    materialIds: [],
    platformIds: ['csdn'],
    rewriteScope: { platform: 'csdn', paragraphIndex: 1 }
  });
  project = {
    ...project,
    drafts: {
      ...project.drafts,
      csdn: { ...project.drafts.csdn, body: '用户手动编辑后的手稿' }
    }
  };
  slowOrch.markDraftEdited('csdn');
  const conflictDone = await slowOrch.waitForRun(conflictRun.requestId);
  assert.equal(conflictDone.results.csdn?.status, 'succeeded');
  assert.equal(conflictDone.results.csdn?.conflictWithManualEdit, true);
  assert.equal(project.drafts.csdn.body, '用户手动编辑后的手稿');
  assert.ok(slowOrch.getRuntimeState().pendingCandidatesByPlatform.csdn, '有实质改写冲突时应保留待确认候选');

  // 3. Cancel during rewrite returns aborted (not unchanged / not succeeded)
  const cancelRun = slowOrch.submitRun({
    instruction: '精简第二段',
    materialIds: [],
    platformIds: ['csdn'],
    rewriteScope: { platform: 'csdn', paragraphIndex: 1 }
  });
  slowOrch.cancelRun({ requestId: cancelRun.requestId, platformIds: ['csdn'] });
  const cancelDone = await slowOrch.waitForRun(cancelRun.requestId);
  assert.equal(cancelDone.results.csdn?.status, 'aborted');
  assert.notEqual(cancelDone.results.csdn?.noChange, true);
});

test('Model mode regression (local fake OpenAI server): LLM draft title normalization and paragraph rewrite remain intact', async (t) => {
  let mode = 'generate';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (mode === 'generate') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    title: '稿窗全新桌面创作体验 Electron 45.5.0 深度测评',
                    body: '正文完整保留 Electron 45.5.0 与 `npm run build`。',
                    topics: ['稿窗', 'Electron', '效率工具', '桌面应用']
                  })
                }
              }
            ]
          })
        );
      } else if (mode === 'rewrite') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    paragraph: '模型精简后的第二段内容。'
                  })
                }
              }
            ]
          })
        );
      } else {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'upstream error' } }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const runtime = {
    id: 'conn_fake',
    name: '本地假模型',
    protocol: 'openai-compatible',
    baseUrl,
    model: 'fake-gpt',
    vision: 'no',
    apiKey: 'sk-test-local',
    revision: 1
  };

  // 1. LLM full generation applies atomic title normalization (never leaves "Electron 4")
  mode = 'generate';
  const genOut = await generateForPlatform(
    {
      requestId: 'req_llm_gen',
      platformId: 'xhs',
      instruction: '生成小红书稿',
      materials: [{ id: 'm1', kind: 'text', title: '发布说明', content: DEMO_NOTE_CONTENT }],
      currentDraft: null,
      counterpartDraft: null,
      availableImageIds: [],
      selectedImageIds: [],
      images: [],
      rewriteScope: null,
      settings: { mode: 'llm', runtime }
    },
    { fetchImpl: fetch }
  );
  assert.equal(genOut.ok, true);
  assert.equal(genOut.modeUsed, 'llm');
  assert.equal(validateXhsDraft(genOut.draft).valid, true);
  assert.equal(hasTruncatedElectronToken(genOut.draft.title), false, `LLM 归一化标题不得截断版本: ${genOut.draft.title}`);
  assert.equal(genOut.factCheck?.platformId, 'xhs');

  // 2. LLM paragraph rewrite keeps non-target paragraphs & separators intact
  mode = 'rewrite';
  const origDraft = {
    platform: 'csdn',
    title: 'CSDN 标题',
    body: '第一段不变。\n\n第二段原文。\n\n第三段不变。',
    topics: ['Electron'],
    imageIds: ['img_1'],
    updatedAt: '2026-12-09T00:00:00.000Z',
    generatedBy: 'manual',
    modelLabel: ''
  };
  const rwOut = await generateForPlatform(
    {
      requestId: 'req_llm_rw',
      platformId: 'csdn',
      instruction: '精简第二段',
      materials: [{ id: 'm1', kind: 'text', title: '发布说明', content: DEMO_NOTE_CONTENT }],
      currentDraft: origDraft,
      counterpartDraft: null,
      availableImageIds: ['img_1'],
      selectedImageIds: ['img_1'],
      images: [],
      rewriteScope: { paragraphIndex: 1 },
      settings: { mode: 'llm', runtime }
    },
    { fetchImpl: fetch }
  );
  assert.equal(rwOut.ok, true);
  assert.equal(rwOut.modeUsed, 'llm');
  assert.equal(rwOut.draft.body, '第一段不变。\n\n模型精简后的第二段内容。\n\n第三段不变。');

  // 3. Real LLM HTTP 500 failure is NEVER disguised as no-op
  mode = 'error';
  const errOut = await generateForPlatform(
    {
      requestId: 'req_llm_err',
      platformId: 'csdn',
      instruction: '精简第二段',
      materials: [{ id: 'm1', kind: 'text', title: '发布说明', content: DEMO_NOTE_CONTENT }],
      currentDraft: origDraft,
      counterpartDraft: null,
      availableImageIds: [],
      selectedImageIds: [],
      images: [],
      rewriteScope: { paragraphIndex: 1 },
      settings: { mode: 'llm', runtime }
    },
    { fetchImpl: fetch }
  );
  assert.equal(errOut.ok, false);
  assert.notEqual(errOut.noChange, true);
  assert.ok(errOut.error);
});

test('G07 all-12-platform generation + single-platform CSDN regen + disk reload preserves the other 11 drafts and delivery status', async (t) => {
  const tmp = makeTempDir('gaochuang-12platforms-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const store = new ProjectDiskStore(tmp);
  let project = createDefaultProjectV2(store.projectFilePath);
  project.material = makeDemoMaterial();
  project.openPlatforms = [...KNOWN_PLATFORM_IDS];

  const orchestrator = new CreatorOrchestrator({
    getOpenPlatforms: () => makeOpenCards([...KNOWN_PLATFORM_IDS]),
    getProject: () => project,
    saveProject: (next, reason, platform) => {
      const saved = store.saveProject(next, reason, platform);
      project = saved.project;
      return saved;
    },
    getSettings: () => LOCAL_SETTINGS,
    executor: createLocalStructuredExecutor()
  });

  // 1. Generate all 12 platforms
  const allRun = orchestrator.submitRun({
    instruction: '根据示例发布说明，准备初稿并保留版本和命令。',
    materialIds: [],
    platformIds: [...KNOWN_PLATFORM_IDS]
  });
  const allDone = await orchestrator.waitForRun(allRun.requestId);
  for (const pid of KNOWN_PLATFORM_IDS) {
    assert.equal(allDone.results[pid]?.status, 'succeeded', `${pid} 应生成成功`);
    assert.ok(project.drafts[pid].title.trim().length > 0, `${pid} 标题非空`);
    assert.ok(project.drafts[pid].body.trim().length > 0, `${pid} 正文非空`);
    assert.equal(hasTruncatedElectronToken(project.drafts[pid].title), false, `${pid} 标题不应截断 Electron 版本: ${project.drafts[pid].title}`);
    assert.equal(hasLoneSurrogate(project.drafts[pid].title), false, `${pid} 标题不应含孤立代理对`);
  }
  assert.ok(project.drafts.kuaishou.body.includes('npm run build'));
  assert.ok(project.drafts.kuaishou.body.includes('npm start'));

  // Snapshot the other 11 drafts (disk-serialized shape) and delivery statuses
  const other11Before = Object.fromEntries(
    KNOWN_PLATFORM_IDS.filter((p) => p !== 'csdn').map((p) => [p, JSON.parse(JSON.stringify(project.drafts[p]))])
  );
  assert.equal(project.status.xhsFilledAt, null);
  assert.equal(project.status.csdnFilledAt, null);

  // 2. Regenerate CSDN only
  const csdnRun = orchestrator.submitRun({
    instruction: '补充 CSDN 实操细节',
    materialIds: [],
    platformIds: ['csdn']
  });
  const csdnDone = await orchestrator.waitForRun(csdnRun.requestId);
  assert.equal(csdnDone.results.csdn?.status, 'succeeded');

  // 3. Reload from disk and verify 11 others are deeply identical + status never advanced
  const reloaded = new ProjectDiskStore(tmp).loadProject();
  for (const [pid, beforeDraft] of Object.entries(other11Before)) {
    assert.deepEqual(reloaded.drafts[pid], beforeDraft, `单独重生成 CSDN 不得影响 ${pid}`);
  }
  assert.doesNotMatch(reloaded.drafts.csdn.body, /补充 CSDN 实操细节|写作要求/);
  assert.match(reloaded.drafts.csdn.body, /npm run build/);
  assert.equal(reloaded.status.xhsFilledAt, null);
  assert.equal(reloaded.status.csdnFilledAt, null);
  assert.equal(reloaded.status.xhsDraftVerifiedAt, null);
  assert.equal(reloaded.status.csdnDraftVerifiedAt, null);
});
