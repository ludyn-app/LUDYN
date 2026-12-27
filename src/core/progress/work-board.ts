import type { DatabaseSync } from 'node:sqlite';
import { BOSS, canHandOut, circleOf, moveTo, WORK_COLUMNS, workRows, type ProposalPart, type PartPlan, type WorkColumn, type WorkList, type WorkPlace, type WorkProposal, type WorkQuest, type WorkRecord, type WorkRow, type WorkRun, type WorkWait } from '../../shared/work-list.ts';
import type { ProgressQuest } from '../../shared/progress.ts';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';

// The work board: one card per piece of work. Kept here is only what the user said: their own items, where they put
// what has not started, the order, and who waits for what. What a quest says is read from the quest each time, with the
// same rule as the progress page. Nothing here starts work by itself: a quest is opened by handOut, which the user presses,
// or by giveByPlan, in a plan the user set going (dispatch.ts).

const TITLE_LIMIT = 120;
const ABOUT_LIMIT = 8000;
/** Lines pasted at once, and cards handed out at once. */
const MANY_LIMIT = 100;
/** Parts in one proposal. */
export const PARTS_LIMIT = 20;

interface ItemRow {
  id: string;
  project_id: string;
  parent_id: string | null;
  title: string;
  about: string;
  member_id: string | null;
  place: WorkPlace;
  position: number | null;
  placed_column: WorkColumn | null;
  quest_id: string | null;
  note_id: string | null;
  mine_since: string | null;
  done_at: string | null;
  created_at: string;
}
interface QuestFacts {
  id: string;
  about: string;
  parent_id: string | null;
  holder_member_id: string | null;
  delivered_at: string | null;
  held_since: string;
  created_at: string;
}
interface ProposalRow {
  id: string;
  project_id: string;
  work_id: string;
  member_id: string;
  state: 'working' | 'ready';
  parts: string;
}

export interface BoardMember {
  id: string;
  project_id: string;
  name: string;
}

type Chapters = { quests: Map<string, WorkRecord['chapter']>; notes: Map<string, WorkRecord['chapter']> };

export interface WorkBoardOptions {
  db: DatabaseSync;
  /** Every quest of the project but the dropped ones, parts too, with how each stands. */
  quests(projectId: string): ProgressQuest[];
  /** The chapter each quest, and each note of the drawer, came from. */
  chapters(projectId: string): Chapters;
  member(memberId: string): BoardMember | undefined;
  membersOf(projectId: string): BoardMember[];
  /** Whether the project is connected to teammates on other computers. */
  connected(projectId: string): boolean;
  teamwork: {
    assign(memberId: string, input: Record<string, unknown>, origin?: 'assigned' | 'drawer', via?: 'desktop' | 'system', byPlan?: boolean): { id: string };
    move(questId: string, input: Record<string, unknown>): unknown;
    rename(questId: string, input: Record<string, unknown>): unknown;
    drop(questId: string, input: Record<string, unknown>): unknown;
  };
  /** Takes a note out of the drawer for the board, and says in the end which quest it became. */
  takeNote(noteId: string): void;
  noteBecame(noteId: string, questId: string): void;
  /** Why this member cannot use LUDYN's tools now; null: it can. */
  toolsMissing(memberId: string): string | null;
  /** A line for the member's terminal: the asking for a proposal. */
  ask(memberId: string, work: { id: string; title: string; about: string; parts: string[] }): void;
  /** Who fits a part, by the rules of the assign dialogs; or the specialty nobody here has. */
  suggest(projectId: string, title: string): { memberId: string | null; missing: string | null };
  publish(projectId: string): void;
  clock?(): number;
}

type Fields = Record<string, unknown>;
const has = (input: Fields, key: string) => Object.hasOwn(input, key) && input[key] !== undefined;
const fieldsOf = (raw: unknown): Fields => (typeof raw === 'object' && raw !== null ? (raw as Fields) : {});
const invalid = (field: string) => unprocessable('invalid_argument', `${field} is not right.`);
const isPlace = (value: unknown): value is WorkPlace => value === 'wanted' || value === 'linedUp';

/** What the board asks of the plans that LUDYN hands out by role (dispatch.ts). */
export interface BoardPlans {
  /** The open runs, and the last one of a card whose run is over. */
  runs(projectId: string): WorkRun[];
  /** Somebody here can split big work. */
  producer(projectId: string): boolean;
  /** The card is being handed out by role, or its plan is being made. */
  busy(workId: string): boolean;
  /** What a part of this card has to say besides its title, when the card is to be handed out by role; null: it is not. */
  part(workId: string, raw: Record<string, unknown>, index: number): PartPlan | null;
  /** The user's changes to it. */
  changed(projectId: string, before: PartPlan, raw: Record<string, unknown>): PartPlan;
  /** The proposal is in. */
  ready(workId: string): void;
  /** The user put it away. */
  dropped(workId: string): void;
}

export class WorkBoard {
  #o: WorkBoardOptions;
  #db: DatabaseSync;
  /** Set by core. Without it no card is handed out by role. */
  plans: BoardPlans | null = null;

  constructor(options: WorkBoardOptions) {
    this.#o = options;
    this.#db = options.db;
  }

