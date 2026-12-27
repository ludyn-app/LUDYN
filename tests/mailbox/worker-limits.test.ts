import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressKey, addressOf } from '../../cloud/mailbox/src/address.ts';
import { IsolateGuard } from '../../cloud/mailbox/src/isolate.ts';
import { LIMITS } from '../../cloud/mailbox/src/limits.ts';
import { mailboxForTest as mailboxAt } from './helpers.ts';

// The mailbox Worker's rate limits on pairing attempts (per address 10 a minute and 60 an hour, the whole mailbox
// 1000 a minute) and three more points:
//   1. an IPv6 address counts by its /64;
//   2. X-Forwarded-For counts only when our own reverse proxy added it;
//   3. the whole-mailbox number is not a hard cap: filling it must not stop everyone from pairing.

const MIN = 60_000;
// The windows are the calendar minute and hour: each test starts at the top of an hour, on a clock that moves only when
// the test says, so no window ends in the middle of a test.
const TOP_OF_HOUR = Date.UTC(2026, 11, 15, 10, 0, 0);
const mailboxForTest = (options: Parameters<typeof mailboxAt>[0] = {}) => mailboxAt({ stoppedAt: TOP_OF_HOUR, ...options });
const look = (mailbox: ReturnType<typeof mailboxAt>, from: string, headers: Record<string, string> = {}) => mailbox.ask('GET', '/v1/slot', { headers: { 'LUDYN-Slot': 'ZZZZ', ...headers }, from });
const statuses = async (count: number, once: () => Promise<{ status: number }>) => {
  const seen: number[] = [];
  for (let i = 0; i < count; i++) seen.push((await once()).status);
  return seen;
};

test('per address: 10 lookups a minute, 60 an hour; every lookup counts, found or not', async () => {
  const mailbox = mailboxForTest();
  assert.deepEqual(await statuses(11, () => look(mailbox, '198.51.100.5')), [...new Array(10).fill(404), 429]);
  assert.deepEqual((await look(mailbox, '198.51.100.5')).body, { code: 'too_many_lookups' });
  assert.equal((await look(mailbox, '198.51.100.6')).status, 404, 'another address is not held back');
  // Next minute: again, until 60 in the hour.
  let allowed = 10;
  for (let minute = 1; minute < 8; minute++) {
    mailbox.advance(MIN);
    const seen = await statuses(10, () => look(mailbox, '198.51.100.5'));
    allowed += seen.filter((status) => status === 404).length;
  }
  assert.equal(allowed, 60, 'sixty in the hour');
  mailbox.advance(60 * MIN);
  assert.equal((await look(mailbox, '198.51.100.5')).status, 404, 'a new hour');
});

test('IPv6 counts by /64: addresses in one /64 share a count, another /64 has its own', async () => {
  assert.equal(addressKey('2001:db8:aa:bb:1::1'), addressKey('2001:db8:aa:bb:ffff:ffff:ffff:ffff'));
  assert.notEqual(addressKey('2001:db8:aa:bb::1'), addressKey('2001:db8:aa:bc::1'));
  assert.equal(addressKey('::ffff:198.51.100.9'), '198.51.100.9');
  const mailbox = mailboxForTest();
  // Ten addresses of one /64, one try each: the eleventh is refused.
  for (let i = 1; i <= 10; i++) assert.equal((await look(mailbox, `2001:db8:aa:bb::${i.toString(16)}`)).status, 404);
  assert.equal((await look(mailbox, '2001:db8:aa:bb:9:9:9:9')).status, 429);
  assert.equal((await look(mailbox, '2001:db8:aa:bc::1')).status, 404);
  // An IPv4 address written as IPv6 is that IPv4 address.
  for (let i = 0; i < 10; i++) await look(mailbox, '198.51.100.9');
  assert.equal((await look(mailbox, '::ffff:198.51.100.9')).status, 429);
});

