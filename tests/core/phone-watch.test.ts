import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startFakeMailbox } from '../fixtures/fake-mailbox.mjs';
import { FakePhone } from '../fixtures/fake-phone.ts';
import { readTicket } from '../../src/core/phone/pairing.ts';
import { call, openEvents, startTestCore, until } from './helpers.ts';

// How this computer waits for letters (src/core/phone/bridge.ts): one watch on its box (a WebSocket), never a GET that
// waits; letters taken when the mailbox says so; nothing ever sent on the watch; a lost watch opened again after a
// wait; a lost notice found by the sweep.

async function setUp(t: { after(fn: () => Promise<void>): void }, phone: { sweepMs?: number; deskTimeoutMs?: number; waits?: { first?: number; last?: number; settled?: number; replacedFirst?: number; replacedLast?: number } } = {}) {
  const mailbox = await startFakeMailbox();
  const desk = await startTestCore({ phone: { mailbox: mailbox.url, ...phone } });
  const phones: FakePhone[] = [];
  t.after(async () => {
    for (const one of phones) await one.stop();
    await desk.stop();
    await mailbox.close();
  });
  const pair = async (name: string) => {
    const one = new FakePhone(name);
    phones.push(one);
    const offer = (await call(desk, '/phone/offers', { method: 'POST' })).body;
    await one.scan(offer.qr);
    await one.until('waiting');
    await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.state === 'waiting'), 'waiting');
    await call(desk, `/phone/devices/${one.device}/yes`, { method: 'POST' });
    await one.until('paired');
    return one;
  };
  const drawerTexts = async () => ((await call(desk, '/drawer')).body.items as any[]).filter((note) => note.source === 'phone').map((note) => note.text);
  return { mailbox, desk, pair, drawerTexts, phones };
}

test('the computer holds one watch and never waits on a GET; notes come through it; it says nothing on it', async (t) => {
  const { mailbox, pair, drawerTexts } = await setUp(t);
  const phone = await pair('Watcher');
  const deskBox = phone.deskBox;
  assert.equal(mailbox.watchers(deskBox), 1);
  for (const text of ['one', 'two', 'three']) assert.equal((await phone.writeNote(text)).status, 200);
  assert.deepEqual((await drawerTexts()).sort(), ['one', 'three', 'two']);
  // A while with nothing to do: still the one watch, opened once (a word from the computer would have closed it).
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const mine = mailbox.requests.filter((request) => request.path.startsWith(`/v1/boxes/${deskBox}/`));
  assert.equal(mine.filter((request) => request.path.endsWith('/watch')).length, 1, 'one watch opened');
  assert.equal(mailbox.watchers(deskBox), 1);
  const waits = mine.filter((request) => /[?&]wait=([1-9]\d*)/.test(request.path));
  assert.deepEqual(waits, [], 'no GET of letters that waits');
  // Every take of letters asks with no wait, and only after being told (or on opening).
  assert.ok(mine.filter((request) => request.path.includes('/letters?wait=0')).length >= 1);
  for (const request of mine) assert.equal(request.authorization?.startsWith('Bearer '), true, `${request.path} carries its key in the header`);
});

test('a lost notice: the sweep finds the letter, and opens the watch again', async (t) => {
  const { mailbox, pair, drawerTexts } = await setUp(t, { sweepMs: 400 });
  const phone = await pair('Lost notice');
  const watchesBefore = mailbox.requests.filter((request) => request.path.endsWith(`/${phone.deskBox}/watch`)).length;
  mailbox.mute = true;
  void phone.writeNote('found by the sweep');
  await until(drawerTexts, (texts) => texts.includes('found by the sweep'), 'the note found by the sweep', 5000);
  mailbox.mute = false;
  await until(
    async () => mailbox.requests.filter((request) => request.path.endsWith(`/${phone.deskBox}/watch`)).length,
    (count) => count > watchesBefore,
    'the watch opened again',
    5000,
  );
  assert.equal((await phone.writeNote('after the sweep')).status, 200);
  assert.ok((await drawerTexts()).includes('after the sweep'));
});

