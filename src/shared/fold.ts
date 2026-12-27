import type { CliId } from './api-types.ts';

// "Ask crew to fold these together" (請隊員整併).

/**
 * Fewest and most lessons in the fold basket that can be sent. The most is 10, from measurements: 10 lessons
 * filled to the limits make a prompt of 21,366 characters, 89% of the smallest single-input limit of the three
 * CLIs (24,000).
 */
export const FOLD_MIN = 2;
export const FOLD_MAX = 10;

export interface FoldOriginal {
  id: string;
  claim: string;
  trust: 'new' | 'confirmed' | 'disputed' | 'retired';
  authorKind: string;
  authorName: string;
  sources: number;
  /** Promoted to a common-ground draft once: folding does not change that draft. */
  promoted: boolean;
}

export interface FoldSourceView {
  kind: string;
  ref: string;
  range?: { from: number; to: number };
  /** Which of the group's originals it came from (their index in `originals`). */
  from: number[];
}

export interface FoldGroup {
  index: number;
  why: string;
  claim: string;
  detail: string;
  originals: FoldOriginal[];
  anchors: Array<{ type: string; value: string; from: number[] }>;
  sources: FoldSourceView[];
}

export interface FoldProposal {
  id: string;
  projectId: string;
  state: 'running' | 'ready' | 'applied' | 'undone' | 'dismissed' | 'failed';
  cli: CliId;
  picked: string[];
  groups: FoldGroup[];
  /** Picked but left apart by the side seat, with its reason. */
  apart: Array<{ id: string; claim: string; why: string }>;
  dropped: number;
  /** The groups applied, the new lesson each became, and the words it was given (the panel shows these afterwards). */
  applied: Array<{ group: number; lessonId: string; claim: string; detail: string }>;
  /**
   * Codes the window words: changed:<lessonId>, gone:<lessonId> (a group not applied);
   * new-changed:<group> (a group not undone); original-changed:<lessonId> (an original not put back).
   */
  notes: string[];
  error: string;
  touchedProject: boolean;
  createdAt: string;
}
