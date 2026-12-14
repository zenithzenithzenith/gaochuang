import type { ProjectDocument } from './types';

export function youtubeVideoTargetKey(project: ProjectDocument | null | undefined): string | null {
  const draft = project?.drafts.youtube;
  if (!project || !draft?.videoAssetId) return null;
  const video = project.notes.find(note => note.id === draft.videoAssetId && note.kind === 'video');
  if (!video?.sourcePath) return null;
  return JSON.stringify(['youtube-target:v1', video.id, video.sourcePath, draft.title, draft.body, draft.topics]);
}

/** Match delivery evidence to the current draft, not just to the platform slot. */
export function nativeVideoDeliveryKey(project: ProjectDocument | null | undefined, platform: 'youtube' | 'tiktok'): string | null {
  const draft = project?.drafts[platform];
  if (!project || !draft?.videoAssetId) return null;
  const video = project.notes.find(note => note.id === draft.videoAssetId && note.kind === 'video');
  if (!video?.sourcePath) return null;
  const media = [video.id, video.sourcePath];
  // TikTok's inbox receives only the video. Its caption and cover remain local.
  if (platform === 'tiktok') return JSON.stringify(['tiktok:v1', ...media]);
  const cover = draft.coverAssetId ? project.material.images.find(image => image.id === draft.coverAssetId) : null;
  if (draft.coverAssetId && !cover?.path) return null;
  return JSON.stringify(['youtube:v1', youtubeVideoTargetKey(project), cover ? [cover.id, cover.path, cover.sizeBytes] : null]);
}

export function nativeVideoReceiptMatches(
  key: string | null,
  receipt?: { draftDeliveryKey?: string | null; videoContentHash?: string | null } | null
): boolean {
  return Boolean(key && receipt?.draftDeliveryKey === key && receipt.videoContentHash);
}
