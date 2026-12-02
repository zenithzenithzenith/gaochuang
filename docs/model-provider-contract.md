# 模型连接与密钥契约（提案 v1）

> 状态：**提案**，尚未实施。本批只交付文档，不改 `src/shared/types.ts`、`src/main/store.ts`、IPC 或 UI。
> 基线：`4249b09`，分支 `ai/deepai-model-providers`。
> 本文不含任何真实密钥、认证文件或账号数据。文中的 `sk-test-…`、`AIza-test-…` 均为假服务专用的占位串。

---

## 0. 现状（已核对代码）

| 位置 | 现状 | 问题 |
| --- | --- | --- |
| `src/shared/types.ts:94` `AgentSettings` | 单连接：`mode / provider / baseUrl / apiKey / model` | 不能多连接；`apiKey` 是普通字段，会随设置对象全量往返渲染进程 |
| `src/main/store.ts:216-231` | `agent-settings.json` 明文 JSON，`writeFileSync` 直接覆盖 | Key 明文落盘；非原子写入，崩溃可能写坏文件 |
| `src/main/index.ts:1162-1166` | `agent:load-settings` 把整个对象（含 Key）返回渲染进程；`agent:save-settings` 原样写入 | Key 进入渲染进程内存与 DevTools；保存不校验 |
| `src/renderer/components/SettingsPanel.tsx:109` | `type="password"` 输入框，值来自已加载的明文 | 回显真实 Key |
| `src/main/agent.ts:352-390` `callOpenAiCompatible` | `${baseUrl}/chat/completions`，`Bearer`，`temperature: 0.4`，只取 `choices[0].message.content` 字符串 | 不处理数组型 content；不区分错误类型；错误体前 200 字原样拼进消息，可能带回 Key 片段 |
| `src/main/agent.ts:392-441` `callGemini` | `v1beta/models/{model}:generateContent`，`x-goog-api-key` 头，`responseMimeType: application/json` | 需保留；同样无错误归类 |
| `src/main/agent.ts:454` `shouldUseLlm` | 无 Key 即走本地 | 「强制外部大模型」模式下无 Key 也会静默走本地；本地 Ollama/LM Studio 无需 Key，现在无法使用 |
| `src/main/agent.ts:13` | 统一 45s 超时，使用 Node 全局 `fetch` | Node fetch 不走 Windows 系统代理和系统证书库 |
| `src/main/agent.ts:557` | 只把 `imageNames` 发给模型 | 无视觉输入 |
| `src/main/agent.ts:486-490` + 本地草稿构造 | 生成后 `imageIds` 取本地兜底草稿，即素材内**全部**图片 | 覆盖用户在 `DraftAgentPanel.tsx:94-100` 勾选的配图 |
| `src/main/agent.ts:624,832` | `auto` 模式失败降级本地，并把原因写进 `notice` | 保留此行为，但 `notice` 改用归类后的脱敏文案 |

---

## 1. 边界原则

1. **Key 只在主进程**。渲染进程永远拿不到明文，只能拿到 `hasApiKey` 和可选的尾 4 位提示。写入只能通过「设置 / 清除」动作。
2. **加密后落盘**。Key 使用 Electron `safeStorage`（Windows 下为 DPAPI，绑定当前 Windows 用户）加密，单独存进 `model-secrets.json`。设置文件不含 Key，可放心导出或附到问题报告里。
3. **不可加密时不写明文**。`safeStorage.isEncryptionAvailable()` 为 false 时，新 Key 只保存在本次进程内存里，并在 UI 提示「重启后需重新输入」。不降级为明文。
4. **模型请求只发往用户配置的 Base URL**。不跟随跨源重定向，不读取平台卡片（小红书 / CSDN）的 Cookie 或会话。
5. **链接正文读取与模型调用完全分开**，使用独立模块、独立 IPC、独立网络策略（见 §8）。模型不能触发抓取，本轮不做 tool calling。
6. **错误先归类、后脱敏**，然后才能进入 UI、`notice`、日志或测试快照。

---

## 2. 数据模型草案

> 以下类型是**提案**，落地时由协调方决定放进 `src/shared/types.ts` 还是新建 `src/shared/model-types.ts`。

