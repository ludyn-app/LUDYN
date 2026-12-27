import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { generateKeyPair, HandshakeState } from '../../src/core/phone/noise.ts';
import { createHash } from 'node:crypto';
import { helloBody, newPairCode, pairingPrologue, pairingPsk, phoneFingerprint, readTicket } from '../../src/core/phone/pairing.ts';
import { readLetter, sealLetter, writeLetter } from '../../src/core/phone/letter.ts';
import { mailboxAt } from '../../src/core/phone/mailbox.ts';
import { cleanPhoneName, formatPairCode, LETTER_KIND, normalizePairCode, PAIR_CODE_ALPHABET, PAIR_CODE_LENGTH, PAIR_SLOT_LENGTH, PHONE_NAME_MAX, type PairingHello } from '../../src/shared/phone.ts';
import { startFakeMailbox, type FakeMailbox } from '../fixtures/fake-mailbox.mjs';
import { FakePhone } from '../fixtures/fake-phone.ts';
import { addMember, call, memberOf, startTestCore, until, type TestCore } from './helpers.ts';

// The phone: a fake phone pairs with core and sends notes through the fake mailbox, the whole way the real phone
// will. Notes land in the drawer.

interface Setup {
  mailbox: FakeMailbox;
  desk: TestCore;
  shift(ms: number): void;
  phone(name?: string): FakePhone;
  pair(name?: string): Promise<FakePhone>;
  offer(): Promise<{ offer: string; qr: string; code: string; expiresAt: string }>;
  state(): Promise<any>;
  inbox(): Promise<any[]>;
  /** The phone notes in the drawer (GET /drawer, source 'phone'). */
  drawer(): Promise<any[]>;
  refused(reason: string): Promise<number>;
}

