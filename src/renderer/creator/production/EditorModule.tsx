import { canOpenCsdnRichFallback } from '../../../shared/csdn-entry';
import { resolveXhsImageIds } from '../../../shared/xhs-image-bindings';
import { DELIVERY_STEP_LABEL, getWebDraftNextAction, type EditorDeliveryFeedback } from '../../../shared/editor-delivery';
import { useRef, useState } from 'react';
import { kuaishouPhotoPlainText, KUAISHOU_PHOTO_CAPTION_MAX } from '../../../shared/kuaishou-photo';
import { preparePlainTextDraftForPlatform } from '../../../shared/markdown-plain';
import type { CSSProperties } from 'react';
import { isVideoPlatformId } from '../../../shared/creator-contract';
import { ZHIHU_CREATOR_HOME_URL } from '../../../shared/types';
import { extractMaterialFacts, hasExactCommandInText } from '../../../shared/fact-check';
import {
  composeKuaishouCaption,
  composeWechatChannelsDescription,
  BILIBILI_LIMITS,
  DOUYIN_LIMITS,
  KUAISHOU_LIMITS,
  WECHAT_CHANNELS_LIMITS,
  validateBilibiliDraft,
  validateDouyinDraft,
  validateKuaishouDraft,
  validateWechatChannelsDraft,
  validateYouTubeDraft,
  YOUTUBE_LIMITS
} from '../../../shared/video-adapters';
import { DEVTO_LIMITS, validateDevtoDraft } from '../../../shared/devto';
import { composeTikTokCaption, TIKTOK_LIMITS, validateTikTokDraft } from '../../../shared/tiktok';
import { CreatorIcon } from '../Icon';
import { GlassSelect } from '../../components/GlassSelect';
import { MaterialPreviewCard } from './MaterialPreviewCard';
import { isLocalGeneratedResult, LOCAL_PREVIEW_LABEL } from './model-experience';
import type {
  CreatorPlatformResult,
  CreatorPlatformStatus,
  DraftReopenRequest,
  EditorPlatformActions,
  EditorPlatformBusy,
  EditorModuleProps,
  KuaishouRestoreBanner,
  WorkbenchNote,
  WorkspacePlatformCard
} from './types';
import type { ImageAsset, PlatformDraft, PlatformId } from '../../../shared/types';
import './production.css';

const RUN_STATUS_LABEL: Record<CreatorPlatformStatus, string> = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已回传',
  unchanged: '未改动',
  failed: '生成失败',
  aborted: '已取消',
  stale: '迟到结果已丢弃'
};

const PAGE_STATE_LABEL: Record<WorkspacePlatformCard['pageState'], string> = {
  loading: '页面加载中',
  login_required: '需要登录',
  editor_ready: '编辑页就绪',
  draftbox: '草稿箱',
  unknown: '页面状态未知'
};

function runTone(status: CreatorPlatformStatus | undefined): string {
  if (status === 'succeeded') return 'is-ok';
  if (status === 'unchanged') return 'is-warn';
  if (status === 'running' || status === 'pending') return 'is-testing';
  if (status === 'failed' || status === 'aborted' || status === 'stale') return 'is-err';
  return 'is-muted';
}

function emptyDraft(platformId: PlatformId): PlatformDraft {
  return {
    platform: platformId,
    title: '',
    body: '',
    topics: [],
    imageIds: [],
    updatedAt: null,
    generatedBy: 'manual',
    modelLabel: '尚未生成'
  };
}

function formatUpdatedAt(value: string | null | undefined): string {
  if (!value) return '尚未保存';
  return value.replace('T', ' ').slice(0, 16);
}

function sourceLabel(draft: PlatformDraft): string {
  if (draft.generatedBy === 'manual') return '手动编辑';
  if (draft.generatedBy === 'structured-local') return LOCAL_PREVIEW_LABEL;
  return draft.modelLabel || '外部模型生成';
}

interface PlatformEditCardProps {
  platform: WorkspacePlatformCard;
  draft: PlatformDraft;
  notes: WorkbenchNote[];
  videoNotes: WorkbenchNote[];
  images: ImageAsset[];
  result: CreatorPlatformResult | null;
  candidate: PlatformDraft | null;
  reviewedAt: string | null;
  busy: EditorPlatformBusy;
  reopenRequest: DraftReopenRequest | null;
  open: boolean;
  onToggleOpen: () => void;
  single?: boolean;
  onEditDraft: (next: PlatformDraft) => void;
  onToggleNoteBinding: (noteId: string) => void;
  onAcceptCandidate: () => void;
  onDismissCandidate: () => void;
  onExplicitFillWebpage: () => void;
  onSaveDraft: () => void;
  onRequestReopenDraft?: () => void;
  onConfirmReopenDraft?: () => void;
  onCancelReopenDraft?: () => void;
  onRetryPlatform?: () => void;
  onCancelPlatform?: () => void;
  onOpenMaterials?: () => void;
  onImportVideo?: () => void;
  onImportImages?: () => void;
  actions?: EditorPlatformActions;
  notice?: string | null;
  noticeOk?: boolean;
  noticeLocalPreview?: boolean;
  delivery?: EditorDeliveryFeedback;
  onOpenWorkspaceCard?: () => void;
  materialContent?: string;
  kuaishouRestore?: KuaishouRestoreBanner | null;
  onRestoreKuaishouOriginal?: (revisionId: string) => void;
}

