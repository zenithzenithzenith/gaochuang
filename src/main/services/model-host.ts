import path from 'node:path';
import { isPlatformId, type PlatformDraft, type PlatformId } from '../../shared/types';
import type {
  ConnectionInput,
  ConnectionTarget,
  ConnectionTestSummary,
  ConnectionView,
  CreatorImageInput,
  CreatorMaterialInput,
  CreatorModelPlatformInput,
  CreatorModelPlatformOutput,
  ModelDiscoveryResult,
  ModelMode,
  ModelSettingsView
} from '../../shared/model-types';
import { createSafeStorageCipher, ModelSettingsStore, type SafeStorageLike, type SaveConnectionResult, type SecretCipher } from './model-store';
import { generateForPlatform } from './creator-model';
import type { FetchLike } from './http';
import { discoverModels, isOfficialGlmReasoningConnection, testConnection } from './model-client';
import { createModelRequestLimiter } from './model-request-limiter';

export const SETTINGS_FILE_NAME = 'agent-settings.json';
export const SECRETS_FILE_NAME = 'model-secrets.json';
/** 单次模型请求最多发送的图片数量。 */
export const MAX_IMAGES_PER_REQUEST = 8;
const MAX_IMAGE_BASE64_LENGTH = 8 * 1024 * 1024;
const IMAGE_MIME_TYPES: ReadonlyArray<CreatorImageInput['mimeType']> = ['image/jpeg', 'image/png', 'image/webp'];
const MATERIAL_KINDS: ReadonlyArray<CreatorMaterialInput['kind']> = ['text', 'snippet', 'image', 'video'];
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const GENERIC_FAILURE = '设置操作失败，请稍后重试';

export type HostActionResult = { ok: true; view: ModelSettingsView } | { ok: false; message: string };

/** 可信主进程提供的图片选择；渲染进程不能直接指定发送哪些图片。 */
export interface HostSelection {
  /** 草稿页当前可用的图片 id（由主进程从素材库解析）。 */
  availableImageIds: string[];
  /** 草稿页勾选的图片 id（由主进程解析）。 */
  selectedImageIds: string[];
  /** 图片内容；只有 selectedImageIds 中且可用的条目会被发送。 */
  images: CreatorImageInput[];
}

export interface ModelHostDeps {
  /** 设置目录，与旧版 agent-settings.json 同目录。 */
  settingsDir: string;
  /** 系统安全存储包装；为 null 时不写入任何密钥明文。 */
  safeStorage: SafeStorageLike | null;
  wrapCipher?: (cipher: SecretCipher) => SecretCipher;
  /** 隔离 fetch；生产环境应为独立、非持久、无 Cookie 的会话。 */
  fetchImpl?: FetchLike;
  /** 主进程回调：解析草稿页的可用与选中图片。未提供时不发送图片。 */
  resolveSelection?: (request: { requestId: string; platformId: PlatformId }) => Promise<HostSelection>;
}

/** 宿主传入的单平台素材；本地路径与素材内部引用不会进入模型请求。 */
export interface HostMaterial {
  id: string;
  kind: string;
  title: string;
  content: string;
  imageNames?: string[];
  url?: string;
  sourcePath?: string;
  imageAssetId?: string;
}

export interface HostPlatformRequest {
  requestId: string;
  platformId: PlatformId;
  instruction: string;
  materials: HostMaterial[];
  currentDraft?: PlatformDraft | null;
  counterpartDraft?: PlatformDraft | null;
  rewriteScope?: { paragraphIndex: number | null } | null;
  sharedArticle?: boolean;
  signal?: AbortSignal;
}

