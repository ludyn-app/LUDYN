// The phone's link to its computer (docs/api/phone.md section 4): pairing by a typed code or a link, then
// waiting for the user's yes on the computer. Everything goes through the mailbox; the computer decides whether a code
// is right, and the phone only shows what it saw. Once paired, src/link/sync.ts sends and fetches
// through it (ask, poll); leave() ends the pairing from this side.
//
// What the phone keeps (LinkRecord) is written through a LinkStore: on the phone that is the link table in SQLite,
// sealed with a key the Android Keystore holds (src/link/link-store.ts); in tests, memory.

import { cleanPhoneName, formatPairCode, LETTER_KIND, normalizePairCode, PAIR_SLOT_LENGTH, REPLAY_WINDOW, type PairingHello, type PairingTicket, type SealedMessage } from '../../../src/shared/phone.ts';
import { fromHex, hex, toBase64url, utf8 } from './bytes.ts';
import { sealNext, SendCounter, type CounterStore } from './counter.ts';
import { openLetter, readLetter, writeLetter, type Letter } from './letter.ts';
import { MailboxError, MailboxUnreachable, type PhoneMailbox } from './mailbox.ts';
import { HandshakeState, type KeyPair, type Primitives } from './noise.ts';
import { helloBody, pairingPrologue, pairingPsk, pairingWords, readPairLink, sameMailbox } from './pairing.ts';

/** How long the phone waits for the computer's answer to the first handshake letter. */
export const GREET_WAIT_MS = 30_000;

/**
 * Why pairing did not happen, as the phone saw it (pair-view.ts failureView says where each is shown):
 * - bad_code: the computer's answer did not open: another code;
 * - not_found: the mailbox knows no such code: mistyped, or ended;
 * - expired: the code's time was over when the phone looked it up;
 * - no_mailbox: the mailbox could not be reached;
 * - no_answer: the computer did not answer in GREET_WAIT_MS: off, or it refused;
 * - too_many: the mailbox refused more lookups for now;
 * - declined: the user said no on the computer;
 * - timed_out: the time to say yes ran out;
 * - scan_expired, scan_notours: a scanned or opened link was out of date, or not one for this app.
 */
export type PairFailure = 'bad_code' | 'not_found' | 'expired' | 'no_mailbox' | 'no_answer' | 'too_many' | 'declined' | 'timed_out' | 'scan_expired' | 'scan_notours';

export type LinkState =
  | { step: 'none' }
  /**
   * A scanned or opened link, held until the user says to pair: nothing has gone to the mailbox yet. `code` is the
   * pairing code as the computer shows it, `host` the mailbox's host; the computer's name only comes once paired.
   */
  | { step: 'confirm'; code: string; host: string; until: string }
  | { step: 'connecting' }
  | { step: 'waiting'; words: string; until: string }
  | { step: 'paired'; desk: string; deskName: string; pairedAt: string }
  | { step: 'failed'; why: PairFailure }
  | { step: 'removed'; why: 'unpaired' | 'reset' | null };

/**
 * The version of the computer's API this app was built for (src/shared/api-types.ts API_REVISION; mobile/tests/desk
 * checks that the computer takes it). A computer that has moved on answers 426.
 */
export const PHONE_REVISION = 1;

/** One answer from the computer. Applied before its letter counts as seen, so a letter whose answer could not be kept comes again. */
export type AnswerListener = (ask: string, status: number, body: unknown) => void;

/** What the phone keeps once the handshake is done (hex for bytes, decimal strings for counters). */
export interface LinkRecord {
  state: 'waiting' | 'paired';
  /** The device id: the handshake's thread, kept by the computer as this phone's id. */
  device: string;
  words: string;
  /** Until when the user may say yes (waiting). */
  until: string;
  box: string;
  readKey: string;
  deskBox: string;
  /** The code's drop key while waiting; this phone's own after the welcome. */
  deskDropKey: string;
  /** The computer's static public key, Base64url. */
  desk: string;
  deskName: string;
  pairedAt: string;
  myPrivate: string;
  myPublic: string;
  keyIn: string;
  keyOut: string;
  nextOut: string;
  highestIn: string;
  /** Counters seen within REPLAY_WINDOW of the highest. */
  seen: string[];
  /** When a letter from the computer last opened (ISO; Settings' 最後收到). Not in older records. */
  heardAt?: string;
  /**
   * The mailbox this pairing goes through, as it was when the phone paired: every call of this pairing goes there, so a
   * build with another mailbox built in pairs new computers there and leaves this one as it is. Records from before
   * this field went through the built-in one.
   */
  mailbox?: string;
}

