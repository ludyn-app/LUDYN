// Sends the notes to the paired computer and fetches its answers (docs/api/phone.md).
// What has to go is written down in NotesDb; this only moves it: from the outbox into the mailbox, and from the phone's
// box back into the notes. It runs while the app is in the foreground: on coming to the front it first fetches
// what is waiting, so an answer that came meanwhile is known before anything is sent again; then it sends; then it
// waits for answers with long polls, for as long as there is something to wait for.

import { MailboxError, MailboxUnreachable } from './mailbox.ts';
import type { Link } from './link.ts';
import { LIST_IDS, type NotesDb, type OutRow } from '../notes-db.ts';

/**
 * The top bar's label: the phone has no network, the mailbox cannot be reached, or the
 * computer has not come for its letters. 'ok' shows nothing.
 */
export type Net = 'ok' | 'none' | 'box' | 'pc';

/**
 * Why nothing goes out although the mailbox answers (shown in Settings):
 * - refused: the mailbox no longer takes this phone's key for the computer's box, or the phone's own box is gone;
 * - version: the computer and the app do not speak the same version (426).
 */
export type Trouble = 'refused' | 'version';

/**
 * The computer fetches its letters at least every 10 minutes while LUDYN is open, and the mailbox rounds the time down
 * to 5 minutes: only after 20 is it surely off.
 */
export const COMPUTER_OFF_MS = 20 * 60_000;
/** How often the phone asks when the computer last came, while it is waiting for something. */
export const LOOK_MS = 60_000;
const PAUSE_FIRST_MS = 1000;
const PAUSE_LAST_MS = 30_000;

export interface SyncOptions {
  link: Link;
  notes: NotesDb;
  newId: () => string;
  /** Whether the phone has a network; null when unknown. */
  online?: () => boolean | null;
  /** Called whenever a note, a label or a notice may have changed. */
  onChange?: () => void;
  now?: () => number;
  /** For tests: how often to look when the computer last came. */
  lookMs?: number;
}

/** The call an outbox row makes (docs/api/phone.md section 2). */
export function callOf(row: OutRow): { method: string; path: string; body?: unknown } {
  switch (row.kind) {
    case 'write':
      return { method: 'POST', path: '/phone/notes', body: row.body };
    case 'keep':
      return { method: 'POST', path: '/phone/notes/keep', body: row.body };
    case 'forget':
      return { method: 'POST', path: '/phone/notes/forget', body: row.body };
    case 'list': {
      const ids = (row.body as { ids?: string[] }).ids;
      return { method: 'GET', path: ids ? `/phone/notes?ids=${ids.slice(0, LIST_IDS).join(',')}` : '/phone/notes' };
    }
  }
}

export class Sync {
  readonly #link: Link;
  readonly #notes: NotesDb;
  readonly #newId: () => string;
  readonly #online: () => boolean | null;
  readonly #onChange: () => void;
  readonly #now: () => number;
  readonly #lookMs: number;
  #run: { stop: AbortController; done: Promise<void> } | null = null;
  /** The phone's box was emptied since coming to the front: sending may begin. */
  #ready = false;
  #sending: Promise<void> | null = null;
  /** Something was written since the loop last began a round: it goes round again instead of resting. */
  #again = false;
  #wake: (() => void) | null = null;
  #net: Net = 'ok';
  #trouble: Trouble | null = null;
  /** The computer answered that it could not do it just now: sending waits for the next round. */
  #later = false;
  /** The pairing is being ended from here: nothing starts again meanwhile. */
  #ending = false;

  constructor(options: SyncOptions) {
    this.#link = options.link;
    this.#notes = options.notes;
    this.#newId = options.newId;
    this.#online = options.online ?? (() => null);
    this.#onChange = options.onChange ?? (() => undefined);
    this.#now = options.now ?? Date.now;
    this.#lookMs = options.lookMs ?? LOOK_MS;
  }

  get net(): Net {
    return this.#link.device === null ? 'ok' : this.#net;
  }

  get trouble(): Trouble | null {
    return this.#link.device === null ? null : this.#trouble;
  }

