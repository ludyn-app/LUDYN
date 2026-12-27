// A letter, the phone's copy of src/core/phone/letter.ts (docs/api/phone.md section 3): binary, a 30-byte head
//   "LDYL" | version 1 | kind | thread (16 bytes) | counter (64-bit big-endian) | body
// A sealed letter is AES-256-GCM with a transport key, the counter as the Noise AESGCM nonce, and the whole head as
// additional data. Interchangeable with the computer's: mobile/tests/link.test.ts seals on one side and opens on the other.

import { LETTER_HEAD_BYTES, LETTER_KIND, LETTER_MAGIC, LETTER_MAX_BYTES, LETTER_VERSION, type LetterKind } from '../../../src/shared/phone.ts';
import { concat, fromHex, fromUtf8, hex, readU64be, u64be, utf8 } from './bytes.ts';
import { decrypt, encrypt, type Primitives } from './noise.ts';

export interface Letter {
  kind: LetterKind;
  /** 16 bytes, as 32 hex characters. */
  thread: string;
  counter: bigint;
  body: Uint8Array;
}

export class LetterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LetterError';
  }
}

const KINDS = new Set<number>(Object.values(LETTER_KIND));
const MAGIC = utf8(LETTER_MAGIC);

function head(kind: LetterKind, thread: string, counter: bigint): Uint8Array {
  if (!/^[0-9a-f]{32}$/.test(thread)) throw new LetterError('A thread is 16 bytes written as 32 hex characters.');
  if (counter < 0n || counter >= 2n ** 64n) throw new LetterError('A counter is 64 bits.');
  return concat(MAGIC, new Uint8Array([LETTER_VERSION, kind]), fromHex(thread), u64be(counter));
}

export function writeLetter(letter: Letter): Uint8Array {
  const bytes = concat(head(letter.kind, letter.thread, letter.counter), letter.body);
  if (bytes.length > LETTER_MAX_BYTES) throw new LetterError('The letter is larger than a box takes.');
  return bytes;
}

export function readLetter(bytes: Uint8Array): Letter {
  if (bytes.length < LETTER_HEAD_BYTES || bytes.length > LETTER_MAX_BYTES) throw new LetterError('Not a letter: wrong size.');
  if (!MAGIC.every((byte, i) => bytes[i] === byte)) throw new LetterError('Not a letter.');
  if (bytes[4] !== LETTER_VERSION) throw new LetterError('A letter of another version.');
  const kind = bytes[5]!;
  if (!KINDS.has(kind)) throw new LetterError('A letter of an unknown kind.');
  return { kind: kind as LetterKind, thread: hex(bytes.slice(6, 22)), counter: readU64be(bytes, 22), body: bytes.slice(LETTER_HEAD_BYTES) };
}

/** Counters start at 1. Use a SendCounter (counter.ts) so a counter is never used twice with the same key. */
export function sealLetter(p: Primitives, key: Uint8Array, thread: string, counter: bigint, message: unknown): Uint8Array {
  if (counter < 1n) throw new LetterError('Counters start at 1.');
  const letterHead = head(LETTER_KIND.sealed, thread, counter);
  const sealed = encrypt(p, key, counter, letterHead, utf8(JSON.stringify(message)));
  return writeLetter({ kind: LETTER_KIND.sealed, thread, counter, body: sealed });
}

export function openLetter(p: Primitives, key: Uint8Array, letter: Letter): unknown {
  if (letter.kind !== LETTER_KIND.sealed) throw new LetterError('Not a sealed letter.');
  const opened = decrypt(p, key, letter.counter, head(letter.kind, letter.thread, letter.counter), letter.body);
  try {
    return JSON.parse(fromUtf8(opened));
  } catch {
    throw new LetterError('A sealed letter that is not JSON.');
  }
}
