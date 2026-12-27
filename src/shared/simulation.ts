// Number simulation: what core answers and the window shows, and the few sums both do.

export interface SimParam {
  key: string;
  label: string;
  unit: string;
  value: number;
}
export interface SimAssumption extends Omit<SimParam, 'value'> {
  /** null: one that has no number ("nobody goes back to farm"). */
  value: number | null;
  why: string;
}
export interface SimOutput {
  key: string;
  label: string;
  unit: string;
}
export interface SimDefinition {
  name: string;
  inputs: SimParam[];
  assumptions: SimAssumption[];
  outputs: SimOutput[];
}

/** A goal as a run saw it. */
export interface SimGoal {
  id: string;
  title: string;
  value: number;
  low: number | null;
  high: number | null;
  unit: string;
}

export interface SimSummary {
  median: number;
  p10: number;
  p90: number;
  mean: number;
  min: number;
  max: number;
  /** The share of plays inside the goal's range when it ran; null with no goal or no range. */
  inGoal: number | null;
  /** false: every play came out the same (the file never asked for a random number). */
  varies: boolean;
  bins: number[];
}

export type Verdict = 'within' | 'high' | 'low' | 'none';

/** Against a goal's range; 'none' when it has no range. */
export function verdictOf(value: number, goal: Pick<SimGoal, 'low' | 'high'>): Verdict {
  if (goal.low === null && goal.high === null) return 'none';
  if (goal.low !== null && value < goal.low) return 'low';
  if (goal.high !== null && value > goal.high) return 'high';
  return 'within';
}

/** (value − base) ÷ |base|; null when base is 0. */
export const offBy = (value: number, base: number): number | null => (base === 0 ? null : (value - base) / Math.abs(base));

/** "+34%", "−3%", "0%". */
export function percentText(share: number): string {
  const n = Math.round(share * 100);
  return n > 0 ? `+${n}%` : n < 0 ? `−${-n}%` : '0%';
}

/** A number as it is written down: whole from 100 on, else three significant digits. */
export function tidyNumber(value: number): number {
  return Math.abs(value) >= 100 ? Math.round(value) : Number(value.toPrecision(3));
}

/** A goal in one line of a document: "第一關通關時間 5 分鐘 (4–6)". */
export function goalLine(goal: Pick<SimGoal, 'title' | 'value' | 'low' | 'high' | 'unit'>): string {
  const range = goal.low !== null && goal.high !== null ? ` (${goal.low}–${goal.high})` : goal.low !== null ? ` (≥ ${goal.low})` : goal.high !== null ? ` (≤ ${goal.high})` : '';
  return `${goal.title} ${goal.value} ${goal.unit}${range}`;
}

/** A typed number; in minutes "6:30" too. null when it is neither. */
export function typedNumber(text: string, unit: string): number | null {
  const typed = text.trim();
  const clock = /^(\d+):([0-5]\d)$/.exec(typed);
  if (clock && (unit === '分鐘' || /^min(ute)?s?$/i.test(unit))) return Number(clock[1]) + Number(clock[2]) / 60;
  return typed !== '' && Number.isFinite(Number(typed)) ? Number(typed) : null;
}

/** Why a run gave no result. */
export interface SimProblem {
  code: 'script_error' | 'no_simulation' | 'unknown_change' | 'run_error' | 'not_a_number' | 'timeout' | 'memory' | 'too_big' | 'room_broke' | 'busy' | 'invalid';
  /** The member's own error text or LUDYN's, cleaned; may be empty. */
  detail: string;
  line?: number;
  run?: number;
  output?: string;
}

export interface SimChange {
  group: 'input' | 'assumption';
  key: string;
  label: string;
  unit: string;
  before: number | null;
  after: number | null;
}

export interface SimRun {
  id: string;
  projectId: string;
  simulationId: string;
  scriptPath: string;
  by: { kind: 'member' | 'boss'; id: string; name: string };
  at: string;
  ms: number;
  seed: number;
  runs: number;
  engine: string;
  questId: string | null;
  fromRunId: string | null;
  definition: SimDefinition | null;
  /** By output name. */
  results: Record<string, SimSummary>;
  goals: Record<string, SimGoal>;
  problem: SimProblem | null;
  /** The picture LUDYN drew of it, a full path; null when there is none. */
  chart: string | null;
}

export interface SimCompare {
  fromRunId: string;
  changed: SimChange[];
  /** The file itself is not the one the other run used. */
  modelChanged: boolean;
  outputs: Array<{ key: string; label: string; unit: string; before: SimSummary; after: SimSummary }>;
}

export interface GoalEstimate {
  id: string;
  value: number;
  low: number | null;
  high: number | null;
  /** null: a member wrote it, no simulation. */
  runId: string | null;
  questId: string;
  memberName: string;
  accepted: boolean;
  at: string;
  actuals: Array<{ value: number; how: string; by: 'member' | 'boss'; at: string }>;
}

export interface NumberGoal extends SimGoal {
  chapterId: string | null;
  chapterTitle: string;
  chapterGone: boolean;
  estimate: GoalEstimate | null;
  /** The newest run whose output answers this goal. */
  latestRunId: string | null;
}

/** What the goal form sends; left out: as it was, or for a new one 20% either side. */
export interface GoalInput {
  title?: string;
  value?: number;
  low?: number | null;
  high?: number | null;
  unit?: string;
  chapterId?: string | null;
}

export interface SimulationLine {
  id: string;
  name: string;
  scriptPath: string;
  runs: SimRun[];
}

export interface NumbersPage {
  targetPlayTime: string | null;
  goals: NumberGoal[];
  simulations: SimulationLine[];
}

/** What a quest's turn-in carried. */
export interface QuestSimulations {
  runs: Array<{ run: SimRun; compare: SimCompare | null }>;
  /** Turned in without one where one was expected. */
  missing: boolean;
  /** The goals as they are now, by id: what is within range goes by these. */
  goalsNow: Record<string, SimGoal>;
}

/** Whether a share worked out against one goal still says something about the other. */
export const sameRange = (a: Pick<SimGoal, 'low' | 'high'>, b: Pick<SimGoal, 'low' | 'high'>): boolean => a.low === b.low && a.high === b.high;

export type Recheck = { same: true } | { same: false; engineChanged: boolean; problem: SimProblem | null; outputs: Array<{ key: string; label: string; unit: string; before: number; after: number }> };
