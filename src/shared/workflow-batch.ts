import {
  KNOWN_PLATFORM_IDS,
  PLATFORM_CARD_MODE,
  PLATFORM_DISPLAY_NAMES,
  type CreatorRunSnapshot
} from './creator-contract';
import {
  isRecordedWorkflowWrite,
  workflowWriteDraftKey,
  type WorkflowWriteUpdate
} from './creator-prototype';
import { kuaishouPhotoPlainText, KUAISHOU_PHOTO_CAPTION_MAX } from './kuaishou-photo';
import type { PlatformDraft, PlatformId, PlatformPageStatus, ProjectDocument } from './types';

export type WorkflowWriteSource = 'workflow' | 'local-draft';

export interface WorkflowWriteSelectionItem {
  platformId: PlatformId;
  source: WorkflowWriteSource;
  draftKey: string;
}

export interface WorkflowWriteRequest {
  requestId: string;
  items: WorkflowWriteSelectionItem[];
}

export type WorkflowBatchStatusKey =
  | 'gen_running'
  | 'gen_failed'
  | 'queued'
  | 'compressing'
  | 'writing'
  | 'written'
  | 'partial'
  | 'blocked'
  | 'stale'
  | 'needs_candidate'
  | 'no_draft'
  | 'native_card'
  | 'card_closed'
  | 'needs_compress'
  | 'ready';

export type WorkflowBatchActionKind =
  | 'retry-fill'
  | 'refresh-page'
  | 'open-card'
  | 'review-draft'
  | 'accept-candidate'
  | 'none';

export interface WorkflowBatchItemState {
  platformId: PlatformId;
  displayName: string;
  source: WorkflowWriteSource;
  draftKey: string;
  statusKey: WorkflowBatchStatusKey;
  shortLabel: string;
  /** Green = healthy workflow target; yellow = failed/partial/stale/invalidated workflow target; null = added local draft. */
  workflowDotTone: 'green' | 'yellow' | null;
  completed: boolean;
  canSelectForWrite: boolean;
  defaultSelected: boolean;
  needsAttention: boolean;
  reason: string;
  detail: string;
  actionKind: WorkflowBatchActionKind;
}

export interface WorkflowBatchSummary {
  totalCount: number;
  completedCount: number;
  selectableIds: PlatformId[];
  needsAttentionIds: PlatformId[];
  selectableNeedsAttentionIds: PlatformId[];
}

export interface AddableLocalDraftCandidate {
  platformId: PlatformId;
  displayName: string;
  title: string;
  preview: string;
  canAdd: boolean;
  cardOpen: boolean;
  reason: string;
}

export function isWebAutoFillSupported(platform: PlatformId): boolean {
  return PLATFORM_CARD_MODE[platform] === 'webview';
}

export function batchPageBlock(status: PlatformPageStatus | undefined) {
  if (status?.hostFailed) return { label: '卡片异常', reason: '网页未启动，请重新打开卡片。' };
  if (status?.loginPhase === 'verification' || status?.loginPhase === 'access-limited') {
    return { label: '需验证', reason: '请先在右侧处理平台验证或访问限制。' };
  }
  if (status?.state === 'login_required' || status?.loginPhase) {
    return { label: '需登录', reason: '请先在右侧完成登录，再选择该平台。' };
  }
  if (status?.state === 'draftbox') return { label: '草稿箱', reason: '请先打开空白编辑页。' };
  if (status?.state !== 'editor_ready') return { label: '待就绪', reason: '尚未确认编辑页就绪，请核对右侧卡片。' };
  return null;
}

export function hasLocalDraftContent(draft: PlatformDraft | undefined | null): boolean {
  if (!draft) return false;
  return Boolean(draft.title.trim() || draft.body.trim());
}

export function isKuaishouPhotoPendingCompression(platform: PlatformId, draft: PlatformDraft): boolean {
  if (platform !== 'kuaishou' || Boolean(draft.videoAssetId)) return false;
  return kuaishouPhotoPlainText(draft.title, draft.body).length > KUAISHOU_PHOTO_CAPTION_MAX;
}

