import React, { useEffect, useRef, useState } from 'react';
import type {
  CreatorRuntimeState,
  MaterialNote,
  MaterialNoteKind,
  PlatformDraftSlotProps
} from '../../shared/creator-contract';
import type {
  AdapterResult,
  AgentSettings,
  BootstrapInfo,
  DockState,
  PerfMetricEvent,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus,
  ProjectDocument,
  ReleaseMaterial
} from '../../shared/types';
import { MaterialPanel } from './MaterialPanel';
import { DraftAgentPanel } from './DraftAgentPanel';
import { SettingsPanel } from './SettingsPanel';

export type { DockState };
export type ToolId = 'note' | 'images' | 'xhs' | 'csdn' | 'facts' | 'settings' | 'ai';

interface ToolDef {
  id: ToolId;
  label: string;
  group: 1 | 2 | 3;
  isAi?: boolean;
}

export const DOCK_TOOLS: ToolDef[] = [
  { id: 'note', label: '发布说明', group: 1 },
  { id: 'images', label: '配图素材', group: 1 },
  { id: 'xhs', label: '小红书图文', group: 2 },
  { id: 'csdn', label: 'CSDN 教程', group: 2 },
  { id: 'facts', label: '事实核对与版本', group: 2 },
  { id: 'settings', label: '模型与诊断', group: 3 },
  { id: 'ai', label: 'AI 创作助手', group: 3, isAi: true }
];

interface FloatingToolDockProps {
  dockState: DockState;
  activeTool: ToolId;
  onChangeDockState: (next: DockState) => void;
  onSelectTool: (tool: ToolId) => void;
  project: ProjectDocument;
  creatorRuntime: CreatorRuntimeState;
  platformDraftSlots: Record<PlatformId, PlatformDraftSlotProps>;
  migrationBanner: string | null;
  onDismissMigrationBanner: () => void;
  activePlatform: PlatformId;
  busyAction: string | null;
  lastFeedback: AdapterResult | { ok: boolean; message: string; manualSteps?: string[] } | null;
  pageStatuses: Record<PlatformId, PlatformPageStatus>;
  settings: AgentSettings;
  bootstrap: BootstrapInfo | null;
  perfMetrics: PerfMetricEvent[];
  settingsNotice: string;
  onUpdateMaterial: (next: ReleaseMaterial) => void;
  onCreateNote: (draft: { kind: MaterialNoteKind; title: string; content: string; url?: string }) => void;
  onDeleteNote: (noteId: string) => void;
  onClearNoteCanvasPosition: (noteId: string) => void;
  onToggleNotePlatformBinding: (note: MaterialNote, platformId: PlatformId) => void;
  onImportNote: () => void;
  onImportImages: () => void;
  onLoadDemo: () => void;
  onGenerateBoth: () => void;
  onSelectPlatform: (platform: PlatformId) => void;
  onUpdateDraft: (platform: PlatformId, draft: PlatformDraft) => void;
  onSaveLocal: (reason?: string) => void;
  onRestoreRevisionForPlatform: (revisionId: string, target: PlatformId | 'both') => void;
  onRegenerateSingle: (platform: PlatformId, instruction: string) => void;
  onRewriteParagraph: (platform: PlatformId, paragraphIndex: number | null, instruction: string) => void;
  onRetryPlatform: (platform: PlatformId) => void;
  onCancelPlatform: (platform: PlatformId) => void;
  onAcceptCandidate: (platform: PlatformId) => void;
  onDismissCandidate: (platform: PlatformId) => void;
  onFillPlatform: (platform: PlatformId) => void;
  onSavePlatformDraft: (platform: PlatformId) => void;
  onOpenPlatformDraftBox: (platform: PlatformId) => void;
  onOpenFreshEditor: (platform: PlatformId) => void;
  onVerifyReopened: (platform: PlatformId) => void;
  onMarkManualVerified: (platform: PlatformId) => void;
  onCopyText: (label: string, text: string) => void;
  onChangeSettings: (next: AgentSettings) => void;
  onSaveSettings: () => void;
  onOpenPath: (dirPath: string) => void;
  onProbeInputEcho: (platform: PlatformId) => void;
}

