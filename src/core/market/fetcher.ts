import type { MarketSource, MarketTrouble } from '../../shared/market.ts';
import { isContact } from '../../shared/market-contact.ts';

// The one place that asks a source. Two fixed hosts, GET only, no cookie, no redirect; one request at a time per source
// with the source's own pace; a refusal is never worked around.

export const HOSTS: Record<MarketSource, string> = { wikidata: 'www.wikidata.org', cheapshark: 'www.cheapshark.com' };

export const WAIT_MS = 10_000;
export const ANSWER_MAX = 1024 * 1024;
const GAP_MS: Record<MarketSource, number> = { wikidata: 1000, cheapshark: 2000 };
/** Wikidata asks for this pause after a request that took longer than a second. */
const SLOW_MS = 1000;
const SLOW_GAP_MS = 5000;
const BUSY_RETRY_MS = 5000;
export const CHEAPSHARK_PER_HOUR = 30;
const HOUR_MS = 3_600_000;
const DEFAULT_PAUSE_MS = 5 * 60_000;
/** A Retry-After further away than this counts as this (a broken header must not shut a source for good). */
const LONGEST_PAUSE_MS = 24 * HOUR_MS;

export interface Pauses {
  get(source: MarketSource): { until: string; why: 'slow_down' | 'hourly' } | null;
  set(source: MarketSource, until: string, why: 'slow_down' | 'hourly'): void;
}

export interface FetcherOptions {
  /** The network, or a test's stand-in. */
  fetch: typeof fetch;
  /** The contact the user filled in, as it is now (a page or an address); empty: nothing goes outside. */
  contact(): string;
  version: string;
  /** Sources switched off in this build. */
  off: readonly MarketSource[];
  pauses: Pauses;
  now(): number;
  wait(ms: number): Promise<void>;
  /** The user has been told what is sent. */
  agreed(): boolean;
  /** One line for the diagnostics: never a title or an address. */
  log?(line: string): void;
}

export type Answer = { ok: true; json: unknown; at: number } | { ok: false; trouble: MarketTrouble; until?: string };
type Raw = Answer | { ok: false; trouble: 'again' };

const refused = (trouble: MarketTrouble, until?: string): Answer => ({ ok: false, trouble, ...(until ? { until } : {}) });

export class MarketFetcher {
  readonly #options: FetcherOptions;
  readonly #tail = new Map<MarketSource, Promise<unknown>>();
  /** When each source may be asked again (its pace). */
  readonly #next = new Map<MarketSource, number>();
  /** Sources that refused in this run; asked again only when the user says so. */
  readonly #blocked = new Set<MarketSource>();
  #sharkAsked: number[] = [];

  constructor(options: FetcherOptions) {
    this.#options = options;
  }

