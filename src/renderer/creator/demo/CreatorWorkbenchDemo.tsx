import { useEffect, useMemo, useRef, useState } from 'react';
import type { DraftRevision, PlatformDraft, PlatformId } from '../../../shared/types';
import { CreatorIcon } from '../Icon';
import { CreatorBottomDock, CreatorDockPanel } from '../production';
import type {
  ComposerAttachment,
  CreatorComposerProps,
  ConnectionInput,
  ConnectionTarget,
  ConnectionTestSummary,
  ConnectionView,
  CreatorPlatformResult,
  CreatorRunSnapshot,
  DraftReopenRequest,
  EditorPlatformBusy,
  ModelListEntry,
  ModelPendingAction,
  ModelSettingsView,
  NoteDraftInput,
  NoteDragStartEvent,
  WorkbenchNote,
  WorkbenchSectionId
} from '../production/types';
import { WorkspaceSample } from '../WorkspaceSample';
import { PLATFORM_CATALOG } from '../sample-data';
import type { PlatformEdit, SamplePlatformId } from '../types';
import {
  buildWorkspacePlatforms,
  cloneDraft,
  createDemoRevisions,
  DEMO_ATTACHMENTS,
  DEMO_ATTACHMENT_POOL,
  DEMO_CURRENT_REVISION_ID,
  DEMO_DRAFTS,
  DEMO_NOTES,
  DEMO_SETTINGS
} from './sample-workbench-data';

type ThemeName = 'light' | 'dark';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

function nowIso(): string {
  return new Date().toISOString();
}

function cloneNote(note: WorkbenchNote): WorkbenchNote {
  return {
    ...note,
    boundPlatformIds: [...note.boundPlatformIds],
    placement: { ...note.placement }
  };
}

function cloneSettings(settings: ModelSettingsView): ModelSettingsView {
  return {
    ...settings,
    connections: settings.connections.map((connection) => ({
      ...connection,
      models: connection.models.map((model) => ({ ...model })),
      lastTest: connection.lastTest ? { ...connection.lastTest } : null
    }))
  };
}

function emptyDraft(platformId: PlatformId): PlatformDraft {
  return {
    platform: platformId,
    title: '',
    body: '',
    topics: [],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  };
}

function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function platformName(platformId: PlatformId): string {
  return platformId === 'xhs' ? '小红书' : 'CSDN';
}

function mergeDiscoveredModels(
  existing: ModelListEntry[],
  discovered: ModelListEntry[]
): ModelListEntry[] {
  const manual = existing.filter((model) => model.source === 'manual');
  return [
    ...discovered,
    ...manual.filter((model) => !discovered.some((candidate) => candidate.id === model.id))
  ];
}

function buildGeneratedDraft(
  platformId: PlatformId,
  instruction: string,
  base: PlatformDraft,
  noteTitles: string[],
  modelLabel: string
): PlatformDraft {
  const noteLine = noteTitles.length > 0 ? `\n\n> 引用素材：${noteTitles.join('、')}` : '';
  const instructionLine = `\n\n> 本次指令：${instruction || '仅使用已选素材'}`;
  const seedTitle = base.title.trim() || '双平台创作工作台';
  const title =
    platformId === 'xhs'
      ? Array.from(`AI 初稿：${seedTitle}`).slice(0, 20).join('')
      : `AI 初稿：${seedTitle}`;
  return {
    ...base,
    title,
    body: `${base.body}${noteLine}${instructionLine}`,
    updatedAt: nowIso(),
    generatedBy: 'llm',
    modelLabel
  };
}

