// The pairing helpers the phone needs, the phone's copy of those in src/core/phone/pairing.ts (docs/api/phone.md
// section 4): the psk from the code, the prologue, the hello letter's body, the six check digits, and reading a QR code.

import { PAIR_QR_PREFIX, PAIR_SLOT_LENGTH, type PairingTicket } from '../../../src/shared/phone.ts';
import { concat, fromBase64url, fromUtf8, readU64be, u16be, utf8 } from './bytes.ts';
import type { Primitives } from './noise.ts';

const PROLOGUE_LABEL = utf8('LUDYN phone pairing 2\0');
const PSK_LABEL = utf8('ludyn-phone-psk-v1');
const CHECK_LABEL = utf8('ludyn-phone-check-v1');

/** HKDF-SHA256 (RFC 5869), as node:crypto's hkdfSync: an empty salt is HashLen zeros. At most 255 blocks. */
export function hkdfSha256(p: Primitives, ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const prk = p.hmacSha256(salt.length === 0 ? new Uint8Array(32) : salt, ikm);
  const blocks: Uint8Array[] = [];
  let previous: Uint8Array = new Uint8Array(0);
  for (let i = 1; blocks.length * 32 < length; i++) {
    previous = p.hmacSha256(prk, concat(previous, info, new Uint8Array([i])));
    blocks.push(previous);
  }
  return concat(...blocks).slice(0, length);
}

/** The Noise psk of a normalized code: its last 16 symbols through HKDF, the slot (first 4) as salt. */
export function pairingPsk(p: Primitives, code: string): Uint8Array {
  return hkdfSha256(p, utf8(code.slice(PAIR_SLOT_LENGTH)), utf8(code.slice(0, PAIR_SLOT_LENGTH)), PSK_LABEL, 32);
}

/** Both sides mix this in first: the computer's box and the hello's exact bytes. */
export function pairingPrologue(box: string, hello: Uint8Array): Uint8Array {
  const boxBytes = utf8(box);
  return concat(PROLOGUE_LABEL, u16be(boxBytes.length), boxBytes, hello);
}

/** A hello letter's body: the hello's length (2 bytes), the hello (JSON), then Noise message 1. */
export function helloBody(hello: Uint8Array, message: Uint8Array): Uint8Array {
  return concat(u16be(hello.length), hello, message);
}

/** Six digits both screens show after the handshake (phone.md 9). */
export function pairingWords(p: Primitives, handshakeHash: Uint8Array): string {
  const bytes = hkdfSha256(p, handshakeHash, new Uint8Array(0), CHECK_LABEL, 8);
  return String(readU64be(bytes, 0) % 1_000_000n).padStart(6, '0');
}

/** A QR code's text, or null when it is not a LUDYN pairing code. The computer still decides whether it is valid. */
export function readTicket(text: string): PairingTicket | null {
  if (!text.startsWith(PAIR_QR_PREFIX)) return null;
  try {
    const ticket = JSON.parse(fromUtf8(fromBase64url(text.slice(PAIR_QR_PREFIX.length)))) as Partial<PairingTicket>;
    if (typeof ticket.mailbox !== 'string' || typeof ticket.code !== 'string' || typeof ticket.desk !== 'string' || typeof ticket.until !== 'string') return null;
    return ticket as PairingTicket;
  } catch {
    return null;
  }
}

/**
 * The ways a pairing ticket reaches the phone (pairing in three steps): the computer's QR code is a link to its
 * mailbox, `https://<mailbox>/pair#<ticket>`, which the system camera opens in LUDYN (Android App Links); the mailbox's
 * page for that link hands it on as `ludyn://pair?t=<ticket>` when the link opened in the browser instead; and the
 * older `LUDYN-PAIR-2.<ticket>`. The ticket is in the fragment, which a browser never sends: the mailbox never sees the
 * code. URL is not used: React Native's is incomplete.
 */
export interface PairLink {
  ticket: PairingTicket;
  /** The host the link named (links to the mailbox only), which must be the ticket's own mailbox. */
  host: string | null;
}

/**
 * https; plain http only to 127.0.0.1, the computer's own test mailbox, and only when the caller says so (a debug
 * build or a test). A release build takes https links only, as it takes only an https mailbox
 * (plugins/with-ludyn-android.js: plain http is never built into a release).
 */
const MAILBOX_LINK = /^(https:\/\/([A-Za-z0-9.-]+(?::\d{1,5})?)|http:\/\/(127\.0\.0\.1(?::\d{1,5})?))\/pair\/?#([A-Za-z0-9_-]+)$/;
const APP_LINK = /^ludyn:\/\/pair\/?\?t=([A-Za-z0-9_-]+)$/;

export function readPairLink(text: string, options: { testMailbox?: boolean } = {}): PairLink | null {
  const t = text.trim();
  const link = MAILBOX_LINK.exec(t);
  if (link) {
    if (link[3] !== undefined && options.testMailbox !== true) return null;
    const ticket = readTicket(PAIR_QR_PREFIX + link[4]);
    const origin = link[1]!.toLowerCase();
    return ticket && ticket.mailbox.trim().replace(/\/+$/, '').toLowerCase() === origin ? { ticket, host: (link[2] ?? link[3])!.toLowerCase() } : null;
  }
  const app = APP_LINK.exec(t);
  if (app) {
    const ticket = readTicket(PAIR_QR_PREFIX + app[1]);
    return ticket ? { ticket, host: null } : null;
  }
  const old = readTicket(t);
  return old ? { ticket: old, host: null } : null;
}

/** An https address's host (and port), lower case; null for anything else. */
export function hostOf(url: string): string | null {
  const match = /^https:\/\/([A-Za-z0-9.-]+(?::\d{1,5})?)(?:[/?#]|$)/.exec(url.trim());
  return match ? match[1]!.toLowerCase() : null;
}

/** Two mailbox addresses are the same one: the same address but for case in the host and a trailing slash. */
export function sameMailbox(a: string, b: string): boolean {
  const norm = (url: string) => {
    const t = url.trim().replace(/\/+$/, '');
    const m = /^([a-z]+:\/\/)([^/]+)(.*)$/i.exec(t);
    return m ? m[1]!.toLowerCase() + m[2]!.toLowerCase() + m[3] : t;
  };
  return a.trim() !== '' && norm(a) === norm(b);
}
