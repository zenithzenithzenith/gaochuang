import { preparePlainTextDraftForPlatform } from '../shared/markdown-plain';
import type {
  AgentSettings,
  ImageAsset,
  PlatformDraft,
  PlatformId,
  ReleaseMaterial
} from '../shared/types';
import {
  isVideoPlatformId,
  KNOWN_PLATFORM_IDS,
  PLATFORM_DISPLAY_NAMES,
  type CreatorCancelRequest,
  type CreatorError,
  type CreatorErrorCode,
  type CreatorModelMaterialItem,
  type CreatorModelPlatformInput,
  type CreatorModelPlatformOutput,
  type CreatorModelService,
  type CreatorPlatformExecutor,
  type CreatorPlatformResult,
  type CreatorRetryPlatformRequest,
  type CreatorRunEvent,
  type CreatorRunRequest,
  type CreatorRunSnapshot,
  type CreatorRunSubmitInput,
  type CreatorRunSubmitResponse,
  type CreatorRuntimeState,
  type MaterialNote,
  type PendingDraftCandidate,
  type ProjectDocumentV3,
  type WorkspacePlatformCard
} from '../shared/creator-contract';
import { isBundledDemoRelease, runPlatformFactCheck } from '../shared/fact-check';
import { adaptSharedArticle } from './services/creator-model';
import type { CreatorSessionCheckpoint, CreatorSharedArticleCheckpoint } from '../shared/creator-session';
import { buildRevisionDraftMap, collectRevisionMedia, createEmptyDraft, formatLocalTimestamp, MAX_PROJECT_REVISIONS } from '../shared/project-migration';
import { generateLocalDraftForPlatform, generatePlatformDrafts, rewritePlatformDraft } from './agent';
import type { SaveProjectResult } from './project-disk-store';

const LOCAL_MODEL_LABEL = '本地结构化生成器（未连接外部大模型）';

function nowIso(): string {
  return new Date().toISOString();
}

function makeRequestId(): string {
  return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function createAbortError(message = '生成任务已取消'): CreatorError {
  return {
    code: 'ABORTED',
    message,
    retryable: true
  };
}

function normalizeExecutorError(err: unknown, aborted: boolean): CreatorError {
  if (aborted) {
    return createAbortError();
  }
  if (err && typeof err === 'object') {
    const rec = err as Partial<CreatorError> & { name?: string; message?: string };
    if (rec.name === 'AbortError') {
      return createAbortError(rec.message || '生成任务已取消');
    }
    if (typeof rec.code === 'string' && typeof rec.message === 'string') {
      return {
        code: rec.code as CreatorErrorCode,
        message: rec.message,
        retryable: typeof rec.retryable === 'boolean' ? rec.retryable : true,
        ...(typeof rec.httpStatus === 'number' ? { httpStatus: rec.httpStatus } : {})
      };
    }
    if (rec.name === 'TimeoutError') {
      return {
        code: 'TIMEOUT',
        message: rec.message || '单平台生成超时',
        retryable: true
      };
    }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return {
        code: 'INTERNAL_ERROR',
        message: rec.message.trim(),
        retryable: true
      };
    }
  }
  return {
    code: 'INTERNAL_ERROR',
    message: typeof err === 'string' && err.trim() ? err.trim() : '单平台生成发生未知错误',
    retryable: true
  };
}

function buildReleaseMaterialFromInput(input: CreatorModelPlatformInput): {
  material: ReleaseMaterial;
  selectedImageIds: string[];
} {
  const sections: string[] = [];
  const selectedImageIds: string[] = [];
  const syntheticImages: ImageAsset[] = [];
  let primaryTitle = '';

  for (const item of input.materials) {
    if (item.kind === 'image') {
      const imgId = item.imageAssetId || item.id;
      if (!selectedImageIds.includes(imgId)) {
        selectedImageIds.push(imgId);
      }
      syntheticImages.push({
        id: imgId,
        name: item.title || item.imageNames?.[0] || imgId,
        path: item.sourcePath || item.content || item.title,
        sizeBytes: 0
      });
      if (item.content && item.content !== item.sourcePath && item.content !== item.title) {
        sections.push(`[配图说明] ${item.title}\n${item.content}`);
      }
      continue;
    }

    if (!primaryTitle && item.title.trim()) {
      primaryTitle = item.title.trim();
    }

    if (item.kind === 'link') {
      const urlLine = item.url ? `链接：${item.url}` : '';
      const body = [item.title, urlLine, item.content].filter(Boolean).join('\n');
      if (body.trim()) sections.push(body.trim());
    } else if (item.kind === 'video') {
      const body = [`[视频素材] ${item.title}`, item.content].filter(Boolean).join('\n');
      if (body.trim()) sections.push(body.trim());
    } else {
      const body = item.content.trim() || item.title.trim();
      if (body) sections.push(body);
    }
  }

  // Writing instructions control generation; a local renderer cannot use them as facts.
  const combinedContent = input.rewriteScope
    ? sections.join('\n\n') || input.currentDraft.body
    : sections.join('\n\n');

  if (!primaryTitle) {
    const firstLine = combinedContent
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .find(Boolean);
    primaryTitle = firstLine ? firstLine.slice(0, 36) : '创作草稿';
  }

  // Fallback to available image IDs when no explicit image note was selected
  const effectiveImages: ImageAsset[] =
    syntheticImages.length > 0
      ? syntheticImages
      : input.availableImageIds.map((id, idx) => ({
          id,
          name: `image_${idx + 1}.png`,
          path: '',
          sizeBytes: 0
        }));

  return {
    material: {
      title: primaryTitle,
      sourcePath: null,
      content: combinedContent,
      importedAt: null,
      images: effectiveImages
    },
    selectedImageIds
  };
}

/**
 * Default Batch-2 single-platform executor backed by the existing local structured generator.
 * Pure Node/TS function (zero Electron imports) matching DeepAI's CreatorModelService contract,
 * so Codex can swap in DeepAI's independent model service cleanly during integration.
 */
