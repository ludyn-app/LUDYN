// A stand-in for the phone mailbox, for tests only (docs/api/phone.md, "The mailbox"). Plain node:http on 127.0.0.1,
// everything in memory, nothing leaves this computer. It behaves as the mailbox must: it only relays letters it cannot
// read, keeps a letter until it is taken and marked delivered or until 30 days pass, limits how much one box holds, and
// takes keys only from the Authorization header. Its marker (the `marker` string below) is in
// scripts/check-formal-build.mjs: a formal build that carries this file fails.
//
//   const mailbox = await startFakeMailbox({ lettersPerBox: 500 });
//   mailbox.url
//   mailbox.advance(ms)        moves the mailbox's clock (letters older than 30 days are dropped)
//   mailbox.offline(true)      every connection is cut (the mailbox cannot be reached)
//   mailbox.dropped            every letter it took: { box, body } (tests replay or change one)
//   mailbox.held(box)          how many letters wait in a box
//   mailbox.requests           every request: { method, path, authorization }
//   mailbox.tap = (drop) => …  sees every letter dropped ({ box, body }) before it is kept; return 'swallow' to keep it
//                              out of the box (a mailbox in the middle)
//   mailbox.inject(box, body)  puts a letter in a box with no key, as only the mailbox itself could
//   mailbox.watchers(box)      how many watches a box holds (GET …/watch, a WebSocket; one per box)
//   mailbox.mute = true        letters are kept but their notice ("letters" on the watch) is not sent: a lost notice
//   mailbox.remove(box)        the mailbox loses a box (as the real one removes a box never taken from): its watch is
//                              closed with 'box removed', and from then on its keys get 401
//   mailbox.refuseWatches = { status: 429, code: 'too_many_watches' }   every watch is turned away (null: none)
//   mailbox.replaceStorage()   another mailbox behind the same address (a binding renamed …): a new id at /v1/up, and
//                              no box from before exists
//   mailbox.hide(box, true)    the box answers wrong_key for a while (a mailbox set up wrong) but is kept; hide(box, false)
//                              brings it back
//   mailbox.plain401 = true    every box route answers a bare 401 with no code (something in between, not the mailbox)
//   mailbox.holdOpens = promise   a new box is answered only once it settles (null: at once): something to happen while
//                              a box is being opened
//   mailbox.cut(box, reason)   closes a box's watch: reason '' as a connection that dropped, 'replaced' as when another
//                              watch was opened on the box with the same read key
//   await mailbox.close()
//
// Pairing slots (docs/api/phone.md): a computer puts its code's slot up with PUT /v1/boxes/{box}/slot; a phone names it
// in the LUDYN-Slot header of GET /v1/slot. Lookups (each one a pairing attempt) are limited per address per minute and
// per hour, and for the whole mailbox per minute; the defaults are 10, 60 and 1000.
//
// Watches: the computer waits on GET /v1/boxes/{box}/watch, a WebSocket with the read key in Authorization. When a
// letter is kept the box tells its watch "letters"; nothing else is said on it, and no pings.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { acceptUpgrade, refuseUpgrade } from '../../cloud/mailbox/src/node-websocket.ts';

const KEEP_MS = 30 * 24 * 60 * 60_000;
const LETTER_MAX_BYTES = 64 * 1024;
const WAIT_MAX_SECONDS = 25;
const TAKE_AT_ONCE = 50;
const FIVE_MINUTES = 5 * 60_000;
const SLOT_MAX_MS = 10 * 60_000;

const hashOf = (key) => createHash('sha256').update(key, 'utf8').digest();
const fresh = (bytes) => randomBytes(bytes).toString('base64url');
const same = (key, hash) => typeof key === 'string' && timingSafeEqual(hashOf(key), hash);

