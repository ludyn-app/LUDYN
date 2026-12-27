// Where boxes and the gate live (the second half of the storage layer). The handler (src/mailbox.ts) only sees these
// two interfaces. memoryPlaces keeps everything in this process (tests, the local server); src/cloudflare.ts puts each
// box in its own Durable Object and the gate in one.
//
// memoryPlaces behaves like Durable Objects in the one way that matters for waiting: a box can be put to sleep. Its
// object (BoxKeeper) is thrown away; its storage and its watches stay, as Cloudflare keeps a hibernating object's
// storage and WebSockets. The next request, or a word on a watch, builds a new object from storage.

import { BoxKeeper, type TakenLetter, type Watch } from './box.ts';
import type { Who } from './address.ts';
import { Gate, type SlotCard } from './gate.ts';
import type { MailboxLimits } from './limits.ts';
import { Refusal } from './refusal.ts';
import { MemoryStorage } from './storage.ts';

export interface BoxPlace {
  open(): Promise<{ readKey: string }>;
  check(readKey: string | undefined): Promise<void>;
  addDropKey(readKey: string | undefined): Promise<{ keyId: string; dropKey: string }>;
  removeDropKey(readKey: string | undefined, keyId: string): Promise<void>;
  /** `body` is base64, or null when the letter was too big (refused once the key is checked). */
  drop(dropKey: string | undefined, body: string | null, size: number): Promise<{ id: string }>;
  take(readKey: string | undefined, waitSeconds: number, signal?: AbortSignal): Promise<{ letters: TakenLetter[] }>;
  delivered(readKey: string | undefined, upTo: number): Promise<void>;
  lastTake(dropKey: string | undefined): Promise<{ at: string | null }>;
  remove(readKey: string | undefined): Promise<void>;
  /**
   * A watch (the WebSocket upgrade request, its key in Authorization). On Cloudflare the box's Durable Object answers
   * 101 with the socket; in memory the answer is a placeholder the local server claims (MemoryPlaces.claimWatch).
   */
  watch(readKey: string | undefined, request: Request): Promise<Response>;
}

/** Pairing only: a paired computer's and phone's letters never go through the gate. */
export interface GatePlace {
  lookup(who: Who, name: string): Promise<SlotCard>;
  openAllowed(who: Who): Promise<void>;
  putSlot(box: string, name: string, dropKey: string, until: number): Promise<void>;
  clearSlot(box: string): Promise<void>;
  /** This mailbox's id (GET /v1/up). */
  mailboxId(): Promise<string>;
}

export interface Places {
  box(id: string): BoxPlace;
  gate(): GatePlace;
}

/** A box place on one BoxKeeper; `watch` is left to the caller (it depends on the runtime). */
export function placeOfKeeper(keeper: () => BoxKeeper, extra: { watch: BoxPlace['watch']; opened?(): void; removed?(): void }): BoxPlace {
  return {
    open: async () => {
      const opened = await keeper().open();
      extra.opened?.();
      return opened;
    },
    check: (readKey) => keeper().check(readKey),
    addDropKey: (readKey) => keeper().addDropKey(readKey),
    removeDropKey: (readKey, keyId) => keeper().removeDropKey(readKey, keyId),
    drop: (dropKey, body, size) => keeper().drop(dropKey, body, size),
    take: (readKey, waitSeconds, signal) => keeper().take(readKey, waitSeconds, signal),
    delivered: (readKey, upTo) => keeper().delivered(readKey, upTo),
    lastTake: (dropKey) => keeper().lastTake(dropKey),
    remove: async (readKey) => {
      await keeper().remove(readKey);
      extra.removed?.();
    },
    watch: extra.watch,
  };
}

/** A watch held by the local server or a test: something that can be told and closed, and tells when a word comes. */
export interface HeldWatch extends Watch {
  onmessage: ((text: string) => void) | null;
  onclose: ((code: number) => void) | null;
}

interface MemoryBox {
  storage: MemoryStorage;
  watches: Set<HeldWatch>;
  keeper: BoxKeeper | null;
}

