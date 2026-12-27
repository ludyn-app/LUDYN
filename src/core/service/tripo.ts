import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Tripo's web API, only as much of it as one asset order needs. Written from its public documentation as read on
// 2026-12-19; nothing here has been tried against the real service.
// - The key goes to Tripo's own address only, in a header, and never along a redirect. It is in no error, and neither are
//   the addresses of the finished files: those are signed, so whoever has one can download the file.
// - Making a job costs money and the documentation names no way to send one twice safely, so an answer that does not come
//   is "not sure" (TripoUnsure), never sent again by itself. tripo-jobs.ts keeps the job and asks about it.
// - The upload page of the documentation was not read: the form field "file" and the answer's "file_token" are to be
//   checked before the first real order.

export const TRIPO_BASE = 'https://openapi.tripo3d.ai/v3';
/** The terms the user reads before adding a service member that uses it. */
export const TRIPO_TERMS = 'https://developers.tripo3d.ai/en/terms';
export const TRIPO_MODEL = 'v3.1-20260211';
export const TRIPO_PROMPT_LIMIT = 1024;
/** Tripo's range for its low-poly option, in triangles. */
export const TRIPO_LOW_POLY = { min: 500, max: 20_000 } as const;
export const TRIPO_PICTURE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const TRIPO_PICTURE_BYTES = 20 * 1024 * 1024;

const ANSWER_MS = 30_000;
const UPLOAD_MS = 5 * 60_000;
const ANSWER_BYTES = 1024 * 1024;
const REDIRECTS = 3;

/** What one order asks for: from words, or from one picture. */
export interface TripoOrder {
  /** The words; with a picture they are only LUDYN's own record. */
  prompt: string;
  picture: { name: string; type: string } | null;
  texture: boolean;
  lowPoly: boolean;
  /** The most triangles; null leaves it to Tripo. */
  faces: number | null;
}

/** Why Tripo did not do what was asked; the window has its own sentence for each. */
export type TripoWhy = 'key' | 'balance' | 'busy' | 'content' | 'picture' | 'request' | 'not_found' | 'expired' | 'offline' | 'server' | 'answer';

/** Asked and answered no, or never reached Tripo: nothing was made and nothing is charged. */
export class TripoRefused extends Error {
  readonly why: TripoWhy;
  readonly code: number | null;
  /** Wait this long before asking again, as Tripo said. */
  readonly waitMs: number | null;
  constructor(why: TripoWhy, code: number | null = null, waitMs: number | null = null) {
    super(`Tripo: ${why}${code === null ? '' : ` (${code})`}`);
    this.name = 'TripoRefused';
    this.why = why;
    this.code = code;
    this.waitMs = waitMs;
  }
}

/** The request may have reached Tripo, and what it did with it is not known. */
export class TripoUnsure extends Error {
  constructor() {
    super('Tripo: no clear answer');
    this.name = 'TripoUnsure';
  }
}

export interface TripoTask {
  state: 'queued' | 'running' | 'success' | 'failed' | 'cancelled' | 'other';
  progress: number | null;
  /** Only on success. */
  model: string | null;
  preview: string | null;
  cost: { amount: number; unit: string } | null;
  expired: boolean;
  expiresAt: string | null;
  errorCode: number | null;
}

export interface TripoUsage {
  taskId: string;
  type: string;
  cost: { amount: number; unit: string } | null;
  at: string;
}

const WHY_BY_CODE: Record<number, TripoWhy> = { 2: 'key', 1002: 'key', 1003: 'request', 1004: 'request', 1007: 'busy', 1008: 'server', 2000: 'busy', 2001: 'not_found', 2002: 'request', 2003: 'picture', 2004: 'picture', 2006: 'expired', 2008: 'content', 2010: 'balance', 2015: 'request' };
const whyOf = (status: number, code: number | null): TripoWhy => (code !== null && WHY_BY_CODE[code]) || (status === 401 ? 'key' : status === 404 ? 'not_found' : status === 429 ? 'busy' : status >= 500 ? 'server' : 'request');

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The dollar amount, else the credits; null when the answer gives neither. */
function costOf(data: Record<string, unknown>): { amount: number; unit: string } | null {
  const amount = typeof data['cost_amount'] === 'string' && /^\d+(\.\d+)?$/.test(data['cost_amount']) ? Number(data['cost_amount']) : null;
  if (amount !== null && /^[A-Z]{3}$/.test(String(data['currency']))) return { amount, unit: String(data['currency']) };
  const credits = data['credits_consumed'];
  return typeof credits === 'number' && Number.isFinite(credits) && credits >= 0 ? { amount: credits, unit: 'credits' } : null;
}

