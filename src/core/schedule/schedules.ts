import type { DatabaseSync } from 'node:sqlite';
import { dateOf, isTime, lastDue, nextAfter, type Schedule, type ScheduleRule } from '../../shared/schedule.ts';
import { ApiError, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';

// Scheduled things. Only while LUDYN is open: one that came round while it was closed (or the computer slept) is never
// made up for by itself; it is listed as missed, and the user starts it or not. Nothing is approved for anybody: what a
// scheduled quest or command asks for waits for the user as always.

/** Later than this, it was not "now" any more: LUDYN was closed or the computer asleep. */
export const LATE_MS = 2 * 60_000;

export interface SchedulesOptions {
  db: DatabaseSync;
  membersOf(projectId: string): Array<{ id: string }>;
  /** The project of a run sheet entry and its name, or undefined. */
  command(commandId: string): { projectId: string; name: string } | undefined;
  assign(memberId: string, input: { title: string; text: string }): { id: string };
  /** A quest that has not reached its member yet (their CLI is not running, or they are busy). */
  waiting(questId: string): boolean;
  /** Everything is held by the user (全場喊停): nothing starts by itself. */
  held(): boolean;
  run(commandId: string): unknown;
  changed(projectId: string): void;
  clock?: () => number;
}

interface Row {
  id: string;
  project_id: string;
  kind: 'quest' | 'command';
  member_id: string | null;
  command_id: string | null;
  title: string;
  rule: string;
  next_at: string | null;
  missed_at: string | null;
  last_at: string | null;
  last_problem: string | null;
  last_quest_id: string | null;
}

export class Schedules {
  #o: SchedulesOptions;
  #clock: () => number;

  constructor(options: SchedulesOptions) {
    this.#o = options;
    this.#clock = options.clock ?? Date.now;
  }

  #now(): Date {
    return new Date(this.#clock());
  }

  #row(id: string): Row {
    const row = this.#o.db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('schedule_not_found', 'There is no such schedule.');
    return row;
  }

  #present(row: Row): Schedule {
    return {
      id: row.id,
      projectId: row.project_id,
      kind: row.kind,
      memberId: row.member_id,
      commandId: row.command_id,
      title: row.kind === 'command' ? (this.#o.command(row.command_id ?? '')?.name ?? row.title) : row.title,
      when: JSON.parse(row.rule) as ScheduleRule,
      nextAt: row.next_at,
      missedAt: row.missed_at,
      lastAt: row.last_at,
      lastProblem: row.last_problem,
    };
  }

  list(projectId: string): Schedule[] {
    return (this.#o.db.prepare('SELECT * FROM schedules WHERE project_id = ? ORDER BY next_at IS NULL, next_at, created_at').all(projectId) as unknown as Row[]).map((row) => this.#present(row));
  }

  #fields(projectId: string, input: Record<string, unknown>): Pick<Row, 'kind' | 'member_id' | 'command_id' | 'title' | 'rule' | 'next_at'> {
    const when = (input['when'] ?? {}) as Record<string, unknown>;
    const time = String(when['time'] ?? '');
    if (!isTime(time)) throw unprocessable('invalid_schedule_time', 'time must be HH:MM.');
    let rule: ScheduleRule;
    if (when['rule'] === 'daily') rule = { rule: 'daily', time };
    else if (when['rule'] === 'weekly' && Number.isInteger(when['weekday']) && Number(when['weekday']) >= 0 && Number(when['weekday']) <= 6) rule = { rule: 'weekly', weekday: Number(when['weekday']), time };
    else if (when['rule'] === 'once' && dateOf(String(when['date'] ?? ''))) rule = { rule: 'once', date: String(when['date']), time };
    else throw unprocessable('invalid_schedule_rule', 'when must be daily, weekly with a weekday (0 to 6), or once with a date.');
    const next = nextAfter(rule, this.#now());
    if (!next) throw unprocessable('schedule_in_the_past', 'That time has passed.');
    const kept = { rule: JSON.stringify(rule), next_at: next.toISOString() };
    if (input['kind'] === 'quest') {
      const memberId = String(input['memberId'] ?? '');
      if (!this.#o.membersOf(projectId).some((member) => member.id === memberId)) throw unprocessable('invalid_member', 'Choose a member of this project.');
      const title = String(input['title'] ?? '').trim().slice(0, 120);
      if (title === '') throw unprocessable('invalid_title', 'A quest needs a title.');
      return { kind: 'quest', member_id: memberId, command_id: null, title, ...kept };
    }
    const command = input['kind'] === 'command' ? this.#o.command(String(input['commandId'] ?? '')) : undefined;
    if (!command || command.projectId !== projectId) throw unprocessable('invalid_schedule_kind', 'Choose a quest for a member, or a command of this project.');
    return { kind: 'command', member_id: null, command_id: String(input['commandId']), title: command.name, ...kept };
  }

  create(projectId: string, input: Record<string, unknown>): Schedule {
    const f = this.#fields(projectId, input);
    const id = newId('scd');
    this.#o.db
      .prepare('INSERT INTO schedules (id, project_id, kind, member_id, command_id, title, rule, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, f.kind, f.member_id, f.command_id, f.title, f.rule, f.next_at, this.#now().toISOString());
    this.#o.changed(projectId);
    return this.#present(this.#row(id));
  }

  update(id: string, input: Record<string, unknown>): Schedule {
    const row = this.#row(id);
    const f = this.#fields(row.project_id, input);
    this.#o.db.prepare('UPDATE schedules SET kind = ?, member_id = ?, command_id = ?, title = ?, rule = ?, next_at = ?, missed_at = NULL WHERE id = ?').run(f.kind, f.member_id, f.command_id, f.title, f.rule, f.next_at, id);
    this.#o.changed(row.project_id);
    return this.#present(this.#row(id));
  }

  remove(id: string): void {
    const row = this.#row(id);
    this.#o.db.prepare('DELETE FROM schedules WHERE id = ?').run(id);
    this.#o.changed(row.project_id);
  }

  /**
   * What came round: done now, or, when its time is past by more than `lateMs`, kept as missed. Asked every few seconds; and
   * once as LUDYN opens, with 0: whatever came round before that came round while it was closed.
   */
  tick(lateMs = LATE_MS): void {
    const now = this.#now();
    const due = this.#o.db.prepare('SELECT * FROM schedules WHERE next_at IS NOT NULL AND next_at <= ?').all(now.toISOString()) as unknown as Row[];
    for (const row of due) {
      const rule = JSON.parse(row.rule) as ScheduleRule;
      const last = lastDue(rule, new Date(row.next_at!), now);
      // Too late; or held by the user; or the one before still waits for its member, who would otherwise find a pile of
      // them and do them all.
      const late = now.getTime() - last.getTime() > lateMs || this.#o.held() || (row.last_quest_id !== null && this.#o.waiting(row.last_quest_id));
      // The next time first: whatever happens with this one, it is not done twice.
      this.#o.db.prepare('UPDATE schedules SET next_at = ?, missed_at = COALESCE(?, missed_at) WHERE id = ?').run(nextAfter(rule, now)?.toISOString() ?? null, late ? last.toISOString() : null, row.id);
      if (!late) this.#start(row);
      this.#o.changed(row.project_id);
    }
  }

  #start(row: Row): void {
    let problem = '';
    try {
      if (row.kind === 'command') {
        if (!this.#o.command(row.command_id ?? '')) throw new ApiError(404, 'command_gone', 'That command is gone.');
        this.#o.run(row.command_id!);
      } else {
        if (row.member_id === null) throw new ApiError(404, 'member_gone', 'That member is gone.');
        const quest = this.#o.assign(row.member_id, { title: row.title, text: row.title });
        this.#o.db.prepare('UPDATE schedules SET last_quest_id = ? WHERE id = ?').run(quest.id, row.id);
      }
    } catch (error) {
      problem = error instanceof ApiError ? error.code : 'other';
    }
    this.#o.db.prepare('UPDATE schedules SET last_at = ?, last_problem = ? WHERE id = ?').run(this.#now().toISOString(), problem, row.id);
  }

  missed(): Schedule[] {
    return (this.#o.db.prepare('SELECT * FROM schedules WHERE missed_at IS NOT NULL ORDER BY missed_at').all() as unknown as Row[]).map((row) => this.#present(row));
  }

  /** The user starts a missed one after all. */
  startMissed(id: string): Schedule {
    const row = this.#row(id);
    const won = this.#o.db.prepare('UPDATE schedules SET missed_at = NULL WHERE id = ? AND missed_at IS NOT NULL').run(id);
    if (won.changes !== 1) throw new ApiError(409, 'schedule_not_missed', 'This one is not waiting any more.');
    this.#start(row);
    this.#o.changed(row.project_id);
    return this.#present(this.#row(id));
  }

  /** The user has seen what was missed; the rest wait for their next time. */
  seen(): void {
    const projects = new Set(this.missed().map((one) => one.projectId));
    this.#o.db.prepare('UPDATE schedules SET missed_at = NULL WHERE missed_at IS NOT NULL').run();
    for (const projectId of projects) this.#o.changed(projectId);
  }
}
