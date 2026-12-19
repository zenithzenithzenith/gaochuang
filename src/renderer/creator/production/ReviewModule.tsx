import { useEffect, useMemo, useRef, useState } from 'react';
import { PLATFORM_DISPLAY_NAMES } from '../../../shared/creator-contract';
import { compareRevisionContent, formatRevisionTime as formatTime, getHistoryForPlatform, getRevisionDraft } from '../../../shared/review-history';
import { extractMaterialFacts, hasExactCommandInText, hasExactVersionInText } from '../../../shared/fact-check';
import { CreatorIcon } from '../Icon';
import { EditorPlatformStrip } from '../../components/EditorPlatformStrip';
import { useUtilityContentMotion } from '../../components/utility-motion';
import { diffTextLines, summarizeDiff } from './diff';
import { LOCAL_PREVIEW_LABEL } from './model-experience';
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
  if (draft.generatedBy === 'structured-local') return LOCAL_PREVIEW_LABEL;
  return draft.modelLabel || '外部模型生成';
}

function platformScope(revision: DraftRevision): string {
  if (revision.platform === 'all') return '全平台快照';
  if (revision.platform === 'both') return '双平台快照';
  return `${PLATFORM_DISPLAY_NAMES[revision.platform] ?? revision.platform} 单平台快照`;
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
  selectedPlatformId,
  selectedRevisionId,
  latestResults,
  materialContent,
  onSelectPlatform,
  onSelectRevision,
  onRestoreRevision,
  onOpenEditor
}: ReviewModuleProps) => {
  const activePlatform =
    platforms.find((platform) => platform.platform === selectedPlatformId) ?? platforms[0] ?? null;
  const platformId = activePlatform?.platform ?? null;
  const reviewPlatformIds = useMemo(() => platforms.map(({ platform }) => platform), [platforms]);
  const currentDraft = platformId ? drafts[platformId] ?? null : null;

  const history = useMemo(() => getHistoryForPlatform(revisions, platformId), [platformId, revisions]);
  const [selectedRestore, setSelectedRestore] = useState<{ revisionId: string; platformId: PlatformId } | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const restoreLock = useRef(false);
  const cancelRestoreRef = useRef<HTMLButtonElement>(null);
  const diffPanelRef = useRef<HTMLElement>(null);

  const activeRevision =
    history.find((revision) => revision.id === selectedRevisionId) ?? history[0] ?? null;
  const activeRevisionDraft = getRevisionDraft(activeRevision, platformId);
  const changes = compareRevisionContent(activeRevisionDraft, currentDraft);
  const confirming = selectedRestore?.revisionId === activeRevision?.id && selectedRestore?.platformId === platformId;
  useEffect(() => {
    if (confirming) {
      cancelRestoreRef.current?.scrollIntoView({ block: 'nearest' });
      cancelRestoreRef.current?.focus({ preventScroll: true });
    }
  }, [confirming]);
  const chooseRevision = (id: string, prepareRestore = false) => {
    if (restoreLock.current) return;
    setRestoreError(null);
    onSelectRevision(id);
    setSelectedRestore(prepareRestore && platformId ? { revisionId: id, platformId } : null);
    if (!prepareRestore) {
      requestAnimationFrame(() => diffPanelRef.current?.scrollIntoView({ block: 'start' }));
    }
  };
  const confirmRestore = async () => {
    if (restoreLock.current || !confirming || !selectedRestore || !changes || changes.identical) return;
    restoreLock.current = true;
    setRestoreBusy(true);
    setRestoreError(null);
    try {
      await onRestoreRevision(selectedRestore.revisionId, selectedRestore.platformId);
      setSelectedRestore(null);
    } catch {
      setRestoreError('恢复未完成，请查看当前稿件后重试。');
    } finally {
      restoreLock.current = false;
      setRestoreBusy(false);
    }
  };
  const diffLines = useMemo(
    () => diffTextLines(activeRevisionDraft?.body ?? '', currentDraft?.body ?? ''),
    [activeRevisionDraft?.body, currentDraft?.body]
  );
  const diffSummary = useMemo(() => summarizeDiff(diffLines), [diffLines]);
  const titleChanged = changes?.title === true;
  const boundNotes = platformId
    ? notes.filter((note) => note.boundPlatformIds.includes(platformId))
    : [];
  const latestResult = platformId ? latestResults?.[platformId] ?? null : null;

  const platformDiagnostics = useMemo(() => {
    if (!platformId || !currentDraft) {
      return { extractedCommands: [] as string[], missingCommands: [] as string[], extractedVersions: [] as string[], missingVersions: [] as string[] };
    }
    const runFactCheck =
      latestResult?.factCheck && (!latestResult.factCheck.platformId || latestResult.factCheck.platformId === platformId)
        ? latestResult.factCheck
        : null;
    const combinedMaterial = [
      ...boundNotes.filter((n) => n.kind !== 'image' && n.kind !== 'video').map((n) => n.content),
      ...(materialContent ? [materialContent] : [])
    ].join('\n\n');
    const extracted = combinedMaterial.trim()
      ? extractMaterialFacts(combinedMaterial)
      : { versions: [], commands: [], constraints: [] };
    const commands =
      runFactCheck
        ? runFactCheck.extractedCommands
        : extracted.commands;
    const versions =
      runFactCheck
        ? runFactCheck.extractedVersions
        : extracted.versions;
    const draftRaw = `${currentDraft.title ?? ''}\n${currentDraft.body ?? ''}`;
    const hasDraft = Boolean(currentDraft.title.trim() || currentDraft.body.trim());
    return {
      extractedCommands: commands,
      missingCommands: hasDraft ? commands.filter((cmd) => !hasExactCommandInText(cmd, currentDraft.body)) : [],
      extractedVersions: versions,
      missingVersions: hasDraft ? versions.filter((ver) => !hasExactVersionInText(ver, draftRaw)) : []
    };
  }, [boundNotes, currentDraft, latestResult, materialContent, platformId]);

  const summaryRef = useUtilityContentMotion<HTMLDivElement>(platformId ?? null);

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
            {activePlatform && (
              <EditorPlatformStrip
                scope="review"
                label="按平台查看历史"
                platformIds={reviewPlatformIds}
                selected={activePlatform.platform}
                onSelect={(id) => {
                  if (restoreLock.current) return;
                  setSelectedRestore(null);
                  setRestoreError(null);
                  onSelectPlatform(id);
                }}
              />
            )}
            <div className="ct-review-action-line" ref={summaryRef}>
              {activePlatform && (
                <div className="ct-review-current-platform">
                  <strong>{activePlatform.displayName}</strong>
                  <span>{PAGE_STATE_LABEL[activePlatform.pageState]}</span>
                </div>
              )}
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

          {(latestResult?.status === 'unchanged' ||
            platformDiagnostics.extractedCommands.length > 0 ||
            platformDiagnostics.extractedVersions.length > 0) && (
            <section
              className="ct-review-card ct-review-facts"
              aria-label={`${activePlatform?.displayName ?? ''}审稿核对反馈`}
            >
              <header className="ct-review-card-head">
                <h3>{activePlatform?.displayName} 审稿核对反馈</h3>
                {platformDiagnostics.missingCommands.length > 0 || platformDiagnostics.missingVersions.length > 0 ? (
                  <span className="ct-status-pill is-warn">
                    存在缺项（
                    {[
                      platformDiagnostics.missingCommands.length > 0
                        ? `缺 ${platformDiagnostics.missingCommands.length} 条命令`
                        : '',
                      platformDiagnostics.missingVersions.length > 0
                        ? `缺 ${platformDiagnostics.missingVersions.length} 项版本`
                        : ''
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    ）
                  </span>
                ) : latestResult?.status === 'unchanged' ? (
                  <span className="ct-status-pill is-warn">本地规则未改动</span>
                ) : (
                  <span className="ct-status-pill is-ok">
                    命令 {platformDiagnostics.extractedCommands.length}/{platformDiagnostics.extractedCommands.length} · 版本{' '}
                    {platformDiagnostics.extractedVersions.length}/{platformDiagnostics.extractedVersions.length}
                  </span>
                )}
              </header>

              {latestResult?.status === 'unchanged' && (
                <div className="ct-fact-diag-notice" role="status">
                  {latestResult.notice || '本地规则未改动，可换个要求或手动编辑。'}
                </div>
              )}

              {platformDiagnostics.missingCommands.length > 0 && (
                <div className="ct-fact-diagnostics is-warn" role="status">
                  <div className="ct-fact-diag-head">
                    <strong>正文未包含的命令（{platformDiagnostics.missingCommands.length}）</strong>
                  </div>
                  <ul className="ct-fact-diag-list">
                    {platformDiagnostics.missingCommands.map((cmd) => (
                      <li key={cmd} className="ct-fact-diag-item">
                        <code>{cmd}</code>
                        <span className="ct-fact-diag-tag">正文未包含</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {platformDiagnostics.missingVersions.length > 0 && (
                <div className="ct-fact-diagnostics is-warn" role="status">
                  <div className="ct-fact-diag-head">
                    <strong>未包含的版本信息（{platformDiagnostics.missingVersions.length}）</strong>
                  </div>
                  <ul className="ct-fact-diag-list">
                    {platformDiagnostics.missingVersions.map((ver) => (
                      <li key={ver} className="ct-fact-diag-item">
                        <code>{ver}</code>
                        <span className="ct-fact-diag-tag">正文未包含</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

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
                {history.map((revision, index) => {
                  const isLatest = index === 0;
                  const sameAsCurrent = compareRevisionContent(getRevisionDraft(revision, platformId), currentDraft)?.identical;
                  const isSelected = revision.id === activeRevision?.id;
                  return (
                    <li
                      key={revision.id}
                      className={`ct-review-rev${sameAsCurrent ? ' is-current' : ''}${isSelected ? ' is-selected' : ''}`}
                    >
                      <span className="ct-review-rev-dot" aria-hidden="true" />
                      <div className="ct-review-rev-body">
                        <div className="ct-review-rev-head">
                          <strong>{revision.reason}</strong>
                          {sameAsCurrent ? (
                            <span className="ct-state-chip is-ready">与当前稿相同</span>
                          ) : isLatest ? <span className="ct-review-muted">最近快照</span> : null}
                        </div>
                        <span className="ct-review-rev-meta">
                          {platformScope(revision)} · {formatTime(revision.createdAt)}
                        </span>
                        <span className="ct-review-rev-meta ct-review-rev-platforms">
                          {platformId === 'xhs' || platformId === 'csdn'
                            ? `小红书 ${formatTime(revision.xhs.updatedAt)} · CSDN ${formatTime(revision.csdn.updatedAt)}`
                            : `${activePlatform?.displayName ?? platformId} ${formatTime(getRevisionDraft(revision, platformId)?.updatedAt)}`}
                        </span>
                        <div className="ct-review-rev-actions">
                          <button
                            type="button"
                            className="ct-review-action"
                            aria-pressed={isSelected}
                            onClick={() => chooseRevision(revision.id)}
                          >
                            {isSelected ? '对比中' : '看差异'}
                          </button>
                          <button
                            type="button"
                            className="ct-review-action is-restore"
                            disabled={sameAsCurrent || restoreBusy}
                            title="预览后确认恢复，只更改本地稿件"
                            onClick={() => chooseRevision(revision.id, true)}
                          >
                            <CreatorIcon name="restore" size={13} />
                            准备恢复
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
          <section ref={diffPanelRef} className="ct-review-card ct-review-diff" aria-label="正文差异">
            <header className="ct-review-card-head">
              <h3>快照对比</h3>
              <span className="ct-review-delta">
                <em className="is-add">+{diffSummary.added}</em>
                <em className="is-del">-{diffSummary.removed}</em>
              </span>
            </header>

            {activeRevisionDraft && currentDraft && changes ? (
              <>
                <div className="ct-review-restore-area">
                  <span className="ct-review-muted">{changes.identical ? '当前稿件与此快照相同' : [
                    changes.title && '标题', changes.body && '正文', changes.topics && '话题',
                    changes.media && '配图或视频', changes.links && '链接'
                  ].filter(Boolean).join('、') + '有改动'}</span>
                  {confirming ? (
                    <div className="ct-review-restore-confirm">
                      <span>只恢复 {activePlatform?.displayName} 的本地稿件；先备份当前稿，不改网页草稿。</span>
                      <div className="ct-review-rev-actions">
                        <button type="button" className="ct-review-action" disabled={restoreBusy}
                          ref={cancelRestoreRef} onClick={() => setSelectedRestore(null)}>取消</button>
                        <button type="button" className="ct-review-action is-restore" disabled={restoreBusy || changes.identical}
                          onClick={() => void confirmRestore()}>{restoreBusy ? '恢复中…' : '确认恢复'}</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button" className="ct-review-action is-restore" disabled={changes.identical || restoreBusy}
                      onClick={() => activeRevision && chooseRevision(activeRevision.id, true)}>恢复此快照</button>
                  )}
                  {restoreError && <span role="alert">{restoreError}</span>}
                </div>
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

                {changes.topics && (
                  <div className="ct-review-muted ct-review-topic-change">
                    <div>快照话题：{activeRevisionDraft.topics.join('、') || '无'}</div>
                    <div>当前话题：{currentDraft.topics.join('、') || '无'}</div>
                  </div>
                )}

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

        </>
      )}
    </div>
  );
};