test('the mailbox away and back: the computer sees it down, waits, opens the watch again, and letters flow', async (t) => {
  const { mailbox, desk, pair, drawerTexts } = await setUp(t);
  const phone = await pair('Away');
  mailbox.offline(true);
  await until(async () => (await call(desk, '/phone')).body.link, (link) => link === 'down', 'down', 10_000);
  assert.equal(mailbox.watchers(phone.deskBox), 0);
  const tries = mailbox.requests.filter((request) => request.path.endsWith('/watch')).length;
  mailbox.offline(false);
  await until(async () => (await call(desk, '/phone')).body.link, (link) => link === 'up', 'up again', 20_000);
  await until(async () => mailbox.watchers(phone.deskBox), (count) => count === 1, 'the watch again', 20_000);
  assert.equal((await phone.writeNote('after the mailbox came back')).status, 200);
  assert.ok((await drawerTexts()).includes('after the mailbox came back'));
  // Waits between tries, not a storm: at most a handful in that time.
  const after = mailbox.requests.filter((request) => request.path.endsWith('/watch')).length;
  assert.ok(after - tries <= 6, `${after - tries} watch tries`);
});

// The mailbox no longer finding the box is only noted; only the user's new QR code resets it. A bare 401 and another
// mailbox id remove nothing either. The watch replaced, not opening.

const state = async (desk: Parameters<typeof call>[0]) => (await call(desk, '/phone')).body;
const watchesOf = (mailbox: { requests: Array<{ path: string }> }, box: string) => mailbox.requests.filter((request) => request.path.endsWith(`/${box}/watch`)).length;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('the mailbox says wrong_key for the box: only noted, every phone kept; the box back, the note goes; nothing else is asked meanwhile', async (t) => {
  const { mailbox, desk, pair, drawerTexts } = await setUp(t, { waits: { first: 50, last: 200, replacedFirst: 300, replacedLast: 600 } });
  const phone = await pair('Kept');
  const box = phone.deskBox;
  mailbox.hide(box);
  const missing = await until(() => state(desk), (body) => body.boxMissingAt !== null, 'the box noted missing', 10_000);
  assert.equal(missing.link, 'up', 'the mailbox answered: not 連不上');
  assert.equal(missing.mailboxChangedAt, null);
  await pause(1500);
  const later = await state(desk);
  assert.deepEqual(later.devices.map((device: any) => [device.name, device.state]), [['Kept', 'paired']], 'the phone is kept');
  assert.equal(phone.state, 'paired', 'the phone was told nothing');
  // Tries go on, slowly (300 ms, 600 ms here; 30 s to 5 minutes for real).
  const tries = watchesOf(mailbox, box);
  assert.ok(tries <= 8, `${tries} watch tries in about two seconds`);
  mailbox.hide(box, false);
  await until(() => state(desk), (body) => body.boxMissingAt === null, 'the note gone', 10_000);
  await until(async () => mailbox.watchers(box), (count) => count === 1, 'the watch again');
  assert.equal((await phone.writeNote('the box came back')).status, 200);
  assert.ok((await drawerTexts()).includes('the box came back'));
});

test('a bare 401 (no wrong_key: not the mailbox\'s word) removes nothing and notes nothing', async (t) => {
  const { mailbox, desk, pair } = await setUp(t, { waits: { first: 50, last: 200 } });
  const phone = await pair('Bare 401');
  mailbox.plain401 = true;
  mailbox.cut(phone.deskBox);
  const down = await until(() => state(desk), (body) => body.link === 'down', 'not reached as itself', 10_000);
  assert.equal(down.downWhy, 'svc');
  assert.equal(down.boxMissingAt, null);
  await pause(800);
  assert.equal((await state(desk)).devices.length, 1);
  assert.equal(phone.state, 'paired');
  mailbox.plain401 = false;
  await until(() => state(desk), (body) => body.link === 'up', 'up again', 10_000);
  assert.equal((await phone.writeNote('after the bare 401')).status, 200);
});

