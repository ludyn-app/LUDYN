// The phone: what this computer, the phone app and the mailbox agree on. Kept apart from core, with no Node modules, so
// the phone app and the tests' fake phone read the same numbers, names and checks.

// ── Pairing ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A pairing QR code and its typed code stop working this long after they were made. */
export const PAIR_OFFER_MINUTES = 10;
/** A pairing code is void after this many handshakes on it that did not finish. */
export const PAIR_OFFER_TRIES = 5;
/** Crockford base32: digits and letters without I, L, O, U, so none is mistaken for another. */
export const PAIR_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/**
 * 20 symbols, shown as 5 groups of 4: the first 4 (20 bits) name the slot at the one shared mailbox, the other 16 (80
 * bits) are the secret, the psk.
 */
export const PAIR_CODE_LENGTH = 20;
export const PAIR_SLOT_LENGTH = 4;
/** What a pairing QR code's text starts with; the rest is Base64url JSON (PairingTicket). */
export const PAIR_QR_PREFIX = 'LUDYN-PAIR-2.';

/**
 * A typed code as the computer reads it: case does not matter, I and L are 1, O is 0, hyphens and spaces are
 * dropped. Null when what is left is not 20 symbols of the alphabet.
 */
export function normalizePairCode(input: string): string | null {
  const code = input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  if (code.length !== PAIR_CODE_LENGTH) return null;
  for (const symbol of code) if (!PAIR_CODE_ALPHABET.includes(symbol)) return null;
  return code;
}

/** "ABCD-EFGH-JKMN-PQRS-TVWX": how the code is shown. */
export function formatPairCode(code: string): string {
  return code.match(/.{1,4}/g)!.join('-');
}

/** What the QR code carries: the same code that can be typed, plus this computer's public key. */
export interface PairingTicket {
  /** The mailbox's address: the product's one mailbox, which the phone app also has built in. */
  mailbox: string;
  /** The 20-symbol code, normalized. */
  code: string;
  /** This computer's static X25519 public key, Base64url of the 32 bytes: the phone stops if the handshake gives another. */
  desk: string;
  /** When the code stops working (ISO time; the phone shows it, the computer decides). */
  until: string;
}

/** What the mailbox hands out for a slot (the code's first 4 symbols): where to send the first handshake letter. */
export interface SlotCard {
  /** This computer's box at the mailbox. */
  box: string;
  /** A drop key for that box that works only while this code does. */
  dropKey: string;
  until: string;
}

/**
 * The first handshake letter's plain part: which code is meant and where to answer. Its exact bytes are mixed into the
 * Noise prologue on both sides, so changing any of it breaks the handshake.
 */
export interface PairingHello {
  slot: string;
  /** The phone's own box, and a drop key for it that only this computer gets. */
  replyBox: string;
  replyKey: string;
}

/** The last handshake message's payload (encrypted): how the phone calls itself. */
export interface PairingIntro {
  name: string;
}

/** A phone's name is outside text: at most 40 characters, no control characters or line breaks. */
export const PHONE_NAME_MAX = 40;

/** The name as kept and shown: plain text only, never used to decide anything. Empty when nothing is left. */
export function cleanPhoneName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, PHONE_NAME_MAX).join('').trim();
}

// ── Letters ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// A letter is what goes into a box. Binary (src/core/phone/letter.ts):
//   "LDYL" | version 1 | kind | thread (16 bytes) | counter (8 bytes, big-endian) | body
// The first 30 bytes are the letter's head; a sealed letter's head is its additional data, so no part can be changed.

export const LETTER_MAGIC = 'LDYL';
export const LETTER_VERSION = 1;
export const LETTER_HEAD_BYTES = 30;
/** The largest letter a box takes (the mailbox refuses bigger ones; a note is at most a few KB). */
export const LETTER_MAX_BYTES = 64 * 1024;

export const LETTER_KIND = {
  /** Noise message 1, phone → computer; thread = an id the phone picks for this try. Body: the hello, then message 1. */
  hello: 0x11,
  /** Noise message 2, computer → phone; same thread. */
  greet: 0x12,
  /** Noise message 3, phone → computer; same thread. */
  intro: 0x13,
  /** A sealed message after pairing; thread = the device id the computer gave the phone. */
  sealed: 0x20,
} as const;
export type LetterKind = (typeof LETTER_KIND)[keyof typeof LETTER_KIND];

/** Sealed letters older than this many counters below the highest seen are refused (replays and very late ones). */
export const REPLAY_WINDOW = 256;

