import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MailboxLimits } from '../../cloud/mailbox/src/limits.ts';
import { memoryPlaces, type Places } from '../../cloud/mailbox/src/places.ts';
import { mailboxForTest } from './helpers.ts';

// The phone mailbox Worker (cloud/mailbox; docs/api/phone.md section 5), run as it is, with the storage layer in
// memory. What it must do: relay letters it cannot read, keep a letter until it is taken and marked delivered or 30
// days pass, hold only so much per box, take keys only from the Authorization header, say nothing about itself in a
// health check, and treat a box that does not exist like a wrong key.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const letterKeys = (storage: { list: Function } | undefined) => (storage ? storage.list({ prefix: 'letter:' }).then((found: Map<string, unknown>) => found.size) : Promise.resolve(0));

test('the health check says only this mailbox\'s id: random, kept in the gate\'s storage, the same after a restart', async () => {
  const mailbox = mailboxForTest({ guard: false });
  const up = await mailbox.ask('GET', '/v1/up');
  assert.equal(up.status, 200);
  assert.deepEqual(Object.keys(up.body), ['id']);
  assert.match(up.body.id, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual([...up.headers.keys()].sort(), ['cache-control', 'content-type']);
  mailbox.places.restartGate();
  assert.equal((await mailbox.ask('GET', '/v1/up')).body.id, up.body.id, 'kept');
  assert.notEqual((await mailboxForTest().ask('GET', '/v1/up')).body.id, up.body.id, 'another mailbox, another id');
  // A Worker instance asks the gate once.
  const cached = mailboxForTest();
  for (let i = 0; i < 5; i++) await cached.ask('GET', '/v1/up');
  assert.deepEqual(cached.gateCalls, ['mailboxId']);
});

test('the health check reads the instance\'s own id first: a swamped gate does not make it fail', async () => {
  let swamped = false;
  const places = (now: () => number, limits: MailboxLimits) => {
    const base = memoryPlaces(now, limits);
    const gate = base.gate.bind(base);
    return Object.assign(Object.create(base) as Places, {
      gate: () => {
        const real = gate();
        return { ...real, lookup: real.lookup.bind(real), openAllowed: real.openAllowed.bind(real), putSlot: real.putSlot.bind(real), clearSlot: real.clearSlot.bind(real), mailboxId: () => (swamped ? Promise.reject(new Error('the gate is swamped')) : real.mailboxId()) };
      },
    });
  };
  const known = mailboxForTest({ places });
  const id = (await known.ask('GET', '/v1/up')).body.id;
  swamped = true;
  for (let i = 0; i < 3; i++) {
    const up = await known.ask('GET', '/v1/up');
    assert.equal(up.status, 200);
    assert.equal(up.body.id, id);
  }
  // An instance that never asked has no id to say: then the health check does fail (the gate is its only source).
  const fresh = mailboxForTest({ places });
  assert.notEqual((await fresh.ask('GET', '/v1/up')).status, 200);
});

test('a letter goes in with a drop key, comes out with the read key, and is not kept once delivered', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  const sent = await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: new Uint8Array([1, 2, 3, 250]) });
  assert.deepEqual([sent.status, sent.body], [201, { id: '1' }]);
  const second = await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: new Uint8Array([9]) });
  assert.equal(second.body.id, '2');
  const taken = await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  assert.deepEqual(taken.body.letters, [
    { id: '1', body: Buffer.from([1, 2, 3, 250]).toString('base64') },
    { id: '2', body: Buffer.from([9]).toString('base64') },
  ]);
  // Taking does not remove; delivered does, up to the id named.
  assert.equal((await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey })).body.letters.length, 2);
  assert.equal((await mailbox.ask('POST', `/v1/boxes/${box.box}/delivered`, { key: box.readKey, body: { upTo: '1' } })).status, 204);
  assert.deepEqual((await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey })).body.letters.map((one: any) => one.id), ['2']);
  await mailbox.ask('POST', `/v1/boxes/${box.box}/delivered`, { key: box.readKey, body: { upTo: '2' } });
  assert.equal(await letterKeys(mailbox.places.storageOf(box.box)), 0, 'nothing of a delivered letter is kept');
});

