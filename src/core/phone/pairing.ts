import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import os from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import { ApiError, notFound } from '../errors.ts';
import {
  cleanPhoneName,
  formatPairCode,
  LETTER_KIND,
  PAIR_CODE_ALPHABET,
  PAIR_CODE_LENGTH,
  PAIR_OFFER_MINUTES,
  PAIR_OFFER_TRIES,
  PAIR_QR_PREFIX,
  PAIR_SLOT_LENGTH,
  REPLAY_WINDOW,
  type PairingHello,
  type PairingTicket,
  type PhoneDevice,
  type PhoneLeft,
  type PhoneOffer,
  type PhoneState,
  type SealedMessage,
} from '../../shared/phone.ts';
import { openLetter, sealLetter, writeLetter, type Letter } from './letter.ts';
import { MailboxError, type MailboxClient } from './mailbox.ts';
import { generateKeyPair, HandshakeState, keyPairOf, type KeyPair } from './noise.ts';

// Pairing a phone with this computer:
// 1. The window asks for a pairing code: 20 symbols of Crockford base32 from the CSPRNG, shown typed (5 groups of 4) and
//    in a QR code. The first 4 (20 bits) are a slot this computer puts up at the product's one mailbox, which leads the
//    phone to this computer's box and a drop key that works only for this code; the other 16 (80 bits) never leave this
//    computer except in the code itself: they are the Noise psk. The QR code also carries this computer's public key and
//    the mailbox's address. 10 minutes, once.
// 2. The phone runs Noise_XXpsk2 with this computer through the mailbox. A mailbox (or anyone) in the middle that does
//    not know the psk fails with both sides; a phone that came by the QR code also stops if the computer's static key
//    in the handshake is not the QR code's. Each handshake on a code counts as a try until it finishes: after 5 that
//    did not, the code is void.
// 3. After the third message the phone waits as 'waiting' until the user says yes on this computer's screen, within the
//    code's 10 minutes; both screens show six digits derived from the handshake hash as a second check. Then the phone
//    gets its own drop key, inside a sealed letter.
// A phone that is removed loses its keys here and its drop key at the mailbox. Other phones are never touched.

export class Refused extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = 'Refused';
    this.reason = reason;
  }
}

export interface DeskIdentity {
  keys: KeyPair;
  mailbox: string;
  box: string;
  readKey: string;
}

interface DeskRow {
  private_key: Uint8Array;
  public_key: Uint8Array;
  mailbox: string;
  box: string;
  read_key: string;
  box_missing_at: string | null;
  mailbox_id: string | null;
  mailbox_changed_at: string | null;
}

interface OfferRow {
  id: string;
  slot: string;
  secret: string;
  drop_key_id: string;
  expires_at: number;
  tries: number;
  state: 'open' | 'used' | 'ended';
  key_removed: number;
}

export interface DeviceRow {
  id: string;
  name: string;
  public_key: Uint8Array;
  words: string;
  state: 'waiting' | 'paired';
  reply_box: string;
  reply_key: string;
  drop_key_id: string | null;
  key_in: Uint8Array;
  key_out: Uint8Array;
  next_out: number;
  highest_in: number;
  asked_at: string;
  approve_by: number;
  paired_at: string | null;
  approved_by: 'person' | 'session' | null;
  last_seen_at: string | null;
}

interface Handshake {
  offer: string;
  state: HandshakeState;
  startedAt: number;
  replyBox: string;
  replyKey: string;
}

/** A handshake that has not finished after this long is given up (and counts as a failed try). */
const HANDSHAKE_MS = 2 * 60_000;
/** A call to the mailbox while opening this computer's box holds the others back at most this long. */
const DESK_TIMEOUT_MS = 15_000;
const PROLOGUE_LABEL = Buffer.from('LUDYN phone pairing 2\0', 'ascii');
const PSK_LABEL = 'ludyn-phone-psk-v1';
const CHECK_LABEL = 'ludyn-phone-check-v1';
const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

/** A fresh code: 20 symbols, each uniform over the 32 (a byte's low 5 bits; 256 is a multiple of 32). */
export function newPairCode(): string {
  return [...randomBytes(PAIR_CODE_LENGTH)].map((byte) => PAIR_CODE_ALPHABET[byte & 31]).join('');
}

/** The Noise psk of a (normalized) code: its last 16 symbols, through HKDF with the slot as salt. */
export function pairingPsk(code: string): Buffer {
  const slot = code.slice(0, PAIR_SLOT_LENGTH);
  const secret = code.slice(PAIR_SLOT_LENGTH);
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'ascii'), Buffer.from(slot, 'ascii'), PSK_LABEL, 32));
}

/**
 * The prologue both sides mix in first: this computer's box and the hello's exact bytes (slot, the phone's box and its
 * drop key). The mailbox carries the hello in clear, so changing any of it makes the handshake fail.
 */
export function pairingPrologue(box: string, hello: Buffer): Buffer {
  const boxBytes = Buffer.from(box, 'utf8');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(boxBytes.length);
  return Buffer.concat([PROLOGUE_LABEL, length, boxBytes, hello]);
}