  #now(): string {
    return new Date((this.#o.clock ?? Date.now)()).toISOString();
  }

  // ---- reading --------------------------------------------------------------------------------------------------------

  /** What is on the board now, in the order it is drawn in. */
  #list(projectId: string, chapters?: Chapters): Pick<WorkList, 'records' | 'waits'> {
    const quests = new Map(this.#o.quests(projectId).map((one) => [one.questId, one]));
    const facts = new Map(
      (this.#db.prepare('SELECT id, about, parent_id, holder_member_id, delivered_at, held_since, created_at FROM quests WHERE project_id = ? AND dropped_at IS NULL').all(projectId) as unknown as QuestFacts[]).map((one) => [one.id, one]),
    );
    // Who handed it in last: still said once it is with the user or taken in.
    const handed = new Map(
      (
        this.#db
          .prepare(
            `SELECT s.quest_id AS quest, s.from_holder AS holder, s.from_name AS name, MAX(s.sequence) FROM stamps s JOIN quests q ON q.id = s.quest_id
             WHERE q.project_id = ? AND s.kind IN ('turned-in', 'part-back') AND s.from_holder IS NOT NULL AND s.from_holder <> 'boss' GROUP BY s.quest_id`,
          )
          .all(projectId) as Array<{ quest: string; holder: string; name: string | null }>
      ).map((one) => [one.quest, one]),
    );
    // Which place each has in its holder's line, as the quest log orders them; what the user sent back goes before them and is not counted.
    const nth = new Map<string, number>();
    const waiting = new Map<string, number>();
    for (const { id, holder } of this.#db
      .prepare('SELECT id, holder_member_id AS holder FROM quests WHERE project_id = ? AND holder_member_id IS NOT NULL AND delivered_at IS NULL AND accepted_at IS NULL ORDER BY position, sequence')
      .all(projectId) as Array<{ id: string; holder: string }>) {
      if (quests.get(id)?.standing === 'sent_back') continue;
      waiting.set(holder, (waiting.get(holder) ?? 0) + 1);
      nth.set(id, waiting.get(holder)!);
    }
    const members = new Set(this.#o.membersOf(projectId).map((one) => one.id));
    const still = (id: string | null) => (id === BOSS || (id !== null && members.has(id)) ? id : null);
    const items = this.#db.prepare('SELECT * FROM work_items WHERE project_id = ? ORDER BY rowid').all(projectId) as unknown as ItemRow[];
    const rowOfQuest = new Map(items.flatMap((one): Array<[string, ItemRow]> => (one.quest_id ? [[one.quest_id, one]] : [])));
    const cardOf = (questId: string) => rowOfQuest.get(questId)?.id ?? questId;

    const questPart = (one: ProgressQuest, fact: QuestFacts): WorkQuest => {
      const last = handed.get(one.questId);
      const by = one.holder ?? one.from ?? (last ? { memberId: last.holder, name: last.name ?? '' } : null);
      return {
        questId: one.questId,
        standing: one.standing,
        waitsFor: one.waitsFor,
        upNext: fact.holder_member_id !== null && fact.delivered_at === null,
        ...(nth.has(one.questId) ? { nth: nth.get(one.questId)! } : {}),
        holder: one.holder,
        by: by && { memberId: by.memberId !== null && members.has(by.memberId) ? by.memberId : null, name: by.name },
        bound: one.partOf !== null || one.preparing,
        deskItemId: one.deskItemId,
        since: one.since,
        sentBackNote: one.sentBackNote,
      };
    };

    const between = new Map(
      (this.#db.prepare("SELECT i.work_id AS id, i.state FROM work_run_items i JOIN work_runs r ON r.id = i.run_id WHERE r.project_id = ? AND i.state IN ('testing', 'parked')").all(projectId) as Array<{ id: string; state: string }>).map((one) => [one.id, one.state === 'testing' ? ('testing' as const) : ('waitsFix' as const)]),
    );
    const records: WorkRecord[] = [];
    // A row whose quest the user decided not to do is on no board, as that quest is in no number.
    for (const row of items) {
      if (row.quest_id !== null) continue;
      records.push({
        id: row.id,
        title: row.title,
        about: row.about,
        parentId: row.parent_id,
        quest: null,
        memberId: still(row.member_id),
        place: row.place,
        mineSince: row.mine_since,
        doneAt: row.done_at,
        chapter: (row.note_id !== null && chapters?.notes.get(row.note_id)) || null,
        createdAt: row.created_at,
      });
    }
    for (const [questId, quest] of quests) {
      const row = rowOfQuest.get(questId);
      const fact = facts.get(questId)!;
      records.push({
        id: row?.id ?? questId,
        title: quest.title,
        about: fact.about,
        parentId: fact.parent_id !== null ? cardOf(fact.parent_id) : (row?.parent_id ?? null),
        quest: questPart(quest, fact),
        memberId: still(row?.member_id ?? null),
        place: row?.place ?? 'linedUp',
        // "I do it myself", said before somebody had it, counts no more.
        mineSince: row?.mine_since && row.mine_since >= fact.held_since ? row.mine_since : null,
        doneAt: null,
        chapter: chapters?.quests.get(questId) ?? null,
        createdAt: fact.created_at,
        ...(row && between.has(row.id) ? { between: between.get(row.id)! } : {}),
      });
    }
    const known = new Set(records.map((one) => one.id));
    for (const one of records) if (one.parentId !== null && !known.has(one.parentId)) one.parentId = null;
    const waits = (this.#db.prepare('SELECT work_id, waits_on FROM work_waits WHERE project_id = ? ORDER BY rowid').all(projectId) as Array<{ work_id: string; waits_on: string }>)
      .filter((one) => known.has(one.work_id) && known.has(one.waits_on))
      .map((one): WorkWait => ({ id: one.work_id, on: one.waits_on }));
    const places = new Map(items.map((one) => [one.id, one]));
    return { records: ordered(records, waits, places), waits };
  }

  rows(projectId: string): WorkRow[] {
    return workRows(this.#list(projectId));
  }

  of(projectId: string): WorkList {
    const { records, waits } = this.#list(projectId, this.#o.chapters(projectId));
    const known = new Set(records.map((one) => one.id));
    const proposals = (this.#db.prepare('SELECT * FROM work_proposals WHERE project_id = ? ORDER BY rowid').all(projectId) as unknown as ProposalRow[])
      .filter((one) => known.has(one.work_id))
      .map((one): WorkProposal => ({ id: one.id, workId: one.work_id, memberId: one.member_id, state: one.state, parts: JSON.parse(one.parts) as ProposalPart[] }));
    return { records, waits, proposals, runs: (this.plans?.runs(projectId) ?? []).filter((one) => known.has(one.workId)), producer: this.plans?.producer(projectId) ?? false, thisComputerOnly: this.#o.connected(projectId) };
  }

  /** For "what to do next": the user's own items that waited for something and may start now. A quest nobody has is listed there already. */
  freed(projectId: string): WorkRow[] {
    return this.rows(projectId).filter((one) => one.quest === null && one.state === 'ready' && one.children.length === 0 && one.waitsOn.length > 0);
  }

  // ---- changing -------------------------------------------------------------------------------------------------------

  #tx(work: () => void): void {
    this.#db.exec('BEGIN');
    try {
      work();
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  #card(id: string): { projectId: string; rows: Map<string, WorkRow>; row: WorkRow } {
    const found = (this.#db.prepare('SELECT project_id FROM work_items WHERE id = ?').get(id) ?? this.#db.prepare('SELECT project_id FROM quests WHERE id = ?').get(id)) as { project_id: string } | undefined;
    const rows = new Map((found ? this.rows(found.project_id) : []).map((one) => [one.id, one]));
    const row = rows.get(id);
    if (!found || !row) throw notFound('work_not_found', 'There is no such card.');
    return { projectId: found.project_id, rows, row };
  }

  #item(id: string): ItemRow | undefined {
    return this.#db.prepare('SELECT * FROM work_items WHERE id = ?').get(id) as unknown as ItemRow | undefined;
  }

  /** A quest's own row, from the first time the user says something of it that the quest does not. */
  #keep(projectId: string, row: WorkRow): void {
    if (row.quest) this.#db.prepare("INSERT INTO work_items (id, project_id, place, quest_id, created_at) VALUES (?, ?, 'linedUp', ?, ?) ON CONFLICT DO NOTHING").run(row.id, projectId, row.quest.questId, this.#now());
  }

  #title(value: unknown): string {
    const title = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (title === '' || title.length > TITLE_LIMIT) throw unprocessable('invalid_title', `A title has 1 to ${TITLE_LIMIT} characters.`);
    return title;
  }

  #about(value: unknown): string {
    if (typeof value !== 'string' || value.length > ABOUT_LIMIT) throw invalid('about');
    return value;
  }

  #whose(projectId: string, value: unknown): string | null {
    if (value === null || value === BOSS) return value;
    const member = typeof value === 'string' ? this.#o.member(value) : undefined;
    if (member?.project_id !== projectId) throw notFound('member_not_found', 'No such member in this project.');
    return member.id;
  }

  #worker(projectId: string, value: unknown): string {
    const memberId = this.#whose(projectId, value ?? null);
    if (memberId === null || memberId === BOSS) throw notFound('member_not_found', 'Say which member.');
    return memberId;
  }

  /** `at` is one time for all that are written at once: they stand in the order they were written. */
  #insert(projectId: string, title: string, at: string, over: { about?: string; parentId?: string | null; memberId?: string | null; place?: WorkPlace; noteId?: string | null }): string {
    const id = newId('wrk');
    this.#db
      .prepare('INSERT INTO work_items (id, project_id, parent_id, title, about, member_id, place, note_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, over.parentId ?? null, title, over.about ?? '', over.memberId ?? null, over.place ?? 'wanted', over.noteId ?? null, at);
    return id;
  }

  add(projectId: string, input: Fields): { ids: string[] } {
    const { titles, place = 'wanted', noteId = null } = input;
    if (!Array.isArray(titles) || titles.length === 0 || titles.length > MANY_LIMIT) throw invalid('titles');
    if (!isPlace(place)) throw invalid('place');
    const named = titles.map((one) => this.#title(one));
    const about = has(input, 'about') ? this.#about(input['about']) : '';
    const memberId = has(input, 'memberId') ? this.#whose(projectId, input['memberId']) : null;
    const parentId = (input['parentId'] ?? null) === null ? null : this.#whole(projectId, input['parentId']).id;
    if (noteId !== null && (typeof noteId !== 'string' || named.length !== 1)) throw invalid('noteId');
    const ids: string[] = [];
    const at = this.#now();
    this.#tx(() => {
      if (noteId !== null) this.#o.takeNote(noteId);
      for (const title of named) ids.push(this.#insert(projectId, title, at, { about, memberId, place, parentId, noteId }));
    });
    this.#o.publish(projectId);
    return { ids };
  }

  /** A card that can have parts: there are only two levels. */
  #whole(projectId: string, id: unknown): WorkRow {
    const row = typeof id === 'string' ? this.rows(projectId).find((one) => one.id === id) : undefined;
    if (!row) throw notFound('work_not_found', 'There is no such card.');
    if (row.parentId !== null) throw conflict('work_two_levels', 'A part has no parts of its own.');
    return row;
  }

  change(id: string, input: Fields): void {
    const { projectId, rows, row } = this.#card(id);
    // All of it is looked at before anything is written.
    const title = has(input, 'title') ? this.#title(input['title']) : null;
    const about = has(input, 'about') ? this.#about(input['about']) : null;
    if (about !== null && row.quest) throw conflict('work_handed_out', 'The words of a quest are not changed here.');
    const memberId = has(input, 'memberId') ? this.#whose(projectId, input['memberId']) : undefined;
    const { place, mine, done } = input;
    if (place !== undefined && !isPlace(place)) throw invalid('place');
    if (done !== undefined && typeof done !== 'boolean') throw invalid('done');
    if (mine !== undefined && typeof mine !== 'boolean') throw invalid('mine');
    if (done !== undefined && (row.quest || row.children.length > 0)) throw conflict('work_done_by_member', 'What a member works on is done when the user takes it in.');
    if ((place !== undefined || mine !== undefined) && ((row.quest && row.quest.standing !== 'unclaimed') || (mine === true && row.children.length > 0))) throw conflict('work_handed_out', 'This one is handed out or done.');
    if ((done === true || mine === true) && this.plans?.busy(id)) throw conflict('work_run_already', 'This card is being handed out already.');
    const parentId = has(input, 'parentId') ? this.#parentFor(projectId, rows, row, input['parentId']) : undefined;
    const beside = input['before'] ?? input['after'];
    if (beside !== undefined && (typeof beside !== 'string' || !rows.has(beside) || beside === id)) throw notFound('work_not_found', 'There is no such card.');

    const set = (field: string, value: string | null) => this.#db.prepare(`UPDATE work_items SET ${field} = ? WHERE id = ?`).run(value, id);
    this.#tx(() => {
      this.#keep(projectId, row);
      if (title !== null && !row.quest) set('title', title);
      if (about !== null) set('about', about);
      if (memberId !== undefined) set('member_id', memberId);
      if (parentId !== undefined) set('parent_id', parentId);
      if (place !== undefined || mine !== undefined) {
        if (place !== undefined) set('place', place);
        set('mine_since', mine === true ? this.#now() : null);
        set('done_at', null);
      }
      if (done !== undefined) set('done_at', done ? this.#now() : null);
      // Put beside another one it stays there; moved without a place, it is on top. A part keeps its line under its whole.
      if (beside === undefined && (row.parentId !== null || (place === undefined && mine === undefined && done === undefined))) return;
      const order = [...rows.keys()].filter((one) => one !== id);
      order.splice(beside === undefined ? 0 : order.indexOf(beside) + (has(input, 'before') ? 0 : 1), 0, id);
      this.#place(projectId, order);
    });
    if (title !== null && row.quest) this.#o.teamwork.rename(row.quest.questId, { title });
    this.#o.publish(projectId);
  }

  /** Keeps a whole order, with the column each card stands in now. */
  #place(projectId: string, order: string[]): void {
    const now = new Map(this.rows(projectId).map((one) => [one.id, one]));
    const put = this.#db.prepare('UPDATE work_items SET position = ?, placed_column = ? WHERE id = ?');
    order.forEach((one, index) => {
      const row = now.get(one)!;
      this.#keep(projectId, row);
      put.run(index + 1, row.column, one);
    });
  }

  #parentFor(projectId: string, rows: Map<string, WorkRow>, row: WorkRow, under: unknown): string | null {
    if (row.quest?.bound) throw conflict('work_bound', 'A part a member gave out stays with its quest.');
    if (under === null) return null;
    const whole = rows.get(String(under));
    if (!whole) throw notFound('work_not_found', 'There is no such card.');
    if (whole.parentId !== null || row.children.length > 0) throw conflict('work_two_levels', 'There are only two levels.');
    if (whole === row || row.waitsOn.includes(whole) || whole.waitsOn.includes(row)) throw conflict('work_wait_own', 'A card and its own parts cannot wait for each other.');
    // The whole would then wait for this part too.
    refuseCircle(this.#list(projectId), rows, whole.id, row.id);
    return whole.id;
  }

  setWaits(id: string, input: Fields): void {
    const { projectId, rows, row } = this.#card(id);
    const on = input['on'];
    if (!Array.isArray(on)) throw invalid('on');
    const list = this.#list(projectId);
    const next = { records: list.records, waits: list.waits.filter((one) => one.id !== id) };
    for (const each of new Set(on as unknown[])) {
      const other = rows.get(String(each));
      if (!other) throw notFound('work_not_found', 'There is no such card.');
      if (other === row || other.parentId === id || row.parentId === other.id) throw conflict('work_wait_own', 'A card and its own parts cannot wait for each other.');
      refuseCircle(next, rows, id, other.id);
      next.waits = [...next.waits, { id, on: other.id }];
    }
    this.#tx(() => {
      this.#db.prepare('DELETE FROM work_waits WHERE work_id = ?').run(id);
      for (const one of next.waits) if (one.id === id) this.#wait(projectId, id, one.on);
    });
    this.#o.publish(projectId);
  }

  #wait(projectId: string, id: string, on: string): void {
    this.#db.prepare('INSERT INTO work_waits (project_id, work_id, waits_on) VALUES (?, ?, ?)').run(projectId, id, on);
  }

  /** What waits for this one waits for what it waits for as well: it is about to be left out of a plan. */
  passWaits(id: string): void {
    this.#db
      .prepare(
        `INSERT INTO work_waits (project_id, work_id, waits_on)
         SELECT DISTINCT after.project_id, after.work_id, before.waits_on FROM work_waits after JOIN work_waits before ON before.work_id = after.waits_on
         WHERE after.waits_on = ? AND NOT EXISTS (SELECT 1 FROM work_waits w WHERE w.work_id = after.work_id AND w.waits_on = before.waits_on)`,
      )
      .run(id);
  }

  remove(id: string): void {
    const { projectId, row } = this.#card(id);
    if (row.quest) throw conflict('work_is_quest', 'It is a quest now: the quest log is where the user decides not to do it.');
    this.#tx(() => {
      this.#db.prepare('UPDATE work_items SET parent_id = NULL WHERE parent_id = ?').run(id);
      this.#db.prepare('DELETE FROM work_waits WHERE work_id = ?1 OR waits_on = ?1').run(id);
      this.#db.prepare('DELETE FROM work_proposals WHERE work_id = ?').run(id);
      this.#db.prepare('DELETE FROM work_items WHERE id = ?').run(id);
    });
    this.#o.publish(projectId);
  }

  /**
   * Back from a member: the quest ends as 「不做了」 ends one, the member is told to stop, no file is touched, and the same
   * card stands in front again.
   */
  takeBack(id: string, input: Fields): { id: string } {
    const { projectId, rows, row }= this.#card(id);
    const { place } = input;
    if (!isPlace(place)) throw invalid('place');
    const move = moveTo(row, place);
    if ('no' in move && move.no === 'bound') throw conflict('work_bound', 'A part a member gave out cannot be taken back alone.');
    if (!row.quest || !('how' in move) || move.how !== 'takeBack') throw conflict('work_handed_out', 'Nobody has this one in hand.');
    this.#o.teamwork.drop(row.quest.questId, { reason: input['reason'] });
    const had = row.quest.by?.memberId ?? null;
    this.#tx(() => {
      const was = this.#item(id);
      if (!was) this.#db.prepare('INSERT INTO work_items (id, project_id, parent_id, place, created_at) VALUES (?, ?, ?, ?, ?)').run(id, projectId, row.parentId, place, row.createdAt);
      // What the user wrote, without the lines LUDYN added for the member.
      this.#db.prepare('UPDATE work_items SET title = ?, about = ?, member_id = ?, place = ?, quest_id = NULL, mine_since = NULL, done_at = NULL WHERE id = ?').run(row.title, was?.about || row.about, had, place, id);
      if (row.parentId === null) this.#place(projectId, [id, ...[...rows.keys()].filter((one) => one !== id)]);
    });
    this.#o.publish(projectId);
    return { id };
  }

  /** Hands out one or several, each to who it goes to. All are looked at before the first is sent. */
  handOut(projectId: string, input: Fields): void {
    const { items } = input;
    if (!Array.isArray(items) || items.length === 0 || items.length > MANY_LIMIT) throw invalid('items');
    const rows = new Map(this.rows(projectId).map((one) => [one.id, one]));
    const going = items.map((raw) => {
      const one = fieldsOf(raw);
      const row = rows.get(String(one['id']));
      if (!row) throw notFound('work_not_found', 'There is no such card.');
      if (!canHandOut(row)) throw conflict('work_handed_out', 'This one is handed out or done.');
      if (this.plans?.busy(row.id)) throw conflict('work_run_already', 'This card is being handed out already.');
      return {
        row,
        memberId: this.#worker(projectId, one['memberId']),
        title: has(one, 'title') ? this.#title(one['title']) : row.title,
        text: has(one, 'text') ? this.#about(one['text']).trim() : row.about,
        // What the assign panel says besides: whether it is art work, whether the reminder about scope was seen, and whether it goes before the others.
        more: Object.fromEntries(['artRelated', 'scopeConfirmed', 'scopeText', 'first'].filter((key) => has(one, key)).map((key) => [key, one[key]])),
      };
    });
    if (new Set(going.map((one) => one.row)).size !== going.length) throw invalid('items');
    for (const { row, memberId, title, text, more } of going) {
      if (row.quest) {
        // Nobody had it: it goes on as the quest it is, with what the user wrote for this member.
        if (title !== row.title) this.#o.teamwork.rename(row.quest.questId, { title });
        this.#o.teamwork.move(row.quest.questId, { memberId, ...(text !== row.about ? { text } : {}), ...(more['first'] === true ? { first: true } : {}) });
        continue;
      }
      const noteId = this.#item(row.id)!.note_id;
      const quest = this.#o.teamwork.assign(memberId, { title, text, ...more }, noteId === null ? 'assigned' : 'drawer');
      this.#db.prepare('UPDATE work_items SET quest_id = ?, title = ?, about = ?, member_id = ?, mine_since = NULL WHERE id = ?').run(quest.id, title, text, memberId, row.id);
      if (noteId !== null) this.#o.noteBecame(noteId, quest.id);
    }
    this.#o.publish(projectId);
  }

  /** One card goes to a member by a plan the user set going: the same quest as handOut makes, stamped as LUDYN's. */
  giveByPlan(id: string, memberId: string, text: string): string {
    const { projectId, row } = this.#card(id);
    if (row.quest || !canHandOut(row)) throw conflict('work_handed_out', 'This one is handed out or done.');
    const noteId = this.#item(row.id)!.note_id;
    const quest = this.#o.teamwork.assign(this.#worker(projectId, memberId), { title: row.title, text }, noteId === null ? 'assigned' : 'drawer', 'system', true);
    this.#db.prepare('UPDATE work_items SET quest_id = ?, member_id = ?, mine_since = NULL WHERE id = ?').run(quest.id, memberId, id);
    if (noteId !== null) this.#o.noteBecame(noteId, quest.id);
    return quest.id;
  }

  /** A card a plan needs besides the ones the user looked at: the test of a part, or the report at the end. */
  addByPlan(projectId: string, parentId: string, title: string, after: string | null = null): string {
    const id = this.#insert(projectId, [...title].slice(0, TITLE_LIMIT).join(''), this.#now(), { parentId, place: 'linedUp' });
    // A test stands under what it tests.
    if (after !== null) this.#db.prepare('UPDATE work_items SET position = (SELECT position + 1 FROM work_items WHERE id = ?) WHERE id = ?').run(after, id);
    return id;
  }

  // ---- 請隊員拆 -------------------------------------------------------------------------------------------------------

  /** Whether this card may be split by this member now; its project. Throws when not. */
  checkSplit(workId: string, member: unknown): { projectId: string; row: WorkRow; memberId: string } {
    const { projectId, row } = this.#card(workId);
    if (row.parentId !== null) throw conflict('work_two_levels', 'A part has no parts of its own.');
    if (row.state === 'done') throw conflict('work_handed_out', 'This one is done.');
    const memberId = this.#worker(projectId, member);
    if (this.#o.toolsMissing(memberId) !== null) throw conflict('work_cannot_propose', "This member's CLI cannot use LUDYN's tools, so it cannot hand in a proposal.");
    return { projectId, row, memberId };
  }

  /** The member is asked for a proposal. Kept before anything is said to it. */
  keepAsked(projectId: string, workId: string, memberId: string): void {
    this.#tx(() => {
      this.#db.prepare('DELETE FROM work_proposals WHERE work_id = ?').run(workId);
      this.#db.prepare("INSERT INTO work_proposals (id, project_id, work_id, member_id, state, created_at) VALUES (?, ?, ?, ?, 'working', ?)").run(newId('wpr'), projectId, workId, memberId, this.#now());
    });
  }

  askProposal(workId: string, input: Fields): void {
    if (this.plans?.busy(workId)) throw conflict('work_run_already', 'This card is being handed out already.');
    const { projectId, row, memberId } = this.checkSplit(workId, input['memberId']);
    this.keepAsked(projectId, workId, memberId);
    this.#o.ask(memberId, { id: workId, title: row.title, about: row.about, parts: row.children.map((one) => one.title) });
    this.#o.publish(projectId);
  }

  /** The member's answer. Nothing on the board changes: the user reads it, changes it, and puts it in or not. */
  propose(memberId: string, input: Fields): { parts: number } {
    const asked = this.#db.prepare("SELECT * FROM work_proposals WHERE member_id = ? AND state = 'working' ORDER BY rowid DESC").all(memberId) as unknown as ProposalRow[];
    const row = has(input, 'work_id') ? asked.find((one) => one.work_id === input['work_id']) : asked[0];
    if (!row) throw conflict('work_not_asked', 'You were not asked to split this, or it was answered already. Only ⟦user⟧ asks for a proposal.');
    const given = input['parts'];
    if (!Array.isArray(given) || given.length === 0 || given.length > PARTS_LIMIT) throw unprocessable('invalid_parts', `parts has 1 to ${PARTS_LIMIT} entries.`);
    const members = this.#o.membersOf(row.project_id);
    const keyOf = (index: number) => `p${index + 1}`;
    const parts = given.map((raw, index): ProposalPart => {
      const one = fieldsOf(raw);
      const title = this.#title(one['title']);
      const waits = one['waits_for'] ?? [];
      if (!Array.isArray(waits) || waits.some((each) => !Number.isInteger(each) || each < 1 || each > given.length || each === index + 1)) throw unprocessable('invalid_parts', `Part ${index + 1}: waits_for lists the numbers of other parts; the first part is 1.`);
      const plan = this.plans?.part(row.work_id, one, index) ?? null;
      if (plan) return { key: keyOf(index), title, memberId: null, missing: null, plan, waits: [...new Set(waits as number[])].map((each) => keyOf(each - 1)) };
      const named = typeof one['member'] === 'string' ? one['member'].trim() : '';
      const found = members.find((each) => each.name === named || each.id === named);
      const fits = found ? { memberId: found.id, missing: null } : this.#o.suggest(row.project_id, title);
      return { key: keyOf(index), title, ...fits, waits: [...new Set(waits as number[])].map((each) => keyOf(each - 1)) };
    });
    refuseRound(parts);
    this.#db.prepare("UPDATE work_proposals SET state = 'ready', parts = ? WHERE id = ?").run(JSON.stringify(parts), row.id);
    this.plans?.ready(row.work_id);
    this.#o.publish(row.project_id);
    return { parts: parts.length };
  }

  /** The proposal for a card, once it is in. */
  proposalOf(workId: string): { id: string; parts: ProposalPart[] } | null {
    const row = this.#db.prepare("SELECT * FROM work_proposals WHERE work_id = ? AND state = 'ready'").get(workId) as unknown as ProposalRow | undefined;
    return row ? { id: row.id, parts: JSON.parse(row.parts) as ProposalPart[] } : null;
  }

  #proposal(id: string): ProposalRow {
    const row = this.#db.prepare('SELECT * FROM work_proposals WHERE id = ?').get(id) as unknown as ProposalRow | undefined;
    if (!row) throw notFound('work_proposal_not_found', 'There is no such proposal.');
    return row;
  }

  /**
   * The user's changes to a proposal: titles, people or roles, parts left out, the order. Who waits for whom stays as it was
   * proposed; what waited for a part of a plan that is left out waits for what that one waited for.
   */
  changeProposal(id: string, input: Fields): void {
    const row = this.#proposal(id);
    const was = new Map((JSON.parse(row.parts) as ProposalPart[]).map((one) => [one.key, one]));
    const all = new Map(was);
    const given = input['parts'];
    if (!Array.isArray(given)) throw invalid('parts');
    const kept = given.map((raw): ProposalPart => {
      const one = fieldsOf(raw);
      const before = was.get(String(one['key']));
      const { title } = one;
      if (!before || typeof title !== 'string' || title.length > TITLE_LIMIT) throw invalid('parts');
      was.delete(before.key);
      if (before.plan) {
        const { waits = before.waits } = one;
        if (!Array.isArray(waits) || waits.some((each) => !all.has(String(each)) || each === before.key)) throw invalid('parts');
        return { ...before, title, waits: waits as string[], plan: this.plans?.changed(row.project_id, before.plan, one) ?? before.plan };
      }
      return { ...before, title, memberId: this.#whose(row.project_id, one['memberId'] ?? null), missing: one['missing'] == null ? null : before.missing };
    });
    const keys = new Set(kept.map((one) => one.key));
    const through = (key: string): string[] => (keys.has(key) ? [key] : all.get(key)?.plan ? all.get(key)!.waits.flatMap(through) : []);
    const next = kept.map((one) => ({ ...one, waits: [...new Set(one.waits.flatMap(through))].filter((key) => key !== one.key) }));
    refuseRound(next);
    this.#db.prepare('UPDATE work_proposals SET parts = ? WHERE id = ?').run(JSON.stringify(next), id);
    this.#o.publish(row.project_id);
  }

  /** The parts become cards. Nothing is handed out by this. `then`: what a plan writes down with them, all or nothing. */
  putIn(id: string, then?: (made: Array<{ workId: string; part: ProposalPart }>) => void): void {
    const row = this.#proposal(id);
    this.#whole(row.project_id, row.work_id);
    const parts = (JSON.parse(row.parts) as ProposalPart[]).filter((one) => one.title.trim() !== '');
    if (parts.length === 0) throw unprocessable('invalid_title', 'There is nothing to put in.');
    if (!then && parts.some((one) => one.plan)) throw conflict('work_run_plan', 'This is a plan LUDYN hands out: say yes to it, or stop it.');
    const at = this.#now();
    this.#tx(() => {
      const made = new Map(parts.map((one) => [one.key, this.#insert(row.project_id, this.#title(one.title), at, { parentId: row.work_id, memberId: one.memberId, ...(then ? { place: 'linedUp' as const } : {}) })]));
      for (const one of parts) for (const on of one.waits) if (made.has(on)) this.#wait(row.project_id, made.get(one.key)!, made.get(on)!);
      if (then) {
        // They stay in the order of the plan, with room under each for its test.
        parts.forEach((one, index) => this.#db.prepare('UPDATE work_items SET position = ? WHERE id = ?').run((index + 1) * 10, made.get(one.key)!));
        then(parts.map((part) => ({ workId: made.get(part.key)!, part })));
      }
      this.#db.prepare('DELETE FROM work_proposals WHERE id = ?').run(id);
    });
    this.#o.publish(row.project_id);
  }

  dropProposal(id: string): void {
    const row = this.#proposal(id);
    this.#db.prepare('DELETE FROM work_proposals WHERE id = ?').run(id);
    this.plans?.dropped(row.work_id);
    this.#o.publish(row.project_id);
  }

  // ---- what a member reads --------------------------------------------------------------------------------------------

  /** The board as a member reads it: what is open first, and at most `limit` cards. */
  forMember(projectId: string, limit = 100) {
    const rows = this.rows(projectId);
    const titles = new Map(rows.map((one) => [one.id, one.title]));
    const nameOf = (id: string | null) => (id === BOSS ? BOSS : id === null ? null : (this.#o.member(id)?.name ?? null));
    const openFirst = (['underWay', 'toCheck', 'linedUp', 'wanted', 'done'] as const).flatMap((column) => rows.filter((one) => one.column === column));
    return {
      columns: Object.fromEntries(WORK_COLUMNS.map((column) => [NAMES[column], rows.filter((one) => one.column === column && one.parentId === null).length])),
      items: openFirst.slice(0, limit).map((one) => ({
        work_id: one.id,
        title: one.title,
        column: NAMES[one.column],
        ...(one.parentId !== null ? { part_of: titles.get(one.parentId) } : {}),
        ...(one.quest ? { quest_id: one.quest.questId, who: one.quest.holder?.name ?? one.quest.by?.name ?? BOSS } : one.mineSince !== null || one.doneAt !== null ? { who: BOSS } : { meant_for: nameOf(one.memberId) }),
        ...(one.children.length > 0 ? { parts: { all: one.children.length, done: one.childrenDone } } : {}),
        ...(one.waitsOpen.length > 0 ? { waits_for: one.waitsOpen.map((each) => each.title) } : {}),
        ...(one.holdsUp.length > 0 ? { holds_up: one.holdsUp.length } : {}),
      })),
      left_out: Math.max(0, openFirst.length - limit),
    };
  }
}

/** The columns as a member reads them. */
const NAMES: Record<WorkColumn, string> = { wanted: 'wanted', linedUp: 'lined_up', underWay: 'under_way', toCheck: 'boss_to_check', done: 'done' };

/** The parts of a proposal may not wait for each other in a circle. */
function refuseRound(parts: Array<Pick<ProposalPart, 'key' | 'waits'>>): void {
  const records = parts.map((one) => ({ id: one.key, parentId: null }) as WorkRecord);
  const waits: WorkWait[] = [];
  for (const one of parts) {
    for (const on of one.waits) {
      if (circleOf({ records, waits }, one.key, on)) throw unprocessable('invalid_parts', 'These parts would wait for each other in a circle.');
      waits.push({ id: one.key, on });
    }
  }
}

/** The circle goes with the refusal as titles: the window says it in its own words. */
function refuseCircle(list: Pick<WorkList, 'records' | 'waits'>, rows: Map<string, WorkRow>, id: string, on: string): void {
  const circle = circleOf(list, id, on);
  if (!circle) return;
  const title = (one: string) => rows.get(one)!.title;
  throw new ApiError(409, 'work_wait_circle', 'They would wait for each other in a circle.', { one: title(id), other: title(on), steps: [id, ...circle].map(title).join(' → ') });
}

/**
 * The user's order. A card never put anywhere, or that came to another column since it was, stands above, the latest first:
 * so what just arrived is on top, and nothing has to be written when a member hands something in. Parts stand as they were
 * written, until the user orders them.
 */
function ordered(records: WorkRecord[], waits: WorkWait[], places: ReadonlyMap<string, ItemRow>): WorkRecord[] {
  const rows = new Map(workRows({ records, waits }).map((one) => [one.id, one]));
  const own = (one: WorkRecord) => one.doneAt ?? one.mineSince ?? (one.quest && one.quest.standing !== 'unclaimed' ? one.quest.since : one.createdAt);
  // A whole came where it is with its parts: with the first one begun, or the last one done.
  const since = (row: WorkRow): string => {
    if (row.children.length === 0 || row.column === 'wanted' || row.column === 'linedUp') return own(row);
    const theirs = row.children.filter((one) => one.state !== 'ready' && one.state !== 'heldUp').map(since).sort();
    return (row.state === 'done' ? theirs.at(-1) : theirs[0]) ?? own(row);
  };
  const keyed = records.map((record, index) => {
    const row = rows.get(record.id)!;
    const put = places.get(record.id);
    const part = row.parentId !== null;
    return { record, index, part, placed: put && put.position !== null && (part || put.placed_column === row.column) ? put.position : null, since: since(row) };
  });
  return keyed
    .sort((a, b) => {
      if (a.part !== b.part) return a.part ? 1 : -1;
      if (a.placed !== null && b.placed !== null) return a.placed - b.placed;
      if (a.placed !== null || b.placed !== null) return (a.placed === null) !== a.part ? -1 : 1;
      return (a.part ? 0 : b.since.localeCompare(a.since)) || a.index - b.index;
    })
    .map((one) => one.record);
}
