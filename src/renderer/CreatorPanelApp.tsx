import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  KNOWN_PLATFORM_IDS,
  PLATFORM_DISPLAY_NAMES,
  type CreatorRunSnapshot,
  type CreatorRuntimeState,
  type MaterialNote,
  type WorkspacePlatformCard
} from '../shared/creator-contract';
import { syncReleaseMaterialToNotes } from '../shared/project-migration';
import { summarizeComposerRun } from '../shared/composer-progress';
import { CREATOR_DROP, type CreatorPanelStatePayload } from '../shared/creator-prototype';
import type { AppMenuCommand, ImageAsset, PlatformId, ProjectDocument } from '../shared/types';
import { CreatorBottomDock } from './creator/production';
import { CreatorFlow } from './creator/production/CreatorFlow';
import { toWorkbenchNote } from './creator/note-view';

export const CreatorPanelApp: React.FC = () => {
  const [panelState, setPanelState] = useState<CreatorPanelStatePayload>({
    open: false,
    preview: false,
    bounds: { x: 0, y: 0, ...CREATOR_DROP, radius: 0, compact: false, dpiScale: 1 },
    windowBounds: { x: 0, y: 0, width: 1520, height: 940 },
    dpiScale: 1,
    lastFocusTarget: 'ui',
    restoredFocusTarget: null,
    openPlatforms: []
  });
  const [notes, setNotes] = useState<MaterialNote[]>([]);
  const [images, setImages] = useState<ImageAsset[]>([]);
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>([]);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [promptText, setPromptText] = useState('');
  const [activeRun, setActiveRun] = useState<CreatorRunSnapshot | null>(null);
  const activeRunRef = useRef<CreatorRunSnapshot | null>(null);
  const submitLock = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  const observeRun = useCallback((run: CreatorRunSnapshot | null) => {
    activeRunRef.current = run;
    setActiveRun(run);
  }, []);
  const observeSubmitReply = useCallback((run: CreatorRunSnapshot | undefined) => {
    if (!run) return;
    const observed = activeRunRef.current;
    // A fast local run can finish before the invoke reply. Never replace its result with the initial "running" snapshot.
    if (observed?.requestId === run.requestId || (observed && observed.createdAt > run.createdAt)) return;
    observeRun(run);
  }, [observeRun]);
  const [readOnlyFutureVersion, setReadOnlyFutureVersion] = useState(false);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const userTouchedPlatformSelectionRef = useRef(false);
  const [hydrated, setHydrated] = useState(false);

  const focusPromptInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLTextAreaElement>('.ct-composer-panel textarea')?.focus();
      });
    });
  }, []);

  useEffect(() => {
    if (hydrated && panelState.open && !panelState.preview && document.activeElement === document.body) {
      focusPromptInput();
    }
  }, [hydrated, panelState.open, panelState.preview, focusPromptInput]);

  const syncOpenPlatformSelection = useCallback((openPlatforms: WorkspacePlatformCard[], explicitOnly=false) => {
    const available = openPlatforms.map((p) => p.platform);
    setSelectedPlatforms((prev) => {
      const kept = prev.filter((id) => available.includes(id));
      if (explicitOnly) return kept.length===prev.length?prev:kept;
      if (userTouchedPlatformSelectionRef.current) return prev;
      return kept.length > 0 ? kept : available;
    });
  }, []);

  useEffect(() => {
    let active = true;
    let latestPanel: CreatorPanelStatePayload | undefined;

    async function init() {
      const [info, initialPanel, loadedProject, runtime, draft] = await Promise.all([
        window.gaoChuangApi.getBootstrapInfo(),
        window.gaoChuangApi.getCreatorPanelState(),
        window.gaoChuangApi.loadProject(),
        window.gaoChuangApi.getCreatorRuntimeState(),
        window.gaoChuangApi.getCreatorComposerDraft()
      ]);
      if (!active) return;
      document.documentElement.dataset.theme = info.theme;
      // A toggle may have arrived while the project and draft were loading.
      const panel = latestPanel ?? initialPanel;
      setPanelState(panel);
      const savedSelection = draft?.platformIds;
      const available = panel.openPlatforms.map((card) => card.platform);
      userTouchedPlatformSelectionRef.current = savedSelection != null;
      setSelectedPlatforms(savedSelection == null ? (panel.restrictToOpenPlatforms ? [] : available) : savedSelection.filter((id) => panel.restrictToOpenPlatforms ? available.includes(id) : KNOWN_PLATFORM_IDS.includes(id)));
      const availableNotes = new Set((loadedProject.notes || []).map((note) => note.id));
      setSelectedNoteIds((draft?.materialIds ?? []).filter((id) => availableNotes.has(id)));
      setPromptText(draft?.instruction ?? '');
      setHydrated(true);
      setNotes(loadedProject.notes || []);
      setImages(loadedProject.material.images);
      if (!activeRunRef.current) observeRun(runtime.activeRun);
      setReadOnlyFutureVersion(runtime.readOnlyFutureVersion);
    }

    void init();

    const offPanel = window.gaoChuangApi.onCreatorPanelStateChanged((next) => {
      latestPanel = next;
      setPanelState(next);
      syncOpenPlatformSelection(next.openPlatforms,next.restrictToOpenPlatforms);
    });

    const offFocusInput = window.gaoChuangApi.onCreatorPanelFocusInput(() => {
      focusPromptInput();
    });

    const offProject = window.gaoChuangApi.onProjectUpdated((proj: ProjectDocument) => {
      const nextNotes = proj.notes || [];
      setNotes(nextNotes);
      setImages(proj.material.images);
      const validIds = new Set(nextNotes.map((n) => n.id));
      setSelectedNoteIds((prev) => prev.filter((id) => validIds.has(id)));
    });

    const offRuntime = window.gaoChuangApi.onCreatorRuntimeStateChanged((state: CreatorRuntimeState) => {
      observeRun(state.activeRun);
      setReadOnlyFutureVersion(state.readOnlyFutureVersion);
    });

    const offMenu = window.gaoChuangApi.onMenuCommand((cmd: AppMenuCommand) => {
      if (cmd === 'theme-light') {
        document.documentElement.dataset.theme = 'light';
      } else if (cmd === 'theme-dark') {
        document.documentElement.dataset.theme = 'dark';
      }
    });

    return () => {
      active = false;
      offPanel();
      offFocusInput();
      offProject();
      offRuntime();
      offMenu();
    };
  }, [focusPromptInput, observeRun, syncOpenPlatformSelection]);

  useEffect(() => {
    if (hydrated) window.gaoChuangApi.saveCreatorComposerDraft({
      instruction: promptText, materialIds: selectedNoteIds,
      platformIds: userTouchedPlatformSelectionRef.current ? selectedPlatforms : null
    });
  }, [hydrated, promptText, selectedNoteIds, selectedPlatforms]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && e.key === 'Escape' && panelState.open) {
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

  const handleImportVideo = useCallback(async () => {
    const res = await window.gaoChuangApi.importVideoFiles();
    if (res.error) {
      setSubmitMessage(res.error);
      return;
    }
    if (res.noteIds.length > 0) {
      setSelectedNoteIds((prev) => [...new Set([...prev, ...res.noteIds])]);
      setSubmitMessage(`已导入 ${res.noteIds.length} 段本地视频并关联到本次创作。`);
    }
  }, []);

  const handleToggleMaterial = useCallback((noteId: string) => {
    setSelectedNoteIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : [...prev, noteId]
    );
  }, []);

  const handleSubmitRun = useCallback(async () => {
    if (readOnlyFutureVersion || submitLock.current || (summarizeComposerRun(activeRunRef.current)?.running ?? 0) > 0) return;
    if (selectedPlatforms.length === 0) {
      setSubmitMessage('请至少选择一个创作平台。');
      return;
    }
    const text = promptText.trim();
    if (!text && selectedNoteIds.length === 0) {
      setSubmitMessage('请输入创作指令，或先在左栏导入/新建素材便签。');
      return;
    }

    submitLock.current = true;
    setSubmitting(true);
    setSubmitMessage(null);
    try {
      const res = await window.gaoChuangApi.runCreatorWorkflow({
        instruction: text, materialIds: selectedNoteIds, platformIds: selectedPlatforms
      });
      if (!res.accepted) {
        setSubmitMessage(res.message || '未能开始创作，请检查指令和所选平台。');
      } else {
        observeSubmitReply(res.snapshot);
      }
    } catch {
      setSubmitMessage('未能提交。指令和选择已保留，请重试。');
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }, [observeSubmitReply, promptText, readOnlyFutureVersion, selectedNoteIds, selectedPlatforms]);

  const handleCancelRun = useCallback(async (platformId?: PlatformId) => {
    await window.gaoChuangApi.cancelCreatorRun({
      ...(activeRun?.requestId ? { requestId: activeRun.requestId } : {}),
      ...(platformId ? { platformIds: [platformId] } : {})
    });
  }, [activeRun?.requestId]);

  const handleRetryPlatform = useCallback(async (platformId: PlatformId) => {
    if (readOnlyFutureVersion || submitLock.current || (summarizeComposerRun(activeRunRef.current)?.running ?? 0) > 0) return;
    submitLock.current = true;
    setSubmitting(true);
    setSubmitMessage(null);
    try {
      const res = await window.gaoChuangApi.retryCreatorPlatform({
        platformId,
        ...(activeRun?.requestId ? { requestId: activeRun.requestId } : {})
      });
      if (!res.accepted) {
        setSubmitMessage(res.message || `重试 ${PLATFORM_DISPLAY_NAMES[platformId]} 失败。`);
      } else {
        observeSubmitReply(res.snapshot);
      }
    } catch {
      setSubmitMessage('重试请求未提交，请稍后重试。');
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }, [activeRun?.requestId, observeSubmitReply, readOnlyFutureVersion]);

  const importAttachments = async () => {
    const imported = await window.gaoChuangApi.importImageFiles();
    if (imported.canceled || imported.images.length === 0) return;
    const project = await window.gaoChuangApi.loadProject();
    const images = new Map(project.material.images.map((image) => [image.id, image]));
    for (const image of imported.images) images.set(image.id, image);
    const saved = await window.gaoChuangApi.saveProject(syncReleaseMaterialToNotes({
      ...project, material: { ...project.material, images: [...images.values()] }
    }));
    if (!saved.ok) {
      setSubmitMessage(saved.error ?? '附件保存失败。');
      return;
    }
    setNotes(saved.project.notes);
    setImages(saved.project.material.images);
    const ids = new Set(imported.images.map((image) => image.id));
    setSelectedNoteIds((previous) => [...new Set([
      ...previous,
      ...saved.project.notes.filter((note) => note.imageAssetId && ids.has(note.imageAssetId)).map((note) => note.id)
    ])]);
  };

  if (!hydrated) {
    return null;
  }

  const unopenedVideoPlatforms = KNOWN_PLATFORM_IDS.filter(
    (pid) => !panelState.openPlatforms.some((p) => p.platform === pid)
  );

  return (
    <CreatorFlow
      open={panelState.open}
      preview={panelState.preview}
      motionId={panelState.motionId}
      onExpand={() => window.gaoChuangApi.setCreatorPanelOpen(true, 'pill-click')}
      onPreview={(open) => window.gaoChuangApi.setCreatorPanelOpen(open, 'preview')}
      onPin={() => window.gaoChuangApi.setCreatorPanelOpen(true, 'pin')}
    >
      <div className="creator-root creator-native-view">
        {(readOnlyFutureVersion || submitMessage) && (
          <div className="creator-native-notice" role="status">
            {readOnlyFutureVersion ? '当前项目为只读，创作与保存暂不可用。' : submitMessage}
          </div>
        )}
        <CreatorBottomDock
          open
          compact={panelState.bounds.compact}
          openPlatforms={panelState.openPlatforms}
          unopenedVideoPlatforms={unopenedVideoPlatforms}
          selectedPlatformIds={selectedPlatforms}
          availableNotes={notes.map((note) => toWorkbenchNote(note, images))}
          selectedMaterialIds={selectedNoteIds}
          instruction={promptText}
          attachments={notes.filter((note) => selectedNoteIds.includes(note.id)).map((note) => ({
            id: note.id, name: note.title, kind: note.kind === 'text' ? 'note' : note.kind
          }))}
          activeRun={activeRun}
          submitting={submitting}
          readOnly={readOnlyFutureVersion}
          onReviewDraft={(platformId) => window.gaoChuangApi.openDockForPlatformReview(platformId)}
          onToggleOpen={(open) => window.gaoChuangApi.setCreatorPanelOpen(open, 'pill-click')}
          onChangeInstruction={setPromptText}
          onTogglePlatform={handleTogglePlatform}
          onRefreshPlatformStatus={window.gaoChuangApi.refreshCreatorPlatformStatus}
          onOpenPlatformCard={panelState.restrictToOpenPlatforms ? undefined : handleTogglePlatform}
          onToggleMaterial={handleToggleMaterial}
          onAddAttachment={() => { if (!readOnlyFutureVersion) void importAttachments(); }}
          onImportVideo={() => { if (!readOnlyFutureVersion) void handleImportVideo(); }}
          onRemoveAttachment={handleToggleMaterial}
          onSubmitRun={() => { if (!readOnlyFutureVersion) void handleSubmitRun(); }}
          onCancelRun={(platform) => void handleCancelRun(platform)}
          onRetryPlatform={(platform) => void handleRetryPlatform(platform)}
          onClose={(reason) => window.gaoChuangApi.setCreatorPanelOpen(false, reason)}
        />
      </div>
    </CreatorFlow>
  );
};
