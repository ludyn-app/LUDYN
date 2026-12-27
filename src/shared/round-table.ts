// Round tables as the API answers them (src/core/knowledge/round-table.ts; docs/api/knowledge.md).
import type { CliId } from './api-types.ts';

/** Why a seat said nothing: its CLI reached for something that needs the user's permission. */
export const NEEDS_PERMISSION = 'needs_permission';

export type RoundTableStep = 'draft' | 'critique' | 'rebuttal' | 'swap' | 'failure' | 'outside' | 'verdict';

/** Where a point comes from, as it was when it was said. LUDYN found it; a seat only named it. */
export interface RoundTableSource {
  ref: string;
  kind: 'scrap' | 'lesson' | 'wiki' | 'map' | 'common-ground' | 'file';
  title: string;
  text: string;
}

export interface RoundTablePoint {
  id: string;
  turnId: string;
  text: string;
  /** The point it argues against or answers. */
  about: string | null;
  /** null: only a view. */
  source: RoundTableSource | null;
  pin: '' | 'decided' | 'todo';
  vote: '' | 'agree' | 'disagree';
}

export interface RoundTableSummary {
  id: string;
  topic: string;
  state: 'running' | 'done' | 'failed';
  round: number;
  endedEarly: number | null;
  /** Waits for the user to say "next"; `step` is then the next one, else the one under way. */
  paused: boolean;
  step: RoundTableStep;
  closedAt: string | null;
  /** Decisions the user stamped, and who sits there. */
  decided: number;
  seats: Array<{ name: string; cli: CliId }>;
  startedAt: string;
  endedAt: string | null;
}

export interface RoundTableVerdict {
  consensus: Array<{ point: string; from: string[] }>;
  disagreements: Array<{ issue: string; positions: Array<{ who: string; stance: string }>; from: string[] }>;
  recommendation: { text: string; from: string[] };
  open_questions: Array<{ text: string; from: string[] }>;
}

export interface RoundTable extends Omit<RoundTableSummary, 'seats' | 'decided'> {
  steps: RoundTableStep[];
  stepsDone: number;
  points: RoundTablePoint[];
  slips: Array<{ id: string; text: string; questId: string | null; state: 'waiting' | 'taken' | 'dropped' }>;
  wikiPageId: string | null;
  projectId: string;
  materials: string[];
  budget: { rounds: number; minutes: number; words: number };
  moderatorCli: CliId;
  verdict: RoundTableVerdict | null;
  error: string;
  touchedProject: boolean;
  /** `absent`: why the seat said nothing (NEEDS_PERMISSION, or what its CLI said); '' when it is there. */
  seats: Array<{ id: string; name: string; cli: CliId; stance: string; absent: string }>;
  turns: Array<{ id: string; seatId: string | null; round: number; text: string; note: string; prompts: string[]; at: string }>;
  chimes: Array<{ id: string; forRound: number; seatId: string | null; text: string; at: string }>;
}
