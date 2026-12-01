import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyWindowOpen,
  isCsdnEditorUrl,
  PLATFORM_HOME_URLS,
  resolveCardBackAction
} from '../dist-electron/shared/navigation.js';
import {
  extractMaterialFacts,
  runFactCheck,
  validateXhsDraft
} from '../dist-electron/shared/fact-check.js';
import {
  generatePlatformDrafts,
  rewritePlatformDraft
} from '../dist-electron/main/agent.js';

const SAMPLE_MATERIAL_TEXT = `# 稿窗 v0.1.0 预览版发布说明

基于 Electron 45.5.0 与 Node 24 开发，在 Windows 11 x64 验证通过。

- 双编辑页并行承载小红书与 CSDN 编辑器
- 支持卡片自由缩放与 80% 聚焦

\`\`\`bash
npm run build
\`\`\`

便携版可直接运行 \`GaoChuang.exe\`。

## 前提与限制
- 仅支持 Windows x64
- 小红书图文草稿仅存本机浏览器配置
- 首版停在草稿不自动点击发布
`;

function makeDraft(platform, overrides = {}) {
  return {
    platform,
    title: `${platform} 初始标题`,
    body: '初始正文第一段。\n\n初始正文第二段。',
    topics: ['效率工具'],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: '',
    ...overrides
  };
}

function makeMaterial(content = SAMPLE_MATERIAL_TEXT) {
  return {
    title: '稿窗 v0.1.0 预览版发布说明',
    sourcePath: 'demo-assets/sample-release-note.md',
    content,
    importedAt: '2026-12-01T00:00:00.000Z',
    images: [
      {
        id: 'img-1',
        name: 'workspace-overview.png',
        path: 'demo-assets/workspace-overview.png',
        sizeBytes: 1024
      },
      {
        id: 'img-2',
        name: 'draftbox-reopen.png',
        path: 'demo-assets/draftbox-reopen.png',
        sizeBytes: 2048
      }
    ]
  };
}

const LOCAL_SETTINGS = {
  mode: 'structured-local',
  provider: 'openai-compatible',
  baseUrl: '',
  apiKey: '',
  model: ''
};

test('classifyWindowOpen routes CSDN, XHS, auth popups, explicit popups, and external URLs', () => {
  assert.equal(
    classifyWindowOpen('csdn', 'https://editor.csdn.net/md?articleId=12345'),
    'in-card'
  );
  assert.equal(
    classifyWindowOpen('csdn', 'https://passport.csdn.net/login'),
    'popup-window'
  );
  assert.equal(
    classifyWindowOpen('xhs', 'https://open.weixin.qq.com/connect/qrconnect?appid=123'),
    'popup-window'
  );
  assert.equal(
    classifyWindowOpen('csdn', 'https://example.com/oauth/authorize?client_id=1'),
    'popup-window'
  );
  assert.equal(
    classifyWindowOpen('xhs', 'https://example.com/preview', 'width=800,height=600'),
    'popup-window'
  );
  assert.equal(
    classifyWindowOpen('xhs', 'https://creator.xiaohongshu.com/publish/publish'),
    'in-card'
  );
  assert.equal(
    classifyWindowOpen('csdn', 'https://docs.python.org/3/'),
    'external'
  );
});

