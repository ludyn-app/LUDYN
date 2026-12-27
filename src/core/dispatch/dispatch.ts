import type { DatabaseSync } from 'node:sqlite';
import { isIdle, NOT_FOR_PARTS, TESTED_ROLES, type PartPlan, type RunDid, type RunHeld, type RunItemState, type RunPause, type RunState, type RunStuck, type TestedBy, type WorkRun, type WorkRunItem, type WorkRow, type WorkRunNote } from '../../shared/work-list.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import type { WorkBoard } from '../progress/work-board.ts';
import { pictureRule } from '../teamwork/pictures.ts';
import type { Teamwork } from '../teamwork/teamwork.ts';
import { askPlan, failedText, partText, reportText, reportTitle, testAgain, testText, testTitle, tookText, type Before, type Language } from './words.ts';

// Handing work out by role 自動派工. The user gives a big card to the producer; the producer splits it into parts, each
// with a role, what it waits for and when it is done right; the user says yes once (or, in the other mode, need not);
// then every part goes by itself to whoever has that role, as soon as what it waits for was taken in. A part that changes
// the game is tested first and goes back when it does not pass. At the end the producer writes a report, which the user
// takes in.
//
// Kept here is only what the board, the quests and the waits do not say. One check (step) decides everything that is
// handed out; it runs when something changed and every few seconds, and what it does depends only on what is written
// down, so running it twice does nothing twice. Nothing here answers a question, lets anything through or approves for
// anybody. Stop all, LUDYN having been closed, the limit of minutes and the user's own pause stop it until the user goes
// on.

/** Sent back this many times; the next time it does not pass, the user is asked. */
export const RETURNS_LIMIT = 2;
/** A quest that has not reached a member standing still for this long: the CLI does not come up, or asks something. */
export const REACH_MS = 10 * 60_000;
/** A report is words: there is nothing on the screen to picture. */
export const REPORT_WAIVER = '總結是文字，沒有圖';
/** The user is told when this much of the minutes is used. */
const NEAR = 0.8;
const PRODUCER = 'producer';
export const TESTER_ROLE = 'tester';
const ACCEPT_LIMIT = 400;
const FOLDERS_LIMIT = 10;
const NOTE_LIMIT = 2000;
const LOG_SHOWN = 200;
const MINUTE = 60_000;

interface RunRow {
  id: string;
  project_id: string;
  work_id: string;
  mode: 'plan' | 'auto';
  state: RunState;
  paused: RunPause | null;
  producer_id: string | null;
  from_talk: number;
  limit_ms: number | null;
  told_near: number;
  edits_allowed: number;
  created_at: string;
}
interface ItemRow {
  work_id: string;
  run_id: string;
  kind: 'work' | 'test' | 'summary';
  role: string;
  accept: string;
  folders: string;
  tested_by: TestedBy;
  tests: string | null;
  state: RunItemState;
  stuck: RunStuck | null;
  taken_how: 'tested' | 'handedIn' | 'user' | null;
  returns: number;
  member_id: string | null;
  handed_at: string | null;
  // from its card and its quest
  title: string;
  about: string;
  quest_id: string | null;
  holder: string | null;
  delivered_at: string | null;
  accepted_at: string | null;
  dropped_at: string | null;
  /** Something of it lies on the user's desk. */
  on_desk: number;
  desk_kind: string | null;
  /** The user ticked its card themselves. */
  done_at: string | null;
}

export interface DispatchMember {
  id: string;
  project_id: string;
  name: string;
  role_id: string;
}

export interface DispatchOptions {
  db: DatabaseSync;
  board: WorkBoard;
  teamwork: Teamwork;
  /** The members of a project who can be given a part: not temporary helpers, in the user's own order. */
  membersOf(projectId: string): DispatchMember[];
  /** It has LUDYN's tools, or will once its CLI is started: without them it could not turn anything in. */
  canTakeParts(memberId: string): boolean;
  presetOf(roleId: string): string | null;
  /** Every role there is, with its name in both languages. */
  roles(): Array<{ id: string; titles: Record<Language, string> }>;
  languageOf(memberId: string): Language;
  /** The language of the window: the titles of cards LUDYN makes. */
  language(): Language;
  setting(key: 'dispatch.mode' | 'dispatch.atOnce' | 'dispatch.minutesEach', projectId: string): string;
  /** The member's CLI runs. */
  running(memberId: string): boolean;
  /** It is in the middle of a turn, so a quest may wait for it. */
  inTurn(memberId: string): boolean;
  /** When its last turn ended, while no new one has begun; null when it had none since its CLI started. */
  turnEndedAt(memberId: string): string | null;
  start(memberId: string): void;
  /** Members of the project that asked the user something and wait. */
  asking(projectId: string): Array<{ memberId: string }>;
  /** Folders teammates on other computers work in. */
  teammatesOn(projectId: string): Array<{ paths: string[]; exclusive: boolean }>;
  changed(projectId: string): void;
  /** What the user was told about a run is dealt with: it was agreed to, put away, gone on with, or is over. */
  settled(projectId: string, runId: string): void;
  /** The user is needed, or should know: a plan to look at, a part that is stuck, the limit near. */
  tell(projectId: string, run: { runId: string; workId: string; title: string; what: RunDid }): void;
  clock?(): number;
}

type Fields = Record<string, unknown>;
const ITEMS = `SELECT i.*, w.title, w.about, w.quest_id, w.done_at, q.holder_member_id AS holder, q.delivered_at, q.accepted_at, q.dropped_at,
    EXISTS (SELECT 1 FROM desk_items d WHERE d.quest_id = w.quest_id AND d.handled_at IS NULL) AS on_desk,
    (SELECT d.kind FROM desk_items d WHERE d.quest_id = w.quest_id AND d.handled_at IS NULL ORDER BY d.sequence DESC LIMIT 1) AS desk_kind
  FROM work_run_items i JOIN work_items w ON w.id = i.work_id LEFT JOIN quests q ON q.id = w.quest_id`;

export function folderOf(input: string): string {
  const cleaned = input.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
  return cleaned === '.' ? '' : cleaned.toLowerCase();
}
const within = (inner: string, outer: string) => outer === '' || inner === outer || inner.startsWith(`${outer}/`);
export const overlap = (a: readonly string[], b: readonly string[]) => a.some((one) => b.some((other) => within(one, other) || within(other, one)));

