import fs from 'node:fs';
import path from 'node:path';
import type { SecretCipher } from './model-store';
import type { FetchLike } from './http';
import {
  createWechatDraftClient,
  resolveWechatDraftBaseUrl,
  WechatDraftClientError,
  type WechatDraftClient,
  type WechatDraftGetResult,
  type WechatDraftSaveInput,
  type WechatDraftSaveResult
} from './wechat-draft-client';
import type { WechatMpAuthStatusView, WechatMpConfigInput, WechatMpStage } from '../../shared/wechat-mp';

/**
 * 桌面端公众号桥接配置。
 *
 * - 只保存桥接服务地址与访问令牌（令牌经 safeStorage 加密）；
 * - 公众号 AppID / AppSecret 由桥接服务的运行环境提供，桌面端不接触；
 * - 地址按「远程必须 HTTPS、回环允许 HTTP」校验；
 * - 配置变化后重建客户端，避免旧令牌继续使用。
 */

const CONFIG_FILE = 'wechat-draft-bridge.json';
const SESSION_ONLY_NOTICE =
  '系统安全存储不可用：桥接令牌仅驻留本次会话，退出稿窗后需重新填写；不会明文落盘。';
const MIN_TOKEN_LENGTH = 16;

export const WECHAT_MP_PERMISSION_EVIDENCE = 'unverified' as const;

export const WECHAT_MP_PERMISSION_PREREQUISITES = [
  '草稿桥接服务已启动，且稿窗填写的服务地址可访问',
  '桥接服务运行环境已设置 WECHAT_MP_APPID / WECHAT_MP_APPSECRET',
  '公众号后台 API IP 白名单已包含桥接服务的固定出口 IP',
  '公众号账号具备草稿箱与素材管理权限（需按账号实测）'
] as const;

interface PersistedBridgeConfig {
  version: 1;
  baseUrl: string;
  label?: string;
  tokenCipher?: string;
  persistent: boolean;
  updatedAt: string;
  lastStage?: WechatMpStage;
  lastError?: string;
  lastVerifiedAt?: string;
}

export interface WechatDraftBridgeManager {
  getStatus(): Promise<WechatMpAuthStatusView>;
  probeStatus(): Promise<WechatMpAuthStatusView>;
  saveConfig(input: WechatMpConfigInput): Promise<WechatMpAuthStatusView>;
  disconnect(): Promise<WechatMpAuthStatusView>;
  saveDraft(input: WechatDraftSaveInput): Promise<WechatDraftSaveResult>;
  getDraft(mediaId: string): Promise<WechatDraftGetResult>;
  hasClient(): boolean;
}

export interface WechatDraftBridgeManagerOptions {
  storageDir: string;
  cipher: SecretCipher | null;
  fetchImpl: FetchLike;
  timeoutMs?: number;
}

