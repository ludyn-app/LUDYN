import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FEEDBACK_MAX_BYTES, FROM_MAX, isVersion, packSent, versionAtLeast } from '../../shared/fix-note-sent.ts';
import { goesByItself, type FixNote, type FixSending, type FixSendingSetup, type FixStopped, type KeptFixNote } from '../../shared/fix-notes.ts';
import { ApiError, unprocessable } from '../errors.ts';
import type { FixNotes } from './fix-notes.ts';
import { parsed, ServiceLine } from './service-line.ts';

// Sending a fix note 回報 to LUDYN's developer.
//
// - Only what the user pressed 送出 on is ever sent. While there is no such note, nothing here connects to anything.
// - It is on this computer first, with a number and a receipt code made here and written down before the first try. Sent
//   again it is the same number, so the service has it once, whatever became of the answer.
// - Taking it back, deleting it and keeping it here only: the service is asked first, also when no answer ever came.
// - The receipt codes are in <home>/fix-notes-sending.json, not in the notes' folders: those are given to AIs.

interface Entry {
  id: string;
  receipt: string;
  sending: Exclude<FixSending, 'here'>;
  stopped: FixStopped | null;
  fixedIn: string | null;
}
interface Stored {
  told: boolean;
  from: string;
  notes: Record<string, Entry>;
}

const MB = 1024 * 1024;
const FIRST_MS = 20_000;
const AGAIN_MS = 2 * 60_000;
const MOST_MS = 60 * 60_000;
/** How often it is asked whether the sent ones are done. */
const STATES_MS = 6 * 60 * 60_000;
const STATES_PER_ASK = 50;

export class FixNoteSending {
  readonly #notes: FixNotes;
  readonly #line: ServiceLine | null;
  readonly #file: string;
  readonly #developer: boolean;
  readonly #changed: () => void;
  readonly #devEveryMs: number | undefined;
  #stored: Stored;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #ended = false;
  /** One thing at a time for each note; a try that is under way can be broken off. */
  readonly #queues = new Map<number, Promise<unknown>>();
  readonly #trying = new Map<number, AbortController>();
  /** After tries that failed though the service can be reached: longer and longer, not 4 MB every two minutes. */
  readonly #failed = new Map<number, { until: number; wait: number }>();
  #statesAt = 0;

  constructor(options: { home: string; notes: FixNotes; url: string; version: string; developer: boolean; changed?: () => void; devEveryMs?: number }) {
    this.#notes = options.notes;
    this.#line = options.url ? new ServiceLine(options.url, options.version) : null;
    this.#file = path.join(options.home, 'fix-notes-sending.json');
    this.#developer = options.developer;
    this.#changed = options.changed ?? (() => {});
    this.#devEveryMs = options.devEveryMs;
    this.#stored = this.#read();
  }

  start(): void {
    this.#next(this.#devEveryMs ?? FIRST_MS);
  }
  stop(): void {
    this.#ended = true;
    if (this.#timer) clearTimeout(this.#timer);
    for (const one of this.#trying.values()) one.abort();
  }

  setup(): FixSendingSetup {
    return { service: this.#line !== null, told: this.#stored.told, from: this.#stored.from, developer: this.#developer };
  }
  told(): FixSendingSetup {
    this.#write({ ...this.#stored, told: true });
    return this.setup();
  }

  list(): FixNote[] {
    return this.#notes.list().map((note) => this.#shown(note));
  }
  get(n: number): FixNote {
    return this.#shown(this.#notes.get(n));
  }

  async add(raw: unknown, clean: Uint8Array, picture: Uint8Array, goes: Uint8Array, send: boolean): Promise<FixNote> {
    this.#maySend(send);
    const { n } = this.#notes.add(raw, clean, picture, goes);
    if (send) await this.#alone(n, () => this.#want(n));
    return this.get(n);
  }

  async change(n: number, raw: unknown, clean: Uint8Array, picture: Uint8Array, goes: Uint8Array, send: boolean): Promise<FixNote> {
    this.#maySend(send);
    this.#trying.get(n)?.abort();
    return this.#alone(n, async () => {
      this.#stillMine(n);
      this.#notes.change(n, raw, clean, picture, goes);
      if (send) await this.#want(n);
      else if (this.#entry(n)) await this.#takeBack(n);
      return this.get(n);
    });
  }

  setState(n: number, state: 'open' | 'done'): FixNote {
    this.#stillMine(n);
    return this.#shown(this.#notes.setState(n, state));
  }

  async send(n: number): Promise<FixNote> {
    this.#maySend(true);
    this.#notes.get(n);
    return this.#alone(n, async () => {
      if (this.#entry(n)?.sending !== 'sent') {
        this.#stillMine(n);
        await this.#want(n);
      }
      return this.get(n);
    });
  }

