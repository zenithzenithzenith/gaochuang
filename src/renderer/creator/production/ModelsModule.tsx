import { useEffect, useRef, useState } from 'react';
import { CreatorIcon } from '../Icon';
import { useUtilitySelectionRail } from '../../components/utility-motion';
import { GlassSelect } from '../../components/GlassSelect';
import { CollapsibleDrawer } from '../../components/CollapsibleDrawer';
import type {
  ApiKeyInput,
  ConnectionInput,
  ConnectionTarget,
  ConnectionTestSummary,
  ConnectionView,
  KeyStorage,
  ModelListEntry,
  ModelMode,
  ModelProtocol,
  ModelsModuleProps,
  VisionSupport
} from './types';
import './production.css';
import './models-theme.css';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const PROTOCOL_LABEL: Record<ModelProtocol, string> = {
  'openai-compatible': 'OpenAI 兼容',
  gemini: 'Gemini'
};

const MODE_META: Array<{
  id: ModelMode;
  label: string;
  hint: string;
}> = [
  { id: 'auto', label: '自动', hint: '优先外部模型；未配置或调用失败时提供本地示例' },
  { id: 'llm', label: '仅外部模型', hint: '失败直接报错，不改用本地生成' },
  { id: 'structured-local', label: '仅本地', hint: '仅用本地素材示例，不调用 AI' }
];

const KEY_STORAGE_LABEL: Record<KeyStorage, string> = {
  'safe-storage': '系统加密存储',
  'session-only': '仅本次进程内存，重启后需重新输入',
  none: '尚未保存 Key'
};

const KEY_STORAGE_SHORT: Record<KeyStorage, string> = {
  'safe-storage': '加密保存',
  'session-only': '仅本次有效',
  none: '未保存'
};

const VISION_LABEL: Record<VisionSupport, string> = {
  unknown: '视觉未知',
  yes: '支持图片',
  no: '仅文本'
};

interface FormState {
  mode: 'create' | 'edit';
  id: string | null;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  vision: VisionSupport;
  manualModel: string;
  apiKey: string;
  initialProtocol: ModelProtocol;
  initialBaseUrl: string;
  message: string;
}

