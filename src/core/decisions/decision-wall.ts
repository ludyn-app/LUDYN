import type { DatabaseSync } from 'node:sqlite';
import type { DecisionEntry, DecisionWords, WaitingCard } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';

// The decision wall: what the user decided, written once at the stamp, and the overturn slips the user opens from it.

/** What a new overturn says, and why: one sentence, and a reason that may be empty. */
export const OVERTURN_TEXT_LIMIT = 300;
export const OVERTURN_WHY_LIMIT = 1000;
/** The wall lists this many at most, newest first. */
export const WALL_LIMIT = 2000;

export interface DecidedInput {
  projectId: string;
  source: DecisionEntry['source'];
  kind: DecisionEntry['kind'];
  ref: string;
  question: DecisionWords;
  options: Array<DecisionWords & { by: string | null }>;
  chosen: number | null;
  chosenText?: string;
  raisedBy: string;
  raisedName: string;
  questId?: string | null;
  questTitle?: string | null;
  tableId?: string | null;
  tableTopic?: string | null;
  overturns?: string | null;
  at?: string;
  /** Stamped by LUDYN under YOLO, which the user turned on at this time (requirement 3). */
  yoloSince?: string | null;
}

interface Row {
  id: string;
  project_id: string;
  source: DecisionEntry['source'];
  kind: DecisionEntry['kind'];
  ref: string;
  question: string;
  options: string;
  chosen: number | null;
  chosen_text: string;
  raised_by: string;
  raised_name: string;
  quest_id: string | null;
  quest_title: string | null;
  table_id: string | null;
  table_topic: string | null;
  overturns: string | null;
  decided_at: string;
  stamped_by: '' | 'yolo';
  yolo_since: string | null;
}

interface SlipRow {
  id: string;
  project_id: string;
  entry_id: string;
  text: string;
  why: string;
  state: 'waiting' | 'taken' | 'kept';
  asked_at: string;
}

export class DecisionWall {
  #db: DatabaseSync;
  #events: EventHub;

  constructor(db: DatabaseSync, events: EventHub) {
    this.#db = db;
    this.#events = events;
  }

