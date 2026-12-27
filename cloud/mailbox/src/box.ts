// One box (docs/api/phone.md section 5): the hashes of its read key and drop keys, the letters waiting in it, when its
// owner last came for them. It relays what it is given and cannot read it. On Cloudflare each box is its own Durable
// Object (src/cloudflare.ts); in tests and the local server each box has a MemoryStorage (src/places.ts).
//
// The owner (the computer) waits on a watch: a WebSocket the box holds while it sleeps. The box keeps no state of its
// own outside storage, so a box woken from hibernation is rebuilt from storage alone; its watches come from the runtime
// (`WatchHub`: on Cloudflare, state.getWebSockets()). When a letter comes the box sends each watch one word, "letters",
// and nothing else; the computer then takes them over HTTP.
//
// Every change runs one at a time (a small lock), so two letters dropped at once cannot both slip under the box's
// limits. A GET of letters that finds none waits outside the lock for a letter or the end of its wait.

import { fresh, hashOf, matches } from './bytes.ts';
import type { MailboxLimits } from './limits.ts';
import { Refusal, wrongKey } from './refusal.ts';
import type { KeyValueStorage } from './storage.ts';

interface LetterEntry {
  id: string;
  keptAt: number;
  size: number;
}

interface BoxRecord {
  readHash: string;
  /** When the box was opened: a box never taken from goes after neverTakenMs. */
  openedAt: number;
  /** Watches opened in the current hour (watchesPerBoxPerHour). */
  watchHour?: { at: number; count: number };
  /** keyId → hash of the drop key */
  dropKeys: Record<string, string>;
  next: number;
  lastTakeAt: number | null;
  letters: LetterEntry[];
}

/** A watch as the box sees it: it can be told something, or closed. */
export interface Watch {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

/** The watches a box holds now (they outlive the box object across hibernation). */
export interface WatchHub {
  all(): Watch[];
}

export const NO_WATCHES: WatchHub = { all: () => [] };

/** What a watch is told when letters wait. */
export const LETTERS_WAITING = 'letters';

export interface TakenLetter {
  id: string;
  /** base64 */
  body: string;
}

const RECORD = 'box';
const letterKey = (id: string) => `letter:${id.padStart(12, '0')}`;

export class BoxKeeper {
  readonly #storage: KeyValueStorage;
  readonly #now: () => number;
  readonly #limits: MailboxLimits;
  readonly #watches: WatchHub;
  readonly #waiters = new Set<() => void>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(storage: KeyValueStorage, now: () => number, limits: MailboxLimits, watches: WatchHub = NO_WATCHES) {
    this.#storage = storage;
    this.#now = now;
    this.#limits = limits;
    this.#watches = watches;
  }

  /** Whether a GET of letters is waiting here (such a box is not put to sleep). */
  get busy(): boolean {
    return this.#waiters.size > 0;
  }

