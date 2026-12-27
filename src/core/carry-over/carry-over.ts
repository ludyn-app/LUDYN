import type { DatabaseSync } from 'node:sqlite';
import type { CarryOverNote, CarryOverParts, CarryOverStatus } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';

// Carry-over notes: before a new conversation, the member writes what the next one needs. LUDYN asks when the user says
// so (from 75%) or by itself when a round ends at 90% or more, once a conversation; it never starts a new conversation
// until the note is in and the user has pressed "New conversation, carry on". What the user queued waits until then (or
// until they stop waiting). The new conversation begins with the note.

/** The member tool that hands a note in. */
export const CARRY_OVER_TOOL = 'hand_in_carry_over';
/** Each of the four parts, at most (the same as a shift note's parts). */
export const PART_LIMIT = 1000;
/** What the user may ask to add when asking again. */
export const WHY_LIMIT = 500;
/** The two levels of the context bar: a reminder, then LUDYN asks by itself. */
export const REMIND_AT = 75;
export const ASK_AT = 90;

const PARTS = ['doing', 'progress', 'next', 'watch'] as const;
const COLUMN: Record<(typeof PARTS)[number], string> = { doing: 'doing', progress: 'progress', next: 'next_step', watch: 'watch' };

/** What LUDYN says to the member and the parts' names. */
const SAY = {
  'zh-TW': {
    ask: (tool: string) => `［LUDYN］context 快滿了。請先寫一張接續單（目前在做什麼、做到哪、下一步、要注意什麼），用 ${tool} 工具交回來。寫完先停下，不要繼續做。`,
    again: (why: string) => `［LUDYN］請重寫接續單。${why}`.trimEnd(),
    first: '［LUDYN］這是你上一段對話留下的接續單，照它接著做：',
    parts: { doing: '目前在做什麼', progress: '做到哪', next: '下一步', watch: '要注意什麼' },
    colon: '：',
  },
  en: {
    ask: (tool: string) => `[LUDYN] Your context is nearly full. First write a carry-over note (what you are doing, how far you got, the next step, what to watch out for) and hand it in with the ${tool} tool. Then stop; don't carry on.`,
    again: (why: string) => `[LUDYN] Please write the carry-over note again. ${why}`.trimEnd(),
    first: '[LUDYN] This is the carry-over note you left in your last conversation. Carry on from it:',
    parts: { doing: "What I'm doing", progress: 'How far', next: 'Next step', watch: 'Watch out for' },
    colon: ': ',
  },
};

interface Row {
  id: string;
  project_id: string;
  member_id: string;
  member_name: string;
  session_id: string;
  quest_id: string | null;
  quest_title: string | null;
  state: CarryOverNote['state'];
  auto: number;
  asked_at: string;
  sent_at: string | null;
  why: string;
  doing: string;
  progress: string;
  next_step: string;
  watch: string;
  edited: string;
  written_at: string | null;
  settled_at: string | null;
}

export interface CarryOverOptions {
  db: DatabaseSync;
  events: EventHub;
  member(memberId: string): { id: string; name: string; projectId: string } | undefined;
  /** The member's running conversation (session id), or null. */
  running(memberId: string): string | null;
  /** How much of the context the running conversation has used (0-100), or null when the CLI does not say. */
  contextPercent(memberId: string): number | null;
  /** In the middle of a round. */
  inTurn(memberId: string): boolean;
  /** The member's CLI can use LUDYN's member tools (otherwise: nothing is asked). */
  canHandIn(memberId: string): boolean;
  languageOf(memberId: string): 'zh-TW' | 'en';
  /** The quest in the member's hands, if any. */
  questOf(memberId: string): { id: string; title: string } | null;
  /** Puts a line into the member's terminal when they can take it (it waits its turn). */
  tell(memberId: string, text: string): void;
  /** What the user queued may go now (the note is in and dealt with, or they stopped waiting). */
  release(memberId: string): void;
  /** The first message a CLI could not take on its command line: left in the message box for the user to send. */
  leaveInBox(memberId: string, text: string): void;
  now?(): string;
}

export class CarryOver {
  #options: CarryOverOptions;
  #db: DatabaseSync;
  /** The conversations whose 75% reminder the user put away ("Not now"). */
  #declined = new Set<string>();
  /** When a CLI compacted its context by itself before a note was written: member → conversation and time. */
  #compacted = new Map<string, { sessionId: string; at: string }>();

  constructor(options: CarryOverOptions) {
    this.#options = options;
    this.#db = options.db;
  }