test('another mailbox behind the address (a new id, no box): 信箱整個換過了, nothing removed; only the user\'s new QR code resets, with the same key pair', async (t) => {
  const { mailbox, desk, pair, drawerTexts } = await setUp(t, { waits: { first: 50, last: 200, replacedFirst: 300, replacedLast: 600 } });
  const first = await pair('Before');
  const second = await pair('Also before');
  const oldBox = first.deskBox;
  const before = (await call(desk, '/phone/offers', { method: 'POST' })).body;
  const oldKey = readTicket(before.qr).desk;
  await call(desk, `/phone/offers/${before.offer}`, { method: 'DELETE' });

  mailbox.replaceStorage();
  const changed = await until(() => state(desk), (body) => body.mailboxChangedAt !== null && body.boxMissingAt !== null, 'another mailbox noted', 10_000);
  assert.equal(changed.devices.length, 2, 'nothing removed');
  await pause(1500);
  assert.equal((await state(desk)).devices.length, 2, 'not after a while either');
  assert.deepEqual([first.state, second.state], ['paired', 'paired']);

  // A code asked for without the reset (the dialog not said yes to): 409, nothing changes.
  const plain = await call(desk, '/phone/offers', { method: 'POST' });
  assert.deepEqual([plain.status, plain.body.code], [409, 'phone_reset_needed']);
  const still = await state(desk);
  assert.equal(still.devices.length, 2);
  assert.notEqual(still.mailboxChangedAt, null);
  assert.deepEqual([first.state, second.state], ['paired', 'paired']);
  // The user's new QR code, after the dialog: the reset. A new box, the same key pair; the old phones removed (their own
  // boxes went with the old mailbox, so no word reaches them: the next test has them told).
  const offer = (await call(desk, '/phone/offers', { method: 'POST', body: { reset: true } })).body;
  assert.equal(readTicket(offer.qr).desk, oldKey, 'the same key pair');
  const reset = await state(desk);
  assert.deepEqual([reset.devices, reset.boxMissingAt, reset.mailboxChangedAt], [[], null, null]);
  await call(desk, `/phone/offers/${offer.offer}`, { method: 'DELETE' });
  const again = await pair('After');
  assert.notEqual(again.deskBox, oldBox);
  await until(async () => mailbox.watchers(again.deskBox), (count) => count === 1, 'the watch on the new box');
  assert.equal((await again.writeNote('at the new box')).status, 200);
  assert.ok((await drawerTexts()).includes('at the new box'));
  // A phone removed by the user is told 'unpaired'.
  await call(desk, `/phone/devices/${again.device}`, { method: 'DELETE' });
  await again.until('removed');
  assert.equal(again.removedWhy, 'unpaired');
});

test('the box missing and the user\'s new QR code: the old phones are told, neutrally (reset), in their own boxes', async (t) => {
  const { mailbox, desk, pair } = await setUp(t, { waits: { first: 50, last: 200, replacedFirst: 300, replacedLast: 600 } });
  const one = await pair('Told');
  mailbox.hide(one.deskBox);
  await until(() => state(desk), (body) => body.boxMissingAt !== null, 'missing', 10_000);
  assert.equal(one.state, 'paired', 'nothing before the user acts');
  assert.equal((await call(desk, '/phone/offers', { method: 'POST' })).status, 409, 'not without the reset');
  assert.equal((await state(desk)).devices.length, 1);
  const offer = (await call(desk, '/phone/offers', { method: 'POST', body: { reset: true } })).body;
  await one.until('removed');
  assert.equal(one.removedWhy, 'reset');
  assert.deepEqual((await state(desk)).devices, []);
  await call(desk, `/phone/offers/${offer.offer}`, { method: 'DELETE' });
});

