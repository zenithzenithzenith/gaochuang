import React, { useEffect, useRef, useState } from 'react';
import type {
  AdapterResult,
  AgentSettings,
  BootstrapInfo,
  DockState,
  DraftRevision,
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
  activePlatform: PlatformId;
  busyAction: string | null;
  lastFeedback: AdapterResult | { ok: boolean; message: string; manualSteps?: string[] } | null;
  pageStatuses: Record<PlatformId, PlatformPageStatus>;
  settings: AgentSettings;
  bootstrap: BootstrapInfo | null;
  perfMetrics: PerfMetricEvent[];
  settingsNotice: string;
  onUpdateMaterial: (next: ReleaseMaterial) => void;
  onImportNote: () => void;
  onImportImages: () => void;
  onLoadDemo: () => void;
  onGenerateBoth: () => void;
  onSelectPlatform: (platform: PlatformId) => void;
  onUpdateDraft: (platform: PlatformId, draft: PlatformDraft) => void;
  onSaveLocal: (reason?: string) => void;
  onRestoreRevision: (rev: DraftRevision) => void;
  onRegenerateSingle: (platform: PlatformId, instruction: string) => void;
  onRewriteParagraph: (platform: PlatformId, paragraphIndex: number | null, instruction: string) => void;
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

type DockVisualPhase =
  | 'hidden'
  | 'pill-enter'
  | 'pill'
  | 'pill-exit'
  | 'expanded-enter'
  | 'expanded'
  | 'expanded-exit';

const HOVER_LEAVE_DWELL_MS = 280;
const PILL_ENTER_MS = 260;
const EXPANDED_ENTER_MS = 240;
const EXIT_COLLAPSE_MS = 200;

export const FloatingToolDock: React.FC<FloatingToolDockProps> = ({
  dockState,
  activeTool,
  onChangeDockState,
  onSelectTool,
  project,
  activePlatform,
  busyAction,
  lastFeedback,
  pageStatuses,
  settings,
  bootstrap,
  perfMetrics,
  settingsNotice,
  onUpdateMaterial,
  onImportNote,
  onImportImages,
  onLoadDemo,
  onGenerateBoth,
  onSelectPlatform,
  onUpdateDraft,
  onSaveLocal,
  onRestoreRevision,
  onRegenerateSingle,
  onRewriteParagraph,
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
  const [phase, setPhase] = useState<DockVisualPhase>(dockState);
  const phaseRef = useRef<DockVisualPhase>(phase);
  phaseRef.current = phase;

  const prevDockStateRef = useRef<DockState>(dockState);
  const hideTimerRef = useRef<number | null>(null);
  const phaseTimerRef = useRef<number | null>(null);

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const clearPhaseTimer = () => {
    if (phaseTimerRef.current !== null) {
      window.clearTimeout(phaseTimerRef.current);
      phaseTimerRef.current = null;
    }
  };

  const startPhaseTransition = (nextPhase: DockVisualPhase, settlePhase: DockVisualPhase, durationMs: number) => {
    clearPhaseTimer();
    phaseRef.current = nextPhase;
    setPhase(nextPhase);
    phaseTimerRef.current = window.setTimeout(() => {
      phaseTimerRef.current = null;
      phaseRef.current = settlePhase;
      setPhase(settlePhase);
    }, durationMs);
  };

  useEffect(() => {
    return () => {
      clearHideTimer();
      clearPhaseTimer();
    };
  }, []);

  useEffect(() => {
    const prev = prevDockStateRef.current;
    prevDockStateRef.current = dockState;

    if (dockState === 'expanded') {
      clearHideTimer();
      if (phaseRef.current !== 'expanded' && phaseRef.current !== 'expanded-enter') {
        startPhaseTransition('expanded-enter', 'expanded', EXPANDED_ENTER_MS);
      }
      return;
    }

    if (dockState === 'pill') {
      if (phaseRef.current === 'pill-exit') {
        clearPhaseTimer();
        phaseRef.current = 'pill';
        setPhase('pill');
      } else if (phaseRef.current !== 'pill' && phaseRef.current !== 'pill-enter') {
        startPhaseTransition('pill-enter', 'pill', PILL_ENTER_MS);
      }
      return;
    }

    // dockState === 'hidden'
    clearHideTimer();
    if (prev === 'pill' && phaseRef.current !== 'pill-exit') {
      startPhaseTransition('pill-exit', 'hidden', EXIT_COLLAPSE_MS);
    } else if (prev === 'expanded' && phaseRef.current !== 'expanded-exit') {
      startPhaseTransition('expanded-exit', 'hidden', EXIT_COLLAPSE_MS);
    } else if (phaseRef.current !== 'pill-exit' && phaseRef.current !== 'expanded-exit') {
      clearPhaseTimer();
      phaseRef.current = 'hidden';
      setPhase('hidden');
    }
  }, [dockState]);

  const handlePointerEnter = () => {
    clearHideTimer();
    if (phaseRef.current === 'pill-exit') {
      clearPhaseTimer();
      phaseRef.current = 'pill';
      setPhase('pill');
      onChangeDockState('pill');
      return;
    }
    if (dockState === 'hidden' && phaseRef.current === 'hidden') {
      onChangeDockState('pill');
    }
  };

  const handlePointerLeave = () => {
    if (dockState !== 'pill' && phaseRef.current !== 'pill' && phaseRef.current !== 'pill-enter') return;
    clearHideTimer();
    // Linger briefly after mouse leaves before contracting back into the hidden bar
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      startPhaseTransition('pill-exit', 'hidden', EXIT_COLLAPSE_MS);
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
    startPhaseTransition('expanded-exit', 'hidden', EXIT_COLLAPSE_MS);
    onChangeDockState('hidden');
  };

  const currentToolDef = DOCK_TOOLS.find((t) => t.id === activeTool) || DOCK_TOOLS[0];
  const showHiddenHandle = phase === 'hidden';
  const showPill = phase === 'pill-enter' || phase === 'pill' || phase === 'pill-exit';
  const showExpanded = phase === 'expanded-enter' || phase === 'expanded' || phase === 'expanded-exit';

  return (
    <aside
      className={`tool-dock-surface state-${dockState}`}
      data-state={dockState}
      data-phase={phase}
      aria-label="稿窗悬浮工具栏"
      onMouseEnter={handlePointerEnter}
      onMouseLeave={handlePointerLeave}
    >
      {showHiddenHandle && (
        <div className="dock-hidden-hit" title="悬停展开工具栏">
          <span className="dock-hidden-pill" />
        </div>
      )}

      {showPill && (
        <div className={`dock-pill-shell${phase === 'pill-exit' ? ' is-exiting' : ''}`}>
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
                    style={{ animationDelay: `${index * 22}ms` }}
                    onClick={() => handleToolClick(tool.id)}
                  >
                    {renderToolIcon(tool.id)}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        </div>
      )}

      {showExpanded && (
        <div className={`dock-expanded-shell${phase === 'expanded-exit' ? ' is-exiting' : ''}`}>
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
            {(activeTool === 'note' || activeTool === 'images') && (
              <MaterialPanel
                section={activeTool}
                material={project.material}
                busy={Boolean(busyAction)}
                onUpdateMaterial={onUpdateMaterial}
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
                activePlatform={activePlatform}
                busyAction={busyAction}
                lastFeedback={lastFeedback}
                pageStatuses={pageStatuses}
                onSelectPlatform={onSelectPlatform}
                onUpdateDraft={onUpdateDraft}
                onSaveLocal={onSaveLocal}
                onRestoreRevision={onRestoreRevision}
                onGenerateBoth={onGenerateBoth}
                onRegenerateSingle={onRegenerateSingle}
                onRewriteParagraph={onRewriteParagraph}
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
    </aside>
  );
};