async function setUp(t: TestContext): Promise<Setup> {
  const mailbox = await startFakeMailbox();
  let shift = 0;
  const desk = await startTestCore({ phone: { mailbox: mailbox.url, clock: () => Date.now() + shift } });
  const phones: FakePhone[] = [];
  t.after(async () => {
    for (const one of phones) await one.stop();
    await desk.stop();
    await mailbox.close();
  });
  const setup: Setup = {
    mailbox,
    desk,
    shift: (ms) => {
      shift += ms;
    },
    phone(name = 'Test phone') {
      const one = new FakePhone(name);
      phones.push(one);
      return one;
    },
    async offer() {
      const response = await call(desk, '/phone/offers', { method: 'POST' });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      return response.body;
    },
    async state() {
      return (await call(desk, '/phone')).body;
    },
    async inbox() {
      return (await call(desk, '/phone/inbox')).body.notes;
    },
    async drawer() {
      return (await call(desk, '/drawer')).body.items.filter((note: any) => note.source === 'phone');
    },
    async refused(reason) {
      return (await setup.state()).refused[reason] ?? 0;
    },
    async pair(name) {
      const offer = await setup.offer();
      const one = setup.phone(name);
      await one.scan(offer.qr);
      await one.until('waiting');
      await until(() => setup.state(), (state) => state.devices.some((device: any) => device.id === one.device && device.state === 'waiting'), 'the phone waiting for a yes');
      const yes = await call(desk, `/phone/devices/${one.device}/yes`, { method: 'POST' });
      assert.equal(yes.status, 200, JSON.stringify(yes.body));
      await one.until('paired');
      return one;
    },
  };
  return setup;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('the pairing code: 20 symbols of Crockford base32 from the CSPRNG, 8 for the slot and 12 secret, read forgivingly', () => {
  const counts = new Map<string, number>();
  for (let i = 0; i < 1600; i++) {
    const code = newPairCode();
    assert.equal(code.length, PAIR_CODE_LENGTH);
    for (const symbol of code) {
      assert.ok(PAIR_CODE_ALPHABET.includes(symbol), symbol);
      counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
    }
  }
  // 32 000 symbols: each of the 32 about 1000 times (a uniform draw; far outside 800-1200 would mean a bias).
  assert.deepEqual([PAIR_CODE_LENGTH, PAIR_SLOT_LENGTH], [20, 4]);
  assert.equal(counts.size, 32);
  for (const [symbol, count] of counts) assert.ok(count > 800 && count < 1200, `${symbol}: ${count}`);
  assert.equal(PAIR_CODE_ALPHABET, '0123456789ABCDEFGHJKMNPQRSTVWXYZ');
  assert.equal(formatPairCode('ABCDEFGHJKMNPQRSTVWX'), 'ABCD-EFGH-JKMN-PQRS-TVWX');
  assert.equal(normalizePairCode('abcd-efgh-jkmn-pqrs-tvwx'), 'ABCDEFGHJKMNPQRSTVWX');
  assert.equal(normalizePairCode(' ab cd  ef gh jk mn pq rs tv wx '), 'ABCDEFGHJKMNPQRSTVWX');
  assert.equal(normalizePairCode('IlLi-OoOo-0000-1111-oO1l'), '11110000000011110011');
  assert.equal(normalizePairCode('ABCD-EFGH-JKMN-PQRS-TVWU'), null, 'U is not in the alphabet');
  assert.equal(normalizePairCode('ABCD-EFGH-JKMN-PQRS-TVW'), null);
  assert.equal(normalizePairCode('ABCD-EFGH-JKMN-PQRS-TVWXY'), null);
  // The psk comes from the last 12 symbols; the slot alone says nothing about it.
  assert.notDeepEqual(pairingPsk('ABCDEFGH000000000000'), pairingPsk('ABCDEFGH000000000001'));
  assert.equal(pairingPsk('ABCDEFGH000000000000').length, 32);
});

test('a phone\'s name is outside text: at most 40 characters, no control characters or line breaks', () => {
  assert.equal(cleanPhoneName('Pixel 9'), 'Pixel 9');
  assert.equal(cleanPhoneName('Evil\nphone\u0007‮ here '), 'Evil phone here');
  assert.equal([...cleanPhoneName('x'.repeat(100))].length, PHONE_NAME_MAX);
  assert.equal([...cleanPhoneName('手'.repeat(50))].length, PHONE_NAME_MAX);
  assert.equal(cleanPhoneName(42), '');
  assert.equal(cleanPhoneName('\n\t'), '');
});

test('pairing by QR code: the code and the computer\'s key, the handshake, the same six digits, then a yes', async (t) => {
  const setup = await setUp(t);
  const offer = await setup.offer();
  const ticket = readTicket(offer.qr);
  // What the QR code carries: the same code that can be typed, and this computer's public key.
  assert.equal(Buffer.from(ticket.desk, 'base64url').length, 32);
  assert.equal(ticket.code.length, PAIR_CODE_LENGTH);
  assert.equal(formatPairCode(ticket.code), offer.code);
  assert.match(offer.code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/);
  assert.equal(ticket.mailbox, setup.mailbox.url);
  assert.deepEqual(Object.keys(ticket).sort(), ['code', 'desk', 'mailbox', 'until']);
  const minutes = (Date.parse(ticket.until) - Date.now()) / 60_000;
  assert.ok(minutes > 9.9 && minutes <= 10, `the code lasts 10 minutes (${minutes})`);
  const shown = (await setup.state()).offer;
  assert.deepEqual([shown.offer, shown.code, shown.triesLeft], [offer.offer, offer.code, 5]);
  // Only the first 8 symbols are put up at the mailbox; the secret part never is.
  assert.deepEqual(setup.mailbox.slots(), [ticket.code.slice(0, PAIR_SLOT_LENGTH)]);
  for (const request of setup.mailbox.requests) assert.ok(!request.path.includes(ticket.code.slice(PAIR_SLOT_LENGTH)) && !(request.authorization ?? '').includes(ticket.code.slice(PAIR_SLOT_LENGTH)));

  const phone = setup.phone('Pixel\n9\u0007');
  await phone.scan(offer.qr);
  await phone.until('waiting');
  const waiting = await until(() => setup.state(), (state) => state.devices.length === 1, 'the waiting phone');
  assert.equal(waiting.devices[0].name, 'Pixel 9');
  assert.equal(waiting.devices[0].state, 'waiting');
  assert.equal(waiting.devices[0].words, phone.words);
  assert.match(phone.words, /^\d{6}$/);
  // The yes is possible until the code would have ended.
  assert.equal(waiting.devices[0].approveBy, ticket.until);
  // The phone's fingerprint shown with the yes: SHA-256 of its static key, the first 8 bytes in 4 groups.
  const hex = createHash('sha256').update(phone.keys.publicKey).digest('hex').slice(0, 16).toUpperCase();
  assert.equal(waiting.devices[0].fingerprint, hex.match(/.{4}/g)!.join(' '));
  assert.equal(phoneFingerprint(phone.keys.publicKey), waiting.devices[0].fingerprint);
  assert.equal(waiting.devices[0].notes, 0);
  // Used once: the code is gone, here and at the mailbox.
  assert.equal(waiting.offer, null);
  assert.deepEqual([waiting.lastOffer.offer, waiting.lastOffer.state], [offer.offer, 'used']);
  await until(async () => setup.mailbox.slots(), (slots) => slots.length === 0, 'the slot taken down');

  const yes = await call(setup.desk, `/phone/devices/${phone.device}/yes`, { method: 'POST' });
  assert.equal(yes.status, 200);
  assert.equal(yes.body.state, 'paired');
  assert.equal(yes.body.approvedBy, 'person');
  await phone.until('paired');

  // Nothing works before the yes. The code's drop key ended when it was used, so the mailbox already refuses …
  const early = setup.phone('Early');
  await early.scan((await setup.offer()).qr);
  await early.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 2, 'the second phone waiting');
  early.sendBeforeWelcome = true;
  void early.writeNote('too early');
  await until(() => early.dropFailures.length, (count) => count === 1, 'the mailbox refusing the waiting phone');
  assert.match(early.dropFailures[0]!, /401/);
  // … and a letter that gets past the mailbox (through the paired phone's key) is answered "not paired yet".
  early.relay = phone;
  const relayed = await early.writeNote('too early, again');
  assert.equal(relayed.status, 403);
  assert.equal(relayed.body.code, 'not_paired_yet');
  assert.equal((await setup.drawer()).length, 0);
});

