import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startFakeMailbox } from '../fixtures/fake-mailbox.mjs';
import { FakePhone } from '../fixtures/fake-phone.ts';
import { call, startTestCore, until } from './helpers.ts';

// The drawer's phone pile, 改 and 放到點子頁…: the window changes a phone note's text against the revision it read, and
// puts a note on a project's Ideas page as a scrap in a pile. The note leaves the drawer; for the phone it is handed
// on, so it sees only that it arrived.

test('a phone note is changed on the computer and put on the Ideas page as a scrap', async (t) => {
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
  assert.equal((await call(desk, `/phone/devices/${phone.device}/yes`, { method: 'POST' })).status, 200);
  await phone.until('paired');

  const sent = await phone.writeNote('Combat: parry window 6 frames');
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const note = (await call(desk, '/drawer')).body.items.find((item: any) => item.source === 'phone');
  const inbox = (await call(desk, '/phone/inbox')).body.notes.find((item: any) => item.noteId === note.id);
  // When the phone wrote it travels with it (the drawer shows 「手機・14:05」).
  assert.ok(!Number.isNaN(Date.parse(inbox.writtenAt)));

  // 改: against the revision read; an old revision is refused.
  const changed = await call(desk, `/phone/inbox/${note.id}`, { method: 'PATCH', body: { text: { value: 'Combat: parry window 8 frames', base: inbox.revs.text } } });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal((await call(desk, `/phone/inbox/${note.id}`, { method: 'PATCH', body: { text: { value: 'x', base: inbox.revs.text } } })).body.code, 'note_changed');

  // 放到點子頁…: which project, which pile.
  const castle = (await call(desk, '/projects', { method: 'POST', body: { folderPath: desk.makeFolder('castle') } })).body.id;
  const other = (await call(desk, '/projects', { method: 'POST', body: { folderPath: desk.makeFolder('tower') } })).body.id;
  const pile = (await call(desk, `/projects/${castle}/piles`, { method: 'POST', body: { name: 'Combat' } })).body;
  const otherPile = (await call(desk, `/projects/${other}/piles`, { method: 'POST', body: { name: 'Maybe' } })).body;
  const rev = changed.body.revs.text;
  const toBench = (body: Record<string, unknown>, headers?: Record<string, string>) => call(desk, `/phone/inbox/${note.id}/to-bench`, { method: 'POST', body, ...(headers ? { headers } : {}) });
  assert.equal((await toBench({ projectId: castle, textRev: rev })).body.code, 'invalid_place');
  assert.equal((await toBench({ projectId: castle, pileId: pile.id })).body.code, 'invalid_place', 'the revision on the screen is needed');
  assert.equal((await toBench({ projectId: castle, pileId: otherPile.id, textRev: rev })).body.code, 'invalid_pile');
  const notWindow = await toBench({ projectId: castle, pileId: pile.id, textRev: rev }, { 'LUDYN-Api-Revision': '1' });
  assert.deepEqual([notWindow.status, notWindow.body.code], [403, 'window_only']);
  // The text on the screen is not the text now (the phone changed it): refused, nothing put on the page.
  const late = await phone.writeNote('Combat: parry window 7 frames', sent.body.id, rev);
  assert.equal(late.status, 200, JSON.stringify(late.body));
  const stale = await toBench({ projectId: castle, pileId: pile.id, textRev: rev });
  assert.deepEqual([stale.status, stale.body.code], [409, 'note_changed']);
  assert.equal((await call(desk, `/projects/${castle}/bench`)).body.piles.find((one: any) => one.id === pile.id).scraps.length, 0);
  const seen = (await call(desk, '/phone/inbox')).body.notes.find((item: any) => item.noteId === note.id).revs.text;
  assert.notEqual(seen, rev);
  // Not a note of a phone: 404.
  assert.deepEqual([(await call(desk, '/phone/inbox/nope/to-bench', { method: 'POST', body: { projectId: castle, pileId: pile.id, textRev: 1 } })).status], [404]);
  const put = await toBench({ projectId: castle, pileId: pile.id, textRev: seen });
  assert.equal(put.status, 201, JSON.stringify(put.body));

  // A scrap in that pile, with the computer's text, saying it came from a phone note.
  const board = (await call(desk, `/projects/${castle}/bench`)).body;
  const scraps = board.piles.find((one: any) => one.id === pile.id).scraps;
  assert.equal(scraps.length, 1);
  assert.equal(scraps[0].id, put.body.scrapId);
  assert.equal(scraps[0].body, 'Combat: parry window 7 frames');
  // Its origin is the drawer: the Ideas page has no 「手機」 source of its own.
  assert.deepEqual([scraps[0].origin.kind, scraps[0].origin.ref], ['drawer', note.id]);
  // Gone from the drawer, and from the phone side of it; the phone sees only that it arrived.
  assert.ok(!(await call(desk, '/drawer')).body.items.some((item: any) => item.id === note.id));
  assert.ok(!(await call(desk, '/phone/inbox')).body.notes.some((item: any) => item.noteId === note.id));
  assert.deepEqual((await phone.ask('GET', `/phone/notes?ids=${sent.body.id}`)).body.notes, [{ id: sent.body.id, stamp: 'arrived' }]);
  // The phone's whole list leaves it out.
  assert.deepEqual((await phone.ask('GET', '/phone/notes')).body.notes, []);
  // It cannot be put anywhere twice, nor changed afterwards.
  assert.equal((await toBench({ projectId: castle, pileId: pile.id, textRev: seen })).body.code, 'already_handed_on');
  const after = await call(desk, `/phone/inbox/${note.id}`, { method: 'PATCH', body: { text: { value: 'x', base: seen } } });
  assert.deepEqual([after.status, after.body.code], [409, 'already_handed_on']);
});