export const CreatorWorkbenchDemo = () => {
  const [theme, setTheme] = useState<ThemeName>('light');
  const [reduceMotion, setReduceMotion] = useState(false);
  const [compact, setCompact] = useState(() => window.innerWidth < 900);
  const [activeSection, setActiveSection] = useState<WorkbenchSectionId>('editor');
  const [debugOpen, setDebugOpen] = useState(false);
  const [platformIds, setPlatformIds] = useState<PlatformId[]>(['xhs', 'csdn']);
  const [drafts, setDrafts] = useState<Record<PlatformId, PlatformDraft>>({
    xhs: cloneDraft(DEMO_DRAFTS.xhs),
    csdn: cloneDraft(DEMO_DRAFTS.csdn),
    douyin: cloneDraft(DEMO_DRAFTS.douyin),
    youtube: cloneDraft(DEMO_DRAFTS.youtube),
    kuaishou: cloneDraft(DEMO_DRAFTS.kuaishou),
    bilibili: cloneDraft(DEMO_DRAFTS.bilibili),
    'wechat-channels': cloneDraft(DEMO_DRAFTS['wechat-channels']),
    'wechat-mp': cloneDraft(DEMO_DRAFTS['wechat-mp'])
  });
  const [notes, setNotes] = useState<WorkbenchNote[]>(() => DEMO_NOTES.map(cloneNote));
  const [revisions, setRevisions] = useState<DraftRevision[]>(() => createDemoRevisions());
  const [currentRevisionId, setCurrentRevisionId] = useState<string | null>(
    DEMO_CURRENT_REVISION_ID
  );
  const [settings, setSettings] = useState<ModelSettingsView>(() => cloneSettings(DEMO_SETTINGS));
  const [busyByPlatform, setBusyByPlatform] = useState<
    Partial<Record<PlatformId, EditorPlatformBusy>>
  >({});
  const [reopenRequests, setReopenRequests] = useState<
    Partial<Record<PlatformId, DraftReopenRequest>>
  >({});
  const [materialTarget, setMaterialTarget] = useState<PlatformId | null>('xhs');
  const [reviewPlatformId, setReviewPlatformId] = useState<PlatformId | null>('xhs');
  const [reviewRevisionId, setReviewRevisionId] = useState<string | null>(
    DEMO_CURRENT_REVISION_ID
  );

  const [composerOpen, setComposerOpen] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [selectedPlatformIds, setSelectedPlatformIds] = useState<PlatformId[]>(['xhs', 'csdn']);
  const [selectedMaterialIds, setSelectedMaterialIds] = useState<string[]>([
    'note-demo-fact',
    'note-demo-shot'
  ]);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>(() =>
    DEMO_ATTACHMENTS.map((attachment) => ({ ...attachment }))
  );
  const [activeRun, setActiveRun] = useState<CreatorRunSnapshot | null>(null);
  const [pendingCandidates, setPendingCandidates] = useState<
    Partial<Record<PlatformId, PlatformDraft>>
  >({});
  const [modelPending, setModelPending] = useState<ModelPendingAction | null>(null);

  const [notice, setNotice] = useState('');
  const noticeTimerRef = useRef<number | null>(null);
  const timersRef = useRef(new Map<PlatformId, { requestId: string; timer: number }>());
  const latestRequestRef = useRef<Partial<Record<PlatformId, string>>>({});
  const editedDuringRunRef = useRef(new Set<PlatformId>());
  const runCounterRef = useRef(0);
  const modelTimerRef = useRef<number | null>(null);

  const showNotice = (message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice('');
      noticeTimerRef.current = null;
    }, 3400);
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const onResize = () => setCompact(window.innerWidth < 900);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      timersRef.current.forEach(({ timer }) => window.clearTimeout(timer));
      timersRef.current.clear();
      if (modelTimerRef.current !== null) window.clearTimeout(modelTimerRef.current);
    };
  }, []);

  const platforms = useMemo(() => buildWorkspacePlatforms(platformIds), [platformIds]);

  useEffect(() => {
    setSelectedPlatformIds((previous) => previous.filter((id) => platformIds.includes(id)));
  }, [platformIds]);

  useEffect(() => {
    setReviewPlatformId((previous) =>
      previous && platformIds.includes(previous) ? previous : platformIds[0] ?? null
    );
    setMaterialTarget((previous) =>
      previous && platformIds.includes(previous) ? previous : platformIds[0] ?? null
    );
  }, [platformIds]);

  const samplePlatforms = useMemo(
    () => PLATFORM_CATALOG.filter((platform) => platformIds.includes(platform.id)),
    [platformIds]
  );

  const sampleEdits = useMemo<Record<SamplePlatformId, PlatformEdit>>(() => {
    const build = (platformId: SamplePlatformId): PlatformEdit => {
      const draft = drafts[platformId];
      return {
        platformId,
        title: draft.title,
        body: draft.body,
        topics: draft.topics,
        noteIds: notes
          .filter((note) => note.boundPlatformIds.includes(platformId))
          .map((note) => note.id),
        reviewedAt: platformId === 'xhs' ? '2026-12-02 10:24' : null,
        updatedAt: draft.updatedAt ? draft.updatedAt.replace('T', ' ').slice(0, 16) : '尚未保存'
      };
    };
    return { xhs: build('xhs'), csdn: build('csdn') };
  }, [drafts, notes]);

  const currentModelLabel = () => {
    const connection =
      settings.connections.find((item) => item.id === settings.activeConnectionId) ??
      settings.connections[0];
    return connection ? `${connection.name} · ${connection.model}` : '本地结构化生成';
  };

  const updateRunResult = (
    requestId: string,
    platformId: PlatformId,
    patch: Partial<CreatorPlatformResult>
  ) => {
    setActiveRun((previous) => {
      if (!previous || previous.requestId !== requestId) return previous;
      const current = previous.results[platformId];
      if (!current) return previous;
      const nextResults = {
        ...previous.results,
        [platformId]: { ...current, ...patch }
      };
      const finished = previous.platformIds.every((id) => {
        const status = nextResults[id]?.status;
        return status === 'succeeded' || status === 'failed' || status === 'aborted' || status === 'stale';
      });
      return {
        ...previous,
        results: nextResults,
        finishedAt: finished ? nowIso() : previous.finishedAt
      };
    });
  };

  const startPlatformRun = (
    requestId: string,
    platformId: PlatformId,
    instructionText: string,
    baseDraft: PlatformDraft,
    noteTitles: string[],
    delayIndex: number
  ) => {
    const existing = timersRef.current.get(platformId);
    if (existing) {
      window.clearTimeout(existing.timer);
      timersRef.current.delete(platformId);
    }
    latestRequestRef.current[platformId] = requestId;
    updateRunResult(requestId, platformId, {
      status: 'running',
      startedAt: nowIso(),
      finishedAt: undefined,
      error: undefined
    });

    const timer = window.setTimeout(() => {
      const current = timersRef.current.get(platformId);
      if (!current || current.requestId !== requestId) return;
      if (latestRequestRef.current[platformId] !== requestId) return;
      timersRef.current.delete(platformId);

      const generated = buildGeneratedDraft(
        platformId,
        instructionText,
        baseDraft,
        noteTitles,
        currentModelLabel()
      );
      const conflict = editedDuringRunRef.current.has(platformId);

      if (conflict) {
        setPendingCandidates((previous) => ({ ...previous, [platformId]: generated }));
      } else {
        setDrafts((previous) => ({ ...previous, [platformId]: generated }));
      }

      updateRunResult(requestId, platformId, {
        status: 'succeeded',
        draft: generated,
        conflictWithManualEdit: conflict,
        finishedAt: nowIso(),
        latencyMs: 680 + delayIndex * 210,
        modeUsed: 'llm',
        modelLabel: currentModelLabel()
      });
      showNotice(
        conflict
          ? `${platformName(platformId)} 有新候选稿：先接受才会覆盖当前编辑栏。`
          : `${platformName(platformId)} 生成完成，结果已回传编辑栏。`
      );
    }, 760 + delayIndex * 280);

    timersRef.current.set(platformId, { requestId, timer });
  };

  const handleEditDraft = (platformId: PlatformId, next: PlatformDraft) => {
    setDrafts((previous) => ({ ...previous, [platformId]: next }));
    const status = activeRun?.results[platformId]?.status;
    if (status === 'running' || status === 'pending') {
      editedDuringRunRef.current.add(platformId);
    }
  };

  const handleToggleNoteBinding = (noteId: string, platformId: PlatformId) => {
    setNotes((previous) =>
      previous.map((note) =>
        note.id === noteId
          ? {
              ...note,
              boundPlatformIds: note.boundPlatformIds.includes(platformId)
                ? note.boundPlatformIds.filter((id) => id !== platformId)
                : [...note.boundPlatformIds, platformId],
              updatedAt: nowIso()
            }
          : note
      )
    );
  };

  const handleAcceptCandidate = (platformId: PlatformId) => {
    const candidate = pendingCandidates[platformId];
    if (!candidate) return;
    const nextDrafts = { ...drafts, [platformId]: cloneDraft(candidate) };
    setDrafts(nextDrafts);
    const revision: DraftRevision = {
      id: `rev-adopt-${Date.now().toString(36)}`,
      createdAt: nowIso(),
      reason: `采纳 ${platformName(platformId)} AI 候选稿`,
      platform: platformId,
      xhs: cloneDraft(nextDrafts.xhs),
      csdn: cloneDraft(nextDrafts.csdn)
    };
    setRevisions((previous) => [revision, ...previous].slice(0, 25));
    setCurrentRevisionId(revision.id);
    setPendingCandidates((previous) => {
      const next = { ...previous };
      delete next[platformId];
      return next;
    });
    showNotice(`已采纳 ${platformName(platformId)} 候选稿，并写入一条新快照。`);
  };

  const handleDismissCandidate = (platformId: PlatformId) => {
    setPendingCandidates((previous) => {
      const next = { ...previous };
      delete next[platformId];
      return next;
    });
    showNotice(`已保留 ${platformName(platformId)} 当前手稿，候选稿未覆盖。`);
  };

  const handleExplicitFillWebpage = (platformId: PlatformId) => {
    showNotice(
      `已发出填入回调：${platformName(platformId)}。演示不会写入真实网页，也不会点击发布。`
    );
  };

  const handleRetryPlatform = (platformId: PlatformId) => {
    if (!activeRun) return;
    editedDuringRunRef.current.delete(platformId);
    startPlatformRun(
      activeRun.requestId,
      platformId,
      activeRun.instruction,
      drafts[platformId] ?? emptyDraft(platformId),
      notes.filter((note) => activeRun.materialIds.includes(note.id)).map((note) => note.title),
      0
    );
    showNotice(`已单独重试 ${platformName(platformId)}。`);
  };

  const handleCancelRun = (platformId?: PlatformId) => {
    if (!activeRun) return;
    const targets = platformId ? [platformId] : activeRun.platformIds;
    targets.forEach((id) => {
      const entry = timersRef.current.get(id);
      if (entry) {
        window.clearTimeout(entry.timer);
        timersRef.current.delete(id);
      }
    });
    setActiveRun((previous) => {
      if (!previous) return previous;
      const nextResults = { ...previous.results };
      targets.forEach((id) => {
        const current = nextResults[id];
        if (!current) return;
        if (current.status !== 'running' && current.status !== 'pending') return;
        nextResults[id] = {
          ...current,
          status: 'aborted',
          finishedAt: nowIso(),
          error: { code: 'ABORTED', message: '用户取消', retryable: true }
        };
      });
      const finished = previous.platformIds.every((id) => {
        const status = nextResults[id]?.status;
        return status === 'succeeded' || status === 'failed' || status === 'aborted' || status === 'stale';
      });
      return {
        ...previous,
        results: nextResults,
        finishedAt: finished ? nowIso() : previous.finishedAt
      };
    });
    showNotice(platformId ? `已取消 ${platformName(platformId)}。` : '已取消全部运行。');
  };

  const handleSubmitRun = () => {
    const trimmed = instruction.trim();
    if (selectedPlatformIds.length === 0) {
      showNotice('请至少选择一个已打开的平台。');
      return;
    }
    if (!trimmed && selectedMaterialIds.length === 0) {
      showNotice('请输入指令，或至少勾选一条素材。');
      return;
    }

    timersRef.current.forEach(({ timer }) => window.clearTimeout(timer));
    timersRef.current.clear();
    latestRequestRef.current = {};
    editedDuringRunRef.current.clear();

    runCounterRef.current += 1;
    const requestId = `demo-run-${runCounterRef.current}`;
    const startedAt = nowIso();
    const targetIds = [...selectedPlatformIds];
    const results: Partial<Record<PlatformId, CreatorPlatformResult>> = {};
    targetIds.forEach((platformId) => {
      results[platformId] = {
        requestId,
        platformId,
        platformEpoch: runCounterRef.current,
        status: 'pending',
        startedAt
      };
    });
    setActiveRun({
      requestId,
      instruction: trimmed,
      materialIds: [...selectedMaterialIds],
      platformIds: targetIds,
      createdAt: startedAt,
      finishedAt: null,
      results
    });
    setPendingCandidates((previous) => {
      const next = { ...previous };
      targetIds.forEach((id) => delete next[id]);
      return next;
    });

    const noteTitles = notes
      .filter((note) => selectedMaterialIds.includes(note.id))
      .map((note) => note.title);

    targetIds.forEach((platformId, index) => {
      startPlatformRun(
        requestId,
        platformId,
        trimmed,
        drafts[platformId] ?? emptyDraft(platformId),
        noteTitles,
        index
      );
    });
    showNotice(
      `已发出运行事件：${targetIds.map(platformName).join(' + ')}。演示只更新本地编辑栏。`
    );
  };

  const handleTogglePlatform = (platformId: PlatformId) => {
    setSelectedPlatformIds((previous) =>
      previous.includes(platformId)
        ? previous.filter((id) => id !== platformId)
        : [...previous, platformId]
    );
  };

  const handleToggleMaterial = (noteId: string) => {
    setSelectedMaterialIds((previous) =>
      previous.includes(noteId)
        ? previous.filter((id) => id !== noteId)
        : [...previous, noteId]
    );
  };

  const handleAddAttachment = () => {
    const next = DEMO_ATTACHMENT_POOL.find(
      (candidate) => !attachments.some((attachment) => attachment.id === candidate.id)
    );
    if (!next) {
      showNotice('演示附件已经全部加入。');
      return;
    }
    setAttachments((previous) => [...previous, { ...next }]);
    showNotice(`已加入附件：${next.name}。`);
  };

  const handleRemoveAttachment = (attachmentId: string) => {
    setAttachments((previous) => previous.filter((attachment) => attachment.id !== attachmentId));
  };

  const handleCreateNote = (input: NoteDraftInput) => {
    const stamp = nowIso();
    const note: WorkbenchNote = {
      id: `note-demo-${Date.now().toString(36)}`,
      kind: input.kind,
      tone: input.tone ?? 'amber',
      title: input.title,
      content: input.content,
      href: input.href ?? null,
      sourcePath: null,
      meta: input.meta,
      placement: { kind: 'tray' },
      boundPlatformIds: [],
      createdAt: stamp,
      updatedAt: stamp
    };
    setNotes((previous) => [note, ...previous]);
    showNotice(`已新建便签：${note.title}。`);
  };

  const handleUpdateNote = (noteId: string, input: NoteDraftInput) => {
    setNotes((previous) =>
      previous.map((note) =>
        note.id === noteId
          ? {
              ...note,
              kind: input.kind,
              title: input.title,
              content: input.content,
              href: input.href ?? null,
              meta: input.meta ?? note.meta,
              tone: input.tone ?? note.tone,
              updatedAt: nowIso()
            }
          : note
      )
    );
    showNotice('便签已更新。');
  };

  const handleDeleteNote = (noteId: string) => {
    setNotes((previous) => previous.filter((note) => note.id !== noteId));
    setSelectedMaterialIds((previous) => previous.filter((id) => id !== noteId));
    showNotice('便签已删除。');
  };

  const handleNoteDragStart = (event: NoteDragStartEvent) => {
    showNotice(
      `拖放起点事件：${event.title} · ${
        event.pointer ? `${Math.round(event.pointer.x)}, ${Math.round(event.pointer.y)}` : '无指针坐标'
      }`
    );
  };

  const handleRestoreRevision = (revisionId: string) => {
    const revision = revisions.find((item) => item.id === revisionId);
    if (!revision) return;
    const preRestore: DraftRevision = {
      id: `rev-restore-${Date.now().toString(36)}`,
      createdAt: nowIso(),
      reason: `恢复前快照（来自「${revision.reason}」）`,
      platform: 'both',
      xhs: cloneDraft(drafts.xhs),
      csdn: cloneDraft(drafts.csdn)
    };
    setRevisions((previous) => [preRestore, ...previous].slice(0, 25));
    setDrafts((previous) => ({
      ...previous,
      xhs: cloneDraft(revision.xhs),
      csdn: cloneDraft(revision.csdn)
    }));
    setCurrentRevisionId(revision.id);
    setReviewRevisionId(revision.id);
    showNotice(`已恢复到「${revision.reason}」，并保留恢复前快照。`);
  };

  const handleSetMode = (mode: ModelSettingsView['mode']) => {
    setSettings((previous) => ({ ...previous, mode }));
  };

  const handleSelectConnection = (connectionId: string | null) => {
    setSettings((previous) => ({ ...previous, activeConnectionId: connectionId }));
  };

  const handleCreateConnection = (input: ConnectionInput) => {
    const stamp = nowIso();
    const models: ModelListEntry[] = input.model
      ? [{ id: input.model, source: 'manual' }]
      : [];
    const connection: ConnectionView = {
      id: `conn-demo-${Date.now().toString(36)}`,
      name: input.name,
      protocol: input.protocol,
      baseUrl: input.protocol === 'gemini' ? GEMINI_BASE_URL : input.baseUrl,
      model: input.model,
      vision: input.vision,
      models,
      hasApiKey: input.apiKey.action === 'set',
      keyStorage: input.apiKey.action === 'set' ? 'safe-storage' : 'none',
      keyNeedsReentry: false,
      lastTest: null,
      updatedAt: stamp
    };
    setSettings((previous) => ({
      ...previous,
      activeConnectionId: previous.activeConnectionId ?? connection.id,
      connections: [...previous.connections, connection]
    }));
    showNotice(`已添加连接：${connection.name}。`);
  };

  const handleUpdateConnection = (connectionId: string, input: ConnectionInput) => {
    let endpointChanged = false;
    setSettings((previous) => ({
      ...previous,
      connections: previous.connections.map((connection) => {
        if (connection.id !== connectionId) return connection;
        endpointChanged =
          input.protocol !== connection.protocol ||
          normalizeUrl(input.baseUrl) !== normalizeUrl(connection.baseUrl);
        const next: ConnectionView = {
          ...connection,
          name: input.name,
          protocol: input.protocol,
          baseUrl: input.baseUrl,
          model: input.model,
          vision: input.vision,
          updatedAt: nowIso()
        };
        if (input.apiKey.action === 'set') {
          next.hasApiKey = true;
          next.keyStorage = 'safe-storage';
          next.keyNeedsReentry = false;
        } else if (input.apiKey.action === 'clear') {
          next.hasApiKey = false;
          next.keyStorage = 'none';
          next.keyNeedsReentry = false;
        }
        if (endpointChanged) {
          next.lastTest = null;
          next.models = next.models.filter((model) => model.source === 'manual');
          if (next.hasApiKey) next.keyNeedsReentry = true;
        }
        if (input.model && !next.models.some((model) => model.id === input.model)) {
          next.models = [...next.models, { id: input.model, source: 'manual' }];
        }
        return next;
      })
    }));
    showNotice(
      endpointChanged
        ? '连接已更新：端点变更已清空旧测试与远端模型，请重新输入 Key 并测试。'
        : '连接已更新。'
    );
  };

  const handleDeleteConnection = (connectionId: string) => {
    setSettings((previous) => ({
      ...previous,
      activeConnectionId:
        previous.activeConnectionId === connectionId ? null : previous.activeConnectionId,
      connections: previous.connections.filter((connection) => connection.id !== connectionId)
    }));
    showNotice('连接已删除；如果删除的是当前连接，不会自动改选。');
  };

  const handleDiscoverModels = (target: ConnectionTarget) => {
    if (modelTimerRef.current !== null) window.clearTimeout(modelTimerRef.current);
    const connectionId = target.kind === 'saved' ? target.id : target.baseId ?? null;
    setModelPending({ kind: 'discover', connectionId });
    modelTimerRef.current = window.setTimeout(() => {
      modelTimerRef.current = null;
      setModelPending(null);
      if (!connectionId) {
        showNotice('草稿连接已模拟发现 3 个模型；保存后可再次发现。');
        return;
      }
      setSettings((previous) => ({
        ...previous,
        connections: previous.connections.map((connection) => {
          if (connection.id !== connectionId) return connection;
          const discovered: ModelListEntry[] =
            connection.protocol === 'gemini'
              ? [
                  { id: 'gemini-2.5-flash', source: 'discovered' },
                  { id: 'gemini-2.5-pro', source: 'discovered' }
                ]
              : [
                  { id: 'deepseek-chat', source: 'discovered' },
                  { id: 'deepseek-reasoner', source: 'discovered' },
                  { id: 'gpt-4.1-mini', source: 'discovered' }
                ];
          const nextModels = mergeDiscoveredModels(connection.models, discovered);
          return {
            ...connection,
            models: nextModels,
            model: connection.model || nextModels[0]?.id || '',
            updatedAt: nowIso()
          };
        })
      }));
      showNotice('模型列表已更新；发现结果与手填项已合并。');
    }, 620);
  };

  const handleTestConnection = (target: ConnectionTarget) => {
    if (modelTimerRef.current !== null) window.clearTimeout(modelTimerRef.current);
    const saved =
      target.kind === 'saved'
        ? settings.connections.find((connection) => connection.id === target.id) ?? null
        : target.baseId
          ? settings.connections.find((connection) => connection.id === target.baseId) ?? null
          : null;
    const connectionId = target.kind === 'saved' ? target.id : target.baseId ?? null;
    setModelPending({ kind: 'test', connectionId });
    const name = saved?.name ?? (target.kind === 'draft' ? target.input.name : '草稿连接');
    const baseUrl =
      target.kind === 'draft'
        ? target.input.protocol === 'gemini'
          ? GEMINI_BASE_URL
          : target.input.baseUrl
        : saved?.baseUrl ?? '';
    const model =
      target.kind === 'draft' ? target.input.model : saved?.model ?? '';
    const hasKey =
      target.kind === 'draft'
        ? target.input.apiKey.action === 'set' || Boolean(saved?.hasApiKey)
        : Boolean(saved?.hasApiKey);

    modelTimerRef.current = window.setTimeout(() => {
      modelTimerRef.current = null;
      setModelPending(null);
      const localFailure = name.includes('Ollama') || baseUrl.includes('11434');
      const ok = hasKey && !localFailure;
      const summary: ConnectionTestSummary = {
        ok,
        model: model || '未选择模型',
        latencyMs: ok ? 240 + Math.round(Math.random() * 260) : 0,
        attempts: 1,
        testedAt: nowIso(),
        error: ok
          ? undefined
          : {
              kind: localFailure ? 'network' : 'auth',
              message: localFailure
                ? '连接被拒绝，请确认本地服务已启动'
                : '缺少 API Key 或授权失败',
              retryable: true
            }
      };
      if (connectionId) {
        setSettings((previous) => ({
          ...previous,
          connections: previous.connections.map((connection) =>
            connection.id === connectionId
              ? { ...connection, lastTest: summary, updatedAt: nowIso() }
              : connection
          )
        }));
      }
      showNotice(
        ok
          ? `${name} 测试通过（${summary.latencyMs} ms，模型 ${summary.model}）。`
          : `${name} 测试失败：${summary.error?.message ?? '未返回详细原因'}。`
      );
    }, 820);
  };

  const handleSaveDraft = (platformId: PlatformId) => {
    setBusyByPlatform((previous) => ({
      ...previous,
      [platformId]: { ...previous[platformId], save: true }
    }));
    window.setTimeout(() => {
      setBusyByPlatform((previous) => ({
        ...previous,
        [platformId]: { ...previous[platformId], save: false }
      }));
      showNotice(`${platformName(platformId)} 已保存到本地草稿，尚未填入平台网页。`);
    }, 480);
  };

  const handleRequestReopenDraft = (platformId: PlatformId) => {
    setReopenRequests((previous) => ({
      ...previous,
      [platformId]: {
        platformId,
        savedAt: nowIso(),
        hasUnsavedChanges: true,
        reason: '从本地草稿箱读取'
      }
    }));
  };

  const handleConfirmReopenDraft = (platformId: PlatformId) => {
    setReopenRequests((previous) => {
      const next = { ...previous };
      delete next[platformId];
      return next;
    });
    showNotice(`${platformName(platformId)} 已重新打开本地草稿；当前编辑已被替换。`);
  };

  const handleCancelReopenDraft = (platformId: PlatformId) => {
    setReopenRequests((previous) => {
      const next = { ...previous };
      delete next[platformId];
      return next;
    });
    showNotice(`已保留 ${platformName(platformId)} 当前编辑，未重新打开。`);
  };

  const handleAddPlatform = (platformId: PlatformId) => {
    setPlatformIds((previous) =>
      previous.includes(platformId) ? previous : [...previous, platformId]
    );
    setSelectedPlatformIds((previous) =>
      previous.includes(platformId) ? previous : [...previous, platformId]
    );
    showNotice(`已把${platformName(platformId)}加入调试工作区。`);
  };

  const handleRemovePlatform = (platformId: PlatformId) => {
    setPlatformIds((previous) => previous.filter((id) => id !== platformId));
    setSelectedPlatformIds((previous) => previous.filter((id) => id !== platformId));
    showNotice(`已从调试工作区移除${platformName(platformId)}。`);
  };

  const debugWorkspace = (
    <WorkspaceSample
      platforms={samplePlatforms}
      edits={sampleEdits}
      onAddPlatform={(platformId) => handleAddPlatform(platformId)}
      onRemovePlatform={(platformId) => handleRemovePlatform(platformId)}
      onOpenEditor={() => setActiveSection('editor')}
    />
  );

  const composerProps: CreatorComposerProps = {
    open: composerOpen,
    compact,
    openPlatforms: platforms,
    selectedPlatformIds,
    availableNotes: notes,
    selectedMaterialIds,
    instruction,
    attachments,
    activeRun,
    onToggleOpen: setComposerOpen,
    onChangeInstruction: setInstruction,
    onTogglePlatform: handleTogglePlatform,
    onToggleMaterial: handleToggleMaterial,
    onAddAttachment: handleAddAttachment,
    onRemoveAttachment: handleRemoveAttachment,
    onSubmitRun: handleSubmitRun,
    onCancelRun: handleCancelRun,
    onRetryPlatform: handleRetryPlatform,
    onClose: () => setComposerOpen(false)
  };

  return (
    <div className="creator-root" data-reduce-motion={reduceMotion ? 'true' : 'false'}>
      <header className="creator-topbar">
        <div className="creator-brand">
          <span className="creator-logo" aria-hidden="true">
            稿
          </span>
          <div>
            <strong>稿窗 · 创作工作台</strong>
            <span>第三批 · 窄左栏 + 独立底部视图 · 演示数据</span>
          </div>
        </div>

        <div className="creator-top-actions">
          <span className="creator-build-badge">第三批 · 受控组件</span>
          <button
            type="button"
            className={`creator-motion-toggle ${debugOpen ? 'is-active' : ''}`}
            aria-pressed={debugOpen}
            onClick={() => setDebugOpen((previous) => !previous)}
          >
            <CreatorIcon name="workspace" size={15} />
            {debugOpen ? '返回窄左栏' : '调试工作区'}
          </button>
          <div className="creator-theme-toggle" role="group" aria-label="明暗主题">
            <button
              type="button"
              className={theme === 'light' ? 'is-active' : ''}
              aria-pressed={theme === 'light'}
              onClick={() => {
                if (theme !== 'light') setTheme('light');
              }}
            >
              <CreatorIcon name="sun" size={15} />
              浅色
            </button>
            <button
              type="button"
              className={theme === 'dark' ? 'is-active' : ''}
              aria-pressed={theme === 'dark'}
              onClick={() => {
                if (theme !== 'dark') setTheme('dark');
              }}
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

      {debugOpen ? (
        <main className="creator-stage" style={{ margin: '14px 16px 16px' }}>
          <header className="creator-stage-head">
            <div className="creator-stage-title">
              <span className="ct-eyebrow">调试入口</span>
              <h1>调试工作区</h1>
              <p>
                保留第一批工作区样板，仅用于调试平台增删和动态列表；正式应用不要挂载这个入口。
              </p>
            </div>
            <button
              type="button"
              className="ct-btn ct-btn-ghost ct-btn-sm"
              onClick={() => setDebugOpen(false)}
            >
              返回窄左栏
            </button>
          </header>
          <div className="creator-stage-body">{debugWorkspace}</div>
        </main>
      ) : (
        <CreatorDockPanel
          activeSection={activeSection}
          showRail
          showHeader
          onSectionChange={(section) => {
            setActiveSection(section);
            if (section === 'ai') setComposerOpen(true);
          }}
          notice={notice}
          editor={{
            platforms,
            drafts,
            notes,
            activeRun,
            pendingCandidates,
            reviewedAt: { xhs: '2026-12-02T10:24:00.000Z' },
            busyByPlatform,
            reopenRequests,
            onEditDraft: handleEditDraft,
            onToggleNoteBinding: handleToggleNoteBinding,
            onAcceptCandidate: handleAcceptCandidate,
            onDismissCandidate: handleDismissCandidate,
            onExplicitFillWebpage: handleExplicitFillWebpage,
            onSaveDraft: handleSaveDraft,
            onRequestReopenDraft: handleRequestReopenDraft,
            onConfirmReopenDraft: handleConfirmReopenDraft,
            onCancelReopenDraft: handleCancelReopenDraft,
            onRetryPlatform: handleRetryPlatform,
            onCancelPlatform: handleCancelRun,
            onOpenMaterials: () => setActiveSection('materials')
          }}
          materials={{
            notes,
            platforms,
            selectedPlatformId: materialTarget,
            onSelectTargetPlatform: setMaterialTarget,
            onCreateNote: handleCreateNote,
            onUpdateNote: handleUpdateNote,
            onDeleteNote: handleDeleteNote,
            onToggleBinding: handleToggleNoteBinding,
            onNoteDragStart: handleNoteDragStart,
            onOpenEditor: () => setActiveSection('editor')
          }}
          review={{
            platforms,
            drafts,
            notes,
            revisions,
            currentRevisionId,
            selectedPlatformId: reviewPlatformId,
            selectedRevisionId: reviewRevisionId,
            onSelectPlatform: (platformId) => {
              setReviewPlatformId(platformId);
              setReviewRevisionId(currentRevisionId);
            },
            onSelectRevision: setReviewRevisionId,
            onRestoreRevision: handleRestoreRevision,
            onOpenEditor: () => setActiveSection('editor')
          }}
          models={{
            settings,
            pendingAction: modelPending,
            onSetMode: handleSetMode,
            onSelectConnection: handleSelectConnection,
            onCreateConnection: handleCreateConnection,
            onUpdateConnection: handleUpdateConnection,
            onDeleteConnection: handleDeleteConnection,
            onDiscoverModels: handleDiscoverModels,
            onTestConnection: handleTestConnection
          }}
          composer={composerProps}
        />
      )}

      <CreatorBottomDock {...composerProps} />
    </div>
  );
};
