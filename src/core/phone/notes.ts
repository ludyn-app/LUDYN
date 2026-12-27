import type { DatabaseSync } from 'node:sqlite';
import type { DrawerNote } from '../../shared/api-types.ts';
import {
  phoneNoteProblem,
  type PhoneInboxNote,
  type PhoneNoteKeep,
  type PhoneNoteStatus,
  type PhoneNoteWrite,
} from '../../shared/phone.ts';
import { badRequest, conflict, notFound, unprocessable, ApiError } from '../errors.ts';
import type { Drawer } from '../teamwork/drawer.ts';

// Notes written on a phone. They land in the drawer: a drawer_notes row with source 'phone', named after the phone,
// that waits like any note until the user hands it on. This module keeps the phone side of each one
// (phone_drawer_notes): which phone sent it and under which id, and a revision per field. The phone may only change the
// text; the computer may change the text, the project, who it is for and the reminder. When both changed the text, the
// phone's text is kept beside the computer's until someone chooses, on the phone or here; "both" keeps the phone's on
// the note and puts the computer's on a new card with the same labels.
//
// What the phone reads back: only its own notes, labels by name only, and once the computer has handed a note on (made
// it work for a member, or put it away) nothing but "arrived". A phone that is removed reads nothing at all (its
// letters no longer open, src/core/phone/pairing.ts); its notes stay in the drawer.

interface MetaRow {
  note_id: string;
  device_id: string;
  phone_note_id: string;
  written_at: string;
  arrived_at: string;
  text_rev: number;
  project_rev: number;
  target_rev: number;
  remind_rev: number;
  phone_text: string | null;
  conflict_at: string | null;
  forgotten_at: string | null;
  late_text: string | null;
  late_at: string | null;
}

interface DrawerRow {
  id: string;
  text: string;
  project_id: string | null;
  target_member_id: string | null;
  remind_at: string | null;
  quest_id: string | null;
  tossed_at: string | null;
}

export interface PhoneNotesDeps {
  drawer: Drawer;
  /** The Ideas page, for 「放到點子頁…」: a phone note becomes a scrap in a pile. */
  bench?: { createScrap(projectId: string, input: Record<string, unknown>, author?: { kind: string; id: string }, origin?: { kind: string; ref: string }): string };
  /** The phone's name as kept (outside text, possibly empty). */
  deviceName(deviceId: string): string;
  clock?: () => number;
  changed?: (noteId: string) => void;
}

/** A desk-side change: each field with the revision the window last saw. */
type DeskEdit = Partial<Record<'text' | 'projectId' | 'memberId' | 'remindAt', { value: unknown; base: unknown }>>;

/** How much of a list goes in one answer letter (a letter is at most 64 KiB, src/shared/phone.ts). */
const LIST_BYTES = 40_000;

const REV_OF = { text: 'text_rev', projectId: 'project_rev', memberId: 'target_rev', remindAt: 'remind_rev' } as const;

export class PhoneNotes {
  readonly #db: DatabaseSync;
  readonly #deps: PhoneNotesDeps;
  readonly #clock: () => number;

  constructor(db: DatabaseSync, deps: PhoneNotesDeps) {
    this.#db = db;
    this.#deps = deps;
    this.#clock = deps.clock ?? Date.now;
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  #mine(deviceId: string, phoneNoteId: string): MetaRow | undefined {
    return this.#db.prepare('SELECT * FROM phone_drawer_notes WHERE device_id = ? AND phone_note_id = ?').get(deviceId, phoneNoteId) as MetaRow | undefined;
  }

