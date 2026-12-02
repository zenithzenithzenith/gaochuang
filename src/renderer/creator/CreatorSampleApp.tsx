import { useEffect, useMemo, useRef, useState } from 'react';
import { PLATFORM_CATALOG, SAMPLE_EDITS, SCENARIOS, STICKY_NOTES } from './sample-data';
import { CreatorIcon } from './Icon';
import type { IconName } from './Icon';
import { WorkspaceSample } from './WorkspaceSample';
import { EditorSample } from './EditorSample';
import { AiComposerSample } from './AiComposerSample';
import { ModelConnectionsSample } from './ModelConnectionsSample';
import { VersionsSample } from './VersionsSample';
import type { EntryId, PlatformEdit, SamplePlatformId, ScenarioId } from './types';

type ThemeName = 'light' | 'dark';

interface EntryMeta {
  label: string;
  hint: string;
  description: string;
  icon: IconName;
}

const ENTRY_ORDER: EntryId[] = ['workspace', 'editor', 'ai', 'models', 'versions'];

const ENTRY_META: Record<EntryId, EntryMeta> = {
  workspace: {
    label: '工作区',
    hint: '动态平台列表',
    description: '模拟工作区动态提供平台列表；平台卡片、编辑卡片与 AI 勾选项都从同一份数据渲染。',
    icon: 'workspace'
  },
  editor: {
    label: '编辑',
    hint: '分平台折叠',
    description: '按平台折叠标题、正文、话题与素材便签，并可打开已审稿件的只读预览。',
    icon: 'editor'
  },
  ai: {
    label: 'AI 创作',
    hint: '底部指令台',
    description: '底部居中的创作编辑器：输入指令、查看附件、勾选平台，全程只模拟本地状态。',
    icon: 'ai'
  },
  models: {
    label: '模型连接',
    hint: '列表与测试',
    description: '模型连接列表、延迟与测试状态。测试按钮只改变样例 UI，不发起真实网络请求。',
    icon: 'models'
  },
  versions: {
    label: '核对与版本',
    hint: '快照与恢复',
    description: '事实锚点核对、版本时间线与恢复入口。恢复操作只回退本地样例稿件。',
    icon: 'versions'
  }
};

function samePlatformSet(left: SamplePlatformId[], right: SamplePlatformId[]): boolean {
  return left.length === right.length && left.every((id) => right.includes(id));
}