/** What is inside a sealed letter (JSON). */
export type SealedMessage =
  /** Phone → computer: one call of the local API, only those on PHONE_ROUTES. */
  | { kind: 'ask'; ask: string; revision: number; method: string; path: string; body?: unknown }
  /** Computer → phone: the answer to one ask. */
  | { kind: 'answer'; ask: string; status: number; body?: unknown }
  /** Computer → phone: the user said yes; from now on the phone uses `device` and its own drop key. */
  | {
      kind: 'welcome';
      device: string;
      dropKey: string;
      desk: string;
      /** This computer's name (docs/api/phone.md §3): the setting phone.computerName, or Windows' computer name;
       * outside text, at most PHONE_NAME_MAX characters, only ever inside a sealed letter. */
      name?: string;
    }
  /** Computer → phone: the user said no. */
  | { kind: 'declined' }
  /**
   * Computer → phone: this phone is no longer paired; the keys are gone on the computer. `why`: 'unpaired' (the user
   * removed this phone) or 'reset' (the user made a new box after the mailbox no longer found the old one). The phone
   * says it neutrally either way: the pairing has ended, scan a new code to go on.
   */
  | { kind: 'removed'; why?: 'unpaired' | 'reset' }
  /**
   * Phone → computer (docs/api/phone.md §3): the user cancelled the pairing on the phone. The computer forgets that
   * phone as when the user removes it (keys gone, its notes stay in the drawer), answers nothing, and puts one line on
   * My Desk. Only a letter that opens with that phone's own keys counts: it is sealed like any other.
   */
  | { kind: 'leave' };

/**
 * The only calls a phone may make, first version: send notes (add, change the text, settle a clash, take its own off
 * the phone) and read its own notes' state and labels. Anything else is refused with 403 `not_for_phone` before it
 * reaches the API.
 */
export const PHONE_ROUTES: readonly { method: string; path: string }[] = [
  { method: 'POST', path: '/phone/notes' },
  { method: 'POST', path: '/phone/notes/keep' },
  { method: 'POST', path: '/phone/notes/forget' },
  { method: 'GET', path: '/phone/notes' },
];

// ── Notes ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// One format for the phone's own notebook and for what it sends here, so nothing is converted when the phone is
// paired. On this computer a note lands in the drawer.

/** As long as a drawer note's text may be. */
export const PHONE_NOTE_TEXT_MAX = 2000;
/** A note's id is chosen on the phone when it is first written (a UUID, or anything of these symbols). */
export const PHONE_NOTE_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Where a note is, as the phone's stamp says (never "offline" or "waiting to sync"). */
export type PhoneNoteStamp = 'onlyHere' | 'inMailbox' | 'arrived';

/** The labels the computer put on a note, by name only (no ids, no paths). */
export interface PhoneNoteTags {
  project: string | null;
  to: string | null;
  remindAt: string | null;
}

/** A note as the phone keeps it. */
export interface PhoneNoteRecord {
  id: string;
  text: string;
  /** When it was first written on the phone (ISO time; shown, never trusted for order). */
  writtenAt: string;
  editedAt: string;
  stamp: PhoneNoteStamp;
  /** The computer's text revision this text is based on: 0 until the note has reached the computer. */
  base: number;
  tags: PhoneNoteTags | null;
  /** Both sides changed the text: the computer's version, to choose between. */
  conflict: { deskText: string; deskRev: number } | null;
}

/** POST /phone/notes: a new note, or its changed text. The same fields as the record, so nothing is converted. */
export type PhoneNoteWrite = Pick<PhoneNoteRecord, 'id' | 'text' | 'writtenAt' | 'base'>;

/** POST /phone/notes/keep: which text a clash keeps. "both": the note keeps the phone's, a new card gets the computer's. */
export interface PhoneNoteKeep {
  id: string;
  keep: 'phone' | 'desk' | 'both';
}

/**
 * A note as the phone may see it (GET /phone/notes, and the answer to a write). Once the computer has handed the note
 * on (made it work for a member, or put it away), only `id` and `stamp` are left.
 */
export interface PhoneNoteStatus {
  id: string;
  stamp: 'arrived';
  /**
   * The computer had already handed the note on when the phone's last change came: that change is kept on the computer
   * but did not change the note. The phone says so.
   */
  notSent?: true;
  textRev?: number;
  tags?: PhoneNoteTags;
  conflict?: { deskText: string; deskRev: number } | null;
}

/**
 * The computer's checks on a note from the phone, also for the phone app before it saves one: null when it is fine,
 * otherwise the error code the computer answers with.
 */
export function phoneNoteProblem(write: unknown): 'invalid_note' | 'empty_note' | 'note_too_long' | null {
  if (typeof write !== 'object' || write === null) return 'invalid_note';
  const note = write as Record<string, unknown>;
  if (typeof note['id'] !== 'string' || !PHONE_NOTE_ID.test(note['id'])) return 'invalid_note';
  if (typeof note['text'] !== 'string') return 'invalid_note';
  if (typeof note['writtenAt'] !== 'string' || Number.isNaN(Date.parse(note['writtenAt']))) return 'invalid_note';
  if (!Number.isSafeInteger(note['base']) || (note['base'] as number) < 0) return 'invalid_note';
  if (note['text'].trim() === '') return 'empty_note';
  if ([...note['text']].length > PHONE_NOTE_TEXT_MAX) return 'note_too_long';
  return null;
}

