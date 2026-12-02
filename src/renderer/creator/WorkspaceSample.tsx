import type { CSSProperties } from 'react';
import { PLATFORM_CATALOG } from './sample-data';
import { CreatorIcon } from './Icon';
import type { PlatformDefinition, PlatformEdit, SamplePlatformId } from './types';

interface WorkspaceSampleProps {
  platforms: PlatformDefinition[];
  edits: Record<SamplePlatformId, PlatformEdit>;
  onAddPlatform: (id: SamplePlatformId) => void;
  onRemovePlatform: (id: SamplePlatformId) => void;
  onOpenEditor: (id: SamplePlatformId) => void;
}

export const WorkspaceSample = ({
  platforms,
  edits,
  onAddPlatform,
  onRemovePlatform,
  onOpenEditor
}: WorkspaceSampleProps) => {
  const missingPlatforms = PLATFORM_CATALOG.filter(
    (candidate) => !platforms.some((platform) => platform.id === candidate.id)
  );

  return (
    <div className="ct-workspace">
      <div className="ct-workspace-note">
        <span className="ct-live-dot" aria-hidden="true" />
        <span>
          当前工作区动态返回 <strong>{platforms.length}</strong> 个平台。编辑卡片、AI 平台勾选与核对徽标都读取同一份列表。
        </span>
      </div>

      <div className="ct-board" aria-label="模拟工作区平台卡片">
        {platforms.length === 0 ? (
          <div className="ct-empty-board">
            <span className="ct-empty-icon">
              <CreatorIcon name="workspace" size={28} />
            </span>
            <h3>工作区还是空的</h3>
            <p>从下方平台目录加入一个平台，编辑卡片、勾选项和核对列表会同步出现。</p>
            <div className="ct-empty-actions">
              {missingPlatforms.map((platform) => (
                <button
                  key={platform.id}
                  type="button"
                  className="ct-btn ct-btn-primary"
                  onClick={() => onAddPlatform(platform.id)}
                >
                  <CreatorIcon name="plus" size={15} />
                  加入{platform.name}
                </button>
              ))}
            </div>
          </div>
        ) : (
          platforms.map((platform, index) => {
            const edit = edits[platform.id];
            const reviewed = Boolean(edit.reviewedAt);
            return (
              <article
                key={platform.id}
                className="ct-platform-card"
                style={
                  {
                    '--platform-accent': platform.accent,
                    '--platform-soft': platform.soft,
                    '--card-tilt': index % 2 === 0 ? '-0.35deg' : '0.3deg'
                  } as CSSProperties
                }
              >
                <header className="ct-platform-card-head">
                  <span className="ct-platform-mark">{platform.shortName}</span>
                  <div className="ct-platform-card-title">
                    <strong>{platform.name}</strong>
                    <span>{platform.handle}</span>
                  </div>
                  <button
                    type="button"
                    className="ct-icon-btn"
                    title={`从模拟工作区移除${platform.name}`}
                    aria-label={`从模拟工作区移除${platform.name}`}
                    onClick={() => onRemovePlatform(platform.id)}
                  >
                    <CreatorIcon name="close" size={14} />
                  </button>
                </header>

                <div className="ct-platform-card-meta">
                  <span className="ct-soft-pill">{platform.role}</span>
                  <span className={`ct-status-pill ${reviewed ? 'is-ok' : 'is-warn'}`}>
                    <span className="ct-status-dot" aria-hidden="true" />
                    {reviewed ? '已审稿件' : '草稿待审'}
                  </span>
                </div>

                <h3 className="ct-platform-card-draft">{edit.title || '尚未创建稿件'}</h3>
                <p className="ct-platform-card-sub">
                  {edit.body.trim().split(/\n+/)[0] || '打开编辑，从一条素材便签开始。'}
                </p>

                <div className="ct-card-steps" aria-label="交付状态">
                  <span className="is-done">① 已存稿窗</span>
                  <span className="is-done">② 已填编辑页</span>
                  <span className={reviewed ? 'is-done' : ''}>{reviewed ? '③ 已核对' : '③ 待核对'}</span>
                </div>

                <footer className="ct-platform-card-foot">
                  <span className="ct-card-updated">更新于 {edit.updatedAt.slice(5)}</span>
                  <button
                    type="button"
                    className="ct-btn ct-btn-primary ct-btn-sm"
                    onClick={() => onOpenEditor(platform.id)}
                  >
                    打开编辑
                    <CreatorIcon name="arrow" size={14} />
                  </button>
                </footer>
                <span className="ct-card-spine" aria-hidden="true" />
              </article>
            );
          })
        )}
      </div>

      <section className="ct-catalog" aria-label="平台目录">
        <div>
          <h3>平台目录</h3>
          <p>样例只模拟本地状态，不连接真实平台。</p>
        </div>
        <div className="ct-catalog-actions">
          {PLATFORM_CATALOG.map((platform) => {
            const present = platforms.some((candidate) => candidate.id === platform.id);
            return (
              <button
                key={platform.id}
                type="button"
                className={`ct-catalog-chip ${present ? 'is-present' : ''}`}
                disabled={present}
                onClick={() => onAddPlatform(platform.id)}
              >
                <span className="ct-dot" style={{ background: platform.accent }} />
                {platform.name}
                {present ? <CreatorIcon name="check" size={13} /> : <CreatorIcon name="plus" size={13} />}
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