/** Nothing it waits for is open, and the user is not doing it themselves. */
const isFree = (row: WorkRow | undefined) => row !== undefined && isIdle(row) && row.waitsOpen.length === 0;

export class Dispatch {
  #o: DispatchOptions;
  #db: DatabaseSync;
  #stepping = false;
  #again = new Set<string>();
  #closed = false;

  constructor(options: DispatchOptions) {
    this.#o = options;
    this.#db = options.db;
    // LUDYN was closed: nothing goes on by itself until the user says so.
    for (const run of this.#db.prepare("SELECT * FROM work_runs WHERE state IN ('running', 'wrapUp') AND paused IS NULL").all() as unknown as RunRow[]) this.#pause(run, 'restart');
    options.teamwork.planOf = (questId) => this.#planOf(questId);
    options.teamwork.onPlanTurnIn = (questId) => this.#turnedIn(questId);
    options.board.plans = {
      runs: (projectId) => this.runs(projectId),
      producer: (projectId) => this.#withRole(projectId, PRODUCER).length > 0,
      busy: (workId) => this.#openRun(workId) !== undefined,
      part: (workId, raw, index) => (this.#openRun(workId) ? this.#part(raw, index) : null),
      changed: (_projectId, before, raw) => this.#changedPart(before, raw),
      ready: (workId) => this.#planReady(workId),
      dropped: (workId) => {
        const run = this.#openRun(workId);
        if (run && (run.state === 'planning' || run.state === 'plan')) this.#over(run, 'stopped');
      },
    };
  }

  #time(): number {
    return (this.#o.clock ?? Date.now)();
  }

  #now(): string {
    return new Date(this.#time()).toISOString();
  }

  // ---- reading --------------------------------------------------------------------------------------------------------

  #run(id: string): RunRow {
    const run = this.#db.prepare('SELECT * FROM work_runs WHERE id = ?').get(id) as unknown as RunRow | undefined;
    if (!run) throw notFound('work_run_not_found', 'There is no such run.');
    return run;
  }

  #openRun(workId: string): RunRow | undefined {
    return this.#db.prepare("SELECT * FROM work_runs WHERE work_id = ? AND state NOT IN ('done', 'stopped') ORDER BY rowid DESC LIMIT 1").get(workId) as unknown as RunRow | undefined;
  }

