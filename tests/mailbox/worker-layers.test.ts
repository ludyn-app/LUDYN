import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MailboxBox, MailboxGate, durablePlaces, runtime, type DurableObjectNamespaceLike, type DurableObjectStateLike, type HibernatingSocket } from '../../cloud/mailbox/src/cloudflare.ts';
import { startLocalMailbox } from '../../cloud/mailbox/src/local.ts';
import { MemoryStorage } from '../../cloud/mailbox/src/storage.ts';
import { mailboxForTest, testWatch, type TestWatch } from './helpers.ts';

// The two outer layers of the mailbox Worker: its Durable Object half (cloud/mailbox/src/cloudflare.ts: the calls the
// Worker sends a box or the gate, as JSON over the object's fetch; watches accepted with the Hibernation API) and the
// node server that runs it on this computer (cloud/mailbox/src/local.ts), with real WebSockets. Cloudflare itself is not
// reached: the Durable Objects here are the same classes on a state made in the test, the way Cloudflare gives one.

/** A Durable Object's state as the runtime keeps it: storage and accepted sockets, which outlive the object. */
function fakeState(): DurableObjectStateLike & { sockets: TestWatch[] } {
  const sockets: TestWatch[] = [];
  return {
    storage: new MemoryStorage(),
    sockets,
    acceptWebSocket(socket) {
      sockets.push(socket as TestWatch);
    },
    getWebSockets() {
      return sockets.filter((socket) => !socket.closed);
    },
  };
}

/** A namespace that makes one object per name; `sleep(name)` throws the object away and keeps its state. */
function namespace<T extends { fetch(request: Request): Promise<Response> }>(make: (state: ReturnType<typeof fakeState>) => T) {
  const states = new Map<string, ReturnType<typeof fakeState>>();
  const objects = new Map<string, T>();
  const made: string[] = [];
  const space: DurableObjectNamespaceLike & { states: typeof states; objects: typeof objects; made: string[]; sleep(name: string): void } = {
    states,
    objects,
    made,
    idFromName: (name) => name,
    get: (id) => ({
      fetch: async (request) => {
        const name = String(id);
        if (!states.has(name)) states.set(name, fakeState());
        if (!objects.has(name)) {
          objects.set(name, make(states.get(name)!));
          made.push(name);
        }
        return objects.get(name)!.fetch(request);
      },
    }),
    sleep: (name) => void objects.delete(name),
  };
  return space;
}

test('on Durable Objects: a box and the gate answer through their fetch; refusals keep their status and code', async () => {
  const BOXES = namespace((state) => new MailboxBox(state));
  const GATE = namespace((state) => new MailboxGate(state));
  const mailbox = mailboxForTest({ places: () => durablePlaces({ BOXES, GATE }) });
  const box = await mailbox.box();
  assert.equal((await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: new Uint8Array([7, 8]) })).status, 201);
  const taken = await mailbox.ask('GET', `/v1/boxes/${box.box}/letters?wait=0`, { key: box.readKey });
  assert.deepEqual(taken.body.letters, [{ id: '1', body: Buffer.from([7, 8]).toString('base64') }]);
  assert.deepEqual((await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: 'wrong' })).body, { code: 'wrong_key' });
  assert.equal((await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: new Uint8Array(64 * 1024 + 1) })).status, 413);
  // Slots and lookups go through the one gate.
  const until = new Date(Date.now() + 60_000).toISOString();
  assert.equal((await mailbox.ask('PUT', `/v1/boxes/${box.box}/slot`, { key: box.readKey, body: { slot: 'QW12', dropKey: box.dropKey, until } })).status, 204);
  const card = await mailbox.ask('GET', '/v1/slot', { headers: { 'LUDYN-Slot': 'QW12' } });
  assert.deepEqual([card.status, card.body.box], [200, box.box]);
  assert.deepEqual([...GATE.states.keys()], ['gate']);
  for (let i = 0; i < 9; i++) await mailbox.ask('GET', '/v1/slot', { headers: { 'LUDYN-Slot': 'QW12' } });
  assert.deepEqual((await mailbox.ask('GET', '/v1/slot', { headers: { 'LUDYN-Slot': 'QW12' } })).body, { code: 'too_many_lookups' });
  // Only the calls a box or the gate has.
  const stray = await BOXES.get(box.box).fetch(new Request('https://x/constructor', { method: 'POST', body: JSON.stringify({ op: 'constructor', args: [] }) }));
  assert.deepEqual(await stray.json(), { refusal: { status: 404, code: 'unknown', hold: null, until: null } });
  const strayGate = await GATE.get('gate').fetch(new Request('https://x/alarm', { method: 'POST', body: JSON.stringify({ op: 'alarm', args: [] }) }));
  assert.deepEqual(await strayGate.json(), { refusal: { status: 404, code: 'unknown', hold: null, until: null } });
});

