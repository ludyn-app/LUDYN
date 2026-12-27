import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto';

// The Noise Protocol Framework, revision 34 (noiseprotocol.org/noise.html, public domain), written here from the
// specification with node:crypto only. One protocol: Noise_XXpsk2_25519_AESGCM_SHA256 (AESGCM, not ChaChaPoly, because
// Electron's BoringSSL has no chacha20-poly1305): the XX pattern (section 7.5) with the "psk2" modifier (section 9): the secret part of the one-time pairing code is mixed
// in at the end of the second message, so a mailbox in the middle that does not know it fails on both sides.
// Section numbers in the comments are the specification's.
//
// LUDYN uses it once per phone, when the phone is paired: the three handshake messages travel through the mailbox,
// and Split() gives the two keys the phone and this computer then seal their letters with (src/core/phone/letter.ts).
// The specification's own names (CipherState, SymmetricState, HandshakeState, MixKey…) are kept so the code can be
// read side by side with it.

export const NOISE_PROTOCOL = 'Noise_XXpsk2_25519_AESGCM_SHA256';
/** AES-256 in GCM (section 12.4): in node:crypto under plain Node and in Electron's BoringSSL alike. */
const CIPHER = 'aes-256-gcm';
const DHLEN = 32;
const HASHLEN = 32;
const TAGLEN = 16;
/** A pre-shared key is 32 bytes (section 9.1). */
export const PSKLEN = 32;
/** 2^64 - 1 is reserved (section 5.1); a key is never used that far. */
const MAX_NONCE = 2n ** 64n - 2n;

export interface KeyPair {
  /** The 32 raw bytes of the X25519 private key. */
  privateKey: Buffer;
  /** The 32 raw bytes of the X25519 public key. */
  publicKey: Buffer;
}

const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');

const privateKeyObject = (raw: Buffer): KeyObject => createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: 'der', type: 'pkcs8' });
const publicKeyObject = (raw: Buffer): KeyObject => createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki' });

/** GENERATE_KEYPAIR() (section 4.1). */
export function generateKeyPair(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  return {
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(PKCS8_X25519.length),
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(SPKI_X25519.length),
  };
}

/** The key pair of a known private key (tests use fixed ones). */
export function keyPairOf(privateKey: Buffer): KeyPair {
  const publicKey = createPublicKey(privateKeyObject(privateKey)).export({ format: 'der', type: 'spki' }).subarray(SPKI_X25519.length);
  return { privateKey: Buffer.from(privateKey), publicKey };
}

/**
 * DH(key_pair, public_key) (section 4.1). A public key of small order gives all zeros, which OpenSSL refuses; either way
 * the handshake stops here (section 12.1 lets an implementation reject such a key).
 */
export function dh(pair: KeyPair, publicKey: Buffer): Buffer {
  if (publicKey.length !== DHLEN) throw new NoiseError('A public key must be 32 bytes.');
  const shared = diffieHellman({ privateKey: privateKeyObject(pair.privateKey), publicKey: publicKeyObject(publicKey) });
  if (shared.every((byte) => byte === 0)) throw new NoiseError('The other side sent a public key of small order.');
  return shared;
}

export class NoiseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoiseError';
  }
}

/** The AESGCM nonce (section 12.4): 32 bits of zeros, then n as a 64-bit big-endian number. */
export function gcmNonce(n: bigint): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(n, 4);
  return nonce;
}

/** ENCRYPT(k, n, ad, plaintext) (section 4.2): the ciphertext followed by the 16-byte tag. */
export function encrypt(key: Buffer, n: bigint, ad: Buffer, plaintext: Buffer): Buffer {
  if (n > MAX_NONCE) throw new NoiseError('This key has been used for as many messages as it may.');
  const cipher = createCipheriv(CIPHER, key, gcmNonce(n), { authTagLength: TAGLEN });
  cipher.setAAD(ad);
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

/** DECRYPT(k, n, ad, ciphertext) (section 4.2): throws when the tag does not match. */
export function decrypt(key: Buffer, n: bigint, ad: Buffer, ciphertext: Buffer): Buffer {
  if (ciphertext.length < TAGLEN) throw new NoiseError('A sealed message is shorter than its tag.');
  if (n > MAX_NONCE) throw new NoiseError('This key has been used for as many messages as it may.');
  const decipher = createDecipheriv(CIPHER, key, gcmNonce(n), { authTagLength: TAGLEN });
  decipher.setAAD(ad);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - TAGLEN));
  try {
    return Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - TAGLEN)), decipher.final()]);
  } catch {
    throw new NoiseError('A sealed message did not open: it was changed, or sealed with another key.');
  }
}

const hash = (data: Buffer): Buffer => createHash('sha256').update(data).digest();
const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest();

