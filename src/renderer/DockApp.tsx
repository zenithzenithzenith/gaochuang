import { flushSync } from 'react-dom';
import { nativeVideoDeliveryKey, nativeVideoReceiptMatches } from '../shared/native-video-delivery';
import { workflowWriteDraftKey, type KuaishouCompressionNotice, type WorkflowWriteUpdate } from '../shared/creator-prototype';
import { evaluateWorkflowBatchItem, type WorkflowWriteSelectionItem } from '../shared/workflow-batch';
import { isBundledDemoRelease } from '../shared/fact-check';
import type { DeliveryStep, EditorDeliveryFeedback } from '../shared/editor-delivery';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { canOpenCsdnRichFallback, CSDN_MARKDOWN_EDITOR_URL, CSDN_RICH_EDITOR_URL } from '../shared/csdn-entry';
import {
  isVideoPlatformId,
  KNOWN_PLATFORM_IDS,
  PLATFORM_DISPLAY_NAMES,
  type CreatorRunEvent,
  type CreatorRuntimeState,
  type MaterialNote,
  type MaterialNoteKind,
} from '../shared/creator-contract';
import { applyNotePlatformBind, syncReleaseMaterialToNotes } from '../shared/project-migration';
import {
  createDefaultDevtoStatus,
  createDefaultTikTokStatus,
  createDefaultWebArticleStatus,
  createDefaultWebVideoStatus,
  createDefaultYouTubeStatus,
  createDefaultWechatMpStatus,
  BILIBILI_DRAFTBOX_URL,
  BILIBILI_UPLOAD_URL,
  DOUYIN_DRAFTBOX_URL,
  DOUYIN_UPLOAD_URL,
  JUEJIN_DRAFTBOX_URL,
  JUEJIN_EDITOR_URL,
  KUAISHOU_DRAFTBOX_URL,
  KUAISHOU_UPLOAD_URL,
  TIKTOK_STUDIO_URL,
  WECHAT_CHANNELS_DRAFTBOX_URL,
  WECHAT_CHANNELS_UPLOAD_URL,
  YOUTUBE_STUDIO_URL,
  ZHIHU_DRAFTBOX_URL,
  ZHIHU_EDITOR_URL,
  type AdapterResult,
  type AppMenuCommand,
  type BootstrapInfo,
  type DockState,
  type PlatformDraft,
  type PlatformId,
  type PlatformPageStatus,
  type ProjectDocument,
  type RevisionMediaRecovery,
  type VideoPlatformId,
  type WebArticlePlatformId,
  type WebVideoPlatformStatus,
  type YouTubeAuthStatus,
} from '../shared/types';
import { FloatingToolDock, type ToolId } from './components/FloatingToolDock';
import { EditorPlatformStrip } from './components/EditorPlatformStrip';
import { WorkflowBatchPanel } from './components/WorkflowBatchPanel';
import { CreatorDockPanel, type ConnectionTarget, type EditorPlatformActions, type ModelPendingAction, type NoteDraftInput, type WorkbenchSectionId } from './creator/production';
import {
  inferXhsDeliveryMode,
  inferXhsSavedReceiptMode,
  resolveXhsImageIds
} from '../shared/xhs-image-bindings';
import { toWorkbenchNote } from './creator/note-view';
import { isLocalGeneratedResult } from './creator/production/model-experience';
import type { ModelSettingsView } from '../shared/model-types';
import type { ModelSettingsAction } from '../shared/types';

const SECTION_TOOL: Record<WorkbenchSectionId, ToolId> = {
  editor: 'note', materials: 'images', review: 'facts', models: 'settings', ai: 'ai'
};

function bounceUtilityControl(control: Element | null, compact = true) {
  if (!control || control.matches(':disabled, [aria-disabled="true"]') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Replay keyboard and pointer activation alike, without holding up the action.
  for (const playing of control.getAnimations()) {
    if (playing.id === 'utility-activation') playing.cancel();
  }
  const spring = control.animate([
    { transform: `scale(${compact ? 0.93 : 0.987})`, offset: 0, easing: 'cubic-bezier(.18,.77,.25,1)' },
    { transform: `scale(${compact ? 1.045 : 1.012})`, offset: .54, easing: 'ease-out' },
    { transform: 'scale(.994)', offset: .79, easing: 'ease-out' },
    { transform: 'scale(1)', offset: 1 }
  ], { duration: 325 });
  spring.id = 'utility-activation';
}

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
  draftEditSeqByPlatform: { xhs: 0, csdn: 0, douyin: 0, youtube: 0, kuaishou: 0, bilibili: 0, 'wechat-channels': 0, 'wechat-mp': 0, devto: 0, juejin: 0, zhihu: 0, tiktok: 0 },
  readOnlyFutureVersion: false,
  migrationWarnings: []
};

