// The phone's Noise, letters and pairing helpers: against public test vectors of
// two implementations, and against the computer's own code, which was written separately (src/core/phone/).
import assert from 'node:assert/strict';
import { hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HandshakeState as DeskHandshake, keyPairOf as deskKeyPairOf } from '../../src/core/phone/noise.ts';
import { openLetter as deskOpen, readLetter as deskRead, sealLetter as deskSeal } from '../../src/core/phone/letter.ts';
import { PAIR_QR_PREFIX, type PairingTicket } from '../../src/shared/phone.ts';
import { FLYNN_XXPSK2 } from '../src/dev/flynn-xxpsk2.ts';
import { fromFlynn, runVector, type Vector } from '../src/dev/vectors.ts';
import { fromBase64url, fromHex, fromUtf8, hex, toBase64url, utf8 } from '../src/link/bytes.ts';
import { sealNext, SendCounter, type CounterStore } from '../src/link/counter.ts';
import { openLetter, readLetter, sealLetter } from '../src/link/letter.ts';
import { HandshakeState, NoiseError, type Primitives } from '../src/link/noise.ts';
import { helloBody, pairingPrologue, pairingPsk, pairingWords, readPairLink, readTicket, sameMailbox } from '../src/link/pairing.ts';
import { nodePrimitives as p } from './node-primitives.ts';

const fixtures = new URL('../../tests/fixtures/noise/', import.meta.url);

function flynnFromFile(): Vector[] {
  const text = readFileSync(new URL('flynn-vectors.txt', fixtures), 'utf8');
  return text
    .split(/\r?\n\r?\n/)
    .map((block) => Object.fromEntries(block.split(/\r?\n/).filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])))
    .filter((b) => b['handshake'] === 'Noise_XXpsk2_25519_AESGCM_SHA256')
    .map((b) => ({
      pattern: 'XXpsk2' as const,
      prologue: b['prologue'] ?? '',
      initStatic: b['init_static']!,
      respStatic: b['resp_static']!,
      initEphemeral: b['gen_init_ephemeral']!,
      respEphemeral: b['gen_resp_ephemeral']!,
      psk: b['preshared_key']!,
      messages: Object.keys(b)
        .filter((k) => /^msg_\d+_payload$/.test(k))
        .map((_, i) => ({ payload: b[`msg_${i}_payload`]!, ciphertext: b[`msg_${i}_ciphertext`]! })),
      afterHandshake: 'initiator' as const,
    }));
}

test("flynn's four Noise_XXpsk2_25519_AESGCM_SHA256 vectors come out byte for byte, and the debug build's copy is the same", () => {
  const vectors = flynnFromFile();
  assert.equal(vectors.length, 4);
  for (const [i, v] of vectors.entries()) assert.equal(runVector(p, v), null, `flynn vector ${i}`);
  assert.deepEqual(FLYNN_XXPSK2.map(fromFlynn), vectors);
});

test("flynn's order after the handshake matters: with turns going on instead, message 3 fails in every vector", () => {
  const vectors = flynnFromFile();
  assert.equal(vectors.length, 4);
  for (const [i, v] of vectors.entries()) assert.equal(runVector(p, { ...v, afterHandshake: 'alternate' }), 'message 3: ciphertext differs', `flynn vector ${i}`);
});

test("cacophony's XX and XXpsk3 vectors (a second implementation) check the AESGCM nonce and the psk mixing", () => {
  const all = JSON.parse(readFileSync(new URL('cacophony.txt', fixtures), 'utf8')).vectors as Record<string, any>[];
  const picked = all.filter((v) => v['protocol_name'] === 'Noise_XX_25519_AESGCM_SHA256' || v['protocol_name'] === 'Noise_XXpsk3_25519_AESGCM_SHA256');
  assert.equal(picked.length, 2);
  for (const v of picked) {
    assert.equal(v['init_prologue'], v['resp_prologue']);
    const vector: Vector = {
      pattern: v['protocol_name'].includes('psk3') ? 'XXpsk3' : 'XX',
      prologue: v['init_prologue'],
      initStatic: v['init_static'],
      respStatic: v['resp_static'],
      initEphemeral: v['init_ephemeral'],
      respEphemeral: v['resp_ephemeral'],
      psk: v['init_psks']?.[0] ?? '',
      handshakeHash: v['handshake_hash'],
      messages: v['messages'],
    };
    assert.equal(runVector(p, vector), null, v['protocol_name']);
  }
});

test("a wrong ciphertext or a wrong key fails the vector check (it can tell)", () => {
  const v = flynnFromFile()[0]!;
  const bad = { ...v, messages: v.messages.map((m, i) => (i === 1 ? { ...m, ciphertext: m.ciphertext.replace(/^./, (c) => (c === '0' ? '1' : '0')) } : m)) };
  assert.match(runVector(p, bad) ?? '', /message 1/);
  assert.notEqual(runVector(p, { ...v, psk: v.psk.replace(/^../, '00') }), null);
});

