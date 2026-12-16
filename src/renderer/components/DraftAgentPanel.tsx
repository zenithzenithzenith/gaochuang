import React, { useMemo, useState } from 'react';
import { GlassSelect } from './GlassSelect';
import {
  PLATFORM_DISPLAY_NAMES,
  type CreatorPlatformResult,
  type CreatorRuntimeState,
  type MaterialNote,
  type PlatformDraftSlotProps
} from '../../shared/creator-contract';
import { runFactCheck, validateXhsDraft } from '../../shared/fact-check';
import type {
  AdapterResult,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus,
  ProjectDocument
} from '../../shared/types';

export type DraftSection = 'xhs' | 'csdn' | 'facts' | 'ai';

interface DraftAgentPanelProps {
  section: DraftSection;
  project: ProjectDocument;
  creatorRuntime: CreatorRuntimeState;
  platformDraftSlots: Record<PlatformId, PlatformDraftSlotProps>;
  activePlatform: PlatformId;
  busyAction: string | null;
  lastFeedback: AdapterResult | { ok: boolean; message: string; manualSteps?: string[] } | null;
  pageStatuses: Record<PlatformId, PlatformPageStatus>;
  onSelectPlatform: (platform: PlatformId) => void;
  onUpdateDraft: (platform: PlatformId, draft: PlatformDraft) => void;
  onSaveLocal: (reason?: string) => void;
  onRestoreRevisionForPlatform: (revisionId: string, target: PlatformId | 'both') => void;
  onGenerateBoth: () => void;
  onRegenerateSingle: (platform: PlatformId, instruction: string) => void;
  onRewriteParagraph: (platform: PlatformId, paragraphIndex: number | null, instruction: string) => void;
  onRetryPlatform: (platform: PlatformId) => void;
  onCancelPlatform: (platform: PlatformId) => void;
  onAcceptCandidate: (platform: PlatformId) => void;
  onDismissCandidate: (platform: PlatformId) => void;
  onToggleNotePlatformBinding: (note: MaterialNote, platformId: PlatformId) => void;
  onFillPlatform: (platform: PlatformId) => void;
  onSavePlatformDraft: (platform: PlatformId) => void;
  onOpenPlatformDraftBox: (platform: PlatformId) => void;
  onOpenFreshEditor: (platform: PlatformId) => void;
  onVerifyReopened: (platform: PlatformId) => void;
  onMarkManualVerified: (platform: PlatformId) => void;
  onCopyText: (label: string, text: string) => void;
}

const QUICK_INSTRUCTIONS = [
  '精简表达，突出实测亮点',
  '保留全部版本号和限制说明',
  '补充实操命令与排错提示',
  '口语化改写，读起来更顺手'
];

function formatReviewBadge(
  result: CreatorPlatformResult | null,
  hasPendingCandidate: boolean
): { label: string; cls: string } {
  if (!result) {
    return { label: '尚未由 AI 生成', cls: 'is-muted' };
  }
  if (result.status === 'running' || result.status === 'pending') {
    return { label: 'AI 生成中…', cls: 'is-running' };
  }
  if (hasPendingCandidate || result.conflictWithManualEdit) {
    return { label: '有待确认候选（已保护手稿）', cls: 'is-warn' };
  }
  if (result.status === 'succeeded') {
    return { label: '已生成 · 待审阅确认', cls: 'is-ok' };
  }
  if (result.status === 'unchanged') {
    return { label: '本地规则未改动', cls: 'is-warn' };
  }
  if (result.status === 'failed') {
    return { label: '生成失败（原稿已保留）', cls: 'is-err' };
  }
  if (result.status === 'aborted') {
    return { label: '已取消', cls: 'is-muted' };
  }
  return { label: '迟到结果已忽略', cls: 'is-muted' };
}