test('keys only in the Authorization header; a wrong key and a box that does not exist get the same answer', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  const answers = [
    await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: 'not-the-key' }),
    await mailbox.ask('GET', `/v1/boxes/nobody-has-this-box/letters`, { key: box.readKey }),
    await mailbox.ask('GET', `/v1/boxes/${box.box}/letters?key=${box.readKey}`),
    await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { headers: { Authorization: box.readKey } }),
    // The drop key does not read; the read key does not drop.
    await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.dropKey }),
    await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.readKey, body: 'x' }),
    await mailbox.ask('POST', `/v1/boxes/${box.box}/drop-keys`, { key: box.dropKey }),
    await mailbox.ask('GET', `/v1/boxes/a%2Fb/letters`, { key: box.readKey }),
  ];
  for (const answer of answers) assert.deepEqual([answer.status, answer.body], [401, { code: 'wrong_key' }]);
  // Asking about boxes nobody made leaves nothing behind.
  assert.equal(mailbox.places.storageOf('nobody-has-this-box'), undefined);
});

test('each box holds only so much: a letter 64 KiB at most, a count and a size per box, 32 drop keys', async () => {
  const mailbox = mailboxForTest({ limits: { lettersPerBox: 3, bytesPerBox: 100, dropKeysPerBox: 3 } });
  const box = await mailbox.box();
  const drop = (body: Uint8Array) => mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body });
  assert.deepEqual([(await drop(new Uint8Array(64 * 1024 + 1))).status, (await drop(new Uint8Array(64 * 1024 + 1))).body], [413, { code: 'letter_too_big' }]);
  assert.deepEqual((await drop(new Uint8Array(0))).body, { code: 'empty_letter' });
  assert.equal((await drop(new Uint8Array(60))).status, 201);
  assert.deepEqual([(await drop(new Uint8Array(41))).status, (await drop(new Uint8Array(41))).body], [429, { code: 'box_full' }]);
  assert.equal((await drop(new Uint8Array(20))).status, 201);
  assert.equal((await drop(new Uint8Array(10))).status, 201);
  assert.deepEqual((await drop(new Uint8Array(1))).body, { code: 'box_full' }, 'three letters is the most');
  // Delivered letters make room again.
  await mailbox.ask('POST', `/v1/boxes/${box.box}/delivered`, { key: box.readKey, body: { upTo: '99' } });
  assert.equal((await drop(new Uint8Array(1))).status, 201);
  // Drop keys: the box already has one; two more, then no more; removing one makes room.
  const add = () => mailbox.ask('POST', `/v1/boxes/${box.box}/drop-keys`, { key: box.readKey });
  const second = await add();
  assert.equal((await add()).status, 201);
  assert.deepEqual((await add()).body, { code: 'too_many_keys' });
  assert.equal((await mailbox.ask('DELETE', `/v1/boxes/${box.box}/drop-keys/${second.body.keyId}`, { key: box.readKey })).status, 204);
  assert.equal((await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: second.body.dropKey, body: 'x' })).status, 401, 'a removed drop key drops nothing');
  assert.equal((await add()).status, 201);
  // The real numbers.
  const real = mailboxForTest();
  assert.deepEqual([real.limits.letterMaxBytes, real.limits.lettersPerBox, real.limits.bytesPerBox, real.limits.dropKeysPerBox], [65536, 500, 8 * 1024 * 1024, 32]);
});

test('a GET of letters waits for one (up to its cap), and ends when one comes', async () => {
  const mailbox = mailboxForTest({ limits: { waitMaxSeconds: 1 } });
  const box = await mailbox.box();
  let started = Date.now();
  const empty = await mailbox.ask('GET', `/v1/boxes/${box.box}/letters?wait=25`, { key: box.readKey });
  const waited = Date.now() - started;
  assert.deepEqual(empty.body.letters, []);
  assert.ok(waited >= 900 && waited < 2500, `waited ${waited} ms: the cap, not 25 s`);

  const longer = mailboxForTest();
  const other = await longer.box();
  started = Date.now();
  const waiting = longer.ask('GET', `/v1/boxes/${other.box}/letters?wait=20`, { key: other.readKey });
  setTimeout(() => void longer.ask('POST', `/v1/boxes/${other.box}/letters`, { key: other.dropKey, body: 'hello' }), 200);
  const got = await waiting;
  assert.equal(got.body.letters.length, 1);
  assert.ok(Date.now() - started < 3000, 'it ended when the letter came');
});