test('X-Forwarded-For counts only from our own proxy (its key), and then only the entry it added', async () => {
  // No proxy of ours: X-Forwarded-For is whatever the client wrote, and changes nothing.
  const plain = mailboxForTest();
  for (let i = 0; i < 10; i++) await look(plain, '198.51.100.20', { 'X-Forwarded-For': `10.0.0.${i}` });
  assert.equal((await look(plain, '198.51.100.20', { 'X-Forwarded-For': '10.9.9.9' })).status, 429);
  // A proxy of ours: with its key the last entry counts; earlier entries are the client's own words.
  const proxied = mailboxForTest({ proxyKey: 'proxy-secret-for-test' });
  const viaProxy = (client: string, spoof: string) => look(proxied, '192.0.2.1', { 'LUDYN-Proxy-Key': 'proxy-secret-for-test', 'X-Forwarded-For': `${spoof}, ${client}` });
  for (let i = 0; i < 10; i++) assert.equal((await viaProxy('198.51.100.30', `10.0.0.${i}`)).status, 404);
  assert.equal((await viaProxy('198.51.100.30', '10.1.1.1')).status, 429, 'the spoofed first entry does not make a new address');
  assert.equal((await viaProxy('198.51.100.31', '10.0.0.1')).status, 404, 'another real client');
  // The wrong key: the request is not from our proxy, so the edge's address counts, not X-Forwarded-For.
  for (let i = 0; i < 10; i++) await look(proxied, '198.51.100.40', { 'LUDYN-Proxy-Key': 'guess', 'X-Forwarded-For': `10.2.0.${i}` });
  assert.equal((await look(proxied, '198.51.100.40', { 'LUDYN-Proxy-Key': 'guess', 'X-Forwarded-For': '10.3.0.1' })).status, 429);
});

test('the whole-mailbox number is not a hard cap: past it each address gets 2 a minute, and nobody is shut out', async () => {
  const mailbox = mailboxForTest({ limits: { lookupsPerMinute: 30 } });
  // Someone with many addresses fills the minute.
  for (let i = 0; i < 40; i++) await look(mailbox, `203.0.113.${i}`);
  // A person pairing now still gets through: twice, then waits for the next minute.
  assert.deepEqual(await statuses(3, () => look(mailbox, '198.51.100.77')), [404, 404, 429]);
  // An address already past 2 this minute is held back while it is busy.
  const busy = mailboxForTest({ limits: { lookupsPerMinute: 30 } });
  for (let i = 0; i < 3; i++) await look(busy, '198.51.100.88');
  for (let i = 0; i < 40; i++) await look(busy, `203.0.113.${i}`);
  assert.equal((await look(busy, '198.51.100.88')).status, 429);
  // The next minute is quiet again: 10 each.
  busy.advance(MIN);
  assert.deepEqual(await statuses(10, () => look(busy, '198.51.100.89')), new Array(10).fill(404));
  assert.deepEqual([busy.limits.lookupsPerAddressPerMinute, busy.limits.lookupsPerAddressPerHour, mailboxForTest().limits.lookupsPerMinute, busy.limits.lookupsPerAddressWhenBusy], [10, 60, 1000, 2]);
});

test('new boxes: 10 an hour per address', async () => {
  const mailbox = mailboxForTest();
  const open = (from: string) => mailbox.ask('POST', '/v1/boxes', { from });
  assert.deepEqual(await statuses(11, () => open('198.51.100.50')), [...new Array(10).fill(201), 429]);
  assert.deepEqual((await open('198.51.100.50')).body, { code: 'too_many_boxes' });
  assert.equal((await open('2001:db8:5::1')).status, 201);
  mailbox.advance(60 * MIN);
  assert.equal((await open('198.51.100.50')).status, 201);
});

test('refused lookups are not counted: one address alone cannot make the mailbox busy, nor use up its own hour', async () => {
  const mailbox = mailboxForTest({ limits: { lookupsPerMinute: 30 } });
  // One address, refused after 10, keeps asking: the mailbox is not busy for anyone else.
  for (let i = 0; i < 100; i++) await look(mailbox, '198.51.100.60');
  assert.deepEqual(await statuses(10, () => look(mailbox, '198.51.100.61')), new Array(10).fill(404));
  // Its own refusals did not use up its hour: next minute it has 10 again.
  mailbox.advance(MIN);
  assert.deepEqual(await statuses(11, () => look(mailbox, '198.51.100.60')), [...new Array(10).fill(404), 429]);
});

