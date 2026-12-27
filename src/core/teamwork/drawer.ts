import { taintField } from '../play/log.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { DrawerNote } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';
import type { TeamMember } from './teamwork.ts';

// The drawer (ability three): things thought of but not for now. A note never becomes
// work by itself; only the user turns one into a quest.

const TEXT_LIMIT = 2000;
/** A note LUDYN leaves with a proof slip's exhibits: up to 200 lines or 20 KB of each, like a dev command's output. */
const LUDYN_TEXT_LIMIT = 60_000;
/** A note untouched for this long is brought up on the user's desk. */
export const STALE_AFTER_DAYS = 14;

interface NoteRow {
  id: string;
  text: string;
  project_id: string | null;
  target_member_id: string | null;
  source: string;
  source_name: string;
  remind_at: string | null;
  reminded_at: string | null;
  created_at: string;
  kept_at: string;
  quest_id: string | null;
  tossed_at: string | null;
  read_sites?: string;
}

export interface DrawerOptions {
  db: DatabaseSync;
  events: EventHub;
  member(memberId: string): TeamMember | undefined;
  projectExists(projectId: string): boolean;
  /** For "@name" and "#project" written inside a note. */
  memberNamed(name: string, projectId: string | null): TeamMember | undefined;
  projectNamed(name: string): string | undefined;
  /** The external sites the member read in the play window this turn so far; none when absent. */
  readSitesNow?(memberId: string): string[];
  clock?(): number;
}

export class Drawer {
  #options: DrawerOptions;
  #db: DatabaseSync;
  #clock: () => number;

  constructor(options: DrawerOptions) {
    this.#options = options;
    this.#db = options.db;
    this.#clock = options.clock ?? Date.now;
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  #present(row: NoteRow): DrawerNote {
    return {
      id: row.id,
      text: row.text,
      projectId: row.project_id,
      targetMemberId: row.target_member_id,
      source: row.source,
      sourceName: row.source_name,
      remindAt: row.remind_at,
      createdAt: row.created_at,
      keptAt: row.kept_at,
      questId: row.quest_id,
      stale: row.quest_id === null && this.#clock() - Date.parse(row.kept_at) >= STALE_AFTER_DAYS * 86_400_000,
      ...taintField(row.read_sites),
    };
  }