/** A key as it can stand in a header; null when it cannot be one. */
export function tripoKey(given: unknown): string | null {
  const key = typeof given === 'string' ? given.trim() : '';
  return /^[\x21-\x7e]{8,300}$/.test(key) ? key : null;
}

const isLoopback = (url: URL) => url.hostname === '127.0.0.1';

export class Tripo {
  #base: string;
  #local: boolean;

  /** `testBase`: a stand-in on this computer. Anything else than Tripo or that is refused, so a key cannot go elsewhere. */
  constructor(testBase?: string) {
    if (testBase !== undefined && !(isLoopback(new URL(testBase)) && new URL(testBase).protocol === 'http:')) throw new Error('A stand-in for Tripo must be on 127.0.0.1.');
    this.#base = testBase ?? TRIPO_BASE;
    this.#local = testBase !== undefined;
  }

  /** One request with the key. Throws TripoRefused, or TripoUnsure when it may have arrived. */
  async #ask(key: string, method: 'GET' | 'POST', pathname: string, options: { json?: unknown; form?: FormData; waitMs?: number; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    const signal = AbortSignal.any([AbortSignal.timeout(options.waitMs ?? ANSWER_MS), ...(options.signal ? [options.signal] : [])]);
    let response: Response;
    try {
      response = await fetch(`${this.#base}${pathname}`, {
        method,
        redirect: 'manual',
        signal,
        headers: { authorization: `Bearer ${key}`, accept: 'application/json', ...(options.json === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
        ...(options.form ? { body: options.form } : {}),
      });
    } catch (error) {
      // No connection was made at all: it cannot have arrived. Everything else might have.
      const code = String(((error as { cause?: { code?: unknown } }).cause ?? {}).code ?? '');
      if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) throw new TripoRefused('offline');
      throw new TripoUnsure();
    }
    let body: Record<string, unknown>;
    try {
      body = record(JSON.parse(await readText(response, ANSWER_BYTES)));
    } catch {
      body = {};
    }
    const code = typeof body['code'] === 'number' ? body['code'] : null;
    if (response.ok && code === 0) return body;
    // A clear no. A server's own fault, a redirect, or a yes that cannot be read is not one.
    if (response.status >= 400 && response.status < 500) throw new TripoRefused(whyOf(response.status, code), code, waitOf(response));
    if (response.ok && code !== null) throw new TripoRefused(whyOf(response.status, code), code, waitOf(response));
    throw new TripoUnsure();
  }

