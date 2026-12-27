// Calling the mailbox Worker's handler directly (cloud/mailbox/src/mailbox.ts), with its places in memory and a clock
// the test moves. Requests are Web Requests, as Cloudflare hands them to the Worker.
import { LIMITS, type MailboxLimits } from '../../cloud/mailbox/src/limits.ts';
import { IsolateGuard } from '../../cloud/mailbox/src/isolate.ts';
import { handle } from '../../cloud/mailbox/src/mailbox.ts';
import { memoryPlaces, type HeldWatch, type MemoryPlaces, type Places } from '../../cloud/mailbox/src/places.ts';

/** A watch held in a test: what it was told, and how it was closed. */
export interface TestWatch extends HeldWatch {
  told: string[];
  closed: { code: number; reason: string } | null;
  /** The other end says something (the computer never should). */
  say(text: string): void;
  /** The other end goes away. */
  drop(): void;
}

export function testWatch(): TestWatch {
  const watch: TestWatch = {
    told: [],
    closed: null,
    onmessage: null,
    onclose: null,
    send(text) {
      if (watch.closed) throw new Error('closed');
      watch.told.push(text);
    },
    close(code = 1000, reason = '') {
      if (watch.closed) return;
      watch.closed = { code, reason };
      watch.onclose?.(code);
    },
    say(text) {
      watch.onmessage?.(text);
    },
    drop() {
      if (watch.closed) return;
      watch.closed = { code: 1006, reason: '' };
      watch.onclose?.(1006);
    },
  };
  return watch;
}

export interface Ask {
  key?: string;
  body?: Uint8Array | string | Record<string, unknown>;
  headers?: Record<string, string>;
  /** The address Cloudflare's edge saw (CF-Connecting-IP). */
  from?: string;
}

export interface Answer {
  status: number;
  body: any;
  headers: Headers;
}

export function mailboxForTest(options: { limits?: Partial<MailboxLimits>; proxyKey?: string; places?: (now: () => number, limits: MailboxLimits) => Places; stoppedAt?: number; guard?: boolean } = {}) {
  let shift = 0;
  // stoppedAt: the clock stands there and moves only by advance() (rate-limit windows start on the minute and the hour).
  const now = () => (options.stoppedAt ?? Date.now()) + shift;
  const limits = { ...LIMITS, ...options.limits };
  const base = (options.places ?? memoryPlaces)(now, limits);
  // Every call that reaches the gate, by name (to see what does and does not go through it).
  const gateCalls: string[] = [];
  const counted = (name: 'lookup' | 'openAllowed' | 'putSlot' | 'clearSlot' | 'mailboxId') =>
    (...args: unknown[]) => {
      gateCalls.push(name);
      return (base.gate()[name] as (...values: unknown[]) => Promise<never>)(...args);
    };
  const places: Places = Object.assign(Object.create(base) as Places, {
    gate: () => ({ lookup: counted('lookup'), openAllowed: counted('openAllowed'), putSlot: counted('putSlot'), clearSlot: counted('clearSlot'), mailboxId: counted('mailboxId') }),
  });
  // One Worker instance's own memory, as in production (src/isolate.ts); off to see the gate alone.
  const guard = options.guard === false ? undefined : new IsolateGuard(now, limits);
  const ask = async (method: string, path: string, ask: Ask = {}): Promise<Answer> => {
    const headers = new Headers(ask.headers);
    if (ask.key !== undefined) headers.set('Authorization', `Bearer ${ask.key}`);
    headers.set('CF-Connecting-IP', ask.from ?? '203.0.113.7');
    let body: BodyInit | undefined;
    if (ask.body instanceof Uint8Array) body = new Uint8Array(ask.body);
    else if (typeof ask.body === 'string') body = ask.body;
    else if (ask.body !== undefined) {
      body = JSON.stringify(ask.body);
      headers.set('Content-Type', 'application/json');
    }
    const response = await handle(new Request(`https://mailbox.test${path}`, { method, headers, ...(body !== undefined ? { body } : {}) }), {
      places,
      limits,
      ...(guard ? { guard } : {}),
      ...(options.proxyKey ? { proxyKey: options.proxyKey } : {}),
    });
    const claimed = (base as MemoryPlaces).claimWatch?.(response);
    if (claimed !== undefined) return { status: 101, body: { box: claimed }, headers: response.headers };
    const text = await response.text();
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text), headers: response.headers };
  };
  return {
    ask,
    places: base as MemoryPlaces,
    gateCalls,
    limits,
    advance: (ms: number) => void (shift += ms),
    /** Opens a watch on `box` with `key` (an upgrade request); held as the local server holds one. */
    async watch(box: string, key: string | undefined, from?: string): Promise<{ answer: Answer; watch: TestWatch | null }> {
      const answer = await ask('GET', `/v1/boxes/${box}/watch`, { ...(key !== undefined ? { key } : {}), headers: { Upgrade: 'websocket' }, ...(from ? { from } : {}) });
      if (answer.status !== 101) return { answer, watch: null };
      const watch = testWatch();
      (base as MemoryPlaces).attach(answer.body.box, watch);
      return { answer, watch };
    },
    /** A new box with one drop key. */
    async box() {
      const opened = (await ask('POST', '/v1/boxes')).body as { box: string; readKey: string };
      const drop = (await ask('POST', `/v1/boxes/${opened.box}/drop-keys`, { key: opened.readKey })).body as { keyId: string; dropKey: string };
      return { ...opened, ...drop };
    },
  };
}
