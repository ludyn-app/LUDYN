// The phone's side of the mailbox (docs/api/phone.md section 5), over fetch: the phone only ever calls out to it. Keys
// travel only in the Authorization header, never in an address; so does a pairing code's slot (LUDYN-Slot).
// The computer's own client is src/core/phone/mailbox.ts (Node, Buffer, WebSocket); the phone waits with long polls
// instead.

import type { SlotCard } from '../../../src/shared/phone.ts';
import { fromBase64url } from './bytes.ts';

/** The mailbox answered, with an error: `status` and its `code` (wrong_key, slot_unknown, too_many_lookups …). */
export class MailboxError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`The mailbox answered ${status} (${code}).`);
    this.name = 'MailboxError';
    this.status = status;
    this.code = code;
  }
}

/** The mailbox could not be reached (no network, no answer in time, not a mailbox). */
export class MailboxUnreachable extends Error {
  /** Nothing answered at all (no network, or no mailbox at that address), as against a mailbox that answered badly. */
  readonly noAnswer: boolean;
  constructor(why: string, noAnswer = false) {
    super(`The mailbox could not be reached: ${why}`);
    this.name = 'MailboxUnreachable';
    this.noAnswer = noAnswer;
  }
}

export interface MailLetter {
  id: string;
  body: Uint8Array;
}

/** The calls the phone makes. Every one throws MailboxError or MailboxUnreachable. */
export interface PhoneMailbox {
  /** Where the computer's box is for a code's slot (404 slot_unknown: none, or none any more). */
  lookSlot(slot: string): Promise<SlotCard>;
  /** The phone's own box; only the read key opens it. */
  openBox(): Promise<{ box: string; readKey: string }>;
  /** A key that may drop letters into the phone's box: the computer gets it in the hello. */
  addDropKey(box: string, readKey: string): Promise<{ keyId: string; dropKey: string }>;
  drop(box: string, dropKey: string, letter: Uint8Array): Promise<void>;
  /** Letters waiting, oldest first; waits up to `waitSeconds` (at most 25) when there are none. */
  take(box: string, readKey: string, waitSeconds: number, signal?: AbortSignal): Promise<MailLetter[]>;
  delivered(box: string, readKey: string, upTo: string): Promise<void>;
  /** When the computer last came for its letters, rounded down to 5 minutes by the mailbox; null if never. */
  lastTake(box: string, dropKey: string): Promise<string | null>;
  /** Removes the phone's box (pairing given up, or ended). */
  removeBox(box: string, readKey: string): Promise<void>;
}

/** How long one call may take before it counts as unreachable (the computer's limit too). */
export const CALL_MS = 15_000;

/** The mailbox at `base`, over fetch. `fetcher` is for tests. */
export function mailboxAt(base: string, fetcher: typeof fetch = fetch): PhoneMailbox {
  const root = base.replace(/\/+$/, '');
  const at = (box: string, rest = '') => `${root}/v1/boxes/${encodeURIComponent(box)}${rest}`;
  const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

  async function call(url: string, init: RequestInit, ms: number, outer?: AbortSignal): Promise<Response> {
    const timer = new AbortController();
    const stop = setTimeout(() => timer.abort(), ms);
    const onOuter = () => timer.abort();
    outer?.addEventListener('abort', onOuter);
    try {
      return await fetcher(url, { ...init, signal: timer.signal });
    } catch (error) {
      if (outer?.aborted) throw error;
      throw new MailboxUnreachable(error instanceof Error ? error.message : String(error), true);
    } finally {
      clearTimeout(stop);
      outer?.removeEventListener('abort', onOuter);
    }
  }

  async function failed(response: Response): Promise<never> {
    let code = 'mailbox_error';
    try {
      const body = (await response.json()) as { code?: unknown };
      if (typeof body.code === 'string') code = body.code;
    } catch {
      // no JSON body
    }
    // Something other than the mailbox (a captive portal, a proxy) is not the mailbox refusing.
    if (response.status >= 500 || code === 'mailbox_error') throw new MailboxUnreachable(`HTTP ${response.status}`);
    throw new MailboxError(response.status, code);
  }

  async function json<T>(response: Response): Promise<T> {
    if (!response.ok) await failed(response);
    try {
      return (await response.json()) as T;
    } catch {
      throw new MailboxUnreachable('not a mailbox answer');
    }
  }

  async function empty(response: Response): Promise<void> {
    if (!response.ok) await failed(response);
  }

  return {
    async lookSlot(slot) {
      const card = await json<Partial<SlotCard>>(await call(`${root}/v1/slot`, { headers: { 'LUDYN-Slot': slot } }, CALL_MS));
      if (typeof card.box !== 'string' || typeof card.dropKey !== 'string' || typeof card.until !== 'string') throw new MailboxUnreachable('not a mailbox answer');
      return card as SlotCard;
    },
    async openBox() {
      return json(await call(`${root}/v1/boxes`, { method: 'POST' }, CALL_MS));
    },
    async addDropKey(box, readKey) {
      return json(await call(at(box, '/drop-keys'), { method: 'POST', headers: bearer(readKey) }, CALL_MS));
    },
    async drop(box, dropKey, letter) {
      // An ArrayBuffer of its own: React Native's fetch sends an ArrayBuffer body as bytes.
      const body = letter.slice().buffer;
      await empty(await call(at(box, '/letters'), { method: 'POST', headers: { ...bearer(dropKey), 'Content-Type': 'application/octet-stream' }, body }, CALL_MS));
    },
    async take(box, readKey, waitSeconds, signal) {
      const wait = Math.max(0, Math.min(25, Math.floor(waitSeconds)));
      const answer = await json<{ letters?: Array<{ id: string; body: string }> }>(
        await call(at(box, `/letters?wait=${wait}`), { headers: bearer(readKey) }, wait * 1000 + CALL_MS, signal),
      );
      return (answer.letters ?? []).map((letter) => ({ id: letter.id, body: fromBase64url(letter.body) }));
    },
    async delivered(box, readKey, upTo) {
      await empty(await call(at(box, '/delivered'), { method: 'POST', headers: { ...bearer(readKey), 'Content-Type': 'application/json' }, body: JSON.stringify({ upTo }) }, CALL_MS));
    },
    async lastTake(box, dropKey) {
      return (await json<{ at: string | null }>(await call(at(box, '/last-take'), { headers: bearer(dropKey) }, CALL_MS))).at;
    },
    async removeBox(box, readKey) {
      await empty(await call(at(box), { method: 'DELETE', headers: bearer(readKey) }, CALL_MS));
    },
  };
}
