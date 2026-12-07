import fs from 'node:fs';
import path from 'node:path';
import type { AgentSettings, PlatformId } from '../shared/types';
import type { ProjectDocumentV3 } from '../shared/creator-contract';
import {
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
  error?: string;
  legacyBackupPath?: string;
  v1BackupPath?: string;
}

export interface RestoreRevisionResult {
  ok: boolean;
  project: ProjectDocumentV3;
  backupRevisionId?: string;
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
 * Reliable atomic file replacement: write to same-directory temp file, fsync, then rename.
 * Protects against truncated/half-written JSON on crash or power loss.
 */
export function atomicWriteFileSync(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;

  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeSync(fd, content, undefined, 'utf8');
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

export class ProjectDiskStore {
  readonly baseDir: string;
  readonly projectFilePath: string;
  readonly settingsFilePath: string;
  private readonly hydrateImages?: (project: ProjectDocumentV3) => ProjectDocumentV3;
  private readOnlyFutureVersion = false;
  private pendingLegacyRawBackup: { rawText: string; fromVersion: number } | null = null;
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
    }
  ) {
    this.baseDir = path.resolve(baseDir);
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.projectFilePath = path.join(this.baseDir, 'project-workspace.json');
    this.settingsFilePath = path.join(this.baseDir, 'agent-settings.json');
    this.hydrateImages = options?.hydrateImages;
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

  private createCorruptBackup(rawText: string): string | undefined {
    try {
      const ts = makeFileSafeTimestamp();
      const backupPath = path.join(this.baseDir, `project-workspace.corrupt.${ts}.bak`);
      atomicWriteFileSync(backupPath, rawText);
      return backupPath;
    } catch {
      return undefined;
    }
  }

  private ensureLegacyOriginalBackup(): { path: string; fromVersion: number } | undefined {
    if (!this.pendingLegacyRawBackup) return undefined;
    const fromVersion = this.pendingLegacyRawBackup.fromVersion;
    const suffix =
      fromVersion === 0
        ? 'v0'
        : fromVersion === 2
          ? 'v2'
          : fromVersion === 3
            ? 'v3'
            : fromVersion === 4
              ? 'v4'
              : 'v1';
    const backupPath = path.join(this.baseDir, `project-workspace.${suffix}.bak`);
    try {
      // Never overwrite an already-preserved original backup
      if (!fs.existsSync(backupPath)) {
        atomicWriteFileSync(backupPath, this.pendingLegacyRawBackup.rawText);
      }
      return { path: backupPath, fromVersion };
    } catch {
      return undefined;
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

    let rawText = '';
    try {
      rawText = fs.readFileSync(this.projectFilePath, 'utf8');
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
      const backupCreatedPath = this.createCorruptBackup(rawText);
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
      backupCreatedPath = this.createCorruptBackup(rawText);
    }

    if (
      mig.migratedFromVersion === 4 ||
      mig.migratedFromVersion === 3 ||
      mig.migratedFromVersion === 2 ||
      mig.migratedFromVersion === 1 ||
      mig.migratedFromVersion === 0
    ) {
      this.pendingLegacyRawBackup = {
        rawText,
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
    const legacyBackupPath = legacyBackup?.path;
    const v1BackupPath =
      legacyBackup && (legacyBackup.fromVersion === 1 || legacyBackup.fromVersion === 0)
        ? legacyBackup.path
        : undefined;
    const { savedAt, project: updated, serializable } = prepareProjectForSave(
      project,
      this.projectFilePath,
      revisionReason,
      revisionPlatform,
      formatLocalTimestamp()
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
      formatLocalTimestamp()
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
    const saved = this.saveProject(restored.project);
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
      backupRevisionId: restored.backupRevision?.id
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
