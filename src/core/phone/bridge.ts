import { API_REVISION, OLDEST_CLIENT_REVISION, type ErrorResponse } from '../../shared/api-types.ts';
import { LETTER_KIND, PHONE_ROUTES, type MailboxDown, type MailboxLink, type SealedMessage } from '../../shared/phone.ts';
import { ApiError } from '../errors.ts';
import type { Router } from '../http/router.ts';
import { readLetter } from './letter.ts';
import { MailboxError, type MailboxClient } from './mailbox.ts';
import { Refused, type DeviceRow, type PhonePairing } from './pairing.ts';

// This computer's side of the mailbox: it calls out to the mailbox and waits for letters in its own box (on a watch: a
// WebSocket the mailbox holds while it sleeps), opens them, and runs what a paired phone asks — only the calls on
// PHONE_ROUTES, through the same API the window uses (src/core/http/router.ts), as a client that is not LUDYN's window.
// The answer goes back sealed.
//
// Letters are handled one at a time, in the order they were dropped, and marked delivered after they were handled, so
// the mailbox forgets them (a letter handled just before LUDYN stopped comes again and is refused as seen).

// Waiting: this computer holds a watch on its box and takes letters (with no wait) when the mailbox says "letters", and
// once as soon as the watch opens. It never sends anything on the watch, not even a ping: that would wake the mailbox.
// A watch that ends is opened again after a wait; a connection that died without a word is noticed by the sweep, which
// takes what waits every 10 minutes anyway and, if it found letters nobody announced, opens the watch again.

// When the watch does not open (or a take on it fails), a WebSocket does not say why: the computer then asks the mailbox
// (the health check, which also gives the mailbox's id) and its box (a take with no wait):
//   - no answer: 'down' (「連不上」), as before;
//   - the box answers 401 with the mailbox's code wrong_key: the box may be gone, or the mailbox is set up wrong (a
//     binding renamed …). Only noted: every key and phone is kept, tries go on (more slowly), and the note goes when
//     the box answers again. Only the user's new QR code resets the box. A 401 without that code is not the mailbox's
//     word and counts for nothing of the kind;
//   - the health check gives another id: another mailbox behind the same address; noted the same way, nothing removed;
//   - the box refuses with a code (429 too_many_requests …): 'refused';
//   - the box answers but the watch does not open: 'nowatch', 「等信的連線開不起來」, why unknown; letters still come,
//     taken at each try.
// A watch closed as 'replaced' means something else holds the read key (this computer's data copied to another): it
// waits longer before taking the watch back, so two computers do not throw each other out every second, and
// Settings › 手機 says so faintly.

/** After a watch could not be opened or was lost: wait 1 s, then 2, 4 … up to 30 s before opening it again. */
const BACKOFF_FIRST_MS = 1_000;
const BACKOFF_LAST_MS = 30_000;
/** A watch that stayed open this long was fine: losing it starts the waits from 1 s again. */
const WATCH_SETTLED_MS = 60_000;
/** After a watch was replaced, or while the box may be gone: wait 30 s, then 1, 2, 4 minutes … up to 5. */
const REPLACED_FIRST_MS = 30_000;
const REPLACED_LAST_MS = 5 * 60_000;

/** The mailbox's own answer that the box is not there (or the key is wrong): a 401 with its code, nothing less. */
const wrongKey = (error: unknown) => error instanceof MailboxError && error.status === 401 && error.code === 'wrong_key';

/** The waits, for tests (they make them short). */
export interface BridgeWaits {
  first: number;
  last: number;
  settled: number;
  replacedFirst: number;
  replacedLast: number;
}

/** How one watch went: when it opened (null: never), why it ended badly (a failed take …), whether it was replaced. */
interface WatchOutcome {
  openedAt: number | null;
  failure?: unknown;
  replaced: boolean;
}
/** With a watch open, letters are still taken this often (a lost notice; last-take for the phone). */
const SWEEP_MS = 10 * 60_000;
/** Pairing housekeeping on this computer (codes past their time, phones never answered). */
const TIDY_MS = 20_000;
/** As many letters as the mailbox gives at once: more may wait. */
const TAKE_AT_ONCE = 50;