test('two codes asked for at once with the reset: one new box, and the code is for the box the computer watches', async (t) => {
  const { mailbox, desk, pair, drawerTexts } = await setUp(t, { waits: { first: 50, last: 200, replacedFirst: 300, replacedLast: 600 } });
  const one = await pair('Twice');
  const oldBox = one.deskBox;
  mailbox.hide(oldBox);
  await until(() => state(desk), (body) => body.boxMissingAt !== null, 'missing', 10_000);
  const opens = () => mailbox.requests.filter((request) => request.method === 'POST' && request.path === '/v1/boxes').length;
  const before = opens();
  const [a, b] = (await Promise.all([1, 2].map(() => call(desk, '/phone/offers', { method: 'POST', body: { reset: true } })))) as [Awaited<ReturnType<typeof call>>, Awaited<ReturnType<typeof call>>];
  assert.deepEqual([a.status, b.status], [201, 201]);
  assert.equal(opens() - before, 1, 'one new box');
  await one.until('removed');
  // Only the later code is open, and a phone pairs with it at the box the computer watches.
  const offers = (await state(desk)).lastOffer;
  const last = [a.body, b.body].find((offer) => offer.offer === offers.offer);
  assert.ok(last, 'the open code is one of the two');
  const again = new FakePhone('After twice');
  await again.scan(last.qr);
  await again.until('waiting');
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.state === 'waiting'), 'waiting');
  await call(desk, `/phone/devices/${again.device}/yes`, { method: 'POST' });
  await again.until('paired');
  t.after(() => again.stop());
  assert.notEqual(again.deskBox, oldBox);
  await until(async () => mailbox.watchers(again.deskBox), (count) => count === 1, 'the computer watches that box');
  assert.equal((await again.writeNote('one box')).status, 200);
  assert.ok((await drawerTexts()).includes('one box'));
});

test('the box answers again while the reset opens a new box: nothing is reset, and the code is for the box the computer watches', async (t) => {
  const { mailbox, desk, pair, drawerTexts } = await setUp(t, { waits: { first: 50, last: 200, replacedFirst: 300, replacedLast: 600 } });
  const one = await pair('Came back');
  const box = one.deskBox;
  mailbox.hide(box);
  await until(() => state(desk), (body) => body.boxMissingAt !== null, 'missing', 10_000);
  let release = () => {};
  mailbox.holdOpens = new Promise<void>((resolve) => (release = resolve));
  const opens = mailbox.requests.filter((request) => request.method === 'POST' && request.path === '/v1/boxes').length;
  const asked = call(desk, '/phone/offers', { method: 'POST', body: { reset: true } });
  await until(async () => mailbox.requests.filter((request) => request.method === 'POST' && request.path === '/v1/boxes').length, (count) => count > opens, 'a box being opened', 5000);
  mailbox.hide(box, false);
  await until(() => state(desk), (body) => body.boxMissingAt === null, 'the box answered', 10_000);
  mailbox.holdOpens = null;
  release();
  const offer = await asked;
  assert.equal(offer.status, 201);
  const after = await state(desk);
  assert.deepEqual(after.devices.map((device: any) => device.name), ['Came back'], 'nothing reset');
  assert.equal(one.state, 'paired');
  // The code is for the box the computer watches: a phone that pairs with it writes there.
  const again = new FakePhone('Second');
  t.after(() => again.stop());
  await again.scan(offer.body.qr);
  await again.until('waiting');
  assert.equal(again.deskBox, box);
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.state === 'waiting'), 'waiting');
  await call(desk, `/phone/devices/${again.device}/yes`, { method: 'POST' });
  await again.until('paired');
  assert.equal((await again.writeNote('the old box')).status, 200);
  assert.ok((await drawerTexts()).includes('the old box'));
});

