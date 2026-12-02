import type {
  AttachmentItem,
  FactCheckItem,
  ModelConnection,
  PlatformDefinition,
  PlatformEdit,
  RevisionItem,
  SamplePlatformId,
  ScenarioDefinition,
  StickyNote
} from './types';

export const PLATFORM_CATALOG: PlatformDefinition[] = [
  {
    id: 'xhs',
    name: '小红书',
    shortName: '红',
    handle: '@稿窗实验室',
    role: '图文笔记',
    accent: 'var(--accent-xhs)',
    soft: 'var(--accent-xhs-soft)'
  },
  {
    id: 'csdn',
    name: 'CSDN',
    shortName: 'C',
    handle: '稿窗技术号',
    role: '技术教程',
    accent: 'var(--accent-csdn)',
    soft: 'var(--accent-csdn-soft)'
  }
];

export const SCENARIOS: ScenarioDefinition[] = [
  {
    id: 'zero',
    label: '零平台',
    description: '工作区为空时的空态',
    platformIds: []
  },
  {
    id: 'one',
    label: '单平台',
    description: '只保留小红书',
    platformIds: ['xhs']
  },
  {
    id: 'two',
    label: '双平台',
    description: '小红书 + CSDN',
    platformIds: ['xhs', 'csdn']
  }
];

export const STICKY_NOTES: StickyNote[] = [
  {
    id: 'note-hook',
    kind: 'text',
    tone: 'amber',
    title: '开场钩子',
    body: '别急着写正文：先问一句「你的草稿真的存下来了吗？」',
    meta: '文字便签'
  },
  {
    id: 'note-link',
    kind: 'link',
    tone: 'blue',
    title: '官方草稿说明',
    href: 'https://creator.xiaohongshu.com',
    body: '平台草稿只保存在当前本机浏览器配置中。',
    meta: '链接便签'
  },
  {
    id: 'note-shot',
    kind: 'image',
    tone: 'mint',
    title: '双窗口工作台截图',
    body: 'demo-shot-1.png',
    meta: '1440 × 900 · 截图'
  },
  {
    id: 'note-video',
    kind: 'video',
    tone: 'rose',
    title: '草稿重开 30 秒演示',
    body: '从素材到双平台草稿箱的完整回放',
    meta: '00:30 · 录屏'
  },
  {
    id: 'note-fact',
    kind: 'text',
    tone: 'violet',
    title: '必须保留的事实',
    body: 'v0.1.0 · Windows x64 · 只停在草稿 · 发布由作者点击',
    meta: '事实锚点'
  }
];

export const SAMPLE_EDITS: Record<SamplePlatformId, PlatformEdit> = {
  xhs: {
    platformId: 'xhs',
    title: '草稿别丢：双平台创作工作流',
    body:
      '做内容最怕的不是写不出来，而是写完了，草稿没存住。\n\n' +
      '稿窗把小红书和 CSDN 放进同一个工作台：左边改稿，右边对照真实编辑页。\n\n' +
      '① 本地保存 ② 填入编辑页 ③ 草稿箱重开核对——三步都看得见，也都能回来。\n\n' +
      '首版只停在草稿。发布按钮始终留给你。',
    topics: ['内容创作', '效率工具', '小红书运营', '独立开发', '工作流'],
    noteIds: ['note-hook', 'note-link', 'note-shot', 'note-fact'],
    reviewedAt: '2026-12-02 10:24',
    updatedAt: '2026-12-02 10:24'
  },
  csdn: {
    platformId: 'csdn',
    title: '用 Electron 搭建双平台创作工作台：从素材到草稿的完整链路',
    body:
      '## 为什么要把两个编辑器放进同一块画布\n\n' +
      '写一篇多平台内容，最耗神的不是写作，而是版本、配图和草稿状态的来回同步。稿窗把两个官方编辑页放进可自由缩放的卡片，再用左侧 Agent 统一管理素材与稿件。\n\n' +
      '## 三段式交付状态\n\n' +
      '```bash\nnpm run build\nnpm run test\n```\n\n' +
      '每一步都保留可恢复的本地快照：已保存到稿窗、已填入平台编辑页、已在平台草稿箱核对。\n\n' +
      '## 适用条件\n\n' +
      '- 仅支持 Windows x64\n' +
      '- 小红书图文草稿仅存当前本机浏览器配置\n' +
      '- 首版严格停在草稿，不自动点击发布',
    topics: ['Electron', 'TypeScript', '内容创作', '桌面应用'],
    noteIds: ['note-hook', 'note-video', 'note-fact', 'note-shot'],
    reviewedAt: null,
    updatedAt: '2026-12-02 10:06'
  }
};

