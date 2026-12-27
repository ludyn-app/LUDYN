// The mailbox on Cloudflare: each box is its own Durable Object (MailboxBox), the gate is one Durable Object
// (MailboxGate). Each is one object in the whole world with its own storage, so a box's limits and the gate's counts
// hold everywhere. One object can still have several requests under way: they take turns only while storage is read or
// written, and may interleave wherever the code waits for anything else. So BoxKeeper and Gate each run their changes
// one at a time behind their own lock, rather than count on the object to do it. The Worker (src/index.ts) reaches them
// with fetch, carrying a call as JSON: nothing here needs a Cloudflare package (the few types used are written below,
// as far as the mailbox uses them).
//
// Waiting: the computer holds a watch on its box, a WebSocket the box accepts with the Hibernation API
// (state.acceptWebSocket, never accept()). While nothing happens the object sleeps and is not billed for duration; a
// letter dropped (an HTTP request) wakes it, and it tells the watch "letters". Nothing pings: a ping would wake it. A
// box keeps no state outside storage, so the object built on waking is the same box.
//
// Durable Object storage is passed to BoxKeeper and Gate as it is: it has the KeyValueStorage methods (src/storage.ts).

import { BoxKeeper, type Watch } from './box.ts';
import { Gate } from './gate.ts';
import { LIMITS } from './limits.ts';
import type { BoxPlace, GatePlace, Places } from './places.ts';
import { Refusal } from './refusal.ts';
import type { KeyValueStorage } from './storage.ts';

/** A WebSocket as a Durable Object holds it. */
export type HibernatingSocket = Watch;

/** The parts of Cloudflare's Durable Object types the mailbox uses. */
export interface DurableObjectStateLike {
  storage: KeyValueStorage;
  /** The Hibernation API: the object may sleep while it holds the socket. */
  acceptWebSocket(socket: HibernatingSocket, tags?: string[]): void;
  getWebSockets(tag?: string): HibernatingSocket[];
}
export interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}
export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

export interface MailboxEnv {
  BOXES: DurableObjectNamespaceLike;
  GATE: DurableObjectNamespaceLike;
  /** Secret, set only if a reverse proxy of ours is put in front (src/address.ts). */
  PROXY_KEY?: string;
  /** The phone app's signing certificate SHA-256 (one or more, comma-separated), set at deploy (src/app-links.ts). */
  PHONE_CERT_SHA256?: string;
}

/**
 * What only Cloudflare's runtime has: a WebSocketPair, and a Response with status 101 that carries the client end.
 * Tests swap these (node cannot make either).
 */
export const runtime = {
  pair(): [HibernatingSocket, HibernatingSocket] {
    const Pair = (globalThis as unknown as { WebSocketPair: new () => Record<0 | 1, HibernatingSocket> }).WebSocketPair;
    const pair = new Pair();
    return [pair[0], pair[1]];
  },
  upgraded(client: HibernatingSocket): Response {
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  },
};

type Call = { op: string; args: unknown[] };

async function answer(work: () => Promise<unknown>): Promise<Response> {
  try {
    const value = await work();
    return Response.json({ value: value === undefined ? null : value });
  } catch (error) {
    if (error instanceof Refusal) return Response.json({ refusal: { status: error.status, code: error.code, hold: error.hold ?? null, until: error.until ?? null } });
    throw error;
  }
}

async function call<T>(stub: DurableObjectStubLike, op: string, args: unknown[], signal?: AbortSignal): Promise<T> {
  const response = await stub.fetch(new Request(`https://mailbox.internal/${op}`, { method: 'POST', body: JSON.stringify({ op, args } satisfies Call), ...(signal ? { signal } : {}) }));
  const result = (await response.json()) as { value?: T; refusal?: { status: number; code: string; hold: string | null; until: number | null } };
  const refusal = result.refusal;
  if (refusal) throw new Refusal(refusal.status, refusal.code, refusal.hold !== null && refusal.until !== null ? { hold: refusal.hold, until: refusal.until } : undefined);
  return result.value as T;
}

const BOX_CALLS = ['open', 'check', 'addDropKey', 'removeDropKey', 'drop', 'take', 'delivered', 'lastTake', 'remove'];

/** One box, as a Durable Object. */
export class MailboxBox {
  readonly #state: DurableObjectStateLike;
  readonly #keeper: BoxKeeper;

  constructor(state: DurableObjectStateLike) {
    this.#state = state;
    this.#keeper = new BoxKeeper(state.storage, Date.now, LIMITS, { all: () => state.getWebSockets() });
  }

