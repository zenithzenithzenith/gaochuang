import fs from 'node:fs';
import { atomicWriteBytesSync } from './project-disk-store';
import { isOnboardingPlatform, type OnboardingMark, type OnboardingPlatform, type OnboardingState } from '../shared/onboarding-contract';

export function freshOnboarding(): OnboardingState {
  return { version: 1, phase: 'choose', selected: [], marks: {}, explained: [], active: null };
}

export function normalizeOnboardingSelection(value: unknown): OnboardingPlatform[] {
  return Array.isArray(value) ? [...new Set(value.filter(isOnboardingPlatform))] : [];
}

export function loadOnboarding(file: string, existing: boolean): OnboardingState | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return existing ? null : freshOnboarding();
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // A marker exists: this profile was on the first-run path. Never fall through to the workbench.
    return freshOnboarding();
  }
  if (!raw || typeof raw !== 'object' || !('version' in raw)) return freshOnboarding();
  if (raw.version !== 1) throw new Error('首次引导记录的版本不受支持，原记录未改动。');
  const selected = normalizeOnboardingSelection('selected' in raw ? raw.selected : null);
  if (!selected.length) return freshOnboarding();
  const marks: Partial<Record<OnboardingPlatform, OnboardingMark>> = {};
  const source = 'marks' in raw && raw.marks && typeof raw.marks === 'object' ? raw.marks as Record<string, unknown> : {};
  for (const id of selected) if (source[id] === 'ready') marks[id] = 'ready';

  const phase = 'phase' in raw ? raw.phase : 'choose';
  const hasExplanationRecord = 'explained' in raw && Array.isArray(raw.explained);
  // A completed, nonempty pre-update profile must not be taken over. The old
  // incomplete "finish" could be reached by bypassing all explanations; it is
  // never treated as completed in the new guide.
  const explained = (!hasExplanationRecord && phase === 'done'
    ? selected : normalizeOnboardingSelection('explained' in raw ? raw.explained : null))
    .filter(id => selected.includes(id));
  const active = 'active' in raw && isOnboardingPlatform(raw.active) && selected.includes(raw.active)
    ? raw.active : selected.find(id => !explained.includes(id)) ?? selected[0];
  const state = { version: 1 as const, selected, marks, explained, active };
  if (phase === 'choose') return { ...state, phase };
  if ((phase === 'done' || phase === 'finish') && canFinishOnboarding(state)) return { ...state, phase };
  const next = explained.includes(active) ? selected.find(id => !explained.includes(id)) ?? active : active;
  return { ...state, phase: 'login', active: phase === 'login' ? active : next };
}

export function saveOnboarding(file: string, state: OnboardingState) {
  atomicWriteBytesSync(file, Buffer.from(JSON.stringify(state, null, 2) + '\n', 'utf8'));
}

export function withOnboardingSelection(state: OnboardingState, selected: OnboardingPlatform[]): OnboardingState {
  const marks = Object.fromEntries(selected.flatMap(id => state.marks[id] ? [[id, state.marks[id]]] : []));
  return { ...state, selected, marks, explained: state.explained.filter(id => selected.includes(id)),
    active: state.active && selected.includes(state.active) ? state.active : selected[0] ?? null };
}

export function canFinishOnboarding(state: Pick<OnboardingState, 'selected' | 'explained'>): boolean {
  return state.selected.length > 0 && state.selected.every(id => state.explained.includes(id));
}

export function acknowledgeOnboardingExplanation(state: OnboardingState): OnboardingState | null {
  if (state.phase !== 'login' || !state.active || !state.selected.includes(state.active)) return null;
  const explained = [...new Set([...state.explained, state.active])];
  const upcoming = state.selected.find(id => !explained.includes(id));
  return { ...state, explained, phase: upcoming ? 'login' : 'finish', active: upcoming ?? state.active };
}
