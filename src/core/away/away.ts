import type { DatabaseSync } from 'node:sqlite';
import type { AwayLine, AwayReport, AwaySpell, AwayState, CliId } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';

// "I'm away for a while". It changes only what the user is told and one sentence to the members: no rule that lets
// anything through is touched here. Members may go on with their quests, write letters and drafts as always, and, only
// while the user is away, ask for a round table with raise_round_table: one at a time, up to the total the user set,
// never when quota runs low. Coming back (or the time running out) ends it and stops a round table it opened where it
// stands; Stop all does too.

/** "Don't tell me", by kind. The urgent ones (a crash, quota running low) are never among them. */
export const AWAY_KINDS = ['slip', 'release', 'handover', 'tables', 'drafts', 'letters'] as const;
export type AwayKind = (typeof AWAY_KINDS)[number];
/** Ticked to begin with: the ones that can wait. */
export const DEFAULT_QUIET: readonly AwayKind[] = ['handover', 'tables', 'drafts', 'letters'];
/** How many round tables in all, as the user may choose them (2 to begin with). */
export const TABLE_LIMITS = [0, 1, 2, 3, 5] as const;
export const DEFAULT_TABLE_LIMIT = 2;
/** The longest one may be away in one go. */
export const LONGEST_HOURS = 24;
export const RAISE_TOOL = 'raise_round_table';
export const TOPIC_LIMIT = 200;

interface Person {
  id: string;
  name: string;
  projectId: string;
  roleId: string;
  cli: CliId;
}

export interface AwayOptions {
  db: DatabaseSync;
  events: EventHub;
  /** Members whose CLI runs now, in every project. */
  runningMembers(): Person[];
  member(memberId: string): Person | undefined;
  membersOf(projectId: string): Person[];
  languageOf(memberId: string): 'zh-TW' | 'en';
  tell(memberId: string, text: string): void;
  /** Starts a round table (RoundTables.start); throws `round_table_running` while one is under way. */
  startTable(projectId: string, input: Record<string, unknown>): string;
  tableState(tableId: string): { topic: string; state: string } | null;
  wrapUp(tableId: string): void;
  /** A quota notice is up (usage-board's 95%): no new round table. */
  quotaLow(): boolean;
  /** The user pressed "Stop all" (全場喊停): no new round table until it is let go. */
  heldAll(): boolean;
  /** The quest a member holds now: the tray's order. */
  questOf(memberId: string): string | null;
  now?(): Date;
}

interface Row {
  id: string;
  started_at: string;
  until_at: string;
  ended_at: string | null;
  ended_by: 'back' | 'time' | null;
  quiet_kinds: string;
  quiet_members: string;
  table_limit: number;
  tables: string;
  refused: string;
  report_seen: number;
}

interface Refusal {
  at: string;
  memberId: string;
  memberName: string;
  projectId: string;
  topic: string;
  why: 'limit' | 'running' | 'quota' | 'held';
}

// {time} is the hour the user said they will be back.
const SAY = {
  'zh-TW': {
    away: '［LUDYN］⟦user⟧暫時不在，到 {time}。這段時間你可以照手上的差事繼續做、開圓桌討論、寫方針提案、把要做的事建成差事草稿放進抽屜。要⟦user⟧決定的事照常送出，會等⟦user⟧回來；不要因為⟦user⟧不在就自己決定。',
    back: '［LUDYN］⟦user⟧回來了。',
  },
  en: {
    away: "[LUDYN] ⟦User⟧ is away until {time}. Meanwhile you can keep working on your quest, open a round table, write a proposed working rule, or put a quest draft in the drawer. Send what is ⟦user⟧'s to decide as usual; it waits until ⟦user⟧ is back. Don't decide it yourself because ⟦user⟧ is away.",
    back: '[LUDYN] ⟦User⟧ is back.',
  },
} as const;

const clock = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};
const list = (raw: string): string[] => {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
};