  #changed(projectId: string): void {
    this.#events.publish('decisions.changed', projectId, { projectId });
  }

  /** A decision was stamped: written as it is now. A second time for the same thing is left out. */
  record(input: DecidedInput): void {
    const done = this.#db
      .prepare(
        `INSERT INTO decision_wall (id, project_id, source, kind, ref, question, options, chosen, chosen_text, raised_by, raised_name, quest_id, quest_title, table_id, table_topic, overturns, decided_at, stamped_by, yolo_since)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ref) DO NOTHING`,
      )
      .run(
        newId('dwe'),
        input.projectId,
        input.source,
        input.kind,
        input.ref,
        JSON.stringify(input.question),
        JSON.stringify(input.options),
        input.chosen,
        input.chosenText ?? '',
        input.raisedBy,
        input.raisedName,
        input.questId ?? null,
        input.questTitle ?? null,
        input.tableId ?? null,
        input.tableTopic ?? null,
        input.overturns ?? null,
        input.at ?? new Date().toISOString(),
        input.yoloSince ? 'yolo' : '',
        input.yoloSince ?? null,
      );
    if (done.changes > 0) this.#changed(input.projectId);
  }

  #present(row: Row, overturnedBy: Row | undefined, waiting: boolean): DecisionEntry {
    return {
      id: row.id,
      projectId: row.project_id,
      source: row.source,
      kind: row.kind,
      ref: row.ref,
      question: JSON.parse(row.question) as DecisionWords,
      options: JSON.parse(row.options) as DecisionEntry['options'],
      chosen: row.chosen,
      chosenText: row.chosen_text,
      raisedBy: row.raised_by,
      raisedName: row.raised_name,
      questId: row.quest_id,
      questTitle: row.quest_title,
      tableId: row.table_id,
      tableTopic: row.table_topic,
      overturns: row.overturns,
      overturnedBy: overturnedBy?.id ?? null,
      stampedBy: row.stamped_by === 'yolo' ? 'yolo' : '',
      yoloSince: row.yolo_since ?? null,
      overturnWaiting: waiting,
      decidedAt: row.decided_at,
    };
  }

  /** The project's decisions, newest first; each says what overturned it, if anything did. */
  list(projectId: string): DecisionEntry[] {
    const rows = this.#db.prepare('SELECT * FROM decision_wall WHERE project_id = ? ORDER BY decided_at DESC, rowid DESC LIMIT ?').all(projectId, WALL_LIMIT) as unknown as Row[];
    const by = new Map<string, Row>();
    for (const row of rows) if (row.overturns && !by.has(row.overturns)) by.set(row.overturns, row);
    const waiting = new Set((this.#db.prepare("SELECT entry_id FROM overturn_slips WHERE project_id = ? AND state = 'waiting'").all(projectId) as Array<{ entry_id: string }>).map((one) => one.entry_id));
    return rows.map((row) => this.#present(row, by.get(row.id), waiting.has(row.id)));
  }

  #entry(entryId: string): Row {
    const row = this.#db.prepare('SELECT * FROM decision_wall WHERE id = ?').get(entryId) as unknown as Row | undefined;
    if (!row) throw notFound('decision_not_found', 'No such decision on the wall.');
    return row;
  }

  /**
   * The user asks to overturn a decision: a new request slip on My Desk. The wall does not change until it is stamped.
   * One that was overturned already, or has a slip waiting, cannot be asked again.
   */
  overturn(entryId: string, input: Record<string, unknown>): { slipId: string } {
    const entry = this.#entry(entryId);
    const text = typeof input['text'] === 'string' ? input['text'].trim() : '';
    const why = typeof input['why'] === 'string' ? input['why'].trim() : '';
    if (text === '' || [...text].length > OVERTURN_TEXT_LIMIT) throw unprocessable('invalid_text', `text needs 1 to ${OVERTURN_TEXT_LIMIT} characters.`);
    if ([...why].length > OVERTURN_WHY_LIMIT) throw unprocessable('invalid_why', `why takes at most ${OVERTURN_WHY_LIMIT} characters.`);
    if (this.#db.prepare('SELECT 1 FROM decision_wall WHERE overturns = ?').get(entryId)) throw conflict('decision_overturned', 'This decision was overturned already.');
    if (this.#db.prepare("SELECT 1 FROM overturn_slips WHERE entry_id = ? AND state = 'waiting'").get(entryId)) throw conflict('overturn_waiting', 'A slip to overturn this decision is waiting on My Desk.');
    const slipId = newId('ovs');
    this.#db.prepare("INSERT INTO overturn_slips (id, project_id, entry_id, text, why, state, asked_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?)").run(slipId, entry.project_id, entryId, text, why, new Date().toISOString());
    this.#events.publish('sheet.changed', slipId, {});
    this.#events.publish('desk.changed', slipId, {});
    this.#changed(entry.project_id);
    return { slipId };
  }

  /** The overturn slips, for the waiting tray: the user's own, so nobody asks them. */
  waitingCards(): WaitingCard[] {
    const rows = this.#db.prepare("SELECT * FROM overturn_slips WHERE state = 'waiting' ORDER BY asked_at, rowid").all() as unknown as SlipRow[];
    return rows.map((row) => {
      const entry = this.#entry(row.entry_id);
      return {
        memberId: '',
        item: { id: row.id, turnId: '', kind: 'question', source: 'hook', createdAt: row.asked_at, summary: row.text, state: 'waiting' },
        soFar: [],
        questId: entry.quest_id,
        overturnSlip: {
          id: row.id,
          projectId: row.project_id,
          entryId: entry.id,
          decidedAt: entry.decided_at,
          question: JSON.parse(entry.question) as DecisionWords,
          old: this.#present(entry, undefined, true),
          text: row.text,
          why: row.why,
        },
      };
    });
  }

  /** The user's stamp on an overturn slip: either way it is a decision on the wall; only "go with the new one" overturns. */
  answer(slipId: string, take: boolean): void {
    const row = this.#db.prepare('SELECT * FROM overturn_slips WHERE id = ?').get(slipId) as unknown as SlipRow | undefined;
    if (!row) throw notFound('slip_not_found', 'No such slip.');
    const at = new Date().toISOString();
    const entry = this.#entry(row.entry_id);
    this.#db.exec('BEGIN');
    try {
      const done = this.#db.prepare("UPDATE overturn_slips SET state = ?, answered_at = ? WHERE id = ? AND state = 'waiting'").run(take ? 'taken' : 'kept', at, slipId);
      if (done.changes === 0) throw conflict('slip_answered', 'This has already been decided.');
      // Overturned meanwhile by another slip: this one can only keep it.
      const already = this.#db.prepare('SELECT 1 FROM decision_wall WHERE overturns = ?').get(entry.id) !== undefined;
      if (take && already) throw conflict('decision_overturned', 'This decision was overturned already.');
      const old = this.#present(entry, undefined, false);
      this.record({
        projectId: row.project_id,
        source: 'slip',
        kind: 'overturn',
        ref: slipId,
        question: { key: 'say.wall.overturnAsk', params: { date: entry.decided_at, q: JSON.parse(entry.question) as DecisionWords } },
        options: [
          { key: 'say.wall.overturnNew', params: { text: row.text }, by: null },
          { key: 'say.wall.overturnKeep', params: { old: oldChoice(old) }, by: null },
        ],
        chosen: take ? 0 : 1,
        chosenText: take ? row.text : '',
        raisedBy: '',
        raisedName: '',
        questId: entry.quest_id,
        questTitle: entry.quest_title,
        overturns: take ? entry.id : null,
        at,
      });
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    this.#events.publish('sheet.changed', slipId, {});
    this.#events.publish('desk.changed', slipId, {});
  }
}

/** What an entry chose, as words: the option, the user's own words, or that none was taken. */
export function oldChoice(entry: Pick<DecisionEntry, 'chosen' | 'chosenText' | 'options'>): DecisionWords {
  if (entry.chosen !== null && entry.chosen >= 0 && entry.options[entry.chosen]) {
    const { by: _by, ...words } = entry.options[entry.chosen]!;
    return words;
  }
  if (entry.chosen === -1) return { key: 'say.wall.none' };
  return { text: entry.chosenText };
}
