import React, { useId, useMemo, useRef, useState } from 'react';
import { GlassSelect } from './GlassSelect';
import { CollapsibleDrawer } from './CollapsibleDrawer';
import { nativeVideoDeliveryKey, nativeVideoReceiptMatches } from '../../shared/native-video-delivery';
import {
  composeTikTokCaption,
  createDefaultTikTokStatus,
  TIKTOK_STUDIO_URL,
  validateTikTokDraft,
  type ImageAsset,
  type MaterialNote,
  type PlatformDraft,
  type ProjectDocument,
  type TikTokAuthStatusView,
  type TikTokStage
} from '../../shared/types';

interface TikTokCardProps {
  project: ProjectDocument | null;
  authStatus: TikTokAuthStatusView | null;
  onShowToast: (message: string) => void;
}

const STAGE_LABEL: Record<TikTokStage, string> = {
  idle: '待配置桥接',
  configured: '桥接已配置 · 待授权',
  authorized: '已授权 · 待上传',
  uploading: '正在分块上传…',
  processing_inbox: '处理中 · 待确认送达',
  sent_to_inbox: '已送达收件箱',
  timeout_pending_status: '超时待查状态（防重复）',
  failed: '上传失败'
};

function stageTone(stage: TikTokStage): 'is-ok' | 'is-warn' | 'is-err' | 'is-muted' {
  if (stage === 'sent_to_inbox') return 'is-ok';
  if (stage === 'uploading' || stage === 'processing_inbox' || stage === 'timeout_pending_status') return 'is-warn';
  if (stage === 'failed') return 'is-err';
  return 'is-muted';
}

