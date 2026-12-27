// The receiving service's one place: every note waiting, what is left of the fetched ones, and the counts. On Cloudflare
// it is a single Durable Object (cloudflare.ts).
//
// What is kept (the sentences LUDYN shows are checked against this in tests/feedback/):
//   - a note's text, name and picture: until the developer's LUDYN fetched it, or 90 days; then all of it goes;
//   - its number, the day it came, the hash of its receipt code and the version it is done in: one year from that day;
//   - "this one is to go" (only the number): until the developer's LUDYN said it did, one year at most;
//   - no address. For counting, a code is made of it and of random bytes that are new each day; the count is under that
//     code and goes at the end of its hour. The random bytes go with their day's last count.
//
// The note's number is made by the sender before it is sent, so the same note sent again (its answer was lost) is the same
// note here. A number that was deleted is never taken again: a late copy on its way cannot come back.

import { base64, fresh, fromBase64, hashOf, sameText } from '../../mailbox/src/bytes.ts';
import { Refusal } from '../../mailbox/src/refusal.ts';
import type { KeyValueStorage } from '../../mailbox/src/storage.ts';
import type { FeedbackLimits } from './limits.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Storage takes values of up to 2 MB. */
const PIECE = 1024 * 1024;

interface NoteRecord {
  receipt: string;
  /** The day it first came (days since 1970): a year from then the record goes. */
  day: number;
  fixedIn: string | null;
  /**
   * While its content is here: how long it is, in how many pieces, when it came, and a name of its own for this writing,
   * so that the developer's LUDYN can say which one it has fetched.
   */
  content: { size: number; pieces: number; at: number; writing: string } | null;
}
export interface NoteState {
  id: string;
  known: boolean;
  fixedIn: string | null;
}
export interface InboxList {
  notes: Array<{ id: string; writing: string; size: number }>;
  gone: string[];
}

