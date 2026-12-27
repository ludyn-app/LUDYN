import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { copyDatabase, NOT_COPIED_TABLES } from '../../src/core/db/database.ts';
import { generateKeyPair, HandshakeState } from '../../src/core/phone/noise.ts';
import { newPairCode, pairingPsk, readTicket } from '../../src/core/phone/pairing.ts';
import { PAIR_SLOT_LENGTH } from '../../src/shared/phone.ts';
import { startFakeMailbox, type FakeMailbox } from '../fixtures/fake-mailbox.mjs';
import { FakePhone } from '../fixtures/fake-phone.ts';
import { call, startTestCore, until, type TestCore } from './helpers.ts';

// The phone's keys:
// - no copy of the database carries this computer's phone key, a code's secret, a phone's transport keys or the
//   counters used as nonces; a copy restored means pairing the phones again;
// - the three conditions XXpsk2 with an 80-bit psk is kept on: a code's secret is wiped once it is used, expired or void;
//   the psk derives no long-term key; a psk guessed right gets only as far as a phone waiting for a yes.

interface Setup {
  mailbox: FakeMailbox;
  desk: TestCore;
  shift(ms: number): void;
  phone(name?: string): FakePhone;
  offer(): Promise<{ offer: string; qr: string; code: string; expiresAt: string }>;
  state(): Promise<any>;
  /** A second connection to core's database (read only), for what the routes do not show. */
  rows(sql: string, ...values: Array<string | number>): any[];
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
  const database = path.join(desk.dataDir, 'state', 'studio.sqlite');
  return {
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
    rows(sql, ...values) {
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        return db.prepare(sql).all(...values);
      } finally {
        db.close();
      }
    },
  };
}

async function pair(setup: Setup, name: string): Promise<FakePhone> {
  const offer = await setup.offer();
  const one = setup.phone(name);
  await one.scan(offer.qr);
  await one.until('waiting');
  await until(() => setup.state(), (state) => state.devices.some((device: any) => device.id === one.device && device.state === 'waiting'), 'the phone waiting');
  assert.equal((await call(setup.desk, `/phone/devices/${one.device}/yes`, { method: 'POST' })).status, 200);
  await one.until('paired');
  return one;
}

const secretOf = (setup: Setup, offer: string) => setup.rows('SELECT secret FROM phone_offers WHERE id = ?', offer)[0]?.secret as string;

/** The secret's bytes are nowhere in the database's file or its write-ahead log. */
function onDisk(setup: Setup, secret: string): string[] {
  const where: string[] = [];
  for (const end of ['', '-wal']) {
    const file = path.join(setup.desk.dataDir, 'state', `studio.sqlite${end}`);
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch {
      continue;
    }
    if (bytes.includes(Buffer.from(secret, 'ascii'))) where.push(`studio.sqlite${end}`);
  }
  return where;
}

