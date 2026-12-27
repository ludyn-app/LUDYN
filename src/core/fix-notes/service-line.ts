import { FEEDBACK_MAX_BYTES } from '../../shared/fix-note-sent.ts';

// The line to the receiving service (docs/api/feedback.md): no redirect followed, no cookie, and nothing but what is given
// here. Sending and fetching (sending.ts, received.ts) both use it.

export type Answer =
  | { ok: true; bytes: Uint8Array; writing: string }
  | { ok: false; why: 'offline' }
  | { ok: false; why: 'refused'; status: number; code: string; until: string | null };

const ANSWER_MS = 10_000;
/** 4 MB over a slow line. */
const NOTE_MS = 60_000;

export class ServiceLine {
  readonly #url: string;
  /** Says which program asks: Cloudflare turns away some that do not (error 1010), before the service sees them. */
  readonly #agent: string;
  constructor(url: string, version: string) {
    this.#url = url;
    this.#agent = `LUDYN/${version}`;
  }

  async ask(method: string, path: string, options: { key?: string; body?: Uint8Array<ArrayBuffer> | object; signal?: AbortSignal } = {}): Promise<Answer> {
    const { key, body } = options;
    const bytes = body instanceof Uint8Array;
    const limit = AbortSignal.timeout(bytes || (method === 'GET' && path.startsWith('/v1/inbox/')) ? NOTE_MS : ANSWER_MS);
    try {
      const response = await fetch(this.#url + path, {
        method,
        redirect: 'error',
        credentials: 'omit',
        headers: { 'User-Agent': this.#agent, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { 'Content-Type': bytes ? 'application/octet-stream' : 'application/json' } : {}) },
        signal: options.signal ? AbortSignal.any([limit, options.signal]) : limit,
        ...(body ? { body: bytes ? body : JSON.stringify(body) } : {}),
      });
      const answer = await upTo(response, FEEDBACK_MAX_BYTES);
      if (!answer) return { ok: false, why: 'offline' };
      if (response.ok) return { ok: true, bytes: answer, writing: response.headers.get('LUDYN-Writing') ?? '' };
      // The service itself is in trouble (507: it is full, which it says itself): the same as not reaching it.
      if (response.status >= 500 && response.status !== 507) return { ok: false, why: 'offline' };
      const said = parsed(answer) as { code?: unknown; until?: unknown } | null;
      return { ok: false, why: 'refused', status: response.status, code: String(said?.code ?? ''), until: typeof said?.until === 'string' && !Number.isNaN(Date.parse(said.until)) ? said.until : null };
    } catch {
      return { ok: false, why: 'offline' };
    }
  }
}

/** The whole answer, or null when it is longer than anything the service ever says. */
async function upTo(response: Response, most: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > most) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks, size));
}

export function parsed(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}
