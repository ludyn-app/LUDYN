// The Worker (cloud/feedback/wrangler.toml points here): the handler (service.ts) with its desk in one Durable Object.
import { Refusal } from '../../mailbox/src/refusal.ts';
import type { KeyValueStorage } from '../../mailbox/src/storage.ts';
import { Desk } from './desk.ts';
import { LIMITS } from './limits.ts';
import { handle, type DeskPlace } from './service.ts';

const CALLS = ['put', 'remove', 'states', 'inbox', 'fetchOne', 'taken', 'goneThere', 'fixed'] as const;
type Call = { op: (typeof CALLS)[number]; args: unknown[] };

export class FeedbackDesk {
  readonly #desk: Desk;
  constructor(state: { storage: KeyValueStorage }) {
    this.#desk = new Desk(state.storage, Date.now, LIMITS);
  }
  async fetch(request: Request): Promise<Response> {
    const { op, args } = (await request.json()) as Call;
    if (!CALLS.includes(op)) return Response.json({ refusal: { status: 404, code: 'unknown' } });
    try {
      const value = await (this.#desk[op] as (...values: unknown[]) => Promise<unknown>).apply(this.#desk, args);
      return Response.json({ value: value ?? null });
    } catch (error) {
      if (error instanceof Refusal) return Response.json({ refusal: { status: error.status, code: error.code, hold: error.hold, until: error.until } });
      throw error;
    }
  }
  alarm(): Promise<void> {
    return this.#desk.alarm();
  }
}

export interface FeedbackEnv {
  DESK: { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };
  /** Secret: SHA-256 of the developer's key, base64. */
  DEVELOPER_KEY_HASH?: string;
}

/** The desk behind its Durable Object. */
export function deskOf(env: FeedbackEnv): DeskPlace {
  const call =
    (op: Call['op']) =>
    async (...args: unknown[]): Promise<never> => {
      const answer = await env.DESK.get(env.DESK.idFromName('desk')).fetch(new Request(`https://feedback.internal/${op}`, { method: 'POST', body: JSON.stringify({ op, args } satisfies Call) }));
      const { value, refusal } = (await answer.json()) as { value?: never; refusal?: { status: number; code: string; hold?: string; until?: number } };
      if (refusal) throw new Refusal(refusal.status, refusal.code, refusal.until === undefined ? undefined : { hold: refusal.hold ?? '', until: refusal.until });
      return value as never;
    };
  return Object.fromEntries(CALLS.map((op) => [op, call(op)])) as unknown as DeskPlace;
}

export default {
  fetch(request: Request, env: FeedbackEnv): Promise<Response> {
    return handle(request, { desk: deskOf(env), limits: LIMITS, developerKeyHash: env.DEVELOPER_KEY_HASH });
  },
};
