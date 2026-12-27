// The GDD tab's shapes as the core sends them (core/gdd/gdd.ts view and page). Read only: the tab reads the folder
// and moves between pages; changes are made where the content lives.

export type GddKind = 'home' | 'chapter' | 'wiki' | 'style' | 'art' | 'decision';
export type GddChangeState = 'wait' | 'member' | 'conflict' | 'too_big' | 'put_back' | 'confirmed' | 'copy';
export type GddStatus = { state: 'match' } | { state: 'writing'; pages: number } | { state: 'waiting'; pages: number };

export interface GddChange {
  state: GddChangeState;
  at: string;
  memberName: string | null;
  draftId: string | null;
  running: string[];
  renamedTo: string | null;
}

export interface GddPageEntry {
  id: string;
  kind: GddKind;
  name: string;
  file: string;
  editable: boolean;
  from: string;
  updated: string | null;
  changedInFolder: boolean;
  missing: boolean;
  change: GddChange | null;
  aliases: string[];
}

export interface GddCopyEntry {
  id: string;
  file: string;
  name: string;
  copyOf: string;
  at: string;
}

export interface GddOwnEntry {
  id: string;
  file: string;
  name: string;
}

export interface GddViewShape {
  projectId: string;
  folder: string | null;
  path: string | null;
  language: 'zh-TW' | 'en' | null;
  status: GddStatus;
  pages: GddPageEntry[];
  copies: GddCopyEntry[];
  own: GddOwnEntry[];
}

export type GddPageShape = (GddPageEntry | (GddOwnEntry & { kind: 'own' }) | (GddCopyEntry & { kind: 'copy' })) & {
  header: string[];
  body: string;
  linkedFrom: Array<{ id: string; name: string }>;
  diff: Array<{ op: 'same' | 'add' | 'del'; line: string }> | null;
};
