import { CreatorIcon } from '../Icon';
import type { IconName } from '../Icon';
import { EditorModule } from './EditorModule';
import { MaterialsModule } from './MaterialsModule';
import { ReviewModule } from './ReviewModule';
import { ModelsModule } from './ModelsModule';
import type {
  CreatorDockPanelProps,
  WorkbenchSectionId
} from './types';
import './production.css';
import './ai-theme.css';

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
    description: 'AI 创作在底部输入器中完成，这里只做入口提示。',
    icon: 'ai'
  }
];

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
  notice,
  showRail = false,
  showHeader = false
}: CreatorDockPanelProps) => {
  const activeMeta = SECTIONS.find((section) => section.id === activeSection) ?? SECTIONS[0];

  const renderPanel = () => {
    if (activeSection === 'editor') return <EditorModule {...editor} />;
    if (activeSection === 'materials') return <MaterialsModule {...materials} />;
    if (activeSection === 'review') return <ReviewModule {...review} />;
    if (activeSection === 'models') return <ModelsModule {...models} />;
    return (
      <p className="ct-inline-muted">AI 创作在底部输入器中完成，平台与素材选择都在输入器里。</p>
    );
  };

  return (
    <div className={`ct-dock ${showRail ? '' : 'is-single-pane'}`}>
      {showRail && (
        <nav className="ct-dock-rail" aria-label="创作工作台入口">
          {SECTIONS.map((section) => (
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
            </button>
          ))}
          <div className="ct-dock-rail-foot">
            <span className="creator-live-dot" aria-hidden="true" />
            <strong>{editor.platforms.length}</strong>
            <span>平台</span>
          </div>
        </nav>
      )}

      <section className={`ct-dock-panel ${showRail ? '' : 'is-frameless'}`} aria-label={activeMeta.label}>
        {showHeader && (
          <header className="ct-dock-head">
            <h1>{activeMeta.label}</h1>
            <p>{activeMeta.description}</p>
            {notice && (
              <div className="ct-dock-notice" role="status" aria-live="polite">
                <CreatorIcon name="check" size={13} />
                {notice}
              </div>
            )}
          </header>
        )}
        {!showHeader && notice && (
          <div className="ct-dock-notice is-floating" role="status" aria-live="polite">
            <CreatorIcon name="check" size={13} />
            <span>{notice}</span>
          </div>
        )}
        <div className="ct-dock-body">{renderPanel()}</div>
      </section>
    </div>
  );
};