export interface ValidateBatchSelectionContext {
  requestId: string;
  run: Pick<CreatorRunSnapshot, 'requestId' | 'finishedAt' | 'workspaceWorkflow' | 'platformIds' | 'results'> | null;
  project: ProjectDocument;
  pendingCandidatesByPlatform: Partial<Record<PlatformId, unknown>>;
  isAlreadyVerified: (platform: PlatformId, draftKey: string) => boolean;
  isPartialOnCurrentPage: (platform: PlatformId) => boolean;
  pageStatus: (platform: PlatformId) => PlatformPageStatus | undefined;
}

export interface ValidatedBatchItemDecision {
  platformId: PlatformId;
  source: WorkflowWriteSource;
  draftKey: string;
  action: 'queue' | 'skip-already-written' | 'block';
  reason?: string;
}

export interface ValidateBatchSelectionResult {
  ok: boolean;
  error?: string;
  decisions: ValidatedBatchItemDecision[];
}

/**
 * Pure main-process validation for custom batch write requests.
 * Guarantees empty selection NEVER falls back to writing all platforms,
 * verifies source (workflow vs local-draft), draftKey version, card state,
 * and partial-write / duplicate-write protection.
 */
export function validateWorkflowBatchRequest(
  request: WorkflowWriteRequest | null | undefined,
  ctx: ValidateBatchSelectionContext
): ValidateBatchSelectionResult {
  if (!ctx.run?.workspaceWorkflow || !ctx.run.finishedAt || !request || request.requestId !== ctx.run.requestId) {
    return {
      ok: false,
      error: '本次任务尚不可写入，或任务编号不匹配。',
      decisions: []
    };
  }
  if (!Array.isArray(request.items) || request.items.length === 0) {
    return {
      ok: false,
      error: '请先选择至少一个待填入的平台。',
      decisions: []
    };
  }

  const seen = new Set<PlatformId>();
  const decisions: ValidatedBatchItemDecision[] = [];

  for (const rawItem of request.items) {
    if (!rawItem || !KNOWN_PLATFORM_IDS.includes(rawItem.platformId)) continue;
    const platformId = rawItem.platformId;
    if (seen.has(platformId)) continue;
    seen.add(platformId);

    const source: WorkflowWriteSource = rawItem.source === 'local-draft' ? 'local-draft' : 'workflow';
    const currentDraftKey = workflowWriteDraftKey(ctx.project, platformId);

    if (typeof rawItem.draftKey !== 'string' || rawItem.draftKey !== currentDraftKey) {
      decisions.push({
        platformId,
        source,
        draftKey: currentDraftKey,
        action: 'block',
        reason: '本地稿件版本已变化，请确认最新内容后再填入。'
      });
      continue;
    }

    if (ctx.isAlreadyVerified(platformId, currentDraftKey)) {
      decisions.push({
        platformId,
        source,
        draftKey: currentDraftKey,
        action: 'skip-already-written',
        reason: '当前版本已完整写入且页内有效，跳过重复写入。'
      });
      continue;
    }

    if (ctx.isPartialOnCurrentPage(platformId)) {
      decisions.push({
        platformId,
        source,
        draftKey: currentDraftKey,
        action: 'block',
        reason: '该页此前已部分写入或已提交素材，禁止盲目重传。请先核对右侧编辑页。'
      });
      continue;
    }

    if (source === 'workflow') {
      if (!ctx.run.platformIds.includes(platformId)) {
        decisions.push({
          platformId,
          source,
          draftKey: currentDraftKey,
          action: 'block',
          reason: '该平台不属于本次创作目标；如需填入已有本地稿，请通过「＋添加」追加。'
        });
        continue;
      }
      const runResult = ctx.run.results[platformId];
      if (runResult?.status !== 'succeeded' || runResult.conflictWithManualEdit || ctx.pendingCandidatesByPlatform[platformId]) {
        decisions.push({
          platformId,
          source,
          draftKey: currentDraftKey,
          action: 'block',
          reason: runResult?.error?.message ?? '本次没有可写入的已采纳草稿。'
        });
        continue;
      }
    } else {
      if (!hasLocalDraftContent(ctx.project.drafts[platformId])) {
        decisions.push({
          platformId,
          source,
          draftKey: currentDraftKey,
          action: 'block',
          reason: '该平台当前没有可填入的本地稿件。'
        });
        continue;
      }
    }

    if (!isWebAutoFillSupported(platformId)) {
      decisions.push({
        platformId,
        source,
        draftKey: currentDraftKey,
        action: 'block',
        reason: '该平台没有内嵌编辑页，请在原生卡片内核对、导出或按平台流程交付。'
      });
      continue;
    }

    if (!ctx.project.openPlatforms.includes(platformId)) {
      decisions.push({
        platformId,
        source,
        draftKey: currentDraftKey,
        action: 'block',
        reason: '该平台编辑卡片未打开，请先打开卡片并进入空白编辑页后再填入。'
      });
      continue;
    }

    const block = batchPageBlock(ctx.pageStatus(platformId));
    if (block) {
      decisions.push({ platformId, source, draftKey: currentDraftKey, action: 'block', reason: block.reason });
      continue;
    }

    decisions.push({
      platformId,
      source,
      draftKey: currentDraftKey,
      action: 'queue'
    });
  }

  if (decisions.length === 0) {
    return {
      ok: false,
      error: '所选平台列表无效，未执行任何写入。',
      decisions: []
    };
  }

  return { ok: true, decisions };
}

