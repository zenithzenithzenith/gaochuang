import type {
  AdapterResult,
  PlatformDraft,
  PlatformPageStatus,
  VideoDraftMedia,
  WebVideoPlatformId
} from '../../shared/types';

/**
 * Minimal WebContents-compatible interface shared by Electron WebContentsView
 * and offline DOM test harnesses (zero runtime Electron import required).
 */
export interface AdapterWebContentsLike {
  isDestroyed(): boolean;
  getURL(): string;
  loadURL(url: string): Promise<void>;
  executeJavaScript<T = unknown>(code: string, userGesture?: boolean): Promise<T>;
  channelsVideoTransport?: {
    arm(bytes: number, md5: string, token: string): Promise<boolean>;
    verified(token: string): Promise<boolean>;
  };
  debugger?: {
    isAttached(): boolean;
    attach(version: string): void;
    detach(): void;
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  };
}

export interface WebVideoDomSnapshot {
  url: string;
  state: PlatformPageStatus['state'];
  hasVideoInput: boolean;
  hasUploadButton: boolean;
  hasTitleInput: boolean;
  hasDescriptionEditor: boolean;
  hasCoverControl: boolean;
  hasDraftButton: boolean;
  draftButtonLabel: string;
  uploadState: 'idle' | 'uploading' | 'completed' | 'failed';
  hasMediaPreview: boolean;
  publishButtonEnabled: boolean;
  manualVerificationRequired: boolean;
  accessLimited?: boolean;
  titleValue: string;
  descriptionText: string;
  tags: string[];
  warnings: string[];
}

export interface WebVideoFillOptions {
  /** Override wait timeout for video upload completion in milliseconds (useful in tests). */
  uploadTimeoutMs?: number;
  /** Override poll interval in milliseconds (useful in tests). */
  pollIntervalMs?: number;
  /** Required consecutive positive polls for upload readiness (default 3; tests may use 1-2). */
  requiredStablePolls?: number;
  /** Override file input attachment hook for offline tests when CDP debugger is absent. */
  attachFiles?: (selector: string, filePaths: string[], pickLast?: boolean) => Promise<{ ok: boolean; error?: string }>;
  /** Override text insertion hook for offline tests when CDP debugger is absent. */
  insertText?: (text: string) => Promise<void>;
  /** Override key press hook for offline tests. */
  pressKey?: (key: string, modifiers?: number) => Promise<void>;
}

export interface WebVideoAdapter {
  readonly platform: WebVideoPlatformId;
  readonly uploadUrl: string;
  readonly draftBoxUrl: string;
  snapshotDom(wc: AdapterWebContentsLike): Promise<WebVideoDomSnapshot>;
  inspectPage(wc: AdapterWebContentsLike): Promise<AdapterResult>;
  fillDraft(
    wc: AdapterWebContentsLike,
    draft: PlatformDraft,
    media: VideoDraftMedia,
    options?: WebVideoFillOptions
  ): Promise<AdapterResult>;
  saveDraft(
    wc: AdapterWebContentsLike,
    draft: PlatformDraft,
    media: VideoDraftMedia
  ): Promise<AdapterResult>;
  verifyReopenedDraft(
    wc: AdapterWebContentsLike,
    draft: PlatformDraft,
    media: VideoDraftMedia
  ): Promise<AdapterResult>;
}
