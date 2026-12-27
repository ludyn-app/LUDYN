// The server half of a WebSocket (RFC 6455), small and on node only: for the mailbox run on this computer (local.ts)
// and the test mailbox (tests/fixtures/fake-mailbox.mjs). Cloudflare runs the real one. It takes what a client may send
// (text, binary, ping, pong, close, fragmented messages, all masked) and sends only text and close; no extensions. It
// never sends a ping of its own: the mailbox's connections stay quiet while nothing happens.

import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** A client says next to nothing; anything longer is cut off (1009). */
const MESSAGE_MAX_BYTES = 4096;

export interface NodeWebSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  readonly open: boolean;
  onmessage: ((text: string) => void) | null;
  onclose: ((code: number) => void) | null;
}

function frame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  const head = length < 126 ? Buffer.alloc(2) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = 0x80 | opcode;
  if (length < 126) head[1] = length;
  else if (length < 65536) {
    head[1] = 126;
    head.writeUInt16BE(length, 2);
  } else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([head, payload]);
}

/** Answers a request that is not let through, on the raw socket of an upgrade. */
export function refuseUpgrade(socket: Duplex, status: number, body: string, headers: Record<string, string> = {}): void {
  const reason = { 400: 'Bad Request', 401: 'Unauthorized', 404: 'Not Found', 426: 'Upgrade Required', 429: 'Too Many Requests' }[status] ?? 'Error';
  const lines = [`HTTP/1.1 ${status} ${reason}`, 'Connection: close', 'Content-Type: application/json', `Content-Length: ${Buffer.byteLength(body)}`, ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)];
  socket.end(`${lines.join('\r\n')}\r\n\r\n${body}`);
}

/** Completes the handshake of an upgrade request; null (and the socket answered 400) when it is not a WebSocket one. */
export function acceptUpgrade(request: IncomingMessage, socket: Duplex): NodeWebSocket | null {
  const key = request.headers['sec-websocket-key'];
  if (typeof key !== 'string' || request.headers['sec-websocket-version'] !== '13' || !/websocket/i.test(String(request.headers.upgrade ?? ''))) {
    refuseUpgrade(socket, 400, JSON.stringify({ code: 'not_a_websocket' }));
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n'));

  let open = true;
  let buffered = Buffer.alloc(0);
  let pieces: Buffer[] = [];
  let piecesSize = 0;
  const finish = (code: number) => {
    if (!open) return;
    open = false;
    socket.destroy();
    ws.onclose?.(code);
  };
  const ws: NodeWebSocket = {
    get open() {
      return open;
    },
    onmessage: null,
    onclose: null,
    send(text) {
      if (open) socket.write(frame(0x1, Buffer.from(text, 'utf8')));
    },
    close(code = 1000, reason = '') {
      if (!open) return;
      const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
      payload.writeUInt16BE(code, 0);
      payload.write(reason, 2);
      socket.write(frame(0x8, payload));
      socket.end();
      open = false;
      ws.onclose?.(code);
    },
  };
  const read = () => {
    for (;;) {
      if (buffered.length < 2) return;
      const fin = (buffered[0]! & 0x80) !== 0;
      const opcode = buffered[0]! & 0x0f;
      const masked = (buffered[1]! & 0x80) !== 0;
      let length = buffered[1]! & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buffered.length < 10) return;
        const big = buffered.readBigUInt64BE(2);
        if (big > BigInt(MESSAGE_MAX_BYTES)) return ws.close(1009, 'too big');
        length = Number(big);
        at = 10;
      }
      if (!masked) return ws.close(1002, 'unmasked');
      if (length > MESSAGE_MAX_BYTES) return ws.close(1009, 'too big');
      if (buffered.length < at + 4 + length) return;
      const mask = buffered.subarray(at, at + 4);
      const payload = Buffer.from(buffered.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
      buffered = buffered.subarray(at + 4 + length);
      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        if (open) {
          socket.write(frame(0x8, payload.subarray(0, 2)));
          socket.end();
        }
        open = false;
        ws.onclose?.(code);
        return;
      }
      if (opcode === 0x9) {
        socket.write(frame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        pieces.push(payload);
        piecesSize += payload.length;
        if (piecesSize > MESSAGE_MAX_BYTES) return ws.close(1009, 'too big');
        if (fin) {
          const text = Buffer.concat(pieces).toString('utf8');
          pieces = [];
          piecesSize = 0;
          ws.onmessage?.(text);
        }
        continue;
      }
      return ws.close(1002, 'unknown opcode');
    }
  };
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    read();
  });
  socket.on('close', () => finish(1006));
  socket.on('error', () => finish(1006));
  return ws;
}