export function createLocalStructuredExecutor(): CreatorPlatformExecutor {
  return async (input: CreatorModelPlatformInput): Promise<CreatorModelPlatformOutput> => {
    const startedMs = Date.now();
    if (input.signal.aborted) {
      return {
        ok: false,
        platformId: input.platformId,
        modeUsed: 'structured-local',
        modelLabel: LOCAL_MODEL_LABEL,
        error: createAbortError(),
        latencyMs: Date.now() - startedMs
      };
    }

    const { material, selectedImageIds } = buildReleaseMaterialFromInput(input);
    if (!material.content.trim() && !input.rewriteScope) {
      return {
        ok: false, platformId: input.platformId, modeUsed: 'structured-local', modelLabel: LOCAL_MODEL_LABEL,
        error: { code: 'INVALID_REQUEST', message: '本地示例需要一份文字素材；若要仅凭指令创作，请配置外部模型。', retryable: false },
        latencyMs: Date.now() - startedMs
      };
    }
    const localOnlySettings: AgentSettings = {
      ...input.settings,
      mode: 'structured-local'
    };

    const otherPlatform: PlatformId = input.platformId === 'xhs' ? 'csdn' : 'xhs';
    const placeholderOtherDraft: PlatformDraft = {
      platform: otherPlatform,
      title: '',
      body: '',
      topics: [],
      imageIds: [],
      updatedAt: null,
      generatedBy: 'manual',
      modelLabel: ''
    };

    let producedDraft: PlatformDraft | undefined;
    let modeUsed: 'llm' | 'structured-local' = 'structured-local';
    let modelLabel = LOCAL_MODEL_LABEL;
    let notice: string | undefined;
    let errText: string | undefined;

    if (input.rewriteScope) {
      const res = await rewritePlatformDraft(
        {
          platform: input.platformId,
          draft: input.currentDraft,
          material,
          paragraphIndex: input.rewriteScope.paragraphIndex,
          instruction: input.instruction
        },
        localOnlySettings
      );
      modeUsed = res.modeUsed;
      modelLabel = res.modelLabel || LOCAL_MODEL_LABEL;
      notice = res.notice;
      errText = res.error;
      if (!res.ok) {
        return {
          ok: false,
          platformId: input.platformId,
          modeUsed,
          modelLabel,
          factCheck: res.factCheck,
          error: {
            code: /超出范围/.test(res.error ?? '') ? 'INVALID_REQUEST' : 'INTERNAL_ERROR',
            message: res.error || '本地改写失败',
            retryable: false
          },
          latencyMs: Date.now() - startedMs
        };
      }
      if (res.noChange) {
        return {
          ok: true,
          noChange: true,
          platformId: input.platformId,
          modeUsed: 'structured-local',
          modelLabel,
          factCheck: res.factCheck,
          notice: res.notice || '本地规则未改动，可换个要求或手动编辑。',
          latencyMs: Date.now() - startedMs
        };
      }
      producedDraft = res.draft ?? (input.platformId === 'xhs' ? res.xhs : input.platformId === 'csdn' ? res.csdn : undefined);
    } else if (isVideoPlatformId(input.platformId)) {
      producedDraft = generateLocalDraftForPlatform(
        input.platformId,
        material,
        input.instruction,
        input.currentDraft
      );
    } else if (
      input.platformId === 'wechat-mp' ||
      input.platformId === 'devto' ||
      input.platformId === 'juejin' ||
      input.platformId === 'zhihu'
    ) {
      // 公众号、DEV、稀土掘金与知乎专栏走各自独立的本地结构化文章生成器，不能落入只产出 xhs/csdn 的通用分支。
      producedDraft = generateLocalDraftForPlatform(
        input.platformId,
        material,
        input.instruction,
        input.currentDraft
      );
    } else {
      const res = await generatePlatformDrafts(
        {
          material,
          instruction: input.instruction,
          target: input.platformId,
          currentDrafts:
            input.platformId === 'xhs'
              ? { xhs: input.currentDraft, csdn: placeholderOtherDraft }
              : { xhs: placeholderOtherDraft, csdn: input.currentDraft }
        },
        localOnlySettings
      );
      modeUsed = res.modeUsed;
      modelLabel = res.modelLabel || LOCAL_MODEL_LABEL;
      notice = res.notice;
      errText = res.error;
      producedDraft = input.platformId === 'xhs' ? res.xhs : res.csdn;
    }

    if (input.signal.aborted) {
      return {
        ok: false,
        platformId: input.platformId,
        modeUsed: 'structured-local',
        modelLabel: LOCAL_MODEL_LABEL,
        error: createAbortError(),
        latencyMs: Date.now() - startedMs
      };
    }

    if (!producedDraft) {
      return {
        ok: false,
        platformId: input.platformId,
        modeUsed,
        modelLabel,
        error: {
          code: 'INTERNAL_ERROR',
          message: errText || '本地结构化生成失败',
          retryable: true
        },
        latencyMs: Date.now() - startedMs
      };
    }

    const firstVideoMaterial = input.materials.find((m) => m.kind === 'video');
    const firstImageMaterial = input.materials.find((m) => m.kind === 'image');

    // Preserve explicit image selection for article platforms, or video/cover asset IDs for video platforms
    const finalImageIds = isVideoPlatformId(input.platformId)
      ? input.currentDraft.imageIds
      : selectedImageIds.length > 0
        ? selectedImageIds
        : input.currentDraft.imageIds.length > 0
          ? [...input.currentDraft.imageIds]
          : [...input.availableImageIds];

    const finalDraft: PlatformDraft = {
      ...producedDraft,
      platform: input.platformId,
      imageIds: finalImageIds,
      ...(isVideoPlatformId(input.platformId)
        ? {
            videoAssetId: input.currentDraft.videoAssetId ?? firstVideoMaterial?.id ?? null,
            coverAssetId: input.currentDraft.coverAssetId ?? firstImageMaterial?.imageAssetId ?? null
          }
        : {}),
      ...(input.platformId === 'devto'
        ? {
            canonicalUrl: input.currentDraft.canonicalUrl ?? producedDraft.canonicalUrl ?? null,
            coverImageUrl: input.currentDraft.coverImageUrl ?? producedDraft.coverImageUrl ?? null
          }
        : {})
    };

    const readyDraft = (input.rewriteScope || input.sharedArticle)
      ? finalDraft
      : preparePlainTextDraftForPlatform(input.platformId, finalDraft);
    const factCheck = runPlatformFactCheck(material.content, input.platformId, readyDraft);
    const missingCmdCount = factCheck.missingCommands?.length ?? 0;
    const missingCmdNotice =
      missingCmdCount > 0 && input.platformId === 'kuaishou'
        ? `受快手字数上限限制，有 ${missingCmdCount} 条命令正文未包含，请在审稿反馈核对。`
        : undefined;
    const combinedNotice = [notice, missingCmdNotice].filter(Boolean).join(' ') || undefined;

    return {
      ok: true,
      platformId: input.platformId,
      modeUsed: 'structured-local',
      modelLabel,
      draft: readyDraft,
      factCheck,
      ...(combinedNotice ? { notice: combinedNotice } : {}),
      latencyMs: Date.now() - startedMs
    };
  };
}

export function createLocalCreatorModelService(): CreatorModelService {
  const executor = createLocalStructuredExecutor();
  return {
    generateForPlatform: executor
  };
}