```ts
export type ProviderProtocol = 'openai-compatible' | 'gemini';

export type VisionSupport = 'unknown' | 'yes' | 'no';

export interface ModelEntry {
  id: string;                    // 发给接口的模型名，例如 "deepseek-chat"、"gemini-2.5-flash"
  source: 'remote' | 'manual';   // 来自 /models 拉取，或用户手填
  vision: VisionSupport;         // 用户可改；'unknown' 按纯文本处理
  displayName?: string;
}

export interface ConnectionTestSummary {
  at: string;                    // ISO 时间
  ok: boolean;
  model: string;
  latencyMs?: number;
  errorKind?: ModelErrorKind;
  message: string;               // 已脱敏的中文提示
}

/** 渲染进程可见的连接视图：不含 Key */
export interface ModelConnectionView {
  id: string;                    // "conn_" + 随机 10 位
  name: string;                  // 用户起的名字，例如 "DeepSeek 主力"
  protocol: ProviderProtocol;
  baseUrl: string;               // 规范化后的值；gemini 固定为官方地址（见 §3.3）
  model: string;                 // 当前选中的模型 id
  models: ModelEntry[];          // 拉取结果与手填项合并
  hasApiKey: boolean;
  apiKeyHint: string | null;     // 例如 "••••a1b2"；是否显示尾 4 位待拍板，见交接文档
  keyStorage: 'encrypted' | 'session-only' | 'none';
  keyError?: 'decrypt-failed';   // DPAPI 解密失败，例如换了 Windows 用户或机器
  lastTest?: ConnectionTestSummary;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSettingsV2 {
  version: 2;
  mode: 'auto' | 'llm' | 'structured-local';
  activeConnectionId: string | null;
  connections: ModelConnectionView[];   // 磁盘上同样不含 Key（hasApiKey 等由主进程实时计算）
}
```

磁盘文件（均位于 `userData` 目录）：

| 文件 | 内容 | 写入方式 |
| --- | --- | --- |
| `agent-settings.json` | `AgentSettingsV2`，不含 Key、`apiKeyHint`、`keyStorage` | 先写同目录临时文件，再 `rename` 覆盖 |
| `model-secrets.json` | `{ version: 1, entries: { [connectionId]: { cipher: base64, updatedAt } } }` | 同上 |

`apiKeyHint` 需要解密后才能算出来，所以每次加载时由主进程计算，不落盘。

---

## 3. 连接管理（增删改选）

### 3.1 IPC 草案

渠道名沿用现有 `agent:` 前缀。旧的 `agent:load-settings` / `agent:save-settings` 在 UI 切换完成后删除，过渡期见 §9.4。

```ts
interface ModelConnectionApi {
  listConnections(): Promise<AgentSettingsV2>;

  createConnection(input: ConnectionInput): Promise<ConnectionMutationResult>;
  updateConnection(id: string, patch: ConnectionPatch): Promise<ConnectionMutationResult>;
  deleteConnection(id: string): Promise<{ ok: boolean; settings: AgentSettingsV2 }>;
  selectConnection(id: string | null): Promise<{ ok: boolean; settings: AgentSettingsV2 }>;
  setAgentMode(mode: AgentSettingsV2['mode']): Promise<{ ok: boolean; settings: AgentSettingsV2 }>;

  listRemoteModels(target: ConnectionTarget): Promise<ListModelsResult>;
  testConnection(target: ConnectionTarget & { model?: string }): Promise<ConnectionTestResult>;
}

type ApiKeyAction =
  | { action: 'keep' }                 // 默认值；字段缺省时等同 keep
  | { action: 'set'; value: string }   // 去除首尾空白后必须非空，否则返回 invalid_config
  | { action: 'clear' };

interface ConnectionInput {
  name: string;
  protocol: ProviderProtocol;
  baseUrl?: string;                    // gemini 忽略
  model: string;
  models?: ModelEntry[];
  apiKey?: ApiKeyAction;               // create 时只允许 'set' 或缺省
}

type ConnectionPatch = Partial<Omit<ConnectionInput, 'protocol'>> & { protocol?: ProviderProtocol };

/** 测试和拉取模型可以针对已保存连接，也可以针对尚未保存的表单草稿 */
type ConnectionTarget =
  | { kind: 'saved'; id: string }
  | { kind: 'draft'; baseId?: string; input: ConnectionInput };   // apiKey: keep 时使用 baseId 已存的 Key

interface ConnectionMutationResult {
  ok: boolean;
  settings?: AgentSettingsV2;
  connection?: ModelConnectionView;
  error?: ModelError;                  // invalid_config / key_storage_unavailable 等
}
```

### 3.2 语义

- **新增**：服务端生成 `id`。同名允许，UI 自行提示。首个连接自动设为 `activeConnectionId`。
- **修改**：
  - 未传的字段保持原值。`apiKey` 缺省等同 `keep`。
  - 修改 `protocol` 或 `baseUrl` 时，如果没有同时传 `apiKey`，**保留** Key，但清空 `lastTest` 和 `source: 'remote'` 的模型项，避免把旧端点的测试结果套到新端点上。UI 应提示「已更换端点，原 Key 仍保留，请重新测试」。
  - `set`：加密成功后才写设置文件。加密失败时整次修改不落盘，返回 `key_storage_unavailable`。
  - `clear`：删除 `model-secrets.json` 中对应条目。
- **删除**：同时删除密文条目。删除的是当前选中连接时，`activeConnectionId` 置为 `null`，不自动改选其他连接。`mode !== 'structured-local'` 且没有选中连接时，生成走 §6.4 的规则。
- **选择**：只改 `activeConnectionId`，不触发网络请求。
- **并发**：主进程对设置和密文文件做串行写队列（单个 Promise 链），避免两次快速保存交错。

### 3.3 Base URL 规范化与校验

在主进程执行，渲染进程只做提示性校验。

