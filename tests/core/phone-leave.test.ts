import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { test, type TestContext } from 'node:test';
import { sealLetter } from '../../src/core/phone/letter.ts';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { cleanPhoneName } from '../../src/shared/phone.ts';
import { startFakeMailbox, type FakeMailbox } from '../fixtures/fake-mailbox.mjs';
import { FakePhone } from '../fixtures/fake-phone.ts';
import { call, startTestCore, until, type TestCore } from './helpers.ts';

// The computer's side of two things the phone app asks for (docs/api/phone.md §3): the welcome carries this computer's
// name, only inside the sealed letter; and a phone's own 取消配對 (a sealed `leave`) forgets that phone and puts one line
// on My Desk, while a leave that does not open with that phone's own keys changes nothing.

interface Seen {
  url: string;
  headers: string;
  body: Buffer;
}

/** A core with a mailbox, every request it makes to the mailbox written down (address, headers, body). */
async function start(t: TestContext): Promise<{ desk: TestCore; mailbox: FakeMailbox; seen: Seen[] }> {
  const mailbox = await startFakeMailbox();
  const seen: Seen[] = [];
  const recording: typeof fetch = async (input, init) => {
    const body = init?.body;
    seen.push({
      url: String(input),
      headers: JSON.stringify(init?.headers ?? {}),
      body: body === undefined || body === null ? Buffer.alloc(0) : Buffer.from(typeof body === 'string' ? body : body instanceof Uint8Array ? body : new Uint8Array(await new Response(body as BodyInit).arrayBuffer())),
    });
    return fetch(input, init);
  };
  const desk = await startTestCore({ phone: { mailbox: mailbox.url, fetch: recording } });
  t.after(async () => {
    await desk.stop();
    await mailbox.close();
  });
  return { desk, mailbox, seen };
}

/** A phone through the code and the user's yes. */
async function pair(t: TestContext, desk: TestCore, name: string): Promise<FakePhone> {
  const phone = new FakePhone(name);
  t.after(() => phone.stop());
  const offer = (await call(desk, '/phone/offers', { method: 'POST' })).body;
  await phone.scan(offer.qr);
  await phone.until('waiting');
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.id === phone.device && device.state === 'waiting'), 'the phone waiting');
  const yes = await call(desk, `/phone/devices/${phone.device}/yes`, { method: 'POST' });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  await phone.until('paired');
  return phone;
}

