import type { CliId } from './api-types.ts';

// "Ask crew to tidy".

/** same-thing: scraps that say the same thing; another-pile: a scrap that belongs in another pile. */
export type TidyWant = 'same-thing' | 'another-pile' | 'retitle' | 'conflicts' | 'done' | 'tags';
/** 'tag': never an item of the proposal; it goes on the scrap as a suggested tag. */
export type TidyKind = 'merge' | 'move' | 'retitle' | 'conflict' | 'done' | 'tag';

export interface TidyItem {
  index: number;
  kind: TidyKind;
  why: string;
  /** For a merge, the one kept first. */
  scrapIds: string[];
  titles: string[];
  toPile?: string;
  newPile?: boolean;
  title?: string;
  entry?: { id: string; title: string };
  quest?: { id: string; title: string };
}

export interface TidyProposal {
  id: string;
  projectId: string;
  state: 'running' | 'ready' | 'applied' | 'undone' | 'failed';
  cli: CliId;
  pileIds: string[];
  wants: TidyWant[];
  items: TidyItem[];
  applied: number[];
  dropped: number;
  notes: string[];
  error: string;
  touchedProject: boolean;
  createdAt: string;
}
