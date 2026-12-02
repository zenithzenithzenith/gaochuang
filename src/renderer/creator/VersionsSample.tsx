import { useMemo, useState } from 'react';
import { FACT_ITEMS, PLATFORM_CATALOG, REVISIONS } from './sample-data';
import { CreatorIcon } from './Icon';
import type { PlatformDefinition, RevisionItem } from './types';

interface VersionsSampleProps {
  platforms: PlatformDefinition[];
  onNotice: (message: string) => void;
}

export const VersionsSample = ({ platforms, onNotice }: VersionsSampleProps) => {
  const [currentRevisionId, setCurrentRevisionId] = useState(REVISIONS[0].id);

  const factSummary = useMemo(() => {
    const total = FACT_ITEMS.length * platforms.length;
    const hit = platforms.reduce(
      (accumulator, platform) =>
        accumulator +
        FACT_ITEMS.filter((item) => item.coveredPlatformIds.includes(platform.id)).length,
      0
    );
    return { total, hit, missing: total - hit };
  }, [platforms]);

  const restore = (revision: RevisionItem) => {
    if (revision.id === currentRevisionId) return;
    setCurrentRevisionId(revision.id);
    onNotice(`已模拟恢复到 ${revision.label}（${revision.createdAt}），两个平台稿件将同时回退。`);
  };

  return (
    <div className="ct-review">
      <div className="ct-review-heading">
        <div>
          <span className="ct-eyebrow">核对与版本</span>
          <h2>事实保留核对与本地快照</h2>
        </div>
        <span className={`ct-status-pill ${factSummary.missing === 0 ? 'is-ok' : 'is-warn'}`}>
          <span className="ct-status-dot" aria-hidden="true" />
          {platforms.length === 0
            ? '等待平台'
            : `${factSummary.hit} / ${factSummary.total} 项命中`}
        </span>
      </div>

      <div className="ct-review-grid">
        <section className="ct-review-panel" aria-label="事实核对">
          <header className="ct-panel-head">
            <div>
              <h3>事实锚点核对</h3>
              <p>版本号、命令与限制条件是否进入各平台稿件。</p>
            </div>
            <span className="ct-count-badge">{FACT_ITEMS.length} 项</span>
          </header>

          {platforms.length === 0 ? (
            <div className="ct-mini-empty">
              <CreatorIcon name="versions" size={22} />
              <span>工作区没有平台，暂无核对范围。</span>
            </div>
          ) : (
            <div className="ct-fact-list">
              {FACT_ITEMS.map((item) => (
                <div key={item.id} className="ct-fact-row">
                  <span className={`ct-fact-kind kind-${item.kind}`}>{item.kind}</span>
                  <span className="ct-fact-label" title={item.label}>
                    {item.label}
                  </span>
                  <span className="ct-fact-hits">
                    {platforms.map((platform) => {
                      const covered = item.coveredPlatformIds.includes(platform.id);
                      return (
                        <span
                          key={platform.id}
                          className={`ct-fact-hit ${covered ? 'is-ok' : 'is-missing'}`}
                          title={`${platform.name}${covered ? '已保留' : '缺少该项'}`}
                        >
                          <span className="ct-dot" style={{ background: platform.accent }} />
                          {platform.shortName}
                          <CreatorIcon name={covered ? 'check' : 'close'} size={11} />
                        </span>
                      );
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className={`ct-notice ${factSummary.missing > 0 ? 'is-warn' : 'is-ok'}`}>
            <CreatorIcon name={factSummary.missing > 0 ? 'close' : 'check'} size={16} />
            <span>
              {platforms.length === 0
                ? '加入平台后自动展开核对徽标。'
                : factSummary.missing > 0
                  ? `还有 ${factSummary.missing} 个平台/事实组合未命中，请在编辑页补齐后再存草稿。`
                  : '所有平台均已保留关键事实，可以进入草稿箱核对。'}
            </span>
          </div>
        </section>

        <section className="ct-review-panel" aria-label="版本历史">
          <header className="ct-panel-head">
            <div>
              <h3>本地版本历史</h3>
              <p>每次生成、改写或手动保存都会留下可恢复快照。</p>
            </div>
            <span className="ct-count-badge">{REVISIONS.length} 个快照</span>
          </header>

          <ol className="ct-timeline">
            {REVISIONS.map((revision) => {
              const isCurrent = revision.id === currentRevisionId;
              return (
                <li key={revision.id} className={`ct-timeline-item ${isCurrent ? 'is-current' : ''}`}>
                  <span className="ct-timeline-dot" aria-hidden="true" />
                  <div className="ct-revision-card">
                    <div className="ct-revision-head">
                      <div>
                        <strong>{revision.label}</strong>
                        <span>{revision.reason}</span>
                      </div>
                      {isCurrent ? (
                        <span className="ct-status-pill is-ok">
                          <span className="ct-status-dot" aria-hidden="true" />
                          当前版本
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="ct-btn ct-btn-soft ct-btn-xs"
                          onClick={() => restore(revision)}
                        >
                          <CreatorIcon name="restore" size={13} />
                          恢复此版本
                        </button>
                      )}
                    </div>
                    <div className="ct-revision-meta">
                      <span>{revision.createdAt}</span>
                      <span className="ct-revision-platforms">
                        {revision.platformIds.map((id) => {
                          const platform = PLATFORM_CATALOG.find((candidate) => candidate.id === id);
                          const inWorkspace = platforms.some((candidate) => candidate.id === id);
                          return platform ? (
                            <span key={id} className={`ct-mini-platform ${inWorkspace ? '' : 'is-outside'}`}>
                              <span className="ct-dot" style={{ background: platform.accent }} />
                              {platform.name}
                            </span>
                          ) : null;
                        })}
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="ct-notice">
            <CreatorIcon name="restore" size={16} />
            <span>恢复入口只回退本地稿件，不覆盖平台草稿箱里的已有内容；样例不会读取或写入真实文件。</span>
          </div>
        </section>
      </div>
    </div>
  );
};