export function evaluateWorkflowBatchItem(params: {
  platformId: PlatformId;
  source: WorkflowWriteSource;
  project: ProjectDocument;
  workflowRun: CreatorRunSnapshot | null;
  hasPendingCandidate: boolean;
  receipt: WorkflowWriteUpdate | undefined;
  isOpenPlatform: boolean;
  pageStatus?: PlatformPageStatus;
}): WorkflowBatchItemState {
  const { platformId, source, project, workflowRun, hasPendingCandidate, receipt, isOpenPlatform } = params;
  const displayName = PLATFORM_DISPLAY_NAMES[platformId];
  const draft = project.drafts[platformId];
  const draftKey = workflowWriteDraftKey(project, platformId);
  const webFillSupported = isWebAutoFillSupported(platformId);
  const isWorkflowTarget = source === 'workflow';

  const receiptForCurrentRun =
    receipt && (!workflowRun || receipt.requestId === workflowRun.requestId || receipt.requestId === '')
      ? receipt
      : undefined;
  const receiptMatchesDraft = Boolean(receiptForCurrentRun && receiptForCurrentRun.draftKey === draftKey);
  const stalePreviousWrite = Boolean(
    receiptForCurrentRun && !receiptMatchesDraft && isRecordedWorkflowWrite(receiptForCurrentRun.state)
  );

  // 1. Live generation in progress (for workflow targets before run finishes)
  if (isWorkflowTarget && workflowRun && !workflowRun.finishedAt) {
    const out = workflowRun.results[platformId];
    if (!out || out.status === 'pending' || out.status === 'running') {
      return {
        platformId,
        displayName,
        source,
        draftKey,
        statusKey: 'gen_running',
        shortLabel: '生成中',
        workflowDotTone: 'green',
        completed: false,
        canSelectForWrite: false,
        defaultSelected: false,
        needsAttention: false,
        reason: '正在生成该平台稿件…',
        detail: '',
        actionKind: 'none'
      };
    }
    if (out.status === 'failed' || out.status === 'aborted') {
      const msg = out.error?.message || '生成失败';
      return {
        platformId,
        displayName,
        source,
        draftKey,
        statusKey: 'gen_failed',
        shortLabel: '生成失败',
        workflowDotTone: 'yellow',
        completed: false,
        canSelectForWrite: false,
        defaultSelected: false,
        needsAttention: true,
        reason: compactReason(msg, '本次未能生成该平台稿件。'),
        detail: msg,
        actionKind: 'review-draft'
      };
    }
  }

  // 2. Active write / compress / queued transitions
  if (receiptMatchesDraft && receiptForCurrentRun?.state === 'compressing') {
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'compressing',
      shortLabel: '压缩中',
      workflowDotTone: isWorkflowTarget ? 'green' : null,
      completed: false,
      canSelectForWrite: false,
      defaultSelected: false,
      needsAttention: false,
      reason: receiptForCurrentRun.message || '正在智能压缩快手图文…',
      detail: receiptForCurrentRun.message || '',
      actionKind: 'none'
    };
  }
  if (receiptMatchesDraft && receiptForCurrentRun?.state === 'writing') {
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'writing',
      shortLabel: '写入中',
      workflowDotTone: isWorkflowTarget ? 'green' : null,
      completed: false,
      canSelectForWrite: false,
      defaultSelected: false,
      needsAttention: false,
      reason: receiptForCurrentRun.message || '正在写入编辑页…',
      detail: receiptForCurrentRun.message || '',
      actionKind: 'none'
    };
  }
  if (receiptMatchesDraft && receiptForCurrentRun?.state === 'queued') {
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'queued',
      shortLabel: '等待中',
      workflowDotTone: isWorkflowTarget ? 'green' : null,
      completed: false,
      canSelectForWrite: false,
      defaultSelected: false,
      needsAttention: false,
      reason: '已排入批量填入队列…',
      detail: '',
      actionKind: 'none'
    };
  }

  // 3. Verified complete write (single source of truth for 已完成 X / Y)
  if (receiptMatchesDraft && receiptForCurrentRun?.state === 'written') {
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'written',
      shortLabel: '已写入',
      workflowDotTone: isWorkflowTarget ? 'green' : null,
      completed: true,
      canSelectForWrite: false,
      defaultSelected: false,
      needsAttention: false,
      reason: '已完整写入并通过页内读回校验，未发布。',
      detail: receiptForCurrentRun.message || '',
      actionKind: 'none'
    };
  }

  // 4. Partial write (e.g. text filled, video/media handed off awaiting verification -> never blind re-upload!)
  if (receiptForCurrentRun?.state === 'partial' || (platformId === 'douyin' && receipt?.state === 'partial')) {
    const msg = receipt?.message || '素材已交接，需在右侧核对。';
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'partial',
      shortLabel: '需核对',
      workflowDotTone: isWorkflowTarget ? 'yellow' : null,
      completed: false,
      canSelectForWrite: false,
      defaultSelected: false,
      needsAttention: true,
      reason: platformId === 'douyin' ? '图片可能已提交，请核对右侧。当前页已暂停重传。' : compactReason(msg, '文案已写入，请核对右侧素材状态。'),
      detail: msg,
      actionKind: 'review-draft'
    };
  }

  const pageBlock = isOpenPlatform && webFillSupported ? batchPageBlock(params.pageStatus) : null;
  if (pageBlock) {
    return {
      platformId, displayName, source, draftKey, statusKey: 'blocked',
      shortLabel: pageBlock.label, workflowDotTone: isWorkflowTarget ? 'yellow' : null,
      completed: false, canSelectForWrite: false, defaultSelected: false, needsAttention: true,
      reason: pageBlock.reason, detail: receiptForCurrentRun?.message || '', actionKind: 'refresh-page'
    };
  }

  // 5. Draft edited after previous write -> old receipt invalidated -> yellow dot!
  if (stalePreviousWrite) {
    const canRetry = webFillSupported && isOpenPlatform && hasLocalDraftContent(draft);
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'stale',
      shortLabel: '需核对',
      workflowDotTone: isWorkflowTarget ? 'yellow' : null,
      completed: false,
      canSelectForWrite: canRetry,
      defaultSelected: false,
      needsAttention: true,
      reason: '本地稿已修改，旧写入结果已失效，请核对后重新填入。',
      detail: '稿件内容或关联素材与上次写入版本不同，已自动移出已完成统计；请确认编辑页后重新填入。',
      actionKind: canRetry ? 'retry-fill' : isOpenPlatform ? 'review-draft' : 'open-card'
    };
  }

  // 6. Blocked / failed / webpage invalidated
  if (receiptMatchesDraft && receiptForCurrentRun?.state === 'blocked') {
    const msg = receiptForCurrentRun.message || '写入受阻，请核对编辑页后重试。';
    const isVerifyOrExisting =
      msg.includes('网页已变化') || msg.includes('已有稿件') || msg.includes('部分写入') || msg.includes('核对');
    const canRetry = webFillSupported && isOpenPlatform;
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'blocked',
      shortLabel: isVerifyOrExisting ? '需核对' : '写入失败',
      workflowDotTone: isWorkflowTarget ? 'yellow' : null,
      completed: false,
      canSelectForWrite: canRetry,
      defaultSelected: false,
      needsAttention: true,
      reason: compactReason(msg, '写入未通过验证，请核对编辑页后重试。'),
      detail: msg,
      actionKind: !isOpenPlatform ? 'open-card' : canRetry ? 'retry-fill' : 'review-draft'
    };
  }

  // 7. Draft eligibility checks
  if (isWorkflowTarget && workflowRun) {
    const out = workflowRun.results[platformId];
    if (out?.conflictWithManualEdit || hasPendingCandidate) {
      return {
        platformId,
        displayName,
        source,
        draftKey,
        statusKey: 'needs_candidate',
        shortLabel: '需核对',
        workflowDotTone: 'yellow',
        completed: false,
        canSelectForWrite: false,
        defaultSelected: false,
        needsAttention: true,
        reason: '检测到手动改稿冲突，请先采纳候选稿或保留手稿。',
        detail: '左栏编辑区已保留候选稿与原手稿对比，确认后再批量填入。',
        actionKind: 'accept-candidate'
      };
    }
    if (out?.status !== 'succeeded') {
      const msg = out?.error?.message || '本次未生成可用稿件。';
      return {
        platformId,
        displayName,
        source,
        draftKey,
        statusKey: 'gen_failed',
        shortLabel: '生成失败',
        workflowDotTone: 'yellow',
        completed: false,
        canSelectForWrite: false,
        defaultSelected: false,
        needsAttention: true,
        reason: compactReason(msg, '本次未能生成可用稿件，可在编辑区单独重试生成。'),
        detail: msg,
        actionKind: 'review-draft'
      };
    }
  } else if (!hasLocalDraftContent(draft)) {
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'no_draft',
      shortLabel: '无本地稿',
      workflowDotTone: null,
      completed: false,
      canSelectForWrite: false,
      defaultSelected: false,
      needsAttention: true,
      reason: '该平台暂无本地稿件。',
      detail: '',
      actionKind: 'review-draft'
    };
  }

  // 8. Native card platforms (YouTube / TikTok / WeChat MP / DEV)
  if (!webFillSupported) {
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'native_card',
      shortLabel: '卡片交付',
      workflowDotTone: isWorkflowTarget ? 'green' : null,
      completed: false,
      canSelectForWrite: false,
      defaultSelected: false,
      needsAttention: true,
      reason: '该平台通过原生工作卡或导出包交付，暂不支持网页自动填入。',
      detail: '可在画布原生卡片或左栏编辑区核对并完成平台专属交付流程。',
      actionKind: isOpenPlatform ? 'review-draft' : 'open-card'
    };
  }

  // 9. Card not currently open on workspace
  if (!isOpenPlatform) {
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'card_closed',
      shortLabel: '未开卡片',
      workflowDotTone: isWorkflowTarget ? 'yellow' : null,
      completed: false,
      canSelectForWrite: false,
      defaultSelected: false,
      needsAttention: true,
      reason: '编辑卡片未打开，请先打开工作卡片并进入空白编辑页。',
      detail: '',
      actionKind: 'open-card'
    };
  }

  // 10. Kuaishou photo > 500 chars -> auto-compress on fill (still selectable & ready!)
  if (isKuaishouPhotoPendingCompression(platformId, draft)) {
    return {
      platformId,
      displayName,
      source,
      draftKey,
      statusKey: 'needs_compress',
      shortLabel: '待压缩',
      workflowDotTone: isWorkflowTarget ? 'green' : null,
      completed: false,
      canSelectForWrite: true,
      defaultSelected: true,
      needsAttention: false,
      reason: '快手图文纯文本超过 500 字，填入时将自动调用 AI 压缩并保留原稿。',
      detail: '',
      actionKind: 'retry-fill'
    };
  }

  // 11. Ready to write
  return {
    platformId,
    displayName,
    source,
    draftKey,
    statusKey: 'ready',
    shortLabel: '待写入',
    workflowDotTone: isWorkflowTarget ? 'green' : null,
    completed: false,
    canSelectForWrite: true,
    defaultSelected: true,
    needsAttention: false,
    reason: '稿件与编辑页就绪，可安全填入。',
    detail: '',
    actionKind: 'retry-fill'
  };
}

