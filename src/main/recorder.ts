import fs from 'node:fs';
import path from 'node:path';
import { desktopCapturer, type BaseWindow } from 'electron';
import type { RecordingSourceInfo } from '../shared/types';

export async function resolveWindowRecordingSource(
  mainWindow: BaseWindow | null,
  recordingsDir: string
): Promise<RecordingSourceInfo> {
  fs.mkdirSync(recordingsDir, { recursive: true });
  try {
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 160, height: 100 }
    });

    const targetTitle = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getTitle() : '稿窗';
    const mediaSourceId = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getMediaSourceId() : '';

    const matched =
      sources.find((s) => mediaSourceId && s.id === mediaSourceId) ||
      sources.find((s) => s.name === targetTitle) ||
      sources.find((s) => s.name.includes('稿窗')) ||
      sources[0];

    if (!matched) {
      return {
        ok: false,
        recordingsDir,
        error: '未检测到可录制的窗口源，请确认主窗口处于可见状态。'
      };
    }

    return {
      ok: true,
      sourceId: matched.id,
      sourceName: matched.name,
      recordingsDir
    };
  } catch (err) {
    return {
      ok: false,
      recordingsDir,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

export function saveRecordingFile(
  recordingsDir: string,
  fileName: string,
  data: Uint8Array
): { ok: boolean; savedPath?: string; error?: string } {
  try {
    fs.mkdirSync(recordingsDir, { recursive: true });
    const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const finalName = safeName.endsWith('.webm') ? safeName : `${safeName}.webm`;
    const targetPath = path.join(recordingsDir, finalName);
    fs.writeFileSync(targetPath, Buffer.from(data));
    return { ok: true, savedPath: targetPath };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
