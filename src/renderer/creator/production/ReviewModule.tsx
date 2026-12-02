import { useMemo } from 'react';
import { CreatorIcon } from '../Icon';
import { diffTextLines, summarizeDiff } from './diff';
import type { ReviewModuleProps, WorkspacePlatformCard } from './types';
import type { DraftRevision, PlatformDraft, PlatformId } from '../../../shared/types';
import './production.css';

const PAGE_STATE_LABEL: Record<WorkspacePlatformCard['pageState'], string> = {
  loading: '页面加载中',
  login_required: '需要登录',
  editor_ready: '编辑页就绪',
  draftbox: '草稿箱',
  unknown: '页面状态未知'
};

function sourceLabel(draft: PlatformDraft | null): string {
  if (!draft) return '尚无稿件';
  if (draft.generatedBy === 'manual') return '手动编辑';
  if (draft.generatedBy === 'structured-local') return '本地结构化生成';
  return draft.modelLabel || '外部模型生成';
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  return value.replace('T', ' ').slice(0, 16);
}

function platformScope(revision: DraftRevision): string {
  if (revision.platform === 'both') return '双平台快照';
  return `${revision.platform === 'xhs' ? '小红书' : 'CSDN'} 单平台快照`;
}

function revisionDraftFor(revision: DraftRevision | null, platformId: PlatformId | null): PlatformDraft | null {
  if (!revision || !platformId) return null;
  return revision[platformId];
}

