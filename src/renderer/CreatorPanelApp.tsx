import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PLATFORM_DISPLAY_NAMES,
  type CreatorComposerProps,
  type CreatorPlatformResult,
  type CreatorRunSnapshot,
  type CreatorRuntimeState,
  type MaterialNote,
  type MaterialNoteKind,
  type WorkspacePlatformCard
} from '../shared/creator-contract';
import type {
  CreatorPanelStatePayload,
  FocusRestoreTarget,
  NoteDropResult
} from '../shared/creator-prototype';
import type { AppMenuCommand, PlatformId, ProjectDocument } from '../shared/types';

function formatFocusLabel(target: FocusRestoreTarget | null | undefined): string {
  switch (target) {
    case 'xhs':
      return '小红书真实卡片';
    case 'csdn':
      return 'CSDN 真实卡片';
    case 'dock':
      return '左侧悬浮工具栏';
    case 'ui':
      return '工作区画布';
    default:
      return '工作区画布';
  }
}

function formatNoteKindLabel(kind: MaterialNoteKind): string {
  switch (kind) {
    case 'link':
      return '链接';
    case 'image':
      return '图片';
    case 'video':
      return '视频';
    case 'text':
    default:
      return '文本';
  }
}

function formatRunStatusBadge(result: CreatorPlatformResult): { label: string; cls: string } {
  if (result.status === 'running' || result.status === 'pending') {
    return { label: '生成中…', cls: 'is-running' };
  }
  if (result.status === 'succeeded') {
    if (result.conflictWithManualEdit) {
      return { label: '待确认候选（手稿冲突）', cls: 'is-warn' };
    }
    return { label: '已生成 · 待审稿', cls: 'is-ok' };
  }
  if (result.status === 'failed') {
    return { label: '生成失败', cls: 'is-err' };
  }
  if (result.status === 'aborted') {
    return { label: '已取消', cls: 'is-muted' };
  }
  return { label: '已忽略迟到结果', cls: 'is-muted' };
}

export interface DefaultCreatorComposerExtraProps {
  submitMessage: string | null;
  lastDropBadge: string | null;
  readOnlyFutureVersion: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  triggerBtnRef: React.RefObject<HTMLButtonElement | null>;
  onOpenPanel: () => void;
  onClearInstruction: () => void;
  onInspectPlatformInDock: (platformId: PlatformId) => void;
}

/**
 * [Codex Integration Hook]
 * Controlled presentational view consuming exact `CreatorComposerProps` from `src/shared/creator-contract.ts` §7.1.
 * When integrating OpenCode's production UI from `src/renderer/creator/`, replace this view while
 * keeping `CreatorPanelApp`'s IPC controller intact.
 */
