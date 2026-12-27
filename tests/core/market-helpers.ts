import path from 'node:path';
import type { CoreOptions } from '../../src/core/index.ts';
import { readStandIn, standInFetch, type StandInFile } from '../../src/core/market/stand-in.ts';
import type { MarketFact, MarketField, MarketGame } from '../../src/shared/market.ts';
import { call, startTestCore, type TestCore } from './helpers.ts';

// A stand-in for the two sources (tests/fixtures/market/stand-in.json: invented games). No test may reach the network:
// the real fetch is replaced by one that throws, and the stand-in is handed to core.

export const STAND_IN_FILE = path.join(import.meta.dirname, '..', 'fixtures', 'market', 'stand-in.json');
export const CONTACT = 'https://ludyn.example.invalid/contact';
export const KITCHEN = 'Q90000001';
export const TRUCK = 'Q90000003';

const realFetch = globalThis.fetch;
/** The real fetch, for a server of the test's own on this computer only. */
export const localFetch = (async (url: string, init?: RequestInit) => {
  if (new URL(url).hostname !== '127.0.0.1') throw new Error('a test reached for the real network');
  return realFetch(url, init);
}) as typeof fetch;

globalThis.fetch = (() => {
  throw new Error('a test reached for the real network');
}) as unknown as typeof fetch;

export interface Outside {
  /** Everything asked, decoded. */
  asked: string[];
  requests: Array<{ url: string; init: RequestInit }>;
  waited: number[];
  clock: number;
  /** Answers put before the file's. */
  first: StandInFile['answers'];
  offline: boolean;
  /** Throws this instead of answering. */
  failing: Error | null;
  /** How long one answer takes. */
  takes: number;
  market: NonNullable<CoreOptions['market']>;
}

export function outside(more: Partial<Pick<NonNullable<CoreOptions['market']>, 'cheapshark'>> = {}): Outside {
  const file = readStandIn(STAND_IN_FILE);
  const world: Outside = { asked: [], requests: [], waited: [], clock: Date.parse('2026-12-19T06:31:00.000Z'), first: [], offline: false, failing: null, takes: 0, market: null as never };
  const answer = standInFetch(() => ({ ...file, answers: [...world.first, ...file.answers], ...(world.offline ? { connection: 'offline' as const } : {}) }));
  world.market = {
    cheapshark: true,
    ...more,
    now: () => world.clock,
    wait: async (ms) => {
      world.waited.push(ms);
      world.clock += ms;
    },
    fetch: (async (url: string, init: RequestInit) => {
      world.requests.push({ url, init });
      world.asked.push(decodeURIComponent(url.replace(/\+/g, ' ')));
      world.clock += world.takes;
      if (world.failing) throw world.failing;
      return answer(url, init);
    }) as typeof fetch,
  };
  return world;
}

export async function marketCore(world: Outside, options: Partial<CoreOptions> = {}, agreed = true): Promise<TestCore> {
  const core = await startTestCore({ market: world.market, appVersion: '9.9.9', ...options });
  await set(core, { 'market.contact': CONTACT });
  if (agreed) await agree(core);
  return core;
}

export const set = (core: TestCore, values: Record<string, unknown>) => call(core, '/settings?scope=global', { method: 'PATCH', body: { values } });
export const agree = (core: TestCore) => set(core, { 'market.lookupsAgreed': true });
export const search = (core: TestCore, title: string, more: Record<string, unknown> = {}) => call(core, '/market/search', { method: 'POST', body: { title, ...more } });
export const games = async (core: TestCore, keys: string[], more: Record<string, unknown> = {}): Promise<MarketGame[]> => {
  const answer = await call(core, '/market/games', { method: 'POST', body: { games: keys, ...more } });
  if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
  return answer.body.games;
};
export const fact = (game: MarketGame, field: MarketField): MarketFact => game.facts.find((one) => one.field === field)!;