test('resolveCardBackAction returns to platform home when no valid non-login history exists', () => {
  assert.equal(isCsdnEditorUrl('https://editor.csdn.net/md/?articleId=99'), true);
  assert.equal(isCsdnEditorUrl('https://mp.csdn.net/mp_blog/creation/home'), false);

  // Earliest CSDN editor entry -> falls back to CSDN creator home instead of dead-clicking
  assert.deepEqual(
    resolveCardBackAction('csdn', 'https://editor.csdn.net/md/', ['https://editor.csdn.net/md/'], 0),
    { action: 'navigate-home', url: PLATFORM_HOME_URLS.csdn }
  );

  // Login redirect behind CSDN editor -> skips passport.csdn.net and returns to CSDN creator home
  assert.deepEqual(
    resolveCardBackAction(
      'csdn',
      'https://editor.csdn.net/md/?articleId=123',
      ['https://passport.csdn.net/login?code=applets', 'https://editor.csdn.net/md/?articleId=123'],
      1
    ),
    { action: 'navigate-home', url: PLATFORM_HOME_URLS.csdn }
  );

  // Came from CSDN draft box -> steps back to draft box cleanly
  assert.deepEqual(
    resolveCardBackAction(
      'csdn',
      'https://editor.csdn.net/md/?articleId=123',
      ['https://mp.csdn.net/mp_blog/manage/article', 'https://editor.csdn.net/md/?articleId=123'],
      1
    ),
    { action: 'go-to-index', index: 0, url: 'https://mp.csdn.net/mp_blog/manage/article' }
  );

  // Already on CSDN home with no history -> noop
  assert.deepEqual(
    resolveCardBackAction(
      'csdn',
      'https://mp.csdn.net/mp_blog/creation/home',
      ['https://mp.csdn.net/mp_blog/creation/home'],
      0
    ),
    { action: 'noop' }
  );

  // Earliest XHS composer -> falls back to XHS creator home
  assert.deepEqual(
    resolveCardBackAction(
      'xhs',
      'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image',
      ['https://creator.xiaohongshu.com/publish/publish?from=menu&target=image'],
      0
    ),
    { action: 'navigate-home', url: PLATFORM_HOME_URLS.xhs }
  );
});

test('extractMaterialFacts and runFactCheck detect versions, commands, constraints, and omissions', () => {
  const facts = extractMaterialFacts(SAMPLE_MATERIAL_TEXT);

  assert.ok(facts.versions.includes('v0.1.0'));
  assert.ok(facts.versions.some((v) => /Electron 45\.5\.0/i.test(v)));
  assert.ok(facts.versions.some((v) => /Node 24/i.test(v)));
  assert.ok(facts.commands.includes('npm run build'));
  assert.ok(facts.commands.includes('GaoChuang.exe'));
  assert.ok(facts.constraints.some((c) => c.includes('仅支持 Windows x64')));
  assert.ok(facts.constraints.some((c) => c.includes('停在草稿')));

  const fullDraftXhs = makeDraft('xhs', {
    title: '稿窗 v0.1.0 实测',
    body: SAMPLE_MATERIAL_TEXT
  });
  const partialDraftCsdn = makeDraft('csdn', {
    title: '稿窗预览版介绍',
    body: '这是一个桌面工具介绍，未包含版本号、命令与限制说明。'
  });

  const report = runFactCheck(SAMPLE_MATERIAL_TEXT, fullDraftXhs, partialDraftCsdn);
  const vItem = report.items.find((i) => i.kind === 'version' && i.value === 'v0.1.0');
  const cmdItem = report.items.find((i) => i.kind === 'command' && i.value === 'npm run build');
  const cItem = report.items.find(
    (i) => i.kind === 'constraint' && i.value.includes('仅支持 Windows x64')
  );

  assert.ok(vItem && vItem.inXhs === true && vItem.inCsdn === false);
  assert.ok(cmdItem && cmdItem.inXhs === true && cmdItem.inCsdn === false);
  assert.ok(cItem && cItem.inXhs === true && cItem.inCsdn === false);
});

test('validateXhsDraft enforces 20-char Unicode limit, single-line title, and <=10 clean topics', () => {
  const exact20Title = '一二三四五六七八九十一二三四五六七八九🚀'; // 19 CJK + 1 emoji = 20 Unicode chars
  assert.equal(Array.from(exact20Title).length, 20);

  const validRes = validateXhsDraft(
    makeDraft('xhs', {
      title: exact20Title,
      body: '正文内容完整。',
      topics: Array.from({ length: 10 }, (_, idx) => `话题${idx + 1}`)
    })
  );
  assert.equal(validRes.valid, true);
  assert.equal(validRes.titleLength, 20);
  assert.equal(validRes.errors.length, 0);

  const over20Res = validateXhsDraft(
    makeDraft('xhs', {
      title: `${exact20Title}多`,
      body: '正文内容完整。'
    })
  );
  assert.equal(over20Res.valid, false);
  assert.equal(over20Res.titleLength, 21);

  const multilineTitleRes = validateXhsDraft(
    makeDraft('xhs', {
      title: '第一行\n第二行',
      body: '正文内容完整。'
    })
  );
  assert.equal(multilineTitleRes.valid, false);

  const badTopicsRes = validateXhsDraft(
    makeDraft('xhs', {
      title: '正常标题',
      body: '正文内容完整。',
      topics: [
        '话题1', '话题2', '话题3', '话题4', '话题5',
        '话题6', '话题7', '话题8', '话题9', '话题10',
        '话题11'
      ]
    })
  );
  assert.equal(badTopicsRes.valid, false);

  const emptyTopicRes = validateXhsDraft(
    makeDraft('xhs', {
      title: '正常标题',
      body: '正文内容完整。',
      topics: ['合法话题', '   ', '换行\n话题']
    })
  );
  assert.equal(emptyTopicRes.valid, false);
});