const DefaultCreatorComposerView: React.FC<CreatorComposerProps & DefaultCreatorComposerExtraProps> = ({
  open,
  compact,
  dpiScale,
  windowBounds,
  lastFocusTarget,
  openPlatforms,
  selectedPlatformIds,
  availableNotes,
  selectedMaterialIds,
  instruction,
  activeRun,
  submitMessage,
  lastDropBadge,
  readOnlyFutureVersion,
  textareaRef,
  triggerBtnRef,
  onChangeInstruction,
  onTogglePlatform,
  onToggleMaterial,
  onSubmitRun,
  onCancelRun,
  onRetryPlatform,
  onClose,
  onOpenPanel,
  onClearInstruction,
  onInspectPlatformInDock
}) => {
  const dpiPercent = Math.round((dpiScale || 1) * 100);
  const winW = Math.round(windowBounds.width || 0);
  const winH = Math.round(windowBounds.height || 0);

  const runningPlatforms = useMemo(() => {
    if (!activeRun) return [] as PlatformId[];
    return activeRun.platformIds.filter((pid) => {
      const st = activeRun.results[pid]?.status;
      return st === 'pending' || st === 'running';
    });
  }, [activeRun]);

  const isAnyRunning = runningPlatforms.length > 0;
  const canSubmit =
    selectedPlatformIds.length > 0 &&
    (instruction.trim().length > 0 || selectedMaterialIds.length > 0 || availableNotes.length > 0);

  if (!open) {
    return (
      <div className="creator-shell is-collapsed">
        <button
          ref={triggerBtnRef}
          type="button"
          className="creator-trigger-pill"
          aria-expanded="false"
          aria-controls="creator-upward-panel"
          onClick={onOpenPanel}
          title="展开底部 AI 创作面板 (Ctrl+J)"
        >
          <span className="creator-spark-dot" aria-hidden="true">✦</span>
          <span className="creator-pill-label">AI 创作面板</span>
          <span className="creator-pill-meta">
            {isAnyRunning ? `生成中 (${runningPlatforms.length})` : `${selectedPlatformIds.length} 平台`}
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className={`creator-shell is-expanded ${compact ? 'is-compact' : ''}`}>
      <section
        id="creator-upward-panel"
        className="creator-panel"
        role="dialog"
        aria-modal="false"
        aria-labelledby="creator-panel-heading"
      >
        <header className="creator-panel-header">
          <div className="creator-panel-title-group">
            <span className="creator-spark-dot" aria-hidden="true">✦</span>
            <h2 id="creator-panel-heading" className="creator-panel-title">
              AI 创作控制台
            </h2>
            <span className="creator-env-chip" title="当前窗口逻辑尺寸与缩放比例">
              {dpiPercent}% DPI · {winW}×{winH}
            </span>
          </div>

          <div className="creator-panel-header-actions">
            <span className="creator-focus-chip" title="关闭面板后将自动把键盘焦点恢复到该视图">
              返回焦点：{formatFocusLabel(lastFocusTarget)}
            </span>
            <button
              type="button"
              className="creator-close-btn"
              aria-label="关闭 AI 创作面板并恢复焦点"
              title="关闭并恢复焦点 (Esc)"
              onClick={() => onClose('close-button')}
            >
              关闭 · Esc
            </button>
          </div>
        </header>

        <div className="creator-panel-body">
          {readOnlyFutureVersion && (
            <div className="creator-echo-box is-warn" role="alert">
              当前存档为更高版本（只读保护态）：生成结果仅保留在内存中，不会覆写原磁盘文件。
            </div>
          )}

          <div className="creator-row">
            <span className="creator-row-label">目标平台</span>
            <div className="creator-chip-row" role="group" aria-label="选择目标平台（仅生成所选平台）">
              {openPlatforms.length === 0 ? (
                <span className="creator-subtag">工作区暂无已打开平台卡片</span>
              ) : (
                openPlatforms.map((item) => {
                  const active = selectedPlatformIds.includes(item.platform);
                  return (
                    <button
                      key={item.platform}
                      type="button"
                      aria-pressed={active}
                      className={`creator-toggle-chip platform-${item.platform} ${active ? 'is-active' : ''}`}
                      onClick={() => onTogglePlatform(item.platform)}
                    >
                      <span className={`platform-dot ${item.platform}`} />
                      <span>{item.displayName}</span>
                      {item.collapsed && <span className="creator-subtag">已折叠</span>}
                      {!item.collapsed && !item.visible && <span className="creator-subtag">视野外</span>}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="creator-row">
            <span className="creator-row-label">关联素材</span>
            <div className="creator-chip-row" role="group" aria-label="选择本次创作引用的真实素材便签">
              {availableNotes.length === 0 ? (
                <span className="creator-subtag">暂无素材便签（可直接输入指令，或从左栏导入/新建）</span>
              ) : (
                availableNotes.map((note) => {
                  const active = selectedMaterialIds.includes(note.id);
                  return (
                    <button
                      key={note.id}
                      type="button"
                      aria-pressed={active}
                      className={`creator-toggle-chip ${active ? 'is-active' : ''}`}
                      title={`${note.title}（${formatNoteKindLabel(note.kind)}）`}
                      onClick={() => onToggleMaterial(note.id)}
                    >
                      <span className="creator-subtag">{formatNoteKindLabel(note.kind)}</span>
                      <span>{note.title}</span>
                      {note.boundPlatformIds.length > 0 && (
                        <span className="creator-subtag">
                          绑定:{note.boundPlatformIds.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('/')}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
              {lastDropBadge && <span className="creator-drop-pill">{lastDropBadge}</span>}
            </div>
          </div>

          <form
            className="creator-input-form"
            onSubmit={(e) => {
              e.preventDefault();
              onSubmitRun();
            }}
          >
            <label htmlFor="creator-prototype-input" className="visually-hidden">
              创作指令输入框
            </label>
            <textarea
              ref={textareaRef}
              id="creator-prototype-input"
              name="creatorInstruction"
              className="creator-textarea"
              rows={compact ? 2 : 3}
              value={instruction}
              placeholder="输入创作指令，只生成所选平台并回传到左侧审稿（Enter 提交，Shift+Enter 换行，Esc 关闭并恢复原焦点）..."
              onChange={(e) => onChangeInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (canSubmit) {
                    onSubmitRun();
                  }
                }
              }}
            />

            <div className="creator-footer-bar">
              <span className="creator-footer-hint">
                仅生成所选平台至左侧审稿，绝不自动写入官方网页或触发发布
              </span>
              <div className="creator-footer-actions">
                {isAnyRunning && (
                  <button
                    type="button"
                    className="btn btn-xs btn-danger-outline"
                    onClick={() => onCancelRun()}
                  >
                    取消全部
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={onClearInstruction}
                >
                  清空
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-xs"
                  disabled={!canSubmit}
                >
                  {isAnyRunning
                    ? '重新生成所选平台'
                    : `生成所选平台（${selectedPlatformIds.length}）`}
                </button>
              </div>
            </div>
          </form>

          {activeRun && (
            <div className="creator-run-status-list" role="status" aria-live="polite">
              {activeRun.platformIds.map((pid) => {
                const res = activeRun.results[pid];
                if (!res) return null;
                const badge = formatRunStatusBadge(res);
                return (
                  <div key={`${activeRun.requestId}-${pid}`} className="creator-run-row">
                    <div className="creator-run-row-main">
                      <span className={`platform-dot ${pid}`} />
                      <strong>{PLATFORM_DISPLAY_NAMES[pid]}</strong>
                      <span className={`creator-status-pill ${badge.cls}`}>{badge.label}</span>
                      <span className="creator-run-meta">代次 #{res.platformEpoch}</span>
                      {res.error?.message && (
                        <span className="creator-run-error">{res.error.message}</span>
                      )}
                    </div>
                    <div className="creator-run-row-actions">
                      {(res.status === 'running' || res.status === 'pending') && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => onCancelRun(pid)}
                        >
                          取消
                        </button>
                      )}
                      {(res.status === 'failed' || res.status === 'aborted') && (
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => onRetryPlatform(pid)}
                        >
                          重试
                        </button>
                      )}
                      {res.status === 'succeeded' && (
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          onClick={() => onInspectPlatformInDock(pid)}
                        >
                          去左侧审稿
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {submitMessage && (
            <div className="creator-echo-box" role="status" aria-live="polite">
              {submitMessage}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

export const CreatorPanelApp: React.FC = () => {
  const [panelState, setPanelState] = useState<CreatorPanelStatePayload>({
    open: false,
    bounds: { x: 0, y: 0, width: 220, height: 42, radius: 21, compact: false, dpiScale: 1 },
    windowBounds: { x: 0, y: 0, width: 1520, height: 940 },
    dpiScale: 1,
    lastFocusTarget: 'ui',
    restoredFocusTarget: null,
    openPlatforms: [
      {
        platform: 'xhs',
        displayName: '小红书',
        collapsed: false,
        visible: true,
        zOrder: 11,
        bounds: { x: 24, y: 44, width: 660, height: 780 },
        pageState: 'loading'
      },
      {
        platform: 'csdn',
        displayName: 'CSDN',
        collapsed: false,
        visible: true,
        zOrder: 12,
        bounds: { x: 706, y: 44, width: 660, height: 780 },
        pageState: 'loading'
      }
    ]
  });
  const [notes, setNotes] = useState<MaterialNote[]>([]);
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>(['xhs', 'csdn']);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [promptText, setPromptText] = useState('');
  const [activeRun, setActiveRun] = useState<CreatorRunSnapshot | null>(null);
  const [readOnlyFutureVersion, setReadOnlyFutureVersion] = useState(false);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const [lastDropBadge, setLastDropBadge] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const userTouchedPlatformSelectionRef = useRef(false);

  const focusPromptInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    });
  }, []);

  const syncOpenPlatformSelection = useCallback((openPlatforms: WorkspacePlatformCard[]) => {
    const available = openPlatforms.map((p) => p.platform);
    setSelectedPlatforms((prev) => {
      const kept = prev.filter((id) => available.includes(id));
      if (userTouchedPlatformSelectionRef.current) {
        return kept;
      }
      return kept.length > 0 ? kept : available;
    });
  }, []);

  useEffect(() => {
    let active = true;

    async function init() {
      const [info, initialPanel, loadedProject, runtime] = await Promise.all([
        window.gaoChuangApi.getBootstrapInfo(),
        window.gaoChuangApi.getCreatorPanelState(),
        window.gaoChuangApi.loadProject(),
        window.gaoChuangApi.getCreatorRuntimeState()
      ]);
      if (!active) return;
      document.documentElement.dataset.theme = info.theme;
      setPanelState(initialPanel);
      syncOpenPlatformSelection(initialPanel.openPlatforms);
      setNotes(loadedProject.notes || []);
      setActiveRun(runtime.activeRun);
      setReadOnlyFutureVersion(runtime.readOnlyFutureVersion);
    }

    void init();

    const offPanel = window.gaoChuangApi.onCreatorPanelStateChanged((next) => {
      setPanelState(next);
      syncOpenPlatformSelection(next.openPlatforms);
      if (next.open) {
        focusPromptInput();
      }
    });

    const offFocusInput = window.gaoChuangApi.onCreatorPanelFocusInput(() => {
      focusPromptInput();
    });

    const offProject = window.gaoChuangApi.onProjectUpdated((proj: ProjectDocument) => {
      const nextNotes = proj.notes || [];
      setNotes(nextNotes);
      const validIds = new Set(nextNotes.map((n) => n.id));
      setSelectedNoteIds((prev) => prev.filter((id) => validIds.has(id)));
    });

    const offRuntime = window.gaoChuangApi.onCreatorRuntimeStateChanged((state: CreatorRuntimeState) => {
      setActiveRun(state.activeRun);
      setReadOnlyFutureVersion(state.readOnlyFutureVersion);
    });

    const offMenu = window.gaoChuangApi.onMenuCommand((cmd: AppMenuCommand) => {
      if (cmd === 'theme-light') {
        document.documentElement.dataset.theme = 'light';
      } else if (cmd === 'theme-dark') {
        document.documentElement.dataset.theme = 'dark';
      }
    });

    const offDrop = window.gaoChuangApi.onNoteDropped((res: NoteDropResult) => {
      if (res.kind === 'platform-card') {
        setLastDropBadge(`已绑定便签 → ${PLATFORM_DISPLAY_NAMES[res.output.platformId]}`);
      } else {
        setLastDropBadge(`画布落点 (${res.output.canvasX}, ${res.output.canvasY})`);
      }
    });

    return () => {
      active = false;
      offPanel();
      offFocusInput();
      offProject();
      offRuntime();
      offMenu();
      offDrop();
    };
  }, [focusPromptInput, syncOpenPlatformSelection]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && panelState.open) {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        window.gaoChuangApi.setCreatorPanelOpen(false, 'escape');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [panelState.open]);

  const handleTogglePlatform = useCallback((platform: PlatformId) => {
    userTouchedPlatformSelectionRef.current = true;
    setSelectedPlatforms((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform]
    );
  }, []);

  const handleToggleMaterial = useCallback((noteId: string) => {
    setSelectedNoteIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : [...prev, noteId]
    );
  }, []);

  const handleSubmitRun = useCallback(async () => {
    if (selectedPlatforms.length === 0) {
      setSubmitMessage('请至少选择一个工作区已打开平台。');
      return;
    }
    const text = promptText.trim();
    if (!text && selectedNoteIds.length === 0 && notes.length === 0) {
      setSubmitMessage('请输入创作指令，或先在左栏导入/新建素材便签。');
      return;
    }

    setSubmitMessage(null);
    const res = await window.gaoChuangApi.runCreator({
      instruction: text,
      materialIds: selectedNoteIds,
      platformIds: selectedPlatforms
    });
    if (!res.accepted) {
      setSubmitMessage(res.message || `提交被拒绝（${res.rejectedReason || 'INVALID_REQUEST'}）`);
      return;
    }
    if (res.snapshot) {
      setActiveRun(res.snapshot);
    }
    const targetNames = selectedPlatforms.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、');
    setSubmitMessage(`已向 ${targetNames} 派发生成任务（${res.requestId}），未选平台与官方网页均不受影响。`);
  }, [notes.length, promptText, selectedNoteIds, selectedPlatforms]);

  const handleCancelRun = useCallback(async (platformId?: PlatformId) => {
    await window.gaoChuangApi.cancelCreatorRun({
      ...(activeRun?.requestId ? { requestId: activeRun.requestId } : {}),
      ...(platformId ? { platformIds: [platformId] } : {})
    });
  }, [activeRun?.requestId]);

  const handleRetryPlatform = useCallback(async (platformId: PlatformId) => {
    const res = await window.gaoChuangApi.retryCreatorPlatform({
      platformId,
      ...(activeRun?.requestId ? { requestId: activeRun.requestId } : {})
    });
    if (!res.accepted) {
      setSubmitMessage(res.message || `重试 ${PLATFORM_DISPLAY_NAMES[platformId]} 失败。`);
    } else if (res.snapshot) {
      setActiveRun(res.snapshot);
      setSubmitMessage(`已单独重试 ${PLATFORM_DISPLAY_NAMES[platformId]}（${res.requestId}）。`);
    }
  }, [activeRun?.requestId]);

  const composerProps: CreatorComposerProps = {
    open: panelState.open,
    compact: panelState.bounds.compact,
    dpiScale: panelState.dpiScale,
    windowBounds: {
      width: panelState.windowBounds.width,
      height: panelState.windowBounds.height
    },
    lastFocusTarget: panelState.lastFocusTarget,
    openPlatforms: panelState.openPlatforms,
    selectedPlatformIds: selectedPlatforms,
    availableNotes: notes,
    selectedMaterialIds: selectedNoteIds,
    instruction: promptText,
    activeRun,
    onChangeInstruction: setPromptText,
    onTogglePlatform: handleTogglePlatform,
    onToggleMaterial: handleToggleMaterial,
    onSubmitRun: () => void handleSubmitRun(),
    onCancelRun: (pid) => void handleCancelRun(pid),
    onRetryPlatform: (pid) => void handleRetryPlatform(pid),
    onClose: (reason) => window.gaoChuangApi.setCreatorPanelOpen(false, reason)
  };

  return (
    <DefaultCreatorComposerView
      {...composerProps}
      submitMessage={submitMessage}
      lastDropBadge={lastDropBadge}
      readOnlyFutureVersion={readOnlyFutureVersion}
      textareaRef={textareaRef}
      triggerBtnRef={triggerBtnRef}
      onOpenPanel={() => window.gaoChuangApi.setCreatorPanelOpen(true, 'pill-click')}
      onClearInstruction={() => {
        setPromptText('');
        setSubmitMessage(null);
        textareaRef.current?.focus();
      }}
      onInspectPlatformInDock={(platformId) => {
        window.gaoChuangApi.openDockForPlatformReview(platformId);
      }}
    />
  );
};
