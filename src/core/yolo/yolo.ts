import type { DatabaseSync } from 'node:sqlite';
import type { SheetItem, SheetQuestion, YoloBack, YoloLength, YoloLine, YoloRun, YoloSkip, YoloState, YoloSummary } from '../../shared/api-types.ts';
import { crewPickOf, shownAnswer } from '../../shared/crew-pick.ts';
import { conflict, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';

// YOLO: the one exception to "LUDYN does not approve for you", because the user turned it on, for a length of time
// chosen then. While it is on, a request slip on which every question has exactly one crew pick is stamped with those
// picks by LUDYN, in wet ink for 10 s, and goes to the CLI the same way the user's own stamp does. Nothing else: every
// clearance, spending, take-in, merge, push, policies and the roster wait for the user. No flag goes to any CLI and no
// CLI setting changes. It pauses while the user is marked away; cards that came meanwhile are left for the user.
// Turning it off, the time running out, stop all and LUDYN closing all end it; picks still in wet ink then are taken
// back.

/** YOLO's wet ink: longer than the user's 1.5 s, because the one pressing is not the user. */
export const YOLO_INK_MS = 10_000;
export const YOLO_LENGTHS: readonly YoloLength[] = ['30m', '1h', '2h', 'today'];
const LENGTH_MS: Record<Exclude<YoloLength, 'today'>, number> = { '30m': 30 * 60_000, '1h': 60 * 60_000, '2h': 120 * 60_000 };

export interface YoloMark {
  runId: string;
  since: string;
  state: 'picked' | 'taken-back' | 'system-back' | 'left' | 'paused';
  reason?: YoloSkip;
  back?: YoloBack;
}

/** What YOLO needs of the worksheet (set up by the core). */
export interface YoloSheet {
  /** Stamps the slip with these answers in YOLO's wet ink, marked as YOLO's pick. */
  stampAsYolo(itemId: string, answers: Record<string, string>, mark: YoloMark, inkMs: number): void;
  mark(itemId: string, mark: YoloMark): void;
  /** LUDYN takes back every pick of this YOLO still in wet ink (away, or YOLO ended); how many. */
  takeBackYolo(runId: string, by: 'paused' | 'ended'): number;
  /** After LUDYN was closed: this YOLO's picks left in wet ink, now taken back by LUDYN; how many. */
  leftWet(runId: string): number;
  /** The cards this YOLO marked, oldest first. */
  marked(runId: string): Array<{ itemId: string; memberId: string; item: SheetItem }>;
}

export interface YoloOptions {
  db: DatabaseSync;
  events: EventHub;
  sheet: YoloSheet;
  away: () => boolean;
  member: (memberId: string) => { name: string; projectId: string; projectName: string } | undefined;
  autoAccept: () => YoloState['autoAccept'];
  now?: () => Date;
}

interface Row {
  id: string;
  started_at: string;
  until_at: string;
  length: YoloLength;
  ended_at: string | null;
  ended_by: YoloRun['endedBy'];
  pauses: string;
  wet_at_end: number;
  summary_seen: number;
}

/** Why YOLO leaves a request slip for the user, or null when every question has exactly one crew pick. */
export function yoloSkipOf(kind: SheetItem['kind'], questions: SheetQuestion[]): YoloSkip | null {
  if (kind !== 'question') return 'clearance';
  if (questions.length === 0) return 'no-pick';
  if (questions.some((question) => question.multiSelect)) return 'several';
  const picks = questions.filter((question) => crewPickOf(question) !== null).length;
  if (picks === questions.length) return null;
  return picks === 0 ? 'no-pick' : 'half-pick';
}

export class Yolo {
  #o: YoloOptions;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: YoloOptions) {
    this.#o = options;
    // LUDYN closed while YOLO was on: it is off now and does not come back by itself; the summary shows at this
    // start, saying LUDYN was closed.
    const open = this.#open();
    if (open) {
      const at = new Date(Math.min(this.#now().getTime(), Date.parse(open.until_at))).toISOString();
      // Picks that were in wet ink when LUDYN closed were never sent: counted in this YOLO's summary.
      this.#close(open, 'closed', at, this.#o.sheet.leftWet(open.id));
    }
  }

  #now(): Date {
    return this.#o.now?.() ?? new Date();
  }

  #open(): Row | undefined {
    return this.#o.db.prepare('SELECT * FROM yolo_runs WHERE ended_at IS NULL').get() as Row | undefined;
  }

  #pauses(row: Row): YoloRun['pauses'] {
    try {
      const list = JSON.parse(row.pauses) as YoloRun['pauses'];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  #view(row: Row): YoloRun {
    return {
      id: row.id,
      startedAt: row.started_at,
      untilAt: row.until_at,
      length: row.length,
      endedAt: row.ended_at,
      endedBy: row.ended_by,
      pauses: this.#pauses(row),
      wetAtEnd: row.wet_at_end,
      summarySeen: row.summary_seen === 1,
    };
  }

  #paused(row: Row): boolean {
    return this.#pauses(row).some((pause) => pause.to === null);
  }

  state(): YoloState {
    const open = this.#open();
    const last = open ? undefined : (this.#o.db.prepare('SELECT * FROM yolo_runs ORDER BY started_at DESC, rowid DESC LIMIT 1').get() as Row | undefined);
    return { now: open ? this.#view(open) : null, paused: open ? this.#paused(open) : false, last: last ? this.#summary(last) : null, autoAccept: this.#o.autoAccept() };
  }

  #announce(): void {
    this.#o.events.publish('yolo.changed', 'yolo', this.state());
  }

  /** "Turn on YOLO" with a length: always an end time; 'today' is 23:59 local time. */
  start(input: Record<string, unknown>): YoloState {
    if (this.#open()) throw conflict('yolo_on', 'YOLO is already on.');
    const length = input['length'];
    if (!YOLO_LENGTHS.includes(length as YoloLength)) throw unprocessable('invalid_length', `length is one of ${YOLO_LENGTHS.join(', ')}.`);
    const now = this.#now();
    let until: Date;
    if (length === 'today') {
      until = new Date(now);
      until.setHours(23, 59, 0, 0);
      if (until.getTime() <= now.getTime()) throw unprocessable('day_over', 'Today is already over; choose a length.');
    } else until = new Date(now.getTime() + LENGTH_MS[length as Exclude<YoloLength, 'today'>]);
    const pauses = this.#o.away() ? [{ from: now.toISOString(), to: null }] : [];
    this.#o.db
      .prepare('INSERT INTO yolo_runs (id, started_at, until_at, length, pauses) VALUES (?, ?, ?, ?, ?)')
      .run(newId('ylo'), now.toISOString(), until.toISOString(), length as string, JSON.stringify(pauses));
    this.#schedule();
    this.#announce();
    return this.state();
  }

  /** Turned off (one press, no confirmation), stop all, or the time ran out. */
  end(by: 'off' | 'time' | 'stop-all'): YoloState {
    const row = this.#open();
    if (!row) {
      if (by === 'off') throw conflict('yolo_off', 'YOLO is not on.');
      return this.state();
    }
    const wet = this.#o.sheet.takeBackYolo(row.id, 'ended');
    this.#close(row, by, this.#now().toISOString(), wet);
    return this.state();
  }

  /**
   * LUDYN is closing: YOLO ends here as "LUDYN was closed", before the CLIs are ended, so a pick still in wet ink is
   * neither sent while closing nor lost: it is taken back and counted. The summary shows at the next start. (Closed
   * without this, as in a crash, the next start counts the picks left in wet ink instead.)
   */
  closing(): void {
    const row = this.#open();
    if (!row) return;
    const wet = this.#o.sheet.takeBackYolo(row.id, 'ended');
    this.#close(row, 'closed', this.#now().toISOString(), wet);
  }

  #close(row: Row, by: NonNullable<YoloRun['endedBy']>, at: string, wet: number): void {
    const pauses = this.#pauses(row).map((pause) => (pause.to === null ? { ...pause, to: at } : pause));
    this.#o.db.prepare('UPDATE yolo_runs SET ended_at = ?, ended_by = ?, pauses = ?, wet_at_end = ? WHERE id = ?').run(at, by, JSON.stringify(pauses), wet, row.id);
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#announce();
  }

  /** The summary was closed: it stays under Other on My desk until the next YOLO. */
  seen(): YoloState {
    this.#o.db.prepare('UPDATE yolo_runs SET summary_seen = 1 WHERE ended_at IS NOT NULL AND summary_seen = 0').run();
    this.#announce();
    return this.state();
  }

  /**
   * Marked away or back. Away: YOLO pauses and a pick still in wet ink is taken back. Back: it goes on if time is
   * left; the cards that came meanwhile stay the user's.
   */
  awayChanged(): void {
    const row = this.#open();
    if (!row) return;
    const away = this.#o.away();
    const paused = this.#paused(row);
    if (away === paused) return;
    const at = this.#now().toISOString();
    if (away) this.#o.sheet.takeBackYolo(row.id, 'paused');
    const pauses = away ? [...this.#pauses(row), { from: at, to: null }] : this.#pauses(row).map((pause) => (pause.to === null ? { ...pause, to: at } : pause));
    this.#o.db.prepare('UPDATE yolo_runs SET pauses = ? WHERE id = ?').run(JSON.stringify(pauses), row.id);
    this.#tick();
    this.#announce();
  }

  /**
   * A request slip or clearance came in, still waiting (called by the worksheet before anyone is told of it). While YOLO
   * is on: a slip with a crew pick on every question is stamped with them; any other card is marked why it was left.
   */
  arrived(card: { itemId: string; kind: SheetItem['kind']; questions: SheetQuestion[] }): void {
    const row = this.#open();
    if (!row || Date.parse(row.until_at) <= this.#now().getTime()) return;
    const base = { runId: row.id, since: row.started_at };
    if (this.#paused(row)) return this.#o.sheet.mark(card.itemId, { ...base, state: 'paused' });
    const skip = yoloSkipOf(card.kind, card.questions);
    if (skip) return this.#o.sheet.mark(card.itemId, { ...base, state: 'left', reason: skip });
    // The option's own label goes back, ending and all.
    const answers = Object.fromEntries(card.questions.map((question) => [question.question, question.options[crewPickOf(question)!]!.label]));
    this.#o.sheet.stampAsYolo(card.itemId, answers, { ...base, state: 'picked' }, YOLO_INK_MS);
  }

  /**
   * The summary of a YOLO, read from the cards it marked. Cards that came while away are not in it. Each card is in one
   * list only: picked only when it reached the CLI; taken back only when the user did it; what LUDYN took back (away,
   * YOLO ended, never sent) on its own list with why.
   */
  #summary(row: Row): YoloSummary {
    const picked: YoloLine[] = [];
    const takenBack: YoloLine[] = [];
    const systemBack: YoloLine[] = [];
    const left: YoloLine[] = [];
    for (const { itemId, memberId, item } of this.#o.sheet.marked(row.id)) {
      const mark = item.yolo;
      if (!mark) continue;
      const member = this.#o.member(memberId);
      const line: YoloLine = {
        itemId,
        memberId,
        memberName: member?.name ?? '',
        projectId: member?.projectId ?? '',
        projectName: member?.projectName ?? '',
        question: item.kind === 'question' ? (item.questions?.[0]?.question ?? '') : (item.summary ?? item.tool ?? ''),
        gone: member === undefined,
        at: item.createdAt,
      };
      if (mark.state === 'picked' && item.state === 'answered') {
        const answers = item.result?.answers ?? item.answer?.answers;
        picked.push({ ...line, chosen: answers ? Object.values(answers).map(shownAnswer).join('；') : '' });
      } else if (mark.state === 'picked' && item.state !== 'stamped') systemBack.push({ ...line, back: 'not-sent' });
      else if (mark.state === 'taken-back') takenBack.push(line);
      else if (mark.state === 'system-back') systemBack.push({ ...line, back: mark.back ?? 'ended' });
      else if (mark.state === 'left') left.push({ ...line, ...(mark.reason ? { reason: mark.reason } : {}) });
    }
    return { run: this.#view(row), picked, takenBack, systemBack, left };
  }

  #schedule(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const row = this.#open();
    if (!row) return;
    const wait = Math.max(0, Date.parse(row.until_at) - this.#now().getTime());
    this.#timer = setTimeout(() => this.#tick(), Math.min(wait + 50, 2 ** 31 - 1));
    this.#timer.unref?.();
  }

  /** The time is up (even while the user is away): YOLO ends by itself. */
  #tick(): void {
    const row = this.#open();
    if (!row) return;
    if (Date.parse(row.until_at) <= this.#now().getTime()) this.end('time');
    else this.#schedule();
  }

  /** For tests: LUDYN's clock moved on. */
  check(): void {
    this.#tick();
  }
}