test('generatePlatformDrafts in structured-local mode generates both or isolated single platform', async () => {
  const material = makeMaterial();
  const initialXhs = makeDraft('xhs', { title: '保留的原XHS标题', body: '保留的原XHS正文' });
  const initialCsdn = makeDraft('csdn', { title: '保留的原CSDN标题', body: '保留的原CSDN正文' });

  const bothRes = await generatePlatformDrafts(
    {
      material,
      target: 'both',
      currentDrafts: { xhs: initialXhs, csdn: initialCsdn }
    },
    LOCAL_SETTINGS
  );

  assert.equal(bothRes.ok, true);
  assert.equal(bothRes.modeUsed, 'structured-local');
  assert.equal(bothRes.modelLabel, '本地结构化生成器（未连接外部大模型）');
  assert.ok(bothRes.xhs);
  assert.ok(bothRes.csdn);
  assert.equal(bothRes.xhs.generatedBy, 'structured-local');
  assert.equal(bothRes.csdn.generatedBy, 'structured-local');
  assert.ok(Array.from(bothRes.xhs.title).length <= 20);
  assert.equal(validateXhsDraft(bothRes.xhs).valid, true);
  assert.deepEqual(bothRes.xhs.imageIds, ['img-1', 'img-2']);
  assert.deepEqual(bothRes.csdn.imageIds, ['img-1', 'img-2']);

  // Single-target xhs must not touch csdn
  const xhsOnlyRes = await generatePlatformDrafts(
    {
      material,
      target: 'xhs',
      currentDrafts: { xhs: initialXhs, csdn: initialCsdn }
    },
    LOCAL_SETTINGS
  );
  assert.equal(xhsOnlyRes.ok, true);
  assert.ok(xhsOnlyRes.xhs);
  assert.equal(xhsOnlyRes.csdn, undefined);
  assert.equal(initialCsdn.title, '保留的原CSDN标题');

  // Single-target csdn must not touch xhs
  const csdnOnlyRes = await generatePlatformDrafts(
    {
      material,
      target: 'csdn',
      currentDrafts: { xhs: initialXhs, csdn: initialCsdn }
    },
    LOCAL_SETTINGS
  );
  assert.equal(csdnOnlyRes.ok, true);
  assert.ok(csdnOnlyRes.csdn);
  assert.equal(csdnOnlyRes.xhs, undefined);
  assert.equal(initialXhs.title, '保留的原XHS标题');
});

test('rewritePlatformDraft rewrites only the targeted paragraph and preserves others', async () => {
  const material = makeMaterial();
  const draft = makeDraft('csdn', {
    title: '稿窗 v0.1.0 发布说明',
    body: '第一段：背景介绍保持不变。\n\n第二段：这里需要补充构建命令。\n\n第三段：结尾总结保持不变。'
  });

  const res = await rewritePlatformDraft(
    {
      platform: 'csdn',
      draft,
      material,
      paragraphIndex: 1,
      instruction: '补充实操命令并精简表达'
    },
    LOCAL_SETTINGS
  );

  assert.equal(res.ok, true);
  assert.equal(res.modeUsed, 'structured-local');
  assert.equal(res.xhs, undefined);
  assert.ok(res.csdn);

  const paragraphs = res.csdn.body.split(/\n\s*\n/);
  assert.equal(paragraphs.length, 3);
  assert.equal(paragraphs[0], '第一段：背景介绍保持不变。');
  assert.notEqual(paragraphs[1], '第二段：这里需要补充构建命令。');
  assert.ok(paragraphs[1].includes('npm run build'));
  assert.equal(paragraphs[2], '第三段：结尾总结保持不变。');
});
