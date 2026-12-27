// The service on this computer, in node: the same handler with everything in memory, behind node:http on 127.0.0.1. For
// tests, smokes and trying it before it is deployed; nothing leaves this computer.
//
//   node cloud/feedback/src/local.ts [port]     (the developer key it takes is the one in LUDYN_FEEDBACK_KEY)

import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { hashOf } from '../../mailbox/src/bytes.ts';
import { MemoryStorage } from '../../mailbox/src/storage.ts';
import { Desk } from './desk.ts';
import { LIMITS, type FeedbackLimits } from './limits.ts';
import { handle } from './service.ts';

export interface LocalFeedback {
  url: string;
  storage: MemoryStorage;
  desk: Desk;
  /** Every request that came: method, path, the body's length, and the program it says it is from. */
  requests: Array<{ method: string; path: string; size: number; from: string }>;
  /** Moves its clock forward. */
  advance(ms: number): void;
  /** What happens to requests from now on: answered, not reached at all, or taken with the answer lost on the way back. */
  net: 'ok' | 'offline' | 'lost' | 'broken';
  close(): Promise<void>;
}

export async function startLocalFeedback(options: { developerKey?: string; limits?: Partial<FeedbackLimits>; port?: number } = {}): Promise<LocalFeedback> {
  let shift = 0;
  const now = () => Date.now() + shift;
  const limits = { ...LIMITS, ...options.limits };
  const storage = new MemoryStorage();
  const desk = new Desk(storage, now, limits);
  const developerKeyHash = options.developerKey ? await hashOf(options.developerKey) : undefined;
  const sockets = new Set<Socket>();
  const server: Server = createServer((incoming, outgoing) => {
    void (async () => {
      if (local.net === 'offline') return void incoming.socket.destroy();
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      local.requests.push({ method: incoming.method ?? 'GET', path: incoming.url ?? '/', size: body.length, from: incoming.headers['user-agent'] ?? '' });
      if (local.net === 'broken') return void outgoing.writeHead(503).end();
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === 'string' && name !== 'cf-connecting-ip') headers.set(name, value);
      // As Cloudflare's edge does: where the connection really came from.
      headers.set('CF-Connecting-IP', incoming.socket.remoteAddress ?? '');
      const bare = incoming.method === 'GET' || incoming.method === 'HEAD';
      const answer = await handle(new Request(`http://127.0.0.1${incoming.url ?? '/'}`, { method: incoming.method ?? 'GET', headers, ...(bare ? {} : { body: new Uint8Array(body) }) }), { desk, limits, developerKeyHash });
      if (local.net === 'lost') return void incoming.socket.destroy();
      outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
      outgoing.end(Buffer.from(await answer.arrayBuffer()));
    })().catch(() => incoming.socket.destroy());
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((done) => server.listen(options.port ?? 0, '127.0.0.1', done));
  const local: LocalFeedback = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    storage,
    desk,
    requests: [],
    advance: (ms) => void (shift += ms),
    net: 'ok',
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
  return local;
}

if (import.meta.main) {
  const key = process.env['LUDYN_FEEDBACK_KEY'];
  const service = await startLocalFeedback({ port: Number(process.argv[2] ?? 0), ...(key ? { developerKey: key } : {}) });
  console.log(`The receiving service, in memory, on ${service.url}${key ? '' : ' (no developer key: nothing can be fetched)'}. Ctrl+C ends it.`);
}
