// The notes on this phone and what still has to reach the computer (docs/api/phone.md
// section 2). Plain SQL over a small interface, so the Node tests run this very code on node:sqlite;
// src/store.ts opens it on the phone with expo-sqlite.
//
// How a note reaches the computer once, whatever happens:
// - A note's id never changes, and the computer keeps one card per phone and note id (src/core/phone/notes.ts write).
//   Sending the same write again therefore changes nothing there.
// - What is sent is written down first: one outbox row per note at most, its words fixed once it was tried. The row
//   goes only when the computer's answer has been applied, in the same transaction. The app may stop at any point: the
//   row is still there, and the same write goes out again.
// - A note edited while its write is out is sent again after the answer, based on the revision that answer gave, so the
//   phone never clashes with itself.

import { phoneNoteProblem, type PhoneNoteKeep, type PhoneNoteStatus, type PhoneNoteTags, type PhoneNoteWrite } from '../../src/shared/phone.ts';
import type { Note } from './notes.ts';

export type SqlValue = string | number | null;

/** What both expo-sqlite and node:sqlite can do, synchronously: a call has been written when it returns. */
export interface Sql {
  exec(sql: string): void;
  run(sql: string, params?: SqlValue[]): void;
  all<T>(sql: string, params?: SqlValue[]): T[];
  /** All of it or nothing. */
  tx(work: () => void): void;
}

/**
 * Where a note is, as its stamp says: only here (never to be sent, or not paired), still on the phone, in the mailbox,
 * on the computer, changed on both sides, or sent before the pairing ended without word that it arrived ('lost').
 */
export type Stamp = 'solo' | 'phone' | 'box' | 'pc' | 'clash' | 'lost';

/** The computer a pairing is with: its static public key (Base64url, not a secret) and its name as it gave it. */
export interface Desk {
  key: string;
  name: string;
}

/**
 * What can be done to take a note off the phone:
 * - delete: it never left, so it is gone everywhere (with the undo bar);
 * - remove: it is on the computer with these very words, which keeps it;
 * - null: not now. It may or may not be at the computer (on its way, unanswered, or changed since), so neither would be
 *   true.
 */
export type TakeOff = 'delete' | 'remove' | null;

export interface Clash {
  deskText: string;
  deskRev: number;
}

/** A note as the screens show it. */
export interface NoteView extends Note {
  stamp: Stamp;
  /** The computer's labels, by name (read only on the phone). */
  tags: PhoneNoteTags | null;
  conflict: Clash | null;
  /** The computer had handed the note on before the last change came: that change did not get there. */
  notSent: boolean;
  /** It may be at the computer (or on its way). */
  sent: boolean;
  takeOff: TakeOff;
  /** On another computer than the one paired now: that one's name ('' when it gave none). Null otherwise. */
  elsewhere: string | null;
  /** It belongs to the pairing there is: a change is sent again (ph.edit.sent). */
  follows: boolean;
}

export type OutKind = 'write' | 'keep' | 'forget' | 'list';

export interface OutRow {
  seq: number;
  kind: OutKind;
  /** '' for a list. */
  noteId: string;
  ask: string;
  body: Record<string, unknown>;
  /** It was put in the mailbox before, or may have been: it may have arrived. */
  tried: boolean;
}

/** What an answer asks of the sender: carry on, the versions do not fit (426), or try again later (the computer failed). */
export type Outcome = 'ok' | 'version' | 'later';

/** The home screen's notice: the computer ended the pairing, or it could not be told that this phone did. */
export type Notice = 'removed' | 'untold';

/** Letters waiting for the computer at one time: well under what a box holds (500, docs/api/phone.md section 5). */
export const OUT_AT_ONCE = 50;
/** A letter whose answer did not come is not sent again before this, even when the computer has been there since. */
export const ANSWER_MS = 60_000;
/** The mailbox drops letters after 30 days: sent again a day before. */
export const MAIL_KEPT_MS = 29 * 24 * 60 * 60_000;
/** How many ids one list ask names (its path stays short); the rest follow in the next. */
export const LIST_IDS = 100;

interface NoteRow {
  id: string;
  text: string;
  written_at: string;
  edited_at: string;
  base: number;
  from_app: string | null;
  place: 'solo' | 'send' | 'left';
  ack_text: string | null;
  tags: string | null;
  conflict: string | null;
  not_sent: number;
  refused_text: string | null;
  removing: number;
  left_as: 'pc' | 'lost' | null;
  desk_key: string | null;
  desk_name: string | null;
}

