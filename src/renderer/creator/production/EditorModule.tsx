import { useState } from 'react';
import type { CSSProperties } from 'react';
import { CreatorIcon } from '../Icon';
import type {
  CreatorPlatformResult,
  CreatorPlatformStatus,
  DraftReopenRequest,
  EditorPlatformActions,
  EditorPlatformBusy,
  EditorModuleProps,
  WorkbenchNote,
  WorkspacePlatformCard
} from './types';
import type { PlatformDraft, PlatformId } from '../../../shared/types';
import './production.css';

const RUN_STATUS_LABEL: Record<CreatorPlatformStatus, string> = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已回传',
  failed: '生成失败',
  aborted: '已取消',
  stale: '迟到结果已丢弃'
};

const PAGE_STATE_LABEL: Record<WorkspacePlatformCard['pageState'], string> = {
  loading: '页面加载中',
  login_required: '需要登录',
  editor_ready: '编辑页就绪',
  draftbox: '草稿箱',
  unknown: '页面状态未知'
};

function runTone(status: CreatorPlatformStatus | undefined): string {
  if (status === 'succeeded') return 'is-ok';
  if (status === 'running' || status === 'pending') return 'is-testing';
  if (status === 'failed' || status === 'aborted' || status === 'stale') return 'is-err';
  return 'is-muted';
}

function emptyDraft(platformId: PlatformId): PlatformDraft {
  return {
    platform: platformId,
    title: '',
    body: '',
    topics: [],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  };
}

function formatUpdatedAt(value: string | null | undefined): string {
  if (!value) return '尚未保存';
  return value.replace('T', ' ').slice(0, 16);
}

function sourceLabel(draft: PlatformDraft): string {
  if (draft.generatedBy === 'manual') return '手动编辑';
  if (draft.generatedBy === 'structured-local') return '本地结构化生成';
  return draft.modelLabel || '外部模型生成';
}

interface PlatformEditCardProps {
  platform: WorkspacePlatformCard;
  draft: PlatformDraft;
  notes: WorkbenchNote[];
  result: CreatorPlatformResult | null;
  candidate: PlatformDraft | null;
  reviewedAt: string | null;
  busy: EditorPlatformBusy;
  reopenRequest: DraftReopenRequest | null;
  open: boolean;
  onToggleOpen: () => void;
  onEditDraft: (next: PlatformDraft) => void;
  onToggleNoteBinding: (noteId: string) => void;
  onAcceptCandidate: () => void;
  onDismissCandidate: () => void;
  onExplicitFillWebpage: () => void;
  onSaveDraft: () => void;
  onRequestReopenDraft?: () => void;
  onConfirmReopenDraft?: () => void;
  onCancelReopenDraft?: () => void;
  onRetryPlatform?: () => void;
  onCancelPlatform?: () => void;
  onOpenMaterials?: () => void;
  actions?: EditorPlatformActions;
  notice?: string | null;
}

