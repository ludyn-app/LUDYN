// Talking to the mailbox (docs/api/phone.md, "The mailbox"): this computer only ever calls out to it, as the phone does.
// The mailbox relays letters between boxes and keeps them until they are taken (at most 30 days); it sees no content.
// Keys travel only in the Authorization header, never in an address; so does a pairing code's slot (LUDYN-Slot).

import type { SlotCard } from '../../shared/phone.ts';

export class MailboxError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'MailboxError';
    this.status = status;
    this.code = code;
  }
}

export interface MailLetter {
  id: string;
  body: Buffer;
}

/** What a watch reports (MailboxClient.watch). */
export interface WatchEvents {
  /** The watch is open: take whatever waits now. */
  open(): void;
  /** The mailbox says letters wait. */
  letters(): void;
  /**
   * The watch ended (it may never have opened). Not called after close(). `reason` is the mailbox's word when it closed
   * the watch: 'replaced' (another watch on the box, opened with the same read key), 'box removed'. A watch the mailbox
   * refused (401, 429 …) never opens: a WebSocket does not tell why, so the computer asks the box itself (bridge.ts).
   */
  ended(how: { opened: boolean; code: number; reason: string }): void;
}

export interface MailboxWatch {
  close(): void;
}

export interface MailboxClient {
  /**
   * The health check (GET /v1/up): whether the mailbox answers at all, and its id (random, made when the mailbox was
   * set up): another id means another mailbox behind the same address.
   */
  up(signal?: AbortSignal): Promise<string>;
  /**
   * A new box; only the read key opens it. signal: stop waiting. The mailbox may have made the box all the same; one
   * never taken from is removed after 7 days.
   */
  openBox(signal?: AbortSignal): Promise<{ box: string; readKey: string }>;
  /** Another key that may drop letters into a box (one per QR code, one per paired phone). */
  addDropKey(box: string, readKey: string): Promise<{ keyId: string; dropKey: string }>;
  removeDropKey(box: string, readKey: string, keyId: string): Promise<void>;
  drop(box: string, dropKey: string, letter: Buffer): Promise<void>;
  /**
   * How this computer waits for letters: a WebSocket to its box, the read key in Authorization. The mailbox's side
   * sleeps while nothing happens and says "letters" when one comes. Nothing is ever sent on it (a ping would wake the
   * mailbox): a lost connection is noticed when it closes, and by the computer's sweep.
   */
  watch(box: string, readKey: string, events: WatchEvents): MailboxWatch;
  /** Letters waiting in a box, oldest first; waits up to `waitSeconds` for one when there are none. */
  take(box: string, readKey: string, waitSeconds: number, signal?: AbortSignal): Promise<MailLetter[]>;
  /** The letters up to and including `upTo` were handled: the mailbox forgets them. */
  delivered(box: string, readKey: string, upTo: string): Promise<void>;
  /**
   * Puts a pairing code's slot (its first 4 symbols, random) up at the mailbox until `until`: whoever names the slot gets
   * the box and a drop key, nothing else. One slot per box; a new one replaces it. 409 `slot_taken` when another box
   * holds the same slot (pick another code).
   */
  setSlot(box: string, readKey: string, slot: string, card: { dropKey: string; until: string }): Promise<void>;
  clearSlot(box: string, readKey: string): Promise<void>;
  /** The phone's side: what a slot leads to. 404 `slot_unknown` when nothing (or nothing any more). */
  lookSlot(slot: string): Promise<SlotCard>;
  /**
   * The phone's side, with its drop key for this computer's box: when this computer last came for its letters, rounded
   * down to 5 minutes by the mailbox, or null if never. Shown as 「電腦沒開」 when it is long ago.
   */
  lastTake(box: string, dropKey: string): Promise<string | null>;
}

async function failure(response: Response): Promise<MailboxError> {
  let code = 'mailbox_error';
  try {
    const body = (await response.json()) as { code?: unknown };
    if (typeof body.code === 'string') code = body.code;
  } catch {
    // no JSON body
  }
  return new MailboxError(response.status, code, `The mailbox answered ${response.status} (${code}).`);
}

/**
 * The mailbox address a formal build may use: https only. Anything else turns the phone off ('': no mailbox), as keys
 * would travel in the clear. A development build's local fake mailbox (http://127.0.0.1) never comes through here
 * (src/main/index.ts).
 */