1. 去掉首尾空白。必须能被 `new URL()` 解析，协议只能是 `http:` 或 `https:`。
2. 拒绝带用户名密码（`user:pass@`）、query 或 fragment 的 URL。Key 只能通过 Key 字段提供。
3. `http:` 只允许回环主机：`localhost`、`127.0.0.0/8`、`[::1]`，用于 Ollama 和 LM Studio。其他主机必须使用 `https:`。**是否放开局域网 http 待拍板。**
4. 去掉末尾的 `/`。如果用户误粘贴了完整路径，依次去掉末尾的 `/chat/completions` 或 `/models`。
5. **不自动补 `/v1`**。各家前缀不同，例如智谱使用 `/api/paas/v4`。测试返回 404 时，在错误提示中给出「是否缺少 `/v1` 等版本前缀」。
6. `gemini` 协议的 Base URL 固定为 `https://generativelanguage.googleapis.com/v1beta`，不开放修改，与现有 `callGemini` 保持一致。需要 Gemini 中转时，使用中转站提供的 OpenAI 兼容端点即可。

---

## 4. 模型列表与手填

- **OpenAI 兼容**：`GET {baseUrl}/models`，带 `Authorization: Bearer <key>`（无 Key 时不带）。读取 `data[].id`，按字母排序并去重。
- **Gemini**：`GET {base}/models?pageSize=1000`，带 `x-goog-api-key` 头，**不要把 Key 放进 query**。只保留 `supportedGenerationMethods` 包含 `generateContent` 的条目，去掉 `name` 前缀 `models/`。如果有 `nextPageToken` 就继续翻页，最多 5 页。
- **合并规则**：远端结果覆盖旧的 `remote` 项。`manual` 项始终保留，除非用户手动删除。用户已经设置过 `vision` 的条目保留原设置。
- **拉取失败不阻断**：很多中转站不实现 `/models`，或者要求另一套权限。失败时返回归类后的错误，UI 继续允许手填。手填的模型名原样使用，只去掉首尾空白，长度不超过 200。
- 结果类型：

```ts
interface ListModelsResult {
  ok: boolean;
  models: ModelEntry[];     // 合并后的列表
  fetched: number;          // 本次远端拿到的数量
  error?: ModelError;
}
```

- 超时 15s，响应体最大 2MB，超过即视为 `invalid_response`。

---

## 5. 实际文本请求测试

「测试连接」必须真正生成一次文本，不能只请求 `/models`。

- **OpenAI 兼容**：`POST {baseUrl}/chat/completions`

  ```json
  { "model": "<model>", "messages": [{ "role": "user", "content": "只回复：OK" }], "max_tokens": 16, "stream": false }
  ```

  不带 `temperature`，因为部分推理模型拒绝非默认温度。如果返回 400，且错误文本提到 `max_tokens`，就改用 `max_completion_tokens` 重试一次。重试只发生在测试和生成请求内部，并记录在结果的 `attempts` 中。
- **Gemini**：`POST {base}/models/{model}:generateContent`，`contents` 只放一句话，`generationConfig.maxOutputTokens: 16`。
- 超时 20s。
- 返回：

```ts
interface ConnectionTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  sample?: string;          // 模型输出前 80 字，用于确认确实生成了文本
  attempts: number;
  error?: ModelError;
}
```

- 测试结果写入 `lastTest`，只保存脱敏摘要，不保存 `sample`。

---

## 6. 生成请求适配

### 6.1 统一适配接口（主进程内部）

```ts
interface TextRequest {
  system: string;
  user: string;
  images?: ImageInput[];          // 只在 vision === 'yes' 时出现
  wantJson: boolean;
  temperature?: number;           // 生成默认 0.4，与现状一致
  maxOutputTokens?: number;
  signal: AbortSignal;
}

interface TextResult { text: string; model: string; finishReason?: string; usage?: { input?: number; output?: number } }

interface ProviderAdapter {
  listModels(ctx: AdapterContext): Promise<ModelEntry[]>;
  generateText(ctx: AdapterContext, req: TextRequest): Promise<TextResult>;
}

interface AdapterContext {
  baseUrl: string;
  apiKey: string | null;          // 主进程解密后传入，不离开主进程
  model: string;
  fetchImpl: typeof fetch;        // 生产环境用 Electron net.fetch，测试用 Node fetch 指向假服务
  timeoutMs: number;
}
```

`agent.ts` 中现有的 `callOpenAiCompatible` 和 `callGemini` 迁移为两个适配器，提示词构造和 JSON 解析（`parseJsonFromModelText`）不变。

### 6.2 OpenAI 兼容响应解析

- `choices[0].message.content` 可能是字符串，也可能是 `[{ type: 'text', text }]` 数组。两种都要支持，数组按顺序拼接 text。
- 忽略 `reasoning_content` 等推理字段，只用 `content`。
- `finish_reason === 'content_filter'` 时归为 `content_filtered`。`length` 且无内容时归为 `empty_output`，提示调大输出上限。
- **不依赖 `response_format: json_object`**。各家支持程度不一，继续使用提示词约束加 `parseJsonFromModelText` 容错。
- 不使用流式。

