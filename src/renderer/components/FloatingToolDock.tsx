import React, { useEffect, useRef, useState } from 'react';
import type { DockState } from '../../shared/types';

export type { DockState };
export type ToolId = 'note' | 'images' | 'xhs' | 'csdn' | 'facts' | 'settings' | 'ai';

interface ToolDef {
  id: ToolId;
  label: string;
  group: 1 | 2 | 3;
  isAi?: boolean;
}

export const DOCK_TOOLS: ToolDef[] = [
  { id: 'note', label: '编辑', group: 1 },
  { id: 'images', label: '素材', group: 1 },
  { id: 'settings', label: '模型配置', group: 3 },
  { id: 'ai', label: 'AI 创作', group: 3, isAi: true }
];

interface FloatingToolDockProps {
  dockState: DockState;
  activeTool: ToolId;
  onChangeDockState: (state: DockState) => void;
  onSelectTool: (tool: ToolId) => void;
  children: React.ReactNode;
}

function renderToolIcon(id: ToolId, location: 'pill' | 'expanded') {
  switch (id) {
    case 'note':
      // 文档类软件图标：蓝色页面 + 白色行线，贴近 Google Docs 的识别方式
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M5 2.5H11.6L15.5 6.4V16.2C15.5 16.8 15 17.3 14.4 17.3H5.6C5 17.3 4.5 16.8 4.5 16.2V3.6C4.5 3 5 2.5 5 2.5Z" fill="#4285F4" />
          <path d="M11.6 2.5V6.4H15.5" fill="#A8C7FA" />
          <path d="M7 9.6H13M7 12.1H13M7 14.6H11" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      );
    case 'images':
      // 照片类软件图标：四色花瓣，贴近 Google Photos 的多色风车
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
          <ellipse cx="10" cy="6.6" rx="3.3" ry="4.4" fill="#EA4335" />
          <ellipse cx="13.4" cy="10" rx="4.4" ry="3.3" fill="#FBBC04" />
          <ellipse cx="10" cy="13.4" rx="3.3" ry="4.4" fill="#34A853" />
          <ellipse cx="6.6" cy="10" rx="4.4" ry="3.3" fill="#4285F4" />
          <circle cx="10" cy="10" r="1.6" fill="#FFFFFF" />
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
    case 'settings':
      // 系统设置类图标：灰色圆角底 + 白色滑杆，贴近 Apple 系统设置
      return (
        <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
          <defs>
            <linearGradient id={`dock-settings-grad-${location}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#A9A9AE" />
              <stop offset="1" stopColor="#6E6E73" />
            </linearGradient>
          </defs>
          <rect x="2.5" y="2.5" width="15" height="15" rx="4" fill={`url(#dock-settings-grad-${location})`} />
          <path d="M6 7H14M6 13H14" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="8.6" cy="7" r="1.6" fill="#FFFFFF" />
          <circle cx="11.4" cy="13" r="1.6" fill="#FFFFFF" />
        </svg>
      );
    case 'ai':
      // Gemini 风格渐变星形
      return (
        <svg className="dock-ai-sparkle" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
          <defs>
            <linearGradient id={`dock-gemini-grad-${location}`} x1="2" y1="2" x2="18" y2="18" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#4285F4" />
              <stop offset="0.55" stopColor="#9B72CB" />
              <stop offset="1" stopColor="#D96570" />
            </linearGradient>
          </defs>
          <path
            d="M10 1.8C10.5 6.3 13.7 9.5 18.2 10C13.7 10.5 10.5 13.7 10 18.2C9.5 13.7 6.3 10.5 1.8 10C6.3 9.5 9.5 6.3 10 1.8Z"
            fill={`url(#dock-gemini-grad-${location})`}
          />
        </svg>
      );
  }
}

const TITLEBAR_HEIGHT = 36;
const DOCK_EXPANDED_WIDTH = 524;
const HOVER_LEAVE_DWELL_MS = 280;
const EXPANDED_MOUNT_DELAY_MS = 240;
const EXPANDED_DEFLATE_DELAY_MS = 120;
const EXPANDED_UNMOUNT_DELAY_MS = 560;

export const FloatingToolDock: React.FC<FloatingToolDockProps> = ({
  dockState,
  activeTool,
  onChangeDockState,
  onSelectTool,
  children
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
    // AI 创作只打开底部输入器并收起侧栏，避免两个弹窗同时出现
    onChangeDockState(toolId === 'ai' ? 'pill' : 'expanded');
  };

  const handleCollapseClick = () => {
    clearHideTimer();
    onChangeDockState('hidden');
  };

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
        : { left: 12, top: 6, width: DOCK_EXPANDED_WIDTH, height: expandedH, borderRadius: 16 };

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
                    {renderToolIcon(tool.id, 'pill')}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        </div>

        {panelMounted && (
          <div
            className={`dock-expanded-layer ${panelRevealed ? 'is-visible' : ''}`}
            style={{ width: DOCK_EXPANDED_WIDTH, height: expandedH }}
            aria-hidden={!panelRevealed}
          >
            <header className="dock-panel-header">
              <nav className="dock-quick-switcher" aria-label="切换创作模块">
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
                    {renderToolIcon(tool.id, 'expanded')}
                  </button>
                ))}
              </nav>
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
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </header>

            <div className="sidebar-scroll dock-panel-body">
              {children}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