test('on Durable Objects: a watch is accepted with the Hibernation API; a box object built after sleep tells it of a letter', async (t) => {
  // Node has no WebSocketPair and cannot answer 101: the test stands in for both.
  const saved = { pair: runtime.pair, upgraded: runtime.upgraded };
  const clients: TestWatch[] = [];
  runtime.pair = () => {
    const client = testWatch();
    clients.push(client);
    return [client, testWatch()];
  };
  runtime.upgraded = (client: HibernatingSocket) => new Response(null, { status: 200, headers: { 'X-Test-Upgraded': String(clients.indexOf(client as TestWatch)) } });
  t.after(() => Object.assign(runtime, saved));

  const BOXES = namespace((state) => new MailboxBox(state));
  const GATE = namespace((state) => new MailboxGate(state));
  const mailbox = mailboxForTest({ places: () => durablePlaces({ BOXES, GATE }) });
  const box = await mailbox.box();
  const open = (key: string) => mailbox.ask('GET', `/v1/boxes/${box.box}/watch`, { key, headers: { Upgrade: 'websocket' } });
  assert.deepEqual([(await open('wrong')).status, (await open('wrong')).body], [401, { code: 'wrong_key' }]);
  assert.equal(BOXES.states.get(box.box)!.sockets.length, 0, 'nothing accepted for a wrong key');
  const opened = await open(box.readKey);
  assert.equal(opened.headers.get('X-Test-Upgraded'), '0');
  const state = BOXES.states.get(box.box)!;
  assert.equal(state.sockets.length, 1, 'accepted with state.acceptWebSocket');

  // The object sleeps (thrown away); its state and socket stay. A letter makes a new object, which tells the socket.
  BOXES.sleep(box.box);
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'hello' });
  assert.equal(BOXES.made.filter((name) => name === box.box).length, 2, 'a second object, built on waking');
  assert.deepEqual(state.sockets[0]!.told, ['letters']);
  BOXES.sleep(box.box);
  const taken = await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  assert.equal(Buffer.from(taken.body.letters[0].body, 'base64').toString(), 'hello');

  // One watch per box: a new one closes the older. The handlers: a word closes the watch, a close is answered.
  await open(box.readKey);
  assert.deepEqual(state.sockets[0]!.closed, { code: 1000, reason: 'replaced' });
  const object = BOXES.objects.get(box.box)!;
  await object.webSocketMessage(state.sockets[1]!);
  assert.deepEqual(state.sockets[1]!.closed, { code: 1008, reason: 'nothing to say' });
  const third = testWatch();
  await object.webSocketClose(third, 1006);
  assert.deepEqual(third.closed, { code: 1000, reason: 'closed' });
  await object.webSocketClose(third, 1000);
});

