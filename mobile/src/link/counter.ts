// The counter of the letters this phone seals. A sealed letter's counter is its AES-GCM
// nonce: the same counter twice with the same key would give the key away. So the next counter is written down
// before a letter is sealed with this one (write ahead): if the app is killed after writing, the counter is simply
// skipped; if writing fails, nothing is sealed. A skipped counter costs nothing (the computer only refuses repeats and
// counters far below the highest it has seen).

import { sealLetter } from './letter.ts';
import type { Primitives } from './noise.ts';

/** Where the next counter is kept (on the phone: the link table in SQLite, written synchronously). */
export interface CounterStore {
  /** The next counter to use; 1 when nothing was written yet. */
  read(): bigint;
  /** Must not return before the value is safely stored; throws when it could not be. */
  write(next: bigint): void;
}

export class SendCounter {
  readonly #store: CounterStore;

  constructor(store: CounterStore) {
    this.#store = store;
  }

  /** A counter no letter has used, kept used even if the app stops right after. */
  take(): bigint {
    const n = this.#store.read();
    if (n < 1n) throw new Error('Counters start at 1.');
    this.#store.write(n + 1n);
    return n;
  }
}

/** Seals a letter with the next counter: the counter is written down first, then used. */
export function sealNext(p: Primitives, counter: SendCounter, key: Uint8Array, thread: string, message: unknown): { counter: bigint; letter: Uint8Array } {
  const n = counter.take();
  return { counter: n, letter: sealLetter(p, key, thread, n, message) };
}