export const MODEL_CONNECTIONS: ModelConnection[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    vendor: 'OpenAI 兼容',
    endpoint: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    status: 'connected',
    latencyMs: 312,
    lastChecked: '今天 10:12',
    capability: '草稿生成 / 定向改写'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    vendor: 'OpenAI 兼容',
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    status: 'connected',
    latencyMs: 684,
    lastChecked: '今天 10:13',
    capability: '标题润色 / 结构重排'
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    vendor: '本机运行',
    endpoint: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    status: 'error',
    latencyMs: null,
    lastChecked: '今天 10:14',
    capability: '离线草稿 / 隐私优先'
  },
  {
    id: 'gemini',
    name: 'Gemini',
    vendor: 'Google',
    endpoint: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    status: 'unconfigured',
    latencyMs: null,
    lastChecked: '尚未测试',
    capability: '长文教程 / 多模态理解'
  }
];

export const FACT_ITEMS: FactCheckItem[] = [
  {
    id: 'fact-version',
    kind: '版本',
    label: 'v0.1.0',
    coveredPlatformIds: ['xhs', 'csdn']
  },
  {
    id: 'fact-command',
    kind: '命令',
    label: 'npm run build',
    coveredPlatformIds: ['csdn']
  },
  {
    id: 'fact-platform',
    kind: '限制',
    label: '仅支持 Windows x64',
    coveredPlatformIds: ['xhs', 'csdn']
  },
  {
    id: 'fact-draft',
    kind: '限制',
    label: '小红书草稿仅存本机 IndexedDB',
    coveredPlatformIds: ['xhs']
  },
  {
    id: 'fact-publish',
    kind: '限制',
    label: '发布按钮不自动点击',
    coveredPlatformIds: ['xhs', 'csdn']
  }
];

export const REVISIONS: RevisionItem[] = [
  {
    id: 'rev-4',
    label: 'v4 · 已审小红书稿',
    reason: '人工核对标题、正文与配图后保存',
    createdAt: '2026-12-02 10:24',
    platformIds: ['xhs', 'csdn']
  },
  {
    id: 'rev-3',
    label: 'v3 · 双平台初稿',
    reason: '生成双平台初稿（DeepSeek）',
    createdAt: '2026-12-02 09:58',
    platformIds: ['xhs', 'csdn']
  },
  {
    id: 'rev-2',
    label: 'v2 · CSDN 结构重排',
    reason: '只改写 CSDN 第 3 段，另一平台保持原样',
    createdAt: '2026-12-02 09:36',
    platformIds: ['csdn']
  },
  {
    id: 'rev-1',
    label: 'v1 · 素材导入',
    reason: '加载示例发布说明与两张截图',
    createdAt: '2026-12-02 09:12',
    platformIds: ['xhs', 'csdn']
  }
];

export const SAMPLE_ATTACHMENTS: AttachmentItem[] = [
  { id: 'att-note', name: '发布说明.md', kind: 'note', meta: '8.4 KB' },
  { id: 'att-shot', name: 'demo-shot-1.png', kind: 'image', meta: '1440 × 900' },
  { id: 'att-link', name: '官方草稿说明', kind: 'link', meta: 'creator.xiaohongshu.com' }
];

export const ATTACHMENT_POOL: AttachmentItem[] = [
  { id: 'att-shot-2', name: 'demo-shot-2.png', kind: 'image', meta: '1440 × 900' },
  { id: 'att-outline', name: '内容大纲.md', kind: 'note', meta: '2.1 KB' },
  { id: 'att-ref', name: 'Electron 文档', kind: 'link', meta: 'electronjs.org' }
];
