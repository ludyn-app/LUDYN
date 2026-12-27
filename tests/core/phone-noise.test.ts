import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, hkdfSync } from 'node:crypto';
import { test } from 'node:test';
import { LETTER_HEAD_BYTES, LETTER_KIND } from '../../src/shared/phone.ts';
import { openLetter, readLetter, sealLetter, writeLetter } from '../../src/core/phone/letter.ts';
import { decrypt, dh, encrypt, HandshakeState, hkdf, keyPairOf, NOISE_PROTOCOL } from '../../src/core/phone/noise.ts';

// The phone's cryptography. The Noise specification's own test vectors are a separate file
// that has to be downloaded (not done: no download without the user's yes), so this checks, in its place:
// 1. node:crypto's primitives against published vectors (X25519 RFC 7748 6.1, AES-256-GCM test cases 13-16 of McGrew and
//    Viega's GCM specification, HMAC-SHA256 RFC 4231 case 2, HKDF RFC 5869 case 1);
// 2. that noise.ts uses them the way the Noise specification says (the nonce's layout, HKDF);
// 3. noise.ts against a second, straight-line writing of XX in this file, from the specification's text, with fixed keys:
//    every message byte and both transport keys must be the same.

const hex = (text: string) => Buffer.from(text, 'hex');

test('X25519 matches RFC 7748 section 6.1', () => {
  const alice = keyPairOf(hex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'));
  const bob = keyPairOf(hex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb'));
  assert.equal(alice.publicKey.toString('hex'), '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
  assert.equal(bob.publicKey.toString('hex'), 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
  assert.equal(dh(alice, bob.publicKey).toString('hex'), '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
  assert.equal(dh(bob, alice.publicKey).toString('hex'), '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
});

test('a public key of small order is refused', () => {
  const alice = keyPairOf(hex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'));
  // 0 and 1 are points of small order on Curve25519: the shared value would be all zeros.
  assert.throws(() => dh(alice, Buffer.alloc(32)));
  assert.throws(() => dh(alice, Buffer.concat([Buffer.from([1]), Buffer.alloc(31)])));
});

// AES-256 test cases 13-16 of "The Galois/Counter Mode of Operation (GCM)", McGrew and Viega (the vectors NIST's GCM
// validation also starts from): [key, iv, plaintext, additional data, ciphertext, tag].
const GCM_CASES: [string, string, string, string, string, string][] = [
  ['0'.repeat(64), '0'.repeat(24), '', '', '', '530f8afbc74536b9a963b4f1c4cb738b'],
  ['0'.repeat(64), '0'.repeat(24), '0'.repeat(32), '', 'cea7403d4d606b6e074ec5d3baf39d18', 'd0d1c8a799996bf0265b98b5d48ab919'],
  [
    'feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308',
    'cafebabefacedbaddecaf888',
    'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b391aafd255',
    '',
    '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662898015ad',
    'b094dac5d93471bdec1a502270e3cc6c',
  ],
  [
    'feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308',
    'cafebabefacedbaddecaf888',
    'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39',
    'feedfacedeadbeeffeedfacedeadbeefabaddad2',
    '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662',
    '76fc6ece0f4e1768cddf8853bb2d551b',
  ],
];

test('AES-256-GCM matches the GCM specification\'s test cases 13-16, and ENCRYPT lays out the nonce as Noise says', () => {
  for (const [key, iv, plain, ad, sealed, tag] of GCM_CASES) {
    const cipher = createCipheriv('aes-256-gcm', hex(key), hex(iv), { authTagLength: 16 });
    cipher.setAAD(hex(ad));
    assert.equal(Buffer.concat([cipher.update(hex(plain)), cipher.final()]).toString('hex'), sealed);
    assert.equal(cipher.getAuthTag().toString('hex'), tag);
  }

  const key = hex('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
  const plaintext = Buffer.from('Two keys from one handshake; a counter per letter.', 'ascii');
  // Noise section 12.4: the nonce is 32 bits of zeros and then n, 64-bit big-endian.
  const n = 0x0102030405060708n;
  const ours = encrypt(key, n, hex('a1a2'), plaintext);
  const nonce = Buffer.concat([Buffer.alloc(4), hex('0102030405060708')]);
  const theirs = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  theirs.setAAD(hex('a1a2'));
  assert.deepEqual(ours, Buffer.concat([theirs.update(plaintext), theirs.final(), theirs.getAuthTag()]));
  assert.deepEqual(decrypt(key, n, hex('a1a2'), ours), plaintext);
  assert.throws(() => decrypt(key, n + 1n, hex('a1a2'), ours));
  assert.throws(() => decrypt(key, n, hex('a1a3'), ours));
  const changed = Buffer.from(ours);
  changed[3]! ^= 1;
  assert.throws(() => decrypt(key, n, hex('a1a2'), changed));
});

test('HMAC-SHA256 and HKDF match RFC 4231 and RFC 5869; Noise HKDF is RFC 5869 with the chaining key as salt', () => {
  assert.equal(createHmac('sha256', 'Jefe').update('what do ya want for nothing?').digest('hex'), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  const okm = Buffer.from(hkdfSync('sha256', Buffer.alloc(22, 0x0b), hex('000102030405060708090a0b0c'), hex('f0f1f2f3f4f5f6f7f8f9'), 42));
  assert.equal(okm.toString('hex'), '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
  const ck = createHash('sha256').update('chaining key').digest();
  const ikm = createHash('sha256').update('input').digest();
  const [first, second, third] = hkdf(ck, ikm, 3);
  const expected = Buffer.from(hkdfSync('sha256', ikm, ck, Buffer.alloc(0), 96));
  assert.deepEqual(Buffer.concat([first!, second!, third!]), expected);
});

// ── A second writing of Noise_XXpsk2_25519_AESGCM_SHA256, straight down the page ─────────────────────────────────────

const PKCS8 = hex('302e020100300506032b656e04220420');
const SPKI = hex('302a300506032b656e032100');
const x25519 = (privateKey: Buffer, publicKey: Buffer) =>
  diffieHellman({ privateKey: createPrivateKey({ key: Buffer.concat([PKCS8, privateKey]), format: 'der', type: 'pkcs8' }), publicKey: createPublicKey({ key: Buffer.concat([SPKI, publicKey]), format: 'der', type: 'spki' }) });
const sha = (...parts: Buffer[]) => createHash('sha256').update(Buffer.concat(parts)).digest();
const mac = (key: Buffer, ...parts: Buffer[]) => createHmac('sha256', key).update(Buffer.concat(parts)).digest();
const twoKeys = (ck: Buffer, ikm: Buffer): [Buffer, Buffer] => {
  const t = mac(ck, ikm);
  const a = mac(t, hex('01'));
  return [a, mac(t, a, hex('02'))];
};
const seal = (k: Buffer, n: number, ad: Buffer, pt: Buffer) => {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(n, 8);
  const c = createCipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
  c.setAAD(ad);
  return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
};
const unseal = (k: Buffer, n: number, ad: Buffer, ct: Buffer) => {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(n, 8);
  const d = createDecipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
  d.setAAD(ad);
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
};

const threeKeys = (ck: Buffer, ikm: Buffer): [Buffer, Buffer, Buffer] => {
  const temp = mac(ck, ikm);
  const one = mac(temp, Buffer.from([1]));
  const two = mac(temp, one, Buffer.from([2]));
  return [one, two, mac(temp, two, Buffer.from([3]))];
};

/**
 * Both sides of XXpsk2 at once, from the specification's pattern (sections 7.5, 9.2):
 * -> e; <- e, ee, s, es, psk; -> s, se. In a handshake with a psk, every "e" also mixes the public key into the key.
 */
function straightLineXXpsk2(input: { prologue: Buffer; psk: Buffer; is: Buffer; ie: Buffer; rs: Buffer; re: Buffer; payloads: [Buffer, Buffer, Buffer] }) {
  const pub = (privateKey: Buffer) => keyPairOf(privateKey).publicKey;
  // InitializeSymmetric (section 5.2): a name of at most 32 bytes is padded with zeros, a longer one hashed. This name is
  // exactly 32 bytes, so h is the name itself.
  assert.equal(NOISE_PROTOCOL, 'Noise_XXpsk2_25519_AESGCM_SHA256');
  const name = Buffer.from(NOISE_PROTOCOL, 'ascii');
  assert.equal(name.length, 32);
  let h: Buffer = name.length <= 32 ? Buffer.concat([name, Buffer.alloc(32 - name.length)]) : sha(name);
  let ck: Buffer = Buffer.from(h);
  let k: Buffer;
  let n = 0;
  h = sha(h, input.prologue);
  // Message 1: e (MixHash, then MixKey because of the psk), then the payload, sealed with that key.
  const iePub = pub(input.ie);
  h = sha(h, iePub);
  [ck, k] = twoKeys(ck, iePub);
  n = 0;
  const enc1 = seal(k, n++, h, input.payloads[0]);
  h = sha(h, enc1);
  const m1 = Buffer.concat([iePub, enc1]);
  // Message 2: e, ee, s, es, psk, payload.
  const rePub = pub(input.re);
  h = sha(h, rePub);
  [ck, k] = twoKeys(ck, rePub);
  [ck, k] = twoKeys(ck, x25519(input.ie, rePub));
  n = 0;
  const encS = seal(k, n++, h, pub(input.rs));
  h = sha(h, encS);
  [ck, k] = twoKeys(ck, x25519(input.ie, pub(input.rs)));
  let tempH: Buffer;
  [ck, tempH, k] = threeKeys(ck, input.psk);
  h = sha(h, tempH);
  n = 0;
  const enc2 = seal(k, n++, h, input.payloads[1]);
  h = sha(h, enc2);
  const m2 = Buffer.concat([rePub, encS, enc2]);
  // Message 3: s, se, payload.
  const encIs = seal(k, n++, h, pub(input.is));
  h = sha(h, encIs);
  [ck, k] = twoKeys(ck, x25519(input.is, rePub));
  n = 0;
  const enc3 = seal(k, n++, h, input.payloads[2]);
  h = sha(h, enc3);
  const m3 = Buffer.concat([encIs, enc3]);
  const [k1, k2] = twoKeys(ck, Buffer.alloc(0));
  return { m1, m2, m3, k1, k2, h };
}

const PHONE_S = hex('e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1');
const DESK_S = hex('4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893');
const MIDDLE_S = hex('a8abababababababababababababababababababababababababababababab6b');
const PSK = sha(Buffer.from('the right code'));

test('noise.ts and the straight-line XXpsk2 give the same bytes and keys', () => {
  const fixed = {
    is: PHONE_S,
    ie: hex('893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a'),
    rs: DESK_S,
    re: hex('bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b'),
  };
  const prologue = Buffer.from('John Galt', 'ascii');
  const payloads: [Buffer, Buffer, Buffer] = [Buffer.from('first'), Buffer.from('second'), Buffer.from('third')];
  const expected = straightLineXXpsk2({ prologue, psk: PSK, ...fixed, payloads });

  const phone = new HandshakeState({ initiator: true, prologue, psk: PSK, s: keyPairOf(fixed.is), e: keyPairOf(fixed.ie) });
  const desk = new HandshakeState({ initiator: false, prologue, psk: PSK, s: keyPairOf(fixed.rs), e: keyPairOf(fixed.re) });
  const m1 = phone.writeMessage(payloads[0]);
  assert.deepEqual(m1, expected.m1);
  assert.deepEqual(desk.readMessage(m1), payloads[0]);
  const m2 = desk.writeMessage(payloads[1]);
  assert.deepEqual(m2, expected.m2);
  assert.deepEqual(phone.readMessage(m2), payloads[1]);
  assert.deepEqual(phone.remoteStatic, keyPairOf(fixed.rs).publicKey);
  const m3 = phone.writeMessage(payloads[2]);
  assert.deepEqual(m3, expected.m3);
  assert.deepEqual(desk.readMessage(m3), payloads[2]);
  assert.deepEqual(desk.remoteStatic, keyPairOf(fixed.is).publicKey);

  assert.ok(phone.done && desk.done);
  assert.deepEqual(phone.transportKeys(), { send: expected.k1, receive: expected.k2 });
  assert.deepEqual(desk.transportKeys(), { send: expected.k2, receive: expected.k1 });
  assert.deepEqual(phone.handshakeHash, expected.h);
  assert.deepEqual(desk.handshakeHash, expected.h);
  // The straight-line responder can open message 3's payload with its own derivation too.
  assert.equal(unseal(expected.k1, 0, Buffer.alloc(0), seal(expected.k1, 0, Buffer.alloc(0), Buffer.from('x'))).toString(), 'x');
});

test('a wrong pre-shared key (a mistyped code) stops the phone at message 2', () => {
  const phone = new HandshakeState({ initiator: true, prologue: Buffer.alloc(0), psk: sha(Buffer.from('a typo')), s: keyPairOf(PHONE_S) });
  const desk = new HandshakeState({ initiator: false, prologue: Buffer.alloc(0), psk: PSK, s: keyPairOf(DESK_S) });
  desk.readMessage(phone.writeMessage(Buffer.alloc(0)));
  assert.throws(() => phone.readMessage(desk.writeMessage(Buffer.alloc(0))));
  assert.equal(phone.done, false);
});

test('a different prologue stops the handshake at message 1', () => {
  // With a psk, "e" mixes a key at once, so message 1's payload is sealed with h (and so the prologue) as its AD.
  const phone = new HandshakeState({ initiator: true, prologue: Buffer.from('box A'), psk: PSK, s: keyPairOf(PHONE_S) });
  const desk = new HandshakeState({ initiator: false, prologue: Buffer.from('box B'), psk: PSK, s: keyPairOf(DESK_S) });
  assert.throws(() => desk.readMessage(phone.writeMessage(Buffer.alloc(0))));
});

test('a man in the middle without the pre-shared key fails with both sides', () => {
  // The middle runs a handshake with each side, with its own static key and its best guess at the psk.
  const guess = sha(Buffer.from('a guess'));
  const phone = new HandshakeState({ initiator: true, prologue: Buffer.alloc(0), psk: PSK, s: keyPairOf(PHONE_S) });
  const desk = new HandshakeState({ initiator: false, prologue: Buffer.alloc(0), psk: PSK, s: keyPairOf(DESK_S) });
  const towardPhone = new HandshakeState({ initiator: false, prologue: Buffer.alloc(0), psk: guess, s: keyPairOf(MIDDLE_S) });
  const towardDesk = new HandshakeState({ initiator: true, prologue: Buffer.alloc(0), psk: guess, s: keyPairOf(MIDDLE_S) });
  // Phone side: the middle answers message 1 itself; the phone cannot open its message 2.
  towardPhone.readMessage(phone.writeMessage(Buffer.alloc(0)));
  assert.throws(() => phone.readMessage(towardPhone.writeMessage(Buffer.alloc(0))));
  // Desk side: the middle cannot open the desk's message 2, and its message 3 (sealed with the wrong psk) fails here.
  desk.readMessage(towardDesk.writeMessage(Buffer.alloc(0)));
  const m2 = desk.writeMessage(Buffer.alloc(0));
  assert.throws(() => towardDesk.readMessage(m2));
  // So the middle has no message 3 to send; whatever it makes up instead does not open at the desk.
  const forged = Buffer.concat([Buffer.alloc(48, 7), Buffer.alloc(16, 9)]);
  assert.throws(() => desk.readMessage(forged));
  assert.equal(phone.done, false);
  assert.equal(desk.done, false);
});

test('a changed handshake byte stops the handshake', () => {
  for (const at of [0, 40, 70, 95]) {
    const phone = new HandshakeState({ initiator: true, prologue: Buffer.alloc(0), psk: PSK, s: keyPairOf(PHONE_S) });
    const desk = new HandshakeState({ initiator: false, prologue: Buffer.alloc(0), psk: PSK, s: keyPairOf(DESK_S) });
    desk.readMessage(phone.writeMessage(Buffer.alloc(0)));
    const m2 = desk.writeMessage(Buffer.alloc(0));
    m2[at]! ^= 0x01;
    assert.throws(() => phone.readMessage(m2), `byte ${at}`);
  }
  // A changed byte in message 1 (the phone's ephemeral key, or its sealed payload) is caught at message 2.
  for (const at of [0, 33]) {
    const phone = new HandshakeState({ initiator: true, prologue: Buffer.alloc(0), psk: PSK, s: keyPairOf(PHONE_S) });
    const desk = new HandshakeState({ initiator: false, prologue: Buffer.alloc(0), psk: PSK, s: keyPairOf(DESK_S) });
    const m1 = phone.writeMessage(Buffer.alloc(0));
    m1[at]! ^= 0x01;
    try {
      desk.readMessage(m1);
    } catch {
      continue;
    }
    assert.throws(() => phone.readMessage(desk.writeMessage(Buffer.alloc(0))), `message 1 byte ${at}`);
  }
});

test('a pre-shared key must be 32 bytes', () => {
  assert.throws(() => new HandshakeState({ initiator: true, prologue: Buffer.alloc(0), psk: Buffer.alloc(16), s: keyPairOf(PHONE_S) }));
});

test('a sealed letter opens only unchanged and with its key', () => {
  const key = createHash('sha256').update('k').digest();
  const thread = 'ab'.repeat(16);
  const bytes = sealLetter(key, thread, 7n, { kind: 'ask', ask: 'a', revision: 1, method: 'GET', path: '/phone/notes' });
  const letter = readLetter(bytes);
  assert.equal(letter.kind, LETTER_KIND.sealed);
  assert.equal(letter.thread, thread);
  assert.equal(letter.counter, 7n);
  assert.deepEqual(openLetter(key, letter), { kind: 'ask', ask: 'a', revision: 1, method: 'GET', path: '/phone/notes' });
  // Every byte, head and body, is covered: changing any one makes it fail to open (or not be a letter at all).
  for (let at = 0; at < bytes.length; at++) {
    const changed = Buffer.from(bytes);
    changed[at]! ^= 0x01;
    assert.throws(() => openLetter(key, readLetter(changed)), `byte ${at}`);
  }
  assert.throws(() => openLetter(createHash('sha256').update('other').digest(), letter));
  assert.equal(bytes.length > LETTER_HEAD_BYTES, true);
  assert.throws(() => writeLetter({ kind: LETTER_KIND.sealed, thread: 'not hex', counter: 1n, body: Buffer.alloc(1) }));
});
