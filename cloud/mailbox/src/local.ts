// The mailbox on this computer, in node: the same handler (src/mailbox.ts) with everything in memory
// (memoryPlaces), behind node:http on 127.0.0.1. For tests and for trying the mailbox before it is deployed; nothing
// leaves this computer.
//
// Like Cloudflare's edge, it sets CF-Connecting-IP to the address the connection really came from, replacing whatever
// the client sent. Watches (GET …/watch) are real WebSockets (src/node-websocket.ts), held the way a sleeping Durable
// Object holds them (MemoryPlaces.attach); `hibernate()` puts every idle box to sleep.

import { createServer, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { LIMITS, type MailboxLimits } from './limits.ts';
import { IsolateGuard } from './isolate.ts';
import { handle } from './mailbox.ts';
import { acceptUpgrade, refuseUpgrade } from './node-websocket.ts';
import { memoryPlaces, type MemoryPlaces } from './places.ts';

export interface LocalMailbox {
  url: string;
  places: MemoryPlaces;
  /** Every letter body that came in (POST …/letters), as it came: to see what the mailbox was given. */
  letters: Uint8Array[];
  /** Every request: method and path (with its query). */
  requests: Array<{ method: string; path: string }>;
  /** Moves the mailbox's clock forward (letters past 30 days, slots past 10 minutes). */
  advance(ms: number): void;
  /** Puts every box that is not in the middle of a request to sleep (MemoryPlaces.hibernate). */
  hibernate(): number;
  close(): Promise<void>;
}

async function readAll(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function asRequest(incoming: IncomingMessage, body: Buffer | undefined, signal?: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined || name.toLowerCase() === 'cf-connecting-ip') continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  }
  headers.set('CF-Connecting-IP', incoming.socket.remoteAddress ?? '');
  return new Request(`http://127.0.0.1${incoming.url ?? '/'}`, { method: incoming.method ?? 'GET', headers, ...(signal ? { signal } : {}), ...(body ? { body: new Uint8Array(body) } : {}) });
}

export async function startLocalMailbox(options: { limits?: Partial<MailboxLimits>; proxyKey?: string; port?: number; phoneCerts?: string[] } = {}): Promise<LocalMailbox> {
  let shift = 0;
  const now = () => Date.now() + shift;
  const limits = { ...LIMITS, ...options.limits };
  const places = memoryPlaces(now, limits);
  const handlerOptions = { places, limits, guard: new IsolateGuard(now, limits), ...(options.proxyKey ? { proxyKey: options.proxyKey } : {}), ...(options.phoneCerts ? { phoneCerts: options.phoneCerts } : {}) };
  const letters: Uint8Array[] = [];
  const requests: Array<{ method: string; path: string }> = [];
  const sockets = new Set<Socket>();
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      requests.push({ method: incoming.method ?? 'GET', path: incoming.url ?? '/' });
      const gone = new AbortController();
      outgoing.on('close', () => {
        if (!outgoing.writableFinished) gone.abort();
      });
      const method = incoming.method ?? 'GET';
      const body = method === 'GET' || method === 'HEAD' ? undefined : await readAll(incoming);
      if (body && method === 'POST' && /\/letters$/.test(incoming.url ?? '')) letters.push(new Uint8Array(body));
      const response = await handle(asRequest(incoming, body, gone.signal), handlerOptions);
      const out: Record<string, string> = {};
      response.headers.forEach((value, name) => (out[name] = value));
      outgoing.writeHead(response.status, out);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    });
  });
  server.on('upgrade', (incoming: IncomingMessage, socket: Socket) => {
    void (async () => {
      requests.push({ method: incoming.method ?? 'GET', path: incoming.url ?? '/' });
      const response = await handle(asRequest(incoming, undefined), handlerOptions);
      const box = places.claimWatch(response);
      if (box === undefined) {
        refuseUpgrade(socket, response.status, await response.text());
        return;
      }
      const watch = acceptUpgrade(incoming, socket);
      if (watch) places.attach(box, watch);
    })().catch(() => socket.destroy());
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    places,
    letters,
    requests,
    advance: (ms) => void (shift += ms),
    hibernate: () => places.hibernate(),
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