export interface ModelHost {
  getSettings(): Promise<ModelSettingsView>;
  listConnections(): Promise<ConnectionView[]>;
  setMode(mode: ModelMode): Promise<HostActionResult>;
  setActiveConnection(connectionId: string): Promise<HostActionResult>;
  saveConnection(connectionId: string | null, input: ConnectionInput): Promise<SaveConnectionResult>;
  deleteConnection(connectionId: string): Promise<HostActionResult>;
  setModel(connectionId: string, model: string): Promise<HostActionResult>;
  discoverModels(target: string | ConnectionTarget): Promise<ModelDiscoveryResult>;
  testConnection(target: string | ConnectionTarget): Promise<ConnectionTestSummary>;
  /** 可直接传给 CreatorOrchestrator.setExecutor；每次调用只发起一次生成。 */
  executePlatform(request: HostPlatformRequest, selectionResolver?: ModelHostDeps['resolveSelection']): Promise<CreatorModelPlatformOutput>;
}

/**
 * 创建主进程模型集成对象。服务层不创建窗口，依赖全部经参数注入，可离线注入假实现。
 * 宿主必须停止旧设置 IPC 对 agent-settings.json 的读写，否则会覆盖迁移结果。
 */
export async function createModelHost(deps: ModelHostDeps): Promise<ModelHost> {
  const legacyCipher = deps.safeStorage ? createSafeStorageCipher(deps.safeStorage) : null;
  const cipher = legacyCipher && deps.wrapCipher ? deps.wrapCipher(legacyCipher) : legacyCipher;
  const store = await ModelSettingsStore.open({
    settingsFilePath: path.join(deps.settingsDir, SETTINGS_FILE_NAME),
    secretsFilePath: path.join(deps.settingsDir, SECRETS_FILE_NAME),
    cipher,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {})
  });

  const runOfficialGlm = createModelRequestLimiter(2);

  async function action(run: () => ModelSettingsView | Promise<ModelSettingsView>): Promise<HostActionResult> {
    try {
      return { ok: true, view: await run() };
    } catch {
      return { ok: false, message: GENERIC_FAILURE };
    }
  }

  async function executePlatform(request: HostPlatformRequest, selectionResolver = deps.resolveSelection): Promise<CreatorModelPlatformOutput> {
    const startedAt = Date.now();
    const requestId = typeof request?.requestId === 'string' ? request.requestId : '';
    const platformId = request?.platformId;
    if (!requestId || !isPlatformId(platformId) || !Array.isArray(request.materials)) {
      return {
        ok: false,
        requestId,
        platformId: isPlatformId(platformId) ? platformId : 'xhs',
        modeUsed: 'structured-local',
        modelLabel: '',
        error: { code: 'INVALID_REQUEST', message: '生成请求无效', retryable: false },
        latencyMs: Date.now() - startedAt
      };
    }

    try {
      const selection = await resolveSelection(requestId, platformId, selectionResolver);
      const settings = await store.creatorSettings();
      const input: CreatorModelPlatformInput = {
        requestId,
        platformId,
        instruction: typeof request.instruction === 'string' ? request.instruction : '',
        materials: request.materials.map(toMaterialInput),
        currentDraft: request.currentDraft ?? null,
        counterpartDraft: request.counterpartDraft ?? null,
        availableImageIds: selection.availableImageIds,
        selectedImageIds: selection.selectedImageIds,
        images: selection.images,
        rewriteScope: request.rewriteScope ?? null,
        sharedArticle: request.sharedArticle,
        settings,
        ...(request.signal ? { signal: request.signal } : {})
      };
      const generate = () => generateForPlatform(input, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
      return settings.runtime && isOfficialGlmReasoningConnection(settings.runtime)
        ? await runOfficialGlm(generate, request.signal)
        : await generate();
    } catch {
      if (request.signal?.aborted) {
        return {
          ok: false, requestId, platformId, modeUsed: 'llm', modelLabel: '',
          error: { code: 'ABORTED', message: '请求已取消', retryable: true },
          latencyMs: Date.now() - startedAt
        };
      }
      return {
        ok: false,
        requestId,
        platformId,
        modeUsed: 'llm',
        modelLabel: '',
        error: { code: 'INTERNAL_ERROR', message: '模型服务暂时不可用', retryable: false },
        latencyMs: Date.now() - startedAt
      };
    }
  }

  return {
    async getSettings() {
      return store.view();
    },
    async listConnections() {
      return store.view().connections;
    },
    setMode: (mode) => action(() => store.setMode(mode)),
    setActiveConnection: (connectionId) => action(() => store.setActiveConnection(connectionId)),
    async saveConnection(connectionId, input): Promise<SaveConnectionResult> {
      try {
        return await store.saveConnection(connectionId, input);
      } catch {
        return { ok: false, message: GENERIC_FAILURE };
      }
    },
    deleteConnection: (connectionId) => action(() => store.deleteConnection(connectionId)),
    setModel: (connectionId, model) => action(() => store.setModel(connectionId, model)),
    async discoverModels(target): Promise<ModelDiscoveryResult> {
      try {
        if (typeof target === 'string') return await store.discover(target);
        if (target.kind === 'saved') return await store.discover(target.id);
        const runtime = await store.buildDraftRuntime(target.input, target.baseId);
        return await discoverModels(runtime, { fetchImpl: deps.fetchImpl });
      } catch {
        return { ok: false, models: [], error: { kind: 'invalid_response', message: GENERIC_FAILURE, retryable: false } };
      }
    },
    async testConnection(target): Promise<ConnectionTestSummary> {
      try {
        // 只返回摘要：sample（测试样例）不透传给界面
        const result = typeof target === 'string' ? await store.test(target)
          : target.kind === 'saved' ? await store.test(target.id)
          : await testConnection(await store.buildDraftRuntime(target.input, target.baseId), { fetchImpl: deps.fetchImpl });
        return {
          ok: result.ok,
          model: result.model,
          latencyMs: result.latencyMs,
          attempts: result.attempts,
          testedAt: result.testedAt,
          ...(result.error ? { error: result.error } : {})
        };
      } catch {
        return {
          ok: false,
          model: '',
          latencyMs: 0,
          attempts: 0,
          testedAt: new Date().toISOString(),
          error: { kind: 'invalid_response', message: GENERIC_FAILURE, retryable: false }
        };
      }
    },
    executePlatform
  };
}