export interface LinkStore {
  load(): LinkRecord | null;
  /** Must not return before the record is safely stored; throws when it could not be. */
  save(record: LinkRecord): void;
  clear(): void;
}

export interface LinkOptions {
  p: Primitives;
  /** The mailbox built into this app, at `mailboxUrl`: new pairings go through it. */
  mailbox: PhoneMailbox;
  mailboxUrl?: string;
  /** Reaches a pairing's own mailbox when it is not the built-in one. */
  mailboxAt?: (url: string) => PhoneMailbox;
  store: LinkStore;
  /** How this phone calls itself to the computer (cleaned there: at most 40 characters). */
  name: string;
  now?: () => number;
  /** The longest one wait for letters may last (the mailbox's limit, 25 s); tests use less. */
  waitSeconds?: number;
  /** How long to wait for the computer's answer to message 1 (GREET_WAIT_MS); tests use less. */
  greetWaitMs?: number;
  /** Takes pairing links to the test mailbox on 127.0.0.1 (plain http): debug builds and tests only, never release. */
  testLinks?: boolean;
  /** Called after every change of state. */
  onChange?: (state: LinkState) => void;
  onAnswer?: AnswerListener;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

export class Link {
  readonly #p: Primitives;
  readonly #mailbox: PhoneMailbox;
  readonly #mailboxUrl: string;
  readonly #testLinks: boolean;
  readonly #mailboxAt: ((url: string) => PhoneMailbox) | null;
  readonly #others = new Map<string, PhoneMailbox>();
  /** The try in progress came from a scanned link, not typed. */
  #scanned = false;
  /** The ticket of a link the user has not yet said to pair with (state confirm). */
  #pending: PairingTicket | null = null;
  readonly #store: LinkStore;
  readonly #name: string;
  readonly #now: () => number;
  readonly #wait: number;
  readonly #greetWait: number;
  readonly #onChange: (state: LinkState) => void;
  readonly #onAnswer: AnswerListener;
  #state: LinkState = { step: 'none' };
  #record: LinkRecord | null;
  /** The try in progress; aborted by cancel() or a new try. */
  #try: AbortController | null = null;
  /** The listening loop (waiting for the yes); stopped by pause(). */
  #listen: AbortController | null = null;
  #listening: Promise<void> | null = null;