  /** Why the source would not be asked now, before any request; null when it would be. */
  closed(source: MarketSource, retry = false): Extract<Answer, { ok: false }> | null {
    const { off, contact, pauses, now, agreed } = this.#options;
    if (off.includes(source)) return { ok: false, trouble: 'off' };
    // Looked at again here, whatever the settings let through: this is what goes into the header.
    if (!isContact(contact())) return { ok: false, trouble: 'no_contact' };
    if (!agreed()) return { ok: false, trouble: 'not_agreed' };
    const pause = pauses.get(source);
    if (pause && Date.parse(pause.until) > now()) return { ok: false, trouble: pause.why, until: pause.until };
    if (this.#blocked.has(source) && !retry) return { ok: false, trouble: 'blocked' };
    return null;
  }

  /** Asks a source. `retry`: the user pressed "try again" after a refusal, so it is asked once more. */
  get(source: MarketSource, path: string, query: Record<string, string>, retry = false): Promise<Answer> {
    const run = (this.#tail.get(source) ?? Promise.resolve()).then(() => this.#ask(source, path, query, retry));
    this.#tail.set(source, run.catch(() => undefined));
    return run;
  }

  async #ask(source: MarketSource, path: string, query: Record<string, string>, retry: boolean): Promise<Answer> {
    // Looked at again here: an earlier request in the queue may have been refused meanwhile.
    const closed = this.closed(source, retry);
    if (closed) return closed;
    const url = new URL(path, `https://${HOSTS[source]}/`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    if (url.protocol !== 'https:' || url.host !== HOSTS[source]) throw new Error('market: not one of the two hosts');
    let answer = await this.#once(source, url);
    if (!answer.ok && answer.trouble === 'again') {
      await this.#options.wait(BUSY_RETRY_MS);
      answer = await this.#once(source, url);
      if (!answer.ok && answer.trouble === 'again') answer = refused('busy');
    }
    if (answer.ok) this.#blocked.delete(source);
    else if (answer.trouble === 'blocked') this.#blocked.add(source);
    return answer as Answer;
  }

  async #once(source: MarketSource, url: URL): Promise<Raw> {
    const { now, wait, pauses } = this.#options;
    if (source === 'cheapshark') {
      this.#sharkAsked = this.#sharkAsked.filter((at) => now() - at < HOUR_MS);
      if (this.#sharkAsked.length >= CHEAPSHARK_PER_HOUR) {
        const until = new Date(this.#sharkAsked[0]! + HOUR_MS).toISOString();
        pauses.set(source, until, 'hourly');
        return refused('hourly', until);
      }
    }
    const early = (this.#next.get(source) ?? 0) - now();
    if (early > 0) await wait(early);
    const started = now();
    if (source === 'cheapshark') this.#sharkAsked.push(started);
    try {
      return await this.#read(source, url);
    } finally {
      const ended = now();
      this.#next.set(source, ended + (source === 'wikidata' && ended - started > SLOW_MS ? SLOW_GAP_MS : GAP_MS[source]));
    }
  }

  async #read(source: MarketSource, url: URL): Promise<Raw> {
    const { fetch: ask, version, now, log } = this.#options;
    const contact = this.#options.contact();
    // Taken away while this request waited for its turn.
    if (!isContact(contact)) return refused('no_contact');
    let response: Response;
    let text: string | null;
    try {
      response = await ask(url.href, {
        method: 'GET',
        headers: { 'User-Agent': `LUDYN/${version} (${contact})`, Accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(WAIT_MS),
      });
      if (response.status === 401 || response.status === 403) return refused('blocked');
      if (response.status === 429) return this.#pause(source, response.headers.get('retry-after'));
      if (response.status >= 500) return { ok: false, trouble: 'again' };
      // Any other status is an answer LUDYN does not know how to read (redirects are refused by fetch itself).
      if (response.status !== 200) return refused('format_changed');
      const type = (response.headers.get('content-type') ?? '').toLowerCase();
      if (type.startsWith('text/html')) return refused('blocked');
      text = await bodyWithin(response, ANSWER_MAX);
    } catch (error) {
      const { name, cause } = error as { name?: string; cause?: { message?: string } };
      if (name === 'TimeoutError' || name === 'AbortError') return refused('timeout');
      if (/redirect/i.test(cause?.message ?? '')) return refused('blocked');
      return refused('offline');
    }
    if (text === null) {
      log?.(`market: ${source} answered more than ${ANSWER_MAX} bytes`);
      return refused('format_changed');
    }
    // A page where data should be: a wall in front of the source.
    if (text.trimStart().startsWith('<')) return refused('blocked');
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      log?.(`market: ${source} answered something that is not JSON`);
      return refused('format_changed');
    }
    if (source === 'wikidata' && json !== null && typeof json === 'object' && 'error' in json) {
      const code = String((json as { error?: { code?: unknown } }).error?.code ?? '');
      if (code === 'maxlag' || code.startsWith('internal_api_error') || code === 'readonly') return { ok: false, trouble: 'again' };
      if (code === 'ratelimited') return this.#pause(source, response.headers.get('retry-after'));
      log?.(`market: wikidata refused the request (${code.replace(/[^\w-]/g, '').slice(0, 40)})`);
      return refused('format_changed');
    }
    return { ok: true, json, at: now() };
  }

  #pause(source: MarketSource, after: string | null): Answer {
    const now = this.#options.now();
    const seconds = /^\d+$/.test(after?.trim() ?? '') ? Number(after) * 1000 : after ? Date.parse(after) - now : NaN;
    const ms = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, LONGEST_PAUSE_MS) : DEFAULT_PAUSE_MS;
    const until = new Date(now + ms).toISOString();
    this.#options.pauses.set(source, until, 'slow_down');
    return refused('slow_down', until);
  }
}

/** The body as text, or null when it is longer than `max` bytes (the rest is not read). */
async function bodyWithin(response: Response, max: number): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}
