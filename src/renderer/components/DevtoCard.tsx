import React, { useId, useMemo, useRef, useState } from 'react';
import {
  createDefaultDevtoStatus,
  DEVTO_DEFAULT_API_BASE,
  DEVTO_HOME_URL,
  normalizeDevtoTags,
  validateDevtoDraft,
  type DevtoAuthStatusView,
  type DevtoStage,
  type ImageAsset,
  type PlatformDraft,
  type ProjectDocument
} from '../../shared/types';

interface DevtoCardProps {
  project: ProjectDocument | null;
  authStatus: DevtoAuthStatusView | null;
  onShowToast: (message: string) => void;
}

const STAGE_LABEL: Record<DevtoStage, string> = {
  idle: '待配置',
  configured: '已配置 · 待存草稿',
  save_requested: '正在存未发布草稿…',
  saved_pending_verify: '已存草稿 · 待核对',
  saved_verified: '标题正文已核对（未发布）',
  failed: '保存失败'
};

function stageTone(stage: DevtoStage): 'is-ok' | 'is-warn' | 'is-err' | 'is-muted' {
  if (stage === 'saved_verified') return 'is-ok';
  if (stage === 'saved_pending_verify' || stage === 'save_requested') return 'is-warn';
  if (stage === 'failed') return 'is-err';
  return 'is-muted';
}

