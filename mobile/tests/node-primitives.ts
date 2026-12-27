// The primitives the phone's Noise code takes (src/link/noise.ts), from node:crypto, for the tests. On the phone they
// come from Android's JCA (modules/ludyn-android); the debug build's crypto check runs the same vectors with those.

import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes } from 'node:crypto';
import type { Primitives } from '../src/link/noise.ts';

const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
const priv = (raw: Uint8Array) => createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: 'der', type: 'pkcs8' });
const pub = (raw: Uint8Array) => createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki' });
const u8 = (buffer: Buffer) => new Uint8Array(buffer);

export const nodePrimitives: Primitives = {
  generateKeyPair() {
    const { privateKey, publicKey } = generateKeyPairSync('x25519');
    return {
      privateKey: u8(privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(PKCS8_X25519.length)),
      publicKey: u8(publicKey.export({ format: 'der', type: 'spki' }).subarray(SPKI_X25519.length)),
    };
  },
  publicKeyOf(privateKey) {
    return u8(createPublicKey(priv(privateKey)).export({ format: 'der', type: 'spki' }).subarray(SPKI_X25519.length));
  },
  x25519(privateKey, publicKey) {
    try {
      return u8(diffieHellman({ privateKey: priv(privateKey), publicKey: pub(publicKey) }));
    } catch {
      // OpenSSL refuses an all-zero result; the Noise code refuses it too.
      return new Uint8Array(32);
    }
  },
  sha256: (data) => u8(createHash('sha256').update(data).digest()),
  hmacSha256: (key, data) => u8(createHmac('sha256', key).update(data).digest()),
  aesGcmSeal(key, nonce, ad, plaintext) {
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    cipher.setAAD(ad);
    return u8(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
  },
  aesGcmOpen(key, nonce, ad, sealed) {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    decipher.setAAD(ad);
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    try {
      return u8(Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]));
    } catch {
      return null;
    }
  },
  random: (length) => u8(randomBytes(length)),
};