/** A hello letter's body: the hello's length (2 bytes), the hello (JSON), then Noise message 1. */
export function helloBody(hello: Buffer, message: Buffer): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(hello.length);
  return Buffer.concat([length, hello, message]);
}

function readHelloBody(body: Buffer): { helloBytes: Buffer; hello: PairingHello; message: Buffer } | null {
  if (body.length < 2) return null;
  const length = body.readUInt16BE(0);
  if (body.length < 2 + length) return null;
  const helloBytes = body.subarray(2, 2 + length);
  try {
    const hello = JSON.parse(helloBytes.toString('utf8')) as PairingHello;
    if (typeof hello.slot !== 'string' || typeof hello.replyBox !== 'string' || typeof hello.replyKey !== 'string') return null;
    return { helloBytes, hello, message: body.subarray(2 + length) };
  } catch {
    return null;
  }
}

/**
 * Six digits from the handshake hash, derived once the handshake is done (HKDF with a fixed label): both screens show
 * them, so the user sees it is the same phone. A second check: the psk is what stops a man in the middle.
 */
export function pairingWords(handshakeHash: Buffer): string {
  const bytes = Buffer.from(hkdfSync('sha256', handshakeHash, Buffer.alloc(0), CHECK_LABEL, 8));
  return String(bytes.readBigUInt64BE(0) % 1_000_000n).padStart(6, '0');
}

/** A phone's fingerprint: SHA-256 over its static public key, the first 8 bytes as "7F3A 91C2 0D4E 5B86". */
export function phoneFingerprint(publicKey: Uint8Array): string {
  const hex = createHash('sha256').update(publicKey).digest('hex').slice(0, 16).toUpperCase();
  return hex.match(/.{4}/g)!.join(' ');
}

/**
 * The QR code's text: a link to the mailbox's /pair page with the ticket after "#", which a browser never sends, so the
 * mailbox never sees it. The phone's camera opens the link in the LUDYN app (App Links); the page hands it over when the
 * app did not take it (cloud/mailbox/src/app-links.ts).
 */
export function ticketText(ticket: PairingTicket): string {
  return `${ticket.mailbox.replace(/\/+$/, '')}/pair#${Buffer.from(JSON.stringify(ticket), 'utf8').toString('base64url')}`;
}

