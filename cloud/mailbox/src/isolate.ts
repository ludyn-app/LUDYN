// What one Worker instance does by itself, before asking the gate or a box. Cloudflare runs many instances; each keeps
// these in its own memory, so they only ever refuse what the gate would refuse anyway, or limit roughly:
//
//   - Refusals the gate gave are remembered until they run out (Refusal.hold, .until). The gate only counts what it let
//     through, and a full count cannot empty before its minute or hour ends, so refusing the same again here is what the
//     gate would answer. Someone asking again and again is turned away without reaching the one gate object.
//   - A box's routes (letters, keys, watches …) are counted per address and per /48 per minute here: they must not go
//     through the gate, so this count is per instance and approximate. The WAF rule of the deploy list is the limit over
//     the whole mailbox.

import type { Who } from './address.ts';
import type { MailboxLimits } from './limits.ts';
import { Refusal } from './refusal.ts';

/**
 * Past this many names, the one noted first is let go to make room (an instance's memory is not to grow with an
 * attack); never all of them at once, which would hand every address its whole allowance again.
 */
const MAX_NAMES = 10_000;

export class IsolateGuard {
  readonly #now: () => number;
  readonly #limits: MailboxLimits;
  readonly #maxNames: number;
  readonly #held = new Map<string, { code: string; until: number }>();
  #minute = -1;
  readonly #boxRequests = new Map<string, number>();

  /** maxNames: MAX_NAMES; tests make it small. */
  constructor(now: () => number, limits: MailboxLimits, maxNames = MAX_NAMES) {
    this.#now = now;
    this.#limits = limits;
    this.#maxNames = maxNames;
  }

  /**
   * The mailbox's id (GET /v1/up), once this instance asked the gate for it: it never changes for one mailbox's
   * storage, so the health check reaches the gate once per instance, not every time.
   */
  mailboxId: string | null = null;

  /** For tests: whether a count is kept for `name` this minute. */
  counts(name: string): boolean {
    return this.#boxRequests.has(name);
  }

  /** Refuses at once if the gate refused one of `holds` and that refusal still holds. */
  check(holds: string[]): void {
    const now = this.#now();
    for (const hold of holds) {
      const held = this.#held.get(hold);
      if (!held) continue;
      if (held.until > now) throw new Refusal(429, held.code, { hold, until: held.until });
      this.#held.delete(hold);
    }
  }

  /** Remembers a refusal from the gate that says until when it holds. */
  remember(refusal: Refusal): void {
    if (refusal.hold === undefined || refusal.until === undefined) return;
    if (!this.#held.has(refusal.hold) && this.#held.size >= this.#maxNames) this.#held.delete(this.#held.keys().next().value!);
    this.#held.set(refusal.hold, { code: refusal.code, until: refusal.until });
  }

  /** One request to a box's routes from `who`. */
  boxRequest(who: Who): void {
    const minute = Math.floor(this.#now() / 60_000);
    if (minute !== this.#minute) {
      this.#minute = minute;
      this.#boxRequests.clear();
    }
    const mine = this.#boxRequests.get(who.key) ?? 0;
    const theirs = who.wide === who.key ? 0 : (this.#boxRequests.get(who.wide) ?? 0);
    if (mine >= this.#limits.boxRequestsPerAddressPerMinute || theirs >= this.#limits.boxRequestsPerWidePerMinute) throw new Refusal(429, 'too_many_requests');
    this.#note(who.key, mine + 1);
    if (who.wide !== who.key) this.#note(who.wide, theirs + 1);
  }

  #note(name: string, count: number): void {
    if (!this.#boxRequests.has(name) && this.#boxRequests.size >= this.#maxNames) this.#boxRequests.delete(this.#boxRequests.keys().next().value!);
    this.#boxRequests.set(name, count);
  }
}