test('pairing by a typed code, in any case and with look-alike letters; a yes a session pressed is recorded', async (t) => {
  const setup = await setUp(t);
  const offer = await setup.offer();
  // As someone might type it off the screen: small letters, spaces, O for 0 and l for 1.
  const typed = offer.code.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l');
  const phone = setup.phone('Typed');
  await phone.type(setup.mailbox.url, typed);
  await phone.until('waiting');
  const waiting = await until(() => setup.state(), (state) => state.devices.length === 1, 'the waiting phone');
  assert.equal(waiting.devices[0].words, phone.words);

  // 「同意」 pressed by a session on the user's yes in the conversation: its own entrance, kept, and shown on the row. The
  // user's entrance takes no "by": nobody marks a session's press as the user's or the other way.
  const wrongDoor = await call(setup.desk, `/phone/devices/${phone.device}/yes`, { method: 'POST', body: { by: 'session' } });
  assert.deepEqual([wrongDoor.status, wrongDoor.body.code], [400, 'session_yes_elsewhere']);
  const yes = await call(setup.desk, `/phone/devices/${phone.device}/yes-by-session`, { method: 'POST' });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  assert.equal(yes.body.approvedBy, 'session');
  await phone.until('paired');
  const row = (await setup.state()).devices[0];
  assert.equal(row.approvedBy, 'session');
  assert.ok(Date.parse(row.pairedAt) > 0);
  // A typo is not a code at all.
  const typo = setup.phone('Typo');
  await typo.type(setup.mailbox.url, 'ABCD-EFGH-JKMN-PQRS-TVWU');
  assert.equal(typo.state, 'failed');
});

test('a mailbox in the middle that does not know the code fails with both sides, by QR code and by typing', async (t) => {
  for (const path of ['qr', 'typed'] as const) {
    await t.test(path, async (t) => {
      const setup = await setUp(t);
      const offer = await setup.offer();
      const code = readTicket(offer.qr).code;
      const mailbox = mailboxAt(setup.mailbox.url);
      // The middle knows everything the mailbox sees: the slot, both boxes, the drop keys. Not the code's secret part.
      const guess = code.slice(0, PAIR_SLOT_LENGTH) + newPairCode().slice(PAIR_SLOT_LENGTH);
      const middleKeys = generateKeyPair();
      const middleBox = await mailbox.openBox();
      const middleReply = await mailbox.addDropKey(middleBox.box, middleBox.readKey);
      let deskThread = '';
      let towardDesk: HandshakeState | null = null;
      const card = await mailbox.lookSlot(code.slice(0, PAIR_SLOT_LENGTH));

      setup.mailbox.tap = (drop) => {
        if (drop.box !== card.box) return;
        const letter = readLetter(drop.body);
        if (letter.kind !== LETTER_KIND.hello) return;
        // The phone's hello never reaches the computer. The middle answers it itself, with its own key and its guess …
        const length = letter.body.readUInt16BE(0);
        const helloBytes = letter.body.subarray(2, 2 + length);
        const hello = JSON.parse(helloBytes.toString('utf8')) as PairingHello;
        const towardPhone = new HandshakeState({ initiator: false, prologue: pairingPrologue(card.box, helloBytes), psk: pairingPsk(guess), s: middleKeys });
        try {
          towardPhone.readMessage(letter.body.subarray(2 + length));
          setup.mailbox.inject(hello.replyBox, writeLetter({ kind: LETTER_KIND.greet, thread: letter.thread, counter: 0n, body: towardPhone.writeMessage(Buffer.alloc(0)) }));
        } catch {
          // Message 1 opens with what the mailbox knows; if it did not, the phone would get no answer at all.
        }
        // … and starts its own handshake with the computer, as if it were a phone.
        deskThread = randomBytes(16).toString('hex');
        const ownHello = Buffer.from(JSON.stringify({ slot: code.slice(0, PAIR_SLOT_LENGTH), replyBox: middleBox.box, replyKey: middleReply.dropKey } satisfies PairingHello), 'utf8');
        towardDesk = new HandshakeState({ initiator: true, prologue: pairingPrologue(card.box, ownHello), psk: pairingPsk(guess), s: middleKeys });
        setup.mailbox.inject(card.box, writeLetter({ kind: LETTER_KIND.hello, thread: deskThread, counter: 0n, body: helloBody(ownHello, towardDesk.writeMessage(Buffer.alloc(0))) }));
        return 'swallow';
      };

      const phone = setup.phone('Victim');
      if (path === 'qr') await phone.scan(offer.qr);
      else await phone.type(setup.mailbox.url, offer.code);
      // The phone cannot open the middle's message 2: it stops.
      await phone.until('failed');
      assert.equal(phone.failure, 'greet did not open');

      // The computer's message 2 reaches the middle, who cannot open it; whatever it sends as message 3 is refused.
      const greets = await until(() => mailbox.take(middleBox.box, middleBox.readKey, 1), (letters) => letters.length === 1, 'the computer\'s message 2');
      assert.throws(() => towardDesk!.readMessage(readLetter(greets[0]!.body).body));
      setup.mailbox.tap = null;
      setup.mailbox.inject(card.box, writeLetter({ kind: LETTER_KIND.intro, thread: deskThread, counter: 0n, body: randomBytes(64) }));
      await until(() => setup.refused('bad_intro'), (count) => count === 1, 'the middle\'s message 3 refused');
      assert.equal((await setup.state()).devices.length, 0);
    });
  }
});