export const DevtoCard: React.FC<DevtoCardProps> = ({ project, authStatus, onShowToast }) => {
  const [showConfig, setShowConfig] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [readbackHint, setReadbackHint] = useState<string | null>(null);
  const [readbackHintTone, setReadbackHintTone] = useState<'is-ok' | 'is-warn'>('is-ok');

  const dialogTitleId = useId();
  const apiKeyFieldId = useId();
  const baseUrlFieldId = useId();
  const canonicalFieldId = useId();
  const coverUrlFieldId = useId();
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);

  const draft: PlatformDraft | null = project?.drafts.devto ?? null;
  const devtoStatus = project?.status.devto ?? createDefaultDevtoStatus();
  const images: ImageAsset[] = project?.material.images ?? [];
  const selectedLocalImages = useMemo(
    () =>
      (draft?.imageIds ?? [])
        .map((id) => images.find((img) => img.id === id))
        .filter((img): img is ImageAsset => Boolean(img)),
    [draft?.imageIds, images]
  );

  const validation = useMemo(
    () =>
      draft
        ? validateDevtoDraft(draft)
        : { valid: false, errors: ['尚未加载 DEV 草稿'], warnings: [], normalizedTags: [] },
    [draft]
  );
  const normalizedTags = useMemo(() => normalizeDevtoTags(draft?.topics), [draft?.topics]);
  const bodyLength = draft ? Array.from(draft.body ?? '').length : 0;
  const canSaveOnline = Boolean(authStatus?.configured && authStatus?.authorized);
  const canSubmit = Boolean(canSaveOnline && draft && validation.valid);

  const updateOptionalUrls = async (patch: Pick<Partial<PlatformDraft>, 'canonicalUrl' | 'coverImageUrl'>) => {
    if (!project || !draft) return;
    const nextDraft: PlatformDraft = {
      ...draft,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    const nextProject: ProjectDocument = {
      ...project,
      drafts: { ...project.drafts, devto: nextDraft }
    };
    const res = await window.gaoChuangApi.saveProject(nextProject);
    if (!res.ok) onShowToast(res.error || '保存 DEV 链接配置失败');
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save-config');
    try {
      const res = await window.gaoChuangApi.saveDevtoConfig({
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        ...(baseUrlInput.trim() ? { baseUrl: baseUrlInput.trim() } : {})
      });
      if (res.ok) {
        setApiKeyInput('');
        setShowConfig(false);
        onShowToast('已保存 DEV Community API 配置（API Key 经系统安全存储加密）。');
      } else {
        onShowToast(res.error || '保存 DEV API 配置失败');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    setBusy('disconnect');
    try {
      await window.gaoChuangApi.disconnectDevto();
      setReadbackHint(null);
      onShowToast('已清除本机 DEV API Key，本地稿件仍保留。');
    } finally {
      setBusy(null);
    }
  };

  const openSaveDialog = () => {
    if (busy) return;
    const dlg = confirmDialogRef.current;
    if (!dlg || dlg.open) return;
    dlg.returnValue = '';
    dlg.showModal();
  };

  const handleConfirmSave = async () => {
    const dlg = confirmDialogRef.current;
    if (!dlg) return;
    const choice = dlg.returnValue;
    dlg.returnValue = '';
    if (choice !== 'confirm' || !draft || busy) return;
    if (!validation.valid) {
      onShowToast(validation.errors[0] || '请先完善 DEV 草稿内容');
      return;
    }

    setBusy('save-draft');
    setReadbackHint(null);
    setReadbackHintTone('is-ok');
    try {
      const res = await window.gaoChuangApi.devtoSaveDraft({
        ...(devtoStatus.articleId ? { articleId: devtoStatus.articleId } : {}),
        title: draft.title,
        bodyMarkdown: draft.body ?? '',
        tags: normalizedTags,
        canonicalUrl: draft.canonicalUrl ?? null,
        coverImageUrl: draft.coverImageUrl ?? null,
        checkUnpublishedBeforeCreate: !devtoStatus.articleId && devtoStatus.pendingVerification
      });
      if (res.warning) {
        setReadbackHint(res.warning);
        setReadbackHintTone('is-warn');
      } else if (res.verified) {
        setReadbackHint(res.message);
        setReadbackHintTone('is-ok');
      } else {
        setReadbackHint(res.message);
        setReadbackHintTone('is-warn');
      }
      onShowToast(res.message);
    } finally {
      setBusy(null);
    }
  };

  const handleVerifyUnpublished = async () => {
    if (busy) return;
    setBusy('verify');
    try {
      const res = await window.gaoChuangApi.devtoVerifyDraft();
      setReadbackHint(res.message);
      setReadbackHintTone(res.verified ? 'is-ok' : 'is-warn');
      onShowToast(res.message);
    } finally {
      setBusy(null);
    }
  };

  const handleExportBundle = async () => {
    if (busy) return;
    setBusy('export');
    try {
      const res = await window.gaoChuangApi.devtoExportBundle();
      onShowToast(res.message);
      if (!res.ok) {
        setReadbackHint(res.message);
        setReadbackHintTone('is-warn');
      }
      if ((res.ok || res.status === 'partial') && res.bundleDir) {
        void window.gaoChuangApi.openPathInExplorer(res.bundleDir);
      }
    } finally {
      setBusy(null);
    }
  };

  const stage = devtoStatus.stage;
  const badgeText = STAGE_LABEL[stage] ?? '待确认';
  const tone = stageTone(stage);

  return (
    <div
      className="wxmp-card devto-card"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <header className="wxmp-card-header">
        <div className="wxmp-card-brand">
          <span className="wxmp-card-logo devto-logo-badge" aria-hidden="true">
            DEV
          </span>
          <div>
            <h3>DEV Community 图文卡</h3>
            <span className="wxmp-card-sub">Forem API v1 · 强制 published: false · 同 ID 更新</span>
          </div>
        </div>
        <span className={`wxmp-stage-pill ${tone}`}>{badgeText}</span>
      </header>

      <div className="wxmp-card-scroll">
        <section className="wxmp-section" aria-label="技术稿摘要">
          <div className="wxmp-section-head">
            <h4>English Markdown 草稿摘要</h4>
            <span className="wxmp-privacy-lock">published: false</span>
          </div>
          <dl className="wxmp-summary-grid">
            <dt>标题</dt>
            <dd>{draft?.title?.trim() || '（尚未在左侧编辑栏填写英文标题）'}</dd>
            <dt>正文</dt>
            <dd>{bodyLength} 字符 · Markdown</dd>
            <dt>Forem 标签</dt>
            <dd>
              {normalizedTags.length > 0
                ? normalizedTags.map((t) => `#${t}`).join(' ')
                : '未设置（最多 4 个小写字母/数字）'}
            </dd>
            <dt>草稿 ID</dt>
            <dd>{devtoStatus.articleId ? `#${devtoStatus.articleId}` : '尚未创建'}</dd>
            <dt>本地图片</dt>
            <dd>
              {selectedLocalImages.length > 0
                ? `${selectedLocalImages.length} 张（随发布包导出；在线稿请填 HTTPS 链接）`
                : '0 张'}
            </dd>
          </dl>

          <div className="wxmp-config-form" style={{ marginTop: 8 }}>
            <div className="wxmp-form-field">
              <label htmlFor={canonicalFieldId}>原文链接 canonical_url（可选，公开 https://）</label>
              <input
                id={canonicalFieldId}
                type="url"
                value={draft?.canonicalUrl ?? ''}
                placeholder="https://example.com/posts/release-notes"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => void updateOptionalUrls({ canonicalUrl: e.target.value || null })}
              />
            </div>
            <div className="wxmp-form-field">
              <label htmlFor={coverUrlFieldId}>封面图链接 main_image（可选，公开 https://）</label>
              <input
                id={coverUrlFieldId}
                type="url"
                value={draft?.coverImageUrl ?? ''}
                placeholder="https://cdn.example.com/images/cover.png"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => void updateOptionalUrls({ coverImageUrl: e.target.value || null })}
              />
            </div>
          </div>

          {!validation.valid && (
            <div className="wxmp-inline-alert is-warn" role="status">
              {validation.errors.join('；')}
            </div>
          )}
          {validation.warnings.length > 0 && (
            <div className="wxmp-inline-alert is-muted" role="status">
              {validation.warnings.join(' ')}
            </div>
          )}
        </section>

        <section className="wxmp-section" aria-label="DEV API Key 配置">
          <div className="wxmp-section-head">
            <h4>Forem / DEV API 配置</h4>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              onClick={() => {
                setBaseUrlInput(authStatus?.baseUrl || DEVTO_DEFAULT_API_BASE);
                setShowConfig((v) => !v);
              }}
            >
              {showConfig ? '收起配置' : authStatus?.configured ? '修改配置' : '配置 API Key'}
            </button>
          </div>

          <div className="wxmp-channel-row">
            <div className="wxmp-channel-info">
              <strong>
                {authStatus?.configured
                  ? `已连接 ${authStatus.baseUrl}${authStatus.username ? `（@${authStatus.username}）` : ''}`
                  : '尚未配置 DEV Community API Key'}
              </strong>
              <span className="wxmp-muted">
                {authStatus?.notice ||
                  (authStatus?.persistent
                    ? `API Key（${authStatus.apiKeyPreview || '****'}）经 safeStorage 加密保存，仅用于主进程直连 Forem 未发布草稿接口。`
                    : '未配置时可继续编辑英文 Markdown 并导出含本地图片的发布包。')}
              </span>
            </div>
            {authStatus?.configured && (
              <div className="wxmp-inline-btns">
                <button
                  type="button"
                  className="wxmp-btn wxmp-btn-ghost"
                  disabled={Boolean(busy)}
                  onClick={() => void handleDisconnect()}
                >
                  清除
                </button>
              </div>
            )}
          </div>

          {showConfig && (
            <form className="wxmp-config-form" onSubmit={(e) => void handleSaveConfig(e)}>
              <div className="wxmp-form-field">
                <label htmlFor={apiKeyFieldId}>DEV API Key（Settings → Extensions 生成）*</label>
                <input
                  id={apiKeyFieldId}
                  name="apiKey"
                  type="password"
                  value={apiKeyInput}
                  placeholder={authStatus?.apiKeyPreview || '粘贴 DEV API Key（留空保持原密钥）'}
                  autoComplete="off"
                  required={!authStatus?.hasApiKey}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                />
              </div>
              <div className="wxmp-form-field">
                <label htmlFor={baseUrlFieldId}>Forem 服务地址（默认 https://dev.to）</label>
                <input
                  id={baseUrlFieldId}
                  name="baseUrl"
                  type="url"
                  value={baseUrlInput}
                  placeholder={DEVTO_DEFAULT_API_BASE}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                />
                <span className="wxmp-muted">远程实例须使用 HTTPS；本机测试服务器允许 http://127.0.0.1。</span>
              </div>
              <div className="wxmp-inline-btns">
                <button type="submit" className="wxmp-btn wxmp-btn-primary" disabled={Boolean(busy)}>
                  保存 API 配置
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="wxmp-section" aria-label="未发布草稿交付">
          <div className="wxmp-section-head">
            <h4>未发布草稿交付</h4>
            <span className="wxmp-perm-tag is-ok">仅写入未发布稿</span>
          </div>

          {devtoStatus.pendingVerification && (
            <div className="wxmp-inline-alert is-warn" role="status">
              待核对：{devtoStatus.articleId ? `草稿 #${devtoStatus.articleId}` : '上次新建结果不确定'}。再次提交前将先核查当前账号未发布列表，避免重复建稿。
            </div>
          )}

          {readbackHint && (
            <div className={`wxmp-inline-alert ${readbackHintTone}`} role="status">
              {readbackHint}
            </div>
          )}

          {!readbackHint && devtoStatus.lastSummary && (
            <div className={`wxmp-inline-alert ${tone === 'is-muted' ? 'is-muted' : tone}`} role="status">
              {devtoStatus.lastSummary}
            </div>
          )}

          <div className="wxmp-upload-actions">
            <button
              type="button"
              className="wxmp-btn wxmp-btn-primary wxmp-btn-lg"
              disabled={Boolean(busy) || !canSubmit}
              onClick={openSaveDialog}
            >
              {busy === 'save-draft'
                ? '正在存入未发布草稿…'
                : devtoStatus.articleId
                  ? `更新同一 DEV 草稿 (#${devtoStatus.articleId})`
                  : '存入 DEV 未发布草稿'}
            </button>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              disabled={Boolean(busy) || !canSaveOnline || !devtoStatus.articleId}
              onClick={() => void handleVerifyUnpublished()}
            >
              {busy === 'verify' ? '核对中…' : '核对未发布列表'}
            </button>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              disabled={Boolean(busy)}
              onClick={() => void handleExportBundle()}
            >
              导出发布包
            </button>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              onClick={() => void window.gaoChuangApi.openDevtoOfficialPage()}
            >
              打开 DEV 控制台
            </button>
          </div>
          <p className="wxmp-foot-note">
            写入强制 <code>published: false</code>，更新前校验目标仍在未发布列表；公开发布请前往
            <a href={DEVTO_HOME_URL} target="_blank" rel="noreferrer"> DEV Dashboard </a>
            由作者本人手动确认。
          </p>
        </section>
      </div>

      <dialog
        ref={confirmDialogRef}
        className="wxmp-confirm-dialog"
        aria-labelledby={dialogTitleId}
        onClose={() => void handleConfirmSave()}
      >
        <h1 id={dialogTitleId} className="wxmp-dialog-title">
          {devtoStatus.articleId ? `确认更新 DEV 草稿 #${devtoStatus.articleId}` : '确认新建 DEV 未发布草稿'}
        </h1>
        <p className="wxmp-dialog-lead">
          内容将以 <strong>published: false</strong> 写入 DEV 未发布列表并回读核对，绝不公开发布：
        </p>
        <dl className="wxmp-dialog-summary">
          <dt>标题</dt>
          <dd>{draft?.title?.trim() || '—'}</dd>
          <dt>Markdown</dt>
          <dd>{bodyLength} 字符</dd>
          <dt>标签</dt>
          <dd>{normalizedTags.join(', ') || '无'}</dd>
          <dt>原文链接</dt>
          <dd>{draft?.canonicalUrl || '未填写'}</dd>
          <dt>草稿 ID</dt>
          <dd>{devtoStatus.articleId ? `#${devtoStatus.articleId}（同稿更新）` : '新建未发布稿'}</dd>
          <dt>发布状态</dt>
          <dd><strong>published: false · 仅草稿</strong></dd>
        </dl>
        <form method="dialog" className="wxmp-dialog-actions">
          <button type="submit" value="cancel" className="wxmp-btn wxmp-btn-ghost" autoFocus>
            取消
          </button>
          <button type="submit" value="confirm" className="wxmp-btn wxmp-btn-primary">
            {devtoStatus.articleId ? '确认更新未发布稿' : '确认创建未发布稿'}
          </button>
        </form>
      </dialog>
    </div>
  );
};