export interface CreatorOrchestratorDeps {
  shareArticleInBatch?: boolean;
  getOpenPlatforms: () => WorkspacePlatformCard[];
  getProject: () => ProjectDocumentV3;
  saveProject: (
    project: ProjectDocumentV3,
    revisionReason?: string,
    revisionPlatform?: PlatformId | 'both' | 'all'
  ) => SaveProjectResult;
  getSettings: () => AgentSettings;
  getMigrationInfo?: () => { readOnlyFutureVersion: boolean; warnings: string[] };
  executor?: CreatorPlatformExecutor;
  onEvent?: (event: CreatorRunEvent) => void;
  onProjectUpdated?: (project: ProjectDocumentV3) => void;
  onRuntimeStateChanged?: (state: CreatorRuntimeState) => void;
}

interface ActivePlatformTask {
  requestId: string;
  epoch: number;
  controller: AbortController;
}

interface SavedRunInput {
  instruction: string;
  materialIds: string[];
  rewriteScope?: CreatorRunRequest['rewriteScope'];
}

/** Reapply only the materials explicitly selected in the creator sheet. */
export function applyWorkflowMaterialSelection(
  platform: PlatformId,
  draft: PlatformDraft,
  materials: readonly CreatorModelMaterialItem[],
  availableImageIds: readonly string[]
): PlatformDraft {
  const availableImages = new Set(availableImageIds);
  const imageIds = [...new Set(materials.flatMap(item =>
    item.kind === 'image' && item.imageAssetId && availableImages.has(item.imageAssetId) ? [item.imageAssetId] : []
  ))];
  const isVideo = isVideoPlatformId(platform);
  const supportsVideo = isVideo || platform === 'xhs' || platform === 'csdn' || platform === 'zhihu' || platform === 'juejin';
  const videoAssetId = supportsVideo ? materials.find(item => item.kind === 'video')?.id ?? null : null;
  return {
    ...draft,
    platform,
    imageIds,
    videoAssetId,
    coverAssetId: isVideo && videoAssetId ? imageIds[0] ?? null : null,
    coverImageUrl: null
  };
}

export class CreatorOrchestrator {
  private readonly deps: CreatorOrchestratorDeps;
  private executor: CreatorPlatformExecutor;
  private readonly latestEpochByPlatform = new Map<PlatformId, number>();
  private readonly activeByPlatform = new Map<PlatformId, ActivePlatformTask>();
  private readonly cancelledTaskKeys = new Set<string>();
  private readonly draftEditSeqByPlatform: Record<PlatformId, number> = {
    xhs: 0,
    csdn: 0,
    douyin: 0,
    youtube: 0,
    kuaishou: 0,
    bilibili: 0,
    'wechat-channels': 0,
    'wechat-mp': 0,
    devto: 0,
    juejin: 0,
    zhihu: 0,
    tiktok: 0
  };
  private readonly runsById = new Map<string, CreatorRunSnapshot>();
  private readonly runInputsById = new Map<string, SavedRunInput>();
  private readonly runPromisesById = new Map<string, Promise<CreatorRunSnapshot>>();
  private latestRunId: string | null = null;
  private sharedArticleForRetry: { requestId: string; source: CreatorSharedArticleCheckpoint } | null = null;
  private readonly latestResultsByPlatform: Partial<Record<PlatformId, CreatorPlatformResult>> = {};
  private readonly pendingCandidatesByPlatform: Partial<Record<PlatformId, PendingDraftCandidate>> = {};

  constructor(deps: CreatorOrchestratorDeps) {
    this.deps = deps;
    this.executor = deps.executor || createLocalStructuredExecutor();
  }

  /**
   * [Codex Integration Hook]
   * Swap in DeepAI's single-platform model executor (CreatorModelService.generateForPlatform)
   * without changing IPC, epoch guards, manual-edit conflict protection, or UI wiring.
   */
  setExecutor(executor: CreatorPlatformExecutor): void {
    this.executor = executor;
  }

  getSessionCheckpoint(snapshot: CreatorRunSnapshot): CreatorSessionCheckpoint {
    const rewriteScope = this.runInputsById.get(snapshot.requestId)?.rewriteScope;
    return {
      snapshot, ...(rewriteScope ? { rewriteScope } : {}),
      pendingCandidates: structuredClone(this.pendingCandidatesByPlatform),
      ...(this.sharedArticleForRetry?.requestId === snapshot.requestId
        ? { sharedArticle: structuredClone(this.sharedArticleForRetry.source) } : {})
    };
  }

  restoreSessionCheckpoint(checkpoint: CreatorSessionCheckpoint): void {
    if (this.latestRunId) return;
    const { snapshot, rewriteScope, pendingCandidates, sharedArticle } = structuredClone(checkpoint);
    for (const id of KNOWN_PLATFORM_IDS) {
      const candidate = pendingCandidates?.[id];
      if (candidate) this.pendingCandidatesByPlatform[id] = candidate;
    }
    if (snapshot.workspaceWorkflow && sharedArticle) {
      this.sharedArticleForRetry = { requestId: snapshot.requestId, source: sharedArticle };
    }
    const stoppedAt = nowIso();
    for (const id of snapshot.platformIds) {
      const result = snapshot.results[id];
      if (!result) continue;
      if (result.status === 'running' || result.status === 'pending') {
        result.status = 'aborted';
        result.error = createAbortError('上次退出软件时中断，未自动重新提交。');
        result.finishedAt = stoppedAt;
      } else if (this.pendingCandidatesByPlatform[id]?.requestId !== snapshot.requestId &&
        (result.conflictWithManualEdit || result.error?.message.includes('采纳候选稿'))) {
        // Legacy or unreadable checkpoint: do not advertise a candidate we cannot restore.
        result.status = 'aborted';
        result.error = createAbortError('上次的候选稿未能恢复，原手稿保留。可重新生成。');
        delete result.conflictWithManualEdit;
      }
      this.latestEpochByPlatform.set(id, result.platformEpoch);
      this.latestResultsByPlatform[id] = result;
    }
    snapshot.finishedAt ??= stoppedAt;
    this.runsById.set(snapshot.requestId, snapshot);
    this.runInputsById.set(snapshot.requestId, {
      instruction: snapshot.instruction, materialIds: snapshot.materialIds, rewriteScope
    });
    this.latestRunId = snapshot.requestId;
  }