  #tell(): void {
    for (const watch of this.#watches.all()) {
      try {
        watch.send(LETTERS_WAITING);
      } catch {
        // a watch already gone: the computer reconnects and sweeps
      }
    }
  }

  /** Runs `work` after every change before it has finished. */
  #locked<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /**
   * The box's record, every field filled in: a record saved by an earlier version of the mailbox may lack a field
   * added since (openedAt, watchHour …), and arithmetic on a missing one gives NaN (an alarm at NaN, a count never
   * full). A box without openedAt counts as opened now: it gets its whole 7 days from the first time it is read.
   */
  async #record(): Promise<BoxRecord | undefined> {
    const stored = await this.#storage.get<Partial<BoxRecord>>(RECORD);
    if (!stored) return undefined;
    const whole = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
    const letters = Array.isArray(stored.letters) ? stored.letters.filter((letter) => letter && typeof letter.id === 'string' && whole(letter.keptAt) && whole(letter.size)) : [];
    const highest = letters.reduce((top, letter) => Math.max(top, Number(letter.id) || 0), 0);
    const watchHour = stored.watchHour && whole(stored.watchHour.at) && whole(stored.watchHour.count) ? stored.watchHour : undefined;
    return {
      readHash: typeof stored.readHash === 'string' ? stored.readHash : '',
      openedAt: whole(stored.openedAt) ? stored.openedAt : this.#now(),
      ...(watchHour ? { watchHour } : {}),
      dropKeys: stored.dropKeys && typeof stored.dropKeys === 'object' ? stored.dropKeys : {},
      next: whole(stored.next) && stored.next > highest ? stored.next : highest + 1,
      lastTakeAt: whole(stored.lastTakeAt) ? stored.lastTakeAt : null,
      letters,
    };
  }

  async #reader(readKey: string | undefined): Promise<BoxRecord> {
    const record = await this.#record();
    if (!record || !(await matches(readKey, record.readHash))) throw wrongKey();
    return record;
  }

  async #dropper(dropKey: string | undefined): Promise<BoxRecord> {
    const record = await this.#record();
    if (!record) throw wrongKey();
    for (const hash of Object.values(record.dropKeys)) if (await matches(dropKey, hash)) return record;
    throw wrongKey();
  }

  /** Drops letters past their 30 days; keeps the alarm at the next one to go. */
  async #sweep(record: BoxRecord): Promise<boolean> {
    const oldest = this.#now() - this.#limits.keepMs;
    const gone = record.letters.filter((letter) => letter.keptAt <= oldest);
    if (gone.length === 0) return false;
    for (const letter of gone) await this.#storage.delete(letterKey(letter.id));
    record.letters = record.letters.filter((letter) => letter.keptAt > oldest);
    return true;
  }

  /** Saves the record; the alarm goes off when the first letter is 30 days old, or when a box never taken from is due. */
  async #save(record: BoxRecord): Promise<void> {
    await this.#storage.put(RECORD, record);
    const times: number[] = [];
    const first = record.letters[0];
    if (first) times.push(first.keptAt + this.#limits.keepMs);
    if (record.lastTakeAt === null) times.push(record.openedAt + this.#limits.neverTakenMs);
    if (times.length > 0) await this.#storage.setAlarm(Math.min(...times));
    else await this.#storage.deleteAlarm();
  }

  async #removeAll(record: BoxRecord): Promise<void> {
    for (const letter of record.letters) await this.#storage.delete(letterKey(letter.id));
    await this.#storage.delete(RECORD);
    await this.#storage.deleteAlarm();
    for (const wake of this.#waiters) wake();
    this.#waiters.clear();
    for (const watch of this.#watches.all()) {
      try {
        watch.close(1000, 'box removed');
      } catch {
        // gone already
      }
    }
  }

  /** Makes the box (a new id each time, so it never exists yet) and returns its read key. */
  open(): Promise<{ readKey: string }> {
    return this.#locked(async () => {
      if (await this.#record()) throw new Refusal(409, 'box_exists');
      const readKey = fresh(32);
      await this.#save({ readHash: await hashOf(readKey), openedAt: this.#now(), dropKeys: {}, next: 1, lastTakeAt: null, letters: [] });
      return { readKey };
    });
  }

  /**
   * A watch is opening (the read key opens the box): it counts as the owner coming for letters (last-take), since the
   * owner takes whatever waits as soon as the watch is open.
   */
  watchOpening(readKey: string | undefined): Promise<void> {
    return this.#locked(async () => {
      const record = await this.#reader(readKey);
      // Counted here, by the box, in its storage: a paired computer's watch never goes through the gate.
      const now = this.#now();
      const hour = Math.floor(now / 3_600_000);
      const opened = record.watchHour?.at === hour ? record.watchHour.count : 0;
      if (opened >= this.#limits.watchesPerBoxPerHour) throw new Refusal(429, 'too_many_watches');
      record.watchHour = { at: hour, count: opened + 1 };
      record.lastTakeAt = now;
      await this.#save(record);
    });
  }

  /** Whether `readKey` opens this box (slot changes are checked here first). */
  async check(readKey: string | undefined): Promise<void> {
    await this.#reader(readKey);
  }

  addDropKey(readKey: string | undefined): Promise<{ keyId: string; dropKey: string }> {
    return this.#locked(async () => {
      const record = await this.#reader(readKey);
      if (Object.keys(record.dropKeys).length >= this.#limits.dropKeysPerBox) throw new Refusal(429, 'too_many_keys');
      const keyId = fresh(9);
      const dropKey = fresh(32);
      record.dropKeys[keyId] = await hashOf(dropKey);
      await this.#storage.put(RECORD, record);
      return { keyId, dropKey };
    });
  }

  removeDropKey(readKey: string | undefined, keyId: string): Promise<void> {
    return this.#locked(async () => {
      const record = await this.#reader(readKey);
      delete record.dropKeys[keyId];
      await this.#storage.put(RECORD, record);
    });
  }

  /** One letter: base64, or null when it was longer than letterMaxBytes (refused once the key is checked). */
  drop(dropKey: string | undefined, body: string | null, size: number): Promise<{ id: string }> {
    return this.#locked(async () => {
      const record = await this.#dropper(dropKey);
      if (body === null) throw new Refusal(413, 'letter_too_big');
      if (size === 0) throw new Refusal(400, 'empty_letter');
      await this.#sweep(record);
      const held = record.letters.reduce((sum, letter) => sum + letter.size, 0);
      if (record.letters.length >= this.#limits.lettersPerBox || held + size > this.#limits.bytesPerBox) {
        await this.#save(record);
        throw new Refusal(429, 'box_full');
      }
      const id = String(record.next++);
      await this.#storage.put(letterKey(id), body);
      record.letters.push({ id, keptAt: this.#now(), size });
      await this.#save(record);
      for (const wake of this.#waiters) wake();
      this.#waiters.clear();
      this.#tell();
      return { id };
    });
  }

  async #waiting(readKey: string | undefined): Promise<TakenLetter[]> {
    return this.#locked(async () => {
      const record = await this.#reader(readKey);
      record.lastTakeAt = this.#now();
      await this.#sweep(record);
      await this.#save(record);
      const letters: TakenLetter[] = [];
      for (const letter of record.letters.slice(0, this.#limits.takeAtOnce)) {
        const body = await this.#storage.get<string>(letterKey(letter.id));
        if (body !== undefined) letters.push({ id: letter.id, body });
      }
      return letters;
    });
  }

  /** The letters waiting, oldest first; with none, waits up to `waitSeconds` (capped) for one. */
  async take(readKey: string | undefined, waitSeconds: number, signal?: AbortSignal): Promise<{ letters: TakenLetter[] }> {
    const first = await this.#waiting(readKey);
    const wait = Math.min(this.#limits.waitMaxSeconds, Math.max(0, Math.floor(waitSeconds) || 0));
    if (first.length > 0 || wait === 0 || signal?.aborted) return { letters: first };
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#waiters.delete(done);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, wait * 1000);
      this.#waiters.add(done);
      signal?.addEventListener('abort', done);
    });
    return { letters: await this.#waiting(readKey) };
  }

  /** Letters up to and including `upTo` were handled: they are not kept. */
  delivered(readKey: string | undefined, upTo: number): Promise<void> {
    return this.#locked(async () => {
      const record = await this.#reader(readKey);
      for (const letter of record.letters) if (Number(letter.id) <= upTo) await this.#storage.delete(letterKey(letter.id));
      record.letters = record.letters.filter((letter) => Number(letter.id) > upTo);
      await this.#save(record);
    });
  }

  /** When the owner last came for letters, rounded down here before it leaves the mailbox. */
  async lastTake(dropKey: string | undefined): Promise<{ at: string | null }> {
    const record = await this.#dropper(dropKey);
    if (record.lastTakeAt === null) return { at: null };
    const step = this.#limits.lastTakeStepMs;
    return { at: new Date(Math.floor(record.lastTakeAt / step) * step).toISOString() };
  }

  /** The whole box goes: its keys, its letters. */
  remove(readKey: string | undefined): Promise<void> {
    return this.#locked(async () => this.#removeAll(await this.#reader(readKey)));
  }

  /**
   * The storage's alarm: letters 30 days old go, even from a box nobody comes to any more; a box nobody ever took from
   * (no take, no watch) goes whole once neverTakenMs has passed since it was opened. Returns whether the box is gone.
   */
  alarm(): Promise<boolean> {
    return this.#locked(async () => {
      const record = await this.#record();
      if (!record) return true;
      if (record.lastTakeAt === null && this.#now() >= record.openedAt + this.#limits.neverTakenMs) {
        await this.#removeAll(record);
        return true;
      }
      await this.#sweep(record);
      await this.#save(record);
      return false;
    });
  }
}
