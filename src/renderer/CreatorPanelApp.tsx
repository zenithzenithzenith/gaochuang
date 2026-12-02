import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  PROTOTYPE_TEST_NOTES,
  type CreatorPanelStatePayload,
  type FocusRestoreTarget,
  type NoteDropResult
} from '../shared/creator-prototype';
import type { AppMenuCommand, PlatformId } from '../shared/types';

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

export const CreatorPanelApp: React.FC = () => {
  const [panelState, setPanelState] = useState<CreatorPanelStatePayload>({
    open: false,
    bounds: { x: 0, y: 0, width: 220, height: 42, radius: 21, compact: false, dpiScale: 1 },
    windowBounds: { x: 0, y: 0, width: 1520, height: 940 },
    dpiScale: 1,
    lastFocusTarget: 'ui',
    restoredFocusTarget: null,
    openPlatforms: [
      { platform: 'xhs', displayName: '小红书', collapsed: false },
      { platform: 'csdn', displayName: 'CSDN', collapsed: false }
    ]
  });
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>(['xhs', 'csdn']);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([PROTOTYPE_TEST_NOTES[0].id]);
  const [promptText, setPromptText] = useState('');
  const [prototypeEcho, setPrototypeEcho] = useState<string | null>(null);
  const [lastDropBadge, setLastDropBadge] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);

  const focusPromptInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    });
  }, []);

  useEffect(() => {
    let active = true;

    async function init() {
      const [info, initialPanel] = await Promise.all([
        window.gaoChuangApi.getBootstrapInfo(),
        window.gaoChuangApi.getCreatorPanelState()
      ]);
      if (!active) return;
      document.documentElement.dataset.theme = info.theme;
      setPanelState(initialPanel);
      if (initialPanel.openPlatforms.length > 0) {
        setSelectedPlatforms(initialPanel.openPlatforms.map((p) => p.platform));
      }
    }

    void init();

    const offPanel = window.gaoChuangApi.onCreatorPanelStateChanged((next) => {
      setPanelState(next);
      setSelectedPlatforms((prev) => {
        const available = next.openPlatforms.map((p) => p.platform);
        const kept = prev.filter((id) => available.includes(id));
        return kept.length > 0 ? kept : available;
      });
      if (next.open) {
        focusPromptInput();
      }
    });

    const offFocusInput = window.gaoChuangApi.onCreatorPanelFocusInput(() => {
      focusPromptInput();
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
        setLastDropBadge(`已绑定测试便签 → ${res.output.platformId}`);
      } else {
        setLastDropBadge(`画布落点 (${res.output.canvasX}, ${res.output.canvasY})`);
      }
    });

    return () => {
      active = false;
      offPanel();
      offFocusInput();
      offMenu();
      offDrop();
    };
  }, [focusPromptInput]);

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

  const togglePlatform = (platform: PlatformId) => {
    setSelectedPlatforms((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform]
    );
  };

  const toggleNote = (noteId: string) => {
    setSelectedNoteIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : [...prev, noteId]
    );
  };

  const handlePrototypeSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const text = promptText.trim();
    if (!text) return;
    if (selectedPlatforms.length === 0) {
      setPrototypeEcho('请至少选择一个工作区已打开平台。');
      return;
    }
    const payloadPreview = JSON.stringify({
      instruction: text,
      materialIds: selectedNoteIds,
      platformIds: selectedPlatforms
    });
    setPrototypeEcho(`原型回显（不写官方页）：${payloadPreview}`);
  };

  const dpiPercent = Math.round((panelState.dpiScale || 1) * 100);
  const winW = Math.round(panelState.windowBounds.width || 0);
  const winH = Math.round(panelState.windowBounds.height || 0);

  if (!panelState.open) {
    return (
      <div className="creator-shell is-collapsed">
        <button
          ref={triggerBtnRef}
          type="button"
          className="creator-trigger-pill"
          aria-expanded="false"
          aria-controls="creator-upward-panel"
          onClick={() => window.gaoChuangApi.setCreatorPanelOpen(true, 'pill-click')}
          title="展开底部 AI 创作面板原型 (Ctrl+J)"
        >
          <span className="creator-spark-dot" aria-hidden="true">✦</span>
          <span className="creator-pill-label">AI 创作面板</span>
          <span className="creator-pill-meta">{selectedPlatforms.length} 平台</span>
        </button>
      </div>
    );
  }

  return (
    <div className={`creator-shell is-expanded ${panelState.bounds.compact ? 'is-compact' : ''}`}>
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
              AI 创作面板原型
            </h2>
            <span className="creator-env-chip" title="当前窗口逻辑尺寸与缩放比例">
              {dpiPercent}% DPI · {winW}×{winH}
            </span>
          </div>

          <div className="creator-panel-header-actions">
            <span className="creator-focus-chip" title="关闭面板后将自动把键盘焦点恢复到该视图">
              返回焦点：{formatFocusLabel(panelState.lastFocusTarget)}
            </span>
            <button
              type="button"
              className="creator-close-btn"
              aria-label="关闭 AI 创作面板并恢复焦点"
              title="关闭并恢复焦点 (Esc)"
              onClick={() => window.gaoChuangApi.setCreatorPanelOpen(false, 'close-button')}
            >
              关闭 · Esc
            </button>
          </div>
        </header>

        <div className="creator-panel-body">
          <div className="creator-row">
            <span className="creator-row-label">目标平台</span>
            <div className="creator-chip-row" role="group" aria-label="选择目标平台">
              {panelState.openPlatforms.map((item) => {
                const active = selectedPlatforms.includes(item.platform);
                return (
                  <button
                    key={item.platform}
                    type="button"
                    aria-pressed={active}
                    className={`creator-toggle-chip platform-${item.platform} ${active ? 'is-active' : ''}`}
                    onClick={() => togglePlatform(item.platform)}
                  >
                    <span className={`platform-dot ${item.platform}`} />
                    <span>{item.displayName}</span>
                    {item.collapsed && <span className="creator-subtag">已折叠</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="creator-row">
            <span className="creator-row-label">关联素材</span>
            <div className="creator-chip-row" role="group" aria-label="选择关联素材">
              {PROTOTYPE_TEST_NOTES.map((note) => {
                const active = selectedNoteIds.includes(note.id);
                return (
                  <button
                    key={note.id}
                    type="button"
                    aria-pressed={active}
                    className={`creator-toggle-chip ${active ? 'is-active' : ''}`}
                    onClick={() => toggleNote(note.id)}
                  >
                    <span>{note.title}</span>
                  </button>
                );
              })}
              {lastDropBadge && <span className="creator-drop-pill">{lastDropBadge}</span>}
            </div>
          </div>

          <form className="creator-input-form" onSubmit={handlePrototypeSubmit}>
            <label htmlFor="creator-prototype-input" className="visually-hidden">
              创作指令输入框
            </label>
            <textarea
              ref={textareaRef}
              id="creator-prototype-input"
              className="creator-textarea"
              rows={panelState.bounds.compact ? 2 : 3}
              value={promptText}
              placeholder="输入创作指令测试焦点、中文输入法与叠放交互（Enter 模拟提交，Shift+Enter 换行，Esc 关闭并恢复原卡片焦点）..."
              onChange={(e) => setPromptText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  handlePrototypeSubmit();
                }
              }}
            />

            <div className="creator-footer-bar">
              <span className="creator-footer-hint">
                非模态悬浮：打开时仍可拖动与缩放双卡，不向官方页写入内容
              </span>
              <div className="creator-footer-actions">
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => {
                    setPromptText('');
                    setPrototypeEcho(null);
                    textareaRef.current?.focus();
                  }}
                >
                  清空
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-xs"
                  disabled={!promptText.trim() || selectedPlatforms.length === 0}
                >
                  模拟提交（原型）
                </button>
              </div>
            </div>
          </form>

          {prototypeEcho && (
            <div className="creator-echo-box" role="status" aria-live="polite">
              {prototypeEcho}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