// ── The window's view ───────────────────────────────────────────────────────────────────────────────────────────────

export type PhoneDeviceState = 'waiting' | 'paired';

export interface PhoneDevice {
  id: string;
  /** Outside text: show as plain text only. May be empty (show 「手機」). */
  name: string;
  state: PhoneDeviceState;
  /** Six digits both screens show while pairing: the user compares them. */
  words: string;
  askedAt: string;
  /** A waiting phone can be approved until then (the code's 10 minutes). */
  approveBy: string | null;
  pairedAt: string | null;
  /**
   * Who pressed 「同意」: 'person', or 'session' when a session pressed it on the user's yes in the
   * conversation; shown on the device's row in 設定 › 手機. Null while waiting.
   */
  approvedBy: 'person' | 'session' | null;
  lastSeenAt: string | null;
  /**
   * The phone's fingerprint: the first 8 bytes of SHA-256 over its static public key, as 4 groups of 4 hex digits
   * ("7F3A 91C2 0D4E 5B86"). Shown while asking for a yes; the phone can show the same.
   */
  fingerprint: string;
  /** How many of its notes came into the drawer. */
  notes: number;
}

/**
 * Whether this computer can reach the mailbox right now. 'off': no mailbox is set up in this build. 'refused': the
 * mailbox turns this computer away and says so (a limit: 429 and its code). 'nowatch': the mailbox and the box
 * answer, but the watch does not open, and why cannot be told (a network that blocks WebSockets, or the mailbox).
 * Neither is 「連不上」.
 */
export type MailboxLink = 'off' | 'idle' | 'connecting' | 'up' | 'down' | 'refused' | 'nowatch';

export interface PhoneOffer {
  offer: string;
  /** The text to put in the QR code. */
  qr: string;
  /** The code to type, as shown: 5 groups of 4. */
  code: string;
  expiresAt: string;
}

/** Why the mailbox cannot be reached: this computer has no network ('net') or the mailbox does not answer ('svc'). */
export type MailboxDown = 'net' | 'svc';

export interface PhoneState {
  link: MailboxLink;
  /** The last time this computer reached the mailbox (ISO), or null. */
  checkedAt: string | null;
  /** While it cannot: since when, and why as far as this computer can tell. */
  downSince: string | null;
  downWhy: MailboxDown | null;
  /** While the link is 'refused': since when (downSince) and the mailbox's code, e.g. too_many_watches. */
  refusedCode: string | null;
  /**
   * Since when the mailbox answers 401 wrong_key for this computer's box: it may be gone. Nothing is removed;
   * the user's new QR code resets the box (and the phones pair again). Null again when the box answers.
   */
  boxMissingAt: string | null;
  /** Since when /v1/up gives another mailbox's id: another mailbox behind the same address. Nothing is removed either. */
  mailboxChangedAt: string | null;
  /** When the watch was last replaced (something else holds the read key); null once a watch has held a while. */
  replacedAt: string | null;
  offer: { offer: string; code: string; expiresAt: string; triesLeft: number } | null;
  /** The newest code, open or not: 'used' (a phone finished the handshake), 'void' (5 tries), 'ended' (expired, cancelled). */
  lastOffer: { offer: string; state: 'open' | 'used' | 'void' | 'ended'; expiresAt: string } | null;
  devices: PhoneDevice[];
  /** Phones that cancelled their pairing themselves, until the user puts the desk line away (oldest first). */
  left: PhoneLeft[];
}

/** A phone that sent `leave`: the line on My Desk 「『{name}』取消了配對。」. */
export interface PhoneLeft {
  id: string;
  /** The phone's name as it was kept (outside text; may be empty). */
  name: string;
  leftAt: string;
}

/** A phone note in the drawer, as the window's 設定 › 手機 and the drawer see its phone side (GET /phone/inbox). */
export interface PhoneInboxNote {
  noteId: string;
  deviceId: string;
  phoneNoteId: string;
  revs: { text: number; project: number; to: number; remind: number };
  /** The phone's text, when both sides changed it. */
  conflict: { phoneText: string; raisedAt: string } | null;
  /** The phone took it off its own list (the note stays here). */
  forgottenOnPhone: boolean;
  /** Text the phone sent after the note was handed on: kept here, not applied. */
  lateEdit: { text: string; at: string } | null;
  writtenAt: string;
  arrivedAt: string;
}
