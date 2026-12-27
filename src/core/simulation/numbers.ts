import { createHash, randomInt } from 'node:crypto';
import { rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { diffLines, type DiffLine } from '../design/store.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import { tidyNumber, type GoalEstimate, type NumberGoal, type NumbersPage, type QuestSimulations, type Recheck, type SimChange, type SimCompare, type SimDefinition, type SimGoal, type SimProblem, type SimRun } from '../../shared/simulation.ts';
import { checkDefinition, isKey, NAME_MAX, plainText, UNIT_MAX } from './definition.ts';
import { EXAMPLE } from './example.ts';
import { RNG_VERSION, type RoomAnswer, type RoomJob } from './room-code.ts';
import { readScript } from './script-file.ts';
import { resultHash, summarize } from './summary.ts';

// Numbers (數值): the goals the user sets, the simulations that answer them and what came of each run. LUDYN runs every
// simulation itself, in the sealed room, from a kept copy of the file, so any of them can be played again and gives the
// same result. Estimates and actual values are kept with the lessons: this module only says which run and which goal an
// estimate belongs to.

export const DEFAULT_RUNS = 1000;
export const RUNS_MAX = 10_000;
/** Simulations in one turn-in. */
export const PER_TURN_IN = 5;
/** Runs kept of one simulation that nothing points at. */
export const KEPT_RUNS = 50;
/** Goals a member is shown for one quest. */
export const GOALS_SHOWN = 10;
/** How much either side of a goal is still fine until the user says otherwise. */
export const GOAL_SPREAD = 0.2;
const DETAIL_MAX = 300;
const SEED_MAX = 0xffffffff;

/** What a turn-in gets back when a simulation was expected and none came. */
export const SIMULATION_REMINDER =
  '這次沒有附模擬。下次先用 `run_simulation` 跑過，再把編號放進 `simulations`。／No simulation came with this. Next time run one with `run_simulation` and list its id in `simulations`.';

/** An estimate that comes from a run: what keepTurnIn (lessons-from-work.ts) keeps beside a member's own. */
export interface SimulatedEstimate {
  what: string;
  value: number;
  unit: string;
  from: { runId: string | null; outputKey: string | null; goalId: string; low: number | null; high: number | null };
}

/** What a turn-in's `simulations` came to, read before its estimates are kept. Never a refusal of the turn-in. */
export interface TurnInSimulations {
  runIds: string[];
  estimates: SimulatedEstimate[];
  refused: Array<{ simulation: string; reason: string }>;
}

export interface NumbersOptions {
  db: DatabaseSync;
  events: EventHub;
  projectFolder(projectId: string): string;
  /** The folder of the quest's own branch, when it has one. */
  branchFolder(questId: string): string | undefined;
  memberName(memberId: string): string;
  /** The built-in role a member's role is, or was made from. */
  rolePreset(memberId: string): string | null;
  /** The design doc's chapters a quest was started from. */
  chaptersOf(questId: string): string[];
  /** A chapter as it is now: its title, whether it is marked as a numbers chapter; null when deleted or unknown. */
  chapter(projectId: string, chapterId: string): { title: string; numbers: boolean } | null;
  targetPlayTime(projectId: string): string | null;
  /** The sealed room, in main (src/main/sim-room.ts). Without it every run says the room is not there. */
  runInRoom?(job: RoomJob): Promise<RoomAnswer>;
  /** Draws a run as a PNG and gives its path; null when it could not. Its failure is not the run's. */
  draw?(run: SimRun, compare: SimCompare | null): Promise<string | null>;
  /** LUDYN's and Chromium's version, kept with each run. */
  engine: string;
  now?: () => string;
}

interface GoalRow {
  id: string;
  project_id: string;
  title: string;
  value: number;
  low: number | null;
  high: number | null;
  unit: string;
  chapter_id: string | null;
  chapter_title: string;
  removed_at: string | null;
}

interface SimulationRow {
  id: string;
  project_id: string;
  script_key: string;
  script_path: string;
  name: string;
  goals: string;
}

interface RunRow {
  id: string;
  project_id: string;
  simulation_id: string;
  source_hash: string;
  change: string;
  definition: string | null;
  seed: number;
  runs: number;
  rng_version: number;
  engine: string;
  goals: string;
  result: string | null;
  result_hash: string | null;
  problem: string | null;
  from_run_id: string | null;
  by_kind: 'member' | 'boss';
  by_id: string;
  chart: string | null;
  ms: number;
  at: string;
}

export interface RunInput {
  /** A file in the project; or `example`, LUDYN's own; or neither, with `base`: that run's file as it was then. */
  script?: string;
  example?: boolean;
  base?: string;
  change?: unknown;
  /** Which output answers which goal; kept with the simulation. null takes one away. */
  goals?: unknown;
  /** Started beside a goal on the numbers page: the first output in the goal's unit that answers none answers it. */
  forGoal?: string;
  runs?: unknown;
  seed?: unknown;
  questId?: string;
}

export interface RunOutcome {
  run: SimRun;
  compare: SimCompare | null;
  goalsRefused: Array<{ output: string; reason: string }>;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const given = (value: unknown) => value !== undefined && value !== null;

export class Numbers {
  readonly #db: DatabaseSync;
  readonly #o: NumbersOptions;
  readonly #now: () => string;

  constructor(options: NumbersOptions) {
    this.#o = options;
    this.#db = options.db;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  #changed(projectId: string): void {
    this.#o.events.publish('numbers.changed', projectId, { projectId });
  }

  // ---- goals: only the user's; no tool of a member reaches these -------------------------

  #goalRow(id: string): GoalRow | undefined {
    return this.#db.prepare('SELECT * FROM number_goals WHERE id = ?').get(id) as unknown as GoalRow | undefined;
  }

  #goals(projectId: string): GoalRow[] {
    return this.#db.prepare('SELECT * FROM number_goals WHERE project_id = ? AND removed_at IS NULL ORDER BY created_at, rowid').all(projectId) as unknown as GoalRow[];
  }

  #readGoal(projectId: string, input: Record<string, unknown>, now: GoalRow | null) {
    const has = (key: string) => input[key] !== undefined;
    const title = has('title') ? plainText(input['title'], NAME_MAX + 1) : (now?.title ?? '');
    if (title === '' || [...title].length > NAME_MAX) throw unprocessable('invalid_goal_title', `A goal's name is 1 to ${NAME_MAX} characters.`);
    const unit = has('unit') ? plainText(input['unit'], UNIT_MAX + 1) : (now?.unit ?? '');
    if (unit === '' || [...unit].length > UNIT_MAX) throw unprocessable('invalid_goal_unit', `A goal's unit is 1 to ${UNIT_MAX} characters.`);
    const value = has('value') ? input['value'] : now?.value;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw unprocessable('invalid_goal_value', 'A goal is a number.');
    // Left out on a new goal: 20% either side. null: no limit on that side.
    const side = (key: 'low' | 'high', share: number) => {
      const limit = has(key) ? input[key] : now ? now[key] : Number((value + Math.abs(value) * share).toPrecision(9));
      if (limit !== null && (typeof limit !== 'number' || !Number.isFinite(limit))) throw unprocessable('invalid_goal_range', 'low and high are numbers, or null.');
      return limit;
    };
    const low = side('low', -GOAL_SPREAD);
    const high = side('high', GOAL_SPREAD);
    if ((low !== null && low > value) || (high !== null && high < value)) throw unprocessable('invalid_goal_range', 'The goal itself must be within what is acceptable.');
    let chapterId = now?.chapter_id ?? null;
    let chapterTitle = now?.chapter_title ?? '';
    if (has('chapterId')) {
      const asked = input['chapterId'];
      if (asked === null || asked === '') [chapterId, chapterTitle] = [null, ''];
      else if (asked !== chapterId) {
        const chapter = typeof asked === 'string' ? this.#o.chapter(projectId, asked) : null;
        if (!chapter) throw unprocessable('chapter_not_found', 'No such chapter.');
        [chapterId, chapterTitle] = [asked as string, chapter.title];
      }
    }
    this.#noTwin(projectId, title, now?.id ?? '');
    return { title, unit, value, low, high, chapterId, chapterTitle };
  }

  /** Two goals of one name could not be told apart in an estimate. */
  #noTwin(projectId: string, title: string, but: string): void {
    if (this.#goals(projectId).some((row) => row.title === title && row.id !== but)) throw conflict('goal_exists', 'There is already a goal of this name.');
  }

  addGoal(projectId: string, input: Record<string, unknown>): NumberGoal {
    const goal = this.#readGoal(projectId, input, null);
    const id = newId('gol');
    const now = this.#now();
    this.#db
      .prepare('INSERT INTO number_goals (id, project_id, title, value, low, high, unit, chapter_id, chapter_title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, goal.title, goal.value, goal.low, goal.high, goal.unit, goal.chapterId, goal.chapterTitle, now, now);
    this.#changed(projectId);
    return this.goal(id);
  }

  changeGoal(id: string, input: Record<string, unknown>): NumberGoal {
    const row = this.#liveGoal(id);
    const goal = this.#readGoal(row.project_id, input, row);
    this.#db
      .prepare('UPDATE number_goals SET title = ?, value = ?, low = ?, high = ?, unit = ?, chapter_id = ?, chapter_title = ?, updated_at = ? WHERE id = ?')
      .run(goal.title, goal.value, goal.low, goal.high, goal.unit, goal.chapterId, goal.chapterTitle, this.#now(), id);
    this.#changed(row.project_id);
    return this.goal(id);
  }

  /** Taken away, not deleted: restoreGoal brings it back with everything that pointed at it. */
  removeGoal(id: string): void {
    const row = this.#liveGoal(id);
    this.#db.prepare('UPDATE number_goals SET removed_at = ? WHERE id = ?').run(this.#now(), id);
    this.#changed(row.project_id);
  }

  restoreGoal(id: string): NumberGoal {
    const row = this.#goalRow(id);
    if (!row) throw notFound('goal_not_found', 'No such goal.');
    if (row.removed_at !== null) {
      this.#noTwin(row.project_id, row.title, id);
      this.#db.prepare('UPDATE number_goals SET removed_at = NULL WHERE id = ?').run(id);
      this.#changed(row.project_id);
    }
    return this.goal(id);
  }

  #liveGoal(id: string): GoalRow {
    const row = this.#goalRow(id);
    if (!row || row.removed_at !== null) throw notFound('goal_not_found', 'No such goal.');
    return row;
  }

  goal(id: string): NumberGoal {
    const row = this.#liveGoal(id);
    return this.#goalView(row, this.#runsOf(row.project_id));
  }

  #goalView(row: GoalRow, newestFirst: SimRun[]): NumberGoal {
    const chapter = row.chapter_id === null ? null : this.#o.chapter(row.project_id, row.chapter_id);
    return {
      ...asGoal(row),
      chapterId: row.chapter_id,
      chapterTitle: chapter?.title ?? row.chapter_title,
      chapterGone: row.chapter_id !== null && chapter === null,
      estimate: this.#estimateOf(row.id),
      latestRunId: newestFirst.find((run) => run.problem === null && Object.values(run.goals).some((goal) => goal.id === row.id))?.id ?? null,
    };
  }

  /**
   * The estimate a goal goes by: the one of the latest accepted quest that answers it; while none is accepted, the
   * latest turned in. One of a quest the user dropped was never accepted, and goes last. What was played with the
   * numbers before it stays with the estimate before it.
   */
  #estimateOf(goalId: string): GoalEstimate | null {
    const row = this.#db
      .prepare(
        `SELECT e.*, CASE WHEN q.dropped_at IS NULL THEN q.accepted_at END AS accepted_at FROM quest_estimates e JOIN quests q ON q.id = e.quest_id
         WHERE e.goal_id = ? ORDER BY q.dropped_at IS NOT NULL, q.accepted_at IS NULL, q.accepted_at DESC, e.stamp_sequence DESC, e.rowid DESC LIMIT 1`,
      )
      .get(goalId) as { id: string; value: number; low: number | null; high: number | null; run_id: string | null; quest_id: string; member_id: string; at: string; accepted_at: string | null } | undefined;
    if (!row) return null;
    const actuals = this.#db.prepare('SELECT value, how, by_kind, at FROM estimate_actuals WHERE estimate_id = ? ORDER BY id').all(row.id) as Array<{ value: number; how: string; by_kind: 'member' | 'boss'; at: string }>;
    return {
      id: row.id,
      value: row.value,
      low: row.low,
      high: row.high,
      runId: row.run_id,
      questId: row.quest_id,
      memberName: this.#o.memberName(row.member_id),
      accepted: row.accepted_at !== null,
      at: row.at,
      actuals: actuals.map((one) => ({ value: one.value, how: one.how, by: one.by_kind, at: one.at })),
    };
  }

  /** The estimate an actual value typed beside a goal is kept on. */
  estimateIdOf(goalId: string): string {
    const estimate = this.#estimateOf(this.#liveGoal(goalId).id);
    if (!estimate) throw conflict('goal_without_estimate', 'This goal has no estimate yet to hold it against.');
    return estimate.id;
  }

  /** The goals a member is shown: those of the chapters a quest came from, else the project's. */
  goalsFor(projectId: string, chapterIds: string[]): SimGoal[] {
    const all = this.#goals(projectId);
    const linked = all.filter((row) => row.chapter_id !== null && chapterIds.includes(row.chapter_id));
    return (linked.length > 0 ? linked : all).slice(0, GOALS_SHOWN).map(asGoal);
  }

  goalsOfQuest(projectId: string, questId: string): SimGoal[] {
    return this.goalsFor(projectId, this.#o.chaptersOf(questId));
  }

  goalsOfChapter(projectId: string, chapterId: string): SimGoal[] {
    return this.#goals(projectId).filter((row) => row.chapter_id === chapterId).map(asGoal);
  }

  // ---- running ------------------------------------------------------------------------

  async run(projectId: string, by: { kind: 'member' | 'boss'; id: string }, input: RunInput): Promise<RunOutcome> {
    const base = input.base === undefined || input.base === '' ? null : this.#runRow(input.base);
    if (base && base.project_id !== projectId) throw notFound('run_not_found', 'There is no such run in this project.');
    const source = this.#sourceOf(projectId, input, base);
    const change = { ...(source.fromBase ? (JSON.parse(base!.change) as Record<string, number>) : {}), ...readChange(input.change) };
    const before = this.#db.prepare('SELECT * FROM simulations WHERE project_id = ? AND script_key = ?').get(projectId, source.key) as unknown as SimulationRow | undefined;
    const latest = base ?? (before ? (this.#db.prepare('SELECT * FROM simulation_runs WHERE simulation_id = ? ORDER BY at DESC, rowid DESC LIMIT 1').get(before.id) as unknown as RunRow | undefined) : undefined);
    // The same seed and number of plays as before: then what differs is the numbers, not luck.
    const runs = whole(input.runs, base?.runs ?? DEFAULT_RUNS, 1, RUNS_MAX, 'invalid_runs', `runs is a whole number from 1 to ${RUNS_MAX}.`);
    const seed = whole(input.seed, latest?.seed ?? randomInt(1, SEED_MAX), 0, SEED_MAX, 'invalid_seed', `seed is a whole number from 0 to ${SEED_MAX}.`);

    const started = Date.now();
    const played = await this.#play({ source: source.text, change, seed, runs });
    const ms = Date.now() - started;
    if ('problem' in played && played.problem.code === 'busy') throw conflict('simulation_busy', 'LUDYN is running other simulations. Try again in a moment.');
    // It may have been removed while the room was at work.
    if (!this.#db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) throw notFound('project_not_found', 'No such project.');

    const definition = 'definition' in played ? played.definition : null;
    const simulation = this.#simulation(projectId, source, definition?.name ?? null, before);
    const asked = isObject(input.goals) ? { ...input.goals } : {};
    const wanted = input.forGoal ? this.#goalRow(input.forGoal) : undefined;
    if (wanted && definition) {
      const taken = JSON.parse(simulation.goals) as Record<string, string>;
      const free = Object.values(taken).includes(wanted.id) ? undefined : definition.outputs.find((one) => one.unit === wanted.unit && !this.#answersLive(taken[one.key]) && !(one.key in asked));
      if (free) asked[free.key] = wanted.id;
    }
    const { map, refused } = this.#mapGoals(projectId, simulation, definition, asked);
    const goals: Record<string, SimGoal> = {};
    for (const [output, goalId] of Object.entries(map)) {
      const row = this.#goalRow(goalId);
      const answers = definition?.outputs.find((one) => one.key === output);
      if (row && row.removed_at === null && answers && answers.unit === row.unit) goals[output] = asGoal(row);
    }
    const result = 'samples' in played ? Object.fromEntries(Object.entries(played.samples).map(([key, samples]) => [key, summarize(samples, goals[key] ?? null)])) : null;
    const id = newId('run');
    this.#db.prepare('INSERT OR IGNORE INTO simulation_sources (hash, text) VALUES (?, ?)').run(sha256(source.text), source.text);
    this.#db
      .prepare(
        `INSERT INTO simulation_runs (id, project_id, simulation_id, source_hash, change, definition, seed, runs, rng_version, engine, goals, result, result_hash, problem, from_run_id, by_kind, by_id, ms, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, projectId, simulation.id, sha256(source.text), JSON.stringify(change), definition ? JSON.stringify(definition) : null, seed, runs, RNG_VERSION, this.#o.engine, JSON.stringify(goals),
        result ? JSON.stringify(result) : null, 'samples' in played ? resultHash(played.samples) : null, 'problem' in played ? JSON.stringify(played.problem) : null, base?.id ?? null, by.kind, by.id, ms, this.#now(),
      );
    this.#prune(simulation.id);
    let run = this.view(id);
    const compare = this.compareWithBase(run);
    if (run.problem === null && this.#o.draw) {
      const chart = await this.#o.draw(run, compare).catch((error: unknown) => (console.error('[core] a simulation could not be drawn', error), null));
      if (chart) {
        this.#db.prepare('UPDATE simulation_runs SET chart = ? WHERE id = ?').run(chart, id);
        run = { ...run, chart };
      }
    }
    this.#changed(projectId);
    return { run, compare, goalsRefused: refused };
  }

  #sourceOf(projectId: string, input: RunInput, base: RunRow | null): { key: string; path: string; text: string; fromBase: boolean } {
    if (input.example) return { key: '', path: '', text: EXAMPLE, fromBase: false };
    if (input.script !== undefined && input.script.trim() !== '') {
      const file = readScript(input.script, this.#o.projectFolder(projectId), input.questId ? this.#o.branchFolder(input.questId) : undefined);
      return { key: file.relative.toLowerCase(), path: file.relative, text: file.text, fromBase: false };
    }
    if (!base) throw unprocessable('no_script', 'Give script (a simulation file) or base (an earlier run).');
    const simulation = this.#db.prepare('SELECT * FROM simulations WHERE id = ?').get(base.simulation_id) as unknown as SimulationRow;
    return { key: simulation.script_key, path: simulation.script_path, text: this.#sourceText(base), fromBase: true };
  }

  #sourceText(run: RunRow): string {
    return (this.#db.prepare('SELECT text FROM simulation_sources WHERE hash = ?').get(run.source_hash) as { text: string }).text;
  }

  /** Plays it in the room and reads the answer as what it is: something a member's file said. */
  async #play(job: RoomJob): Promise<{ definition: SimDefinition; samples: Record<string, number[]> } | { definition: SimDefinition | null; problem: SimProblem }> {
    let answer: RoomAnswer;
    try {
      answer = this.#o.runInRoom ? await this.#o.runInRoom(job) : { ok: false, problem: 'room_broke', detail: '' };
    } catch (error) {
      answer = { ok: false, problem: 'room_broke', detail: error instanceof Error ? error.message : String(error) };
    }
    if (!answer.ok) {
      const { problem, detail, line, run, output } = answer;
      return { definition: null, problem: { code: problem, detail: plainText(detail, DETAIL_MAX), ...(typeof line === 'number' ? { line } : {}), ...(typeof run === 'number' ? { run } : {}), ...(output !== undefined ? { output: plainText(output, NAME_MAX) } : {}) } };
    }
    let definition: SimDefinition;
    try {
      definition = checkDefinition(answer.definition);
    } catch (error) {
      return { definition: null, problem: { code: 'invalid', detail: error instanceof Error ? error.message : '' } };
    }
    const samples: Record<string, number[]> = {};
    for (const { key } of definition.outputs) {
      const values = isObject(answer.samples) && Object.hasOwn(answer.samples, key) ? answer.samples[key] : undefined;
      if (!Array.isArray(values) || values.length !== job.runs || !values.every((value) => typeof value === 'number' && Number.isFinite(value))) return { definition, problem: { code: 'room_broke', detail: '' } };
      samples[key] = values;
    }
    return { definition, samples };
  }

  #simulation(projectId: string, source: { key: string; path: string }, name: string | null, before: SimulationRow | undefined): SimulationRow {
    // It may have been made while this one was in the room.
    const row = before ?? (this.#db.prepare('SELECT * FROM simulations WHERE project_id = ? AND script_key = ?').get(projectId, source.key) as unknown as SimulationRow | undefined);
    if (row) {
      if (name !== null && name !== row.name) this.#db.prepare('UPDATE simulations SET name = ? WHERE id = ?').run(name, row.id);
      return row;
    }
    const id = newId('sim');
    this.#db.prepare('INSERT INTO simulations (id, project_id, script_key, script_path, name, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, projectId, source.key, source.path, name ?? plainText(source.path.split('/').at(-1), NAME_MAX), this.#now());
    return this.#db.prepare('SELECT * FROM simulations WHERE id = ?').get(id) as unknown as SimulationRow;
  }

  #answersLive(goalId: string | undefined): boolean {
    const row = goalId === undefined ? undefined : this.#goalRow(goalId);
    return row !== undefined && row.removed_at === null;
  }

  /** Which output answers which goal: what was kept, with what is asked now on top. What does not fit is refused alone. */
  #mapGoals(projectId: string, simulation: SimulationRow, definition: SimDefinition | null, raw: unknown): { map: Record<string, string>; refused: RunOutcome['goalsRefused'] } {
    const map = JSON.parse(simulation.goals) as Record<string, string>;
    const refused: RunOutcome['goalsRefused'] = [];
    if (!definition || !isObject(raw)) return { map, refused };
    for (const [output, goalId] of Object.entries(raw).slice(0, 20)) {
      const known = definition.outputs.find((one) => one.key === output);
      const refuse = (reason: string) => void refused.push({ output: plainText(output, NAME_MAX), reason });
      if (!known) {
        refuse('The simulation has no such output.');
        continue;
      }
      if (goalId === null) {
        delete map[output];
        continue;
      }
      const goal = typeof goalId === 'string' ? this.#goalRow(goalId) : undefined;
      if (!goal || goal.project_id !== projectId || goal.removed_at !== null) refuse('There is no such goal in this project. quest_read lists the goals.');
      else if (goal.unit !== known.unit) refuse(`The units differ: the goal is in "${goal.unit}", the output in "${known.unit}".`);
      else map[output] = goal.id;
    }
    this.#db.prepare('UPDATE simulations SET goals = ? WHERE id = ?').run(JSON.stringify(map), simulation.id);
    return { map, refused };
  }

  /**
   * Keeps the newest KEPT_RUNS of a simulation, every run a turn-in or an estimate points at, and what those were
   * changed from (one step back, or a chain of trials would never end).
   */
  #prune(simulationId: string): void {
    const rows = this.#db.prepare('SELECT id, from_run_id, chart FROM simulation_runs WHERE simulation_id = ? ORDER BY at DESC, rowid DESC').all(simulationId) as Array<{ id: string; from_run_id: string | null; chart: string | null }>;
    if (rows.length <= KEPT_RUNS) return;
    const pointed = new Set((this.#db.prepare('SELECT run_id FROM quest_simulations WHERE run_id IS NOT NULL UNION SELECT run_id FROM quest_estimates WHERE run_id IS NOT NULL').all() as Array<{ run_id: string }>).map((row) => row.run_id));
    const kept = rows.filter((row, index) => index < KEPT_RUNS || pointed.has(row.id));
    const keep = new Set(kept.flatMap((row) => [row.id, row.from_run_id]));
    for (const row of rows) {
      if (keep.has(row.id)) continue;
      this.#db.prepare('DELETE FROM simulation_runs WHERE id = ?').run(row.id);
      if (row.chart) rmSync(row.chart, { force: true });
    }
    this.#sweepSources();
  }

  /**
   * A run as the math of a design doc question or redraft: what came out, in LUDYN's own words, not the member's. null
   * when this project has no such run or it gave no result.
   */
  forMath(projectId: string, runId: string): { command: string; result: string; files: string[] } | null {
    const row = this.#db.prepare('SELECT project_id, result_hash FROM simulation_runs WHERE id = ?').get(runId) as { project_id: string; result_hash: string | null } | undefined;
    if (!row || row.project_id !== projectId || row.result_hash === null) return null;
    const run = this.view(runId);
    const number = tidyNumber;
    return {
      command: `run_simulation ${run.id} (${run.runs}×)`,
      result: run.definition!.outputs.map(({ key, label, unit }) => { const one = run.results[key]!; return `${label} ${number(one.median)} ${unit}${one.varies ? ` (${number(one.p10)}–${number(one.p90)})` : ''}`; }).join('\n'),
      files: [run.scriptPath],
    };
  }

  #sweepSources(): void {
    this.#db.prepare('DELETE FROM simulation_sources WHERE hash NOT IN (SELECT source_hash FROM simulation_runs)').run();
  }

  #runRow(id: string): RunRow {
    const row = this.#db.prepare('SELECT * FROM simulation_runs WHERE id = ?').get(id) as unknown as RunRow | undefined;
    if (!row) throw notFound('run_not_found', 'There is no such run.');
    return row;
  }

  view(id: string): SimRun {
    return this.#view(this.#runRow(id));
  }

  #view(row: RunRow): SimRun {
    const path = (this.#db.prepare('SELECT script_path FROM simulations WHERE id = ?').get(row.simulation_id) as { script_path: string }).script_path;
    const quest = this.#db.prepare('SELECT quest_id FROM quest_simulations WHERE run_id = ? ORDER BY stamp_sequence DESC LIMIT 1').get(row.id) as { quest_id: string } | undefined;
    return {
      id: row.id,
      projectId: row.project_id,
      simulationId: row.simulation_id,
      scriptPath: path,
      by: { kind: row.by_kind, id: row.by_id, name: row.by_kind === 'member' ? this.#o.memberName(row.by_id) : '' },
      at: row.at,
      ms: row.ms,
      seed: row.seed,
      runs: row.runs,
      engine: row.engine,
      questId: quest?.quest_id ?? null,
      fromRunId: row.from_run_id,
      definition: row.definition ? (JSON.parse(row.definition) as SimDefinition) : null,
      results: row.result ? (JSON.parse(row.result) as SimRun['results']) : {},
      goals: JSON.parse(row.goals) as Record<string, SimGoal>,
      problem: row.problem ? (JSON.parse(row.problem) as SimProblem) : null,
      chart: row.chart,
    };
  }

  #runsOf(projectId: string): SimRun[] {
    return (this.#db.prepare('SELECT * FROM simulation_runs WHERE project_id = ? ORDER BY at DESC, rowid DESC').all(projectId) as unknown as RunRow[]).map((row) => this.#view(row));
  }

  /** The kept text of a run's file (the two versions, side by side). */
  source(runId: string): string {
    return this.#sourceText(this.#runRow(runId));
  }

  /** The two files, line by line. */
  sourceDiff(fromId: string, toId: string): DiffLine[] {
    return diffLines(this.source(fromId), this.source(toId));
  }

  compareWithBase(run: SimRun): SimCompare | null {
    if (run.fromRunId === null || !this.#db.prepare('SELECT 1 FROM simulation_runs WHERE id = ?').get(run.fromRunId)) return null;
    return this.compare(run.fromRunId, run.id);
  }

  /** What was changed from one run to the other, and what it did. */
  compare(fromId: string, toId: string): SimCompare {
    const [fromRow, toRow] = [this.#runRow(fromId), this.#runRow(toId)];
    if (fromRow.project_id !== toRow.project_id) throw notFound('run_not_found', 'There is no such run in this project.');
    const [from, to] = [this.#view(fromRow), this.#view(toRow)];
    const changed: SimChange[] = [];
    const look = (group: SimChange['group'], before: Array<{ key: string; label: string; unit: string; value: number | null }>, after: typeof before) => {
      for (const key of new Set([...after, ...before].map((one) => one.key))) {
        const [was, is] = [before.find((one) => one.key === key), after.find((one) => one.key === key)];
        if ((was?.value ?? null) !== (is?.value ?? null)) changed.push({ group, key, label: (is ?? was)!.label, unit: (is ?? was)!.unit, before: was?.value ?? null, after: is?.value ?? null });
      }
    };
    look('input', from.definition?.inputs ?? [], to.definition?.inputs ?? []);
    look('assumption', from.definition?.assumptions ?? [], to.definition?.assumptions ?? []);
    const outputs = (to.definition?.outputs ?? []).flatMap((output) => {
      const [before, after] = [from.results[output.key], to.results[output.key]];
      const was = from.definition?.outputs.find((one) => one.key === output.key);
      return before && after && was?.unit === output.unit ? [{ ...output, before, after }] : [];
    });
    return { fromRunId: from.id, changed, modelChanged: fromRow.source_hash !== toRow.source_hash, outputs };
  }

  /** 重跑核對: the kept file, values, seed and number of plays once more; nothing is kept of it. */
  async recheck(runId: string): Promise<Recheck> {
    const row = this.#runRow(runId);
    if (row.result_hash === null) throw conflict('run_without_result', 'This run has no result to check.');
    const played = await this.#play({ source: this.#sourceText(row), change: JSON.parse(row.change) as Record<string, number>, seed: row.seed, runs: row.runs });
    const engineChanged = row.engine !== this.#o.engine || row.rng_version !== RNG_VERSION;
    if ('problem' in played) {
      if (played.problem.code === 'busy') throw conflict('simulation_busy', 'LUDYN is running other simulations. Try again in a moment.');
      return { same: false, engineChanged, problem: played.problem, outputs: [] };
    }
    if (resultHash(played.samples) === row.result_hash) return { same: true };
    const was = this.#view(row);
    return { same: false, engineChanged, problem: null, outputs: played.definition.outputs.flatMap((one) => (was.results[one.key] ? [{ ...one, before: was.results[one.key]!.median, after: summarize(played.samples[one.key]!, null).median }] : [])) };
  }

  // ---- turning in -------------------------------------------------------------------------

  /**
   * The runs a turn-in lists: those that cannot count are said back one by one, the rest give an estimate for each goal
   * they answer. Only what is already kept is read; nothing is run for a turn-in.
   */
  readTurnIn(projectId: string, raw: unknown): TurnInSimulations {
    const listed = Array.isArray(raw) ? [...new Set(raw.map((one) => (typeof one === 'string' ? one.trim() : '')))] : [];
    const out: TurnInSimulations = { runIds: [], estimates: [], refused: [] };
    if (given(raw) && !Array.isArray(raw)) out.refused.push({ simulation: '', reason: 'simulations is a list of run ids.' });
    listed.forEach((id, index) => {
      const refuse = (reason: string) => void out.refused.push({ simulation: plainText(id, NAME_MAX), reason });
      const row = this.#db.prepare('SELECT * FROM simulation_runs WHERE id = ?').get(id) as unknown as RunRow | undefined;
      if (index >= PER_TURN_IN) return refuse(`At most ${PER_TURN_IN} simulations in one turn-in.`);
      if (!row || row.project_id !== projectId) return refuse('There is no such run in your project. run_simulation gives the id.');
      if (row.result === null) return refuse('This run failed, so it has no result.');
      const run = this.#view(row);
      out.runIds.push(run.id);
      for (const [output, then] of Object.entries(run.goals)) {
        const goal = this.#goalRow(then.id);
        const result = run.results[output];
        if (!goal || goal.removed_at !== null || goal.unit !== then.unit || !result) continue;
        // Two runs for one goal: the later in the list.
        out.estimates = out.estimates.filter((one) => one.from.goalId !== goal.id);
        out.estimates.push({ what: goal.title, value: tidyNumber(result.median), unit: goal.unit, from: { runId: run.id, outputKey: output, goalId: goal.id, low: tidyNumber(result.p10), high: tidyNumber(result.p90) } });
      }
    });
    return out;
  }

  /**
   * The estimates of a turn-in, the runs' and the member's own together: under one name the run's counts; one the
   * member wrote under a goal's name answers that goal too, without a run; at most `most` in all.
   */
  estimatesTogether(projectId: string, simulated: SimulatedEstimate[], own: Array<{ what: string; value: number; unit: string }>, most: number): { estimates: Array<{ what: string; value: number; unit: string; from?: SimulatedEstimate['from'] }>; replaced: string[]; left: string[] } {
    const goals = this.#goals(projectId);
    const replaced = own.filter((one) => simulated.some((other) => other.what === one.what));
    const rest = own.filter((one) => !replaced.includes(one)).map((one) => {
      const goal = goals.find((row) => row.title === one.what && row.unit === one.unit);
      return goal ? { ...one, from: { runId: null, outputKey: null, goalId: goal.id, low: null, high: null } } : one;
    });
    const all = [...simulated, ...rest];
    return { estimates: all.slice(0, most), replaced: replaced.map((one) => one.what), left: all.slice(most).map((one) => one.what) };
  }

  /**
   * Whether a simulation was to be expected with this turn-in: from the numbers role (or one made from it), a quest
   * from a chapter with goals or marked as numbers, or an estimate named like a goal.
   */
  expects(projectId: string, memberId: string, questId: string, own: Array<{ what: string }>): boolean {
    if (this.#o.rolePreset(memberId) === 'balancer') return true;
    const goals = this.#goals(projectId);
    if (own.some((one) => goals.some((goal) => goal.title === one.what))) return true;
    return this.#o.chaptersOf(questId).some((chapterId) => goals.some((goal) => goal.chapter_id === chapterId) || this.#o.chapter(projectId, chapterId)?.numbers === true);
  }

  /** Writes down on the turn-in's stamp which runs came with it, or that one was missing. */
  attach(questId: string, memberId: string, runIds: string[], missing: boolean): void {
    const stamp = this.#db.prepare("SELECT MAX(sequence) AS n FROM stamps WHERE quest_id = ? AND actor = ? AND kind IN ('turned-in', 'part-back')").get(questId, memberId) as { n: number | null };
    if (stamp.n === null) return;
    const put = this.#db.prepare('INSERT INTO quest_simulations (quest_id, stamp_sequence, run_id) VALUES (?, ?, ?)');
    for (const runId of runIds) put.run(questId, stamp.n, runId);
    if (runIds.length === 0 && missing) put.run(questId, stamp.n, null);
  }

  /** What the latest turn-in of a quest carried (the desk, the quest's page). */
  ofQuest(questId: string): QuestSimulations {
    const rows = this.#db
      .prepare(
        `SELECT run_id FROM quest_simulations WHERE quest_id = ?
         AND stamp_sequence = (SELECT MAX(sequence) FROM stamps WHERE quest_id = ? AND kind IN ('turned-in', 'part-back')) ORDER BY rowid`,
      )
      .all(questId, questId) as Array<{ run_id: string | null }>;
    const runs = rows.flatMap((row) => (row.run_id === null ? [] : [this.view(row.run_id)]));
    return { runs: runs.map((run) => ({ run, compare: this.compareWithBase(run) })), missing: rows.some((row) => row.run_id === null), goalsNow: Object.fromEntries(runs.flatMap((run) => Object.values(run.goals)).flatMap(({ id }) => (this.#answersLive(id) ? [[id, asGoal(this.#goalRow(id)!)]] : []))) };
  }

  // ---- the page --------------------------------------------------------------------------------

  page(projectId: string): NumbersPage {
    const runs = this.#runsOf(projectId);
    const simulations = this.#db.prepare('SELECT * FROM simulations WHERE project_id = ? ORDER BY created_at, rowid').all(projectId) as unknown as SimulationRow[];
    return {
      targetPlayTime: this.#o.targetPlayTime(projectId),
      goals: this.#goals(projectId).map((row) => this.#goalView(row, runs)),
      simulations: simulations.map((row) => ({ id: row.id, name: row.name, scriptPath: row.script_path, runs: runs.filter((run) => run.simulationId === row.id) })),
    };
  }

  /** A project removed: none of it is archived. */
  forgetProject(projectId: string): void {
    const charts = this.#db.prepare('SELECT chart FROM simulation_runs WHERE project_id = ? AND chart IS NOT NULL').all(projectId) as Array<{ chart: string }>;
    this.#db.prepare('DELETE FROM simulation_runs WHERE project_id = ?').run(projectId);
    this.#db.prepare('DELETE FROM simulations WHERE project_id = ?').run(projectId);
    this.#db.prepare('DELETE FROM number_goals WHERE project_id = ?').run(projectId);
    this.#sweepSources();
    for (const { chart } of charts) rmSync(chart, { force: true });
  }
}

const asGoal = (row: GoalRow): SimGoal => ({ id: row.id, title: row.title, value: row.value, low: row.low, high: row.high, unit: row.unit });

function readChange(raw: unknown): Record<string, number> {
  if (!given(raw)) return {};
  if (!isObject(raw)) throw unprocessable('invalid_change', 'change is an object like { "enemyHp": 72 }.');
  const entries = Object.entries(raw);
  if (entries.length > 40) throw unprocessable('invalid_change', 'change has too many values.');
  for (const [key, value] of entries) {
    if (!isKey(key)) throw unprocessable('invalid_change', `change: "${plainText(key, NAME_MAX)}" is not the name of an input or an assumption.`);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw unprocessable('invalid_change', `change.${key} is not a number.`);
  }
  return Object.fromEntries(entries) as Record<string, number>;
}

function whole(raw: unknown, otherwise: number, least: number, most: number, code: string, message: string): number {
  if (!given(raw)) return otherwise;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < least || raw > most) throw unprocessable(code, message);
  return raw;
}

/** Why a run gave no result, in a sentence for the member that asked for it. */
export function problemSentence(problem: SimProblem): string {
  const where = problem.line ? ` (line ${problem.line})` : '';
  const said = problem.detail === '' ? '' : `: ${problem.detail}`;
  switch (problem.code) {
    case 'invalid':
      return problem.detail;
    case 'no_simulation':
      return 'The file must call simulation({ ... }) exactly once, with a run function.';
    case 'unknown_change':
      return `change: the file has no input or assumption called "${problem.detail}".`;
    case 'script_error':
      return `The file could not be read${where}${said}`;
    case 'run_error':
      return `Play ${problem.run ?? '?'} stopped with an error${where}${said}`;
    case 'not_a_number':
      return `Play ${problem.run ?? '?'}: "${problem.output ?? ''}" is not a number (${problem.detail}). run() returns plain numbers, at once, for every output.`;
    case 'timeout':
      return 'It was not done after 20 seconds and was stopped. Fewer runs, or look for a loop that never ends.';
    case 'memory':
      return 'It used more than 512 MB of memory and was stopped.';
    case 'too_big':
      return 'Its answer was too big.';
    case 'busy':
      return 'LUDYN is running other simulations. Try again in a moment.';
    default:
      return 'LUDYN could not run it: the room for simulations did not answer. This is not about your file; try again.';
  }
}
