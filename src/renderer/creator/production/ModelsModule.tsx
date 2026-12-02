import { useState } from 'react';
import { CreatorIcon } from '../Icon';
import type {
  AgentSettingsV2View,
  ApiKeyAction,
  ConnectionFormInput,
  ConnectionTarget,
  ModelConnectionView,
  ModelEntry,
  ModelsModuleProps,
  ProviderProtocol
} from './types';
import './production.css';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const PROTOCOL_LABEL: Record<ProviderProtocol, string> = {
  'openai-compatible': 'OpenAI 兼容',
  gemini: 'Gemini'
};

const MODE_META: Array<{
  id: AgentSettingsV2View['mode'];
  label: string;
  hint: string;
}> = [
  { id: 'auto', label: '自动', hint: '优先外部模型，失败时回退本地结构化生成' },
  { id: 'llm', label: '仅外部模型', hint: '失败直接报错，不改用本地生成' },
  { id: 'structured-local', label: '仅本地', hint: '不发送网络请求' }
];

const KEY_STORAGE_LABEL: Record<ModelConnectionView['keyStorage'], string> = {
  encrypted: '系统加密存储',
  'session-only': '仅本次进程内存，重启后需重新输入',
  none: '尚未保存 Key'
};

interface FormState {
  mode: 'create' | 'edit';
  id: string | null;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  manualModel: string;
  apiKey: string;
  initialProtocol: ProviderProtocol;
  initialBaseUrl: string;
  message: string;
}

function initial(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || 'M';
}