test('the local server: real HTTP, the address is the connection\'s own (a CF-Connecting-IP the client sends is replaced)', async (t) => {
  const mailbox = await startLocalMailbox();
  t.after(() => mailbox.close());
  assert.equal((await fetch(`${mailbox.url}/v1/up`)).status, 200);
  for (let i = 0; i < 10; i++) await fetch(`${mailbox.url}/v1/slot`, { headers: { 'LUDYN-Slot': 'ZZZZ', 'CF-Connecting-IP': `10.0.0.${i}` } });
  const refused = await fetch(`${mailbox.url}/v1/slot`, { headers: { 'LUDYN-Slot': 'ZZZZ', 'CF-Connecting-IP': '10.9.9.9' } });
  assert.equal(refused.status, 429, 'all eleven came from 127.0.0.1');
  // A letter through it; a waiting GET is let go when the client gives up.
  const opened = (await (await fetch(`${mailbox.url}/v1/boxes`, { method: 'POST' })).json()) as { box: string; readKey: string };
  const drop = (await (await fetch(`${mailbox.url}/v1/boxes/${opened.box}/drop-keys`, { method: 'POST', headers: { Authorization: `Bearer ${opened.readKey}` } })).json()) as { dropKey: string };
  const giveUp = new AbortController();
  const waiting = fetch(`${mailbox.url}/v1/boxes/${opened.box}/letters?wait=20`, { headers: { Authorization: `Bearer ${opened.readKey}` }, signal: giveUp.signal }).catch((error: Error) => error.name);
  setTimeout(() => giveUp.abort(), 100);
  assert.equal(await waiting, 'AbortError');
  assert.equal((await fetch(`${mailbox.url}/v1/boxes/${opened.box}/letters`, { method: 'POST', headers: { Authorization: `Bearer ${drop.dropKey}` }, body: new Uint8Array([1]) })).status, 201);
  const letters = (await (await fetch(`${mailbox.url}/v1/boxes/${opened.box}/letters`, { headers: { Authorization: `Bearer ${opened.readKey}` } })).json()) as { letters: unknown[] };
  assert.equal(letters.letters.length, 1);
});

test('the local server: a real WebSocket watch, key in Authorization; asleep and woken by a letter; a word from the client ends it', async (t) => {
  const mailbox = await startLocalMailbox();
  t.after(() => mailbox.close());
  const opened = (await (await fetch(`${mailbox.url}/v1/boxes`, { method: 'POST' })).json()) as { box: string; readKey: string };
  const drop = (await (await fetch(`${mailbox.url}/v1/boxes/${opened.box}/drop-keys`, { method: 'POST', headers: { Authorization: `Bearer ${opened.readKey}` } })).json()) as { dropKey: string };
  const Socket = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket;
  const connect = (key: string) => new Socket(`${mailbox.url.replace('http', 'ws')}/v1/boxes/${opened.box}/watch`, { headers: { Authorization: `Bearer ${key}` } });
  const outcome = (socket: WebSocket) =>
    new Promise<string>((resolve) => {
      socket.onopen = () => resolve('open');
      socket.onclose = (event) => resolve(`closed ${event.code}`);
    });

  // A wrong key: no watch.
  assert.match(await outcome(connect('wrong')), /^closed/);
  assert.equal(mailbox.places.watchesOf(opened.box), 0);

  const socket = connect(opened.readKey);
  assert.equal(await outcome(socket), 'open');
  const told: string[] = [];
  socket.onmessage = (event) => told.push(String(event.data));
  assert.equal(mailbox.hibernate(), 1);
  await fetch(`${mailbox.url}/v1/boxes/${opened.box}/letters`, { method: 'POST', headers: { Authorization: `Bearer ${drop.dropKey}` }, body: new Uint8Array([5]) });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(told, ['letters']);
  assert.equal(mailbox.places.wakes(opened.box), 2);
  // The client says something: the mailbox ends the watch with 1008.
  const ended = new Promise<number>((resolve) => (socket.onclose = (event) => resolve(event.code)));
  socket.send('hello?');
  assert.equal(await ended, 1008);
  // An address without a watch route: refused before any upgrade.
  assert.equal((await fetch(`${mailbox.url}/v1/boxes/${opened.box}/watch`, { headers: { Authorization: `Bearer ${opened.readKey}` } })).status, 426);
});