### 6.3 网络栈

- 生产环境使用 Electron `net.fetch`，并为它准备一个独立的非持久会话 `session.fromPartition('gaochuang-model-api')`。这个会话走 Chromium 网络栈，继承 Windows 系统代理和系统证书，同时与平台卡片的 Cookie 完全隔离。
- 设置 `redirect: 'manual'`。遇到 3xx 时归为 `bad_endpoint`，提示用户填写最终地址，避免 Key 被转发到别的源。
- 测试环境通过 `fetchImpl` 注入 Node 全局 `fetch`，指向 `127.0.0.1` 上的假服务。

### 6.4 何时调用外部模型（替换 `shouldUseLlm`）

| mode | 选中连接 | 有 Key | 行为 |
| --- | --- | --- | --- |
| `structured-local` | 任意 | 任意 | 本地 |
| `auto` | 无 | – | 本地，不提示 |
| `auto` | 有 | 有，或回环地址无需 Key | 外部；失败后降级本地，`notice` 使用归类文案 |
| `auto` | 有 | 无且非回环 | 本地，`notice`：「当前连接未设置 API Key」 |
| `llm` | 无或缺 Key | – | **返回错误**，不再静默走本地（修正现状） |
| `llm` | 有 | 有 | 外部；失败返回 `ok: false`，与现状一致 |

`keyError: 'decrypt-failed'` 视为没有 Key，同时归类为 `key_unavailable`。

---

## 7. 错误归类

### 7.1 结构

```ts
export type ModelErrorKind =
  | 'invalid_config'          // 本地校验失败：URL 非法、模型名为空等
  | 'key_missing'
  | 'key_unavailable'         // DPAPI 解密失败
  | 'key_storage_unavailable' // safeStorage 不可用，无法持久化
  | 'network'                 // DNS、连接拒绝或重置
  | 'tls'                     // 证书错误
  | 'timeout'
  | 'cancelled'
  | 'bad_endpoint'            // 路径 404/405、跨源重定向、返回 HTML
  | 'auth'                    // 401/403，或 Gemini 的 API_KEY_INVALID
  | 'model_not_found'
  | 'quota_exhausted'         // 余额或额度不足：402，或 429 + insufficient_quota
  | 'rate_limited'            // 429，无额度信号
  | 'context_too_long'
  | 'content_filtered'
  | 'vision_unsupported'
  | 'bad_request'             // 其他 400/422
  | 'server_error'            // 5xx
  | 'invalid_response'        // 非 JSON、结构不符或超出大小限制
  | 'empty_output'
  | 'unknown';

export interface ModelError {
  kind: ModelErrorKind;
  message: string;            // 面向用户的中文短句，按 kind 固定模板
  detail?: string;            // 脱敏后的服务端原文，最多 300 字
  httpStatus?: number;
  providerCode?: string;      // 例如 "insufficient_quota"、"RESOURCE_EXHAUSTED"
  retryable: boolean;         // network/timeout/rate_limited/server_error 为 true
}
```

### 7.2 判定顺序

1. **本地异常**
   - `AbortSignal.timeout` 触发的 `TimeoutError` 归为 `timeout`；用户取消归为 `cancelled`。
   - `TypeError: fetch failed` 的 `cause.code`：`ENOTFOUND` / `EAI_AGAIN` / `ECONNREFUSED` / `ECONNRESET` / `UND_ERR_CONNECT_TIMEOUT` 归为 `network`；`CERT_*`、`UNABLE_TO_VERIFY_LEAF_SIGNATURE`、`SELF_SIGNED_CERT_IN_CHAIN`、`ERR_TLS_*` 归为 `tls`。
   - `net.fetch` 抛出的 `net::ERR_NAME_NOT_RESOLVED`、`ERR_CONNECTION_REFUSED`、`ERR_PROXY_*` 归为 `network`；`net::ERR_CERT_*` 归为 `tls`。
2. **HTTP 状态码与错误体**。错误体按以下几种形状提取 `code`、`type`、`status`、`message`：
   - OpenAI 风格：`{error:{message,type,code}}`
   - Gemini 风格：`{error:{code,status,message,details[].reason}}`
   - 部分国内中转：`{code,msg}` 或 `{message}`

| 条件 | kind |
| --- | --- |
| 3xx（`redirect: manual`） | `bad_endpoint` |
| 401、403 | `auth` |
| 400，且 `details[].reason === 'API_KEY_INVALID'` 或文本含 `API key not valid` | `auth`（Gemini Key 错误返回 400，**不能**按 400 统一归为 bad_request） |
| 402；或 429 且 code/type 含 `insufficient_quota`、`billing`、`balance` | `quota_exhausted` |
| 429 其他；或 Gemini `RESOURCE_EXHAUSTED` 且无额度字样 | `rate_limited` |
| 404 且文本提到 model，或 code 为 `model_not_found` | `model_not_found` |
| 404/405 其他 | `bad_endpoint` |
| 400/413 且文本提到 `context_length`、`maximum context`、`too long`、`token` | `context_too_long` |
| 400 且请求带图，文本提到 `image`、`vision`、`multimodal` | `vision_unsupported` |
| 400/422 其他 | `bad_request` |
| ≥500 | `server_error` |
| 2xx，但 `content-type` 为 `text/html` 或 JSON 解析失败 | `invalid_response`（HTML 页面多半是 Base URL 填成了网页地址，提示与 `bad_endpoint` 一致） |
| 2xx，结构正确但无文本 | `empty_output` |

