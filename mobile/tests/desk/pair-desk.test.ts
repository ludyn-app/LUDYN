// The phone's pairing (src/link/link.ts) against the computer's own pairing code (src/core/phone/pairing.ts) and
// the test mailbox (tests/fixtures/fake-mailbox.mjs), over real HTTP. The computer's side runs on a database with only
// its phone tables (migrations 93, 94 and 102); `deskLoop` stands in for the bridge's letter handling (bridge.ts #handle).
// This file imports the computer's code, so the phone's tsc leaves it out (mobile/tsconfig.json); node --test runs it.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { phone as phoneTables } from '../../../src/core/db/migrations/0093-phone.ts';
import { phoneBoxState } from '../../../src/core/db/migrations/0094-phone-box-state.ts';
import { phoneLeft } from '../../../src/core/db/migrations/0102-phone-left.ts';
import { readLetter as deskRead } from '../../../src/core/phone/letter.ts';
import { mailboxAt as deskMailboxAt } from '../../../src/core/phone/mailbox.ts';
import { PhonePairing } from '../../../src/core/phone/pairing.ts';
import { LETTER_KIND } from '../../../src/shared/phone.ts';
import { startFakeMailbox } from '../../../tests/fixtures/fake-mailbox.mjs';
import { Link, type LinkRecord, type LinkState } from '../../src/link/link.ts';
import { mailboxAt } from '../../src/link/mailbox.ts';
import { MemoryLinkStore } from '../memory-link-store.ts';
import { nodePrimitives as p } from '../node-primitives.ts';

