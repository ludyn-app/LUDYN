// The service that takes fix notes 回報 (docs/api/feedback.md) as a fetch handler. It does three things: takes a note,
// hands notes to the developer, says whether a note is done. The same handler runs as the Cloudflare Worker (index.ts)
// and in node (local.ts, tests).
//
// Keys come only in the Authorization header: the sender's receipt code of one note, or the developer's key. The service
// knows the developer's key only as a hash. Nothing is logged, and a refusal says only its code.

import { clientAddress } from '../../mailbox/src/address.ts';
import { base64, fromBase64, matches } from '../../mailbox/src/bytes.ts';
import { Refusal } from '../../mailbox/src/refusal.ts';
import { FEEDBACK_MAX_BYTES, isVersion, unpackSent } from '../../../src/shared/fix-note-sent.ts';
import type { Desk } from './desk.ts';
import type { FeedbackLimits } from './limits.ts';

export type DeskPlace = Pick<Desk, 'put' | 'remove' | 'states' | 'inbox' | 'fetchOne' | 'taken' | 'goneThere' | 'fixed'>;
export interface FeedbackOptions {
  desk: DeskPlace;
  limits: FeedbackLimits;
  /** SHA-256 of the developer's key, base64. Not set: nobody can fetch. */
  developerKeyHash: string | undefined;
}

/** Made by the sender: 16 random bytes for the number, 32 for the receipt code, base64url. */
const NOTE_ID = /^[A-Za-z0-9_-]{22}$/;
const RECEIPT = /^[A-Za-z0-9_-]{43}$/;

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
const empty = () => new Response(null, { status: 204, headers });
const bearer = (request: Request): string => /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1] ?? '';

/** The body, or null when it is longer than `max` (read no further than that). */
async function bodyUpTo(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get('Content-Length') ?? 0) > max) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (;;) {
    const part = await reader?.read();
    if (!part?.value) break;
    size += part.value.byteLength;
    if (size > max) {
      await reader!.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(part.value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}
async function jsonBody(request: Request): Promise<unknown> {
  const bytes = await bodyUpTo(request, 64 * 1024);
  try {
    if (bytes) return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // below
  }
  throw new Refusal(400, 'bad_body');
}
const field = (value: unknown, name: string): unknown => (value && typeof value === 'object' ? (value as Record<string, unknown>)[name] : undefined);

async function route(request: Request, { desk, limits, developerKeyHash }: FeedbackOptions): Promise<Response> {
  const [root, what, id, part, ...more] = new URL(request.url).pathname.split('/').filter(Boolean);
  const asked = `${request.method} ${what}${id === undefined ? '' : '/:id'}${part === undefined ? '' : `/${part}`}`;
  if (root !== 'v1' || more.length > 0) throw new Refusal(404, 'unknown');
  if (asked === 'GET up') return json(200, { ok: true });

  if (what === 'inbox') {
    const key = bearer(request);
    if (!developerKeyHash || !key || !(await matches(key, developerKeyHash))) throw new Refusal(401, 'wrong_key');
    if (asked === 'GET inbox') return json(200, await desk.inbox());
    if (request.method === 'POST' && id === 'gone' && part === undefined) {
      const ids = field(await jsonBody(request), 'ids');
      if (!Array.isArray(ids) || ids.length > 1000 || !ids.every((one) => typeof one === 'string' && NOTE_ID.test(one))) throw new Refusal(400, 'bad_body');
      await desk.goneThere(ids as string[]);
      return empty();
    }
    if (!id || !NOTE_ID.test(id)) throw new Refusal(404, 'unknown');
    if (asked === 'GET inbox/:id') {
      const { writing, body } = await desk.fetchOne(id);
      return new Response(fromBase64(body) as Uint8Array<ArrayBuffer>, { status: 200, headers: { ...headers, 'Content-Type': 'application/octet-stream', 'LUDYN-Writing': writing } });
    }
    if (asked === 'POST inbox/:id/taken') {
      const writing = field(await jsonBody(request), 'writing');
      if (typeof writing !== 'string') throw new Refusal(400, 'bad_body');
      await desk.taken(id, writing);
      return empty();
    }
    if (asked === 'PUT inbox/:id/fixed') {
      const version = field(await jsonBody(request), 'version');
      if (version !== null && !isVersion(version)) throw new Refusal(400, 'bad_body');
      await desk.fixed(id, version);
      return empty();
    }
    throw new Refusal(404, 'unknown');
  }

  // Only to count with; never stored (desk.ts).
  const address = clientAddress(request, undefined)?.key;
  if (!address) throw new Refusal(400, 'no_address');
  if (asked === 'POST states') {
    const notes = field(await jsonBody(request), 'notes');
    const right = Array.isArray(notes) && notes.length <= limits.statesPerAsk && notes.every((one) => NOTE_ID.test(String(field(one, 'id'))) && RECEIPT.test(String(field(one, 'receipt'))));
    if (!right) throw new Refusal(400, 'bad_body');
    return json(200, { notes: await desk.states(address, (notes as Array<{ id: string; receipt: string }>).map(({ id, receipt }) => ({ id, receipt }))) });
  }
  if (what !== 'notes' || !id || !NOTE_ID.test(id) || part !== undefined) throw new Refusal(404, 'unknown');
  const receipt = bearer(request);
  if (!RECEIPT.test(receipt)) throw new Refusal(401, 'wrong_receipt');
  if (request.method === 'PUT') {
    const body = await bodyUpTo(request, FEEDBACK_MAX_BYTES);
    if (!body) throw new Refusal(413, 'too_large');
    const sent = unpackSent(body);
    if (typeof sent === 'string') throw new Refusal(422, sent);
    await desk.put(address, id, receipt, base64(body));
    return empty();
  }
  if (request.method === 'DELETE') {
    await desk.remove(address, id, receipt);
    return empty();
  }
  throw new Refusal(404, 'unknown');
}

/** One request. Refusals carry their code, and until when for one that counts; anything else is 500 with no detail. */
export async function handle(request: Request, options: FeedbackOptions): Promise<Response> {
  try {
    return await route(request, options);
  } catch (error) {
    if (error instanceof Refusal) return json(error.status, { code: error.code, ...(error.until === undefined ? {} : { until: new Date(error.until).toISOString() }) });
    return json(500, { code: 'feedback_error' });
  }
}