export const DockApp: React.FC = () => {
  const [bootstrap, setBootstrap] = useState<BootstrapInfo | null>(null);
  const [project, setProject] = useState<ProjectDocument | null>(null);
  const [creatorRuntime, setCreatorRuntime] = useState<CreatorRuntimeState>(INITIAL_CREATOR_RUNTIME);
  const [youtubeAuth, setYoutubeAuth] = useState<YouTubeAuthStatus | null>(null);
  const [pageStatuses, setPageStatuses] = useState<Partial<Record<PlatformId, PlatformPageStatus>>>({});
  const [migrationBanner, setMigrationBanner] = useState<string | null>(null);
  const [settings, setSettings] = useState<ModelSettingsView | null>(null);
  const [modelPending, setModelPending] = useState<ModelPendingAction | null>(null);
  const [selectedRevision, setSelectedRevision] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [dockState, setDockState] = useState<DockState>('hidden');
  const [activeTool, setActiveTool] = useState<ToolId>('note');
  const [activePlatform, setActivePlatform] = useState<PlatformId>('xhs');
  const [workflowWriting, setWorkflowWriting] = useState(false);
  const workflowWriteLock = useRef(false);
  const [workflowWrites, setWorkflowWrites] = useState<Partial<Record<PlatformId, WorkflowWriteUpdate>>>({});
  const [addedBatchPlatforms, setAddedBatchPlatforms] = useState<PlatformId[]>([]);
  const [compressingPlatform, setCompressingPlatform] = useState<PlatformId | null>(null);
  const [kuaishouCompression, setKuaishouCompression] = useState<KuaishouCompressionNotice | null>(null);
  const [materialTarget, setMaterialTarget] = useState<PlatformId | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [restoreMissing, setRestoreMissing] = useState<RevisionMediaRecovery['missing']>([]);
  const [deliveryFeedback, setDeliveryFeedback] = useState<Partial<Record<PlatformId, EditorDeliveryFeedback>>>({});
  const setDelivery = (platform: PlatformId, step: DeliveryStep, tone: EditorDeliveryFeedback['tone'],
    message: string, manualSteps?: string[]) => {
    setDeliveryFeedback((prior) => ({ ...prior, [platform]: { step, tone, message, manualSteps } }));
  };
  const [lastFeedback, setLastFeedback] = useState<
    AdapterResult | { ok: boolean; message: string; manualSteps?: string[]; localPreview?: boolean } | null
  >(null);

  const projectRef = useRef<ProjectDocument | null>(null);
  projectRef.current = project;
  const bootstrapRef = useRef<BootstrapInfo | null>(null);
  bootstrapRef.current = bootstrap;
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
      revisionPlatform: PlatformId | 'both' | 'all' = 'all'
    ) => {
      const synced = syncReleaseMaterialToNotes(nextProject, formatNowShort());
      setProject(synced);
      const res = await window.gaoChuangApi.saveProject(synced, revisionReason, revisionPlatform);
      if (res.ok) {
        setProject(res.project);
      } else if (res.readOnlyBlocked || res.backupFailed || res.error) {
        setLastFeedback({
          ok: false,
          message: res.error || '保存项目失败，原磁盘文件已保留。'
        });
      }
      return res;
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

  const handleImportImages = useCallback(async (target?: 'xhs') => {
    if (!projectRef.current) return;
    const res = await window.gaoChuangApi.importImageFiles();
    const cur = projectRef.current;
    if (!cur || res.canceled || res.images.length === 0) return;
    const existingIds = new Set(cur.material.images.map((i) => i.id));
    const mergedImages = [
      ...cur.material.images,
      ...res.images.filter((i) => !existingIds.has(i.id))
    ];
    const allIds = mergedImages.slice(0, 9).map((i) => i.id);
    const xhsIds = target === 'xhs'
      ? [...new Set([...cur.drafts.xhs.imageIds, ...res.images.map((image) => image.id)])].slice(0, 9)
      : allIds;
    const next: ProjectDocument = {
      ...cur,
      material: {
        ...cur.material,
        images: target === 'xhs' ? mergedImages : mergedImages.slice(0, 9)
      },
      drafts: {
        ...cur.drafts,
        xhs: { ...cur.drafts.xhs, imageIds: xhsIds },
        ...(target === 'xhs' ? {} : { csdn: { ...cur.drafts.csdn, imageIds: allIds } })
      }
    };
    const selected = new Set(res.images.map((image) => image.id));
    let toSave = next;
    if (target === 'xhs') {
      toSave = syncReleaseMaterialToNotes(next, formatNowShort());
      for (const note of toSave.notes) {
        if (note.kind === 'image' && note.imageAssetId && selected.has(note.imageAssetId)) {
          toSave = applyNotePlatformBind(toSave, note.id, 'xhs');
        }
      }
    }
    const saved = await persistProject(toSave, `导入 ${res.images.length} 张图片`, target === 'xhs' ? 'xhs' : 'all');
    if (target === 'xhs' && saved.ok) {
      setLastFeedback({ ok: true, platform: 'xhs', status: 'images_ready',
        message: '小红书配图已保存。点「填入编辑页」才会上传并写入文案，不会发布。' });
    }
  }, [persistProject]);

  const handleImportVideo = useCallback(async () => {
    const res = await window.gaoChuangApi.importVideoFiles();
    if (res.error) {
      setLastFeedback({ ok: false, message: res.error });
    } else if (res.noteIds.length > 0) {
      setLastFeedback({ ok: true, message: `已导入 ${res.noteIds.length} 段本地视频，可在抖音 / YouTube / 快手 / B站 / 视频号 / TikTok 编辑卡中共用。` });
    }
  }, []);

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
          ...cur.drafts,
          xhs: { ...cur.drafts.xhs, imageIds: imgIds },
          csdn: { ...cur.drafts.csdn, imageIds: imgIds }
        }
      };
      await persistProject(next, '加载内置示例素材（1份发布说明 + 2张截图）', 'all');
    } finally {
      setBusyAction(null);
    }
  }, [persistProject]);

  useEffect(() => {
    let active = true;

    async function init() {
      const [info, loadedProject, loadedSettings, runtime, migMeta, ytAuth] = await Promise.all([
        window.gaoChuangApi.getBootstrapInfo(),
        window.gaoChuangApi.loadProject(),
        window.gaoChuangApi.getModelSettings(),
        window.gaoChuangApi.getCreatorRuntimeState(),
        window.gaoChuangApi.getProjectMigrationMeta(),
        window.gaoChuangApi.getYouTubeAuthStatus()
      ]);
      if (!active) return;
      document.documentElement.dataset.theme = info.theme;
      setBootstrap(info);
      setProject(loadedProject);
      setSettings(loadedSettings);
      setCreatorRuntime(runtime);
      setYoutubeAuth(ytAuth);
      if (migMeta.readOnlyFutureVersion) {
        setMigrationBanner(migMeta.warnings[0] || '检测到更高版本存档，已进入只读保护模式。');
      } else if (migMeta.backupCreatedPath) {
        setMigrationBanner(migMeta.warnings[0] || `原损坏文件已备份至：${migMeta.backupCreatedPath}`);
      } else if (migMeta.migratedFromVersion !== null) {
        setMigrationBanner(`已兼容读取旧版存档（v${migMeta.migratedFromVersion} → v6），首次保存前将自动保留原文件备份。`);
      }
      if (loadedProject.drafts.xhs.title || loadedProject.drafts.csdn.title) {
        setActiveTool('note');
      }
    }

    void init();

    const offProject = window.gaoChuangApi.onProjectUpdated((nextProj) => {
      setProject(nextProj);
    });

    const offRuntime = window.gaoChuangApi.onCreatorRuntimeStateChanged((state) => {
      setCreatorRuntime(state);
    });

    const offWrite = window.gaoChuangApi.onWorkflowWriteUpdate((update) => {
      if (update.requestId) setWorkflowWrites((prior) => ({ ...prior, [update.platformId]: update }));
      if (update.state !== 'queued') setDelivery(update.platformId, 'fill',
        update.state === 'written' ? 'success' : (update.state === 'writing' || update.state === 'compressing') ? 'pending' : 'warning', update.message);
    });

    const offCreatorEvent = window.gaoChuangApi.onCreatorEvent((event: CreatorRunEvent) => {
      if (event.type === 'run-started') {
        setAddedBatchPlatforms([]);
        const firstPlatform = event.snapshot.platformIds[0];
        if (firstPlatform) {
          setActivePlatform(firstPlatform);
          setActiveTool('note');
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
        const unchanged = event.snapshot.platformIds.filter(
          (pid) => event.snapshot.results[pid]?.status === 'unchanged'
        );
        const failed = event.snapshot.platformIds.filter(
          (pid) => event.snapshot.results[pid]?.status === 'failed'
        );
        const conflicted = succeeded.filter(
          (pid) => event.snapshot.results[pid]?.conflictWithManualEdit
        );
        const localPreviews = succeeded.filter(
          pid => isLocalGeneratedResult(event.snapshot.results[pid])
        );
        const externalDrafts = succeeded.filter(pid => !localPreviews.includes(pid));
        const withMissingCommands = succeeded.filter(
          (pid) => (event.snapshot.results[pid]?.factCheck?.missingCommands?.length ?? 0) > 0
        );

        const focusPlatform = succeeded[0] || unchanged[0] || failed[0] || event.snapshot.platformIds[0];
        if (focusPlatform) {
          setActivePlatform(focusPlatform);
          setActiveTool('note');
        }

        // Automatically surface the left review panel on standard desktop windows when generation finishes
        const winW = bootstrapRef.current?.contentBounds.width || 1280;
        if (
          (succeeded.length > 0 || unchanged.length > 0 || failed.length > 0) &&
          winW >= 1020 &&
          dockStateRef.current !== 'expanded'
        ) {
          updateDockState('expanded');
        }

        if (localPreviews.length > 0) {
          const labels = (ids: PlatformId[]) => ids.map(id => PLATFORM_DISPLAY_NAMES[id]).join('、');
          setLastFeedback({
            ok: false,
            localPreview: true,
            message: [
              `本地示例（非 AI 生成）：${labels(localPreviews)}。请先审阅；配置模型后可重新生成 AI 草稿。`,
              externalDrafts.length > 0 && `外部模型已生成：${labels(externalDrafts)}。`,
              conflicted.length > 0 && '有手动编辑，候选稿待你确认。',
              failed.length > 0 && `未生成：${labels(failed)}（原稿保留）。`
            ].filter(Boolean).join(' ')
          });
        } else if (conflicted.length > 0) {
          setLastFeedback({
            ok: true,
            message: `${conflicted.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 在生成期间有手动编辑，新稿已作为待确认候选保留，请在审稿区确认是否采纳。`
          });
        } else if (succeeded.length > 0 && failed.length > 0) {
          setLastFeedback({
            ok: false,
            message: `局部成功：${succeeded.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 已回传至左侧审稿；${failed.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 生成失败（原有稿件已保留，可单独重试）。`
          });
        } else if (unchanged.length > 0 && succeeded.length === 0 && failed.length === 0) {
          const firstNotice = event.snapshot.results[unchanged[0]]?.notice;
          setLastFeedback({
            ok: true,
            message: `${unchanged.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')}：${firstNotice || '本地规则未改动，可换个要求或手动编辑。'}`
          });
        } else if (withMissingCommands.length > 0) {
          setLastFeedback({
            ok: true,
            message: `已生成 ${succeeded.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')}，但 ${withMissingCommands.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 有命令正文未包含，请在审稿反馈核对。`
          });
        } else if (succeeded.length > 0) {
          setLastFeedback({
            ok: true,
            message: `已完成所选平台生成（${succeeded.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')}），请在此审阅或修改后，再确认写入编辑页。`
          });
        } else if (failed.length > 0) {
          const firstError = event.snapshot.results[failed[0]]?.error?.message;
          setLastFeedback({
            ok: false,
            message: firstError
              ? `${failed.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 失败：${firstError}（原稿未被修改）。`
              : `${failed.map((p) => PLATFORM_DISPLAY_NAMES[p]).join('、')} 生成失败，原稿未被修改，可点击「仅重试当前平台」。`
          });
        }
      }
    });

    const offOpenReview = window.gaoChuangApi.onOpenPlatformReview((platformId: PlatformId) => {
      setActivePlatform(platformId);
      setActiveTool('note');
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

    const offYtAuth = window.gaoChuangApi.onYouTubeAuthChanged((st) => {
      setYoutubeAuth(st);
    });

    const offPlatform = window.gaoChuangApi.onPlatformSelected((p) => {
      setActivePlatform(p);
    });

    const offDockState = window.gaoChuangApi.onDockStateChanged((nextState) => {
      setDockState(nextState);
    });
    const offFillProgress = window.gaoChuangApi.onAdapterFillProgress((ev) => {
      if (ev.phase === 'compressing') {
        setCompressingPlatform(ev.platform);
        setDelivery(ev.platform, 'fill', 'pending', ev.message);
      } else {
        setCompressingPlatform((prev) => (prev === ev.platform ? null : prev));
        setDelivery(ev.platform, 'fill', 'pending', ev.message);
      }
    });
    const offKuaishouCompressed = window.gaoChuangApi.onKuaishouCompressed((notice) => {
      setKuaishouCompression(notice);
      setCompressingPlatform((prev) => (prev === 'kuaishou' ? null : prev));
    });
    const offComposer = window.gaoChuangApi.onCreatorPanelStateChanged((state) => setComposerOpen(state.open));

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
        setActiveTool('note');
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
          if (e.repeat || e.isComposing) return;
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
      offWrite();
      offOpenReview();
      offStatus();
      offYtAuth();
      offPlatform();
      offDockState();
      offFillProgress();
      offKuaishouCompressed();
      offComposer();
      offMenu();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [handleImportImages, handleImportNote, handleLoadDemo, persistProject, updateDockState]);

  const handleCreateNote = async (draft: {
    kind: MaterialNoteKind;
    title: string;
    content: string;
    url?: string;
  }) => {
    let title = draft.title.trim();
    let content = draft.content.trim();
    let url = (draft.url || '').trim() || null;
    if (draft.kind === 'link' && url && !content) {
      const result = await window.gaoChuangApi.readPublicLink(url);
      if (result.ok) {
        title ||= result.title;
        content = result.text;
        url = result.url;
      } else {
        setLastFeedback({ ok: false, message: '链接已保留，读取正文失败，可手动补贴摘要。' });
      }
    }
    title ||= '新建素材便签';
    const now = formatNowShort();
    const note: MaterialNote = {
      id: `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      kind: draft.kind,
      title, content,
      ...(draft.kind === 'link' ? { url } : {}),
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

  const handleToggleNotePlatformBinding = async (note: MaterialNote, platformId: PlatformId) => {
    const bound = note.boundPlatformIds.includes(platformId) ||
      (platformId === 'xhs' && note.kind === 'image' && !!note.imageAssetId &&
        !!projectRef.current?.drafts.xhs.imageIds.includes(note.imageAssetId));
    const res = bound
      ? await window.gaoChuangApi.unbindNotePlatform(note.id, platformId)
      : await window.gaoChuangApi.bindNotePlatform(note.id, platformId);
    if (res.ok) {
      setProject(res.project);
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
    target: PlatformId | 'both' | 'all'
  ) => {
    const res = await window.gaoChuangApi.restoreRevisionForPlatform(revisionId, target);
    if (res.ok) {
      setProject(res.project);
      const label = target === 'all' ? '全平台' : target === 'both' ? '双平台' : PLATFORM_DISPLAY_NAMES[target];
      setRestoreMissing(res.mediaRecovery?.missing ?? []);
      setLastFeedback({
        ok: !res.mediaRecovery?.missing.length,
        message: res.mediaRecovery?.missing.length
          ? '版本文字已恢复，恢复前已备份。还有 '+res.mediaRecovery.missing.length+' 项素材需要重新关联。'
          : '已自动备份恢复前当前稿，并完成 '+label+' 版本恢复。'
      });
    } else {
      setLastFeedback({ ok: false, message: res.error || '版本恢复失败。' });
    }
  };

  const handleRelinkRestoredMedia = async (item: RevisionMediaRecovery['missing'][number]) => {
    if (busyAction) return;
    setBusyAction('relink-restored-media');
    try {
      const result = await window.gaoChuangApi.relinkRevisionMedia(item);
      if (result.ok && result.project) {
        setProject(result.project);
        setRestoreMissing(items => items.filter(entry => entry.id !== item.id || entry.kind !== item.kind));
        setLastFeedback({ok:true,message:'已重新关联素材，可继续预览或导出。'});
      } else if (!result.canceled) {
        setLastFeedback({ok:false,message:result.error || '没有重新关联素材。'});
      }
    } finally { setBusyAction(null); }
  };

  const handleFillPlatform = async (platform: PlatformId) => {
    const cur = projectRef.current;
    if (!cur || busyAction || workflowWriteLock.current) return;
    if (platform === 'youtube') {
      window.gaoChuangApi.focusPlatformCard('youtube');
      setLastFeedback({ ok: true, message: 'YouTube 采用桌面私密上传卡，请在右侧卡片核对预览和频道后确认上传。' });
      return;
    }
    if (platform === 'tiktok') {
      window.gaoChuangApi.focusPlatformCard('tiktok');
      setLastFeedback({ ok: true, message: 'TikTok 采用原生视频收件箱卡片，请在右侧卡片配置授权并上传至 TikTok 收件箱或导出发布包。' });
      return;
    }
    setBusyAction(`fill-${platform}`);
    setDelivery(platform, 'fill', 'pending', '正在填入右侧页面，不会发布。');
    setActivePlatform(platform);
    try {
      const saved = await persistProject(cur);
      if (!saved.ok) {
        setDelivery(platform, 'fill', 'warning', saved.error || '本地稿件没保存成功，未执行网页填入。');
        return;
      }
      const res = await window.gaoChuangApi.fillPlatformDraft(
        platform,
        saved.project.drafts[platform],
        saved.project.material.images
      );
      setCompressingPlatform((prev) => (prev === platform ? null : prev));
      if (res.details?.kuaishouCompression && typeof res.details.kuaishouCompression === 'object') {
        setKuaishouCompression(res.details.kuaishouCompression as KuaishouCompressionNotice);
      }
      setDelivery(platform, 'fill', res.ok ? 'success' : 'warning', res.message, res.manualSteps);
      if (res.ok) {
        const now = formatNowShort();
        const latest = projectRef.current ?? cur;
        if (platform === 'xhs') {
          const filledMode =
            res.details?.deliveryMode === 'photo' ||
            res.details?.deliveryMode === 'article' ||
            res.details?.deliveryMode === 'video'
              ? res.details.deliveryMode
              : undefined;
          const savedMode = inferXhsSavedReceiptMode(latest.status);
          const filledDraft = saved.project.drafts.xhs;
          const resolvedFilledImages = resolveXhsImageIds(filledDraft, saved.project.notes, saved.project.material.images);
          const savedContent = latest.status.xhsSavedContent;
          const matchesSaved = Boolean(
            savedMode &&
            filledMode &&
            savedMode === filledMode &&
            savedContent &&
            savedContent.title.trim() === filledDraft.title.trim() &&
            savedContent.body.trim() === filledDraft.body.trim() &&
            (filledMode !== 'photo' || JSON.stringify(resolvedFilledImages) === JSON.stringify(savedContent.imageIds))
          );
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              xhsFilledAt: now,
              xhsFillSummary: res.message,
              ...(filledMode ? { xhsFilledCreationType: filledMode } : {}),
              ...(!matchesSaved
                ? {
                    xhsDraftVerifiedAt: null,
                    xhsDraftId: null,
                    xhsSavedDraftUrl: undefined,
                    xhsSavedContent: undefined,
                    xhsSavedImageSources: undefined,
                    xhsSavedCreationType: undefined,
                    xhsVerifyMethod: 'none' as const
                  }
                : {}),
              xhsBannerObserved: Boolean(res.details?.bannerObserved) || cur.status.xhsBannerObserved,
              xhsBannerText: String(res.details?.bannerText || cur.status.xhsBannerText || '')
            }
          });
        } else if (platform === 'csdn') {
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              csdnFilledAt: now,
              csdnFillSummary: res.message
            }
          });
        } else if (
          platform === 'douyin' ||
          platform === 'kuaishou' ||
          platform === 'bilibili' ||
          platform === 'wechat-channels'
        ) {
          const prevVid = latest.status[platform] ?? createDefaultWebVideoStatus();
          const draftSupported = Boolean(res.details?.draftSupported);
          const filledFields = Array.isArray(res.details?.filledFields)
            ? res.details.filledFields.filter((f): f is string => typeof f === 'string')
            : prevVid.filledFields;
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              [platform]: {
                ...prevVid,
                stage: 'filled_awaiting_confirm',
                filledAt: now,
                fillSummary: res.message,
                filledFields,
                draftSupported,
                draftSaveRequestedAt: null,
                draftTextVerifiedAt: null,
                draftId: null,
                draftEditUrl: null,
                mediaVerified: false,
                savedContent: null,
                lastError: null
              }
            }
          });
        } else if (platform === 'juejin' || platform === 'zhihu') {
          const prevArt = latest.status[platform] ?? createDefaultWebArticleStatus();
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              [platform]: {
                ...prevArt,
                stage: 'filled_awaiting_confirm',
                filledAt: now,
                fillSummary: res.message,
                draftId: null,
                draftEditUrl: null,
                draftSaveRequestedAt: null,
                draftVerifiedAt: null,
                lastError: null
              }
            }
          });
        }
      } else if (platform === 'juejin' || platform === 'zhihu') {
        const latest = projectRef.current ?? cur;
        const prevArt = latest.status[platform] ?? createDefaultWebArticleStatus();
        await persistProject({
          ...latest,
          status: {
            ...latest.status,
            [platform]: {
              ...prevArt,
              stage: 'failed',
              lastError: res.message
            }
          }
        });
      } else if (
        platform === 'douyin' ||
        platform === 'kuaishou' ||
        platform === 'bilibili' ||
        platform === 'wechat-channels'
      ) {
        const latest = projectRef.current ?? cur;
        const prevVid = latest.status[platform] ?? createDefaultWebVideoStatus();
        await persistProject({
          ...latest,
          status: {
            ...latest.status,
            [platform]: {
              ...prevVid,
              stage: 'failed',
              lastError: res.message
            }
          }
        });
      }
    } catch {
      setDelivery(platform, 'fill', 'warning', '编辑页未能完成填入。本地稿件仍在，请检查右侧网页后重试，或复制正文手动粘贴。');
    } finally {
      setBusyAction(null);
      setCompressingPlatform((prev) => (prev === platform ? null : prev));
    }
  };

  const handleSavePlatformDraft = async (platform: PlatformId) => {
    const cur = projectRef.current;
    if (!cur || busyAction || platform === 'youtube' || platform === 'devto' || platform === 'wechat-mp' || platform === 'tiktok') return;
    setActivePlatform(platform);
    setBusyAction(`save-${platform}`);
    setDelivery(platform, 'save', 'pending', '正在保存右侧网页里的内容，不会发布。');
    try {
      const res = await window.gaoChuangApi.savePlatformDraft(
        platform,
        cur.drafts[platform],
        cur.material.images
      );
      setDelivery(platform, 'save', res.ok ? 'success' : 'warning', res.message, res.manualSteps);
      if (res.ok) {
        const now = formatNowShort();
        const latest = projectRef.current ?? cur;
        if (platform === 'xhs') {
          const savedCreationType =
            res.details?.creationType === 'photo' ||
            res.details?.creationType === 'article' ||
            res.details?.creationType === 'video'
              ? res.details.creationType
              : 'photo';
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              xhsDraftVerifiedAt: now,
              xhsDraftId: typeof res.details?.draftId === 'string' ? res.details.draftId : null,
              xhsSavedDraftUrl: typeof res.details?.draftEditUrl === 'string' ? res.details.draftEditUrl : undefined,
              xhsSavedContent: res.details?.savedContent as ProjectDocument['status']['xhsSavedContent'],
              xhsSavedImageSources: Array.isArray(res.details?.imageSources) ? res.details.imageSources.filter((src): src is string => typeof src === 'string') : undefined,
              xhsSavedCreationType: savedCreationType,
              xhsVerifyMethod: 'indexeddb-receipt' as const
            }
          });
        } else if (platform === 'csdn') {
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              csdnDraftSavedAt: now,
              csdnDraftVerifiedAt: null,
              csdnDraftUrl: typeof res.details?.draftEditUrl === 'string' ? res.details.draftEditUrl : null,
              csdnSavedImageSources: Array.isArray(res.details?.imageSources) ? res.details.imageSources.filter((src): src is string => typeof src === 'string') : undefined,
              csdnVerifyMethod: 'none' as const,
              csdnSavedContent: res.details?.savedContent as ProjectDocument['status']['csdnSavedContent']
            }
          });
        } else if (
          platform === 'douyin' ||
          platform === 'kuaishou' ||
          platform === 'bilibili' ||
          platform === 'wechat-channels'
        ) {
          const prevVid = latest.status[platform] ?? createDefaultWebVideoStatus();
          const nextDraftId =
            typeof res.details?.draftId === 'string' && res.details.draftId.trim()
              ? res.details.draftId.trim()
              : null;
          const nextDraftEditUrl =
            typeof res.details?.draftEditUrl === 'string' && res.details.draftEditUrl.trim()
              ? res.details.draftEditUrl.trim()
              : null;
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              [platform]: {
                ...prevVid,
                stage: 'draft_save_requested',
                draftSupported: true,
                draftSaveRequestedAt: now,
                draftTextVerifiedAt: null,
                draftId: platform === 'wechat-channels' ? nextDraftId : nextDraftId ?? prevVid.draftId ?? null,
                draftEditUrl: platform === 'wechat-channels' ? nextDraftEditUrl : prevVid.draftEditUrl ?? null,
                mediaVerified: false,
                savedContent:
                  (res.details?.savedContent as WebVideoPlatformStatus['savedContent']) ??
                  prevVid.savedContent ??
                  null,
                fillSummary: res.message,
                lastError: null
              }
            }
          });
        }
      }
    } catch {
      setDelivery(platform, 'save', 'warning', '没能确认保存结果，请到右侧草稿箱检查后再重试。');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenPlatformDraftBox = (platform: PlatformId) => {
    setActivePlatform(platform);
    if (platform === 'youtube') {
      void window.gaoChuangApi.openExternalUrl(YOUTUBE_STUDIO_URL);
      return;
    }
    if (platform === 'devto') {
      void window.gaoChuangApi.openDevtoOfficialPage();
      return;
    }
    if (platform === 'wechat-mp') {
      void window.gaoChuangApi.openWechatMpOfficialPage();
      return;
    }
    if (platform === 'tiktok') {
      void window.gaoChuangApi.openTikTokStudio();
      return;
    }
    const url =
      platform === 'xhs'
        ? 'https://creator.xiaohongshu.com/new/note-manager'
        : platform === 'csdn'
          ? 'https://mp.csdn.net/mp_blog/manage/article'
          : platform === 'juejin'
            ? JUEJIN_DRAFTBOX_URL
            : platform === 'zhihu'
              ? ZHIHU_DRAFTBOX_URL
              : platform === 'douyin'
            ? DOUYIN_DRAFTBOX_URL
            : platform === 'bilibili'
              ? BILIBILI_DRAFTBOX_URL
              : platform === 'wechat-channels'
                ? WECHAT_CHANNELS_DRAFTBOX_URL
                : KUAISHOU_DRAFTBOX_URL;
    window.gaoChuangApi.navigateCard(platform, url);
    setLastFeedback({
      ok: true,
      message:
        platform === 'xhs'
          ? '已在小红书卡片打开笔记管理，请切到「草稿箱 → 图文笔记」点对应稿件「编辑」，加载后点「核对重开页」。'
          : platform === 'csdn'
            ? '已在 CSDN 卡片打开内容管理，请切到「草稿箱」点对应文章「编辑」（自动回到本卡片内重开），再点「核对重开页」。'
            : `已在${PLATFORM_DISPLAY_NAMES[platform]}卡片打开作品管理/草稿箱，请从草稿箱重新打开对应稿件后点击「核对重开页」。`
    });
  };

  const handleVerifyReopened = async (platform: PlatformId) => {
    const cur = projectRef.current;
    if (!cur || busyAction || platform === 'youtube' || platform === 'devto' || platform === 'wechat-mp' || platform === 'tiktok') return;
    setActivePlatform(platform);
    setBusyAction(`verify-${platform}`);
    setDelivery(platform, 'verify', 'pending', '正在核对右侧页面的稿件。');
    try {
      const currentXhsMode = inferXhsDeliveryMode(cur, cur.drafts.xhs);
      const savedXhsMode = inferXhsSavedReceiptMode(cur.status);
      const targetDraft =
        platform === 'csdn'
          ? { ...cur.drafts.csdn, ...cur.status.csdnSavedContent }
          : platform === 'xhs'
            ? savedXhsMode === currentXhsMode && cur.status.xhsSavedContent
              ? { ...cur.drafts.xhs, ...cur.status.xhsSavedContent }
              : cur.drafts.xhs
            : cur.drafts[platform];
      const res = await window.gaoChuangApi.verifyReopenedDraft(
        platform,
        targetDraft,
        cur.material.images
      );
      setDelivery(platform, 'verify', res.ok ? 'success' : 'warning', res.message, res.manualSteps);
      if (res.ok) {
        const now = formatNowShort();
        const latest = projectRef.current ?? cur;
        if (platform === 'xhs') {
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              xhsDraftVerifiedAt: now,
              xhsVerifyMethod: 'reopen-check' as const
            }
          });
        } else if (platform === 'csdn') {
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              csdnDraftVerifiedAt: now,
              // Reopen confirms the saved receipt; do not replace its identity or image references.
              csdnVerifyMethod: 'reopen-check' as const
            }
          });
        } else if (
          platform === 'douyin' ||
          platform === 'kuaishou' ||
          platform === 'bilibili' ||
          platform === 'wechat-channels'
        ) {
          const prevVid = latest.status[platform] ?? createDefaultWebVideoStatus();
          await persistProject({
            ...latest,
            status: {
              ...latest.status,
              [platform]: {
                ...prevVid,
                stage: 'draft_text_verified',
                draftTextVerifiedAt: now,
                draftId:
                  typeof res.details?.draftId === 'string' && res.details.draftId.trim()
                    ? res.details.draftId.trim()
                    : prevVid.draftId ?? null,
                draftEditUrl:
                  typeof res.details?.draftEditUrl === 'string' && res.details.draftEditUrl.trim()
                    ? res.details.draftEditUrl.trim()
                    : prevVid.draftEditUrl ?? null,
                mediaVerified: Boolean(res.details?.mediaVerified),
                fillSummary: res.message,
                lastError: null
              }
            }
          });
        }
      }
    } catch {
      setDelivery(platform, 'verify', 'warning', '未能核对，请先从右侧草稿箱打开对应稿件。');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveLocalVersion = async (platform: PlatformId) => {
    const current = projectRef.current;
    if (!current || busyAction) return;
    setBusyAction(`local-${platform}`);
    setDelivery(platform, 'local', 'pending', '正在保存本地版本。');
    try {
      const saved = await persistProject(current, '保存本地草稿', platform);
      setDelivery(platform, 'local', saved.ok ? 'success' : 'warning',
        saved.ok ? '已保存到本地版本。右侧网页没变动。' : saved.error || '未能保存本地版本。');
    } catch {
      setDelivery(platform, 'local', 'warning', '未能保存本地版本，请重试。');
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenWorkspaceCard = async (platform: PlatformId) => {
    setDelivery(platform, 'open', 'pending', '正在打开工作卡。');
    try {
      const result = await window.gaoChuangApi.setPlatformCardOpen(platform, true);
      setDelivery(platform, 'open', result.ok ? 'success' : 'warning',
        result.ok ? '工作卡已打开，等待右侧页面加载。' : '没能打开工作卡，请重试。');
    } catch {
      setDelivery(platform, 'open', 'warning', '没能打开工作卡，请重试。');
    }
  };

  const handleExportPublishBundle = async (platform: VideoPlatformId) => {
    if (busyAction) return;
    setActivePlatform(platform);
    setBusyAction(`export-${platform}`);
    try {
      const res = await window.gaoChuangApi.exportVideoPublishBundle(platform);
      setLastFeedback({ ok: res.ok, message: res.message, platform } as AdapterResult);
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenOfficialCreatorPage = async (platform: VideoPlatformId) => {
    setActivePlatform(platform);
    const ok = await window.gaoChuangApi.openOfficialCreatorPage(platform);
    setLastFeedback({
      ok,
      message: ok
        ? `已在系统浏览器打开${PLATFORM_DISPLAY_NAMES[platform]}官方创作页。`
        : `打开${PLATFORM_DISPLAY_NAMES[platform]}官方创作页失败。`
    });
  };

  const handleStartYouTubeOAuth = async () => {
    if (busyAction) return;
    setActivePlatform('youtube');
    setBusyAction('youtube-oauth');
    try {
      const res = await window.gaoChuangApi.startYouTubeOAuth();
      setYoutubeAuth(res.status);
      setLastFeedback({
        ok: res.ok,
        message: res.ok
          ? `YouTube 授权成功：${res.status.channelTitle || res.status.channelId || '已连接频道'}`
          : res.error || (res.canceled ? '已取消 YouTube 系统浏览器授权。' : 'YouTube 授权失败，请在右侧卡片填写 Google Desktop OAuth Client ID。')
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryYouTubeThumbnail = async () => {
    if (busyAction) return;
    setActivePlatform('youtube');
    setBusyAction('youtube-cover');
    try {
      const res = await window.gaoChuangApi.retryYouTubeThumbnail();
      setLastFeedback({ ok: res.ok, message: res.message });
    } finally {
      setBusyAction(null);
    }
  };

  const platformTurn = useRef<{ transition: ViewTransition } | null>(null);
  if (!project || !bootstrap || !settings) return null;

  const platforms = creatorRuntime.openPlatforms;
  const editorPlatforms = KNOWN_PLATFORM_IDS.map((platform) => platforms.find((item) => item.platform === platform) ?? {
    platform, displayName: PLATFORM_DISPLAY_NAMES[platform], collapsed: false, visible: false, zOrder: 0,
    bounds: { x: 0, y: 0, width: 0, height: 0 }, pageState: 'unknown' as const
  });
  const notes = project.notes.map((note) => toWorkbenchNote(note, project.material.images));
  const section = (Object.keys(SECTION_TOOL) as WorkbenchSectionId[])
    .find((name) => SECTION_TOOL[name] === activeTool) ?? 'editor';
  const selectSection = (name: WorkbenchSectionId) => setActiveTool(SECTION_TOOL[name]);
  const toggleComposer = (open: boolean) => {
    setComposerOpen(open);
    window.gaoChuangApi.setCreatorPanelOpen(open, 'dock-action');
  };
  const toggleBinding = (noteId: string, platform: PlatformId) => {
    const note = project.notes.find((item) => item.id === noteId);
    if (note) void handleToggleNotePlatformBinding(note, platform);
  };
  const updateNote = async (noteId: string, input: NoteDraftInput) => {
    const note = project.notes.find((item) => item.id === noteId);
    if (!note) return;
    const result = await window.gaoChuangApi.upsertNote({
      ...note, kind: input.kind, title: input.title, content: input.content,
      url: input.href ?? null, updatedAt: formatNowShort()
    });
    if (!result.ok) setLastFeedback({ ok: false, message: result.error ?? '素材保存失败。' });
  };
  const changeModel = async (action: ModelSettingsAction) => {
    const result = await window.gaoChuangApi.changeModelSettings(action);
    if (result.ok) setSettings(result.view);
    setLastFeedback({ ok: result.ok, message: result.ok ? result.notice ?? '模型配置已更新。' : result.message });
    return result;
  };
  const checkModel = async <R extends { ok: boolean; error?: { message: string } },>(
    kind: 'test' | 'discover', target: ConnectionTarget, run: (target: ConnectionTarget) => Promise<R>
  ): Promise<R> => {
    setModelPending({ kind, connectionId: target.kind === 'saved' ? target.id : target.baseId ?? null });
    try {
      const result = await run(target);
      if (target.kind === 'saved') setSettings(await window.gaoChuangApi.getModelSettings());
      setLastFeedback({ ok: result.ok, message: result.ok ? (kind === 'test' ? '连接测试通过。' : '已获取模型列表。') : result.error?.message ?? '操作失败。' });
      return result;
    } finally {
      setModelPending(null);
    }
  };
  // AI 创作只打开底部输入器，侧栏保持原有分区，不再展示独立的 AI 摘要。
  const chooseTool = (tool: ToolId) => {
    if (tool === 'ai') {
      toggleComposer(true);
      return;
    }
    setActiveTool(tool);
  };
  const actionPlatform = platforms.find((item) => item.platform === activePlatform)?.platform ?? platforms[0]?.platform;
  const activeRun = creatorRuntime.activeRun;
  const runPlatformIds = activeRun?.platformIds ?? [];
  const aiRunningIds = runPlatformIds.filter((id) => {
    const st = activeRun?.results[id]?.status;
    return st === 'pending' || st === 'running';
  });
  const aiDoneCount = runPlatformIds.filter((id) => {
    const st = activeRun?.results[id]?.status;
    return st === 'succeeded' || st === 'unchanged';
  }).length;
  const aiGenerating = Boolean(activeRun && !activeRun.finishedAt && aiRunningIds.length > 0);
  const aiStatusText = aiGenerating
    ? `AI 正在创作 · 已完成 ${aiDoneCount} / ${runPlatformIds.length}（处理中：${aiRunningIds.slice(0, 3).map((id) => PLATFORM_DISPLAY_NAMES[id]).join('、')}${aiRunningIds.length > 3 ? ' 等' : ''}）`
    : null;
  const workflow = activeRun?.workspaceWorkflow ? activeRun : null;
  const workflowTargets = workflow?.platformIds ?? [];
  const orderedTabs = workflow ? [...workflowTargets, ...KNOWN_PLATFORM_IDS.filter(id => !workflowTargets.includes(id))] : KNOWN_PLATFORM_IDS;
  const workflowDotStates: Partial<Record<PlatformId, 'green' | 'yellow'>> = {};
  const staleWrites = new Set<PlatformId>();
  if (workflow && project) {
    for (const id of workflowTargets) {
      const evaluated = evaluateWorkflowBatchItem({
        platformId: id,
        source: 'workflow',
        project,
        workflowRun: workflow,
        hasPendingCandidate: Boolean(creatorRuntime.pendingCandidatesByPlatform[id]),
        receipt: workflowWrites[id],
        isOpenPlatform: project.openPlatforms.includes(id),
        pageStatus: pageStatuses[id]
      });
      if (evaluated.workflowDotTone) {
        workflowDotStates[id] = evaluated.statusKey !== 'written' && isLocalGeneratedResult(workflow.results[id])
          ? 'yellow' : evaluated.workflowDotTone;
      }
      if (evaluated.statusKey === 'stale') {
        staleWrites.add(id);
      }
    }
  }
  const currentDeliveryFeedback = { ...deliveryFeedback };
  for (const id of staleWrites) {
    if (deliveryFeedback[id]?.step === 'fill' && deliveryFeedback[id]?.message === workflowWrites[id]?.message) {
      currentDeliveryFeedback[id] = { step:'fill', tone:'warning', message:'本地稿已修改，之前的写入回执仅对应旧稿。' };
    }
  }
  const handleCheckVideoUpload = async (id: 'douyin' | 'wechat-channels') => {
    if (busyAction || workflowWriteLock.current) return;
    setBusyAction('check-video-upload');
    setDelivery(id, 'upload-check', 'pending', '正在读取当前投稿页，不会重新上传。');
    try {
      const result = await (id === 'douyin' ? window.gaoChuangApi.checkDouyinVideoUpload() : window.gaoChuangApi.checkWechatChannelsUpload());
      setDelivery(id, 'upload-check', result.ok ? 'success' : 'warning', result.message);
    } catch {
      setDelivery(id, 'upload-check', 'warning', '暂时无法读取当前投稿页。没有重新选文件或改稿。');
    } finally {
      setBusyAction(null);
    }
  };
  const writeWorkflow = async (selectedItems: WorkflowWriteSelectionItem[]) => {
    if (!workflow?.finishedAt || workflowWriteLock.current || busyAction || selectedItems.length === 0) return;
    workflowWriteLock.current = true;
    setWorkflowWriting(true);
    try {
      const result = await window.gaoChuangApi.writeCreatorWorkflow({
        requestId: workflow.requestId,
        items: selectedItems
      });
      setLastFeedback(result);
    } catch {
      setLastFeedback({ ok: false, message: '批量写入中断，请核对各平台状态后重试。' });
    } finally {
      workflowWriteLock.current = false;
      setWorkflowWriting(false);
    }
  };
  // 平台草稿 / 核对 / 改写动作下沉到各平台卡片，仍调用原有处理函数。
  const platformActions = Object.fromEntries(platforms.map((item) => {
    const id = item.platform;
    const isVideo = isVideoPlatformId(id);
    const isYouTube = id === 'youtube';
    const liveStatus = pageStatuses[id];
    const webVideoStatus =
      id === 'douyin' || id === 'kuaishou' || id === 'bilibili' || id === 'wechat-channels'
        ? project.status[id] ?? createDefaultWebVideoStatus()
        : null;
    const videoReceipt = project.status.youtube;
    const ytStatus = isYouTube && nativeVideoReceiptMatches(nativeVideoDeliveryKey(project, 'youtube'), videoReceipt)
      ? videoReceipt ?? createDefaultYouTubeStatus() : null;
    const wechatMpStatus = id === 'wechat-mp' ? project.status.wechatMp ?? createDefaultWechatMpStatus() : null;
    const devtoStatus = id === 'devto' ? project.status.devto ?? createDefaultDevtoStatus() : null;
    const inboxReceipt = project.status.tiktok;
    const tiktokStatus = id === 'tiktok' && nativeVideoReceiptMatches(nativeVideoDeliveryKey(project, 'tiktok'), inboxReceipt)
      ? inboxReceipt ?? createDefaultTikTokStatus() : null;
    const webArticleStatus = id === 'juejin' || id === 'zhihu' ? project.status[id] ?? createDefaultWebArticleStatus() : null;

    const verifyState: EditorPlatformActions['verifyState'] =
      id === 'csdn' && project.status.csdnDraftSavedAt
        ? (project.status.csdnVerifyMethod === 'reopen-check' ? 'ok' : 'warn')
        : webArticleStatus
          ? webArticleStatus.stage === 'draft_verified' && webArticleStatus.draftVerifiedAt && Boolean(webArticleStatus.draftId || webArticleStatus.draftEditUrl)
            ? 'ok'
            : webArticleStatus.draftSaveRequestedAt
              ? 'warn'
              : null
          : id === 'wechat-channels'
          ? webVideoStatus?.stage === 'draft_text_verified' &&
            webVideoStatus.draftTextVerifiedAt &&
            Boolean(webVideoStatus.draftId || webVideoStatus.draftEditUrl)
            ? 'ok'
            : webVideoStatus?.draftSaveRequestedAt
              ? 'warn'
              : null
          : webVideoStatus?.draftSaveRequestedAt || webVideoStatus?.draftTextVerifiedAt
            ? 'warn'
            : null;

    let deliveryStageLabel: string | null = null;
    let deliveryStageTone: EditorPlatformActions['deliveryStageTone'] = 'muted';
    if (webVideoStatus) {
      if (id === 'bilibili') {
        // 产品约束：B 站只校验到「已填入 · 待人工确认」，分区/原创/发布一律留给作者官方页。
        if (webVideoStatus.stage === 'filled_awaiting_confirm' || webVideoStatus.stage === 'draft_save_requested' || webVideoStatus.stage === 'draft_text_verified') {
          deliveryStageLabel = '已填入，待人工确认';
          deliveryStageTone = 'ok';
        } else if (webVideoStatus.stage === 'fallback_exported') {
          deliveryStageLabel = '已导出发布包';
          deliveryStageTone = 'ok';
        } else if (webVideoStatus.stage === 'failed') {
          deliveryStageLabel = '自动填入受阻 · 可导出包';
          deliveryStageTone = 'warn';
        }
      } else if (id === 'wechat-channels') {
        if (
          webVideoStatus.stage === 'draft_text_verified' &&
          webVideoStatus.draftTextVerifiedAt &&
          Boolean(webVideoStatus.draftId || webVideoStatus.draftEditUrl)
        ) {
          deliveryStageLabel = webVideoStatus.mediaVerified ? '文字与素材已核对' : '文字已核对 · 素材待人工核对';
          deliveryStageTone = 'ok';
        } else if (webVideoStatus.stage === 'draft_save_requested') {
          deliveryStageLabel = '已请求存稿 · 待核对';
          deliveryStageTone = 'warn';
        } else if (webVideoStatus.stage === 'filled_awaiting_confirm') {
          deliveryStageLabel = '已填入，待人工确认';
          deliveryStageTone = 'ok';
        } else if (webVideoStatus.stage === 'fallback_exported') {
          deliveryStageLabel = '已导出发布包';
          deliveryStageTone = 'ok';
        } else if (webVideoStatus.stage === 'failed') {
          deliveryStageLabel = '自动填入受阻 · 可导出包';
          deliveryStageTone = 'warn';
        }
      } else if (webVideoStatus.stage === 'draft_text_verified') {
        deliveryStageLabel = '文案已核对 · 素材待确认';
        deliveryStageTone = 'warn';
      } else if (webVideoStatus.stage === 'draft_save_requested') {
        deliveryStageLabel = '已请求保存 · 待重开核对';
        deliveryStageTone = 'warn';
      } else if (webVideoStatus.stage === 'filled_awaiting_confirm') {
        deliveryStageLabel = '已填入，待人工确认';
        deliveryStageTone = 'ok';
      } else if (webVideoStatus.stage === 'fallback_exported') {
        deliveryStageLabel = '已导出发布包';
        deliveryStageTone = 'ok';
      } else if (webVideoStatus.stage === 'failed') {
        deliveryStageLabel = '自动填入受阻 · 可导出包';
        deliveryStageTone = 'warn';
      }
    } else if (ytStatus) {
      if (ytStatus.stage === 'uploaded_private' && ytStatus.videoId) {
        deliveryStageLabel = ytStatus.privacyVerified ? '已私密上传' : '已上传（私密待复核）';
        deliveryStageTone = 'ok';
      } else if (ytStatus.stage === 'uploaded_cover_failed' && ytStatus.videoId) {
        deliveryStageLabel = '已私密上传 · 封面失败';
        deliveryStageTone = 'warn';
      } else if (ytStatus.stage === 'uploaded_visibility_unverified') {
        deliveryStageLabel = ytStatus.privacyStatus ? '已上传 · 可见性与私密不符' : '已上传 · 私密待核实';
        deliveryStageTone = 'warn';
      } else if (ytStatus.stage === 'unknown_timeout') {
        deliveryStageLabel = '超时结果未知 · 去 Studio 核对';
        deliveryStageTone = 'err';
      } else if (ytStatus.stage === 'uploading_video' || ytStatus.stage === 'uploading_thumbnail') {
        deliveryStageLabel = '上传中…';
        deliveryStageTone = 'warn';
      }
    } else if (wechatMpStatus) {
      if (wechatMpStatus.stage === 'saved_verified') {
        deliveryStageLabel = '已存入草稿箱 · 已核对';
        deliveryStageTone = 'ok';
      } else if (wechatMpStatus.stage === 'saved_pending_verify' || wechatMpStatus.stage === 'save_requested') {
        deliveryStageLabel = '已存草稿 · 待读回核对';
        deliveryStageTone = 'warn';
      } else if (wechatMpStatus.stage === 'permission_missing') {
        deliveryStageLabel = '缺草稿权限 · 可本地导出';
        deliveryStageTone = 'warn';
      } else if (wechatMpStatus.stage === 'failed') {
        deliveryStageLabel = '存入草稿失败';
        deliveryStageTone = 'err';
      } else if (wechatMpStatus.stage === 'configured') {
        deliveryStageLabel = '已配置 · 待存草稿';
        deliveryStageTone = 'muted';
      }
    } else if (devtoStatus) {
      if (devtoStatus.stage === 'saved_verified') {
        deliveryStageLabel = '已核对（未发布）';
        deliveryStageTone = 'ok';
      } else if (devtoStatus.stage === 'saved_pending_verify' || devtoStatus.stage === 'save_requested') {
        deliveryStageLabel = '已存草稿 · 待核对';
        deliveryStageTone = 'warn';
      } else if (devtoStatus.stage === 'failed') {
        deliveryStageLabel = '保存失败';
        deliveryStageTone = 'err';
      } else if (devtoStatus.stage === 'configured') {
        deliveryStageLabel = '已配置 · 待存草稿';
        deliveryStageTone = 'muted';
      }
    } else if (tiktokStatus) {
      if (tiktokStatus.stage === 'sent_to_inbox' && tiktokStatus.uploadStatus === 'SEND_TO_USER_INBOX') {
        deliveryStageLabel = '已送达收件箱';
        deliveryStageTone = 'ok';
      } else if (tiktokStatus.stage === 'timeout_pending_status') {
        deliveryStageLabel = '超时待查状态';
        deliveryStageTone = 'warn';
      } else if (tiktokStatus.stage === 'uploading' || tiktokStatus.stage === 'processing_inbox') {
        deliveryStageLabel = '处理中 · 待确认送达';
        deliveryStageTone = 'warn';
      } else if (tiktokStatus.stage === 'failed') {
        deliveryStageLabel = '上传失败';
        deliveryStageTone = 'err';
      } else if (tiktokStatus.stage === 'authorized') {
        deliveryStageLabel = '已授权 · 待上传';
        deliveryStageTone = 'muted';
      } else if (tiktokStatus.stage === 'configured') {
        deliveryStageLabel = '桥接已配置 · 待授权';
        deliveryStageTone = 'muted';
      }
    } else if (webArticleStatus) {
      if (webArticleStatus.stage === 'draft_verified' && webArticleStatus.draftVerifiedAt) {
        deliveryStageLabel = '同稿重开已核对';
        deliveryStageTone = 'ok';
      } else if (webArticleStatus.stage === 'draft_save_requested') {
        deliveryStageLabel = '已请求存稿 · 待核对';
        deliveryStageTone = 'warn';
      } else if (webArticleStatus.stage === 'filled_awaiting_confirm') {
        deliveryStageLabel = '已填入，待人工确认';
        deliveryStageTone = 'ok';
      } else if (webArticleStatus.stage === 'fallback_exported') {
        deliveryStageLabel = '已导出发布包';
        deliveryStageTone = 'ok';
      } else if (webArticleStatus.stage === 'failed') {
        deliveryStageLabel = '填入受阻 · 可导出包';
        deliveryStageTone = 'warn';
      }
    }

    const draftSupported =
      id === 'douyin' || id === 'kuaishou' || id === 'bilibili' || id === 'wechat-channels'
        ? Boolean(liveStatus?.draftSupported ?? webVideoStatus?.draftSupported)
        : undefined;

    const actions: EditorPlatformActions = {
      disabled: Boolean(busyAction),
      verifyState,
      isVideoPlatform: isVideo,
      isYouTube,
      draftSupported,
      deliveryStageLabel,
      deliveryStageTone,
      onSaveWorkspaceDraft: () => void handleSavePlatformDraft(id),
      onOpenDraftBox: () => handleOpenPlatformDraftBox(id),
      onVerifyReopened: () => void handleVerifyReopened(id),
      onCheckVideoUpload: id === 'wechat-channels' || id === 'douyin' ? () => { void handleCheckVideoUpload(id); } : undefined,
      ...(id === 'csdn' ? {
        csdnRichActive: /^https:\/\/mp\.csdn\.net\/mp_blog\/creation\/editor\/?(?:[?#]|$)/.test(liveStatus?.url ?? ''),
        onOpenCsdnRichEditor: () => {
          const latest = projectRef.current?.drafts.csdn;
          if (!latest || !canOpenCsdnRichFallback(latest)) return;
          window.gaoChuangApi.navigateCard('csdn', CSDN_RICH_EDITOR_URL);
        }
      } : {}),
      onOpenEditorPage: () => {
        if (id === 'youtube') {
          window.gaoChuangApi.focusPlatformCard('youtube');
          return;
        }
        if (id === 'wechat-mp') {
          void window.gaoChuangApi.openWechatMpOfficialPage();
          return;
        }
        if (id === 'devto') {
          void window.gaoChuangApi.openDevtoOfficialPage();
          return;
        }
        if (id === 'tiktok') {
          void window.gaoChuangApi.openExternalUrl(TIKTOK_STUDIO_URL);
          return;
        }
        window.gaoChuangApi.navigateCard(
          id,
          id === 'csdn'
            ? CSDN_MARKDOWN_EDITOR_URL
            : id === 'juejin'
              ? JUEJIN_EDITOR_URL
              : id === 'zhihu'
                ? ZHIHU_EDITOR_URL
                : id === 'douyin'
              ? (projectRef.current?.drafts.douyin.videoAssetId ? DOUYIN_UPLOAD_URL : 'https://creator.douyin.com/creator-micro/home')
              : id === 'kuaishou'
                ? KUAISHOU_UPLOAD_URL
                : id === 'bilibili'
                  ? BILIBILI_UPLOAD_URL
                  : id === 'wechat-channels'
                    ? WECHAT_CHANNELS_UPLOAD_URL
                    : (() => {
                        const cur = projectRef.current;
                        if (!cur) return 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article';
                        if (cur.drafts.xhs.videoAssetId) {
                          return 'https://creator.xiaohongshu.com/publish/publish?target=video';
                        }
                        const hasImgs =
                          resolveXhsImageIds(cur.drafts.xhs, cur.notes, cur.material.images).length > 0 ||
                          cur.drafts.xhs.imageIds.length > 0;
                        return hasImgs
                          ? 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image'
                          : 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=article';
                      })()
        );
      },
      onCopyBody: () => {
        setActivePlatform(id);
        void window.gaoChuangApi.copyText(project.drafts[id].body).then((ok) =>
          setLastFeedback({ ok, message: ok ? '正文已复制。' : '复制正文失败。' }));
      },
      onOpenReview: () => {
        setActivePlatform(id);
        selectSection('review');
      },
      onRewrite: (instruction, paragraphIndex) => void handleRewriteParagraph(id, paragraphIndex, instruction),
      ...(isVideo
        ? {
            onExportPublishBundle: () => void handleExportPublishBundle(id as VideoPlatformId),
            onOpenOfficialCreatorPage: () => void handleOpenOfficialCreatorPage(id as VideoPlatformId),
            ...(id === 'tiktok'
              ? { onFocusNativeCard: () => window.gaoChuangApi.focusPlatformCard('tiktok') }
              : {})
          }
        : id === 'devto'
          ? {
              onExportPublishBundle: () => {
                setActivePlatform('devto');
                void window.gaoChuangApi.devtoExportBundle().then((res) =>
                  setLastFeedback({ ok: res.ok, message: res.message, platform: 'devto' } as AdapterResult)
                );
              },
              onFocusNativeCard: () => window.gaoChuangApi.focusPlatformCard('devto')
            }
          : id === 'wechat-mp'
            ? {
                onFocusNativeCard: () => window.gaoChuangApi.focusPlatformCard('wechat-mp')
              }
            : id === 'juejin' || id === 'zhihu'
              ? {
                  onExportPublishBundle: () => {
                    setActivePlatform(id);
                    void window.gaoChuangApi.exportArticlePublishBundle(id as WebArticlePlatformId).then((res) =>
                      setLastFeedback({ ok: res.ok, message: res.message, platform: id } as AdapterResult)
                    );
                  }
                }
              : {}),
      ...(isYouTube
        ? {
            onStartYouTubeOAuth: () => void handleStartYouTubeOAuth(),
            onFocusYouTubeCard: () => window.gaoChuangApi.focusPlatformCard('youtube'),
            onRetryYouTubeThumbnail: () => void handleRetryYouTubeThumbnail(),
            canRetryYouTubeThumbnail: Boolean(
              ytStatus?.videoId &&
                (ytStatus.stage === 'uploaded_cover_failed' ||
                  (project.drafts.youtube.coverAssetId && !ytStatus.thumbnailApplied))
            ),
            youtubeVideoId: ytStatus?.videoId ?? null,
            youtubeChannelTitle: youtubeAuth?.channelTitle ?? ytStatus?.channelTitle ?? null,
            youtubeAuthorized: Boolean(youtubeAuth?.authorized)
          }
        : {})
    };
    return [id, actions];
  })) as Partial<Record<PlatformId, EditorPlatformActions>>;

  const chooseEditorPlatform = (next: PlatformId) => {
    if (next === activePlatform && !platformTurn.current) return;
    const last = platformTurn.current;
    last?.transition.skipTransition();
    if (typeof document.startViewTransition !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      platformTurn.current = null;
      document.documentElement.classList.remove('gc-editor-turn');
      setActivePlatform(next);
      return;
    }

    const root = document.documentElement;
    const from = KNOWN_PLATFORM_IDS.indexOf(activePlatform);
    const to = KNOWN_PLATFORM_IDS.indexOf(next);
    const rawDelta = to - from;
    const forward = Math.abs(rawDelta) === KNOWN_PLATFORM_IDS.length - 1 ? rawDelta < 0 : rawDelta > 0;
    root.style.setProperty('--gc-turn-dir', forward ? '1' : '-1');
    root.style.setProperty('--gc-turn-edge', forward ? 'right' : 'left');
    root.classList.add('gc-editor-turn');

    const transition = document.startViewTransition(() => {
      if (platformTurn.current?.transition !== transition) return;
      flushSync(() => setActivePlatform(next));
    });
    platformTurn.current = { transition };
    // Interrupted transitions reject ready; they still must not overwrite the last selection.
    void transition.ready.catch(() => {});
    const clear = () => {
      if (platformTurn.current?.transition !== transition) return;
      platformTurn.current = null;
      root.classList.remove('gc-editor-turn');
      root.style.removeProperty('--gc-turn-dir');
      root.style.removeProperty('--gc-turn-edge');
    };
    void transition.finished.then(clear, clear);
  };

  return (
    <FloatingToolDock
      dockState={dockState}
      activeTool={activeTool}
      onChangeDockState={updateDockState}
      onSelectTool={chooseTool}
      aiGenerating={aiGenerating}
      aiStatusText={aiStatusText}
      editorHeader={<EditorPlatformStrip
        selected={activePlatform}
        onSelect={chooseEditorPlatform}
        pending={creatorRuntime.pendingCandidatesByPlatform}
        platformIds={orderedTabs}
        workflowTargets={workflowTargets}
        workflowDotStates={workflowDotStates}
      />}
    >
      {migrationBanner && (
        <div className="notice-box warn" role="status">
          {migrationBanner}
          {!creatorRuntime.readOnlyFutureVersion && <button type="button" onClick={() => setMigrationBanner(null)}>关闭</button>}
        </div>
      )}
      {creatorRuntime.candidateCheckpointWarning && <div className="notice-box warn" role="status">{creatorRuntime.candidateCheckpointWarning}</div>}
      {restoreMissing.length > 0 && (
        <section className="notice-box warn" aria-label="恢复稿的失联素材">
          <strong>旧稿已恢复，但有 {restoreMissing.length} 项素材仍未找到</strong>
          {restoreMissing.map(item => (
            <div key={item.kind + ':' + item.id}>
              <span>{item.name}（{item.platformIds.map(id => PLATFORM_DISPLAY_NAMES[id]).join('、')}）{String(item.reason) === 'file_changed' ? '：源文件内容已变化' : ''}</span>
              <button type="button" disabled={!!busyAction} onClick={() => void handleRelinkRestoredMedia(item)}>重新关联</button>
            </div>
          ))}
          <button type="button" onClick={() => setRestoreMissing([])}>暂不处理</button>
        </section>
      )}
      {section === 'editor' && workflow && project && (
        <WorkflowBatchPanel
          workflow={workflow}
          project={project}
          activePlatform={activePlatform}
          pendingCandidates={creatorRuntime.pendingCandidatesByPlatform}
          workflowWrites={workflowWrites}
          pageStatuses={pageStatuses}
          writing={workflowWriting}
          busy={Boolean(busyAction)}
          readOnly={creatorRuntime.readOnlyFutureVersion}
          addedLocalPlatforms={addedBatchPlatforms}
          onAddLocalPlatform={(platformId) =>
            setAddedBatchPlatforms((prev) => (prev.includes(platformId) ? prev : [...prev, platformId]))
          }
          onRemoveLocalPlatform={(platformId) =>
            setAddedBatchPlatforms((prev) => prev.filter((id) => id !== platformId))
          }
          onSelectEditorPlatform={chooseEditorPlatform}
          onWriteSelected={(selectedItems) => void writeWorkflow(selectedItems)}
          onRetrySinglePlatform={(platformId) => void handleFillPlatform(platformId)}
          onOpenPlatformCard={(platformId) => void handleOpenWorkspaceCard(platformId)}
        />
      )}
      {section === 'editor' && !platformActions[activePlatform] && (
        <div className="dock-editor-offline">
          <span>可先编辑本地草稿</span>
          <button type="button" onClick={() => void window.gaoChuangApi.setPlatformCardOpen(activePlatform, true)}>
            打开工作卡片
          </button>
        </div>
      )}
      <div
        className="creator-root creator-native-dock"
        data-section={section}
        onClickCapture={section === 'editor' || section === 'ai' ? undefined : (event) => {
          if (!(event.target instanceof Element)) return;
          const radio = event.target.closest('input[type="radio"]');
          bounceUtilityControl(radio && !radio.matches(':disabled') ? radio.closest('.ct-model-radio') : event.target.closest('button'));
        }}
        onChangeCapture={section === 'editor' || section === 'ai' ? undefined : (event) => {
          if (event.target instanceof HTMLSelectElement) bounceUtilityControl(event.target);
        }}
        onKeyDownCapture={section !== 'materials' ? undefined : (event) => {
          if (!event.repeat && !event.nativeEvent.isComposing && (event.key === 'Enter' || event.key === ' ') &&
              event.target instanceof HTMLElement && event.target.matches('.ct-material-card')) {
            bounceUtilityControl(event.target, false);
          }
        }}
      >
      {section !== 'editor' && (
        <header className="dock-section-heading">
          <h2>{section === 'materials' ? '素材' : section === 'review' ? '核对与版本' : '模型配置'}</h2>
        </header>
      )}
      {section === 'materials' && (
        <div className="ct-native-import-bar" role="group" aria-label="导入素材">
          <button className="ct-import-chip" type="button" onClick={() => void handleImportNote()}>导入文本</button>
          <button className="ct-import-chip" type="button" onClick={() => void handleImportImages()}>导入图片</button>
          <button className="ct-import-chip" type="button" onClick={async () => {
            const result = await window.gaoChuangApi.importVideoFiles();
            if (result.error) setLastFeedback({ ok: false, message: result.error });
          }}>导入视频</button>
        </div>
      )}
      <CreatorDockPanel
        activeSection={section}
        onSectionChange={selectSection}
        notice={section === 'editor' ? undefined : lastFeedback?.message}
        editor={{
          platforms: editorPlatforms,
          singlePlatformId: activePlatform,
          drafts: project.drafts,
          notes,
          videoNotes: notes.filter((note) => note.kind === 'video'),
          images: project.material.images,
          activeRun,
          latestResults: creatorRuntime.latestResultsByPlatform,
          materialContent: isBundledDemoRelease(project.material.sourcePath) ? '' : project.material.content,
          pendingCandidates: Object.fromEntries(Object.entries(creatorRuntime.pendingCandidatesByPlatform)
            .map(([platform, candidate]) => [platform, candidate.draft])),
          busyByPlatform: {
            xhs: { fill: busyAction === 'fill-xhs', save: busyAction === 'save-xhs', reopen: busyAction === 'verify-xhs' },
            csdn: { fill: busyAction === 'fill-csdn', save: busyAction === 'save-csdn', reopen: busyAction === 'verify-csdn' },
            douyin: { fill: busyAction === 'fill-douyin', save: busyAction === 'save-douyin', reopen: busyAction === 'verify-douyin' },
            kuaishou: {
              fill: busyAction === 'fill-kuaishou',
              compressing: compressingPlatform === 'kuaishou' || workflowWrites.kuaishou?.state === 'compressing',
              save: busyAction === 'save-kuaishou',
              reopen: busyAction === 'verify-kuaishou'
            },
            bilibili: { fill: busyAction === 'fill-bilibili', save: busyAction === 'save-bilibili', reopen: busyAction === 'verify-bilibili' },
            'wechat-channels': { fill: busyAction === 'fill-wechat-channels', save: busyAction === 'save-wechat-channels', reopen: busyAction === 'verify-wechat-channels' },
            juejin: { fill: busyAction === 'fill-juejin', save: busyAction === 'save-juejin', reopen: busyAction === 'verify-juejin' },
            zhihu: { fill: busyAction === 'fill-zhihu', save: busyAction === 'save-zhihu', reopen: busyAction === 'verify-zhihu' },
            youtube: { fill: busyAction === 'youtube-oauth', save: busyAction === 'youtube-cover' }
          },
          onEditDraft: handleUpdateDraft, onToggleNoteBinding: toggleBinding,
          onAcceptCandidate: (id) => void handleAcceptCandidate(id),
          onDismissCandidate: (id) => void handleDismissCandidate(id),
          onExplicitFillWebpage: (id) => void handleFillPlatform(id),
          onSaveDraft: (id) => void handleSaveLocalVersion(id),
          deliveryFeedback: currentDeliveryFeedback,
          onOpenWorkspaceCard: (id) => void handleOpenWorkspaceCard(id),
          onRetryPlatform: (id) => void handleRetryPlatform(id),
          onCancelPlatform: (id) => void handleCancelPlatform(id),
          onOpenMaterials: () => selectSection('materials'),
          onImportVideo: () => void handleImportVideo(),
          onImportImages: () => void handleImportImages(),
          onImportXhsImages: () => void handleImportImages('xhs'),
          platformActions,
          notice: lastFeedback?.message,
          noticeOk: lastFeedback?.ok,
          noticeLocalPreview: Boolean(lastFeedback && 'localPreview' in lastFeedback && lastFeedback.localPreview),
          noticePlatform: lastFeedback && 'platform' in lastFeedback ? lastFeedback.platform : activePlatform,
          kuaishouRestore:
            kuaishouCompression &&
            project &&
            workflowWriteDraftKey(project, 'kuaishou') === kuaishouCompression.effectiveDraftKey &&
            project.revisions.some((r) => r.id === kuaishouCompression.originalRevisionId)
              ? kuaishouCompression
              : null,
          onRestoreKuaishouOriginal: async (revisionId: string) => {
            await handleRestoreRevisionForPlatform(revisionId, 'kuaishou');
            setKuaishouCompression(null);
            setDelivery('kuaishou', 'local', 'success', '已恢复快手图文原稿。');
          }
        }}
        materials={{
          notes, platforms,
          selectedPlatformId: platforms.some(({ platform }) => platform === materialTarget) ? materialTarget : null,
          onSelectTargetPlatform: setMaterialTarget,
          onCreateNote: (input) => void handleCreateNote({ ...input, url: input.href ?? undefined }),
          onUpdateNote: (id, input) => void updateNote(id, input),
          onDeleteNote: (id) => void handleDeleteNote(id),
          onToggleBinding: toggleBinding,
          onNoteDragStart: (event) => {
            const note = project.notes.find((item) => item.id === event.noteId);
            if (!note) return;
            window.gaoChuangApi.startNoteDrag({
              noteId: note.id, title: note.title, kind: note.kind,
              excerpt: note.content.slice(0, 120), accent: 'sky',
              contentX: event.pointer?.x, contentY: event.pointer ? event.pointer.y + 36 : undefined
            });
          },
          onNoteDragMove: (x, y) => window.gaoChuangApi.updateNoteDrag({ contentX: x, contentY: y + 36 }),
          onNoteDragEnd: (x, y) => window.gaoChuangApi.endNoteDrag({ contentX: x, contentY: y + 36 }),
          onPreviewVideo: async (id) => {
            if (!await window.gaoChuangApi.previewMaterialVideo(id)) {
              setLastFeedback({ ok: false, message: '无法打开该视频，请检查系统播放器与素材文件。' });
            }
          },
          onOpenEditor: (id) => { setActivePlatform(id); selectSection('editor'); }
        }}
        review={{
          platforms, drafts: project.drafts, notes, revisions: project.revisions,
          currentRevisionId: project.revisions[0]?.id ?? null,
          selectedPlatformId: actionPlatform ?? null,
          selectedRevisionId: selectedRevision,
          latestResults: creatorRuntime.latestResultsByPlatform,
          materialContent: isBundledDemoRelease(project.material.sourcePath) ? '' : project.material.content,
          onSelectPlatform: setActivePlatform,
          onSelectRevision: setSelectedRevision,
          onRestoreRevision: (id, platformId) => handleRestoreRevisionForPlatform(id, platformId),
          onOpenEditor: (id) => { setActivePlatform(id); selectSection('editor'); }
        }}
        models={{
          settings, pendingAction: modelPending,
          onSetMode: (mode) => void changeModel({ kind: 'mode', mode }),
          onSelectConnection: (id) => { if (id) void changeModel({ kind: 'select', id }); },
          onCreateConnection: (input) => changeModel({ kind: 'save', id: null, input }),
          onUpdateConnection: (id, input) => changeModel({ kind: 'save', id, input }),
          onDeleteConnection: (id) => void changeModel({ kind: 'delete', id }),
          onDiscoverModels: (target) => checkModel('discover', target, window.gaoChuangApi.discoverModels),
          onTestConnection: (target) => checkModel('test', target, window.gaoChuangApi.testModelConnection)
        }}
        composer={{
          open: composerOpen, openPlatforms: platforms, selectedPlatformIds: activeRun?.platformIds ?? [],
          availableNotes: notes, selectedMaterialIds: activeRun?.materialIds ?? [],
          instruction: activeRun?.instruction ?? '', attachments: [], activeRun,
          onToggleOpen: toggleComposer
        }}
      />
      </div>
    </FloatingToolDock>
  );
};