  async withdraw(n: number): Promise<FixNote> {
    this.#notes.get(n);
    if (this.#entry(n)?.sending === 'sent') throw alreadySent();
    this.#trying.get(n)?.abort();
    return this.#alone(n, async () => {
      // It may have arrived just before it was broken off: it is taken back all the same.
      if (this.#entry(n)) await this.#takeBack(n);
      return this.get(n);
    });
  }

  /** Nothing is deleted here before the service said that it deleted its own. */
  async delete(n: number): Promise<void> {
    this.#notes.get(n);
    this.#trying.get(n)?.abort();
    await this.#alone(n, async () => {
      const entry = this.#entry(n);
      if (entry) {
        if (!(await this.#askToDelete(entry))) throw new ApiError(503, 'feedback_not_deleted', 'The service could not be asked to delete its copy, so nothing was deleted.');
        this.#set(n, null);
      }
      this.#notes.delete(n);
    });
  }

  // ---- one note ---------------------------------------------------------------------------------------------------------------

  #maySend(send: boolean): void {
    if (send && !this.#line) throw unprocessable('invalid_fix_note', 'This LUDYN has nowhere to send a fix note to.');
  }
  #stillMine(n: number): void {
    const sending = this.#entry(n)?.sending;
    if (sending === 'sent') throw alreadySent();
    if (sending === 'withdrawing') throw new ApiError(409, 'feedback_withdrawing', 'This fix note is being taken back.');
  }
  #entry(n: number): Entry | undefined {
    return this.#stored.notes[String(n)];
  }
  #set(n: number, entry: Entry | null): void {
    const { [String(n)]: _before, ...others } = this.#stored.notes;
    this.#write({ ...this.#stored, notes: entry ? { ...others, [String(n)]: entry } : others });
    if (entry?.sending !== 'waiting') this.#failed.delete(n);
    this.#changed();
  }
  /** One that is sent is done when this version has the developer's change in it. */
  #shown(note: KeptFixNote): FixNote {
    const entry = this.#entry(note.n);
    if (!entry) return { ...note, sending: 'here', stopped: null, fixedIn: null };
    const { sending, stopped, fixedIn } = entry;
    const state = sending !== 'sent' ? note.state : fixedIn && versionAtLeast(this.#notes.build.version, fixedIn) ? 'done' : 'open';
    return { ...note, sending, stopped, fixedIn, state };
  }

  #alone<T>(n: number, work: () => Promise<T>): Promise<T> {
    const run = (this.#queues.get(n) ?? Promise.resolve()).then(work, work);
    const ended: Promise<unknown> = run.catch(() => undefined).then(() => this.#queues.get(n) === ended && this.#queues.delete(n));
    this.#queues.set(n, ended);
    return run;
  }

  /** 送出: written down as wanted, then one try. */
  async #want(n: number): Promise<void> {
    const entry = this.#entry(n) ?? { id: randomBytes(16).toString('base64url'), receipt: randomBytes(32).toString('base64url'), fixedIn: null };
    this.#stored = { ...this.#stored, from: this.#notes.get(n).from };
    this.#failed.delete(n);
    this.#set(n, { ...entry, sending: 'waiting', stopped: null });
    await this.#try(n);
    this.#next();
  }

  async #try(n: number): Promise<void> {
    const entry = this.#entry(n);
    if (!this.#line || this.#ended || entry?.sending !== 'waiting') return;
    const stop = (stopped: FixStopped) => this.#set(n, { ...entry, stopped });
    const body = packSent(this.#notes.get(n), this.#notes.sentPicture(n));
    const tooLarge: FixStopped = { code: 'feedback_too_large', size: Math.ceil((body.length / MB) * 10) / 10, most: FEEDBACK_MAX_BYTES / MB };
    if (body.length > FEEDBACK_MAX_BYTES) return stop(tooLarge);
    const trying = new AbortController();
    this.#trying.set(n, trying);
    const answer = await this.#line.ask('PUT', `/v1/notes/${entry.id}`, { key: entry.receipt, body, signal: trying.signal });
    this.#trying.delete(n);
    if (answer.ok) return this.#set(n, { ...entry, sending: 'sent', stopped: null });
    if (answer.why === 'offline') {
      const wait = Math.min(MOST_MS, (this.#failed.get(n)?.wait ?? 0) * 2 || (this.#devEveryMs ?? AGAIN_MS));
      this.#failed.set(n, { until: Date.now() + wait, wait });
      return stop({ code: 'feedback_offline' });
    }
    if (answer.status === 429) return stop({ code: 'feedback_too_fast', until: answer.until ?? new Date(Date.now() + MOST_MS).toISOString() });
    stop(answer.status === 413 ? tooLarge : { code: 'feedback_refused' });
  }

  async #askToDelete(entry: Entry): Promise<boolean> {
    return (await this.#line?.ask('DELETE', `/v1/notes/${entry.id}`, { key: entry.receipt }))?.ok === true;
  }
  async #takeBack(n: number): Promise<void> {
    const entry = this.#entry(n)!;
    if (entry.sending !== 'withdrawing') this.#set(n, { ...entry, sending: 'withdrawing', stopped: null });
    if (await this.#askToDelete(entry)) this.#set(n, null);
    else this.#next();
  }

  // ---- by itself --------------------------------------------------------------------------------------------------------------

  /** The next round, while there is a note that was ever sent or is wanted to be. */
  #next(wait = this.#devEveryMs ?? AGAIN_MS): void {
    if (this.#ended || !this.#line || this.#timer || Object.keys(this.#stored.notes).length === 0) return;
    this.#timer = setTimeout(() => {
      void this.#round()
        .catch((error: unknown) => console.error('[fix notes] a round of sending failed:', error instanceof Error ? error.message : error))
        .then(() => {
          this.#timer = null;
          this.#next();
        });
    }, wait);
    this.#timer.unref?.();
  }

  #of(sending: Entry['sending']): Array<{ n: number; entry: Entry }> {
    return Object.entries(this.#stored.notes)
      .filter(([, entry]) => entry.sending === sending)
      .map(([n, entry]) => ({ n: Number(n), entry }));
  }

  /** Those being taken back, those still wanted, and what became of the sent ones. */
  async #round(): Promise<void> {
    const back = this.#of('withdrawing');
    // With no reason: LUDYN was closed in the middle of it.
    const due = this.#of('waiting').filter(({ n, entry: { stopped } }) => (stopped === null || goesByItself(stopped)) && Date.parse(stopped?.until ?? '1970') <= Date.now() && (this.#failed.get(n)?.until ?? 0) <= Date.now());
    if (back.length + due.length > 0 && (await this.#line!.ask('GET', '/v1/up')).ok) {
      // One that cannot be done (its folder is gone, or cannot be read) does not keep the others.
      const each = (n: number, work: () => Promise<void>) => this.#alone(n, work).catch((error: unknown) => console.error(`[fix notes] ${n} could not be sent:`, error instanceof Error ? error.message : error));
      for (const { n } of back) await each(n, async () => (this.#entry(n)?.sending === 'withdrawing' ? this.#takeBack(n) : undefined));
      for (const { n } of due) await each(n, () => this.#try(n));
    }
    if (Date.now() >= this.#statesAt) await this.#askStates();
  }

  async #askStates(): Promise<void> {
    const sent = this.#of('sent');
    for (let at = 0; at < sent.length; at += STATES_PER_ASK) {
      const part = sent.slice(at, at + STATES_PER_ASK);
      const answer = await this.#line!.ask('POST', '/v1/states', { body: { notes: part.map(({ entry }) => ({ id: entry.id, receipt: entry.receipt })) } });
      if (!answer.ok) return;
      const states = (parsed(answer.bytes) as { notes?: unknown } | null)?.notes;
      for (const { n, entry } of part) {
        // Not known there any more (a year has passed): what was said last stays.
        const state = (Array.isArray(states) ? states : []).find((one: { id?: unknown; known?: unknown }) => one?.id === entry.id && one.known === true) as { fixedIn?: unknown } | undefined;
        const now = this.#entry(n);
        const fixedIn = isVersion(state?.fixedIn) ? state.fixedIn : null;
        if (state && now?.sending === 'sent' && fixedIn !== now.fixedIn) this.#set(n, { ...now, fixedIn });
      }
    }
    if (sent.length > 0) this.#statesAt = Date.now() + (this.#devEveryMs ?? STATES_MS);
  }

  // ---- the file ---------------------------------------------------------------------------------------------------------------

  #read(): Stored {
    try {
      const raw = JSON.parse(readFileSync(this.#file, 'utf8')) as Partial<Stored>;
      const notes = Object.entries(raw.notes ?? {}).filter(([n, one]) => /^[1-9]\d{0,8}$/.test(n) && typeof one?.id === 'string' && typeof one.receipt === 'string' && ['waiting', 'sent', 'withdrawing'].includes(one.sending));
      return { told: raw.told === true, from: typeof raw.from === 'string' ? raw.from.slice(0, FROM_MAX) : '', notes: Object.fromEntries(notes) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // The receipt codes in it may still be of use to somebody: it is put aside, not written over.
        try {
          renameSync(this.#file, `${this.#file}.unreadable-${Date.now()}`);
        } catch {
          // It cannot be moved either.
        }
      }
      return { told: false, from: '', notes: {} };
    }
  }
  #write(stored: Stored): void {
    try {
      mkdirSync(path.dirname(this.#file), { recursive: true });
      writeFileSync(`${this.#file}.part`, JSON.stringify(stored, null, 2));
      renameSync(`${this.#file}.part`, this.#file);
    } catch {
      throw new ApiError(507, 'fix_note_not_written', 'What was sent could not be written down.');
    }
    this.#stored = stored;
  }
}

const alreadySent = () => new ApiError(409, 'feedback_already_sent', 'This fix note was sent already.');