test('no copy of the database carries the phone keys or counters; a copy restored means pairing the phones again', async (t) => {
  const setup = await setUp(t);
  const phone = await pair(setup, 'Pixel 8');
  assert.equal((await phone.writeNote('存檔欄位要能改名')).status, 200);
  await until(async () => (await call(setup.desk, '/drawer')).body.items.filter((note: any) => note.source === 'phone'), (notes) => notes.length === 1, 'the note in the drawer');
  // A code still open, so a secret is in the database too.
  const open = await setup.offer();
  assert.equal(secretOf(setup, open.offer).length, 16);

  const [desk] = setup.rows('SELECT private_key, public_key, read_key FROM phone_desk');
  const [device] = setup.rows('SELECT key_in, key_out, reply_key, next_out FROM phone_devices');
  assert.ok(device.next_out > 1, 'letters were sealed with counters');
  const secrets: Array<[string, Buffer]> = [
    ['this computer\'s private key', Buffer.from(desk.private_key)],
    ['the box\'s read key', Buffer.from(desk.read_key, 'utf8')],
    ['the phone\'s key in', Buffer.from(device.key_in)],
    ['the phone\'s key out', Buffer.from(device.key_out)],
    ['the drop key into the phone\'s box', Buffer.from(device.reply_key, 'utf8')],
    ['the open code\'s secret', Buffer.from(secretOf(setup, open.offer), 'utf8')],
  ];

  for (const table of ['phone_desk', 'phone_offers', 'phone_devices', 'phone_seen', 'phone_keys_to_remove']) assert.ok((NOT_COPIED_TABLES as readonly string[]).includes(table), table);
  const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-phone-copy-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const copy = path.join(folder, 'copy.sqlite');
  const live = new DatabaseSync(path.join(setup.desk.dataDir, 'state', 'studio.sqlite'));
  try {
    copyDatabase(live, copy);
  } finally {
    live.close();
  }
  const bytes = readFileSync(copy);
  for (const [what, secret] of secrets) assert.equal(bytes.includes(secret), false, `${what} is nowhere in the copy's bytes`);
  const copied = new DatabaseSync(copy, { readOnly: true });
  for (const table of ['phone_desk', 'phone_offers', 'phone_devices', 'phone_seen']) assert.equal((copied.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0, table);
  // The note is the user's work: it is copied.
  assert.equal((copied.prepare("SELECT COUNT(*) AS n FROM drawer_notes WHERE source = 'phone'").get() as { n: number }).n, 1);
  copied.close();

  // Restored: the copy in place of the database.
  await setup.desk.core.close();
  const database = path.join(setup.desk.dataDir, 'state', 'studio.sqlite');
  for (const extra of ['-wal', '-shm']) rmSync(database + extra, { force: true });
  copyFileSync(copy, database);
  await setup.desk.reopen();
  const restored = await setup.state();
  assert.deepEqual([restored.devices, restored.offer], [[], null]);
  assert.equal((await call(setup.desk, '/drawer')).body.items.filter((note: any) => note.source === 'phone').length, 1, 'the phone\'s note is still here');
  // The phone's next letter reaches nobody: its keys are not here (it pairs again). No answer ever comes: not awaited.
  void phone.writeNote('還原之後寫的');
  // Pairing again: a new key for this computer, the old one is not reused (the QR code carries the public key).
  const again = await setup.offer();
  assert.equal(readTicket(open.qr).desk, Buffer.from(desk.public_key).toString('base64url'), 'the QR code carries the public key');
  assert.notEqual(readTicket(again.qr).desk, readTicket(open.qr).desk);
  const second = setup.phone('Pixel 8 again');
  await second.scan(again.qr);
  await second.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 1, 'the phone pairing again');
  assert.equal((await call(setup.desk, `/phone/devices/${second.device}/yes`, { method: 'POST' })).status, 200);
  await second.until('paired');
  assert.equal((await call(setup.desk, '/drawer')).body.items.filter((note: any) => note.source === 'phone' && note.text === '還原之後寫的').length, 0);
});

test('a code\'s secret is wiped once it is used, cancelled, expired or void', async (t) => {
  const setup = await setUp(t);
  // Used: the phone finished the handshake on it.
  const used = await setup.offer();
  assert.equal(secretOf(setup, used.offer), readTicket(used.qr).code.slice(PAIR_SLOT_LENGTH));
  const phone = setup.phone();
  await phone.scan(used.qr);
  await phone.until('waiting');
  await until(() => secretOf(setup, used.offer), (secret) => secret === '', 'the used code wiped');
  const usedSecret = readTicket(used.qr).code.slice(PAIR_SLOT_LENGTH);
  assert.deepEqual(onDisk(setup, usedSecret), [], 'the used secret is not left on the disk');

  // Cancelled (the dialog closed).
  const cancelled = await setup.offer();
  assert.equal((await call(setup.desk, `/phone/offers/${cancelled.offer}`, { method: 'DELETE' })).status, 204);
  assert.equal(secretOf(setup, cancelled.offer), '');
  assert.deepEqual(onDisk(setup, readTicket(cancelled.qr).code.slice(PAIR_SLOT_LENGTH)), []);

  // Expired: at the end of its 10 minutes, without waiting for the mailbox's next round.
  const expired = await setup.offer();
  assert.equal(secretOf(setup, expired.offer).length, 16);
  setup.shift(10 * 60_000 + 1000);
  await setup.state();
  assert.equal(secretOf(setup, expired.offer), '');
  assert.deepEqual(onDisk(setup, readTicket(expired.qr).code.slice(PAIR_SLOT_LENGTH)), []);
  // A phone that comes with it now is refused, and nothing is computed from an empty secret.
  const late = setup.phone('Late');
  await late.scan(expired.qr);
  assert.notEqual(late.state, 'waiting');
  setup.shift(-(10 * 60_000 + 1000));

  // Void: five wrong tries.
  const voided = await setup.offer();
  const code = readTicket(voided.qr).code;
  for (let i = 0; i < 5; i++) {
    const wrong = setup.phone(`Wrong ${i}`);
    await wrong.type(setup.mailbox.url, code.slice(0, PAIR_SLOT_LENGTH) + newPairCode().slice(PAIR_SLOT_LENGTH));
    await wrong.until('failed');
  }
  // The sixth try finds the code used up: it is void.
  const sixth = setup.phone('Sixth');
  await sixth.scan(voided.qr);
  await until(() => setup.state(), (state) => state.lastOffer?.state === 'void', 'the code void');
  assert.equal(secretOf(setup, voided.offer), '');
  assert.deepEqual(onDisk(setup, code.slice(PAIR_SLOT_LENGTH)), []);
  assert.deepEqual(setup.rows("SELECT id FROM phone_offers WHERE secret <> ''"), []);
});