  #meta(noteId: string): MetaRow {
    const row = this.#db.prepare('SELECT * FROM phone_drawer_notes WHERE note_id = ?').get(noteId) as MetaRow | undefined;
    if (!row) throw notFound('note_not_found', 'No such phone note.');
    return row;
  }

  #drawerRow(noteId: string): DrawerRow {
    return this.#db.prepare('SELECT id, text, project_id, target_member_id, remind_at, quest_id, tossed_at FROM drawer_notes WHERE id = ?').get(noteId) as unknown as DrawerRow;
  }

  #name(table: 'projects' | 'members', id: string | null): string | null {
    if (id === null) return null;
    return (this.#db.prepare(`SELECT name FROM ${table} WHERE id = ?`).get(id) as { name: string } | undefined)?.name ?? null;
  }

  /** What the phone may see of one of its notes. */
  #status(meta: MetaRow): PhoneNoteStatus {
    const note = this.#drawerRow(meta.note_id);
    if (note.quest_id !== null || note.tossed_at !== null) return { id: meta.phone_note_id, stamp: 'arrived', ...(meta.late_text !== null ? { notSent: true as const } : {}) };
    return {
      id: meta.phone_note_id,
      stamp: 'arrived',
      textRev: meta.text_rev,
      tags: { project: this.#name('projects', note.project_id), to: this.#name('members', note.target_member_id), remindAt: note.remind_at },
      conflict: meta.phone_text === null ? null : { deskText: note.text, deskRev: meta.text_rev },
    };
  }

  #handedOn(meta: MetaRow): boolean {
    const note = this.#drawerRow(meta.note_id);
    return note.quest_id !== null || note.tossed_at !== null;
  }

  #touched(noteId: string): void {
    this.#deps.changed?.(noteId);
  }

  // ── The phone's calls (PHONE_ROUTES) ─────────────────────────────────────────────────────────────────────────────

  /** POST /phone/notes: a new note, or the phone's changed text, based on the computer's text revision `base`. */
  write(deviceId: string, input: Record<string, unknown>): PhoneNoteStatus {
    const problem = phoneNoteProblem(input);
    if (problem === 'invalid_note') throw badRequest('invalid_note', 'A note needs an id, its text, when it was written and the revision it is based on.');
    if (problem === 'empty_note') throw unprocessable('empty_note', 'A note needs some text.');
    if (problem === 'note_too_long') throw unprocessable('note_too_long', 'A note is too long.');
    const write = input as unknown as PhoneNoteWrite;
    const text = write.text.trim();
    const meta = this.#mine(deviceId, write.id);
    if (!meta) {
      // A note this computer has not seen (or no longer has: its database was set up again) arrives as a new one.
      const note = this.#deps.drawer.dropFromPhone(text, this.#deps.deviceName(deviceId));
      this.#db
        .prepare('INSERT INTO phone_drawer_notes (note_id, device_id, phone_note_id, written_at, arrived_at) VALUES (?, ?, ?, ?, ?)')
        .run(note.id, deviceId, write.id, new Date(Date.parse(write.writtenAt)).toISOString(), this.#now());
      this.#touched(note.id);
      return this.#status(this.#mine(deviceId, write.id)!);
    }
    if (meta.forgotten_at !== null) throw new ApiError(410, 'note_forgotten', 'This note was taken off the phone.');
    // Handed on: the note stays as it was handed on. A different text from the phone is kept beside it, and the phone
    // learns that this change did not get there; nothing more about what became of the note.
    if (this.#handedOn(meta)) {
      if (text !== this.#drawerRow(meta.note_id).text && text !== meta.late_text) {
        this.#db.prepare('UPDATE phone_drawer_notes SET late_text = ?, late_at = ? WHERE note_id = ?').run(text, this.#now(), meta.note_id);
        this.#touched(meta.note_id);
      }
      return this.#status(this.#meta(meta.note_id));
    }
    if (write.base > meta.text_rev) throw badRequest('invalid_base', 'The note is based on a revision this computer never gave.');
    const deskText = this.#drawerRow(meta.note_id).text;
    if (text === deskText) {
      // The same text on both sides: nothing to choose any more.
      this.#db.prepare('UPDATE phone_drawer_notes SET phone_text = NULL, conflict_at = NULL WHERE note_id = ?').run(meta.note_id);
    } else if (write.base === meta.text_rev && meta.phone_text === null) {
      this.#deps.drawer.rewrite(meta.note_id, { text });
      this.#db.prepare('UPDATE phone_drawer_notes SET text_rev = text_rev + 1 WHERE note_id = ?').run(meta.note_id);
    } else {
      // The computer changed the text since the phone's base (or a clash is open already): keep both until one is chosen.
      this.#db.prepare('UPDATE phone_drawer_notes SET phone_text = ?, conflict_at = COALESCE(conflict_at, ?) WHERE note_id = ?').run(text, this.#now(), meta.note_id);
    }
    this.#touched(meta.note_id);
    return this.#status(this.#meta(meta.note_id));
  }

  /** POST /phone/notes/keep: the phone chooses in a clash. */
  keepFromPhone(deviceId: string, input: Record<string, unknown>): PhoneNoteStatus {
    const choice = input as Partial<PhoneNoteKeep>;
    if (typeof choice.id !== 'string' || !['phone', 'desk', 'both'].includes(choice.keep as string)) throw badRequest('invalid_keep', 'Say which note and keep: phone, desk or both.');
    const meta = this.#mine(deviceId, choice.id);
    if (!meta || meta.forgotten_at !== null) throw notFound('note_not_found', 'No such note from this phone.');
    if (this.#handedOn(meta)) return this.#status(meta);
    this.#settle(meta, choice.keep!);
    return this.#status(this.#meta(meta.note_id));
  }

  /** POST /phone/notes/forget: the phone took these off its own list; the notes stay here. */
  forget(deviceId: string, input: Record<string, unknown>): { forgotten: number } {
    const ids = input['ids'];
    if (!Array.isArray(ids) || ids.length > 500 || ids.some((id) => typeof id !== 'string')) throw badRequest('invalid_ids', 'ids must be a list of note ids.');
    let forgotten = 0;
    for (const id of ids as string[]) {
      forgotten += Number(this.#db.prepare('UPDATE phone_drawer_notes SET forgotten_at = ? WHERE device_id = ? AND phone_note_id = ? AND forgotten_at IS NULL').run(this.#now(), deviceId, id).changes);
    }
    return { forgotten };
  }

  /**
   * GET /phone/notes: this phone's notes (or only the ones named), oldest first. The answer must fit in one letter
   * (64 KiB, with the computer's text of every clash in it): it stops at about 40 KB and says `more`; the phone then
   * asks for the rest by id.
   */
  listFor(deviceId: string, ids: string[] | null): { notes: PhoneNoteStatus[]; more: boolean } {
    const rows = this.#db.prepare('SELECT * FROM phone_drawer_notes WHERE device_id = ? AND forgotten_at IS NULL ORDER BY arrived_at, rowid').all(deviceId) as unknown as MetaRow[];
    const wanted = ids === null ? null : new Set(ids);
    const notes: PhoneNoteStatus[] = [];
    let bytes = 0;
    for (const row of rows) {
      if (wanted !== null && !wanted.has(row.phone_note_id)) continue;
      // The whole list leaves out notes already handed on (given to a member, put on the Ideas page, tossed): nothing
      // is left to do with them on the phone. Asked for by id, such a note still answers "arrived".
      if (wanted === null && this.#handedOn(row)) continue;
      const status = this.#status(row);
      bytes += Buffer.byteLength(JSON.stringify(status));
      if (bytes > LIST_BYTES && notes.length > 0) return { notes, more: true };
      notes.push(status);
    }
    return { notes, more: false };
  }

  // ── The window's side ────────────────────────────────────────────────────────────────────────────────────────────

  #inboxItem(meta: MetaRow): PhoneInboxNote {
    return {
      noteId: meta.note_id,
      deviceId: meta.device_id,
      phoneNoteId: meta.phone_note_id,
      revs: { text: meta.text_rev, project: meta.project_rev, to: meta.target_rev, remind: meta.remind_rev },
      conflict: meta.phone_text === null ? null : { phoneText: meta.phone_text, raisedAt: meta.conflict_at! },
      forgottenOnPhone: meta.forgotten_at !== null,
      lateEdit: meta.late_text === null ? null : { text: meta.late_text, at: meta.late_at! },
      writtenAt: meta.written_at,
      arrivedAt: meta.arrived_at,
    };
  }

  /** The phone side of the phone notes still in the drawer (the notes themselves: GET /drawer). */
  inbox(): PhoneInboxNote[] {
    const rows = this.#db
      .prepare('SELECT m.* FROM phone_drawer_notes m JOIN drawer_notes d ON d.id = m.note_id WHERE d.tossed_at IS NULL ORDER BY m.arrived_at, m.rowid')
      .all() as unknown as MetaRow[];
    return rows.map((row) => this.#inboxItem(row));
  }

  /** The window changes a phone note's text, project, member or reminder; each field names the revision it saw. */
  deskEdit(noteId: string, input: Record<string, unknown>): PhoneInboxNote {
    const meta = this.#meta(noteId);
    if (this.#handedOn(meta)) throw conflict('already_handed_on', 'This note has already left the drawer.');
    const edit = input as DeskEdit;
    const fields: Parameters<Drawer['rewrite']>[1] = {};
    for (const key of ['text', 'projectId', 'memberId', 'remindAt'] as const) {
      const change = edit[key];
      if (change === undefined) continue;
      if (typeof change !== 'object' || change === null || !Number.isSafeInteger(change.base)) throw badRequest('invalid_edit', `${key} needs a value and the revision it is based on.`);
      if (change.base !== meta[REV_OF[key]]) throw conflict('note_changed', 'The note changed since it was read; read it again.');
      const value = change.value;
      if (key === 'text' ? typeof value !== 'string' : value !== null && typeof value !== 'string') throw badRequest('invalid_edit', `${key} has the wrong kind of value.`);
      (fields as Record<string, unknown>)[key] = value;
    }
    const before = this.#drawerRow(noteId);
    const after = this.#deps.drawer.rewrite(noteId, fields);
    this.#bump(noteId, before, after);
    this.#touched(noteId);
    return this.#inboxItem(this.#meta(noteId));
  }

  /**
   * 「放到點子頁…」: the note's text becomes a scrap in a pile of a project, and the note leaves the drawer. For the phone
   * that is handed on, like being given: it then sees only "arrived". A note in a clash is chosen first; a note already
   * handed on cannot be put anywhere.
   */
  toBench(noteId: string, input: Record<string, unknown>): { scrapId: string; projectId: string } {
    const meta = this.#meta(noteId);
    const projectId = input['projectId'];
    const pileId = input['pileId'];
    const textRev = input['textRev'];
    if (typeof projectId !== 'string' || typeof pileId !== 'string' || !Number.isSafeInteger(textRev)) throw badRequest('invalid_place', 'Say which project and which pile, and the text revision on the screen.');
    if (this.#handedOn(meta)) throw conflict('already_handed_on', 'This note has already left the drawer.');
    if (meta.phone_text !== null) throw conflict('note_in_clash', 'Choose which text to keep first.');
    // The text on the screen is the text put on the page: changed since (on the phone, say), refused.
    if (textRev !== meta.text_rev) throw conflict('note_changed', 'The note changed since it was read; read it again.');
    if (!this.#deps.bench) throw new ApiError(409, 'no_bench', 'The Ideas page is not available.');
    const text = this.#drawerRow(noteId).text;
    // The scrap and the note leaving the drawer are one change: both, or neither. The scrap's origin is the drawer,
    // not the phone: the Ideas page has no 「手機」 source of its own.
    this.#db.exec('BEGIN IMMEDIATE');
    let scrapId: string;
    try {
      scrapId = this.#deps.bench.createScrap(projectId, { pileId, body: text }, { kind: 'user', id: '' }, { kind: 'drawer', ref: noteId });
      this.#deps.drawer.toss(noteId);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    this.#touched(noteId);
    return { scrapId, projectId };
  }

  /** The window chooses in a clash. */
  deskKeep(noteId: string, input: Record<string, unknown>): PhoneInboxNote {
    const keep = input['keep'];
    if (keep !== 'phone' && keep !== 'desk' && keep !== 'both') throw badRequest('invalid_keep', 'keep must be phone, desk or both.');
    this.#settle(this.#meta(noteId), keep);
    return this.#inboxItem(this.#meta(noteId));
  }

  #bump(noteId: string, before: DrawerRow, after: DrawerNote): void {
    const changed = (a: unknown, b: unknown) => (a === b ? 0 : 1);
    this.#db
      .prepare('UPDATE phone_drawer_notes SET text_rev = text_rev + ?, project_rev = project_rev + ?, target_rev = target_rev + ?, remind_rev = remind_rev + ? WHERE note_id = ?')
      .run(changed(before.text, after.text), changed(before.project_id, after.projectId), changed(before.target_member_id, after.targetMemberId), changed(before.remind_at, after.remindAt), noteId);
  }

  /**
   * Ends a clash. 'phone': the note takes the phone's text. 'desk': it keeps this computer's. 'both': the note takes
   * the phone's text and a new card gets this computer's, with the same project, member and reminder.
   */
  #settle(meta: MetaRow, keep: 'phone' | 'desk' | 'both'): void {
    if (meta.phone_text === null) throw conflict('no_conflict', 'Both sides have the same text; there is nothing to choose.');
    const note = this.#drawerRow(meta.note_id);
    if (keep === 'both') {
      this.#deps.drawer.dropByUser({ text: note.text, projectId: note.project_id, memberId: note.target_member_id, remindAt: note.remind_at });
    }
    if (keep !== 'desk') {
      const before = note;
      const after = this.#deps.drawer.rewrite(meta.note_id, { text: meta.phone_text });
      this.#bump(meta.note_id, before, after);
    }
    this.#db.prepare('UPDATE phone_drawer_notes SET phone_text = NULL, conflict_at = NULL WHERE note_id = ?').run(meta.note_id);
    this.#touched(meta.note_id);
  }
}
