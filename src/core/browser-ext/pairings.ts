import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { newId } from '../ids.ts';
import { notFound } from '../errors.ts';
import { GATE_PER_MINUTE, GATE_PER_SECOND, PAIR_CODE_ALPHABET, PAIR_CODE_LENGTH, PAIR_CODE_MINUTES, PAIR_CODE_TRIES, normalizeCode, type GateBrowser } from '../../shared/browser-ext.ts';

// Pairing LUDYN with the browser extension:
// - one code at a time, 8 characters, once, 10 minutes, 5 wrong tries; taken only while LUDYN's code dialog is open;
// - a paired browser gets a long key; LUDYN keeps only its SHA-256 hash;
// - unpairing ends the key at once; that key is then told "the pairing was cancelled", any other key "pair first";
// - before it sends anything, the extension asks LUDYN to prove it knows the key: LUDYN answers
//   HMAC-SHA256(SHA-256(key), challenge) from the hash it keeps; the key itself never goes in either direction.

export interface BrowserPairing {
  id: string;
  browser: GateBrowser;
  pairedAt: string;
  lastSentAt: string | null;
}

export interface PairingCode {
  code: string;
  expiresAt: string;
}

interface PairingRow {
  id: string;
  browser: string;
  key_hash: string;
  paired_at: string;
  last_sent_at: string | null;
  unpaired_at: string | null;
}

const hashOf = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex');

export class BrowserPairings {
  readonly #db: DatabaseSync;
  readonly #clock: () => number;
  readonly #changed: (what: { paired?: GateBrowser }) => void;
  #code: { value: string; expiresAt: number; wrong: number } | null = null;
  /** When each paired browser sent its last adds (for the per-second and per-minute limits; memory only). */
  readonly #sent = new Map<string, number[]>();

  constructor(db: DatabaseSync, deps: { clock?: () => number; changed?: (what: { paired?: GateBrowser }) => void } = {}) {
    this.#db = db;
    this.#clock = deps.clock ?? Date.now;
    this.#changed = deps.changed ?? (() => undefined);
  }

  /** LUDYN's code dialog opened (or asked for a new one): a fresh code; the one before no longer works. */
  openCode(): PairingCode {
    let value = '';
    for (let i = 0; i < PAIR_CODE_LENGTH; i++) value += PAIR_CODE_ALPHABET[randomInt(PAIR_CODE_ALPHABET.length)];
    const expiresAt = this.#clock() + PAIR_CODE_MINUTES * 60_000;
    this.#code = { value, expiresAt, wrong: 0 };
    return { code: value, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** The dialog closed: its code stops working even before it expires. */
  closeCode(): void {
    this.#code = null;
  }

  /**
   * A code typed into the extension. Only called once the request is known to come from the extension (the gate checks
   * Origin first), so wrong tries from anywhere else never use up the user's code.
   */
  pair(rawCode: string, browser: GateBrowser): { key: string; id: string } | null {
    const code = this.#code;
    if (!code || this.#clock() >= code.expiresAt) {
      this.#code = null;
      return null;
    }
    const typed = Buffer.from(normalizeCode(rawCode).padEnd(PAIR_CODE_LENGTH, '\u0000').slice(0, 64), 'utf8');
    const wanted = Buffer.from(code.value, 'utf8');
    if (typed.length !== wanted.length || !timingSafeEqual(typed, wanted)) {
      code.wrong += 1;
      if (code.wrong >= PAIR_CODE_TRIES) this.#code = null;
      return null;
    }
    this.#code = null;
    const key = randomBytes(32).toString('base64url');
    const id = newId('bpr');
    this.#db.prepare('INSERT INTO browser_pairings (id, browser, key_hash, paired_at) VALUES (?, ?, ?, ?)').run(id, browser, hashOf(key), new Date(this.#clock()).toISOString());
    this.#changed({ paired: browser });
    return { key, id };
  }

  /** Whether a key is a paired browser's, one whose pairing was cancelled, or unknown. Only its hash is looked up. */
  check(key: string | null): { state: 'paired'; pairing: BrowserPairing } | { state: 'cancelled' } | { state: 'unknown' } {
    if (!key || key.length > 200) return { state: 'unknown' };
    const row = this.#db.prepare('SELECT * FROM browser_pairings WHERE key_hash = ?').get(hashOf(key)) as PairingRow | undefined;
    if (!row) return { state: 'unknown' };
    if (row.unpaired_at !== null) return { state: 'cancelled' };
    return { state: 'paired', pairing: present(row) };
  }

  /**
   * The extension's challenge: its pairing's public ID and a random value, never the key. A pairing that is still on
   * gets HMAC-SHA256 with the SHA-256 of its key (the hash LUDYN keeps) as the HMAC key, in hex; only LUDYN and that
   * browser can make it. The ID only says which pairing; it opens nothing.
   */
  prove(pairingId: string, challenge: string): { state: 'paired'; proof: string } | { state: 'cancelled' } | { state: 'unknown' } {
    const row = this.#db.prepare('SELECT * FROM browser_pairings WHERE id = ?').get(pairingId) as PairingRow | undefined;
    if (!row) return { state: 'unknown' };
    if (row.unpaired_at !== null) return { state: 'cancelled' };
    return { state: 'paired', proof: createHmac('sha256', Buffer.from(row.key_hash, 'hex')).update(challenge, 'utf8').digest('hex') };
  }

  /** The adds this browser may still make now (one a second, 30 a minute); counts this one when allowed. */
  take(pairingId: string): boolean {
    const now = this.#clock();
    const recent = (this.#sent.get(pairingId) ?? []).filter((at) => now - at < 60_000);
    if (recent.filter((at) => now - at < 1000).length >= GATE_PER_SECOND || recent.length >= GATE_PER_MINUTE) {
      this.#sent.set(pairingId, recent);
      return false;
    }
    recent.push(now);
    this.#sent.set(pairingId, recent);
    return true;
  }

  sent(pairingId: string): void {
    this.#db.prepare('UPDATE browser_pairings SET last_sent_at = ? WHERE id = ?').run(new Date(this.#clock()).toISOString(), pairingId);
    this.#changed({});
  }

  list(): BrowserPairing[] {
    return (this.#db.prepare('SELECT * FROM browser_pairings WHERE unpaired_at IS NULL ORDER BY paired_at').all() as unknown as PairingRow[]).map(present);
  }

  unpair(pairingId: string): void {
    const done = this.#db.prepare('UPDATE browser_pairings SET unpaired_at = ? WHERE id = ? AND unpaired_at IS NULL').run(new Date(this.#clock()).toISOString(), pairingId);
    if (done.changes === 0) throw notFound('pairing_not_found', 'No paired browser has this ID.');
    this.#sent.delete(pairingId);
    this.#changed({});
  }
}

function present(row: PairingRow): BrowserPairing {
  return { id: row.id, browser: row.browser === 'Edge' ? 'Edge' : 'Chrome', pairedAt: row.paired_at, lastSentAt: row.last_sent_at };
}