interface OutboxRow {
  seq: number;
  kind: OutKind;
  note_id: string;
  ask: string;
  body: string;
  tried: number;
  mailed_at: string | null;
}

const SCHEMA = 2;

/**
 * place: solo = stays here; send = belongs to the pairing; left = reached a computer (or its mailbox) before the pairing
 * ended, which desk_key and desk_name say.
 */
const VERSION_2 = `
  ALTER TABLE notes ADD COLUMN place TEXT NOT NULL DEFAULT 'solo';
  ALTER TABLE notes ADD COLUMN ack_text TEXT;
  ALTER TABLE notes ADD COLUMN tags TEXT;
  ALTER TABLE notes ADD COLUMN conflict TEXT;
  ALTER TABLE notes ADD COLUMN not_sent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE notes ADD COLUMN refused_text TEXT;
  ALTER TABLE notes ADD COLUMN removing INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE notes ADD COLUMN left_as TEXT;
  ALTER TABLE notes ADD COLUMN desk_key TEXT;
  ALTER TABLE notes ADD COLUMN desk_name TEXT;
  CREATE TABLE outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    note_id TEXT NOT NULL UNIQUE,
    ask TEXT NOT NULL UNIQUE,
    body TEXT NOT NULL,
    tried INTEGER NOT NULL DEFAULT 0,
    mailed_at TEXT
  );
  CREATE TABLE sync (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
`;

const toNote = (row: NoteRow): Note => ({ id: row.id, text: row.text, writtenAt: row.written_at, editedAt: row.edited_at, base: row.base, fromApp: row.from_app });

function parsed<T>(json: string | null): T | null {
  return json === null ? null : (JSON.parse(json) as T);
}

/** The stamp of a note, from its row and what is out for it. */
function stampOf(row: NoteRow, out: OutboxRow | undefined): Stamp {
  if (row.place === 'solo') return 'solo';
  if (row.place === 'left') return row.left_as ?? 'lost';
  if (row.conflict !== null && out?.kind !== 'keep') return 'clash';
  if (out) {
    // Edited since: the newest words are still on the phone, whatever is in the mailbox.
    const words = out.kind === 'forget' ? row.text : (JSON.parse(out.body) as { text: string }).text;
    return out.mailed_at !== null && words === row.text ? 'box' : 'phone';
  }
  return row.ack_text === row.text ? 'pc' : 'phone';
}

/**
 * What a note is once the pairing has ended: on the computer with these very words ('pc'); or sent with no answer yet,
 * when the phone left by itself ('lost': it may have arrived, so it is not offered again as only on this phone, and the
 * user can make it so knowing the computer may then have it twice). After the computer removed the phone, what still
 * waits in the mailbox is dropped there, so such a note is only on this phone. Null: these words are only here.
 */
function leftAs(row: NoteRow, out: OutboxRow | undefined, byPhone: boolean): 'pc' | 'lost' | null {
  if (row.ack_text === row.text) return 'pc';
  if (!byPhone) return null;
  const stamp = stampOf(row, out);
  return stamp === 'box' || (stamp === 'phone' && out?.tried === 1) ? 'lost' : null;
}

/** An answer's note status, checked: the computer's words are used only in the shape docs/api/phone.md gives. */
function readStatus(value: unknown): PhoneNoteStatus | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  if (typeof s['id'] !== 'string') return null;
  const status: PhoneNoteStatus = { id: s['id'], stamp: 'arrived' };
  if (s['notSent'] === true) status.notSent = true;
  if (typeof s['textRev'] === 'number') status.textRev = s['textRev'];
  const tags = s['tags'] as Record<string, unknown> | undefined;
  if (tags && typeof tags === 'object') {
    const name = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
    status.tags = { project: name(tags['project']), to: name(tags['to']), remindAt: name(tags['remindAt']) };
  }
  const clash = s['conflict'] as Record<string, unknown> | null | undefined;
  if (clash && typeof clash['deskText'] === 'string' && typeof clash['deskRev'] === 'number') status.conflict = { deskText: clash['deskText'], deskRev: clash['deskRev'] };
  return status;
}

const errorCode = (body: unknown): string => {
  const b = body as { code?: unknown; error?: { code?: unknown } } | null | undefined;
  const code = b?.code ?? b?.error?.code;
  return typeof code === 'string' ? code : '';
};

