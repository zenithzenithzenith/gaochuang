import fs from 'node:fs';
import { atomicWriteBytesSync } from './project-disk-store';
import { isOnboardingPlatform, type OnboardingMark, type OnboardingPlatform, type OnboardingState } from '../shared/onboarding-contract';

export function freshOnboarding(): OnboardingState {
  return {version:1,phase:'choose',selected:[],marks:{},active:null};
}
export function normalizeOnboardingSelection(value: unknown): OnboardingPlatform[] {
  return Array.isArray(value) ? [...new Set(value.filter(isOnboardingPlatform))] : [];
}
export function loadOnboarding(file: string, existing: boolean): OnboardingState | null {
  if (!fs.existsSync(file)) return existing ? null : freshOnboarding();
  try {
    const raw: unknown=JSON.parse(fs.readFileSync(file,'utf8'));
    if (!raw || typeof raw!=='object' || !('version' in raw) || raw.version!==1 || !('phase' in raw) ||
        (raw.phase!=='choose' && raw.phase!=='login' && raw.phase!=='finish' && raw.phase!=='done')) return null;
    const selected=normalizeOnboardingSelection('selected' in raw ? raw.selected : null);
    const marks: Partial<Record<OnboardingPlatform,OnboardingMark>>={};
    const source='marks' in raw && raw.marks && typeof raw.marks==='object' ? raw.marks as Record<string,unknown> : {};
    for(const id of selected) {
      const mark=source[id];
      if (mark==='ready'||mark==='skipped') marks[id]=mark;
    }
    const active='active' in raw && isOnboardingPlatform(raw.active) && selected.includes(raw.active) ? raw.active : selected[0]??null;
    return {version:1,phase:raw.phase==='login'&&!active?'choose':raw.phase,selected,marks,active};
  } catch {
    // Never replace an unreadable marker or assume a pre-existing profile is new.
    return null;
  }
}
export function saveOnboarding(file: string, state: OnboardingState) {
  atomicWriteBytesSync(file,Buffer.from(JSON.stringify(state,null,2)+'\n','utf8'));
}
export function withOnboardingSelection(state: OnboardingState, selected: OnboardingPlatform[]): OnboardingState {
  const marks=Object.fromEntries(selected.flatMap(id=>state.marks[id] ? [[id,state.marks[id]]] : []));
  return {...state,selected,marks,active:state.active && selected.includes(state.active)?state.active:selected[0]??null};
}