const PlatformEditCard = ({
  platform,
  draft,
  notes,
  result,
  candidate,
  reviewedAt,
  busy,
  reopenRequest,
  open,
  onToggleOpen,
  onEditDraft,
  onToggleNoteBinding,
  onAcceptCandidate,
  onDismissCandidate,
  onExplicitFillWebpage,
  onSaveDraft,
  onRequestReopenDraft,
  onConfirmReopenDraft,
  onCancelReopenDraft,
  onRetryPlatform,
  onCancelPlatform,
  onOpenMaterials,
  actions,
  notice
}: PlatformEditCardProps) => {
  const [topicInput, setTopicInput] = useState('');
  const titleLength = Array.from(draft.title).length;
  const titleOverLimit = platform.platform === 'xhs' && titleLength > 20;
  const paragraphs = draft.body
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .filter((paragraph) => paragraph.trim().length > 0);
  const boundNotes = notes.filter((note) => note.boundPlatformIds.includes(platform.platform));
  const running = result?.status === 'running' || result?.status === 'pending';
  const failed = result?.status === 'failed' || result?.status === 'aborted';
  const hasContent = Boolean(draft.title.trim() || draft.body.trim());
  const editorReady = platform.pageState === 'editor_ready';
  const anyBusy = Boolean(busy.fill || busy.save || busy.reopen);

  const patch = (partial: Partial<PlatformDraft>) => {
    onEditDraft({
      ...draft,
      ...partial,
      updatedAt: new Date().toISOString()
    });
  };

  const addTopic = () => {
    const clean = topicInput.replace(/^#+/, '').trim();
    if (!clean || draft.topics.includes(clean)) {
      setTopicInput('');
      return;
    }
    patch({ topics: [...draft.topics, clean] });
    setTopicInput('');
  };

  return (
    <section
      className={`ct-edit-card ${open ? 'is-open' : ''}`}
      style={
        {
          '--platform-accent': `var(--accent-${platform.platform})`,
          '--platform-soft': `var(--accent-${platform.platform}-soft)`
        } as CSSProperties
      }
    >
      <header className="ct-edit-head">
        <button
          type="button"
          className="ct-edit-toggle"
          aria-expanded={open}
          aria-controls={`production-edit-panel-${platform.platform}`}
          onClick={onToggleOpen}
        >
          <span className={`ct-platform-mark platform-${platform.platform}`}>
            {platform.displayName.slice(0, 1)}
          </span>
          <span className="ct-edit-head-copy">
            <span className="ct-edit-title-line">
              <strong>{platform.displayName}</strong>
              <span className={`ct-state-chip ${editorReady ? 'is-ready' : ''}`}>
                <span className="ct-state-dot" aria-hidden="true" />
                {PAGE_STATE_LABEL[platform.pageState]}
              </span>
              {platform.collapsed && <span className="ct-soft-pill">已折叠</span>}
              {reviewedAt && <span className="ct-soft-pill">已审</span>}
            </span>
            <span className="ct-edit-subline">
              {draft.title.trim() || '尚未创建稿件'} · {Array.from(draft.body).length} 字 ·{' '}
              {draft.topics.length} 话题
            </span>
          </span>
          <span className="ct-edit-head-end">
            {result && (
              <span className={`ct-status-pill ${runTone(result.status)}`}>
                <span className={`ct-status-dot ${running ? 'is-spinning' : ''}`} aria-hidden="true" />
                {RUN_STATUS_LABEL[result.status]}
              </span>
            )}
            <span className="ct-chevron" aria-hidden="true">
              <CreatorIcon name="arrow" size={14} />
            </span>
          </span>
        </button>
      </header>

      {open && (
        <div id={`production-edit-panel-${platform.platform}`} className="ct-edit-body">
          <div className="ct-editor-source-line">
            <span className="ct-run-source">{sourceLabel(draft)}</span>
            <span className="ct-run-page">{formatUpdatedAt(draft.updatedAt)}</span>
          </div>

          {notice && (
            <div className="ct-dock-notice" role="status">
              <CreatorIcon name="check" size={12} />
              <span>{notice}</span>
            </div>
          )}

          {result && (
            <div className={`ct-run-strip ${runTone(result.status)}`} role="status">
              <span className="ct-status-dot" aria-hidden="true" />
              <span>
                {RUN_STATUS_LABEL[result.status]}
                {result.modelLabel ? ` · ${result.modelLabel}` : ''}
                {typeof result.latencyMs === 'number' ? ` · ${result.latencyMs} ms` : ''}
              </span>
              {result.notice && <span className="ct-run-notice">{result.notice}</span>}
              {result.error && <span className="ct-run-error">{result.error.message}</span>}
              <span className="ct-run-actions">
                {running && onCancelPlatform && (
                  <button type="button" className="ct-btn ct-btn-ghost ct-btn-xs" onClick={onCancelPlatform}>
                    取消
                  </button>
                )}
                {failed && onRetryPlatform && (
                  <button type="button" className="ct-btn ct-btn-soft ct-btn-xs" onClick={onRetryPlatform}>
                    <CreatorIcon name="restore" size={13} />
                    重试
                  </button>
                )}
              </span>
            </div>
          )}

          {candidate && (
            <section className="ct-candidate" aria-label={`${platform.displayName}待接受候选稿`}>
              <header className="ct-candidate-head">
                <div>
                  <strong>AI 新稿已就绪 · 检测到手动修改</strong>
                  <span>采纳前会自动保留当前手稿快照。</span>
                </div>
                <span className="ct-status-pill is-warn">
                  <span className="ct-status-dot" aria-hidden="true" />
                  待接受
                </span>
              </header>
              <div className="ct-candidate-preview">
                <strong>{candidate.title || '（候选稿无标题）'}</strong>
                <p>{candidate.body.slice(0, 260) || '（候选稿无正文）'}</p>
              </div>
              <footer className="ct-candidate-actions">
                <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={onAcceptCandidate}>
                  <CreatorIcon name="check" size={14} />
                  采纳候选稿
                </button>
                <button type="button" className="ct-btn ct-btn-ghost ct-btn-sm" onClick={onDismissCandidate}>
                  保留手稿
                </button>
              </footer>
            </section>
          )}

          {reopenRequest && (
            <section className="ct-reopen-card" aria-label={`${platform.displayName}草稿重开确认`}>
              <header className="ct-reopen-head">
                <div>
                  <strong>检测到较新的本地草稿</strong>
                  <span>
                    保存于 {formatUpdatedAt(reopenRequest.savedAt)}
                    {reopenRequest.reason ? ` · ${reopenRequest.reason}` : ''}
                  </span>
                </div>
                <span className="ct-status-pill is-warn">
                  <span className="ct-status-dot" aria-hidden="true" />
                  待确认
                </span>
              </header>
              <p>
                {reopenRequest.hasUnsavedChanges
                  ? '当前有未保存修改，重新打开将替换现有内容。'
                  : '重新打开将使用本地草稿替换当前内容。'}
              </p>
              <footer className="ct-reopen-actions">
                <button
                  type="button"
                  className="ct-btn ct-btn-primary ct-btn-sm"
                  disabled={Boolean(busy.reopen)}
                  onClick={onConfirmReopenDraft}
                >
                  <CreatorIcon name="restore" size={14} />
                  {busy.reopen ? '正在重开…' : '重新打开'}
                </button>
                <button
                  type="button"
                  className="ct-btn ct-btn-ghost ct-btn-sm"
                  disabled={Boolean(busy.reopen)}
                  onClick={onCancelReopenDraft}
                >
                  继续编辑
                </button>
              </footer>
            </section>
          )}

          <div className="ct-edit-columns">
            <div className="ct-edit-main">
              <label className="ct-field">
                <span className="ct-field-label">
                  <span>{platform.platform === 'xhs' ? '小红书标题' : 'CSDN 文章标题'}</span>
                  <span className={`ct-char-count ${titleOverLimit ? 'is-over' : ''}`}>
                    {titleLength}
                    {platform.platform === 'xhs' ? ' / 20' : ' 字'}
                  </span>
                </span>
                <input
                  className={`ct-input ${titleOverLimit ? 'is-invalid' : ''}`}
                  value={draft.title}
                  placeholder={platform.platform === 'xhs' ? '输入单行标题（≤ 20 字）' : '输入文章标题'}
                  aria-invalid={titleOverLimit}
                  onChange={(event) => patch({ title: event.target.value })}
                />
                {titleOverLimit && (
                  <span className="ct-field-error">标题超出 20 字，填入前需精简。</span>
                )}
              </label>

              <label className="ct-field">
                <span className="ct-field-label">
                  <span>{platform.platform === 'xhs' ? '正文' : 'Markdown 正文'}</span>
                  <span className="ct-char-count">
                    {Array.from(draft.body).length} 字 · {paragraphs.length} 段
                  </span>
                </span>
                <textarea
                  className={`ct-textarea ${platform.platform === 'csdn' ? 'is-mono' : ''}`}
                  rows={platform.platform === 'xhs' ? 8 : 10}
                  value={draft.body}
                  placeholder="输入或由 AI 生成稿件正文…"
                  onChange={(event) => patch({ body: event.target.value })}
                />
              </label>

              <div className="ct-field">
                <span className="ct-field-label">
                  <span>话题标签</span>
                  <span className="ct-char-count">{draft.topics.length}</span>
                </span>
                <div className="ct-topic-row">
                  {draft.topics.map((topic) => (
                    <span key={topic} className="ct-topic-chip">
                      <span>#{topic}</span>
                      <button
                        type="button"
                        aria-label={`移除话题 ${topic}`}
                        onClick={() => patch({ topics: draft.topics.filter((item) => item !== topic) })}
                      >
                        <CreatorIcon name="close" size={11} />
                      </button>
                    </span>
                  ))}
                  <span className="ct-topic-add">
                    <input
                      className="ct-topic-input"
                      value={topicInput}
                      placeholder="添加话题…"
                      onChange={(event) => setTopicInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter') return;
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                        event.preventDefault();
                        addTopic();
                      }}
                    />
                    <button type="button" className="ct-icon-btn" aria-label="添加话题" onClick={addTopic}>
                      <CreatorIcon name="plus" size={13} />
                    </button>
                  </span>
                </div>
              </div>
            </div>

            <aside className="ct-edit-notes">
              <div className="ct-notes-head">
                <h4>关联素材</h4>
                <span className="ct-count-badge">{boundNotes.length} / {notes.length}</span>
                {onOpenMaterials && (
                  <button type="button" className="ct-quicklink-btn" onClick={onOpenMaterials}>
                    <CreatorIcon name="image" size={12} />
                    <span>打开素材</span>
                  </button>
                )}
              </div>
              <div className="ct-bound-note-list">
                {notes.length === 0 && <span className="ct-inline-muted">暂无素材</span>}
                {notes.map((note) => {
                  const bound = note.boundPlatformIds.includes(platform.platform);
                  return (
                    <button
                      key={note.id}
                      type="button"
                      className={`ct-bound-note ${bound ? 'is-bound' : ''}`}
                      aria-pressed={bound}
                      onClick={() => onToggleNoteBinding(note.id)}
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
                      <span>{note.title}</span>
                      <CreatorIcon name={bound ? 'check' : 'plus'} size={11} />
                    </button>
                  );
                })}
              </div>
            </aside>
          </div>

          {actions && (
            <section className="ct-platform-actions" aria-label={`${platform.displayName}平台操作`}>
              <div className="ct-native-toolbar-meta">
                {actions.verifyState && (
                  <span className={`ct-verify-pill ${actions.verifyState === 'ok' ? 'is-ok' : 'is-warn'}`}>
                    {actions.verifyState === 'ok' ? '已核对通过' : '待重开核对'}
                  </span>
                )}
                <button className="ct-toolbar-ghost-btn" type="button" onClick={actions.onCopyBody}>
                  复制正文
                </button>
                <button className="ct-toolbar-ghost-btn" type="button" onClick={actions.onOpenReview}>
                  核对与版本
                </button>
              </div>
              <div className="ct-native-action-grid">
                <button className="ct-toolbar-btn" type="button" disabled={actions.disabled} onClick={actions.onSaveWorkspaceDraft}>
                  保存平台草稿
                </button>
                <button className="ct-toolbar-btn" type="button" disabled={actions.disabled} onClick={actions.onOpenDraftBox}>
                  打开草稿箱
                </button>
                <button className="ct-toolbar-btn" type="button" disabled={actions.disabled} onClick={actions.onVerifyReopened}>
                  核对重开页
                </button>
                <button className="ct-toolbar-btn" type="button" disabled={actions.disabled} onClick={actions.onOpenEditorPage}>
                  打开新编辑页
                </button>
              </div>
              <form
                className="ct-rewrite-bar"
                onSubmit={(event) => {
                  event.preventDefault();
                  const formEl = event.currentTarget;
                  const form = new FormData(formEl);
                  const instruction = String(form.get('instruction') ?? '').trim();
                  const paragraph = String(form.get('paragraph') ?? '');
                  if (instruction) {
                    actions.onRewrite(instruction, paragraph ? Number(paragraph) - 1 : null);
                    formEl.reset();
                  }
                }}
              >
                <input className="ct-rewrite-input" name="instruction" aria-label="改写指令" placeholder="输入定向改写指令…" required />
                <span className="ct-rewrite-divider" aria-hidden="true" />
                <input
                  className="ct-rewrite-para"
                  name="paragraph"
                  type="number"
                  min={1}
                  aria-label="段落序号（选填）"
                  title="段落序号（选填，留空改写全文）"
                  placeholder="段落"
                />
                <button className="ct-rewrite-submit" type="submit" disabled={actions.disabled}>
                  改写
                </button>
              </form>
            </section>
          )}

          <footer className="ct-edit-foot">
            <div className="ct-inline-actions">
              {onRequestReopenDraft && (
                <button
                  type="button"
                  className="ct-btn ct-btn-ghost ct-btn-sm"
                  disabled={anyBusy}
                  onClick={onRequestReopenDraft}
                >
                  <CreatorIcon name="restore" size={13} />
                  重新打开
                </button>
              )}
              <button
                type="button"
                className="ct-btn ct-btn-soft ct-btn-sm"
                disabled={Boolean(busy.save)}
                onClick={onSaveDraft}
              >
                <CreatorIcon name="check" size={13} />
                {busy.save ? '保存中…' : '存草稿'}
              </button>
            </div>

            <div className="ct-inline-actions ct-edit-foot-primary">
              {!editorReady && (
                <span className="ct-fill-hint">{PAGE_STATE_LABEL[platform.pageState]}</span>
              )}
              <button
                type="button"
                className="ct-btn ct-btn-primary ct-btn-sm"
                disabled={Boolean(busy.fill) || !hasContent || !editorReady || titleOverLimit}
                title={
                  !editorReady
                    ? '平台编辑页未就绪'
                    : titleOverLimit
                      ? '先精简标题'
                      : !hasContent
                        ? '先写入标题或正文'
                        : '填入已打开的平台编辑页（不自动发布）'
                }
                onClick={onExplicitFillWebpage}
              >
                <CreatorIcon name="editor" size={13} />
                {busy.fill ? '填入中…' : '填入编辑页'}
              </button>
            </div>
          </footer>
        </div>
      )}
    </section>
  );
};

