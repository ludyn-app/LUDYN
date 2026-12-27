// Diagnostic (scenario 3, 2026-12-16), run by hand: node scripts/diagnostics/hook-order.mjs A hook request A (the
// signal that closes a read card) reaches core before a tool request B (the ask that opens one), but core is busy: its
// event loop is blocked for 1.5 s, the way a slow core would make Claude Code's 5 s hook timeout pass. Which handler
// finishes its work first once the loop is free? The server reads the body the way core's readJsonObject does
// (src/core/http/server.ts: for await over the request) and then does its work synchronously, the way
// /sessions/:id/signals does (sessions.signal → onReport → outside.close, all synchronous, node:sqlite). Cases:
//   together   A's headers and body in one write, B 100 ms later (both before the loop is free)
//   split      A's headers, then its body 50 ms later, then B (all before the loop is free)
//   abandoned  A sent whole, then its socket closed by the client at once (Claude Code giving up), then B
//   late-body  A's headers only; B; A's body only after the loop is free: A's body arriving after B is the one order
//              that can put B first (a hook's body is sent with its headers, so this needs the body held back)
// Only measures; changes nothing.
import http from 'node:http';
import net from 'node:net';

const BLOCK_MS = 1500;
const ROUNDS = 20;

async function readJsonObject(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function raw(port, path, body) {
  const head = `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n`;
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => {});
  socket.on('data', () => {});
  return { socket, head, body, ready: new Promise((resolve) => socket.once('connect', resolve)) };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const blockFor = (ms) => {
  const until = Date.now() + ms;
  while (Date.now() < until);
};

async function round(kind) {
  const done = [];
  const server = http.createServer(async (request, response) => {
    await readJsonObject(request).catch(() => ({}));
    done.push(request.url);
    response.writeHead(204).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const a = raw(port, '/A-signal', '{"kind":"turn-finished","session_id":"x"}');
  const b = raw(port, '/B-tool', '{"jsonrpc":"2.0","id":1,"method":"tools/call"}');
  await Promise.all([a.ready, b.ready]);
  await wait(50);
  // The loop is blocked from here; the sends below happen in a child-free way: they are queued now and written by the
  // kernel while this thread spins, because socket.write hands the bytes over before returning when the buffer is empty.
  if (kind === 'together') {
    a.socket.write(a.head + a.body);
    setTimeout(() => b.socket.write(b.head + b.body), 0);
  }
  if (kind === 'split') {
    a.socket.write(a.head);
    await wait(50);
    a.socket.write(a.body);
    await wait(50);
    b.socket.write(b.head + b.body);
  }
  if (kind === 'abandoned') {
    a.socket.end(a.head + a.body);
    await wait(50);
    b.socket.write(b.head + b.body);
  }
  if (kind === 'late-body') {
    a.socket.write(a.head);
    await wait(50);
    b.socket.write(b.head + b.body);
  }
  await wait(100);
  blockFor(BLOCK_MS);
  if (kind === 'late-body') setTimeout(() => a.socket.write(a.body), 20);
  for (let tries = 0; tries < 100 && done.length < 2; tries++) await wait(20);
  a.socket.destroy();
  b.socket.destroy();
  server.close();
  return done.join(' → ') || '(none)';
}

for (const kind of ['together', 'split', 'abandoned', 'late-body']) {
  const seen = new Map();
  for (let index = 0; index < ROUNDS; index++) {
    const order = await round(kind);
    seen.set(order, (seen.get(order) ?? 0) + 1);
  }
  console.log(`${kind.padEnd(10)} ${[...seen].map(([order, count]) => `${order}: ${count}/${ROUNDS}`).join('   ')}`);
}
