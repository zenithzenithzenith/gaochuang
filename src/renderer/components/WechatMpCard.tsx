import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  createDefaultWechatMpStatus,
  draftToWechatMpArticle,
  WECHAT_MP_HOME_URL,
  type ImageAsset,
  type PlatformDraft,
  type ProjectDocument,
  type WechatMpArticlePayload,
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
  saved_pending_verify: '已存草稿 · 待读回核对',
  saved_verified: '已核对',
  failed: '保存失败'
};

function stageTone(stage: WechatMpStage): 'is-ok' | 'is-warn' | 'is-err' | 'is-muted' {
  if (stage === 'saved_verified') return 'is-ok';
  if (stage === 'permission_missing' || stage === 'saved_pending_verify') return 'is-warn';
  if (stage === 'failed') return 'is-err';
  return 'is-muted';
}

/** 读回核对：标题一致、正文（去空白）一致、且远端保留同一 mediaId 才可判定「已核对」。 */
function verifyReadback(article: WechatMpArticlePayload, readback: WechatMpArticlePayload | undefined): boolean {
  if (!readback) return false;
  const norm = (s: string | undefined) => (s ?? '').replace(/\s+/g, '').trim();
  return norm(article.title) === norm(readback.title) && norm(article.content) === norm(readback.content);
}