export class Away {
  #o: AwayOptions;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: AwayOptions) {
    this.#o = options;
    // An away mark left from before LUDYN closed: ended now if its time is past, otherwise its clock goes on.
    this.#tick();
  }

  #now(): Date {
    return this.#o.now?.() ?? new Date();
  }

  #open(): Row | undefined {
    return this.#o.db.prepare('SELECT * FROM away_spells WHERE ended_at IS NULL').get() as Row | undefined;
  }

  #row(spellId: string): Row {
    const row = this.#o.db.prepare('SELECT * FROM away_spells WHERE id = ?').get(spellId) as Row | undefined;
    if (!row) throw notFound('away_not_found', 'No such time away.');
    return row;
  }

  #view(row: Row): AwaySpell {
    return {
      id: row.id,
      startedAt: row.started_at,
      untilAt: row.until_at,
      endedAt: row.ended_at,
      endedBy: row.ended_by,
      quietKinds: list(row.quiet_kinds) as AwayKind[],
      quietMembers: list(row.quiet_members),
      tableLimit: row.table_limit,
      tablesOpened: list(row.tables).length,
      reportSeen: row.report_seen === 1,
    };
  }

  /** Away now, or else the last time away, whose report is kept until the next one. */
  state(): AwayState {
    const open = this.#open();
    const last = open ? undefined : (this.#o.db.prepare('SELECT * FROM away_spells ORDER BY started_at DESC LIMIT 1').get() as Row | undefined);
    return { now: open ? this.#view(open) : null, last: last ? this.#view(last) : null };
  }

  #announce(): void {
    this.#o.events.publish('away.changed', 'away', this.state());
  }

  #settings(input: Record<string, unknown>, before?: Row): { until: string; quietKinds: string[]; quietMembers: string[]; tableLimit: number } {
    const now = this.#now();
    const untilRaw = input['until'] ?? before?.until_at;
    const until = typeof untilRaw === 'string' ? new Date(untilRaw) : new Date(NaN);
    if (Number.isNaN(until.getTime())) throw unprocessable('invalid_until', 'Say when you will be back: until is a date and time.');
    if (until.getTime() <= now.getTime()) throw unprocessable('until_past', 'The time to be back is already past.');
    if (until.getTime() - now.getTime() > LONGEST_HOURS * 3600_000) throw unprocessable('until_too_far', `One can be away for at most ${LONGEST_HOURS} hours in one go.`);
    const kindsRaw = input['quietKinds'] ?? (before ? list(before.quiet_kinds) : DEFAULT_QUIET);
    if (!Array.isArray(kindsRaw) || kindsRaw.some((kind) => !AWAY_KINDS.includes(kind as AwayKind))) throw unprocessable('invalid_kinds', `quietKinds are some of ${AWAY_KINDS.join(', ')}.`);
    const membersRaw = input['quietMembers'] ?? (before ? list(before.quiet_members) : []);
    if (!Array.isArray(membersRaw) || membersRaw.some((id) => typeof id !== 'string' || !this.#o.member(id))) throw unprocessable('invalid_members', 'quietMembers are members, by ID.');
    const limitRaw = input['tableLimit'] ?? before?.table_limit ?? DEFAULT_TABLE_LIMIT;
    if (!TABLE_LIMITS.includes(limitRaw as (typeof TABLE_LIMITS)[number])) throw unprocessable('invalid_table_limit', `tableLimit is one of ${TABLE_LIMITS.join(', ')}.`);
    return { until: until.toISOString(), quietKinds: [...new Set(kindsRaw as string[])], quietMembers: [...new Set(membersRaw as string[])], tableLimit: limitRaw as number };
  }

  /** "Start": away until the time given, for every project. Members at work are told. */
  start(input: Record<string, unknown>): AwayState {
    if (this.#open()) throw conflict('already_away', 'You are already marked away.');
    const set = this.#settings(input);
    this.#o.db
      .prepare('INSERT INTO away_spells (id, started_at, until_at, quiet_kinds, quiet_members, table_limit) VALUES (?, ?, ?, ?, ?, ?)')
      .run(newId('awy'), this.#now().toISOString(), set.until, JSON.stringify(set.quietKinds), JSON.stringify(set.quietMembers), set.tableLimit);
    for (const member of this.#o.runningMembers()) this.#tellAway(member.id, set.until);
    this.#schedule();
    this.#announce();
    return this.state();
  }

  /** "Change the time or Don't tell me" while away. */
  change(input: Record<string, unknown>): AwayState {
    const row = this.#open();
    if (!row) throw conflict('not_away', 'You are not marked away.');
    const set = this.#settings(input, row);
    this.#o.db
      .prepare('UPDATE away_spells SET until_at = ?, quiet_kinds = ?, quiet_members = ?, table_limit = ? WHERE id = ?')
      .run(set.until, JSON.stringify(set.quietKinds), JSON.stringify(set.quietMembers), set.tableLimit, row.id);
    this.#schedule();
    this.#announce();
    return this.state();
  }

  /** "I'm back". Members at work are told. */
  back(): AwayState {
    const row = this.#open();
    if (!row) throw conflict('not_away', 'You are not marked away.');
    this.#end(row, 'back');
    for (const member of this.#o.runningMembers()) this.#o.tell(member.id, SAY[this.#o.languageOf(member.id)].back);
    return this.state();
  }

  #end(row: Row, by: 'back' | 'time'): void {
    this.#o.db.prepare('UPDATE away_spells SET ended_at = ?, ended_by = ? WHERE id = ?').run(this.#now().toISOString(), by, row.id);
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#stopTables(row);
    this.#announce();
  }

  /** A round table opened while away stops where it stands. */
  #stopTables(row: Row): void {
    for (const tableId of list(row.tables)) {
      if (this.#o.tableState(tableId)?.state !== 'running') continue;
      try {
        this.#o.wrapUp(tableId);
      } catch {
        // Already over, or another step under way that ends by itself.
      }
    }
  }

  /** Stop all was pressed: a round table opened while away stops; being away goes on. */
  holdAll(): void {
    const row = this.#open();
    if (row) this.#stopTables(row);
  }

  #schedule(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const row = this.#open();
    if (!row) return;
    // setTimeout holds at most about 24.8 days; the longest time away is a day.
    const wait = Math.max(0, new Date(row.until_at).getTime() - this.#now().getTime());
    this.#timer = setTimeout(() => this.#tick(), Math.min(wait + 50, 2 ** 31 - 1));
    this.#timer.unref?.();
  }

  /** The time is up and the user is not back: away ends by itself; the report waits. */
  #tick(): void {
    const row = this.#open();
    if (!row) return;
    if (new Date(row.until_at).getTime() <= this.#now().getTime()) this.#end(row, 'time');
    else this.#schedule();
  }

  #tellAway(memberId: string, until: string): void {
    this.#o.tell(memberId, SAY[this.#o.languageOf(memberId)].away.replace('{time}', clock(until)));
  }

  /** A member began while the user is away: told the same as those already at work. */
  sessionStarted(memberId: string): void {
    const row = this.#open();
    if (row && this.#o.member(memberId)) this.#tellAway(memberId, row.until_at);
  }

  /** "Later" or a look at the report: kept under Other on My desk, no longer counted there. */
  seen(spellId: string): AwayState {
    this.#row(spellId);
    this.#o.db.prepare('UPDATE away_spells SET report_seen = 1 WHERE id = ?').run(spellId);
    this.#announce();
    return this.state();
  }

  dispose(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  // ---- a member asks for a round table -----------------------------------------------------------

  raise(memberId: string, input: Record<string, unknown>): { result: 'opened'; table_id: string } | { result: 'not_opened'; reason: string } {
    const caller = this.#o.member(memberId);
    if (!caller) throw conflict('not_a_member', 'Only a member of a project can ask for a round table.');
    const row = this.#open();
    if (!row) throw conflict('not_away', 'The user is here: a round table is theirs to open. Ask them with team_propose instead.');
    const topic = String(input['topic'] ?? '').trim();
    if (topic === '' || [...topic].length > TOPIC_LIMIT) throw unprocessable('invalid_topic', `A topic of 1 to ${TOPIC_LIMIT} characters is needed: one question.`);
    const names = Array.isArray(input['members']) ? (input['members'] as unknown[]).map((name) => String(name).trim()).filter(Boolean) : [];
    const crew = this.#o.membersOf(caller.projectId);
    const seats: Person[] = [caller];
    for (const name of names) {
      const found = crew.find((member) => member.name === name);
      if (!found) throw unprocessable('unknown_member', `No member of this project is called ${name}.`, { name });
      if (!seats.some((seat) => seat.id === found.id)) seats.push(found);
    }
    if (seats.length < 2 || seats.length > 5) throw unprocessable('invalid_members', 'Name 1 to 4 other members of this project to sit at the table with you.');
    const refuse = (why: Refusal['why'], reason: string) => {
      const refusal: Refusal = { at: this.#now().toISOString(), memberId: caller.id, memberName: caller.name, projectId: caller.projectId, topic, why };
      this.#o.db.prepare('UPDATE away_spells SET refused = ? WHERE id = ?').run(JSON.stringify([...JSON.parse(row.refused), refusal]), row.id);
      this.#announce();
      return { result: 'not_opened' as const, reason };
    };
    if (this.#o.heldAll()) return refuse('held', 'The user put everything on hold (Stop all): no round table is opened. Go on only as the user lets you.');
    if (this.#o.quotaLow()) return refuse('quota', 'Quota is running low: no round table is opened. Go on with your quest.');
    if (list(row.tables).length >= row.table_limit) return refuse('limit', `The user allowed ${row.table_limit} round table(s) while away and they have been held: none is opened. Go on with your quest.`);
    let tableId: string;
    try {
      tableId = this.#o.startTable(caller.projectId, { topic, seats: seats.map((seat) => ({ name: seat.name, cli: seat.cli, roleId: seat.roleId })), moderatorCli: caller.cli, byStep: false });
    } catch (error) {
      if ((error as { code?: string }).code === 'round_table_running') return refuse('running', 'A round table is already under way; one at a time: none is opened. Go on with your quest.');
      throw error;
    }
    this.#o.db.prepare('UPDATE away_spells SET tables = ? WHERE id = ?').run(JSON.stringify([...list(row.tables), tableId]), row.id);
    this.#announce();
    return { result: 'opened', table_id: tableId };
  }

  // ---- the report ----------------------------------------------------------------------------------

  /** What happened while away, read from where it is kept. */
  report(spellId: string): AwayReport {
    const row = this.#row(spellId);
    const from = row.started_at;
    const to = row.ended_at ?? this.#now().toISOString();
    const db = this.#o.db;
    const quietMembers = new Set(list(row.quiet_members));
    const rank = (questId: string | null) => (questId ? ((db.prepare('SELECT position FROM quests WHERE id = ?').get(questId) as { position: number } | undefined)?.position ?? Infinity) : Infinity);
    const projectOf = (memberId: string | null) => (memberId ? (this.#o.member(memberId)?.projectId ?? null) : null);
    const nameOf = (memberId: string | null) => (memberId ? (this.#o.member(memberId)?.name ?? '') : '');
    const waiting: Array<AwayLine & { rank: number }> = [];
    const done: AwayLine[] = [];

    // A CLI that ended badly (urgent): its conversation ended with an exit code other than 0. Gone once it runs again.
    type Ended = { id: string; member_id: string; exit_code: number; ended_at: string };
    for (const ended of db.prepare('SELECT id, member_id, exit_code, ended_at FROM sessions WHERE exit_code IS NOT NULL AND exit_code != 0 AND ended_at >= ? AND ended_at <= ? ORDER BY ended_at').all(from, to) as unknown as Ended[]) {
      const again = db.prepare('SELECT 1 FROM sessions WHERE member_id = ? AND started_at > ?').get(ended.member_id, ended.ended_at);
      waiting.push({ kind: 'crash', urgency: 3, projectId: projectOf(ended.member_id), memberId: ended.member_id, memberName: nameOf(ended.member_id), title: '', count: ended.exit_code, at: ended.ended_at, gone: again !== undefined, place: { to: 'member', projectId: projectOf(ended.member_id), memberId: ended.member_id }, rank: rank(this.#o.questOf(ended.member_id)) });
    }
    type Desk = { id: string; kind: string; project_id: string | null; quest_id: string | null; member_id: string | null; member_name: string; snapshot: string; reason: string | null; created_at: string; handled_at: string | null };
    // A member who stopped on a question in the terminal; when the same question is a slip on the worksheet, the slip says it.
    const sheetNear = db.prepare("SELECT 1 FROM sheet_items WHERE member_id = ? AND kind IN ('question', 'permission') AND created_at >= ? AND created_at <= ?");
    const near = (at: string, seconds: number) => new Date(new Date(at).getTime() + seconds * 1000).toISOString();
    for (const item of db.prepare("SELECT * FROM desk_items WHERE kind IN ('stopped', 'gate', 'turned-in') AND created_at >= ? AND created_at <= ? ORDER BY created_at").all(from, to) as unknown as Desk[]) {
      if (item.kind === 'stopped' && item.member_id && sheetNear.get(item.member_id, near(item.created_at, -30), near(item.created_at, 30))) continue;
      const questTitle = item.quest_id ? ((db.prepare('SELECT title FROM quests WHERE id = ?').get(item.quest_id) as { title: string } | undefined)?.title ?? '') : '';
      const kind = item.kind === 'stopped' ? 'stopped' : item.kind === 'gate' ? 'release' : 'handover';
      waiting.push({
        kind,
        urgency: kind === 'handover' ? 1 : 2,
        projectId: item.project_id,
        memberId: item.member_id,
        memberName: item.member_name,
        title: kind === 'release' ? (item.reason ?? item.snapshot).slice(0, 200) : questTitle,
        at: item.created_at,
        gone: item.handled_at !== null,
        place: kind === 'stopped' ? { to: 'member', projectId: item.project_id, memberId: item.member_id } : kind === 'handover' && item.quest_id ? { to: 'quest', projectId: item.project_id, questId: item.quest_id } : { to: 'tray', projectId: item.project_id },
        rank: rank(item.quest_id),
      });
    }
    type Sheet = { id: string; member_id: string; kind: string; state: string; data: string; created_at: string };
    for (const item of db.prepare("SELECT * FROM sheet_items WHERE kind IN ('question', 'permission') AND created_at >= ? AND created_at <= ? ORDER BY created_at").all(from, to) as unknown as Sheet[]) {
      const data = JSON.parse(item.data) as { questions?: Array<{ question: string }>; summary?: string; tool?: string };
      const slip = item.kind === 'question';
      waiting.push({
        kind: slip ? 'slip' : 'release',
        urgency: 2,
        projectId: projectOf(item.member_id),
        memberId: item.member_id,
        memberName: nameOf(item.member_id),
        title: (slip ? (data.questions ?? []).map((one) => one.question).join(' / ') : (data.summary ?? data.tool ?? '')).slice(0, 200),
        at: item.created_at,
        gone: item.state !== 'waiting' && item.state !== 'stamped',
        place: { to: 'tray', projectId: projectOf(item.member_id), memberId: item.member_id, itemId: item.id },
        rank: rank(this.#o.questOf(item.member_id)),
      });
    }
    type Letter = { id: string; project_id: string; assistant_id: string; assistant_name: string; state: string; title: string; quest_id: string | null; written_at: string };
    for (const matter of db.prepare('SELECT id, project_id, assistant_id, assistant_name, state, title, quest_id, written_at FROM triage_matters WHERE written_at >= ? AND written_at <= ? ORDER BY written_at').all(from, to) as unknown as Letter[]) {
      const line: AwayLine = { kind: 'letter', urgency: 1, projectId: matter.project_id, memberId: matter.assistant_id, memberName: matter.assistant_name, title: matter.title, at: matter.written_at, gone: false, place: { to: 'tray', projectId: matter.project_id } };
      if (matter.state === 'letter' || matter.state === 'table') waiting.push({ ...line, rank: rank(matter.quest_id) });
      else done.push({ ...line, urgency: null, state: matter.state });
    }
    type TableSlip = { id: string; project_id: string; table_id: string; text: string; quest_id: string | null; state: string; asked_at: string };
    for (const slip of db.prepare('SELECT * FROM round_table_slips WHERE asked_at >= ? AND asked_at <= ? ORDER BY asked_at').all(from, to) as unknown as TableSlip[]) {
      // A round table's decision waits for the user's stamp like a slip: usual, not low.
      waiting.push({ kind: 'tableSlip', urgency: 2, projectId: slip.project_id, memberId: null, memberName: '', title: slip.text.slice(0, 200), at: slip.asked_at, gone: slip.state !== 'waiting', place: { to: 'tray', projectId: slip.project_id }, rank: rank(slip.quest_id) });
    }

    for (const tableId of list(row.tables)) {
      const table = this.#o.tableState(tableId);
      const opened = db.prepare('SELECT project_id, started_at FROM round_tables WHERE id = ?').get(tableId) as { project_id: string; started_at: string } | undefined;
      if (!table || !opened) continue;
      const by = db.prepare('SELECT name FROM round_table_seats WHERE table_id = ? ORDER BY position LIMIT 1').get(tableId) as { name: string } | undefined;
      const member = this.#o.membersOf(opened.project_id).find((one) => one.name === by?.name);
      done.push({ kind: 'table', urgency: null, projectId: opened.project_id, memberId: member?.id ?? null, memberName: by?.name ?? '', title: table.topic, at: opened.started_at, state: table.state, gone: false, place: { to: 'table', projectId: opened.project_id, tableId } });
    }
    for (const refusal of JSON.parse(row.refused) as Refusal[]) {
      done.push({ kind: 'tableRefused', urgency: null, projectId: refusal.projectId, memberId: refusal.memberId, memberName: refusal.memberName, title: refusal.topic, at: refusal.at, why: refusal.why, limit: row.table_limit, gone: false, place: { to: 'member', projectId: refusal.projectId, memberId: refusal.memberId } });
    }
    type Draft = { id: string; project_id: string; member_id: string; member_name: string; title: string; state: string; created_at: string };
    for (const draft of db.prepare('SELECT id, project_id, member_id, member_name, title, state, created_at FROM quest_drafts WHERE created_at >= ? AND created_at <= ? ORDER BY created_at').all(from, to) as unknown as Draft[]) {
      done.push({ kind: 'draft', urgency: null, projectId: draft.project_id, memberId: draft.member_id, memberName: draft.member_name, title: draft.title, at: draft.created_at, state: draft.state, gone: draft.state !== 'waiting', place: { to: 'drawer', projectId: draft.project_id, memberId: draft.member_id } });
    }
    // What members put in the drawer (drawer_drop): the drafts of work to do, as members make them. Notes from the
    // user's own phone (source 'phone') are the user's, not a member's.
    type Note = { id: string; project_id: string | null; source: string; source_name: string; text: string; created_at: string; tossed_at: string | null };
    for (const note of db.prepare("SELECT id, project_id, source, source_name, text, created_at, tossed_at FROM drawer_notes WHERE source NOT IN ('boss', 'phone') AND created_at >= ? AND created_at <= ? ORDER BY created_at").all(from, to) as unknown as Note[]) {
      done.push({ kind: 'draft', urgency: null, projectId: note.project_id, memberId: note.source, memberName: note.source_name, title: note.text.slice(0, 100), at: note.created_at, gone: note.tossed_at !== null, place: { to: 'drawer', projectId: note.project_id, memberId: note.source } });
    }
    type Turns = { member_id: string; project_id: string | null; turns: number; cost: number | null; first: string; last: string };
    for (const turns of db.prepare("SELECT member_id, project_id, COUNT(*) AS turns, SUM(cost_usd) AS cost, MIN(ended_at) AS first, MAX(ended_at) AS last FROM usage_turns WHERE kind = 'turn' AND ended_at >= ? AND ended_at <= ? GROUP BY member_id, project_id ORDER BY first").all(from, to) as unknown as Turns[]) {
      done.push({ kind: 'rounds', urgency: null, projectId: turns.project_id, memberId: turns.member_id, memberName: nameOf(turns.member_id), title: '', at: turns.first, until: turns.last, count: turns.turns, costUsd: turns.cost, gone: false, place: { to: 'member', projectId: turns.project_id, memberId: turns.member_id } });
    }

    // Urgent first; as urgent, by the quest order; then by time.
    waiting.sort((a, b) => (b.urgency ?? 0) - (a.urgency ?? 0) || a.rank - b.rank || a.at.localeCompare(b.at));
    // "Don't tell me" by kind holds only the calls; what a held member did is told apart (away.html).
    const isQuiet = (line: AwayLine) => line.memberId !== null && quietMembers.has(line.memberId);
    const cost = db.prepare('SELECT SUM(cost_usd) AS cost FROM usage_turns WHERE ended_at >= ? AND ended_at <= ?').get(from, to) as { cost: number | null };
    return {
      spell: this.#view(row),
      from,
      to,
      waiting: waiting.map(({ rank: _rank, ...line }) => line),
      done: done.filter((line) => !isQuiet(line)).sort((a, b) => a.at.localeCompare(b.at)),
      held: done.filter(isQuiet).sort((a, b) => a.at.localeCompare(b.at)),
      costUsd: cost.cost,
    };
  }
}
