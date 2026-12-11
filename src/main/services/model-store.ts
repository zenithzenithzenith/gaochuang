import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  ApiKeyInput,
  ConnectionInput,
  ConnectionRuntime,
  ConnectionTestResult,
  ConnectionTestSummary,
  ConnectionView,
  CreatorModelSettings,
  KeyStorage,
  ModelDiscoveryResult,
  ModelListEntry,
  ModelMode,
  ModelProtocol,
  ModelSettingsView,
  VisionSupport
} from '../../shared/model-types';
import type { FetchLike } from './http';
import { endpointFingerprint, normalizeEndpoint } from './endpoint';
import { discoverModels, needsApiKey, testConnection } from './model-client';
import { modelError } from './model-errors';

/** 系统安全存储的最小接口。生产环境由 Electron safeStorage 适配，测试注入假实现。 */
export interface SecretCipher {
  isAvailable(): Promise<boolean>;
  encrypt(plainText: string): Promise<Buffer>;
  decrypt(cipherText: Buffer): Promise<string>;
}

/** 与 Electron 45 safeStorage 的 async API 结构兼容，避免主进程之外引入 electron。 */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(cipherText: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

export function createSafeStorageCipher(safeStorage: SafeStorageLike): SecretCipher {
  return {
    isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (plainText) => safeStorage.encryptStringAsync(plainText),
    decrypt: async (cipherText) => (await safeStorage.decryptStringAsync(cipherText)).result
  };
}

export const MIGRATED_CONNECTION_ID = 'conn_migrated_v1';
export const NOTICE_SESSION_ONLY =
  '系统安全存储不可用，本次输入的 API Key 仅在本次会话有效，重启后需重新输入';
export const NOTICE_MIGRATION_PENDING =
  '系统安全存储不可用，旧版 API Key 尚未迁移；旧配置文件保持不变，待安全存储可用后自动迁移';

export interface ModelStoreOptions {
  settingsFilePath: string;
  secretsFilePath: string;
  cipher: SecretCipher | null;
  /** 测试注入；生产环境应注入 Electron net.fetch（独立、非持久会话）。 */
  fetchImpl?: FetchLike;
}

export type SaveConnectionResult =
  | { ok: true; connectionId: string; view: ModelSettingsView; notice?: string }
  | { ok: false; message: string };

interface StoredConnection {
  id: string;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  vision: VisionSupport;
  models: ModelListEntry[];
  lastTest: ConnectionTestSummary | null;
  updatedAt: string;
  revision: number;
}

interface SecretEntry {
  /** 绑定的端点指纹（协议 + 规范化 Base URL）。 */
  fingerprint: string;
  /** safeStorage 密文的 base64。 */
  data: string;
}

interface ConfigV2 {
  version: 2;
  mode: ModelMode;
  activeConnectionId: string | null;
  connections: StoredConnection[];
}

const PROTOCOLS: ModelProtocol[] = ['openai-compatible', 'gemini'];
const VISIONS: VisionSupport[] = ['yes', 'no', 'unknown'];
const MODES: ModelMode[] = ['auto', 'llm', 'structured-local'];

function nowIso(): string {
  return new Date().toISOString();
}

function fingerprintOf(conn: Pick<StoredConnection, 'protocol' | 'baseUrl'>): string {
  return endpointFingerprint(conn.protocol, conn.baseUrl);
}

function snapshotOf(conn: StoredConnection): string {
  return `${conn.revision}|${conn.protocol}|${conn.baseUrl}|${conn.model}`;
}

function writeFileAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJsonIfExists(file: string): unknown {
  if (!fs.existsSync(file)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

function readSecretsFile(file: string): Record<string, SecretEntry> {
  const parsed = readJsonIfExists(file) as { version?: unknown; secrets?: unknown } | undefined | null;
  if (!parsed || parsed.version !== 1 || !parsed.secrets || typeof parsed.secrets !== 'object') {
    return {};
  }
  const result: Record<string, SecretEntry> = {};
  for (const [id, value] of Object.entries(parsed.secrets as Record<string, unknown>)) {
    const entry = value as Partial<SecretEntry> | null;
    if (entry && typeof entry.fingerprint === 'string' && typeof entry.data === 'string') {
      result[id] = { fingerprint: entry.fingerprint, data: entry.data };
    }
  }
  return result;
}

function defaultConfig(): ConfigV2 {
  return { version: 2, mode: 'auto', activeConnectionId: null, connections: [] };
}

function sanitizeConnection(raw: unknown): StoredConnection | null {
  const c = raw as Partial<StoredConnection> | null;
  if (!c || typeof c.id !== 'string' || typeof c.name !== 'string') return null;
  if (!PROTOCOLS.includes(c.protocol as ModelProtocol)) return null;
  const endpoint = normalizeEndpoint(c.protocol as ModelProtocol, typeof c.baseUrl === 'string' ? c.baseUrl : '');
  if (!endpoint.ok) return null;
  return {
    id: c.id,
    name: c.name,
    protocol: c.protocol as ModelProtocol,
    baseUrl: endpoint.baseUrl,
    model: typeof c.model === 'string' ? c.model : '',
    vision: VISIONS.includes(c.vision as VisionSupport) ? (c.vision as VisionSupport) : 'unknown',
    models: Array.isArray(c.models)
      ? c.models.filter((m): m is ModelListEntry => typeof m?.id === 'string' && (m.source === 'discovered' || m.source === 'manual'))
      : [],
    lastTest: c.lastTest ?? null,
    updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt : nowIso(),
    revision: typeof c.revision === 'number' ? c.revision : 0
  };
}

function mergeModels(discovered: string[], existing: ModelListEntry[]): ModelListEntry[] {
  const entries: ModelListEntry[] = discovered.map((id) => ({ id, source: 'discovered' as const }));
  for (const item of existing) {
    if (item.source === 'manual' && !discovered.includes(item.id)) entries.push(item);
  }
  return entries;
}

/**
 * 多连接设置存储。
 * - 配置文件（settingsFilePath）不含明文 Key
 * - Key 以 safeStorage 密文存于 secretsFilePath，并绑定端点指纹
 * - 旧版 v1 明文 Key 会先加密写入并读回校验，成功后才替换配置文件
 * - 加密不可用时：旧配置文件保持原字节，新 Key 仅保存在内存中
 */
export class ModelSettingsStore {
  private config: ConfigV2 = defaultConfig();
  private secrets: Record<string, SecretEntry> = {};
  private unreadableKeys = new Set<string>();
  /** 仅在内存中保存的 Key（加密不可用时的新 Key，或尚未迁移的旧 Key）。 */
  private sessionKeys = new Map<string, { fingerprint: string; key: string }>();
  /** 非 null 表示旧版明文 Key 尚未迁移，此时不写配置文件。 */
  private pendingLegacyKey: string | null = null;
  private storageAvailable = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly fetchImpl: FetchLike | undefined;

  private constructor(private readonly options: ModelStoreOptions) {
    this.fetchImpl = options.fetchImpl;
  }

  static async open(options: ModelStoreOptions): Promise<ModelSettingsStore> {
    const store = new ModelSettingsStore(options);
    await store.load();
    return store;
  }

  private async load(): Promise<void> {
    this.secrets = readSecretsFile(this.options.secretsFilePath);
    await this.refreshAvailability();
    const raw = readJsonIfExists(this.options.settingsFilePath);

    if (raw === undefined || raw === null) {
      // 不存在或损坏：使用默认配置，直到用户修改后才写入
      return;
    }
    const record = raw as Record<string, unknown>;
    if (record.version === 2) {
      this.config = this.sanitizeConfig(record);
      await Promise.all(this.config.connections.map(async (conn) => {
        if (this.secrets[conn.id]?.fingerprint === fingerprintOf(conn)) await this.resolveKey(conn);
      }));
      return;
    }

    // v1：{ mode, provider, baseUrl, apiKey, model }
    const legacyKey = typeof record.apiKey === 'string' ? record.apiKey.trim() : '';
    const protocol: ModelProtocol = record.provider === 'gemini' ? 'gemini' : 'openai-compatible';
    const endpoint = normalizeEndpoint(protocol, typeof record.baseUrl === 'string' ? record.baseUrl : '');
    const conn: StoredConnection = {
      id: MIGRATED_CONNECTION_ID,
      name: '迁移的连接',
      protocol,
      baseUrl: endpoint.ok ? endpoint.baseUrl : '',
      model: typeof record.model === 'string' ? record.model : '',
      vision: 'unknown',
      models: [],
      lastTest: null,
      updatedAt: nowIso(),
      revision: 0
    };
    this.config = {
      version: 2,
      mode: MODES.includes(record.mode as ModelMode) ? (record.mode as ModelMode) : 'auto',
      activeConnectionId: conn.id,
      connections: [conn]
    };
    if (!legacyKey) {
      this.writeConfig();
      return;
    }
    this.pendingLegacyKey = legacyKey;
    this.sessionKeys.set(conn.id, { fingerprint: fingerprintOf(conn), key: legacyKey });
    await this.tryMigrate();
  }

  private sanitizeConfig(record: Record<string, unknown>): ConfigV2 {
    const connections = Array.isArray(record.connections)
      ? record.connections.map(sanitizeConnection).filter((c): c is StoredConnection => c !== null)
      : [];
    const activeId = typeof record.activeConnectionId === 'string' ? record.activeConnectionId : null;
    return {
      version: 2,
      mode: MODES.includes(record.mode as ModelMode) ? (record.mode as ModelMode) : 'auto',
      activeConnectionId: connections.some((c) => c.id === activeId) ? activeId : (connections[0]?.id ?? null),
      connections
    };
  }

  private async cipherAvailable(): Promise<boolean> {
    if (!this.options.cipher) return false;
    try {
      return await this.options.cipher.isAvailable();
    } catch {
      return false;
    }
  }

  private async refreshAvailability(): Promise<void> {
    this.storageAvailable = await this.cipherAvailable();
  }

  /** 尝试把旧版明文 Key 迁移为安全存储密文。失败时保持旧配置文件不变。 */
  private async tryMigrate(): Promise<string | undefined> {
    if (this.pendingLegacyKey === null) return undefined;
    await this.refreshAvailability();
    if (!this.storageAvailable || !this.options.cipher) return NOTICE_MIGRATION_PENDING;

    const conn = this.config.connections.find((c) => c.id === MIGRATED_CONNECTION_ID);
    const key = this.pendingLegacyKey;
    if (!conn) {
      this.pendingLegacyKey = null;
      return undefined;
    }
    const fingerprint = fingerprintOf(conn);
    const previous = this.secrets;
    try {
      const cipherText = await this.options.cipher.encrypt(key);
      this.secrets = { ...previous, [conn.id]: { fingerprint, data: cipherText.toString('base64') } };
      writeFileAtomic(this.options.secretsFilePath, JSON.stringify({ version: 1, secrets: this.secrets }, null, 2));

      // 读回校验：必须能从磁盘解密出同一个 Key
      const onDisk = readSecretsFile(this.options.secretsFilePath)[conn.id];
      const verified =
        onDisk !== undefined &&
        onDisk.fingerprint === fingerprint &&
        (await this.options.cipher.decrypt(Buffer.from(onDisk.data, 'base64'))) === key;
      if (!verified) throw new Error('verify failed');
      this.secrets = { ...previous, [conn.id]: onDisk };
    } catch {
      this.secrets = previous;
      try {
        writeFileAtomic(this.options.secretsFilePath, JSON.stringify({ version: 1, secrets: previous }, null, 2));
      } catch {
        // 忽略：旧配置文件仍未被替换
      }
      return NOTICE_MIGRATION_PENDING;
    }

    this.pendingLegacyKey = null;
    this.sessionKeys.delete(conn.id);
    this.writeConfig();
    return undefined;
  }

  private writeConfig(): void {
    if (this.pendingLegacyKey !== null) return;
    writeFileAtomic(this.options.settingsFilePath, JSON.stringify(this.config, null, 2));
  }

  private persistSecrets(): void {
    writeFileAtomic(this.options.secretsFilePath, JSON.stringify({ version: 1, secrets: this.secrets }, null, 2));
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private find(id: string): StoredConnection | undefined {
    return this.config.connections.find((c) => c.id === id);
  }

  private needsKeyReentry(conn: StoredConnection): boolean {
    const entry = this.secrets[conn.id];
    return this.keyStorageOf(conn) === 'none' && entry !== undefined &&
      (entry.fingerprint !== fingerprintOf(conn) || this.unreadableKeys.has(conn.id));
  }

  private keyStorageOf(conn: StoredConnection): KeyStorage {
    const fingerprint = fingerprintOf(conn);
    const entry = this.secrets[conn.id];
    if (entry && entry.fingerprint === fingerprint && !this.unreadableKeys.has(conn.id)) return 'safe-storage';
    const session = this.sessionKeys.get(conn.id);
    if (session && session.fingerprint === fingerprint) return 'session-only';
    return 'none';
  }

  private connectionView(conn: StoredConnection): ConnectionView {
    const keyStorage = this.keyStorageOf(conn);
    const entry = this.secrets[conn.id];
    return {
      id: conn.id,
      name: conn.name,
      protocol: conn.protocol,
      baseUrl: conn.baseUrl,
      model: conn.model,
      vision: conn.vision,
      models: conn.models,
      hasApiKey: keyStorage !== 'none',
      keyStorage,
      keyNeedsReentry: this.needsKeyReentry(conn),
      lastTest: conn.lastTest,
      updatedAt: conn.updatedAt
    };
  }

  view(): ModelSettingsView {
    return {
      mode: this.config.mode,
      activeConnectionId: this.config.activeConnectionId,
      connections: this.config.connections.map((c) => this.connectionView(c)),
      secretStorageAvailable: this.storageAvailable,
      persistent: this.pendingLegacyKey === null
    };
  }

  /** 解析运行时 Key。Key 只对绑定的端点有效；端点变化后的旧 Key 不会被使用。 */
  private async resolveKey(conn: StoredConnection): Promise<string | null> {
    const fingerprint = fingerprintOf(conn);
    const session = this.sessionKeys.get(conn.id);
    if (session && session.fingerprint === fingerprint) return session.key;
    const entry = this.secrets[conn.id];
    if (!entry || entry.fingerprint !== fingerprint || !this.options.cipher) return null;
    try {
      if (!(await this.cipherAvailable())) throw new Error('Key storage unavailable');
      const key = await this.options.cipher.decrypt(Buffer.from(entry.data, 'base64'));
      if (!key?.trim()) throw new Error('Stored key is empty');
      this.unreadableKeys.delete(conn.id);
      return key;
    } catch {
      this.unreadableKeys.add(conn.id);
      return null;
    }
  }

  private async buildRuntime(conn: StoredConnection): Promise<ConnectionRuntime> {
    return {
      id: conn.id,
      name: conn.name,
      protocol: conn.protocol,
      baseUrl: conn.baseUrl,
      model: conn.model,
      vision: conn.vision,
      apiKey: await this.resolveKey(conn),
      revision: conn.revision
    };
  }

  private dropKey(conn: StoredConnection): void {
    this.sessionKeys.delete(conn.id);
    this.unreadableKeys.delete(conn.id);
    if (this.secrets[conn.id]) {
      const next = { ...this.secrets };
      delete next[conn.id];
      this.secrets = next;
      this.persistSecrets();
    }
  }

  private async storeKey(conn: StoredConnection, value: string): Promise<KeyStorage> {
    const fingerprint = fingerprintOf(conn);
    if (await this.cipherAvailable()) {
      const cipherText = await this.options.cipher!.encrypt(value);
      this.sessionKeys.delete(conn.id);
      this.secrets = { ...this.secrets, [conn.id]: { fingerprint, data: cipherText.toString('base64') } };
      this.persistSecrets();
      this.unreadableKeys.delete(conn.id);
      return 'safe-storage';
    }
    // 加密不可用：不写入明文，只保留在内存中
    this.sessionKeys.set(conn.id, { fingerprint, key: value });
    if (this.secrets[conn.id]) {
      const next = { ...this.secrets };
      delete next[conn.id];
      this.secrets = next;
      this.persistSecrets();
    }
    return 'session-only';
  }

  setMode(mode: ModelMode): ModelSettingsView {
    if (!MODES.includes(mode)) throw new Error('模型模式无效');
    this.config = { ...this.config, mode };
    this.writeConfig();
    return this.view();
  }

  setActiveConnection(connectionId: string): ModelSettingsView {
    if (!this.find(connectionId)) throw new Error('连接不存在');
    this.config = { ...this.config, activeConnectionId: connectionId };
    this.writeConfig();
    return this.view();
  }

  saveConnection(connectionId: string | null, input: ConnectionInput): Promise<SaveConnectionResult> {
    return this.serial(async (): Promise<SaveConnectionResult> => {
      const name = input.name.trim();
      if (!name || name.length > 40) return { ok: false, message: '连接名称需为 1–40 个字符' };
      if (!PROTOCOLS.includes(input.protocol)) return { ok: false, message: '不支持的协议类型' };
      if (!VISIONS.includes(input.vision)) return { ok: false, message: '视觉能力取值无效' };
      const model = input.model.trim();
      if (model.length > 200) return { ok: false, message: '模型名过长' };
      const endpoint = normalizeEndpoint(input.protocol, input.baseUrl);
      if (!endpoint.ok) return { ok: false, message: endpoint.message };
      // 先校验 Key，避免校验失败时内存中的配置已被修改
      const newKey = input.apiKey.action === 'set' ? input.apiKey.value.trim() : null;
      if (newKey !== null && !newKey) return { ok: false, message: 'API Key 不能为空' };

      let conn = connectionId ? this.find(connectionId) : undefined;
      if (connectionId && !conn) return { ok: false, message: '连接不存在' };
      const isNew = !conn;
      if (!conn) {
        conn = {
          id: `conn_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
          name,
          protocol: input.protocol,
          baseUrl: endpoint.baseUrl,
          model,
          vision: input.vision,
          models: [],
          lastTest: null,
          updatedAt: nowIso(),
          revision: 0
        };
        this.config = { ...this.config, connections: [...this.config.connections, conn] };
      }

      const endpointChanged = !isNew && (conn.protocol !== input.protocol || conn.baseUrl !== endpoint.baseUrl);
      const modelChanged = !isNew && conn.model !== model;
      const keyChanged = input.apiKey.action !== 'keep';

      conn.name = name;
      conn.protocol = input.protocol;
      conn.baseUrl = endpoint.baseUrl;
      conn.model = model;
      conn.vision = input.vision;
      conn.updatedAt = nowIso();
      if (endpointChanged) conn.models = [];
      if (endpointChanged || modelChanged || keyChanged) {
        conn.lastTest = null;
        conn.revision += 1;
      }

      // 旧版迁移中的 Key 一旦被修改、清除或端点变化，就不再迁移
      if (conn.id === MIGRATED_CONNECTION_ID && (keyChanged || endpointChanged)) {
        this.pendingLegacyKey = null;
      }

      let notice: string | undefined;
      const apiKey: ApiKeyInput = input.apiKey;
      if (newKey !== null) {
        const storage = await this.storeKey(conn, newKey);
        if (storage === 'session-only') notice = NOTICE_SESSION_ONLY;
      } else if (apiKey.action === 'clear') {
        this.dropKey(conn);
      } else if (endpointChanged) {
        // 端点变化：保留密文但绑定旧指纹，运行时不会使用，界面提示需重新输入
        this.sessionKeys.delete(conn.id);
      }

      if (isNew) this.config = { ...this.config, activeConnectionId: this.config.activeConnectionId ?? conn.id };
      this.writeConfig();
      return { ok: true, connectionId: conn.id, view: this.view(), ...(notice ? { notice } : {}) };
    });
  }

  deleteConnection(connectionId: string): ModelSettingsView {
    const conn = this.find(connectionId);
    if (!conn) throw new Error('连接不存在');
    if (connectionId === MIGRATED_CONNECTION_ID) this.pendingLegacyKey = null;
    this.dropKey(conn);
    const connections = this.config.connections.filter((c) => c.id !== connectionId);
    const activeConnectionId =
      this.config.activeConnectionId === connectionId ? (connections[0]?.id ?? null) : this.config.activeConnectionId;
    this.config = { ...this.config, connections, activeConnectionId };
    this.writeConfig();
    return this.view();
  }

  /** 手填模型名：加入列表并设为当前模型。 */
  setModel(connectionId: string, model: string): Promise<ModelSettingsView> {
    return this.serial(async () => {
      const conn = this.find(connectionId);
      if (!conn) throw new Error('连接不存在');
      const value = model.trim();
      if (!value || value.length > 200) throw new Error('模型名无效');
      if (conn.model !== value) {
        conn.model = value;
        conn.lastTest = null;
        conn.revision += 1;
      }
      if (!conn.models.some((m) => m.id === value)) {
        conn.models = [...conn.models, { id: value, source: 'manual' }];
      }
      conn.updatedAt = nowIso();
      this.writeConfig();
      return this.view();
    });
  }

  /** Build a dry-run configuration. A saved key never follows a changed endpoint. */
  async buildDraftRuntime(input: ConnectionInput, baseId?: string): Promise<ConnectionRuntime> {
    if (!input || !PROTOCOLS.includes(input.protocol) || !VISIONS.includes(input.vision) ||
        typeof input.baseUrl !== 'string' || typeof input.model !== 'string' ||
        typeof input.name !== 'string' || !input.apiKey ||
        !['keep', 'set', 'clear'].includes(input.apiKey.action) ||
        (input.apiKey.action === 'set' && typeof input.apiKey.value !== 'string')) {
      throw new Error('Invalid model configuration');
    }
    const base = baseId ? this.find(baseId) : undefined;
    const endpoint = normalizeEndpoint(input.protocol, input.baseUrl);
    const sameEndpoint = !!base && endpoint.ok &&
      fingerprintOf(base) === endpointFingerprint(input.protocol, endpoint.baseUrl);
    const apiKey = input.apiKey.action === 'set' ? input.apiKey.value.trim() || null
      : input.apiKey.action === 'keep' && base && sameEndpoint ? await this.resolveKey(base) : null;
    return {
      id: baseId ?? '', name: input.name.trim(), protocol: input.protocol,
      baseUrl: input.baseUrl, model: input.model.trim(), vision: input.vision, apiKey, revision: 0
    };
  }

  /** 拉取模型列表。失败不影响手填，调用方应展示错误并允许手填。 */
  async discover(connectionId: string): Promise<ModelDiscoveryResult> {
    const conn = this.find(connectionId);
    if (!conn) return { ok: false, models: [], error: modelError('invalid_config') };
    const snapshot = snapshotOf(conn);
    const runtime = await this.buildRuntime(conn);
    if (!runtime.apiKey && this.needsKeyReentry(conn)) {
      return { ok: false, models: [], error: modelError('key_missing') };
    }
    const result = await discoverModels(runtime, { fetchImpl: this.fetchImpl });
    if (result.ok) {
      await this.serial(async () => {
        const current = this.find(connectionId);
        if (current && snapshotOf(current) === snapshot) {
          current.models = mergeModels(result.models, current.models);
          this.writeConfig();
        }
      });
    }
    return result;
  }

  /**
   * 连接测试：真实发送一条最小文本请求。
   * 结果中的 sample 只返回给界面；保存到 lastTest 时会去掉。
   */
  async test(connectionId: string): Promise<ConnectionTestResult> {
    const conn = this.find(connectionId);
    if (!conn) {
      return {
        ok: false,
        model: '',
        latencyMs: 0,
        attempts: 0,
        testedAt: nowIso(),
        error: modelError('invalid_config')
      };
    }
    const snapshot = snapshotOf(conn);
    const runtime = await this.buildRuntime(conn);
    const result = !runtime.apiKey && this.needsKeyReentry(conn)
      ? { ok: false, model: runtime.model, latencyMs: 0, attempts: 0, testedAt: nowIso(), error: modelError('key_missing') }
      : await testConnection(runtime, { fetchImpl: this.fetchImpl });
    const { sample: _sample, ...summary } = result;
    await this.serial(async () => {
      const current = this.find(connectionId);
      if (current && snapshotOf(current) === snapshot) {
        current.lastTest = summary;
        this.writeConfig();
      }
    });
    return result;
  }

  /** 生成运行时设置。缺少 Key 时 runtime 为 null 并给出 runtimeError。 */
  async creatorSettings(): Promise<CreatorModelSettings> {
    const mode = this.config.mode;
    if (mode === 'structured-local') return { mode, runtime: null };
    const conn = this.config.activeConnectionId ? this.find(this.config.activeConnectionId) : undefined;
    if (!conn) return { mode, runtime: null, runtimeError: modelError('invalid_config') };
    const runtime = await this.buildRuntime(conn);
    if (!runtime.apiKey && (needsApiKey(runtime.protocol, runtime.baseUrl) || this.needsKeyReentry(conn))) {
      return { mode, runtime: null, runtimeError: modelError('key_missing') };
    }
    return { mode, runtime };
  }
}
