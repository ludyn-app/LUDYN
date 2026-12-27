// The Noise Protocol Framework, revision 34 (noiseprotocol.org/noise.html, public domain), the phone's own copy
//: written from the specification like the computer's src/core/phone/noise.ts, on
// Uint8Array, with the primitives handed in. On the phone they come from Android's JCA through the local module
// (modules/ludyn-android); in the tests from node:crypto. The two copies check each other (mobile/tests/link.test.ts).
//
// LUDYN uses one protocol, Noise_XXpsk2_25519_AESGCM_SHA256. XX and XXpsk3 are here only so the public test vectors of
// a second implementation (cacophony) can check the AESGCM nonce and how a psk is mixed in.
// Section numbers in the comments are the specification's.

import { concat } from './bytes.ts';

export interface KeyPair {
  /** The 32 raw bytes of the X25519 private key. */
  privateKey: Uint8Array;
  /** The 32 raw bytes of the X25519 public key. */
  publicKey: Uint8Array;
}

/** What the protocol needs from the platform (section 4: DH functions, cipher functions, hash functions). */
export interface Primitives {
  generateKeyPair(): KeyPair;
  /** The public key of a known private key (the test vectors give private keys only). */
  publicKeyOf(privateKey: Uint8Array): KeyPair['publicKey'];
  /** X25519; all zeros is refused by the caller. */
  x25519(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array;
  sha256(data: Uint8Array): Uint8Array;
  hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array;
  /** AES-256-GCM, 12-byte nonce, 16-byte tag after the ciphertext. */
  aesGcmSeal(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, plaintext: Uint8Array): Uint8Array;
  /** Null when the tag does not match. */
  aesGcmOpen(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, sealed: Uint8Array): Uint8Array | null;
  random(length: number): Uint8Array;
}

export const NOISE_PROTOCOL = 'Noise_XXpsk2_25519_AESGCM_SHA256';
const DHLEN = 32;
const HASHLEN = 32;
const TAGLEN = 16;
export const PSKLEN = 32;
/** 2^64 - 1 is reserved (section 5.1). */
const MAX_NONCE = 2n ** 64n - 2n;

export class NoiseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoiseError';
  }
}

/** DH(key_pair, public_key) (section 4.1); a public key of small order (all-zero result) stops the handshake (12.1). */
export function dh(p: Primitives, pair: KeyPair, publicKey: Uint8Array): Uint8Array {
  if (publicKey.length !== DHLEN) throw new NoiseError('A public key must be 32 bytes.');
  const shared = p.x25519(pair.privateKey, publicKey);
  if (shared.every((byte) => byte === 0)) throw new NoiseError('The other side sent a public key of small order.');
  return shared;
}