export function formalMailboxUrl(url: string): string {
  if (url === '') return '';
  try {
    return new URL(url).protocol === 'https:' ? url : '';
  } catch {
    return '';
  }
}

/** The mailbox at `base` (an http(s) address), over fetch. */
export function mailboxAt(base: string, fetcher: typeof fetch = fetch): MailboxClient {
  const root = base.replace(/\/+$/, '');
  const at = (box: string, rest = '') => `${root}/v1/boxes/${encodeURIComponent(box)}${rest}`;
  const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });
  const json = async <T>(response: Response): Promise<T> => {
    if (!response.ok) throw await failure(response);
    return (await response.json()) as T;
  };
  const empty = async (response: Response): Promise<void> => {
    if (!response.ok) throw await failure(response);
    await response.arrayBuffer();
  };
  return {
    async up(signal) {
      const { id } = await json<{ id?: unknown }>(await fetcher(`${root}/v1/up`, signal ? { signal } : {}));
      if (typeof id !== 'string' || id === '') throw new MailboxError(502, 'not_a_mailbox', 'The health check gave no mailbox id.');
      return id;
    },
    async openBox(signal) {
      return json(await fetcher(`${root}/v1/boxes`, { method: 'POST', ...(signal ? { signal } : {}) }));
    },
    async addDropKey(box, readKey) {
      return json(await fetcher(at(box, '/drop-keys'), { method: 'POST', headers: bearer(readKey) }));
    },
    async removeDropKey(box, readKey, keyId) {
      await empty(await fetcher(at(box, `/drop-keys/${encodeURIComponent(keyId)}`), { method: 'DELETE', headers: bearer(readKey) }));
    },
    async drop(box, dropKey, letter) {
      await empty(await fetcher(at(box, '/letters'), { method: 'POST', headers: { ...bearer(dropKey), 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(letter) }));
    },
    watch(box, readKey, events) {
      // The WebSocket built into node and Electron (undici) takes headers, so the key stays out of the address.
      const Socket = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket;
      const socket = new Socket(at(box, '/watch').replace(/^http/, 'ws'), { headers: bearer(readKey) });
      let opened = false;
      let done = false;
      socket.onopen = () => {
        opened = true;
        if (!done) events.open();
      };
      socket.onmessage = (event) => {
        if (!done && event.data === 'letters') events.letters();
      };
      socket.onerror = () => undefined;
      socket.onclose = (event) => {
        if (done) return;
        done = true;
        events.ended({ opened, code: event.code, reason: typeof event.reason === 'string' ? event.reason : '' });
      };
      return {
        close() {
          if (done) return;
          done = true;
          try {
            socket.close(1000);
          } catch {
            // never opened
          }
        },
      };
    },
    async take(box, readKey, waitSeconds, signal) {
      const answer = await json<{ letters: Array<{ id: string; body: string }> }>(
        await fetcher(at(box, `/letters?wait=${Math.max(0, Math.floor(waitSeconds))}`), { headers: bearer(readKey), ...(signal ? { signal } : {}) }),
      );
      return answer.letters.map((letter) => ({ id: letter.id, body: Buffer.from(letter.body, 'base64') }));
    },
    async delivered(box, readKey, upTo) {
      await empty(await fetcher(at(box, '/delivered'), { method: 'POST', headers: { ...bearer(readKey), 'Content-Type': 'application/json' }, body: JSON.stringify({ upTo }) }));
    },
    async setSlot(box, readKey, slot, card) {
      await empty(await fetcher(at(box, '/slot'), { method: 'PUT', headers: { ...bearer(readKey), 'Content-Type': 'application/json' }, body: JSON.stringify({ slot, dropKey: card.dropKey, until: card.until }) }));
    },
    async clearSlot(box, readKey) {
      await empty(await fetcher(at(box, '/slot'), { method: 'DELETE', headers: bearer(readKey) }));
    },
    async lookSlot(slot) {
      return json(await fetcher(`${root}/v1/slot`, { headers: { 'LUDYN-Slot': slot } }));
    },
    async lastTake(box, dropKey) {
      return (await json<{ at: string | null }>(await fetcher(at(box, '/last-take'), { headers: bearer(dropKey) }))).at;
    },
  };
}