test('letters older than 30 days go, taken or not; the alarm clears a box nobody comes to any more', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  // The owner came once (else the box would go after 7 days: the next test).
  await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'old' });
  mailbox.advance(29 * DAY);
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'newer' });
  mailbox.advance(1 * DAY + MIN);
  // Nobody has come for the letters; the alarm alone drops the old one.
  await mailbox.places.alarms();
  assert.equal(await letterKeys(mailbox.places.storageOf(box.box)), 1);
  const taken = await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  assert.deepEqual(taken.body.letters.map((one: any) => Buffer.from(one.body, 'base64').toString()), ['newer']);
  mailbox.advance(29 * DAY);
  await mailbox.places.alarms();
  assert.equal(await letterKeys(mailbox.places.storageOf(box.box)), 0);
  assert.equal(await mailbox.places.storageOf(box.box)!.getAlarm(), null, 'no alarm left with no letters');
});

test('a box never taken from (no take, no watch) goes whole after 7 days; one taken from once stays', async () => {
  const mailbox = mailboxForTest();
  const never = await mailbox.box();
  const taken = await mailbox.box();
  const watched = await mailbox.box();
  await mailbox.ask('GET', `/v1/boxes/${taken.box}/letters`, { key: taken.readKey });
  await mailbox.watch(watched.box, watched.readKey);
  await mailbox.ask('POST', `/v1/boxes/${never.box}/letters`, { key: never.dropKey, body: 'nobody reads this' });
  assert.equal(await mailbox.places.storageOf(never.box)!.getAlarm() !== null, true, 'the alarm is set when the box is opened');
  mailbox.advance(7 * DAY - MIN);
  await mailbox.places.alarms();
  assert.equal(mailbox.places.boxIds().length, 3, 'not before 7 days');
  mailbox.advance(2 * MIN);
  mailbox.places.hibernate();
  await mailbox.places.alarms();
  assert.deepEqual(mailbox.places.boxIds().sort(), [taken.box, watched.box].sort());
  assert.equal((await mailbox.ask('GET', `/v1/boxes/${never.box}/letters`, { key: never.readKey })).status, 401, 'gone: keys and letters');
  assert.equal(mailbox.places.storageOf(never.box), undefined);
  // The others hold no alarm for it any more (nothing waits in them).
  assert.equal(await mailbox.places.storageOf(taken.box)!.getAlarm(), null);
});

test('a box record saved by an earlier mailbox (fields missing) is read with defaults: no NaN, nothing lost', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'kept before' });
  const storage = mailbox.places.storageOf(box.box)!;
  const record = (await storage.get<Record<string, unknown>>('box'))!;
  // As round 1 saved it: no openedAt, no watchHour; and next lost too.
  delete record.openedAt;
  delete record.watchHour;
  delete record.next;
  await storage.put('box', record);
  mailbox.places.hibernate();
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'kept after' });
  const alarm = await storage.getAlarm();
  assert.equal(Number.isFinite(alarm), true, `the alarm is a time (${alarm})`);
  for (let i = 0; i < 3; i++) assert.equal((await mailbox.watch(box.box, box.readKey)).answer.status, 101, 'watches counted from 0');
  const taken = await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  assert.deepEqual(taken.body.letters.map((letter: { id: string }) => letter.id), ['1', '2'], 'the new letter does not take the old one\'s id');
  assert.deepEqual(taken.body.letters.map((letter: { body: string }) => Buffer.from(letter.body, 'base64').toString()), ['kept before', 'kept after']);
  const saved = (await storage.get<Record<string, unknown>>('box'))!;
  assert.equal(Number.isFinite(saved.openedAt), true);
});