// The second review: /48 above /64; refusals kept by the Worker instance before the gate; a box's routes never through
// the gate; hour counts in storage; no usable address refused; the slot alphabet; a box's routes limited per address.

test('IPv6 also counts by /48: 30 lookups a minute, 180 an hour across all its /64s', async () => {
  assert.deepEqual(addressOf('2001:db8:5:1::1'), { key: '2001:db8:5:1::/64', wide: '2001:db8:5::/48' });
  const mailbox = mailboxForTest();
  const from = (i: number) => `2001:db8:5:${i.toString(16)}::1`;
  for (let i = 0; i < 30; i++) assert.equal((await look(mailbox, from(i))).status, 404);
  assert.deepEqual([(await look(mailbox, from(99))).status, (await look(mailbox, from(100))).body], [429, { code: 'too_many_lookups' }]);
  assert.equal((await look(mailbox, '2001:db8:6:1::1')).status, 404, 'another /48');
  let allowed = 30;
  for (let minute = 1; minute < 10; minute++) {
    mailbox.advance(MIN);
    for (let i = 0; i < 30; i++) if ((await look(mailbox, from(1000 + minute * 40 + i))).status === 404) allowed++;
  }
  assert.equal(allowed, 180, 'a hundred and eighty in the hour');
});

test('no usable address is refused, not counted together: none, garbage, Pseudo IPv4 (240.0.0.0/4)', async () => {
  const mailbox = mailboxForTest();
  for (const from of ['', 'not an address', '240.0.0.7', '::ffff:250.1.1.1']) {
    for (const [method, path] of [['GET', '/v1/slot'], ['POST', '/v1/boxes'], ['GET', '/v1/boxes/abc/letters']] as const) {
      const answer = await mailbox.ask(method, path, { from, headers: { 'LUDYN-Slot': 'ABCD' } });
      assert.deepEqual([answer.status, answer.body], [400, { code: 'no_address' }], `${method} ${path} from ${JSON.stringify(from)}`);
    }
  }
  assert.equal((await mailbox.ask('GET', '/v1/up', { from: '' })).status, 200, 'the health check needs no address');
  assert.deepEqual(mailbox.gateCalls, ['mailboxId'], 'only the health check asked the gate (for the mailbox id), once');
});

test('a slot name that cannot be one (Crockford: no I, L, O, U) is answered before the gate and not counted', async () => {
  const mailbox = mailboxForTest();
  for (const name of ['', 'abcd', 'ABC', 'ABCDE', 'ABCI', 'L000', 'OOPS', 'U123']) {
    for (let i = 0; i < 3; i++) assert.equal((await look(mailbox, '198.51.100.70', { 'LUDYN-Slot': name })).status, 404);
  }
  assert.deepEqual(mailbox.gateCalls, [], 'the gate was not asked');
  assert.deepEqual(await statuses(10, () => look(mailbox, '198.51.100.70')), new Array(10).fill(404), 'none of them was counted');
  const box = await mailbox.box();
  const put = (slot: string) => mailbox.ask('PUT', `/v1/boxes/${box.box}/slot`, { key: box.readKey, body: { slot, dropKey: box.dropKey, until: new Date(Date.now() + MIN).toISOString() } });
  assert.equal((await put('ABCI')).status, 400);
  assert.equal((await put('ABCU')).status, 400);
  assert.equal((await put('ABCZ')).status, 204);
});

test('a refusal from the gate is kept by the Worker instance until it runs out: asking again does not reach the gate', async () => {
  const mailbox = mailboxForTest();
  for (let i = 0; i < 11; i++) await look(mailbox, '198.51.100.80');
  const reached = mailbox.gateCalls.length;
  assert.equal(reached, 11);
  for (let i = 0; i < 50; i++) assert.deepEqual((await look(mailbox, '198.51.100.80')).body, { code: 'too_many_lookups' });
  assert.equal(mailbox.gateCalls.length, reached, 'fifty more, none of them at the gate');
  assert.equal((await look(mailbox, '198.51.100.81')).status, 404, 'another address goes on to the gate');
  mailbox.advance(MIN);
  assert.equal((await look(mailbox, '198.51.100.80')).status, 404, 'the next minute: asked again');
  // Without the instance's memory, the gate gives the same answers.
  const bare = mailboxForTest({ guard: false });
  assert.deepEqual(await statuses(12, () => look(bare, '198.51.100.80')), [...new Array(10).fill(404), 429, 429]);
});