export interface BridgeCounts {
  /** Letters that were dropped without effect, by reason (a replay, a changed letter, an unknown phone …). */
  refused: Record<string, number>;
  /** Asks a paired phone made, answered (also those answered with an error). */
  answered: number;
  /** Phones that cancelled their pairing themselves (a sealed leave). */
  left: number;
}

/**
 * Why a call to the mailbox failed, as far as this computer can tell: no name lookup or no route means this computer has
 * no network; anything else (refused, reset, an error answer, too slow) is the mailbox not answering. A guess: a broken
 * name of the mailbox also looks like "no network".
 */
export function whyDown(error: unknown): MailboxDown {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === 'string' && ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH'].includes(code) ? 'net' : 'svc';
}

function errorBody(error: ApiError): ErrorResponse {
  return { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
}

export class PhoneBridge {
  readonly #pairing: PhonePairing;
  readonly #router: Router;
  readonly #mailbox: MailboxClient | null;
  readonly #linkChanged: (link: MailboxLink) => void;
  #link: MailboxLink;
  #running: Promise<void> | null = null;
  #stop = new AbortController();
  #wake: (() => void) | null = null;
  readonly #clock: () => number;
  readonly #sweepMs: number;
  readonly #tidyMs: number;
  #checkedAt: string | null = null;
  #downSince: string | null = null;
  #downWhy: MailboxDown | null = null;
  #refusedCode: string | null = null;
  #replacedAt: string | null = null;
  /** The box whose watch was replaced: a watch on another box (after a reset) has nothing to do with it. */
  #replacedBox: string | null = null;
  /** The id the health check gave last (MailboxClient.up). */
  #mailboxId: string | null = null;
  readonly #waits: BridgeWaits;
  readonly counts: BridgeCounts = { refused: {}, answered: 0, left: 0 };

  constructor(deps: { pairing: PhonePairing; router: Router; mailbox: MailboxClient | null; linkChanged?: (link: MailboxLink) => void; clock?: () => number; sweepMs?: number; tidyMs?: number; waits?: Partial<BridgeWaits> }) {
    this.#waits = { first: BACKOFF_FIRST_MS, last: BACKOFF_LAST_MS, settled: WATCH_SETTLED_MS, replacedFirst: REPLACED_FIRST_MS, replacedLast: REPLACED_LAST_MS, ...deps.waits };
    this.#sweepMs = deps.sweepMs ?? SWEEP_MS;
    this.#tidyMs = deps.tidyMs ?? TIDY_MS;
    this.#pairing = deps.pairing;
    this.#router = deps.router;
    this.#mailbox = deps.mailbox;
    this.#linkChanged = deps.linkChanged ?? (() => undefined);
    this.#clock = deps.clock ?? Date.now;
    this.#link = deps.mailbox ? 'idle' : 'off';
  }

  get link(): MailboxLink {
    return this.#link;
  }

  /** What Settings › Phone shows about the mailbox. */
  get status(): { link: MailboxLink; checkedAt: string | null; downSince: string | null; downWhy: MailboxDown | null; refusedCode: string | null; replacedAt: string | null } {
    return { link: this.#link, checkedAt: this.#checkedAt, downSince: this.#downSince, downWhy: this.#downWhy, refusedCode: this.#refusedCode, replacedAt: this.#replacedAt };
  }

  #reached(): void {
    this.#checkedAt = new Date(this.#clock()).toISOString();
    this.#downSince = null;
    this.#downWhy = null;
    this.#refusedCode = null;
    this.#setLink('up');
  }

  #failed(error: unknown): void {
    if (this.#link !== 'down') this.#downSince = null;
    this.#downSince ??= new Date(this.#clock()).toISOString();
    this.#downWhy = whyDown(error);
    this.#refusedCode = null;
    this.#setLink('down');
  }

  /**
   * The mailbox answers but this computer's watch cannot be had: 'refused' when the mailbox said why (its code),
   * 'nowatch' when nothing tells why. Neither is 「連不上」.
   */
  #notWatching(link: 'refused' | 'nowatch', code: string | null): void {
    this.#checkedAt = new Date(this.#clock()).toISOString();
    if (this.#link !== link) this.#downSince = null;
    this.#downSince ??= new Date(this.#clock()).toISOString();
    this.#downWhy = null;
    this.#refusedCode = code;
    this.#setLink(link);
  }

  /** The health check answered with the mailbox's id: kept, and compared with the one this computer knows. */
  #seen(id: string): void {
    this.#mailboxId = id;
    this.#pairing.mailboxSeen(id);
  }

  /**
   * Settings › Phone opened, or 「再試一次」: while waiting for letters, try again now; before this computer has a box
   * (no QR code made yet), ask the mailbox whether it answers at all.
   */
  async check(): Promise<void> {
    if (!this.#mailbox) return;
    if (this.#running) {
      if (this.#link === 'up') return;
      this.#wake?.();
      // Turned away: the loop's next try asks the box again and says so; the health check would only say "up".
      if (this.#link === 'refused') return;
    }
    try {
      this.#seen(await this.#mailbox.up(AbortSignal.timeout(10_000)));
      this.#reached();
    } catch (error) {
      this.#failed(error);
    }
  }

  #setLink(link: MailboxLink): void {
    if (this.#link === link) return;
    this.#link = link;
    this.#linkChanged(link);
  }

  /** Starts waiting for letters, once this computer has a box (after its first QR code); waiting already, tries now. */
  start(): void {
    if (this.#running) {
      // A new QR code may have made a new box (the reset): the next round takes it.
      this.#wake?.();
      return;
    }
    if (!this.#mailbox || this.#stop.signal.aborted) return;
    if (!this.#pairing.desk()) return;
    this.#running = this.#loop(this.#mailbox).finally(() => {
      this.#running = null;
    });
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    this.#wake?.();
    await this.#running;
  }

  async #loop(mailbox: MailboxClient): Promise<void> {
    const waits = this.#waits;
    let backoff = waits.first;
    let replacedWait = waits.replacedFirst;
    const tidy = setInterval(() => void this.#pairing.tidy().catch(() => undefined), this.#tidyMs);
    try {
      while (!this.#stop.signal.aborted) {
        const desk = this.#pairing.desk();
        if (!desk) break;
        // While the mailbox is away it stays 'down' through the retries (Settings › Phone shows since when).
        if (this.#link === 'idle') this.#setLink('connecting');
        let outcome: WatchOutcome;
        try {
          await this.#pairing.tidy();
          outcome = await this.#watch(mailbox, desk);
        } catch (error) {
          outcome = { openedAt: null, failure: error, replaced: false };
        }
        if (this.#stop.signal.aborted) break;
        let missing = false;
        if (outcome.openedAt === null || outcome.failure !== undefined) {
          missing = await this.#whyNoWatch(mailbox, desk, outcome);
          if (this.#stop.signal.aborted) break;
        }
        if (outcome.replaced) {
          this.#replacedAt = new Date(this.#clock()).toISOString();
          this.#replacedBox = desk.box;
          // The link itself may stay 'up' (#setLink then says nothing): the window is told, to show the faint line.
          this.#linkChanged(this.#link);
        }
        let wait: number;
        if (outcome.replaced || missing) {
          // Slowly: two computers on one key take turns; a box that may be gone is asked every few minutes, not storms.
          wait = replacedWait;
          replacedWait = Math.min(waits.replacedLast, replacedWait * 2);
        } else {
          if (outcome.openedAt !== null && Date.now() - outcome.openedAt >= waits.settled) {
            backoff = waits.first;
            replacedWait = waits.replacedFirst;
          }
          wait = backoff;
          backoff = Math.min(waits.last, backoff * 2);
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait);
          this.#wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.#wake = null;
      }
    } finally {
      clearInterval(tidy);
    }
  }

  /**
   * The watch did not open, or a take on it failed: why? (see the top of this file). Returns true when the box may be
   * gone (wrong_key), so the next try waits longer.
   */
  async #whyNoWatch(mailbox: MailboxClient, desk: { box: string; readKey: string }, outcome: WatchOutcome): Promise<boolean> {
    if (wrongKey(outcome.failure)) return this.#missing(desk.box);
    try {
      this.#seen(await mailbox.up(AbortSignal.timeout(10_000)));
    } catch (down) {
      this.#failed(down);
      return false;
    }
    try {
      await this.#takeAll(mailbox, desk, false);
    } catch (error) {
      if (this.#stop.signal.aborted) return false;
      if (wrongKey(error)) return this.#missing(desk.box);
      // A refusal with the mailbox's code says why; anything else (a bare 401 from something in between …) is the
      // mailbox not answering as itself.
      if (error instanceof MailboxError && error.status >= 400 && error.status < 500 && error.code !== 'mailbox_error') this.#notWatching('refused', error.code);
      else this.#failed(error);
      return false;
    }
    this.#pairing.boxAnswered(desk.box, this.#mailboxId);
    // The box answers. A watch that had opened went wrong once (it is opened again); one that never opened is 'nowatch'.
    if (outcome.openedAt !== null) this.#reached();
    else this.#notWatching('nowatch', null);
    return false;
  }

  /** The mailbox said wrong_key for this computer's box: noted, nothing removed. */
  #missing(box: string): boolean {
    this.#pairing.markMissing(box);
    // The mailbox answered: it is there, only the box is not (as far as it says).
    this.#reached();
    return true;
  }

  /** Takes what waits until none is left; returns how many letters there were. */
  async #takeAll(mailbox: MailboxClient, desk: { box: string; readKey: string }, reached = true): Promise<number> {
    const stop = this.#stop.signal;
    let count = 0;
    for (;;) {
      const letters = await mailbox.take(desk.box, desk.readKey, 0, stop);
      if (reached) this.#reached();
      count += letters.length;
      for (const letter of letters) {
        if (stop.aborted) return count;
        await this.#handle(letter.body);
        await mailbox.delivered(desk.box, desk.readKey, letter.id);
      }
      if (letters.length < TAKE_AT_ONCE || stop.aborted) return count;
    }
  }

  /** One watch, from opening to its end; resolves once it has ended (letters being handled are finished first). */
  #watch(mailbox: MailboxClient, desk: { box: string; readKey: string }): Promise<WatchOutcome> {
    return new Promise<WatchOutcome>((resolve) => {
      const stop = this.#stop.signal;
      let openedAt: number | null = null;
      let draining: Promise<void> | null = null;
      let again = false;
      let ended = false;
      let sweep: ReturnType<typeof setInterval> | undefined;
      let settled: ReturnType<typeof setTimeout> | undefined;

      const end = (how: { failure?: unknown; replaced?: boolean } = {}) => {
        if (ended) return;
        ended = true;
        clearInterval(sweep);
        clearTimeout(settled);
        stop.removeEventListener('abort', onAbort);
        watch.close();
        void Promise.resolve(draining).then(() => {
          resolve({ openedAt, replaced: how.replaced === true, ...(how.failure !== undefined && !stop.aborted ? { failure: how.failure } : {}) });
        });
      };
      const onAbort = () => end();

      const drain = (sweeping: boolean) => {
        if (draining) {
          again = true;
          return;
        }
        draining = (async () => {
          let found = 0;
          do {
            again = false;
            found += await this.#takeAll(mailbox, desk);
          } while (again && !stop.aborted && !ended);
          // Letters the sweep found that no notice announced: the watch may be dead without having said so.
          if (sweeping && found > 0) end();
        })()
          .catch((error: unknown) => {
            if (!stop.aborted) end({ failure: error });
          })
          .finally(() => {
            draining = null;
          });
      };

      const watch = mailbox.watch(desk.box, desk.readKey, {
        open: () => {
          openedAt = Date.now();
          this.#reached();
          // The read key opened the box: it is there.
          this.#pairing.boxAnswered(desk.box, this.#mailboxId);
          // Open on another box than the one replaced (a new box, a new read key): the faint line no longer holds.
          if (this.#replacedAt !== null && this.#replacedBox !== desk.box) {
            this.#replacedAt = null;
            this.#linkChanged(this.#link);
          }
          drain(false);
          sweep = setInterval(() => drain(true), this.#sweepMs);
          // Held a while without being replaced: the faint 「別的地方在等信」 goes.
          settled = setTimeout(() => {
            if (ended || this.#replacedAt === null) return;
            this.#replacedAt = null;
            this.#linkChanged(this.#link);
          }, this.#waits.settled);
        },
        letters: () => drain(false),
        ended: ({ reason }) => end({ replaced: reason === 'replaced' }),
      });
      if (stop.aborted) end();
      else stop.addEventListener('abort', onAbort);
    });
  }

  #refuse(reason: string): void {
    this.counts.refused[reason] = (this.counts.refused[reason] ?? 0) + 1;
  }

  async #handle(bytes: Buffer): Promise<void> {
    try {
      const letter = readLetter(bytes);
      if (letter.kind === LETTER_KIND.hello) await this.#pairing.hello(letter);
      else if (letter.kind === LETTER_KIND.intro) await this.#pairing.intro(letter);
      else if (letter.kind === LETTER_KIND.sealed) await this.#sealed(this.#pairing.open(letter));
      else this.#refuse('wrong_kind');
    } catch (error) {
      if (error instanceof Refused) this.#refuse(error.reason);
      else if (error instanceof Error && error.name === 'LetterError') this.#refuse('not_a_letter');
      // The mailbox could not take the answer: the phone asks again in a new letter when no answer comes.
      else this.#refuse('could_not_answer');
    }
  }

  async #sealed({ device, message }: { device: DeviceRow; message: SealedMessage }): Promise<void> {
    // The phone cancelled the pairing. open() only gave this letter because it opened with this phone's own keys.
    if (message.kind === 'leave') {
      await this.#pairing.leave(device.id);
      this.counts.left++;
      return;
    }
    if (message.kind !== 'ask' || typeof message.ask !== 'string') {
      this.#refuse('not_an_ask');
      return;
    }
    const answer = await this.#answer(device, message);
    this.counts.answered++;
    await this.#pairing.send(device, { kind: 'answer', ask: message.ask, ...answer });
  }

  async #answer(device: DeviceRow, ask: Extract<SealedMessage, { kind: 'ask' }>): Promise<{ status: number; body?: unknown }> {
    try {
      if (device.state !== 'paired') throw new ApiError(403, 'not_paired_yet', 'This phone waits for a yes on the computer.');
      // The same rule as a revision header on the local API (src/core/http/server.ts refuseUnfitClient).
      if (!Number.isInteger(ask.revision) || ask.revision < 1) throw new ApiError(400, 'invalid_api_revision', 'revision must be a positive whole number.');
      if (ask.revision < OLDEST_CLIENT_REVISION) throw new ApiError(426, 'client_too_old', `This computer needs a phone app built for API revision ${OLDEST_CLIENT_REVISION} or later.`);
      if (ask.revision > API_REVISION) throw new ApiError(426, 'service_too_old', `This computer speaks API revision ${API_REVISION}; the phone app was built for ${ask.revision}.`);
      // A path, never an address: "//host/…" would be read as another host by URL.
      if (typeof ask.method !== 'string' || typeof ask.path !== 'string' || !ask.path.startsWith('/') || ask.path.startsWith('//')) throw new ApiError(400, 'invalid_ask', 'An ask has a method and a path.');
      const url = new URL(ask.path, 'http://phone.invalid');
      const method = ask.method.toUpperCase();
      // The phone's list: anything not on it never reaches the API.
      if (!PHONE_ROUTES.some((route) => route.method === method && route.path === url.pathname)) {
        throw new ApiError(403, 'not_for_phone', 'A phone cannot do this.');
      }
      const match = this.#router.match(method, url.pathname);
      if (match.kind !== 'found') throw new ApiError(404, 'not_found', 'No such call.');
      const result = await match.handler({
        params: match.params,
        query: url.searchParams,
        readJsonObject: async () => {
          if (typeof ask.body !== 'object' || ask.body === null || Array.isArray(ask.body)) throw new ApiError(400, 'invalid_json', 'The body must be a JSON object.');
          return ask.body as Record<string, unknown>;
        },
        fromOwnWindow: false,
        phoneDevice: device.id,
      });
      return result.body === undefined ? { status: result.status } : { status: result.status, body: result.body };
    } catch (error) {
      const apiError = error instanceof ApiError ? error : new ApiError(500, 'internal_error', 'Something went wrong inside the service.');
      if (!(error instanceof ApiError)) console.error('[core] phone ask failed', error);
      return { status: apiError.status, body: errorBody(apiError) };
    }
  }
}