function normalizeEndpoint(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function connectionStatus(connection: ModelConnectionView): {
  label: string;
  className: string;
} {
  if (connection.lastTest) {
    return connection.lastTest.ok
      ? { label: '测试通过', className: 'is-ok' }
      : { label: '连接失败', className: 'is-err' };
  }
  if (connection.hasApiKey) return { label: '已配置', className: 'is-muted' };
  return { label: '未配置', className: 'is-warn' };
}

function createForm(): FormState {
  return {
    mode: 'create',
    id: null,
    name: '',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
    manualModel: '',
    apiKey: '',
    initialProtocol: 'openai-compatible',
    initialBaseUrl: '',
    message: ''
  };
}

function editForm(connection: ModelConnectionView): FormState {
  return {
    mode: 'edit',
    id: connection.id,
    name: connection.name,
    protocol: connection.protocol,
    baseUrl: connection.protocol === 'gemini' ? GEMINI_BASE_URL : connection.baseUrl,
    model: connection.model,
    manualModel: '',
    apiKey: '',
    initialProtocol: connection.protocol,
    initialBaseUrl: connection.baseUrl,
    message: ''
  };
}

function formInput(form: FormState, existing: ModelConnectionView | null): ConnectionFormInput {
  const key = form.apiKey.trim();
  const apiKey: ApiKeyAction | undefined = key
    ? { action: 'set', value: key }
    : existing
      ? { action: 'keep' }
      : undefined;
  return {
    name: form.name.trim() || '未命名连接',
    protocol: form.protocol,
    // Gemini 使用固定官方地址；显式传回，避免从 OpenAI 兼容切换协议时保留旧端点。
    baseUrl: form.protocol === 'gemini' ? GEMINI_BASE_URL : form.baseUrl.trim(),
    model: form.model.trim(),
    apiKey
  };
}

function formTarget(form: FormState, existing: ModelConnectionView | null): ConnectionTarget {
  return {
    kind: 'draft',
    baseId: existing?.id,
    input: formInput(form, existing)
  };
}

interface ModelRowProps {
  connection: ModelConnectionView;
  active: boolean;
  busy: boolean;
  confirmingDelete: boolean;
  onSelect: () => void;
  onTest: () => void;
  onEdit: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
}

const ModelRow = ({
  connection,
  active,
  busy,
  confirmingDelete,
  onSelect,
  onTest,
  onEdit,
  onAskDelete,
  onCancelDelete,
  onDelete
}: ModelRowProps) => {
  const status = connectionStatus(connection);
  return (
    <article className={`ct-model-row ${active ? 'is-active' : ''}`}>
      <label className="ct-connection-select">
        <input
          type="radio"
          name="active-model-connection"
          checked={active}
          onChange={onSelect}
          aria-label={`选择 ${connection.name} 作为当前连接`}
        />
        <span className="ct-model-avatar" aria-hidden="true">
          {initial(connection.name)}
        </span>
      </label>

      <div className="ct-model-copy">
        <div className="ct-model-title">
          <strong>{connection.name}</strong>
          <span className="ct-soft-pill">{PROTOCOL_LABEL[connection.protocol]}</span>
          {active && (
            <span className="ct-status-pill is-ok">
              <span className="ct-status-dot" aria-hidden="true" />
              当前连接
            </span>
          )}
          <span className={`ct-status-pill ${status.className}`}>
            <span className={`ct-status-dot ${busy ? 'is-spinning' : ''}`} aria-hidden="true" />
            {busy ? '测试 / 拉取中' : status.label}
          </span>
        </div>
        <div className="ct-model-meta">
          <span className="ct-model-id">{connection.model || '尚未选择模型'}</span>
          <span className="ct-model-endpoint" title={connection.baseUrl}>
            {connection.baseUrl}
          </span>
        </div>
        <div className="ct-model-keyline">
          <span className={`ct-key-state ${connection.hasApiKey ? 'is-ok' : 'is-warn'}`}>
            <CreatorIcon name={connection.hasApiKey ? 'check' : 'close'} size={12} />
            {connection.hasApiKey ? 'Key 已配置' : 'Key 未配置'}
          </span>
          {connection.apiKeyHint && <span className="ct-key-hint">{connection.apiKeyHint}</span>}
          <span className="ct-key-storage">{KEY_STORAGE_LABEL[connection.keyStorage]}</span>
          {connection.keyError === 'decrypt-failed' && (
            <span className="ct-key-error">已保存的 Key 无法解密，请重新输入。</span>
          )}
        </div>
        {connection.lastTest && (
          <p className={`ct-model-test-result ${connection.lastTest.ok ? 'is-ok' : 'is-err'}`}>
            {connection.lastTest.ok
              ? `最近测试：${connection.lastTest.latencyMs ?? '—'} ms · ${connection.lastTest.model}`
              : `最近测试：${connection.lastTest.message}`}
          </p>
        )}
      </div>

      <div className="ct-model-actions">
        <button
          type="button"
          className="ct-btn ct-btn-soft ct-btn-sm"
          disabled={busy || !connection.hasApiKey}
          title={connection.hasApiKey ? '真实生成一次 16 token 文本' : '先填写并保存 Key'}
          onClick={onTest}
        >
          <CreatorIcon name="test" size={14} />
          {busy ? '处理中…' : '测试连接'}
        </button>
        <button type="button" className="ct-btn ct-btn-ghost ct-btn-sm" onClick={onEdit}>
          编辑
        </button>
        {confirmingDelete ? (
          <span className="ct-delete-confirm">
            <button type="button" className="ct-text-btn is-danger" onClick={onDelete}>
              确认删除
            </button>
            <button type="button" className="ct-text-btn" onClick={onCancelDelete}>
              取消
            </button>
          </span>
        ) : (
          <button type="button" className="ct-text-btn" onClick={onAskDelete}>
            删除
          </button>
        )}
      </div>
    </article>
  );
};

export const ModelsModule = ({
  settings,
  pendingAction,
  onSetMode,
  onSelectConnection,
  onCreateConnection,
  onUpdateConnection,
  onDeleteConnection,
  onListRemoteModels,
  onTestConnection
}: ModelsModuleProps) => {
  const [form, setForm] = useState<FormState | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const editingConnection = form?.id
    ? settings.connections.find((connection) => connection.id === form.id) ?? null
    : null;
  const formModels: ModelEntry[] = editingConnection?.models ?? [];
  const endpointChanged = Boolean(
    form &&
      editingConnection &&
      (form.protocol !== editingConnection.protocol ||
        normalizeEndpoint(form.baseUrl) !== normalizeEndpoint(editingConnection.baseUrl))
  );
  const testBusy =
    pendingAction?.kind === 'test' &&
    (pendingAction.connectionId === null || pendingAction.connectionId === form?.id);
  const listBusy =
    pendingAction?.kind === 'list-models' &&
    (pendingAction.connectionId === null || pendingAction.connectionId === form?.id);

  const configured = settings.connections.filter((connection) => connection.hasApiKey).length;
  const passing = settings.connections.filter((connection) => connection.lastTest?.ok).length;

  const patchForm = (patch: Partial<FormState>) => {
    setForm((previous) => (previous ? { ...previous, ...patch } : previous));
  };

  const openCreate = () => {
    setForm(createForm());
    setConfirmDeleteId(null);
  };

  const openEdit = (connection: ModelConnectionView) => {
    setForm(editForm(connection));
    setConfirmDeleteId(null);
  };

  const submitForm = () => {
    if (!form) return;
    if (!form.model.trim()) {
      patchForm({ message: '请先选择或手填一个模型名。' });
      return;
    }
    const input = formInput(form, editingConnection);
    if (form.mode === 'create') {
      onCreateConnection(input);
      setForm(null);
      return;
    }
    if (!form.id) return;
    onUpdateConnection(form.id, input);
    setForm((previous) =>
      previous
        ? {
            ...previous,
            apiKey: '',
            message: endpointChanged
              ? '已提交保存。端点已变更，原 Key 仍保留；请重新输入 Key 后再测试。'
              : '已提交保存。'
          }
        : previous
    );
  };

  const clearSavedKey = () => {
    if (!form?.id) return;
    onUpdateConnection(form.id, { apiKey: { action: 'clear' } });
    patchForm({ apiKey: '', message: '已请求清除保存的 Key。' });
  };

  return (
    <div className="ct-models">
      <div className="ct-models-heading">
        <div>
          <span className="ct-eyebrow">正式入口 · 模型配置</span>
          <h2>多连接、模型选择与真实测试</h2>
          <p>
            Key 只是本次表单输入字段，连接列表只显示是否已配置；测试和拉取模型只发回调，由主进程执行。
          </p>
        </div>
        <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={openCreate}>
          <CreatorIcon name="plus" size={14} />
          添加连接
        </button>
      </div>

      <div className="ct-mode-switch" role="group" aria-label="生成模式">
        <span className="ct-composer-label">生成模式</span>
        {MODE_META.map((mode) => (
          <button
            key={mode.id}
            type="button"
            className={settings.mode === mode.id ? 'is-active' : ''}
            aria-pressed={settings.mode === mode.id}
            title={mode.hint}
            onClick={() => onSetMode(mode.id)}
          >
            {mode.label}
          </button>
        ))}
      </div>

      <div className="ct-model-summary">
        <div className="ct-summary-tile is-ok">
          <span>连接总数</span>
          <strong>{settings.connections.length}</strong>
          <small>{configured} 个已配置 Key</small>
        </div>
        <div className="ct-summary-tile">
          <span>最近测试通过</span>
          <strong>{passing}</strong>
          <small>真实生成一次短文本</small>
        </div>
        <div className="ct-summary-tile is-muted">
          <span>当前连接</span>
          <strong>{settings.activeConnectionId ? '已选' : '未选'}</strong>
          <small>
            {settings.activeConnectionId
              ? settings.connections.find((item) => item.id === settings.activeConnectionId)?.name ??
                settings.activeConnectionId
              : '删除当前连接后不会自动改选'}
          </small>
        </div>
      </div>

      {settings.connections.length === 0 ? (
        <div className="ct-empty-panel">
          <span className="ct-empty-icon">
            <CreatorIcon name="models" size={28} />
          </span>
          <h3>还没有模型连接</h3>
          <p>先添加一个 OpenAI 兼容端点或 Gemini 连接。首个连接会自动成为当前连接。</p>
          <button type="button" className="ct-btn ct-btn-primary" onClick={openCreate}>
            <CreatorIcon name="plus" size={15} />
            添加连接
          </button>
        </div>
      ) : (
        <section className="ct-model-list" aria-label="模型连接列表">
          {settings.connections.map((connection) => (
            <ModelRow
              key={connection.id}
              connection={connection}
              active={settings.activeConnectionId === connection.id}
              busy={
                (pendingAction?.kind === 'test' || pendingAction?.kind === 'list-models') &&
                pendingAction.connectionId === connection.id
              }
              confirmingDelete={confirmDeleteId === connection.id}
              onSelect={() => onSelectConnection(connection.id)}
              onTest={() => onTestConnection({ kind: 'saved', id: connection.id })}
              onEdit={() => openEdit(connection)}
              onAskDelete={() => setConfirmDeleteId(connection.id)}
              onCancelDelete={() => setConfirmDeleteId(null)}
              onDelete={() => {
                onDeleteConnection(connection.id);
                setConfirmDeleteId(null);
                if (form?.id === connection.id) setForm(null);
              }}
            />
          ))}
        </section>
      )}

      {form && (
        <section className="ct-model-form" aria-label={form.mode === 'create' ? '添加模型连接' : '编辑模型连接'}>
          <header className="ct-note-form-head">
            <div>
              <strong>{form.mode === 'create' ? '添加模型连接' : `编辑 ${form.name || '连接'}`}</strong>
              <span>Key 只用于本次保存，不会回填到列表；端点变更后请重新输入并测试。</span>
            </div>
            <button type="button" className="ct-icon-btn" aria-label="关闭连接表单" onClick={() => setForm(null)}>
              <CreatorIcon name="close" size={15} />
            </button>
          </header>

          <div className="ct-form-grid">
            <label className="ct-field">
              <span className="ct-field-label">名称</span>
              <input
                className="ct-input"
                value={form.name}
                placeholder="例如：DeepSeek 主力"
                onChange={(event) => patchForm({ name: event.target.value })}
              />
            </label>

            <label className="ct-field">
              <span className="ct-field-label">协议</span>
              <select
                className="ct-input"
                value={form.protocol}
                onChange={(event) => {
                  const protocol = event.target.value as ProviderProtocol;
                  patchForm({
                    protocol,
                    baseUrl:
                      protocol === 'gemini'
                        ? GEMINI_BASE_URL
                        : form.baseUrl === GEMINI_BASE_URL
                          ? ''
                          : form.baseUrl
                  });
                }}
              >
                <option value="openai-compatible">OpenAI 兼容</option>
                <option value="gemini">Gemini（固定官方地址）</option>
              </select>
            </label>
          </div>

          <label className="ct-field">
            <span className="ct-field-label">
              Base URL
              {form.protocol === 'gemini' && <span className="ct-char-count">固定，不可修改</span>}
            </span>
            <input
              className="ct-input"
              value={form.protocol === 'gemini' ? GEMINI_BASE_URL : form.baseUrl}
              disabled={form.protocol === 'gemini'}
              placeholder="https://api.example.com/v1"
              onChange={(event) => patchForm({ baseUrl: event.target.value })}
            />
            {endpointChanged && (
              <span className="ct-field-warning">
                已更换端点：原 Key 仍保留，但旧测试结果和远端模型会失效。请重新输入 Key 并测试。
              </span>
            )}
          </label>

          <div className="ct-form-grid">
            <label className="ct-field">
              <span className="ct-field-label">已拉取 / 已保存的模型</span>
              <select
                className="ct-input"
                value={form.model}
                onChange={(event) => patchForm({ model: event.target.value })}
              >
                <option value="">选择模型</option>
                {formModels.map((model) => (
                  <option key={`${model.source}-${model.id}`} value={model.id}>
                    {model.displayName || model.id}
                    {model.source === 'manual' ? '（手填）' : ''}
                  </option>
                ))}
                {form.model && !formModels.some((model) => model.id === form.model) && (
                  <option value={form.model}>{form.model}（当前值）</option>
                )}
              </select>
            </label>

            <label className="ct-field">
              <span className="ct-field-label">手填模型名</span>
              <span className="ct-key-row">
                <input
                  className="ct-input"
                  value={form.manualModel}
                  placeholder="例如：deepseek-chat"
                  onChange={(event) => patchForm({ manualModel: event.target.value })}
                />
                <button
                  type="button"
                  className="ct-btn ct-btn-soft ct-btn-sm"
                  disabled={!form.manualModel.trim()}
                  onClick={() => patchForm({ model: form.manualModel.trim(), manualModel: '' })}
                >
                  使用
                </button>
              </span>
            </label>
          </div>

          <div className="ct-inline-actions">
            <button
              type="button"
              className="ct-btn ct-btn-soft ct-btn-sm"
              disabled={listBusy || (!form.name.trim() && !form.baseUrl.trim())}
              onClick={() => onListRemoteModels(formTarget(form, editingConnection))}
            >
              <CreatorIcon name={listBusy ? 'test' : 'plus'} size={14} />
              {listBusy ? '拉取中…' : '拉取模型列表'}
            </button>
            <span className="ct-inline-muted">拉取失败不会阻断手填。</span>
          </div>

          <label className="ct-field">
            <span className="ct-field-label">
              API Key（仅本次输入）
              {editingConnection?.apiKeyHint && (
                <span className="ct-char-count">已配置 {editingConnection.apiKeyHint}</span>
              )}
            </span>
            <span className="ct-key-row">
              <input
                className="ct-input"
                type="password"
                autoComplete="new-password"
                value={form.apiKey}
                placeholder={
                  editingConnection?.hasApiKey
                    ? '已配置，留空保持原 Key'
                    : '输入本次使用的 API Key'
                }
                onChange={(event) => patchForm({ apiKey: event.target.value })}
              />
              {editingConnection?.hasApiKey && (
                <button type="button" className="ct-text-btn is-danger" onClick={clearSavedKey}>
                  清除已保存 Key
                </button>
              )}
            </span>
            <span className="ct-field-hint">
              {editingConnection
                ? KEY_STORAGE_LABEL[editingConnection.keyStorage]
                : '首个连接保存后会自动成为当前连接。'}
            </span>
          </label>

          {form.message && (
            <div className="ct-notice" role="status">
              <CreatorIcon name="sparkle" size={16} />
              <span>{form.message}</span>
            </div>
          )}

          <footer className="ct-note-form-foot">
            <button type="button" className="ct-btn ct-btn-ghost ct-btn-sm" onClick={() => setForm(null)}>
              取消
            </button>
            <button
              type="button"
              className="ct-btn ct-btn-soft ct-btn-sm"
              disabled={testBusy}
              onClick={() => onTestConnection(formTarget(form, editingConnection))}
            >
              <CreatorIcon name="test" size={14} />
              {testBusy ? '测试中…' : '测试当前表单'}
            </button>
            <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={submitForm}>
              <CreatorIcon name="check" size={14} />
              {form.mode === 'create' ? '保存连接' : '保存修改'}
            </button>
          </footer>
        </section>
      )}

      <div className="ct-notice">
        <CreatorIcon name="models" size={16} />
        <span>
          渲染进程只拿到 hasApiKey / apiKeyHint / keyStorage；明文 Key 只在保存时交给主进程加密。
          {settings.mode !== 'structured-local' && !settings.activeConnectionId
            ? ' 当前没有选中连接，生成会走主进程的回退规则。'
            : ''}
        </span>
      </div>
    </div>
  );
};