test('welcome carries the name set in Settings › 手機, cleaned and cut to 40, never in the clear', async (t) => {
  const { desk, seen } = await start(t);
  const typed = `書房的\n桌機\u0007${'電'.repeat(50)}`;
  const set = await call(desk, '/settings', { method: 'PATCH', body: { values: { 'phone.computerName': typed.slice(0, 40) } } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const phone = await pair(t, desk, 'Pixel 8');
  const expected = cleanPhoneName(typed.slice(0, 40));
  assert.equal(phone.deskName, expected);
  assert.ok(!/[\n\u0007]/.test(phone.deskName!), 'no line break or control character');
  assert.ok([...phone.deskName!].length <= 40);
  // Not in any address, header or body the mailbox saw (the letters are sealed).
  const needle = Buffer.from('書房的 桌機', 'utf8');
  for (const request of seen) {
    assert.ok(!request.url.includes('書房') && !decodeURIComponent(request.url).includes('書房'), `not in an address: ${request.url}`);
    assert.ok(!request.headers.includes('書房'), 'not in a header');
    assert.equal(request.body.indexOf(needle), -1, `not in a body sent to ${request.url}`);
  }
  // Longer than 40 is refused by the setting itself.
  assert.equal((await call(desk, '/settings', { method: 'PATCH', body: { values: { 'phone.computerName': '電'.repeat(41) } } })).status, 422);
});

test('welcome without the setting: Windows\' computer name', async (t) => {
  const { desk } = await start(t);
  const phone = await pair(t, desk, 'Pixel 8');
  assert.equal(phone.deskName, cleanPhoneName(os.hostname()));
});

test('a phone\'s own leave: forgotten, its notes stay, no letter back, and one desk line until put away', async (t) => {
  const { desk, mailbox } = await start(t);
  const kept = await pair(t, desk, '工作用手機');
  const leaving = await pair(t, desk, '小明的手機');
  assert.equal((await leaving.writeNote('回家前買牛奶')).status, 200);
  const dropKeyGone = () => mailbox.requests.filter((request) => request.method === 'DELETE' && request.path.includes('/drop-keys/')).length;
  const before = dropKeyGone();
  const refusedBefore = leaving.refused;

  await leaving.leave();
  const state = await until(() => call(desk, '/phone'), (response) => !response.body.devices.some((device: any) => device.id === leaving.device), 'the phone forgotten');
  assert.deepEqual(state.body.devices.map((device: any) => device.id), [kept.device], 'only that phone goes');
  assert.equal(state.body.left.length, 1);
  assert.equal(state.body.left[0].name, '小明的手機');
  await until(() => Promise.resolve(dropKeyGone()), (count) => count === before + 1, "its drop key removed at the mailbox");
  // Its note stays in the drawer.
  const drawer = (await call(desk, '/drawer')).body.items;
  assert.ok(drawer.some((item: any) => item.source === 'phone' && String(item.text ?? '').includes('回家前買牛奶')), JSON.stringify(drawer).slice(0, 600));
  // Nothing is sent back: not removed, not anything.
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(leaving.state, 'paired', 'the phone was told nothing (it forgets its own keys)');
  assert.equal(leaving.refused, refusedBefore);
  // The other phone still works.
  assert.equal((await kept.writeNote('還在')).status, 200);
  // A second leave from the same phone: its drop key is gone at the mailbox, and its keys here (unknown_phone).
  await assert.rejects(leaving.leave());
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await call(desk, '/phone')).body.left.length, 1, 'still one line');

  // The line put away.
  const seenIt = await call(desk, `/phone/left/${state.body.left[0].id}/seen`, { method: 'POST' });
  assert.equal(seenIt.status, 204);
  assert.deepEqual((await call(desk, '/phone')).body.left, []);
  assert.equal((await call(desk, `/phone/left/${state.body.left[0].id}/seen`, { method: 'POST' })).status, 404);
  // Window only.
  const fromOutside = await call(desk, '/phone/left/x/seen', { method: 'POST', headers: { [REVISION_HEADER]: String(API_REVISION) } });
  assert.deepEqual([fromOutside.status, fromOutside.body.code], [403, 'window_only']);
});

test('a leave not sealed with that phone\'s own keys changes nothing', async (t) => {
  const { desk } = await start(t);
  const target = await pair(t, desk, '目標手機');
  const other = await pair(t, desk, '另一支手機');

  // Someone who knows the target's device id but not its keys: a letter on its thread, sealed with another key, dropped
  // into the computer's box with the other phone's drop key (to get past the mailbox's own check).
  await other.dropRaw(sealLetter(randomBytes(32), target.device, 50n, { kind: 'leave' }));
  // A made-up phone id.
  await other.dropRaw(sealLetter(randomBytes(32), randomBytes(16).toString('hex'), 1n, { kind: 'leave' }));
  // Then a real ask from the target, so we know the letters before it were read.
  assert.equal((await target.writeNote('我還在')).status, 200);
  const state = (await call(desk, '/phone')).body;
  assert.deepEqual(state.devices.map((device: any) => device.id).sort(), [target.device, other.device].sort(), 'both still paired');
  assert.deepEqual(state.left, []);
  assert.ok((state.refused.did_not_open ?? 0) >= 1, JSON.stringify(state.refused));
  assert.ok((state.refused.unknown_phone ?? 0) >= 1, JSON.stringify(state.refused));
});

test('a phone still waiting for the yes may leave too: gone from the list, one desk line', async (t) => {
  const { desk } = await start(t);
  // A waiting phone has no drop key of its own yet (the code's was removed): its letter goes in with a paired phone's.
  const relay = await pair(t, desk, '已配對的手機');
  const phone = new FakePhone('還在等的手機');
  t.after(() => phone.stop());
  const offer = (await call(desk, '/phone/offers', { method: 'POST' })).body;
  await phone.scan(offer.qr);
  await phone.until('waiting');
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.id === phone.device && device.state === 'waiting'), 'the phone waiting');
  await relay.dropRaw(phone.sealNext({ kind: 'leave' }));
  const state = await until(() => call(desk, '/phone'), (response) => !response.body.devices.some((device: any) => device.id === phone.device), 'the waiting phone gone');
  assert.deepEqual(state.body.left.map((one: any) => one.name), ['還在等的手機']);
  // The yes now has nothing to answer.
  assert.equal((await call(desk, `/phone/devices/${phone.device}/yes`, { method: 'POST' })).status, 404);
});