/** The AESGCM nonce (section 12.4): 32 bits of zeros, then n as a 64-bit big-endian number. */
export function gcmNonce(n: bigint): Uint8Array {
  const nonce = new Uint8Array(12);
  for (let i = 11; i >= 4; i--) {
    nonce[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return nonce;
}

export function encrypt(p: Primitives, key: Uint8Array, n: bigint, ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
  if (n < 0n || n > MAX_NONCE) throw new NoiseError('This key has been used for as many messages as it may.');
  return p.aesGcmSeal(key, gcmNonce(n), ad, plaintext);
}

export function decrypt(p: Primitives, key: Uint8Array, n: bigint, ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  if (ciphertext.length < TAGLEN) throw new NoiseError('A sealed message is shorter than its tag.');
  if (n < 0n || n > MAX_NONCE) throw new NoiseError('This key has been used for as many messages as it may.');
  const opened = p.aesGcmOpen(key, gcmNonce(n), ad, ciphertext);
  if (opened === null) throw new NoiseError('A sealed message did not open: it was changed, or sealed with another key.');
  return opened;
}

/** HKDF(chaining_key, input_key_material, num_outputs) (section 4.3), with HMAC-SHA256. */
export function hkdf(p: Primitives, chainingKey: Uint8Array, inputKeyMaterial: Uint8Array, outputs: 2 | 3): Uint8Array[] {
  const tempKey = p.hmacSha256(chainingKey, inputKeyMaterial);
  const first = p.hmacSha256(tempKey, new Uint8Array([0x01]));
  const second = p.hmacSha256(tempKey, concat(first, new Uint8Array([0x02])));
  if (outputs === 2) return [first, second];
  return [first, second, p.hmacSha256(tempKey, concat(second, new Uint8Array([0x03])))];
}

/** Section 5.1. */
export class CipherState {
  readonly #p: Primitives;
  #k: Uint8Array | null = null;
  #n = 0n;

  constructor(p: Primitives, key: Uint8Array | null = null) {
    this.#p = p;
    this.#k = key;
  }

  initializeKey(key: Uint8Array | null): void {
    this.#k = key;
    this.#n = 0n;
  }

  hasKey(): boolean {
    return this.#k !== null;
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (this.#k === null) return plaintext;
    const sealed = encrypt(this.#p, this.#k, this.#n, ad, plaintext);
    this.#n++;
    return sealed;
  }

  /** On failure n is not advanced (section 5.1). */
  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (this.#k === null) return ciphertext;
    const opened = decrypt(this.#p, this.#k, this.#n, ad, ciphertext);
    this.#n++;
    return opened;
  }
}

/** Section 5.2. */
class SymmetricState {
  readonly #p: Primitives;
  readonly cipher: CipherState;
  #ck: Uint8Array;
  #h: Uint8Array;

  constructor(p: Primitives, protocolName: string) {
    this.#p = p;
    this.cipher = new CipherState(p);
    const name = new Uint8Array([...protocolName].map((char) => char.charCodeAt(0)));
    this.#h = name.length <= HASHLEN ? concat(name, new Uint8Array(HASHLEN - name.length)) : p.sha256(name);
    this.#ck = this.#h.slice();
  }

  get handshakeHash(): Uint8Array {
    return this.#h.slice();
  }

  mixKey(inputKeyMaterial: Uint8Array): void {
    const [ck, tempK] = hkdf(this.#p, this.#ck, inputKeyMaterial, 2);
    this.#ck = ck!;
    this.cipher.initializeKey(tempK!);
  }

  /** MixKeyAndHash (section 5.2), for the "psk" token. */
  mixKeyAndHash(inputKeyMaterial: Uint8Array): void {
    const [ck, tempH, tempK] = hkdf(this.#p, this.#ck, inputKeyMaterial, 3);
    this.#ck = ck!;
    this.mixHash(tempH!);
    this.cipher.initializeKey(tempK!);
  }

  mixHash(data: Uint8Array): void {
    this.#h = this.#p.sha256(concat(this.#h, data));
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const ciphertext = this.cipher.encryptWithAd(this.#h, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    const plaintext = this.cipher.decryptWithAd(this.#h, ciphertext);
    this.mixHash(ciphertext);
    return plaintext;
  }

  split(): [Uint8Array, Uint8Array] {
    const [first, second] = hkdf(this.#p, this.#ck, new Uint8Array(0), 2);
    return [first!, second!];
  }
}

type Token = 'e' | 's' | 'ee' | 'es' | 'se' | 'ss' | 'psk';

/** Sections 7.5 and 9.2. LUDYN pairs with XXpsk2; the other two are for the test vectors only. */
export const PATTERNS = {
  XXpsk2: [['e'], ['e', 'ee', 's', 'es', 'psk'], ['s', 'se']],
  XX: [['e'], ['e', 'ee', 's', 'es'], ['s', 'se']],
  XXpsk3: [['e'], ['e', 'ee', 's', 'es'], ['s', 'se', 'psk']],
} as const satisfies Record<string, readonly (readonly Token[])[]>;
export type PatternName = keyof typeof PATTERNS;

export interface HandshakeOptions {
  initiator: boolean;
  prologue: Uint8Array;
  s: KeyPair;
  /** 32 bytes; required by the psk patterns. */
  psk?: Uint8Array;
  /** Tests only: a fixed ephemeral key pair. */
  e?: KeyPair;
  /** Tests only: another pattern than XXpsk2. */
  pattern?: PatternName;
}

/** Section 5.3. */
export class HandshakeState {
  readonly #p: Primitives;
  readonly #pattern: readonly (readonly Token[])[];
  readonly #symmetric: SymmetricState;
  readonly #initiator: boolean;
  readonly #s: KeyPair;
  readonly #psk: Uint8Array | null;
  readonly #withPsk: boolean;
  #e: KeyPair | null;
  #rs: Uint8Array | null = null;
  #re: Uint8Array | null = null;
  #step = 0;
  #done: { keys: [Uint8Array, Uint8Array]; hash: Uint8Array } | null = null;

  constructor(p: Primitives, options: HandshakeOptions) {
    const name = options.pattern ?? 'XXpsk2';
    this.#p = p;
    this.#pattern = PATTERNS[name];
    this.#symmetric = new SymmetricState(p, `Noise_${name}_25519_AESGCM_SHA256`);
    this.#initiator = options.initiator;
    this.#s = options.s;
    this.#withPsk = this.#pattern.some((message) => message.includes('psk'));
    if (this.#withPsk && options.psk?.length !== PSKLEN) throw new NoiseError('A pre-shared key must be 32 bytes.');
    this.#psk = options.psk ? options.psk.slice() : null;
    this.#e = options.e ?? null;
    this.#symmetric.mixHash(options.prologue);
  }

  get myTurn(): boolean {
    return (this.#step % 2 === 0) === this.#initiator;
  }

  get done(): boolean {
    return this.#done !== null;
  }

  get remoteStatic(): Uint8Array | null {
    return this.#rs;
  }

  get handshakeHash(): Uint8Array {
    if (!this.#done) throw new NoiseError('The handshake is not finished.');
    return this.#done.hash;
  }

  /** [sending, receiving] for this side once the handshake is done (Split(): the first key is the initiator's). */
  transportKeys(): { send: Uint8Array; receive: Uint8Array } {
    if (!this.#done) throw new NoiseError('The handshake is not finished.');
    const [first, second] = this.#done.keys;
    return this.#initiator ? { send: first, receive: second } : { send: second, receive: first };
  }

  writeMessage(payload: Uint8Array): Uint8Array {
    if (this.#done || !this.myTurn) throw new NoiseError("It is not this side's turn to write.");
    const parts: Uint8Array[] = [];
    for (const token of this.#pattern[this.#step]!) {
      if (token === 'e') {
        this.#e ??= this.#p.generateKeyPair();
        parts.push(this.#e.publicKey);
        this.#symmetric.mixHash(this.#e.publicKey);
        // Section 9.2: with a psk, "e" also calls MixKey(e.public_key).
        if (this.#withPsk) this.#symmetric.mixKey(this.#e.publicKey);
      } else if (token === 's') {
        parts.push(this.#symmetric.encryptAndHash(this.#s.publicKey));
      } else if (token === 'psk') {
        this.#symmetric.mixKeyAndHash(this.#psk!);
      } else {
        this.#mixDh(token);
      }
    }
    parts.push(this.#symmetric.encryptAndHash(payload));
    this.#advance();
    return concat(...parts);
  }

  readMessage(message: Uint8Array): Uint8Array {
    if (this.#done || this.myTurn) throw new NoiseError("It is not this side's turn to read.");
    let at = 0;
    const take = (length: number): Uint8Array => {
      if (message.length - at < length) throw new NoiseError('A handshake message is too short.');
      const part = message.slice(at, at + length);
      at += length;
      return part;
    };
    for (const token of this.#pattern[this.#step]!) {
      if (token === 'e') {
        this.#re = take(DHLEN);
        this.#symmetric.mixHash(this.#re);
        if (this.#withPsk) this.#symmetric.mixKey(this.#re);
      } else if (token === 's') {
        this.#rs = this.#symmetric.decryptAndHash(take(this.#symmetric.cipher.hasKey() ? DHLEN + TAGLEN : DHLEN));
      } else if (token === 'psk') {
        this.#symmetric.mixKeyAndHash(this.#psk!);
      } else {
        this.#mixDh(token);
      }
    }
    const payload = this.#symmetric.decryptAndHash(message.slice(at));
    this.#advance();
    return payload;
  }

  #mixDh(token: Exclude<Token, 'e' | 's' | 'psk'>): void {
    const need = <T>(key: T | null, what: string): T => {
      if (key === null) throw new NoiseError(`The handshake has no ${what} yet.`);
      return key;
    };
    const e = () => need(this.#e, 'ephemeral key');
    const re = () => need(this.#re, 'remote ephemeral key');
    const rs = () => need(this.#rs, 'remote static key');
    const p = this.#p;
    // Section 5.3: "es" is DH(e, rs) for the initiator and DH(s, re) for the responder; "se" the other way round.
    if (token === 'ee') this.#symmetric.mixKey(dh(p, e(), re()));
    else if (token === 'ss') this.#symmetric.mixKey(dh(p, this.#s, rs()));
    else if (token === 'es') this.#symmetric.mixKey(this.#initiator ? dh(p, e(), rs()) : dh(p, this.#s, re()));
    else this.#symmetric.mixKey(this.#initiator ? dh(p, this.#s, re()) : dh(p, e(), rs()));
  }

  #advance(): void {
    this.#step++;
    if (this.#step === this.#pattern.length) {
      this.#done = { keys: this.#symmetric.split(), hash: this.#symmetric.handshakeHash };
      // Section 5.3: the ephemeral private key and the psk are not needed any more.
      this.#e?.privateKey.fill(0);
      this.#psk?.fill(0);
    }
  }
}