export interface MemoryPlaces extends Places {
  /** Runs every alarm that is due (Cloudflare runs them by itself). */
  alarms(): Promise<void>;
  /**
   * Puts every box that is not in the middle of a request to sleep: its object goes, its storage and watches stay.
   * Returns how many were put to sleep.
   */
  hibernate(): number;
  /** How many times a box's object was built (once when opened, again after each sleep it woke from). */
  wakes(box: string): number;
  /** For the local server and tests: the box a watch answer (from handle()) was for, once; undefined for any other. */
  claimWatch(answer: Response): string | undefined;
  /**
   * Holds `watch` for a box, as Cloudflare's acceptWebSocket does: one watch per box, so an older one is closed
   * (1000, "replaced"). A word from the other end wakes the box and closes the watch (nothing is to be said on it).
   */
  attach(box: string, watch: HeldWatch): void;
  /** The watches a box holds now. */
  watchesOf(box: string): number;
  /** For tests: the storage of a box, to see what the mailbox keeps. */
  storageOf(box: string): MemoryStorage | undefined;
  /** For tests: every box opened and not removed. */
  boxIds(): string[];
  /** The gate object put away and built again on its storage, as Cloudflare does with an idle object (its memory is lost). */
  restartGate(): void;
}

export function memoryPlaces(now: () => number, limits: MailboxLimits): MemoryPlaces {
  const boxes = new Map<string, MemoryBox>();
  const wakes = new Map<string, number>();
  const answers = new WeakMap<Response, string>();
  const gateStorage = new MemoryStorage();
  let gate = new Gate(gateStorage, now, limits);

  const keeperOf = (id: string, box: MemoryBox) => () => {
    if (!box.keeper) {
      box.keeper = new BoxKeeper(box.storage, now, limits, { all: () => [...box.watches] });
      wakes.set(id, (wakes.get(id) ?? 0) + 1);
    }
    return box.keeper;
  };

  const place = (id: string, box: MemoryBox, known: boolean): BoxPlace => {
    const keeper = keeperOf(id, box);
    return placeOfKeeper(keeper, {
      // A box nobody opened is kept only once it is opened, so asking for made-up boxes leaves nothing behind.
      ...(known ? {} : { opened: () => boxes.set(id, box) }),
      removed: () => boxes.delete(id),
      watch: async (readKey) => {
        if (!known) throw new Refusal(401, 'wrong_key');
        await keeper().watchOpening(readKey);
        const answer = new Response(null, { status: 200 });
        answers.set(answer, id);
        return answer;
      },
    });
  };

  return {
    box(id) {
      const found = boxes.get(id);
      return found ? place(id, found, true) : place(id, { storage: new MemoryStorage(), watches: new Set(), keeper: null }, false);
    },
    gate: () => gate,
    async alarms() {
      for (const [id, box] of boxes) {
        const at = await box.storage.getAlarm();
        if (at !== null && at <= now() && (await keeperOf(id, box)().alarm())) boxes.delete(id);
      }
      const at = await gateStorage.getAlarm();
      if (at !== null && at <= now()) await gate.alarm();
    },
    hibernate() {
      let slept = 0;
      for (const box of boxes.values()) {
        if (box.keeper && !box.keeper.busy) {
          box.keeper = null;
          slept++;
        }
      }
      return slept;
    },
    wakes: (box) => wakes.get(box) ?? 0,
    claimWatch(answer) {
      const id = answers.get(answer);
      answers.delete(answer);
      return id;
    },
    attach(id, watch) {
      const box = boxes.get(id);
      if (!box) {
        watch.close(1000, 'box removed');
        return;
      }
      for (const older of box.watches) older.close(1000, 'replaced');
      box.watches.clear();
      box.watches.add(watch);
      watch.onmessage = () => {
        // As webSocketMessage on Cloudflare: the box wakes for it. The computer says nothing on a watch.
        keeperOf(id, box)();
        box.watches.delete(watch);
        watch.close(1008, 'nothing to say');
      };
      watch.onclose = () => {
        box.watches.delete(watch);
      };
    },
    watchesOf: (id) => boxes.get(id)?.watches.size ?? 0,
    storageOf: (id) => boxes.get(id)?.storage,
    boxIds: () => [...boxes.keys()],
    restartGate: () => void (gate = new Gate(gateStorage, now, limits)),
  };
}