  #items(runId: string): ItemRow[] {
    return this.#db.prepare(`${ITEMS} WHERE i.run_id = ? ORDER BY i.rowid`).all(runId) as unknown as ItemRow[];
  }

  #item(workId: string): ItemRow {
    const item = this.#db.prepare(`${ITEMS} WHERE i.work_id = ?`).get(workId) as unknown as ItemRow | undefined;
    if (!item) throw notFound('work_run_item_not_found', 'This card is in no run.');
    return item;
  }

  #titleOf(workId: string): string {
    return (this.#db.prepare('SELECT title FROM work_items WHERE id = ?').get(workId) as { title: string } | undefined)?.title ?? '';
  }

  /** Milliseconds members worked on the quests of a run, their own parts too. */
  #used(runId: string): number {
    return (this.#db.prepare('SELECT COALESCE(SUM(q.stamina_used_ms), 0) AS used FROM work_run_items i JOIN work_items w ON w.id = i.work_id JOIN quests q ON q.id = w.quest_id WHERE i.run_id = ?').get(runId) as { used: number }).used;
  }

  runs(projectId: string): WorkRun[] {
    const rows = this.#db.prepare('SELECT * FROM work_runs WHERE project_id = ? ORDER BY rowid').all(projectId) as unknown as RunRow[];
    const last = new Map(rows.map((one) => [one.work_id, one]));
    return [...last.values()].map((run): WorkRun => {
      const items = this.#items(run.id);
      const asking = this.#askingIn(run.project_id);
      const held = this.#heldBack(run, items);
      const log = (this.#db.prepare('SELECT * FROM (SELECT * FROM work_run_log WHERE run_id = ? ORDER BY sequence DESC LIMIT ?) ORDER BY sequence').all(run.id, LOG_SHOWN) as Array<{ at: string; work_id: string | null; title: string; what: RunDid; member_name: string; why: string }>).map(
        (one): WorkRunNote => ({ at: one.at, workId: one.work_id, title: one.title, what: one.what, memberName: one.member_name, why: JSON.parse(one.why) as WorkRunNote['why'] }),
      );
      return {
        id: run.id,
        workId: run.work_id,
        mode: run.mode,
        state: run.state,
        paused: run.paused,
        producerId: run.producer_id,
        producerHalt: this.#halt(run, asking),
        fromTalk: run.from_talk === 1,
        limitMinutes: run.limit_ms === null ? null : Math.round(run.limit_ms / MINUTE),
        usedMinutes: Math.floor(this.#used(run.id) / MINUTE),
        atOnce: this.#atOnce(run.project_id),
        minutesEach: this.#minutesEach(run.project_id),
        editsAllowed: run.edits_allowed === 1,
        rolesHere: [...new Set(this.#o.membersOf(run.project_id).flatMap((one) => (this.#o.canTakeParts(one.id) ? [one.role_id, this.#o.presetOf(one.role_id) ?? one.role_id] : [])))],
        items: items.map(
          (one): WorkRunItem => ({
            workId: one.work_id,
            kind: one.kind,
            role: one.role,
            accept: one.accept,
            folders: JSON.parse(one.folders) as string[],
            testedBy: one.tested_by,
            tests: one.tests,
            state: one.state,
            held: held.get(one.work_id) ?? null,
            stuck: one.stuck,
            takenHow: one.taken_how,
            asking: this.#asks(one, asking),
            returns: one.returns,
            memberId: one.holder ?? one.member_id,
          }),
        ),
        log,
      };
    });
  }

  #askingIn(projectId: string): Set<string> {
    return new Set(this.#o.asking(projectId).map((one) => one.memberId));
  }

  /** Why no plan is coming just now: the board said "splitting it" for as long as the producer stood still. */
  #halt(run: RunRow, asking: ReadonlySet<string>): 'asking' | 'stopped' | null {
    const id = run.producer_id;
    if (run.state !== 'planning' || id === null) return null;
    if (asking.has(id)) return 'asking';
    // At work, or what it was asked has not gone in yet.
    if (this.#o.inTurn(id) || this.#db.prepare('SELECT 1 FROM deliveries WHERE member_id = ?').get(id) !== undefined) return null;
    if (!this.#o.running(id)) return 'stopped';
    const ended = this.#o.turnEndedAt(id);
    return ended !== null && ended > run.created_at ? 'stopped' : null;
  }

  /** A member began or ended a turn, asked, or was answered: a board that waits for its plan says how it stands. */
  memberMoved(memberId: string): void {
    for (const { project_id } of this.#db.prepare("SELECT DISTINCT project_id FROM work_runs WHERE producer_id = ? AND state = 'planning'").all(memberId) as Array<{ project_id: string }>) this.#o.changed(project_id);
  }

  /** It stands still because of the user: something of it is on the desk, or whoever has it asked something. */
  #asks(item: ItemRow, asking: ReadonlySet<string>): boolean {
    // The report that is in is the end of the run, not a question.
    if (item.kind === 'summary' && item.desk_kind === 'turned-in') return false;
    return item.state === 'handed' && item.accepted_at === null && (item.on_desk === 1 || (item.holder !== null && item.delivered_at !== null && asking.has(item.holder)));
  }

  #atOnce(projectId: string): number {
    return Number(this.#o.setting('dispatch.atOnce', projectId)) || 3;
  }

  #log(run: Pick<RunRow, 'id'>, what: RunDid, item: { work_id: string; title: string } | null = null, member: { id: string; name: string } | null = null, why: WorkRunNote['why'] = {}): void {
    this.#db.prepare('INSERT INTO work_run_log (run_id, work_id, title, at, what, member_id, member_name, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(run.id, item?.work_id ?? null, item?.title ?? '', this.#now(), what, member?.id ?? null, member?.name ?? '', JSON.stringify(why));
  }

  #set(workId: string, to: Partial<Pick<ItemRow, 'state' | 'stuck' | 'taken_how' | 'returns' | 'member_id' | 'handed_at' | 'tested_by'>>): void {
    for (const [field, value] of Object.entries(to)) this.#db.prepare(`UPDATE work_run_items SET ${field} = ? WHERE work_id = ?`).run(value as string | number | null, workId);
  }

  #tell(run: RunRow, what: RunDid): void {
    this.#o.tell(run.project_id, { runId: run.id, workId: run.work_id, title: this.#titleOf(run.work_id), what });
  }

  // ---- the plan ---------------------------------------------------------------------------------------------------------

  /** Every role a part may have, with how the producer reads it. */
  #roles(): Array<{ id: string; titles: Record<Language, string> }> {
    return this.#o.roles().filter((one) => !NOT_FOR_PARTS.includes(one.id));
  }

  /** The user gives a big card to the producer. */
  begin(workId: string, input: Fields = {}): { runId: string } {
    if (this.#openRun(workId)) throw conflict('work_run_already', 'This card is being handed out already.');
    const projectId = (this.#db.prepare('SELECT project_id FROM work_items WHERE id = ?').get(workId) as { project_id: string } | undefined)?.project_id;
    const wanted = typeof input['memberId'] === 'string' ? input['memberId'] : (projectId ? this.#withRole(projectId, PRODUCER)[0]?.id : undefined);
    if (projectId && wanted === undefined) throw conflict('work_no_producer', 'Nobody here is a producer. Invite one first.');
    const { row, memberId } = this.#o.board.checkSplit(workId, wanted);
    if (row.quest !== null || row.children.length > 0) throw conflict('work_run_begun', 'Only a card without parts that nobody has begun can be handed out by role.');
    const run = this.#newRun(projectId!, workId, memberId, false, 'planning');
    this.#o.board.keepAsked(projectId!, workId, memberId);
    const language = this.#o.languageOf(memberId);
    // Asked first, then started: a CLI that is given its first words as it starts takes the ask along.
    this.#o.teamwork.notice(memberId, askPlan(language, { id: workId, title: row.title, about: row.about, parts: [] }, this.#roles().map((one) => `${one.titles[language]} ${one.id}`)));
    this.#wake(memberId);
    this.#o.changed(projectId!);
    return { runId: run };
  }

  #newRun(projectId: string, workId: string, producerId: string, fromTalk: boolean, state: RunState): string {
    const id = newId('run');
    this.#db
      .prepare('INSERT INTO work_runs (id, project_id, work_id, mode, state, producer_id, from_talk, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, workId, this.#o.setting('dispatch.mode', projectId) === 'auto' ? 'auto' : 'plan', state, producerId, fromTalk ? 1 : 0, this.#now());
    return id;
  }

  /**
   * The producer brings a big piece of work from a talk with the user. LUDYN cannot tell the user's words from those of a
   * file or a page the producer read, so this plan is looked at in both modes.
   */
  fromTalk(memberId: string, input: Fields): { parts: number } {
    const member = this.#member(memberId);
    if (!member || this.#o.presetOf(member.role_id) !== PRODUCER) throw conflict('work_not_asked', 'You were not asked to split this. Only the producer brings in a new piece of work.');
    const about = typeof input['about'] === 'string' ? input['about'] : '';
    // Looked at before a card is made of it.
    const parts = Array.isArray(input['parts']) ? input['parts'] : [];
    parts.forEach((one, index) => this.#part(typeof one === 'object' && one !== null ? (one as Fields) : {}, index));
    const workId = this.#o.board.add(member.project_id, { titles: [input['title']], about, place: 'linedUp' }).ids[0]!;
    this.#newRun(member.project_id, workId, memberId, true, 'planning');
    this.#o.board.keepAsked(member.project_id, workId, memberId);
    try {
      return this.#o.board.propose(memberId, { work_id: workId, parts });
    } catch (error) {
      this.#db.prepare('DELETE FROM work_runs WHERE work_id = ?').run(workId);
      this.#o.board.remove(workId);
      throw error;
    }
  }

  #member(memberId: string): DispatchMember | undefined {
    const row = this.#db.prepare('SELECT project_id FROM members WHERE id = ?').get(memberId) as { project_id: string | null } | undefined;
    return row?.project_id ? this.#o.membersOf(row.project_id).find((one) => one.id === memberId) : undefined;
  }

  #roleId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const said = value.trim().toLowerCase();
    return this.#roles().find((one) => one.id.toLowerCase() === said || Object.values(one.titles).some((title) => title.trim().toLowerCase() === said))?.id ?? null;
  }

  #changesFiles(role: string): boolean {
    return TESTED_ROLES.includes(this.#o.presetOf(role) ?? role);
  }

  /** What a part has to say besides its title. */
  #part(raw: Fields, index: number): PartPlan {
    const wrong = (what: string) => unprocessable('invalid_parts', `Part ${index + 1}: ${what}`);
    const role = this.#roleId(raw['role']);
    if (role === null) throw wrong(`role is one of ${this.#roles().map((one) => one.id).join(', ')}.`);
    const accept = typeof raw['accept'] === 'string' ? raw['accept'].trim() : '';
    if (accept === '' || accept.length > ACCEPT_LIMIT) throw wrong(`accept says in at most ${ACCEPT_LIMIT} characters when it is done right.`);
    const given = raw['folders'] ?? [];
    if (!Array.isArray(given) || given.length > FOLDERS_LIMIT || given.some((one) => typeof one !== 'string')) throw wrong(`folders lists at most ${FOLDERS_LIMIT} folders of the project.`);
    const folders = [...new Set((given as string[]).map(folderOf))];
    const files = this.#changesFiles(role);
    // Work that changes files and does not say where may be anywhere.
    return { role, accept, folders: folders.length > 0 || !files ? folders : [''], testedBy: raw['needs_test'] === true || (raw['needs_test'] !== false && files) ? 'tester' : 'none' };
  }

  #changedPart(before: PartPlan, raw: Fields): PartPlan {
    const plan = typeof raw['plan'] === 'object' && raw['plan'] !== null ? (raw['plan'] as Fields) : {};
    const role = plan['role'] === undefined ? before.role : this.#roleId(plan['role']);
    if (role === null) throw unprocessable('invalid_argument', 'role is not right.');
    const accept = typeof plan['accept'] === 'string' ? plan['accept'].trim().slice(0, ACCEPT_LIMIT) : before.accept;
    const testedBy = plan['testedBy'];
    return { ...before, role, accept, testedBy: testedBy === 'none' || testedBy === 'tester' || testedBy === 'user' ? testedBy : before.testedBy };
  }

  #planReady(workId: string): void {
    const run = this.#openRun(workId);
    if (!run || run.state !== 'planning') return;
    this.#db.prepare("UPDATE work_runs SET state = 'plan' WHERE id = ?").run(run.id);
    this.#log(run, 'planned');
    if (run.mode === 'auto' && run.from_talk === 0) this.yes(run.id);
    else this.#tell(run, 'planned');
  }

  #minutesEach(projectId: string): number {
    return Number(this.#o.setting('dispatch.minutesEach', projectId)) || 30;
  }

  #limit(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10_000) throw unprocessable('invalid_minutes', 'The limit is a whole number of minutes, 1 to 10,000.');
    return value;
  }

  /** The one yes: the parts become cards, and from here on LUDYN hands them out. `edits`: it covers their file changes. */
  yes(runId: string, input: Fields = {}): void {
    const run = this.#run(runId);
    const proposal = run.state === 'plan' ? this.#o.board.proposalOf(run.work_id) : null;
    if (!proposal) throw conflict('work_run_not_waiting', 'This plan does not wait for a yes.');
    const parts = proposal.parts.filter((one) => one.title.trim() !== '').length;
    const minutes = input['limitMinutes'] === undefined ? parts * this.#minutesEach(run.project_id) : this.#limit(input['limitMinutes']);
    this.#o.board.putIn(proposal.id, (made) => {
      const insert = this.#db.prepare("INSERT INTO work_run_items (work_id, run_id, kind, role, accept, folders, tested_by) VALUES (?, ?, 'work', ?, ?, ?, ?)");
      for (const { workId, part } of made) insert.run(workId, run.id, part.plan!.role, part.plan!.accept, JSON.stringify(part.plan!.folders), part.plan!.testedBy);
      this.#db.prepare("UPDATE work_runs SET state = 'running', limit_ms = ?, started_at = ?, edits_allowed = ? WHERE id = ?").run(minutes * MINUTE, this.#now(), input['edits'] === true ? 1 : 0, run.id);
    });
    this.#log(run, 'started', null, null, { limit: minutes });
    this.#o.settled(run.project_id, run.id);
    this.step(run.id);
  }

  /**
   * The part a member works on now, when the user's yes covers the file changes in it: the run is going (not held, not
   * paused, within its limit) and the quest is in the member's hands. Asked at each change, so stopping the run brings
   * every question back at once.
   */
  editsOf(memberId: string, questId: string): { title: string; folders: string[] } | null {
    if (this.#o.teamwork.holdAll()) return null;
    const found = this.#db
      .prepare(`SELECT i.run_id, i.folders FROM work_run_items i JOIN work_items w ON w.id = i.work_id JOIN work_runs r ON r.id = i.run_id JOIN quests q ON q.id = w.quest_id
        WHERE w.quest_id = ? AND i.kind = 'work' AND i.state = 'handed' AND q.holder_member_id = ? AND q.delivered_at IS NOT NULL AND q.accepted_at IS NULL AND q.dropped_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM desk_items d WHERE d.quest_id = q.id AND d.handled_at IS NULL AND d.kind = 'turned-in')
          AND r.edits_allowed = 1 AND r.state IN ('running', 'wrapUp') AND r.paused IS NULL`)
      .get(questId, memberId) as { run_id: string; folders: string } | undefined;
    if (!found) return null;
    const run = this.#run(found.run_id);
    if (run.limit_ms !== null && this.#used(run.id) >= run.limit_ms) return null;
    return { title: this.#titleOf(run.work_id), folders: JSON.parse(found.folders) as string[] };
  }

  // ---- the user stops it, goes on, and settles one part -----------------------------------------------------------------

  #pause(run: RunRow, why: RunPause): void {
    this.#db.prepare('UPDATE work_runs SET paused = ? WHERE id = ?').run(why, run.id);
    this.#log(run, 'paused', null, null, { pause: why });
  }

  pause(runId: string): void {
    const run = this.#run(runId);
    if (run.state !== 'running' && run.state !== 'wrapUp') throw conflict('work_run_over', 'Nothing of this is being handed out now.');
    if (run.paused === null) this.#pause(run, 'user');
    this.#o.changed(run.project_id);
  }

  /** The user goes on, perhaps with more minutes. */
  goOn(runId: string, input: Fields = {}): void {
    const run = this.#run(runId);
    if (run.paused === null) return;
    if (this.#o.teamwork.holdAll()) throw conflict('hold_all_on', 'Everything is on hold. Let it go first.');
    if (input['limitMinutes'] !== undefined) this.#db.prepare('UPDATE work_runs SET limit_ms = ?, told_near = 0 WHERE id = ?').run(this.#limit(input['limitMinutes']) * MINUTE, run.id);
    const now = this.#run(runId);
    if (now.limit_ms !== null && this.#used(run.id) >= now.limit_ms) throw conflict('work_run_limit', 'All of its minutes are used. Give it more.');
    this.#db.prepare('UPDATE work_runs SET paused = NULL WHERE id = ?').run(run.id);
    this.#log(run, 'resumed');
    this.#o.settled(run.project_id, run.id);
    this.step(run.id);
    this.#o.changed(run.project_id);
  }

  /** Stop all was pressed: every run waits for the user, also after it is let go. */
  holdAll(): void {
    for (const run of this.#db.prepare("SELECT * FROM work_runs WHERE state IN ('running', 'wrapUp') AND paused IS NULL").all() as unknown as RunRow[]) {
      this.#pause(run, 'hold');
      this.#o.changed(run.project_id);
    }
  }

  /** Nothing more is handed out. Who has something keeps it, and it goes the usual way from here on. */
  stop(runId: string): void {
    const run = this.#run(runId);
    if (run.state === 'done' || run.state === 'stopped') return;
    const proposal = this.#o.board.proposalOf(run.work_id);
    this.#over(run, 'stopped');
    for (const item of this.#items(run.id)) {
      if (item.state === 'testing') this.#o.teamwork.toUser(item.quest_id!);
      // A test belongs to the run alone.
      if (item.kind !== 'work' && item.state !== 'done') this.#removeCard(item);
      else if (item.state !== 'done') this.#set(item.work_id, { state: 'waiting' });
    }
    if (proposal) this.#o.board.dropProposal(proposal.id);
    else this.#db.prepare('DELETE FROM work_proposals WHERE work_id = ?').run(run.work_id);
    this.#o.changed(run.project_id);
  }

  #removeCard(item: ItemRow): void {
    if (item.quest_id === null) this.#o.board.remove(item.work_id);
    else if (item.accepted_at === null) {
      this.#o.teamwork.drop(item.quest_id, { reason: '' });
      this.#set(item.work_id, { state: 'done' });
    }
  }

  #over(run: RunRow, state: 'done' | 'stopped'): void {
    this.#db.prepare('UPDATE work_runs SET state = ?, paused = NULL, ended_at = ? WHERE id = ?').run(state, this.#now(), run.id);
    this.#log(run, state);
    this.#o.settled(run.project_id, run.id);
  }

  /** A stuck part is given out again: to somebody the user names, or by the role once more. */
  again(workId: string, input: Fields = {}): void {
    const item = this.#item(workId);
    const run = this.#run(item.run_id);
    if (item.state !== 'stuck') throw conflict('work_run_not_stuck', 'This one is not stuck.');
    if (input['memberId'] !== undefined) {
      const member = this.#o.membersOf(run.project_id).find((one) => one.id === input['memberId']);
      if (!member) throw notFound('member_not_found', 'No such member in this project.');
      if (item.quest_id !== null && item.accepted_at === null && item.dropped_at === null) this.#o.teamwork.move(item.quest_id, { memberId: member.id });
      else this.#o.board.handOut(run.project_id, { items: [{ id: workId, memberId: member.id }] });
      this.#set(workId, { state: 'handed', stuck: null, member_id: member.id, handed_at: this.#now(), returns: 0 });
      this.#wake(member.id);
      this.#log(run, 'again', item, member, { by: 'user' });
    } else {
      if (item.quest_id !== null && item.accepted_at === null && item.dropped_at === null) throw conflict('work_run_who', 'Say who goes on with it.');
      this.#set(workId, { state: 'waiting', stuck: null, returns: 0 });
      this.#log(run, 'again', item);
    }
    this.step(run.id);
    this.#o.changed(run.project_id);
  }

  /** The user leaves a part out: what waited for it goes on. */
  leaveOut(workId: string): void {
    const item = this.#item(workId);
    const run = this.#run(item.run_id);
    if (item.kind === 'test') throw conflict('work_run_test', 'A test goes with the part it tests.');
    const test = this.#items(run.id).find((one) => one.tests === workId);
    this.#log(run, 'leftOut', item);
    this.#o.board.passWaits(workId);
    if (test && test.state !== 'done') this.#removeCard(test);
    this.#removeCard(item);
    this.step(run.id);
    this.#o.changed(run.project_id);
  }

  /** 「我自己驗」: the user looks at it instead of a tester. */
  testMyself(workId: string): void {
    const item = this.#item(workId);
    const run = this.#run(item.run_id);
    if (item.kind !== 'work' || item.state === 'done') throw conflict('work_run_over', 'There is nothing to test.');
    const test = this.#items(run.id).find((one) => one.tests === workId);
    this.#set(workId, { tested_by: 'user', ...(item.state === 'testing' ? { state: 'handed' as const } : {}) });
    if (test && test.state !== 'done') this.#removeCard(test);
    if (item.state === 'testing') this.#o.teamwork.toUser(item.quest_id!);
    this.step(run.id);
    this.#o.changed(run.project_id);
  }

  // ---- what comes back ----------------------------------------------------------------------------------------------------

  #ofQuest(questId: string): { item: ItemRow; run: RunRow } | null {
    const item = this.#db.prepare(`${ITEMS} WHERE w.quest_id = ?`).get(questId) as unknown as ItemRow | undefined;
    if (!item) return null;
    const run = this.#run(item.run_id);
    return run.state === 'done' || run.state === 'stopped' ? null : { item, run };
  }

  #planOf(questId: string): 'takes' | 'test_result' | null {
    const found = this.#ofQuest(questId);
    if (!found) return null;
    return found.item.kind === 'test' ? 'test_result' : found.item.kind === 'work' && found.item.tested_by !== 'user' ? 'takes' : null;
  }

  #person(memberId: string | null): { id: string; name: string } | null {
    if (memberId === null) return null;
    const row = this.#db.prepare('SELECT id, name FROM members WHERE id = ?').get(memberId) as { id: string; name: string } | undefined;
    return row ?? null;
  }

  #turnedIn(questId: string): void {
    const found = this.#ofQuest(questId);
    if (!found) return;
    const { item, run } = found;
    this.#log(run, 'handedIn', item, this.#person(this.#o.teamwork.lastTurnIn(questId)?.memberId ?? item.member_id));
    if (item.tested_by !== 'tester') this.#take(run, item, 'handedIn');
    else {
      this.#set(item.work_id, { state: 'testing', stuck: null });
      const test = this.#items(run.id).find((one) => one.tests === item.work_id && one.state !== 'done');
      if (test) this.#set(test.work_id, { state: 'waiting' });
      else this.#addTest(run, item);
    }
    this.step(run.id);
    this.#o.changed(run.project_id);
  }

  #addTest(run: RunRow, item: ItemRow): void {
    const workId = this.#o.board.addByPlan(run.project_id, run.work_id, testTitle(this.#o.language(), item.title), item.work_id);
    this.#db.prepare("INSERT INTO work_run_items (work_id, run_id, kind, role, accept, tests) VALUES (?, ?, 'test', ?, ?, ?)").run(workId, run.id, TESTER_ROLE, item.accept, item.work_id);
  }

  #take(run: RunRow, item: ItemRow, how: 'tested' | 'handedIn'): void {
    // One that only a page of its own may take in waits on the user's desk instead.
    if (!this.#o.teamwork.planTakes(item.quest_id!, tookText(this.#o.language(), how))) {
      this.#set(item.work_id, { state: 'handed', tested_by: 'user' });
      return;
    }
    this.#set(item.work_id, { state: 'done', taken_how: how });
    this.#log(run, 'taken', item, this.#person(this.#o.teamwork.lastTurnIn(item.quest_id!)?.memberId ?? item.member_id), { by: how });
  }

  /** The tester says whether it passed. The only way a test ends. */
  testResult(memberId: string, input: Fields): { result: 'taken_in' | 'sent_back' | 'boss_asked' } {
    const result = input['result'];
    if (result !== 'passed' && result !== 'failed') throw unprocessable('invalid_result', 'result is "passed" or "failed".');
    const note = typeof input['note'] === 'string' ? input['note'].trim() : '';
    if (note === '' || note.length > NOTE_LIMIT) throw unprocessable('invalid_note', `note says how you tested it and what you saw, in at most ${NOTE_LIMIT} characters.`);
    const mine = (this.#db.prepare(`${ITEMS} WHERE i.kind = 'test' AND i.state = 'handed' AND q.holder_member_id = ? ORDER BY i.handed_at`).all(memberId) as unknown as ItemRow[]).filter((one) => input['quest_id'] === undefined || one.quest_id === input['quest_id']);
    const test = mine[0];
    if (!test) throw conflict('nothing_to_test', 'You have nothing to test now. Only a check LUDYN gave you gets a test result.');
    if (mine.length > 1) throw conflict('which_test', `Say which one: quest_id is one of ${mine.map((one) => one.quest_id).join(', ')}.`);
    const run = this.#run(test.run_id);
    const work = this.#item(test.tests!);
    const tester = this.#person(memberId);
    let said: 'taken_in' | 'sent_back' | 'boss_asked' = 'taken_in';
    if (result === 'passed') {
      this.#o.teamwork.planTakes(test.quest_id!, note);
      this.#set(test.work_id, { state: 'done', taken_how: 'handedIn' });
      this.#log(run, 'tested', work, tester, { said: note });
      this.#take(run, work, 'tested');
    } else {
      const round = work.returns + 1;
      this.#o.teamwork.planParks(test.quest_id!);
      this.#set(test.work_id, { state: 'parked' });
      this.#log(run, 'failed', work, tester, { round, said: note });
      const maker = this.#o.teamwork.lastTurnIn(work.quest_id!)?.memberId ?? work.member_id;
      const back = this.#o.membersOf(run.project_id).find((one) => one.id === maker);
      if (round > RETURNS_LIMIT || !back) {
        said = 'boss_asked';
        const why: RunStuck = back ? 'failed' : 'gone';
        this.#set(work.work_id, { state: 'stuck', stuck: why });
        this.#o.teamwork.toUser(work.quest_id!);
        this.#log(run, 'stuck', work, null, { stuck: why });
        this.#tell(run, 'stuck');
      } else {
        said = 'sent_back';
        this.#set(work.work_id, { state: 'handed', returns: round, member_id: back.id, handed_at: this.#now() });
        this.#o.teamwork.planReturns(work.quest_id!, back.id, failedText(this.#o.languageOf(back.id), tester?.name ?? '', round, note), 'mend');
        this.#wake(back.id);
        this.#log(run, 'returned', work, back, { round });
      }
    }
    this.step(run.id);
    this.#o.changed(run.project_id);
    return { result: said };
  }

  // ---- handing out ----------------------------------------------------------------------------------------------------------

  /** Asked every few seconds: what changed without a word (a member who came, a CLI that does not come up). */
  tick(): void {
    for (const { id } of this.#db.prepare("SELECT id FROM work_runs WHERE state NOT IN ('done', 'stopped')").all() as Array<{ id: string }>) this.step(id);
  }

  /** LUDYN is closing: the CLIs are about to end, and nothing starts any more. */
  close(): void {
    this.#closed = true;
  }

  /** The one check. Runs again when something it did changed something. */
  step(runId: string): void {
    if (this.#closed) return;
    this.#again.add(runId);
    if (this.#stepping) return;
    this.#stepping = true;
    try {
      for (let turns = 0; this.#again.size > 0 && turns < 100; turns++) {
        const [id] = this.#again;
        this.#again.delete(id!);
        if (this.#step(id!)) {
          this.#again.add(id!);
          this.#o.changed(this.#run(id!).project_id);
        }
      }
    } finally {
      this.#stepping = false;
    }
  }

  /** Whether anything changed. At most one part is handed out each time, so that the next one sees it. */
  #step(runId: string): boolean {
    const run = this.#run(runId);
    if (run.state === 'done' || run.state === 'stopped') return false;
    if (this.#db.prepare('SELECT 1 FROM work_items WHERE id = ?').get(run.work_id) === undefined) {
      // The user took the big card off the board.
      this.stop(runId);
      return true;
    }
    if (run.state === 'planning' || run.state === 'plan') return false;
    let changed = false;
    for (const item of this.#items(runId)) changed = this.#follow(run, item) || changed;
    if (changed) return true;
    const items = this.#items(runId);
    // The user took the card of a test away: what was handed in still has to be tested.
    const untested = items.find((one) => one.state === 'testing' && !items.some((other) => other.tests === one.work_id && other.state !== 'done'));
    if (untested) {
      this.#addTest(run, untested);
      return true;
    }

    const report = items.find((one) => one.kind === 'summary');
    if (report) {
      const state: RunState = report.state === 'done' ? 'done' : report.on_desk === 1 && report.desk_kind === 'turned-in' ? 'toCheck' : 'wrapUp';
      if (state !== run.state) {
        if (state === 'done') this.#over(run, 'done');
        else this.#db.prepare("UPDATE work_runs SET state = ?1, paused = CASE WHEN ?1 = 'toCheck' THEN NULL ELSE paused END WHERE id = ?2").run(state, runId);
        return true;
      }
    }
    if (run.paused !== null) return false;
    if (this.#o.teamwork.holdAll()) {
      this.#pause(run, 'hold');
      return true;
    }

    const used = this.#used(runId);
    if (run.limit_ms !== null && !report && used >= run.limit_ms && items.some((one) => one.state !== 'done')) {
      this.#pause(run, 'usage');
      this.#tell(run, 'paused');
      return true;
    }
    if (run.limit_ms !== null && run.told_near === 0 && used >= run.limit_ms * NEAR) {
      this.#db.prepare('UPDATE work_runs SET told_near = 1 WHERE id = ?').run(runId);
      this.#log(run, 'near', null, null, { minutes: Math.floor(used / MINUTE), limit: Math.round(run.limit_ms / MINUTE) });
      this.#tell(run, 'near');
      return true;
    }

    if (!report && items.every((one) => one.state === 'done')) {
      if (!items.some((one) => one.taken_how !== null)) {
        this.#over(run, 'done');
        return true;
      }
      const workId = this.#o.board.addByPlan(run.project_id, run.work_id, reportTitle(this.#o.language(), this.#titleOf(run.work_id)));
      this.#db.prepare("INSERT INTO work_run_items (work_id, run_id, kind, role) VALUES (?, ?, 'summary', ?)").run(workId, runId, PRODUCER);
      this.#db.prepare("UPDATE work_runs SET state = 'wrapUp' WHERE id = ?").run(runId);
      return true;
    }

    const held = this.#heldBack(run, items);
    const free = this.#free(run, items);
    for (const item of free) {
      const people = this.#withRole(run.project_id, item.role);
      if (people.length === 0) {
        if (item.state === 'noRole') continue;
        this.#set(item.work_id, { state: 'noRole' });
        this.#log(run, 'noRole', item, null, { role: item.role });
        this.#tell(run, 'noRole');
        return true;
      }
      if (item.state === 'noRole') {
        this.#set(item.work_id, { state: 'waiting' });
        return true;
      }
      if (held.has(item.work_id)) continue;
      const member = this.#choose(run, item, items, people)!;
      this.#give(run, item, member, people.length);
      return true;
    }
    return false;
  }

  /** Brings what is written down here to what the quest and the card say now: the user may have acted on them elsewhere. */
  #follow(run: RunRow, item: ItemRow): boolean {
    if (item.state === 'done') return false;
    const open = item.quest_id !== null && item.accepted_at === null && item.dropped_at === null;
    if (item.quest_id !== null && item.accepted_at !== null && item.dropped_at === null) {
      this.#set(item.work_id, { state: 'done', stuck: null, taken_how: 'user' });
      if (item.kind === 'work') {
        const test = this.#items(run.id).find((one) => one.tests === item.work_id && one.state !== 'done');
        if (test) this.#removeCard(test);
      }
      this.#log(run, 'taken', item, this.#person(item.member_id), { by: 'user' });
      return true;
    }
    if (item.dropped_at !== null) {
      // 「不做了」 on the quest: the user left it out.
      if (item.kind === 'work') this.#o.board.passWaits(item.work_id);
      this.#set(item.work_id, { state: 'done', stuck: null });
      this.#log(run, 'leftOut', item);
      return true;
    }
    if (!open) {
      if (item.done_at !== null) {
        this.#set(item.work_id, { state: 'done', stuck: null, taken_how: 'user' });
        this.#log(run, 'taken', item, null, { by: 'user' });
        return true;
      }
      if (item.state !== 'handed') return false;
      this.#stuck(run, item, 'takenBack');
      return true;
    }
    // Handed out by the user, or to somebody else, or taken up again.
    if ((item.state === 'waiting' || item.state === 'noRole') && item.kind !== 'test' && item.holder !== null) {
      this.#set(item.work_id, { state: 'handed', member_id: item.holder, handed_at: this.#now() });
      this.#log(run, 'handed', item, this.#person(item.holder), { by: 'user' });
      return true;
    }
    if (item.state === 'stuck' && item.holder !== null && (item.stuck !== 'notReached' || item.delivered_at !== null)) {
      this.#set(item.work_id, { state: 'handed', stuck: null, member_id: item.holder });
      return true;
    }
    if (item.state !== 'handed') return false;
    if (item.holder !== null && item.holder !== item.member_id) {
      this.#set(item.work_id, { member_id: item.holder });
      return true;
    }
    if (item.holder === null && item.on_desk === 1 && item.desk_kind === 'gate' && this.#person(item.member_id) === null) {
      this.#stuck(run, item, 'gone');
      return true;
    }
    if (item.holder !== null && item.delivered_at === null && !this.#o.inTurn(item.holder) && !this.#busyElsewhere(item) && item.handed_at !== null && this.#time() - Date.parse(item.handed_at) > REACH_MS) {
      this.#stuck(run, item, 'notReached');
      return true;
    }
    return false;
  }

  /** The member has another quest in hand that came first. */
  #busyElsewhere(item: ItemRow): boolean {
    return this.#db.prepare('SELECT 1 FROM quests WHERE holder_member_id = ? AND id <> ? AND accepted_at IS NULL AND delivered_at IS NOT NULL LIMIT 1').get(item.holder, item.quest_id) !== undefined;
  }

  #stuck(run: RunRow, item: ItemRow, why: RunStuck): void {
    this.#set(item.work_id, { state: 'stuck', stuck: why });
    this.#log(run, 'stuck', item, this.#person(item.member_id), { stuck: why });
    this.#tell(run, 'stuck');
  }

  /** Parts not handed out whose waits are over, in the order of the board. A test goes first: somebody waits for it. */
  #free(run: RunRow, items: ItemRow[]): ItemRow[] {
    const rows = new Map(this.#o.board.rows(run.project_id).map((one, index) => [one.id, { row: one, index }]));
    return items
      .filter((one) => (one.state === 'waiting' || one.state === 'noRole') && isFree(rows.get(one.work_id)?.row))
      .sort((a, b) => Number(b.kind === 'test') - Number(a.kind === 'test') || rows.get(a.work_id)!.index - rows.get(b.work_id)!.index);
  }

  /** Why each one that could go has to wait a little. */
  #heldBack(run: RunRow, items: ItemRow[]): Map<string, RunHeld> {
    const held = new Map<string, RunHeld>();
    if (run.state !== 'running' && run.state !== 'wrapUp') return held;
    const asking = this.#askingIn(run.project_id);
    const atWork = items.filter((one) => one.state === 'handed' && !this.#asks(one, asking)).length;
    const taken = items.filter((one) => one.state === 'handed' || one.state === 'testing').flatMap((one) => JSON.parse(one.folders) as string[]);
    const theirs = this.#o.teammatesOn(run.project_id);
    for (const item of this.#free(run, items)) {
      if (item.state !== 'waiting') continue;
      const folders = JSON.parse(item.folders) as string[];
      if (atWork >= this.#atOnce(run.project_id)) held.set(item.work_id, 'limit');
      else if (overlap(folders, taken) || theirs.some((one) => (one.exclusive || !folders.includes('')) && overlap(folders, one.paths.map(folderOf)))) held.set(item.work_id, 'folder');
      else {
        const people = this.#withRole(run.project_id, item.role);
        if (people.length > 0 && !this.#choose(run, item, items, people)) held.set(item.work_id, 'busy');
      }
    }
    return held;
  }

  #withRole(projectId: string, role: string): DispatchMember[] {
    return this.#o.membersOf(projectId).filter((one) => (one.role_id === role || this.#o.presetOf(one.role_id) === role) && this.#o.canTakeParts(one.id));
  }

  /**
   * Whoever has the least in hand; equal, the first in the user's own order. Nobody gets a second part while the first is
   * with them. A test that is made again goes to who made it the last time.
   */
  #choose(run: RunRow, item: ItemRow, items: ItemRow[], people: DispatchMember[]): (DispatchMember & { hands: number }) | null {
    const has = new Set(items.filter((one) => one.state === 'handed' && one.holder !== null).map((one) => one.holder!));
    const free = people
      .filter((one) => !has.has(one.id))
      .map((one) => {
        const { inHand, upNext } = this.#o.teamwork.counts(one.id);
        return { ...one, hands: inHand + upNext };
      });
    const before = item.kind === 'test' && item.quest_id !== null ? free.find((one) => one.id === item.member_id) : item.kind === 'summary' ? free.find((one) => one.id === run.producer_id) : undefined;
    return before ?? free.sort((a, b) => a.hands - b.hands)[0] ?? null;
  }

  #before(item: { title: string; quest_id: string | null }): Before | null {
    const last = item.quest_id === null ? null : this.#o.teamwork.lastTurnIn(item.quest_id);
    return last ? { title: item.title, name: this.#person(last.memberId)?.name ?? '', note: last.note, files: last.files } : null;
  }

  #give(run: RunRow, item: ItemRow, member: DispatchMember & { hands: number }, people: number): void {
    const language = this.#o.languageOf(member.id);
    const waited = this.#o.board.rows(run.project_id).find((one) => one.id === item.work_id)?.waitsOn ?? [];
    // Written down first: if LUDYN goes down in between, the part is not given twice.
    this.#set(item.work_id, { state: 'handed', member_id: member.id, handed_at: this.#now() });
    try {
      if (item.kind === 'test') {
        const work = this.#item(item.tests!);
        const turnedIn = this.#before(work)!;
        if (item.quest_id !== null) this.#o.teamwork.planReturns(item.quest_id, member.id, testAgain(language, { accept: work.accept, turnedIn }, work.returns + 1), 'testAgain');
        else this.#o.board.giveByPlan(item.work_id, member.id, testText(language, { accept: work.accept, turnedIn }));
      } else if (item.kind === 'summary') {
        const done = this.#items(run.id).flatMap((one) => (one.kind === 'work' && one.taken_how !== null ? [{ title: one.title, name: this.#person(one.member_id)?.name ?? '', how: one.taken_how, returns: one.returns }] : []));
        const quest = this.#o.board.giveByPlan(item.work_id, member.id, reportText(language, this.#titleOf(run.work_id), done));
        if (pictureRule.exceptions) this.#o.teamwork.waiveByLudyn(quest, { reason: REPORT_WAIVER });
      } else {
        const role = this.#o.roles().find((one) => one.id === item.role)?.titles[language] ?? item.role;
        const before = waited.flatMap((one) => (one.quest ? [this.#before({ title: one.title, quest_id: one.quest.questId })] : [])).filter((one): one is Before => one !== null);
        this.#o.board.giveByPlan(item.work_id, member.id, partText(language, { about: item.about, big: this.#titleOf(run.work_id), role, accept: item.accept, folders: JSON.parse(item.folders) as string[], before, tested: item.tested_by === 'tester' }));
      }
    } catch (error) {
      console.error('[core] a part could not be handed out', error);
      this.#stuck(run, item, 'notReached');
      return;
    }
    this.#log(run, 'handed', item, member, { role: item.role, only: people === 1, hands: member.hands, after: waited.map((one) => one.title) });
    this.#wake(member.id);
  }

  /** A member whose CLI is not running has it started: what they were given goes in once it stands still. */
  #wake(memberId: string): void {
    if (this.#o.running(memberId)) return;
    try {
      this.#o.start(memberId);
    } catch (error) {
      // It stays in their line; after REACH_MS the user is asked.
      console.error('[core] a member could not be started for a part', error);
    }
  }
}