3. **脱敏**（写入 `detail` 前，以及任何 `console` 输出前都要执行）：
   - 把当前 Key 的原文替换为 `[REDACTED]`（Key 长度不少于 8 时）。
   - 正则替换 `Bearer\s+\S+`、`sk-[A-Za-z0-9_\-]{8,}`、`AIza[0-9A-Za-z_\-]{20,}`、`([?&](key|api_key|access_token)=)[^&\s]+`。
   - 去掉 HTML 标签，合并空白，截断到 300 字。
   - `agent.ts` 现在把错误体前 200 字原样拼进 `Error.message` 和 `notice`（`agent.ts:379,426,624`），改为只使用 `ModelError.message`；需要 `detail` 时，必须先经过以上脱敏。

---

## 8. 图片、纯文本模型与链接正文

### 8.1 视觉模型接收用户勾选的图片

- **只发送用户勾选的图片**：请求中显式带上 `imageIds`，取值为当前草稿的 `draft.imageIds`，也就是 `DraftAgentPanel` 中被勾选的项。`target: 'both'` 时取两份草稿勾选项的并集。**不再默认发送素材里的全部图片。**
- **主进程不信任渲染进程传来的路径**：只接受 id，再到主进程最近一次加载或保存的 `ProjectDocument.material.images` 中查找 `path`。找不到的 id 直接忽略并记入 `notice`。
- **预处理**：用 `nativeImage` 读取，长边超过 1568px 时等比缩放，再编码为 JPEG（质量 85）。PNG 透明图同样转成 JPEG。单张编码后不超过 4MB，最多 6 张，超出部分按勾选顺序截断并提示。**上限数值待拍板。**
- **组装请求**：
  - OpenAI 兼容：`user` 消息改为数组 `[{type:'text',text}, {type:'image_url',image_url:{url:'data:image/jpeg;base64,…'}} …]`。
  - Gemini：`parts` 依次放 `{text}` 和 `{inlineData:{mimeType:'image/jpeg',data}}`。
- 提示词同时附上每张图的文件名和序号，方便模型在正文中引用「图 1」等。
- 修正生成结果的配图：`applyLlmDraftPayload` 的 `imageIds` 改为保留请求前用户的勾选，不再用本地兜底草稿的全量列表（现状 `agent.ts:486-490`）。

### 8.2 纯文本模型

- `vision` 为 `'no'` 或 `'unknown'` 时不发送图片，只在提示词里列出已勾选图片的文件名，与现状一致。
- 结果 `notice` 提示：「当前模型未标记为支持图片，已勾选的 N 张图只以文件名参与生成。可在模型设置中把该模型标记为『支持图片』。」
- 不根据模型名自动判定视觉能力。UI 可以根据名称提示「可能支持图片」，例如名称包含 `gpt-4o`、`gpt-4.1`、`gemini`、`-vl`、`4v`、`vision`，但默认值仍为 `unknown`，由用户确认。
- 标记为 `yes`，但服务端返回 `vision_unsupported` 时：在同一次请求内去掉图片，**自动重试一次纯文本**，并在 `notice` 中说明，不修改用户的标记。

### 8.3 链接正文读取（独立隔离）

- **独立模块**：`src/main/link-reader.ts`，独立 IPC `content:read-public-url`，入参只有用户在 UI 中输入的一个 URL。模型、提示词和适配器都不能调用它。
- **调用方式**：只能由用户点击触发。读取结果先在素材区预览，用户确认后才并入素材，并标注来源 URL。
- **URL 限制**：
  - 只允许 `http:` 和 `https:`，端口只能是默认端口或 80/443。
  - 不允许 userinfo，URL 长度不超过 2048。
- **防 SSRF**：使用 Node `https`/`http` 发请求，并传入自定义 `lookup`。DNS 解析后，在建立连接前校验 IP，命中下列任何一类都拒绝：
  - 回环、`0.0.0.0/8`、`10/8`、`172.16/12`、`192.168/16`
  - `169.254/16`（含云元数据地址）、`100.64/10`、组播或保留地址
  - `::1`、`fc00::/7`、`fe80::/10`、IPv4 映射的 IPv6 私网地址

  校验和连接使用同一次解析结果，以防 DNS rebinding。**不使用** `net.fetch`，因为它无法插入 IP 校验。
- **重定向**：最多 3 次，每一跳重新执行全部 URL 和 IP 校验。
- **请求与响应**：
  - 不带 Cookie 和认证头，使用独立的 UA。
  - 超时 15s，响应体上限 2MB。
  - `content-type` 只接受 `text/html`、`text/plain`、`text/markdown`、`application/xhtml+xml`。