test('the faint line is about the box that was replaced: a watch on the new box after a reset clears it at once', async (t) => {
  // settled is long here: only the new box can clear the line in time.
  const { mailbox, desk, pair } = await setUp(t, { waits: { first: 50, last: 200, settled: 60_000, replacedFirst: 300, replacedLast: 600 } });
  const one = await pair('Replaced, then reset');
  mailbox.cut(one.deskBox, 'replaced');
  await until(() => state(desk), (body) => body.replacedAt !== null, 'said faintly', 5000);
  mailbox.hide(one.deskBox);
  await until(() => state(desk), (body) => body.boxMissingAt !== null, 'missing', 10_000);
  const offer = await call(desk, '/phone/offers', { method: 'POST', body: { reset: true } });
  assert.equal(offer.status, 201);
  await until(() => state(desk), (body) => body.link === 'up' && body.replacedAt === null, 'the line gone with the new box', 5000);
  await call(desk, `/phone/offers/${offer.body.offer}`, { method: 'DELETE' });
});

test('a mailbox that does not answer while the box is opened holds the others back only so long', async (t) => {
  const { mailbox, desk, pair } = await setUp(t, { deskTimeoutMs: 400, waits: { first: 50, last: 200, replacedFirst: 300, replacedLast: 600 } });
  const one = await pair('Slow mailbox');
  mailbox.hide(one.deskBox);
  await until(() => state(desk), (body) => body.boxMissingAt !== null, 'missing', 10_000);
  let release = () => {};
  mailbox.holdOpens = new Promise<void>((resolve) => (release = resolve));
  t.after(() => release());
  const started = Date.now();
  const [late, next] = (await Promise.all([1, 2].map(() => call(desk, '/phone/offers', { method: 'POST', body: { reset: true } })))) as [Awaited<ReturnType<typeof call>>, Awaited<ReturnType<typeof call>>];
  assert.deepEqual([late.status, late.body.code, next.status, next.body.code], [502, 'mailbox_unreachable', 502, 'mailbox_unreachable'], 'each its own time, then an error');
  assert.ok(Date.now() - started < 5000, 'not held');
  assert.equal((await state(desk)).devices.length, 1, 'nothing reset');
  // The queue goes on: with the mailbox answering again, the next request resets.
  mailbox.holdOpens = null;
  const offer = await call(desk, '/phone/offers', { method: 'POST', body: { reset: true } });
  assert.equal(offer.status, 201);
  await one.until('removed');
  await call(desk, `/phone/offers/${offer.body.offer}`, { method: 'DELETE' });
});

test('a build with no mailbox says so first, not that a reset is needed', async (t) => {
  const { desk, pair } = await setUp(t, { waits: { first: 50, last: 200 } });
  await pair('Before the mailbox went');
  await desk.core.close();
  await desk.reopen({ phone: undefined });
  const asked = await call(desk, '/phone/offers', { method: 'POST', body: { reset: true } });
  assert.deepEqual([asked.status, asked.body.code], [409, 'phone_off']);
  assert.equal((await call(desk, '/phone/offers', { method: 'POST' })).body.code, 'phone_off');
});

test('a code asked for when the mailbox no longer finds the box: noted at once, and the reset asked for', async (t) => {
  // The watch tried again only after 10 s: the code is what finds the box missing.
  const { mailbox, desk, pair } = await setUp(t, { waits: { first: 10_000, last: 10_000 } });
  const one = await pair('Found by the code');
  mailbox.hide(one.deskBox);
  assert.equal((await state(desk)).boxMissingAt, null, 'not noted yet');
  const asked = await call(desk, '/phone/offers', { method: 'POST' });
  assert.deepEqual([asked.status, asked.body.code], [409, 'phone_reset_needed']);
  const noted = await state(desk);
  assert.notEqual(noted.boxMissingAt, null);
  assert.equal(noted.devices.length, 1, 'nothing removed');
  assert.equal(one.state, 'paired');
});