  #require(noteId: string): NoteRow {
    const row = this.#db.prepare('SELECT * FROM drawer_notes WHERE id = ?').get(noteId) as unknown as NoteRow | undefined;
    if (!row || row.tossed_at !== null) throw notFound('note_not_found', 'No such note in the drawer.');
    return row;
  }

  #changed(): void {
    this.#options.events.publish('drawer.changed', 'drawer', { count: this.list().filter((note) => note.questId === null).length });
  }

  /** Notes still in the drawer, and the ones that became quests (kept as a grey record), oldest first. */
  list(): DrawerNote[] {
    const rows = this.#db.prepare('SELECT * FROM drawer_notes WHERE tossed_at IS NULL ORDER BY sequence').all() as unknown as NoteRow[];
    return rows.map((row) => this.#present(row));
  }

  get(noteId: string): DrawerNote {
    return this.#present(this.#require(noteId));
  }

  #insert(text: unknown, fields: { projectId: string | null; targetMemberId: string | null; source: string; sourceName: string; remindAt: string | null }, limit = TEXT_LIMIT): DrawerNote {
    const body = typeof text === 'string' ? text.trim() : '';
    if (body === '') throw unprocessable('empty_note', 'A note needs some text.');
    const id = newId('nte');
    const now = this.#now();
    this.#db
      .prepare(
        `INSERT INTO drawer_notes (id, text, project_id, target_member_id, source, source_name, remind_at, created_at, kept_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, body.slice(0, limit), fields.projectId, fields.targetMemberId, fields.source, fields.sourceName, fields.remindAt, now, now);
    this.#changed();
    return this.get(id);
  }

  /** A member drops a note (tool: drawer_drop). It is kept with who dropped it; nobody is woken. */
  dropByMember(memberId: string, text: unknown): DrawerNote {
    const member = this.#options.member(memberId);
    if (!member) throw notFound('member_not_found', 'No such member.');
    const note = this.#insert(text, { projectId: member.project_id, targetMemberId: null, source: member.id, sourceName: member.name, remindAt: null });
    // A turn that read external sites: the note says so, kept as they were when it was dropped.
    const sites = this.#options.readSitesNow?.(member.id) ?? [];
    if (sites.length === 0) return note;
    this.#db.prepare('UPDATE drawer_notes SET read_sites = ? WHERE id = ?').run(JSON.stringify(sites), note.id);
    return this.get(note.id);
  }

  /**
   * LUDYN itself leaves a note for a member (a proof slip to judge, or a proof slip's result). Like every note it
   * never becomes work by itself: it surfaces when that member is free and the user hands it over.
   */
  dropFromLudyn(input: { text: string; projectId: string; memberId: string; source: string; sourceName: string }): DrawerNote {
    const target = this.#options.member(input.memberId);
    if (!target) throw notFound('member_not_found', 'No such member.');
    return this.#insert(input.text, { projectId: input.projectId, targetMemberId: target.id, source: input.source, sourceName: input.sourceName, remindAt: null }, LUDYN_TEXT_LIMIT);
  }

  /** The user writes a note; it may name a member, a project and a time to be reminded. */
  dropByUser(input: Record<string, unknown>): DrawerNote {
    // "@member" and "#project" inside the line say who and where; both may be left out.
    if (input['parse'] === true && typeof input['text'] === 'string') {
      let text = input['text'];
      let projectId = typeof input['projectId'] === 'string' && input['projectId'] !== '' ? input['projectId'] : undefined;
      let memberId = typeof input['memberId'] === 'string' && input['memberId'] !== '' ? input['memberId'] : undefined;
      for (const [whole, name] of [...text.matchAll(/(?:^|\s)#(\S+)/g)].map((match) => [match[0], match[1]!] as const)) {
        const found = this.#options.projectNamed(name);
        if (found && !projectId) {
          projectId = found;
          text = text.replace(whole, ' ');
        }
      }
      for (const [whole, name] of [...text.matchAll(/(?:^|\s)@(\S+)/g)].map((match) => [match[0], match[1]!] as const)) {
        const found = this.#options.memberNamed(name, projectId ?? null);
        if (found && !memberId) {
          memberId = found.id;
          text = text.replace(whole, ' ');
        }
      }
      return this.dropByUser({ ...input, parse: false, text: text.replace(/\s+/g, ' ').trim(), projectId, memberId });
    }
    const target = typeof input['memberId'] === 'string' && input['memberId'] !== '' ? this.#options.member(input['memberId']) : undefined;
    if (input['memberId'] && !target) throw notFound('member_not_found', 'No such member.');
    const projectId = target?.project_id ?? (typeof input['projectId'] === 'string' && input['projectId'] !== '' ? input['projectId'] : null);
    if (projectId !== null && !this.#options.projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
    let remindAt: string | null = null;
    if (input['remindAt'] !== undefined && input['remindAt'] !== null && input['remindAt'] !== '') {
      const time = typeof input['remindAt'] === 'string' ? Date.parse(input['remindAt']) : Number.NaN;
      if (Number.isNaN(time)) throw unprocessable('invalid_remind_at', 'remindAt must be a time.');
      remindAt = new Date(time).toISOString();
    }
    return this.#insert(input['text'], { projectId, targetMemberId: target?.id ?? null, source: 'boss', sourceName: '', remindAt });
  }

  /**
   * A note sent from a paired phone: source 'phone', named after the phone (outside text: shown as plain text only).
   * Nobody is woken; it waits in the drawer like any note.
   */
  dropFromPhone(text: string, phoneName: string): DrawerNote {
    if ([...text.trim()].length > TEXT_LIMIT) throw unprocessable('note_too_long', `A note is at most ${TEXT_LIMIT} characters.`);
    return this.#insert(text, { projectId: null, targetMemberId: null, source: 'phone', sourceName: phoneName, remindAt: null });
  }

  /**
   * Changes a note's text, project, member or reminder: the four fields a phone note has on this computer. Checked as
   * when the user writes a note: a member brings their project; a project that is not the member's clears the member.
   */
  rewrite(noteId: string, fields: { text?: string; projectId?: string | null; memberId?: string | null; remindAt?: string | null }): DrawerNote {
    const row = this.#require(noteId);
    let text = row.text;
    if (fields.text !== undefined) {
      text = fields.text.trim();
      if (text === '') throw unprocessable('empty_note', 'A note needs some text.');
      if ([...text].length > TEXT_LIMIT) throw unprocessable('note_too_long', `A note is at most ${TEXT_LIMIT} characters.`);
    }
    let projectId = row.project_id;
    let targetId = row.target_member_id;
    if (fields.projectId !== undefined) {
      if (fields.projectId !== null && !this.#options.projectExists(fields.projectId)) throw notFound('project_not_found', 'No such project.');
      projectId = fields.projectId;
      if (targetId !== null && this.#options.member(targetId)?.project_id !== projectId) targetId = null;
    }
    if (fields.memberId !== undefined) {
      if (fields.memberId === null) targetId = null;
      else {
        const target = this.#options.member(fields.memberId);
        if (!target) throw notFound('member_not_found', 'No such member.');
        targetId = target.id;
        projectId = target.project_id;
      }
    }
    let remindAt = row.remind_at;
    if (fields.remindAt !== undefined) {
      const time = fields.remindAt === null ? null : Date.parse(fields.remindAt);
      if (time !== null && Number.isNaN(time)) throw unprocessable('invalid_remind_at', 'remindAt must be a time.');
      remindAt = time === null ? null : new Date(time).toISOString();
    }
    // A new reminder time is announced again when it comes.
    const reminded = remindAt === row.remind_at ? row.reminded_at : null;
    this.#db
      .prepare('UPDATE drawer_notes SET text = ?, project_id = ?, target_member_id = ?, remind_at = ?, reminded_at = ? WHERE id = ?')
      .run(text, projectId, targetId, remindAt, reminded, row.id);
    this.#changed();
    return this.get(noteId);
  }

  /** "Keep for later": the two-week reminder counts from now again. */
  keep(noteId: string): DrawerNote {
    const row = this.#require(noteId);
    this.#db.prepare('UPDATE drawer_notes SET kept_at = ? WHERE id = ?').run(this.#now(), row.id);
    this.#changed();
    return this.get(noteId);
  }

  toss(noteId: string): void {
    const row = this.#require(noteId);
    this.#db.prepare('UPDATE drawer_notes SET tossed_at = ? WHERE id = ?').run(this.#now(), row.id);
    this.#changed();
  }

  /** 「放進工作看板」: out of the drawer, and a card there. The note stays in the records, so a chapter's link still goes by it. */
  toBoard(noteId: string): void {
    if (this.#require(noteId).quest_id !== null) throw conflict('already_given', 'This note has already become a quest.');
    this.toss(noteId);
  }

  /** The card a note was put on the board as was handed out: what came from the note is that quest. */
  cardBecame(noteId: string, questId: string): void {
    this.#db.prepare('UPDATE drawer_notes SET quest_id = ? WHERE id = ?').run(questId, noteId);
  }

  /** Marks a note as having become a quest. The note stays as a record that points to it. */
  becameQuest(noteId: string, questId: string): DrawerNote {
    const row = this.#require(noteId);
    if (row.quest_id !== null) throw conflict('already_given', 'This note has already become a quest.');
    this.#db.prepare('UPDATE drawer_notes SET quest_id = ? WHERE id = ?').run(questId, row.id);
    this.#changed();
    return this.get(noteId);
  }

  /** Notes whose reminder time has come and that were not announced yet; they are marked as announced. */
  takeDueReminders(): DrawerNote[] {
    const now = this.#now();
    const rows = this.#db
      .prepare('SELECT * FROM drawer_notes WHERE tossed_at IS NULL AND quest_id IS NULL AND remind_at IS NOT NULL AND remind_at <= ? AND reminded_at IS NULL ORDER BY sequence')
      .all(now) as unknown as NoteRow[];
    for (const row of rows) this.#db.prepare('UPDATE drawer_notes SET reminded_at = ? WHERE id = ?').run(now, row.id);
    return rows.map((row) => this.#present(row));
  }

  /** For tests and the development panel: pretend a note was written (or last kept) at another time. */
  backdate(noteId: string, createdAt: unknown): DrawerNote {
    const row = this.#require(noteId);
    const time = typeof createdAt === 'string' ? Date.parse(createdAt) : Number.NaN;
    if (Number.isNaN(time)) throw unprocessable('invalid_time', 'createdAt must be a time.');
    const iso = new Date(time).toISOString();
    this.#db.prepare('UPDATE drawer_notes SET created_at = ?, kept_at = ? WHERE id = ?').run(iso, iso, row.id);
    this.#changed();
    return this.get(noteId);
  }
}