function normalizeEndpoint(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function connectionStatus(connection: ConnectionView): {
  label: string;
  className: string;
} {
  if (connection.keyNeedsReentry) {
    return { label: 'Key 待重新输入', className: 'is-warn' };
  }
  if (connection.lastTest) {
    return connection.lastTest.ok
      ? { label: '测试通过', className: 'is-ok' }
      : { label: '连接失败', className: 'is-err' };
  }
  if (connection.hasApiKey) return { label: '已配置', className: 'is-muted' };
  return { label: '未配置', className: 'is-warn' };
}

function testSummary(summary: ConnectionTestSummary): string {
  if (summary.ok) {
    return `最近测试：通过 · ${summary.latencyMs} ms · ${summary.model}${
      summary.attempts > 1 ? ` · ${summary.attempts} 次尝试` : ''
    }`;
  }
  return `最近测试失败：${summary.error?.message ?? '未返回详细原因'}`;
}

function createForm(secretStorageAvailable: boolean): FormState {
  return {
    mode: 'create',
    id: null,
    name: '',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
    vision: 'unknown',
    manualModel: '',
    apiKey: '',
    initialProtocol: 'openai-compatible',
    initialBaseUrl: '',
    message: secretStorageAvailable
      ? ''
      : '系统安全存储不可用，本次保存的 Key 只会留在进程内存中。'
  };
}

function editForm(connection: ConnectionView): FormState {
  return {
    mode: 'edit',
    id: connection.id,
    name: connection.name,
    protocol: connection.protocol,
    baseUrl: connection.protocol === 'gemini' ? GEMINI_BASE_URL : connection.baseUrl,
    model: connection.model,
    vision: connection.vision,
    manualModel: '',
    apiKey: '',
    initialProtocol: connection.protocol,
    initialBaseUrl: connection.baseUrl,
    message: ''
  };
}

function formInput(form: FormState, existing: ConnectionView | null): ConnectionInput {
  const key = form.apiKey.trim();
  const apiKey: ApiKeyInput = key
    ? { action: 'set', value: key }
    : existing
      ? { action: 'keep' }
      : { action: 'clear' };
  return {
    name: form.name.trim() || '未命名连接',
    protocol: form.protocol,
    // Gemini 使用固定官方地址；显式传回，避免从 OpenAI 兼容切换协议时保留旧端点。
    baseUrl: form.protocol === 'gemini' ? GEMINI_BASE_URL : form.baseUrl.trim(),
    model: form.manualModel.trim() || form.model.trim(),
    vision: form.vision,
    apiKey
  };
}

function formTarget(form: FormState, existing: ConnectionView | null): ConnectionTarget {
  return {
    kind: 'draft',
    baseId: existing?.id,
    input: formInput(form, existing)
  };
}

interface ModelRowProps {
  connection: ConnectionView;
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
  const testDisabled = busy || !connection.hasApiKey || connection.keyNeedsReentry;
  const testHint = connection.keyNeedsReentry
    ? '已存 Key 不可用，请重新输入'
    : connection.hasApiKey
      ? '真实生成一次短文本'
      : '先填写并保存 Key';

  return (
    <article className={`ct-model-row ${active ? 'is-active' : ''}`}>
      <div className="ct-model-row-head">
        <label className="ct-model-radio" title="设为当前连接">
          <input
            type="radio"
            name="active-model-connection"
            checked={active}
            onChange={onSelect}
            aria-label={`选择 ${connection.name} 作为当前连接`}
          />
          <span className="ct-model-dot" aria-hidden="true" />
        </label>
        <strong className="ct-model-name" title={connection.name}>
          {connection.name}
        </strong>
        <span className="ct-soft-pill">{PROTOCOL_LABEL[connection.protocol]}</span>
        {active && (
          <span className="ct-status-pill is-ok">
            <span className="ct-status-dot" aria-hidden="true" />
            当前
          </span>
        )}
        <span className={`ct-status-pill ${status.className}`}>
          <span className={`ct-status-dot ${busy ? 'is-spinning' : ''}`} aria-hidden="true" />
          {busy ? '测试 / 发现中' : status.label}
        </span>
      </div>

      <div className="ct-model-row-body">
        <span className="ct-model-id" title={connection.model || '尚未选择模型'}>
          {connection.model || '未选模型'}
        </span>
        <span className="ct-model-endpoint" title={connection.baseUrl}>
          {connection.baseUrl}
        </span>
        <span className="ct-model-facts">
          <span
            className={`ct-key-state ${
              connection.keyNeedsReentry ? 'is-warn' : connection.hasApiKey ? 'is-ok' : 'is-warn'
            }`}
            title={KEY_STORAGE_LABEL[connection.keyStorage]}
          >
            <CreatorIcon
              name={connection.hasApiKey && !connection.keyNeedsReentry ? 'check' : 'close'}
              size={12}
            />
            {connection.keyNeedsReentry
              ? '需重输 Key'
              : connection.hasApiKey
                ? `Key · ${KEY_STORAGE_SHORT[connection.keyStorage]}`
                : 'Key 未配置'}
          </span>
          <span className="ct-model-vision">{VISION_LABEL[connection.vision]}</span>
        </span>
      </div>

      <div className="ct-model-row-foot">
        {connection.lastTest ? (
          <p
            className={`ct-model-test-result ${connection.lastTest.ok ? 'is-ok' : 'is-err'}`}
            title={testSummary(connection.lastTest)}
          >
            {testSummary(connection.lastTest)}
          </p>
        ) : (
          <p className="ct-model-test-result">尚未测试</p>
        )}

        <div className="ct-model-actions">
          <button
            type="button"
            className="ct-btn ct-btn-soft ct-btn-sm"
            disabled={testDisabled}
            title={testHint}
            onClick={onTest}
          >
            <CreatorIcon name="test" size={13} />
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
  onDiscoverModels,
  onTestConnection
}: ModelsModuleProps) => {
  const [form, setForm] = useState<FormState | null>(null);
  const formPanelRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const focusedFormKey = form ? (form.id ?? 'create') : null;
  useEffect(() => {
    if (!focusedFormKey) return;
    formPanelRef.current?.scrollIntoView({ block: 'start' });
    nameRef.current?.focus({ preventScroll: true });
  }, [focusedFormKey]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const editingConnection = form?.id
    ? settings.connections.find((connection) => connection.id === form.id) ?? null
    : null;
  const [discovered, setDiscovered] = useState<{ endpoint: string; models: string[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const draftEndpoint = form ? `${form.protocol}\n${normalizeEndpoint(form.baseUrl)}` : '';
  const draftModels = discovered?.endpoint === draftEndpoint ? discovered.models : [];
  const existingModels = editingConnection?.models ?? [];
  const formModels: ModelListEntry[] = [
    ...existingModels,
    ...draftModels.filter((id) => !existingModels.some((item) => item.id === id))
      .map((id): ModelListEntry => ({ id, source: 'discovered' }))
  ];
  const modelName = form?.manualModel.trim() || form?.model.trim() || '';
  const endpointChanged = Boolean(
    form &&
      editingConnection &&
      (form.protocol !== editingConnection.protocol ||
        normalizeEndpoint(form.baseUrl) !== normalizeEndpoint(editingConnection.baseUrl))
  );
  const keyNeedsReentry = Boolean(
    editingConnection?.keyNeedsReentry || (endpointChanged && editingConnection?.hasApiKey)
  );
  const hasUsableKey = Boolean(form?.apiKey.trim() || (editingConnection?.hasApiKey && !keyNeedsReentry));
  const testBusy =
    pendingAction?.kind === 'test' &&
    (pendingAction.connectionId === null || pendingAction.connectionId === form?.id);
  const discoverBusy =
    pendingAction?.kind === 'discover' &&
    (pendingAction.connectionId === null || pendingAction.connectionId === form?.id);

  const configured = settings.connections.filter((connection) => connection.hasApiKey).length;
  const passing = settings.connections.filter((connection) => connection.lastTest?.ok).length;
  const reentryCount = settings.connections.filter((connection) => connection.keyNeedsReentry).length;
  const activeConnection =
    settings.connections.find((connection) => connection.id === settings.activeConnectionId) ?? null;

  const patchForm = (patch: Partial<FormState>) => {
    setForm((previous) => (previous ? { ...previous, ...patch } : previous));
  };

  const openCreate = () => {
    setDiscovered(null);
    setForm(createForm(settings.secretStorageAvailable));
    setConfirmDeleteId(null);
  };

  const openEdit = (connection: ConnectionView) => {
    setDiscovered(null);
    setForm(editForm(connection));
    setConfirmDeleteId(null);
  };

  const submitForm = async () => {
    if (!form || saving) return;
    if (!modelName) {
      patchForm({ message: '请先选择、发现或手填一个模型名。' });
      return;
    }
    const input = formInput(form, editingConnection);
    setSaving(true);
    try {
      const result = await (form.id ? onUpdateConnection(form.id, input) : onCreateConnection(input));
      if (result && !result.ok) {
        setForm((previous) => previous === form ? { ...previous, message: result.message } : previous);
        return;
      }
      setForm((previous) => previous !== form ? previous : form.id
        ? { ...form, model: input.model, manualModel: '', apiKey: '', message: result?.notice ?? '已保存修改。' }
        : null);
    } catch {
      setForm((previous) => previous === form ? { ...previous, message: '保存失败，输入未清除，请重试。' } : previous);
    } finally {
      setSaving(false);
    }
  };

  const testForm = async () => {
    if (!form) return;
    if (!modelName) {
      patchForm({ message: '测试前请先选择或手填模型名。' });
      return;
    }
    if (!hasUsableKey) {
      patchForm({
        message: keyNeedsReentry
          ? '已存 Key 不可用，请重新输入。'
          : '测试前请先填写 API Key。'
      });
      return;
    }
    try {
      const result = await onTestConnection(formTarget(form, editingConnection));
      if (result) setForm((previous) => previous === form
        ? { ...previous, message: result.ok ? `连接通过（${result.latencyMs} ms），表单尚未保存。` : result.error?.message ?? '连接测试失败。' }
        : previous);
    } catch {
      setForm((previous) => previous === form ? { ...previous, message: '连接测试未完成，请重试。' } : previous);
    }
  };

  const discoverForm = async () => {
    if (!form) return;
    if (!form.baseUrl.trim()) {
      patchForm({ message: '发现模型前请先填写 Base URL。' });
      return;
    }
    try {
      const result = await onDiscoverModels(formTarget(form, editingConnection));
      if (result?.ok) setDiscovered({ endpoint: draftEndpoint, models: result.models });
      if (result) setForm((previous) => previous === form
        ? { ...previous, message: result.ok ? `发现 ${result.models.length} 个模型，可在列表选择。` : result.error?.message ?? '未能获取模型列表，可手填模型名。' }
        : previous);
    } catch {
      setForm((previous) => previous === form ? { ...previous, message: '未能获取模型列表，可手填模型名。' } : previous);
    }
  };

  const clearSavedKey = () => {
    if (!form?.id) return;
    onUpdateConnection(form.id, {
      ...formInput(form, editingConnection),
      apiKey: { action: 'clear' }
    });
    patchForm({ apiKey: '', message: '已请求清除保存的 Key。' });
  };

  const alerts: string[] = [];
  const { railRef, indicatorRef } = useUtilitySelectionRail(settings.mode, '[aria-pressed="true"]');
  if (!settings.persistent) alerts.push('设置尚未持久化，本次修改仅保存在内存中。');
  if (!settings.secretStorageAvailable) {
    alerts.push('系统安全存储不可用，Key 仅本次进程有效，重启后需重新输入。');
  }
  if (reentryCount > 0) alerts.push(`${reentryCount} 个连接的 Key 需重新输入后才能测试。`);
  if (settings.mode !== 'structured-local' && !settings.activeConnectionId) {
    alerts.push('未选中当前连接，生成将走主进程的回退规则。');
  }

  return (
    <div className="ct-models">
      <div className="ct-models-topbar">
        <div className="ct-mode-switch" ref={railRef} data-utility-selection="modes" role="group" aria-label="生成模式">
          <span className="utility-selection-indicator" ref={indicatorRef} aria-hidden="true" />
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
        <button type="button" className="ct-btn ct-btn-primary ct-topbar-add" onClick={openCreate}>
          <CreatorIcon name="plus" size={14} />
          添加连接
        </button>
      </div>

      <p className="ct-model-summary">
        <span>
          <strong>{settings.connections.length}</strong> 连接
        </span>
        <span aria-hidden="true">·</span>
        <span>
          <strong>{configured}</strong> 已配 Key
        </span>
        <span aria-hidden="true">·</span>
        <span>
          <strong>{passing}</strong> 测试通过
        </span>
        <span aria-hidden="true">·</span>
        <span>{activeConnection ? `当前 ${activeConnection.name}` : '未选当前连接'}</span>
      </p>

      {alerts.length > 0 && (
        <div className="ct-models-alerts">
          {alerts.map((alert) => (
            <div key={alert} className="ct-notice is-warn" role="status">
              <CreatorIcon name="test" size={14} />
              <span>{alert}</span>
            </div>
          ))}
        </div>
      )}

      <CollapsibleDrawer open={Boolean(form)}>
      {form && (
        <section
          ref={formPanelRef}
          className="ct-model-form"
          aria-label={form.mode === 'create' ? '添加模型连接' : '编辑模型连接'}
        >
          <header className="ct-model-form-head">
            <strong>{form.mode === 'create' ? '添加连接' : `编辑 ${form.name || '连接'}`}</strong>
            <button type="button" className="ct-icon-btn" aria-label="关闭连接表单" onClick={() => setForm(null)}>
              <CreatorIcon name="close" size={15} />
            </button>
          </header>

          <div className="ct-model-form-grid">
            <label className="ct-field">
              <span className="ct-field-label">名称</span>
              <input
                ref={nameRef}
                className="ct-input"
                value={form.name}
                placeholder="例如：DeepSeek 主力"
                onChange={(event) => patchForm({ name: event.target.value })}
              />
            </label>

            <label className="ct-field">
              <span className="ct-field-label">协议</span>
              <GlassSelect
                ariaLabel="模型接口协议"
                value={form.protocol}
                options={[
                  { value: 'openai-compatible', label: 'OpenAI 兼容' },
                  { value: 'gemini', label: 'Gemini' }
                ]}
                onChange={(nextValue) => {
                  const protocol = nextValue as ModelProtocol;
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
              />
            </label>

            <label className="ct-field ct-field-full">
              <span className="ct-field-label">
                Base URL
                {form.protocol === 'gemini' && <span className="ct-char-count">Gemini 固定地址</span>}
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
                  端点已变更：旧 Key 不再适用，请重新输入 Key 并测试。
                </span>
              )}
            </label>

            <label className="ct-field">
              <span className="ct-field-label">
                模型
                <span className="ct-char-count">{formModels.length} 个</span>
              </span>
              <GlassSelect
                ariaLabel="模型选择"
                searchable={formModels.length >= 6}
                searchPlaceholder="搜索模型名…"
                value={form.model}
                options={[
                  { value: '', label: '选择模型' },
                  ...formModels.map((model) => ({
                    value: model.id,
                    label: model.id,
                    badge: model.source === 'manual' ? '手填' : undefined
                  })),
                  ...(form.model && !formModels.some((model) => model.id === form.model)
                    ? [{ value: form.model, label: form.model, badge: '当前值' }]
                    : [])
                ]}
                onChange={(nextValue) => patchForm({ model: nextValue, manualModel: '' })}
              />
            </label>

            <label className="ct-field">
              <span className="ct-field-label">手填模型名</span>
              <span className="ct-key-row">
                <input
                  className="ct-input"
                  value={form.manualModel}
                  placeholder="deepseek-chat"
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

            <label className="ct-field">
              <span className="ct-field-label">视觉能力</span>
              <GlassSelect
                ariaLabel="视觉能力"
                title="未知时按纯文本处理"
                value={form.vision}
                options={[
                  { value: 'unknown', label: VISION_LABEL.unknown },
                  { value: 'yes', label: VISION_LABEL.yes },
                  { value: 'no', label: VISION_LABEL.no }
                ]}
                onChange={(nextValue) => patchForm({ vision: nextValue as VisionSupport })}
              />
            </label>

            <div className="ct-field ct-field-action">
              <button
                type="button"
                className="ct-btn ct-btn-soft ct-btn-sm"
                disabled={discoverBusy || !form.baseUrl.trim()}
                title={form.baseUrl.trim() ? '从端点拉取可用模型；失败不影响手填' : '先填写 Base URL'}
                onClick={discoverForm}
              >
                <CreatorIcon name={discoverBusy ? 'test' : 'plus'} size={14} />
                {discoverBusy ? '发现中…' : '发现模型'}
              </button>
            </div>
          </div>

          <label className="ct-field">
            <span className="ct-field-label">
              API Key
              {editingConnection?.hasApiKey && (
                <span className="ct-char-count">{KEY_STORAGE_SHORT[editingConnection.keyStorage]}</span>
              )}
            </span>
            <span className="ct-key-row">
              <input
                className="ct-input"
                type="password"
                autoComplete="new-password"
                value={form.apiKey}
                title="Key 只用于本次保存，不会回填到列表"
                placeholder={
                  keyNeedsReentry
                    ? '重新输入 Key'
                    : editingConnection?.hasApiKey
                      ? '已保存 API Key，留空保留'
                      : settings.secretStorageAvailable
                        ? '输入 API Key'
                        : '仅本次进程有效'
                }
                onChange={(event) => patchForm({ apiKey: event.target.value })}
              />
              {editingConnection?.hasApiKey && (
                <button type="button" className="ct-text-btn is-danger" onClick={clearSavedKey}>
                  清除
                </button>
              )}
            </span>
            {keyNeedsReentry && !endpointChanged && (
              <span className="ct-field-warning">无法使用旧密钥，请重新输入并保存。</span>
            )}
          </label>

          {form.message && (
            <div className="ct-notice" role="status">
              <CreatorIcon name="sparkle" size={14} />
              <span>{form.message}</span>
            </div>
          )}

          <footer className="ct-model-form-foot">
            <button type="button" className="ct-btn ct-btn-ghost ct-btn-sm" onClick={() => setForm(null)}>
              取消
            </button>
            <button
              type="button"
              className="ct-btn ct-btn-soft ct-btn-sm"
              disabled={saving || testBusy || discoverBusy || !hasUsableKey || !modelName}
              title={
                !modelName
                  ? '先选择或手填模型'
                  : hasUsableKey
                    ? '只发测试请求，不保存'
                    : '先输入可用的 API Key'
              }
              onClick={testForm}
            >
              <CreatorIcon name="test" size={14} />
              {testBusy ? '测试中…' : '测试'}
            </button>
            <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" disabled={saving || testBusy || discoverBusy} onClick={submitForm}>
              <CreatorIcon name="check" size={14} />
              {saving ? '保存中…' : form.mode === 'create' ? '保存连接' : '保存修改'}
            </button>
          </footer>
        </section>
      )}
      </CollapsibleDrawer>
      {settings.connections.length === 0 ? (!form && (
        <div className="ct-empty-panel">
          <span className="ct-empty-icon">
            <CreatorIcon name="models" size={28} />
          </span>
          <h3>还没有模型连接</h3>
          <p>添加 OpenAI 兼容或 Gemini 连接，首个连接会自动启用。</p>
        </div>
      )) : (
        <section className="ct-model-list" aria-labelledby="ct-model-list-title">
          <h3 className="ct-model-list-title" id="ct-model-list-title">连接列表</h3>
          {settings.connections.map((connection) => (
            <ModelRow
              key={connection.id}
              connection={connection}
              active={settings.activeConnectionId === connection.id}
              busy={
                (pendingAction?.kind === 'test' || pendingAction?.kind === 'discover') &&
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

    </div>
  );
};