function renderToolIcon(id: ToolId) {
  switch (id) {
    case 'note':
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="4" y="2.75" width="12" height="14.5" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
          <path d="M7.2 7.2H12.8M7.2 10.2H12.8M7.2 13.2H10.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'images':
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="3" y="3.5" width="14" height="13" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="7.4" cy="7.8" r="1.3" fill="currentColor" />
          <path d="M4.2 14.5L8.2 10.6L11.2 13.4L13.5 11.3L16 14.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'xhs':
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M5.5 3.5H14.5C15.3 3.5 16 4.2 16 5V16.2L10 12.8L4 16.2V5C4 4.2 4.7 3.5 5.5 3.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <circle cx="10" cy="8.2" r="1.4" fill="var(--accent-xhs)" />
        </svg>
      );
    case 'csdn':
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="3" y="3.5" width="14" height="13" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
          <path d="M7.2 8.2L5.4 10L7.2 11.8M12.8 8.2L14.6 10L12.8 11.8M10.7 7.4L9.3 12.6" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'facts':
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M10 2.8L15.8 5.1V9.7C15.8 13.3 13.4 16.1 10 17.2C6.6 16.1 4.2 13.3 4.2 9.7V5.1L10 2.8Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M7.6 10.1L9.3 11.8L12.7 8.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'settings':
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M4 6.2H16M4 13.8H16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="7.5" cy="6.2" r="2" fill="var(--bg-surface)" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="12.5" cy="13.8" r="2" fill="var(--bg-surface)" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case 'ai':
      return (
        <svg className="dock-ai-sparkle" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M8.5 2.5L10.1 6.9L14.5 8.5L10.1 10.1L8.5 14.5L6.9 10.1L2.5 8.5L6.9 6.9L8.5 2.5Z"
            fill="currentColor"
          />
          <path
            d="M15.2 11.4L16 13.6L18.2 14.4L16 15.2L15.2 17.4L14.4 15.2L12.2 14.4L14.4 13.6L15.2 11.4Z"
            fill="currentColor"
            fillOpacity="0.88"
          />
        </svg>
      );
  }
}

const TITLEBAR_HEIGHT = 36;
const HOVER_LEAVE_DWELL_MS = 280;
const EXPANDED_MOUNT_DELAY_MS = 240;
const EXPANDED_DEFLATE_DELAY_MS = 120;
const EXPANDED_UNMOUNT_DELAY_MS = 560;

