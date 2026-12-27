import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { CHECK_WORDS } from './words.ts';

// Everything here uses Node's own crypto. Keys travel as base64 DER: private keys as PKCS #8,
// public keys as SPKI.

/** The key one LUDYN profile signs with (Ed25519). It only says who wrote something: nothing is locked with it. */
export interface DeviceKeys {
  signPrivate: string;
  signPublic: string;
}

/** What others need to know about a device. */
export interface PublicKeys {
  sign: string;
}

const der = (key: KeyObject, kind: 'private' | 'public') =>
  (kind === 'private' ? key.export({ format: 'der', type: 'pkcs8' }) : key.export({ format: 'der', type: 'spki' })).toString('base64');

export function makeDeviceKeys(): DeviceKeys {
  const signing = generateKeyPairSync('ed25519');
  return { signPrivate: der(signing.privateKey, 'private'), signPublic: der(signing.publicKey, 'public') };
}

/**
 * Checks that a serialized DeviceKeys is whole and that its halves belong together. A file from before the team records were
 * plain holds a second pair, which is left out; the signing one goes on being this computer's.
 */
export function readDeviceKeys(text: string): DeviceKeys {
  const { signPrivate, signPublic } = JSON.parse(text) as Partial<DeviceKeys>;
  if (typeof signPrivate !== 'string' || signPrivate === '' || typeof signPublic !== 'string' || signPublic === '') throw new Error('the device key is not whole');
  if (der(createPublicKey(privateKey(signPrivate)), 'public') !== signPublic) throw new Error('device signing keys do not match');
  return { signPrivate, signPublic };
}

const privateKey = (base64: string) => createPrivateKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'pkcs8' });
const publicKey = (base64: string) => createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' });

/** A short, stable name for a device: the first 16 hex digits of the SHA-256 of its signing key. */
export function keyIdOf(signPublic: string): string {
  return createHash('sha256').update(Buffer.from(signPublic, 'base64')).digest('hex').slice(0, 16);
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * The check phrase both screens show for a knock: four words picked by four bytes of the
 * fingerprint of the public key. One word list for every interface language, so the two
 * people can compare even when their LUDYNs speak different languages.
 */
export function checkPhrase(keys: PublicKeys): { words: string[]; numbers: number[] } {
  const digest = createHash('sha256').update(`ludyn-check\n${keys.sign}`).digest();
  const numbers = [digest[0]!, digest[1]!, digest[2]!, digest[3]!];
  return { words: numbers.map((n) => CHECK_WORDS[n]!), numbers };
}

// ---- signing ---------------------------------------------------------------------------------

export function signText(text: string, signPrivate: string): string {
  return sign(null, Buffer.from(text, 'utf8'), privateKey(signPrivate)).toString('base64');
}

export function verifyText(text: string, signature: string, signPublic: string): boolean {
  try {
    return verify(null, Buffer.from(text, 'utf8'), publicKey(signPublic), Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}
