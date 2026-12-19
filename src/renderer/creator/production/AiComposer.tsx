import { useEffect, useRef, useState } from 'react';
import { PLATFORM_DISPLAY_NAMES } from '../../../shared/creator-contract';
import { summarizeComposerRun } from '../../../shared/composer-progress';
import { PlatformBrandIcon } from '../../components/PlatformBrandIcon';
import { CreatorIcon } from '../Icon';
import { MaterialPreviewCard } from './MaterialPreviewCard';
import { isLocalGeneratedResult, isLocalPreviewAccess, LOCAL_PREVIEW_LABEL } from './model-experience';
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
    return isLocalGeneratedResult(result) || (result.factCheck?.missingCommands?.length ?? 0) > 0 ? 'is-warn' : 'is-ok';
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

type PlatformStatusProps = Pick<WorkspacePlatformCard, 'platform' | 'displayName' | 'pageState' | 'collapsed'> & {
  id: string;
  onRefresh: NonNullable<CreatorComposerProps['onRefreshPlatformStatus']>;
};

function PlatformStatus({ platform, displayName, pageState, collapsed, id, onRefresh }: PlatformStatusProps) {
  const [check, setCheck] = useState<'idle' | 'checking' | 'failed'>('idle');
  const refresh = async () => {
    if (check === 'checking') return;
    setCheck('checking');
    try {
      setCheck(await onRefresh(platform) ? 'idle' : 'failed');
    } catch {
      setCheck('failed');
    }
  };
  const text = check === 'checking' ? '检测中…' : check === 'failed' ? '检测失败' : PAGE_STATE_LABEL[pageState];

  return (
    <button
      type="button"
      className="ct-platform-status ct-platform-status-action"
      data-state={check === 'idle' ? pageState : undefined}
      aria-label={`重新检测${displayName}状态`}
      aria-describedby={id}
      aria-disabled={check === 'checking'}
      title={`双击重新检测${displayName}状态`}
      onDoubleClick={() => { void refresh(); }}
      onClick={(event) => {
        if (event.detail === 0) void refresh();
      }}
    >
      <span id={id} aria-live="polite">
        {text}{collapsed && <span className="ct-sr-only">，已折叠</span>}
      </span>
    </button>
  );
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
  modelAccess,
  onOpenModelSettings,
  loadingDemo = false,
  onLoadDemoAssets,
  submitting = false,
  readOnly = false,
  onReviewDraft,
  onToggleOpen,
  onChangeInstruction,
  onTogglePlatform,
  onRefreshPlatformStatus,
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

  const selectedPlatforms = selectedPlatformIds;
  const summary = summarizeComposerRun(activeRun);
  const hasRunning = (summary?.running ?? 0) > 0;
  const platformForReview = summary?.platformForReview;
  const localPreview = isLocalPreviewAccess(modelAccess);
  const localResults = activeRun?.platformIds.filter(platform => isLocalGeneratedResult(activeRun.results[platform])).length ?? 0;
  const localTextReady = availableNotes.some(note =>
    (note.kind === 'text' || note.kind === 'link') && note.content.trim() && selectedMaterialIds.includes(note.id)
  );
  const runStatus = summary && (hasRunning ? localPreview ? '正在制作本地示例…' : summary.label : [
    localResults > 0 && `${localResults} 份本地示例（非 AI 生成）`,
    summary.review - localResults > 0 && `${summary.review - localResults} 份待确认`,
    summary.unchanged > 0 && `${summary.unchanged} 项未改动`,
    summary.unfinished > 0 && `${summary.unfinished} 项未完成`
  ].filter(Boolean).join(' · '));
  const blockedReason = readOnly ? '当前项目为只读' : submitting ? '正在提交…' :
    hasRunning ? '当前任务完成或取消后，可再次创作' :
    modelAccess === 'checking' ? '正在读取模型设置…' :
    modelAccess === 'key-required' || modelAccess === 'unavailable' ? '请先配置可用的外部模型' :
    selectedPlatforms.length === 0 ? '请先选择目标平台' :
    localPreview && !localTextReady ? '请选择文本素材或选用内置示例' :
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
        aria-label="AI 创作"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          onClose('escape');
        }}
      >
        <button
          type="button"
          className="ct-composer-close"
          aria-label="收起 AI 创作输入器"
          title="收起（Esc）"
          onClick={() => onClose('close-button')}
        >
          <CreatorIcon name="close" size={13} />
        </button>

        <div className="ct-composer-body">
          <div className="ct-composer-scroll">
            {modelAccess && modelAccess !== 'ready' && modelAccess !== 'checking' && (
              <div className="ct-model-entry" role="status">
                <div>
                  <strong>{modelAccess === 'local-only' ? '当前为仅本地模式' :
                    modelAccess === 'unavailable' ? '暂时无法读取模型设置' : '尚未配置可用的外部模型'}</strong>
                  <span>{localPreview
                    ? localTextReady
                      ? '可用选中的素材体验本地示例，不调用 AI。'
                      : '可选用内置示例，或勾选自己的文字素材。不会调用 AI。'
                    : '配置 API Key 和模型后才能生成 AI 草稿。'}</span>
                </div>
                <div className="ct-model-entry-actions">
                  {localPreview && !localTextReady && onLoadDemoAssets && (
                    <button type="button" className="ct-btn ct-btn-ghost ct-btn-xs" disabled={readOnly || loadingDemo || hasRunning}
                      onClick={onLoadDemoAssets}>{loadingDemo ? '正在加载示例…' : '选用内置示例'}</button>
                  )}
                  {onOpenModelSettings && <button type="button" className="ct-btn ct-btn-soft ct-btn-xs" onClick={onOpenModelSettings}>
                    配置模型
                  </button>}
                </div>
              </div>
            )}
            <div className="ct-ai-input-row gc-molten-hover gc-clay-input">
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
                  if (!event.repeat && canSubmit && !localPreview) onSubmitRun();
                }}
              />
            </div>

            <div className="ct-platform-picker" role="group" aria-label="选择生成平台">
              {openPlatforms.length === 0 && (!onOpenPlatformCard || unopenedVideoPlatforms.length === 0) && (
                <span className="ct-inline-muted ct-platform-empty">工作区没有打开的平台。</span>
              )}
              {openPlatforms.map(({ platform, displayName, pageState, collapsed }) => {
                const checked = selectedPlatformIds.includes(platform);
                const status = PAGE_STATE_LABEL[pageState];
                const statusId = `ct-composer-platform-status-${platform}`;
                return (
                  <div className="ct-platform-tile" key={platform}>
                    <button
                      type="button"
                      className="ct-platform-logo-toggle"
                      aria-label={displayName}
                      aria-describedby={statusId}
                      aria-pressed={checked}
                      title={`${displayName} · ${status}${collapsed ? ' · 已折叠' : ''}`}
                      onClick={() => onTogglePlatform(platform)}
                    >
                      <PlatformBrandIcon platform={platform} />
                      {checked && <span className="ct-platform-mark" aria-hidden="true">
                        <CreatorIcon name="check" size={10} />
                      </span>}
                    </button>
                    {onRefreshPlatformStatus ? (
                      <PlatformStatus
                        id={statusId}
                        platform={platform}
                        displayName={displayName}
                        pageState={pageState}
                        collapsed={collapsed}
                        onRefresh={onRefreshPlatformStatus}
                      />
                    ) : (
                      <small className="ct-platform-status" data-state={pageState} id={statusId}>
                        {status}{collapsed && <span className="ct-sr-only">，已折叠</span>}
                      </small>
                    )}
                  </div>
                );
              })}
              {onOpenPlatformCard && unopenedVideoPlatforms.map((platform) => (
                <div className="ct-platform-tile" key={platform}>
                  <button
                    type="button"
                    className={`ct-platform-logo-toggle${selectedPlatformIds.includes(platform) ? '' : ' is-unopened'}`}
                    aria-label={PLATFORM_DISPLAY_NAMES[platform]}
                    aria-pressed={selectedPlatformIds.includes(platform)}
                    title={`${PLATFORM_DISPLAY_NAMES[platform]} · 执行时自动打开`}
                    onClick={() => onOpenPlatformCard(platform)}
                  >
                    <PlatformBrandIcon platform={platform} />
                    <span className="ct-platform-mark" aria-hidden="true">
                      <CreatorIcon name={selectedPlatformIds.includes(platform) ? "check" : "plus"} size={10} />
                    </span>
                  </button>
                  <small className="ct-platform-status">执行时打开</small>
                </div>
              ))}
            </div>

            <div className="ct-composer-section">
              <div className="ct-composer-section-head">
                <span className="ct-composer-label">关联素材</span>
                <div className="ct-material-imports">
                  <button type="button" className="ct-attach-btn" disabled={readOnly} onClick={onAddAttachment}>
                    <CreatorIcon name="attach" size={13} />
                    添加附件
                  </button>
                  {onImportVideo && (
                    <button type="button" className="ct-attach-btn" disabled={readOnly} onClick={onImportVideo}>
                      <CreatorIcon name="video" size={13} />
                      导入视频
                    </button>
                  )}
                </div>
              </div>
              <div className="ct-material-picker" role="group" aria-label="选择关联素材">
                {availableNotes.length === 0 && (
                  <span className="ct-inline-muted">素材列表为空，可先到「素材」新建。</span>
                )}
                {availableNotes.map((note) => (
                  <MaterialPreviewCard
                    key={note.id}
                    note={note}
                    appearance="paper"
                    selected={selectedMaterialIds.includes(note.id)}
                    onToggle={() => onToggleMaterial(note.id)}
                  />
                ))}
              </div>
              {attachments.length > 0 && (
                <div className="ct-attachment-row" role="group" aria-label="已关联附件">
                  <CreatorIcon name="attach" size={13} />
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
                </div>
              )}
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
                          {isLocalGeneratedResult(result) ? LOCAL_PREVIEW_LABEL : RUN_STATUS_LABEL[result.status]}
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

          <footer className="ct-composer-foot">
            <span role="status" className={runStatus ? 'ct-composer-blocked-reason' : 'ct-sr-only'}>{runStatus}</span>
            {blockedReason && (
              <span className={runStatus ? 'ct-sr-only' : 'ct-composer-blocked-reason'} id="ct-composer-blocked-reason">
                {blockedReason}
              </span>
            )}
            {!blockedReason && !runStatus && !localPreview && (
              <span className="ct-composer-hint" aria-hidden="true">
                <kbd className="ct-kbd">↵</kbd> 发送 · <kbd className="ct-kbd">⇧</kbd><kbd className="ct-kbd">↵</kbd> 换行
              </span>
            )}
            <span className="ct-sr-only">
              {localPreview ? '请使用体验本地示例按钮；Shift 加 Enter 换行' : 'Enter 发送，Shift 加 Enter 换行；中文输入法组合期间不触发提交'}
            </span>
            <div className="ct-composer-actions">
              {hasRunning && <button type="button" className="ct-text-btn" onClick={() => onCancelRun()}>取消任务</button>}
              {!hasRunning && platformForReview && onReviewDraft && (
                <button type="button" className="ct-composer-result-action gc-molten-text"
                  onClick={() => onReviewDraft(platformForReview)}>审阅草稿</button>
              )}
              {runningResults.length > 0 && (
                <button type="button" className="ct-composer-result-action gc-molten-text" onClick={() => {
                  detailsRef.current?.scrollIntoView({ block: 'nearest' });
                  detailsRef.current?.focus({ preventScroll: true });
                }}>创作详情</button>
              )}
              <span className="ct-composer-count">
                {instruction.trim().length} 字 · {selectedPlatforms.length} 平台
              </span>
              <button
                type="button"
                className="ct-btn ct-btn-primary ct-send-btn gc-molten-hover"
                disabled={!canSubmit}
                aria-describedby={blockedReason ? 'ct-composer-blocked-reason' : undefined}
                onClick={onSubmitRun}
              >
                <CreatorIcon name="sparkle" size={16} />
                {submitting ? '提交中…' : hasRunning ? (localPreview ? '制作示例中…' : '创作中…') : localPreview ? '体验本地示例' : '开始创作'}
              </button>
            </div>
          </footer>
        </div>
      </section>
    </div>
  );
};
