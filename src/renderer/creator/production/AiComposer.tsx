import { useEffect, useRef } from 'react';
import { CreatorIcon } from '../Icon';
import type {
  ComposerAttachment,
  CreatorComposerProps,
  CreatorPlatformResult,
  CreatorPlatformStatus,
  WorkspacePlatformCard
} from './types';
import './production.css';

const RUN_STATUS_LABEL: Record<CreatorPlatformStatus, string> = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已回传编辑栏',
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
  if (result.status === 'succeeded') return 'is-ok';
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
  selectedPlatformIds,
  availableNotes,
  selectedMaterialIds,
  instruction,
  attachments,
  activeRun,
  onToggleOpen,
  onChangeInstruction,
  onTogglePlatform,
  onToggleMaterial,
  onAddAttachment,
  onRemoveAttachment,
  onSubmitRun,
  onCancelRun,
  onRetryPlatform,
  onClose
}: CreatorComposerProps) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => textareaRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const selectedPlatforms = openPlatforms.filter((platform) =>
    selectedPlatformIds.includes(platform.platform)
  );
  const canSubmit =
    selectedPlatforms.length > 0 &&
    (instruction.trim().length > 0 || selectedMaterialIds.length > 0);
  const runningResults = activeRun
    ? activeRun.platformIds
        .map((platformId) => activeRun.results[platformId])
        .filter((result): result is CreatorPlatformResult => Boolean(result))
    : [];
  const hasRunning = runningResults.some(
    (result) => result.status === 'running' || result.status === 'pending'
  );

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
            <div>
              <h2 id="creator-production-composer-title">AI 创作输入器</h2>
              <span>
                非模态 · 提交只发事件 · 生成结果只回编辑栏
              </span>
            </div>
          </div>
          <div className="ct-composer-head-actions">
            <span className="ct-composer-context">
              {selectedPlatforms.length}/{openPlatforms.length} 平台 · {selectedMaterialIds.length} 素材
            </span>
            <button
              type="button"
              className="ct-btn ct-btn-ghost ct-btn-xs"
              aria-label="收起 AI 创作输入器"
              onClick={() => onClose('close-button')}
            >
              <CreatorIcon name="close" size={14} />
              收起 · Esc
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
                  if (canSubmit) onSubmitRun();
                }}
              />
            </div>

            <div className="ct-composer-section">
              <div className="ct-composer-section-head">
                <span className="ct-composer-label">生成到</span>
                <span className="ct-inline-muted">
                  列表来自工作区真实平台；折叠卡片仍然可选。
                </span>
              </div>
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
              </div>
            </div>

            <div className="ct-composer-section">
              <div className="ct-composer-section-head">
                <span className="ct-composer-label">关联素材</span>
                <span className="ct-inline-muted">
                  勾选后作为本次生成的上下文；提交时只带 noteId。
                </span>
              </div>
              <div className="ct-material-picker" role="group" aria-label="选择关联素材">
                {availableNotes.length === 0 && (
                  <span className="ct-inline-muted">素材列表为空，可先到「素材」新建。</span>
                )}
                {availableNotes.map((note) => {
                  const checked = selectedMaterialIds.includes(note.id);
                  return (
                    <button
                      key={note.id}
                      type="button"
                      className={`ct-material-pick ${checked ? 'is-checked' : ''}`}
                      aria-pressed={checked}
                      onClick={() => onToggleMaterial(note.id)}
                    >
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
                      <CreatorIcon name={checked ? 'check' : 'plus'} size={11} />
                    </button>
                  );
                })}
              </div>
            </div>

            {activeRun && runningResults.length > 0 && (
              <div className="ct-run-board" aria-live="polite">
                <div className="ct-composer-section-head">
                  <span className="ct-composer-label">
                    本次运行 {activeRun.finishedAt ? '· 已结束' : '· 进行中'}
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
                        <strong>{platform?.displayName ?? result.platformId}</strong>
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
                          {(result.status === 'failed' || result.status === 'aborted') && (
                            <button
                              type="button"
                              className="ct-btn ct-btn-soft ct-btn-xs"
                              disabled={!retryable}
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

          <footer className="ct-composer-foot">
            <span className="ct-composer-hint">
              Enter 发送 · Shift + Enter 换行 · 中文输入法组合期间不触发提交
            </span>
            <div className="ct-composer-actions">
              <span className="ct-composer-count">
                {instruction.trim().length} 字 · {selectedPlatforms.length} 平台
              </span>
              <button
                type="button"
                className="ct-btn ct-btn-primary ct-send-btn"
                disabled={!canSubmit}
                onClick={onSubmitRun}
              >
                <CreatorIcon name="sparkle" size={16} />
                {hasRunning ? '再次提交' : '开始创作'}
              </button>
            </div>
          </footer>
        </div>
      </section>
    </div>
  );
};