test('three notes sent after pairing land in the drawer; the phone reads only their state and labels', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair('Pocket');
  const answers = await Promise.all([phone.writeNote('first idea'), phone.writeNote('second idea https://example.com/a'), phone.writeNote('third idea')]);
  for (const answer of answers) {
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(answer.body, { id: answer.body.id, stamp: 'arrived', textRev: 1, tags: { project: null, to: null, remindAt: null }, conflict: null });
  }
  // In the drawer: source 'phone', named after the phone, for nobody yet.
  const drawer = await setup.drawer();
  assert.deepEqual(drawer.map((note: any) => note.text).sort(), ['first idea', 'second idea https://example.com/a', 'third idea']);
  assert.ok(drawer.every((note: any) => note.sourceName === 'Pocket' && note.projectId === null && note.targetMemberId === null && note.questId === null));
  const inbox = await setup.inbox();
  assert.equal(inbox.length, 3);
  assert.ok(inbox.every((note: any) => note.deviceId === phone.device && note.conflict === null && !note.forgottenOnPhone));

  const mine = await phone.ask('GET', '/phone/notes');
  assert.equal(mine.status, 200);
  assert.equal(mine.body.notes.length, 3);
  // Nothing but the phone's own id, the stamp, the revision, labels by name and a clash.
  for (const note of mine.body.notes) assert.deepEqual(Object.keys(note).sort(), ['conflict', 'id', 'stamp', 'tags', 'textRev']);
  const some = await phone.ask('GET', `/phone/notes?ids=${answers[0]!.body.id}`);
  assert.deepEqual(some.body.notes.map((note: any) => note.id), [answers[0]!.body.id]);

  // Notes the phone cannot send: empty, too long, no id.
  assert.equal((await phone.writeNote('   ')).body.code, 'empty_note');
  assert.equal((await phone.writeNote('x'.repeat(2001))).body.code, 'note_too_long');
  assert.equal((await phone.ask('POST', '/phone/notes', { text: 'no id', writtenAt: new Date().toISOString(), base: 0 })).body.code, 'invalid_note');
  assert.equal((await setup.drawer()).length, 3);

  // The mailbox only ever held sealed bytes: no note's words are in any letter.
  for (const { body } of setup.mailbox.dropped) {
    for (const words of ['first idea', 'second idea', 'third idea', 'example.com', 'Pocket']) assert.ok(!body.includes(Buffer.from(words)), `"${words}" in a letter`);
  }
});

test('notes written while the phone is offline arrive within 10 seconds of it coming back', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  phone.goOffline();
  const sent = [1, 2, 3].map((n) => phone.writeNote(`offline note ${n}`));
  await sleep(500);
  assert.equal((await setup.drawer()).length, 0);
  const back = Date.now();
  phone.goOnline();
  await until(() => setup.drawer(), (notes) => notes.length === 3, 'three notes', 10_000);
  const took = Date.now() - back;
  assert.ok(took < 10_000, `took ${took} ms`);
  for (const answer of await Promise.all(sent)) assert.equal(answer.status, 200);
  t.diagnostic(`the three offline notes arrived ${took} ms after the phone came back`);
});

test('a note written while LUDYN is closed waits in the mailbox and comes in when it starts', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  await setup.desk.core.close();
  const answer = phone.writeNote('written while the computer was off');
  await until(() => setup.mailbox.held(phone.deskBox), (held) => held >= 1, 'the letter held by the mailbox');
  await sleep(300);
  await setup.desk.reopen();
  const done = await answer;
  assert.equal(done.status, 200);
  assert.deepEqual((await setup.drawer()).map((note: any) => note.text), ['written while the computer was off']);
  // Delivered letters are not kept.
  await until(() => setup.mailbox.held(phone.deskBox), (held) => held === 0, 'the mailbox empty');
});

test('the mailbox tells a paired phone when the computer last came for letters, to 5 minutes only', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  const at = await phone.lastTake();
  assert.ok(at !== null);
  const time = Date.parse(at);
  assert.equal(time % (5 * 60_000), 0, at);
  assert.ok(Date.now() - time < 5 * 60_000 + 5000 && time <= Date.now(), at);
  // Only with a drop key for that box.
  await assert.rejects(mailboxAt(setup.mailbox.url).lastTake(phone.deskBox, 'not-a-key'), { status: 401 });
});

