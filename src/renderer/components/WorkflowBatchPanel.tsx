import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CreatorRunSnapshot } from '../../shared/creator-contract';
import type { WorkflowWriteUpdate } from '../../shared/creator-prototype';
import {
  evaluateWorkflowBatchItem,
  listAddableLocalDraftCandidates,
  summarizeWorkflowBatchItems,
  type WorkflowBatchItemState,
  type WorkflowWriteSelectionItem,
  type WorkflowWriteSource
} from '../../shared/workflow-batch';
import type { PlatformId, PlatformPageStatus, ProjectDocument } from '../../shared/types';
import { PlatformBrandIcon } from './PlatformBrandIcon';
import { CollapsibleDrawer } from './CollapsibleDrawer';
import { isLocalGeneratedResult } from '../creator/production/model-experience';
import './workflow-batch-panel.css';

export interface WorkflowBatchPanelProps {
  workflow: CreatorRunSnapshot;
  project: ProjectDocument;
  activePlatform: PlatformId;
  pendingCandidates: Partial<Record<PlatformId, unknown>>;
  workflowWrites: Partial<Record<PlatformId, WorkflowWriteUpdate>>;
  pageStatuses: Partial<Record<PlatformId, PlatformPageStatus>>;
  writing: boolean;
  busy: boolean;
  readOnly: boolean;
  addedLocalPlatforms: PlatformId[];
  onAddLocalPlatform: (platform: PlatformId) => void;
  onRemoveLocalPlatform: (platform: PlatformId) => void;
  onSelectEditorPlatform: (platform: PlatformId) => void;
  onWriteSelected: (items: WorkflowWriteSelectionItem[]) => void;
  onRetrySinglePlatform: (platform: PlatformId) => void;
  onOpenPlatformCard: (platform: PlatformId) => void;
}

interface PopoverPos {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'top' | 'bottom';
}