  constructor(options: LinkOptions) {
    this.#p = options.p;
    this.#mailbox = options.mailbox;
    this.#mailboxUrl = options.mailboxUrl ?? '';
    this.#testLinks = options.testLinks === true;
    this.#mailboxAt = options.mailboxAt ?? null;
    this.#store = options.store;
    this.#name = options.name;
    this.#now = options.now ?? Date.now;
    this.#wait = Math.max(0, Math.min(25, options.waitSeconds ?? 25));
    this.#greetWait = options.greetWaitMs ?? GREET_WAIT_MS;
    this.#onChange = options.onChange ?? (() => undefined);
    this.#onAnswer = options.onAnswer ?? (() => undefined);
    this.#record = this.#store.load();
    // A pairing from before the mailbox was written down went through the one built in then: the one built in now.
    if (this.#record && this.#record.mailbox === undefined && this.#mailboxUrl !== '') {
      try {
        this.#save({ ...this.#record, mailbox: this.#mailboxUrl });
      } catch {
        // Written down next time; until then it is the built-in one all the same.
      }
    }
    if (this.#record?.state === 'paired') this.#state = { step: 'paired', desk: this.#record.desk, deskName: this.#record.deskName, pairedAt: this.#record.pairedAt };
    else if (this.#record?.state === 'waiting') this.#state = { step: 'waiting', words: this.#record.words, until: this.#record.until };
  }

  get state(): LinkState {
    return this.#state;
  }

  /** This phone's device id while it is paired: the pairing its notes belong to (NotesDb.settle). */
  get device(): string | null {
    return this.#record?.state === 'paired' ? this.#record.device : null;
  }

  /** The computer this phone is paired with: its static key and its name. Null when not paired. */
  get desk(): { key: string; name: string } | null {
    return this.#record?.state === 'paired' ? { key: this.#record.desk, name: this.#record.deskName } : null;
  }

  /** The mailbox this pairing goes through ('' for the built-in one of a record that never said). */
  get mailboxUrl(): string {
    return this.#record?.mailbox ?? this.#mailboxUrl;
  }

  /** The mailbox of this pairing. */
  #box(record: LinkRecord): PhoneMailbox {
    const url = record.mailbox;
    if (url === undefined || url === this.#mailboxUrl) return this.#mailbox;
    let other = this.#others.get(url);
    if (!other) {
      if (!this.#mailboxAt) throw new MailboxUnreachable('this pairing has a mailbox of its own, and nothing here reaches it');
      other = this.#mailboxAt(url);
      this.#others.set(url, other);
    }
    return other;
  }

  /** When the computer was last heard from; null when not yet (or not paired). */
  get heardAt(): string | null {
    return this.#record?.state === 'paired' ? (this.#record.heardAt ?? null) : null;
  }

  /** Puts one sealed ask in the computer's box. Throws MailboxError or MailboxUnreachable; after the latter it may still have arrived. */
  async ask(ask: string, method: string, path: string, body?: unknown): Promise<void> {
    const message: SealedMessage = { kind: 'ask', ask, revision: PHONE_REVISION, method, path, ...(body === undefined ? {} : { body }) };
    await this.#drops(message);
  }

  /** Fetches the computer's letters once, waiting up to `seconds` when there are none, and acts on each. */
  async poll(seconds: number, signal: AbortSignal): Promise<void> {
    const record = this.#need();
    const box = this.#box(record);
    const letters = await box.take(record.box, record.readKey, Math.min(this.#wait, seconds), signal);
    for (const one of letters) this.#receive(one.body);
    // Only after all were acted on and kept; a pairing that just ended has taken its box away.
    if (letters.length > 0 && this.#record?.box === record.box) await box.delivered(record.box, record.readKey, letters[letters.length - 1]!.id);
  }

  /** When the computer last fetched its letters (epoch ms), as the mailbox rounds it down; null when never. */
  async computerTook(): Promise<number | null> {
    const record = this.#need();
    const at = await this.#box(record).lastTake(record.deskBox, record.deskDropKey);
    const ms = at === null ? Number.NaN : Date.parse(at);
    return Number.isNaN(ms) ? null : ms;
  }

  /**
   * 「取消配對」: tells the computer with a sealed `leave`, then forgets the pairing here either way. Resolves
   * to whether the mailbox took the letter; when not, the computer still lists this phone, and the user is told so
   *. Nothing else may be sending meanwhile (Sync.unpair stops first).
   */
  async leave(): Promise<boolean> {
    const record = this.#need();
    this.pause();
    let told = false;
    try {
      await this.#drops({ kind: 'leave' });
      told = true;
    } catch {
      // Unreachable, refused, or the counter could not be written down: the pairing ends here all the same.
    }
    // The computer may have ended it meanwhile; then there is nothing left to forget.
    if (this.#record?.device !== record.device) return told;
    this.#forgetBox({ box: record.box, readKey: record.readKey }, record);
    this.#drop();
    this.#set({ step: 'none' });
    return told;
  }

  async #drops(message: SealedMessage | { kind: 'leave' }): Promise<void> {
    const record = this.#need();
    const { letter } = sealNext(this.#p, this.counter(), fromHex(record.keyOut), record.device, message);
    await this.#box(record).drop(record.deskBox, record.deskDropKey, letter);
  }

  /** The counter of this phone's sealed letters, written ahead (counter.ts). */
  counter(): SendCounter {
    const store: CounterStore = {
      read: () => BigInt(this.#need().nextOut),
      write: (next) => this.#save({ ...this.#need(), nextOut: next.toString() }),
    };
    return new SendCounter(store);
  }

  /**
   * Reads a scanned or opened link (readPairLink) and holds it for the user's yes (state confirm): a link can come from
   * anyone, and pairing with it would send this phone's notes to whoever made it, so nothing goes to the mailbox until
   * confirmPair(). Only a ticket for the mailbox built into this app is taken: any other is 「not a LUDYN pairing
   * code」. Already paired or waiting for a yes: nothing.
   */
  pairScanned(text: string): void {
    if (this.#record) return;
    this.#try?.abort();
    this.#try = null;
    this.#pending = null;
    const link = readPairLink(text, { testMailbox: this.#testLinks });
    const code = link ? normalizePairCode(link.ticket.code) : null;
    if (!link || code === null || !sameMailbox(link.ticket.mailbox, this.#mailboxUrl)) return this.#fail('scan_notours');
    const until = Date.parse(link.ticket.until);
    if (Number.isNaN(until) || until <= this.#now()) return this.#fail('scan_expired');
    this.#pending = { ...link.ticket, code };
    this.#set({ step: 'confirm', code: formatPairCode(code), host: hostPart(link.ticket.mailbox), until: link.ticket.until });
  }

  /** The user said to pair with the link pairScanned holds. Resolves when the phone waits, or failed. */
  async confirmPair(): Promise<void> {
    const ticket = this.#pending;
    if (this.#state.step !== 'confirm' || !ticket) return;
    this.#pending = null;
    if (Date.parse(ticket.until) <= this.#now()) return this.#fail('scan_expired');
    this.#scanned = true;
    try {
      await this.pairTyped(ticket.code);
    } finally {
      this.#scanned = false;
    }
  }

  /** Pairs with a typed code (any case, hyphens and spaces allowed). Resolves when the phone waits, or failed. */
  async pairTyped(typed: string): Promise<void> {
    const code = normalizePairCode(typed);
    // The screen only enables Connect with 20 symbols; anything else the mailbox would not know either.
    if (code === null) return this.#fail('not_found');
    if (this.#record?.state === 'paired') throw new Error('Already paired.');
    this.#try?.abort();
    const attempt = new AbortController();
    this.#try = attempt;
    this.#set({ step: 'connecting' });
    let own: { box: string; readKey: string } | null = null;
    let saved = false;
    try {
      const card = await this.#mailbox.lookSlot(code.slice(0, PAIR_SLOT_LENGTH));
      if (attempt.signal.aborted) return;
      if (Date.parse(card.until) <= this.#now()) return this.#fail('expired');
      own = await this.#mailbox.openBox();
      const reply = await this.#mailbox.addDropKey(own.box, own.readKey);
      if (attempt.signal.aborted) return void this.#forgetBox(own);
      const thread = hex(this.#p.random(16));
      const hello: PairingHello = { slot: code.slice(0, PAIR_SLOT_LENGTH), replyBox: own.box, replyKey: reply.dropKey };
      const helloBytes = utf8(JSON.stringify(hello));
      const mine: KeyPair = this.#p.generateKeyPair();
      const handshake = new HandshakeState(this.#p, { initiator: true, prologue: pairingPrologue(card.box, helloBytes), psk: pairingPsk(this.#p, code), s: mine });
      const first = handshake.writeMessage(new Uint8Array(0));
      await this.#mailbox.drop(card.box, card.dropKey, writeLetter({ kind: LETTER_KIND.hello, thread, counter: 0n, body: helloBody(helloBytes, first) }));
      const greet = await this.#waitForGreet(own, thread, attempt.signal);
      if (attempt.signal.aborted) return void this.#forgetBox(own);
      if (greet === null) {
        this.#forgetBox(own);
        return this.#fail('no_answer');
      }
      try {
        handshake.readMessage(greet.body);
      } catch {
        // Another code: the psk mixed in at the end of message 2 differs (or someone in the middle).
        this.#forgetBox(own);
        return this.#fail('bad_code');
      }
      const third = handshake.writeMessage(utf8(JSON.stringify({ name: this.#name })));
      const keys = handshake.transportKeys();
      const record: LinkRecord = {
        state: 'waiting',
        device: thread,
        words: pairingWords(this.#p, handshake.handshakeHash),
        until: card.until,
        box: own.box,
        readKey: own.readKey,
        deskBox: card.box,
        deskDropKey: card.dropKey,
        desk: toBase64url(handshake.remoteStatic!),
        deskName: '',
        pairedAt: '',
        myPrivate: hex(mine.privateKey),
        myPublic: hex(mine.publicKey),
        keyIn: hex(keys.receive),
        keyOut: hex(keys.send),
        nextOut: '1',
        highestIn: '0',
        seen: [],
        ...(this.#mailboxUrl !== '' ? { mailbox: this.#mailboxUrl } : {}),
      };
      // Kept before message 3 leaves: if the app stops now, it still waits for the yes when opened again.
      this.#save(record);
      saved = true;
      await this.#mailbox.drop(card.box, card.dropKey, writeLetter({ kind: LETTER_KIND.intro, thread, counter: 0n, body: third }));
      this.#set({ step: 'waiting', words: record.words, until: record.until });
      this.resume();
    } catch (error) {
      if (attempt.signal.aborted) return;
      // Nothing is kept from a try that did not reach waiting (message 3 not sent: the computer shows no phone).
      if (own) this.#forgetBox(own);
      if (saved) this.#drop();
      if (error instanceof MailboxError) {
        if (error.code === 'slot_unknown') return this.#fail('not_found');
        if (error.code === 'too_many_lookups' || error.status === 429) return this.#fail('too_many');
      }
      if (error instanceof MailboxError || error instanceof MailboxUnreachable) return this.#fail('no_mailbox');
      throw error;
    } finally {
      if (this.#try === attempt) this.#try = null;
    }
  }

  /** Gives up pairing (cancel while confirming, connecting or waiting): nothing is kept, the phone's box is removed. */
  cancel(): void {
    this.#try?.abort();
    this.#try = null;
    this.#pending = null;
    const record = this.#record;
    if (record?.state === 'paired') return;
    this.pause();
    if (record) this.#forgetBox({ box: record.box, readKey: record.readKey }, record);
    this.#drop();
    this.#set({ step: 'none' });
  }

  /** After a failure or the end of a pairing has been shown: back to no pairing. */
  dismiss(): void {
    if (this.#state.step === 'failed' || this.#state.step === 'removed') this.#set({ step: 'none' });
  }

  /** Starts (again) waiting for the computer's yes; the app calls it when it comes to the foreground. Paired, Sync does the fetching. */
  resume(): void {
    if (this.#listening || this.#record?.state !== 'waiting') return;
    const listen = new AbortController();
    this.#listen = listen;
    this.#listening = this.#listenLoop(listen.signal).finally(() => {
      if (this.#listen === listen) {
        this.#listen = null;
        this.#listening = null;
      }
    });
  }

  /** Stops listening (the app left the foreground). */
  pause(): void {
    this.#listen?.abort();
    this.#listen = null;
    this.#listening = null;
  }

  async #waitForGreet(own: { box: string; readKey: string }, thread: string, signal: AbortSignal): Promise<Letter | null> {
    const deadline = this.#now() + this.#greetWait;
    while (!signal.aborted) {
      const left = deadline - this.#now();
      if (left <= 0) return null;
      const letters = await this.#mailbox.take(own.box, own.readKey, Math.min(this.#wait, Math.ceil(left / 1000)), signal);
      let greet: Letter | null = null;
      for (const one of letters) {
        try {
          const letter = readLetter(one.body);
          if (letter.kind === LETTER_KIND.greet && letter.thread === thread) greet = letter;
        } catch {
          // not a letter: dropped
        }
      }
      if (letters.length > 0) await this.#mailbox.delivered(own.box, own.readKey, letters[letters.length - 1]!.id);
      if (greet) return greet;
    }
    return null;
  }

  async #listenLoop(signal: AbortSignal): Promise<void> {
    let pause = 1000;
    while (!signal.aborted && this.#record?.state === 'waiting') {
      const record = this.#record;
      const left = Date.parse(record.until) - this.#now();
      if (left <= 0) {
        // The computer forgets a phone nobody said yes to by then, without a letter.
        this.#forgetBox({ box: record.box, readKey: record.readKey }, record);
        this.#drop();
        this.#fail('timed_out');
        return;
      }
      try {
        await this.poll(Math.ceil(left / 1000), signal);
        pause = 1000;
      } catch {
        if (signal.aborted) return;
        await sleep(pause, signal);
        pause = Math.min(pause * 2, 30_000);
      }
    }
  }

  /** One letter from the computer: opened, checked against replays, then acted on. */
  #receive(bytes: Uint8Array): void {
    const record = this.#record;
    if (!record) return;
    let letter: Letter;
    let message: SealedMessage;
    try {
      letter = readLetter(bytes);
      if (letter.kind !== LETTER_KIND.sealed || letter.thread !== record.device) return;
      message = openLetter(this.#p, fromHex(record.keyIn), letter) as SealedMessage;
    } catch {
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    const highest = BigInt(record.highestIn);
    if (record.seen.includes(letter.counter.toString()) || letter.counter <= highest - BigInt(REPLAY_WINDOW)) return;
    const newHighest = letter.counter > highest ? letter.counter : highest;
    const seen = [...record.seen, letter.counter.toString()].filter((n) => BigInt(n) > newHighest - BigInt(REPLAY_WINDOW));
    const next: LinkRecord = { ...record, highestIn: newHighest.toString(), seen, heardAt: new Date(this.#now()).toISOString() };
    if (message.kind === 'welcome' && record.state === 'waiting') {
      if (message.device !== record.device) return;
      // The computer's name comes with the welcome once the computer sends it; none until then.
      const named = (message as { name?: unknown }).name;
      const deskName = cleanPhoneName(named);
      const paired: LinkRecord = { ...next, state: 'paired', deskDropKey: message.dropKey, deskName, pairedAt: new Date(this.#now()).toISOString() };
      this.#save(paired);
      this.#set({ step: 'paired', desk: paired.desk, deskName: paired.deskName, pairedAt: paired.pairedAt });
    } else if (message.kind === 'declined' && record.state === 'waiting') {
      this.#forgetBox({ box: record.box, readKey: record.readKey }, record);
      this.#drop();
      this.#fail('declined');
    } else if (message.kind === 'removed') {
      this.#forgetBox({ box: record.box, readKey: record.readKey }, record);
      this.#drop();
      this.#set({ step: 'removed', why: message.why ?? null });
    } else {
      // The answer is applied first, then the letter counts as seen: the app may stop in between, and then it comes
      // again and changes nothing (NotesDb.answered).
      if (message.kind === 'answer' && typeof message.ask === 'string') this.#onAnswer(message.ask, message.status, message.body);
      this.#save({ ...this.#need(), highestIn: next.highestIn, seen: next.seen, heardAt: next.heardAt! });
    }
  }

  #need(): LinkRecord {
    if (!this.#record) throw new Error('Not paired.');
    return this.#record;
  }

  #save(record: LinkRecord): void {
    this.#store.save(record);
    this.#record = record;
  }

  #drop(): void {
    this.#store.clear();
    this.#record = null;
  }

  /** Removes the phone's box: at the pairing's own mailbox once there is a record, else at the built-in one. */
  #forgetBox(own: { box: string; readKey: string }, record?: LinkRecord): void {
    let box: PhoneMailbox;
    try {
      box = record ? this.#box(record) : this.#mailbox;
    } catch {
      return;
    }
    void box.removeBox(own.box, own.readKey).catch(() => undefined);
  }

  #fail(why: PairFailure): void {
    this.#pending = null;
    // A scanned code that the mailbox or the computer does not take: there is nothing to retype, so it reads as the QR.
    const scanned = this.#scanned && (why === 'expired' || why === 'not_found') ? 'scan_expired' : this.#scanned && why === 'bad_code' ? 'scan_notours' : why;
    this.#set({ step: 'failed', why: scanned });
  }

  #set(state: LinkState): void {
    this.#state = state;
    this.#onChange(state);
  }
}

/** A mailbox address's host (and port), lower case: what the user is shown to check. */
function hostPart(url: string): string {
  const match = /^[a-z]+:\/\/([^/?#]+)/i.exec(url.trim());
  return (match ? match[1]! : url.trim()).toLowerCase();
}