export class Desk {
  readonly #storage: KeyValueStorage;
  readonly #now: () => number;
  readonly #limits: FeedbackLimits;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(storage: KeyValueStorage, now: () => number, limits: FeedbackLimits) {
    this.#storage = storage;
    this.#now = now;
    this.#limits = limits;
  }

  /** One at a time: two at once can neither slip under a limit nor mix their pieces. */
  #alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  // ---- the sender ---------------------------------------------------------------------------------------------------------

  /** Takes a note, or takes it again as it is now. `body` was checked by the handler and comes as base64. */
  put(address: string, id: string, receipt: string, body: string): Promise<void> {
    return this.#alone(async () => {
      const now = this.#now();
      const bytes = fromBase64(body);
      for (const gone of ['gone', 'late']) if (await this.#storage.get(`${gone}:${id}`)) throw new Refusal(410, 'deleted');
      const before = await this.#storage.get<NoteRecord>(`note:${id}`);
      const hash = await hashOf(receipt);
      if (before && !sameText(before.receipt, hash)) throw new Refusal(403, 'wrong_receipt');
      const waiting = (await this.#storage.get<number>('waiting')) ?? 0;
      if (waiting - (before?.content?.size ?? 0) + bytes.length > this.#limits.waitingBytes) throw new Refusal(507, 'full');
      const day = Math.floor(now / DAY);
      const today = (await this.#storage.get<number>(`day:${day}`)) ?? 0;
      if (today >= this.#limits.notesPerDay) throw new Refusal(429, 'too_many', { hold: 'day', until: (day + 1) * DAY });
      await this.#count('note', address, this.#limits.notesPerAddressPerHour);
      await this.#storage.put(`day:${day}`, today + 1);
      await this.#dropContent(id, before);
      const pieces = Math.max(1, Math.ceil(bytes.length / PIECE));
      for (let at = 0; at < pieces; at++) await this.#storage.put(`piece:${id}:${at}`, bytes.slice(at * PIECE, (at + 1) * PIECE));
      await this.#storage.put('waiting', ((await this.#storage.get<number>('waiting')) ?? 0) + bytes.length);
      const record: NoteRecord = { receipt: hash, day: before?.day ?? day, fixedIn: before?.fixedIn ?? null, content: { size: bytes.length, pieces, at: now, writing: fresh(12) } };
      await this.#storage.put(`note:${id}`, record);
      await this.#alarmBy(now + HOUR);
    });
  }

  /** Gone here at once; the developer's LUDYN is told the next time it asks. Also said when nothing is known of it. */
  remove(address: string, id: string, receipt: string): Promise<void> {
    return this.#alone(async () => {
      const record = await this.#storage.get<NoteRecord>(`note:${id}`);
      if (record && !sameText(record.receipt, await hashOf(receipt))) throw new Refusal(403, 'wrong_receipt');
      if (await this.#storage.get(`gone:${id}`)) return;
      await this.#count('ask', address, this.#limits.asksPerAddressPerHour);
      await this.#dropContent(id, record);
      await this.#storage.delete(`note:${id}`);
      await this.#storage.put(`gone:${id}`, this.#now());
      await this.#alarmBy(this.#now() + HOUR);
    });
  }

  /** Which of these are done, and in which version. A wrong receipt code gets the same answer as a number never seen. */
  states(address: string, asked: Array<{ id: string; receipt: string }>): Promise<NoteState[]> {
    return this.#alone(async () => {
      await this.#count('ask', address, this.#limits.asksPerAddressPerHour);
      const states: NoteState[] = [];
      for (const { id, receipt } of asked) {
        const record = await this.#storage.get<NoteRecord>(`note:${id}`);
        const known = record !== undefined && sameText(record.receipt, await hashOf(receipt));
        states.push({ id, known, fixedIn: known ? record.fixedIn : null });
      }
      return states;
    });
  }

  // ---- the developer (the handler has checked the key) ----------------------------------------------------------------------

  inbox(): Promise<InboxList> {
    return this.#alone(async () => {
      const notes: InboxList['notes'] = [];
      for (const [key, record] of await this.#storage.list<NoteRecord>({ prefix: 'note:' })) if (record.content) notes.push({ id: key.slice('note:'.length), writing: record.content.writing, size: record.content.size });
      return { notes, gone: [...(await this.#storage.list({ prefix: 'gone:' })).keys()].map((key) => key.slice('gone:'.length)) };
    });
  }

  /** The content as it came, as base64. */
  fetchOne(id: string): Promise<{ writing: string; body: string }> {
    return this.#alone(async () => {
      const record = await this.#storage.get<NoteRecord>(`note:${id}`);
      if (!record?.content) throw new Refusal(404, 'unknown');
      const body = new Uint8Array(record.content.size);
      for (let at = 0; at < record.content.pieces; at++) body.set((await this.#storage.get<Uint8Array>(`piece:${id}:${at}`)) ?? new Uint8Array(), at * PIECE);
      return { writing: record.content.writing, body: base64(body) };
    });
  }

  /** The developer's LUDYN has it on disk: the content goes here. Written again meanwhile, it stays to be fetched again. */
  taken(id: string, writing: string): Promise<void> {
    return this.#alone(async () => {
      const record = await this.#storage.get<NoteRecord>(`note:${id}`);
      if (!record?.content || record.content.writing !== writing) return;
      await this.#dropContent(id, record);
      await this.#storage.put(`note:${id}`, { ...record, content: null });
    });
  }

  /** The developer's LUDYN has deleted these too. A day is left against a late copy still on its way. */
  goneThere(ids: string[]): Promise<void> {
    return this.#alone(async () => {
      for (const id of ids) {
        if (!(await this.#storage.get(`gone:${id}`))) continue;
        await this.#storage.delete(`gone:${id}`);
        await this.#storage.put(`late:${id}`, this.#now());
      }
    });
  }

  fixed(id: string, version: string | null): Promise<void> {
    return this.#alone(async () => {
      const record = await this.#storage.get<NoteRecord>(`note:${id}`);
      if (!record) throw new Refusal(404, 'unknown');
      await this.#storage.put(`note:${id}`, { ...record, fixedIn: version });
    });
  }

  // ---- counting and cleaning up -----------------------------------------------------------------------------------------------

  async #count(what: 'note' | 'ask', address: string, most: number): Promise<void> {
    const now = this.#now();
    const hour = Math.floor(now / HOUR);
    const day = Math.floor(now / DAY);
    let salt = await this.#storage.get<string>(`salt:${day}`);
    if (!salt) {
      salt = fresh(32);
      await this.#storage.put(`salt:${day}`, salt);
    }
    const key = `count:${hour}:${what}:${await hashOf(`${salt} ${address}`)}`;
    const count = (await this.#storage.get<number>(key)) ?? 0;
    if (count >= most) throw new Refusal(429, 'too_many', { hold: what, until: (hour + 1) * HOUR });
    await this.#storage.put(key, count + 1);
    await this.#alarmBy((hour + 1) * HOUR);
  }

  async #dropContent(id: string, record: NoteRecord | undefined): Promise<void> {
    if (!record?.content) return;
    for (let at = 0; at < record.content.pieces; at++) await this.#storage.delete(`piece:${id}:${at}`);
    const waiting = ((await this.#storage.get<number>('waiting')) ?? 0) - record.content.size;
    if (waiting > 0) await this.#storage.put('waiting', waiting);
    else await this.#storage.delete('waiting');
  }

  async #alarmBy(time: number): Promise<void> {
    const alarm = await this.#storage.getAlarm();
    if (alarm === null || time < alarm) await this.#storage.setAlarm(time);
  }

  /** At the end of an hour with counts in it, and once an hour while anything is kept. */
  alarm(): Promise<void> {
    return this.#alone(async () => {
      const now = this.#now();
      const hour = Math.floor(now / HOUR);
      const day = Math.floor(now / DAY);
      for (const key of (await this.#storage.list({ prefix: 'count:' })).keys()) if (Number(key.split(':')[1]) < hour) await this.#storage.delete(key);
      for (const prefix of ['salt:', 'day:']) for (const key of (await this.#storage.list({ prefix })).keys()) if (Number(key.slice(prefix.length)) < day) await this.#storage.delete(key);
      for (const [key, record] of await this.#storage.list<NoteRecord>({ prefix: 'note:' })) {
        const id = key.slice('note:'.length);
        if (now - record.day * DAY >= this.#limits.keepRecordMs) {
          await this.#dropContent(id, record);
          await this.#storage.delete(key);
        } else if (record.content && now - record.content.at >= this.#limits.keepNoteMs) {
          await this.#dropContent(id, record);
          await this.#storage.put(key, { ...record, content: null });
        }
      }
      for (const [prefix, most] of [['gone:', this.#limits.keepRecordMs], ['late:', DAY]] as const) {
        for (const [key, at] of await this.#storage.list<number>({ prefix })) if (now - at >= most) await this.#storage.delete(key);
      }
      let left = false;
      for (const prefix of ['count:', 'salt:', 'day:', 'note:', 'gone:', 'late:']) left ||= (await this.#storage.list({ prefix })).size > 0;
      if (left) await this.#storage.setAlarm((hour + 1) * HOUR);
      else await this.#storage.deleteAlarm();
    });
  }
}