test('the text changed on both sides is a clash to choose, on the computer or on the phone; "both" keeps two cards', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  const first = await phone.writeNote('draft');
  const id = first.body.id;
  const noteId = (await setup.inbox())[0].noteId;
  const project = (await call(setup.desk, '/projects', { method: 'POST', body: { folderPath: setup.desk.makeFolder('castle') } })).body.id;

  // The computer changes the text and the project; the phone, not knowing, changes the text too.
  const desk = await call(setup.desk, `/phone/inbox/${noteId}`, { method: 'PATCH', body: { text: { value: 'desk words', base: 1 }, projectId: { value: project, base: 1 } } });
  assert.equal(desk.status, 200, JSON.stringify(desk.body));
  assert.deepEqual(desk.body.revs, { text: 2, project: 2, to: 1, remind: 1 });
  // A window that read an older revision is told to read again.
  const stale = await call(setup.desk, `/phone/inbox/${noteId}`, { method: 'PATCH', body: { text: { value: 'older window', base: 1 } } });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'note_changed');

  const clash = await phone.writeNote('phone words', id, 1);
  assert.equal(clash.status, 200);
  assert.deepEqual(clash.body.conflict, { deskText: 'desk words', deskRev: 2 });
  assert.equal(clash.body.tags.project, 'castle');
  assert.equal((await setup.drawer())[0].text, 'desk words');
  const shown = (await setup.inbox())[0];
  assert.equal(shown.conflict.phoneText, 'phone words');

  // On the computer: keep the phone's.
  const kept = await call(setup.desk, `/phone/inbox/${noteId}/keep`, { method: 'POST', body: { keep: 'phone' } });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal(kept.body.conflict, null);
  assert.equal(kept.body.revs.text, 3);
  assert.equal((await setup.drawer())[0].text, 'phone words');
  assert.equal((await call(setup.desk, `/phone/inbox/${noteId}/keep`, { method: 'POST', body: { keep: 'phone' } })).body.code, 'no_conflict');

  // On the phone: "both": the note keeps the phone's text, a new card the computer's, with the same labels.
  await call(setup.desk, `/phone/inbox/${noteId}`, { method: 'PATCH', body: { text: { value: 'desk again', base: 3 } } });
  const again = await phone.writeNote('phone again', id, 3);
  assert.deepEqual(again.body.conflict, { deskText: 'desk again', deskRev: 4 });
  const both = await phone.ask('POST', '/phone/notes/keep', { id, keep: 'both' });
  assert.equal(both.status, 200, JSON.stringify(both.body));
  assert.equal(both.body.conflict, null);
  assert.equal(both.body.textRev, 5);
  const all = (await call(setup.desk, '/drawer')).body.items;
  const original = all.find((note: any) => note.id === noteId);
  const copy = all.find((note: any) => note.text === 'desk again');
  assert.equal(original.text, 'phone again');
  assert.equal(copy.projectId, project);
  assert.equal(copy.source, 'boss');

  // Writing the computer's own text from the phone ends a clash too; "desk" keeps the computer's.
  await call(setup.desk, `/phone/inbox/${noteId}`, { method: 'PATCH', body: { text: { value: 'third desk', base: 5 } } });
  assert.ok((await phone.writeNote('third phone', id, 5)).body.conflict);
  assert.equal((await phone.writeNote('third desk', id, 5)).body.conflict, null);
  await call(setup.desk, `/phone/inbox/${noteId}`, { method: 'PATCH', body: { text: { value: 'fourth desk', base: 6 } } });
  await phone.writeNote('fourth phone', id, 6);
  const desks = await phone.ask('POST', '/phone/notes/keep', { id, keep: 'desk' });
  assert.equal(desks.body.conflict, null);
  assert.equal((await setup.drawer()).find((note: any) => note.id === noteId).text, 'fourth desk');
  // A revision the computer never gave is refused.
  assert.equal((await phone.writeNote('from the future', id, 99)).body.code, 'invalid_base');
});