- **提取正文**：去掉 `script`、`style`、`noscript` 和标签，保留标题、段落和列表文字，截断到 20000 字，**不渲染 HTML**，也不执行脚本。
- **错误类型**：`blocked_address`、`invalid_url`、`unsupported_type`、`too_large`、`timeout`、`http_error`、`network`。这套错误与 `ModelErrorKind` 分开定义。
- 测试时需要访问回环假服务，可以通过构造参数注入 `allowLoopbackForTests`。这个参数**不经过 IPC 暴露**。

### 8.4 视频

本轮视频走素材库，不送入模型，也不读取视频链接正文。

---

## 9. 密钥存储与迁移

### 9.1 safeStorage 使用约束（Windows）

- 只能在 `app.whenReady()` 之后调用。`LocalStore` 现在在何时构造，需要在实施时确认；构造早于 ready 时，把读取密文延迟到首次使用。
- 加密：`safeStorage.encryptString(key)`，结果转成 base64 写入密文文件。解密：`safeStorage.decryptString(Buffer.from(b64,'base64'))`。
- Windows 上的加密由 DPAPI 完成，绑定当前用户。密文拷到另一台机器或另一个用户下无法解密，这时归为 `key_unavailable`，UI 提示重新输入；密文条目保留，直到用户执行 `set` 或 `clear`。
- 为便于测试，把加解密抽象为接口：

```ts
interface SecretCipher { isAvailable(): boolean; encrypt(plain: string): Buffer; decrypt(cipher: Buffer): string }
```

  生产实现包装 `safeStorage`。Node 单元测试注入可逆的假实现，例如加前缀后再 base64。
- **Electron 45 的异步变体**（`encryptStringAsync` 等）和 `isEncryptionAvailable` 在 Windows 上的时序，本批**未能在本地类型定义中核对**：工作区未安装 `node_modules`，且本次不越出工作目录读取。实施第一步需先核对 `node_modules/electron/electron.d.ts`。

### 9.2 旧明文 Key 迁移（v1 → v2）

触发时机：`app.whenReady()` 之后首次加载设置，且文件中没有 `version` 字段。

1. 读取 v1 的 `{mode, provider, baseUrl, apiKey, model}`。
2. 构造连接 `id = 'conn_migrated_v1'`。使用固定 id，保证迁移可以重复执行。连接名取 `"已迁移连接"`，`protocol` 取 `provider`，`baseUrl` 按 §3.3 规范化（规范化失败时原样保留，并标记 `lastTest` 失败提示）。`models` 写入 `[{id:model, source:'manual', vision:'unknown'}]`。
3. 如果 `apiKey.trim()` 非空：
   1. 加密功能可用时，先加密并原子写入 `model-secrets.json`。
   2. **立即读回并解密，与原文比较**。不一致就中止迁移，v1 文件保持不变，并记录 `key_storage_unavailable`。
   3. 一致后，再原子写入 v2 设置文件（不含 `apiKey`）。
4. 加密功能不可用时，**不迁移**，v1 文件保持原样（不额外扩散明文，也不删除用户已有配置）。本次运行把 Key 读入内存，按 `keyStorage: 'session-only'` 使用，UI 提示「系统加密不可用，Key 仍以旧方式保存，建议在可用后重新保存」。是否改为直接删除明文 Key，**待拍板**。
5. Key 为空时，直接写 v2，不创建密文条目。
6. **崩溃安全**：第 3 步之后、写设置文件之前如果崩溃，下次启动仍会看到 v1，再用同一个 `conn_migrated_v1` 覆盖写入，结果相同。
7. 迁移完成后，旧的 `apiKey` 字段只存在于被覆盖前的 v1 文件里，原子 rename 之后不再残留。**不生成明文备份文件。**

### 9.3 迁移验证

- **自动测试**（Node，假 `SecretCipher`）。准备一个临时 userData 目录，放入含 `sk-test-MIGRATE-0001` 的 v1 文件，执行迁移后断言：
  1. `agent-settings.json` 解析后 `version === 2`，并且不含 `apiKey` 字段。
  2. 目录下**所有文件**的原始字节都不包含 `sk-test-MIGRATE-0001`。
  3. 通过 store API 取得的 Key 等于原文，`listConnections()` 返回的对象序列化后也不含原文。
  4. 再次运行迁移，结果不变（幂等）。
  5. 让 cipher `isAvailable=false`：v1 文件字节保持不变，也不生成 `model-secrets.json`。
  6. 让 cipher 的 `decrypt` 返回不同值（模拟读回校验失败）：v1 文件保持不变。
  7. 让 cipher 的 `decrypt` 抛错：得到 `keyError: 'decrypt-failed'`，生成走 §6.4。
- **手动冒烟**（Electron，Windows）：
  1. 放入一个假的 v1 文件，Key 为 `sk-test-…`，启动应用。
  2. 用 `findstr /s "sk-test" %APPDATA%\<app>\*` 检查，应无结果。
  3. 设置页显示「已保存」，测试连接打到本地假服务后成功。
  4. 把 `model-secrets.json` 拷到另一 Windows 用户下运行，应提示重新输入 Key。