  getRuntimeState(): CreatorRuntimeState {
    const mig = this.deps.getMigrationInfo?.() || { readOnlyFutureVersion: false, warnings: [] };
    const activeRun = this.latestRunId ? this.runsById.get(this.latestRunId) || null : null;
    return {
      openPlatforms: this.deps.getOpenPlatforms().map((card) => ({
        ...card,
        bounds: { ...card.bounds }
      })),
      activeRun: activeRun ? structuredClone(activeRun) : null,
      latestResultsByPlatform: structuredClone(this.latestResultsByPlatform),
      pendingCandidatesByPlatform: structuredClone(this.pendingCandidatesByPlatform),
      draftEditSeqByPlatform: { ...this.draftEditSeqByPlatform },
      readOnlyFutureVersion: mig.readOnlyFutureVersion,
      migrationWarnings: [...mig.warnings]
    };
  }

  private emitRuntimeState(): void {
    this.deps.onRuntimeStateChanged?.(this.getRuntimeState());
  }

  private emitEvent(event: CreatorRunEvent): void {
    this.deps.onEvent?.(event);
    this.emitRuntimeState();
  }

  markDraftEdited(platformId: PlatformId): number {
    const nextSeq = (this.draftEditSeqByPlatform[platformId] ?? 0) + 1;
    this.draftEditSeqByPlatform[platformId] = nextSeq;
    this.emitRuntimeState();
    return nextSeq;
  }

  /**
   * Called whenever open workspace cards change.
   * Collapsed or offscreen cards are STILL in openPlatforms (never aborted).
   * Only truly closed cards (absent from openPlatforms) abort in-flight tasks & invalidate epoch.
   */
  handleOpenPlatformsChanged(openPlatforms: WorkspacePlatformCard[]): void {
    const openSet = new Set(openPlatforms.map((card) => card.platform));
    let anyChanged = false;
    for (const [platformId, active] of Array.from(this.activeByPlatform.entries())) {
      if (!openSet.has(platformId)) {
        const nextEpoch = (this.latestEpochByPlatform.get(platformId) ?? active.epoch) + 1;
        this.latestEpochByPlatform.set(platformId, nextEpoch);
        this.activeByPlatform.delete(platformId);
        active.controller.abort('platform-closed');
        const snap = this.runsById.get(active.requestId);
        if (snap && snap.results[platformId] && snap.results[platformId]!.status === 'running') {
          const abortedRes: CreatorPlatformResult = {
            ...snap.results[platformId]!,
            status: 'aborted',
            error: createAbortError('目标平台卡片已关闭，任务已取消'),
            finishedAt: nowIso()
          };
          snap.results[platformId] = abortedRes;
          this.latestResultsByPlatform[platformId] = abortedRes;
          this.emitEvent({ type: 'platform-updated', result: abortedRes });
        }
        anyChanged = true;
      }
    }
    if (anyChanged) {
      this.emitRuntimeState();
    }
  }

  private resolveMaterialsForPlatform(
    project: ProjectDocumentV3,
    platformId: PlatformId,
    explicitMaterialIds: string[],
    includePlatformBindings = true,
    includeDemoFallback = true,
    strictSelection = false
  ): {
    materials: CreatorModelMaterialItem[];
    availableImageIds: string[];
  } {
    const notesById = new Map<string, MaterialNote>();
    for (const note of project.notes) {
      notesById.set(note.id, note);
    }

    const picked: MaterialNote[] = [];
    const seen = new Set<string>();

    const pushNote = (note: MaterialNote | undefined) => {
      if (!note || seen.has(note.id)) return;
      seen.add(note.id);
      picked.push(note);
    };

    // 1. Explicitly selected notes in request
    for (const id of explicitMaterialIds) {
      pushNote(notesById.get(id));
    }

    // 2. Notes explicitly bound to this target platform (multi-target bindings supported)
    for (const note of project.notes) {
      if (!strictSelection && includePlatformBindings && note.boundPlatformIds.includes(platformId)) {
        pushNote(note);
      }
    }

    const imageById = new Map(project.material.images.map((img) => [img.id, img]));
    const materials: CreatorModelMaterialItem[] = picked.map((note) => {
      const linkedImg = note.imageAssetId ? imageById.get(note.imageAssetId) : undefined;
      return {
        id: note.id,
        kind: note.kind,
        title: note.title,
        content: note.content,
        ...(note.url !== undefined ? { url: note.url } : {}),
        sourcePath: note.sourcePath,
        ...(note.imageAssetId ? { imageAssetId: note.imageAssetId } : {}),
        ...(linkedImg ? { imageNames: [linkedImg.name] } : {})
      };
    });

    // If user didn't pick any text note explicitly and no text note is bound,
    // still include non-empty project release material so facts aren't lost.
    const hasTextContext = materials.some(
      (item) => item.kind !== 'image' && (item.content.trim().length > 0 || item.title.trim().length > 0)
    );
    if (!strictSelection && !hasTextContext && (includeDemoFallback || !isBundledDemoRelease(project.material.sourcePath)) &&
        (project.material.content.trim() || project.material.title.trim())) {
      materials.push({
        id: 'note_legacy_release',
        kind: 'text',
        title: project.material.title.trim() || '发布说明',
        content: project.material.content,
        sourcePath: project.material.sourcePath,
        imageNames: project.material.images.map((img) => img.name)
      });
    }

    return {
      materials,
      availableImageIds: strictSelection
        ? [...new Set(materials.flatMap(item => item.imageAssetId && imageById.has(item.imageAssetId) ? [item.imageAssetId] : []))]
        : project.material.images.map((img) => img.id)
    };
  }

  submitRun(input: CreatorRunSubmitInput, resumeBatch?: CreatorRunSnapshot): CreatorRunSubmitResponse {
    const requestId = resumeBatch?.requestId ??
      (typeof input.requestId === 'string' && input.requestId.trim() ? input.requestId.trim() : makeRequestId());
    const reusable = resumeBatch && this.sharedArticleForRetry?.requestId === requestId
      ? this.sharedArticleForRetry.source : null;
    const instruction = typeof input.instruction === 'string' ? input.instruction.trim() : '';
    const materialIds = Array.isArray(input.materialIds)
      ? Array.from(new Set(input.materialIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)))
      : [];

    const openPlatforms = this.deps.getOpenPlatforms();
    if (openPlatforms.length === 0) {
      return {
        accepted: false,
        requestId,
        rejectedReason: 'NO_OPEN_PLATFORM',
        message: '工作区当前没有已打开的平台卡片，无法发起生成。'
      };
    }

    const openSet = new Set(openPlatforms.map((card) => card.platform));
    const requestedPlatforms: PlatformId[] = [];
    const seenPlatforms = new Set<PlatformId>();
    for (const p of Array.isArray(input.platformIds) ? input.platformIds : []) {
      if (!seenPlatforms.has(p)) {
        seenPlatforms.add(p);
        requestedPlatforms.push(p);
      }
    }