test('labels come back by name only; once handed on, the phone only sees "arrived"; taking a note off the phone keeps it here', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  const project = (await call(setup.desk, '/projects', { method: 'POST', body: { folderPath: setup.desk.makeFolder('harbor') } })).body.id;
  const memberId = await addMember(setup.desk, project);
  const member = await memberOf(setup.desk, memberId);
  const a = await phone.writeNote('for a member');
  const b = await phone.writeNote('to be put away');
  const c = await phone.writeNote('to take off the phone');
  const byPhoneId = new Map((await setup.inbox()).map((note: any) => [note.phoneNoteId, note.noteId]));
  const noteA = byPhoneId.get(a.body.id)!;
  const noteB = byPhoneId.get(b.body.id)!;
  const remindAt = new Date(Date.now() + 86_400_000).toISOString();
  const edited = await call(setup.desk, `/phone/inbox/${noteA}`, { method: 'PATCH', body: { memberId: { value: memberId, base: 1 }, remindAt: { value: remindAt, base: 1 } } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  // A member brings their project.
  assert.deepEqual(edited.body.revs, { text: 1, project: 2, to: 2, remind: 2 });
  const read = (await phone.ask('GET', `/phone/notes?ids=${a.body.id}`)).body.notes[0];
  assert.deepEqual(read.tags, { project: 'harbor', to: member.name, remindAt });
  assert.ok(!JSON.stringify(read).includes(memberId) && !JSON.stringify(read).includes(project), 'no ids');

  // Handed on: made into work for the member (交給他), or put away. The phone sees "arrived" and nothing else.
  const given = await call(setup.desk, `/drawer/${noteA}/give`, { method: 'POST', body: {} });
  assert.equal(given.status, 201, JSON.stringify(given.body));
  assert.equal((await call(setup.desk, `/drawer/${noteB}/toss`, { method: 'POST' })).status < 300, true);
  const after = (await phone.ask('GET', `/phone/notes?ids=${a.body.id},${b.body.id}`)).body.notes;
  assert.deepEqual(after.find((note: any) => note.id === a.body.id), { id: a.body.id, stamp: 'arrived' });
  assert.deepEqual(after.find((note: any) => note.id === b.body.id), { id: b.body.id, stamp: 'arrived' });
  // The whole list leaves them out; the note not handed on is still there.
  const whole = (await phone.ask('GET', '/phone/notes')).body.notes.map((note: any) => note.id);
  assert.ok(!whole.includes(a.body.id) && !whole.includes(b.body.id) && whole.includes(c.body.id), JSON.stringify(whole));
  // A later change from the phone: kept on the computer, not applied, and the phone is told it did not get there;
  // nothing more about what became of the note.
  assert.deepEqual((await phone.writeNote('changed later', a.body.id, 1)).body, { id: a.body.id, stamp: 'arrived', notSent: true });
  assert.equal((await call(setup.desk, '/drawer')).body.items.find((note: any) => note.id === noteA).text, 'for a member');
  assert.equal((await setup.inbox()).find((note: any) => note.noteId === noteA).lateEdit.text, 'changed later');
  assert.deepEqual((await phone.ask('GET', `/phone/notes?ids=${a.body.id}`)).body.notes, [{ id: a.body.id, stamp: 'arrived', notSent: true }]);
  // The same text as the note again is no change to report.
  assert.deepEqual((await phone.writeNote('to be put away', b.body.id, 1)).body, { id: b.body.id, stamp: 'arrived' });

  // Taken off the phone: gone from the phone's list, still in the drawer.
  const forgotten = await phone.ask('POST', '/phone/notes/forget', { ids: [c.body.id, 'not-a-note-of-mine'] });
  assert.deepEqual(forgotten.body, { forgotten: 1 });
  assert.ok(!(await phone.ask('GET', '/phone/notes')).body.notes.some((note: any) => note.id === c.body.id));
  assert.ok((await setup.drawer()).some((note: any) => note.text === 'to take off the phone'));
  assert.equal((await setup.inbox()).find((note: any) => note.phoneNoteId === c.body.id).forgottenOnPhone, true);
  assert.equal((await phone.writeNote('again', c.body.id, 1)).status, 410);
});

test('a long list still fits in one letter: it stops early and says there is more', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  const long = '長'.repeat(2000);
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    const sent = await phone.writeNote(`note ${i}`);
    ids.push(sent.body.id);
    const noteId = (await setup.inbox()).find((note: any) => note.phoneNoteId === sent.body.id).noteId;
    assert.equal((await call(setup.desk, `/phone/inbox/${noteId}`, { method: 'PATCH', body: { text: { value: long, base: 1 } } })).status, 200);
    assert.ok((await phone.writeNote(`phone ${i}`, sent.body.id, 1)).body.conflict);
  }
  // Each clash carries 6 KB of the computer's text: all ten would not fit in a 64 KiB letter.
  const first = await phone.ask('GET', '/phone/notes');
  assert.equal(first.status, 200);
  assert.equal(first.body.more, true);
  assert.ok(first.body.notes.length > 1 && first.body.notes.length < 10, String(first.body.notes.length));
  const rest = ids.filter((id) => !first.body.notes.some((note: any) => note.id === id));
  const second = await phone.ask('GET', `/phone/notes?ids=${rest.join(',')}`);
  assert.equal(second.body.more, false);
  assert.equal(first.body.notes.length + second.body.notes.length, 10);
});

test('a replayed letter is refused and does nothing', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  await phone.writeNote('only once');
  const sealed = phone.sentLetters.filter((bytes) => readLetter(bytes).kind === LETTER_KIND.sealed);
  await phone.dropRaw(sealed.at(-1)!);
  await until(() => setup.refused('replayed'), (count) => count === 1, 'the replay refused');
  assert.equal((await setup.drawer()).length, 1);
});

test('a changed letter is refused, whichever byte was changed', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  const ask = { kind: 'ask', ask: 'x1', revision: 1, method: 'POST', path: '/phone/notes', body: { id: 'changed-note-1', text: 'changed', writtenAt: new Date().toISOString(), base: 0 } };
  const inBody = phone.sealNext(ask);
  inBody[inBody.length - 20]! ^= 0x01;
  await phone.dropRaw(inBody);
  const inCounter = phone.sealNext({ ...ask, ask: 'x2' });
  inCounter[29]! ^= 0x01;
  await phone.dropRaw(inCounter);
  await until(() => setup.refused('did_not_open'), (count) => count === 2, 'both changed letters refused');
  assert.equal((await setup.drawer()).length, 0);
});

test('letters from a phone that never paired are refused, and a used or cancelled code lets nobody in', async (t) => {
  const setup = await setUp(t);
  const used = await setup.offer();
  const phone = setup.phone();
  await phone.scan(used.qr);
  await phone.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 1, 'the phone waiting');
  assert.equal((await call(setup.desk, `/phone/devices/${phone.device}/yes`, { method: 'POST' })).status, 200);
  await phone.until('paired');
  // Sealed with keys of its own, under an id this computer never gave out, dropped through a working key.
  const stranger = sealLetter(randomBytes(32), randomBytes(16).toString('hex'), 1n, { kind: 'ask', ask: 's', revision: 1, method: 'GET', path: '/phone/notes' });
  await phone.dropRaw(stranger);
  await until(() => setup.refused('unknown_phone'), (count) => count === 1, 'the stranger refused');
  // Not a letter at all.
  await phone.dropRaw(Buffer.from('hello computer'));
  await until(() => setup.refused('not_a_letter'), (count) => count === 1, 'the junk refused');

  // The code the phone used, and a code that was cancelled: their slots are gone, so nobody can find the computer.
  const cancelled = await setup.offer();
  await call(setup.desk, `/phone/offers/${cancelled.offer}`, { method: 'DELETE' });
  for (const qr of [used.qr, cancelled.qr]) {
    const late = setup.phone('Late phone');
    await late.scan(qr);
    assert.equal(late.state, 'failed');
    assert.match(late.failure, /slot_unknown/);
  }
  assert.equal((await setup.state()).devices.length, 1);
});