export const WorkflowBatchPanel: React.FC<WorkflowBatchPanelProps> = ({
  workflow,
  project,
  activePlatform,
  pendingCandidates,
  workflowWrites,
  pageStatuses,
  writing,
  busy,
  readOnly,
  addedLocalPlatforms,
  onAddLocalPlatform,
  onRemoveLocalPlatform,
  onSelectEditorPlatform,
  onWriteSelected,
  onRetrySinglePlatform,
  onOpenPlatformCard
}) => {
  const workflowTargets = workflow.platformIds;
  const containsLocalPreview = workflowTargets.some(platform => isLocalGeneratedResult(workflow.results[platform]));

  const panelEntries = useMemo<Array<{ platformId: PlatformId; source: WorkflowWriteSource }>>(() => {
    const entries: Array<{ platformId: PlatformId; source: WorkflowWriteSource }> = workflowTargets.map(
      (platformId) => ({ platformId, source: 'workflow' })
    );
    for (const extraId of addedLocalPlatforms) {
      if (!workflowTargets.includes(extraId)) {
        entries.push({ platformId: extraId, source: 'local-draft' });
      }
    }
    return entries;
  }, [addedLocalPlatforms, workflowTargets]);

  const items = useMemo<WorkflowBatchItemState[]>(() => {
    return panelEntries.map(({ platformId, source }) =>
      evaluateWorkflowBatchItem({
        platformId,
        source,
        project,
        workflowRun: workflow,
        hasPendingCandidate: Boolean(pendingCandidates[platformId]),
        receipt: workflowWrites[platformId],
        isOpenPlatform: project.openPlatforms.includes(platformId),
        pageStatus: pageStatuses[platformId]
      })
    );
  }, [pageStatuses, panelEntries, pendingCandidates, project, workflow, workflowWrites]);

  const summary = useMemo(() => summarizeWorkflowBatchItems(items), [items]);
  const addableCandidates = useMemo(
    () => listAddableLocalDraftCandidates(project, panelEntries.map((entry) => entry.platformId)),
    [panelEntries, project]
  );

  // Batch selection state: defaults to workflow-succeeded writable platforms once run finishes.
  const [selectedSet, setSelectedSet] = useState<Set<PlatformId>>(() => new Set());
  const initializedRunRef = useRef<string | null>(null);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [refreshing, setRefreshing] = useState<PlatformId | null>(null);
  const [expandedIssueId, setExpandedIssueId] = useState<PlatformId | null>(null);

  // Reset default selection whenever a new workflow run finishes.
  useEffect(() => {
    const runKey = `${workflow.requestId}:${workflow.finishedAt ? 'done' : 'running'}`;
    if (!workflow.finishedAt) {
      initializedRunRef.current = runKey;
      setSelectedSet(new Set());
      setIssuesOpen(false);
      setExpandedIssueId(null);
      return;
    }
    if (initializedRunRef.current !== runKey) {
      initializedRunRef.current = runKey;
      const defaults = new Set<PlatformId>();
      for (const item of items) {
        if (item.defaultSelected && item.canSelectForWrite) {
          defaults.add(item.platformId);
        }
      }
      setSelectedSet(defaults);
      setIssuesOpen(false);
      setExpandedIssueId(null);
    }
  }, [items, workflow.finishedAt, workflow.requestId]);

  // Prune any platform that is no longer selectable (e.g. just became verified 'written' or removed).
  useEffect(() => {
    const selectable = new Set(summary.selectableIds);
    setSelectedSet((prev) => {
      let changed = false;
      const next = new Set<PlatformId>();
      for (const id of prev) {
        if (selectable.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [summary.selectableIds]);

  const selectedItems = useMemo(
    () => items.filter((item) => item.canSelectForWrite && selectedSet.has(item.platformId)),
    [items, selectedSet]
  );
  const needsAttentionItems = useMemo(() => items.filter((item) => item.needsAttention), [items]);

  const toggleSelect = (item: WorkflowBatchItemState) => {
    if (!item.canSelectForWrite) {
      onSelectEditorPlatform(item.platformId);
      return;
    }
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(item.platformId)) next.delete(item.platformId);
      else next.add(item.platformId);
      return next;
    });
  };

  const handleSelectAllWritable = () => {
    setSelectedSet(new Set(summary.selectableIds));
  };

  const handleSelectNeedsAttention = () => {
    setSelectedSet(new Set(summary.selectableNeedsAttentionIds));
  };

  const handleSubmitWrite = () => {
    if (selectedItems.length === 0 || writing || busy || readOnly || !workflow.finishedAt) return;
    const payload: WorkflowWriteSelectionItem[] = selectedItems.map((item) => ({
      platformId: item.platformId,
      source: item.source,
      draftKey: item.draftKey
    }));
    onWriteSelected(payload);
  };

  // [＋添加] popover state
  const addTriggerRef = useRef<HTMLButtonElement | null>(null);
  const addPopoverRef = useRef<HTMLDivElement | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addRendered, setAddRendered] = useState(false);
  const [addVisible, setAddVisible] = useState(false);
  const [addPos, setAddPos] = useState<PopoverPos>({
    top: 0,
    left: 12,
    width: 320,
    maxHeight: 320,
    placement: 'bottom'
  });
  const addTimersRef = useRef<{ close: number | null; raf: number | null }>({ close: null, raf: null });

  const clearAddTimers = () => {
    if (addTimersRef.current.close !== null) {
      window.clearTimeout(addTimersRef.current.close);
      addTimersRef.current.close = null;
    }
    if (addTimersRef.current.raf !== null) {
      window.cancelAnimationFrame(addTimersRef.current.raf);
      addTimersRef.current.raf = null;
    }
  };

  const computeAddPos = useCallback(() => {
    const trigger = addTriggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(vw - 16, 332);
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, vw - width - 8));
    const spaceBelow = vh - rect.bottom - 14;
    const spaceAbove = rect.top - 14;
    const flipUp = spaceBelow < 210 && spaceAbove > spaceBelow;
    if (flipUp) {
      setAddPos({
        bottom: Math.max(8, vh - rect.top + 8),
        left,
        width,
        maxHeight: Math.max(150, Math.min(340, spaceAbove)),
        placement: 'top'
      });
    } else {
      setAddPos({
        top: Math.max(8, rect.bottom + 8),
        left,
        width,
        maxHeight: Math.max(150, Math.min(340, spaceBelow)),
        placement: 'bottom'
      });
    }
  }, []);

  const closeAddPopover = useCallback(() => {
    setAddOpen(false);
    setAddVisible(false);
    clearAddTimers();
    addTimersRef.current.close = window.setTimeout(() => {
      addTimersRef.current.close = null;
      setAddRendered(false);
    }, 190);
  }, []);

  const openAddPopover = useCallback(() => {
    clearAddTimers();
    computeAddPos();
    setAddRendered(true);
    setAddOpen(true);
    addTimersRef.current.raf = window.requestAnimationFrame(() => {
      addTimersRef.current.raf = window.requestAnimationFrame(() => {
        addTimersRef.current.raf = null;
        setAddVisible(true);
      });
    });
  }, [computeAddPos]);

  useEffect(() => () => clearAddTimers(), []);

  useLayoutEffect(() => {
    if (addOpen) computeAddPos();
  }, [addOpen, addableCandidates.length, computeAddPos]);

  useEffect(() => {
    if (!addOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (addTriggerRef.current?.contains(target) || addPopoverRef.current?.contains(target)) return;
      closeAddPopover();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeAddPopover();
        addTriggerRef.current?.focus({ preventScroll: true });
      }
    };
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && addPopoverRef.current?.contains(target)) return;
      computeAddPos();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', computeAddPos);
    window.addEventListener('blur', closeAddPopover);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', computeAddPos);
      window.removeEventListener('blur', closeAddPopover);
    };
  }, [addOpen, closeAddPopover, computeAddPos]);

  const handleAddCandidate = (platformId: PlatformId, cardOpen: boolean) => {
    onAddLocalPlatform(platformId);
    if (cardOpen) {
      setSelectedSet((prev) => new Set(prev).add(platformId));
    }
    closeAddPopover();
  };

  const addableReady = addableCandidates.filter((c) => c.canAdd);
  const addableDisabled = addableCandidates.filter((c) => !c.canAdd);

  const addPopover = addRendered
    ? createPortal(
        <div
          ref={addPopoverRef}
          className={`wbp-add-popover ${addVisible ? 'is-open' : 'is-closing'} is-${addPos.placement}`}
          style={{
            top: addPos.top !== undefined ? `${addPos.top}px` : undefined,
            bottom: addPos.bottom !== undefined ? `${addPos.bottom}px` : undefined,
            left: `${addPos.left}px`,
            width: `${addPos.width}px`,
            maxHeight: `${addPos.maxHeight}px`
          }}
          role="dialog"
          aria-label="追加已有本地稿平台"
        >
          <header className="wbp-add-head">
            <strong>追加已有本地稿</strong>
            <span>直接使用当前项目草稿，不调用 AI</span>
          </header>

          <div className="wbp-add-list">
            {addableReady.length === 0 ? (
              <div className="wbp-add-empty">当前没有可追加的其他平台本地稿。</div>
            ) : (
              addableReady.map((candidate) => (
                <button
                  key={candidate.platformId}
                  type="button"
                  className="wbp-add-item"
                  onClick={() => handleAddCandidate(candidate.platformId, candidate.cardOpen)}
                >
                  <span className="wbp-add-item-icon">
                    <PlatformBrandIcon platform={candidate.platformId} />
                  </span>
                  <span className="wbp-add-item-copy">
                    <span className="wbp-add-item-top">
                      <strong>{candidate.displayName}</strong>
                      <span className={`wbp-add-pill ${candidate.cardOpen ? 'is-ready' : 'is-warn'}`}>
                        {candidate.cardOpen ? '编辑页已开' : '需先开卡片'}
                      </span>
                    </span>
                    <span className="wbp-add-item-title">{candidate.title}</span>
                    <span className="wbp-add-item-preview">{candidate.preview}</span>
                  </span>
                </button>
              ))
            )}

            {addableDisabled.length > 0 && (
              <div className="wbp-add-unavailable">
                <div className="wbp-add-unavailable-title">暂不可追加填入</div>
                {addableDisabled.map((candidate) => (
                  <div key={candidate.platformId} className="wbp-add-disabled-row">
                    <span className="wbp-mini-icon"><PlatformBrandIcon platform={candidate.platformId} /></span>
                    <span className="wbp-add-disabled-name">{candidate.displayName}</span>
                    <span className="wbp-add-disabled-reason">{candidate.reason}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>,
        document.body
      )
    : null;

  return (
    <section className="wbp-panel" aria-label="本次创作批量填入">
      <header className="wbp-header">
        <div className="wbp-header-title">
          <strong>{workflow.finishedAt ? '本次创作' : '正在创作'}</strong>
          <span className="wbp-safe-tag">只填不发</span>
          {containsLocalPreview && <span className="wbp-safe-tag wbp-preview-tag">含本地示例 · 非 AI 生成</span>}
        </div>
        <span
          className={`wbp-progress-count${summary.totalCount > 0 && summary.completedCount === summary.totalCount ? ' is-all-done' : ''}`}
          aria-live="polite"
        >
          已填入 {summary.completedCount} / {summary.totalCount}
        </span>
      </header>

      <div className="wbp-grid" role="list" aria-label="本次创作平台状态与选择">
        {items.map((item) => {
          const isSelected = item.canSelectForWrite && selectedSet.has(item.platformId);
          const isActiveEditor = activePlatform === item.platformId;
          const localPreview = item.source === 'workflow' && isLocalGeneratedResult(workflow.results[item.platformId]);
          const previewPending = localPreview && item.statusKey !== 'written';
          const dotTone = previewPending ? 'yellow' : item.workflowDotTone;
          const statusLabel = previewPending && item.statusKey === 'ready' ? '本地示例' : item.shortLabel;
          const statusTone =
            item.statusKey === 'written'
              ? 'is-ok'
              : item.statusKey === 'writing' || item.statusKey === 'compressing' || item.statusKey === 'queued'
                ? 'is-busy'
                : item.needsAttention || previewPending
                  ? 'is-warn'
                  : item.statusKey === 'needs_compress'
                    ? 'is-info'
                    : 'is-ready';

          return (
            <div
              key={item.platformId}
              role="listitem"
              className={`wbp-tile ${statusTone}${isSelected ? ' is-selected' : ''}${isActiveEditor ? ' is-viewing' : ''}${item.canSelectForWrite ? ' is-selectable' : ''}`}
            >
              <button
                type="button"
                className="wbp-tile-btn"
                title={`${item.displayName} · ${statusLabel}${previewPending && statusLabel !== '本地示例' ? ' · 本地示例' : ''}${item.reason ? `\n${item.reason}` : ''}\n${item.canSelectForWrite ? '点击勾选/取消本次批量填入；双击切到编辑区' : '点击切到该平台编辑区'}`}
                aria-pressed={item.canSelectForWrite ? isSelected : undefined}
                onClick={() => toggleSelect(item)}
                onDoubleClick={() => onSelectEditorPlatform(item.platformId)}
              >
                {/* Top-left source / workflow status indicator */}
                {dotTone ? (
                  <span
                    className={`wbp-wf-dot is-${dotTone}`}
                    aria-label={previewPending ? '本地示例，非 AI 生成' : dotTone === 'green' ? '本次目标正常' : '本次目标需处理'}
                  />
                ) : (
                  <span className="wbp-local-badge" title="追加的已有本地稿">
                    本地
                  </span>
                )}

                {/* Top-right selection checkbox indicator */}
                {item.canSelectForWrite ? (
                  <span className={`wbp-check-indicator${isSelected ? ' is-checked' : ''}`} aria-hidden="true">
                    {isSelected && (
                      <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                        <path
                          d="M2.5 6.3L5 8.8L9.6 3.5"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </span>
                ) : item.completed ? (
                  <span className="wbp-done-indicator" aria-hidden="true">
                    <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                      <path
                        d="M2.5 6.3L5 8.8L9.6 3.5"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                ) : null}

                <span className="wbp-logo-well">
                  <PlatformBrandIcon platform={item.platformId} />
                </span>

                <span className={`wbp-tile-status ${statusTone}`}>{statusLabel}</span>
              </button>

              {item.source === 'local-draft' && !writing && (
                <button
                  type="button"
                  className="wbp-tile-remove"
                  aria-label={`从本次填入移除 ${item.displayName}`}
                  title="移出本次批量列表（不删本地稿）"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemoveLocalPlatform(item.platformId);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          );
        })}

        {workflow.finishedAt && addableCandidates.length > 0 && (
          <div className="wbp-tile wbp-tile-add" role="listitem">
            <button
              ref={addTriggerRef}
              type="button"
              className={`wbp-tile-btn wbp-add-btn${addOpen ? ' is-open' : ''}`}
              aria-haspopup="dialog"
              aria-expanded={addOpen}
              disabled={writing}
              title="追加当前项目中已有本地稿的其他平台（无需重新调用 AI）"
              onClick={() => (addOpen ? closeAddPopover() : openAddPopover())}
            >
              <span className="wbp-add-plus" aria-hidden="true">
                +
              </span>
              <span className="wbp-tile-status">添加</span>
            </button>
          </div>
        )}
      </div>

      {workflow.finishedAt && (
        <>
          <div className="wbp-selection-bar">
            <div className="wbp-quick-filters">
              <button
                type="button"
                className="wbp-link-btn"
                disabled={writing || summary.selectableIds.length === 0}
                onClick={handleSelectAllWritable}
              >
                全选可填入
              </button>
              <button
                type="button"
                className="wbp-link-btn"
                disabled={writing || summary.selectableNeedsAttentionIds.length === 0}
                onClick={handleSelectNeedsAttention}
              >
                仅选需处理
              </button>
            </div>
            <span className="wbp-selected-count">已选择 {selectedItems.length} 个</span>
          </div>

          <button
            type="button"
            className="wbp-primary-btn"
            disabled={writing || busy || readOnly || selectedItems.length === 0}
            onClick={handleSubmitWrite}
          >
            {writing
              ? '正在填入所选编辑页…'
              : selectedItems.length > 0
                ? `填入所选编辑页（${selectedItems.length}）`
                : '填入所选编辑页'}
          </button>

          {needsAttentionItems.length > 0 && (
            <div className="wbp-issues-section">
              <button
                type="button"
                className={`wbp-issues-toggle${issuesOpen ? ' is-open' : ''}`}
                aria-expanded={issuesOpen}
                onClick={() => setIssuesOpen((v) => !v)}
              >
                <span className="wbp-issues-caret" aria-hidden="true">
                  ▸
                </span>
                <span>{needsAttentionItems.length} 个平台需要处理</span>
              </button>

              <CollapsibleDrawer open={issuesOpen}>
                <div className="wbp-issues-list">
                  {needsAttentionItems.map((item) => {
                    const isDetailOpen = expandedIssueId === item.platformId;
                    const hasMoreDetail = Boolean(item.detail && item.detail !== item.reason);
                    return (
                      <div key={item.platformId} className="wbp-issue-row">
                        <div
                          className="wbp-issue-main"
                          onClick={() => {
                            if (hasMoreDetail) {
                              setExpandedIssueId((cur) => (cur === item.platformId ? null : item.platformId));
                            } else {
                              onSelectEditorPlatform(item.platformId);
                            }
                          }}
                        >
                          <span className="wbp-issue-head">
                            <span className="wbp-mini-icon"><PlatformBrandIcon platform={item.platformId} /></span>
                            <strong>{item.displayName}</strong>
                            <span className="wbp-issue-tag">{item.shortLabel}</span>
                          </span>
                          <span className="wbp-issue-reason">
                            {item.reason}
                            {hasMoreDetail && (
                              <span className="wbp-issue-more">{isDetailOpen ? '收起' : '详情'}</span>
                            )}
                          </span>
                        </div>
                        <div className="wbp-issue-actions">
                          {item.actionKind === 'refresh-page' && (
                            <button type="button" className="wbp-mini-btn" disabled={writing || !!refreshing}
                              onClick={async () => {
                                setRefreshing(item.platformId);
                                try {
                                  await window.gaoChuangApi.refreshCreatorPlatformStatus(item.platformId);
                                } finally {
                                  setRefreshing(null);
                                }
                              }}>
                              {refreshing === item.platformId ? '检查中' : '复查页面'}
                            </button>
                          )}
                          {item.actionKind === 'retry-fill' && (
                            <button
                              type="button"
                              className="wbp-mini-btn is-primary"
                              disabled={writing || busy || readOnly}
                              onClick={() => onRetrySinglePlatform(item.platformId)}
                            >
                              单独重试
                            </button>
                          )}
                          {item.actionKind === 'open-card' && (
                            <button
                              type="button"
                              className="wbp-mini-btn"
                              disabled={writing}
                              onClick={() => onOpenPlatformCard(item.platformId)}
                            >
                              打开卡片
                            </button>
                          )}
                          {(item.actionKind === 'accept-candidate' || item.actionKind === 'review-draft') && (
                            <button
                              type="button"
                              className="wbp-mini-btn"
                              onClick={() => onSelectEditorPlatform(item.platformId)}
                            >
                              {item.actionKind === 'accept-candidate' ? '去采纳' : '查看'}
                            </button>
                          )}
                        </div>
                        {hasMoreDetail && (
                          <CollapsibleDrawer open={isDetailOpen} className="wbp-issue-detail-drawer">
                            <p className="wbp-issue-detail">{item.detail}</p>
                          </CollapsibleDrawer>
                        )}
                      </div>
                    );
                  })}
                </div>
              </CollapsibleDrawer>
            </div>
          )}
        </>
      )}
      {addPopover}
    </section>
  );
};