function readInitialTheme(): ThemeName {
  try {
    return window.localStorage.getItem('gaochuang-creator-theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export const CreatorSampleApp = () => {
  const [theme, setTheme] = useState<ThemeName>(readInitialTheme);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [activeEntry, setActiveEntry] = useState<EntryId>('workspace');
  const [platformIds, setPlatformIds] = useState<SamplePlatformId[]>(['xhs', 'csdn']);
  const [edits, setEdits] = useState<Record<SamplePlatformId, PlatformEdit>>(SAMPLE_EDITS);
  const [notice, setNotice] = useState('');
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('gaochuang-creator-theme', theme);
    } catch {
      // localStorage may be unavailable in a sandboxed preview; theme still applies for the session.
    }
  }, [theme]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const showNotice = (message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice('');
      noticeTimerRef.current = null;
    }, 3200);
  };

  const platforms = useMemo(
    () => PLATFORM_CATALOG.filter((platform) => platformIds.includes(platform.id)),
    [platformIds]
  );

  const currentScenario = useMemo<ScenarioId | 'custom'>(
    () =>
      SCENARIOS.find((scenario) => samePlatformSet(scenario.platformIds, platformIds))?.id ?? 'custom',
    [platformIds]
  );

  const updateEdit = (platformId: SamplePlatformId, next: PlatformEdit) => {
    setEdits((previous) => ({ ...previous, [platformId]: next }));
  };

  const addPlatform = (id: SamplePlatformId) => {
    setPlatformIds((previous) => (previous.includes(id) ? previous : [...previous, id]));
    const platform = PLATFORM_CATALOG.find((candidate) => candidate.id === id);
    if (platform) showNotice(`已把${platform.name}加入模拟工作区。`);
  };

  const removePlatform = (id: SamplePlatformId) => {
    setPlatformIds((previous) => previous.filter((candidate) => candidate !== id));
    const platform = PLATFORM_CATALOG.find((candidate) => candidate.id === id);
    if (platform) showNotice(`已从模拟工作区移除${platform.name}。`);
  };

  const applyScenario = (scenarioId: ScenarioId) => {
    const scenario = SCENARIOS.find((candidate) => candidate.id === scenarioId);
    if (!scenario) return;
    setPlatformIds([...scenario.platformIds]);
    showNotice(`已切换到「${scenario.label}」样例：${scenario.description}。`);
  };

  const meta = ENTRY_META[activeEntry];
  const entryIndex = ENTRY_ORDER.indexOf(activeEntry) + 1;

  return (
    <div className="creator-root" data-reduce-motion={reduceMotion ? 'true' : 'false'}>
      <header className="creator-topbar">
        <div className="creator-brand">
          <span className="creator-logo" aria-hidden="true">
            稿
          </span>
          <div>
            <strong>稿窗 · 创作工作台</strong>
            <span>第一批界面样板 · 本地模拟数据</span>
          </div>
        </div>

        <div className="creator-top-actions">
          <span className="creator-build-badge">React + TS</span>
          <div className="creator-theme-toggle" role="group" aria-label="明暗主题">
            <button
              type="button"
              className={theme === 'light' ? 'is-active' : ''}
              aria-pressed={theme === 'light'}
              onClick={() => setTheme('light')}
            >
              <CreatorIcon name="sun" size={15} />
              浅色
            </button>
            <button
              type="button"
              className={theme === 'dark' ? 'is-active' : ''}
              aria-pressed={theme === 'dark'}
              onClick={() => setTheme('dark')}
            >
              <CreatorIcon name="moon" size={15} />
              深色
            </button>
          </div>
          <button
            type="button"
            className={`creator-motion-toggle ${reduceMotion ? 'is-active' : ''}`}
            aria-pressed={reduceMotion}
            title="模拟系统「减少动态效果」偏好"
            onClick={() => setReduceMotion((previous) => !previous)}
          >
            <CreatorIcon name="motion" size={15} />
            {reduceMotion ? '动态已减弱' : '微弱动效'}
          </button>
        </div>
      </header>

      <div className="creator-layout">
        <nav className="creator-rail" aria-label="五个界面入口">
          <div className="creator-rail-head">
            <span>ENTRY</span>
            <span>05</span>
          </div>
          {ENTRY_ORDER.map((entryId, index) => {
            const entry = ENTRY_META[entryId];
            return (
              <button
                key={entryId}
                type="button"
                className={`creator-entry ${activeEntry === entryId ? 'is-active' : ''}`}
                aria-current={activeEntry === entryId ? 'page' : undefined}
                onClick={() => setActiveEntry(entryId)}
              >
                <span className="creator-entry-index">{String(index + 1).padStart(2, '0')}</span>
                <span className="creator-entry-icon">
                  <CreatorIcon name={entry.icon} size={18} />
                </span>
                <span className="creator-entry-copy">
                  <strong>{entry.label}</strong>
                  <span>{entry.hint}</span>
                </span>
                <span className="creator-entry-arrow" aria-hidden="true">
                  <CreatorIcon name="arrow" size={14} />
                </span>
              </button>
            );
          })}

          <div className="creator-rail-foot">
            <span className="creator-live-dot" aria-hidden="true" />
            <span>
              工作区当前 <strong>{platforms.length}</strong> 个平台
            </span>
          </div>
        </nav>

        <main className="creator-stage">
          <header className="creator-stage-head">
            <div className="creator-stage-title">
              <span className="ct-eyebrow">
                入口 {String(entryIndex).padStart(2, '0')} / {String(ENTRY_ORDER.length).padStart(2, '0')}
              </span>
              <h1>{meta.label}</h1>
              <p>{meta.description}</p>
            </div>

            {activeEntry === 'models' ? (
              <div className="creator-context-pill">
                <CreatorIcon name="models" size={15} />
                连接样例独立于平台
              </div>
            ) : (
              <div className="creator-scenario" role="group" aria-label="模拟工作区平台数量">
                <span className="creator-scenario-label">模拟工作区</span>
                {SCENARIOS.map((scenario) => (
                  <button
                    key={scenario.id}
                    type="button"
                    className={currentScenario === scenario.id ? 'is-active' : ''}
                    aria-pressed={currentScenario === scenario.id}
                    title={scenario.description}
                    onClick={() => applyScenario(scenario.id)}
                  >
                    {scenario.label}
                    <small>{scenario.platformIds.length}</small>
                  </button>
                ))}
              </div>
            )}
          </header>

          {notice && (
            <div className="creator-toast" role="status" aria-live="polite">
              <CreatorIcon name="check" size={14} />
              {notice}
            </div>
          )}

          <div className="creator-stage-body">
            {activeEntry === 'workspace' && (
              <WorkspaceSample
                platforms={platforms}
                edits={edits}
                onAddPlatform={addPlatform}
                onRemovePlatform={removePlatform}
                onOpenEditor={() => setActiveEntry('editor')}
              />
            )}

            {activeEntry === 'editor' && (
              <EditorSample
                platforms={platforms}
                edits={edits}
                notes={STICKY_NOTES}
                onUpdateEdit={updateEdit}
                onOpenWorkspace={() => setActiveEntry('workspace')}
                onOpenVersions={() => setActiveEntry('versions')}
              />
            )}

            {activeEntry === 'ai' && (
              <AiComposerSample
                platforms={platforms}
                onOpenWorkspace={() => setActiveEntry('workspace')}
                onNotice={showNotice}
              />
            )}

            {activeEntry === 'models' && <ModelConnectionsSample onNotice={showNotice} />}

            {activeEntry === 'versions' && <VersionsSample platforms={platforms} onNotice={showNotice} />}
          </div>
        </main>
      </div>
    </div>
  );
};
