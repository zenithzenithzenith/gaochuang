import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  PLATFORM_DISPLAY_NAMES,
  type CreatorRunEvent,
  type CreatorRuntimeState,
  type MaterialNote,
  type MaterialNoteKind,
  type PlatformDraftSlotProps
} from '../shared/creator-contract';
import { syncReleaseMaterialToNotes } from '../shared/project-migration';
import type {
  AdapterResult,
  AgentSettings,
  AppMenuCommand,
  BootstrapInfo,
  DockState,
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

const INITIAL_CREATOR_RUNTIME: CreatorRuntimeState = {
  openPlatforms: [],
  activeRun: null,
  latestResultsByPlatform: {},
  pendingCandidatesByPlatform: {},
  draftEditSeqByPlatform: { xhs: 0, csdn: 0 },
  readOnlyFutureVersion: false,
  migrationWarnings: []
};

export const DockApp: React.FC = () => {
  const [bootstrap, setBootstrap] = useState<BootstrapInfo | null>(null);
  const [project, setProject] = useState<ProjectDocument | null>(null);
  const [creatorRuntime, setCreatorRuntime] = useState<CreatorRuntimeState>(INITIAL_CREATOR_RUNTIME);
  const [migrationBanner, setMigrationBanner] = useState<string | null>(null);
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
  const dockStateRef = useRef<DockState>(dockState);
  dockStateRef.current = dockState;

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
      const synced = syncReleaseMaterialToNotes(nextProject, formatNowShort());
      setProject(synced);
      const res = await window.gaoChuangApi.saveProject(synced, revisionReason, revisionPlatform);
      if (res.ok) {
        setProject(res.project);
      } else if (res.readOnlyBlocked) {
        setLastFeedback({
          ok: false,
          message: res.error || '当前处于高版本只读保护态，已阻止覆写磁盘原文件。'
        });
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
      const [info, loadedProject, loadedSettings, runtime, migMeta] = await Promise.all([
        window.gaoChuangApi.getBootstrapInfo(),
        window.gaoChuangApi.loadProject(),
        window.gaoChuangApi.loadAgentSettings(),
        window.gaoChuangApi.getCreatorRuntimeState(),
        window.gaoChuangApi.getProjectMigrationMeta()
      ]);
      if (!active) return;
      document.documentElement.dataset.theme = info.theme;
      setBootstrap(info);
      setProject(loadedProject);
      setSettings(loadedSettings);
      setCreatorRuntime(runtime);
      if (migMeta.readOnlyFutureVersion) {
        setMigrationBanner(migMeta.warnings[0] || '检测到更高版本存档，已进入只读保护模式。');
      } else if (migMeta.backupCreatedPath) {
        setMigrationBanner(migMeta.warnings[0] || `原损坏文件已备份至：${migMeta.backupCreatedPath}`);
      } else if (migMeta.migratedFromVersion !== null) {
        setMigrationBanner(`已兼容读取旧版存档（v${migMeta.migratedFromVersion} → v2），首次保存前将自动保留原文件备份。`);
      }
      if (loadedProject.drafts.xhs.title || loadedProject.drafts.csdn.title) {
        setActiveTool('xhs');
      }
    }

    void init();

    const offProject = window.gaoChuangApi.onProjectUpdated((nextProj) => {
      setProject(nextProj);
    });

    const offRuntime = window.gaoChuangApi.onCreatorRuntimeStateChanged((state) => {
      setCreatorRuntime(state);
    });

    const offCreatorEvent = window.gaoChuangApi.onCreatorEvent((event: CreatorRunEvent) => {
      if (event.type === 'run-started') {
        const firstPlatform = event.snapshot.platformIds[0];
        if (firstPlatform) {
          setActivePlatform(firstPlatform);
          setActiveTool(firstPlatform);
        }
        const names = event.snapshot.platformIds.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、');
        setLastFeedback({
          ok: true,
          message: `正在生成所选平台（${names}）… 未选平台保持原样，不会写入官方网页。`
        });
      } else if (event.type === 'run-finished') {
        const succeeded = event.snapshot.platformIds.filter(
          (pid) => event.snapshot.results[pid]?.status === 'succeeded'
        );
        const failed = event.snapshot.platformIds.filter(
          (pid) => event.snapshot.results[pid]?.status === 'failed'
        );
        const conflicted = succeeded.filter(
          (pid) => event.snapshot.results[pid]?.conflictWithManualEdit
        );

        const focusPlatform = succeeded[0] || failed[0] || event.snapshot.platformIds[0];
        if (focusPlatform) {
          setActivePlatform(focusPlatform);
          setActiveTool(focusPlatform);
        }

        // Automatically surface the left review panel on standard desktop windows when generation finishes
        const winW = bootstrapRef.current?.contentBounds.width || 1280;
        if ((succeeded.length > 0 || failed.length > 0) && winW >= 1020 && dockStateRef.current !== 'expanded') {
          updateDockState('expanded');
        }

        if (conflicted.length > 0) {
          setLastFeedback({
            ok: true,
            message: `${conflicted.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 在生成期间有手动编辑，新稿已作为待确认候选保留，请在审稿区确认是否采纳。`
          });
        } else if (succeeded.length > 0 && failed.length > 0) {
          setLastFeedback({
            ok: false,
            message: `局部成功：${succeeded.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 已回传至左侧审稿；${failed.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 生成失败（原有稿件已保留，可单独重试）。`
          });
        } else if (succeeded.length > 0) {
          setLastFeedback({
            ok: true,
            message: `已完成所选平台生成（${succeeded.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')}），请在此审阅/修改后手动点击「① 填入编辑页」。`
          });
        } else if (failed.length > 0) {
          setLastFeedback({
            ok: false,
            message: `${failed.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 生成失败，原稿未被修改，可点击「仅重试当前平台」。`
          });
        }
      }
    });

    const offOpenReview = window.gaoChuangApi.onOpenPlatformReview((platformId: PlatformId) => {
      setActivePlatform(platformId);
      setActiveTool(platformId);
      setDockState('expanded');
    });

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
      offProject();
      offRuntime();
      offCreatorEvent();
      offOpenReview();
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
    setProject(syncReleaseMaterialToNotes({ ...project, material }, formatNowShort()));
  };

  const handleCreateNote = async (draft: {
    kind: MaterialNoteKind;
    title: string;
    content: string;
    url?: string;
  }) => {
    const now = formatNowShort();
    const note: MaterialNote = {
      id: `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      kind: draft.kind,
      title: draft.title.trim() || '新建素材便签',
      content: draft.content.trim(),
      ...(draft.kind === 'link' ? { url: (draft.url || '').trim() || null } : {}),
      sourcePath: null,
      createdAt: now,
      updatedAt: now,
      placement: { kind: 'tray' },
      canvasPosition: null,
      boundPlatformIds: []
    };
    const res = await window.gaoChuangApi.upsertNote(note);
    if (res.ok) {
      setProject(res.project);
      setLastFeedback({ ok: true, message: `已创建真实素材便签「${note.title}」（${note.id}）。` });
    } else if (res.error) {
      setLastFeedback({ ok: false, message: res.error });
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    const res = await window.gaoChuangApi.deleteNote(noteId);
    if (res.ok) {
      setProject(res.project);
    }
  };

  const handleClearNoteCanvasPosition = async (noteId: string) => {
    const res = await window.gaoChuangApi.updateNotePlacement(noteId, null);
    if (res.ok) {
      setProject(res.project);
    }
  };

  const handleToggleNotePlatformBinding = async (note: MaterialNote, platformId: PlatformId) => {
    const bound = note.boundPlatformIds.includes(platformId);
    const res = bound
      ? await window.gaoChuangApi.unbindNotePlatform(note.id, platformId)
      : await window.gaoChuangApi.bindNotePlatform(note.id, platformId);
    if (res.ok) {
      setProject(res.project);
    }
  };

  const handleGenerate = async (target: 'both' | PlatformId, instruction?: string) => {
    const cur = projectRef.current;
    if (!cur) return;
    // Route through Phase 2 CreatorOrchestrator so epoch, cancel, retry, and manual-edit conflict work consistently!
    const openIds = creatorRuntime.openPlatforms.map((c) => c.platform);
    const platformIds: PlatformId[] =
      target === 'both'
        ? openIds.length > 0
          ? openIds
          : ['xhs', 'csdn']
        : [target];

    // Ensure any unsaved release material edits are synced before orchestrator runs
    await persistProject(cur);
    setBusyAction('agent');
    try {
      const res = await window.gaoChuangApi.runCreator({
        instruction: instruction?.trim() || '',
        materialIds: cur.notes.map((n) => n.id),
        platformIds
      });
      if (!res.accepted) {
        setLastFeedback({
          ok: false,
          message: res.message || `生成请求被拒绝（${res.rejectedReason || 'INVALID_REQUEST'}）`
        });
      }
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
    await persistProject(cur);
    setBusyAction('agent');
    try {
      const res = await window.gaoChuangApi.runCreator({
        instruction,
        materialIds: cur.notes.map((n) => n.id),
        platformIds: [platform],
        rewriteScope: { platform, paragraphIndex }
      });
      if (!res.accepted) {
        setLastFeedback({
          ok: false,
          message: res.message || `定向改写被拒绝（${res.rejectedReason || 'INVALID_REQUEST'}）`
        });
      }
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
    // Sync edit sequence & latest manual draft to main process so in-flight AI runs trigger conflict protection
    // instead of silently overwriting user edits.
    void window.gaoChuangApi.markDraftEdited(platform, draft);
  };

  const handleAcceptCandidate = async (platform: PlatformId) => {
    const res = await window.gaoChuangApi.acceptPendingCandidate(platform);
    if (res.ok) {
      setProject(res.project);
      setLastFeedback({
        ok: true,
        message: `已先自动备份你的手稿，并采纳 ${PLATFORM_DISPLAY_NAMES[platform]} 的 AI 候选稿。`
      });
    } else if (res.error) {
      setLastFeedback({ ok: false, message: res.error });
    }
  };

  const handleDismissCandidate = async (platform: PlatformId) => {
    const res = await window.gaoChuangApi.dismissPendingCandidate(platform);
    if (res.ok) {
      setLastFeedback({
        ok: true,
        message: `已保留你当前手动编辑的 ${PLATFORM_DISPLAY_NAMES[platform]} 稿件。`
      });
    }
  };

  const handleRetryPlatform = async (platform: PlatformId) => {
    const res = await window.gaoChuangApi.retryCreatorPlatform({ platformId: platform });
    if (!res.accepted) {
      setLastFeedback({ ok: false, message: res.message || '单平台重试失败。' });
    }
  };

  const handleCancelPlatform = async (platform: PlatformId) => {
    await window.gaoChuangApi.cancelCreatorRun({ platformIds: [platform] });
  };

  const handleRestoreRevisionForPlatform = async (
    revisionId: string,
    target: PlatformId | 'both'
  ) => {
    const res = await window.gaoChuangApi.restoreRevisionForPlatform(revisionId, target);
    if (res.ok) {
      setProject(res.project);
      const label = target === 'both' ? '双平台' : PLATFORM_DISPLAY_NAMES[target];
      setLastFeedback({
        ok: true,
        message: `已自动备份恢复前当前稿，并完成 ${label} 版本恢复。`
      });
    } else {
      setLastFeedback({ ok: false, message: res.error || '版本恢复失败。' });
    }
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

  // [Codex Integration Hook]
  // Exact §7.1 `PlatformDraftSlotProps` map ready for OpenCode's controlled editor components in `src/renderer/creator/`.
  const platformDraftSlots: Record<PlatformId, PlatformDraftSlotProps> = {
    xhs: {
      platformId: 'xhs',
      draft: project.drafts.xhs,
      runResult: creatorRuntime.latestResultsByPlatform.xhs || null,
      pendingCandidateDraft: creatorRuntime.pendingCandidatesByPlatform.xhs?.draft || null,
      onEditDraft: (next) => handleUpdateDraft('xhs', next),
      onAcceptCandidate: () => void handleAcceptCandidate('xhs'),
      onDismissCandidate: () => void handleDismissCandidate('xhs'),
      onExplicitFillWebpage: () => void handleFillPlatform('xhs')
    },
    csdn: {
      platformId: 'csdn',
      draft: project.drafts.csdn,
      runResult: creatorRuntime.latestResultsByPlatform.csdn || null,
      pendingCandidateDraft: creatorRuntime.pendingCandidatesByPlatform.csdn?.draft || null,
      onEditDraft: (next) => handleUpdateDraft('csdn', next),
      onAcceptCandidate: () => void handleAcceptCandidate('csdn'),
      onDismissCandidate: () => void handleDismissCandidate('csdn'),
      onExplicitFillWebpage: () => void handleFillPlatform('csdn')
    }
  };

  return (
    <FloatingToolDock
      dockState={dockState}
      activeTool={activeTool}
      onChangeDockState={updateDockState}
      onSelectTool={setActiveTool}
      project={project}
      creatorRuntime={creatorRuntime}
      platformDraftSlots={platformDraftSlots}
      migrationBanner={migrationBanner}
      onDismissMigrationBanner={() => setMigrationBanner(null)}
      activePlatform={activePlatform}
      busyAction={busyAction}
      lastFeedback={lastFeedback}
      pageStatuses={pageStatuses}
      settings={settings}
      bootstrap={bootstrap}
      perfMetrics={perfMetrics}
      settingsNotice={settingsNotice}
      onUpdateMaterial={handleUpdateMaterial}
      onCreateNote={(draft) => void handleCreateNote(draft)}
      onDeleteNote={(noteId) => void handleDeleteNote(noteId)}
      onClearNoteCanvasPosition={(noteId) => void handleClearNoteCanvasPosition(noteId)}
      onToggleNotePlatformBinding={(note, pid) => void handleToggleNotePlatformBinding(note, pid)}
      onImportNote={() => void handleImportNote()}
      onImportImages={() => void handleImportImages()}
      onLoadDemo={() => void handleLoadDemo()}
      onGenerateBoth={() => void handleGenerate('both')}
      onSelectPlatform={setActivePlatform}
      onUpdateDraft={handleUpdateDraft}
      onSaveLocal={(reason) => void persistProject(project, reason)}
      onRestoreRevisionForPlatform={(revId, target) => void handleRestoreRevisionForPlatform(revId, target)}
      onRegenerateSingle={(p, instr) => void handleGenerate(p, instr)}
      onRewriteParagraph={(p, idx, instr) => void handleRewriteParagraph(p, idx, instr)}
      onRetryPlatform={(p) => void handleRetryPlatform(p)}
      onCancelPlatform={(p) => void handleCancelPlatform(p)}
      onAcceptCandidate={(p) => void handleAcceptCandidate(p)}
      onDismissCandidate={(p) => void handleDismissCandidate(p)}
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