test('the psk derives no long-term key; it only checks this one pairing', async (t) => {
  // In Noise: two handshakes with the same psk and the same static keys give other transport keys (fresh ephemerals
  // are in them); this computer's and the phone's static keys are made from the CSPRNG, never from a code.
  const psk = pairingPsk(newPairCode());
  const desk = generateKeyPair();
  const phone = generateKeyPair();
  const run = () => {
    const initiator = new HandshakeState({ initiator: true, prologue: Buffer.from('p'), psk, s: phone });
    const responder = new HandshakeState({ initiator: false, prologue: Buffer.from('p'), psk, s: desk });
    responder.readMessage(initiator.writeMessage(Buffer.alloc(0)));
    initiator.readMessage(responder.writeMessage(Buffer.alloc(0)));
    responder.readMessage(initiator.writeMessage(Buffer.alloc(0)));
    return [initiator.transportKeys(), responder.transportKeys()] as const;
  };
  const [one, two] = [run(), run()];
  assert.deepEqual(one[0], { send: one[1].receive, receive: one[1].send }, 'the two sides agree');
  assert.notDeepEqual(one[0].send, two[0].send);
  assert.notDeepEqual(one[0].receive, two[0].receive);

  // In LUDYN: this computer's key is the same across codes, and nothing kept after the pairing is the psk or the secret.
  const setup = await setUp(t);
  const first = await setup.offer();
  const phoneOne = setup.phone();
  await phoneOne.scan(first.qr);
  await phoneOne.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 1, 'the phone waiting on this computer');
  const second = await setup.offer();
  assert.equal(readTicket(first.qr).desk, readTicket(second.qr).desk, 'this computer\'s key does not come from a code');
  const firstCode = readTicket(first.qr).code;
  const firstPsk = pairingPsk(firstCode);
  const [device] = setup.rows('SELECT key_in, key_out FROM phone_devices');
  for (const key of [device.key_in, device.key_out]) assert.notDeepEqual(Buffer.from(key), firstPsk);
  await call(setup.desk, `/phone/offers/${second.offer}`, { method: 'DELETE' });
  const file = readFileSync(path.join(setup.desk.dataDir, 'state', 'studio.sqlite'));
  const log = (() => {
    try {
      return readFileSync(path.join(setup.desk.dataDir, 'state', 'studio.sqlite-wal'));
    } catch {
      return Buffer.alloc(0);
    }
  })();
  for (const kept of [file, log]) {
    assert.equal(kept.includes(firstPsk), false, 'the psk is never stored');
  }
});

test('a psk guessed right gets only as far as a phone waiting for a yes', async (t) => {
  const setup = await setUp(t);
  const offer = await setup.offer();
  // Someone who guessed the whole code (here: given it) and typed it in.
  const guesser = setup.phone('Guesser');
  await guesser.type(setup.mailbox.url, readTicket(offer.qr).code);
  await guesser.until('waiting');
  await until(() => setup.state(), (state) => state.devices.length === 1, 'the guesser waiting');
  const [waiting] = (await setup.state()).devices;
  assert.equal(waiting.state, 'waiting');
  assert.match(waiting.words, /^\d{6}$/, 'the screen shows the six digits to compare with the user\'s own phone');

  // While waiting it can do nothing: what it sends with the keys from the handshake is refused, nothing lands.
  try {
    await guesser.dropRaw(guesser.sealNext({ kind: 'ask', ask: 'a1', revision: 0, method: 'POST', path: '/phone/notes', body: { id: 'n1', text: '偷偷放一張', base: 0 } }));
  } catch {
    // the code's drop key may already be gone: then it cannot even reach the box
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await call(setup.desk, '/drawer')).body.items.filter((note: any) => note.source === 'phone').length, 0);
  assert.equal(guesser.state, 'waiting');

  // Nobody says yes: past the code's ten minutes it is gone, never paired.
  setup.shift(10 * 60_000 + 1000);
  const yes = await call(setup.desk, `/phone/devices/${guesser.device}/yes`, { method: 'POST' });
  assert.ok(yes.status === 410 || yes.status === 404, `${yes.status}`);
  assert.deepEqual((await setup.state()).devices, []);
  assert.notEqual(guesser.state, 'paired');
});
