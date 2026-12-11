import { useEffect, useRef } from 'react';
import { PLATFORM_DISPLAY_NAMES } from '../../../shared/creator-contract';
import { summarizeComposerRun } from '../../../shared/composer-progress';
import { CreatorIcon } from '../Icon';
import { MaterialPreviewCard } from './MaterialPreviewCard';
import type {
  ComposerAttachment,
  CreatorComposerProps,
  CreatorPlatformResult,
  CreatorPlatformStatus,
  WorkspacePlatformCard
} from './types';
import './production.css';
import './ai-theme.css';

const RUN_STATUS_LABEL: Record<CreatorPlatformStatus, string> = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已回传编辑栏',
  unchanged: '未改动',
  failed: '生成失败',
  aborted: '已取消',
  stale: '迟到结果已丢弃'
};

const PAGE_STATE_LABEL: Record<WorkspacePlatformCard['pageState'], string> = {
  loading: '加载中',
  login_required: '需登录',
  editor_ready: '编辑页就绪',
  draftbox: '草稿箱',
  unknown: '状态未知'
};

function runTone(result: CreatorPlatformResult): string {
  if (result.status === 'succeeded') {
    return (result.factCheck?.missingCommands?.length ?? 0) > 0 ? 'is-warn' : 'is-ok';
  }
  if (result.status === 'unchanged') return 'is-warn';
  if (result.status === 'running' || result.status === 'pending') return 'is-testing';
  if (result.status === 'failed' || result.status === 'aborted' || result.status === 'stale') return 'is-err';
  return 'is-muted';
}

function attachmentIcon(kind: ComposerAttachment['kind']) {
  if (kind === 'image') return 'image' as const;
  if (kind === 'link') return 'link' as const;
  if (kind === 'video') return 'video' as const;
  if (kind === 'note') return 'file' as const;
  return 'attach' as const;
}