/** The computer's side of the pairing helpers, as src/core/phone/pairing.ts writes them (node:crypto's hkdfSync). */
const deskPsk = (code: string) => Buffer.from(hkdfSync('sha256', Buffer.from(code.slice(4), 'ascii'), Buffer.from(code.slice(0, 4), 'ascii'), 'ludyn-phone-psk-v1', 32));
const deskWords = (hash: Buffer) => String(Buffer.from(hkdfSync('sha256', hash, Buffer.alloc(0), 'ludyn-phone-check-v1', 8)).readBigUInt64BE(0) % 1_000_000n).padStart(6, '0');

test('the phone pairs with the computer\'s own Noise code, and both sides seal letters the other opens', () => {
  const code = 'K7QD3MXN8P2RTV9WY4ZB';
  assert.equal(hex(pairingPsk(p, code)), deskPsk(code).toString('hex'));
  const hello = utf8(JSON.stringify({ slot: 'K7QD', replyBox: 'box-phone', replyKey: 'key-phone' }));
  const prologue = pairingPrologue('box-desk', hello);
  const phoneKeys = p.generateKeyPair();
  const deskKeys = deskKeyPairOf(Buffer.from(p.random(32)));
  const phone = new HandshakeState(p, { initiator: true, prologue, psk: pairingPsk(p, code), s: phoneKeys });
  const desk = new DeskHandshake({ initiator: false, prologue: Buffer.from(prologue), psk: deskPsk(code), s: deskKeys });

  const m1 = phone.writeMessage(new Uint8Array(0));
  assert.equal(helloBody(hello, m1).length, 2 + hello.length + m1.length);
  desk.readMessage(Buffer.from(m1));
  phone.readMessage(desk.writeMessage(Buffer.alloc(0)));
  assert.equal(hex(phone.remoteStatic!), deskKeys.publicKey.toString('hex'));
  assert.deepEqual(JSON.parse(desk.readMessage(Buffer.from(phone.writeMessage(utf8(JSON.stringify({ name: 'Pixel 8' }))))).toString('utf8')), { name: 'Pixel 8' });
  assert.equal(desk.remoteStatic!.toString('hex'), hex(phoneKeys.publicKey));
  assert.equal(pairingWords(p, phone.handshakeHash), deskWords(desk.handshakeHash));

  const thread = hex(p.random(16));
  const toDesk = sealLetter(p, phone.transportKeys().send, thread, 1n, { kind: 'ask', ask: 'a1', revision: 1, method: 'GET', path: '/phone/notes' });
  assert.deepEqual(deskOpen(desk.transportKeys().receive, deskRead(Buffer.from(toDesk))), { kind: 'ask', ask: 'a1', revision: 1, method: 'GET', path: '/phone/notes' });
  const toPhone = deskSeal(desk.transportKeys().send, thread, 7n, { kind: 'answer', ask: 'a1', status: 200, body: { notes: [] } });
  assert.deepEqual(openLetter(p, phone.transportKeys().receive, readLetter(new Uint8Array(toPhone))), { kind: 'answer', ask: 'a1', status: 200, body: { notes: [] } });

  // Any byte of the head changed (here the counter) and the letter does not open.
  const changed = new Uint8Array(toPhone);
  changed[29] = changed[29]! ^ 1;
  assert.throws(() => openLetter(p, phone.transportKeys().receive, readLetter(changed)), NoiseError);
});

test('a wrong code (another psk) fails on the phone at the second message', () => {
  const prologue = pairingPrologue('box-desk', utf8('{}'));
  const phone = new HandshakeState(p, { initiator: true, prologue, psk: pairingPsk(p, 'K7QD3MXN8P2RTV9WY4ZB'), s: p.generateKeyPair() });
  const desk = new DeskHandshake({ initiator: false, prologue: Buffer.from(prologue), psk: deskPsk('K7QD3MXN8P2RTV9WY4ZC'), s: deskKeyPairOf(Buffer.from(p.random(32))) });
  desk.readMessage(Buffer.from(phone.writeMessage(new Uint8Array(0))));
  assert.throws(() => phone.readMessage(desk.writeMessage(Buffer.alloc(0))), NoiseError);
});