test('the build\'s mailbox address changed: 信箱整個換過了, nothing removed; the reset only with the user\'s yes', async (t) => {
  const { desk, pair } = await setUp(t, { waits: { first: 50, last: 200 } });
  const one = await pair('Old address');
  const other = await startFakeMailbox();
  t.after(() => other.close());
  await desk.core.close();
  await desk.reopen({ phone: { mailbox: other.url, waits: { first: 50, last: 200 } } });
  const changed = await state(desk);
  assert.notEqual(changed.mailboxChangedAt, null);
  assert.equal(changed.devices.length, 1, 'nothing removed');
  assert.equal((await call(desk, '/phone/offers', { method: 'POST' })).status, 409);
  assert.equal((await state(desk)).devices.length, 1);
  const offer = await call(desk, '/phone/offers', { method: 'POST', body: { reset: true } });
  assert.equal(offer.status, 201);
  assert.equal(readTicket(offer.body.qr).mailbox, other.url);
  const reset = await state(desk);
  assert.deepEqual([reset.devices, reset.mailboxChangedAt, reset.boxMissingAt], [[], null, null]);
  assert.equal(one.state, 'paired', 'its box is at the old mailbox: no word reaches it there');
});

test('the watch does not open while the mailbox and the box answer: 「nowatch」, why unknown, not 「refused」 nor 連不上; letters still come', async (t) => {
  const { mailbox, desk, pair, drawerTexts } = await setUp(t, { waits: { first: 50, last: 200 } });
  const phone = await pair('No watch');
  mailbox.refuseWatches = { status: 429, code: 'too_many_watches' };
  mailbox.cut(phone.deskBox);
  const stuck = await until(() => state(desk), (body) => body.link === 'nowatch', 'nowatch', 10_000);
  assert.deepEqual([stuck.downWhy, stuck.refusedCode, stuck.boxMissingAt], [null, null, null]);
  assert.ok(stuck.downSince);
  assert.equal((await phone.writeNote('while the watch will not open')).status, 200);
  assert.ok((await drawerTexts()).includes('while the watch will not open'));
  mailbox.refuseWatches = null;
  await until(() => state(desk), (body) => body.link === 'up' && body.downSince === null, 'up again', 10_000);
});

test('a watch replaced is taken back only after a longer wait, said faintly until a watch holds; a dropped one at once', async (t) => {
  const { mailbox, desk, pair } = await setUp(t, { waits: { first: 50, last: 200, settled: 1200, replacedFirst: 1500, replacedLast: 3000 } });
  const phone = await pair('Replaced');
  const box = phone.deskBox;
  let before = watchesOf(mailbox, box);
  mailbox.cut(box);
  await until(async () => watchesOf(mailbox, box), (count) => count > before, 'opened again after a drop', 1000);
  await until(async () => mailbox.watchers(box), (count) => count === 1, 'held');
  assert.equal((await state(desk)).replacedAt, null, 'a drop is not a replacement');
  before = watchesOf(mailbox, box);
  // The window is told (an event), not only a GET that asks: the faint line shows without a reload.
  const events = await openEvents(desk);
  t.after(() => events.close());
  mailbox.cut(box, 'replaced');
  let told = await events.next(3000);
  while (!(told.topic === 'phone' && told.id === 'link')) told = await events.next(3000);
  assert.notEqual((await state(desk)).replacedAt, null, 'said faintly');
  await pause(1000);
  assert.equal(watchesOf(mailbox, box), before, 'not opened again at once');
  await until(async () => watchesOf(mailbox, box), (count) => count > before, 'taken back after the wait', 3000);
  await until(() => state(desk), (body) => body.replacedAt === null, 'the faint line goes once a watch holds', 4000);
  // Replaced again: the wait grows (3 s now), so two computers holding one key do not throw each other out every second.
  before = watchesOf(mailbox, box);
  mailbox.cut(box, 'replaced');
  await pause(2200);
  assert.equal(watchesOf(mailbox, box), before, 'the second wait is longer');
  await until(async () => watchesOf(mailbox, box), (count) => count > before, 'taken back after the longer wait', 3000);
});
