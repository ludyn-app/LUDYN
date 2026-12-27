import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  BROWSER_EXT_ORIGIN,
  GATE_BODY_MAX_BYTES,
  GATE_CONNECTIONS_MAX,
  GATE_PAIR_BODY_MAX_BYTES,
  GATE_REQUEST_MS,
  type GateBrowser,
  type GateLanguage,
  type GateRefusal,
} from '../../shared/browser-ext.ts';
import type { BrowserPairings } from './pairings.ts';

// LUDYN's one local entrance for the browser extension (lows 1-9). On 127.0.0.1 only, at a fixed port. It does four
// things: pair, prove it is this LUDYN, add one picture, save one link. Everything else is refused with the same
// "unsupported". In this order:
//   1. Host must be exactly 127.0.0.1:<port> (DNS rebinding, low 4); else refused, nothing else said.
//   2. Origin must be exactly the extension's (low 1); else refused. Pairing tries are only counted after this.
//   3. CORS answers only that origin; no header allowing private network access is ever sent (low 5).
//   4. Pairing and the challenge read a small body and carry no key; every other request has its key checked before its
//      body is read (low 2). Without a
//      valid key every request gets the same answer, whatever it asked (low 6); a cancelled key is told so.
//   5. Only POST /v1/add goes on; anything else is "unsupported".
// A success says only the board's name and LUDYN's language; nothing else about LUDYN is ever answered.

export interface GateAddInput {
  kind: 'picture' | 'link';
  page: unknown;
  picture: unknown;
  title: unknown;
  take: unknown;
  robots: unknown;
  tdmReserved: unknown;
  image: { type: unknown; data: unknown } | null;
}

export interface GateDeps {
  port: number;
  pairings: BrowserPairings;
  /** Adds what came in; returns the board's name, or a refusal. */
  add(input: GateAddInput, browser: GateBrowser): { board: string } | { refused: GateRefusal };
  language(): GateLanguage;
}

export interface BrowserGate {
  /** Listens on 127.0.0.1 at the port (0 in tests: the system picks; the Host check then uses the port it got). */
  listen(): Promise<number>;
  close(): Promise<void>;
}

const STATUS: Record<GateRefusal, number> = {
  refused: 403,
  pair_first: 401,
  pair_cancelled: 401,
  unsupported: 404,
  bad_code: 403,
  too_big: 413,
  unreadable: 422,
  too_fast: 429,
  no_project: 409,
  invalid: 422,
};

class TooBig extends Error {}

function bearerOf(request: IncomingMessage): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim() || null;
}

function readBody(request: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) return reject(new TooBig());
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        request.removeAllListeners('data');
        reject(new TooBig());
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

