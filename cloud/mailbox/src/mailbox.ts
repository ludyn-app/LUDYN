// The phone mailbox as a fetch handler (docs/api/phone.md section 5). It only relays letters it cannot read, keeps a
// letter until it is taken and marked delivered or until 30 days pass, limits how much one box holds, and takes keys
// only from the Authorization header, never from an address. A health check names nothing. The computer waits for
// letters on a watch (GET …/watch, a hibernating WebSocket). The same handler runs as the Cloudflare Worker
// (src/index.ts) and in node (src/local.ts, tests).

import { clientAddress, type Who } from './address.ts';
import { appLinksPlace } from './app-links.ts';
import { base64, fresh } from './bytes.ts';
import { SLOT_NAME } from './gate.ts';
import { IsolateGuard } from './isolate.ts';
import type { MailboxLimits } from './limits.ts';
import type { Places } from './places.ts';
import { Refusal, wrongKey } from './refusal.ts';

export interface MailboxOptions {
  places: Places;
  limits: MailboxLimits;
  /** The key our own reverse proxy sends (src/address.ts); unset: no request is from a proxy of ours. */
  proxyKey?: string;
  /** This Worker instance's own refusals and rough counts (src/isolate.ts); one per instance, kept across requests. */
  guard?: IsolateGuard;
  /** The phone app's signing certificates for its App Links statement (src/app-links.ts); none: not served. */
  phoneCerts?: string[];
}

/** Asks the gate, unless this instance already knows the answer is a refusal; remembers a refusal that holds a while. */
async function viaGate<T>(guard: IsolateGuard | undefined, holds: string[], work: () => Promise<T>): Promise<T> {
  guard?.check(holds);
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refusal) guard?.remember(error);
    throw error;
  }
}

const BOX_ID = /^[A-Za-z0-9_-]{1,64}$/;

const headers = { 'Cache-Control': 'no-store' };
const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
const empty = (status: number) => new Response(null, { status, headers });

function bearer(request: Request): string | undefined {
  const header = request.headers.get('Authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : undefined;
}

/** The body, or null when it is longer than `max` (read no further than that). */
async function bodyUpTo(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('Content-Length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const bytes = await bodyUpTo(request, 4096);
  if (bytes === null) throw new Refusal(400, 'bad_body');
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // below
  }
  throw new Refusal(400, 'bad_body');
}

async function route(request: Request, options: MailboxOptions): Promise<Response> {
  const { places, limits } = options;
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const method = request.method;

  // The App Links statement and the page the QR link opens (src/app-links.ts): no keys, nothing kept, not counted.
  const place = appLinksPlace(method, url.pathname, options.phoneCerts ?? []);
  if (place) return place;
  if (method === 'GET' && url.pathname === '/v1/up') {
    // The health check says which mailbox this is (Gate.mailboxId): a computer tells a lost box from a whole other one.
    const guard = options.guard;
    const id = guard?.mailboxId ?? (await places.gate().mailboxId());
    if (guard) guard.mailboxId = id;
    return json(200, { id });
  }
  const who: Who | null = clientAddress(request, options.proxyKey);
  if (who === null) throw new Refusal(400, 'no_address');
  const guard = options.guard;
  if (method === 'GET' && url.pathname === '/v1/slot') {
    // A name that cannot be a slot finds nothing: answered here, not counted, the gate not asked.
    const name = request.headers.get('LUDYN-Slot') ?? '';
    if (!SLOT_NAME.test(name)) throw new Refusal(404, 'slot_unknown');
    return json(200, await viaGate(guard, [`lookup:${who.key}`, `lookup:${who.wide}`], () => places.gate().lookup(who, name)));
  }
  if (parts[0] !== 'v1' || parts[1] !== 'boxes') throw new Refusal(404, 'unknown');
  if (parts.length === 2 && method === 'POST') {
    await viaGate(guard, [`box:${who.key}`, `box:${who.wide}`], () => places.gate().openAllowed(who));
    const id = fresh(16);
    const { readKey } = await places.box(id).open();
    return json(201, { box: id, readKey });
  }
  if (parts.length < 3) throw new Refusal(404, 'unknown');

  // A box's routes never go through the gate (paired letters keep flowing whatever happens to it); this instance
  // counts them per address, roughly (src/isolate.ts).
  guard?.boxRequest(who);
  const id = parts[2] ?? '';
  if (!BOX_ID.test(id)) throw wrongKey();
  const box = places.box(id);
  const key = bearer(request);
  const what = parts.slice(3).join('/');

  if (what === 'letters' && method === 'POST') {
    const body = await bodyUpTo(request, limits.letterMaxBytes);
    const dropped = await box.drop(key, body === null ? null : base64(body), body?.byteLength ?? limits.letterMaxBytes + 1);
    return json(201, dropped);
  }
  if (what === 'letters' && method === 'GET') {
    const wait = Number(url.searchParams.get('wait') ?? 0);
    return json(200, await box.take(key, Number.isFinite(wait) ? wait : 0, request.signal));
  }
  if (what === 'last-take' && method === 'GET') return json(200, await box.lastTake(key));
  if (what === 'watch' && method === 'GET') {
    // The computer's way to wait: a WebSocket the box holds while it sleeps. Counted by the box.
    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') throw new Refusal(426, 'upgrade_required');
    return box.watch(key, request);
  }
  if (what === 'delivered' && method === 'POST') {
    await box.check(key);
    const upTo = Number((await jsonBody(request))['upTo']);
    if (!Number.isFinite(upTo)) throw new Refusal(400, 'bad_body');
    await box.delivered(key, upTo);
    return empty(204);
  }
  if (what === 'drop-keys' && method === 'POST') return json(201, await box.addDropKey(key));
  if (parts[3] === 'drop-keys' && parts.length === 5 && method === 'DELETE') {
    await box.removeDropKey(key, parts[4]!);
    return empty(204);
  }
  if (what === 'slot' && method === 'PUT') {
    await box.check(key);
    const input = await jsonBody(request);
    const until = Date.parse(String(input['until']));
    if (typeof input['slot'] !== 'string' || !SLOT_NAME.test(input['slot']) || typeof input['dropKey'] !== 'string' || Number.isNaN(until)) throw new Refusal(400, 'bad_body');
    await places.gate().putSlot(id, input['slot'], input['dropKey'], until);
    return empty(204);
  }
  if (what === 'slot' && method === 'DELETE') {
    await box.check(key);
    await places.gate().clearSlot(id);
    return empty(204);
  }
  if (parts.length === 3 && method === 'DELETE') {
    await box.remove(key);
    // Its pairing slot, if any, goes too; if the gate cannot be reached the slot still ends within its 10 minutes, and
    // removing the box does not depend on the gate.
    await places.gate().clearSlot(id).catch(() => undefined);
    return empty(204);
  }
  throw new Refusal(404, 'unknown');
}

/** One request to the mailbox. Refusals carry their code; anything else is 500 with no detail. */
export async function handle(request: Request, options: MailboxOptions): Promise<Response> {
  try {
    return await route(request, options);
  } catch (error) {
    if (error instanceof Refusal) return json(error.status, { code: error.code });
    return json(500, { code: 'mailbox_error' });
  }
}
