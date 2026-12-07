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
import type { CreatorPanelStatePayload } from '../shared/creator-prototype';
import type { AppMenuCommand, ImageAsset, PlatformId, ProjectDocument } from '../shared/types';
import { CreatorBottomDock } from './creator/production';
import { toWorkbenchNote } from './creator/note-view';

export const CreatorPanelApp: React.FC = () => {
  const [panelState, setPanelState] = useState<CreatorPanelStatePayload>({
    open: false,
    bounds: { x: 0, y: 0, width: 220, height: 42, radius: 21, compact: false, dpiScale: 1 },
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
  const [readOnlyFutureVersion, setReadOnlyFutureVersion] = useState(false);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const userTouchedPlatformSelectionRef = useRef(false);

  const focusPromptInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLTextAreaElement>('.ct-composer-panel textarea')?.focus();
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
      setImages(loadedProject.material.images);
      setActiveRun(runtime.activeRun);
      setReadOnlyFutureVersion(runtime.readOnlyFutureVersion);
    }

    void init();

    const offPanel = window.gaoChuangApi.onCreatorPanelStateChanged((next) => {
      setPanelState(next);
      syncOpenPlatformSelection(next.openPlatforms);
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

    return () => {
      active = false;
      offPanel();
      offFocusInput();
      offProject();
      offRuntime();
      offMenu();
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

  const handleOpenPlatformCard = useCallback(async (platform: PlatformId) => {
    userTouchedPlatformSelectionRef.current = true;
    await window.gaoChuangApi.setPlatformCardOpen(platform, true);
    setSelectedPlatforms((prev) => (prev.includes(platform) ? prev : [...prev, platform]));
    setSubmitMessage(`已打开 ${PLATFORM_DISPLAY_NAMES[platform]} 卡片并加入本次生成目标。`);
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

  if (!panelState.open) {
    return null;
  }

  const unopenedVideoPlatforms = KNOWN_PLATFORM_IDS.filter(
    (pid) => !panelState.openPlatforms.some((p) => p.platform === pid)
  );

  return (
    <div className="creator-root creator-native-view">
      {panelState.open && (readOnlyFutureVersion || submitMessage) && (
        <div className="creator-native-notice" role="status">
          {readOnlyFutureVersion ? '当前项目为只读，创作与保存暂不可用。' : submitMessage}
        </div>
      )}
      <CreatorBottomDock
        open={panelState.open}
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
        onToggleOpen={(open) => window.gaoChuangApi.setCreatorPanelOpen(open, 'pill-click')}
        onChangeInstruction={setPromptText}
        onTogglePlatform={handleTogglePlatform}
        onOpenPlatformCard={(platform) => { void handleOpenPlatformCard(platform); }}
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
  );
};