    if (requestedPlatforms.length === 0) {
      return {
        accepted: false,
        requestId,
        rejectedReason: 'INVALID_REQUEST',
        message: '请至少选择一个目标平台。'
      };
    }

    const unopened = requestedPlatforms.filter((p) => !openSet.has(p));
    if (unopened.length > 0) {
      return {
        accepted: false,
        requestId,
        rejectedReason: 'PLATFORM_NOT_OPEN',
        message: `所选平台未在工作区打开：${unopened.join(', ')}`
      };
    }

    const projectAtSubmit = this.deps.getProject();
    // The creator sheet is an explicit selection, not a request to reuse legacy
    // project material, existing draft attachments, or any old platform bindings.
    const selectedWorkflowMaterials = input.workspaceWorkflow
      ? this.resolveMaterialsForPlatform(projectAtSubmit, requestedPlatforms[0], materialIds, false, false, true)
      : undefined;
    const sharedArticle = Boolean(resumeBatch) || (this.deps.shareArticleInBatch && !input.rewriteScope && requestedPlatforms.length > 1);
    const sharedContext = sharedArticle ? selectedWorkflowMaterials ?? this.resolveMaterialsForPlatform(
      projectAtSubmit, requestedPlatforms[0],
      [...materialIds, ...projectAtSubmit.notes
        .filter((note) => requestedPlatforms.every((platformId) => note.boundPlatformIds.includes(platformId)))
        .map((note) => note.id)], false, !instruction) : undefined;
    const sharedMaterials = sharedContext?.materials ?? [];
    const hasAnyBoundNotes = requestedPlatforms.some((platformId) =>
      projectAtSubmit.notes.some((note) => note.boundPlatformIds.includes(platformId))
    );
    const hasAnyInput = instruction.length > 0 || (selectedWorkflowMaterials
      ? selectedWorkflowMaterials.materials.length > 0
      : materialIds.length > 0 || hasAnyBoundNotes || projectAtSubmit.material.content.trim().length > 0);
    if (!reusable && (!hasAnyInput || (sharedArticle && !instruction && sharedMaterials.length === 0))) {
      return {
        accepted: false,
        requestId,
        rejectedReason: 'INVALID_REQUEST',
        message: sharedArticle ? '批量复制请填写创作指令，或显式勾选要在所有目标平台共用的素材。' : '请输入创作指令，或选择/导入至少一条素材。'
      };
    }

    const createdAt = nowIso();
    const snapshot: CreatorRunSnapshot = resumeBatch ?? {
      requestId,
      instruction,
      materialIds,
      platformIds: [...requestedPlatforms],
      ...(input.workspaceWorkflow ? { workspaceWorkflow: true } : {}),
      createdAt,
      finishedAt: null,
      results: {}
    };

    snapshot.finishedAt = null;
    const tasksToLaunch: Array<{
      platformId: PlatformId;
      epoch: number;
      baseEditSeq: number;
      controller: AbortController;
      startedAt: string;
      startedMs: number;
    }> = [];

    for (const platformId of requestedPlatforms) {
      // Supersede any in-flight task on THIS platform only; other platforms remain untouched
      const prevActive = this.activeByPlatform.get(platformId);
      if (prevActive) {
        this.activeByPlatform.delete(platformId);
        prevActive.controller.abort('superseded');
        const prevSnap = this.runsById.get(prevActive.requestId);
        if (prevSnap && prevSnap.results[platformId]?.status === 'running') {
          const supersededRes: CreatorPlatformResult = {
            ...prevSnap.results[platformId]!,
            status: 'aborted',
            error: createAbortError('已被更新的同平台生成请求替代'),
            finishedAt: createdAt
          };
          prevSnap.results[platformId] = supersededRes;
          this.deps.onEvent?.({ type: 'platform-updated', result: supersededRes });
        }
      }

      const epoch = (this.latestEpochByPlatform.get(platformId) ?? 0) + 1;
      this.latestEpochByPlatform.set(platformId, epoch);

      const controller = new AbortController();
      this.activeByPlatform.set(platformId, { requestId, epoch, controller });

      const baseEditSeq = this.draftEditSeqByPlatform[platformId] ?? 0;
      const runningResult: CreatorPlatformResult = {
        requestId,
        platformId,
        platformEpoch: epoch,
        status: 'running',
        startedAt: createdAt
      };
      snapshot.results[platformId] = runningResult;
      this.latestResultsByPlatform[platformId] = runningResult;

      tasksToLaunch.push({
        platformId,
        epoch,
        baseEditSeq,
        controller,
        startedAt: createdAt,
        startedMs: Date.now()
      });
    }

    this.runsById.set(requestId, snapshot);
    this.runInputsById.set(requestId, {
      instruction,
      materialIds,
      rewriteScope: input.rewriteScope
    });
    this.latestRunId = requestId;
    if (!resumeBatch) this.sharedArticleForRetry = null;

    if (!resumeBatch) this.emitEvent({ type: 'run-started', snapshot: structuredClone(snapshot) });
    for (const task of tasksToLaunch) {
      const res = snapshot.results[task.platformId]!;
      this.emitEvent({ type: 'platform-updated', result: structuredClone(res) });
    }