/** A pairing link: https, or plain http to this computer's own test mailbox only; the ticket after "#". */
const PAIR_LINK = /^(https:\/\/[^/?#@\s]+|http:\/\/127\.0\.0\.1(?::\d{1,5})?)\/pair#([A-Za-z0-9_-]+)$/;

/**
 * The ticket in a QR code's text: the link above, or the older `LUDYN-PAIR-2.` text. A link must point at the mailbox its
 * own ticket names: one code naming mailbox A on its outside and B inside is not a LUDYN pairing code.
 */
export function readTicket(text: string): PairingTicket {
  const parse = (b64: string) => JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as PairingTicket;
  if (text.startsWith(PAIR_QR_PREFIX)) return parse(text.slice(PAIR_QR_PREFIX.length));
  const link = PAIR_LINK.exec(text);
  if (!link) throw new Error('Not a LUDYN pairing code.');
  const ticket = parse(link[2]!);
  if (typeof ticket.mailbox !== 'string' || ticket.mailbox.replace(/\/+$/, '').toLowerCase() !== link[1]!.toLowerCase()) throw new Error('The link and its pairing code name different mailboxes.');
  return ticket;
}

export class PhonePairing {
  readonly #db: DatabaseSync;
  readonly #clock: () => number;
  readonly #mailbox: MailboxClient | null;
  readonly #mailboxUrl: string | null;
  readonly #named: (json: string) => string;
  readonly #changed: () => void;
  readonly #handshakes = new Map<string, Handshake>();
  /** Phones whose yes is on its way (approve is running): a second yes, or a no, is refused meanwhile. */
  readonly #answering = new Set<string>();
  /** #ensureDesk runs one at a time. */
  #deskQueue: Promise<unknown> = Promise.resolve();
  /** How long a call to the mailbox may hold the queue. */
  readonly #deskTimeoutMs: number;
  /** The setting phone.computerName as it is now ('' when not set). */
  readonly #computerName: () => string;

  constructor(db: DatabaseSync, deps: { mailbox: MailboxClient | null; mailboxUrl: string | null; clock?: () => number; changed?: () => void; deskTimeoutMs?: number; computerName?: () => string; /** Puts the user's name into JSON, where LUDYN's words have its mark. */ named?: (json: string) => string }) {
    this.#db = db;
    this.#named = deps.named ?? ((json) => json);
    this.#computerName = deps.computerName ?? (() => '');
    this.#deskTimeoutMs = deps.deskTimeoutMs ?? DESK_TIMEOUT_MS;
    this.#mailbox = deps.mailbox;
    this.#mailboxUrl = deps.mailboxUrl;
    this.#clock = deps.clock ?? Date.now;
    this.#changed = deps.changed ?? (() => undefined);
    // The built-in mailbox address changed since the box was opened: another mailbox, as when /v1/up gives another id.
    // Noted, nothing removed: the user's new QR code resets.
    const row = this.#row();
    if (this.#mailboxUrl !== null && row && row.mailbox !== this.#mailboxUrl && row.mailbox_changed_at === null) {
      this.#db.prepare('UPDATE phone_desk SET mailbox_changed_at = ? WHERE id = 1').run(new Date(this.#clock()).toISOString());
    }
  }

  get enabled(): boolean {
    return this.#mailbox !== null;
  }

  #needMailbox(): MailboxClient {
    if (this.#mailbox === null) throw new ApiError(409, 'phone_off', 'No mailbox is set up in this build of LUDYN.');
    return this.#mailbox;
  }

  /** This computer's key pair and box, once made (at the first QR code). */
  desk(): DeskIdentity | null {
    const row = this.#db.prepare('SELECT * FROM phone_desk WHERE id = 1').get() as DeskRow | undefined;
    if (!row || row.mailbox !== this.#mailboxUrl) return null;
    return { keys: { privateKey: Buffer.from(row.private_key), publicKey: Buffer.from(row.public_key) }, mailbox: row.mailbox, box: row.box, readKey: row.read_key };
  }

  /** Whether the box is noted missing or the mailbox another one (an id, or the address itself): a reset is asked for. */
  #flagged(row: DeskRow | undefined): boolean {
    return row !== undefined && (row.box_missing_at !== null || row.mailbox_changed_at !== null || row.mailbox !== this.#mailboxUrl);
  }

  /**
   * This computer's box, opened at the first QR code. When the mailbox no longer finds the box (box_missing_at) or is
   * another mailbox altogether (mailbox_changed_at, or another address), only a QR code the user asked for with reset
   * (after the dialog that says what it removes) resets: without it, 409 phone_reset_needed and nothing changes. One at
   * a time: a second request waits and finds the box the first one made. The new box is opened first (if that fails,
   * nothing changes); the notes are read again inside the transaction, and if the box came back meanwhile nothing is
   * reset. Then the phones paired at the old box are removed (each told, in its own box, neutrally) and open codes end.
   * The key pair stays.
   */
  #ensureDesk(reset: boolean): Promise<DeskIdentity> {
    const run = this.#deskQueue.then(() => this.#ensureDeskNow(reset));
    this.#deskQueue = run.catch(() => undefined);
    return run;
  }

  async #ensureDeskNow(reset: boolean): Promise<DeskIdentity> {
    // A build with no mailbox says so first: there is nothing to reset with.
    const mailbox = this.#needMailbox();
    const known = this.desk();
    const before = this.#row();
    if (known && !this.#flagged(before)) return known;
    if (before && this.#flagged(before) && !reset) {
      throw new ApiError(409, 'phone_reset_needed', 'The mailbox no longer finds this computer\'s box: a new code resets it, and the paired phones pair again.');
    }
    // Each call to the mailbox holds the queue at most #deskTimeoutMs: then 502, and the next request goes on.
    const id = await this.#mailboxCall(() => this.#inTime((signal) => mailbox.up(signal)));
    const opened = await this.#mailboxCall(() => this.#inTime((signal) => mailbox.openBox(signal)));
    const told: Array<{ device: DeviceRow; counter: number }> = [];
    let ended: string[] = [];
    let lost = false;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      // Read again: the box may have answered meanwhile (the bridge cleared the notes). Then it stays, and nothing goes.
      const row = this.#row();
      lost = row !== undefined && this.#flagged(row);
      if (row && !lost) {
        this.#db.exec('COMMIT');
        return this.desk()!;
      }
      // The key pair stays when the mailbox changed; the box is new.
      const keys = row ? keyPairOf(Buffer.from(row.private_key)) : generateKeyPair();
      this.#db
        .prepare('INSERT INTO phone_desk (id, private_key, public_key, mailbox, box, read_key, created_at, mailbox_id) VALUES (1, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET mailbox = excluded.mailbox, box = excluded.box, read_key = excluded.read_key, mailbox_id = excluded.mailbox_id, box_missing_at = NULL, mailbox_changed_at = NULL')
        .run(keys.privateKey, keys.publicKey, this.#mailboxUrl, opened.box, opened.readKey, new Date(this.#clock()).toISOString(), id);
      if (lost) {
        // The drop keys and the slot were at the old box: nothing is left to remove at the mailbox.
        ended = (this.#db.prepare("SELECT id FROM phone_offers WHERE state = 'open'").all() as Array<{ id: string }>).map((offer) => offer.id);
        this.#db.prepare("UPDATE phone_offers SET state = 'ended' WHERE state = 'open'").run();
        this.#db.prepare('UPDATE phone_offers SET key_removed = 1').run();
        this.#db.prepare('DELETE FROM phone_keys_to_remove').run();
        for (const device of this.#db.prepare('SELECT * FROM phone_devices').all() as unknown as DeviceRow[]) {
          const taken = this.#db.prepare('UPDATE phone_devices SET next_out = next_out + 1 WHERE id = ? RETURNING next_out').get(device.id) as { next_out: number };
          this.#db.prepare('DELETE FROM phone_devices WHERE id = ?').run(device.id);
          told.push({ device, counter: taken.next_out - 1 });
        }
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    if (lost) {
      // The ended codes' secrets are wiped outside the transaction (its checkpoint cannot run inside one).
      this.#scrub(ended);
      this.#handshakes.clear();
      this.#changed();
      // Told together, within the time: a phone's box that does not answer does not hold the queue.
      await this.#inTime(() => Promise.all(told.map(({ device, counter }) => this.send(device, { kind: 'removed', why: 'reset' }, counter).catch(() => undefined)))).catch(() => undefined);
    }
    return this.desk()!;
  }

  /** The call, or a rejection once #deskTimeoutMs has passed (the call is told to stop, if it can be). */
  #inTime<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        stop.abort();
        reject(new Error(`The mailbox did not answer within ${this.#deskTimeoutMs} ms.`));
      }, this.#deskTimeoutMs);
    });
    return Promise.race([call(stop.signal), late]).finally(() => clearTimeout(timer));
  }

  #row(): DeskRow | undefined {
    return this.#db.prepare('SELECT * FROM phone_desk WHERE id = 1').get() as DeskRow | undefined;
  }

  /** What Settings › 手機 says about the box (PhoneState.boxMissingAt, mailboxChangedAt). */
  boxNotice(): { boxMissingAt: string | null; mailboxChangedAt: string | null } {
    const row = this.#mailboxUrl !== null ? this.#row() : undefined;
    return { boxMissingAt: row?.box_missing_at ?? null, mailboxChangedAt: row?.mailbox_changed_at ?? null };
  }

  /**
   * The mailbox answered 401 wrong_key for `box`, this computer's box: noted, nothing removed. The box may be gone, or
   * the mailbox set up wrong (a binding renamed): every key and phone is kept, and if the box answers again the note
   * goes (boxAnswered). Only the user's new QR code resets it.
   */
  markMissing(box: string): void {
    const row = this.#row();
    if (!row || row.box !== box || row.box_missing_at !== null) return;
    this.#db.prepare('UPDATE phone_desk SET box_missing_at = ? WHERE id = 1').run(new Date(this.#clock()).toISOString());
    this.#changed();
  }

  /**
   * GET /v1/up gave `id`. The first id is kept; another one means another mailbox behind the same address: noted
   * (「信箱整個換過了」), nothing removed.
   */
  mailboxSeen(id: string): void {
    const row = this.desk() ? this.#row() : undefined;
    if (!row) return;
    if (row.mailbox_id === null) this.#db.prepare('UPDATE phone_desk SET mailbox_id = ? WHERE id = 1').run(id);
    else if (row.mailbox_id !== id && row.mailbox_changed_at === null) {
      this.#db.prepare('UPDATE phone_desk SET mailbox_changed_at = ? WHERE id = 1').run(new Date(this.#clock()).toISOString());
      this.#changed();
    }
  }

  /**
   * The box answered with its read key (a take, a watch opened): it is there. The notes go; an id seen meanwhile is this
   * mailbox's after all (its storage has the box), so it is kept as the one to compare with.
   */
  boxAnswered(box: string, id: string | null): void {
    const row = this.#row();
    if (!row || row.box !== box || (row.box_missing_at === null && row.mailbox_changed_at === null)) return;
    this.#db.prepare('UPDATE phone_desk SET box_missing_at = NULL, mailbox_changed_at = NULL, mailbox_id = COALESCE(?, mailbox_id) WHERE id = 1').run(id);
    this.#changed();
  }

  /**
   * A call to this computer's box: the mailbox's wrong_key is noted as for the bridge and asks for the reset (409);
   * anything else is 「the mailbox could not be reached」.
   */
  async #boxCall<T>(box: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof MailboxError && error.status === 401 && error.code === 'wrong_key') {
        this.markMissing(box);
        throw new ApiError(409, 'phone_reset_needed', 'The mailbox no longer finds this computer\'s box: a new code resets it, and the paired phones pair again.');
      }
      throw new ApiError(502, 'mailbox_unreachable', 'The mailbox could not be reached.');
    }
  }

  async #mailboxCall<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch {
      throw new ApiError(502, 'mailbox_unreachable', 'The mailbox could not be reached.');
    }
  }

  /** A new pairing code (typed and as a QR code); the one before it stops working. */
  async openOffer(options: { reset?: boolean } = {}): Promise<PhoneOffer> {
    const desk = await this.#ensureDesk(options.reset === true);
    for (const open of this.#db.prepare("SELECT id FROM phone_offers WHERE state = 'open'").all() as Array<{ id: string }>) await this.endOffer(open.id);
    const mailbox = this.#needMailbox();
    const drop = await this.#boxCall(desk.box, () => mailbox.addDropKey(desk.box, desk.readKey));
    const expiresAt = this.#clock() + PAIR_OFFER_MINUTES * 60_000;
    const until = new Date(expiresAt).toISOString();
    let code = '';
    // A slot another computer holds right now: another code (20 bits: rare while few computers pair at the same time).
    for (let attempt = 0; ; attempt++) {
      code = newPairCode();
      try {
        await mailbox.setSlot(desk.box, desk.readKey, code.slice(0, PAIR_SLOT_LENGTH), { dropKey: drop.dropKey, until });
        break;
      } catch (error) {
        if (error instanceof MailboxError && error.code === 'slot_taken' && attempt < 4) continue;
        await this.#removeDropKey(drop.keyId);
        // wrong_key here too: noted, and the reset asked for.
        await this.#boxCall(desk.box, () => Promise.reject(error));
      }
    }
    const offer = randomBytes(16).toString('hex');
    this.#db.prepare('INSERT INTO phone_offers (id, slot, secret, drop_key_id, expires_at) VALUES (?, ?, ?, ?, ?)').run(offer, code.slice(0, PAIR_SLOT_LENGTH), code.slice(PAIR_SLOT_LENGTH), drop.keyId, expiresAt);
    const ticket: PairingTicket = { mailbox: desk.mailbox, code, desk: b64u(desk.keys.publicKey), until };
    // At the code's end its secret is wiped at once, not at the bridge's next round.
    const wipe = setTimeout(() => {
      try {
        this.#wipeExpired();
      } catch {
        // the database is closed: LUDYN is quitting, and tidy() ends the code at the next start
      }
    }, expiresAt - this.#clock() + 1000);
    wipe.unref?.();
    this.#changed();
    return { offer, qr: ticketText(ticket), code: formatPairCode(code), expiresAt: until };
  }

  /**
   * Ends a code (cancelled, replaced, expired, void, used): its secret is wiped, its drop key removed and its slot taken
   * down at the mailbox (the slot goes by itself at the code's end if the mailbox is away).
   */
  async endOffer(id: string, state: 'ended' | 'used' | 'void' = 'ended'): Promise<void> {
    const row = this.#db.prepare('SELECT * FROM phone_offers WHERE id = ?').get(id) as OfferRow | undefined;
    if (!row) return;
    if (row.state === 'open') {
      this.#scrub([id]);
      this.#db.prepare('UPDATE phone_offers SET state = ? WHERE id = ?').run(state, id);
      for (const [thread, handshake] of this.#handshakes) if (handshake.offer === id) this.#handshakes.delete(thread);
      this.#changed();
    }
    if (row.key_removed === 0) {
      this.#db.prepare('UPDATE phone_offers SET key_removed = 1 WHERE id = ?').run(id);
      await this.#removeDropKey(row.drop_key_id);
      const desk = this.desk();
      if (desk && this.#mailbox) await this.#mailbox.clearSlot(desk.box, desk.readKey).catch(() => undefined);
    }
  }

  /**
   * Wipes the secret of every code past its 10 minutes. The code is ended (state, drop key, slot) by tidy(); from here
   * on it can start no handshake, as hello() refuses a code without its secret.
   */
  #wipeExpired(): void {
    const expired = this.#db.prepare("SELECT id FROM phone_offers WHERE state = 'open' AND expires_at <= ? AND secret <> ''").all(this.#clock()) as Array<{ id: string }>;
    if (expired.length > 0) this.#scrub(expired.map((row) => row.id));
  }

  /**
   * Wipes codes' secrets so that no copy of them stays on the disk: first written over with as many zeros (a record of
   * the same size is rewritten where it lies, so the old bytes are not left in the page's free space; the database
   * runs without secure_delete), then emptied, then the write-ahead log is copied into the database and cut to nothing
   * (its older frames held the page with the secret). Codes end seldom: the checkpoint costs nothing worth counting.
   * tests/core/phone-keys.test.ts reads the database's and the log's bytes for the secret.
   */
  #scrub(ids: string[]): void {
    for (const id of ids) {
      const row = this.#db.prepare('SELECT secret FROM phone_offers WHERE id = ?').get(id) as { secret: string } | undefined;
      if (!row || row.secret === '') continue;
      this.#db.prepare('UPDATE phone_offers SET secret = ? WHERE id = ?').run('0'.repeat(row.secret.length), id);
      this.#db.prepare("UPDATE phone_offers SET secret = '' WHERE id = ?").run(id);
    }
    try {
      this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // a reader holds the log for a moment: SQLite's own checkpoint copies it later
    }
  }

  /** The newest code and how it stands (Settings › Phone tells an expired code from a void one). */
  lastOffer(): PhoneState['lastOffer'] {
    this.#wipeExpired();
    const row = this.#db.prepare('SELECT id, state, expires_at FROM phone_offers ORDER BY rowid DESC LIMIT 1').get() as { id: string; state: string; expires_at: number } | undefined;
    if (!row) return null;
    const state = row.state === 'open' && row.expires_at <= this.#clock() ? 'ended' : (row.state as NonNullable<PhoneState['lastOffer']>['state']);
    return { offer: row.id, state, expiresAt: new Date(row.expires_at).toISOString() };
  }

  currentOffer(): PhoneState['offer'] {
    this.#wipeExpired();
    const row = this.#db.prepare("SELECT * FROM phone_offers WHERE state = 'open' AND expires_at > ? ORDER BY expires_at DESC LIMIT 1").get(this.#clock()) as OfferRow | undefined;
    if (!row) return null;
    return { offer: row.id, code: formatPairCode(row.slot + row.secret), expiresAt: new Date(row.expires_at).toISOString(), triesLeft: Math.max(0, PAIR_OFFER_TRIES - row.tries) };
  }

  async #removeDropKey(keyId: string): Promise<void> {
    const desk = this.desk();
    if (!desk || !this.#mailbox) return;
    try {
      await this.#mailbox.removeDropKey(desk.box, desk.readKey, keyId);
    } catch {
      // The mailbox is away: removed when it is back (tidy()).
      this.#db.prepare('INSERT OR IGNORE INTO phone_keys_to_remove (key_id) VALUES (?)').run(keyId);
    }
  }

  /** Expired QR codes and approvals, forgotten handshakes, drop keys still to remove. Called from the bridge's loop. */
  async tidy(): Promise<void> {
    const now = this.#clock();
    for (const row of this.#db.prepare("SELECT id FROM phone_offers WHERE (state = 'open' AND expires_at <= ?) OR (state <> 'open' AND key_removed = 0)").all(now) as Array<{ id: string }>) await this.endOffer(row.id);
    if (this.#db.prepare("DELETE FROM phone_devices WHERE state = 'waiting' AND approve_by <= ?").run(now).changes > 0) this.#changed();
    for (const [thread, handshake] of this.#handshakes) if (now - handshake.startedAt > HANDSHAKE_MS) this.#handshakes.delete(thread);
    // A code whose last try was given up is void.
    for (const row of this.#db.prepare("SELECT id FROM phone_offers WHERE state = 'open' AND tries >= ?").all(PAIR_OFFER_TRIES) as Array<{ id: string }>) {
      if (![...this.#handshakes.values()].some((handshake) => handshake.offer === row.id)) await this.endOffer(row.id, 'void');
    }
    const desk = this.desk();
    if (!desk || !this.#mailbox) return;
    for (const { key_id } of this.#db.prepare('SELECT key_id FROM phone_keys_to_remove').all() as Array<{ key_id: string }>) {
      try {
        await this.#mailbox.removeDropKey(desk.box, desk.readKey, key_id);
        this.#db.prepare('DELETE FROM phone_keys_to_remove WHERE key_id = ?').run(key_id);
      } catch {
        return;
      }
    }
  }

  /** Noise message 1 from a phone: answer with message 2, into the box the phone named. Each one is a try on its code. */
  async hello(letter: Letter): Promise<void> {
    const desk = this.desk();
    if (!desk || !this.#mailbox) throw new Refused('no_desk');
    if (this.#handshakes.has(letter.thread) || this.#deviceRow(letter.thread)) throw new Refused('thread_taken');
    const read = readHelloBody(letter.body);
    if (!read) throw new Refused('bad_hello');
    const offer = this.#db.prepare("SELECT * FROM phone_offers WHERE slot = ? AND state = 'open'").get(read.hello.slot) as OfferRow | undefined;
    if (!offer) throw new Refused('no_offer');
    if (offer.expires_at <= this.#clock()) {
      await this.endOffer(offer.id);
      throw new Refused('offer_expired');
    }
    // A wiped secret is never a psk (an empty one would be a psk anybody knows).
    if (offer.secret.length !== PAIR_CODE_LENGTH - PAIR_SLOT_LENGTH) throw new Refused('no_offer');
    this.#db.prepare('UPDATE phone_offers SET tries = tries + 1 WHERE id = ?').run(offer.id);
    if (offer.tries + 1 > PAIR_OFFER_TRIES) {
      await this.endOffer(offer.id, 'void');
      throw new Refused('offer_used_up');
    }
    this.#changed();
    const state = new HandshakeState({ initiator: false, prologue: pairingPrologue(desk.box, read.helloBytes), psk: pairingPsk(offer.slot + offer.secret), s: desk.keys });
    try {
      state.readMessage(read.message);
    } catch {
      throw new Refused('bad_hello');
    }
    const greet = writeLetter({ kind: LETTER_KIND.greet, thread: letter.thread, counter: 0n, body: state.writeMessage(Buffer.alloc(0)) });
    this.#handshakes.set(letter.thread, { offer: offer.id, state, startedAt: this.#clock(), replyBox: read.hello.replyBox, replyKey: read.hello.replyKey });
    await this.#mailbox.drop(read.hello.replyBox, read.hello.replyKey, greet);
  }

  /** Noise message 3: the handshake is done; the phone waits for the user's yes. */
  async intro(letter: Letter): Promise<void> {
    const handshake = this.#handshakes.get(letter.thread);
    if (!handshake) throw new Refused('no_handshake');
    this.#handshakes.delete(letter.thread);
    const offer = this.#db.prepare('SELECT * FROM phone_offers WHERE id = ?').get(handshake.offer) as OfferRow | undefined;
    if (!offer || offer.state !== 'open' || offer.expires_at <= this.#clock()) throw new Refused('no_offer');
    let intro: { name?: unknown };
    try {
      // Whoever did not know the psk (a man in the middle) fails here: the tag does not match.
      intro = JSON.parse(handshake.state.readMessage(letter.body).toString('utf8')) as { name?: unknown };
    } catch {
      if (offer.tries >= PAIR_OFFER_TRIES) await this.endOffer(offer.id, 'void');
      throw new Refused('bad_intro');
    }
    const phoneKey = handshake.state.remoteStatic!;
    await this.endOffer(offer.id, 'used');
    const keys = handshake.state.transportKeys();
    const words = pairingWords(handshake.state.handshakeHash);
    // The user may say yes until the code would have ended (the dialog lasts as long as the code).
    this.#db.prepare('INSERT INTO phone_devices (id, name, public_key, words, state, reply_box, reply_key, key_in, key_out, asked_at, approve_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(letter.thread, cleanPhoneName(intro.name), phoneKey, words, 'waiting', handshake.replyBox, handshake.replyKey, keys.receive, keys.send, new Date(this.#clock()).toISOString(), offer.expires_at);
    this.#changed();
  }

  #deviceRow(id: string): DeviceRow | undefined {
    return this.#db.prepare('SELECT * FROM phone_devices WHERE id = ?').get(id) as DeviceRow | undefined;
  }

  /** A phone's name as kept (outside text, possibly empty); '' for one that is gone. */
  deviceName(id: string): string {
    return this.#deviceRow(id)?.name ?? '';
  }

  devices(): PhoneDevice[] {
    const counts = new Map(
      (this.#db.prepare('SELECT device_id, COUNT(*) AS n FROM phone_drawer_notes GROUP BY device_id').all() as Array<{ device_id: string; n: number }>).map((row) => [row.device_id, Number(row.n)]),
    );
    return (this.#db.prepare('SELECT * FROM phone_devices ORDER BY asked_at').all() as unknown as DeviceRow[]).map((row) => ({
      id: row.id,
      name: row.name,
      state: row.state,
      words: row.words,
      askedAt: row.asked_at,
      approveBy: row.state === 'waiting' ? new Date(row.approve_by).toISOString() : null,
      pairedAt: row.paired_at,
      approvedBy: row.approved_by,
      lastSeenAt: row.last_seen_at,
      fingerprint: phoneFingerprint(row.public_key),
      notes: counts.get(row.id) ?? 0,
    }));
  }

  #require(id: string): DeviceRow {
    const row = this.#deviceRow(id);
    if (!row) throw notFound('phone_not_found', 'No such phone.');
    return row;
  }

  /**
   * The user said yes on this computer's screen (the only way in: the route is the window's own). `by` is 'session'
   * when a session pressed it on the user's yes in the conversation; it is kept and shown on the phone's row.
   */
  async approve(id: string, by: 'person' | 'session' = 'person'): Promise<PhoneDevice> {
    const row = this.#require(id);
    if (row.state !== 'waiting') throw new ApiError(409, 'phone_already_paired', 'That phone is already paired.');
    // Taken before anything else: a second press while the first is on its way (the mailbox can take seconds) is
    // refused, so only one drop key is made and approved_by is the first press's. Freed when it ends.
    if (this.#answering.has(id)) throw new ApiError(409, 'phone_being_answered', 'That phone is already being answered.');
    this.#answering.add(id);
    try {
      return await this.#approve(id, row, by);
    } finally {
      this.#answering.delete(id);
    }
  }

  async #approve(id: string, row: DeviceRow, by: 'person' | 'session'): Promise<PhoneDevice> {
    if (row.approve_by <= this.#clock()) {
      this.#db.prepare('DELETE FROM phone_devices WHERE id = ?').run(id);
      this.#changed();
      throw new ApiError(410, 'pairing_expired', 'The pairing code has ended; make a new one.');
    }
    const desk = this.desk();
    const mailbox = this.#needMailbox();
    if (!desk) throw new ApiError(409, 'phone_off', 'No mailbox is set up in this build of LUDYN.');
    const drop = await this.#mailboxCall(() => mailbox.addDropKey(desk.box, desk.readKey));
    try {
      await this.send(row, { kind: 'welcome', device: id, dropKey: drop.dropKey, desk: b64u(desk.keys.publicKey), name: this.computerName() });
    } catch (error) {
      await this.#removeDropKey(drop.keyId);
      throw error instanceof ApiError ? error : new ApiError(502, 'mailbox_unreachable', 'The mailbox could not be reached.');
    }
    this.#db.prepare("UPDATE phone_devices SET state = 'paired', drop_key_id = ?, paired_at = ?, approved_by = ? WHERE id = ?").run(drop.keyId, new Date(this.#clock()).toISOString(), by, id);
    this.#changed();
    return this.devices().find((device) => device.id === id)!;
  }

  /** The user said no: the phone is told, and forgotten. */
  async decline(id: string): Promise<void> {
    const row = this.#require(id);
    if (row.state !== 'waiting') throw new ApiError(409, 'phone_already_paired', 'That phone is already paired; remove it instead.');
    if (this.#answering.has(id)) throw new ApiError(409, 'phone_being_answered', 'That phone is already being answered.');
    const counter = this.#forget(id);
    this.#changed();
    await this.send(row, { kind: 'declined' }, counter).catch(() => undefined);
  }

  /**
   * The name the phones show for this computer: the setting phone.computerName, or else Windows' computer name, cleaned
   * as a phone's name is (no control characters or line breaks, at most PHONE_NAME_MAX characters). It only ever goes
   * inside a sealed letter (welcome), never into anything the mailbox can read.
   */
  computerName(): string {
    return cleanPhoneName(this.#computerName()) || cleanPhoneName(os.hostname());
  }

  /**
   * The phone cancelled the pairing itself (a sealed `leave`): forgotten as when the user removes it (keys first, then
   * its drop key at the mailbox; its notes stay in the drawer), not told anything, and one line kept for My Desk. Only
   * reached from a letter that opened with this phone's own keys (open), so no one else can make a phone leave.
   */
  async leave(id: string): Promise<void> {
    const row = this.#require(id);
    this.#forget(id);
    this.#db.prepare('INSERT INTO phone_left (id, device_name, left_at) VALUES (?, ?, ?)').run(`left_${randomBytes(10).toString('hex')}`, row.name, new Date(this.#clock()).toISOString());
    this.#changed();
    if (row.drop_key_id) await this.#removeDropKey(row.drop_key_id);
  }

  /** The phones that left, whose line is still on My Desk (oldest first). */
  left(): PhoneLeft[] {
    return (this.#db.prepare('SELECT id, device_name, left_at FROM phone_left WHERE seen_at IS NULL ORDER BY left_at, rowid').all() as Array<{ id: string; device_name: string; left_at: string }>).map((row) => ({ id: row.id, name: row.device_name, leftAt: row.left_at }));
  }

  /** The user put the line away. */
  leftSeen(id: string): void {
    const done = this.#db.prepare('UPDATE phone_left SET seen_at = ? WHERE id = ? AND seen_at IS NULL').run(new Date(this.#clock()).toISOString(), id);
    if (Number(done.changes) === 0) throw notFound('phone_left_not_found', 'No such line.');
    this.#changed();
  }

  /** Removes a phone: its keys here, its drop key at the mailbox. It is told when the mailbox can be reached. */
  async remove(id: string): Promise<void> {
    const row = this.#require(id);
    // The keys go first: from here on nothing from this phone opens, whatever the mailbox does.
    const counter = this.#forget(id);
    this.#changed();
    await this.send(row, { kind: 'removed', why: 'unpaired' }, counter).catch(() => undefined);
    if (row.drop_key_id) await this.#removeDropKey(row.drop_key_id);
  }

  /**
   * Deletes a phone's row and takes the counter of the one letter that still tells it so, in one transaction: no
   * other letter can take that counter between the two, so no nonce is used twice with its key.
   */
  #forget(id: string): number {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const taken = this.#db.prepare('UPDATE phone_devices SET next_out = next_out + 1 WHERE id = ? RETURNING next_out').get(id) as { next_out: number } | undefined;
      if (!taken) throw notFound('phone_not_found', 'No such phone.');
      this.#db.prepare('DELETE FROM phone_devices WHERE id = ?').run(id);
      this.#db.exec('COMMIT');
      return taken.next_out - 1;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Opens a sealed letter: from a known phone, unchanged, not seen before. Its counter is recorded before anything acts
   * on it, so the same letter never acts twice (the phone writes again, in a new letter, if no answer comes).
   */
  open(letter: Letter): { device: DeviceRow; message: SealedMessage } {
    const device = this.#deviceRow(letter.thread);
    if (!device) throw new Refused('unknown_phone');
    let message: SealedMessage;
    try {
      message = openLetter(Buffer.from(device.key_in), letter) as SealedMessage;
    } catch {
      throw new Refused('did_not_open');
    }
    const counter = Number(letter.counter);
    if (!Number.isSafeInteger(counter) || counter <= device.highest_in - REPLAY_WINDOW) throw new Refused('too_old');
    if (this.#db.prepare('SELECT 1 FROM phone_seen WHERE device_id = ? AND counter = ?').get(device.id, counter)) throw new Refused('replayed');
    const highest = Math.max(device.highest_in, counter);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('INSERT INTO phone_seen (device_id, counter) VALUES (?, ?)').run(device.id, counter);
      this.#db.prepare('DELETE FROM phone_seen WHERE device_id = ? AND counter <= ?').run(device.id, highest - REPLAY_WINDOW);
      this.#db.prepare('UPDATE phone_devices SET highest_in = ?, last_seen_at = ? WHERE id = ?').run(highest, new Date(this.#clock()).toISOString(), device.id);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    if (typeof message !== 'object' || message === null) throw new Refused('not_a_message');
    return { device: { ...device, highest_in: highest }, message };
  }

  /**
   * Seals a message to a phone and drops it in the phone's box. The counter is taken (and saved) before sending; a phone
   * just removed or declined is told with the counter #forget took as its row went.
   */
  async send(device: DeviceRow, message: SealedMessage, forgotten?: number): Promise<void> {
    const mailbox = this.#needMailbox();
    let counter = forgotten;
    if (counter === undefined) {
      const taken = this.#db.prepare('UPDATE phone_devices SET next_out = next_out + 1 WHERE id = ? RETURNING next_out').get(device.id) as { next_out: number } | undefined;
      if (!taken) throw notFound('phone_not_found', 'No such phone.');
      counter = taken.next_out - 1;
    }
    const letter = sealLetter(Buffer.from(device.key_out), device.id, BigInt(counter), JSON.parse(this.#named(JSON.stringify(message))));
    await mailbox.drop(device.reply_box, device.reply_key, letter);
  }
}
