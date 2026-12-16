export const ONBOARDING_PLATFORMS = ['xhs','douyin','wechat-channels','bilibili','kuaishou','zhihu','juejin','csdn'] as const;
export type OnboardingPlatform = typeof ONBOARDING_PLATFORMS[number];
export type OnboardingPhase = 'choose' | 'login' | 'finish' | 'done';
export type OnboardingMark = 'pending' | 'ready' | 'skipped';
export type OnboardingLive = 'idle' | 'loading' | 'login_required' | 'verification' | 'editor_ready' | 'unavailable';
export interface OnboardingState {
  version: 1;
  phase: OnboardingPhase;
  selected: OnboardingPlatform[];
  marks: Partial<Record<OnboardingPlatform, OnboardingMark>>;
  active: OnboardingPlatform | null;
}
export interface OnboardingView {
  setup: OnboardingState | null;
  live: OnboardingLive;
  nativeSeparate: boolean;
  nativeSupported: boolean;
}
export type OnboardingAction =
  | { kind: 'get' }
  | { kind: 'selection' | 'begin'; selected: OnboardingPlatform[] }
  | { kind: 'activate'; platform: OnboardingPlatform }
  | { kind: 'next'; skip: boolean }
  | { kind: 'later'; selected?: OnboardingPlatform[] }
  | { kind: 'choose' | 'resume' | 'retry' | 'open-official' }
  | { kind: 'finish'; openModel: boolean }
  | { kind: 'bounds'; rect: { x: number; y: number; width: number; height: number } | null };
export type OnboardingResponse = { view: OnboardingView; error?: string };
export interface OnboardingBridge {
  act(action: OnboardingAction): Promise<OnboardingResponse>;
  subscribe(listener: (view: OnboardingView) => void): () => void;
}
export function isOnboardingPlatform(value: unknown): value is OnboardingPlatform {
  return typeof value==='string' && (ONBOARDING_PLATFORMS as readonly string[]).includes(value);
}