async function resolveSelection(
  requestId: string,
  platformId: PlatformId,
  resolver: ModelHostDeps['resolveSelection']
): Promise<{ availableImageIds: string[]; selectedImageIds: string[]; images: CreatorImageInput[] }> {
  const empty = { availableImageIds: [], selectedImageIds: [], images: [] };
  if (!resolver) return empty;

  let selection: HostSelection;
  try {
    selection = await resolver({ requestId, platformId });
  } catch {
    return empty;
  }

  const available = new Set(unique(selection.availableImageIds ?? []));
  const byId = new Map<string, CreatorImageInput>();
  for (const image of selection.images ?? []) {
    if (available.has(image.id) && isUsableImage(image)) byId.set(image.id, image);
  }
  // 只保留同时可用、已勾选且有数据的图片；数量上限避免请求体过大
  const selectedImageIds = unique(selection.selectedImageIds ?? [])
    .filter((id) => available.has(id) && byId.has(id))
    .slice(0, MAX_IMAGES_PER_REQUEST);
  return {
    availableImageIds: [...available],
    selectedImageIds,
    images: selectedImageIds.map((id) => byId.get(id) as CreatorImageInput)
  };
}

function isUsableImage(image: CreatorImageInput): boolean {
  return (
    typeof image?.id === 'string' &&
    IMAGE_MIME_TYPES.includes(image.mimeType) &&
    typeof image.base64 === 'string' &&
    image.base64.length > 0 &&
    image.base64.length <= MAX_IMAGE_BASE64_LENGTH &&
    BASE64_PATTERN.test(image.base64)
  );
}

function toMaterialInput(material: HostMaterial): CreatorMaterialInput {
  const kind = MATERIAL_KINDS.includes(material.kind as CreatorMaterialInput['kind'])
    ? (material.kind as CreatorMaterialInput['kind'])
    : 'text';
  return {
    id: String(material.id),
    kind,
    title: String(material.title ?? ''),
    content: String(material.content ?? ''),
    ...(Array.isArray(material.imageNames) ? { imageNames: material.imageNames.map(String) } : {})
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v.length > 0))];
}