export const ReviewModule = ({
  platforms,
  drafts,
  notes,
  revisions,
  currentRevisionId,
  selectedPlatformId,
  selectedRevisionId,
  onSelectPlatform,
  onSelectRevision,
  onRestoreRevision,
  onOpenEditor
}: ReviewModuleProps) => {
  const activePlatform =
    platforms.find((platform) => platform.platform === selectedPlatformId) ?? platforms[0] ?? null;
  const platformId = activePlatform?.platform ?? null;
  const currentDraft = platformId ? drafts[platformId] ?? null : null;

  const history = useMemo(
    () =>
      platformId
        ? revisions.filter(
            (revision) => revision.platform === platformId || revision.platform === 'both'
          )
        : [],
    [platformId, revisions]
  );

  const activeRevision =
    history.find((revision) => revision.id === selectedRevisionId) ?? history[0] ?? null;
  const activeRevisionDraft = revisionDraftFor(activeRevision, platformId);
  const diffLines = useMemo(
    () => diffTextLines(activeRevisionDraft?.body ?? '', currentDraft?.body ?? ''),
    [activeRevisionDraft?.body, currentDraft?.body]
  );
  const diffSummary = useMemo(() => summarizeDiff(diffLines), [diffLines]);
  const titleChanged =
    Boolean(activeRevisionDraft && currentDraft) &&
    activeRevisionDraft?.title !== currentDraft?.title;
  const boundNotes = platformId
    ? notes.filter((note) => note.boundPlatformIds.includes(platformId))
    : [];

  return (
    <div className="ct-review">
      <div className="ct-review-heading">
        <div>
          <span className="ct-eyebrow">正式入口 · 核对与版本</span>
          <h2>来源、按平台历史与正文差异</h2>
          <p>每条快照同时保存两个平台的稿件；恢复动作会由宿主先写入一份当前快照。</p>
        </div>
        <span className="ct-status-pill is-muted">
          <span className="ct-status-dot" aria-hidden="true" />
          {platforms.length === 0 ? '等待平台' : `${history.length} 个平台快照`}
        </span>
      </div>

      {platforms.length === 0 ? (
        <div className="ct-empty-panel">
          <span className="ct-empty-icon">
            <CreatorIcon name="versions" size={28} />
          </span>
          <h3>没有可核对的平台</h3>
          <p>工作区打开平台后，这里会自动按平台拆出历史、来源和差异。</p>
        </div>
      ) : (
        <>
          <div className="ct-review-tabs" role="tablist" aria-label="按平台查看历史">
            {platforms.map((platform) => (
              <button
                key={platform.platform}
                type="button"
                role="tab"
                aria-selected={platform.platform === platformId}
                className={platform.platform === platformId ? 'is-active' : ''}
                onClick={() => onSelectPlatform(platform.platform)}
              >
                <span className={`ct-dot platform-${platform.platform}`} />
                {platform.displayName}
                <small>{PAGE_STATE_LABEL[platform.pageState]}</small>
              </button>
            ))}
          </div>

          <div className="ct-review-layout">
            <aside className="ct-review-panel ct-source-panel" aria-label="稿件来源">
              <header className="ct-panel-head">
                <div>
                  <h3>当前来源</h3>
                  <p>{activePlatform?.displayName} 的稿件从哪里来。</p>
                </div>
              </header>

              <div className="ct-source-card">
                <span className="ct-eyebrow">当前稿</span>
                <strong>{sourceLabel(currentDraft)}</strong>
                <span>更新于 {formatTime(currentDraft?.updatedAt)}</span>
                <span>
                  {currentDraft ? `${Array.from(currentDraft.body).length} 字 · ${currentDraft.topics.length} 个话题` : '尚无稿件'}
                </span>
              </div>

              <div className="ct-source-card">
                <span className="ct-eyebrow">对比快照</span>
                <strong>{activeRevision ? activeRevision.reason : '暂无快照'}</strong>
                <span>{activeRevision ? formatTime(activeRevision.createdAt) : '—'}</span>
                <span>{activeRevision ? platformScope(activeRevision) : '生成或保存后会出现在这里'}</span>
              </div>

              <div className="ct-source-notes">
                <span className="ct-field-label">关联素材（{boundNotes.length}）</span>
                <div className="ct-source-note-list">
                  {boundNotes.length === 0 && <span className="ct-inline-muted">没有绑定素材。</span>}
                  {boundNotes.map((note) => (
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

              {onOpenEditor && platformId && (
                <button type="button" className="ct-btn ct-btn-soft ct-btn-sm" onClick={() => onOpenEditor(platformId)}>
                  <CreatorIcon name="editor" size={14} />
                  回到编辑
                </button>
              )}
            </aside>

            <section className="ct-review-panel ct-diff-panel" aria-label="正文差异">
              <header className="ct-panel-head">
                <div>
                  <h3>正文差异</h3>
                  <p>
                    {activeRevision
                      ? `对比「${activeRevision.reason}」与当前稿`
                      : '选择一条历史快照查看差异'}
                  </p>
                </div>
                <span className="ct-count-badge">
                  +{diffSummary.added} / -{diffSummary.removed}
                </span>
              </header>

              {activeRevision && currentDraft ? (
                <>
                  <div className={`ct-diff-title ${titleChanged ? 'is-changed' : ''}`}>
                    <div>
                      <span>快照标题</span>
                      <p>{activeRevisionDraft?.title || '（无标题）'}</p>
                    </div>
                    <div>
                      <span>当前标题</span>
                      <p>{currentDraft.title || '（无标题）'}</p>
                    </div>
                  </div>

                  {diffSummary.added === 0 && diffSummary.removed === 0 ? (
                    <div className="ct-notice is-ok">
                      <CreatorIcon name="check" size={16} />
                      <span>正文与该快照一致。</span>
                    </div>
                  ) : (
                    <div className="ct-diff" role="region" aria-label="正文行级差异">
                      {diffLines.map((line, index) => (
                        <div key={`${line.kind}-${index}`} className={`ct-diff-line is-${line.kind}`}>
                          <span className="ct-diff-sign" aria-hidden="true">
                            {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
                          </span>
                          <span className="ct-diff-text">{line.text || ' '}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="ct-mini-empty">
                  <CreatorIcon name="versions" size={22} />
                  <span>还没有可对比的快照或当前稿。</span>
                </div>
              )}
            </section>
          </div>

          <section className="ct-review-panel ct-history-panel" aria-label="平台版本历史">
            <header className="ct-panel-head">
              <div>
                <h3>{activePlatform?.displayName} 的历史</h3>
                <p>只显示包含该平台的快照；恢复整条快照时两个平台一起回退。</p>
              </div>
              <span className="ct-count-badge">{history.length} 个快照</span>
            </header>

            {history.length === 0 ? (
              <div className="ct-mini-empty">
                <CreatorIcon name="versions" size={22} />
                <span>这个平台还没有历史快照。</span>
              </div>
            ) : (
              <ol className="ct-timeline">
                {history.map((revision) => {
                  const isCurrent = revision.id === currentRevisionId;
                  const isSelected = revision.id === activeRevision?.id;
                  return (
                    <li
                      key={revision.id}
                      className={`ct-timeline-item ${isCurrent ? 'is-current' : ''} ${
                        isSelected ? 'is-selected' : ''
                      }`}
                    >
                      <span className="ct-timeline-dot" aria-hidden="true" />
                      <div className="ct-revision-card">
                        <div className="ct-revision-head">
                          <div>
                            <strong>{revision.reason}</strong>
                            <span>{platformScope(revision)} · {formatTime(revision.createdAt)}</span>
                          </div>
                          <div className="ct-inline-actions">
                            {isCurrent && (
                              <span className="ct-status-pill is-ok">
                                <span className="ct-status-dot" aria-hidden="true" />
                                当前版本
                              </span>
                            )}
                            <button
                              type="button"
                              className="ct-btn ct-btn-ghost ct-btn-xs"
                              onClick={() => onSelectRevision(revision.id)}
                            >
                              {isSelected ? '对比中' : '看差异'}
                            </button>
                            <button
                              type="button"
                              className="ct-btn ct-btn-soft ct-btn-xs"
                              disabled={isCurrent}
                              onClick={() => onRestoreRevision(revision.id)}
                            >
                              <CreatorIcon name="restore" size={13} />
                              恢复此快照
                            </button>
                          </div>
                        </div>
                        <div className="ct-revision-meta">
                          <span>
                            小红书 {formatTime(revision.xhs.updatedAt)} · CSDN {formatTime(revision.csdn.updatedAt)}
                          </span>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="ct-notice">
              <CreatorIcon name="restore" size={16} />
              <span>恢复只回退本地稿件并保留新快照，不会写入或覆盖平台草稿箱。</span>
            </div>
          </section>
        </>
      )}
    </div>
  );
};