export function summarizeWorkflowBatchItems(items: readonly WorkflowBatchItemState[]): WorkflowBatchSummary {
  let completedCount = 0;
  const selectableIds: PlatformId[] = [];
  const needsAttentionIds: PlatformId[] = [];
  const selectableNeedsAttentionIds: PlatformId[] = [];

  for (const item of items) {
    if (item.completed) completedCount += 1;
    if (item.canSelectForWrite) selectableIds.push(item.platformId);
    if (item.needsAttention) needsAttentionIds.push(item.platformId);
    if (item.canSelectForWrite && (item.needsAttention || item.statusKey === 'needs_compress')) {
      selectableNeedsAttentionIds.push(item.platformId);
    }
  }

  return {
    totalCount: items.length,
    completedCount,
    selectableIds,
    needsAttentionIds,
    selectableNeedsAttentionIds
  };
}

export function listAddableLocalDraftCandidates(
  project: ProjectDocument,
  includedPlatforms: readonly PlatformId[]
): AddableLocalDraftCandidate[] {
  const included = new Set(includedPlatforms);
  const result: AddableLocalDraftCandidate[] = [];

  for (const platformId of KNOWN_PLATFORM_IDS) {
    if (included.has(platformId)) continue;
    const draft = project.drafts[platformId];
    const displayName = PLATFORM_DISPLAY_NAMES[platformId];
    const hasDraft = hasLocalDraftContent(draft);
    const webSupported = isWebAutoFillSupported(platformId);
    const cardOpen = project.openPlatforms.includes(platformId);
    const title = draft.title.trim();
    const bodyPreview = draft.body.replace(/\s+/g, ' ').trim().slice(0, 48);

    if (!hasDraft) {
      result.push({
        platformId,
        displayName,
        title: '',
        preview: '',
        canAdd: false,
        cardOpen,
        reason: '暂无本地稿件'
      });
      continue;
    }

    if (!webSupported) {
      result.push({
        platformId,
        displayName,
        title,
        preview: bodyPreview,
        canAdd: false,
        cardOpen,
        reason: '仅支持原生卡片交付，暂不支持网页自动填入'
      });
      continue;
    }

    result.push({
      platformId,
      displayName,
      title: title || '（无标题草稿）',
      preview: bodyPreview || '（仅标题）',
      canAdd: true,
      cardOpen,
      reason: cardOpen ? '已有本地稿，可直接加入本次填入' : '已有本地稿，加入后需先打开编辑卡片'
    });
  }

  return result;
}

function compactReason(raw: string, fallback: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return fallback;
  const firstSentence = trimmed.split(/[。！？!?\n]/)[0]?.trim() || trimmed;
  if (firstSentence.length <= 44) return firstSentence;
  return `${firstSentence.slice(0, 42)}…`;
}
