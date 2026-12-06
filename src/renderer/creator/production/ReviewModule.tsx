import { useMemo } from 'react';
import { PLATFORM_DISPLAY_NAMES } from '../../../shared/creator-contract';
import { CreatorIcon } from '../Icon';
import { diffTextLines, summarizeDiff } from './diff';
import type { ReviewModuleProps, WorkspacePlatformCard } from './types';
import type { DraftRevision, PlatformDraft, PlatformId } from '../../../shared/types';
import './review-theme.css';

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
  if (revision.platform === 'all') return '全平台快照';
  if (revision.platform === 'both') return '双平台快照';
  return `${PLATFORM_DISPLAY_NAMES[revision.platform] ?? revision.platform} 单平台快照`;
}

function revisionDraftFor(revision: DraftRevision | null, platformId: PlatformId | null): PlatformDraft | null {
  if (!revision || !platformId) return null;
  if (revision.drafts && revision.drafts[platformId]) {
    return revision.drafts[platformId] ?? null;
  }
  if (platformId === 'xhs') return revision.xhs;
  if (platformId === 'csdn') return revision.csdn;
  return null;
}

function noteIcon(kind: string): 'link' | 'image' | 'video' | 'text' {
  if (kind === 'link' || kind === 'image' || kind === 'video') return kind;
  return 'text';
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
            (revision) =>
              revision.platform === platformId ||
              revision.platform === 'all' ||
              (revision.platform === 'both' && (platformId === 'xhs' || platformId === 'csdn'))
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
      {platforms.length === 0 ? (
        <div className="ct-empty-panel ct-review-empty-panel">
          <span className="ct-empty-icon">
            <CreatorIcon name="versions" size={28} />
          </span>
          <h3>没有可核对的平台</h3>
          <p>工作区打开平台后，这里会按平台显示历史与差异。</p>
        </div>
      ) : (
        <>
          <div className="ct-review-topbar">
            <div className="ct-review-segment" role="tablist" aria-label="按平台查看历史">
              {platforms.map((platform) => {
                const active = platform.platform === platformId;
                return (
                  <button
                    key={platform.platform}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`ct-review-seg${active ? ' is-active' : ''}`}
                    onClick={() => onSelectPlatform(platform.platform)}
                  >
                    <span className={`ct-dot platform-${platform.platform}`} aria-hidden="true" />
                    <span className="ct-review-seg-name">{platform.displayName}</span>
                    <small className="ct-review-seg-state">{PAGE_STATE_LABEL[platform.pageState]}</small>
                  </button>
                );
              })}
            </div>
            <div className="ct-review-actions">
              <span className="ct-review-count">{history.length} 个快照</span>
              {onOpenEditor && platformId && (
                <button
                  type="button"
                  className="ct-quicklink-btn ct-review-back"
                  onClick={() => onOpenEditor(platformId)}
                >
                  <CreatorIcon name="editor" size={13} />
                  回到编辑
                </button>
              )}
            </div>
          </div>

          <section className="ct-review-card ct-review-source" aria-label="稿件来源">
            <div className="ct-review-stats">
              <div className="ct-review-stat">
                <span className="ct-review-stat-label">当前稿</span>
                <strong>{sourceLabel(currentDraft)}</strong>
                <span>更新于 {formatTime(currentDraft?.updatedAt)}</span>
                <span>
                  {currentDraft
                    ? `${Array.from(currentDraft.body).length} 字 · ${currentDraft.topics.length} 个话题`
                    : '尚无稿件'}
                </span>
              </div>
              <div className="ct-review-stat">
                <span className="ct-review-stat-label">对比快照</span>
                <strong>{activeRevision ? activeRevision.reason : '暂无快照'}</strong>
                <span>{activeRevision ? formatTime(activeRevision.createdAt) : '—'}</span>
                <span>{activeRevision ? platformScope(activeRevision) : '生成或保存后出现'}</span>
              </div>
            </div>
            <div className="ct-review-tags-row">
              <span className="ct-review-tags-label">关联素材 {boundNotes.length}</span>
              {boundNotes.length === 0 ? (
                <span className="ct-review-muted">未绑定素材</span>
              ) : (
                boundNotes.map((note) => (
                  <span key={note.id} className="ct-review-tag">
                    <CreatorIcon name={noteIcon(note.kind)} size={12} />
                    <span className="ct-review-tag-text">{note.title}</span>
                  </span>
                ))
              )}
            </div>
          </section>

          <section className="ct-review-card ct-review-diff" aria-label="正文差异">
            <header className="ct-review-card-head">
              <h3>正文差异</h3>
              <span className="ct-review-delta">
                <em className="is-add">+{diffSummary.added}</em>
                <em className="is-del">-{diffSummary.removed}</em>
              </span>
            </header>

            {activeRevision && currentDraft ? (
              <>
                <div className={`ct-review-titles${titleChanged ? ' is-changed' : ''}`}>
                  <div className="ct-review-title is-before">
                    <span>快照标题</span>
                    <p>{activeRevisionDraft?.title || '（无标题）'}</p>
                  </div>
                  <div className="ct-review-title is-after">
                    <span>当前标题</span>
                    <p>{currentDraft.title || '（无标题）'}</p>
                  </div>
                </div>

                {diffSummary.added === 0 && diffSummary.removed === 0 ? (
                  <div className="ct-review-same">
                    <CreatorIcon name="check" size={14} />
                    <span>正文与该快照一致</span>
                  </div>
                ) : (
                  <div className="ct-review-viewport" role="region" aria-label="正文行级差异">
                    {diffLines.map((line, index) => (
                      <div key={`${line.kind}-${index}`} className={`ct-review-line is-${line.kind}`}>
                        <span className="ct-review-sign" aria-hidden="true">
                          {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
                        </span>
                        <span className="ct-review-line-text">{line.text || ' '}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="ct-review-empty">
                <CreatorIcon name="versions" size={20} />
                <span>还没有可对比的快照或当前稿</span>
              </div>
            )}
          </section>

          <section className="ct-review-card ct-review-history" aria-label="平台版本历史">
            <header className="ct-review-card-head">
              <h3>{activePlatform?.displayName} 版本历史</h3>
            </header>

            {history.length === 0 ? (
              <div className="ct-review-empty">
                <CreatorIcon name="versions" size={20} />
                <span>这个平台还没有历史快照</span>
              </div>
            ) : (
              <ol className="ct-review-timeline">
                {history.map((revision) => {
                  const isCurrent = revision.id === currentRevisionId;
                  const isSelected = revision.id === activeRevision?.id;
                  return (
                    <li
                      key={revision.id}
                      className={`ct-review-rev${isCurrent ? ' is-current' : ''}${isSelected ? ' is-selected' : ''}`}
                    >
                      <span className="ct-review-rev-dot" aria-hidden="true" />
                      <div className="ct-review-rev-body">
                        <div className="ct-review-rev-head">
                          <strong>{revision.reason}</strong>
                          {isCurrent && (
                            <span className="ct-state-chip is-ready">
                              <span className="ct-state-dot" aria-hidden="true" />
                              当前版本
                            </span>
                          )}
                        </div>
                        <span className="ct-review-rev-meta">
                          {platformScope(revision)} · {formatTime(revision.createdAt)}
                        </span>
                        <span className="ct-review-rev-meta ct-review-rev-platforms">
                          {platformId === 'xhs' || platformId === 'csdn'
                            ? `小红书 ${formatTime(revision.xhs.updatedAt)} · CSDN ${formatTime(revision.csdn.updatedAt)}`
                            : `${activePlatform?.displayName ?? platformId} ${formatTime(revisionDraftFor(revision, platformId)?.updatedAt)}`}
                        </span>
                        <div className="ct-review-rev-actions">
                          <button
                            type="button"
                            className="ct-review-action"
                            onClick={() => onSelectRevision(revision.id)}
                          >
                            {isSelected ? '对比中' : '看差异'}
                          </button>
                          <button
                            type="button"
                            className="ct-review-action is-restore"
                            disabled={isCurrent}
                            title="只回退本地稿件并保留新快照，不写入或覆盖平台草稿箱"
                            onClick={() => onRestoreRevision(revision.id)}
                          >
                            <CreatorIcon name="restore" size={13} />
                            恢复此快照
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </>
      )}
    </div>
  );
};