test('a pairing link from the camera, the mailbox page or the old QR text gives the same ticket; a link to another host does not', () => {
  const ticket: PairingTicket = { mailbox: 'https://Mail.Example/', code: 'K7QD3MXN8P2RTV9WY4ZB', desk: Buffer.alloc(32, 7).toString('base64url'), until: '2026-12-18T23:00:00.000Z' };
  const b64 = Buffer.from(JSON.stringify(ticket), 'utf8').toString('base64url');
  assert.deepEqual(readPairLink(`https://mail.example/pair#${b64}`), { ticket, host: 'mail.example' });
  assert.deepEqual(readPairLink(`https://mail.example/pair/#${b64}`)?.ticket, ticket);
  assert.deepEqual(readPairLink(`ludyn://pair?t=${b64}`), { ticket, host: null });
  assert.deepEqual(readPairLink(PAIR_QR_PREFIX + b64), { ticket, host: null });
  assert.equal(readPairLink(`https://elsewhere.example/pair#${b64}`), null, 'the link names another host than the ticket');
  assert.equal(readPairLink(`http://mail.example/pair#${b64}`), null, 'https only');
  const local = { ...ticket, mailbox: 'http://127.0.0.1:47000' };
  const localB64 = Buffer.from(JSON.stringify(local)).toString('base64url');
  assert.equal(readPairLink(`http://127.0.0.1:47000/pair#${localB64}`), null, 'a release build takes https links only');
  const test = { testMailbox: true };
  assert.deepEqual(readPairLink(`http://127.0.0.1:47000/pair#${localB64}`, test), { ticket: local, host: '127.0.0.1:47000' }, 'the test mailbox on this computer, in a debug build or a test');
  assert.equal(readPairLink(`http://127.0.0.2:47000/pair#${localB64}`, test), null, 'plain http only to 127.0.0.1');
  assert.equal(readPairLink(`https://127.0.0.1:47000/pair#${localB64}`, test), null, 'the scheme is part of the mailbox');
  assert.equal(readPairLink(`https://mail.example/pair?t=${b64}`), null, 'the ticket rides in the fragment, never sent to the mailbox');
  assert.equal(readPairLink('https://mail.example/pair#not-json'), null);
  assert.ok(sameMailbox('https://Mail.Example/', 'https://mail.example'));
  assert.ok(!sameMailbox('https://mail.example', 'https://mail.example.evil'));
  assert.ok(!sameMailbox('', ''));
});

test('a QR code is read as the computer writes it; anything else is not a pairing code', () => {
  const ticket: PairingTicket = { mailbox: 'https://mail.example', code: 'K7QD3MXN8P2RTV9WY4ZB', desk: Buffer.alloc(32, 7).toString('base64url'), until: '2026-12-18T23:00:00.000Z' };
  assert.deepEqual(readTicket(PAIR_QR_PREFIX + Buffer.from(JSON.stringify(ticket), 'utf8').toString('base64url')), ticket);
  assert.equal(readTicket('https://example.com'), null);
  assert.equal(readTicket(PAIR_QR_PREFIX + 'not-json'), null);
  for (const n of [0, 1, 2, 3, 31, 32, 33]) {
    const bytes = p.random(n);
    assert.equal(toBase64url(bytes), Buffer.from(bytes).toString('base64url'));
    assert.deepEqual(fromBase64url(Buffer.from(bytes).toString('base64url')), bytes);
  }
  assert.equal(fromUtf8(utf8('速記 ✓')), '速記 ✓');
  assert.deepEqual(fromHex('00ff10'), new Uint8Array([0, 255, 16]));
});

/** A store kept "on disk" across restarts; `failWrites` makes writing fail like a full or broken disk. */
function disk() {
  const state = { next: 1n, failWrites: false, events: [] as string[] };
  const store: CounterStore = {
    read: () => state.next,
    write: (next) => {
      if (state.failWrites) throw new Error('disk full');
      state.events.push(`write ${next}`);
      state.next = next;
    },
  };
  return { state, store };
}

/** Records the nonce of every letter sealed, and when sealing happened. */
function watching(events: string[]): { p: Primitives; nonces: string[] } {
  const nonces: string[] = [];
  return {
    nonces,
    p: {
      ...p,
      aesGcmSeal(key, nonce, ad, plaintext) {
        events.push(`seal ${BigInt('0x' + hex(nonce))}`);
        nonces.push(hex(key) + hex(nonce));
        return p.aesGcmSeal(key, nonce, ad, plaintext);
      },
    },
  };
}

test('the next counter is written before a letter is sealed: killed in between, a restart never reuses a nonce', () => {
  const { state, store } = disk();
  const { p: watched, nonces } = watching(state.events);
  const key = p.random(32);
  const thread = hex(p.random(16));

  // First run: two letters sent, a third sealed but the app is killed before it is sent.
  let counter = new SendCounter(store);
  sealNext(watched, counter, key, thread, { n: 1 });
  sealNext(watched, counter, key, thread, { n: 2 });
  sealNext(watched, counter, key, thread, { n: 3 });
  assert.deepEqual(state.events, ['write 2', 'seal 1', 'write 3', 'seal 2', 'write 4', 'seal 3']);

  // Restarts read what was written: the lost third letter's counter is skipped, never sealed again.
  for (let run = 0; run < 3; run++) {
    counter = new SendCounter(store);
    sealNext(watched, counter, key, thread, { run });
  }
  assert.equal(new Set(nonces).size, nonces.length);
  assert.equal(state.next, 7n);

  // Writing fails: nothing is sealed with that counter, and it is still unused for the next try.
  state.failWrites = true;
  const before = nonces.length;
  assert.throws(() => sealNext(watched, new SendCounter(store), key, thread, { n: 'lost' }), /disk full/);
  assert.equal(nonces.length, before);
  state.failWrites = false;
  assert.equal(sealNext(watched, new SendCounter(store), key, thread, { n: 'again' }).counter, 7n);
  assert.equal(new Set(nonces).size, nonces.length);
});
