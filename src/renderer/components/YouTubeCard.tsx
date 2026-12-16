import React, { useEffect, useId, useRef, useState } from 'react';
import { GlassSelect } from './GlassSelect';
import { nativeVideoDeliveryKey, nativeVideoReceiptMatches, youtubeVideoTargetKey } from '../../shared/native-video-delivery';
import {
  createDefaultYouTubeStatus,
  validateYouTubeDraft,
  YOUTUBE_STUDIO_URL,
  type ImageAsset,
  type MaterialNote,
  type PlatformDraft,
  type ProjectDocument,
  type YouTubeAuthStatus
} from '../../shared/types';

interface YouTubeCardProps {
  project: ProjectDocument | null;
  authStatus: YouTubeAuthStatus | null;
  onShowToast: (message: string) => void;
}

function formatFileSize(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const YouTubeCard: React.FC<YouTubeCardProps> = ({
  project,
  authStatus,
  onShowToast
}) => {
  const [previewInfo, setPreviewInfo] = useState<{ url: string; fileName: string; sizeBytes?: number } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [showOAuthConfig, setShowOAuthConfig] = useState(false);
  const [clientIdInput, setClientIdInput] = useState('');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const confirmDialogRef = useRef<HTMLDialogElement | null>(null);
  const dialogTitleId = useId();
  const clientIdFieldId = useId();
  const clientSecretFieldId = useId();
  const clientIdHelpId = useId();

  const draft: PlatformDraft | null = project?.drafts.youtube ?? null;
  const deliveryKey = nativeVideoDeliveryKey(project, 'youtube');
  const currentKeyRef = useRef(deliveryKey);
  currentKeyRef.current = deliveryKey;
  const dialogKeyRef = useRef<string | null>(null);
  const savedStatus = project?.status.youtube;
  const ytStatus = nativeVideoReceiptMatches(deliveryKey, savedStatus) && savedStatus
    ? savedStatus : createDefaultYouTubeStatus();
  const historicalReceipt = Boolean(savedStatus?.videoId && ytStatus !== savedStatus);
  const targetKey = youtubeVideoTargetKey(project);
  const canRetryCover = Boolean(targetKey && savedStatus?.videoId && savedStatus.channelId && savedStatus.videoContentHash &&
    savedStatus.videoTargetKey === targetKey && (historicalReceipt || !savedStatus.thumbnailApplied));
  const videoNotes: MaterialNote[] = (project?.notes ?? []).filter((n) => n.kind === 'video');
  const images: ImageAsset[] = project?.material.images ?? [];
  const selectedVideo = draft?.videoAssetId
    ? videoNotes.find((n) => n.id === draft.videoAssetId) ?? null
    : null;
  const selectedCover = draft?.coverAssetId
    ? images.find((img) => img.id === draft.coverAssetId) ?? null
    : null;

  useEffect(() => {
    if (authStatus?.clientId && !clientIdInput) {
      setClientIdInput(authStatus.clientId);
    }
  }, [authStatus?.clientId, clientIdInput]);

  useEffect(() => {
    let active = true;
    if (!draft?.videoAssetId) {
      setPreviewInfo(null);
      setPreviewError(null);
      return;
    }
    void window.gaoChuangApi.getVideoPreviewUrl(draft.videoAssetId).then((res) => {
      if (!active) return;
      if (res.ok && res.url) {
        setPreviewInfo({ url: res.url, fileName: res.fileName || '本地视频.mp4', sizeBytes: res.sizeBytes });
        setPreviewError(null);
      } else {
        setPreviewInfo(null);
        setPreviewError(res.error || '无法加载本地视频预览');
      }
    });
    return () => {
      active = false;
    };
  }, [draft?.videoAssetId]);

  const validation = draft
    ? validateYouTubeDraft(draft, {
        videoAssetId: draft.videoAssetId ?? null,
        videoPath: selectedVideo?.sourcePath ?? null,
        coverAssetId: draft.coverAssetId ?? null,
        coverPath: selectedCover?.path ?? null
      })
    : { valid: false, errors: ['尚未加载项目'], warnings: [] };

  const updateYouTubeDraftAsset = async (patch: { videoAssetId?: string | null; coverAssetId?: string | null }) => {
    if (!project || !draft) return;
    const nextDraft: PlatformDraft = {
      ...draft,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    const nextProject: ProjectDocument = {
      ...project,
      drafts: {
        ...project.drafts,
        youtube: nextDraft
      }
    };
    const res = await window.gaoChuangApi.saveProject(nextProject);
    if (!res.ok) {
      onShowToast(res.error || '保存 YouTube 素材绑定失败');
    }
  };

  const handleImportVideo = async () => {
    setBusy('import-video');
    try {
      const res = await window.gaoChuangApi.importVideoFiles();
      if (res.error) {
        onShowToast(res.error);
        return;
      }
      if (res.noteIds.length > 0 && project && draft && !draft.videoAssetId) {
        const refreshed = await window.gaoChuangApi.loadProject();
        await window.gaoChuangApi.saveProject({
          ...refreshed,
          drafts: {
            ...refreshed.drafts,
            youtube: { ...refreshed.drafts.youtube, videoAssetId: res.noteIds[0] }
          }
        });
      }
    } finally {
      setBusy(null);
    }
  };

  const handleSaveOAuthConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save-oauth');
    try {
      const res = await window.gaoChuangApi.saveYouTubeOAuthConfig({
        clientId: clientIdInput.trim(),
        ...(clientSecretInput.trim() ? { clientSecret: clientSecretInput.trim() } : {})
      });
      if (res.ok) {
        setClientSecretInput('');
        setShowOAuthConfig(false);
        onShowToast('已保存 Google 桌面 OAuth 配置（Client Secret 经 safeStorage 加密保存）。');
      } else {
        onShowToast(res.error || '保存 OAuth 配置失败');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleStartOAuth = async () => {
    setBusy('oauth');
    try {
      const res = await window.gaoChuangApi.startYouTubeOAuth();
      if (res.ok) {
        onShowToast(`YouTube 授权成功：${res.status.channelTitle || res.status.channelId || '已连接频道'}`);
      } else if (res.canceled) {
        onShowToast(res.error || '已取消 YouTube 系统浏览器授权。');
      } else {
        if (!authStatus?.configured) setShowOAuthConfig(true);
        onShowToast(res.error || 'YouTube 授权失败');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    setBusy('disconnect');
    try {
      await window.gaoChuangApi.disconnectYouTube();
      onShowToast('已断开 YouTube 桌面授权。');
    } finally {
      setBusy(null);
    }
  };

  const openConfirmUploadDialog = () => {
    const dlg = confirmDialogRef.current;
    if (!dlg || dlg.open || !deliveryKey) return;
    dialogKeyRef.current = deliveryKey;
    dlg.returnValue = '';
    dlg.showModal();
  };

  const handleConfirmDialogClose = async () => {
    const dlg = confirmDialogRef.current;
    if (!dlg) return;
    const choice = dlg.returnValue;
    dlg.returnValue = '';
    const confirmedKey = dialogKeyRef.current;
    dialogKeyRef.current = null;
    if (choice !== 'confirm' || !confirmedKey) return;
    if (confirmedKey !== currentKeyRef.current) {
      onShowToast('稿件或素材已变化，请重新核对后上传。');
      return;
    }

    setBusy('upload');
    try {
      const res = await window.gaoChuangApi.uploadYouTubePrivate(true, confirmedKey);
      onShowToast(confirmedKey === currentKeyRef.current ? res.message : '上传结果只对应旧稿件，请在 YouTube Studio 核对。');
    } finally {
      setBusy(null);
    }
  };

  const handleRetryThumbnail = async () => {
    setBusy('retry-cover');
    try {
      const res = await window.gaoChuangApi.retryYouTubeThumbnail();
      onShowToast(res.message);
    } finally {
      setBusy(null);
    }
  };

  const handleExportBundle = async () => {
    setBusy('export');
    try {
      const res = await window.gaoChuangApi.exportVideoPublishBundle('youtube');
      onShowToast(res.message);
    } finally {
      setBusy(null);
    }
  };

  const isUploadedPrivate = ytStatus.stage === 'uploaded_private' && Boolean(ytStatus.videoId);
  const isCoverFailed = ytStatus.stage === 'uploaded_cover_failed' && Boolean(ytStatus.videoId);
  const isVisibilityUnverified = ytStatus.stage === 'uploaded_visibility_unverified';
  const isTimeoutUnknown = ytStatus.stage === 'unknown_timeout';
  const uploadBusy = busy === 'upload' || Boolean(authStatus?.uploadInProgress);

  const stageBadgeText = isUploadedPrivate
    ? ytStatus.privacyVerified
      ? '已私密上传'
      : '已上传（私密待复核）'
    : isCoverFailed
      ? '已私密上传 · 封面失败'
      : isVisibilityUnverified
        ? ytStatus.privacyStatus ? '可见性与私密不符' : '私密待核实'
        : isTimeoutUnknown
        ? '上传超时 · 结果未知'
        : ytStatus.stage === 'uploading_video'
          ? '正在私密上传视频…'
          : ytStatus.stage === 'uploading_thumbnail'
            ? '正在上传封面…'
            : '待确认私密上传';

  const stageToneClass = isUploadedPrivate
    ? 'is-ok'
    : isCoverFailed || isVisibilityUnverified || isTimeoutUnknown
      ? 'is-warn'
      : ytStatus.stage === 'failed'
        ? 'is-err'
        : 'is-muted';

  return (
    <div
      className="yt-card"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <header className="yt-card-header">
        <div className="yt-card-brand">
          <span className="yt-card-logo" aria-hidden="true">▶</span>
          <div>
            <h3>YouTube 私密上传卡</h3>
            <span className="yt-card-sub">桌面 OAuth（系统浏览器） · 固定私密（Private）</span>
          </div>
        </div>
        <span className={`yt-stage-pill ${stageToneClass}`}>{stageBadgeText}</span>
      </header>

      <div className="yt-card-scroll">
        {/* 1. Local Video Preview */}
        <section className="yt-section" aria-label="本地视频预览">
          <div className="yt-section-head">
            <h4>本地视频预览</h4>
            <div className="yt-inline-btns">
              <button
                type="button"
                className="yt-btn yt-btn-soft"
                disabled={Boolean(busy)}
                onClick={() => void handleImportVideo()}
              >
                导入 MP4
              </button>
              <button
                type="button"
                className="yt-btn yt-btn-ghost"
                disabled={Boolean(busy)}
                onClick={() => void handleExportBundle()}
              >
                导出发布包
              </button>
            </div>
          </div>

          <div className="yt-asset-pickers">
            <label className="yt-select-field">
              <span>视频素材</span>
              <GlassSelect
                size="sm"
                ariaLabel="YouTube 视频素材"
                value={draft?.videoAssetId ?? ''}
                options={[
                  { value: '', label: '未绑定视频素材…' },
                  ...videoNotes.map((note) => ({ value: note.id, label: note.title }))
                ]}
                onChange={(nextValue) => void updateYouTubeDraftAsset({ videoAssetId: nextValue || null })}
              />
            </label>
            <label className="yt-select-field">
              <span>可选封面</span>
              <GlassSelect
                size="sm"
                ariaLabel="YouTube 可选封面"
                value={draft?.coverAssetId ?? ''}
                options={[
                  { value: '', label: '自动生成缩略图（不传封面）' },
                  ...images.map((img) => ({ value: img.id, label: img.name }))
                ]}
                onChange={(nextValue) => void updateYouTubeDraftAsset({ coverAssetId: nextValue || null })}
              />
            </label>
          </div>

          {previewInfo ? (
            <div className="yt-video-box">
              <video
                key={previewInfo.url}
                className="yt-video-player"
                src={previewInfo.url}
                poster={selectedCover?.previewDataUrl}
                controls
                preload="metadata"
              />
              <div className="yt-video-meta">
                <strong title={previewInfo.fileName}>{previewInfo.fileName}</strong>
                <span>{formatFileSize(previewInfo.sizeBytes)}</span>
              </div>
            </div>
          ) : (
            <div className="yt-video-empty">
              <span>{previewError || '尚未绑定本地 MP4 视频。导入或选择素材库中的视频后可在此预览。'}</span>
            </div>
          )}
        </section>

        {/* 2. Channel & Desktop OAuth */}
        <section className="yt-section" aria-label="频道与授权">
          <div className="yt-section-head">
            <h4>频道与桌面授权</h4>
            <button
              type="button"
              className="yt-btn yt-btn-ghost"
              onClick={() => setShowOAuthConfig((v) => !v)}
            >
              {showOAuthConfig ? '收起凭据' : authStatus?.configured ? '修改 OAuth 凭据' : '配置 OAuth 凭据'}
            </button>
          </div>

          <div className="yt-channel-row">
            <div className="yt-channel-info">
              <strong>
                {authStatus?.authorized
                  ? authStatus.channelTitle || authStatus.channelId || '已授权 YouTube 频道'
                  : '尚未授权 YouTube 频道'}
              </strong>
              <span className="yt-muted">
                {authStatus?.authorized
                  ? `频道 ID：${authStatus.channelId || '—'} · 令牌存储：${authStatus.tokenStorage === 'safe-storage' ? 'safeStorage 加密' : '仅本次会话'}`
                  : authStatus?.configured
                    ? '点击右侧按钮将在系统默认浏览器打开 Google 授权页'
                    : '需先填写 Google 桌面应用 OAuth Client ID'}
              </span>
            </div>
            <div className="yt-inline-btns">
              <button
                type="button"
                className="yt-btn yt-btn-primary"
                disabled={Boolean(busy) || Boolean(authStatus?.authInProgress)}
                onClick={() => void handleStartOAuth()}
              >
                {authStatus?.authInProgress ? '等待浏览器授权…' : authStatus?.authorized ? '重新授权' : '系统浏览器授权'}
              </button>
              {authStatus?.authorized && (
                <button
                  type="button"
                  className="yt-btn yt-btn-ghost"
                  disabled={Boolean(busy)}
                  onClick={() => void handleDisconnect()}
                >
                  断开
                </button>
              )}
            </div>
          </div>

          {authStatus?.lastError && (
            <div className="yt-inline-alert is-warn" role="status">
              {authStatus.lastError}
            </div>
          )}

          {showOAuthConfig && (
            <form className="yt-oauth-form" onSubmit={(e) => void handleSaveOAuthConfig(e)}>
              <div className="yt-form-field">
                <label htmlFor={clientIdFieldId}>Google Desktop OAuth Client ID *</label>
                <input
                  id={clientIdFieldId}
                  name="clientId"
                  type="text"
                  value={clientIdInput}
                  placeholder="xxxx.apps.googleusercontent.com"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-describedby={clientIdHelpId}
                  required
                  onChange={(e) => setClientIdInput(e.target.value)}
                />
                <span id={clientIdHelpId} className="yt-muted">
                  使用桌面端回环 OAuth（127.0.0.1 + PKCE），令牌通过 Electron safeStorage 加密保存。
                </span>
              </div>
              <div className="yt-form-field">
                <label htmlFor={clientSecretFieldId}>Client Secret（Google 桌面凭据若提供请填写，留空保持不变）</label>
                <input
                  id={clientSecretFieldId}
                  name="clientSecret"
                  type="password"
                  value={clientSecretInput}
                  placeholder={authStatus?.hasClientSecret ? '已加密保存（留空保留原值）' : '可选'}
                  autoComplete="off"
                  onChange={(e) => setClientSecretInput(e.target.value)}
                />
              </div>
              <div className="yt-inline-btns">
                <button type="submit" className="yt-btn yt-btn-primary" disabled={Boolean(busy)}>
                  保存桌面 OAuth 配置
                </button>
              </div>
            </form>
          )}
        </section>

        {/* 3. Upload Metadata Summary & Receipt */}
        <section className="yt-section" aria-label="上传摘要与回执">
          <div className="yt-section-head">
            <h4>待上传稿件摘要</h4>
            <span className="yt-privacy-lock">可见性锁定：私密（private）</span>
          </div>

          <dl className="yt-summary-grid">
            <dt>视频标题</dt>
            <dd>{draft?.title?.trim() || '（尚未在左侧编辑栏填写标题）'}</dd>
            <dt>简介字数</dt>
            <dd>{draft ? `${Array.from(draft.body || '').length} 字 · ${(draft.topics || []).length} 标签` : '—'}</dd>
            <dt>视频 ID 回执</dt>
            <dd>{ytStatus.videoId || '尚未上传'}</dd>
          </dl>

          {!validation.valid && (
            <div className="yt-inline-alert is-warn" role="status">
              {validation.errors.join('；')}
            </div>
          )}

          {isTimeoutUnknown && (
            <div className="yt-inline-alert is-err" role="alert">
              <strong>上传超时且服务端结果未知：</strong>已禁止自动重传，请先前往 YouTube Studio 核对视频是否已创建。
            </div>
          )}

          {historicalReceipt && <div className="yt-inline-alert is-warn" role="status">原回执未核对当前稿件或封面。请在 YouTube Studio 核对历史视频。</div>}
          {isCoverFailed && ytStatus.thumbnailError && (
            <div className="yt-inline-alert is-warn" role="status">
              视频已私密上传（ID：{ytStatus.videoId}），但自定义封面失败：{ytStatus.thumbnailError}
            </div>
          )}

          {ytStatus.lastSummary && !isTimeoutUnknown && !isCoverFailed && (
            <div className={`yt-inline-alert ${isUploadedPrivate ? 'is-ok' : isVisibilityUnverified ? 'is-warn' : 'is-muted'}`} role="status">
              {ytStatus.lastSummary}
            </div>
          )}

          <div className="yt-upload-actions">
            <button
              type="button"
              className="yt-btn yt-btn-primary yt-btn-lg"
              disabled={uploadBusy || !authStatus?.authorized || !validation.valid}
              onClick={openConfirmUploadDialog}
            >
              {uploadBusy ? '正在私密上传…' : '确认并私密上传至 YouTube'}
            </button>

            {canRetryCover && selectedCover && (
              <button
                type="button"
                className="yt-btn yt-btn-soft"
                disabled={Boolean(busy)}
                onClick={() => void handleRetryThumbnail()}
              >
                {busy === 'retry-cover' ? '正在重试封面…' : '仅重试封面'}
              </button>
            )}

            <button
              type="button"
              className="yt-btn yt-btn-ghost"
              onClick={() => void window.gaoChuangApi.openExternalUrl(ytStatus.studioUrl || YOUTUBE_STUDIO_URL)}
            >
              打开 YouTube Studio
            </button>
          </div>
        </section>
      </div>

      {/* Native <dialog> confirmation modal per Modern Web Guidance */}
      <dialog
        ref={confirmDialogRef}
        className="yt-confirm-dialog"
        aria-labelledby={dialogTitleId}
        onClose={() => void handleConfirmDialogClose()}
      >
        <h1 id={dialogTitleId} className="yt-dialog-title">确认私密上传至 YouTube</h1>
        <p className="yt-dialog-lead">
          主进程已固定可见性为 <strong>私密（private）</strong>，不会公开发布。请核对以下信息：
        </p>
        <dl className="yt-dialog-summary">
          <dt>目标频道</dt>
          <dd>{authStatus?.channelTitle || authStatus?.channelId || '当前已授权频道'}</dd>
          <dt>视频标题</dt>
          <dd>{draft?.title?.trim() || '—'}</dd>
          <dt>本地视频</dt>
          <dd>{selectedVideo?.title || '—'}</dd>
          <dt>自定义封面</dt>
          <dd>{selectedCover ? selectedCover.name : '不上传封面（使用 YouTube 自动缩略图）'}</dd>
          <dt>可见性</dt>
          <dd><strong>私密（Private · 主进程强制锁定）</strong></dd>
        </dl>
        <form method="dialog" className="yt-dialog-actions">
          <button type="submit" value="cancel" className="yt-btn yt-btn-ghost" autoFocus>
            取消
          </button>
          <button type="submit" value="confirm" className="yt-btn yt-btn-primary">
            确认私密上传
          </button>
        </form>
      </dialog>
    </div>
  );
};
