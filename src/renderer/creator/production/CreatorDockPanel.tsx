import { CreatorIcon } from '../Icon';
import type { IconName } from '../Icon';
import { EditorModule } from './EditorModule';
import { MaterialsModule } from './MaterialsModule';
import { ReviewModule } from './ReviewModule';
import { ModelsModule } from './ModelsModule';
import type {
  CreatorDockPanelProps,
  CreatorPlatformResult,
  WorkbenchSectionId
} from './types';
import './production.css';

interface SectionMeta {
  id: WorkbenchSectionId;
  label: string;
  hint: string;
  description: string;
  icon: IconName;
}

const SECTIONS: SectionMeta[] = [
  {
    id: 'editor',
    label: '编辑',
    hint: '分平台稿件',
    description: '按平台编辑标题、正文、话题与关联素材；存入本地草稿和填入平台网页始终是两个动作。',
    icon: 'editor'
  },
  {
    id: 'materials',
    label: '素材',
    hint: '便签与绑定',
    description: '图文、链接和视频便签；拖放只发起点事件，键盘用户可先选目标平台再绑定。',
    icon: 'image'
  },
  {
    id: 'review',
    label: '核对',
    hint: '历史与差异',
    description: '按平台查看来源、历史快照与正文行级差异；恢复前由宿主保留当前快照。',
    icon: 'versions'
  },
  {
    id: 'models',
    label: '模型',
    hint: '连接与测试',
    description: '多连接增删改选、模型发现或手填、连接测试。列表只显示 Key 是否已配置。',
    icon: 'models'
  },
  {
    id: 'ai',
    label: 'AI',
    hint: '底部输入器',
    description: '底部输入器由宿主单独挂载；这里只汇总本次上下文和运行状态。',
    icon: 'ai'
  }
];

const RUN_STATUS_LABEL: Record<CreatorPlatformResult['status'], string> = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已回传',
  failed: '失败',
  aborted: '已取消',
  stale: '已丢弃'
};

function runTone(result: CreatorPlatformResult): string {
  if (result.status === 'succeeded') return 'is-ok';
  if (result.status === 'running' || result.status === 'pending') return 'is-testing';
  if (result.status === 'failed' || result.status === 'aborted' || result.status === 'stale') return 'is-err';
  return 'is-muted';
}

