import type { DatabaseSync } from 'node:sqlite';
import type { CostSource, QuestCost } from '../../shared/api-types.ts';
import type { SpendLimits, TypedCost } from '../../shared/asset-orders.ts';
import { ApiError, unprocessable } from '../errors.ts';

// What finished work cost, in numbers.
// - An amount always says how it is known: typed by the user, reported by the service, an estimate, or not known.
//   "Not known" is never shown or counted as zero; "it cost nothing" is a typed 0.
// - Units are the user's or the service's own words; amounts in different units are never added or converted.
// - A piece of work sent back still counts: each has its own row.
// - Before LUDYN spends, the estimate is put down against the limits in one step, so two sent at once cannot both fit
//   into room for one. The month is the user's calendar month, and only what LUDYN knows of is in it.

const MICRO = 1_000_000;
export const UNIT_LIMIT = 20;
const AMOUNT_LIMIT = 1_000_000_000;

export type { SpendLimits };

export interface MonthSpent {
  unit: string;
  /** Spent and put down for work under way. */
  amount: number;
  /** Of it, only estimated so far. */
  estimated: number;
  /** How many pieces of work this month cost an amount nobody knows. */
  unknown: number;
}

function microsOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > AMOUNT_LIMIT) throw unprocessable('cost_amount_invalid', 'The amount must be a number, 0 or more.');
  return Math.round(value * MICRO);
}

/** A unit as it is kept: short, one line, and US dollars always "USD". */
export function unitOf(value: unknown): string {
  const unit = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (unit === '' || [...unit].length > UNIT_LIMIT || /[\p{Cc}\p{Cf}]/u.test(unit)) throw unprocessable('cost_unit_invalid', `A unit of 1 to ${UNIT_LIMIT} characters is needed.`);
  return /^(us\$|\$|usd)$/i.test(unit) ? 'USD' : unit;
}