test('a wrong code or another computer\'s key ends the handshake; five tries void the code', async (t) => {
  const setup = await setUp(t);
  const offer = await setup.offer();
  const code = readTicket(offer.qr).code;
  const wrongCode = setup.phone('Wrong code');
  await wrongCode.scan(offer.qr, { code: code.slice(0, PAIR_SLOT_LENGTH) + newPairCode().slice(PAIR_SLOT_LENGTH) });
  await wrongCode.until('failed');
  assert.equal(wrongCode.failure, 'greet did not open');

  // A key in the QR code that is not this computer's: the phone notices and stops.
  const otherKey = setup.phone('Other key');
  await otherKey.scan(offer.qr, { desk: generateKeyPair().publicKey.toString('base64url') });
  await otherKey.until('failed');
  assert.equal(otherKey.failure, 'not the computer of the QR code');
  assert.equal((await setup.state()).devices.length, 0);
  assert.equal((await setup.state()).offer.triesLeft, 3);

  // Two tries used; the right phone still gets in on the same code.
  const right = setup.phone('Right');
  await right.scan(offer.qr);
  await right.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 1, 'the right phone waiting');

  // A new code, five wrong tries: then even the right code is refused, and the code is void.
  const next = await setup.offer();
  const nextCode = readTicket(next.qr).code;
  for (let i = 0; i < 5; i++) {
    const wrong = setup.phone(`Wrong ${i}`);
    await wrong.type(setup.mailbox.url, nextCode.slice(0, PAIR_SLOT_LENGTH) + newPairCode().slice(PAIR_SLOT_LENGTH));
    await wrong.until('failed');
  }
  assert.equal((await setup.state()).offer.triesLeft, 0);
  const sixth = setup.phone('Sixth');
  await sixth.scan(next.qr);
  await until(() => setup.refused('offer_used_up'), (count) => count === 1, 'the sixth try refused');
  assert.equal((await setup.state()).offer, null);
  // Settings › Phone can tell a void code from an expired one.
  assert.deepEqual([(await setup.state()).lastOffer.offer, (await setup.state()).lastOffer.state], [next.offer, 'void']);
  const seventh = setup.phone('Seventh');
  await seventh.scan(next.qr);
  assert.equal(seventh.state, 'failed');
  assert.notEqual(sixth.state, 'waiting');
  assert.equal((await setup.state()).devices.length, 1);
});

test('a code stops working after 10 minutes; a phone not approved by then must pair again', async (t) => {
  const setup = await setUp(t);
  const offer = await setup.offer();
  setup.shift(10 * 60_000 + 1000);
  const phone = setup.phone();
  await phone.scan(offer.qr);
  // Either the computer refuses the old code, or it has already taken its slot down at the mailbox.
  await until(async () => (await setup.refused('offer_expired')) + (phone.state === 'failed' ? 1 : 0), (count) => count >= 1, 'the old code refused');
  assert.notEqual(phone.state, 'waiting');
  assert.deepEqual([(await setup.state()).lastOffer.offer, (await setup.state()).lastOffer.state], [offer.offer, 'ended']);

  setup.shift(-(10 * 60_000 + 1000));
  const fresh = await setup.offer();
  // The handshake finishes at minute 9: one minute is left to say yes.
  setup.shift(9 * 60_000);
  const slow = setup.phone('Slow');
  await slow.scan(fresh.qr);
  await slow.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 1, 'the slow phone waiting');
  setup.shift(60_000 + 1000);
  const yes = await call(setup.desk, `/phone/devices/${slow.device}/yes`, { method: 'POST' });
  assert.ok(yes.status === 410 || yes.status === 404, `${yes.status} ${JSON.stringify(yes.body)}`);
  assert.equal((await setup.state()).devices.length, 0);
});

test('the user can say no', async (t) => {
  const setup = await setUp(t);
  const offer = await setup.offer();
  const phone = setup.phone();
  await phone.scan(offer.qr);
  await phone.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 1, 'the waiting phone');
  assert.equal((await call(setup.desk, `/phone/devices/${phone.device}/no`, { method: 'POST' })).status, 204);
  await phone.until('declined');
  assert.equal((await setup.state()).devices.length, 0);
});