export const FloatingToolDock: React.FC<FloatingToolDockProps> = ({
  dockState,
  activeTool,
  onChangeDockState,
  onSelectTool,
  project,
  creatorRuntime,
  platformDraftSlots,
  migrationBanner,
  onDismissMigrationBanner,
  activePlatform,
  busyAction,
  lastFeedback,
  pageStatuses,
  settings,
  bootstrap,
  perfMetrics,
  settingsNotice,
  onUpdateMaterial,
  onCreateNote,
  onDeleteNote,
  onClearNoteCanvasPosition,
  onToggleNotePlatformBinding,
  onImportNote,
  onImportImages,
  onLoadDemo,
  onGenerateBoth,
  onSelectPlatform,
  onUpdateDraft,
  onSaveLocal,
  onRestoreRevisionForPlatform,
  onRegenerateSingle,
  onRewriteParagraph,
  onRetryPlatform,
  onCancelPlatform,
  onAcceptCandidate,
  onDismissCandidate,
  onFillPlatform,
  onSavePlatformDraft,
  onOpenPlatformDraftBox,
  onOpenFreshEditor,
  onVerifyReopened,
  onMarkManualVerified,
  onCopyText,
  onChangeSettings,
  onSaveSettings,
  onOpenPath,
  onProbeInputEcho
}) => {
  const surfaceRef = useRef<HTMLElement | null>(null);
  const [surfaceH, setSurfaceH] = useState<number>(() => Math.max(360, window.innerHeight));
  const [morphKind, setMorphKind] = useState<
    'none' | 'to-pill' | 'to-expanded' | 'pill-to-hidden' | 'expanded-to-hidden'
  >('none');
  const [visualState, setVisualState] = useState<DockState>(dockState);
  const [panelMounted, setPanelMounted] = useState<boolean>(dockState === 'expanded');
  const [panelRevealed, setPanelRevealed] = useState<boolean>(dockState === 'expanded');

  const prevDockStateRef = useRef<DockState>(dockState);
  const hideTimerRef = useRef<number | null>(null);
  const mountTimerRef = useRef<number | null>(null);
  const deflateTimerRef = useRef<number | null>(null);
  const unmountTimerRef = useRef<number | null>(null);
  const raf1Ref = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const clearTransitionTimers = () => {
    if (mountTimerRef.current !== null) {
      window.clearTimeout(mountTimerRef.current);
      mountTimerRef.current = null;
    }
    if (deflateTimerRef.current !== null) {
      window.clearTimeout(deflateTimerRef.current);
      deflateTimerRef.current = null;
    }
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
    if (raf1Ref.current !== null) {
      window.cancelAnimationFrame(raf1Ref.current);
      raf1Ref.current = null;
    }
    if (raf2Ref.current !== null) {
      window.cancelAnimationFrame(raf2Ref.current);
      raf2Ref.current = null;
    }
  };

  const clearTimers = () => {
    clearHideTimer();
    clearTransitionTimers();
  };

  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const syncHeight = () => {
      const h = el.clientHeight || window.innerHeight;
      if (h > 100) setSurfaceH(h);
    };
    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      clearTimers();
    };
  }, []);

  useEffect(() => {
    const prev = prevDockStateRef.current;
    prevDockStateRef.current = dockState;

    if (prev === dockState) return;

    clearTransitionTimers();

    if (dockState === 'expanded') {
      clearHideTimer();
      setMorphKind('to-expanded');
      setVisualState('expanded');
      setPanelMounted(false);
      setPanelRevealed(false);

      mountTimerRef.current = window.setTimeout(() => {
        mountTimerRef.current = null;
        setPanelMounted(true);
        raf1Ref.current = window.requestAnimationFrame(() => {
          raf1Ref.current = null;
          raf2Ref.current = window.requestAnimationFrame(() => {
            raf2Ref.current = null;
            setPanelRevealed(true);
          });
        });
      }, EXPANDED_MOUNT_DELAY_MS);
      return;
    }

    if (dockState === 'pill') {
      setPanelMounted(false);
      setPanelRevealed(false);
      setMorphKind('to-pill');
      setVisualState('pill');
      return;
    }

    // dockState === 'hidden'
    clearHideTimer();
    if (prev === 'expanded') {
      setPanelRevealed(false);
      deflateTimerRef.current = window.setTimeout(() => {
        deflateTimerRef.current = null;
        setMorphKind('expanded-to-hidden');
        setVisualState('hidden');
      }, EXPANDED_DEFLATE_DELAY_MS);
      unmountTimerRef.current = window.setTimeout(() => {
        unmountTimerRef.current = null;
        setPanelMounted(false);
      }, EXPANDED_UNMOUNT_DELAY_MS);
    } else {
      setMorphKind('pill-to-hidden');
      setVisualState('hidden');
      setPanelMounted(false);
      setPanelRevealed(false);
    }
  }, [dockState]);

  const handlePointerEnter = () => {
    clearHideTimer();
    if (dockState === 'hidden') {
      onChangeDockState('pill');
    }
  };

  const handlePointerLeave = () => {
    if (dockState !== 'pill') return;
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      onChangeDockState('hidden');
    }, HOVER_LEAVE_DWELL_MS);
  };

  const handleToolClick = (toolId: ToolId) => {
    clearHideTimer();
    onSelectTool(toolId);
    if (toolId === 'xhs') onSelectPlatform('xhs');
    if (toolId === 'csdn') onSelectPlatform('csdn');
    onChangeDockState('expanded');
  };

  const handleCollapseClick = () => {
    clearHideTimer();
    onChangeDockState('hidden');
  };

  const currentToolDef = DOCK_TOOLS.find((t) => t.id === activeTool) || DOCK_TOOLS[0];

  // Exact pixel geometry matching main/index.ts dockBackdropView so the single liquid droplet swells seamlessly in place
  const h = Math.max(360, surfaceH);
  const midLocalY = Math.round((h + TITLEBAR_HEIGHT) / 2) - TITLEBAR_HEIGHT;
  const hiddenTop = Math.max(8, midLocalY - 26);
  const pillH = Math.min(372, Math.max(280, h - 60));
  const pillTop = Math.max(8, Math.round(midLocalY - pillH / 2));
  const expandedH = Math.max(360, h - 18);

  const vesselStyle: React.CSSProperties =
    visualState === 'hidden'
      ? { left: 6, top: hiddenTop, width: 5, height: 52, borderRadius: 3 }
      : visualState === 'pill'
        ? { left: 14, top: pillTop, width: 52, height: pillH, borderRadius: 26 }
        : { left: 12, top: 6, width: 392, height: expandedH, borderRadius: 16 };

  return (
    <aside
      ref={surfaceRef}
      className={`tool-dock-surface state-${dockState}`}
      data-state={dockState}
      aria-label="稿窗悬浮工具栏"
    >
      {/* Hit halo around the 5x52 hidden droplet so hovering near the left bar swells it without hijacking the full edge */}
      {dockState === 'hidden' && (
        <div
          className="dock-hidden-hit-zone"
          style={{ top: Math.max(0, hiddenTop - 16), height: 84 }}
          title="悬停展开工具栏"
          onMouseEnter={handlePointerEnter}
        />
      )}

      {/* Continuous hover bridge while in pill state so moving from x=6 into x=14..66 never drops hover */}
      {dockState === 'pill' && (
        <div
          className="dock-pill-hover-zone"
          style={{ top: Math.max(0, pillTop - 10), height: pillH + 20 }}
          onMouseEnter={handlePointerEnter}
          onMouseLeave={handlePointerLeave}
        />
      )}

      {/* Single continuous liquid glass vessel: inflates seamlessly hidden -> pill -> expanded and deflates back */}
      <div
        className={`dock-vessel is-${visualState} morph-${morphKind}`}
        style={vesselStyle}
        onMouseEnter={handlePointerEnter}
        onMouseLeave={handlePointerLeave}
      >
        <div
          className={`dock-pill-layer ${visualState === 'pill' ? 'is-visible' : ''}`}
          style={{ height: pillH }}
          aria-hidden={visualState !== 'pill'}
        >
          <nav className="dock-pill-nav" aria-label="快捷工具胶囊">
            {DOCK_TOOLS.map((tool, index) => {
              const prevTool = index > 0 ? DOCK_TOOLS[index - 1] : null;
              const showDivider = prevTool && prevTool.group !== tool.group;
              const isSelected = activeTool === tool.id;
              return (
                <React.Fragment key={tool.id}>
                  {showDivider && <div className="dock-divider" role="separator" />}
                  <button
                    type="button"
                    className={`dock-tool-btn ${tool.isAi ? 'is-ai' : ''} ${isSelected ? 'is-active' : ''}`}
                    title={tool.label}
                    aria-label={tool.label}
                    tabIndex={visualState === 'pill' ? 0 : -1}
                    onClick={() => handleToolClick(tool.id)}
                  >
                    {renderToolIcon(tool.id)}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        </div>

        {panelMounted && (
          <div
            className={`dock-expanded-layer ${panelRevealed ? 'is-visible' : ''}`}
            style={{ width: 392, height: expandedH }}
            aria-hidden={!panelRevealed}
          >
            <header className="dock-panel-header">
              <div className="dock-panel-title-wrap">
                <span className="dock-panel-title">{currentToolDef.label}</span>
              </div>

              <div className="dock-quick-switcher" role="toolbar" aria-label="切换工具">
                {DOCK_TOOLS.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    className={`dock-mini-btn ${tool.isAi ? 'is-ai' : ''} ${activeTool === tool.id ? 'is-active' : ''}`}
                    title={tool.label}
                    aria-label={tool.label}
                    aria-pressed={activeTool === tool.id}
                    onClick={() => handleToolClick(tool.id)}
                  >
                    {renderToolIcon(tool.id)}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="dock-collapse-btn"
                title="收起左侧边栏 (Ctrl+B)"
                aria-label="收起左侧边栏"
                onClick={handleCollapseClick}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M10.5 3.5L6 8L10.5 12.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </header>

            <div className="sidebar-scroll dock-panel-body">
              {migrationBanner && (
                <div
                  className={`notice-box ${creatorRuntime.readOnlyFutureVersion ? 'err' : 'warn'}`}
                  role={creatorRuntime.readOnlyFutureVersion ? 'alert' : 'status'}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}
                >
                  <span>{migrationBanner}</span>
                  {!creatorRuntime.readOnlyFutureVersion && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={onDismissMigrationBanner}
                      aria-label="关闭迁移提示"
                    >
                      ×
                    </button>
                  )}
                </div>
              )}

              {(activeTool === 'note' || activeTool === 'images') && (
                <MaterialPanel
                  section={activeTool}
                  material={project.material}
                  notes={project.notes || []}
                  openPlatforms={creatorRuntime.openPlatforms}
                  busy={Boolean(busyAction)}
                  onUpdateMaterial={onUpdateMaterial}
                  onCreateNote={onCreateNote}
                  onDeleteNote={onDeleteNote}
                  onClearNoteCanvasPosition={onClearNoteCanvasPosition}
                  onToggleNotePlatformBinding={onToggleNotePlatformBinding}
                  onImportNote={onImportNote}
                  onImportImages={onImportImages}
                  onLoadDemo={onLoadDemo}
                  onGenerateBoth={onGenerateBoth}
                />
              )}

              {(activeTool === 'xhs' || activeTool === 'csdn' || activeTool === 'facts' || activeTool === 'ai') && (
                <DraftAgentPanel
                  section={activeTool}
                  project={project}
                  creatorRuntime={creatorRuntime}
                  platformDraftSlots={platformDraftSlots}
                  activePlatform={activePlatform}
                  busyAction={busyAction}
                  lastFeedback={lastFeedback}
                  pageStatuses={pageStatuses}
                  onSelectPlatform={onSelectPlatform}
                  onUpdateDraft={onUpdateDraft}
                  onSaveLocal={onSaveLocal}
                  onRestoreRevisionForPlatform={onRestoreRevisionForPlatform}
                  onGenerateBoth={onGenerateBoth}
                  onRegenerateSingle={onRegenerateSingle}
                  onRewriteParagraph={onRewriteParagraph}
                  onRetryPlatform={onRetryPlatform}
                  onCancelPlatform={onCancelPlatform}
                  onAcceptCandidate={onAcceptCandidate}
                  onDismissCandidate={onDismissCandidate}
                  onToggleNotePlatformBinding={onToggleNotePlatformBinding}
                  onFillPlatform={onFillPlatform}
                  onSavePlatformDraft={onSavePlatformDraft}
                  onOpenPlatformDraftBox={onOpenPlatformDraftBox}
                  onOpenFreshEditor={onOpenFreshEditor}
                  onVerifyReopened={onVerifyReopened}
                  onMarkManualVerified={onMarkManualVerified}
                  onCopyText={onCopyText}
                />
              )}

              {activeTool === 'settings' && (
                <SettingsPanel
                  settings={settings}
                  bootstrap={bootstrap}
                  perfMetrics={perfMetrics}
                  savedNotice={settingsNotice}
                  onChangeSettings={onChangeSettings}
                  onSaveSettings={onSaveSettings}
                  onOpenPath={onOpenPath}
                  onProbeInputEcho={onProbeInputEcho}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