### 9.4 过渡期兼容

如果 UI 改造晚于主进程改造，保留旧 IPC：

- `agent:load-settings` 返回旧形状，但 `apiKey` 固定为 `''`，并新增字段 `hasApiKey`。
- `agent:save-settings` 收到空 `apiKey` 时视为 `keep`，非空时视为 `set`，作用于当前选中连接。

旧 UI 因此不会把空串写回、误删已存的 Key。

---

## 10. 兼容端点差异（待假服务及真实对照核对）

> 下表依据各家公开文档整理，**本批未调用任何真实端点**，只作为假服务用例和 UI 占位提示的依据。

| 服务 | 示例 Base URL | Key | `/models` | 差异点 |
| --- | --- | --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | 必需 | 有 | 新推理模型拒绝 `max_tokens`，需改用 `max_completion_tokens`，也可能拒绝非默认 `temperature` |
| DeepSeek | `https://api.deepseek.com`（也接受 `/v1`） | 必需 | 有 | reasoner 返回 `reasoning_content`；余额不足为 402 |
| 通义 DashScope | `https://dashscope.aliyuncs.com/compatible-mode/v1` | 必需 | 有 | 视觉模型名带 `-vl` |
| 智谱 | `https://open.bigmodel.cn/api/paas/v4` | 必需 | 视版本而定 | 前缀不是 `/v1`；视觉模型名带 `4v` |
| Moonshot / SiliconFlow / OpenRouter | 各自 `/v1` | 必需 | 有 | OpenRouter 的模型名形如 `vendor/model`，可选 `HTTP-Referer` 头（本轮不加） |
| Ollama | `http://localhost:11434/v1` | 不需要 | 有 | 回环 http；无 Key 时也应允许调用 |
| LM Studio | `http://localhost:1234/v1` | 不需要 | 有 | 同上 |
| 第三方中转 | 不定 | 必需 | 常缺失 | `/models` 失败要能手填；错误体常为 `{code,msg}`；可能返回 HTML |
| Azure OpenAI | `…/openai/deployments/{d}` | `api-key` 头 + `api-version` query | 不同 | **本轮不支持**（认证头与路径都不同），UI 中不列出 |
| Gemini（原生） | 固定 | `x-goog-api-key` | `v1beta/models` | Key 错误返回 400 + `API_KEY_INVALID`；视觉走 `inlineData` |

---

## 11. 测试矩阵（HTTP 假服务）

测试框架沿用 `node --test`，在测试中用 `node:http` 监听 `127.0.0.1:0`。每个用例由路由表决定返回内容，同时记录收到的请求（方法、路径、头、体），供断言使用。**不调用真实用户端点。** 适配器通过 `fetchImpl` 注入 Node `fetch`。

### 11.1 连接与配置

| # | 用例 | 断言 |
| --- | --- | --- |
| C1 | 新增连接并 `set` Key | 设置文件不含 Key；密文文件存在；视图中 `hasApiKey=true` |
| C2 | 修改名称，不传 `apiKey` | Key 保持不变 |
| C3 | `apiKey: {action:'set', value:'  '}` | `invalid_config`，不落盘 |
| C4 | `clear` | 密文条目被删除，`hasApiKey=false` |
| C5 | 修改 `baseUrl` | Key 保留，`lastTest` 和 remote 模型被清空 |
| C6 | 删除当前选中连接 | `activeConnectionId=null`，密文条目被删除 |
| C7 | Base URL 校验 | 带 `user:pass@`、query、`ftp:`、非回环 `http:` 都被拒绝；`http://127.0.0.1:11434/v1/` 规范化后去掉末尾 `/`；`…/v1/chat/completions` 被截回 `…/v1` |
| C8 | 加密不可用时 `set` | 返回 `key_storage_unavailable`，或按 session-only 处理（取决于拍板结果）；磁盘不出现明文 |
| C9 | `draft` 目标测试，`apiKey: keep` + `baseId` | 假服务收到的 `Authorization` 等于已存的 Key |

### 11.2 模型列表

| # | 用例 | 断言 |
| --- | --- | --- |
| M1 | `/models` 返回 3 个 id | 排序并去重；手填项保留；已设置的 `vision` 保留 |
| M2 | `/models` 404 | 归为 `bad_endpoint`，可继续手填 |
| M3 | Gemini 分页加 `generateContent` 过滤 | 去掉 `models/` 前缀；Key 只出现在请求头，不出现在 URL |
| M4 | 回环地址且无 Key | 请求不带 `Authorization` 头 |
| M5 | 响应体超过 2MB | 归为 `invalid_response` |

### 11.3 文本测试与生成