const PlatformEditCard = ({
  platform,
  draft,
  notes,
  videoNotes,
  images,
  result,
  candidate,
  reviewedAt,
  busy,
  reopenRequest,
  open,
  onToggleOpen,
  single = false,
  onEditDraft,
  onToggleNoteBinding,
  onAcceptCandidate,
  onDismissCandidate,
  onExplicitFillWebpage,
  onSaveDraft,
  onRequestReopenDraft,
  onConfirmReopenDraft,
  onCancelReopenDraft,
  onRetryPlatform,
  onCancelPlatform,
  onOpenMaterials,
  onImportVideo,
  onImportImages,
  actions,
  notice,
  noticeOk,
  noticeLocalPreview,
  delivery,
  onOpenWorkspaceCard,
  materialContent,
  kuaishouRestore,
  onRestoreKuaishouOriginal
}: PlatformEditCardProps) => {
  const [topicInput, setTopicInput] = useState('');
  const rewriteInputRef = useRef<HTMLInputElement | null>(null);
  const effectiveDraft = preparePlainTextDraftForPlatform(platform.platform, draft);
  const isKuaishouPhoto = platform.platform === 'kuaishou' && !draft.videoAssetId;
  const kuaishouPlain = isKuaishouPhoto ? kuaishouPhotoPlainText(draft.title, draft.body) : null;
  const photoCaptionLength = kuaishouPlain?.length ?? 0;
  const photoOverLimit = isKuaishouPhoto && photoCaptionLength > KUAISHOU_PHOTO_CAPTION_MAX;
  const isDouyinArticle = platform.platform === 'douyin' && !draft.videoAssetId;
  const isDouyinPhoto = isDouyinArticle && draft.imageIds.length > 0;
  const isPhotoOrArticle = isDouyinArticle || ((platform.platform === 'kuaishou' || platform.platform === 'bilibili') && !draft.videoAssetId);
  const isVideoPlatform = isVideoPlatformId(platform.platform) && !isPhotoOrArticle;
  const isYouTube = platform.platform === 'youtube';
  const isTikTok = platform.platform === 'tiktok';
  const isDevto = platform.platform === 'devto';
  const isWechatMp = platform.platform === 'wechat-mp';
  const isNativeArticle = isDevto || isWechatMp;
  const isWebVideo = !isPhotoOrArticle && (
    platform.platform === 'douyin' || platform.platform === 'kuaishou' ||
    platform.platform === 'bilibili' || platform.platform === 'wechat-channels');
  const selectedVideoNote = draft.videoAssetId
    ? videoNotes.find((n) => n.id === draft.videoAssetId) ?? null
    : null;
  const selectedCoverImage = draft.coverAssetId
    ? images.find((img) => img.id === draft.coverAssetId) ?? null
    : null;

  const titleLength = Array.from(effectiveDraft.title).length;
  const titleOverLimit =
    (platform.platform === 'xhs' && titleLength > 20) ||
    (platform.platform === 'douyin' && !isDouyinPhoto && titleLength > DOUYIN_LIMITS.maxTitleChars) ||
    (platform.platform === 'bilibili' && titleLength > BILIBILI_LIMITS.maxTitleChars) ||
    (platform.platform === 'youtube' && titleLength > YOUTUBE_LIMITS.maxTitleChars) ||
    (platform.platform === 'devto' && titleLength > DEVTO_LIMITS.maxTitleChars);

  const videoMedia = {
    videoAssetId: draft.videoAssetId ?? null,
    videoPath: selectedVideoNote?.sourcePath ?? null,
    coverAssetId: draft.coverAssetId ?? null,
    coverPath: selectedCoverImage?.path ?? null
  };
  const videoValidation = isPhotoOrArticle ? null :
    platform.platform === 'douyin'
      ? validateDouyinDraft(effectiveDraft, videoMedia)
      : platform.platform === 'kuaishou'
        ? validateKuaishouDraft(effectiveDraft, videoMedia)
        : platform.platform === 'bilibili'
          ? validateBilibiliDraft(effectiveDraft, videoMedia)
          : platform.platform === 'wechat-channels'
            ? validateWechatChannelsDraft(draft, videoMedia)
            : platform.platform === 'youtube'
              ? validateYouTubeDraft(draft, videoMedia)
              : platform.platform === 'tiktok'
                ? validateTikTokDraft(draft, videoMedia)
                : null;
  const devtoValidation = isDevto ? validateDevtoDraft(draft) : null;

  const kuaishouCombinedChars =
    platform.platform === 'kuaishou'
      ? Array.from(composeKuaishouCaption(effectiveDraft.title, effectiveDraft.body)).length
      : 0;
  const wechatChannelsCombinedChars =
    platform.platform === 'wechat-channels'
      ? Array.from(composeWechatChannelsDescription(draft.title, draft.body)).length
      : 0;
  const tiktokCombinedChars =
    platform.platform === 'tiktok'
      ? Array.from(composeTikTokCaption(draft.title, draft.body, draft.topics)).length
      : 0;

  const paragraphs = draft.body
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .filter((paragraph) => paragraph.trim().length > 0);
  const xhsImageIds = platform.platform === 'xhs' ? resolveXhsImageIds(draft, notes, images) : [];
  const isSelectedNote = (note: WorkbenchNote) => note.boundPlatformIds.includes(platform.platform) ||
    (platform.platform === 'xhs' && note.kind === 'image' && !!note.imageAssetId && xhsImageIds.includes(note.imageAssetId));
  const boundNotes = notes.filter(isSelectedNote);
  const running = result?.status === 'running' || result?.status === 'pending';
  const failed = result?.status === 'failed' || result?.status === 'aborted';
  const unchanged = result?.status === 'unchanged' || result?.noChange === true;
  const hasContent = Boolean(draft.title.trim() || draft.body.trim());

  // Single-platform command diagnostics: strictly verify THIS platform's draft body without borrowing other platforms.
  const trackedCommands = (() => {
    const fromRun =
      result?.factCheck && (!result.factCheck.platformId || result.factCheck.platformId === platform.platform)
        ? result.factCheck.extractedCommands
        : undefined;
    if (fromRun !== undefined) return fromRun;
    const textSources = [
      ...boundNotes.filter((n) => n.kind !== 'image' && n.kind !== 'video').map((n) => n.content),
      ...(materialContent ? [materialContent] : [])
    ].join('\n\n');
    return textSources.trim() ? extractMaterialFacts(textSources).commands : [];
  })();
  const missingCommands = hasContent
    ? trackedCommands.filter((cmd) => !hasExactCommandInText(cmd, draft.body))
    : [];
  const localPreview = isLocalGeneratedResult(result);
  const effectiveRunTone =
    localPreview || (result?.status === 'succeeded' && missingCommands.length > 0) ? 'is-warn' : runTone(result?.status);
  const effectiveRunLabel = localPreview ? LOCAL_PREVIEW_LABEL :
    result?.status === 'succeeded' && missingCommands.length > 0
      ? `缺 ${missingCommands.length} 条命令`
      : result
        ? RUN_STATUS_LABEL[result.status]
        : '';
  const editorReady = platform.pageState === 'editor_ready';
  const anyBusy = Boolean(busy.fill || busy.compressing || busy.save || busy.reopen || delivery?.tone === 'pending');
  const nextWebAction = getWebDraftNextAction({
    cardOpen: Boolean(actions) || !onOpenWorkspaceCard, collapsed: platform.collapsed,
    pageState: platform.pageState, busy: anyBusy || Boolean(actions?.disabled),
    title: draft.title, body: draft.body, titleOverLimit, requireTextFields: !isWebVideo,
    validationError: videoValidation && !videoValidation.valid ? videoValidation.errors[0] : undefined
  });

  const titleFieldLabel = isDouyinArticle ? (isDouyinPhoto ? '抖音图文标题' : '抖音文章标题') : isPhotoOrArticle ? (platform.platform === 'kuaishou' ? '快手图文标题' : 'B 站专栏标题') :
    platform.platform === 'xhs'
      ? '小红书标题'
      : platform.platform === 'csdn'
        ? 'CSDN 文章标题'
        : platform.platform === 'douyin'
          ? '抖音作品标题'
          : platform.platform === 'kuaishou'
            ? '快手作品标题（填入时与简介合并）'
            : platform.platform === 'bilibili'
              ? 'B 站视频标题'
              : platform.platform === 'wechat-channels'
                ? '视频号标题（将与描述合并，6–16 字同步填入短标题）'
                : platform.platform === 'wechat-mp'
                  ? '公众号图文标题'
                  : platform.platform === 'devto'
                    ? 'DEV 英文文章标题'
                    : platform.platform === 'juejin'
                      ? '稀土掘金技术文章标题'
                      : platform.platform === 'zhihu'
                        ? '知乎专栏「写文章」标题'
                        : platform.platform === 'tiktok'
                          ? 'TikTok 短视频标题 / 钩子'
                          : 'YouTube 视频标题';

  const titlePlaceholder = isDouyinArticle ? '输入抖音标题' : isPhotoOrArticle ? '输入图文标题' :
    platform.platform === 'xhs'
      ? '输入单行标题（≤ 20 字）'
      : platform.platform === 'douyin'
        ? `输入单行标题（≤ ${DOUYIN_LIMITS.maxTitleChars} 字）`
        : platform.platform === 'kuaishou'
          ? '输入快手标题（将与简介合并填入同一文案框）'
          : platform.platform === 'bilibili'
            ? `输入 B 站标题（≤ ${BILIBILI_LIMITS.maxTitleChars} 字）`
            : platform.platform === 'wechat-channels'
              ? '输入视频号标题（推荐 6–16 字用于短标题）'
              : platform.platform === 'wechat-mp'
                ? '输入公众号图文标题（≤ 64 字）'
                : platform.platform === 'devto'
                  ? 'Enter English technical article title'
                  : platform.platform === 'juejin'
                    ? '输入稀土掘金技术文章标题'
                    : platform.platform === 'zhihu'
                      ? '输入知乎专栏文章标题'
                      : platform.platform === 'tiktok'
                        ? '输入 TikTok 短视频钩子标题（导出时合并入文案）'
                        : platform.platform === 'youtube'
                          ? `输入 YouTube 标题（≤ ${YOUTUBE_LIMITS.maxTitleChars} 字，不含 < >）`
                          : '输入文章标题';

  const bodyFieldLabel = isDouyinArticle ? (isDouyinPhoto ? '图文正文' : '文章正文') : isPhotoOrArticle ? (platform.platform === 'kuaishou' ? '图文正文（字数以当前图文编辑页为准）' : '专栏正文') :
    platform.platform === 'csdn'
      ? 'Markdown 正文'
      : platform.platform === 'devto'
        ? 'English Markdown 正文（支持代码围栏与 HTTPS 图片链接）'
        : platform.platform === 'juejin'
          ? 'Markdown 正文（保留代码围栏；封面/分类/标签在网页手动选）'
          : platform.platform === 'zhihu'
            ? '文章正文（Markdown → 知乎富文本，核对段落、链接与代码块）'
            : platform.platform === 'xhs'
          ? '正文'
          : platform.platform === 'kuaishou'
            ? '作品简介（与标题合并 ≤ 1000 字）'
            : platform.platform === 'bilibili'
              ? '视频简介'
              : platform.platform === 'wechat-channels'
                ? '视频描述（与标题+话题合计 ≤ 1000 字）'
                : platform.platform === 'wechat-mp'
                  ? '图文正文（支持 HTML 段落）'
                  : platform.platform === 'tiktok'
                    ? '短视频文案（与标题+话题合计 ≤ 2200 字，于 TikTok 粘贴）'
                    : platform.platform === 'youtube'
                      ? '视频简介（Description）'
                      : '作品简介';

  const titleLimitSuffix =
    isDouyinPhoto ? ' 字' : platform.platform === 'xhs'
      ? ' / 20'
      : platform.platform === 'douyin'
        ? ` / ${DOUYIN_LIMITS.maxTitleChars}`
        : platform.platform === 'bilibili'
          ? ` / ${BILIBILI_LIMITS.maxTitleChars}`
          : platform.platform === 'youtube'
            ? ` / ${YOUTUBE_LIMITS.maxTitleChars}`
            : platform.platform === 'devto'
              ? ` / ${DEVTO_LIMITS.maxTitleChars}`
              : ' 字';

  const patch = (partial: Partial<PlatformDraft>) => {
    onEditDraft({
      ...draft,
      ...partial,
      updatedAt: new Date().toISOString()
    });
  };

  const addTopic = () => {
    const clean = topicInput.replace(/^#+/, '').trim();
    if (!clean || draft.topics.includes(clean)) {
      setTopicInput('');
      return;
    }
    patch({ topics: [...draft.topics, clean] });
    setTopicInput('');
  };

  return (
    <section
      className={`ct-edit-card ${open ? 'is-open' : ''}${single ? ' is-single' : ''}`}
      style={
        {
          '--platform-accent': `var(--accent-${platform.platform})`,
          '--platform-soft': `var(--accent-${platform.platform}-soft)`
        } as CSSProperties
      }
    >
      {single ? (
        <header className="ct-single-edit-heading">
          <h2>{platform.displayName}</h2>
          <span className={`ct-single-edit-status${editorReady ? ' is-ready' : ''}`}>
            <span className="ct-state-dot" aria-hidden="true" />
            {isYouTube ? (actions?.youtubeAuthorized ? '已授权' : '桌面私密卡') : PAGE_STATE_LABEL[platform.pageState]}
          </span>
          {actions?.deliveryStageLabel && <span className="ct-single-edit-status">{actions.deliveryStageLabel}</span>}
        </header>
      ) : (
      <header className="ct-edit-head">
        <button
          type="button"
          className="ct-edit-toggle"
          aria-expanded={open}
          aria-controls={`production-edit-panel-${platform.platform}`}
          onClick={onToggleOpen}
        >
          <span className={`ct-platform-mark platform-${platform.platform}`}>
            {platform.displayName.slice(0, 1)}
          </span>
          <span className="ct-edit-head-copy">
            <span className="ct-edit-title-line">
              <strong>{platform.displayName}</strong>
              <span className={`ct-state-chip ${editorReady ? 'is-ready' : ''}`}>
                <span className="ct-state-dot" aria-hidden="true" />
                {isYouTube ? (actions?.youtubeAuthorized ? '已授权' : '桌面私密卡') : PAGE_STATE_LABEL[platform.pageState]}
              </span>
              {actions?.deliveryStageLabel && (
                <span className={`ct-status-pill is-${actions.deliveryStageTone ?? 'muted'}`}>
                  {actions.deliveryStageLabel}
                </span>
              )}
              {platform.collapsed && <span className="ct-soft-pill">已折叠</span>}
              {reviewedAt && <span className="ct-soft-pill">已审</span>}
            </span>
            <span className="ct-edit-subline">
              {draft.title.trim() || '尚未创建稿件'} · {Array.from(draft.body).length} 字 ·{' '}
              {draft.topics.length} 话题
            </span>
          </span>
          <span className="ct-edit-head-end">
            {result && (
              <span className={`ct-status-pill ${effectiveRunTone}`}>
                <span className={`ct-status-dot ${running ? 'is-spinning' : ''}`} aria-hidden="true" />
                {effectiveRunLabel}
              </span>
            )}
            <span className="ct-chevron" aria-hidden="true">
              <CreatorIcon name="arrow" size={14} />
            </span>
          </span>
        </button>
      </header>
      )}

      {open && (
        <div
          id={`production-edit-panel-${platform.platform}`}
          className="ct-edit-body"
          role={single ? 'tabpanel' : undefined}
          aria-labelledby={single ? `dock-platform-tab-${platform.platform}` : undefined}
        >
          <div className="ct-editor-source-line">
            <span className="ct-run-source">{sourceLabel(draft)}</span>
            <span className="ct-run-page">{formatUpdatedAt(draft.updatedAt)}</span>
          </div>

          {notice && (
            <div className={`ct-dock-notice ${noticeOk === false || noticeLocalPreview ? 'ct-fill-warning' : ''}`} role="status">
              {!noticeLocalPreview && <CreatorIcon name={noticeOk === false ? 'close' : 'check'} size={12} />}
              <span>{notice}</span>
            </div>
          )}

          {result && (
            <div className={`ct-run-strip ${effectiveRunTone}`} role="status">
              <span className="ct-status-dot" aria-hidden="true" />
              <span>
                {effectiveRunLabel}
                {!localPreview && result.modelLabel ? ` · ${result.modelLabel}` : ''}
                {typeof result.latencyMs === 'number' ? ` · ${result.latencyMs} ms` : ''}
              </span>
              {result.notice && <span className="ct-run-notice">{result.notice}</span>}
              {result.error && <span className="ct-run-error">{result.error.message}</span>}
              <span className="ct-run-actions">
                {localPreview && window.gaoChuangApi?.openModelSettings && (
                  <button type="button" className="ct-btn ct-btn-ghost ct-btn-xs" onClick={window.gaoChuangApi.openModelSettings}>
                    配置模型
                  </button>
                )}
                {running && onCancelPlatform && (
                  <button type="button" className="ct-btn ct-btn-ghost ct-btn-xs" onClick={onCancelPlatform}>
                    取消
                  </button>
                )}
                {unchanged && actions && (
                  <button
                    type="button"
                    className="ct-btn ct-btn-soft ct-btn-xs"
                    onClick={() => {
                      rewriteInputRef.current?.focus();
                      rewriteInputRef.current?.select();
                    }}
                  >
                    换个要求
                  </button>
                )}
                {failed && onRetryPlatform && (
                  <button type="button" className="ct-btn ct-btn-soft ct-btn-xs" onClick={onRetryPlatform}>
                    <CreatorIcon name="restore" size={13} />
                    重试
                  </button>
                )}
              </span>
            </div>
          )}

          {missingCommands.length > 0 && (
            <section
              className="ct-fact-diagnostics is-warn"
              role="status"
              aria-label={`${platform.displayName}审稿核对反馈`}
            >
              <header className="ct-fact-diag-head">
                <strong>审稿核对 · 正文未包含 {missingCommands.length} 条命令</strong>
                <span className="ct-status-pill is-warn">正文未包含</span>
              </header>
              <ul className="ct-fact-diag-list">
                {missingCommands.map((cmd) => (
                  <li key={cmd} className="ct-fact-diag-item">
                    <code>{cmd}</code>
                    <span className="ct-fact-diag-tag">正文未包含</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {candidate && (
            <section className="ct-candidate" aria-label={`${platform.displayName}待接受候选稿`}>
              <header className="ct-candidate-head">
                <div>
                  <strong>AI 新稿已就绪 · 检测到手动修改</strong>
                  <span>采纳前会自动保留当前手稿快照。</span>
                </div>
                <span className="ct-status-pill is-warn">
                  <span className="ct-status-dot" aria-hidden="true" />
                  待接受
                </span>
              </header>
              <div className="ct-candidate-preview">
                <strong>{candidate.title || '（候选稿无标题）'}</strong>
                <p>{candidate.body.slice(0, 260) || '（候选稿无正文）'}</p>
              </div>
              <footer className="ct-candidate-actions">
                <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={onAcceptCandidate}>
                  <CreatorIcon name="check" size={14} />
                  采纳候选稿
                </button>
                <button type="button" className="ct-btn ct-btn-ghost ct-btn-sm" onClick={onDismissCandidate}>
                  保留手稿
                </button>
              </footer>
            </section>
          )}

          {reopenRequest && (
            <section className="ct-reopen-card" aria-label={`${platform.displayName}草稿重开确认`}>
              <header className="ct-reopen-head">
                <div>
                  <strong>检测到较新的本地草稿</strong>
                  <span>
                    保存于 {formatUpdatedAt(reopenRequest.savedAt)}
                    {reopenRequest.reason ? ` · ${reopenRequest.reason}` : ''}
                  </span>
                </div>
                <span className="ct-status-pill is-warn">
                  <span className="ct-status-dot" aria-hidden="true" />
                  待确认
                </span>
              </header>
              <p>
                {reopenRequest.hasUnsavedChanges
                  ? '当前有未保存修改，重新打开将替换现有内容。'
                  : '重新打开将使用本地草稿替换当前内容。'}
              </p>
              <footer className="ct-reopen-actions">
                <button
                  type="button"
                  className="ct-btn ct-btn-primary ct-btn-sm"
                  disabled={Boolean(busy.reopen)}
                  onClick={onConfirmReopenDraft}
                >
                  <CreatorIcon name="restore" size={14} />
                  {busy.reopen ? '正在重开…' : '重新打开'}
                </button>
                <button
                  type="button"
                  className="ct-btn ct-btn-ghost ct-btn-sm"
                  disabled={Boolean(busy.reopen)}
                  onClick={onCancelReopenDraft}
                >
                  继续编辑
                </button>
              </footer>
            </section>
          )}

          <div className="ct-edit-columns">
            <div className="ct-edit-main">
              {isPhotoOrArticle && (
                <div className="ct-video-asset-box">
                  <div className="ct-note-kind">{isDouyinArticle ? (isDouyinPhoto ? '抖音图文' : '抖音文章') : platform.platform === 'kuaishou' ? '快手图文 · 不上传视频' : 'B 站专栏 · 不上传视频'}</div>
                  {(isDouyinArticle || platform.platform === 'kuaishou') && (
                    <details>
                      <summary>图文配图 · {draft.imageIds.length} 张</summary>
                      {images.map(img => <label key={img.id} className="ct-field">
                        <span><input type="checkbox" checked={draft.imageIds.includes(img.id)}
                          onChange={event => patch({ imageIds: event.target.checked ? [...draft.imageIds, img.id] : draft.imageIds.filter(id => id !== img.id) })} /> {img.name}</span>
                      </label>)}
                      {onImportImages && <button type="button" className="ct-toolbar-ghost-btn" onClick={onImportImages}>导入图片</button>}
                    </details>
                  )}
                  {(videoNotes.length > 0 || (isDouyinArticle && onImportVideo)) && <details>
                    <summary>改为视频稿</summary>
                    {isDouyinArticle && onImportVideo && <button type="button" className="ct-toolbar-ghost-btn" onClick={onImportVideo}>导入视频</button>}
                    <GlassSelect
                      size="sm"
                      ariaLabel="选择视频切换稿件类型"
                      value=""
                      options={[
                        { value: '', label: '选择已导入的视频' },
                        ...videoNotes.map((note) => ({ value: note.id, label: note.title }))
                      ]}
                      onChange={(nextValue) => { if (nextValue) patch({ videoAssetId: nextValue }); }}
                    />
                  </details>}
                </div>
              )}
              {isVideoPlatform && (
                <div className="ct-video-asset-box" aria-label={`${platform.displayName}视频与封面素材`}>
                  <div className="ct-video-asset-row">
                    <label className="ct-video-select-field">
                      <span>视频素材（本地 MP4）</span>
                      <GlassSelect
                        size="sm"
                        ariaLabel="视频素材（本地 MP4）"
                        value={draft.videoAssetId ?? ''}
                        options={[
                          { value: '', label: '请选择本地视频素材…' },
                          ...videoNotes.map((v) => ({ value: v.id, label: v.title }))
                        ]}
                        onChange={(nextValue) => patch({ videoAssetId: nextValue || null })}
                      />
                    </label>
                    {onImportVideo && (
                      <button type="button" className="ct-toolbar-ghost-btn" onClick={onImportVideo}>
                        导入视频
                      </button>
                    )}
                  </div>
                  <div className="ct-video-asset-row">
                    <label className="ct-video-select-field">
                      <span>可选封面（独立保存）</span>
                      <GlassSelect
                        size="sm"
                        ariaLabel="可选封面"
                        value={draft.coverAssetId ?? ''}
                        options={[
                          { value: '', label: '不指定自定义封面（沿用平台默认）' },
                          ...images.map((img) => ({ value: img.id, label: img.name }))
                        ]}
                        onChange={(nextValue) => patch({ coverAssetId: nextValue || null })}
                      />
                    </label>
                    {onImportImages && (
                      <button type="button" className="ct-toolbar-ghost-btn" onClick={onImportImages}>
                        导入封面
                      </button>
                    )}
                  </div>
                  {selectedCoverImage?.previewDataUrl && (
                    <div className="ct-video-cover-preview">
                      <img src={selectedCoverImage.previewDataUrl} alt={selectedCoverImage.name} />
                      <span>{selectedCoverImage.name}</span>
                    </div>
                  )}
                </div>
              )}

              <label className="ct-field">
                <span className="ct-field-label">
                  <span>{titleFieldLabel}</span>
                  <span className={`ct-char-count ${titleOverLimit ? 'is-over' : ''}`}>
                    {titleLength}
                    {titleLimitSuffix}
                  </span>
                </span>
                <input
                  className={`ct-input gc-molten-hover gc-clay-input ${titleOverLimit ? 'is-invalid' : ''}`}
                  value={draft.title}
                  placeholder={titlePlaceholder}
                  aria-invalid={titleOverLimit}
                  onChange={(event) => patch({ title: event.target.value })}
                />
                {platform.platform === 'xhs' && titleOverLimit && (
                  <span className="ct-field-error">标题超出 20 字，填入前需精简。</span>
                )}
              </label>

              <label className="ct-field">
                <span className="ct-field-label">
                  <span>{bodyFieldLabel}</span>
                  <span className="ct-char-count">
                    {isKuaishouPhoto
                      ? `含标题 ${photoCaptionLength} / ${KUAISHOU_PHOTO_CAPTION_MAX} 字`
                      : platform.platform === 'kuaishou' && isWebVideo
                      ? `合并 ${kuaishouCombinedChars} / ${KUAISHOU_LIMITS.maxCaptionWithTagsChars} 字`
                      : platform.platform === 'wechat-channels'
                        ? `合并 ${wechatChannelsCombinedChars} / ${WECHAT_CHANNELS_LIMITS.maxDescriptionWithTagsChars} 字`
                        : platform.platform === 'tiktok'
                          ? `合并 ${tiktokCombinedChars} / ${TIKTOK_LIMITS.maxCaptionChars} 字`
                          : `${Array.from(draft.body).length} 字 · ${paragraphs.length} 段`}
                  </span>
                </span>
                <textarea
                  className={`ct-textarea gc-molten-hover gc-clay-input ${platform.platform === 'csdn' || platform.platform === 'devto' || platform.platform === 'juejin' || platform.platform === 'zhihu' ? 'is-mono' : ''}`}
                  rows={platform.platform === 'csdn' || platform.platform === 'devto' || platform.platform === 'juejin' || platform.platform === 'zhihu' ? 10 : 7}
                  value={draft.body}
                  placeholder={platform.platform === 'devto' ? 'Write or generate English Markdown content…' : '输入或由 AI 生成稿件正文…'}
                  onChange={(event) => patch({ body: event.target.value })}
                />
              </label>

              {isKuaishouPhoto && busy.compressing && (
                <div className="ct-kuaishou-compress-banner is-working" role="status">
                  <span>正在智能压缩快手图文至 500 字以内（将自动保留原稿版本）…</span>
                </div>
              )}

              {isKuaishouPhoto && !busy.compressing && photoOverLimit && (
                <span className="ct-field-hint is-auto-compress" role="status">
                  纯文本含标题 {photoCaptionLength} / {KUAISHOU_PHOTO_CAPTION_MAX} 字：填入时将自动调用 AI 智能压缩并保留原稿版本。
                </span>
              )}

              {isKuaishouPhoto && !busy.compressing && kuaishouRestore && onRestoreKuaishouOriginal && (
                <div className="ct-kuaishou-compress-banner is-done" role="status">
                  <span>
                    已智能压缩（{kuaishouRestore.originalLength} → {kuaishouRestore.compressedLength} 字），原稿已保存在版本历史。
                  </span>
                  <button
                    type="button"
                    className="ct-btn ct-btn-soft ct-btn-xs"
                    disabled={anyBusy}
                    onClick={() => onRestoreKuaishouOriginal(kuaishouRestore.originalRevisionId)}
                  >
                    恢复原文
                  </button>
                </div>
              )}

              <div className="ct-field">
                <span className="ct-field-label">
                  <span>话题标签</span>
                  <span className="ct-char-count">
                    {draft.topics.length}
                    {platform.platform === 'kuaishou'
                      ? ` / ${KUAISHOU_LIMITS.maxTags}`
                      : platform.platform === 'douyin'
                        ? ` / ${DOUYIN_LIMITS.maxTags}`
                        : platform.platform === 'wechat-channels'
                          ? ` / ${WECHAT_CHANNELS_LIMITS.maxTags}`
                          : platform.platform === 'devto'
                            ? ` / ${DEVTO_LIMITS.maxTags}`
                            : platform.platform === 'tiktok'
                              ? ` / ${TIKTOK_LIMITS.maxTags}`
                              : ''}
                  </span>
                </span>
                <div className="ct-topic-row">
                  {draft.topics.map((topic) => (
                    <span key={topic} className="ct-topic-chip">
                      <span>#{topic}</span>
                      <button
                        type="button"
                        aria-label={`移除话题 ${topic}`}
                        onClick={() => patch({ topics: draft.topics.filter((item) => item !== topic) })}
                      >
                        <CreatorIcon name="close" size={11} />
                      </button>
                    </span>
                  ))}
                  <span className="ct-topic-add">
                    <input
                      className="ct-topic-input"
                      value={topicInput}
                      placeholder="添加话题…"
                      onChange={(event) => setTopicInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter') return;
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                        event.preventDefault();
                        addTopic();
                      }}
                    />
                    <button type="button" className="ct-icon-btn" aria-label="添加话题" onClick={addTopic}>
                      <CreatorIcon name="plus" size={13} />
                    </button>
                  </span>
                </div>
              </div>

              {videoValidation && !videoValidation.valid && (
                <div className="ct-field-error" role="status">
                  {videoValidation.errors.join('；')}
                </div>
              )}
              {devtoValidation && !devtoValidation.valid && (
                <div className="ct-field-error" role="status">
                  {devtoValidation.errors.join('；')}
                </div>
              )}
            </div>

            <aside className="ct-edit-notes">
              <div className="ct-notes-head">
                <h4>关联素材</h4>
                <span className="ct-count-badge">{boundNotes.length} / {notes.length}</span>
                {onOpenMaterials && (
                  <button type="button" className="ct-quicklink-btn gc-molten-hover" onClick={onOpenMaterials}>
                    <CreatorIcon name="image" size={12} />
                    <span>打开素材</span>
                  </button>
                )}
              </div>
              <div className="ct-bound-note-list">
                {notes.length === 0 && <span className="ct-inline-muted">暂无素材</span>}
                {notes.map((note) => (
                  <MaterialPreviewCard
                    key={note.id}
                    note={note}
                    selected={isSelectedNote(note)}
                    onToggle={() => onToggleNoteBinding(note.id)}
                  />
                ))}
              </div>
            </aside>
          </div>

          {actions && (
            <section className="ct-platform-actions" aria-label={`${platform.displayName}平台操作`}>
              <div className="ct-native-toolbar-meta">
                {actions.verifyState && (
                  <span className={`ct-verify-pill ${actions.verifyState === 'ok' ? 'is-ok' : 'is-warn'}`}>
                    {actions.verifyState === 'ok' ? '已核对通过' : '待重开核对'}
                  </span>
                )}
                <button className="ct-toolbar-ghost-btn gc-molten-hover" type="button" onClick={actions.onCopyBody}>
                  复制正文
                </button>
                <button className="ct-toolbar-ghost-btn gc-molten-hover" type="button" onClick={actions.onOpenReview}>
                  核对与版本
                </button>
              </div>
              <div className="ct-native-action-grid">
                {isYouTube ? (
                  <>
                    {actions.onStartYouTubeOAuth && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onStartYouTubeOAuth}
                      >
                        {actions.youtubeAuthorized ? '重新授权频道' : '系统浏览器授权'}
                      </button>
                    )}
                    {actions.onFocusYouTubeCard && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onFocusYouTubeCard}
                      >
                        查看私密上传卡
                      </button>
                    )}
                    {actions.canRetryYouTubeThumbnail && actions.onRetryYouTubeThumbnail && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onRetryYouTubeThumbnail}
                      >
                        仅重试封面
                      </button>
                    )}
                    {actions.onOpenOfficialCreatorPage && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onOpenOfficialCreatorPage}
                      >
                        打开 YouTube Studio
                      </button>
                    )}
                    {actions.onExportPublishBundle && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onExportPublishBundle}
                      >
                        导出发布包
                      </button>
                    )}
                  </>
                ) : isTikTok ? (
                  <>
                    {actions.onFocusNativeCard && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onFocusNativeCard}
                      >
                        查看 TikTok 收件箱卡
                      </button>
                    )}
                    {actions.onExportPublishBundle && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onExportPublishBundle}
                      >
                        导出发布包
                      </button>
                    )}
                    {actions.onOpenOfficialCreatorPage && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onOpenOfficialCreatorPage}
                      >
                        打开 TikTok Studio
                      </button>
                    )}
                  </>
                ) : isPhotoOrArticle ? (
                  <span className="ct-inline-muted">写入后请在右侧图文编辑页核对和存稿，不走视频投稿。</span>
                ) : isWebVideo ? (
                  <>
                    {actions.onCheckVideoUpload && (
                      <button className="ct-toolbar-btn" type="button" disabled={actions.disabled}
                        title="只读取正在显示的投稿页，不刷新、不重新选文件，也不会保存或发布"
                        onClick={actions.onCheckVideoUpload}>
                        核对视频上传
                      </button>
                    )}
                    {actions.draftSupported && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onSaveWorkspaceDraft}
                      >
                        存网页草稿
                      </button>
                    )}
                    {(actions.draftSupported || actions.verifyState) && (
                      <>
                        <button
                          className="ct-toolbar-btn"
                          type="button"
                          disabled={actions.disabled}
                          onClick={actions.onOpenDraftBox}
                        >
                          打开草稿箱
                        </button>
                        <button
                          className="ct-toolbar-btn"
                          type="button"
                          disabled={actions.disabled}
                          onClick={actions.onVerifyReopened}
                        >
                          核对重开页
                        </button>
                      </>
                    )}
                    <button
                      className="ct-toolbar-btn"
                      type="button"
                      disabled={actions.disabled}
                      onClick={actions.onOpenEditorPage}
                    >
                      回到发布页
                    </button>
                    {actions.onOpenOfficialCreatorPage && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onOpenOfficialCreatorPage}
                      >
                        打开官方创作页
                      </button>
                    )}
                    {actions.onExportPublishBundle && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onExportPublishBundle}
                      >
                        导出发布包
                      </button>
                    )}
                  </>
                ) : isNativeArticle ? (
                  <>
                    {actions.onFocusNativeCard && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onFocusNativeCard}
                      >
                        {isDevto ? '查看 DEV 草稿卡' : '查看公众号图文卡'}
                      </button>
                    )}
                    {actions.onExportPublishBundle && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onExportPublishBundle}
                      >
                        导出发布包
                      </button>
                    )}
                    <button
                      className="ct-toolbar-btn"
                      type="button"
                      disabled={actions.disabled}
                      onClick={actions.onOpenEditorPage}
                    >
                      {isDevto ? '打开 DEV 控制台' : '打开公众号后台'}
                    </button>
                  </>
                ) : (
                  <>
                    <button className="ct-toolbar-btn gc-molten-hover" type="button" disabled={actions.disabled || !editorReady}
                      title="保存右侧网页当前内容，不会自动填入左侧稿件，也不会发布" onClick={actions.onSaveWorkspaceDraft}>
                      存网页草稿
                    </button>
                    <button className="ct-toolbar-btn gc-molten-hover" type="button" disabled={actions.disabled} onClick={actions.onOpenDraftBox}>
                      打开草稿箱
                    </button>
                    <button className="ct-toolbar-btn gc-molten-hover" type="button" disabled={actions.disabled} onClick={actions.onVerifyReopened}>
                      核对重开页
                    </button>
                    <button className="ct-toolbar-btn gc-molten-hover" type="button" disabled={actions.disabled} onClick={actions.onOpenEditorPage}>
                      打开新编辑页
                    </button>
                    {platform.platform === 'csdn' && actions.onOpenCsdnRichEditor && (
                      <button className="ct-toolbar-btn gc-molten-hover" type="button"
                        disabled={actions.disabled || !canOpenCsdnRichFallback(draft)}
                        title={canOpenCsdnRichFallback(draft)
                          ? '新版备用入口：正文按纯文本填入，不转换 Markdown；最多一张正文图片。不自动保存。'
                          : '富文本备用入口仅支持纯文本或一张正文图片，不支持多图、内联图、封面或视频。'}
                        onClick={actions.onOpenCsdnRichEditor}>
                        打开富文本备用页
                      </button>
                    )}
                    {platform.platform === 'zhihu' && (
                      <button className="ct-toolbar-btn gc-molten-hover" type="button"
                        onClick={() => void window.gaoChuangApi.openExternalUrl(ZHIHU_CREATOR_HOME_URL)}>
                        在浏览器打开创作中心
                      </button>
                    )}
                    {actions.onExportPublishBundle && (
                      <button
                        className="ct-toolbar-btn"
                        type="button"
                        disabled={actions.disabled}
                        onClick={actions.onExportPublishBundle}
                      >
                        导出发布包
                      </button>
                    )}
                  </>
                )}
              </div>
              <form
                className="ct-rewrite-bar gc-molten-hover gc-clay-input"
                onSubmit={(event) => {
                  event.preventDefault();
                  const formEl = event.currentTarget;
                  const form = new FormData(formEl);
                  const instruction = String(form.get('instruction') ?? '').trim();
                  const paragraph = String(form.get('paragraph') ?? '');
                  if (instruction) {
                    actions.onRewrite(instruction, paragraph ? Number(paragraph) - 1 : null);
                    formEl.reset();
                  }
                }}
              >
                <input
                  ref={rewriteInputRef}
                  className="ct-rewrite-input"
                  name="instruction"
                  aria-label="改写指令"
                  placeholder="输入定向改写指令…"
                  required
                />
                <span className="ct-rewrite-divider" aria-hidden="true" />
                <input
                  className="ct-rewrite-para"
                  name="paragraph"
                  type="number"
                  min={1}
                  aria-label="段落序号（选填）"
                  title="段落序号（选填，留空改写全文）"
                  placeholder="段落"
                />
                <button className="ct-rewrite-submit gc-molten-hover gc-neutral-button" type="submit" disabled={actions.disabled}>
                  改写
                </button>
              </form>
            </section>
          )}

          <footer className="ct-edit-foot">
            {delivery && (
              <div className={`ct-delivery-inline is-${delivery.tone}`} role="status">
                <strong>{DELIVERY_STEP_LABEL[delivery.step]}</strong>
                <span>{delivery.message}</span>
                {!!delivery.manualSteps?.length && (
                  <details className="ct-delivery-help">
                    <summary>查看可用操作</summary>
                    <ul>{delivery.manualSteps.map((step, index) => <li key={index}>{step}</li>)}</ul>
                  </details>
                )}
              </div>
            )}
            <div className="ct-inline-actions">
              {onRequestReopenDraft && (
                <button
                  type="button"
                  className="ct-btn ct-btn-ghost ct-btn-sm"
                  disabled={anyBusy}
                  onClick={onRequestReopenDraft}
                >
                  <CreatorIcon name="restore" size={13} />
                  重新打开
                </button>
              )}
              <button
                type="button"
                className="ct-btn ct-btn-soft ct-btn-sm gc-molten-hover gc-neutral-button"
                disabled={anyBusy || Boolean(actions?.disabled) || !hasContent}
                title="把左侧稿件存入稿窗的本地版本，不改右侧网页"
                onClick={onSaveDraft}
              >
                <CreatorIcon name="check" size={13} />
                {delivery?.step === 'local' && delivery.tone === 'pending' ? '保存中…' : '保存本地版本'}
              </button>
            </div>

            <div className="ct-inline-actions ct-edit-foot-primary">
              {!actions && onOpenWorkspaceCard ? (
                <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" disabled={anyBusy} onClick={onOpenWorkspaceCard}>
                  <CreatorIcon name="editor" size={13} />打开工作卡
                </button>
              ) : isYouTube ? (
                <button
                  type="button"
                  className="ct-btn ct-btn-primary ct-btn-sm"
                  disabled={!actions?.onFocusYouTubeCard}
                  title="在右侧 YouTube 卡片核对预览、频道与私密可见性后确认上传"
                  onClick={() => actions?.onFocusYouTubeCard?.()}
                >
                  <CreatorIcon name="video" size={13} />
                  前往私密上传卡
                </button>
              ) : isTikTok ? (
                <button
                  type="button"
                  className="ct-btn ct-btn-primary ct-btn-sm"
                  disabled={!actions?.onFocusNativeCard}
                  title="在右侧 TikTok 卡片配置授权、分块上传视频至 TikTok 收件箱或导出发布包"
                  onClick={() => actions?.onFocusNativeCard?.()}
                >
                  <CreatorIcon name="video" size={13} />
                  前往 TikTok 收件箱卡
                </button>
              ) : isNativeArticle ? (
                <button
                  type="button"
                  className="ct-btn ct-btn-primary ct-btn-sm"
                  disabled={!actions?.onFocusNativeCard}
                  title={isDevto ? '在右侧 DEV 卡片核对未发布草稿并同步至 Forem' : '在右侧公众号卡片核对封面与正文后存入草稿箱'}
                  onClick={() => actions?.onFocusNativeCard?.()}
                >
                  <CreatorIcon name="editor" size={13} />
                  {isDevto ? '前往 DEV 草稿卡' : '前往公众号卡片'}
                </button>
              ) : (
                <>
                  {platform.platform === 'xhs' && !draft.videoAssetId && xhsImageIds.length === 0 && (
                    <>
                      <span className="ct-fill-hint">未选配图，纯文字将填入「写长文」；若走「图文」请先配图</span>
                      {onImportImages && <button type="button" className="ct-btn ct-btn-soft ct-btn-sm"
                        disabled={Boolean(busy.fill)} onClick={onImportImages}>选小红书配图</button>}
                    </>
                  )}
                  {platform.platform === 'csdn' && actions?.csdnRichActive && (
                    <span className="ct-fill-hint">富文本仅支持纯文字和一张正文图，不转换 Markdown。</span>
                  )}
                  {nextWebAction.action !== 'fill' && (
                    <span className="ct-fill-hint">{nextWebAction.hint}</span>
                  )}
                  <button
                    type="button"
                    className="ct-btn ct-btn-primary ct-btn-sm gc-molten-hover gc-neutral-button"
                    disabled={nextWebAction.action !== 'fill' && nextWebAction.action !== 'open-editor'}
                    title={nextWebAction.hint}
                    onClick={nextWebAction.action === 'open-editor' ? actions?.onOpenEditorPage : onExplicitFillWebpage}
                  >
                    <CreatorIcon name="editor" size={13} />
                    {busy.compressing ? '正在智能压缩…' : busy.fill ? '填入中…' : nextWebAction.action === 'open-editor' ? '打开编辑页' : '填入编辑页'}
                  </button>
                </>
              )}
            </div>
          </footer>
        </div>
      )}
    </section>
  );
};