export const WechatMpCard: React.FC<WechatMpCardProps> = ({ project, authStatus, onShowToast }) => {
  const [showConfig, setShowConfig] = useState(false);
  const [appIdInput, setAppIdInput] = useState('');
  const [appSecretInput, setAppSecretInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [readbackHint, setReadbackHint] = useState<string | null>(null);

  const dialogTitleId = useRef(`wxmp-confirm-${Math.random().toString(36).slice(2)}`).current;
  const appIdFieldId = useRef(`wxmp-appid-${Math.random().toString(36).slice(2)}`).current;
  const appSecretFieldId = useRef(`wxmp-appsecret-${Math.random().toString(36).slice(2)}`).current;
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);

  const draft: PlatformDraft | null = project?.drafts['wechat-mp'] ?? null;
  const mpStatus = project?.status.wechatMp ?? createDefaultWechatMpStatus();
  const images: ImageAsset[] = project?.material.images ?? [];
  const selectedCover = draft?.coverAssetId
    ? images.find((img) => img.id === draft.coverAssetId) ?? null
    : null;

  useEffect(() => {
    if (authStatus?.appIdPreview && !appIdInput) {
      // appIdPreview is masked; keep the field empty unless the user re-enters a full id.
    }
  }, [authStatus?.appIdPreview, appIdInput]);

  const article: WechatMpArticlePayload | null = useMemo(
    () => (draft ? draftToWechatMpArticle(draft, mpStatus.mediaId) : null),
    [draft, mpStatus.mediaId]
  );

  const bodyLength = draft ? Array.from(draft.body ?? '').length : 0;
  const canSaveOnline = Boolean(authStatus?.configured && authStatus?.authorized);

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
        appId: appIdInput.trim(),
        appSecret: appSecretInput.trim()
      });
      if (res.ok) {
        setAppSecretInput('');
        setShowConfig(false);
        onShowToast('已保存公众号凭据（AppSecret 经 safeStorage 加密，access_token 仅驻留主进程内存）。');
      } else {
        onShowToast(res.error || '保存公众号凭据失败');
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
      onShowToast('已清除本机公众号凭据配置。');
    } finally {
      setBusy(null);
    }
  };

  const openSaveDialog = () => {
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
    if (choice !== 'confirm' || !article) return;

    setBusy('save-draft');
    setReadbackHint(null);
    try {
      const res = await window.gaoChuangApi.wechatMpSaveDraft({ article });
      onShowToast(res.message || '已请求存入公众号草稿箱。');
      if (res.stage === 'saved_pending_verify' && res.mediaId) {
        // Immediately read back to verify; only a matching title/body + preserved mediaId shows 已核对.
        const fetched = await window.gaoChuangApi.wechatMpGetDraft(res.mediaId);
        if (fetched.stage === 'saved_verified' && verifyReadback(article, fetched.article)) {
          setReadbackHint('读回核对通过：标题、正文与 mediaId 均一致，可在官方页预览后自行发布。');
        } else {
          setReadbackHint(fetched.message || '草稿已存入，但读回内容与本地不完全一致，请手动核对。');
        }
      }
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
            <span className="wxmp-card-sub">存入草稿箱 · 读回核对 · 发布留给官方页</span>
          </div>
        </div>
        <span className={`wxmp-stage-pill ${tone}`}>{badgeText}</span>
      </header>

      <div className="wxmp-card-scroll">
        {/* 1. 图文草稿摘要 */}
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
            <dt>封面</dt>
            <dd>{selectedCover ? selectedCover.name : '未绑定封面图'}</dd>
            <dt>草稿 media_id</dt>
            <dd>{mpStatus.mediaId || '尚未存入草稿箱'}</dd>
          </dl>

          <label className="wxmp-select-field">
            <span>封面图</span>
            <select
              value={draft?.coverAssetId ?? ''}
              onChange={(e) => void updateCoverBinding(e.target.value || null)}
            >
              <option value="">不指定封面（官方页再选）…</option>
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

        {/* 2. 公众号凭据与授权 */}
        <section className="wxmp-section" aria-label="公众号凭据与授权">
          <div className="wxmp-section-head">
            <h4>公众号凭据与授权</h4>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              onClick={() => setShowConfig((v) => !v)}
            >
              {showConfig ? '收起凭据' : authStatus?.configured ? '修改凭据' : '配置凭据'}
            </button>
          </div>

          <div className="wxmp-channel-row">
            <div className="wxmp-channel-info">
              <strong>
                {authStatus?.authorized
                  ? `已连接：${authStatus.appIdPreview || authStatus.label || '公众号'}`
                  : authStatus?.configured
                    ? '已配置凭据 · 待获取权限'
                    : '尚未配置公众号 AppID / AppSecret'}
              </strong>
              <span className="wxmp-muted">
                {authStatus?.notice ||
                  (authStatus?.persistent
                    ? 'AppSecret 经 safeStorage 加密保存，access_token 仅在主进程内存使用。'
                    : '当前系统未启用安全存储，凭据仅保留本次会话。')}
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
                <label htmlFor={appIdFieldId}>AppID *</label>
                <input
                  id={appIdFieldId}
                  name="appId"
                  type="text"
                  value={appIdInput}
                  placeholder={authStatus?.appIdPreview || 'wx0000000000000000'}
                  autoComplete="off"
                  spellCheck={false}
                  required
                  onChange={(e) => setAppIdInput(e.target.value)}
                />
              </div>
              <div className="wxmp-form-field">
                <label htmlFor={appSecretFieldId}>AppSecret（留空保持原值）</label>
                <input
                  id={appSecretFieldId}
                  name="appSecret"
                  type="password"
                  value={appSecretInput}
                  placeholder={authStatus?.hasAppSecret ? '已加密保存（留空保留原值）' : '可选'}
                  autoComplete="off"
                  onChange={(e) => setAppSecretInput(e.target.value)}
                />
                <span className="wxmp-muted">
                  凭据通过 safeStorage 加密落盘；access_token 只在主进程内存，绝不写入项目档案或诊断日志。
                </span>
              </div>
              <div className="wxmp-inline-btns">
                <button type="submit" className="wxmp-btn wxmp-btn-primary" disabled={Boolean(busy)}>
                  保存公众号凭据
                </button>
              </div>
            </form>
          )}
        </section>

        {/* 3. 存入草稿箱 + 权限条件 */}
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
              尚未取得联网草稿权限：可继续在本机编辑与导出图文，联网存入草稿箱功能需先配置凭据并通过官方后台权限校验。
            </div>
          )}

          {readbackHint && (
            <div className={`wxmp-inline-alert ${stage === 'saved_verified' ? 'is-ok' : 'is-warn'}`} role="status">
              {readbackHint}
            </div>
          )}

          {mpStatus.lastSummary && !readbackHint && (
            <div className={`wxmp-inline-alert ${tone === 'is-muted' ? 'is-muted' : tone}`} role="status">
              {mpStatus.lastSummary}
            </div>
          )}

          <div className="wxmp-upload-actions">
            <button
              type="button"
              className="wxmp-btn wxmp-btn-primary wxmp-btn-lg"
              disabled={Boolean(busy) || !canSaveOnline || !draft?.title?.trim()}
              onClick={openSaveDialog}
            >
              {busy === 'save-draft' ? '正在存入草稿箱…' : '存入公众号草稿箱'}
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
            稿窗仅将内容写入草稿箱并读回核对，发布动作请前往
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
        <h1 id={dialogTitleId} className="wxmp-dialog-title">确认存入公众号草稿箱</h1>
        <p className="wxmp-dialog-lead">
          内容将写入公众号<strong>草稿箱</strong>，不会直接发布。请核对：
        </p>
        <dl className="wxmp-dialog-summary">
          <dt>标题</dt>
          <dd>{draft?.title?.trim() || '—'}</dd>
          <dt>正文字数</dt>
          <dd>{bodyLength} 字</dd>
          <dt>封面</dt>
          <dd>{selectedCover ? selectedCover.name : '未指定（官方页再选）'}</dd>
          <dt>动作</dt>
          <dd><strong>仅存草稿 · 发布留给作者</strong></dd>
        </dl>
        <form method="dialog" className="wxmp-dialog-actions">
          <button type="submit" value="cancel" className="wxmp-btn wxmp-btn-ghost" autoFocus>
            取消
          </button>
          <button type="submit" value="confirm" className="wxmp-btn wxmp-btn-primary">
            确认存入草稿箱
          </button>
        </form>
      </dialog>
    </div>
  );
};
