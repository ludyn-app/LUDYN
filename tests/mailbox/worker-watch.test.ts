import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mailboxForTest } from './helpers.ts';

// How the computer waits: a watch on its box, a WebSocket the box's Durable Object holds while it sleeps. The box says
// "letters" when one comes and nothing else; one watch per box; the computer says nothing on it. And sleep itself: the
// box's object is thrown away with only its storage and watches kept, as Cloudflare does, and the box built on waking
// loses no letter.

test('a watch is told "letters" for each letter, and only that; it needs the read key and an upgrade', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  assert.deepEqual([(await mailbox.ask('GET', `/v1/boxes/${box.box}/watch`, { key: box.readKey })).status, (await mailbox.ask('GET', `/v1/boxes/${box.box}/watch`, { key: box.readKey })).body], [426, { code: 'upgrade_required' }]);
  for (const key of [undefined, 'wrong', box.dropKey]) {
    const refused = await mailbox.watch(box.box, key);
    assert.deepEqual([refused.answer.status, refused.answer.body, refused.watch], [401, { code: 'wrong_key' }, null]);
  }
  assert.equal((await mailbox.watch('no-such-box', box.readKey)).answer.status, 401);
  assert.equal(mailbox.places.watchesOf(box.box), 0);

  const { watch } = await mailbox.watch(box.box, box.readKey);
  assert.ok(watch);
  assert.deepEqual(watch.told, [], 'nothing said on opening');
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'one' });
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'two' });
  assert.deepEqual(watch.told, ['letters', 'letters']);
  // Taking and marking delivered say nothing.
  await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  await mailbox.ask('POST', `/v1/boxes/${box.box}/delivered`, { key: box.readKey, body: { upTo: '2' } });
  assert.deepEqual(watch.told, ['letters', 'letters']);
  // A refused letter says nothing either.
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: new Uint8Array(0) });
  assert.equal(watch.told.length, 2);
});

test('one watch per box; a word from the computer ends it; removing the box closes it; opening it counts as coming for letters', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  const first = (await mailbox.watch(box.box, box.readKey)).watch!;
  const at = Date.parse((await mailbox.ask('GET', `/v1/boxes/${box.box}/last-take`, { key: box.dropKey })).body.at);
  assert.ok(Date.now() - at < 5 * 60_000 + 1000, 'last-take moved when the watch opened');
  const second = (await mailbox.watch(box.box, box.readKey)).watch!;
  assert.deepEqual(first.closed, { code: 1000, reason: 'replaced' });
  assert.equal(mailbox.places.watchesOf(box.box), 1);
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'x' });
  assert.deepEqual([first.told, second.told], [[], ['letters']]);
  second.say('ping');
  assert.deepEqual(second.closed, { code: 1008, reason: 'nothing to say' });
  assert.equal(mailbox.places.watchesOf(box.box), 0);
  const third = (await mailbox.watch(box.box, box.readKey)).watch!;
  third.drop();
  assert.equal(mailbox.places.watchesOf(box.box), 0, 'a watch whose other end went away is let go');
  const fourth = (await mailbox.watch(box.box, box.readKey)).watch!;
  await mailbox.ask('DELETE', `/v1/boxes/${box.box}`, { key: box.readKey });
  assert.deepEqual(fourth.closed, { code: 1000, reason: 'box removed' });
});

