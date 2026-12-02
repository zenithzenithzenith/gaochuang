export type EntryId = 'workspace' | 'editor' | 'ai' | 'models' | 'versions';

export type SamplePlatformId = 'xhs' | 'csdn';

export type NoteKind = 'text' | 'link' | 'image' | 'video';

export type NoteTone = 'amber' | 'blue' | 'mint' | 'rose' | 'violet';

export type ScenarioId = 'zero' | 'one' | 'two';

export type ModelStatus = 'connected' | 'testing' | 'error' | 'unconfigured';

export interface PlatformDefinition {
  id: SamplePlatformId;
  name: string;
  shortName: string;
  handle: string;
  role: string;
  accent: string;
  soft: string;
}

export interface StickyNote {
  id: string;
  kind: NoteKind;
  tone: NoteTone;
  title: string;
  body?: string;
  href?: string;
  meta?: string;
}

export interface PlatformEdit {
  platformId: SamplePlatformId;
  title: string;
  body: string;
  topics: string[];
  noteIds: string[];
  reviewedAt: string | null;
  updatedAt: string;
}

export interface ModelConnection {
  id: string;
  name: string;
  vendor: string;
  endpoint: string;
  model: string;
  status: ModelStatus;
  latencyMs: number | null;
  lastChecked: string;
  capability: string;
}

export interface FactCheckItem {
  id: string;
  kind: '版本' | '命令' | '限制';
  label: string;
  coveredPlatformIds: SamplePlatformId[];
}

export interface RevisionItem {
  id: string;
  label: string;
  reason: string;
  createdAt: string;
  platformIds: SamplePlatformId[];
}

export interface AttachmentItem {
  id: string;
  name: string;
  kind: 'note' | 'image' | 'link';
  meta: string;
}

export interface ScenarioDefinition {
  id: ScenarioId;
  label: string;
  description: string;
  platformIds: SamplePlatformId[];
}