/** HKDF(chaining_key, input_key_material, num_outputs) (section 4.3), with HMAC-SHA256. */
export function hkdf(chainingKey: Buffer, inputKeyMaterial: Buffer, outputs: 2 | 3): Buffer[] {
  const tempKey = hmac(chainingKey, inputKeyMaterial);
  const first = hmac(tempKey, Buffer.from([0x01]));
  const second = hmac(tempKey, Buffer.concat([first, Buffer.from([0x02])]));
  if (outputs === 2) return [first, second];
  return [first, second, hmac(tempKey, Buffer.concat([second, Buffer.from([0x03])]))];
}

/** Section 5.1. */
export class CipherState {
  #k: Buffer | null = null;
  #n = 0n;

  initializeKey(key: Buffer | null): void {
    this.#k = key;
    this.#n = 0n;
  }

  hasKey(): boolean {
    return this.#k !== null;
  }

  encryptWithAd(ad: Buffer, plaintext: Buffer): Buffer {
    if (this.#k === null) return plaintext;
    const sealed = encrypt(this.#k, this.#n, ad, plaintext);
    this.#n++;
    return sealed;
  }

  /** On failure n is not advanced (section 5.1). */
  decryptWithAd(ad: Buffer, ciphertext: Buffer): Buffer {
    if (this.#k === null) return ciphertext;
    const opened = decrypt(this.#k, this.#n, ad, ciphertext);
    this.#n++;
    return opened;
  }
}

/** Section 5.2. */
export class SymmetricState {
  readonly cipher = new CipherState();
  #ck: Buffer;
  #h: Buffer;

  constructor(protocolName: string) {
    const name = Buffer.from(protocolName, 'ascii');
    this.#h = name.length <= HASHLEN ? Buffer.concat([name, Buffer.alloc(HASHLEN - name.length)]) : hash(name);
    this.#ck = Buffer.from(this.#h);
  }

  get handshakeHash(): Buffer {
    return Buffer.from(this.#h);
  }

  mixKey(inputKeyMaterial: Buffer): void {
    const [ck, tempK] = hkdf(this.#ck, inputKeyMaterial, 2);
    this.#ck = ck!;
    this.cipher.initializeKey(tempK!);
  }

  /** MixKeyAndHash(input_key_material) (section 5.2), for the "psk" token. */
  mixKeyAndHash(inputKeyMaterial: Buffer): void {
    const [ck, tempH, tempK] = hkdf(this.#ck, inputKeyMaterial, 3);
    this.#ck = ck!;
    this.mixHash(tempH!);
    this.cipher.initializeKey(tempK!);
  }

  mixHash(data: Buffer): void {
    this.#h = hash(Buffer.concat([this.#h, data]));
  }

  encryptAndHash(plaintext: Buffer): Buffer {
    const ciphertext = this.cipher.encryptWithAd(this.#h, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext: Buffer): Buffer {
    const plaintext = this.cipher.decryptWithAd(this.#h, ciphertext);
    this.mixHash(ciphertext);
    return plaintext;
  }

  /** The two transport keys: the first for initiator → responder, the second for the other way. */
  split(): [Buffer, Buffer] {
    const [first, second] = hkdf(this.#ck, Buffer.alloc(0), 2);
    return [first!, second!];
  }
}

type Token = 'e' | 's' | 'ee' | 'es' | 'se' | 'ss' | 'psk';
/** XXpsk2 (sections 7.5 and 9.2): XX, with "psk" at the end of the second message. No pre-messages. */
const XXPSK2: readonly (readonly Token[])[] = [['e'], ['e', 'ee', 's', 'es', 'psk'], ['s', 'se']];

export interface HandshakeOptions {
  initiator: boolean;
  prologue: Buffer;
  /** This side's static key pair. */
  s: KeyPair;
  /** The pre-shared key, 32 bytes: both sides must hold the same one. */
  psk: Buffer;
  /** Tests only: a fixed ephemeral key pair instead of a fresh one. */
  e?: KeyPair;
}

/** Section 5.3, for XXpsk2 only. */
export class HandshakeState {
  readonly #symmetric = new SymmetricState(NOISE_PROTOCOL);
  readonly #initiator: boolean;
  readonly #s: KeyPair;
  readonly #psk: Buffer;
  #e: KeyPair | null;
  #rs: Buffer | null = null;
  #re: Buffer | null = null;
  #step = 0;
  #done: { keys: [Buffer, Buffer]; hash: Buffer } | null = null;

  constructor(options: HandshakeOptions) {
    this.#initiator = options.initiator;
    this.#s = options.s;
    if (options.psk.length !== PSKLEN) throw new NoiseError('A pre-shared key must be 32 bytes.');
    this.#psk = Buffer.from(options.psk);
    this.#e = options.e ?? null;
    this.#symmetric.mixHash(options.prologue);
  }

  /** Whose turn it is: true when this side writes the next message. */
  get myTurn(): boolean {
    return (this.#step % 2 === 0) === this.#initiator;
  }

  get done(): boolean {
    return this.#done !== null;
  }

  /** The other side's static public key, once its "s" token has been read. */
  get remoteStatic(): Buffer | null {
    return this.#rs;
  }

  /** The handshake hash h (section 11.2), for channel binding; only after the last message. */
  get handshakeHash(): Buffer {
    if (!this.#done) throw new NoiseError('The handshake is not finished.');
    return this.#done.hash;
  }

  /**
   * The transport keys after the last message: [sending, receiving] for this side (Split(), section 5.2: the first key is
   * the initiator's for sending).
   */
  transportKeys(): { send: Buffer; receive: Buffer } {
    if (!this.#done) throw new NoiseError('The handshake is not finished.');
    const [first, second] = this.#done.keys;
    return this.#initiator ? { send: first, receive: second } : { send: second, receive: first };
  }

  writeMessage(payload: Buffer): Buffer {
    if (this.#done || !this.myTurn) throw new NoiseError('It is not this side\'s turn to write.');
    const parts: Buffer[] = [];
    for (const token of XXPSK2[this.#step]!) {
      if (token === 'e') {
        this.#e ??= generateKeyPair();
        parts.push(this.#e.publicKey);
        this.#symmetric.mixHash(this.#e.publicKey);
        // Section 9.2: in a handshake with a psk, "e" also calls MixKey(e.public_key).
        this.#symmetric.mixKey(this.#e.publicKey);
      } else if (token === 's') {
        parts.push(this.#symmetric.encryptAndHash(this.#s.publicKey));
      } else if (token === 'psk') {
        this.#symmetric.mixKeyAndHash(this.#psk);
      } else {
        this.#mixDh(token);
      }
    }
    parts.push(this.#symmetric.encryptAndHash(payload));
    this.#advance();
    return Buffer.concat(parts);
  }

  readMessage(message: Buffer): Buffer {
    if (this.#done || this.myTurn) throw new NoiseError('It is not this side\'s turn to read.');
    let at = 0;
    const take = (length: number): Buffer => {
      if (message.length - at < length) throw new NoiseError('A handshake message is too short.');
      const part = message.subarray(at, at + length);
      at += length;
      return part;
    };
    for (const token of XXPSK2[this.#step]!) {
      if (token === 'e') {
        this.#re = Buffer.from(take(DHLEN));
        this.#symmetric.mixHash(this.#re);
        this.#symmetric.mixKey(this.#re);
      } else if (token === 's') {
        const sealed = take(this.#symmetric.cipher.hasKey() ? DHLEN + TAGLEN : DHLEN);
        this.#rs = this.#symmetric.decryptAndHash(Buffer.from(sealed));
      } else if (token === 'psk') {
        this.#symmetric.mixKeyAndHash(this.#psk);
      } else {
        this.#mixDh(token);
      }
    }
    const payload = this.#symmetric.decryptAndHash(Buffer.from(message.subarray(at)));
    this.#advance();
    return payload;
  }

  #mixDh(token: Exclude<Token, 'e' | 's' | 'psk'>): void {
    const need = (key: KeyPair | Buffer | null, what: string) => {
      if (key === null) throw new NoiseError(`The handshake has no ${what} yet.`);
      return key;
    };
    const e = () => need(this.#e, 'ephemeral key') as KeyPair;
    const re = () => need(this.#re, 'remote ephemeral key') as Buffer;
    const rs = () => need(this.#rs, 'remote static key') as Buffer;
    // Section 5.3: "es" is DH(e, rs) for the initiator and DH(s, re) for the responder; "se" the other way round.
    if (token === 'ee') this.#symmetric.mixKey(dh(e(), re()));
    else if (token === 'ss') this.#symmetric.mixKey(dh(this.#s, rs()));
    else if (token === 'es') this.#symmetric.mixKey(this.#initiator ? dh(e(), rs()) : dh(this.#s, re()));
    else this.#symmetric.mixKey(this.#initiator ? dh(this.#s, re()) : dh(e(), rs()));
  }

  #advance(): void {
    this.#step++;
    if (this.#step === XXPSK2.length) {
      this.#done = { keys: this.#symmetric.split(), hash: this.#symmetric.handshakeHash };
      // The ephemeral private key is not needed any more (section 5.3: delete it once split).
      this.#e?.privateKey.fill(0);
      this.#psk.fill(0);
    }
  }
}