export const CreatorComposer = ({
  open,
  compact = false,
  openPlatforms,
  unopenedVideoPlatforms = [],
  selectedPlatformIds,
  availableNotes,
  selectedMaterialIds,
  instruction,
  attachments,
  activeRun,
  submitting = false,
  readOnly = false,
  onSelectAllPlatforms,
  onClearPlatforms,
  onReviewDraft,
  onToggleOpen,
  onChangeInstruction,
  onTogglePlatform,
  onOpenPlatformCard,
  onToggleMaterial,
  onAddAttachment,
  onImportVideo,
  onRemoveAttachment,
  onSubmitRun,
  onCancelRun,
  onRetryPlatform,
  onClose
}: CreatorComposerProps) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const detailsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => textareaRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const selectedPlatforms = openPlatforms.filter((platform) =>
    selectedPlatformIds.includes(platform.platform)
  );
  const summary = summarizeComposerRun(activeRun);
  const hasRunning = (summary?.running ?? 0) > 0;
  const blockedReason = readOnly ? '当前项目为只读' : submitting ? '正在提交…' :
    hasRunning ? '当前任务完成或取消后，可再次创作' :
    selectedPlatforms.length === 0 ? '请先选择目标平台' :
    !instruction.trim() && selectedMaterialIds.length === 0 ? '请填写指令或选择素材' : '';
  const canSubmit = !blockedReason;
  const runningResults = activeRun
    ? activeRun.platformIds
        .map((platformId) => activeRun.results[platformId])
        .filter((result): result is CreatorPlatformResult => Boolean(result))
    : [];
  if (!open) {
    return (
      <div className="ct-composer-dock is-collapsed">
        <button
          type="button"
          className="ct-composer-pill"
          aria-expanded="false"
          aria-controls="creator-production-composer"
          onClick={() => onToggleOpen(true)}
        >
          <span className="ct-composer-pill-icon" aria-hidden="true">
            <CreatorIcon name="sparkle" size={16} />
          </span>
          <span className="ct-composer-pill-copy">
            <strong>AI 创作</strong>
            <span>
              {selectedPlatforms.length} 平台 · {attachments.length} 附件 ·{' '}
              {availableNotes.length} 素材
            </span>
          </span>
          <span className="ct-composer-pill-action">展开输入器</span>
        </button>
      </div>
    );
  }

  return (
    <div className={`ct-composer-dock is-open ${compact ? 'is-compact' : ''}`}>
      <section
        id="creator-production-composer"
        className="ct-composer-panel"
        role="dialog"
        aria-modal="false"
        aria-labelledby="creator-production-composer-title"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          onClose('escape');
        }}
      >
        <header className="ct-composer-head">
          <div className="ct-composer-title-group">
            <span className="ct-composer-pill-icon" aria-hidden="true">
              <CreatorIcon name="sparkle" size={16} />
            </span>
            <h2 id="creator-production-composer-title">AI 创作</h2>
          </div>
          <div className="ct-composer-head-actions">
            <span className="ct-composer-context">
              {selectedPlatforms.length}/{openPlatforms.length} 平台 · {selectedMaterialIds.length} 素材
            </span>
            <button
              type="button"
              className="ct-composer-close"
              aria-label="收起 AI 创作输入器"
              title="收起（Esc）"
              onClick={() => onClose('close-button')}
            >
              <CreatorIcon name="close" size={13} />
            </button>
          </div>
        </header>

        <div className="ct-composer-body">
          <div className="ct-composer-scroll">
            <div className="ct-attachment-row">
              <span className="ct-composer-label">
                <CreatorIcon name="attach" size={14} />
                附件
              </span>
              {attachments.length === 0 && <span className="ct-inline-muted">尚未添加附件</span>}
              {attachments.map((attachment) => (
                <span key={attachment.id} className="ct-attachment-chip">
                  <CreatorIcon name={attachmentIcon(attachment.kind)} size={13} />
                  <span>{attachment.name}</span>
                  {attachment.meta && <span className="ct-attachment-meta">{attachment.meta}</span>}
                  <button
                    type="button"
                    aria-label={`移除附件 ${attachment.name}`}
                    onClick={() => onRemoveAttachment(attachment.id)}
                  >
                    <CreatorIcon name="close" size={11} />
                  </button>
                </span>
              ))}
              <button type="button" className="ct-attach-btn" onClick={onAddAttachment}>
                <CreatorIcon name="plus" size={13} />
                添加附件
              </button>
              {onImportVideo && (
                <button type="button" className="ct-attach-btn" onClick={onImportVideo}>
                  <CreatorIcon name="video" size={13} />
                  导入视频
                </button>
              )}
            </div>

            <div className="ct-ai-input-row">
              <textarea
                ref={textareaRef}
                className="ct-ai-textarea"
                rows={compact ? 2 : 3}
                value={instruction}
                placeholder="输入创作或改写指令：保留事实、调整语气、指定平台与段落…"
                aria-label="AI 创作指令"
                onChange={(event) => onChangeInstruction(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.shiftKey) return;
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  if (!event.repeat && canSubmit) onSubmitRun();
                }}
              />
            </div>

            <div className="ct-composer-section">
              <div className="ct-composer-section-head">
                <span className="ct-composer-label">生成到</span>
                {(onSelectAllPlatforms || onClearPlatforms) && (
                  <div className="ct-composer-quick-select">
                    {onSelectAllPlatforms && <button type="button" className="ct-text-btn"
                      disabled={openPlatforms.length === 0 || selectedPlatforms.length === openPlatforms.length}
                      onClick={onSelectAllPlatforms}>全选已打开</button>}
                    {onClearPlatforms && <button type="button" className="ct-text-btn"
                      disabled={selectedPlatforms.length === 0}
                      onClick={onClearPlatforms}>清空选择</button>}
                  </div>
                )}
              </div>
              {selectedPlatforms.length > 1 && <p className="ct-inline-muted ct-composer-copy-hint">
                只生成一篇，再复制到 {selectedPlatforms.length} 份本地草稿。不会自动发布。
              </p>}
              <div className="ct-platform-picker" role="group" aria-label="选择生成平台">
                {openPlatforms.length === 0 && (
                  <span className="ct-inline-muted">工作区没有打开的平台。</span>
                )}
                {openPlatforms.map((platform) => {
                  const checked = selectedPlatformIds.includes(platform.platform);
                  return (
                    <label
                      key={platform.platform}
                      className={`ct-platform-check ${checked ? 'is-checked' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onTogglePlatform(platform.platform)}
                      />
                      <span className="ct-check-box" aria-hidden="true">
                        <CreatorIcon name="check" size={11} />
                      </span>
                      <span className={`ct-dot platform-${platform.platform}`} />
                      <span>{platform.displayName}</span>
                      <small>{PAGE_STATE_LABEL[platform.pageState]}</small>
                      {platform.collapsed && <span className="ct-soft-pill">已折叠</span>}
                    </label>
                  );
                })}
                {onOpenPlatformCard &&
                  unopenedVideoPlatforms.map((platformId) => (
                    <button
                      key={`open-${platformId}`}
                      type="button"
                      className="ct-platform-check ct-platform-quick-open"
                      title={`在工作区打开 ${PLATFORM_DISPLAY_NAMES[platformId]} 卡片并加入本次生成`}
                      onClick={() => onOpenPlatformCard(platformId)}
                    >
                      <span className={`ct-dot platform-${platformId}`} />
                      <span>+ {PLATFORM_DISPLAY_NAMES[platformId]}</span>
                    </button>
                  ))}
              </div>
            </div>

            <div className="ct-composer-section">
              <div className="ct-composer-section-head">
                <span className="ct-composer-label">关联素材</span>
              </div>
              <div className="ct-material-picker" role="group" aria-label="选择关联素材">
                {availableNotes.length === 0 && (
                  <span className="ct-inline-muted">素材列表为空，可先到「素材」新建。</span>
                )}
                {availableNotes.map((note) => (
                  <MaterialPreviewCard
                    key={note.id}
                    note={note}
                    selected={selectedMaterialIds.includes(note.id)}
                    onToggle={() => onToggleMaterial(note.id)}
                  />
                ))}
              </div>
            </div>

            {activeRun && runningResults.length > 0 && (
              <div className="ct-run-board" ref={detailsRef} tabIndex={-1} aria-label="本次创作详情">
                <div className="ct-composer-section-head">
                  <span className="ct-composer-label">
                    创作详情 {activeRun.finishedAt ? '· 已结束' : '· 进行中'}
                  </span>
                  {hasRunning && (
                    <button type="button" className="ct-text-btn" onClick={() => onCancelRun()}>
                      取消全部
                    </button>
                  )}
                </div>
                <div className="ct-run-board-list">
                  {runningResults.map((result) => {
                    const platform = openPlatforms.find(
                      (item) => item.platform === result.platformId
                    );
                    const retryable = result.error?.retryable !== false;
                    return (
                      <div key={result.platformId} className="ct-run-board-row">
                        <span className={`ct-dot platform-${result.platformId}`} />
                        <strong>{platform?.displayName ?? PLATFORM_DISPLAY_NAMES[result.platformId]}</strong>
                        <span className={`ct-status-pill ${runTone(result)}`}>
                          <span
                            className={`ct-status-dot ${
                              result.status === 'running' ? 'is-spinning' : ''
                            }`}
                            aria-hidden="true"
                          />
                          {RUN_STATUS_LABEL[result.status]}
                        </span>
                        <span className="ct-run-board-note">
                          {result.conflictWithManualEdit
                            ? '等待在编辑栏接受候选稿'
                            : result.notice || result.error?.message || ''}
                        </span>
                        <span className="ct-run-board-actions">
                          {(result.status === 'running' || result.status === 'pending') && (
                            <button
                              type="button"
                              className="ct-btn ct-btn-ghost ct-btn-xs"
                              onClick={() => onCancelRun(result.platformId)}
                            >
                              取消
                            </button>
                          )}
                          {result.status === 'succeeded' && onReviewDraft && (
                            <button type="button" className="ct-btn ct-btn-ghost ct-btn-xs"
                              onClick={() => onReviewDraft(result.platformId)}>审阅</button>
                          )}
                          {(result.status === 'failed' || result.status === 'aborted') && (
                            <button
                              type="button"
                              className="ct-btn ct-btn-soft ct-btn-xs"
                              disabled={!retryable || hasRunning || submitting || readOnly}
                              title={retryable ? '只重试这个平台' : '该错误不可重试'}
                              onClick={() => onRetryPlatform(result.platformId)}
                            >
                              仅重试
                            </button>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {summary && (
            <div className="ct-composer-run-summary">
              <span role="status" className="ct-composer-run-summary-label">{summary.label}</span>
              <div className="ct-composer-run-summary-actions">
                {hasRunning && <button type="button" className="ct-text-btn" onClick={() => onCancelRun()}>取消任务</button>}
                {!hasRunning && summary.platformForReview && onReviewDraft && (
                  <button type="button" className="ct-text-btn"
                    onClick={() => onReviewDraft(summary.platformForReview!)}>审阅草稿</button>
                )}
                <button type="button" className="ct-text-btn" onClick={() => {
                  detailsRef.current?.scrollIntoView({ block: 'nearest' });
                  detailsRef.current?.focus({ preventScroll: true });
                }}>创作详情</button>
              </div>
            </div>
          )}
          <footer className="ct-composer-foot">
            {blockedReason
              ? <span className="ct-inline-muted ct-composer-blocked-reason" id="ct-composer-blocked-reason">{blockedReason}</span>
              : <span className="ct-composer-hint" aria-hidden="true">
                  <kbd className="ct-kbd">↵</kbd> 发送 · <kbd className="ct-kbd">⇧</kbd><kbd className="ct-kbd">↵</kbd> 换行
                </span>}
            <span className="ct-sr-only">
              Enter 发送，Shift 加 Enter 换行；中文输入法组合期间不触发提交
            </span>
            <div className="ct-composer-actions">
              <span className="ct-composer-count">
                {instruction.trim().length} 字 · {selectedPlatforms.length} 平台
              </span>
              <button
                type="button"
                className="ct-btn ct-btn-primary ct-send-btn"
                disabled={!canSubmit}
                aria-describedby={blockedReason ? 'ct-composer-blocked-reason' : undefined}
                onClick={onSubmitRun}
              >
                <CreatorIcon name="sparkle" size={16} />
                {submitting ? '提交中…' : hasRunning ? '创作中…' : '开始创作'}
              </button>
            </div>
          </footer>
        </div>
      </section>
    </div>
  );
};