    const settings = this.deps.getSettings();
    const sharedContent = reusable?.content ??
      [instruction, ...sharedMaterials.filter((item) => item.kind !== 'video').map((item) => item.content)].join('\n\n');
    let sharedResult: Promise<CreatorModelPlatformOutput> | null = reusable ? Promise.resolve({
      ok: true, platformId: 'csdn', draft: reusable.draft, modeUsed: reusable.modeUsed,
      modelLabel: reusable.modelLabel, notice: '已复用本批次原文案，未再次调用模型。', latencyMs: 0
    }) : null;
    if (sharedArticle && !sharedResult) {
      const batchController = new AbortController();
      const onPlatformCancelled = () => {
        if (tasksToLaunch.every((task) => task.controller.signal.aborted)) batchController.abort();
      };
      for (const task of tasksToLaunch) task.controller.signal.addEventListener('abort', onPlatformCancelled);
      sharedResult = Promise.resolve().then(() => this.executor({
        requestId, platformId: 'csdn', instruction, materials: sharedMaterials,
        currentDraft: createEmptyDraft('csdn'), availableImageIds: sharedContext?.availableImageIds ?? [],
        settings: structuredClone(settings), signal: batchController.signal, sharedArticle: true
      })).then((article) => {
        if (snapshot.workspaceWorkflow && this.latestRunId === requestId && article.ok && article.draft) {
          this.sharedArticleForRetry = {
            requestId,
            source: {
              draft: structuredClone(article.draft), modeUsed: article.modeUsed,
              modelLabel: article.modelLabel, notice: article.notice, content: sharedContent
            }
          };
        }
        return article;
      }).finally(() => {
        for (const task of tasksToLaunch) task.controller.signal.removeEventListener('abort', onPlatformCancelled);
      });
    }
    const runPromise = Promise.allSettled(
      tasksToLaunch.map(async (task) => {
        const { platformId, epoch, baseEditSeq, controller, startedAt, startedMs } = task;
        const taskKey = `${requestId}:${platformId}:${epoch}`;

        const currentProject = this.deps.getProject();
        const { materials, availableImageIds } = selectedWorkflowMaterials ?? this.resolveMaterialsForPlatform(
          currentProject,
          platformId,
          materialIds
        );

        const modelInput: CreatorModelPlatformInput = {
          requestId,
          platformId,
          instruction,
          materials,
          currentDraft: input.workspaceWorkflow && !input.rewriteScope
            ? createEmptyDraft(platformId)
            : structuredClone(currentProject.drafts[platformId] ?? createEmptyDraft(platformId)),
          availableImageIds,
          ...(input.rewriteScope && input.rewriteScope.platform === platformId
            ? { rewriteScope: { paragraphIndex: input.rewriteScope.paragraphIndex } }
            : {}),
          settings: structuredClone(settings),
          signal: controller.signal
        };

        let output: CreatorModelPlatformOutput | null = null;
        let caughtError: unknown = null;

        try {
          if (sharedResult) {
            const article = await sharedResult;
            output = { ...article, platformId };
            if (article.ok && article.draft) {
              const content = sharedContent;
              const selectedImages = [...new Set(materials.flatMap((item) =>
                item.imageAssetId && availableImageIds.includes(item.imageAssetId) ? [item.imageAssetId] : []
              ))];
              const draft = adaptSharedArticle(article.draft, platformId, modelInput.currentDraft, content, selectedImages);
              output = {
                ...output, draft,
                factCheck: runPlatformFactCheck(content, platformId, draft),
                notice: article.notice ?? '已将同一篇文章复制为本平台草稿。'
              };
            }
          } else {
            output = await this.executor(modelInput);
          }
        } catch (err) {
          caughtError = err;
        }

        // Remove active handle if it still references this task
        const activeNow = this.activeByPlatform.get(platformId);
        if (activeNow && activeNow.requestId === requestId && activeNow.epoch === epoch) {
          this.activeByPlatform.delete(platformId);
        }

        const finishedAt = nowIso();
        const latencyMs = output?.latencyMs ?? Math.max(0, Date.now() - startedMs);

        // If explicitly cancelled already, keep aborted state and ignore late settlement
        if (this.cancelledTaskKeys.has(taskKey)) {
          this.cancelledTaskKeys.delete(taskKey);
          return;
        }

        // Late / Stale check FIRST: epoch superseded OR platform closed while in flight
        const openNow = this.deps.getOpenPlatforms().some((card) => card.platform === platformId);
        if (epoch !== this.latestEpochByPlatform.get(platformId) || !openNow) {
          const staleResult: CreatorPlatformResult = {
            requestId,
            platformId,
            platformEpoch: epoch,
            status: 'stale',
            ...(output?.modeUsed ? { modeUsed: output.modeUsed } : {}),
            ...(output?.modelLabel ? { modelLabel: output.modelLabel } : {}),
            notice: '迟到结果已丢弃（存在更新的请求或平台卡片已关闭）',
            startedAt,
            finishedAt,
            latencyMs
          };
          snapshot.results[platformId] = staleResult;
          // Intentionally DO NOT touch latestResultsByPlatform, project.drafts, pendingCandidates, or disk!
          this.emitEvent({ type: 'platform-updated', result: structuredClone(staleResult) });
          return;
        }

        // Abort check
        if (
          controller.signal.aborted ||
          output?.error?.code === 'ABORTED' ||
          (caughtError && (caughtError as { name?: string })?.name === 'AbortError')
        ) {
          const abortedResult: CreatorPlatformResult = {
            requestId,
            platformId,
            platformEpoch: epoch,
            status: 'aborted',
            error: output?.error || createAbortError(),
            startedAt,
            finishedAt,
            latencyMs
          };
          snapshot.results[platformId] = abortedResult;
          this.latestResultsByPlatform[platformId] = abortedResult;
          this.emitEvent({ type: 'platform-updated', result: structuredClone(abortedResult) });
          return;
        }

        // Error / partial failure isolation check: leave existing draft completely untouched!
        if (caughtError || !output || !output.ok || (!output.draft && !output.noChange)) {
          const errorObj =
            output?.error ||
            normalizeExecutorError(
              caughtError || new Error('执行器未返回有效草稿'),
              controller.signal.aborted
            );
          const failedResult: CreatorPlatformResult = {
            requestId,
            platformId,
            platformEpoch: epoch,
            status: 'failed',
            ...(output?.modeUsed ? { modeUsed: output.modeUsed } : {}),
            ...(output?.modelLabel ? { modelLabel: output.modelLabel } : {}),
            error: errorObj,
            startedAt,
            finishedAt,
            latencyMs
          };
          snapshot.results[platformId] = failedResult;
          this.latestResultsByPlatform[platformId] = failedResult;
          this.emitEvent({ type: 'platform-updated', result: structuredClone(failedResult) });
          return;
        }

        // Honest no-op path: NEVER touch draft bytes, updatedAt, bindings, pendingCandidates, or saveProject/revisions!
        if (output.noChange) {
          const unchangedResult: CreatorPlatformResult = {
            requestId,
            platformId,
            platformEpoch: epoch,
            status: 'unchanged',
            noChange: true,
            modeUsed: output.modeUsed,
            modelLabel: output.modelLabel,
            notice: output.notice || '本地规则未改动，可换个要求或手动编辑。',
            ...(output.factCheck ? { factCheck: output.factCheck } : {}),
            conflictWithManualEdit: false,
            startedAt,
            finishedAt,
            latencyMs
          };
          snapshot.results[platformId] = unchangedResult;
          this.latestResultsByPlatform[platformId] = unchangedResult;
          this.emitEvent({ type: 'platform-updated', result: structuredClone(unchangedResult) });
          return;
        }

        // Success path: check whether user manually edited this platform's draft during generation!
        const producedDraft = output.draft!;
        const currentEditSeq = this.draftEditSeqByPlatform[platformId] ?? 0;
        const conflictWithManualEdit = currentEditSeq !== baseEditSeq;
        const selectedVideoNote = materials.find((m) => m.kind === 'video');
        const sanitizedDraft: PlatformDraft = input.workspaceWorkflow
          ? applyWorkflowMaterialSelection(platformId, producedDraft, materials, availableImageIds)
          : {
              ...producedDraft,
              platform: platformId,
              ...(isVideoPlatformId(platformId)
                ? {
                    videoAssetId: producedDraft.videoAssetId ??
                      currentProject.drafts[platformId]?.videoAssetId ??
                      selectedVideoNote?.id ?? null,
                    coverAssetId: producedDraft.coverAssetId ??
                      currentProject.drafts[platformId]?.coverAssetId ?? null
                  }
                : {})
            };

        if (conflictWithManualEdit) {
          // NEVER overwrite user's manual edits silently! Hold as pending candidate until accepted.
          this.pendingCandidatesByPlatform[platformId] = {
            requestId,
            platformId,
            platformEpoch: epoch,
            draft: structuredClone(sanitizedDraft),
            ...(output.factCheck ? { factCheck: output.factCheck } : {}),
            modeUsed: output.modeUsed,
            modelLabel: output.modelLabel,
            ...(output.notice ? { notice: output.notice } : {}),
            createdAt: finishedAt,
            instruction
          };

          const conflictResult: CreatorPlatformResult = {
            requestId,
            platformId,
            platformEpoch: epoch,
            status: 'succeeded',
            modeUsed: output.modeUsed,
            modelLabel: output.modelLabel,
            notice:
              output.notice ||
              '生成期间检测到你手动编辑了该平台稿件，新结果已存为待确认候选稿（未覆盖当前手稿）。',
            draft: structuredClone(sanitizedDraft),
            ...(output.factCheck ? { factCheck: output.factCheck } : {}),
            conflictWithManualEdit: true,
            startedAt,
            finishedAt,
            latencyMs
          };
          snapshot.results[platformId] = conflictResult;
          this.latestResultsByPlatform[platformId] = conflictResult;
          this.emitEvent({ type: 'platform-updated', result: structuredClone(conflictResult) });
          return;
        }

        // Safe auto-apply to LOCAL editor slot ONLY (NEVER touches official webpage or non-target platforms!)
        const latestProject = this.deps.getProject();
        const nextProject: ProjectDocumentV3 = {
          ...latestProject,
          drafts: {
            ...latestProject.drafts,
            [platformId]: sanitizedDraft
          }
        };
        const platformLabel = PLATFORM_DISPLAY_NAMES[platformId] || platformId;
        const reason = `AI 生成 ${platformLabel} 稿件（${output.modeUsed === 'llm' ? output.modelLabel : '本地结构化'}）`;
        const saved = this.deps.saveProject(nextProject, reason, platformId);
        if (!saved.ok) {
          const notice = '稿件已生成，但未保存到本地。原稿未被替换；可在编辑栏采纳候选稿，无需重新生成。';
          this.pendingCandidatesByPlatform[platformId] = {
            requestId, platformId, platformEpoch: epoch, draft: structuredClone(sanitizedDraft),
            modeUsed: output.modeUsed, modelLabel: output.modelLabel, notice, createdAt: finishedAt, instruction
          };
          const failed: CreatorPlatformResult = {
            requestId, platformId, platformEpoch: epoch, status: 'failed',
            modeUsed: output.modeUsed, modelLabel: output.modelLabel, notice,
            error: { code: 'INTERNAL_ERROR', message: notice, retryable: false },
            startedAt, finishedAt, latencyMs
          };
          snapshot.results[platformId] = failed;
          this.latestResultsByPlatform[platformId] = failed;
          this.emitEvent({ type: 'platform-updated', result: structuredClone(failed) });
          return;
        }
        delete this.pendingCandidatesByPlatform[platformId];
        this.deps.onProjectUpdated?.(saved.project);
        const successNotice = output.notice;

        const succeededResult: CreatorPlatformResult = {
          requestId,
          platformId,
          platformEpoch: epoch,
          status: 'succeeded',
          modeUsed: output.modeUsed,
          modelLabel: output.modelLabel,
          ...(successNotice ? { notice: successNotice } : {}),
          draft: structuredClone(sanitizedDraft),
          ...(output.factCheck ? { factCheck: output.factCheck } : {}),
          conflictWithManualEdit: false,
          startedAt,
          finishedAt,
          latencyMs
        };
        snapshot.results[platformId] = succeededResult;
        this.latestResultsByPlatform[platformId] = succeededResult;
        this.emitEvent({ type: 'platform-updated', result: structuredClone(succeededResult) });
      })
    ).then(() => {
      snapshot.finishedAt = nowIso();
      const finishedCopy = structuredClone(snapshot);
      this.emitEvent({ type: 'run-finished', snapshot: finishedCopy });
      return finishedCopy;
    });