  /** The same for requests that change nothing: not being sure is only not having an answer yet. */
  async #look(key: string, pathname: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    try {
      return await this.#ask(key, 'GET', pathname, signal ? { signal } : {});
    } catch (error) {
      throw error instanceof TripoUnsure ? new TripoRefused('answer') : error;
    }
  }

  /** What is left to spend, in dollars; also how a new key is tried without spending anything. */
  async balance(key: string): Promise<number | null> {
    const amount = record((await this.#look(key, '/account/balance'))['data'])['balance_amount'];
    return typeof amount === 'string' && /^-?\d+(\.\d+)?$/.test(amount) ? Number(amount) : null;
  }

  /** The account's latest charges, for the user to see whether an order they are not sure of arrived. */
  async usage(key: string): Promise<TripoUsage[]> {
    const data = (await this.#look(key, '/account/usage'))['data'];
    return (Array.isArray(data) ? data : []).map(record).flatMap((one) => {
      const taskId = text(one['task_id']);
      return taskId ? [{ taskId, type: text(one['type']) ?? '', cost: costOf(one), at: text(one['created_at']) ?? '' }] : [];
    });
  }

  /** Sends a reference picture; costs nothing. */
  async upload(key: string, picture: { name: string; type: string; bytes: Buffer }, signal?: AbortSignal): Promise<string> {
    const form = new FormData();
    // The name is LUDYN's own: the user's may say more than the picture does.
    form.set('file', new Blob([new Uint8Array(picture.bytes)], { type: picture.type }), `picture.${picture.type.split('/')[1]}`);
    let answer: Record<string, unknown>;
    try {
      answer = await this.#ask(key, 'POST', '/files', { form, waitMs: UPLOAD_MS, ...(signal ? { signal } : {}) });
    } catch (error) {
      throw error instanceof TripoUnsure ? new TripoRefused('answer') : error;
    }
    const token = text(record(answer['data'])['file_token']);
    if (!token) throw new TripoRefused('answer');
    return token;
  }

  /** Starts the job: the one request that costs money. Every option that has a price is said outright. */
  async create(key: string, order: TripoOrder, fileToken: string | null, signal?: AbortSignal): Promise<string> {
    const options = {
      model: TRIPO_MODEL,
      texture: order.texture,
      pbr: order.texture,
      ...(order.texture ? { texture_quality: 'standard' } : {}),
      geometry_quality: 'standard',
      quad: false,
      generate_parts: false,
      smart_low_poly: order.lowPoly,
      ...(order.faces === null ? {} : { face_limit: order.faces }),
    };
    const answer = fileToken === null ? await this.#ask(key, 'POST', '/generation/text-to-model', { json: { prompt: order.prompt, ...options }, ...(signal ? { signal } : {}) }) : await this.#ask(key, 'POST', '/generation/image-to-model', { json: { input: fileToken, ...options }, ...(signal ? { signal } : {}) });
    const taskId = text(record(answer['data'])['task_id']);
    if (!taskId || !isTaskId(taskId)) throw new TripoUnsure();
    return taskId;
  }

  async task(key: string, taskId: string, signal?: AbortSignal): Promise<TripoTask> {
    const data = record((await this.#look(key, `/tasks/${encodeURIComponent(taskId)}`, signal))['data']);
    const status = String(data['status']);
    const output = record(data['output']);
    // "banned" and "expired" are Tripo's older words for failed.
    const state = status === 'banned' || status === 'expired' ? 'failed' : status === 'queued' || status === 'running' || status === 'success' || status === 'failed' || status === 'cancelled' ? status : 'other';
    return {
      state,
      progress: typeof data['progress'] === 'number' ? Math.max(0, Math.min(100, Math.round(data['progress']))) : null,
      model: state === 'success' ? text(output['model_url']) : null,
      preview: state === 'success' ? text(output['rendered_image_url']) : null,
      cost: state === 'success' ? costOf(data) : null,
      expired: data['files_expired'] === true,
      expiresAt: text(data['files_expire_at']),
      errorCode: typeof data['error_code'] === 'number' ? data['error_code'] : null,
    };
  }

  /** Downloads a finished file, without the key, to a path LUDYN chose. Returns its size. */
  async download(address: string, to: string, limit: number, signal?: AbortSignal): Promise<number> {
    try {
      let url = this.#fileAddress(address);
      let response = await fetch(url, { redirect: 'manual', ...(signal ? { signal } : {}) });
      for (let n = 0; response.status >= 300 && response.status < 400; n++) {
        await response.body?.cancel();
        const next = response.headers.get('location');
        if (!next || n >= REDIRECTS) throw new TripoRefused('answer');
        url = this.#fileAddress(new URL(next, url).href);
        response = await fetch(url, { redirect: 'manual', ...(signal ? { signal } : {}) });
      }
      const length = Number(response.headers.get('content-length') ?? NaN);
      if (!response.ok || !response.body || length > limit) {
        await response.body?.cancel();
        // An address that ran out is this too: asking about the job gives a new one.
        throw new TripoRefused('answer');
      }
      let size = 0;
      const count = async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > limit) throw new TripoRefused('answer');
          yield chunk;
        }
      };
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), count, createWriteStream(to));
      if (Number.isFinite(length) && !response.headers.get('content-encoding') && size !== length) throw new TripoRefused('answer');
      return size;
    } catch (error) {
      await rm(to, { force: true });
      // Never the error itself: its text can hold the signed address.
      throw error instanceof TripoRefused ? error : new TripoRefused('offline');
    }
  }

  /** Only a web address outside: an answer must not make LUDYN read something on this computer or its network. */
  #fileAddress(address: string): URL {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new TripoRefused('answer');
    }
    if (this.#local && isLoopback(url)) return url;
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username !== '' || isIP(host.replace(/^\[|\]$/g, '')) !== 0 || !host.includes('.') || /\.(local|localhost|internal|lan|home|arpa)$/.test(host)) throw new TripoRefused('answer');
    return url;
  }
}

/** A task's ID as it may stand in an address and be shown. */
export const isTaskId = (value: string): boolean => /^[\w-]{6,100}$/.test(value);

async function readText(response: Response, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > limit) throw new Error('too long');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Retry-After in seconds, else the time Tripo's window starts again. */
function waitOf(response: Response): number | null {
  const after = Number(response.headers.get('retry-after') ?? NaN);
  if (Number.isFinite(after) && after >= 0) return after * 1000;
  const reset = Number(response.headers.get('x-ratelimit-reset') ?? NaN);
  return response.status === 429 && Number.isFinite(reset) ? Math.max(0, reset * 1000 - Date.now()) : null;
}
