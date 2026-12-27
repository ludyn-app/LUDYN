import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startFakeMailbox } from '../fixtures/fake-mailbox.mjs';
import { FakePhone } from '../fixtures/fake-phone.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, untilState } from './helpers.ts';

// 「交給隊員」 the whole way: a note written on the phone lands in the drawer, the window gives it to a member the way the
// drawer does (POST /drawer/:id/give with the member chosen), the member's CLI (the stand-in CLI) is handed the note's
// words in its terminal, the quest is the member's and says where it came from, and the phone sees only that it
// arrived. A change the phone sends afterwards changes neither the note nor the quest, and the phone is told it did
// not get there.

test('a phone note given to a member reaches the member\'s terminal; later changes from the phone do not', async (t) => {
  const clis = makeFakeClis(['claude']);
  const mailbox = await startFakeMailbox();
  const desk = await startTestCore({ phone: { mailbox: mailbox.url }, terminalHost: ptyHost(), env: clis.env });
  const phone = new FakePhone('Pixel 8');
  t.after(async () => {
    await phone.stop();
    await desk.stop();
    await mailbox.close();
  });

  // Pair.
  const offer = (await call(desk, '/phone/offers', { method: 'POST' })).body;
  await phone.scan(offer.qr);
  await phone.until('waiting');
  await until(() => call(desk, '/phone'), (response) => response.body.devices.some((device: any) => device.state === 'waiting'), 'the phone waiting');
  assert.equal((await call(desk, `/phone/devices/${phone.device}/yes`, { method: 'POST' })).status, 200);
  await phone.until('paired');

  // A member whose CLI is running and idle.
  const project = (await call(desk, '/projects', { method: 'POST', body: { folderPath: desk.makeFolder('castle') } })).body.id;
  const memberId = await addMember(desk, project);
  const session = (await call(desk, `/members/${memberId}/sessions`, { method: 'POST', body: {} })).body;
  const terminal = await openTerminal(desk, session.id);
  t.after(() => terminal.close());
  await terminal.waitFor('READY');
  terminal.type('work\r');
  await untilState(desk, memberId, 'finished');

  // The note from the phone, in the drawer's phone pile.
  const words = 'Boss intro of level 2: cut to 5 s, skippable';
  const sent = await phone.writeNote(words);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const note = (await call(desk, '/drawer')).body.items.find((item: any) => item.source === 'phone');
  assert.deepEqual([note.text, note.sourceName, note.questId], [words, 'Pixel 8', null]);

  // Given the way the drawer's 「交給他」 does it: the member picked in the list.
  const given = await call(desk, `/drawer/${note.id}/give`, { method: 'POST', body: { memberId } });
  assert.equal(given.status, 201, JSON.stringify(given.body));
  const questId = given.body.id;
  // The member is handed the note's words in its terminal.
  await terminal.waitFor('Boss intro of level 2', 15_000);
  // The quest is the member's, came from the drawer, and holds the note's words.
  const quest = (await call(desk, `/quests/${questId}`)).body;
  assert.equal(quest.holderMemberId, memberId);
  assert.equal(quest.origin, 'drawer');
  assert.equal(quest.title, words);
  assert.ok(quest.about.includes(words));
  // Put into the terminal: no longer waiting to be delivered.
  await until(() => call(desk, `/quests/${questId}`), (response) => response.body.upNext === false, 'the quest delivered');
  // The note is handed on: the drawer keeps it as given; giving it again is refused.
  assert.equal((await call(desk, '/drawer')).body.items.find((item: any) => item.id === note.id).questId, questId);
  assert.equal((await call(desk, `/drawer/${note.id}/give`, { method: 'POST', body: { memberId } })).body.code, 'already_given');
  // The phone sees that it arrived, nothing about the member or the quest.
  const read = (await phone.ask('GET', `/phone/notes?ids=${sent.body.id}`)).body.notes;
  assert.deepEqual(read, [{ id: sent.body.id, stamp: 'arrived' }]);
  // The phone's whole list leaves out notes already handed on.
  assert.deepEqual((await phone.ask('GET', '/phone/notes')).body.notes, []);

  // The phone changes its text afterwards: kept on the computer, not applied, and the phone is told.
  const late = await phone.writeNote('cut to 3 s', sent.body.id, sent.body.textRev);
  assert.deepEqual(late.body, { id: sent.body.id, stamp: 'arrived', notSent: true });
  assert.equal((await call(desk, '/drawer')).body.items.find((item: any) => item.id === note.id).text, words);
  assert.ok(String((await call(desk, `/quests/${questId}`)).body.about).includes(words));
  assert.ok(!String((await call(desk, `/quests/${questId}`)).body.about).includes('cut to 3 s'));
  const inbox = (await call(desk, '/phone/inbox')).body.notes.find((item: any) => item.noteId === note.id);
  assert.equal(inbox.lateEdit.text, 'cut to 3 s');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(!terminal.text().includes('cut to 3 s'), 'the member is not handed the late change');
});