export const EditorModule = ({
  platforms,
  drafts,
  notes,
  activeRun,
  pendingCandidates,
  reviewedAt = {},
  busyByPlatform = {},
  reopenRequests = {},
  onEditDraft,
  onToggleNoteBinding,
  onAcceptCandidate,
  onDismissCandidate,
  onExplicitFillWebpage,
  onSaveDraft,
  onRequestReopenDraft,
  onConfirmReopenDraft,
  onCancelReopenDraft,
  onRetryPlatform,
  onCancelPlatform,
  onOpenMaterials,
  platformActions = {},
  notice,
  noticePlatform
}: EditorModuleProps) => {
  const runId = activeRun?.requestId ?? null;
  const [expansion, setExpansion] = useState<{
    runId: string | null;
    byPlatform: Partial<Record<PlatformId, boolean>>;
  }>({ runId: null, byPlatform: {} });
  const expansionOverrides = expansion.runId === runId ? expansion.byPlatform : {};
  const isOpen = (platform: PlatformId) =>
    expansionOverrides[platform] ?? (activeRun?.platformIds.includes(platform) ?? true);

  const runningCount = platforms.filter((platform) => {
    const status = activeRun?.results[platform.platform]?.status;
    return status === 'running' || status === 'pending';
  }).length;
  const candidateCount = platforms.filter((platform) => pendingCandidates[platform.platform]).length;
  const reopenCount = platforms.filter((platform) => reopenRequests[platform.platform]).length;

  const hasTopBar = runningCount > 0 || candidateCount > 0 || reopenCount > 0;

  return (
    <div className="ct-editor">
      {hasTopBar && (
        <div className="ct-editor-topbar">
          {(runningCount > 0 || candidateCount > 0 || reopenCount > 0) && (
            <div className="ct-editor-live-badges">
              {runningCount > 0 && (
                <span className="ct-status-pill is-testing">
                  <span className="ct-status-dot is-spinning" aria-hidden="true" />
                  {runningCount} 运行中
                </span>
              )}
              {candidateCount > 0 && (
                <span className="ct-status-pill is-warn">{candidateCount} 待接受</span>
              )}
              {reopenCount > 0 && (
                <span className="ct-status-pill is-warn">{reopenCount} 待重开</span>
              )}
            </div>
          )}
        </div>
      )}

      {platforms.length === 0 ? (
        <div className="ct-empty-panel">
          <span className="ct-empty-icon">
            <CreatorIcon name="editor" size={24} />
          </span>
          <h3>暂无已打开平台</h3>
          <p>在右侧工作区打开平台卡片后即可在此编辑。</p>
        </div>
      ) : (
        <div className="ct-edit-list">
          {platforms.map((platform) => (
            <PlatformEditCard
              key={platform.platform}
              platform={platform}
              draft={drafts[platform.platform] ?? emptyDraft(platform.platform)}
              notes={notes}
              result={activeRun?.results[platform.platform] ?? null}
              candidate={pendingCandidates[platform.platform] ?? null}
              reviewedAt={reviewedAt[platform.platform] ?? null}
              busy={busyByPlatform[platform.platform] ?? {}}
              reopenRequest={reopenRequests[platform.platform] ?? null}
              open={isOpen(platform.platform)}
              onToggleOpen={() =>
                setExpansion({
                  runId,
                  byPlatform: { ...expansionOverrides, [platform.platform]: !isOpen(platform.platform) }
                })
              }
              onEditDraft={(next) => onEditDraft(platform.platform, next)}
              onToggleNoteBinding={(noteId) => onToggleNoteBinding(noteId, platform.platform)}
              onAcceptCandidate={() => onAcceptCandidate(platform.platform)}
              onDismissCandidate={() => onDismissCandidate(platform.platform)}
              onExplicitFillWebpage={() => onExplicitFillWebpage(platform.platform)}
              onSaveDraft={() => onSaveDraft(platform.platform)}
              onRequestReopenDraft={
                onRequestReopenDraft ? () => onRequestReopenDraft(platform.platform) : undefined
              }
              onConfirmReopenDraft={
                onConfirmReopenDraft ? () => onConfirmReopenDraft(platform.platform) : undefined
              }
              onCancelReopenDraft={
                onCancelReopenDraft ? () => onCancelReopenDraft(platform.platform) : undefined
              }
              onRetryPlatform={onRetryPlatform ? () => onRetryPlatform(platform.platform) : undefined}
              onCancelPlatform={onCancelPlatform ? () => onCancelPlatform(platform.platform) : undefined}
              onOpenMaterials={onOpenMaterials}
              actions={platformActions[platform.platform]}
              notice={noticePlatform === platform.platform ? notice : null}
            />
          ))}
        </div>
      )}
    </div>
  );
};