/** 「AI 创作」面板只做摘要，输入器本体由底部独立视图挂载。 */
const AiSummary = ({ composer }: { composer: CreatorDockPanelProps['composer'] }) => {
  const selectedPlatforms = composer.openPlatforms.filter((platform) =>
    composer.selectedPlatformIds.includes(platform.platform)
  );
  const selectedNotes = composer.availableNotes.filter((note) =>
    composer.selectedMaterialIds.includes(note.id)
  );
  const results = composer.activeRun
    ? composer.activeRun.platformIds
        .map((platformId) => composer.activeRun?.results[platformId])
        .filter((result): result is CreatorPlatformResult => Boolean(result))
    : [];

  return (
    <div className="ct-dock-ai">
      <div className="ct-ai-heading">
        <div>
          <span className="ct-eyebrow">独立底部输入器</span>
          <h2>
            {composer.open ? '输入器已展开' : '输入器已收起'}
            {composer.compact ? ' · 窄窗布局' : ''}
          </h2>
          <p>
            文本、附件、平台与素材勾选都由宿主保留；提交只发一个运行事件，生成结果只回编辑栏。
          </p>
        </div>
        <button
          type="button"
          className="ct-btn ct-btn-soft ct-btn-sm"
          onClick={() => composer.onToggleOpen(!composer.open)}
        >
          <CreatorIcon name="sparkle" size={14} />
          {composer.open ? '收起输入器' : '展开输入器'}
        </button>
      </div>

      <div className="ct-ai-context">
        <div className="ct-ai-context-head">
          <h3>本次平台上下文</h3>
          <span>
            {selectedPlatforms.length} / {composer.openPlatforms.length} 已勾选
          </span>
        </div>
        <div className="ct-ai-platform-cards">
          {composer.openPlatforms.length === 0 && (
            <span className="ct-inline-muted">工作区还没有打开平台。</span>
          )}
          {composer.openPlatforms.map((platform) => {
            const checked = composer.selectedPlatformIds.includes(platform.platform);
            return (
              <div
                key={platform.platform}
                className={`ct-ai-platform-card ${checked ? 'is-checked' : ''}`}
              >
                <span className="ct-platform-mark">{platform.displayName.slice(0, 1)}</span>
                <div>
                  <strong>{platform.displayName}</strong>
                  <span>
                    {platform.collapsed ? '已折叠 · ' : ''}
                    {platform.pageState === 'editor_ready' ? '编辑页就绪' : platform.pageState}
                  </span>
                </div>
                <span className={checked ? 'ct-inline-status' : 'ct-inline-muted'}>
                  {checked ? (
                    <>
                      <CreatorIcon name="check" size={12} />
                      已选
                    </>
                  ) : (
                    '未选'
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="ct-ai-context">
        <div className="ct-ai-context-head">
          <h3>关联素材</h3>
          <span>{selectedNotes.length} 条已勾选</span>
        </div>
        <div className="ct-dock-chip-row">
          {selectedNotes.length === 0 && (
            <span className="ct-inline-muted">本次没有勾选素材；可以只发文字指令。</span>
          )}
          {selectedNotes.map((note) => (
            <span key={note.id} className="ct-result-chip is-muted">
              <CreatorIcon
                name={
                  note.kind === 'link'
                    ? 'link'
                    : note.kind === 'image'
                      ? 'image'
                      : note.kind === 'video'
                        ? 'video'
                        : 'text'
                }
                size={12}
              />
              {note.title}
            </span>
          ))}
        </div>
      </div>

      {composer.activeRun && (
        <section className="ct-ai-context" aria-live="polite">
          <div className="ct-ai-context-head">
            <h3>{composer.activeRun.finishedAt ? '本次运行已结束' : '本次运行进行中'}</h3>
            <span>
              {composer.activeRun.instruction
                ? `指令：${composer.activeRun.instruction}`
                : '仅使用素材上下文'}
            </span>
          </div>
          <div className="ct-dock-chip-row">
            {results.map((result) => (
              <span key={result.platformId} className="ct-result-chip">
                <span className={`ct-dot platform-${result.platformId}`} />
                {result.platformId}
                <span className={`ct-status-pill ${runTone(result)}`}>
                  <span className="ct-status-dot" aria-hidden="true" />
                  {RUN_STATUS_LABEL[result.status]}
                </span>
              </span>
            ))}
          </div>
        </section>
      )}

      <div className="ct-dock-chip-row">
        <span className="ct-result-chip is-muted">指令 {composer.instruction.trim().length} 字</span>
        <span className="ct-result-chip is-muted">素材 {composer.selectedMaterialIds.length}</span>
        <span className="ct-result-chip is-muted">平台 {composer.selectedPlatformIds.length}</span>
        <span className="ct-result-chip is-muted">附件 {composer.attachments.length}</span>
      </div>
    </div>
  );
};

/**
 * 窄悬浮左栏：只渲染五个入口和当前面板，不含顶栏、工作区画布或底部输入器。
 * 宿主可以把整个组件放进真实窄左栏容器，底部输入器另行挂载 `CreatorBottomDock`。
 */
export const CreatorDockPanel = ({
  activeSection,
  onSectionChange,
  editor,
  materials,
  review,
  models,
  composer,
  notice
}: CreatorDockPanelProps) => {
  const activeMeta = SECTIONS.find((section) => section.id === activeSection) ?? SECTIONS[0];
  const activeIndex = SECTIONS.indexOf(activeMeta) + 1;

  const renderPanel = () => {
    if (activeSection === 'editor') return <EditorModule {...editor} />;
    if (activeSection === 'materials') return <MaterialsModule {...materials} />;
    if (activeSection === 'review') return <ReviewModule {...review} />;
    if (activeSection === 'models') return <ModelsModule {...models} />;
    return <AiSummary composer={composer} />;
  };

  return (
    <div className="ct-dock">
      <nav className="ct-dock-rail" aria-label="创作工作台入口">
        {SECTIONS.map((section, index) => (
          <button
            key={section.id}
            type="button"
            className={`ct-dock-rail-btn ${activeSection === section.id ? 'is-active' : ''}`}
            aria-current={activeSection === section.id ? 'page' : undefined}
            aria-label={`${section.label}：${section.hint}`}
            title={`${section.label} · ${section.hint}`}
            onClick={() => onSectionChange(section.id)}
          >
            <span className="ct-dock-icon">
              <CreatorIcon name={section.icon} size={17} />
            </span>
            <span>{section.label}</span>
            <span className="ct-dock-index" aria-hidden="true">
              {String(index + 1).padStart(2, '0')}
            </span>
          </button>
        ))}
        <div className="ct-dock-rail-foot">
          <span className="creator-live-dot" aria-hidden="true" />
          <strong>{editor.platforms.length}</strong>
          <span>平台</span>
        </div>
      </nav>

      <section className="ct-dock-panel" aria-label={activeMeta.label}>
        <header className="ct-dock-head">
          <span className="ct-eyebrow">
            入口 {String(activeIndex).padStart(2, '0')} / {String(SECTIONS.length).padStart(2, '0')}
          </span>
          <h1>{activeMeta.label}</h1>
          <p>{activeMeta.description}</p>
          {notice && (
            <div className="ct-dock-notice" role="status" aria-live="polite">
              <CreatorIcon name="check" size={13} />
              {notice}
            </div>
          )}
        </header>
        <div className="ct-dock-body">{renderPanel()}</div>
      </section>
    </div>
  );
};
