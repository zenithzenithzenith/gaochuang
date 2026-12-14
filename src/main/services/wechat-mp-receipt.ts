import { createHash } from 'node:crypto';
import path from 'node:path';
import type { PlatformId, ProjectDocument } from '../../shared/types';
import {
  createDefaultWechatMpStatus,
  type WechatMpBridgeErrcode,
  type WechatMpDeliveryStatus,
  type WechatMpGetDraftResponse,
  type WechatMpSaveDraftRequest,
  type WechatMpSaveDraftResponse,
  type WechatMpStage
} from '../../shared/wechat-mp';
import type { SaveProjectResult } from '../project-disk-store';
import type { WechatDraftBridgeManager } from './wechat-draft-bridge-config';
import { WechatDraftClientError, type WechatDraftSaveInput } from './wechat-draft-client';

const FIRST_CREATE_GUIDANCE = '上次新建公众号草稿的结果未知。请先打开官方草稿箱核对；找到就绑定该草稿，确认没有创建才解除新建锁定。';

const BRIDGE_ERRCODES: readonly WechatMpBridgeErrcode[] = [
  'WECHAT_PERMISSION_DENIED',
  'WECHAT_IP_NOT_ALLOWED',
  'WECHAT_TIMEOUT',
  'WECHAT_API_ERROR',
  'TITLE_TOO_LONG',
  'COVER_MISSING',
  'IMAGE_MISSING',
  'IMAGE_INVALID',
  'UNSUPPORTED_IMAGE_TYPE',
  'CONTENT_TOO_LONG',
  'CONTENT_TOO_LARGE',
  'UNAUTHORIZED'
];