export const EditorModule = ({
  platforms,
  singlePlatformId,
  drafts,
  notes,
  videoNotes,
  images = [],
  activeRun,
  latestResults,
  materialContent,
  pendingCandidates,
  reviewedAt = {},
  busyByPlatform = {},
  reopenRequests = {},
  onEditDraft,
  onToggleNoteBinding,
  onAcceptCandidate,
  onDismissCandidate,
  onExplicitFillWebpage,
  onSaveDraft,
  onRequestReopenDraft,
  onConfirmReopenDraft,
  onCancelReopenDraft,
  onRetryPlatform,
  onCancelPlatform,
  onOpenMaterials,
  onImportVideo,
  onImportImages,
  onImportXhsImages,
  platformActions = {},
  notice,
  noticeOk,
  noticeLocalPreview,
  noticePlatform,
  deliveryFeedback = {},
  onOpenWorkspaceCard,
  kuaishouRestore,
  onRestoreKuaishouOriginal
}: EditorModuleProps) => {
  const resolvedVideoNotes = videoNotes ?? notes.filter((n) => n.kind === 'video');
  const runId = activeRun?.requestId ?? null;
  const [expansion, setExpansion] = useState<{
    runId: string | null;
    byPlatform: Partial<Record<PlatformId, boolean>>;
  }>({ runId: null, byPlatform: {} });
  const expansionOverrides = expansion.runId === runId ? expansion.byPlatform : {};
  const isOpen = (platform: PlatformId) =>
    expansionOverrides[platform] ?? (activeRun?.platformIds.includes(platform) ?? true);

  const runningCount = platforms.filter((platform) => {
    const status = activeRun?.results[platform.platform]?.status;
    return status === 'running' || status === 'pending';
  }).length;
  const candidateCount = platforms.filter((platform) => pendingCandidates[platform.platform]).length;
  const reopenCount = platforms.filter((platform) => reopenRequests[platform.platform]).length;

  const hasTopBar = !singlePlatformId && (runningCount > 0 || candidateCount > 0 || reopenCount > 0);
  const shownPlatforms = singlePlatformId ? platforms.filter(({ platform }) => platform === singlePlatformId) : platforms;

  return (
    <div className={`ct-editor${singlePlatformId ? ' ct-single-editor' : ''}`}>
      {hasTopBar && (
        <div className="ct-editor-topbar">
          {(runningCount > 0 || candidateCount > 0 || reopenCount > 0) && (
            <div className="ct-editor-live-badges">
              {runningCount > 0 && (
                <span className="ct-status-pill is-testing">
                  <span className="ct-status-dot is-spinning" aria-hidden="true" />
                  {runningCount} 运行中
                </span>
              )}
              {candidateCount > 0 && (
                <span className="ct-status-pill is-warn">{candidateCount} 待接受</span>
              )}
              {reopenCount > 0 && (
                <span className="ct-status-pill is-warn">{reopenCount} 待重开</span>
              )}
            </div>
          )}
        </div>
      )}

      {shownPlatforms.length === 0 ? (
        <div className="ct-empty-panel">
          <span className="ct-empty-icon">
            <CreatorIcon name="editor" size={24} />
          </span>
          <h3>暂无已打开平台</h3>
          <p>在右侧工作区打开平台卡片后即可在此编辑。</p>
        </div>
      ) : (
        <div className="ct-edit-list">
          {shownPlatforms.map((platform) => (
            <PlatformEditCard
              key={platform.platform}
              platform={platform}
              draft={drafts[platform.platform] ?? emptyDraft(platform.platform)}
              notes={notes}
              videoNotes={resolvedVideoNotes}
              images={images}
              result={activeRun?.results[platform.platform] ?? latestResults?.[platform.platform] ?? null}
              candidate={pendingCandidates[platform.platform] ?? null}
              reviewedAt={reviewedAt[platform.platform] ?? null}
              busy={busyByPlatform[platform.platform] ?? {}}
              reopenRequest={reopenRequests[platform.platform] ?? null}
              single={Boolean(singlePlatformId)}
              open={Boolean(singlePlatformId) || isOpen(platform.platform)}
              onToggleOpen={() =>
                setExpansion({
                  runId,
                  byPlatform: { ...expansionOverrides, [platform.platform]: !isOpen(platform.platform) }
                })
              }
              onEditDraft={(next) => onEditDraft(platform.platform, next)}
              onToggleNoteBinding={(noteId) => onToggleNoteBinding(noteId, platform.platform)}
              onAcceptCandidate={() => onAcceptCandidate(platform.platform)}
              onDismissCandidate={() => onDismissCandidate(platform.platform)}
              onExplicitFillWebpage={() => onExplicitFillWebpage(platform.platform)}
              onSaveDraft={() => onSaveDraft(platform.platform)}
              onRequestReopenDraft={
                onRequestReopenDraft ? () => onRequestReopenDraft(platform.platform) : undefined
              }
              onConfirmReopenDraft={
                onConfirmReopenDraft ? () => onConfirmReopenDraft(platform.platform) : undefined
              }
              onCancelReopenDraft={
                onCancelReopenDraft ? () => onCancelReopenDraft(platform.platform) : undefined
              }
              onRetryPlatform={onRetryPlatform ? () => onRetryPlatform(platform.platform) : undefined}
              onCancelPlatform={onCancelPlatform ? () => onCancelPlatform(platform.platform) : undefined}
              onOpenMaterials={onOpenMaterials}
              onImportVideo={onImportVideo}
              onImportImages={platform.platform === 'xhs' ? onImportXhsImages ?? onImportImages : onImportImages}
              actions={platformActions[platform.platform]}
              notice={noticePlatform === platform.platform ? notice : null}
              noticeOk={noticeOk}
              noticeLocalPreview={noticeLocalPreview}
              delivery={deliveryFeedback[platform.platform]}
              onOpenWorkspaceCard={onOpenWorkspaceCard ? () => onOpenWorkspaceCard(platform.platform) : undefined}
              materialContent={materialContent}
              kuaishouRestore={platform.platform === 'kuaishou' ? kuaishouRestore : null}
              onRestoreKuaishouOriginal={platform.platform === 'kuaishou' ? onRestoreKuaishouOriginal : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
};