test('last-take: with a drop key, rounded down to 5 minutes before it leaves; null before the first take', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  assert.deepEqual((await mailbox.ask('GET', `/v1/boxes/${box.box}/last-take`, { key: box.dropKey })).body, { at: null });
  await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  const at = Date.parse((await mailbox.ask('GET', `/v1/boxes/${box.box}/last-take`, { key: box.dropKey })).body.at);
  assert.equal(at % (5 * MIN), 0);
  assert.ok(Date.now() - at < 5 * MIN + 1000);
  assert.equal((await mailbox.ask('GET', `/v1/boxes/${box.box}/last-take`, { key: box.readKey })).status, 401, 'the read key is not the phone\'s');
});

test('slots: one per box, a new one replaces it, another box cannot take it, at most 10 minutes, gone with the box', async () => {
  const mailbox = mailboxForTest();
  const a = await mailbox.box();
  const b = await mailbox.box();
  const put = (box: typeof a, slot: string, minutes = 10) => mailbox.ask('PUT', `/v1/boxes/${box.box}/slot`, { key: box.readKey, body: { slot, dropKey: box.dropKey, until: new Date(Date.now() + minutes * MIN).toISOString() } });
  const look = (slot: string, from = '198.51.100.1') => mailbox.ask('GET', '/v1/slot', { headers: { 'LUDYN-Slot': slot }, from });
  assert.equal((await put(a, 'AB12')).status, 204);
  const card = (await look('AB12')).body;
  assert.deepEqual([card.box, card.dropKey], [a.box, a.dropKey]);
  assert.deepEqual([(await put(b, 'AB12')).status, (await put(b, 'AB12')).body], [409, { code: 'slot_taken' }]);
  // A new slot replaces the box's old one.
  assert.equal((await put(a, 'CD34')).status, 204);
  assert.deepEqual((await look('AB12')).body, { code: 'slot_unknown' });
  assert.equal((await put(b, 'AB12')).status, 204, 'free again');
  // Never more than 10 minutes, whatever until says.
  assert.equal((await put(a, 'EF56', 60)).status, 204);
  assert.ok(Date.parse((await look('EF56')).body.until) <= Date.now() + 10 * MIN + 1000);
  mailbox.advance(10 * MIN + 1000);
  assert.equal((await look('EF56')).status, 404);
  // The alarm clears slots past their time even if nobody looks.
  assert.equal((await put(a, 'GH78')).status, 204);
  mailbox.advance(11 * MIN);
  await mailbox.places.alarms();
  // Bad input; the read key is needed; a removed box's slot goes too.
  assert.equal((await mailbox.ask('PUT', `/v1/boxes/${a.box}/slot`, { key: a.readKey, body: { slot: 'ab12', dropKey: 'x', until: new Date().toISOString() } })).status, 400);
  assert.equal((await mailbox.ask('PUT', `/v1/boxes/${a.box}/slot`, { key: a.dropKey, body: { slot: 'ZZ99', dropKey: 'x', until: new Date().toISOString() } })).status, 401);
  assert.equal((await put(a, 'JK90')).status, 204);
  assert.equal((await mailbox.ask('DELETE', `/v1/boxes/${a.box}`, { key: a.readKey })).status, 204);
  assert.equal((await look('JK90')).status, 404);
  assert.equal((await mailbox.ask('GET', `/v1/boxes/${a.box}/letters`, { key: a.readKey })).status, 401, 'the box is gone');
  assert.equal((await mailbox.ask('DELETE', `/v1/boxes/${b.box}/slot`, { key: b.readKey })).status, 204);
  assert.equal((await look('AB12')).status, 404);
});

test('unknown routes and methods are 404 with nothing about the mailbox', async () => {
  const mailbox = mailboxForTest();
  for (const [method, path] of [['GET', '/'], ['GET', '/v1'], ['PUT', '/v1/boxes'], ['GET', '/v2/up'], ['POST', '/v1/up']] as const) {
    const answer = await mailbox.ask(method, path);
    assert.deepEqual([answer.status, answer.body], [404, { code: 'unknown' }], `${method} ${path}`);
  }
});
