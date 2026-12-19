import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  markdownInlineToPlainText,
  markdownToPlainText,
  preparePlainTextDraftForPlatform,
  shouldStripMarkdownForPlatform
} from '../dist-electron/shared/markdown-plain.js';
import { kuaishouPhotoPlainText } from '../dist-electron/shared/kuaishou-photo.js';
import { fillSocialArticleDraft } from '../dist-electron/main/adapters/social-article.js';

test('七个纯文本平台启用自动 Markdown 转换，CSDN 与掘金等保持原样', () => {
  for (const p of ['bilibili', 'douyin', 'kuaishou', 'xhs', 'youtube', 'tiktok', 'wechat-channels']) {
    assert.equal(shouldStripMarkdownForPlatform(p), true, `${p} should strip markdown`);
  }
  for (const p of ['csdn', 'juejin', 'zhihu', 'devto', 'wechat-mp']) {
    assert.equal(shouldStripMarkdownForPlatform(p), false, `${p} must preserve markdown`);
  }
});

test('变量乘法不能被斜体吞掉，公式内外仍可去掉真正的强调标记', () => {
  for (const expr of ['a*b + c*d', 'const a = p*q + r*s', '$x*y + a*b$', '2*x*y', '(a+b)*(c+d)*n', 'a[i]*x + b[i]*y']) {
    assert.equal(markdownToPlainText(expr),expr);
    assert.equal(markdownToPlainText('*计算 '+expr+'*，**结果**'),'计算 '+expr+'，结果');
    for(const id of ['bilibili','douyin','kuaishou','xhs']) {
      const draft = {title:expr,body:'**必备物品清单：** '+expr};
      assert.deepEqual(preparePlainTextDraftForPlatform(id,draft),{title:expr,body:'必备物品清单：'+expr});
    }
  }
});

test('标准示例：标题与加粗无序列表按预期输出纯文本并保留空行', () => {
  const input = [
    '## 三、日常养护',
    '',
    '- **驱虫：** 体内每 3 个月一次。',
    '- **必备物品清单：** 狗粮、牵引绳。'
  ].join('\n');

  const expected = [
    '三、日常养护',
    '',
    '• 驱虫：体内每 3 个月一次。',
    '• 必备物品清单：狗粮、牵引绳。'
  ].join('\n');

  assert.equal(markdownToPlainText(input), expected);
});

test('覆盖加粗、斜体、删除线、行内代码、代码围栏、引用、分隔线、表格、嵌套列表与链接', () => {
  const input = [
    '# 主标题 #',
    '',
    '> 提示：使用 `npm run build` 构建，并查看 [官方文档](https://example.com/docs "文档")。',
    '> - **嵌套要点：** 支持 *斜体*、***加粗斜体*** 和 ~~过期说法~~。',
    '',
    '---',
    '',
    '1. 第一步：准备环境',
    '  - [x] 安装 Node.js',
    '  - [ ] 运行测试',
    '',
    '```ts',
    'const x = 3 * 4; // # not heading, **not bold**',
    '```',
    '',
    '| 平台 | 格式 |',
    '| --- | :---: |',
    '| **小红书** | 纯文本 |',
    '',
    '参见 [稿窗主页][home] 与 <https://gaochuang.local/help>。',
    '',
    '[home]: https://gaochuang.local'
  ].join('\n');

  const output = markdownToPlainText(input);
  assert.ok(output.includes('主标题'));
  assert.ok(!output.includes('# 主标题'));
  assert.ok(output.includes('提示：使用 npm run build 构建，并查看 官方文档 (https://example.com/docs)。'));
  assert.ok(output.includes('• 嵌套要点：支持 斜体、加粗斜体 和 过期说法。'));
  assert.ok(!output.includes('---'));
  assert.ok(output.includes('1. 第一步：准备环境'));
  assert.ok(output.includes('  • ☑ 安装 Node.js'));
  assert.ok(output.includes('  • ☐ 运行测试'));
  assert.ok(output.includes('const x = 3 * 4; // # not heading, **not bold**'));
  assert.ok(!output.includes('```'));
  assert.ok(output.includes('平台 | 格式'));
  assert.ok(output.includes('小红书 | 纯文本'));
  assert.ok(output.includes('参见 稿窗主页 (https://gaochuang.local) 与 https://gaochuang.local/help。'));
  assert.ok(!output.includes('[home]:'));
});