test('the hour counts are in the gate\'s storage: the gate put away and built again each minute still lets 60 through in the hour', async () => {
  const mailbox = mailboxForTest({ guard: false });
  let allowed = 0;
  for (let minute = 0; minute < 10; minute++) {
    mailbox.places.restartGate();
    for (let i = 0; i < 10; i++) if ((await look(mailbox, '198.51.100.90')).status === 404) allowed++;
    mailbox.advance(MIN);
  }
  assert.equal(allowed, 60);
  // Boxes too.
  for (let i = 0; i < 10; i++) await mailbox.ask('POST', '/v1/boxes', { from: '198.51.100.91' });
  mailbox.places.restartGate();
  assert.equal((await mailbox.ask('POST', '/v1/boxes', { from: '198.51.100.91' })).status, 429);
  // Old hours' counts are deleted by the alarm.
  mailbox.advance(2 * 60 * MIN);
  await mailbox.places.alarms();
  assert.equal((await look(mailbox, '198.51.100.90')).status, 404);
});

test('a paired computer and phone never go through the gate: letters, keys, watches, last-take', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  const before = [...mailbox.gateCalls];
  const { watch } = await mailbox.watch(box.box, box.readKey);
  const drop = await mailbox.ask('POST', `/v1/boxes/${box.box}/drop-keys`, { key: box.readKey });
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: drop.body.dropKey, body: 'hello' });
  await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  await mailbox.ask('POST', `/v1/boxes/${box.box}/delivered`, { key: box.readKey, body: { upTo: '1' } });
  await mailbox.ask('GET', `/v1/boxes/${box.box}/last-take`, { key: drop.body.dropKey });
  await mailbox.ask('DELETE', `/v1/boxes/${box.box}/drop-keys/${drop.body.keyId}`, { key: box.readKey });
  assert.deepEqual(watch!.told, ['letters']);
  assert.deepEqual(mailbox.gateCalls, before, 'nothing of it reached the gate');
  assert.deepEqual(before, ['openAllowed'], 'only opening the box did');
});

test('a box\'s routes are limited per address by the Worker instance: 300 a minute (and 1200 per /48)', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  const take = (from: string) => mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey, from });
  let ok = 0;
  for (let i = 0; i < 300; i++) if ((await take('198.51.100.100')).status === 200) ok++;
  assert.equal(ok, 300, 'three hundred in the minute (the box was opened from another address)');
  assert.deepEqual((await take('198.51.100.100')).body, { code: 'too_many_requests' });
  assert.equal((await take('198.51.100.101')).status, 200);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 300; j++) await take(`2001:db8:9:${i}::1`);
  assert.equal((await take('2001:db8:9:ff::1')).status, 429, 'the /48 is full');
  mailbox.advance(MIN);
  assert.equal((await take('198.51.100.100')).status, 200, 'the next minute');
});

test('a Worker instance with its counts full lets go of the oldest address only, never all of them', () => {
  const guard = new IsolateGuard(() => Date.UTC(2026, 11, 15, 10, 0, 0), { ...LIMITS, boxRequestsPerAddressPerMinute: 3 }, 3);
  const who = (n: number) => ({ key: `198.51.100.${n}`, wide: `198.51.100.${n}` });
  for (let i = 0; i < 3; i++) guard.boxRequest(who(1));
  assert.throws(() => guard.boxRequest(who(1)), /429 too_many_requests/);
  guard.boxRequest(who(2));
  guard.boxRequest(who(3));
  // Room for a fourth: the first noted (address 1) goes, 2 and 3 keep their counts.
  guard.boxRequest(who(4));
  assert.deepEqual([1, 2, 3, 4].map((n) => guard.counts(who(n).key)), [false, true, true, true]);
  for (let i = 0; i < 2; i++) guard.boxRequest(who(2));
  assert.throws(() => guard.boxRequest(who(2)), /429/, 'address 2 still counted: full after three');
});