export function normalizeProjectArchivePath(
  filePath: string | null | undefined,
  fallbackPath?: string | null
): string {
  const candidate =
    typeof filePath === 'string' && filePath.trim()
      ? filePath.trim()
      : typeof fallbackPath === 'string' && fallbackPath.trim()
        ? fallbackPath.trim()
        : '';
  if (!candidate) return '';
  const resolved = path.resolve(candidate);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function hasRecordedWechatReceipt(status: WechatMpDeliveryStatus | null | undefined): boolean {
  if (!status) return false;
  return Boolean(
    (typeof status.mediaId === 'string' && status.mediaId.trim()) ||
      (typeof status.coverMediaId === 'string' && status.coverMediaId.trim()) ||
      status.lastSavedAt ||
      status.lastVerifiedAt ||
      status.firstCreatePendingAt ||
      status.pendingVerification ||
      status.stage !== 'idle'
  );
}

function parseTimestampMs(value: string | null | undefined): number {
  if (typeof value !== 'string' || !value.trim()) return -1;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : -1;
}

function receiptFreshnessMs(status: WechatMpDeliveryStatus | null | undefined): number {
  if (!status) return -1;
  return Math.max(parseTimestampMs(status.lastSavedAt), parseTimestampMs(status.lastVerifiedAt));
}

function trimmedOrNull(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * 合并主进程已记录的公众号回执与普通项目保存传入的 status.wechatMp：
 * - 绝不因渲染进程旧快照覆盖掉已记录的 mediaId / 回执状态；
 * - 若主进程尚无任何回执记录，则沿用传入状态。
 */
export function mergeRecordedWechatReceipt(
  recorded: WechatMpDeliveryStatus | null | undefined,
  incoming: WechatMpDeliveryStatus | null | undefined
): WechatMpDeliveryStatus {
  if (!hasRecordedWechatReceipt(recorded)) {
    return incoming ? { ...createDefaultWechatMpStatus(), ...incoming } : createDefaultWechatMpStatus();
  }
  const base = { ...createDefaultWechatMpStatus(), ...recorded! };
  if (!hasRecordedWechatReceipt(incoming)) {
    return base;
  }
  const candidate = { ...createDefaultWechatMpStatus(), ...incoming! };
  const recordedMediaId = trimmedOrNull(base.mediaId);
  const candidateMediaId = trimmedOrNull(candidate.mediaId);

  if (base.firstCreatePendingAt && !recordedMediaId) return base;
  if (recordedMediaId && candidateMediaId !== recordedMediaId) {
    return base;
  }
  if (!recordedMediaId && candidateMediaId) {
    return candidate;
  }
  if (receiptFreshnessMs(candidate) > receiptFreshnessMs(base)) {
    return candidate;
  }
  return base;
}

export function wechatBridgeErrorCode(
  code: string
): 'local_no_config' | 'local_no_bridge' | 'local_network_error' | 'local_timeout' | WechatMpBridgeErrcode {
  if (code === 'INVALID_CONFIG' || code === 'INSECURE_ENDPOINT') return 'local_no_config';
  if (code === 'TIMEOUT') return 'local_timeout';
  if (code === 'NETWORK_ERROR') return 'local_network_error';
  return BRIDGE_ERRCODES.includes(code as WechatMpBridgeErrcode)
    ? (code as WechatMpBridgeErrcode)
    : 'local_no_bridge';
}

export function wechatContentHash(html: string): string {
  return createHash('sha256').update(String(html ?? '').replace(/\r\n?/g, '\n').trim(), 'utf8').digest('hex');
}

export interface WechatMpSessionControllerDeps {
  getStoreArchivePath: () => string;
  getCurrentProject: () => ProjectDocument;
  setCurrentProject: (project: ProjectDocument) => void;
  saveProjectToDisk: (
    project: ProjectDocument,
    revisionReason?: string,
    revisionPlatform?: PlatformId | 'both' | 'all'
  ) => SaveProjectResult;
  broadcastProjectUpdated: (project: ProjectDocument) => void;
  wechatBridge: Pick<WechatDraftBridgeManager, 'saveDraft' | 'getDraft'>;
  buildBridgeInput: (project: ProjectDocument, req: WechatMpSaveDraftRequest) => WechatDraftSaveInput;
  nowIso?: () => string;
}

export interface WechatReceiptPersistResult {
  belongedToActive: boolean;
  persistedToDisk: boolean;
  persistWarning?: string;
  status: WechatMpDeliveryStatus;
}

export interface WechatMpSessionController {
  prepareOrdinaryProjectSave(incomingProject: ProjectDocument): ProjectDocument;
  syncSavedProject(project: ProjectDocument): void;
  getKnownSessionReceipt(archivePath?: string): WechatMpDeliveryStatus | null;
  saveDraft(req: WechatMpSaveDraftRequest): Promise<WechatMpSaveDraftResponse>;
  getDraft(mediaId: string): Promise<WechatMpGetDraftResponse>;
  resolveFirstCreate(mediaId?: string): Promise<WechatMpGetDraftResponse>;
}

export function createWechatMpSessionController(
  deps: WechatMpSessionControllerDeps
): WechatMpSessionController {
  const nowIso = deps.nowIso ?? (() => new Date().toISOString());
  const sessionReceipts = new Map<string, WechatMpDeliveryStatus>();
  const inFlightSaves = new Map<string, { startedAt: string; isFirstCreate: boolean }>();

  function getActiveArchiveKey(project?: ProjectDocument | null): string {
    return normalizeProjectArchivePath(deps.getStoreArchivePath(), project?.status?.localFilePath);
  }

  function resolveKnownStatus(project: ProjectDocument, archiveKey: string): WechatMpDeliveryStatus {
    const projectKey = normalizeProjectArchivePath(project.status.localFilePath, archiveKey);
    const sessionReceipt = archiveKey ? sessionReceipts.get(archiveKey) : undefined;
    const projectReceipt = projectKey === archiveKey ? project.status.wechatMp : undefined;
    // sessionReceipts 只保存本会话内最新一次已确认/内存暂存的回执，优先合并较新者。
    return mergeRecordedWechatReceipt(sessionReceipt, projectReceipt);
  }

  function formatDiskPersistWarning(mediaId: string | null, reason: string): string {
    if (mediaId) {
      return `本地项目存档写盘失败（${reason}）；本次会话已保留已知草稿 ID ${mediaId}，继续保存将更新同一草稿，关闭稿窗前请检查磁盘权限或重新保存项目。`;
    }
    return `本地项目存档写盘失败（${reason}）；本次会话状态暂存内存，关闭稿窗前请检查磁盘权限。`;
  }

  function combineWarnings(...parts: Array<string | undefined | null>): string | undefined {
    const clean = parts.map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean);
    return clean.length > 0 ? clean.join(' ') : undefined;
  }

  function persistReceipt(
    ownerArchiveKey: string,
    buildNextStatus: (latestPrev: WechatMpDeliveryStatus) => WechatMpDeliveryStatus
  ): WechatReceiptPersistResult {
    const latest = deps.getCurrentProject();
    const activeArchiveKey = normalizeProjectArchivePath(deps.getStoreArchivePath());
    const latestArchiveKey = normalizeProjectArchivePath(latest.status.localFilePath, activeArchiveKey);

    const sameArchive =
      Boolean(ownerArchiveKey) &&
      activeArchiveKey === ownerArchiveKey &&
      latestArchiveKey === ownerArchiveKey;

    const latestPrev = sameArchive
      ? resolveKnownStatus(latest, ownerArchiveKey)
      : sessionReceipts.get(ownerArchiveKey) ?? createDefaultWechatMpStatus();

    const baseStatus = buildNextStatus(latestPrev);
    if (ownerArchiveKey) {
      sessionReceipts.set(ownerArchiveKey, baseStatus);
    }

    if (!sameArchive) {
      return {
        belongedToActive: false,
        persistedToDisk: false,
        status: baseStatus
      };
    }

    // 只合并 status.wechatMp 到主进程最新项目，完整保留等待期间用户对发布说明标题、正文、其他平台稿件与便签的并行编辑。
    const nextProj: ProjectDocument = {
      ...latest,
      status: { ...latest.status, wechatMp: baseStatus }
    };

    let saved: SaveProjectResult;
    try {
      saved = deps.saveProjectToDisk(nextProj);
    } catch (err) {
      saved = {
        ok: false,
        savedAt: '',
        project: nextProj,
        error: err instanceof Error ? err.message : String(err)
      };
    }

    if (saved.ok) {
      const persistedStatus = saved.project.status.wechatMp ?? baseStatus;
      sessionReceipts.set(ownerArchiveKey, persistedStatus);
      deps.setCurrentProject(saved.project);
      deps.broadcastProjectUpdated(saved.project);
      return {
        belongedToActive: true,
        persistedToDisk: true,
        status: persistedStatus
      };
    }

    const persistReason = saved.error?.trim() || '写入项目存档失败';
    const persistWarning = formatDiskPersistWarning(trimmedOrNull(baseStatus.mediaId), persistReason);
    const sessionStatus: WechatMpDeliveryStatus = {
      ...baseStatus,
      lastError: combineWarnings(baseStatus.lastError, persistWarning) ?? persistWarning,
      lastSummary: combineWarnings(baseStatus.lastSummary, persistWarning) ?? persistWarning
    };
    sessionReceipts.set(ownerArchiveKey, sessionStatus);

    const inMemoryProj: ProjectDocument = {
      ...latest,
      status: { ...latest.status, wechatMp: sessionStatus }
    };
    deps.setCurrentProject(inMemoryProj);
    deps.broadcastProjectUpdated(inMemoryProj);

    return {
      belongedToActive: true,
      persistedToDisk: false,
      persistWarning,
      status: sessionStatus
    };
  }

  return {
    prepareOrdinaryProjectSave(incomingProject: ProjectDocument): ProjectDocument {
      const activeArchiveKey = normalizeProjectArchivePath(deps.getStoreArchivePath());
      const existing = deps.getCurrentProject();
      const recorded = resolveKnownStatus(existing, activeArchiveKey);
      const mergedWechat = mergeRecordedWechatReceipt(recorded, incomingProject.status?.wechatMp);
      return {
        ...incomingProject,
        status: {
          ...incomingProject.status,
          wechatMp: mergedWechat
        }
      };
    },

    syncSavedProject(project: ProjectDocument): void {
      const archiveKey = getActiveArchiveKey(project);
      if (archiveKey && hasRecordedWechatReceipt(project.status.wechatMp)) {
        sessionReceipts.set(archiveKey, project.status.wechatMp!);
      }
    },

    getKnownSessionReceipt(archivePath?: string): WechatMpDeliveryStatus | null {
      const archiveKey = normalizeProjectArchivePath(archivePath ?? deps.getStoreArchivePath());
      return archiveKey ? sessionReceipts.get(archiveKey) ?? null : null;
    },

    async saveDraft(req: WechatMpSaveDraftRequest): Promise<WechatMpSaveDraftResponse> {
      const curProj = deps.getCurrentProject();
      const ownerArchiveKey = getActiveArchiveKey(curProj);
      const prev = resolveKnownStatus(curProj, ownerArchiveKey);
      const knownMediaId = trimmedOrNull(prev.mediaId) ?? undefined;
      if (req.mediaId && trimmedOrNull(req.mediaId) !== knownMediaId) {
        return { stage: 'failed', mediaId: knownMediaId, message: '待更新的草稿 ID 已改变，请重新打开本卡片核对后再保存。', errcode: 'local_readback_mismatch' };
      }

      // 拦住同一项目存档上的并行保存（特别是并行首次保存，避免触发两次 draft/add 重复建稿）。
      const activeFlight = ownerArchiveKey ? inFlightSaves.get(ownerArchiveKey) : undefined;
      if (activeFlight) {
        const isFirst = activeFlight.isFirstCreate || !knownMediaId;
        const message = isFirst
          ? '首次公众号草稿正在创建中，已拦住并行保存以避免重复建稿；请等待当前保存返回草稿 ID 后再继续。'
          : `公众号草稿（${knownMediaId}）正在保存中，已拦住并行请求；请等待当前保存完成后再操作。`;
        return {
          stage: 'save_requested',
          ...(knownMediaId ? { mediaId: knownMediaId } : {}),
          ...(prev.coverMediaId ? { coverMediaId: prev.coverMediaId } : {}),
          message,
          pendingVerification: Boolean(knownMediaId),
          warning: message,
          errcode: 'local_save_in_flight'
        };
      }

      if (!knownMediaId && prev.firstCreatePendingAt) {
        return { stage: 'saved_pending_verify', message: FIRST_CREATE_GUIDANCE, pendingVerification: true, errcode: 'local_create_uncertain' };
      }
      if (ownerArchiveKey) {
        inFlightSaves.set(ownerArchiveKey, {
          startedAt: nowIso(),
          isFirstCreate: !knownMediaId
        });
      }

      try {
        let bridgeInput: WechatDraftSaveInput;
        try {
          bridgeInput = deps.buildBridgeInput(
            curProj,
            knownMediaId ? { ...req, mediaId: knownMediaId } : req
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => {
            const mediaId = knownMediaId ?? latestPrev.mediaId ?? null;
            return {
              ...latestPrev,
              stage: 'failed',
              mediaId,
              lastError: message,
              lastSummary: `${message}；本地稿件已保留。`,
              pendingVerification: Boolean(mediaId)
            };
          });
          return {
            stage: 'failed',
            mediaId: persisted.status.mediaId ?? undefined,
            coverMediaId: persisted.status.coverMediaId ?? undefined,
            message: persisted.status.lastSummary,
            pendingVerification: persisted.status.pendingVerification,
            ...(persisted.persistWarning ? { warning: persisted.persistWarning } : {}),
            errcode: 'local_missing_asset'
          };
        }

        // Commit the guard before an operation that could create a draft. A crash after the
        // bridge accepted the request but before its reply must not enable duplicate creation.
        if (!knownMediaId) {
          if (!ownerArchiveKey) return { stage: 'failed', message: '请先保存本地项目，再新建公众号草稿。', errcode: 'local_create_not_journaled' };
          const marker = nowIso();
          const journal = persistReceipt(ownerArchiveKey, (latestPrev) => ({
            ...latestPrev, stage: 'save_requested', firstCreatePendingAt: marker,
            pendingVerification: true, titleSnapshot: bridgeInput.title,
            coverMediaId: null, contentHash: null, lastSummary: '正在新建公众号草稿，等待回执。'
          }));
          if (!journal.persistedToDisk) {
            // The request hasn't started, so the guard can be cleared; no uncertain remote write.
            persistReceipt(ownerArchiveKey, () => prev);
            const message = '无法先记录本地防重建标记，未请求创建公众号草稿。请检查项目是否可写。';
            return { stage: 'failed', message, warning: message, errcode: 'local_create_not_journaled' };
          }
        }

        let result: Awaited<ReturnType<WechatDraftBridgeManager['saveDraft']>>;
        try {
          result = await deps.wechatBridge.saveDraft(bridgeInput);
        } catch (err) {
          result = {
            ok: false,
            error: err instanceof WechatDraftClientError
              ? err.info : { code: 'NETWORK_ERROR', message: '未能确认草稿桥接服务的响应。', retryable: true }
          };
        }

        if (result.ok && (!trimmedOrNull(result.mediaId) || (knownMediaId && result.mediaId !== knownMediaId))) {
          result = { ok: false, error: { code: 'INVALID_RESPONSE', message: '桥接返回的草稿 ID 无法确认，已保留原草稿编号。', retryable: false } };
        }
        if (result.ok) {
          const expectation = result.expectation;
          const evidence = expectation?.title === bridgeInput.title && /^[a-f0-9]{64}$/.test(expectation.contentHash)
            && Boolean(trimmedOrNull(expectation.thumbMediaId)) ? expectation : null;
          const verified = result.pendingVerification === false && !!evidence && result.title === evidence.title
            && result.thumbMediaId === evidence.thumbMediaId && wechatContentHash(result.contentHtml) === evidence.contentHash;
          const evidenceWarning = !evidence ? '桥接未提供本次提交的完整核对证据，请更新桥接后重试或到官方草稿箱核对。' : undefined;
          const savedTimestamp = nowIso();
          const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => ({
            ...latestPrev,
            stage: verified ? 'saved_verified' : 'saved_pending_verify',
            mediaId: result.mediaId,
            // Never treat the observed response, or a preceding revision, as expected evidence.
            coverMediaId: evidence?.thumbMediaId ?? null,
            titleSnapshot: bridgeInput.title,
            contentHash: evidence?.contentHash ?? null,
            firstCreatePendingAt: null,
            lastSavedAt: savedTimestamp,
            lastVerifiedAt: verified ? savedTimestamp : latestPrev.lastVerifiedAt,
            lastError: verified ? null : combineWarnings(result.warning, evidenceWarning) || '回读内容与提交内容不一致，待人工核对。',
            lastSummary: verified
              ? `已存入公众号草稿箱并读回核对：草稿 ID ${result.mediaId}，封面素材 ID ${result.thumbMediaId || '未回传'}。`
              : combineWarnings(result.warning, evidenceWarning) || `草稿已保存（ID ${result.mediaId}），但回读未通过，请到公众号草稿箱核对。`,
            pendingVerification: !verified
          }));
          const warning = combineWarnings(result.warning, evidenceWarning, persisted.persistWarning);
          return {
            stage: persisted.status.stage,
            mediaId: persisted.status.mediaId ?? undefined,
            coverMediaId: persisted.status.coverMediaId ?? undefined,
            article: { title: persisted.status.titleSnapshot, content: result.contentHtml },
            message: persisted.status.lastSummary,
            pendingVerification: persisted.status.pendingVerification,
            ...(warning ? { warning } : {})
          };
        }

        const definiteRejection = ['INVALID_CONFIG', 'INSECURE_ENDPOINT', 'UNAUTHORIZED', 'BAD_REQUEST'].includes(result.error.code);
        const unknownCreate = !knownMediaId && (!definiteRejection || result.manualCheckRequired || result.autoRetryDisabled);
        const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => {
          const mediaId = knownMediaId ?? trimmedOrNull(latestPrev.mediaId);
          const pending = Boolean(mediaId || unknownCreate);
          const stage: WechatMpStage = pending ? 'saved_pending_verify' : 'failed';
          const message = result.guidance || result.error.message;
          return {
            ...latestPrev,
            stage,
            mediaId,
            firstCreatePendingAt: unknownCreate ? latestPrev.firstCreatePendingAt ?? nowIso() : null,
            ...(mediaId && !definiteRejection ? { titleSnapshot: bridgeInput.title, contentHash: null, coverMediaId: null } : {}),
            lastError: message,
            lastSummary: unknownCreate ? FIRST_CREATE_GUIDANCE
              : mediaId ? `${message} 已知草稿 ID ${mediaId}，请先在公众号草稿箱核对。`
                : `${message} 本地稿件已保留，未触发发布。`,
            pendingVerification: pending
          };
        });
        return {
          stage: persisted.status.stage,
          mediaId: persisted.status.mediaId ?? undefined,
          coverMediaId: persisted.status.coverMediaId ?? undefined,
          message: persisted.status.lastSummary,
          pendingVerification: persisted.status.pendingVerification,
          ...(persisted.persistWarning ? { warning: persisted.persistWarning } : {}),
          errcode: unknownCreate ? 'local_create_uncertain' : wechatBridgeErrorCode(result.error.serverCode || result.error.code)
        };
      } finally {
        if (ownerArchiveKey) {
          inFlightSaves.delete(ownerArchiveKey);
        }
      }
    },

    async getDraft(mediaId: string): Promise<WechatMpGetDraftResponse> {
      const trimmed = trimmedOrNull(mediaId);
      const curProj = deps.getCurrentProject();
      const ownerArchiveKey = getActiveArchiveKey(curProj);
      const expected = resolveKnownStatus(curProj, ownerArchiveKey);
      if (!trimmed || trimmed !== trimmedOrNull(expected.mediaId)) {
        return {
          stage: expected.stage, mediaId: expected.mediaId ?? undefined,
          pendingVerification: expected.pendingVerification,
          message: '只能核对本项目已绑定的公众号草稿。', errcode: 'local_readback_mismatch'
        };
      }
      if (inFlightSaves.has(ownerArchiveKey)) {
        return { stage: 'save_requested', mediaId: trimmed, pendingVerification: true,
          message: '公众号草稿正在保存，请等写入结束再核对。', errcode: 'local_save_in_flight' };
      }
      if (ownerArchiveKey) sessionReceipts.set(ownerArchiveKey, expected);

      let detail: string | null = null;
      let code: WechatMpGetDraftResponse['errcode'];
      let observed: WechatMpGetDraftResponse['article'];
      try {
        const result = await deps.wechatBridge.getDraft(trimmed);
        if (!result.ok) {
          detail = result.error.message;
          code = wechatBridgeErrorCode(result.error.serverCode || result.error.code);
        } else {
          observed = { title: result.title, content: result.contentHtml };
          const mismatches: string[] = [];
          const insufficient: string[] = [];
          if (result.mediaId !== trimmed) mismatches.push('草稿 ID');
          if (!expected.titleSnapshot) insufficient.push('标题');
          else if (result.title !== expected.titleSnapshot) mismatches.push('标题');
          if (!expected.contentHash) insufficient.push('正文');
          else if (wechatContentHash(result.contentHtml) !== expected.contentHash) mismatches.push('正文');
          if (!expected.coverMediaId) insufficient.push('封面');
          else if (result.thumbMediaId !== expected.coverMediaId) mismatches.push('封面');
          if (mismatches.length || insufficient.length) {
            detail = [mismatches.length ? '不一致：' + mismatches.join('、') : '',
              insufficient.length ? '缺少上次写入证据：' + insufficient.join('、') : ''].filter(Boolean).join('；');
            code = 'local_readback_mismatch';
          }
        }
      } catch (error) {
        const mapped = error instanceof WechatDraftClientError ? error.info : null;
        detail = mapped?.message || '无法连接公众号草稿桥接服务。';
        code = mapped ? wechatBridgeErrorCode(mapped.code) : 'local_network_error';
      }

      const latest = deps.getCurrentProject();
      const latestStatus = getActiveArchiveKey(latest) === ownerArchiveKey
        ? resolveKnownStatus(latest, ownerArchiveKey) : sessionReceipts.get(ownerArchiveKey);
      if (inFlightSaves.has(ownerArchiveKey) || !latestStatus || latestStatus.mediaId !== expected.mediaId ||
        latestStatus.titleSnapshot !== expected.titleSnapshot || latestStatus.contentHash !== expected.contentHash ||
        latestStatus.coverMediaId !== expected.coverMediaId || latestStatus.lastSavedAt !== expected.lastSavedAt) {
        return { stage: latestStatus?.stage ?? 'saved_pending_verify', mediaId: latestStatus?.mediaId ?? undefined,
          pendingVerification: true, message: '核对期间草稿回执已变化，请重新核对。', errcode: 'local_readback_mismatch' };
      }

      const verified = detail === null;
      const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => ({
        ...latestPrev,
        stage: verified ? 'saved_verified' : 'saved_pending_verify',
        lastVerifiedAt: verified ? nowIso() : latestPrev.lastVerifiedAt,
        lastError: detail,
        lastSummary: verified
          ? '读回核对通过：草稿 ID、标题、完整正文与封面素材 ID 均一致。'
          : '草稿未通过核对：' + detail + '。请到公众号草稿箱核对。',
        pendingVerification: !verified
      }));
      return {
        stage: persisted.status.stage, mediaId: trimmed, coverMediaId: persisted.status.coverMediaId ?? undefined,
        article: observed, message: persisted.status.lastSummary, pendingVerification: persisted.status.pendingVerification,
        ...(persisted.persistWarning ? { warning: persisted.persistWarning } : {}), ...(code ? { errcode: code } : {})
      };
    },

    async resolveFirstCreate(inputId?: string): Promise<WechatMpGetDraftResponse> {
      const mediaId = trimmedOrNull(inputId);
      const current = deps.getCurrentProject();
      const archive = getActiveArchiveKey(current);
      const expected = resolveKnownStatus(current, archive);
      if (!archive || !expected.firstCreatePendingAt || expected.mediaId || inFlightSaves.has(archive)) {
        return { stage: expected.stage, message: '当前没有可解除的新建锁定，或正在等待草稿服务响应。',
          mediaId: expected.mediaId ?? undefined, pendingVerification: expected.pendingVerification };
      }
      if (inputId !== undefined && (!mediaId || !/^[a-zA-Z0-9_-]{1,512}$/.test(mediaId))) {
        return { stage: 'saved_pending_verify', message: '公众号草稿 ID 格式无效，仍保留新建锁定。',
          pendingVerification: true, errcode: 'local_readback_mismatch' };
      }
      inFlightSaves.set(archive, { startedAt: nowIso(), isFirstCreate: false });
      try {
        if (mediaId) {
          let matches = false;
          try {
            const result = await deps.wechatBridge.getDraft(mediaId);
            matches = result.ok && result.mediaId === mediaId && Boolean(expected.titleSnapshot) &&
              result.title === expected.titleSnapshot;
          } catch {
            // Do not release guard if the service is unreachable.
          }
          if (!matches || getActiveArchiveKey(deps.getCurrentProject()) !== archive) {
            return { stage: 'saved_pending_verify', pendingVerification: true,
              message: '无法核实该草稿 ID 与上次提交的标题一致，未绑定，仍保留新建锁定。', errcode: 'local_readback_mismatch' };
          }
        }
        // Author explicitly confirmed the result in the official draft box. A checked ID is
        // now safe to update, but the observed body and cover cannot become expected evidence.
        const summary = mediaId ? '已绑定核实的现有公众号草稿 ID；正文和封面尚未核对。'
          : '已按你的确认解除新建锁定，可再次发起新建。';
        const persisted = persistReceipt(archive, (latestPrev) => ({
          ...latestPrev,
          stage: mediaId ? 'saved_pending_verify' : 'idle',
          firstCreatePendingAt: null, mediaId,
          contentHash: null, coverMediaId: null,
          titleSnapshot: mediaId ? expected.titleSnapshot : '',
          lastError: null, lastSummary: summary, pendingVerification: Boolean(mediaId)
        }));
        if (!persisted.persistedToDisk) {
          // A manual release is never made effective only in memory.
          persistReceipt(archive, () => expected);
          return { stage: 'saved_pending_verify', pendingVerification: true,
            message: '无法写入本地项目，仍保留新建锁定。', errcode: 'local_create_not_journaled' };
        }
        return { stage: persisted.status.stage, mediaId: mediaId ?? undefined, message: summary,
          pendingVerification: persisted.status.pendingVerification };
      } finally {
        inFlightSaves.delete(archive);
      }
    }
  };
}
