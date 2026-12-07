import React, { useMemo, useRef, useState } from 'react';
import {
  createDefaultWechatMpStatus,
  WECHAT_MP_HOME_URL,
  type ImageAsset,
  type PlatformDraft,
  type ProjectDocument,
  type WechatMpAuthStatusView,
  type WechatMpStage
} from '../../shared/types';

interface WechatMpCardProps {
  project: ProjectDocument | null;
  authStatus: WechatMpAuthStatusView | null;
  onShowToast: (message: string) => void;
}

const STAGE_LABEL: Record<WechatMpStage, string> = {
  idle: '待配置',
  configured: '已配置 · 待保存',
  permission_missing: '缺少草稿权限',
  save_requested: '正在存入草稿箱…',
  saved_pending_verify: '已存草稿 · 待核对',
  saved_verified: '已核对',
  failed: '保存失败'
};

function stageTone(stage: WechatMpStage): 'is-ok' | 'is-warn' | 'is-err' | 'is-muted' {
  if (stage === 'saved_verified') return 'is-ok';
  if (stage === 'permission_missing' || stage === 'saved_pending_verify') return 'is-warn';
  if (stage === 'failed') return 'is-err';
  return 'is-muted';
}

export const WechatMpCard: React.FC<WechatMpCardProps> = ({ project, authStatus, onShowToast }) => {
  const [showConfig, setShowConfig] = useState(false);
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [readbackHint, setReadbackHint] = useState<string | null>(null);
  const [readbackHintTone, setReadbackHintTone] = useState<'is-ok' | 'is-warn'>('is-ok');

  const dialogTitleId = useRef(`wxmp-confirm-${Math.random().toString(36).slice(2)}`).current;
  const baseUrlFieldId = useRef(`wxmp-baseurl-${Math.random().toString(36).slice(2)}`).current;
  const tokenFieldId = useRef(`wxmp-token-${Math.random().toString(36).slice(2)}`).current;
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);

  const draft: PlatformDraft | null = project?.drafts['wechat-mp'] ?? null;
  const mpStatus = project?.status.wechatMp ?? createDefaultWechatMpStatus();
  const images: ImageAsset[] = project?.material.images ?? [];
  const selectedCover = draft?.coverAssetId
    ? images.find((img) => img.id === draft.coverAssetId) ?? null
    : null;
  const selectedBodyImages = useMemo(
    () => (draft?.imageIds ?? [])
      .map((id) => images.find((img) => img.id === id))
      .filter((img): img is ImageAsset => Boolean(img)),
    [draft?.imageIds, images]
  );

  const bodyLength = draft ? Array.from(draft.body ?? '').length : 0;
  const canSaveOnline = Boolean(authStatus?.configured && authStatus?.authorized);
  const canSubmit = Boolean(canSaveOnline && draft?.title?.trim() && draft?.coverAssetId);

  const updateCoverBinding = async (coverAssetId: string | null) => {
    if (!project || !draft) return;
    const nextDraft: PlatformDraft = { ...draft, coverAssetId, updatedAt: new Date().toISOString() };
    const nextProject: ProjectDocument = {
      ...project,
      drafts: { ...project.drafts, 'wechat-mp': nextDraft }
    };
    const res = await window.gaoChuangApi.saveProject(nextProject);
    if (!res.ok) onShowToast(res.error || '保存公众号封面绑定失败');
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save-config');
    try {
      const res = await window.gaoChuangApi.saveWechatMpConfig({
        baseUrl: baseUrlInput.trim(),
        accessToken: tokenInput.trim()
      });
      if (res.ok) {
        setTokenInput('');
        setShowConfig(false);
        onShowToast('已保存草稿桥接配置（访问令牌经系统安全存储加密）。');
      } else {
        onShowToast(res.error || '保存桥接配置失败');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    setBusy('disconnect');
    try {
      await window.gaoChuangApi.disconnectWechatMp();
      setReadbackHint(null);
      onShowToast('已清除本机桥接配置，本地稿件仍保留。');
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
    if (!draft.title.trim()) {
      onShowToast('请先填写公众号标题');
      return;
    }
    if (!draft.coverAssetId) {
      onShowToast('请先在卡片中选择封面图');
      return;
    }

    setBusy('save-draft');
    setReadbackHint(null);
    setReadbackHintTone('is-ok');
    try {
      const res = await window.gaoChuangApi.wechatMpSaveDraft({
        ...(mpStatus.mediaId ? { mediaId: mpStatus.mediaId } : {}),
        title: draft.title,
        body: draft.body ?? '',
        bodyImageIds: draft.imageIds ?? [],
        coverAssetId: draft.coverAssetId
      });
      if (res.warning) {
        setReadbackHint(res.message || res.warning);
        setReadbackHintTone('is-warn');
      } else if (res.stage === 'saved_verified') {
        setReadbackHint(
          `读回核对通过：草稿 ID ${res.mediaId ?? '—'}，封面素材 ID ${res.coverMediaId ?? '—'}。发布请由作者本人到官方后台操作。`
        );
        setReadbackHintTone('is-ok');
      } else if (res.pendingVerification) {
        setReadbackHint(
          `已保留已知草稿 ID ${res.mediaId ?? mpStatus.mediaId ?? '未知'}，当前标记为待核对。请先到公众号草稿箱核对，确认前不要重复新建。`
        );
        setReadbackHintTone('is-warn');
      } else {
        setReadbackHint(res.message);
        setReadbackHintTone('is-warn');
      }
      onShowToast(res.message || '已请求存入公众号草稿箱。');
    } finally {
      setBusy(null);
    }
  };

  const stage = mpStatus.stage;
  const badgeText = STAGE_LABEL[stage] ?? '待确认';
  const tone = stageTone(stage);

  return (
    <div
      className="wxmp-card"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <header className="wxmp-card-header">
        <div className="wxmp-card-brand">
          <span className="wxmp-card-logo" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 36 36" fill="none">
              <ellipse cx="14" cy="14" rx="9" ry="7" fill="#2aae67" />
              <circle cx="11" cy="13" r="1.2" fill="#ffffff" />
              <circle cx="16.5" cy="13" r="1.2" fill="#ffffff" />
              <ellipse cx="24" cy="23" rx="7" ry="5.5" fill="#4cc97f" />
              <circle cx="22" cy="22.5" r="1" fill="#ffffff" />
              <circle cx="26" cy="22.5" r="1" fill="#ffffff" />
            </svg>
          </span>
          <div>
            <h3>公众号图文卡</h3>
            <span className="wxmp-card-sub">桥接服务存草稿 · 同稿更新 · 读回核对</span>
          </div>
        </div>
        <span className={`wxmp-stage-pill ${tone}`}>{badgeText}</span>
      </header>

      <div className="wxmp-card-scroll">
        <section className="wxmp-section" aria-label="图文草稿摘要">
          <div className="wxmp-section-head">
            <h4>图文草稿摘要</h4>
            <span className="wxmp-privacy-lock">只填不发</span>
          </div>
          <dl className="wxmp-summary-grid">
            <dt>标题</dt>
            <dd>{draft?.title?.trim() || '（尚未在左侧编辑栏填写标题）'}</dd>
            <dt>正文字数</dt>
            <dd>{bodyLength} 字 · {(draft?.topics ?? []).length} 话题</dd>
            <dt>正文图</dt>
            <dd>{selectedBodyImages.length} 张{selectedBodyImages.length > 0 ? `：${selectedBodyImages.map((img) => img.name).join('、')}` : '（可在左侧素材绑定中选择）'}</dd>
            <dt>封面</dt>
            <dd>{selectedCover ? selectedCover.name : '未绑定封面图（必须选择）'}</dd>
            <dt>草稿 ID</dt>
            <dd>{mpStatus.mediaId || '尚未创建'}</dd>
            <dt>封面素材 ID</dt>
            <dd>{mpStatus.coverMediaId || '尚未上传'}</dd>
          </dl>

          <label className="wxmp-select-field">
            <span>封面图</span>
            <select
              value={draft?.coverAssetId ?? ''}
              onChange={(e) => void updateCoverBinding(e.target.value || null)}
            >
              <option value="">选择封面图…</option>
              {images.map((img) => (
                <option key={img.id} value={img.id}>
                  {img.name}
                </option>
              ))}
            </select>
          </label>

          {selectedCover?.previewDataUrl && (
            <div className="wxmp-cover-box">
              <img src={selectedCover.previewDataUrl} alt="封面预览" />
            </div>
          )}
        </section>

        <section className="wxmp-section" aria-label="草稿桥接配置">
          <div className="wxmp-section-head">
            <h4>草稿桥接配置</h4>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              onClick={() => setShowConfig((v) => !v)}
            >
              {showConfig ? '收起配置' : authStatus?.configured ? '修改配置' : '配置桥接'}
            </button>
          </div>

          <div className="wxmp-channel-row">
            <div className="wxmp-channel-info">
              <strong>
                {authStatus?.configured
                  ? `已连接桥接服务：${authStatus.baseUrl || authStatus.label || '—'}`
                  : '尚未配置草稿桥接服务'}
              </strong>
              <span className="wxmp-muted">
                {authStatus?.notice ||
                  (authStatus?.persistent
                    ? '桥接令牌经 safeStorage 加密保存；AppID / AppSecret 只在桥接服务运行环境。'
                    : '当前系统未启用安全存储，桥接令牌仅保留本次会话。')}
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
                  断开
                </button>
              </div>
            )}
          </div>

          {authStatus?.lastError && (
            <div className="wxmp-inline-alert is-warn" role="status">
              {authStatus.lastError}
            </div>
          )}

          {showConfig && (
            <form className="wxmp-config-form" onSubmit={(e) => void handleSaveConfig(e)}>
              <div className="wxmp-form-field">
                <label htmlFor={baseUrlFieldId}>桥接服务地址 *</label>
                <input
                  id={baseUrlFieldId}
                  name="baseUrl"
                  type="url"
                  value={baseUrlInput}
                  placeholder={authStatus?.baseUrl || 'http://127.0.0.1:8788'}
                  autoComplete="off"
                  spellCheck={false}
                  required
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                />
                <span className="wxmp-muted">远程地址必须 HTTPS；本机回环地址可用 HTTP。</span>
              </div>
              <div className="wxmp-form-field">
                <label htmlFor={tokenFieldId}>桥接访问令牌（留空不覆盖）</label>
                <input
                  id={tokenFieldId}
                  name="accessToken"
                  type="password"
                  value={tokenInput}
                  placeholder={authStatus?.tokenPreview || '至少 16 位，与桥接服务环境变量一致'}
                  autoComplete="off"
                  onChange={(e) => setTokenInput(e.target.value)}
                />
                <span className="wxmp-muted">
                  AppID / AppSecret 由桥接服务提供；桌面端只保存桥接令牌，绝不明文落盘。
                </span>
              </div>
              <div className="wxmp-inline-btns">
                <button type="submit" className="wxmp-btn wxmp-btn-primary" disabled={Boolean(busy)}>
                  保存桥接配置
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="wxmp-section" aria-label="存入草稿箱">
          <div className="wxmp-section-head">
            <h4>存入草稿箱</h4>
            <span className={`wxmp-perm-tag ${authStatus?.permissionEvidence === 'unverified' ? 'is-warn' : 'is-ok'}`}>
              权限证据：{authStatus?.permissionEvidence === 'unverified' ? '待核实' : '已核实'}
            </span>
          </div>

          {authStatus?.prerequisites && authStatus.prerequisites.length > 0 && (
            <ul className="wxmp-prereq-list">
              {authStatus.prerequisites.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}

          {!canSaveOnline && (
            <div className="wxmp-inline-alert is-muted" role="status">
              尚未连接草稿桥接服务：可继续在本机编辑与导出；联网存草稿需先配置服务地址与访问令牌。
            </div>
          )}

          {canSaveOnline && !draft?.coverAssetId && (
            <div className="wxmp-inline-alert is-warn" role="status">
              公众号草稿必须带封面：请先在上方选择一张封面图，正文图可选。
            </div>
          )}

          {mpStatus.pendingVerification && (
            <div className="wxmp-inline-alert is-warn" role="status">
              待核对：已知草稿 ID {mpStatus.mediaId || '未知'}，最近一次回读未通过或超时。请先到公众号草稿箱核对，确认前不要重复新建。
            </div>
          )}

          {readbackHint && (
            <div className={`wxmp-inline-alert ${readbackHintTone}`} role="status">
              {readbackHint}
            </div>
          )}

          {mpStatus.stage === 'saved_verified' && mpStatus.lastError && !readbackHint && (
            <div className="wxmp-inline-alert is-warn" role="status">
              {mpStatus.lastError}
            </div>
          )}

          {mpStatus.lastSummary && !readbackHint && !(mpStatus.stage === 'saved_verified' && mpStatus.lastError) && (
            <div className={`wxmp-inline-alert ${tone === 'is-muted' ? 'is-muted' : tone}`} role="status">
              {mpStatus.lastSummary}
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
                ? '正在存入草稿箱…'
                : mpStatus.mediaId
                  ? '更新同一公众号草稿'
                  : '存入公众号草稿箱'}
            </button>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              onClick={() => void window.gaoChuangApi.openWechatMpOfficialPage()}
            >
              打开公众号官方页
            </button>
          </div>
          <p className="wxmp-foot-note">
            稿窗只写入草稿箱并读回核对；发布动作请前往
            <a href={WECHAT_MP_HOME_URL} target="_blank" rel="noreferrer"> 官方后台 </a>
            由作者本人确认，绝不代发。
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
          {mpStatus.mediaId ? '确认更新同一公众号草稿' : '确认存入公众号草稿箱'}
        </h1>
        <p className="wxmp-dialog-lead">
          内容将写入公众号<strong>草稿箱</strong>，不会直接发布。请核对：
        </p>
        <dl className="wxmp-dialog-summary">
          <dt>标题</dt>
          <dd>{draft?.title?.trim() || '—'}</dd>
          <dt>正文字数</dt>
          <dd>{bodyLength} 字</dd>
          <dt>正文图</dt>
          <dd>{selectedBodyImages.length} 张</dd>
          <dt>封面</dt>
          <dd>{selectedCover ? selectedCover.name : '未选择'}</dd>
          <dt>草稿 ID</dt>
          <dd>{mpStatus.mediaId || '新建'}</dd>
          <dt>动作</dt>
          <dd><strong>仅存草稿 · 发布留给作者</strong></dd>
        </dl>
        <form method="dialog" className="wxmp-dialog-actions">
          <button type="submit" value="cancel" className="wxmp-btn wxmp-btn-ghost" autoFocus>
            取消
          </button>
          <button type="submit" value="confirm" className="wxmp-btn wxmp-btn-primary">
            {mpStatus.mediaId ? '确认更新草稿' : '确认存入草稿箱'}
          </button>
        </form>
      </dialog>
    </div>
  );
};