test('asleep: the box object is thrown away, its watch kept; a letter wakes a new one that tells the watch, and nothing is lost', async () => {
  const mailbox = mailboxForTest();
  const box = await mailbox.box();
  const { watch } = await mailbox.watch(box.box, box.readKey);
  assert.equal(mailbox.places.wakes(box.box), 1);
  const sent: string[] = [];
  assert.equal(mailbox.places.hibernate(), 1, 'one box object put to sleep');
  for (let round = 1; round <= 3; round++) {
    // Asleep while nothing happens (already asleep from the round before: no object is awake to put to sleep).
    assert.equal(mailbox.places.hibernate(), 0);
    assert.equal(mailbox.places.watchesOf(box.box), 1, 'the watch outlives the object');
    const text = `letter ${round}`;
    sent.push(text);
    await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: text });
    assert.equal(mailbox.places.wakes(box.box), round + 1, 'woken by the letter: a new object, built from storage');
    assert.equal(watch!.told.length, round, 'the new object told the watch it found in the runtime');
    // Asleep again between the notice and the take.
    mailbox.places.hibernate();
  }
  const taken = await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  assert.deepEqual(taken.body.letters.map((one: any) => Buffer.from(one.body, 'base64').toString()), sent);
  assert.deepEqual(taken.body.letters.map((one: any) => one.id), ['1', '2', '3'], 'ids go on across sleeps');

  // Letters dropped while asleep with no watch at all are kept, and the next watch takes them on opening.
  watch!.drop();
  mailbox.places.hibernate();
  await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: box.dropKey, body: 'while nobody watched' });
  mailbox.places.hibernate();
  const again = (await mailbox.watch(box.box, box.readKey)).watch!;
  assert.deepEqual(again.told, []);
  const waiting = await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey });
  assert.equal(waiting.body.letters.length, 4);
  // Keys, limits and the 30-day sweep survive sleep: they are in storage.
  mailbox.places.hibernate();
  assert.equal((await mailbox.ask('POST', `/v1/boxes/${box.box}/letters`, { key: 'wrong', body: 'x' })).status, 401);
  mailbox.advance(31 * 24 * 60 * 60_000);
  mailbox.places.hibernate();
  await mailbox.places.alarms();
  assert.equal((await mailbox.ask('GET', `/v1/boxes/${box.box}/letters`, { key: box.readKey })).body.letters.length, 0);
});

test('a box with a GET waiting for letters is not put to sleep (Cloudflare would not either)', async () => {
  const mailbox = mailboxForTest({ limits: { waitMaxSeconds: 1 } });
  const box = await mailbox.box();
  const waiting = mailbox.ask('GET', `/v1/boxes/${box.box}/letters?wait=1`, { key: box.readKey });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(mailbox.places.hibernate(), 0);
  await waiting;
  assert.equal(mailbox.places.hibernate(), 1);
});

test('opening watches is counted by the box itself, 120 an hour, in its storage (asleep or not); refused ones not counted', async () => {
  const mailbox = mailboxForTest({ stoppedAt: Date.UTC(2026, 11, 15, 10, 0, 0) });
  const box = await mailbox.box();
  for (let i = 0; i < 120; i++) {
    if (i % 40 === 0) mailbox.places.hibernate();
    assert.equal((await mailbox.watch(box.box, box.readKey, `198.51.100.${(i % 50) + 1}`)).answer.status, 101);
  }
  const refused = await mailbox.watch(box.box, box.readKey, '203.0.113.9');
  assert.deepEqual([refused.answer.status, refused.answer.body], [429, { code: 'too_many_watches' }], 'whatever the address');
  // Another box is not held back; the next hour this one opens again.
  const other = await mailbox.box();
  assert.equal((await mailbox.watch(other.box, other.readKey)).answer.status, 101);
  for (let i = 0; i < 5; i++) await mailbox.watch(box.box, box.readKey);
  mailbox.advance(60 * 60_000);
  assert.equal((await mailbox.watch(box.box, box.readKey)).answer.status, 101, 'the refusals did not use up the next hour');
  // A wrong key is refused before anything is counted.
  const third = await mailbox.box();
  for (let i = 0; i < 200; i++) await mailbox.watch(third.box, 'wrong');
  assert.equal((await mailbox.watch(third.box, third.readKey)).answer.status, 101);
  // None of this went through the gate.
  assert.deepEqual(mailbox.gateCalls.filter((call) => call !== 'openAllowed'), []);
});
