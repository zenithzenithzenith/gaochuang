import fs from 'node:fs';
import { fingerprintRevisionMedia, revisionFingerprintMatches } from './revision-media-fingerprint';
import path from 'node:path';
import type { AgentSettings, PlatformId, RevisionMediaRecovery } from '../shared/types';
import type { ProjectDocumentV3 } from '../shared/creator-contract';
import {
  CURRENT_PROJECT_VERSION,
  createDefaultProjectV3,
  formatLocalTimestamp,
  migrateProjectDocument,
  prepareProjectForSave,
  restoreRevisionForPlatform as restoreRevisionForPlatformPure
} from '../shared/project-migration';

export interface ProjectLoadMeta {
  ok: boolean;
  migratedFromVersion: number | null;
  warnings: string[];
  backupCreatedPath?: string;
  legacyBackupPath?: string;
  v1BackupPath?: string;
  readOnlyFutureVersion: boolean;
}

export interface SaveProjectResult {
  ok: boolean;
  savedAt: string;
  project: ProjectDocumentV3;
  readOnlyBlocked?: boolean;
  backupFailed?: boolean;
  backupPath?: string;
  error?: string;
  legacyBackupPath?: string;
  v1BackupPath?: string;
}

export interface RestoreRevisionResult {
  ok: boolean;
  project: ProjectDocumentV3;
  backupRevisionId?: string;
  mediaRecovery?: RevisionMediaRecovery;
  readOnlyBlocked?: boolean;
  error?: string;
}

export function createDefaultSettings(): AgentSettings {
  return {
    mode: 'auto',
    provider: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini'
  };
}

function makeFileSafeTimestamp(date = new Date()): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
    '-',
    pad(date.getMilliseconds(), 3)
  ].join('');
}

/**
 * Reliable atomic byte-exact file replacement: write Buffer to same-directory temp file, fsync, then rename.
 * Protects against truncated/half-written files and preserves exact original bytes (including BOM/CRLF).
 */
export function atomicWriteBytesSync(targetPath: string, content: Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;

  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeSync(fd, content, 0, content.byteLength, 0);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.renameSync(tmpPath, targetPath);
        lastErr = null;
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        lastErr = err;
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
          break;
        }
      }
    }

    if (lastErr) {
      throw lastErr;
    }
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close cleanup errors
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore temp cleanup errors
    }
    throw err;
  }
}

/**
 * Reliable atomic UTF-8 file replacement: write to same-directory temp file, fsync, then rename.
 * Protects against truncated/half-written JSON on crash or power loss.
 */
export function atomicWriteFileSync(targetPath: string, content: string): void {
  atomicWriteBytesSync(targetPath, Buffer.from(content, 'utf8'));
}

type LegacyBackupOutcome =
  | { status: 'none' }
  | { status: 'ok'; path: string; fromVersion: number; reused: boolean }
  | { status: 'error'; path: string; fromVersion: number; reason: string; error: string };

export class ProjectDiskStore {
  readonly baseDir: string;
  readonly projectFilePath: string;
  readonly settingsFilePath: string;
  private readonly hydrateImages?: (project: ProjectDocumentV3) => ProjectDocumentV3;
  private readonly writeBackupBytes: (targetPath: string, content: Buffer) => void;
  private readOnlyFutureVersion = false;
  private pendingLegacyRawBackup: { rawBytes: Buffer; fromVersion: number } | null = null;
  private lastLoadMeta: ProjectLoadMeta = {
    ok: true,
    migratedFromVersion: null,
    warnings: [],
    readOnlyFutureVersion: false
  };

  constructor(
    baseDir: string,
    options?: {
      hydrateImages?: (project: ProjectDocumentV3) => ProjectDocumentV3;
      writeBackupBytes?: (targetPath: string, content: Buffer) => void;
    }
  ) {
    this.baseDir = path.resolve(baseDir);
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.projectFilePath = path.join(this.baseDir, 'project-workspace.json');
    this.settingsFilePath = path.join(this.baseDir, 'agent-settings.json');
    this.hydrateImages = options?.hydrateImages;
    this.writeBackupBytes = options?.writeBackupBytes ?? atomicWriteBytesSync;
  }

  getMigrationMeta(): ProjectLoadMeta {
    return {
      ...this.lastLoadMeta,
      warnings: [...this.lastLoadMeta.warnings]
    };
  }

  isReadOnlyFutureVersion(): boolean {
    return this.readOnlyFutureVersion;
  }

  hasPendingLegacyMigration(): boolean {
    return this.pendingLegacyRawBackup !== null;
  }

  private createCorruptBackup(rawBytes: Buffer): string | undefined {
    try {
      const ts = makeFileSafeTimestamp();
      const backupPath = path.join(this.baseDir, `project-workspace.corrupt.${ts}.bak`);
      atomicWriteBytesSync(backupPath, rawBytes);
      return backupPath;
    } catch {
      return undefined;
    }
  }