  async fetch(request: Request): Promise<Response> {
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() === 'websocket') return this.#watch(request);
    const { op, args } = (await request.json()) as Call;
    if (!BOX_CALLS.includes(op)) return answer(async () => Promise.reject(new Refusal(404, 'unknown')));
    const keeper = this.#keeper as unknown as Record<string, (...values: unknown[]) => Promise<unknown>>;
    // take waits for a letter: it stops waiting if the Worker's request to this box is given up.
    return answer(() => (op === 'take' ? this.#keeper.take(args[0] as string | undefined, Number(args[1]), request.signal) : keeper[op]!.apply(this.#keeper, args)));
  }

  /** A watch: the read key in Authorization; one watch per box, so an older one (a computer gone silent) is closed. */
  async #watch(request: Request): Promise<Response> {
    const header = request.headers.get('Authorization') ?? '';
    try {
      await this.#keeper.watchOpening(header.startsWith('Bearer ') ? header.slice(7) : undefined);
    } catch (error) {
      if (error instanceof Refusal) return Response.json({ code: error.code }, { status: error.status, headers: { 'Cache-Control': 'no-store' } });
      throw error;
    }
    for (const older of this.#state.getWebSockets()) {
      try {
        older.close(1000, 'replaced');
      } catch {
        // gone already
      }
    }
    const [client, server] = runtime.pair();
    this.#state.acceptWebSocket(server);
    return runtime.upgraded(client);
  }

  /** The computer says nothing on a watch; anything it sends ends it (and waking for it is the only cost). */
  async webSocketMessage(socket: HibernatingSocket): Promise<void> {
    socket.close(1008, 'nothing to say');
  }

  async webSocketClose(socket: HibernatingSocket, code: number): Promise<void> {
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code, 'closed');
    } catch {
      // already closed
    }
  }

  async webSocketError(): Promise<void> {
    // The runtime closes it; the computer reconnects.
  }

  async alarm(): Promise<void> {
    await this.#keeper.alarm();
  }
}

/** The gate, as one Durable Object. */
export class MailboxGate {
  readonly #gate: Gate;

  constructor(state: { storage: KeyValueStorage }) {
    this.#gate = new Gate(state.storage, Date.now, LIMITS);
  }

  async fetch(request: Request): Promise<Response> {
    const { op, args } = (await request.json()) as Call;
    const gate = this.#gate as unknown as Record<string, (...values: unknown[]) => Promise<unknown>>;
    if (!['lookup', 'openAllowed', 'putSlot', 'clearSlot', 'mailboxId'].includes(op)) return answer(async () => Promise.reject(new Refusal(404, 'unknown')));
    return answer(() => gate[op]!.apply(this.#gate, args));
  }

  async alarm(): Promise<void> {
    await this.#gate.alarm();
  }
}

/** Places on Durable Objects: a box's object is named by its id; the gate is the one named "gate". */
export function durablePlaces(env: MailboxEnv): Places {
  const gateStub = () => env.GATE.get(env.GATE.idFromName('gate'));
  const gate: GatePlace = {
    lookup: (who, name) => call(gateStub(), 'lookup', [who, name]),
    openAllowed: (who) => call(gateStub(), 'openAllowed', [who]),
    putSlot: (box, name, dropKey, until) => call(gateStub(), 'putSlot', [box, name, dropKey, until]),
    clearSlot: (box) => call(gateStub(), 'clearSlot', [box]),
    mailboxId: () => call(gateStub(), 'mailboxId', []),
  };
  return {
    box(id): BoxPlace {
      const stub = env.BOXES.get(env.BOXES.idFromName(id));
      return {
        open: () => call(stub, 'open', []),
        check: (readKey) => call(stub, 'check', [readKey ?? null]),
        addDropKey: (readKey) => call(stub, 'addDropKey', [readKey ?? null]),
        removeDropKey: (readKey, keyId) => call(stub, 'removeDropKey', [readKey ?? null, keyId]),
        drop: (dropKey, body, size) => call(stub, 'drop', [dropKey ?? null, body, size]),
        take: (readKey, waitSeconds, signal) => call(stub, 'take', [readKey ?? null, waitSeconds], signal),
        delivered: (readKey, upTo) => call(stub, 'delivered', [readKey ?? null, upTo]),
        lastTake: (dropKey) => call(stub, 'lastTake', [dropKey ?? null]),
        remove: (readKey) => call(stub, 'remove', [readKey ?? null]),
        // The upgrade request itself goes to the box's object, which answers 101 with the socket.
        watch: (_readKey, request) => stub.fetch(request),
      };
    },
    gate: () => gate,
  };
}