| # | 用例 | 断言 |
| --- | --- | --- |
| T1 | 正常返回 `OK` | `ok`，`sample` 为 `"OK"`，`latencyMs` 大于 0；请求体不含 `temperature` |
| T2 | 400，错误文本提到 `max_tokens` | 第二次请求改用 `max_completion_tokens`，`attempts=2` |
| T3 | content 为数组型 | 文本被正确拼接 |
| T4 | 有 `reasoning_content`，`content` 为空 | 归为 `empty_output` |
| T5 | `finish_reason: content_filter` | 归为 `content_filtered` |
| T6 | 生成返回带 ```json 围栏的 JSON | 原有解析逻辑通过；草稿 `imageIds` 等于请求前用户的勾选 |
| T7 | `mode: llm`，选中连接但无 Key（非回环） | 返回 `ok:false` 和 `key_missing`，不走本地 |
| T8 | `mode: auto`，服务端返回 500 | 降级本地；`notice` 只含归类文案，不含错误体原文 |
| T9 | 302 跳转到另一端口 | 归为 `bad_endpoint`；第二个端口收不到请求（Key 未外泄） |

### 11.4 错误归类

| # | 假服务返回 | 期望 kind |
| --- | --- | --- |
| E1 | 401 `{error:{message:"Incorrect API key sk-test-LEAK-1234…"}}` | `auth`；`detail` 不含 `sk-test-LEAK` |
| E2 | 400 Gemini `API_KEY_INVALID` | `auth` |
| E3 | 429 `insufficient_quota` | `quota_exhausted` |
| E4 | 402 | `quota_exhausted` |
| E5 | 429 无额度字样 | `rate_limited`，`retryable=true` |
| E6 | 404 `The model 'x' does not exist` | `model_not_found` |
| E7 | 400 `maximum context length` | `context_too_long` |
| E8 | 503 | `server_error` |
| E9 | 200 `text/html` 页面 | `invalid_response` |
| E10 | 200 `{}` | `invalid_response` |
| E11 | 服务端挂起不响应（测试超时设为 200ms） | `timeout` |
| E12 | 连接已关闭的端口 | `network` |
| E13 | 200 `{code:1001,msg:"余额不足"}`（中转风格） | 已提取 `providerCode=1001`；kind 判定规则见交接文档中的待定项 |
| E14 | 错误体含 `?key=AIza-test-…` 和 `Bearer sk-test-…` | 两者都被替换为占位 |

### 11.5 视觉

| # | 用例 | 断言 |
| --- | --- | --- |
| V1 | 模型 `vision: yes`，勾选 2 张，素材共 3 张 | OpenAI 请求体中正好有 2 个 `image_url`，是 data URL |
| V2 | 同上，Gemini | 2 个 `inlineData` |
| V3 | `vision: unknown` | 请求体无图片部分；`notice` 提示纯文本 |
| V4 | 传入不在项目中的 imageId 或伪造路径 | 被忽略，不读取该路径 |
| V5 | 400 `does not support image` | 自动去图重试一次，`notice` 说明 |
| V6 | 勾选 8 张 | 只发送前 6 张（或拍板后的上限），并提示 |

V1、V2、V4 中真正读文件和缩放的部分依赖 `nativeImage`。Node 单元测试中把它抽象为 `ImageLoader` 并注入假实现，Electron 冒烟测试中再验证真实缩放。

### 11.6 链接读取

| # | 用例 | 断言 |
| --- | --- | --- |
| L1 | 生产配置下读取 `http://127.0.0.1:port/` | 返回 `blocked_address`，假服务收不到请求 |
| L2 | `lookup` 桩把公网域名解析到 `10.0.0.5` 或 `169.254.169.254` | `blocked_address` |
| L3 | 测试配置下，假服务 302 到 `127.0.0.1`（重定向检查仍启用私网拦截） | 第二跳被拦截 |
| L4 | `file:`、`ftp:`、带 userinfo、端口 8080 | 返回 `invalid_url` |
| L5 | `application/octet-stream` | `unsupported_type` |
| L6 | 3MB 页面 | `too_large` |
| L7 | 带 `<script>` 的 HTML | 输出不含脚本内容，长度不超过 20000 |
| L8 | 假服务检查请求头 | 无 `Cookie`、`Authorization` |

### 11.7 迁移

见 §9.3 第 1–7 条，编号 G1–G7。

---

## 12. 建议的实施顺序

1. 核对 `electron.d.ts` 中的 `safeStorage` 签名，确认 `LocalStore` 的构造时机。
2. 新建 `src/main/model/errors.ts`（归类 + 脱敏），补齐 E1–E14 测试。纯函数，与其他步骤无冲突。
3. 实现 `src/main/model/secret-store.ts`（`SecretCipher`、原子写入）和 `migrate.ts`，补 G1–G7 测试。
4. 把 `openai-compatible.ts`、`gemini.ts` 两个适配器从 `agent.ts` 中抽出，注入 `fetchImpl`，补 T/M 测试。保证现有 `tests/core.test.mjs` 不受影响。
5. 修改共享类型和 IPC（需协调方批准），加上 §9.4 的过渡兼容。
6. 改 UI：连接列表、Key 状态、模型拉取与手填、测试按钮、视觉标记。
7. 视觉输入（V1–V6）。
8. 链接读取模块（L1–L8），单独提交。
