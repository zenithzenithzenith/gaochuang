import { CreatorIcon } from '../Icon';
import type { IconName } from '../Icon';
import { EditorModule } from './EditorModule';
import { MaterialsModule } from './MaterialsModule';
import { ReviewModule } from './ReviewModule';
import { ModelsModule } from './ModelsModule';
import { CreatorComposer } from './AiComposer';
import type {
  CreatorPlatformResult,
  CreatorWorkbenchProps,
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
    hint: '分平台稿件与运行态',
    description:
      '单一编辑入口容纳动态平台模块：按平台展示运行状态、稿件、候选稿与显式填入动作。',
    icon: 'editor'
  },
  {
    id: 'materials',
    label: '素材',
    hint: '图文 / 链接 / 视频',
    description:
      '便签支持图文、链接和视频；拖放起点只发事件，键盘用户可选择目标平台后直接绑定。',
    icon: 'image'
  },
  {
    id: 'review',
    label: '核对与版本',
    hint: '来源 / 历史 / 差异',
    description:
      '按平台查看当前来源、历史快照与正文行级差异；恢复动作始终先保留当前快照。',
    icon: 'versions'
  },
  {
    id: 'models',
    label: '模型配置',
    hint: '连接 / 模型 / 测试',
    description:
      '多连接增删改选、模型列表与手填、真实连接测试。Key 只作本次输入字段，列表仅显示已配置状态。',
    icon: 'models'
  },
  {
    id: 'ai',
    label: 'AI 创作',
    hint: '底部受控输入器',
    description:
      '底部输入器由父组件保留文本与勾选状态，支持附件、真实平台列表、窄窗滚动和中文 IME；提交只发事件。',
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

const AiSection = ({ workbench }: { workbench: CreatorWorkbenchProps }) => {
  const { composer } = workbench;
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
    <div className="ct-ai">
      <div className="ct-ai-canvas">
        <div className="ct-ai-heading">
          <div>
            <span className="ct-eyebrow">正式入口 · AI 创作</span>
            <h2>输入器固定在窗口底部，文本由父组件保留</h2>
            <p>
              这里只展示本次上下文和运行状态；真正的指令、附件和平台勾选都在底部受控输入器里。
            </p>
          </div>
          <span className="ct-soft-pill">
            {composer.open ? '输入器已展开' : '输入器已收起'}
          </span>
        </div>

        {!composer.open && (
          <div className="ct-ai-idea-card">
            <div className="ct-ai-idea-icon">
              <CreatorIcon name="sparkle" size={20} />
            </div>
            <div>
              <h3>输入器当前收起</h3>
              <p>底部胶囊会保留平台数、附件数和素材数。展开后焦点会自动回到输入框。</p>
              <button
                type="button"
                className="ct-btn ct-btn-primary ct-btn-sm"
                onClick={() => composer.onToggleOpen(true)}
              >
                <CreatorIcon name="sparkle" size={14} />
                展开输入器
              </button>
            </div>
          </div>
        )}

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
          <div className="ct-material-picker">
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
          <section className="ct-ai-result" aria-live="polite">
            <header>
              <span className="ct-result-icon">
                <CreatorIcon name="sparkle" size={18} />
              </span>
              <div>
                <strong>{composer.activeRun.finishedAt ? '本次运行已结束' : '本次运行进行中'}</strong>
                <span>
                  {composer.activeRun.instruction
                    ? `指令：${composer.activeRun.instruction}`
                    : '仅使用素材上下文'}
                </span>
              </div>
            </header>
            <div className="ct-result-meta">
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

        <div className="ct-ai-idea-card">
          <div className="ct-ai-idea-icon">
            <CreatorIcon name="sparkle" size={20} />
          </div>
          <div>
            <h3>提交只发一个运行请求</h3>
            <p>
              组件不知道模型服务、IPC 或官方网页；宿主收到 onSubmitRun 后再调度主进程。生成结果只回编辑栏，
              填入网页必须由用户在「编辑」里显式点击。
            </p>
            <div className="ct-result-meta">
              <span className="ct-result-chip is-muted">instruction: {composer.instruction.trim().length} 字</span>
              <span className="ct-result-chip is-muted">materials: {composer.selectedMaterialIds.length}</span>
              <span className="ct-result-chip is-muted">platforms: {composer.selectedPlatformIds.length}</span>
              <span className="ct-result-chip is-muted">attachments: {composer.attachments.length}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export const CreatorWorkbench = (props: CreatorWorkbenchProps) => {
  const {
    activeSection,
    onSectionChange,
    editor,
    materials,
    review,
    models,
    composer,
    extraSections = [],
    notice,
    theme = 'light',
    onToggleTheme,
    reduceMotion = false,
    onToggleReduceMotion,
    buildBadge = '受控组件'
  } = props;

  const extra = extraSections.find((section) => section.id === activeSection);
  const activeMeta = SECTIONS.find((section) => section.id === activeSection) ?? null;
  const activeIndex = activeMeta ? SECTIONS.indexOf(activeMeta) + 1 : null;

  const renderStage = () => {
    if (extra) return extra.content;
    if (activeSection === 'editor') return <EditorModule {...editor} />;
    if (activeSection === 'materials') return <MaterialsModule {...materials} />;
    if (activeSection === 'review') return <ReviewModule {...review} />;
    if (activeSection === 'models') return <ModelsModule {...models} />;
    if (activeSection === 'ai') return <AiSection workbench={props} />;
    return null;
  };

  return (
    <div className="creator-root" data-reduce-motion={reduceMotion ? 'true' : 'false'}>
      <header className="creator-topbar">
        <div className="creator-brand">
          <span className="creator-logo" aria-hidden="true">
            稿
          </span>
          <div>
            <strong>稿窗 · 创作工作台</strong>
            <span>第二批正式受控组件 · 演示数据</span>
          </div>
        </div>

        <div className="creator-top-actions">
          <span className="creator-build-badge">{buildBadge}</span>
          {onToggleTheme && (
            <div className="creator-theme-toggle" role="group" aria-label="明暗主题">
              <button
                type="button"
                className={theme === 'light' ? 'is-active' : ''}
                aria-pressed={theme === 'light'}
                onClick={() => {
                  if (theme !== 'light') onToggleTheme();
                }}
              >
                <CreatorIcon name="sun" size={15} />
                浅色
              </button>
              <button
                type="button"
                className={theme === 'dark' ? 'is-active' : ''}
                aria-pressed={theme === 'dark'}
                onClick={() => {
                  if (theme !== 'dark') onToggleTheme();
                }}
              >
                <CreatorIcon name="moon" size={15} />
                深色
              </button>
            </div>
          )}
          {onToggleReduceMotion && (
            <button
              type="button"
              className={`creator-motion-toggle ${reduceMotion ? 'is-active' : ''}`}
              aria-pressed={reduceMotion}
              title="模拟系统「减少动态效果」偏好"
              onClick={onToggleReduceMotion}
            >
              <CreatorIcon name="motion" size={15} />
              {reduceMotion ? '动态已减弱' : '微弱动效'}
            </button>
          )}
        </div>
      </header>

      <div className="creator-layout">
        <nav className="creator-rail" aria-label="创作工作台入口">
          <div className="creator-rail-head">
            <span>ENTRY</span>
            <span>{String(SECTIONS.length).padStart(2, '0')}</span>
          </div>
          {SECTIONS.map((section, index) => (
            <button
              key={section.id}
              type="button"
              className={`creator-entry ${activeSection === section.id ? 'is-active' : ''}`}
              aria-current={activeSection === section.id ? 'page' : undefined}
              onClick={() => onSectionChange(section.id)}
            >
              <span className="creator-entry-index">{String(index + 1).padStart(2, '0')}</span>
              <span className="creator-entry-icon">
                <CreatorIcon name={section.icon} size={18} />
              </span>
              <span className="creator-entry-copy">
                <strong>{section.label}</strong>
                <span>{section.hint}</span>
              </span>
              <span className="creator-entry-arrow" aria-hidden="true">
                <CreatorIcon name="arrow" size={14} />
              </span>
            </button>
          ))}

          {extraSections.length > 0 && (
            <>
              <div className="creator-rail-divider">
                <span>调试</span>
                <span>{String(extraSections.length).padStart(2, '0')}</span>
              </div>
              {extraSections.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className={`creator-entry is-debug ${activeSection === section.id ? 'is-active' : ''}`}
                  aria-current={activeSection === section.id ? 'page' : undefined}
                  onClick={() => onSectionChange(section.id)}
                >
                  <span className="creator-entry-index">DBG</span>
                  <span className="creator-entry-icon">
                    <CreatorIcon name="workspace" size={18} />
                  </span>
                  <span className="creator-entry-copy">
                    <strong>{section.label}</strong>
                    <span>{section.badge || section.hint}</span>
                  </span>
                  <span className="creator-entry-arrow" aria-hidden="true">
                    <CreatorIcon name="arrow" size={14} />
                  </span>
                </button>
              ))}
            </>
          )}

          <div className="creator-rail-foot">
            <span className="creator-live-dot" aria-hidden="true" />
            <span>
              工作区当前 <strong>{editor.platforms.length}</strong> 个平台 ·{' '}
              {composer.open ? '输入器展开' : '输入器收起'}
            </span>
          </div>
        </nav>

        <main className="creator-stage">
          <header className="creator-stage-head">
            <div className="creator-stage-title">
              <span className="ct-eyebrow">
                {extra
                  ? '调试入口'
                  : `入口 ${String(activeIndex ?? 1).padStart(2, '0')} / ${String(SECTIONS.length).padStart(2, '0')}`}
              </span>
              <h1>{extra?.label ?? activeMeta?.label ?? '创作工作台'}</h1>
              <p>{extra?.description ?? activeMeta?.description}</p>
            </div>

            <div className="creator-context-pill">
              <CreatorIcon name={extra ? 'workspace' : 'sparkle'} size={15} />
              {extra ? '第一批样板保留为调试' : '只读 props · 只发回调'}
            </div>
          </header>

          {notice && (
            <div className="creator-toast" role="status" aria-live="polite">
              <CreatorIcon name="check" size={14} />
              {notice}
            </div>
          )}

          <div className="creator-stage-body">{renderStage()}</div>
        </main>
      </div>

      <CreatorComposer {...composer} />
    </div>
  );
};