    this.runPromisesById.set(requestId, runPromise);

    return {
      accepted: true,
      requestId,
      snapshot: structuredClone(snapshot)
    };
  }

  cancelRun(req?: CreatorCancelRequest): { ok: boolean; cancelledPlatforms: PlatformId[] } {
    const targetPlatforms: PlatformId[] =
      req?.platformIds && req.platformIds.length > 0
        ? req.platformIds
        : [...KNOWN_PLATFORM_IDS];

    const cancelledPlatforms: PlatformId[] = [];
    const cancelledByRun = new Map<string, PlatformId[]>();
    const finishedAt = nowIso();

    for (const platformId of targetPlatforms) {
      const active = this.activeByPlatform.get(platformId);
      if (!active) continue;
      if (req?.requestId && active.requestId !== req.requestId) continue;

      const taskKey = `${active.requestId}:${platformId}:${active.epoch}`;
      this.cancelledTaskKeys.add(taskKey);
      this.activeByPlatform.delete(platformId);
      active.controller.abort('user-cancelled');
      cancelledPlatforms.push(platformId);

      const list = cancelledByRun.get(active.requestId) || [];
      list.push(platformId);
      cancelledByRun.set(active.requestId, list);

      const snap = this.runsById.get(active.requestId);
      if (snap && snap.results[platformId]) {
        const abortedRes: CreatorPlatformResult = {
          ...snap.results[platformId]!,
          status: 'aborted',
          error: createAbortError('用户已手动取消该平台生成'),
          finishedAt
        };
        snap.results[platformId] = abortedRes;
        this.latestResultsByPlatform[platformId] = abortedRes;
        this.deps.onEvent?.({ type: 'platform-updated', result: structuredClone(abortedRes) });
      }
    }

    for (const [reqId, platformList] of cancelledByRun.entries()) {
      this.deps.onEvent?.({
        type: 'run-cancelled',
        requestId: reqId,
        platformIds: platformList
      });
    }

    if (cancelledPlatforms.length > 0) {
      this.emitRuntimeState();
    }

    return {
      ok: cancelledPlatforms.length > 0,
      cancelledPlatforms
    };
  }

  retryPlatform(req: CreatorRetryPlatformRequest): CreatorRunSubmitResponse {
    const fallbackRequestId =
      req.requestId ||
      this.latestResultsByPlatform[req.platformId]?.requestId ||
      this.latestRunId ||
      undefined;
    const savedInput = fallbackRequestId ? this.runInputsById.get(fallbackRequestId) : undefined;

    if (!savedInput) {
      return {
        accepted: false,
        requestId: makeRequestId(),
        rejectedReason: 'INVALID_REQUEST',
        message: `未找到可重试的 ${PLATFORM_DISPLAY_NAMES[req.platformId] || req.platformId} 历史任务。`
      };
    }

    if (this.deps.getMigrationInfo?.().readOnlyFutureVersion) {
      return { accepted: false, requestId: fallbackRequestId ?? makeRequestId(), rejectedReason: 'INVALID_REQUEST', message: '当前项目只读，不能重试生成。' };
    }
    const batch = fallbackRequestId ? this.runsById.get(fallbackRequestId) : undefined;
    if (batch?.workspaceWorkflow && batch.platformIds.length > 1) {
      const reject = (message: string, rejectedReason: CreatorErrorCode = 'INVALID_REQUEST'): CreatorRunSubmitResponse =>
        ({ accepted: false, requestId: batch.requestId, rejectedReason, message });
      if (batch.requestId !== this.latestRunId || !batch.finishedAt || this.activeByPlatform.size > 0) {
        return reject('请等待当前任务完成，再在当前批次中重试。');
      }
      if (!batch.platformIds.includes(req.platformId) || !['failed', 'aborted', 'stale'].includes(batch.results[req.platformId]?.status ?? '')) {
        return reject('只有当前批次未完成的平台可单独重试。');
      }
      if (this.pendingCandidatesByPlatform[req.platformId]) {
        return reject('本平台已有候选稿，请先在编辑栏采纳或保留手稿，无需重新生成。');
      }
      if (this.sharedArticleForRetry?.requestId !== batch.requestId &&
        batch.platformIds.some((id) => batch.results[id]?.status === 'succeeded' || this.pendingCandidatesByPlatform[id]?.requestId === batch.requestId)) {
        return reject('该旧批次的共用原文未保存。为避免产生不同的稿件，不能单平台重新生成；可保留现稿或发起新批次。');
      }
      return this.submitRun({
        instruction: savedInput.instruction, materialIds: savedInput.materialIds,
        platformIds: [req.platformId], workspaceWorkflow: true
      }, batch);
    }

    return this.submitRun({
      instruction: savedInput.instruction,
      materialIds: savedInput.materialIds,
      platformIds: [req.platformId],
      ...(savedInput.rewriteScope && savedInput.rewriteScope.platform === req.platformId
        ? { rewriteScope: savedInput.rewriteScope }
        : {})
    });
  }

  acceptPendingCandidate(platformId: PlatformId): {
    ok: boolean;
    project: ProjectDocumentV3;
    error?: string;
  } {
    const candidate = this.pendingCandidatesByPlatform[platformId];
    const currentProject = this.deps.getProject();
    if (!candidate) {
      return {
        ok: false,
        project: currentProject,
        error: '当前没有待接受的候选稿件。'
      };
    }

    const savedAt = formatLocalTimestamp();
    const platformLabel = PLATFORM_DISPLAY_NAMES[platformId] || platformId;
    // Save a backup snapshot of the user's manual draft BEFORE replacing with AI candidate
    const preAcceptDrafts = buildRevisionDraftMap(currentProject.drafts);
    const preAcceptBackup = {
      id: `rev_manual_backup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: savedAt,
      reason: `采纳 AI 候选稿前自动备份手稿（${platformLabel}）`,
      platform: platformId,
      xhs: preAcceptDrafts.xhs,
      csdn: preAcceptDrafts.csdn,
      drafts: preAcceptDrafts,
      media: collectRevisionMedia(currentProject, preAcceptDrafts)
    };

    const nextProject: ProjectDocumentV3 = {
      ...currentProject,
      drafts: {
        ...currentProject.drafts,
        [platformId]: {
          ...structuredClone(candidate.draft),
          platform: platformId
        }
      },
      revisions: [preAcceptBackup, ...currentProject.revisions].slice(0, MAX_PROJECT_REVISIONS)
    };

    const saved = this.deps.saveProject(nextProject, `用户确认采纳 ${platformLabel} AI 候选稿`, platformId);
    if (!saved.ok) {
      return {
        ok: false, project: currentProject,
        error: `未采纳 AI 候选稿，手稿和候选稿仍保留，可重试。${saved.error ? ' ' + saved.error : ''}`
      };
    }
    const finalProject = saved.project;
    delete this.pendingCandidatesByPlatform[platformId];
    this.draftEditSeqByPlatform[platformId] = (this.draftEditSeqByPlatform[platformId] ?? 0) + 1;

    const latestRes = this.latestResultsByPlatform[platformId];
    if (latestRes && latestRes.requestId === candidate.requestId) {
      const accepted: CreatorPlatformResult = { ...latestRes, status: 'succeeded', error: undefined,
        draft: structuredClone(candidate.draft), conflictWithManualEdit: false,
        notice: '已先自动备份原手稿并采纳本次 AI 候选稿。' };
      this.latestResultsByPlatform[platformId] = accepted;
      const run = this.runsById.get(candidate.requestId);
      if (run) run.results[platformId] = accepted;
    }

    this.deps.onProjectUpdated?.(finalProject);
    this.emitRuntimeState();
    return {
      ok: true,
      project: finalProject
    };
  }

  dismissPendingCandidate(platformId: PlatformId): { ok: boolean } {
    const existed = Boolean(this.pendingCandidatesByPlatform[platformId]);
    if (!existed) {
      return { ok: false };
    }
    const candidate = this.pendingCandidatesByPlatform[platformId]!;
    delete this.pendingCandidatesByPlatform[platformId];

    const latestRes = this.latestResultsByPlatform[platformId];
    if (latestRes && latestRes.requestId === candidate.requestId) {
      const dismissed = { ...latestRes, conflictWithManualEdit: false,
        notice: '已保留你手动编辑的稿件，忽略该候选结果。' };
      this.latestResultsByPlatform[platformId] = dismissed;
      const run = this.runsById.get(candidate.requestId);
      if (run) run.results[platformId] = dismissed;
    }

    this.emitRuntimeState();
    return { ok: true };
  }

  async waitForRun(requestId: string): Promise<CreatorRunSnapshot | null> {
    const p = this.runPromisesById.get(requestId);
    if (!p) return this.runsById.get(requestId) || null;
    return p;
  }
}