test('a phone only reaches its own calls; 「同意」 has no way in but the window', async (t) => {
  const setup = await setUp(t);
  const phone = await setup.pair();
  for (const [method, path] of [
    ['GET', '/projects'],
    ['GET', '/phone'],
    ['POST', '/phone/offers'],
    ['DELETE', `/phone/devices/${phone.device}`],
    ['POST', `/phone/devices/${phone.device}/yes`],
    ['POST', `/phone/devices/${phone.device}/yes-by-session`],
    ['GET', '/phone/inbox'],
    ['GET', '/drawer'],
    ['PATCH', '/phone/notes'],
    ['DELETE', '/phone/notes'],
    ['GET', '/phone/notes/keep'],
    ['GET', '/phone/notes/forget'],
    ['GET', '/phone/notes/../inbox'],
    ['GET', '/phone/%6Eotes'],
    ['GET', '/settings'],
  ] as const) {
    const answer = await phone.ask(method, path);
    assert.equal(answer.status, 403, `${method} ${path}: ${JSON.stringify(answer.body)}`);
    assert.equal(answer.body.code, 'not_for_phone', `${method} ${path}`);
  }
  // An address instead of a path is not a call at all.
  const address = await phone.ask('GET', '//elsewhere.example/phone/notes');
  assert.equal(address.status, 400);
  assert.equal(address.body.code, 'invalid_ask');
  // An app built for a newer API is told so.
  const newer = await phone.ask('GET', '/phone/notes', undefined, 999);
  assert.equal(newer.status, 426);

  // Over HTTP on this computer: the phone's calls are not open to anyone, and nothing but the window pairs or says yes.
  const fromHere = await call(setup.desk, '/phone/notes', { method: 'POST', body: { id: 'x' } });
  assert.equal(fromHere.status, 403);
  assert.equal(fromHere.body.code, 'phone_only');
  const waiting = setup.phone('Waiting');
  await waiting.scan((await setup.offer()).qr);
  await waiting.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 2, 'the second phone waiting');
  for (const [method, path] of [['POST', '/phone/offers'], ['POST', `/phone/devices/${waiting.device}/yes`], ['POST', `/phone/devices/${waiting.device}/yes-by-session`], ['GET', '/phone']] as const) {
    const notWindow = await call(setup.desk, path, { method, headers: { 'LUDYN-Api-Revision': '1' } });
    assert.equal(notWindow.status, 403, path);
    assert.equal(notWindow.body.code, 'window_only', path);
  }
  assert.equal((await setup.state()).devices.find((device: any) => device.id === waiting.device).state, 'waiting');
});

test('a removed phone can send and read nothing more; other phones are not touched; its notes stay', async (t) => {
  const setup = await setUp(t);
  const one = await setup.pair('One');
  const two = await setup.pair('Two');
  assert.equal((await setup.state()).devices.filter((device: any) => device.state === 'paired').length, 2);
  await one.writeNote('from one');

  assert.equal((await call(setup.desk, `/phone/devices/${one.device}`, { method: 'DELETE' })).status, 204);
  await one.until('removed');
  assert.deepEqual((await setup.state()).devices.map((device: any) => device.name), ['Two']);

  // Its own drop key is gone at the mailbox …
  await assert.rejects(one.dropRaw(one.sealNext({ kind: 'ask', ask: 'a', revision: 1, method: 'GET', path: '/phone/notes' })), { status: 401 });
  // … and even dropped through another key, its letter does not open here: its keys are gone. It reads nothing.
  await two.dropRaw(one.sealNext({ kind: 'ask', ask: 'f', revision: 1, method: 'GET', path: '/phone/notes' }));
  await until(() => setup.refused('unknown_phone'), (count) => count === 1, 'the removed phone refused');

  // The other phone still works, and the first phone's earlier note is kept in the drawer.
  assert.equal((await two.writeNote('from two')).status, 200);
  assert.deepEqual((await setup.drawer()).map((note: any) => note.text).sort(), ['from one', 'from two']);
  assert.equal((await two.ask('GET', '/phone/notes')).body.notes.length, 1);
});

test('Settings › Phone: the mailbox reached, then not; a build without a mailbox says so and pairs nothing', async (t) => {
  const setup = await setUp(t);
  const checked = await call(setup.desk, '/phone/link/check', { method: 'POST' });
  assert.equal(checked.status, 200);
  assert.equal(checked.body.link, 'up');
  assert.ok(Date.now() - Date.parse(checked.body.checkedAt) < 10_000);
  assert.deepEqual([checked.body.downSince, checked.body.downWhy], [null, null]);
  // Paired, with notes: the row counts them.
  const phone = await setup.pair('Counted');
  await phone.writeNote('one');
  await phone.writeNote('two');
  assert.equal((await setup.state()).devices.find((device: any) => device.id === phone.device).notes, 2);
  // The mailbox goes away: the loop notices, and so does a check. It refused the connection: the mailbox does not answer.
  await phone.stop();
  await setup.mailbox.close();
  const down = await until(async () => (await call(setup.desk, '/phone/link/check', { method: 'POST' })).body, (state) => state.link === 'down', 'the mailbox seen down');
  assert.equal(down.downWhy, 'svc');
  assert.ok(down.downSince);
  assert.equal((await call(setup.desk, '/phone/offers', { method: 'POST' })).status >= 500, true);

  // No mailbox in this build (none until the mailbox is deployed): the page says so; no code
  // can be made.
  const bare = await startTestCore();
  t.after(() => bare.stop());
  const state = (await call(bare, '/phone/link/check', { method: 'POST' })).body;
  assert.deepEqual([state.link, state.checkedAt, state.offer, state.lastOffer], ['off', null, null, null]);
  const refused = await call(bare, '/phone/offers', { method: 'POST' });
  assert.deepEqual([refused.status, refused.body.code], [409, 'phone_off']);
});