function maskToken(token: string): string {
  if (token.length <= 8) return '********';
  return `${token.slice(0, 4)}****${token.slice(-4)}`;
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath: string, data: unknown): boolean {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

export function createWechatDraftBridgeManager(
  options: WechatDraftBridgeManagerOptions
): WechatDraftBridgeManager {
  const filePath = path.join(options.storageDir, CONFIG_FILE);
  let state: PersistedBridgeConfig | null = safeReadJson<PersistedBridgeConfig>(filePath);
  let memoryToken: string | null = null;
  let client: WechatDraftClient | null = null;
  let clientKey = '';
  let connection: WechatMpAuthStatusView['connection'] = 'unchecked';
  let configEpoch = 0;
  let probeGeneration = 0;

  async function resolveToken(): Promise<string | null> {
    if (memoryToken) return memoryToken;
    if (!state?.tokenCipher || !options.cipher) return null;
    try {
      const plain = await options.cipher.decrypt(Buffer.from(state.tokenCipher, 'base64'));
      memoryToken = plain;
      return plain;
    } catch {
      return null;
    }
  }

  function writeState(next: PersistedBridgeConfig | null): void {
    state = next;
    configEpoch++;
    connection = 'unchecked';
    client = null;
    clientKey = '';
    if (next) atomicWriteJson(filePath, next);
    else if (fs.existsSync(filePath)) fs.rmSync(filePath);
  }

  async function buildStatus(overrides: Partial<WechatMpAuthStatusView> = {}): Promise<WechatMpAuthStatusView> {
    const token = await resolveToken();
    const configured = Boolean(state?.baseUrl && token);
    const baseStatus: WechatMpAuthStatusView = {
      configured,
      authorized: configured && connection === 'authenticated',
      connection: configured ? connection : 'unconfigured',
      hasBaseUrl: Boolean(state?.baseUrl),
      hasAccessToken: Boolean(token),
      baseUrl: state?.baseUrl,
      tokenPreview: token ? maskToken(token) : undefined,
      label: state?.label,
      persistent: Boolean(state?.persistent),
      notice: state && !state.persistent ? SESSION_ONLY_NOTICE : undefined,
      stage: overrides.stage ?? state?.lastStage ?? (configured ? 'configured' : 'idle'),
      lastVerifiedAt: overrides.lastVerifiedAt ?? state?.lastVerifiedAt,
      lastError: overrides.lastError ?? state?.lastError,
      permissionEvidence: WECHAT_MP_PERMISSION_EVIDENCE,
      prerequisites: WECHAT_MP_PERMISSION_PREREQUISITES
    };
    return { ...baseStatus, ...overrides };
  }

  async function getStatus(): Promise<WechatMpAuthStatusView> {
    return buildStatus();
  }

  async function saveConfig(input: WechatMpConfigInput): Promise<WechatMpAuthStatusView> {
    const baseUrlRaw = (input.baseUrl ?? '').trim();
    const providedToken = (input.accessToken ?? '').trim();
    const existingToken = await resolveToken();
    const accessToken = providedToken || existingToken || '';
    if (!baseUrlRaw) {
      throw new WechatDraftClientError('INVALID_CONFIG', { message: '请填写草稿桥接服务地址' });
    }
    if (accessToken.length < MIN_TOKEN_LENGTH) {
      throw new WechatDraftClientError('INVALID_CONFIG', {
        message: `桥接访问令牌至少需要 ${MIN_TOKEN_LENGTH} 个字符`
      });
    }

    const endpoint = resolveWechatDraftBaseUrl(baseUrlRaw);
    if (!endpoint.ok) throw new WechatDraftClientError(endpoint.error.code, endpoint.error);
    // 先构造一次，确保地址与令牌组合有效；不发起网络请求。
    createWechatDraftClient({
      baseUrl: endpoint.baseUrl,
      accessToken,
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      fetchImpl: options.fetchImpl
    });

    let tokenCipher: string | undefined;
    let persistent = false;
    if (providedToken) {
      if (options.cipher && (await options.cipher.isAvailable())) {
        try {
          tokenCipher = (await options.cipher.encrypt(accessToken)).toString('base64');
          persistent = true;
        } catch {
          tokenCipher = undefined;
        }
      }
      memoryToken = accessToken;
    } else {
      tokenCipher = state?.tokenCipher;
      persistent = Boolean(state?.persistent && tokenCipher);
    }
    const next: PersistedBridgeConfig = {
      version: 1,
      baseUrl: endpoint.baseUrl,
      label: (input.label ?? '').trim() || undefined,
      tokenCipher,
      persistent,
      updatedAt: new Date().toISOString(),
      lastStage: 'configured',
      lastError: undefined,
      lastVerifiedAt: state?.lastVerifiedAt
    };
    writeState(next);
    return buildStatus({ stage: 'configured' });
  }

  async function disconnect(): Promise<WechatMpAuthStatusView> {
    writeState(null);
    memoryToken = null;
    return buildStatus({ stage: 'idle', lastError: undefined, lastVerifiedAt: undefined });
  }

  async function ensureClient(): Promise<WechatDraftClient> {
    const token = await resolveToken();
    if (!state?.baseUrl || !token) {
      throw new WechatDraftClientError('INVALID_CONFIG', {
        message: '尚未配置草稿桥接服务地址与访问令牌'
      });
    }
    const key = `${state.baseUrl}\n${token}`;
    if (!client || clientKey !== key) {
      client = createWechatDraftClient({
        baseUrl: state.baseUrl,
        accessToken: token,
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        fetchImpl: options.fetchImpl
      });
      clientKey = key;
    }
    return client;
  }

  return {
    getStatus,
    async probeStatus() {
      const epoch = configEpoch;
      const generation = ++probeGeneration;
      try {
        const result = await (await ensureClient()).probe();
        if (epoch === configEpoch && generation === probeGeneration) connection = result;
      } catch {
        // Missing configuration is already represented by buildStatus().
      }
      return buildStatus();
    },
    saveConfig,
    disconnect,
    hasClient() {
      return Boolean(state?.baseUrl && (memoryToken || state?.tokenCipher));
    },
    async saveDraft(input) {
      return (await ensureClient()).saveDraft(input);
    },
    async getDraft(mediaId) {
      return (await ensureClient()).getDraft(mediaId);
    }
  };
}