function jsonOf(bytes: Buffer): Record<string, unknown> | null {
  try {
    const value = JSON.parse(bytes.toString('utf8')) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createBrowserGate(deps: GateDeps): BrowserGate {
  let port = deps.port;

  const send = (response: ServerResponse, status: number, body: Record<string, unknown> | null, cors: boolean) => {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'close' };
    if (cors) {
      headers['Access-Control-Allow-Origin'] = BROWSER_EXT_ORIGIN;
      headers['Vary'] = 'Origin';
    }
    if (body) headers['Content-Type'] = 'application/json; charset=utf-8';
    response.writeHead(status, headers);
    response.end(body ? JSON.stringify(body) : undefined);
  };
  const refuse = (response: ServerResponse, code: GateRefusal, cors = true) => send(response, STATUS[code], { code }, cors);

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    // 1 and 2: who is asking, before anything else; nothing more is said to anyone else.
    if (request.headers.host !== `127.0.0.1:${port}`) return refuse(response, 'refused', false);
    if (request.headers.origin !== BROWSER_EXT_ORIGIN) return refuse(response, 'refused', false);
    const url = (request.url ?? '').split('?')[0];
    // 3: the extension's own preflight (its JSON requests carry a key header).
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': BROWSER_EXT_ORIGIN,
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
        Connection: 'close',
      });
      return response.end();
    }
    // 4a: pairing, the one action without a key.
    if (request.method === 'POST' && url === '/v1/pair') {
      let body: Record<string, unknown> | null;
      try {
        body = jsonOf(await readBody(request, GATE_PAIR_BODY_MAX_BYTES));
      } catch {
        return refuse(response, 'invalid');
      }
      const code = typeof body?.['code'] === 'string' ? body['code'] : '';
      const browser: GateBrowser = body?.['browser'] === 'Edge' ? 'Edge' : 'Chrome';
      const paired = deps.pairings.pair(code, browser);
      if (!paired) return refuse(response, 'bad_code');
      return send(response, 200, { key: paired.key, pairing: paired.id, lang: deps.language() }, true);
    }
    // 4a': the challenge before anything is sent. No key either way: the extension names its pairing (public) and a
    // random value; LUDYN answers HMAC(SHA-256(key), value). Something else on this port cannot answer.
    if (request.method === 'POST' && url === '/v1/challenge') {
      let body: Record<string, unknown> | null;
      try {
        body = jsonOf(await readBody(request, GATE_PAIR_BODY_MAX_BYTES));
      } catch {
        return refuse(response, 'invalid');
      }
      const pairing = typeof body?.['pairing'] === 'string' ? body['pairing'] : '';
      const challenge = typeof body?.['challenge'] === 'string' ? body['challenge'] : '';
      if (!/^bpr_[A-Za-z0-9_-]{1,64}$/.test(pairing) || !/^[A-Za-z0-9_-]{22,128}$/.test(challenge)) return refuse(response, 'invalid');
      const proved = deps.pairings.prove(pairing, challenge);
      if (proved.state === 'unknown') return refuse(response, 'pair_first');
      if (proved.state === 'cancelled') return refuse(response, 'pair_cancelled');
      return send(response, 200, { proof: proved.proof }, true);
    }
    // 4b: the key, before the body (an unchecked request's body is never read).
    const checked = deps.pairings.check(bearerOf(request));
    if (checked.state === 'unknown') return refuse(response, 'pair_first');
    if (checked.state === 'cancelled') return refuse(response, 'pair_cancelled');
    // 5: the only other thing it does.
    if (request.method !== 'POST' || url !== '/v1/add') return refuse(response, 'unsupported');
    if (!deps.pairings.take(checked.pairing.id)) return refuse(response, 'too_fast');
    let body: Record<string, unknown> | null;
    try {
      body = jsonOf(await readBody(request, GATE_BODY_MAX_BYTES));
    } catch (error) {
      return refuse(response, error instanceof TooBig ? 'too_big' : 'invalid');
    }
    if (!body || (body['kind'] !== 'picture' && body['kind'] !== 'link')) return refuse(response, 'invalid');
    const image = body['image'] && typeof body['image'] === 'object' ? (body['image'] as { type: unknown; data: unknown }) : null;
    const result = deps.add(
      { kind: body['kind'], page: body['page'], picture: body['picture'], title: body['title'], take: body['take'], robots: body['robots'], tdmReserved: body['tdmReserved'], image },
      checked.pairing.browser,
    );
    if ('refused' in result) return refuse(response, result.refused);
    deps.pairings.sent(checked.pairing.id);
    return send(response, 200, { board: result.board, lang: deps.language() }, true);
  };

  const server = http.createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) refuse(response, 'invalid');
      else response.destroy();
    });
  });
  // Every request has a time limit (low 2) and only a few connections are open at once.
  server.requestTimeout = GATE_REQUEST_MS;
  server.headersTimeout = Math.min(10_000, GATE_REQUEST_MS);
  server.keepAliveTimeout = 1000;
  server.maxConnections = GATE_CONNECTIONS_MAX;

  return {
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(deps.port, '127.0.0.1', () => {
          server.off('error', reject);
          port = (server.address() as AddressInfo).port;
          resolve(port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
