import { useEffect, useMemo, useRef, useState } from 'react';
import type { DraftRevision, PlatformDraft, PlatformId } from '../../../shared/types';
import { CreatorWorkbench } from '../production';
import type {
  AgentSettingsV2View,
  ComposerAttachment,
  ConnectionFormInput,
  ConnectionFormPatch,
  ConnectionTarget,
  CreatorPlatformResult,
  CreatorRunSnapshot,
  ModelConnectionView,
  ModelEntry,
  ModelPendingAction,
  NoteDraftInput,
  NoteDragStartEvent,
  WorkbenchNote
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

function cloneSettings(settings: AgentSettingsV2View): AgentSettingsV2View {
  return {
    ...settings,
    connections: settings.connections.map((connection) => ({
      ...connection,
      models: connection.models.map((model) => ({ ...model })),
      lastTest: connection.lastTest ? { ...connection.lastTest } : undefined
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

function maskKey(value: string): string {
  const tail = value.trim().slice(-4);
  return tail ? `••••${tail}` : '••••';
}

function platformName(platformId: PlatformId): string {
  return platformId === 'xhs' ? '小红书' : 'CSDN';
}

function mergeRemoteModels(existing: ModelEntry[], remote: ModelEntry[]): ModelEntry[] {
  const manual = existing.filter((model) => model.source === 'manual');
  const visionById = new Map(existing.map((model) => [model.id, model.vision]));
  const mergedRemote = remote.map((model) => ({
    ...model,
    vision: visionById.get(model.id) ?? model.vision
  }));
  return [
    ...mergedRemote,
    ...manual.filter((model) => !mergedRemote.some((candidate) => candidate.id === model.id))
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
  const [activeSection, setActiveSection] = useState<string>('editor');
  const [platformIds, setPlatformIds] = useState<PlatformId[]>(['xhs', 'csdn']);
  const [drafts, setDrafts] = useState<Record<PlatformId, PlatformDraft>>({
    xhs: cloneDraft(DEMO_DRAFTS.xhs),
    csdn: cloneDraft(DEMO_DRAFTS.csdn)
  });
  const [notes, setNotes] = useState<WorkbenchNote[]>(() => DEMO_NOTES.map(cloneNote));
  const [revisions, setRevisions] = useState<DraftRevision[]>(() => createDemoRevisions());
  const [currentRevisionId, setCurrentRevisionId] = useState<string | null>(
    DEMO_CURRENT_REVISION_ID
  );
  const [settings, setSettings] = useState<AgentSettingsV2View>(() => cloneSettings(DEMO_SETTINGS));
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
    setDrafts({
      xhs: cloneDraft(revision.xhs),
      csdn: cloneDraft(revision.csdn)
    });
    setCurrentRevisionId(revision.id);
    setReviewRevisionId(revision.id);
    showNotice(`已恢复到「${revision.reason}」，并保留恢复前快照。`);
  };

  const handleSetMode = (mode: AgentSettingsV2View['mode']) => {
    setSettings((previous) => ({ ...previous, mode }));
  };

  const handleSelectConnection = (connectionId: string | null) => {
    setSettings((previous) => ({ ...previous, activeConnectionId: connectionId }));
  };

  const handleCreateConnection = (input: ConnectionFormInput) => {
    const stamp = nowIso();
    const models: ModelEntry[] =
      input.models ??
      (input.model ? [{ id: input.model, source: 'manual', vision: 'unknown' }] : []);
    const connection: ModelConnectionView = {
      id: `conn-demo-${Date.now().toString(36)}`,
      name: input.name,
      protocol: input.protocol,
      baseUrl: input.protocol === 'gemini' ? GEMINI_BASE_URL : input.baseUrl ?? '',
      model: input.model,
      models,
      hasApiKey: input.apiKey?.action === 'set',
      apiKeyHint: input.apiKey?.action === 'set' ? maskKey(input.apiKey.value) : null,
      keyStorage: input.apiKey?.action === 'set' ? 'encrypted' : 'none',
      createdAt: stamp,
      updatedAt: stamp
    };
    setSettings((previous) => ({
      ...previous,
      activeConnectionId: previous.activeConnectionId ?? connection.id,
      connections: [...previous.connections, connection]
    }));
    showNotice(`已添加连接：${connection.name}。`);
  };

  const handleUpdateConnection = (connectionId: string, patch: ConnectionFormPatch) => {
    const { apiKey, models, ...rest } = patch;
    setSettings((previous) => ({
      ...previous,
      connections: previous.connections.map((connection) => {
        if (connection.id !== connectionId) return connection;
        const endpointChanged =
          (rest.protocol !== undefined && rest.protocol !== connection.protocol) ||
          (rest.baseUrl !== undefined &&
            normalizeUrl(rest.baseUrl) !== normalizeUrl(connection.baseUrl));
        const next: ModelConnectionView = {
          ...connection,
          updatedAt: nowIso()
        };
        if (rest.name !== undefined) next.name = rest.name;
        if (rest.model !== undefined) next.model = rest.model;
        if (rest.protocol !== undefined) next.protocol = rest.protocol;
        if (rest.baseUrl !== undefined) next.baseUrl = rest.baseUrl;
        if (apiKey?.action === 'set') {
          next.hasApiKey = true;
          next.apiKeyHint = maskKey(apiKey.value);
          next.keyStorage = 'encrypted';
        } else if (apiKey?.action === 'clear') {
          next.hasApiKey = false;
          next.apiKeyHint = null;
          next.keyStorage = 'none';
        }
        if (models) next.models = models;
        if (endpointChanged) {
          next.lastTest = undefined;
          next.models = next.models.filter((model) => model.source === 'manual');
        }
        return next;
      })
    }));
    showNotice(
      patch.protocol !== undefined || patch.baseUrl !== undefined
        ? '连接已更新：端点变更已清空旧测试与远端模型，请重新测试。'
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

  const handleListRemoteModels = (target: ConnectionTarget) => {
    if (modelTimerRef.current !== null) window.clearTimeout(modelTimerRef.current);
    const connectionId = target.kind === 'saved' ? target.id : target.baseId ?? null;
    setModelPending({ kind: 'list-models', connectionId });
    modelTimerRef.current = window.setTimeout(() => {
      modelTimerRef.current = null;
      setModelPending(null);
      if (!connectionId) {
        showNotice('草稿连接已模拟拉取 3 个模型；保存后可再次拉取。');
        return;
      }
      setSettings((previous) => ({
        ...previous,
        connections: previous.connections.map((connection) => {
          if (connection.id !== connectionId) return connection;
          const remote: ModelEntry[] =
            connection.protocol === 'gemini'
              ? [
                  { id: 'gemini-2.5-flash', source: 'remote', vision: 'yes' },
                  { id: 'gemini-2.5-pro', source: 'remote', vision: 'yes' }
                ]
              : [
                  { id: 'deepseek-chat', source: 'remote', vision: 'no' },
                  { id: 'deepseek-reasoner', source: 'remote', vision: 'no' },
                  { id: 'gpt-4.1-mini', source: 'remote', vision: 'yes' }
                ];
          const nextModels = mergeRemoteModels(connection.models, remote);
          return {
            ...connection,
            models: nextModels,
            model: connection.model || nextModels[0]?.id || '',
            updatedAt: nowIso()
          };
        })
      }));
      showNotice('模型列表已更新；远端结果与手填项已合并。');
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
          : target.input.baseUrl ?? ''
        : saved?.baseUrl ?? '';
    const model =
      target.kind === 'draft' ? target.input.model : saved?.model ?? '';
    const hasKey =
      target.kind === 'draft'
        ? target.input.apiKey?.action === 'set' || Boolean(saved?.hasApiKey)
        : Boolean(saved?.hasApiKey);

    modelTimerRef.current = window.setTimeout(() => {
      modelTimerRef.current = null;
      setModelPending(null);
      const localFailure = name.includes('Ollama') || baseUrl.includes('11434');
      const ok = hasKey && !localFailure;
      const summary = {
        at: nowIso(),
        ok,
        model: model || '未选择模型',
        latencyMs: ok ? 240 + Math.round(Math.random() * 260) : undefined,
        errorKind: ok ? undefined : localFailure ? 'NETWORK_ERROR' : 'AUTH_MISSING',
        message: ok
          ? '已生成 16 token 测试文本'
          : localFailure
            ? '连接被拒绝，请确认本地服务已启动'
            : '缺少 API Key 或授权失败'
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
          : `${name} 测试失败：${summary.message}。`
      );
    }, 820);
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

  return (
    <CreatorWorkbench
      activeSection={activeSection}
      onSectionChange={(sectionId) => {
        setActiveSection(sectionId);
        if (sectionId === 'ai') setComposerOpen(true);
      }}
      extraSections={[
        {
          id: 'debug-workspace',
          label: '调试工作区',
          hint: '第一批样板入口',
          description:
            '保留第一批工作区样板，仅用于调试平台增删和动态列表；正式应用挂载时不要传入这个入口。',
          badge: '调试 · 样板',
          content: debugWorkspace
        }
      ]}
      notice={notice}
      theme={theme}
      onToggleTheme={() => setTheme((previous) => (previous === 'light' ? 'dark' : 'light'))}
      reduceMotion={reduceMotion}
      onToggleReduceMotion={() => setReduceMotion((previous) => !previous)}
      buildBadge="第二批 · 受控组件"
      editor={{
        platforms,
        drafts,
        notes,
        activeRun,
        pendingCandidates,
        onEditDraft: handleEditDraft,
        onToggleNoteBinding: handleToggleNoteBinding,
        onAcceptCandidate: handleAcceptCandidate,
        onDismissCandidate: handleDismissCandidate,
        onExplicitFillWebpage: handleExplicitFillWebpage,
        onRetryPlatform: handleRetryPlatform,
        onCancelPlatform: handleCancelRun,
        onOpenMaterials: () => setActiveSection('materials'),
        onOpenReview: () => setActiveSection('review')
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
        onListRemoteModels: handleListRemoteModels,
        onTestConnection: handleTestConnection
      }}
      composer={{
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
      }}
    />
  );
};