  /** The app came to the front, or the phone was just paired. */
  start(): void {
    if (this.#ending) return;
    this.#notes.settle(this.#link.device, this.#link.desk);
    if (this.#run || this.#link.device === null) return;
    const stop = new AbortController();
    this.#ready = false;
    this.#trouble = null;
    this.#later = false;
    const done = this.#loop(stop.signal)
      .catch(() => undefined)
      .finally(() => {
        if (this.#run?.stop === stop) this.#run = null;
        this.#onChange();
      });
    this.#run = { stop, done };
  }

  /** The app left the front. A letter on its way to the mailbox is still finished. */
  async stop(): Promise<void> {
    const run = this.#run;
    this.#run = null;
    this.#ready = false;
    run?.stop.abort();
    this.#wake?.();
    await run?.done;
    await this.#sending?.catch(() => undefined);
  }

  /** The link changed: a new pairing starts sending; an ended one leaves its notes as they are now. */
  linkChanged(): void {
    if (this.#link.device === null) {
      this.#run?.stop.abort();
      this.#run = null;
      this.#ready = false;
      this.#notes.settle(null);
      this.#onChange();
    } else this.start();
  }

  /** A note was written, changed, taken off or chosen: send it now, if the app is in front. */
  kick(): void {
    this.#again = true;
    this.#wake?.();
    // At once, beside a long poll; what is being sent already goes on to the new one by itself.
    if (this.#run && this.#ready && !this.#sending) void this.#send(this.#run.stop.signal).catch((error: unknown) => this.#failed(error));
  }

  /** The computer's answer to an ask (Link's onAnswer). */
  answered(ask: string, status: number, body: unknown): void {
    const outcome = this.#notes.answered(ask, status, body, this.#newId);
    if (outcome === 'version') this.#trouble = 'version';
    if (outcome === 'later') this.#later = true;
  }

  /** Ends the pairing from this phone. Resolves to whether the computer could be told. */
  async unpair(): Promise<boolean> {
    if (this.#ending) return true;
    this.#ending = true;
    try {
      await this.stop();
      if (this.#link.device === null) return true;
      this.#notes.leaving();
      const told = await this.#link.leave();
      // The state change has already settled the notes (linkChanged); again here in case nobody listens for it.
      this.#notes.settle(this.#link.device, this.#link.desk);
      // A pairing the computer ended in the same moment has its own notice, and nothing is left to tell.
      if (!told && this.#notes.notice() === null) this.#notes.setNotice('untold');
      return told;
    } finally {
      this.#ending = false;
      this.#onChange();
    }
  }

  async #loop(signal: AbortSignal): Promise<void> {
    /** After an error, and after the computer could not do it: each time twice as long, until a round goes well. */
    let pause = PAUSE_FIRST_MS;
    let slow = PAUSE_FIRST_MS;
    let looked = Number.NEGATIVE_INFINITY;
    while (!signal.aborted && this.#link.device !== null) {
      try {
        if (this.#online() === false) throw new MailboxUnreachable('no network', true);
        this.#again = false;
        // The first round does not wait: it only empties the box.
        const waiting = this.#ready && this.#trouble !== 'version' && this.#notes.waiting() > 0;
        await this.#link.poll(waiting ? 25 : 0, signal);
        if (signal.aborted || this.#link.device === null) return;
        if (this.#net === 'none' || this.#net === 'box') {
          this.#net = 'ok';
          looked = Number.NEGATIVE_INFINITY;
        }
        this.#onChange();
        if (!this.#ready) {
          this.#notes.askHowTheyStand(this.#newId);
          this.#ready = true;
        }
        if (this.#later) {
          await this.#rest(slow, signal);
          this.#later = false;
          slow = Math.min(slow * 2, PAUSE_LAST_MS);
        } else slow = PAUSE_FIRST_MS;
        await this.#send(signal);
        if (signal.aborted) return;
        if (this.#trouble === 'refused' || this.#now() - looked >= this.#lookMs) {
          const took = await this.#link.computerTook();
          looked = this.#now();
          // The computer's box took this phone's key again.
          if (this.#trouble === 'refused') this.#trouble = null;
          this.#net = took === null || this.#now() - took > COMPUTER_OFF_MS ? 'pc' : 'ok';
          if (this.#trouble === null && this.#notes.sendAgain(took, this.#now()) > 0) await this.#send(signal);
        }
        pause = PAUSE_FIRST_MS;
        this.#onChange();
        // Nothing to wait for: rest until a note is written. While the computer seems off, look again now and then.
        if (!this.#again && (this.#trouble === 'version' || this.#notes.waiting() === 0)) await this.#rest(this.#net === 'ok' ? null : this.#lookMs, signal);
      } catch (error) {
        if (signal.aborted || this.#link.device === null) return;
        this.#failed(error);
        await this.#rest(pause, signal);
        pause = Math.min(pause * 2, PAUSE_LAST_MS);
      }
    }
  }

  /** Empties the outbox into the mailbox, one letter at a time, so they leave in the order they were written down. */
  async #send(signal: AbortSignal): Promise<void> {
    // Someone else's sending ends first (a kick's, or the last round's before the app left the front and came back).
    while (this.#sending) await this.#sending.catch(() => undefined);
    const sending = this.#empty(signal).finally(() => {
      this.#sending = null;
    });
    this.#sending = sending;
    await sending;
  }

  async #empty(signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.#trouble !== 'version' && !this.#later && this.#link.device !== null) {
      const row = this.#notes.next(this.#newId);
      if (!row) return;
      // No network: it surely does not leave, so it is not marked as perhaps arrived.
      if (this.#online() === false) throw new MailboxUnreachable('no network', true);
      const { method, path, body } = callOf(row);
      this.#notes.tried(row.seq);
      try {
        await this.#link.ask(row.ask, method, path, body);
      } catch (error) {
        if (error instanceof MailboxError) this.#notes.notTaken(row);
        throw error;
      }
      this.#notes.mailed(row.seq, this.#now());
      this.#onChange();
    }
  }

  #failed(error: unknown): void {
    if (error instanceof MailboxError) {
      // A limit (429) passes by itself; a key that is no longer taken does not.
      if (error.status === 401 && error.code === 'wrong_key') this.#trouble = 'refused';
    } else if (error instanceof MailboxUnreachable) {
      // Without a word from the phone about its network, no network and no mailbox at all look the same: 'none' is
      // shown as 「連不上」, which is true of both. 'box' is a mailbox that answered, but badly.
      const online = this.#online();
      this.#net = online === false || (online === null && error.noAnswer) ? 'none' : 'box';
    }
    this.#onChange();
  }

  /** Until `ms` have passed (null: no limit), a kick, or the app leaves the front. */
  #rest(ms: number | null, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = ms === null ? null : setTimeout(() => this.#wake?.(), ms);
      const end = () => {
        if (timer !== null) clearTimeout(timer);
        signal.removeEventListener('abort', end);
        this.#wake = null;
        resolve();
      };
      this.#wake = end;
      signal.addEventListener('abort', end);
    });
  }
}
