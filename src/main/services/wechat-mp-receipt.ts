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
import type { WechatDraftSaveInput } from './wechat-draft-client';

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

  if (recordedMediaId && !candidateMediaId) {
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
  return createHash('sha256').update(String(html ?? ''), 'utf8').digest('hex');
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
      const knownMediaId = trimmedOrNull(req.mediaId) ?? trimmedOrNull(prev.mediaId) ?? undefined;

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

        let result: Awaited<ReturnType<WechatDraftBridgeManager['saveDraft']>>;
        try {
          result = await deps.wechatBridge.saveDraft(bridgeInput);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => {
            const mediaId = knownMediaId ?? latestPrev.mediaId ?? null;
            return {
              ...latestPrev,
              stage: 'failed',
              mediaId,
              lastError: message,
              lastSummary: `${message}；本地稿件已保留，未触发发布。`,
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
            errcode: 'local_no_config'
          };
        }

        if (result.ok) {
          const verified = result.pendingVerification !== true;
          const savedTimestamp = nowIso();
          const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => ({
            ...latestPrev,
            stage: verified ? 'saved_verified' : 'saved_pending_verify',
            mediaId: result.mediaId,
            coverMediaId: result.thumbMediaId || latestPrev.coverMediaId,
            titleSnapshot: result.title || bridgeInput.title,
            contentHash: verified ? wechatContentHash(result.contentHtml) : latestPrev.contentHash,
            lastSavedAt: savedTimestamp,
            lastVerifiedAt: verified ? savedTimestamp : latestPrev.lastVerifiedAt,
            lastError: verified ? null : result.warning || '回读内容与提交内容不一致，待人工核对。',
            lastSummary: verified
              ? `已存入公众号草稿箱并读回核对：草稿 ID ${result.mediaId}，封面素材 ID ${result.thumbMediaId || '未回传'}。`
              : result.warning || `草稿已保存（ID ${result.mediaId}），但回读未通过，请到公众号草稿箱核对。`,
            pendingVerification: !verified
          }));
          const warning = combineWarnings(result.warning, persisted.persistWarning);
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

        const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => {
          const mediaId = trimmedOrNull(result.mediaId) ?? knownMediaId ?? trimmedOrNull(latestPrev.mediaId) ?? null;
          const pending = Boolean(mediaId);
          const stage: WechatMpStage = pending ? 'saved_pending_verify' : 'failed';
          const message = result.guidance || result.error.message;
          return {
            ...latestPrev,
            stage,
            mediaId,
            lastError: message,
            lastSummary: pending
              ? `${message} 已知草稿 ID ${mediaId}，请先在公众号草稿箱核对，不要重复新建。`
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
          errcode: wechatBridgeErrorCode(result.error.code)
        };
      } finally {
        if (ownerArchiveKey) {
          inFlightSaves.delete(ownerArchiveKey);
        }
      }
    },

    async getDraft(mediaId: string): Promise<WechatMpGetDraftResponse> {
      const trimmed = trimmedOrNull(mediaId) ?? '';
      const curProj = deps.getCurrentProject();
      const ownerArchiveKey = getActiveArchiveKey(curProj);

      if (!trimmed) {
        const message = '缺少草稿 ID，无法读回核对。';
        const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => ({
          ...latestPrev,
          stage: latestPrev.mediaId ? 'saved_pending_verify' : 'failed',
          lastError: message,
          lastSummary: message,
          pendingVerification: Boolean(latestPrev.mediaId)
        }));
        return {
          stage: persisted.status.stage,
          mediaId: persisted.status.mediaId ?? undefined,
          coverMediaId: persisted.status.coverMediaId ?? undefined,
          message: persisted.status.lastSummary,
          pendingVerification: persisted.status.pendingVerification,
          ...(persisted.persistWarning ? { warning: persisted.persistWarning } : {}),
          errcode: 'local_no_config'
        };
      }

      const result = await deps.wechatBridge.getDraft(trimmed);
      if (!result.ok) {
        const message = result.error.message;
        const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => {
          const resolvedId = trimmedOrNull(latestPrev.mediaId) ?? trimmed;
          const pending = Boolean(resolvedId);
          return {
            ...latestPrev,
            stage: pending ? 'saved_pending_verify' : 'failed',
            mediaId: resolvedId,
            lastError: message,
            lastSummary: `${message} 已知草稿 ID ${resolvedId}，请到公众号草稿箱核对。`,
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
          errcode: wechatBridgeErrorCode(result.error.code)
        };
      }

      const readbackHash = wechatContentHash(result.contentHtml);
      const verifiedAt = nowIso();
      const persisted = persistReceipt(ownerArchiveKey, (latestPrev) => {
        const mismatches: string[] = [];
        if (result.mediaId !== trimmed) mismatches.push('草稿 ID');
        if (latestPrev.titleSnapshot && result.title !== latestPrev.titleSnapshot) mismatches.push('标题');
        if (latestPrev.contentHash && readbackHash !== latestPrev.contentHash) mismatches.push('正文');
        if (latestPrev.coverMediaId && result.thumbMediaId !== latestPrev.coverMediaId) mismatches.push('封面素材 ID');
        const verified = mismatches.length === 0;
        return {
          ...latestPrev,
          stage: verified ? 'saved_verified' : 'saved_pending_verify',
          mediaId: trimmed,
          coverMediaId: result.thumbMediaId || latestPrev.coverMediaId,
          titleSnapshot: result.title || latestPrev.titleSnapshot,
          contentHash: verified ? readbackHash : latestPrev.contentHash,
          lastVerifiedAt: verified ? verifiedAt : latestPrev.lastVerifiedAt,
          lastError: verified ? null : `回读不一致：${mismatches.join('、')}`,
          lastSummary: verified
            ? `读回核对通过：草稿 ID ${trimmed}，标题、正文与封面素材 ID 均一致。`
            : `草稿 ${trimmed} 已读回，但${mismatches.join('、')}与预期不一致；请到公众号草稿箱人工核对。`,
          pendingVerification: !verified
        };
      });
      return {
        stage: persisted.status.stage,
        mediaId: trimmed,
        coverMediaId: persisted.status.coverMediaId ?? undefined,
        article: { title: result.title, content: result.contentHtml },
        message: persisted.status.lastSummary,
        pendingVerification: persisted.status.pendingVerification,
        ...(persisted.persistWarning ? { warning: persisted.persistWarning } : {})
      };
    }
  };
}
