import { LETTER_HEAD_BYTES, LETTER_KIND, LETTER_MAGIC, LETTER_MAX_BYTES, LETTER_VERSION, type LetterKind } from '../../shared/phone.ts';
import { decrypt, encrypt } from './noise.ts';

// A letter (src/shared/phone.ts): the bytes that go into a box at the mailbox. The mailbox sees only the head (which
// kind, which thread, which counter) and never the body's content.

export interface Letter {
  kind: LetterKind;
  /** 16 bytes, as 32 hex characters. */
  thread: string;
  counter: bigint;
  body: Buffer;
}

export class LetterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LetterError';
  }
}

const KINDS = new Set<number>(Object.values(LETTER_KIND));

function head(kind: LetterKind, thread: string, counter: bigint): Buffer {
  if (!/^[0-9a-f]{32}$/.test(thread)) throw new LetterError('A thread is 16 bytes written as 32 hex characters.');
  const bytes = Buffer.alloc(LETTER_HEAD_BYTES);
  bytes.write(LETTER_MAGIC, 0, 'ascii');
  bytes.writeUInt8(LETTER_VERSION, 4);
  bytes.writeUInt8(kind, 5);
  Buffer.from(thread, 'hex').copy(bytes, 6);
  bytes.writeBigUInt64BE(counter, 22);
  return bytes;
}

export function writeLetter(letter: Letter): Buffer {
  const bytes = Buffer.concat([head(letter.kind, letter.thread, letter.counter), letter.body]);
  if (bytes.length > LETTER_MAX_BYTES) throw new LetterError('The letter is larger than a box takes.');
  return bytes;
}

export function readLetter(bytes: Buffer): Letter {
  if (bytes.length < LETTER_HEAD_BYTES || bytes.length > LETTER_MAX_BYTES) throw new LetterError('Not a letter: wrong size.');
  if (bytes.toString('ascii', 0, 4) !== LETTER_MAGIC) throw new LetterError('Not a letter.');
  if (bytes.readUInt8(4) !== LETTER_VERSION) throw new LetterError('A letter of another version.');
  const kind = bytes.readUInt8(5);
  if (!KINDS.has(kind)) throw new LetterError('A letter of an unknown kind.');
  return {
    kind: kind as LetterKind,
    thread: bytes.subarray(6, 22).toString('hex'),
    counter: bytes.readBigUInt64BE(22),
    body: Buffer.from(bytes.subarray(LETTER_HEAD_BYTES)),
  };
}

/**
 * A sealed letter: AES-256-GCM (Noise AESGCM) with the transport key from the handshake, the counter as the nonce
 * (written out in the head, so letters may arrive late or out of order; section 11.4 of the Noise specification allows an explicit
 * nonce), and the whole head as additional data.
 */
export function sealLetter(key: Buffer, thread: string, counter: bigint, message: unknown): Buffer {
  if (counter < 1n) throw new LetterError('Counters start at 1.');
  const letterHead = head(LETTER_KIND.sealed, thread, counter);
  const sealed = encrypt(key, counter, letterHead, Buffer.from(JSON.stringify(message), 'utf8'));
  return writeLetter({ kind: LETTER_KIND.sealed, thread, counter, body: sealed });
}

/** Opens a sealed letter's body; throws when it was changed or sealed with another key. */
export function openLetter(key: Buffer, letter: Letter): unknown {
  if (letter.kind !== LETTER_KIND.sealed) throw new LetterError('Not a sealed letter.');
  const opened = decrypt(key, letter.counter, head(letter.kind, letter.thread, letter.counter), letter.body);
  try {
    return JSON.parse(opened.toString('utf8'));
  } catch {
    throw new LetterError('A sealed letter held no JSON.');
  }
}