export class NotesDb {
  readonly #sql: Sql;
  /** Notes that must not go out right now: in the undo bar, or open in the share sheet. Not kept: a closed app holds nothing. */
  readonly #held = new Set<string>();

  constructor(sql: Sql) {
    this.#sql = sql;
    const version = sql.all<{ user_version: number }>('PRAGMA user_version')[0]?.user_version ?? 0;
    if (version < SCHEMA) {
      sql.tx(() => {
        if (version < 1) {
          sql.exec(`CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY NOT NULL,
            text TEXT NOT NULL,
            written_at TEXT NOT NULL,
            edited_at TEXT NOT NULL,
            base INTEGER NOT NULL DEFAULT 0,
            from_app TEXT
          );`);
        }
        sql.exec(VERSION_2);
        sql.exec(`PRAGMA user_version = ${SCHEMA}`);
      });
    }
  }

  // ── The notebook ────────────────────────────────────────────────────────────────────────────────────────────────

  all(): NoteView[] {
    const out = new Map(this.#sql.all<OutboxRow>('SELECT * FROM outbox').map((row) => [row.note_id, row]));
    const desk = this.#kept('desk_key');
    return this.#sql.all<NoteRow>('SELECT * FROM notes WHERE removing = 0 ORDER BY written_at DESC, id DESC').map((row) => this.#view(row, out.get(row.id), desk));
  }

  get(id: string): NoteView | null {
    const row = this.#note(id);
    return row && row.removing === 0 ? this.#view(row, this.#out(id), this.#kept('desk_key')) : null;
  }

  /** Keeps a new note; refuses one the computer would refuse (empty, too long, a bad id or time). `send`: paired. */
  add(note: Note, send: boolean): void {
    const problem = phoneNoteProblem(note);
    if (problem) throw new Error(problem);
    this.#sql.run('INSERT INTO notes (id, text, written_at, edited_at, base, from_app, place) VALUES (?, ?, ?, ?, ?, ?, ?)', [note.id, note.text, note.writtenAt, note.editedAt, note.base, note.fromApp, send ? 'send' : 'solo']);
  }

  /**
   * Changes a note's text (「存」 on the edit sheet). A note from an ended pairing becomes a new one for whoever is paired now (or stays
   * here, when nobody is): the computer it went to cannot be told of the change.
   */
  edit(id: string, text: string, editedAt: string): NoteView | null {
    const row = this.#note(id);
    if (!row || row.removing === 1) return null;
    const problem = phoneNoteProblem({ ...toNote(row), text, editedAt });
    if (problem) throw new Error(problem);
    this.#sql.tx(() => {
      this.#sql.run('UPDATE notes SET text = ?, edited_at = ? WHERE id = ?', [text, editedAt, id]);
      // A new note for the computer paired now: the one it reached keeps its own copy, and its revisions mean nothing here.
      if (row.place === 'left' && text !== row.text) this.#sql.run('UPDATE notes SET place = ?, left_as = NULL, ack_text = NULL, base = 0, desk_key = NULL, desk_name = NULL WHERE id = ?', [this.device() ? 'send' : 'solo', id]);
    });
    return this.get(id);
  }

  /**
   * Takes a note off the phone. One that never left is deleted. One that may be at the computer stays there: it is
   * hidden here at once, and deleted once the computer knows (any change still on the phone goes first).
   */
  remove(id: string): TakeOff {
    this.#held.delete(id);
    const row = this.#note(id);
    if (!row || row.removing === 1) return null;
    const how = this.#view(row, this.#out(id)).takeOff;
    // On this computer: hidden here at once, deleted once it knows. Anywhere else there is nobody to tell.
    if (how === 'remove' && row.place === 'send') this.#sql.run('UPDATE notes SET removing = 1 WHERE id = ?', [id]);
    else if (how !== null) this.#delete(id);
    return how;
  }

  /**
   * 「變回只在這支手機」 for a note sent before the pairing ended with no word that it arrived: from now on it is only
   * here, and goes to a computer again only when the user sends it (the computer may then have it twice).
   */
  makeSolo(id: string): void {
    const row = this.#note(id);
    if (!row || row.place !== 'left' || row.left_as !== 'lost') return;
    this.#sql.tx(() => {
      this.#sql.run("UPDATE notes SET place = 'solo', left_as = NULL, ack_text = NULL, base = 0, desk_key = NULL, desk_name = NULL WHERE id = ?", [id]);
      // Paired: the list asks again whether the notes only on this phone go to the computer.
      if (this.device() !== null) this.#keep('carry', '1');
    });
  }

  /** Nothing about this note goes out while it is held. */
  hold(id: string): void {
    this.#held.add(id);
  }

  release(id: string): void {
    this.#held.delete(id);
  }

  // ── The pairing ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** The device id of the pairing the notes belong to; null when there is none. */
  device(): string | null {
    return this.#kept('device');
  }

  /**
   * Brings the notes in line with the link, which is kept elsewhere (src/link/link-store.ts): called when the app opens
   * and whenever the pairing begins or ends, so an app that stopped in between catches up.
   */
  settle(device: string | null, desk: Desk | null = null): void {
    const was = this.device();
    this.#sql.tx(() => {
      if (was === device) {
        // The app stopped before the phone had left: it is still paired. The computer's name may have come since.
        this.#drop('leaving');
        if (device !== null && desk) this.#keep('desk_name', desk.name);
        return;
      }
      if (was !== null) this.#end();
      if (device !== null) {
        this.#keep('device', device);
        this.#keep('carry', '1');
        this.#drop('notice');
        if (desk) {
          this.#keep('desk_key', desk.key);
          this.#keep('desk_name', desk.name);
        }
      }
      this.#drop('leaving');
    });
  }

  /** Written before the phone tells the computer it leaves, so settle() knows who ended the pairing. */
  leaving(): void {
    this.#keep('leaving', '1');
  }

  #end(): void {
    const byPhone = this.#kept('leaving') !== null;
    for (const row of this.#sql.all<NoteRow>("SELECT * FROM notes WHERE place = 'send'")) {
      const left = leftAs(row, this.#out(row.id), byPhone);
      if (row.removing === 1) this.#delete(row.id);
      else if (left) this.#sql.run("UPDATE notes SET place = 'left', left_as = ?, desk_key = ?, desk_name = ?, tags = NULL, conflict = NULL, not_sent = 0, refused_text = NULL WHERE id = ?", [left, this.#kept('desk_key'), this.#kept('desk_name'), row.id]);
      else this.#sql.run("UPDATE notes SET place = 'solo', base = 0, ack_text = NULL, tags = NULL, conflict = NULL, not_sent = 0, refused_text = NULL WHERE id = ?", [row.id]);
    }
    this.#sql.run('DELETE FROM outbox');
    this.#drop('device');
    this.#drop('carry');
    this.#drop('desk_key');
    this.#drop('desk_name');
    if (!byPhone) this.#keep('notice', 'removed');
  }

  /** The computer the notes go to now; null when not paired (or its key is not known yet). */
  desk(): Desk | null {
    const key = this.#kept('desk_key');
    return key === null ? null : { key, name: this.#kept('desk_name') ?? '' };
  }

  /** How many notes the end of the pairing would leave only on this phone. */
  unsent(): number {
    return this.#sql.all<NoteRow>("SELECT * FROM notes WHERE place = 'send' AND removing = 0").filter((row) => leftAs(row, this.#out(row.id), true) === null).length;
  }

  /** How many notes from before the pairing to ask about; 0 once the user answered. */
  carry(): number {
    if (this.#kept('carry') === null) return 0;
    return this.#sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM notes WHERE place = 'solo'")[0]?.n ?? 0;
  }

  /** 「送到電腦」 or 「留著」: either way it is not asked again. */
  answerCarry(send: boolean): void {
    this.#sql.tx(() => {
      if (send) this.#sql.run("UPDATE notes SET place = 'send' WHERE place = 'solo'");
      this.#drop('carry');
    });
  }

  notice(): Notice | null {
    return this.#kept('notice') as Notice | null;
  }

  setNotice(notice: Notice | null): void {
    if (notice === null) this.#drop('notice');
    else this.#keep('notice', notice);
  }

  // ── The outbox ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** Both sides changed it: which text stays. The stamp goes back to the way to the computer until it has answered. */
  keep(id: string, keep: PhoneNoteKeep['keep'], newId: () => string): void {
    const row = this.#note(id);
    if (!row || row.conflict === null || this.#out(id)) return;
    this.#queue('keep', id, newId(), { id, keep, text: row.text });
  }

  /** Asks how the notes stand on the computer (labels, clashes), unless that is being asked already. */
  askHowTheyStand(newId: () => string): void {
    if (this.#out('')) return;
    const known = this.#sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM notes WHERE place = 'send' AND removing = 0 AND ack_text IS NOT NULL")[0]?.n ?? 0;
    if (known > 0) this.#queue('list', '', newId(), {});
  }

  /** Writes down what has to go: changed words, notes taken off the phone. At most one thing out per note. */
  #fill(newId: () => string): void {
    this.#sql.tx(() => {
      for (const row of this.#sql.all<NoteRow>("SELECT * FROM notes WHERE place = 'send' ORDER BY written_at, id")) {
        if (this.#held.has(row.id)) continue;
        const write: PhoneNoteWrite = { id: row.id, text: row.text, writtenAt: row.written_at, base: row.base };
        const out = this.#out(row.id);
        if (out) {
          // Never tried yet: it takes the note's words of now. Once tried it may have arrived, so it stays as it was.
          if (out.kind === 'write' && out.tried === 0) this.#sql.run('UPDATE outbox SET body = ? WHERE seq = ?', [JSON.stringify(write), out.seq]);
          continue;
        }
        const changed = row.text !== row.ack_text && row.text !== row.refused_text && row.conflict === null;
        if (changed) this.#queue('write', row.id, newId(), { ...write });
        else if (row.removing === 1 && row.ack_text === null) this.#delete(row.id);
        else if (row.removing === 1) this.#queue('forget', row.id, newId(), { ids: [row.id] });
      }
    });
  }

  /** The next thing to put in the mailbox, oldest first; null when there is none, or enough is waiting there already. */
  next(newId: () => string): OutRow | null {
    this.#fill(newId);
    if (this.waiting() >= OUT_AT_ONCE) return null;
    for (const row of this.#sql.all<OutboxRow>('SELECT * FROM outbox WHERE mailed_at IS NULL ORDER BY seq')) {
      if (this.#held.has(row.note_id)) continue;
      const { text: _words, ...keep } = JSON.parse(row.body) as Record<string, unknown>;
      const body = row.kind === 'keep' ? keep : (JSON.parse(row.body) as Record<string, unknown>);
      return { seq: row.seq, kind: row.kind, noteId: row.note_id, ask: row.ask, body, tried: row.tried === 1 };
    }
    return null;
  }

  /** Written before the letter leaves: from here on it may have arrived, whatever the phone hears. */
  tried(seq: number): void {
    this.#sql.run('UPDATE outbox SET tried = 1 WHERE seq = ?', [seq]);
  }

  /** The mailbox said no to this try: if it was the first, the note surely did not arrive. */
  notTaken(row: OutRow): void {
    if (!row.tried) this.#sql.run('UPDATE outbox SET tried = 0 WHERE seq = ?', [row.seq]);
  }

  mailed(seq: number, at: number): void {
    this.#sql.run('UPDATE outbox SET mailed_at = ? WHERE seq = ?', [new Date(at).toISOString(), seq]);
  }

  /** Letters in the mailbox whose answer has not come. */
  waiting(): number {
    return this.#sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM outbox WHERE mailed_at IS NOT NULL')[0]?.n ?? 0;
  }

  /**
   * Letters that go out again: the computer has fetched its letters since (`tookAt`, as the mailbox says) and still no
   * answer came, or the mailbox has dropped them by now. Returns how many.
   */
  sendAgain(tookAt: number | null, now: number): number {
    let again = 0;
    for (const row of this.#sql.all<OutboxRow>('SELECT * FROM outbox WHERE mailed_at IS NOT NULL')) {
      const mailed = Date.parse(row.mailed_at!);
      const fetched = tookAt !== null && tookAt > mailed && now - mailed >= ANSWER_MS;
      if (!fetched && now - mailed < MAIL_KEPT_MS) continue;
      this.#sql.run('UPDATE outbox SET mailed_at = NULL WHERE seq = ?', [row.seq]);
      again++;
    }
    return again;
  }

  /** Applies the computer's answer to one ask; an answer nobody waits for (a second one to the same ask) changes nothing. */
  answered(ask: string, status: number, body: unknown, newId: () => string): Outcome {
    const out = this.#sql.all<OutboxRow>('SELECT * FROM outbox WHERE ask = ?', [ask])[0];
    if (!out) return 'ok';
    if (status === 426 || status >= 500 || errorCode(body) === 'not_paired_yet') {
      // Nothing was done with it: it stays to be sent. (not_paired_yet: the computer sends the welcome a moment before it
      // writes its own yes down, so a quick phone can be early.)
      this.#sql.run('UPDATE outbox SET mailed_at = NULL WHERE seq = ?', [out.seq]);
      return status === 426 ? 'version' : 'later';
    }
    this.#sql.tx(() => {
      this.#sql.run('DELETE FROM outbox WHERE seq = ?', [out.seq]);
      if (out.kind === 'list') return this.#listed(out, status, body, newId);
      const note = this.#note(out.note_id);
      if (!note) return;
      if (out.kind === 'forget') this.#delete(note.id);
      else if (out.kind === 'write') this.#written(note, out, status, body);
      else this.#chosen(note, out, status, body);
    });
    return 'ok';
  }

  #written(note: NoteRow, out: OutboxRow, status: number, body: unknown): void {
    const sent = JSON.parse(out.body) as PhoneNoteWrite;
    const answer = status === 200 ? readStatus(body) : null;
    if (answer && answer.id === note.id) {
      this.#sql.run('UPDATE notes SET ack_text = ?, refused_text = NULL, not_sent = ?, tags = ?, conflict = ?, base = ? WHERE id = ?', [
        sent.text,
        answer.notSent ? 1 : 0,
        answer.tags ? JSON.stringify(answer.tags) : null,
        answer.conflict ? JSON.stringify(answer.conflict) : null,
        answer.textRev !== undefined && !answer.conflict ? answer.textRev : note.base,
        note.id,
      ]);
    } else if (errorCode(body) === 'invalid_base' && sent.base !== 0) {
      // The computer does not know that revision (its data is from an older copy): as a first one, it can only agree or ask.
      this.#sql.run('UPDATE notes SET base = 0 WHERE id = ?', [note.id]);
    } else if (errorCode(body) === 'note_forgotten') {
      this.#sql.run('UPDATE notes SET ack_text = ? WHERE id = ?', [sent.text, note.id]);
    } else {
      // Refused as it stands: not sent again until the words change.
      this.#sql.run('UPDATE notes SET refused_text = ? WHERE id = ?', [sent.text, note.id]);
    }
  }

  #chosen(note: NoteRow, out: OutboxRow, status: number, body: unknown): void {
    const { keep, text } = JSON.parse(out.body) as PhoneNoteKeep & { text: string };
    const clash = parsed<Clash>(note.conflict);
    if (!clash) return;
    const answer = status === 200 ? readStatus(body) : null;
    // Edited since the choice: those words are a later change, and stay.
    const words = keep === 'desk' && note.text === text ? clash.deskText : note.text;
    if (answer && answer.id === note.id) {
      const tags = answer.tags ? JSON.stringify(answer.tags) : null;
      // "desk": the phone has the text of deskRev; if the computer has gone on since, a later edit must ask, not overwrite.
      const ack = keep === 'desk' ? clash.deskText : note.ack_text;
      const base = keep === 'desk' ? clash.deskRev : (answer.textRev ?? note.base);
      this.#sql.run('UPDATE notes SET text = ?, ack_text = ?, base = ?, tags = ?, conflict = NULL WHERE id = ?', [words, ack, base, tags, note.id]);
    } else if (errorCode(body) === 'no_conflict') {
      this.#sql.run('UPDATE notes SET text = ?, ack_text = NULL, base = ?, conflict = NULL WHERE id = ?', [words, clash.deskRev, note.id]);
    } else if (errorCode(body) === 'note_not_found') {
      this.#sql.run('UPDATE notes SET text = ?, ack_text = NULL, base = 0, conflict = NULL WHERE id = ?', [words, note.id]);
    }
  }

  #listed(out: OutboxRow, status: number, body: unknown, newId: () => string): void {
    if (status !== 200) return;
    const answer = body as { notes?: unknown; more?: unknown } | null;
    if (!answer || !Array.isArray(answer.notes)) return;
    const asked = (JSON.parse(out.body) as { ids?: string[] }).ids ?? null;
    const statuses = new Map<string, PhoneNoteStatus>();
    for (const value of answer.notes) {
      const one = readStatus(value);
      if (one) statuses.set(one.id, one);
    }
    const missing: string[] = [];
    for (const note of this.#sql.all<NoteRow>("SELECT * FROM notes WHERE place = 'send' AND removing = 0 AND ack_text IS NOT NULL ORDER BY written_at, id")) {
      // Something about this note is out: its own answer, which comes later, says how it stands.
      const place = asked === null ? 0 : asked.indexOf(note.id);
      if (this.#out(note.id) || place < 0) continue;
      const one = statuses.get(note.id);
      if (one) this.#stands(note, one);
      else if (place >= LIST_IDS) missing.push(note.id);
      else if (answer.more === true) missing.push(note.id);
      // The whole list leaves out notes already handed on: nothing more to show or to choose.
      else this.#sql.run('UPDATE notes SET tags = NULL, conflict = NULL WHERE id = ?', [note.id]);
    }
    if (missing.length > 0) this.#queue('list', '', newId(), { ids: missing });
  }

  /** A note as the computer has it now, when nothing is on its way. */
  #stands(note: NoteRow, one: PhoneNoteStatus): void {
    const tags = one.tags ? JSON.stringify(one.tags) : null;
    const clash = parsed<Clash>(note.conflict);
    if (one.conflict) this.#sql.run('UPDATE notes SET tags = ?, conflict = ? WHERE id = ?', [tags, JSON.stringify(one.conflict), note.id]);
    else if (!clash || one.textRev === undefined) this.#sql.run('UPDATE notes SET tags = ?, conflict = NULL WHERE id = ?', [tags, note.id]);
    // Chosen on the computer. The same revision: its own text stayed. Words changed here since the clash are a later
    // change: they stay, and go to the computer on top of that text.
    else if (one.textRev === clash.deskRev) this.#sql.run('UPDATE notes SET text = ?, ack_text = ?, base = ?, tags = ?, conflict = NULL WHERE id = ?', [note.text === note.ack_text ? clash.deskText : note.text, clash.deskText, clash.deskRev, tags, note.id]);
    // Another: most likely the phone's. Sending the phone's text once more settles it: the computer agrees, or asks again.
    else this.#sql.run('UPDATE notes SET ack_text = NULL, base = ?, tags = ?, conflict = NULL WHERE id = ?', [clash.deskRev, tags, note.id]);
  }

  // ── Rows ────────────────────────────────────────────────────────────────────────────────────────────────────────

  #view(row: NoteRow, out: OutboxRow | undefined, desk: string | null = null): NoteView {
    const stamp = stampOf(row, out);
    const sent = row.place === 'left' || (row.place === 'send' && (row.ack_text !== null || out?.tried === 1));
    const pending = out !== undefined && out.kind !== 'list';
    const takeOff: TakeOff = !sent ? 'delete' : stamp === 'pc' && !pending ? 'remove' : null;
    return {
      ...toNote(row),
      stamp,
      takeOff,
      elsewhere: row.place === 'left' && desk !== null && row.desk_key !== null && row.desk_key !== desk ? (row.desk_name ?? '') : null,
      tags: parsed<PhoneNoteTags>(row.tags),
      conflict: out?.kind === 'keep' ? null : parsed<Clash>(row.conflict),
      notSent: row.not_sent === 1,
      sent,
      follows: row.place === 'send',
    };
  }

  #note(id: string): NoteRow | undefined {
    return this.#sql.all<NoteRow>('SELECT * FROM notes WHERE id = ?', [id])[0];
  }

  #out(noteId: string): OutboxRow | undefined {
    return this.#sql.all<OutboxRow>('SELECT * FROM outbox WHERE note_id = ?', [noteId])[0];
  }

  #queue(kind: OutKind, noteId: string, ask: string, body: Record<string, unknown>): void {
    this.#sql.run('INSERT INTO outbox (kind, note_id, ask, body) VALUES (?, ?, ?, ?)', [kind, noteId, ask, JSON.stringify(body)]);
  }

  #delete(id: string): void {
    this.#sql.run('DELETE FROM outbox WHERE note_id = ?', [id]);
    this.#sql.run('DELETE FROM notes WHERE id = ?', [id]);
  }

  #kept(key: string): string | null {
    return this.#sql.all<{ value: string }>('SELECT value FROM sync WHERE key = ?', [key])[0]?.value ?? null;
  }

  #keep(key: string, value: string): void {
    this.#sql.run('INSERT INTO sync (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
  }

  #drop(key: string): void {
    this.#sql.run('DELETE FROM sync WHERE key = ?', [key]);
  }
}