async function setUp(t: TestContext, options: { computerName?: string } = {}) {
  const mailbox = await startFakeMailbox();
  const db = new DatabaseSync(':memory:');
  db.exec(phoneTables.sql!);
  db.exec(phoneBoxState.sql!);
  db.exec(phoneLeft.sql!);
  const desk = new PhonePairing(db, { mailbox: deskMailboxAt(mailbox.url), mailboxUrl: mailbox.url, computerName: () => options.computerName ?? '' });
  let running = true;
  const handled: string[] = [];
  // The bridge's part: take the computer's letters and hand them to the pairing code; of the sealed ones, only leave.
  const deskLoop = (async () => {
    const client = deskMailboxAt(mailbox.url);
    while (running) {
      const me = desk.desk();
      if (me) {
        try {
          const letters = await client.take(me.box, me.readKey, 0);
          for (const one of letters) {
            const letter = deskRead(one.body);
            try {
              if (letter.kind === LETTER_KIND.hello) {
                await desk.hello(letter);
                handled.push('hello ok');
              } else if (letter.kind === LETTER_KIND.intro) {
                await desk.intro(letter);
                handled.push('intro ok');
              } else if (letter.kind === LETTER_KIND.sealed) {
                const { device, message } = desk.open(letter);
                if (message.kind === 'leave') await desk.leave(device.id);
                handled.push(`sealed ${message.kind}`);
              }
            } catch (error) {
              handled.push(`refused ${(error as { reason?: string }).reason ?? String(error)}`);
            }
          }
          if (letters.length > 0) await client.delivered(me.box, me.readKey, letters[letters.length - 1]!.id);
        } catch {
          // the mailbox went away in a test
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  })();
  const states: LinkState[] = [];
  const store = new MemoryLinkStore();
  const makeLink = () => new Link({ p, mailbox: mailboxAt(mailbox.url), store, name: 'Pixel 8\nof Ada', waitSeconds: 1, greetWaitMs: 1500, onChange: (state) => states.push(state) });
  const link = makeLink();
  t.after(async () => {
    link.pause();
    running = false;
    await deskLoop;
    await mailbox.close();
    db.close();
  });
  return { mailbox, desk, link, makeLink, states, store, handled, db };
}

/**
 * The phone waits as soon as it has dropped message 3; the computer knows the phone only once the desk loop has taken
 * that letter and handed it to intro(). Read the computer's devices after this, not before.
 */
async function computerHasThePhone(desk: PhonePairing): Promise<void> {
  await until('the computer has the phone', () => desk.devices().length === 1);
}

/** Every test here talks over HTTP and runs loops: a missed clean-up fails it in 30 s instead of holding the run. */
const T = { timeout: 30_000 };

async function until(what: string, check: () => boolean, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`still not: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test('a typed code pairs: both sides show the same six digits, the yes on the computer reaches the phone, and it is kept', T, async (t) => {
  const { desk, link, makeLink, states, store } = await setUp(t);
  const offer = await desk.openOffer();
  await link.pairTyped(offer.code.toLowerCase().replace(/-/g, ' '));
  assert.equal(link.state.step, 'waiting', JSON.stringify(states));
  await computerHasThePhone(desk);
  const device = desk.devices()[0]!;
  assert.equal(device.state, 'waiting');
  assert.equal(device.name, 'Pixel 8 of Ada', 'the computer cleans the name the phone sends');
  const waiting = link.state as Extract<LinkState, { step: 'waiting' }>;
  assert.equal(waiting.words, device.words);
  assert.equal(waiting.until, offer.expiresAt);
  assert.equal(store.record?.state, 'waiting');
  assert.equal(store.record?.device, device.id);

  await desk.approve(device.id);
  await until('paired', () => link.state.step === 'paired');
  assert.equal(desk.devices()[0]!.state, 'paired');
  const kept = store.record!;
  assert.equal(kept.state, 'paired');
  assert.equal(kept.desk, desk.desk()!.keys.publicKey.toString('base64url'));
  assert.notEqual(kept.deskDropKey, '', 'the phone now has its own drop key');
  assert.equal(kept.nextOut, '1', 'no sealed letter sent yet');
  // Opened again: still paired, from what was kept.
  link.pause();
  assert.equal(makeLink().state.step, 'paired');
});

test('the pairing keeps the mailbox it was made through: a build with another one built in still reaches the computer there', T, async (t) => {
  const { mailbox, desk, store } = await setUp(t);
  const reached: string[] = [];
  const at = (url: string) => {
    reached.push(url);
    return mailboxAt(url);
  };
  const first = new Link({ p, mailbox: mailboxAt(mailbox.url), mailboxUrl: mailbox.url, mailboxAt: at, store, name: 'Pixel 8', waitSeconds: 1, greetWaitMs: 1500 });
  t.after(() => first.pause());
  const offer = await desk.openOffer();
  await first.pairTyped(offer.code);
  await computerHasThePhone(desk);
  await desk.approve(desk.devices()[0]!.id);
  first.resume();
  await until('paired', () => first.state.step === 'paired');
  first.pause();
  assert.equal(store.record?.mailbox, mailbox.url, 'written down at pairing');
  assert.deepEqual(reached, [], 'the built-in one was its own');

  // An update moved the built-in mailbox elsewhere (nothing answers there): this pairing still goes to its own.
  const moved = new Link({ p, mailbox: mailboxAt('http://127.0.0.1:9'), mailboxUrl: 'http://127.0.0.1:9', mailboxAt: at, store, name: 'Pixel 8', waitSeconds: 1 });
  assert.equal(moved.state.step, 'paired');
  assert.equal(moved.mailboxUrl, mailbox.url);
  await moved.poll(0, new AbortController().signal);
  assert.equal(typeof (await moved.computerTook()), 'number', 'the computer has fetched its letters at its own mailbox');
  assert.deepEqual([...new Set(reached)], [mailbox.url]);
  assert.equal(store.record?.mailbox, mailbox.url, 'and it stays written down');
});

test('a pairing kept before the mailbox was written down goes on through the built-in one, and has it written down', T, async (t) => {
  const { mailbox, desk, link, store } = await setUp(t);
  const offer = await desk.openOffer();
  await link.pairTyped(offer.code);
  await computerHasThePhone(desk);
  await desk.approve(desk.devices()[0]!.id);
  await until('paired', () => link.state.step === 'paired');
  link.pause();
  assert.equal(store.record?.mailbox, undefined, 'a link made without a mailbox address, as before');
  const opened = new Link({ p, mailbox: mailboxAt(mailbox.url), mailboxUrl: mailbox.url, store, name: 'Pixel 8' });
  assert.equal(opened.state.step, 'paired');
  assert.equal(store.record?.mailbox, mailbox.url);
});

test('a scanned QR code pairs without typing once the user says to; a release build takes no plain-http link, and one for another mailbox or out of date does not even ask', T, async (t) => {
  const { mailbox, desk, store } = await setUp(t);
  const offer = await desk.openOffer();
  const states: LinkState[] = [];
  // What the phone asks of the mailbox: anything but the computer fetching from its own box meanwhile.
  const deskBox = desk.desk()!.box;
  const phoneAsks = () => mailbox.requests.filter((r) => !r.path.includes(deskBox)).length;
  // A release build takes no link to a plain-http mailbox, even its own: nothing is asked of the mailbox.
  const release = new Link({ p, mailbox: mailboxAt(mailbox.url), mailboxUrl: mailbox.url, store, name: 'Pixel 8' });
  const asked = phoneAsks();
  release.pairScanned(offer.qr);
  assert.deepEqual(release.state, { step: 'failed', why: 'scan_notours' });
  assert.equal(phoneAsks(), asked, 'nothing sent');
  const elsewhere = new Link({ p, mailbox: mailboxAt(mailbox.url), mailboxUrl: 'https://another.example', store, name: 'Pixel 8', testLinks: true, onChange: (state) => states.push(state) });
  elsewhere.pairScanned(offer.qr);
  assert.deepEqual(elsewhere.state, { step: 'failed', why: 'scan_notours' });
  const late = new Link({ p, mailbox: mailboxAt(mailbox.url), mailboxUrl: mailbox.url, store, name: 'Pixel 8', testLinks: true, now: () => Date.parse(offer.expiresAt) + 1000 });
  late.pairScanned(offer.qr);
  assert.deepEqual(late.state, { step: 'failed', why: 'scan_expired' });
  assert.equal(store.record, null, 'nothing kept');
  assert.equal(phoneAsks(), asked, 'still nothing sent');

  const link = new Link({ p, mailbox: mailboxAt(mailbox.url), mailboxUrl: mailbox.url, store, name: 'Pixel 8', testLinks: true, waitSeconds: 1, greetWaitMs: 1500 });
  t.after(() => link.pause());
  // Opened, the link only asks: the code as the computer shows it and the mailbox's host, and nothing goes out.
  const host = mailbox.url.replace(/^http:\/\//, '');
  const ticket = offer.qr.slice(offer.qr.indexOf('#') + 1);
  for (const opened of [offer.qr, `ludyn://pair?t=${ticket}`, `LUDYN-PAIR-2.${ticket}`]) {
    link.pairScanned(opened);
    assert.deepEqual(link.state, { step: 'confirm', code: offer.code, host, until: offer.expiresAt });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(phoneAsks(), asked, 'nothing asked of the mailbox before the yes');
    // Cancel leaves nothing: no record, no box, no phone on the computer.
    link.cancel();
    assert.deepEqual(link.state, { step: 'none' });
    assert.equal(store.record, null);
    assert.equal(phoneAsks(), asked, 'nothing asked after cancel either');
  }
  // Nothing to confirm once cancelled.
  await link.confirmPair();
  assert.deepEqual(link.state, { step: 'none' });
  assert.equal(phoneAsks(), asked);
  assert.equal(desk.devices().length, 0, 'the computer has seen no phone');

  link.pairScanned(offer.qr);
  assert.equal(link.state.step, 'confirm');
  await link.confirmPair();
  assert.equal(link.state.step, 'waiting');
  assert.ok(phoneAsks() > asked, 'the yes starts the pairing');
  await computerHasThePhone(desk);
  await desk.approve(desk.devices()[0]!.id);
  await until('paired', () => link.state.step === 'paired');
  // Read again: TypeScript still holds the null asserted above.
  const kept = store.record as LinkRecord | null;
  assert.equal(kept?.mailbox, mailbox.url);
});

test('closed while waiting: opened again it still waits, and the yes still arrives', T, async (t) => {
  const { desk, link, makeLink } = await setUp(t);
  const offer = await desk.openOffer();
  await link.pairTyped(offer.code);
  assert.equal(link.state.step, 'waiting');
  await computerHasThePhone(desk);
  link.pause();
  const again = makeLink();
  t.after(() => again.pause());
  assert.equal(again.state.step, 'waiting');
  again.resume();
  await desk.approve(desk.devices()[0]!.id);
  await until('paired after a restart', () => again.state.step === 'paired');
});

test('another secret with the right slot: the computer answers, the answer does not open, the phone says the code is wrong', T, async (t) => {
  const { desk, link, store, handled } = await setUp(t);
  const offer = await desk.openOffer();
  const code = offer.code.replace(/-/g, '');
  const last = code[19] === '0' ? '1' : '0';
  await link.pairTyped(code.slice(0, 19) + last);
  assert.deepEqual(link.state, { step: 'failed', why: 'bad_code' });
  assert.deepEqual(handled, ['hello ok'], 'the computer counted a try and answered');
  assert.equal(store.record, null);
  assert.equal(desk.devices().length, 0);
  // The right code still works afterwards (one try of five used).
  link.dismiss();
  await link.pairTyped(offer.code);
  assert.equal(link.state.step, 'waiting');
});

test('a slot the mailbox does not know: not found, and the computer never hears of it', T, async (t) => {
  const { desk, link, handled } = await setUp(t);
  const offer = await desk.openOffer();
  const code = offer.code.replace(/-/g, '');
  const other = code.startsWith('0') ? '1' : '0';
  await link.pairTyped(other + code.slice(1));
  assert.deepEqual(link.state, { step: 'failed', why: 'not_found' });
  assert.deepEqual(handled, []);
});

test('no answer from the computer in time (its code used up): the phone stops waiting and keeps nothing', T, async (t) => {
  const { desk, link, store, handled } = await setUp(t);
  const offer = await desk.openOffer();
  const code = offer.code.replace(/-/g, '');
  const wrong = code.slice(0, 19) + (code[19] === '0' ? '1' : '0');
  for (let i = 0; i < 5; i++) {
    await link.pairTyped(wrong);
    assert.deepEqual(link.state, { step: 'failed', why: 'bad_code' }, `try ${i + 1}`);
  }
  // The sixth: the computer voids the code and answers nothing; the slot is taken down.
  await link.pairTyped(wrong);
  assert.deepEqual(link.state, { step: 'failed', why: 'no_answer' });
  assert.equal(handled.at(-1), 'refused offer_used_up');
  assert.equal(store.record, null);
  await link.pairTyped(offer.code);
  assert.deepEqual(link.state, { step: 'failed', why: 'not_found' }, 'after the code is void its slot is gone');
});

test('a no on the computer reaches the phone; nothing is kept', T, async (t) => {
  const { desk, link, store } = await setUp(t);
  await link.pairTyped((await desk.openOffer()).code);
  await computerHasThePhone(desk);
  await desk.decline(desk.devices()[0]!.id);
  await until('declined', () => link.state.step === 'failed');
  assert.deepEqual(link.state, { step: 'failed', why: 'declined' });
  assert.equal(store.record, null);
});

test('cancel while waiting: nothing kept, and the phone takes its box away at the mailbox', T, async (t) => {
  const { desk, link, store, mailbox } = await setUp(t);
  await link.pairTyped((await desk.openOffer()).code);
  const box = store.record!.box;
  link.cancel();
  assert.deepEqual(link.state, { step: 'none' });
  assert.equal(store.record, null);
  await until('box removed', () => mailbox.requests.some((r) => r.method === 'DELETE' && r.path === `/v1/boxes/${box}`));
});

test('the time to say yes runs out: the phone gives up by itself (the computer sends nothing)', T, async (t) => {
  const { desk, store, mailbox } = await setUp(t);
  let skew = 0;
  const offer = await desk.openOffer();
  const link = new Link({ p, mailbox: mailboxAt(mailbox.url), store, name: 'Pixel 8', waitSeconds: 1, greetWaitMs: 1500, now: () => Date.now() + skew });
  t.after(() => link.pause());
  await link.pairTyped(offer.code);
  assert.equal(link.state.step, 'waiting');
  skew = 11 * 60_000;
  await until('timed out', () => link.state.step === 'failed');
  assert.deepEqual(link.state, { step: 'failed', why: 'timed_out' });
  assert.equal(store.record, null);
});

test('the mailbox cannot be reached: no mailbox', T, async () => {
  const dead = new Link({ p, mailbox: mailboxAt('http://127.0.0.1:9'), store: new MemoryLinkStore(), name: 'Pixel 8' });
  await dead.pairTyped('K7QD3MXN8P2RTV9WY4ZB');
  assert.deepEqual(dead.state, { step: 'failed', why: 'no_mailbox' });
});

test('names travel only sealed: neither the phone\'s nor the computer\'s name is in any letter or request the mailbox sees', T, async (t) => {
  const phoneName = 'Ada 的 Pixel 8 手機';
  const deskName = 'Ada 的工作室桌機';
  const { desk, mailbox, store } = await setUp(t, { computerName: deskName });
  const link = new Link({ p, mailbox: mailboxAt(mailbox.url), store, name: phoneName, waitSeconds: 1, greetWaitMs: 1500 });
  t.after(() => link.pause());
  await link.pairTyped((await desk.openOffer()).code);
  assert.equal(link.state.step, 'waiting');
  await computerHasThePhone(desk);
  assert.equal(desk.devices()[0]!.name, phoneName, 'the computer got the name, inside message 3');
  // The yes: the welcome carries the computer's name (its setting), sealed.
  await desk.approve(desk.devices()[0]!.id);
  await until('paired', () => link.state.step === 'paired');
  assert.equal(((link.state as LinkState) as Extract<LinkState, { step: 'paired' }>).deskName, deskName);

  const names = [phoneName, deskName];
  for (const name of names) {
    const bytes = Buffer.from(name, 'utf8');
    const encoded = [name, encodeURIComponent(name), Buffer.from(name).toString('base64'), Buffer.from(name).toString('base64url')];
    for (const drop of mailbox.dropped) assert.equal(drop.body.includes(bytes), false, `a letter carries "${name}" in the clear`);
    for (const request of mailbox.requests) {
      for (const form of encoded) {
        assert.equal(request.path.includes(form), false, `a request path carries "${name}"`);
        assert.equal((request.authorization ?? '').includes(form), false, `a header carries "${name}"`);
      }
    }
  }
  assert.ok(mailbox.dropped.length >= 3, 'hello, intro and welcome went through the mailbox');
});

// Leaving from the phone (取消配對) against the computer's own leave handling (PhonePairing.leave, as bridge.ts calls it).
test('the phone leaves: the computer drops it from its list, and its box is gone at the mailbox', T, async (t) => {
  const { desk, link, mailbox, store, handled } = await setUp(t);
  await link.pairTyped((await desk.openOffer()).code);
  await computerHasThePhone(desk);
  const device = desk.devices()[0]!;
  await desk.approve(device.id);
  await until('paired', () => link.state.step === 'paired');
  const kept = store.record!;
  const deskBox = desk.desk()!.box;

  assert.equal(await link.leave(), true, 'the leave letter went into the mailbox');
  assert.equal(link.state.step, 'none', 'the phone is unpaired at once, without waiting for the computer');
  assert.equal(store.record, null, 'the phone forgot its keys');
  await until('the phone deleted its own box', () => mailbox.requests.some((r) => r.method === 'DELETE' && r.path === `/v1/boxes/${kept.box}`));

  await until('the computer took the leave', () => handled.includes('sealed leave'));
  await until('the computer forgot the phone', () => desk.devices().length === 0);
  const left = desk.left();
  assert.equal(left.length, 1, 'one line for My Desk');
  assert.equal(left[0]!.name, 'Pixel 8 of Ada');
  await until("the phone's drop key is gone from the computer's box", () =>
    mailbox.requests.some((r) => r.method === 'DELETE' && r.path.startsWith(`/v1/boxes/${deskBox}/drop-keys/`)),
  );
  assert.equal(handled.filter((one) => one.startsWith('refused')).length, 0, JSON.stringify(handled));
});
