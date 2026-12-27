// The project wiki as the API answers it (src/core/knowledge/wiki.ts; docs/api/knowledge.md).

export type WikiBlockKind = 'text' | 'heading' | 'list' | 'table' | 'embed';
export type WikiSourcesState = 'ok' | 'changed' | 'missing' | 'none';

export interface WikiSource {
  kind: 'file' | 'commit' | 'doc' | 'consensus' | 'user_said' | 'test';
  ref: string;
  range?: { from: number; to: number };
  commit?: string;
}

export interface WikiPageSummary {
  id: string;
  titleZh: string;
  titleEn: string;
  topicId: string | null;
  version: number;
  blocks: number;
  sourcesChanged: number;
  proposals: number;
}

export interface WikiBlock {
  id: string;
  version: number;
  kind: WikiBlockKind;
  content: string;
  sources: WikiSource[];
  sourcesState: WikiSourcesState;
  lastAuthorKind: 'user' | 'member';
  lastAuthorName: string;
  addedByMember: boolean;
  proposals: string[];
}

export interface WikiPage {
  id: string;
  projectId: string;
  version: number;
  titleZh: string;
  titleEn: string;
  topicId: string | null;
  blocks: WikiBlock[];
  sourcesChanged: number;
  proposals: Array<{ id: string; blockId: string; kind: 'edit' | 'remove' | 'doubt' }>;
}

export interface WikiVersionEntry {
  version: number;
  authorKind: 'user' | 'member';
  authorName: string;
  reason: string;
  at: string;
}

export interface WikiPageAt {
  version: number;
  titleZh: string;
  titleEn: string;
  blocks: Array<{ id: string; version: number; kind: WikiBlockKind; content: string; sources: WikiSource[] }>;
}

export interface WikiBlockVersion extends WikiVersionEntry {
  kind: WikiBlockKind;
  content: string;
  sources: WikiSource[];
}

export interface WikiProposal {
  id: string;
  state: 'open' | 'applied' | 'declined';
  pageId: string;
  blockId: string;
  memberName: string;
  why: string;
  at: string;
  remove: boolean;
  doubt: { reason: string; sources: WikiSource[] } | null;
  base: { version: number; kind: WikiBlockKind; content: string; sources: WikiSource[] };
  current: { version: number; kind: WikiBlockKind; content: string; sources: WikiSource[] } | null;
  proposed: { kind: WikiBlockKind; content: string; sources: WikiSource[] } | null;
}

export interface WikiDeskLine {
  projectId: string;
  count: number;
  proposalId: string;
  pageId: string;
}
