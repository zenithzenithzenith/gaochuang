import fs from 'node:fs';
import path from 'node:path';
import {
  composeKuaishouCaption,
  composeTikTokCaption,
  composeWechatChannelsDescription,
  deriveWechatChannelsShortTitle,
  OFFICIAL_CREATOR_URLS,
  PLATFORM_DISPLAY_NAMES,
  type PlatformDraft,
  type VideoDraftMedia,
  type VideoExportBundleResult,
  type VideoPlatformId
} from '../../shared/types';

function makeFolderTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function sanitizeFileSegment(raw: string, fallback: string): string {
  const cleaned = (raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
  return cleaned || fallback;
}

function buildUtf8CaptionText(
  platform: VideoPlatformId,
  draft: PlatformDraft,
  videoFileName: string | null,
  coverFileName: string | null
): string {
  const tags = Array.isArray(draft.topics)
    ? draft.topics.map((t) => t.replace(/^#+/, '').trim()).filter(Boolean)
    : [];
  const tagLine = tags.map((t) => `#${t}`).join(' ');
  const lines: string[] = [
    `平台：${PLATFORM_DISPLAY_NAMES[platform]} (${platform})`,
    `官方创作页：${OFFICIAL_CREATOR_URLS[platform]}`,
    `视频文件：${videoFileName || '（未绑定本地视频）'}`,
    `封面文件：${coverFileName || '（未绑定自定义封面）'}`,
    ''
  ];

  if (platform === 'kuaishou') {
    const merged = composeKuaishouCaption(draft.title, draft.body);
    const fullCaption = tagLine ? `${merged}\n${tagLine}`.trim() : merged;
    lines.push('=== 快手合并文案（可直接整段粘贴至快手「描述」框） ===');
    lines.push(fullCaption);
    lines.push('');
  }

  if (platform === 'wechat-channels') {
    const merged = composeWechatChannelsDescription(draft.title, draft.body);
    const fullCaption = tagLine ? `${merged}\n${tagLine}`.trim() : merged;
    const shortTitleCandidate = deriveWechatChannelsShortTitle(draft.title);
    lines.push('=== 微信视频号描述文案（可直接整段粘贴至视频号「视频描述」框） ===');
    lines.push(fullCaption);
    lines.push('');
    lines.push('=== 短标题候选（6-16 字，选填） ===');
    lines.push(shortTitleCandidate || '（当前标题不足 6 字，留空不强行补字）');
    lines.push('');
  }

  if (platform === 'tiktok') {
    const tiktokCaption = composeTikTokCaption(draft.title, draft.body, tags);
    lines.push('=== TikTok 合并文案（可直接粘贴至 TikTok 收件箱草稿或 TikTok Studio） ===');
    lines.push(tiktokCaption);
    lines.push('');
  }

  lines.push('=== 标题 ===');
  lines.push(draft.title || '');
  lines.push('');
  lines.push('=== 简介 / 正文 ===');
  lines.push(draft.body || '');
  lines.push('');
  lines.push('=== 话题 / 标签 ===');
  lines.push(tagLine);
  lines.push('');
  if (platform === 'bilibili') {
    lines.push('=== B 站人工确认清单 ===');
    lines.push('分区、原创/转载声明、最终投稿需作者在 B 站官方页面亲自完成，稿窗仅填表不发布。');
    lines.push('B 站选择器证据仍为 simulated（未取得登录后真实页面证据），如需自动填表请先人工实测。');
    lines.push('');
  }
  if (platform === 'wechat-channels') {
    lines.push('=== 微信视频号人工确认清单 ===');
    lines.push('登录验证（扫码/实名验证）、原创声明与最终发表需由作者本人在微信视频号官方页面亲自完成。');
    lines.push('如需草稿核对，请点击「保存草稿」后从视频号草稿箱重新打开同一条草稿再执行读回核对。');
    lines.push('');
  }
  if (platform === 'youtube') {
    lines.push('=== YouTube 私密上传说明 ===');
    lines.push('稿窗仅通过桌面 OAuth 上传为"私密"，公开/不公开/定时发布由作者在 Studio 后台亲自切换。');
    lines.push('');
  }
  if (platform === 'tiktok') {
    lines.push('=== TikTok 收件箱与 Studio 人工确认清单 ===');
    lines.push('稿窗仅通过官方 video.upload 权限将视频上传至 TikTok 收件箱（或由作者在 TikTok Studio 手动上传）；');
    lines.push('文案粘贴、封面选择、音乐/可见范围与最终发布均由作者本人在 TikTok App / TikTok Studio 完成。');
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Exports a self-contained fallback publish bundle (video + optional cover + UTF-8 caption + manifest.json)
 * so authors can complete publishing on the official creator page whenever embedded login or auto-fill is unavailable.
 */
export async function exportVideoPublishBundle(
  platform: VideoPlatformId,
  draft: PlatformDraft,
  media: VideoDraftMedia,
  exportsRootDir: string
): Promise<VideoExportBundleResult> {
  try {
    const titlePart = sanitizeFileSegment(draft.title, platform);
    const bundleName = `${platform}-${makeFolderTimestamp()}-${titlePart}`;
    const bundleDir = path.join(path.resolve(exportsRootDir), bundleName);
    await fs.promises.mkdir(bundleDir, { recursive: true });

    let exportedVideoPath: string | undefined;
    let exportedVideoName: string | null = null;
    if (media.videoPath && fs.existsSync(media.videoPath)) {
      const targetName = sanitizeFileSegment(
        media.videoName || path.basename(media.videoPath),
        `video${path.extname(media.videoPath) || '.mp4'}`
      );
      const ext = path.extname(media.videoPath);
      const finalName = ext && !targetName.toLowerCase().endsWith(ext.toLowerCase()) ? `${targetName}${ext}` : targetName;
      exportedVideoPath = path.join(bundleDir, finalName);
      await fs.promises.copyFile(media.videoPath, exportedVideoPath);
      exportedVideoName = finalName;
    }

    let exportedCoverPath: string | undefined;
    let exportedCoverName: string | null = null;
    if (media.coverPath && fs.existsSync(media.coverPath)) {
      const targetName = sanitizeFileSegment(
        media.coverName || path.basename(media.coverPath),
        `cover${path.extname(media.coverPath) || '.png'}`
      );
      const ext = path.extname(media.coverPath);
      const finalName = ext && !targetName.toLowerCase().endsWith(ext.toLowerCase()) ? `${targetName}${ext}` : targetName;
      exportedCoverPath = path.join(bundleDir, finalName);
      await fs.promises.copyFile(media.coverPath, exportedCoverPath);
      exportedCoverName = finalName;
    }

    const captionFilePath = path.join(bundleDir, 'caption.txt');
    const captionText = buildUtf8CaptionText(platform, draft, exportedVideoName, exportedCoverName);
    await fs.promises.writeFile(captionFilePath, captionText, 'utf8');

    const manifestFilePath = path.join(bundleDir, 'manifest.json');
    const manifest = {
      platform,
      platformDisplayName: PLATFORM_DISPLAY_NAMES[platform],
      officialCreatorUrl: OFFICIAL_CREATOR_URLS[platform],
      exportedAt: new Date().toISOString(),
      publishMode: 'manual_by_author',
      title: draft.title || '',
      description: draft.body || '',
      ...(platform === 'kuaishou' ? { mergedCaption: composeKuaishouCaption(draft.title, draft.body) } : {}),
      ...(platform === 'wechat-channels'
        ? {
            wechatDescription: composeWechatChannelsDescription(draft.title, draft.body),
            shortTitleCandidate: deriveWechatChannelsShortTitle(draft.title),
            authorManualFields: ['登录验证', '原创声明', '最终发布']
          }
        : {}),
      ...(platform === 'tiktok'
        ? {
            tiktokCaption: composeTikTokCaption(draft.title, draft.body, Array.isArray(draft.topics) ? draft.topics : []),
            authorManualFields: ['TikTok App / Studio 文案与封面', '音乐与可见范围', '最终发布']
          }
        : {}),
      tags: Array.isArray(draft.topics) ? draft.topics : [],
      videoFile: exportedVideoName,
      coverFile: exportedCoverName,
      captionFile: 'caption.txt'
    };
    await fs.promises.writeFile(manifestFilePath, JSON.stringify(manifest, null, 2), 'utf8');

    return {
      ok: true,
      platform,
      bundleDir,
      captionFilePath,
      manifestFilePath,
      ...(exportedVideoPath ? { videoFilePath: exportedVideoPath } : {}),
      ...(exportedCoverPath ? { coverFilePath: exportedCoverPath } : {}),
      message: `已导出${PLATFORM_DISPLAY_NAMES[platform]}发布包至 ${bundleDir}（含${exportedVideoName ? '视频、' : ''}${exportedCoverName ? '封面、' : ''}UTF-8 文案与清单）。`
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      platform,
      message: `导出${PLATFORM_DISPLAY_NAMES[platform]}发布包失败：${reason}`,
      error: reason
    };
  }
}
