import type { DraftRevision, PlatformDraft, PlatformId } from '../../../shared/types';
import type {
  ComposerAttachment,
  ModelSettingsView,
  WorkbenchNote,
  WorkspacePlatformCard
} from '../production/types';

const BASE_TIME = '2026-12-02T09:12:00.000Z';

export function cloneDraft(draft: PlatformDraft): PlatformDraft {
  return {
    ...draft,
    topics: [...draft.topics],
    imageIds: [...draft.imageIds]
  };
}

const XHS_DRAFT: PlatformDraft = {
  platform: 'xhs',
  title: '草稿别丢：双平台创作工作流',
  body:
    '做内容最怕的不是写不出来，而是写完了，草稿没存住。\n\n' +
    '稿窗把小红书和 CSDN 放进同一个工作台：左边改稿，右边对照真实编辑页。\n\n' +
    '① 本地保存 ② 填入编辑页 ③ 草稿箱重开核对——三步都看得见，也都能回来。\n\n' +
    '首版只停在草稿。发布按钮始终留给你。',
  topics: ['内容创作', '效率工具', '小红书运营', '独立开发', '工作流'],
  imageIds: ['demo-image-1', 'demo-image-2'],
  updatedAt: '2026-12-02T10:24:00.000Z',
  generatedBy: 'llm',
  modelLabel: 'DeepSeek · deepseek-chat'
};

const CSDN_DRAFT: PlatformDraft = {
  platform: 'csdn',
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
  imageIds: ['demo-image-1'],
  updatedAt: '2026-12-02T10:06:00.000Z',
  generatedBy: 'llm',
  modelLabel: 'DeepSeek · deepseek-chat'
};