  #now(): string {
    return this.#options.now?.() ?? new Date().toISOString();
  }

  #row(id: string): Row {
    const row = this.#db.prepare('SELECT * FROM carry_over_notes WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('carry_over_not_found', 'No such carry-over note.');
    return row;
  }

  /** The note of the running conversation that holds things up (asking or ready), if any. */
  #open(memberId: string): Row | undefined {
    const session = this.#options.running(memberId);
    if (!session) return undefined;
    return this.#db.prepare("SELECT * FROM carry_over_notes WHERE member_id = ? AND session_id = ? AND state IN ('asking', 'ready') ORDER BY asked_at DESC, rowid DESC LIMIT 1").get(memberId, session) as Row | undefined;
  }

  #changed(memberId: string): void {
    this.#options.events.publish('carry.changed', memberId, null);
  }

  #present(row: Row): CarryOverNote {
    let edited: Partial<CarryOverParts> = {};
    try {
      const parsed = JSON.parse(row.edited) as Record<string, unknown>;
      for (const part of PARTS) if (typeof parsed[part] === 'string') edited[part] = parsed[part] as string;
    } catch {
      edited = {};
    }
    return {
      id: row.id,
      memberId: row.member_id,
      memberName: row.member_name,
      sessionId: row.session_id,
      questId: row.quest_id,
      questTitle: row.quest_title,
      state: row.state,
      auto: row.auto === 1,
      askedAt: row.asked_at,
      sent: row.sent_at !== null,
      written: { doing: row.doing, progress: row.progress, next: row.next_step, watch: row.watch },
      edited,
      writtenAt: row.written_at,
      settledAt: row.settled_at,
    };
  }

  /** The parts as they will be handed on: the user's change where there is one, the member's words otherwise. */
  static final(note: CarryOverNote): CarryOverParts {
    return { doing: note.edited.doing ?? note.written.doing, progress: note.edited.progress ?? note.written.progress, next: note.edited.next ?? note.written.next, watch: note.edited.watch ?? note.written.watch };
  }

  /** Whether what the user queued must wait: a note of this conversation is being written or waits for the user. */
  holds(memberId: string): boolean {
    return this.#open(memberId) !== undefined;
  }

  status(memberId: string): CarryOverStatus {
    const session = this.#options.running(memberId);
    const open = this.#open(memberId);
    const compacted = this.#compacted.get(memberId);
    const earlier = this.#db.prepare("SELECT * FROM carry_over_notes WHERE member_id = ? AND state IN ('handed', 'kept') ORDER BY asked_at DESC, rowid DESC LIMIT 20").all(memberId) as unknown as Row[];
    return {
      percent: session ? this.#options.contextPercent(memberId) : null,
      canHandIn: this.#options.canHandIn(memberId),
      declined: session !== null && this.#declined.has(session),
      askedHere: session !== null && this.#askedIn(memberId, session),
      compactedAt: compacted && compacted.sessionId === session ? compacted.at : null,
      note: open ? this.#present(open) : null,
      earlier: earlier.map((row) => this.#present(row)),
    };
  }

  #askedIn(memberId: string, session: string): boolean {
    return this.#db.prepare('SELECT 1 FROM carry_over_notes WHERE member_id = ? AND session_id = ? LIMIT 1').get(memberId, session) !== undefined;
  }

  notesOfQuest(questId: string): CarryOverNote[] {
    const rows = this.#db.prepare("SELECT * FROM carry_over_notes WHERE quest_id = ? AND state IN ('handed', 'kept') ORDER BY asked_at, rowid").all(questId) as unknown as Row[];
    return rows.map((row) => this.#present(row));
  }

  /** "Not now" on the 75% reminder: put away for this conversation (90% still asks once). */
  decline(memberId: string): void {
    const session = this.#options.running(memberId);
    if (session) this.#declined.add(session);
    this.#changed(memberId);
  }

  /** The user asks for a note: it goes in once the round ends (now, if none is under way). */
  ask(memberId: string): CarryOverNote {
    return this.#present(this.#ask(memberId, false));
  }

  #ask(memberId: string, auto: boolean): Row {
    const member = this.#options.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    const session = this.#options.running(memberId);
    if (!session) throw conflict('member_not_running', "This member's CLI is not running.");
    if (!this.#options.canHandIn(memberId)) throw conflict('cannot_hand_in', "This member's CLI cannot use LUDYN's tools, so it cannot hand in a carry-over note.");
    if (this.#open(memberId)) throw conflict('carry_over_open', 'A carry-over note is already being written or waits to be read.');
    const quest = this.#options.questOf(memberId);
    const id = newId('con');
    this.#db
      .prepare('INSERT INTO carry_over_notes (id, project_id, member_id, member_name, session_id, quest_id, quest_title, state, auto, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, member.projectId, memberId, member.name, session, quest?.id ?? null, quest?.title ?? null, 'asking', auto ? 1 : 0, this.#now());
    if (!this.#options.inTurn(memberId)) this.#send(id);
    this.#changed(memberId);
    return this.#row(id);
  }

  #send(id: string): void {
    const row = this.#row(id);
    const say = SAY[this.#options.languageOf(row.member_id)];
    this.#options.tell(row.member_id, row.why === '' && row.written_at === null ? say.ask(CARRY_OVER_TOOL) : `${say.again(row.why)}\n${say.ask(CARRY_OVER_TOOL)}`);
    this.#db.prepare('UPDATE carry_over_notes SET sent_at = ? WHERE id = ?').run(this.#now(), id);
  }

  /**
   * A round ended (before what the user queued is sent): a note asked for during it goes in now; at 90% or more, LUDYN
   * asks by itself, once a conversation (not again after the user stopped waiting for one).
   */
  turnFinished(memberId: string): void {
    const open = this.#open(memberId);
    if (open) {
      if (open.state === 'asking' && open.sent_at === null) {
        this.#send(open.id);
        this.#changed(memberId);
      }
      return;
    }
    const session = this.#options.running(memberId);
    const percent = this.#options.contextPercent(memberId);
    if (!session || percent === null || percent < ASK_AT || !this.#options.canHandIn(memberId) || this.#askedIn(memberId, session)) return;
    try {
      this.#ask(memberId, true);
    } catch (error) {
      console.error('[carry-over] could not ask by itself', error);
    }
  }

  /** A conversation ended: a note it was still asking for is cancelled; nothing waits on it any more. */
  sessionEnded(sessionId: string): void {
    const rows = this.#db.prepare("SELECT member_id FROM carry_over_notes WHERE session_id = ? AND state = 'asking'").all(sessionId) as Array<{ member_id: string }>;
    if (rows.length === 0) return;
    this.#db.prepare("UPDATE carry_over_notes SET state = 'cancelled', settled_at = ? WHERE session_id = ? AND state = 'asking'").run(this.#now(), sessionId);
    for (const memberId of new Set(rows.map((row) => row.member_id))) {
      this.#changed(memberId);
      this.#options.release(memberId);
    }
  }

  /** The member tool: the four parts. Taken only while LUDYN is asking (kept, nothing switched, if the user stopped waiting). */
  handIn(memberId: string, input: Record<string, unknown>): { result: 'handed-in'; next: string } {
    const parts = {} as CarryOverParts;
    for (const part of PARTS) {
      const value = input[part];
      if (typeof value !== 'string' || value.trim() === '' || [...value].length > PART_LIMIT) throw unprocessable('invalid_part', `${part} must be text of 1-${PART_LIMIT} characters.`);
      parts[part] = value.trim();
    }
    const session = this.#options.running(memberId);
    // Only what was asked in the conversation running now: a note left asking by a CLI that stopped is not filled from
    // a later conversation.
    const asking = this.#db.prepare("SELECT * FROM carry_over_notes WHERE member_id = ? AND session_id = ? AND state = 'asking' AND sent_at IS NOT NULL ORDER BY asked_at DESC, rowid DESC LIMIT 1").get(memberId, session ?? '') as Row | undefined;
    const late = asking ? undefined : (this.#db.prepare("SELECT * FROM carry_over_notes WHERE member_id = ? AND session_id = ? AND state = 'cancelled' ORDER BY asked_at DESC, rowid DESC LIMIT 1").get(memberId, session ?? '') as Row | undefined);
    const row = asking ?? late;
    if (!row) throw conflict('carry_over_not_asked', 'LUDYN has not asked for a carry-over note. Carry on with your work.');
    this.#db
      .prepare(`UPDATE carry_over_notes SET doing = ?, progress = ?, next_step = ?, watch = ?, edited = '{}', written_at = ?, state = ?${asking ? '' : ', settled_at = ?'} WHERE id = ?`)
      .run(...([parts.doing, parts.progress, parts.next, parts.watch, this.#now(), asking ? 'ready' : 'kept', ...(asking ? [] : [this.#now()]), row.id] as string[]));
    this.#changed(memberId);
    return { result: 'handed-in', next: 'Stop here and wait. The user reads the note; a new conversation will begin with it.' };
  }

  /** The user's changes to the parts (only LUDYN's copy; the member's words stay beside them). */
  edit(id: string, input: Record<string, unknown>): CarryOverNote {
    const row = this.#row(id);
    if (row.state !== 'ready') throw conflict('carry_over_not_ready', 'Only a note that is in and not used yet can be changed.');
    const written = { doing: row.doing, progress: row.progress, next: row.next_step, watch: row.watch };
    const edited: Partial<CarryOverParts> = {};
    for (const part of PARTS) {
      const value = input[part];
      if (value === undefined) continue;
      if (typeof value !== 'string' || [...value].length > PART_LIMIT) throw unprocessable('invalid_part', `${part} must be text of at most ${PART_LIMIT} characters.`);
      if (value.trim() !== written[part]) edited[part] = value.trim();
    }
    this.#db.prepare('UPDATE carry_over_notes SET edited = ? WHERE id = ?').run(JSON.stringify(edited), id);
    this.#changed(row.member_id);
    return this.#present(this.#row(id));
  }

  /** "Ask again…": back to writing, with what to add. One more message, one more round. */
  askAgain(id: string, input: Record<string, unknown>): CarryOverNote {
    const row = this.#row(id);
    if (row.state !== 'ready' || row.session_id !== this.#options.running(row.member_id)) throw conflict('carry_over_not_ready', 'Only a note that is in and not used yet can be asked for again.');
    const why = input['why'] === undefined ? '' : input['why'];
    if (typeof why !== 'string' || [...why].length > WHY_LIMIT) throw unprocessable('invalid_why', `why must be text of at most ${WHY_LIMIT} characters.`);
    this.#db.prepare("UPDATE carry_over_notes SET state = 'asking', why = ?, sent_at = NULL WHERE id = ?").run(why.trim(), id);
    if (!this.#options.inTurn(row.member_id)) this.#send(id);
    this.#changed(row.member_id);
    return this.#present(this.#row(id));
  }

  /** "Stop waiting": this note is called off, what was queued goes out in order, the conversation stays. */
  stopWaiting(id: string): void {
    const row = this.#row(id);
    if (row.state !== 'asking') throw conflict('carry_over_not_asking', 'This note is not being written.');
    this.#db.prepare("UPDATE carry_over_notes SET state = 'cancelled', settled_at = ? WHERE id = ?").run(this.#now(), id);
    this.#changed(row.member_id);
    this.#options.release(row.member_id);
  }

  /** The new conversation's first message: LUDYN's line, then the parts on one line (a batch file takes no line break). */
  firstMessage(id: string): string {
    const row = this.#row(id);
    if (row.state !== 'ready') throw conflict('carry_over_not_ready', 'Only a note that is in and not used yet can begin a new conversation.');
    const say = SAY[this.#options.languageOf(row.member_id)];
    const parts = CarryOver.final(this.#present(row));
    const flat = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ');
    return [say.first, ...PARTS.map((part) => `${say.parts[part]}${say.colon}${flat(parts[part])}`)].join(' ');
  }

  /** The new conversation began (the window ended the old one and started it): the note is handed back. */
  handed(id: string, input: Record<string, unknown>): CarryOverNote {
    const row = this.#row(id);
    if (row.state !== 'ready') throw conflict('carry_over_not_ready', 'This note was not waiting to be used.');
    const sessionId = input['sessionId'];
    if (typeof sessionId !== 'string' || sessionId === row.session_id || this.#options.running(row.member_id) !== sessionId) throw unprocessable('invalid_session', 'sessionId must be the new conversation that is running.');
    const text = this.firstMessage(id);
    this.#db.prepare("UPDATE carry_over_notes SET state = 'handed', settled_at = ? WHERE id = ?").run(this.#now(), id);
    if (input['taken'] !== true) this.#options.leaveInBox(row.member_id, text);
    this.#compacted.delete(row.member_id);
    this.#changed(row.member_id);
    this.#options.release(row.member_id);
    return this.#present(this.#row(id));
  }

  /** The CLI compacted its context by itself (its own signal): said only when no note was written in that conversation. */
  compacted(memberId: string): void {
    const session = this.#options.running(memberId);
    if (!session) return;
    const written = this.#db.prepare("SELECT 1 FROM carry_over_notes WHERE member_id = ? AND session_id = ? AND state IN ('ready', 'handed', 'kept') LIMIT 1").get(memberId, session);
    if (written) return;
    this.#compacted.set(memberId, { sessionId: session, at: this.#now() });
    this.#changed(memberId);
  }
}