export const TikTokCard: React.FC<TikTokCardProps> = ({ project, authStatus, onShowToast }) => {
  const [showConfig, setShowConfig] = useState(false);
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [pasteUrlInput, setPasteUrlInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ key: string | null; message: string } | null>(null);
  const [statusHintTone, setStatusHintTone] = useState<'is-ok' | 'is-warn'>('is-ok');

  const dialogTitleId = useId();
  const baseUrlFieldId = useId();
  const tokenFieldId = useId();
  const pasteFieldId = useId();
  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);

  const draft: PlatformDraft | null = project?.drafts.tiktok ?? null;
  const deliveryKey = nativeVideoDeliveryKey(project, 'tiktok');
  const currentKeyRef = useRef(deliveryKey);
  currentKeyRef.current = deliveryKey;
  const dialogKeyRef = useRef<string | null>(null);
  const savedStatus = project?.status.tiktok;
  const tiktokStatus = nativeVideoReceiptMatches(deliveryKey, savedStatus) && savedStatus
    ? savedStatus : createDefaultTikTokStatus();
  const historicalReceipt = Boolean(savedStatus?.publishId && tiktokStatus !== savedStatus);
  const statusHint = statusNotice?.key === deliveryKey ? statusNotice?.message : null;
  const videoNotes: MaterialNote[] = useMemo(
    () => (project?.notes ?? []).filter((n) => n.kind === 'video'),
    [project?.notes]
  );
  const images: ImageAsset[] = project?.material.images ?? [];
  const selectedVideo = draft?.videoAssetId
    ? videoNotes.find((n) => n.id === draft.videoAssetId) ?? null
    : null;
  const selectedCover = draft?.coverAssetId
    ? images.find((img) => img.id === draft.coverAssetId) ?? null
    : null;

  const caption = useMemo(
    () => composeTikTokCaption(draft?.title ?? '', draft?.body ?? '', draft?.topics ?? []),
    [draft?.title, draft?.body, draft?.topics]
  );

  const validation = useMemo(
    () =>
      draft
        ? validateTikTokDraft(draft, {
            videoAssetId: draft.videoAssetId ?? null,
            videoPath: selectedVideo?.sourcePath ?? null,
            coverAssetId: draft.coverAssetId ?? null,
            coverPath: selectedCover?.path ?? null
          })
        : { valid: false, errors: ['尚未加载 TikTok 稿件'], warnings: [] },
    [draft, selectedVideo, selectedCover]
  );

  const updateMediaBinding = async (patch: { videoAssetId?: string | null; coverAssetId?: string | null }) => {
    if (!project || !draft) return;
    const nextProject: ProjectDocument = {
      ...project,
      drafts: {
        ...project.drafts,
        tiktok: { ...draft, ...patch, updatedAt: new Date().toISOString() }
      }
    };
    const res = await window.gaoChuangApi.saveProject(nextProject);
    if (!res.ok) onShowToast(res.error || '保存 TikTok 素材绑定失败');
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save-config');
    try {
      const res = await window.gaoChuangApi.saveTikTokBridgeConfig({
        baseUrl: baseUrlInput.trim(),
        ...(tokenInput.trim() ? { accessToken: tokenInput.trim() } : {})
      });
      if (res.ok) {
        setTokenInput('');
        setShowConfig(false);
        onShowToast('已保存 TikTok 上传桥接配置（访问令牌经 safeStorage 加密）。');
      } else {
        onShowToast(res.error || '保存 TikTok 桥接配置失败');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleStartOAuth = async () => {
    if (busy) return;
    setBusy('oauth-start');
    try {
      const res = await window.gaoChuangApi.startTikTokOAuth();
      onShowToast(res.message || res.error || '已发起 TikTok 系统浏览器授权');
    } finally {
      setBusy(null);
    }
  };

  const handlePasteCallback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteUrlInput.trim() || busy) return;
    setBusy('oauth-paste');
    try {
      const res = await window.gaoChuangApi.completeTikTokOAuthPaste(pasteUrlInput.trim());
      if (res.ok) setPasteUrlInput('');
      onShowToast(res.message || res.error || '已处理 TikTok 授权回调');
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    if (busy) return;
    setBusy('disconnect');
    try {
      await window.gaoChuangApi.disconnectTikTok();
      setStatusNotice(null);
      onShowToast('已清除 TikTok 桥接配置与授权，本地视频与文案仍保留。');
    } finally {
      setBusy(null);
    }
  };

  const openUploadDialog = () => {
    if (busy) return;
    const dlg = confirmDialogRef.current;
    if (!dlg || dlg.open || !deliveryKey) return;
    dialogKeyRef.current = deliveryKey;
    dlg.returnValue = '';
    dlg.showModal();
  };

  const handleConfirmUpload = async () => {
    const dlg = confirmDialogRef.current;
    if (!dlg) return;
    const choice = dlg.returnValue;
    dlg.returnValue = '';
    const confirmedKey = dialogKeyRef.current;
    dialogKeyRef.current = null;
    if (choice !== 'confirm' || busy || !confirmedKey) return;
    if (confirmedKey !== currentKeyRef.current) {
      onShowToast('视频已变化，请重新核对后上传。');
      return;
    }

    setBusy('upload');
    setStatusNotice(null);
    try {
      const res = await window.gaoChuangApi.uploadTikTokInbox(true, confirmedKey);
      if (confirmedKey !== currentKeyRef.current) return;
      setStatusNotice({ key: confirmedKey, message: res.message });
      setStatusHintTone(res.deliveredToInbox ? 'is-ok' : 'is-warn');
      onShowToast(res.message);
    } finally {
      setBusy(null);
    }
  };

  const handleCheckStatus = async () => {
    if (busy) return;
    setBusy('check-status');
    try {
      const res = await window.gaoChuangApi.checkTikTokUploadStatus();
      if (deliveryKey !== currentKeyRef.current) return;
      setStatusNotice({ key: deliveryKey, message: res.message });
      setStatusHintTone(res.deliveredToInbox ? 'is-ok' : 'is-warn');
      onShowToast(res.message);
    } finally {
      setBusy(null);
    }
  };

  const handleExportBundle = async () => {
    if (busy) return;
    setBusy('export');
    try {
      const res = await window.gaoChuangApi.exportVideoPublishBundle('tiktok');
      onShowToast(res.message);
      if (res.ok && res.bundleDir) {
        void window.gaoChuangApi.openPathInExplorer(res.bundleDir);
      }
    } finally {
      setBusy(null);
    }
  };

  const canUpload = Boolean(authStatus?.configured && authStatus?.authorized && validation.valid && selectedVideo?.sourcePath);
  const displayStage: TikTokStage =
    tiktokStatus.stage === 'idle' && authStatus?.authorized
      ? 'authorized'
      : tiktokStatus.stage === 'idle' && authStatus?.configured
        ? 'configured'
        : tiktokStatus.stage;
  const tone = stageTone(displayStage);

  return (
    <div
      className="wxmp-card tiktok-card"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <header className="wxmp-card-header">
        <div className="wxmp-card-brand">
          <span className="wxmp-card-logo tiktok-logo-badge" aria-hidden="true">
            TT
          </span>
          <div>
            <h3>TikTok 原生视频卡</h3>
            <span className="wxmp-card-sub">video.upload 收件箱上传 · 文案/封面/发布留给 TikTok</span>
          </div>
        </div>
        <span className={`wxmp-stage-pill ${tone}`}>{STAGE_LABEL[displayStage] ?? '待确认'}</span>
      </header>

      <div className="wxmp-card-scroll">
        <section className="wxmp-section" aria-label="短视频文案与素材绑定">
          <div className="wxmp-section-head">
            <h4>短视频文案与本地素材</h4>
            <span className="wxmp-privacy-lock">仅送达收件箱</span>
          </div>
          <dl className="wxmp-summary-grid">
            <dt>合并文案</dt>
            <dd>{caption ? `${caption.slice(0, 72)}${caption.length > 72 ? '…' : ''}` : '（可在左侧编辑栏生成或填写）'}</dd>
            <dt>本地视频</dt>
            <dd>{selectedVideo ? selectedVideo.title : '未绑定本地视频（MP4 / MOV / WebM）'}</dd>
            <dt>本地封面</dt>
            <dd>{selectedCover ? selectedCover.name : '未绑定（随发布包导出，需在 TikTok 设置）'}</dd>
            <dt>上传回执</dt>
            <dd>{tiktokStatus.publishId || '尚未发起上传'}</dd>
            <dt>官方状态</dt>
            <dd>{tiktokStatus.uploadStatus || '未查询'}</dd>
          </dl>

          <label className="wxmp-select-field">
            <span>视频素材</span>
            <GlassSelect
              size="sm"
              ariaLabel="TikTok 视频素材"
              value={draft?.videoAssetId ?? ''}
              options={[
                { value: '', label: '选择本地视频…' },
                ...videoNotes.map((v) => ({ value: v.id, label: v.title }))
              ]}
              onChange={(nextValue) => void updateMediaBinding({ videoAssetId: nextValue || null })}
            />
          </label>
          <label className="wxmp-select-field">
            <span>可选封面（随发布包导出）</span>
            <GlassSelect
              size="sm"
              ariaLabel="TikTok 可选封面"
              value={draft?.coverAssetId ?? ''}
              options={[
                { value: '', label: '不指定自定义封面' },
                ...images.map((img) => ({ value: img.id, label: img.name }))
              ]}
              onChange={(nextValue) => void updateMediaBinding({ coverAssetId: nextValue || null })}
            />
          </label>

          {!validation.valid && (
            <div className="wxmp-inline-alert is-warn" role="status">
              {validation.errors.join('；')}
            </div>
          )}
        </section>

        <section className="wxmp-section" aria-label="上传桥接服务与桌面授权">
          <div className="wxmp-section-head">
            <h4>上传桥接服务与授权</h4>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              onClick={() => {
                setBaseUrlInput(authStatus?.baseUrl || 'http://127.0.0.1:8790');
                setShowConfig((v) => !v);
              }}
            >
              {showConfig ? '收起配置' : authStatus?.configured ? '修改桥接' : '配置桥接'}
            </button>
          </div>

          <div className="wxmp-channel-row">
            <div className="wxmp-channel-info">
              <strong>
                {authStatus?.authorized
                  ? `已授权 TikTok 收件箱上传（${authStatus.scopes.join(', ') || 'video.upload'}）`
                  : authStatus?.configured
                    ? `桥接已连接：${authStatus.baseUrl}（待桌面授权）`
                    : '尚未配置 TikTok 上传桥接服务'}
              </strong>
              <span className="wxmp-muted">
                {authStatus?.notice ||
                  'OAuth 换取、令牌刷新与保管由桥接服务负责；桌面端通过系统浏览器授权，仅申请 video.upload，不申请直发权限。'}
              </span>
            </div>
            <div className="wxmp-inline-btns">
              {authStatus?.configured && (
                <button
                  type="button"
                  className="wxmp-btn wxmp-btn-primary"
                  disabled={Boolean(busy)}
                  onClick={() => void handleStartOAuth()}
                >
                  {authStatus.authorized ? '重新授权' : '系统浏览器授权'}
                </button>
              )}
              {authStatus?.configured && (
                <button
                  type="button"
                  className="wxmp-btn wxmp-btn-ghost"
                  disabled={Boolean(busy)}
                  onClick={() => void handleDisconnect()}
                >
                  断开
                </button>
              )}
            </div>
          </div>

          {authStatus?.pendingAuthSessionId && (
            <form className="wxmp-config-form" onSubmit={(e) => void handlePasteCallback(e)}>
              <div className="wxmp-form-field">
                <label htmlFor={pasteFieldId}>若浏览器未自动回跳，请粘贴完整回调地址（含 code= 和 state=）</label>
                <input
                  id={pasteFieldId}
                  type="url"
                  value={pasteUrlInput}
                  placeholder="http://127.0.0.1:8791/callback/?code=...&state=..."
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setPasteUrlInput(e.target.value)}
                />
              </div>
              <div className="wxmp-inline-btns">
                <button type="submit" className="wxmp-btn wxmp-btn-primary" disabled={Boolean(busy) || !pasteUrlInput.trim()}>
                  提交回调地址完成授权
                </button>
              </div>
            </form>
          )}

          <CollapsibleDrawer open={showConfig}>
            <form className="wxmp-config-form" onSubmit={(e) => void handleSaveConfig(e)}>
              <div className="wxmp-form-field">
                <label htmlFor={baseUrlFieldId}>桥接服务地址 *</label>
                <input
                  id={baseUrlFieldId}
                  name="baseUrl"
                  type="url"
                  value={baseUrlInput}
                  placeholder="http://127.0.0.1:8790"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                />
                <span className="wxmp-muted">远程地址须使用 HTTPS；本机回环地址可用 HTTP。</span>
              </div>
              <div className="wxmp-form-field">
                <label htmlFor={tokenFieldId}>桥接访问令牌（至少 16 位，留空保持原令牌）</label>
                <input
                  id={tokenFieldId}
                  name="accessToken"
                  type="password"
                  value={tokenInput}
                  placeholder={authStatus?.tokenPreview || '与 TIKTOK_BRIDGE_TOKEN 一致'}
                  autoComplete="off"
                  onChange={(e) => setTokenInput(e.target.value)}
                />
              </div>
              <div className="wxmp-inline-btns">
                <button type="submit" className="wxmp-btn wxmp-btn-primary" disabled={Boolean(busy)}>
                  保存桥接配置
                </button>
              </div>
            </form>
          </CollapsibleDrawer>
        </section>

        <section className="wxmp-section" aria-label="上传到 TikTok 收件箱与导出">
          <div className="wxmp-section-head">
            <h4>上传到 TikTok 收件箱</h4>
            <span className="wxmp-perm-tag is-ok">仅 SEND_TO_USER_INBOX</span>
          </div>

          {historicalReceipt && <div className="wxmp-inline-alert is-warn" role="status">旧任务回执不属于当前视频。请在 TikTok 核对历史任务。</div>}
          {tiktokStatus.stage === 'timeout_pending_status' && tiktokStatus.publishId && (
            <div className="wxmp-inline-alert is-warn" role="status">
              上次上传超时，已保留 publish_id（{tiktokStatus.publishId}）。点击上传或查询状态都会先核对已有任务，不会重复发起上传。
            </div>
          )}

          {statusHint && (
            <div className={`wxmp-inline-alert ${statusHintTone}`} role="status">
              {statusHint}
            </div>
          )}

          {!statusHint && tiktokStatus.lastSummary && (
            <div className={`wxmp-inline-alert ${tone === 'is-muted' ? 'is-muted' : tone}`} role="status">
              {tiktokStatus.lastSummary}
            </div>
          )}

          <div className="wxmp-upload-actions">
            <button
              type="button"
              className="wxmp-btn wxmp-btn-primary wxmp-btn-lg"
              disabled={Boolean(busy) || !canUpload}
              onClick={openUploadDialog}
            >
              {busy === 'upload'
                ? '正在分块上传…'
                : tiktokStatus.stage === 'timeout_pending_status' && tiktokStatus.publishId
                  ? '先查询已有上传任务状态'
                  : '上传视频到 TikTok 收件箱'}
            </button>
            <button
              type="button"
              className="wxmp-btn wxmp-btn-ghost"
              disabled={Boolean(busy) || !authStatus?.authorized || !tiktokStatus.publishId}
              onClick={() => void handleCheckStatus()}
            >
              {busy === 'check-status' ? '查询中…' : '查询收件箱状态'}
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
              onClick={() => void window.gaoChuangApi.openTikTokStudio()}
            >
              打开 TikTok Studio
            </button>
          </div>
          <p className="wxmp-foot-note">
            视频通过官方 <code>video.upload</code> 分块上传至作者收件箱；只有回执返回 <code>SEND_TO_USER_INBOX</code> 才标记「已送达收件箱」。文案、封面和发布请前往
            <a href={TIKTOK_STUDIO_URL} target="_blank" rel="noreferrer"> TikTok Studio </a>
            或 TikTok App 手动完成。
          </p>
        </section>
      </div>

      <dialog
        ref={confirmDialogRef}
        className="wxmp-confirm-dialog"
        aria-labelledby={dialogTitleId}
        onClose={() => void handleConfirmUpload()}
      >
        <h1 id={dialogTitleId} className="wxmp-dialog-title">
          确认上传视频到 TikTok 收件箱
        </h1>
        <p className="wxmp-dialog-lead">
          视频将按官方分块规则上传至您的 <strong>TikTok 收件箱（Inbox）</strong>，不会公开发布：
        </p>
        <dl className="wxmp-dialog-summary">
          <dt>本地视频</dt>
          <dd>{selectedVideo?.title || '未选择'}</dd>
          <dt>授权范围</dt>
          <dd><code>user.info.basic, video.upload</code>（非直发）</dd>
          <dt>已有回执</dt>
          <dd>{tiktokStatus.publishId || '新发起任务'}</dd>
          <dt>后续步骤</dt>
          <dd><strong>收到 SEND_TO_USER_INBOX 后在 TikTok 补文案/封面并手动发布</strong></dd>
        </dl>
        <form method="dialog" className="wxmp-dialog-actions">
          <button type="submit" value="cancel" className="wxmp-btn wxmp-btn-ghost" autoFocus>
            取消
          </button>
          <button type="submit" value="confirm" className="wxmp-btn wxmp-btn-primary">
            确认上传至收件箱
          </button>
        </form>
      </dialog>
    </div>
  );
};
