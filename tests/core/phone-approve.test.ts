import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startFakeMailbox } from '../fixtures/fake-mailbox.mjs';
import { FakePhone } from '../fixtures/fake-phone.ts';
import { call, startTestCore, until } from './helpers.ts';

// Two presses of the yes at once: the person's 一樣，同意 and, before its answer is back, a session's 確認代按 (or a
// second click). The first press takes the phone before it reaches the mailbox; the second is refused, and so is
// a no meanwhile. One drop key is made at the mailbox, and the row says the first press's who.

test('a second yes while the first is on its way is refused: one drop key, approved_by from the first', async (t) => {
  const mailbox = await startFakeMailbox();
  const desk = await startTestCore({ phone: { mailbox: mailbox.url } });
  const phone = new FakePhone('Pixel 8');
  t.after(async () => {
    await phone.stop();
    await desk.stop();
    await mailbox.close();
  });
  const offer = (await call(desk, '/phone/offers', { method: 'POST' })).body;
  await phone.scan(offer.qr);
  await phone.until('waiting');
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.state === 'waiting'), 'the phone waiting');
  const dropKeysBefore = mailbox.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/drop-keys')).length;

  // Both sent before either answer is back.
  const first = call(desk, `/phone/devices/${phone.device}/yes`, { method: 'POST' });
  const second = call(desk, `/phone/devices/${phone.device}/yes-by-session`, { method: 'POST' });
  const no = call(desk, `/phone/devices/${phone.device}/no`, { method: 'POST' });
  const [one, two, three] = await Promise.all([first, second, no]);
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.deepEqual([two.status, two.body.code], [409, 'phone_being_answered']);
  assert.deepEqual([three.status, three.body.code], [409, 'phone_being_answered']);
  await phone.until('paired');

  const dropKeys = mailbox.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/drop-keys')).length - dropKeysBefore;
  assert.equal(dropKeys, 1, 'one drop key made');
  const device = (await call(desk, '/phone')).body.devices.find((one: any) => one.id === phone.device);
  assert.deepEqual([device.state, device.approvedBy], ['paired', 'person']);
  // Done: pressing again is the old answer, the phone is paired.
  assert.equal((await call(desk, `/phone/devices/${phone.device}/yes-by-session`, { method: 'POST' })).body.code, 'phone_already_paired');
});
