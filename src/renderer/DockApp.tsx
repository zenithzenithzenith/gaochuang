import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AdapterResult,
  AgentSettings,
  AppMenuCommand,
  BootstrapInfo,
  DockState,
  DraftRevision,
  PerfMetricEvent,
  PlatformDraft,
  PlatformId,
  PlatformPageStatus,
  ProjectDocument,
  ReleaseMaterial
} from '../shared/types';
import { FloatingToolDock, type ToolId } from './components/FloatingToolDock';

function formatNowShort(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const DockApp: React.FC = () => {
  const [bootstrap, setBootstrap] = useState<BootstrapInfo | null>(null);
  const [project, setProject] = useState<ProjectDocument | null>(null);
  const [settings, setSettings] = useState<AgentSettings>({
    mode: 'auto',
    provider: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini'
  });

  const [dockState, setDockState] = useState<DockState>('hidden');
  const [activeTool, setActiveTool] = useState<ToolId>('note');
  const [activePlatform, setActivePlatform] = useState<PlatformId>('xhs');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [settingsNotice, setSettingsNotice] = useState('');
  const [lastFeedback, setLastFeedback] = useState<
    AdapterResult | { ok: boolean; message: string; manualSteps?: string[] } | null
  >(null);

  const [perfMetrics, setPerfMetrics] = useState<PerfMetricEvent[]>([]);
  const [pageStatuses, setPageStatuses] = useState<Record<PlatformId, PlatformPageStatus>>({
    xhs: {
      platform: 'xhs',
      url: 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image',
      state: 'loading',
      zoomFactor: 1
    },
    csdn: {
      platform: 'csdn',
      url: 'https://editor.csdn.net/md/',
      state: 'loading',
      zoomFactor: 1
    }
  });

  const projectRef = useRef<ProjectDocument | null>(null);
  projectRef.current = project;
  const bootstrapRef = useRef<BootstrapInfo | null>(null);
  bootstrapRef.current = bootstrap;
  const activePlatformRef = useRef<PlatformId>(activePlatform);
  activePlatformRef.current = activePlatform;

  const updateDockState = useCallback((next: DockState) => {
    setDockState(next);
    window.gaoChuangApi.setDockState(next);
  }, []);

  const persistProject = useCallback(
    async (
      nextProject: ProjectDocument,
      revisionReason?: string,
      revisionPlatform: PlatformId | 'both' = 'both'
    ) => {
      setProject(nextProject);
      const res = await window.gaoChuangApi.saveProject(nextProject, revisionReason, revisionPlatform);
      if (res.ok) {
        setProject(res.project);
      }
    },
    []
  );

  const handleImportNote = useCallback(async () => {
    const cur = projectRef.current;
    if (!cur) return;
    const res = await window.gaoChuangApi.importReleaseNoteFile();
    if (res.canceled) return;
    if (res.error) {
      setLastFeedback({ ok: false, message: `导入发布说明失败：${res.error}` });
      return;
    }
    const next: ProjectDocument = {
      ...cur,
      material: {
        ...cur.material,
        title: res.title || cur.material.title,
        sourcePath: res.sourcePath || null,
        content: res.content || '',
        importedAt: formatNowShort()
      }
    };
    await persistProject(next, '导入产品发布说明');
  }, [persistProject]);

  const handleImportImages = useCallback(async () => {
    const cur = projectRef.current;
    if (!cur) return;
    const res = await window.gaoChuangApi.importImageFiles();
    if (res.canceled || res.images.length === 0) return;
    const existingIds = new Set(cur.material.images.map((i) => i.id));
    const mergedImages = [
      ...cur.material.images,
      ...res.images.filter((i) => !existingIds.has(i.id))
    ].slice(0, 9);
    const allIds = mergedImages.map((i) => i.id);
    const next: ProjectDocument = {
      ...cur,
      material: {
        ...cur.material,
        images: mergedImages
      },
      drafts: {
        xhs: { ...cur.drafts.xhs, imageIds: allIds },
        csdn: { ...cur.drafts.csdn, imageIds: allIds }
      }
    };
    await persistProject(next, `导入 ${res.images.length} 张截图`);
  }, [persistProject]);

  const handleLoadDemo = useCallback(async () => {
    const cur = projectRef.current;
    if (!cur) return;
    setBusyAction('demo');
    try {
      const res = await window.gaoChuangApi.loadDemoAssets();
      if (!res.ok) {
        setLastFeedback({ ok: false, message: res.error || '示例素材加载失败' });
        return;
      }
      const imgIds = res.images.map((i) => i.id);
      const next: ProjectDocument = {
        ...cur,
        projectName: res.title,
        material: {
          title: res.title,
          sourcePath: res.sourcePath,
          content: res.content,
          importedAt: formatNowShort(),
          images: res.images
        },
        drafts: {
          xhs: { ...cur.drafts.xhs, imageIds: imgIds },
          csdn: { ...cur.drafts.csdn, imageIds: imgIds }
        }
      };
      await persistProject(next, '加载内置示例素材（1份发布说明 + 2张截图）');
    } finally {
      setBusyAction(null);
    }
  }, [persistProject]);

  useEffect(() => {
    let active = true;

    async function init() {
      const [info, loadedProject, loadedSettings] = await Promise.all([
        window.gaoChuangApi.getBootstrapInfo(),
        window.gaoChuangApi.loadProject(),
        window.gaoChuangApi.loadAgentSettings()
      ]);
      if (!active) return;
      document.documentElement.dataset.theme = info.theme;
      setBootstrap(info);
      setProject(loadedProject);
      setSettings(loadedSettings);
      if (loadedProject.drafts.xhs.title || loadedProject.drafts.csdn.title) {
        setActiveTool('xhs');
      }
    }

    void init();

    const offStatus = window.gaoChuangApi.onCardStatusChanged((st) => {
      setPageStatuses((prev) => ({ ...prev, [st.platform]: st }));
      if (st.platform === 'xhs' && st.bannerObserved) {
        setProject((prev) =>
          prev && !prev.status.xhsBannerObserved
            ? {
                ...prev,
                status: {
                  ...prev.status,
                  xhsBannerObserved: true,
                  xhsBannerText: st.bannerText || '桌面版发布能力已停止维护'
                }
              }
            : prev
        );
      }
    });

    const offPerf = window.gaoChuangApi.onPerfMetric((metric) => {
      setPerfMetrics((prev) => [...prev.slice(-20), metric]);
    });

    const offPlatform = window.gaoChuangApi.onPlatformSelected((p) => {
      setActivePlatform(p);
    });

    const offDockState = window.gaoChuangApi.onDockStateChanged((nextState) => {
      setDockState(nextState);
    });

    const offMenu = window.gaoChuangApi.onMenuCommand((cmd: AppMenuCommand) => {
      if (cmd === 'import-note') {
        setActiveTool('note');
        updateDockState('expanded');
        void handleImportNote();
      } else if (cmd === 'import-images') {
        setActiveTool('images');
        updateDockState('expanded');
        void handleImportImages();
      } else if (cmd === 'load-demo') {
        setActiveTool('note');
        updateDockState('expanded');
        void handleLoadDemo();
      } else if (cmd === 'save-project') {
        if (projectRef.current) {
          void persistProject(projectRef.current, '菜单保存本地版本');
        }
      } else if (cmd === 'open-data-dir') {
        if (bootstrapRef.current) {
          void window.gaoChuangApi.openPathInExplorer(bootstrapRef.current.userDataDir);
        }
      } else if (cmd === 'open-recordings-dir') {
        if (bootstrapRef.current) {
          void window.gaoChuangApi.openPathInExplorer(bootstrapRef.current.recordingsDir);
        }
      } else if (cmd === 'theme-light') {
        document.documentElement.dataset.theme = 'light';
      } else if (cmd === 'theme-dark') {
        document.documentElement.dataset.theme = 'dark';
      } else if (cmd === 'toggle-sidebar') {
        setDockState((prev) => {
          const next: DockState = prev === 'expanded' ? 'hidden' : 'expanded';
          window.gaoChuangApi.setDockState(next);
          return next;
        });
      } else if (cmd === 'tab-material') {
        setActiveTool('note');
        updateDockState('expanded');
      } else if (cmd === 'tab-draft') {
        setActiveTool(activePlatformRef.current === 'csdn' ? 'csdn' : 'xhs');
        updateDockState('expanded');
      } else if (cmd === 'tab-settings') {
        setActiveTool('settings');
        updateDockState('expanded');
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'b') {
          e.preventDefault();
          setDockState((prev) => {
            const next: DockState = prev === 'expanded' ? 'hidden' : 'expanded';
            window.gaoChuangApi.setDockState(next);
            return next;
          });
        } else if (lower === 's') {
          e.preventDefault();
          if (projectRef.current) {
            void persistProject(projectRef.current, '快捷键保存本地版本');
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      active = false;
      offStatus();
      offPerf();
      offPlatform();
      offDockState();
      offMenu();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [handleImportImages, handleImportNote, handleLoadDemo, persistProject, updateDockState]);

  const handleUpdateMaterial = (material: ReleaseMaterial) => {
    if (!project) return;
    setProject({ ...project, material });
  };

  const handleGenerate = async (target: 'both' | PlatformId, instruction?: string) => {
    const cur = projectRef.current;
    if (!cur) return;
    setBusyAction('agent');
    try {
      const res = await window.gaoChuangApi.generateDrafts({
        material: cur.material,
        instruction,
        target,
        currentDrafts: cur.drafts
      });
      if (!res.ok) {
        setLastFeedback({ ok: false, message: res.error || 'Agent 生成失败' });
        return;
      }
      const next: ProjectDocument = {
        ...cur,
        drafts: {
          xhs: res.xhs ? res.xhs : cur.drafts.xhs,
          csdn: res.csdn ? res.csdn : cur.drafts.csdn
        }
      };
      await persistProject(
        next,
        target === 'both'
          ? `生成双平台初稿（${res.modeUsed === 'llm' ? res.modelLabel : '本地结构化'}）`
          : `重新生成 ${target === 'xhs' ? '小红书' : 'CSDN'} 稿件`,
        target
      );
      if (target === 'both') {
        setActiveTool('xhs');
        setActivePlatform('xhs');
      } else {
        setActiveTool(target);
        setActivePlatform(target);
      }
      updateDockState('expanded');
      setLastFeedback({
        ok: true,
        message:
          res.notice ||
          `已完成${target === 'both' ? '双平台' : target === 'xhs' ? '小红书' : 'CSDN'}生成（来源：${res.modelLabel}）。可分别精修后填入右侧编辑页。`
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRewriteParagraph = async (
    platform: PlatformId,
    paragraphIndex: number | null,
    instruction: string
  ) => {
    const cur = projectRef.current;
    if (!cur) return;
    setBusyAction('agent');
    try {
      const res = await window.gaoChuangApi.rewriteDraft({
        platform,
        draft: cur.drafts[platform],
        material: cur.material,
        paragraphIndex,
        instruction
      });
      if (!res.ok) {
        setLastFeedback({ ok: false, message: res.error || '改写失败' });
        return;
      }
      const updatedDraft = platform === 'xhs' ? res.xhs : res.csdn;
      if (!updatedDraft) return;
      const next: ProjectDocument = {
        ...cur,
        drafts: {
          ...cur.drafts,
          [platform]: updatedDraft
        }
      };
      await persistProject(
        next,
        `改写${platform === 'xhs' ? '小红书' : 'CSDN'}${paragraphIndex !== null ? `第 ${paragraphIndex + 1} 段` : '整篇'}`,
        platform
      );
      setLastFeedback({
        ok: true,
        message:
          res.notice ||
          `已完成 ${platform === 'xhs' ? '小红书' : 'CSDN'} 定向改写（另一平台稿件未受影响）。`
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateDraft = (platform: PlatformId, draft: PlatformDraft) => {
    if (!project) return;
    setProject({
      ...project,
      drafts: {
        ...project.drafts,
        [platform]: draft
      }
    });
  };

  const handleRestoreRevision = async (rev: DraftRevision) => {
    if (!project) return;
    const next: ProjectDocument = {
      ...project,
      drafts: {
        xhs: structuredClone(rev.xhs),
        csdn: structuredClone(rev.csdn)
      }
    };
    await persistProject(next, `恢复历史快照 (${rev.createdAt})`);
    setLastFeedback({ ok: true, message: `已恢复到 ${rev.createdAt} 的版本快照。` });
  };

  const handleFillPlatform = async (platform: PlatformId) => {
    const cur = projectRef.current;
    if (!cur) return;
    await persistProject(cur);
    setBusyAction(`fill-${platform}`);
    try {
      const res = await window.gaoChuangApi.fillPlatformDraft(
        platform,
        cur.drafts[platform],
        cur.material.images
      );
      setLastFeedback(res);
      if (res.ok) {
        const now = formatNowShort();
        const nextStatus =
          platform === 'xhs'
            ? {
                ...cur.status,
                xhsFilledAt: now,
                xhsFillSummary: res.message,
                xhsBannerObserved: Boolean(res.details?.bannerObserved) || cur.status.xhsBannerObserved,
                xhsBannerText: String(res.details?.bannerText || cur.status.xhsBannerText || '')
              }
            : {
                ...cur.status,
                csdnFilledAt: now,
                csdnFillSummary: res.message
              };
        await persistProject({ ...cur, status: nextStatus });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSavePlatformDraft = async (platform: PlatformId) => {
    const cur = projectRef.current;
    if (!cur) return;
    setBusyAction(`save-${platform}`);
    try {
      const res = await window.gaoChuangApi.savePlatformDraft(
        platform,
        cur.drafts[platform],
        cur.material.images
      );
      setLastFeedback(res);
      if (res.ok) {
        const now = formatNowShort();
        const nextStatus =
          platform === 'xhs'
            ? {
                ...cur.status,
                xhsDraftVerifiedAt: now,
                xhsDraftId: String(res.details?.draftId || cur.status.xhsDraftId || ''),
                xhsVerifyMethod: 'indexeddb-receipt' as const
              }
            : {
                ...cur.status,
                csdnDraftVerifiedAt: now,
                csdnDraftUrl: String(res.details?.url || cur.status.csdnDraftUrl || ''),
                csdnVerifyMethod: 'save-banner' as const
              };
        await persistProject({ ...cur, status: nextStatus });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenPlatformDraftBox = (platform: PlatformId) => {
    const url =
      platform === 'xhs'
        ? 'https://creator.xiaohongshu.com/new/note-manager'
        : 'https://mp.csdn.net/mp_blog/manage/article';
    window.gaoChuangApi.navigateCard(platform, url);
    setLastFeedback({
      ok: true,
      message:
        platform === 'xhs'
          ? '已在小红书卡片打开笔记管理，请切到「草稿箱 → 图文笔记」点对应稿件「编辑」，加载后点「④ 核对重开页」。'
          : '已在 CSDN 卡片打开内容管理，请切到「草稿箱」点对应文章「编辑」（自动回到本卡片内重开），再点「④ 核对重开页」。'
    });
  };

  const handleOpenFreshEditor = (platform: PlatformId) => {
    const url =
      platform === 'xhs'
        ? 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image'
        : 'https://editor.csdn.net/md/';
    window.gaoChuangApi.navigateCard(platform, url);
  };

  const handleVerifyReopened = async (platform: PlatformId) => {
    const cur = projectRef.current;
    if (!cur) return;
    setBusyAction(`verify-${platform}`);
    try {
      const res = await window.gaoChuangApi.verifyReopenedDraft(
        platform,
        cur.drafts[platform],
        cur.material.images
      );
      setLastFeedback(res);
      if (res.ok) {
        const now = formatNowShort();
        const nextStatus =
          platform === 'xhs'
            ? {
                ...cur.status,
                xhsDraftVerifiedAt: now,
                xhsVerifyMethod: 'reopen-check' as const
              }
            : {
                ...cur.status,
                csdnDraftVerifiedAt: now,
                csdnDraftUrl: String(res.details?.url || cur.status.csdnDraftUrl || ''),
                csdnVerifyMethod: 'reopen-check' as const
              };
        await persistProject({ ...cur, status: nextStatus });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleMarkManualVerified = async (platform: PlatformId) => {
    const cur = projectRef.current;
    if (!cur) return;
    const now = formatNowShort();
    const nextStatus =
      platform === 'xhs'
        ? { ...cur.status, xhsDraftVerifiedAt: now, xhsVerifyMethod: 'manual' as const }
        : { ...cur.status, csdnDraftVerifiedAt: now, csdnVerifyMethod: 'manual' as const };
    await persistProject({ ...cur, status: nextStatus });
    setLastFeedback({
      ok: true,
      message: `已记录 ${platform === 'xhs' ? '小红书' : 'CSDN'} 草稿箱人工核对完成（${now}）。`
    });
  };

  const handleCopyText = async (label: string, text: string) => {
    await window.gaoChuangApi.copyText(text);
    setLastFeedback({ ok: true, message: `已复制${label}到剪贴板，可在右侧官方编辑页直接粘贴。` });
  };

  const handleSaveSettings = async () => {
    await window.gaoChuangApi.saveAgentSettings(settings);
    setSettingsNotice('已保存');
    setTimeout(() => setSettingsNotice(''), 2000);
  };

  const handleProbeInputEcho = async (platform: PlatformId) => {
    const res = await window.gaoChuangApi.probePlatformInputEcho(platform);
    setLastFeedback(res);
  };

  if (!project || !bootstrap) {
    return null;
  }

  return (
    <FloatingToolDock
      dockState={dockState}
      activeTool={activeTool}
      onChangeDockState={updateDockState}
      onSelectTool={setActiveTool}
      project={project}
      activePlatform={activePlatform}
      busyAction={busyAction}
      lastFeedback={lastFeedback}
      pageStatuses={pageStatuses}
      settings={settings}
      bootstrap={bootstrap}
      perfMetrics={perfMetrics}
      settingsNotice={settingsNotice}
      onUpdateMaterial={handleUpdateMaterial}
      onImportNote={() => void handleImportNote()}
      onImportImages={() => void handleImportImages()}
      onLoadDemo={() => void handleLoadDemo()}
      onGenerateBoth={() => void handleGenerate('both')}
      onSelectPlatform={setActivePlatform}
      onUpdateDraft={handleUpdateDraft}
      onSaveLocal={(reason) => void persistProject(project, reason)}
      onRestoreRevision={(rev) => void handleRestoreRevision(rev)}
      onRegenerateSingle={(p, instr) => void handleGenerate(p, instr)}
      onRewriteParagraph={(p, idx, instr) => void handleRewriteParagraph(p, idx, instr)}
      onFillPlatform={(p) => void handleFillPlatform(p)}
      onSavePlatformDraft={(p) => void handleSavePlatformDraft(p)}
      onOpenPlatformDraftBox={handleOpenPlatformDraftBox}
      onOpenFreshEditor={handleOpenFreshEditor}
      onVerifyReopened={(p) => void handleVerifyReopened(p)}
      onMarkManualVerified={(p) => void handleMarkManualVerified(p)}
      onCopyText={(l, t) => void handleCopyText(l, t)}
      onChangeSettings={setSettings}
      onSaveSettings={() => void handleSaveSettings()}
      onOpenPath={(p) => void window.gaoChuangApi.openPathInExplorer(p)}
      onProbeInputEcho={(p) => void handleProbeInputEcho(p)}
    />
  );
};