export const DEMO_DRAFTS: Record<PlatformId, PlatformDraft> = {
  xhs: cloneDraft(XHS_DRAFT),
  csdn: cloneDraft(CSDN_DRAFT),
  douyin: {
    platform: 'douyin',
    title: '一条本地视频同步生成三平台文案',
    body: '共用同一段本地 MP4，在稿窗内分别调整抖音、YouTube 和快手的标题与简介，填好后由作者在官方页面确认发布。',
    topics: ['视频创作', '效率工具', '桌面应用'],
    imageIds: [],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  youtube: {
    platform: 'youtube',
    title: 'Multi-platform Video Draft Workflow (Private Upload Demo)',
    body: 'Reuse a single local MP4 across Douyin, YouTube, and Kuaishou with independent drafts and private-only YouTube upload confirmation.',
    topics: ['Electron', 'YouTube', 'Workflow'],
    imageIds: [],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  kuaishou: {
    platform: 'kuaishou',
    title: '本地视频三平台文案同步',
    body: '快手端自动按官方表单合并标题与简介，填好后停留在官方页面由作者核对确认。',
    topics: ['视频剪辑', '创作效率'],
    imageIds: [],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  bilibili: {
    platform: 'bilibili',
    title: '本地视频同步到 B 站稿件（演示）',
    body: 'B 站端只把标题、简介与标签填入投稿页，分区、原创声明与发布动作全部留给作者本人确认。',
    topics: ['科技数码', '效率工具', '独立开发'],
    imageIds: [],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  'wechat-channels': {
    platform: 'wechat-channels',
    title: '稿窗视频号创作演示',
    body: '共用本地 MP4 与封面，通过独立视频号会话填入编辑页或存为平台草稿；登录验证、原创声明与发表始终留给作者本人。',
    topics: ['视频创作', '效率工具', '独立开发'],
    imageIds: [],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  'wechat-mp': {
    platform: 'wechat-mp',
    title: '稿窗图文同步到公众号草稿箱（演示）',
    body:
      '<p>稿窗把正文、配图与封面整理成一篇公众号图文，仅写入官方<strong>草稿箱</strong>并读回核对。</p>' +
      '<p>发布动作始终留在 mp.weixin.qq.com，由作者本人确认，绝不代发。</p>',
    topics: ['内容创作', '桌面应用'],
    imageIds: [],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  devto: {
    platform: 'devto',
    title: 'Building a Draft-First Desktop Authoring Workbench with Electron',
    body:
      '## Overview\n\nWrite technical articles locally in Markdown and sync them to DEV as **unpublished drafts** (`published: false`).\n\n' +
      '```bash\nnpm run build\nnpm test\n```\n\n' +
      'Local images are exported in the publish bundle; public HTTPS URLs can be attached for cover and inline figures.',
    topics: ['electron', 'typescript', 'devtools', 'programming'],
    imageIds: [],
    canonicalUrl: null,
    coverImageUrl: null,
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  juejin: {
    platform: 'juejin',
    title: 'Electron 多平台草稿工作台架构实战',
    body: '## 核心设计\n\n使用独立会话 `WebContentsView` 承载掘金 ByteMD 编辑器，保留代码围栏。\n\n```ts\nexport const draftOnly = true;\n```',
    topics: ['Electron', 'TypeScript', '前端工程化'],
    imageIds: [],
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  zhihu: {
    platform: 'zhihu',
    title: '桌面端多平台内容工作台的草稿核对设计',
    body: '## 设计取舍\n\n知乎专栏首版接入「写文章」，将 Markdown 渲染为富文本并核对段落、[参考文档](https://event.zhihu.com/tech-creator-guide/) 与代码块。\n\n```bash\nnpm run build\n```',
    topics: ['效率工具', '桌面应用', '技术写作'],
    imageIds: [],
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  },
  tiktok: {
    platform: 'tiktok',
    title: 'Quick Desktop Walkthrough — 12-Platform Draft Workbench',
    body: 'Upload your local MP4 directly to your TikTok Inbox via official video.upload, then polish caption, cover, and publish in TikTok Studio.',
    topics: ['devtools', 'electron', 'indiedev'],
    imageIds: [],
    videoAssetId: null,
    coverAssetId: null,
    updatedAt: '2026-12-02T10:06:00.000Z',
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  }
};

const XHS_V3: PlatformDraft = {
  ...cloneDraft(XHS_DRAFT),
  title: '草稿别丢：双平台创作工作流（初稿）',
  body:
    '做内容最怕的不是写不出来，而是写完了，草稿没存住。\n\n' +
    '稿窗把两个编辑页放进同一块画布，素材、稿件和草稿状态都可以回来。\n\n' +
    '首版只停在草稿，发布按钮始终留给你。',
  updatedAt: '2026-12-02T09:58:00.000Z'
};

const CSDN_V3: PlatformDraft = {
  ...cloneDraft(CSDN_DRAFT),
  title: '用 Electron 搭建双平台创作工作台',
  body:
    '## 背景\n\n多平台内容创作最耗神的是版本同步。\n\n' +
    '## 方案\n\n把两个官方编辑页放进可自由缩放的卡片。\n\n' +
    '## 风险\n\n草稿只存在本机浏览器配置中，需要重新打开核对。',
  updatedAt: '2026-12-02T09:58:00.000Z'
};

const CSDN_V2: PlatformDraft = {
  ...cloneDraft(CSDN_V3),
  body:
    '## 背景\n\n多平台内容创作最耗神的是版本同步。\n\n' +
    '## 方案\n\n把两个官方编辑页放进可自由缩放的卡片，并按平台保存独立草稿。\n\n' +
    '## 风险与回退\n\n草稿只存在本机浏览器配置中，需要重新打开核对；恢复操作只回退本地稿件。',
  updatedAt: '2026-12-02T09:36:00.000Z'
};

const XHS_V1: PlatformDraft = {
  ...cloneDraft(XHS_DRAFT),
  title: '草稿别丢',
  body: '先把素材放进来，再决定标题和正文。',
  topics: ['内容创作'],
  imageIds: [],
  updatedAt: BASE_TIME,
  generatedBy: 'manual',
  modelLabel: '尚未生成'
};

const CSDN_V1: PlatformDraft = {
  ...cloneDraft(CSDN_DRAFT),
  title: '双平台创作工作台',
  body: '## 素材\n\n导入发布说明与两张截图。',
  topics: ['Electron'],
  imageIds: ['demo-image-1', 'demo-image-2'],
  updatedAt: BASE_TIME,
  generatedBy: 'manual',
  modelLabel: '尚未生成'
};

export function createDemoRevisions(): DraftRevision[] {
  return [
    {
      id: 'rev-demo-4',
      createdAt: '2026-12-02T10:24:00.000Z',
      reason: '人工核对标题、正文与配图后保存',
      platform: 'both',
      xhs: cloneDraft(XHS_DRAFT),
      csdn: cloneDraft(CSDN_DRAFT)
    },
    {
      id: 'rev-demo-3',
      createdAt: '2026-12-02T09:58:00.000Z',
      reason: '生成双平台初稿（DeepSeek）',
      platform: 'both',
      xhs: cloneDraft(XHS_V3),
      csdn: cloneDraft(CSDN_V3)
    },
    {
      id: 'rev-demo-2',
      createdAt: '2026-12-02T09:36:00.000Z',
      reason: '只改写 CSDN 第 3 段',
      platform: 'csdn',
      xhs: cloneDraft(XHS_V3),
      csdn: cloneDraft(CSDN_V2)
    },
    {
      id: 'rev-demo-1',
      createdAt: BASE_TIME,
      reason: '载入示例素材',
      platform: 'both',
      xhs: cloneDraft(XHS_V1),
      csdn: cloneDraft(CSDN_V1)
    }
  ];
}

export const DEMO_CURRENT_REVISION_ID = 'rev-demo-4';

export const DEMO_NOTES: WorkbenchNote[] = [
  {
    id: 'note-demo-hook',
    kind: 'text',
    tone: 'amber',
    title: '开场钩子',
    content: '别急着写正文：先问一句「你的草稿真的存下来了吗？」',
    href: null,
    sourcePath: null,
    meta: '文字便签',
    placement: { kind: 'tray' },
    boundPlatformIds: ['xhs', 'csdn'],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME
  },
  {
    id: 'note-demo-link',
    kind: 'link',
    tone: 'blue',
    title: '官方草稿说明',
    content: '平台草稿只保存在当前本机浏览器配置中。',
    href: 'https://creator.xiaohongshu.com',
    sourcePath: null,
    meta: '链接便签',
    placement: { kind: 'platform-card', platformId: 'xhs' },
    boundPlatformIds: ['xhs'],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME
  },
  {
    id: 'note-demo-shot',
    kind: 'image',
    tone: 'mint',
    title: '双窗口工作台截图',
    content: '编辑卡片与右侧真实平台并排的截图。',
    href: null,
    sourcePath: 'fixtures/creator/assets/fixture-cover.png',
    imageAssetId: 'demo-image-1',
    meta: '1440 × 900 · 截图',
    placement: { kind: 'canvas', x: 640, y: 320 },
    boundPlatformIds: ['xhs', 'csdn'],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME
  },
  {
    id: 'note-demo-video',
    kind: 'video',
    tone: 'rose',
    title: '草稿重开 30 秒演示',
    content: '从素材到双平台草稿箱的完整回放。',
    href: null,
    sourcePath: 'fixtures/creator/assets/fixture-timeline.png',
    meta: '00:30 · 录屏',
    placement: { kind: 'tray' },
    boundPlatformIds: ['csdn'],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME
  },
  {
    id: 'note-demo-fact',
    kind: 'text',
    tone: 'violet',
    title: '必须保留的事实',
    content: 'v0.1.0 · Windows x64 · 只停在草稿 · 发布由作者点击',
    href: null,
    sourcePath: null,
    meta: '事实锚点',
    placement: { kind: 'platform-card', platformId: 'csdn' },
    boundPlatformIds: ['xhs', 'csdn'],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME
  }
];

export const DEMO_SETTINGS: ModelSettingsView = {
  mode: 'auto',
  activeConnectionId: 'conn-demo-deepseek',
  secretStorageAvailable: true,
  persistent: true,
  connections: [
    {
      id: 'conn-demo-deepseek',
      name: 'DeepSeek 主力',
      protocol: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      vision: 'no',
      models: [
        { id: 'deepseek-chat', source: 'discovered' },
        { id: 'deepseek-reasoner', source: 'discovered' }
      ],
      hasApiKey: true,
      keyStorage: 'safe-storage',
      keyNeedsReentry: false,
      lastTest: {
        ok: true,
        model: 'deepseek-chat',
        latencyMs: 312,
        attempts: 1,
        testedAt: '2026-12-02T10:12:00.000Z'
      },
      updatedAt: '2026-12-02T10:12:00.000Z'
    },
    {
      id: 'conn-demo-ollama',
      name: 'Ollama 本地',
      protocol: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b',
      vision: 'unknown',
      models: [{ id: 'qwen2.5:7b', source: 'manual' }],
      hasApiKey: false,
      keyStorage: 'none',
      keyNeedsReentry: false,
      lastTest: {
        ok: false,
        model: 'qwen2.5:7b',
        latencyMs: 0,
        attempts: 1,
        testedAt: '2026-12-02T10:14:00.000Z',
        error: {
          kind: 'network',
          message: '连接被拒绝，请确认本地服务已启动',
          retryable: true
        }
      },
      updatedAt: '2026-12-02T10:14:00.000Z'
    },
    {
      id: 'conn-demo-gemini',
      name: 'Gemini 长文',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
      vision: 'yes',
      models: [
        { id: 'gemini-2.5-flash', source: 'discovered' },
        { id: 'gemini-2.5-pro', source: 'discovered' }
      ],
      hasApiKey: true,
      keyStorage: 'session-only',
      keyNeedsReentry: false,
      lastTest: null,
      updatedAt: '2026-11-30T08:00:00.000Z'
    }
  ]
};

export const DEMO_ATTACHMENTS: ComposerAttachment[] = [
  { id: 'att-demo-note', name: '发布说明.md', kind: 'note', meta: '8.4 KB' },
  { id: 'att-demo-shot', name: 'demo-shot-1.png', kind: 'image', meta: '1440 × 900' }
];

export const DEMO_ATTACHMENT_POOL: ComposerAttachment[] = [
  { id: 'att-demo-shot-2', name: 'demo-shot-2.png', kind: 'image', meta: '1440 × 900' },
  { id: 'att-demo-outline', name: '内容大纲.md', kind: 'note', meta: '2.1 KB' },
  { id: 'att-demo-ref', name: 'Electron 文档', kind: 'link', meta: 'electronjs.org' },
  { id: 'att-demo-video', name: '草稿重开演示.mp4', kind: 'video', meta: '00:30' }
];

export function buildWorkspacePlatforms(platformIds: PlatformId[]): WorkspacePlatformCard[] {
  return platformIds.map((platformId, index) => ({
    platform: platformId,
    displayName: platformId === 'xhs' ? '小红书' : 'CSDN',
    collapsed: false,
    visible: true,
    zOrder: index,
    bounds:
      platformId === 'xhs'
        ? { x: 120, y: 90, width: 720, height: 620 }
        : { x: 880, y: 120, width: 760, height: 640 },
    pageState: platformId === 'xhs' ? 'editor_ready' : 'draftbox'
  }));
}
