import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startLocalMailbox } from '../../cloud/mailbox/src/local.ts';
import { call, startTestCore, until } from '../core/helpers.ts';
import { FakePhone } from '../fixtures/fake-phone.ts';

// The computer's side (src/core/phone) against the mailbox Worker itself (cloud/mailbox), served on this computer over
// real HTTP with its storage in memory: no fake mailbox in between. A phone pairs by the QR code and by the typed
// code, the person says yes, notes go through, and the mailbox never held anything it could read.

async function setUp(t: { after(fn: () => Promise<void>): void }) {
  const mailbox = await startLocalMailbox();
  const desk = await startTestCore({ phone: { mailbox: mailbox.url } });
  const phones: FakePhone[] = [];
  t.after(async () => {
    for (const phone of phones) await phone.stop();
    await desk.stop();
    await mailbox.close();
  });
  const phone = (name: string) => {
    const one = new FakePhone(name);
    phones.push(one);
    return one;
  };
  return { mailbox, desk, phone };
}

/** The phone's notes in the drawer, with their text. */
const phoneNotes = async (desk: Parameters<typeof call>[0]) => (await call(desk, '/drawer')).body.items.filter((note: any) => note.source === 'phone');

/** Everything the mailbox keeps, as text: every box's letters (base64 decoded) and records. */
async function everythingKept(mailbox: Awaited<ReturnType<typeof startLocalMailbox>>): Promise<string> {
  const kept: string[] = [];
  for (const box of mailbox.places.boxIds()) {
    const storage = mailbox.places.storageOf(box);
    if (!storage) continue;
    for (const [key, value] of await storage.list<unknown>({ prefix: '' })) {
      kept.push(key, JSON.stringify(value));
      if (key.startsWith('letter:')) kept.push(Buffer.from(String(value), 'base64').toString('latin1'));
    }
  }
  return kept.join('\n');
}

test('pairing by QR through the Worker: the person says yes, three notes reach the drawer, the mailbox read none of them', async (t) => {
  const { mailbox, desk, phone } = await setUp(t);
  const pixel = phone('Pixel 8');
  const offer = (await call(desk, '/phone/offers', { method: 'POST' })).body;
  await pixel.scan(offer.qr);
  await pixel.until('waiting');
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.state === 'waiting'), 'the phone waiting');
  assert.equal((await call(desk, `/phone/devices/${pixel.device}/yes`, { method: 'POST' })).status, 200);
  await pixel.until('paired');

  const secret = 'a note only the computer may read 7f3a';
  const answers = await Promise.all([pixel.writeNote(secret), pixel.writeNote('second'), pixel.writeNote('third')]);
  for (const answer of answers) assert.deepEqual([answer.status, answer.body.stamp], [200, 'arrived'], JSON.stringify(answer.body));
  const drawer = await until(() => phoneNotes(desk), (notes) => notes.length === 3, 'three notes in the drawer');
  assert.deepEqual(drawer.map((note: any) => note.text).sort(), [secret, 'second', 'third'].sort());

  // The phone sees when the computer last came for letters, rounded down to 5 minutes.
  const at = await pixel.lastTake();
  assert.ok(at !== null && Date.parse(at) % (5 * 60_000) === 0);

  // What the mailbox was given (every letter, both ways) and what it still holds: no note text, no phone name.
  assert.ok(mailbox.letters.length >= 8, `${mailbox.letters.length} letters went through`);
  assert.ok(mailbox.places.boxIds().length >= 2, 'the computer\'s box and the phone\'s');
  const given = mailbox.letters.map((letter) => Buffer.from(letter).toString('latin1')).join('\n');
  assert.ok(given.includes('"replyBox"'), 'the check reads the letters: the hello\'s routing part is plain, by design');
  const kept = await everythingKept(mailbox);
  for (const plain of [secret, 'second', 'Pixel 8']) {
    assert.ok(!given.includes(plain), `a letter carried ${JSON.stringify(plain)} in the clear`);
    assert.ok(!kept.includes(plain), `the mailbox kept ${JSON.stringify(plain)}`);
  }
});

test('pairing by the typed code through the Worker, and a wrong code pairs nothing', async (t) => {
  const { mailbox, desk, phone } = await setUp(t);
  const offer = (await call(desk, '/phone/offers', { method: 'POST' })).body;
  const wrong = phone('Wrong code');
  await wrong.type(mailbox.url, 'ZZZZ-AAAA-BBBB-CCCC-DDDD');
  await wrong.until('failed');
  assert.match(wrong.failure, /slot/);
  const typed = phone('Typed');
  await typed.type(mailbox.url, offer.code);
  await typed.until('waiting');
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.state === 'waiting'), 'the typed phone waiting');
  assert.equal((await call(desk, `/phone/devices/${typed.device}/yes`, { method: 'POST' })).status, 200);
  await typed.until('paired');
  assert.equal((await typed.writeNote('typed and through')).body.stamp, 'arrived');
  await until(() => phoneNotes(desk), (notes) => notes.some((note: any) => note.text === 'typed and through'), 'the note in the drawer');
});

test('the computer waits on a watch at the Worker: every box asleep between notes, no note lost, no GET that waits', async (t) => {
  const { mailbox, desk, phone } = await setUp(t);
  const pixel = phone('Sleeper');
  const offer = (await call(desk, '/phone/offers', { method: 'POST' })).body;
  await pixel.scan(offer.qr);
  await pixel.until('waiting');
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.state === 'waiting'), 'the phone waiting');
  await call(desk, `/phone/devices/${pixel.device}/yes`, { method: 'POST' });
  await pixel.until('paired');
  await until(async () => mailbox.places.watchesOf(pixel.deskBox), (count) => count === 1, 'the computer\'s watch');

  const texts: string[] = [];
  for (let round = 1; round <= 4; round++) {
    // Everything idle goes to sleep: the computer's box (only its watch kept) and the phone's.
    mailbox.hibernate();
    const wakesBefore = mailbox.places.wakes(pixel.deskBox);
    const text = `note ${round}, sent while the box slept`;
    texts.push(text);
    assert.equal((await pixel.writeNote(text)).body.stamp, 'arrived');
    assert.ok(mailbox.places.wakes(pixel.deskBox) > wakesBefore, 'the letter woke the computer\'s box');
  }
  const drawer = await until(() => phoneNotes(desk), (notes) => notes.length === 4, 'four notes in the drawer');
  assert.deepEqual(drawer.map((note: any) => note.text).sort(), texts.sort());
  assert.equal(mailbox.places.watchesOf(pixel.deskBox), 1, 'still the one watch');
  const deskRequests = mailbox.requests.filter((request) => request.path.startsWith(`/v1/boxes/${pixel.deskBox}/`));
  assert.equal(deskRequests.filter((request) => request.path.endsWith('/watch')).length, 1);
  assert.deepEqual(deskRequests.filter((request) => /[?&]wait=[1-9]/.test(request.path)), [], 'no GET of letters that waits');
});