  private ensureLegacyOriginalBackup(): LegacyBackupOutcome {
    if (!this.pendingLegacyRawBackup) return { status: 'none' };
    const { fromVersion, rawBytes } = this.pendingLegacyRawBackup;
    const backupPath = path.join(this.baseDir, `project-workspace.v${fromVersion}.bak`);

    if (fs.existsSync(backupPath)) {
      let existingBytes: Buffer;
      try {
        existingBytes = fs.readFileSync(backupPath);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return {
          status: 'error',
          path: backupPath,
          fromVersion,
          reason,
          error: `升级保存失败：读取已有原档备份失败（路径：${backupPath}；原因：${reason}）。原存档未被覆写，仍处于待迁移状态，解决后可重试保存。`
        };
      }
      if (existingBytes.equals(rawBytes)) {
        return { status: 'ok', path: backupPath, fromVersion, reused: true };
      }
      const reason = '已有备份文件内容与当前原档字节不一致（存在备份冲突）';
      return {
        status: 'error',
        path: backupPath,
        fromVersion,
        reason,
        error: `升级保存失败：检测到原档备份冲突（路径：${backupPath}；原因：${reason}）。原存档未被覆写，仍处于待迁移状态，请先处理冲突备份文件后重试保存。`
      };
    }

    try {
      this.writeBackupBytes(backupPath, rawBytes);
      const verifiedBytes = fs.readFileSync(backupPath);
      if (!verifiedBytes.equals(rawBytes)) {
        const reason = '备份落盘后字节核对不一致';
        return {
          status: 'error',
          path: backupPath,
          fromVersion,
          reason,
          error: `升级保存失败：原档备份校验未通过（路径：${backupPath}；原因：${reason}）。原存档未被覆写，仍处于待迁移状态，请重试保存。`
        };
      }
      return { status: 'ok', path: backupPath, fromVersion, reused: false };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        status: 'error',
        path: backupPath,
        fromVersion,
        reason,
        error: `升级保存失败：写入原档备份失败（路径：${backupPath}；原因：${reason}）。原存档未被覆写，仍处于待迁移状态，恢复写入权限后可重试保存。`
      };
    }
  }

  loadProjectWithMeta(): { project: ProjectDocumentV3; meta: ProjectLoadMeta } {
    this.readOnlyFutureVersion = false;
    this.pendingLegacyRawBackup = null;

    if (!fs.existsSync(this.projectFilePath)) {
      const project = createDefaultProjectV3(this.projectFilePath);
      this.lastLoadMeta = {
        ok: true,
        migratedFromVersion: null,
        warnings: [],
        readOnlyFutureVersion: false
      };
      return { project, meta: this.getMigrationMeta() };
    }

    let rawBytes: Buffer;
    let rawText = '';
    try {
      rawBytes = fs.readFileSync(this.projectFilePath);
      rawText = rawBytes.toString('utf8');
    } catch (err) {
      const project = createDefaultProjectV3(this.projectFilePath);
      this.lastLoadMeta = {
        ok: false,
        migratedFromVersion: null,
        warnings: [`读取项目文件失败：${err instanceof Error ? err.message : String(err)}`],
        readOnlyFutureVersion: false
      };
      return { project, meta: this.getMigrationMeta() };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
    } catch {
      const backupCreatedPath = this.createCorruptBackup(rawBytes);
      const project = createDefaultProjectV3(this.projectFilePath);
      this.lastLoadMeta = {
        ok: false,
        migratedFromVersion: null,
        warnings: [
          backupCreatedPath
            ? `项目文件 JSON 损坏，已备份原文件至 ${path.basename(backupCreatedPath)} 并初始化默认项目。`
            : '项目文件 JSON 损坏，已初始化默认项目。'
        ],
        backupCreatedPath,
        readOnlyFutureVersion: false
      };
      return { project, meta: this.getMigrationMeta() };
    }

    const mig = migrateProjectDocument(parsed, this.projectFilePath, {
      baseDir: this.baseDir
    });

    if (mig.readOnlyFutureVersion) {
      this.readOnlyFutureVersion = true;
      this.lastLoadMeta = {
        ok: false,
        migratedFromVersion: mig.migratedFromVersion,
        warnings: [...mig.warnings],
        readOnlyFutureVersion: true
      };
      return { project: mig.document, meta: this.getMigrationMeta() };
    }

    let backupCreatedPath: string | undefined;
    if (mig.needsCorruptBackup) {
      backupCreatedPath = this.createCorruptBackup(rawBytes);
    }

    if (
      mig.migratedFromVersion !== null &&
      mig.migratedFromVersion >= 0 &&
      mig.migratedFromVersion < CURRENT_PROJECT_VERSION
    ) {
      this.pendingLegacyRawBackup = {
        rawBytes,
        fromVersion: mig.migratedFromVersion
      };
    }

    const hydrated = this.hydrateImages ? this.hydrateImages(mig.document) : mig.document;
    this.lastLoadMeta = {
      ok: mig.ok,
      migratedFromVersion: mig.migratedFromVersion,
      warnings: [...mig.warnings],
      ...(backupCreatedPath ? { backupCreatedPath } : {}),
      readOnlyFutureVersion: false
    };

    return { project: hydrated, meta: this.getMigrationMeta() };
  }

  loadProject(): ProjectDocumentV3 {
    return this.loadProjectWithMeta().project;
  }

  saveProject(
    project: ProjectDocumentV3,
    revisionReason?: string,
    revisionPlatform: PlatformId | 'both' | 'all' = 'both'
  ): SaveProjectResult {
    if (this.readOnlyFutureVersion) {
      return {
        ok: false,
        savedAt: '',
        project,
        readOnlyBlocked: true,
        error: '检测到更高版本存档（只读保护态），已拒绝覆写磁盘原文件。'
      };
    }

    const legacyBackup = this.ensureLegacyOriginalBackup();
    if (legacyBackup.status === 'error') {
      return {
        ok: false,
        savedAt: '',
        project,
        backupFailed: true,
        backupPath: legacyBackup.path,
        error: legacyBackup.error
      };
    }

    const legacyBackupPath = legacyBackup.status === 'ok' ? legacyBackup.path : undefined;
    const v1BackupPath =
      legacyBackup.status === 'ok' && (legacyBackup.fromVersion === 1 || legacyBackup.fromVersion === 0)
        ? legacyBackup.path
        : undefined;
    const { savedAt, project: updated, serializable } = prepareProjectForSave(
      project,
      this.projectFilePath,
      revisionReason,
      revisionPlatform,
      formatLocalTimestamp(),
      fingerprintRevisionMedia
    );

    atomicWriteFileSync(this.projectFilePath, JSON.stringify(serializable, null, 2));
    this.pendingLegacyRawBackup = null;
    if (legacyBackupPath) {
      this.lastLoadMeta = {
        ...this.lastLoadMeta,
        legacyBackupPath,
        ...(v1BackupPath ? { v1BackupPath } : {})
      };
    }

    return {
      ok: true,
      savedAt,
      project: updated,
      ...(legacyBackupPath ? { legacyBackupPath } : {}),
      ...(v1BackupPath ? { v1BackupPath } : {})
    };
  }

  restoreRevisionForPlatform(
    project: ProjectDocumentV3,
    revisionId: string,
    target: PlatformId | 'both' | 'all'
  ): RestoreRevisionResult {
    if (this.readOnlyFutureVersion) {
      return {
        ok: false,
        project,
        readOnlyBlocked: true,
        error: '检测到更高版本存档（只读保护态），已拒绝覆写磁盘原文件。'
      };
    }

    const restored = restoreRevisionForPlatformPure(
      project,
      revisionId,
      target,
      formatLocalTimestamp(),
      source => {
        try {
          if (!path.isAbsolute(source) || !fs.statSync(source).isFile()) return false;
          fs.accessSync(source, fs.constants.R_OK);
          return true;
        } catch { return false; }
      },
      fingerprintRevisionMedia,
      revisionFingerprintMatches
    );
    if (!restored.ok) {
      return {
        ok: false,
        project,
        error: restored.error || '版本恢复失败'
      };
    }

    // Save without adding a duplicate revision since restoreRevisionForPlatformPure already
    // prepended the pre-restore backup snapshot of current drafts.
    let saved: SaveProjectResult;
    try {
      const hydrated = this.hydrateImages && (restored.mediaRecovery?.restoredAssetCount ?? 0) > 0
        ? this.hydrateImages(restored.project) : restored.project;
      saved = this.saveProject(hydrated);
    } catch (error) {
      return { ok: false, project, error: '版本恢复未写入：' + (error instanceof Error ? error.message : String(error)) };
    }
    if (!saved.ok) {
      return {
        ok: false,
        project,
        readOnlyBlocked: saved.readOnlyBlocked,
        error: saved.error
      };
    }

    return {
      ok: true,
      project: saved.project,
      backupRevisionId: restored.backupRevision?.id,
      mediaRecovery: restored.mediaRecovery
    };
  }

  loadSettings(): AgentSettings {
    const fallback = createDefaultSettings();
    try {
      if (!fs.existsSync(this.settingsFilePath)) return fallback;
      const raw = fs.readFileSync(this.settingsFilePath, 'utf8');
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as Partial<AgentSettings>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return fallback;
      }
      return { ...fallback, ...parsed };
    } catch {
      return fallback;
    }
  }

  saveSettings(settings: AgentSettings): void {
    atomicWriteFileSync(this.settingsFilePath, JSON.stringify(settings, null, 2));
  }
}