export class Costs {
  #db: DatabaseSync;
  #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #put(work: { workId: string; questId: string | null; serviceId: string }, source: CostSource, unit: string, amount: number | null, estimate: number | null): void {
    this.#db
      .prepare(
        `INSERT INTO work_costs (work_id, quest_id, service_id, source, unit, amount, estimate, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (work_id) DO UPDATE SET quest_id = excluded.quest_id, source = excluded.source, unit = excluded.unit, amount = excluded.amount, estimate = coalesce(excluded.estimate, estimate)`,
      )
      .run(work.workId, work.questId, work.serviceId, source, unit, amount, estimate, new Date(this.#now()).toISOString());
  }

  /** Reads what the window sent as a cost, before anything is done with it. */
  static read(input: unknown): TypedCost {
    if (input === 'unknown' || input === 'none') return input;
    const given = (typeof input === 'object' && input !== null ? input : {}) as { amount?: unknown; unit?: unknown };
    return { amount: microsOf(given.amount) / MICRO, unit: unitOf(given.unit) };
  }

  /** What the user entered on accepting or sending back: an amount with its unit, "I do not know", or "nothing" (a 0 without a unit). */
  typed(work: { workId: string; questId: string | null; serviceId: string }, cost: TypedCost): void {
    if (cost === 'unknown') this.#put(work, 'unknown', '', null, null);
    else if (cost === 'none') this.#put(work, 'typed', '', 0, null);
    else this.#put(work, 'typed', unitOf(cost.unit), microsOf(cost.amount), null);
  }

  /**
   * What the service says the work really cost; takes the place of the estimate. Said only in another unit (its own points),
   * it takes no place: the estimate goes on counting towards the limits, and the points are noted beside it.
   */
  reported(work: { workId: string; questId: string | null; serviceId: string }, cost: { amount: number; unit: string }): void {
    const unit = unitOf(cost.unit);
    const beside = this.#db.prepare("UPDATE work_costs SET also_unit = ?, also_amount = ? WHERE work_id = ? AND source = 'estimated' AND unit != ?").run(unit, microsOf(cost.amount), work.workId, unit);
    if (beside.changes === 0) this.#put(work, 'reported', unit, microsOf(cost.amount), null);
  }

  /** The service says nothing was charged (a failed or cancelled job): its estimate is taken back. */
  free(workId: string): void {
    this.#db.prepare("DELETE FROM work_costs WHERE work_id = ? AND source = 'estimated'").run(workId);
  }

  /** Checks the limits and puts the estimate down, in one step; throws, and puts nothing down, when it does not fit. */
  reserve(work: { workId: string; questId: string | null; serviceId: string }, estimate: { amount: number; unit: string }): void {
    this.mustFit(work.serviceId, estimate);
    const micros = microsOf(estimate.amount);
    this.#put(work, 'estimated', unitOf(estimate.unit), micros, micros);
  }

  mustFit(serviceId: string, estimate: { amount: number; unit: string }): void {
    const problem = this.over(serviceId, estimate);
    if (problem) throw new ApiError(409, problem.why, 'This would go over a limit you set.', { limit: problem.limit, unit: problem.unit });
  }

  /** Why a piece of work at this estimate cannot be sent, or null. Limits that were never set, or in another unit, stop it too. */
  over(serviceId: string, estimate: { amount: number; unit: string }): { why: 'spend_limit_each' | 'spend_limit_month' | 'spend_limit_unset'; limit: number; unit: string } | null {
    const limits = this.limits(serviceId);
    const unit = unitOf(estimate.unit);
    if (!limits || limits.unit !== unit) return { why: 'spend_limit_unset', limit: 0, unit };
    const wanted = microsOf(estimate.amount);
    if (limits.each !== null && wanted > microsOf(limits.each)) return { why: 'spend_limit_each', limit: limits.each, unit };
    if (limits.month !== null && this.#month(serviceId, unit).amount + wanted > microsOf(limits.month)) return { why: 'spend_limit_month', limit: limits.month, unit };
    return null;
  }

  limits(serviceId: string): SpendLimits | null {
    const row = this.#db.prepare('SELECT unit, each, month FROM spend_limits WHERE service_id = ?').get(serviceId) as { unit: string; each: number | null; month: number | null } | undefined;
    return row ? { unit: row.unit, each: row.each === null ? null : row.each / MICRO, month: row.month === null ? null : row.month / MICRO } : null;
  }

  setLimits(serviceId: string, limits: SpendLimits): void {
    const micros = (value: number | null) => (value === null ? null : microsOf(value));
    this.#db
      .prepare('INSERT INTO spend_limits (service_id, unit, each, month) VALUES (?, ?, ?, ?) ON CONFLICT (service_id) DO UPDATE SET unit = excluded.unit, each = excluded.each, month = excluded.month')
      .run(serviceId, unitOf(limits.unit), micros(limits.each), micros(limits.month));
  }

  #month(serviceId: string, unit: string): { amount: number; estimated: number; unknown: number } {
    const now = new Date(this.#now());
    const from = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    return this.#db
      .prepare(
        `SELECT coalesce(sum(amount) FILTER (WHERE unit = :unit), 0) AS amount, coalesce(sum(amount) FILTER (WHERE unit = :unit AND source = 'estimated'), 0) AS estimated, count(*) FILTER (WHERE source = 'unknown') AS unknown
         FROM work_costs WHERE service_id = :service AND at >= :from`,
      )
      .get({ unit, service: serviceId, from }) as { amount: number; estimated: number; unknown: number };
  }

  spentThisMonth(serviceId: string, unit: string): MonthSpent {
    const month = this.#month(serviceId, unit);
    return { unit, amount: month.amount / MICRO, estimated: month.estimated / MICRO, unknown: month.unknown };
  }

  /** The unit the user entered last for this service member, to fill in the next time. */
  lastUnit(serviceId: string): string | null {
    return (this.#db.prepare("SELECT unit FROM work_costs WHERE service_id = ? AND source = 'typed' AND unit != '' ORDER BY at DESC, rowid DESC LIMIT 1").get(serviceId) as { unit: string } | undefined)?.unit ?? null;
  }

  /** One piece of work's cost; `over`: it cost more than was estimated. */
  ofWork(workId: string): (QuestCost & { over: boolean; also?: { unit: string; amount: number } }) | null {
    const row = this.#db.prepare('SELECT source, unit, amount, estimate, also_unit, also_amount FROM work_costs WHERE work_id = ?').get(workId) as { source: CostSource; unit: string; amount: number | null; estimate: number | null; also_unit: string | null; also_amount: number | null } | undefined;
    if (!row) return null;
    return {
      source: row.source,
      unit: row.unit,
      amount: row.amount === null ? null : row.amount / MICRO,
      count: 1,
      over: row.estimate !== null && row.amount !== null && row.amount > row.estimate,
      ...(row.also_unit !== null ? { also: { unit: row.also_unit, amount: row.also_amount! / MICRO } } : {}),
    };
  }

  /** What a quest cost so far (Quest.costs), all its pieces of work, one entry per unit and source. */
  ofQuest(questId: string): QuestCost[] {
    const rows = this.#db
      .prepare(
        `SELECT source, unit, sum(amount) AS amount, count(*) AS count FROM (
           SELECT source, unit, amount, at, rowid AS n, 0 AS beside FROM work_costs WHERE quest_id = :quest
           UNION ALL SELECT 'reported', also_unit, also_amount, at, rowid, 1 FROM work_costs WHERE quest_id = :quest AND also_unit IS NOT NULL
         ) GROUP BY unit, source ORDER BY min(beside), min(at), min(n)`,
      )
      .all({ quest: questId }) as Array<{ source: CostSource; unit: string; amount: number | null; count: number }>;
    return rows.map((row) => ({ source: row.source, unit: row.unit, amount: row.amount === null ? null : row.amount / MICRO, count: row.count }));
  }
}