export async function startFakeMailbox({ lettersPerBox = 500, bytesPerBox = 8 * 1024 * 1024, dropKeysPerBox = 32, boxes: boxLimit = 1000, lookupsPerAddressPerMinute = 10, lookupsPerAddressPerHour = 60, lookupsPerMinute = 1000 } = {}) {
  const boxes = new Map();
  /** slot → { box, dropKey, until } */
  const slots = new Map();
  let lookups = { minute: 0, count: 0, byAddress: new Map() };
  let hourly = { hour: 0, byAddress: new Map() };
  const control = { tap: null, mute: false, refuseWatches: null, id: fresh(16), plain401: false, hidden: new Set(), holdOpens: null };
  const dropped = [];
  const requests = [];
  const sockets = new Set();
  let shift = 0;
  let away = false;
  const now = () => Date.now() + shift;

  const sweep = (box) => {
    const oldest = now() - KEEP_MS;
    box.letters = box.letters.filter((letter) => letter.keptAt > oldest);
  };
  const bearer = (request) => {
    const header = request.headers.authorization ?? '';
    return header.startsWith('Bearer ') ? header.slice(7) : undefined;
  };
  const keep = (box, body) => {
    const letter = { id: String(box.next++), keptAt: now(), body };
    box.letters.push(letter);
    wake(box);
    if (!control.mute) for (const watch of box.watches) watch.send('letters');
    return letter;
  };
  const slotOf = (name) => {
    const slot = slots.get(name);
    if (slot && slot.until <= now()) slots.delete(name);
    return slots.get(name);
  };
  const wake = (box) => {
    for (const waiter of box.waiters) waiter();
    box.waiters.clear();
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://mailbox');
    requests.push({ method: request.method, path: url.pathname + url.search, authorization: request.headers.authorization ?? null });
    if (away) {
      request.socket.destroy();
      return;
    }
    const answer = (status, value) => {
      if (response.writableEnded) return;
      if (value === undefined) {
        response.writeHead(status);
        response.end();
        return;
      }
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const chunks = [];
    let size = 0;
    let tooBig = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > LETTER_MAX_BYTES) tooBig = true;
      else chunks.push(chunk);
    });
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const parts = url.pathname.split('/').filter(Boolean);
      // A health check names nothing but the mailbox's id (random): no service name, no version.
      if (request.method === 'GET' && url.pathname === '/v1/up') return answer(200, { id: control.id });
      if (request.method === 'GET' && url.pathname === '/v1/slot') {
        const minute = Math.floor(now() / 60_000);
        if (lookups.minute !== minute) lookups = { minute, count: 0, byAddress: new Map() };
        const address = request.socket.remoteAddress ?? '';
        const fromHere = (lookups.byAddress.get(address) ?? 0) + 1;
        lookups.byAddress.set(address, fromHere);
        const hour = Math.floor(now() / 3_600_000);
        if (hourly.hour !== hour) hourly = { hour, byAddress: new Map() };
        const thisHour = (hourly.byAddress.get(address) ?? 0) + 1;
        hourly.byAddress.set(address, thisHour);
        if (fromHere > lookupsPerAddressPerMinute || thisHour > lookupsPerAddressPerHour || ++lookups.count > lookupsPerMinute) return answer(429, { code: 'too_many_lookups' });
        const name = request.headers['ludyn-slot'];
        const slot = typeof name === 'string' ? slotOf(name) : undefined;
        if (!slot) return answer(404, { code: 'slot_unknown' });
        return answer(200, { box: slot.box, dropKey: slot.dropKey, until: new Date(slot.until).toISOString() });
      }
      if (parts[0] !== 'v1' || parts[1] !== 'boxes') return answer(404, { code: 'unknown' });
      if (parts.length === 2 && request.method === 'POST') {
        if (boxes.size >= boxLimit) return answer(429, { code: 'too_many_boxes' });
        const id = fresh(16);
        const readKey = fresh(32);
        boxes.set(id, { readHash: hashOf(readKey), dropKeys: new Map(), letters: [], next: 1, waiters: new Set(), watches: new Set() });
        if (control.holdOpens) return void control.holdOpens.then(() => answer(201, { box: id, readKey }));
        return answer(201, { box: id, readKey });
      }
      // Something in between (not the mailbox) refusing: a bare 401, no code.
      if (control.plain401) {
        response.writeHead(401, { 'Content-Type': 'text/plain' });
        return response.end('Unauthorized');
      }
      const box = control.hidden.has(parts[2]) ? undefined : boxes.get(parts[2] ?? '');
      const key = bearer(request);
      // A box that does not exist and a wrong key get the same answer: nobody learns which boxes exist.
      const reads = box !== undefined && same(key, box.readHash);
      const what = parts.slice(3).join('/');
      if (what === 'letters' && request.method === 'POST') {
        const drops = box !== undefined && [...box.dropKeys.values()].some((hash) => same(key, hash));
        if (!drops) return answer(401, { code: 'wrong_key' });
        if (tooBig) return answer(413, { code: 'letter_too_big' });
        if (body.length === 0) return answer(400, { code: 'empty_letter' });
        sweep(box);
        const held = box.letters.reduce((sum, letter) => sum + letter.body.length, 0);
        if (box.letters.length >= lettersPerBox || held + body.length > bytesPerBox) return answer(429, { code: 'box_full' });
        dropped.push({ box: parts[2], body });
        if (control.tap?.({ box: parts[2], body }) === 'swallow') return answer(201, { id: 'x' + String(box.next) });
        const letter = keep(box, body);
        return answer(201, { id: letter.id });
      }
      if (what === 'last-take' && request.method === 'GET') {
        const drops = box !== undefined && [...box.dropKeys.values()].some((hash) => same(key, hash));
        if (!drops) return answer(401, { code: 'wrong_key' });
        // Rounded down to 5 minutes here, before it leaves the mailbox.
        return answer(200, { at: box.lastTakeAt === undefined ? null : new Date(Math.floor(box.lastTakeAt / FIVE_MINUTES) * FIVE_MINUTES).toISOString() });
      }
      if (!reads) return answer(401, { code: 'wrong_key' });
      if (what === 'slot' && request.method === 'PUT') {
        let input;
        try {
          input = JSON.parse(body.toString('utf8'));
        } catch {
          return answer(400, { code: 'bad_body' });
        }
        const until = Date.parse(input?.until);
        if (typeof input?.slot !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{4}$/.test(input.slot) || typeof input.dropKey !== 'string' || Number.isNaN(until)) return answer(400, { code: 'bad_body' });
        const held = slotOf(input.slot);
        if (held && held.box !== parts[2]) return answer(409, { code: 'slot_taken' });
        for (const [name, slot] of slots) if (slot.box === parts[2]) slots.delete(name);
        slots.set(input.slot, { box: parts[2], dropKey: input.dropKey, until: Math.min(until, now() + SLOT_MAX_MS) });
        return answer(204);
      }
      if (what === 'slot' && request.method === 'DELETE') {
        for (const [name, slot] of slots) if (slot.box === parts[2]) slots.delete(name);
        return answer(204);
      }
      if (what === 'letters' && request.method === 'GET') {
        box.lastTakeAt = now();
        const wait = Math.min(WAIT_MAX_SECONDS, Math.max(0, Number(url.searchParams.get('wait') ?? 0) || 0));
        const send = () => {
          sweep(box);
          answer(200, { letters: box.letters.slice(0, TAKE_AT_ONCE).map((letter) => ({ id: letter.id, body: letter.body.toString('base64') })) });
        };
        sweep(box);
        if (box.letters.length > 0 || wait === 0) return send();
        let timer;
        const waiter = () => {
          clearTimeout(timer);
          send();
        };
        box.waiters.add(waiter);
        timer = setTimeout(() => {
          box.waiters.delete(waiter);
          send();
        }, wait * 1000);
        response.on('close', () => {
          clearTimeout(timer);
          box.waiters.delete(waiter);
        });
        return;
      }
      if (what === 'delivered' && request.method === 'POST') {
        let upTo;
        try {
          upTo = Number(JSON.parse(body.toString('utf8')).upTo);
        } catch {
          return answer(400, { code: 'bad_body' });
        }
        // Delivered letters are not kept.
        box.letters = box.letters.filter((letter) => Number(letter.id) > upTo);
        return answer(204);
      }
      if (what === 'drop-keys' && request.method === 'POST') {
        if (box.dropKeys.size >= dropKeysPerBox) return answer(429, { code: 'too_many_keys' });
        const keyId = fresh(9);
        const dropKey = fresh(32);
        box.dropKeys.set(keyId, hashOf(dropKey));
        return answer(201, { keyId, dropKey });
      }
      if (parts[3] === 'drop-keys' && parts.length === 5 && request.method === 'DELETE') {
        box.dropKeys.delete(parts[4]);
        return answer(204);
      }
      if (parts.length === 3 && request.method === 'DELETE') {
        for (const watch of box.watches) watch.close(1000, 'box removed');
        for (const [name, slot] of slots) if (slot.box === parts[2]) slots.delete(name);
        boxes.delete(parts[2]);
        return answer(204);
      }
      return answer(404, { code: 'unknown' });
    });
  });
  server.on('upgrade', (request, socket) => {
    const url = new URL(request.url ?? '/', 'http://mailbox');
    requests.push({ method: request.method, path: url.pathname + url.search, authorization: request.headers.authorization ?? null });
    if (away) {
      socket.destroy();
      return;
    }
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length !== 4 || parts[0] !== 'v1' || parts[1] !== 'boxes' || parts[3] !== 'watch') return refuseUpgrade(socket, 404, JSON.stringify({ code: 'unknown' }));
    const box = control.hidden.has(parts[2]) ? undefined : boxes.get(parts[2]);
    if (control.plain401) return refuseUpgrade(socket, 401, 'Unauthorized');
    if (!box || !same(bearer(request), box.readHash)) return refuseUpgrade(socket, 401, JSON.stringify({ code: 'wrong_key' }));
    if (control.refuseWatches) return refuseUpgrade(socket, control.refuseWatches.status, JSON.stringify({ code: control.refuseWatches.code }));
    box.lastTakeAt = now();
    const watch = acceptUpgrade(request, socket);
    if (!watch) return;
    for (const older of box.watches) older.close(1000, 'replaced');
    box.watches.clear();
    box.watches.add(watch);
    watch.onmessage = () => watch.close(1008, 'nothing to say');
    watch.onclose = () => box.watches.delete(watch);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    // A string the code keeps (a comment may be dropped by a bundler): scripts/check-formal-build.mjs looks for it.
    marker: 'LUDYN_FAKE_MAILBOX',
    url: `http://127.0.0.1:${port}`,
    dropped,
    requests,
    get tap() {
      return control.tap;
    },
    set tap(value) {
      control.tap = value;
    },
    get mute() {
      return control.mute;
    },
    set mute(value) {
      control.mute = value;
    },
    get refuseWatches() {
      return control.refuseWatches;
    },
    set refuseWatches(value) {
      control.refuseWatches = value;
    },
    watchers(id) {
      return boxes.get(id)?.watches.size ?? 0;
    },
    remove(id) {
      const box = boxes.get(id);
      if (!box) return;
      for (const watch of box.watches) watch.close(1000, 'box removed');
      for (const waiter of box.waiters) waiter();
      for (const [name, slot] of slots) if (slot.box === id) slots.delete(name);
      boxes.delete(id);
    },
    get id() {
      return control.id;
    },
    replaceStorage() {
      control.id = fresh(16);
      for (const id of [...boxes.keys()]) this.remove(id);
    },
    hide(id, hidden = true) {
      if (hidden) {
        control.hidden.add(id);
        boxes.get(id)?.watches.forEach((watch) => watch.close(1001, ''));
      } else control.hidden.delete(id);
    },
    get holdOpens() {
      return control.holdOpens;
    },
    set holdOpens(value) {
      control.holdOpens = value;
    },
    get plain401() {
      return control.plain401;
    },
    set plain401(value) {
      control.plain401 = value;
    },
    cut(id, reason = '') {
      const box = boxes.get(id);
      if (!box) return;
      for (const watch of box.watches) watch.close(reason === 'replaced' ? 1000 : 1001, reason);
      box.watches.clear();
    },
    inject(id, body) {
      const box = boxes.get(id);
      if (box) keep(box, Buffer.from(body));
    },
    slots() {
      return [...slots.keys()].filter((name) => slotOf(name) !== undefined);
    },
    advance(ms) {
      shift += ms;
    },
    offline(value) {
      away = value;
      if (value) for (const socket of sockets) socket.destroy();
    },
    held(id) {
      const box = boxes.get(id);
      if (!box) return 0;
      sweep(box);
      return box.letters.length;
    },
    async close() {
      for (const box of boxes.values()) for (const waiter of box.waiters) waiter();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}