export const DraftAgentPanel: React.FC<DraftAgentPanelProps> = ({
  section,
  project,
  creatorRuntime,
  platformDraftSlots,
  activePlatform,
  busyAction,
  lastFeedback,
  pageStatuses,
  onSelectPlatform,
  onUpdateDraft,
  onSaveLocal,
  onRestoreRevisionForPlatform,
  onGenerateBoth,
  onRegenerateSingle,
  onRewriteParagraph,
  onRetryPlatform,
  onCancelPlatform,
  onAcceptCandidate,
  onDismissCandidate,
  onToggleNotePlatformBinding,
  onFillPlatform,
  onSavePlatformDraft,
  onOpenPlatformDraftBox,
  onOpenFreshEditor,
  onVerifyReopened,
  onMarkManualVerified,
  onCopyText
}) => {
  const [topicInput, setTopicInput] = useState('');
  const [rewriteInstruction, setRewriteInstruction] = useState('');
  const [selectedParagraph, setSelectedParagraph] = useState<string>('all');
  const [revPlatformFilter, setRevPlatformFilter] = useState<'all' | PlatformId>('all');
  const [previewRevision, setPreviewRevision] = useState<{
    revisionId: string;
    platform: PlatformId;
  } | null>(null);

  const effectivePlatform: PlatformId =
    section === 'xhs' ? 'xhs' : section === 'csdn' ? 'csdn' : activePlatform;

  const slot = platformDraftSlots[effectivePlatform];
  const draft = slot.draft;
  const runResult = slot.runResult;
  const pendingCandidate = creatorRuntime.pendingCandidatesByPlatform[effectivePlatform] || null;
  const isPlatformRunning = runResult?.status === 'running' || runResult?.status === 'pending';

  const boundNotes = useMemo(
    () => (project.notes || []).filter((note) => note.boundPlatformIds.includes(effectivePlatform)),
    [project.notes, effectivePlatform]
  );

  const xhsValidation = useMemo(() => validateXhsDraft(project.drafts.xhs), [project.drafts.xhs]);
  const factReport = useMemo(
    () => runFactCheck(project.material.content, project.drafts.xhs, project.drafts.csdn),
    [project.material.content, project.drafts.xhs, project.drafts.csdn]
  );

  const paragraphs = useMemo(() => {
    const normalized = (draft.body || '').replace(/\r\n/g, '\n');
    const blocks = normalized
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (blocks.length > 1) return blocks;
    return normalized
      .split('\n')
      .map((p) => p.trim())
      .filter(Boolean);
  }, [draft.body]);

  const toggleImageBinding = (imageId: string) => {
    const exists = draft.imageIds.includes(imageId);
    const nextIds = exists
      ? draft.imageIds.filter((id) => id !== imageId)
      : [...draft.imageIds, imageId];
    onUpdateDraft(effectivePlatform, {
      ...draft,
      imageIds: nextIds,
      generatedBy: 'manual'
    });
  };

  const addTopic = () => {
    const clean = topicInput.replace(/[\r\n]+/g, '').replace(/^#+/, '').trim();
    if (!clean) return;
    if (draft.topics.includes(clean) || draft.topics.length >= 10) {
      setTopicInput('');
      return;
    }
    onUpdateDraft(effectivePlatform, {
      ...draft,
      topics: [...draft.topics, clean],
      generatedBy: 'manual'
    });
    setTopicInput('');
  };

  const removeTopic = (topic: string) => {
    onUpdateDraft(effectivePlatform, {
      ...draft,
      topics: draft.topics.filter((t) => t !== topic),
      generatedBy: 'manual'
    });
  };

  const handleRewriteSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const instr = rewriteInstruction.trim();
    if (!instr || busyAction || isPlatformRunning) return;
    if (selectedParagraph === 'regen') {
      onRegenerateSingle(effectivePlatform, instr);
    } else if (selectedParagraph === 'all') {
      onRewriteParagraph(effectivePlatform, null, instr);
    } else {
      const idx = Number(selectedParagraph);
      onRewriteParagraph(effectivePlatform, Number.isFinite(idx) ? idx : null, instr);
    }
  };

  const isXhs = effectivePlatform === 'xhs';
  const titleChars = Array.from(draft.title || '').length;
  const xhsTitleInvalid = isXhs && (titleChars > 20 || /[\r\n]/.test(draft.title || ''));
  const status = project.status;
  const pageStatus = pageStatuses[effectivePlatform];
  const canGenerate = project.material.content.trim().length >= 10 || (project.notes || []).length > 0;

  const feedbackBox = lastFeedback && (
    <div
      role="status"
      aria-live="polite"
      className={`notice-box ${lastFeedback.ok ? 'ok' : 'err'}`}
    >
      <div>{lastFeedback.message}</div>
      {lastFeedback.manualSteps && lastFeedback.manualSteps.length > 0 && (
        <ol style={{ margin: '6px 0 0 16px', padding: 0 }}>
          {lastFeedback.manualSteps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      )}
    </div>
  );

  if (section === 'facts') {
    const totalMissing = factReport.items.filter((item) => !item.inXhs || !item.inCsdn).length;
    const filteredRevisions = project.revisions.filter((rev) => {
      if (revPlatformFilter === 'all') return true;
      return rev.platform === 'both' || rev.platform === revPlatformFilter;
    });
    const activePreviewRev = previewRevision
      ? project.revisions.find((r) => r.id === previewRevision.revisionId) || null
      : null;

    return (
      <>
        <section className="panel-card subtle">
          <div className="panel-title-row">
            <h2 className="panel-title">本地版本与事实核对</h2>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={Boolean(busyAction)}
              onClick={() => onSaveLocal('手动保存本地版本')}
            >
              保存本地版本
            </button>
          </div>
          <p className="hint-text">
            最近保存：{status.localSavedAt || '尚未手动或自动落盘'}。支持按平台独立预览历史版本并恢复（恢复前自动保存当前稿）。
          </p>
        </section>

        <details className="disclosure" open>
          <summary>
            双平台事实保留核对（{totalMissing === 0 ? '全部命中' : `存在遗漏 ${totalMissing} 项`} / 共 {factReport.items.length} 项）
          </summary>
          {factReport.items.length === 0 ? (
            <p className="hint-text">素材中未检出明确版本号、命令行或限制句。</p>
          ) : (
            <div>
              {factReport.items.map((item, idx) => (
                <div key={`${item.kind}-${idx}`} className="fact-row">
                  <span title={item.value} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    [{item.kind === 'version' ? '版本' : item.kind === 'command' ? '命令' : '限制'}] {item.value}
                  </span>
                  <span className={`badge ${item.inXhs ? 'ok' : 'warn'}`}>红 {item.inXhs ? '✓' : '漏'}</span>
                  <span className={`badge ${item.inCsdn ? 'ok' : 'warn'}`}>C {item.inCsdn ? '✓' : '漏'}</span>
                </div>
              ))}
            </div>
          )}
        </details>

        <details className="disclosure" open>
          <summary>按平台版本历史（共 {project.revisions.length} 个快照）</summary>
          <div className="segment-group cols-3" role="group" aria-label="按平台筛选历史快照" style={{ marginBottom: 8 }}>
            {(['all', 'xhs', 'csdn'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                className={`segment-btn ${revPlatformFilter === tab ? 'active' : ''}`}
                onClick={() => setRevPlatformFilter(tab)}
              >
                {tab === 'all' ? '全部' : PLATFORM_DISPLAY_NAMES[tab]}
              </button>
            ))}
          </div>

          {activePreviewRev && previewRevision && (
            <div className="revision-preview-card" role="region" aria-label="版本预览">
              <div className="panel-title-row">
                <strong>
                  预览 {PLATFORM_DISPLAY_NAMES[previewRevision.platform]} · {activePreviewRev.createdAt}
                </strong>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => setPreviewRevision(null)}
                >
                  关闭预览
                </button>
              </div>
              {(() => {
                const snapDraft =
                  activePreviewRev.drafts?.[previewRevision.platform] ??
                  (previewRevision.platform === 'xhs'
                    ? activePreviewRev.xhs
                    : previewRevision.platform === 'csdn'
                      ? activePreviewRev.csdn
                      : activePreviewRev.xhs);
                return (
                  <div className="revision-preview-body">
                    <div className="hint-text">快照原因：{activePreviewRev.reason}</div>
                    <div>
                      <strong>标题：</strong>
                      <span>{snapDraft.title || '（空标题）'}</span>
                    </div>
                    <div className="hint-text">
                      来源：{snapDraft.modelLabel || snapDraft.generatedBy} · 话题 {snapDraft.topics.length} 个 · 配图 {snapDraft.imageIds.length} 张
                    </div>
                    <pre className="revision-preview-text">{snapDraft.body || '（空正文）'}</pre>
                    <div className="btn-row">
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        onClick={() => {
                          onRestoreRevisionForPlatform(activePreviewRev.id, previewRevision.platform);
                          setPreviewRevision(null);
                        }}
                      >
                        仅恢复 {PLATFORM_DISPLAY_NAMES[previewRevision.platform]}（先备份当前稿）
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {filteredRevisions.length === 0 ? (
            <p className="hint-text">生成初稿、改写或手动保存后，此处会保留历史快照以便按平台预览和回退。</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {filteredRevisions.slice(0, 12).map((rev) => (
                <div key={rev.id} className="revision-item-card">
                  <div className="revision-item-head">
                    <div>
                      <div style={{ fontWeight: 600 }}>{rev.reason}</div>
                      <div className="hint-text">
                        {rev.createdAt} · 范围：
                        {rev.platform === 'all'
                          ? '全平台'
                          : rev.platform === 'both'
                            ? '双平台'
                            : PLATFORM_DISPLAY_NAMES[rev.platform]}
                      </div>
                    </div>
                  </div>
                  <div className="btn-row" style={{ marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setPreviewRevision({ revisionId: rev.id, platform: 'xhs' })}
                    >
                      预览小红书
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setPreviewRevision({ revisionId: rev.id, platform: 'csdn' })}
                    >
                      预览 CSDN
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => onRestoreRevisionForPlatform(rev.id, 'xhs')}
                      title="恢复前会自动保存当前稿件为历史快照，仅替换小红书稿件"
                    >
                      仅恢复小红书
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => onRestoreRevisionForPlatform(rev.id, 'csdn')}
                      title="恢复前会自动保存当前稿件为历史快照，仅替换 CSDN 稿件"
                    >
                      仅恢复 CSDN
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => onRestoreRevisionForPlatform(rev.id, 'both')}
                      title="恢复前会自动保存当前双平台稿件为历史快照"
                    >
                      恢复双平台
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </details>

        {feedbackBox}
      </>
    );
  }

  if (section === 'ai') {
    return (
      <>
        <section className="panel-card subtle">
          <h2 className="panel-title">按已打开平台生成初稿</h2>
          <p className="hint-text">
            也可直接使用窗口底部正中「AI 创作面板 (Ctrl+J)」按需勾选单个或多个平台生成，结果仅回传至左侧审稿。
          </p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={Boolean(busyAction) || !canGenerate}
            onClick={onGenerateBoth}
            style={{ width: '100%', padding: '9px 12px' }}
          >
            {busyAction === 'agent' ? '正在生成初稿...' : '生成已打开平台初稿 →'}
          </button>
          {!canGenerate && (
            <p className="hint-text">请先在「发布说明」导入或新建至少一条素材，再生成稿件。</p>
          )}
        </section>

        <section className="panel-card">
          <div className="panel-title-row">
            <h3 className="panel-title">定向 Agent 改写（仅改 {isXhs ? '小红书' : 'CSDN'}）</h3>
          </div>

          <div className="segment-group" role="group" aria-label="选择要定向改写的目标平台">
            <button
              type="button"
              className={`segment-btn ${isXhs ? 'active' : ''}`}
              onClick={() => {
                onSelectPlatform('xhs');
                setSelectedParagraph('all');
              }}
            >
              <span className="platform-dot xhs" />
              小红书图文
            </button>
            <button
              type="button"
              className={`segment-btn ${!isXhs ? 'active' : ''}`}
              onClick={() => {
                onSelectPlatform('csdn');
                setSelectedParagraph('all');
              }}
            >
              <span className="platform-dot csdn" />
              CSDN 教程
            </button>
          </div>

          <form onSubmit={handleRewriteSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div className="field">
              <label htmlFor="rewrite-scope-select">改写范围</label>
              <GlassSelect
                id="rewrite-scope-select"
                ariaLabel="改写范围"
                value={selectedParagraph}
                options={[
                  { value: 'all', label: '改写当前平台整篇稿件' },
                  { value: 'regen', label: '按原素材重新生成当前平台' },
                  ...paragraphs.map((p, idx) => ({
                    value: String(idx),
                    label: `仅改第 ${idx + 1} 段：${p.slice(0, 22)}${p.length > 22 ? '…' : ''}`
                  }))
                ]}
                onChange={(nextValue) => setSelectedParagraph(nextValue)}
              />
            </div>

            <div className="chip-wrap">
              {QUICK_INSTRUCTIONS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="chip chip-action"
                  onClick={() => setRewriteInstruction(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>

            <div className="field">
              <label htmlFor="rewrite-instruction-input" className="visually-hidden">
                改稿指令
              </label>
              <textarea
                id="rewrite-instruction-input"
                className="textarea"
                rows={3}
                style={{ minHeight: 68 }}
                value={rewriteInstruction}
                placeholder="输入修改要求（Enter 提交，Shift+Enter 换行；已做中文输入法候选保护）..."
                onChange={(e) => setRewriteInstruction(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    handleRewriteSubmit();
                  }
                }}
              />
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={Boolean(busyAction) || isPlatformRunning || !rewriteInstruction.trim()}
            >
              {busyAction === 'agent' || isPlatformRunning
                ? 'Agent 改写中...'
                : `执行改写（仅改 ${isXhs ? '小红书' : 'CSDN'}）`}
            </button>
          </form>
        </section>

        {feedbackBox}
      </>
    );
  }

  const reviewBadge = formatReviewBadge(runResult, Boolean(pendingCandidate));

  return (
    <>
      {/* Per-Platform Reviewable Generation Status Card */}
      <section className="panel-card subtle review-status-card" aria-label="AI 审稿与生成状态">
        <div className="panel-title-row">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span className={`platform-dot ${effectivePlatform}`} />
            <h2 className="panel-title">{isXhs ? '小红书审稿状态' : 'CSDN 审稿状态'}</h2>
          </div>
          <span className={`creator-status-pill ${reviewBadge.cls}`}>{reviewBadge.label}</span>
        </div>

        {runResult && (
          <div className="hint-text" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <span>请求：{runResult.requestId}</span>
            <span>代次：#{runResult.platformEpoch}</span>
            {typeof runResult.latencyMs === 'number' && <span>耗时：{runResult.latencyMs}ms</span>}
          </div>
        )}

        {runResult?.notice && <div className="hint-text">{runResult.notice}</div>}
        {runResult?.error?.message && (
          <div className="field-error" role="alert">
            <span>{runResult.error.message}</span>
          </div>
        )}

        <div className="btn-row">
          {isPlatformRunning && (
            <button
              type="button"
              className="btn btn-xs btn-danger-outline"
              onClick={() => onCancelPlatform(effectivePlatform)}
            >
              取消本平台生成
            </button>
          )}
          {(runResult?.status === 'failed' || runResult?.status === 'aborted') && (
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => onRetryPlatform(effectivePlatform)}
            >
              仅重试 {PLATFORM_DISPLAY_NAMES[effectivePlatform]}
            </button>
          )}
        </div>

        {/* Manual-Edit Conflict Pending Candidate Card */}
        {pendingCandidate && (
          <div className="candidate-conflict-card" role="alert">
            <div className="panel-title-row">
              <strong>AI 候选稿已就绪（生成期间你编辑了手稿）</strong>
              <span className="badge warn">未覆盖当前手稿</span>
            </div>
            <div className="hint-text">
              候选标题：{pendingCandidate.draft.title || '（空标题）'}
            </div>
            <pre className="candidate-preview-snippet">
              {pendingCandidate.draft.body.slice(0, 260)}
              {pendingCandidate.draft.body.length > 260 ? '…' : ''}
            </pre>
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => onAcceptCandidate(effectivePlatform)}
              >
                采纳 AI 候选稿（先自动备份手稿）
              </button>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => onDismissCandidate(effectivePlatform)}
              >
                保留当前手稿
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Three-stage separated status dashboard */}
      <section className="panel-card subtle">
        <div className="panel-title-row">
          <h2 className="panel-title">三段状态追踪（全程停在草稿）</h2>
          <button
            type="button"
            className="btn btn-xs"
            disabled={Boolean(busyAction)}
            onClick={() => onSaveLocal('手动保存本地版本')}
          >
            保存本地版本
          </button>
        </div>

        <div className="stage-grid">
          <div className={`stage-item ${status.localSavedAt ? 'ok' : ''}`}>
            <span>① 已保存到稿窗</span>
            <strong>{status.localSavedAt ? status.localSavedAt.slice(5) : '未落盘'}</strong>
          </div>
          <div className={`stage-item ${status.xhsFilledAt || status.csdnFilledAt ? 'ok' : ''}`}>
            <span>② 已填入平台编辑页</span>
            <span>
              小红书:{status.xhsFilledAt ? status.xhsFilledAt.slice(11) : '未'} · CSDN:
              {status.csdnFilledAt ? status.csdnFilledAt.slice(11) : '未'}
            </span>
          </div>
          <div className={`stage-item ${status.xhsDraftVerifiedAt && status.csdnDraftVerifiedAt ? 'ok' : status.xhsDraftVerifiedAt || status.csdnDraftVerifiedAt ? 'warn' : ''}`}>
            <span>③ 已在平台草稿箱核对</span>
            <span>
              小红书:{status.xhsDraftVerifiedAt ? `${status.xhsDraftVerifiedAt.slice(11)}` : '未'} · CSDN:
              {status.csdnDraftVerifiedAt ? `${status.csdnDraftVerifiedAt.slice(11)}` : '未'}
            </span>
          </div>
        </div>
      </section>

      {/* Platform Draft Editor */}
      <section className="panel-card">
        <div className="panel-title-row">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span className={`platform-dot ${effectivePlatform}`} />
            <h3 className="panel-title">{isXhs ? '小红书图文' : 'CSDN 教程'}</h3>
          </div>
          <span className="badge">
            来源：{draft.generatedBy === 'llm' ? `大模型 · ${draft.modelLabel}` : draft.generatedBy === 'structured-local' ? '本地结构化生成器' : '手工修改'}
          </span>
        </div>

        {/* Title */}
        <div className="field">
          <div className="field-label-row">
            <label htmlFor="draft-title-input">{isXhs ? '小红书标题（单行 ≤20 字）' : 'CSDN 文章标题'}</label>
            <span
              className="hint-text"
              style={{ color: xhsTitleInvalid ? 'var(--status-err)' : undefined, fontWeight: xhsTitleInvalid ? 700 : 400 }}
            >
              {titleChars}
              {isXhs ? ' / 20 字' : ' 字'}
            </span>
          </div>
          <input
            id="draft-title-input"
            className={`input ${xhsTitleInvalid ? 'is-invalid' : ''}`}
            type="text"
            value={draft.title}
            aria-invalid={xhsTitleInvalid ? 'true' : 'false'}
            aria-describedby={xhsTitleInvalid ? 'xhs-title-error' : undefined}
            placeholder={isXhs ? '不超过 20 个字的单行标题' : '输入 CSDN 技术教程标题'}
            onChange={(e) =>
              onUpdateDraft(effectivePlatform, {
                ...draft,
                title: e.target.value,
                generatedBy: 'manual'
              })
            }
          />
          {xhsTitleInvalid && (
            <div id="xhs-title-error" className="field-error">
              <span role="img" aria-label="错误">!</span>
              <span>小红书标题须为单行且不超过 20 个字符（当前 {titleChars} 字），请精简后再填入。</span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="field">
          <div className="field-label-row">
            <label htmlFor="draft-body-input">{isXhs ? '小红书正文' : 'CSDN Markdown 正文'}</label>
            <span className="hint-text">
              {Array.from(draft.body || '').length} 字 · {paragraphs.length} 段
            </span>
          </div>
          <textarea
            id="draft-body-input"
            className={`textarea ${!isXhs ? 'mono' : ''}`}
            rows={8}
            value={draft.body}
            placeholder={isXhs ? '在此编辑小红书正文...' : '在此编辑 CSDN Markdown 正文...'}
            onChange={(e) =>
              onUpdateDraft(effectivePlatform, {
                ...draft,
                body: e.target.value,
                generatedBy: 'manual'
              })
            }
          />
        </div>

        {/* XHS Topics */}
        {isXhs && (
          <div className="field">
            <div className="field-label-row">
              <label htmlFor="topic-add-input">话题标签（{draft.topics.length} / 10）</label>
            </div>
            <div className="chip-wrap">
              {draft.topics.map((topic) => (
                <span key={topic} className="chip">
                  #{topic}
                  <button
                    type="button"
                    onClick={() => removeTopic(topic)}
                    aria-label={`删除话题 ${topic}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="btn-row" style={{ flexWrap: 'nowrap' }}>
              <input
                id="topic-add-input"
                className="input"
                type="text"
                value={topicInput}
                placeholder="输入话题名后按回车添加"
                onChange={(e) => setTopicInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    addTopic();
                  }
                }}
              />
              <button type="button" className="btn" onClick={addTopic}>
                添加
              </button>
            </div>
          </div>
        )}

        {/* Bound Material Notes for this platform */}
        <div className="field">
          <label>已绑定到本平台的素材便签（{boundNotes.length}）</label>
          {boundNotes.length === 0 ? (
            <p className="hint-text">
              暂无绑定便签。可将左栏素材便签拖到右侧{PLATFORM_DISPLAY_NAMES[effectivePlatform]}卡片，或在素材页点击绑定。
            </p>
          ) : (
            <div className="chip-wrap">
              {boundNotes.map((note) => (
                <span key={note.id} className="chip" title={note.id}>
                  {note.title}
                  {note.canvasPosition && ` (${note.canvasPosition.canvasX},${note.canvasPosition.canvasY})`}
                  <button
                    type="button"
                    aria-label={`取消绑定 ${note.title}`}
                    onClick={() => onToggleNotePlatformBinding(note, effectivePlatform)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Bound Images */}
        <div className="field">
          <label>
            绑定配图（已选 {draft.imageIds.length} / {project.material.images.length} 张）
          </label>
          {project.material.images.length === 0 ? (
            <p className="hint-text">尚未导入截图，可先到「配图素材」添加配图。</p>
          ) : (
            <div className="chip-wrap">
              {project.material.images.map((img, i) => {
                const checked = draft.imageIds.includes(img.id);
                return (
                  <label
                    key={img.id}
                    className="chip"
                    style={{
                      cursor: 'pointer',
                      borderColor: checked ? 'var(--accent-primary)' : undefined,
                      background: checked ? 'var(--bg-muted)' : undefined
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleImageBinding(img.id)}
                    />
                    <span>
                      {i + 1}. {img.name}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Explicit Platform Delivery (Stops strictly at Draft) */}
      <section className="panel-card">
        <div className="panel-title-row">
          <h3 className="panel-title">交付到右侧真实编辑页（停在草稿）</h3>
          <span className={`badge ${isXhs ? 'xhs' : 'csdn'}`}>
            {pageStatus.state === 'editor_ready'
              ? '编辑页就绪'
              : pageStatus.state === 'login_required'
                ? '需先登录'
                : pageStatus.state === 'draftbox'
                  ? '在草稿箱'
                  : '加载中'}
          </span>
        </div>

        <div className="btn-row">
          <button
            type="button"
            className={`btn ${isXhs ? 'btn-xhs' : 'btn-csdn'}`}
            disabled={Boolean(busyAction) || (isXhs && !xhsValidation.valid)}
            onClick={() => onFillPlatform(effectivePlatform)}
          >
            {busyAction === `fill-${effectivePlatform}` ? '填入中...' : `① 填入${isXhs ? '小红书' : 'CSDN'}编辑页`}
          </button>
          <button
            type="button"
            className="btn"
            disabled={Boolean(busyAction)}
            onClick={() => onSavePlatformDraft(effectivePlatform)}
          >
            {busyAction === `save-${effectivePlatform}` ? '存草稿中...' : '② 存为平台草稿'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={Boolean(busyAction)}
            onClick={() => onOpenPlatformDraftBox(effectivePlatform)}
          >
            ③ 打开草稿箱重开
          </button>
          <button
            type="button"
            className="btn"
            disabled={Boolean(busyAction)}
            onClick={() => onVerifyReopened(effectivePlatform)}
          >
            {busyAction === `verify-${effectivePlatform}` ? '核对中...' : '④ 核对重开页'}
          </button>
        </div>

        <div className="btn-row">
          <button type="button" className="btn btn-xs" onClick={() => onOpenFreshEditor(effectivePlatform)}>
            打开全新编辑页
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onCopyText('标题', draft.title)}>
            复制标题
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onCopyText('正文', draft.body)}>
            复制正文
          </button>
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => onMarkManualVerified(effectivePlatform)}
            title="当你已在右侧草稿箱重开并人工目视确认标题、正文与配图完整后点击"
          >
            人工标记已核对
          </button>
        </div>

        {/* Honest Storage Scope & Default UA Banner Disclosure for Xiaohongshu */}
        {isXhs && (
          <div className="notice-box warn">
            <strong>小红书草稿恢复范围明示：</strong>小红书图文草稿仅保存在当前本机浏览器配置（IndexedDB）中，换设备或清理数据后无法恢复；你的原始素材与稿窗草稿已独立保存在本机磁盘。
            {(pageStatus.bannerObserved || status.xhsBannerObserved) && (
              <div style={{ marginTop: 4 }}>
                <strong>默认客户端标识观察：</strong>已检测到平台停维提示横幅（保留默认标识未伪装），如遇发布页受限请保留本地稿件并按官方流程处理。
              </div>
            )}
          </div>
        )}

        {!isXhs && (
          <div className="notice-box">
            <strong>CSDN 草稿重开说明：</strong>点击「③ 打开草稿箱重开」后，在列表点对应草稿的「编辑」，稿窗会自动拦截同站链接并<strong>回到当前 CSDN 卡片内重开</strong>（不再弹独立窗口）；登录/微信授权弹窗仍走独立子窗。
          </div>
        )}

        {/* Live Feedback Region */}
        {feedbackBox}
      </section>
    </>
  );
};