test('正确区分正常文字中的星号、井号、数学表达式、下划线标识符和话题标签', () => {
  const input = [
    '价格计算：3 * 4 = 12，分辨率 1920*1080*60，耗时约 3~5 分钟。',
    '变量名 foo_bar_baz 与 MAX_RETRY_COUNT 不应被斜体破坏。',
    '语言支持 C# 和 F#，问题单 #123 正常保留。',
    '#宠物养护 #新手养狗',
    '注*：以上数据仅供参考，5*好评。',
    '转义星号：\\*不是斜体\\*，比较表达式 a < b && c > d。'
  ].join('\n');

  const expected = [
    '价格计算：3 * 4 = 12，分辨率 1920*1080*60，耗时约 3~5 分钟。',
    '变量名 foo_bar_baz 与 MAX_RETRY_COUNT 不应被斜体破坏。',
    '语言支持 C# 和 F#，问题单 #123 正常保留。',
    '#宠物养护 #新手养狗',
    '注*：以上数据仅供参考，5*好评。',
    '转义星号：*不是斜体*，比较表达式 a < b && c > d。'
  ].join('\n');

  assert.equal(markdownToPlainText(input), expected);
});

test('preparePlainTextDraftForPlatform 不修改本地原始草稿且不影响支持 Markdown 的平台', () => {
  const original = {
    platform: 'xhs',
    title: '## **新手养狗指南** #养护',
    body: '## 一、准备\n\n- **狗粮：** 选正规品牌。',
    imageIds: ['img-1']
  };
  const xhsOut = preparePlainTextDraftForPlatform('xhs', original);
  assert.equal(xhsOut.title, '新手养狗指南 #养护');
  assert.equal(xhsOut.body, '一、准备\n\n• 狗粮：选正规品牌。');
  assert.deepEqual(xhsOut.imageIds, ['img-1']);
  // Local original draft stays untouched
  assert.equal(original.title, '## **新手养狗指南** #养护');
  assert.equal(original.body, '## 一、准备\n\n- **狗粮：** 选正规品牌。');

  const csdnOut = preparePlainTextDraftForPlatform('csdn', { ...original, platform: 'csdn' });
  assert.equal(csdnOut.title, original.title);
  assert.equal(csdnOut.body, original.body);

  const juejinOut = preparePlainTextDraftForPlatform('juejin', { ...original, platform: 'juejin' });
  assert.equal(juejinOut.body, original.body);
  assert.equal(markdownInlineToPlainText('#话题不删'), '#话题不删');
});

test('快手图文长度按 Markdown 清洗后计算，B 站专栏写入与回读一致使用纯文本且不改原稿', async () => {
  // Raw markdown is > 500 chars because of `**` wrappers, but plain text is <= 500 chars
  const bodyMd = Array.from({ length: 10 }, (_, idx) => `- **要点${idx + 1}：** ${'测'.repeat(40)}`).join('\n');
  assert.ok(bodyMd.length > 500);
  const plain = kuaishouPhotoPlainText('标题', bodyMd);
  assert.ok(plain.length <= 500, `expected <= 500 after markdown cleanup, got ${plain.length}`);

  // Verify fillSocialArticleDraft writes stripped plain text for bilibili without mutating original draft
  let appliedPayload = null;
  let wrote = false;
  const draft = {
    platform: 'bilibili',
    title: '**测试标题**',
    body: '## 一、说明\n\n- **条目：** `npm test`',
    imageIds: [],
    topics: []
  };
  const editor = {
    url: 'https://member.bilibili.com/york/read-editor',
    executeJavaScript: async (script) => {
      const m = script.match(/const p = (.+);/);
      const p = m ? JSON.parse(m[1]) : {};
      if (p.op === 'apply') {
        appliedPayload = p;
        wrote = true;
        return { ok: true };
      }
      return { mode: true, editorReady: true, existing: wrote, exact: wrote };
    }
  };
  const page = {
    getURL: () => 'https://member.bilibili.com/platform/upload/text',
    isDestroyed: () => false,
    mainFrame: { framesInSubtree: [editor] },
    executeJavaScript: async () => ({ mode: true, editorReady: true })
  };
  const res = await fillSocialArticleDraft(page, 'bilibili', draft, []);
  assert.equal(res.ok, true);
  assert.equal(appliedPayload.title, '测试标题');
  assert.equal(appliedPayload.body, '一、说明\n\n• 条目：npm test');
  // Local draft untouched
  assert.equal(draft.title, '**测试标题**');
  assert.equal(draft.body, '## 一、说明\n\n- **条目：** `npm test`');
});

test('标题尾井号、带井号语言名和围栏内的真正字面文本分别处理', () => {
  assert.equal(markdownToPlainText('# C#'), 'C#');
  assert.equal(markdownToPlainText('# C #'), 'C');
  const fence = String.fromCharCode(96).repeat(4);
  const literal = ['# not a heading', '**not emphasis**', '> not a quote'];
  assert.equal(markdownToPlainText([fence, ...literal, fence].join('\n')), literal.join('\n'));
});
