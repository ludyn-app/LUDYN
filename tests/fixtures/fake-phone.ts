// A stand-in phone for tests: plays the phone's side of pairing and of sealed letters through the mailbox, the way the
// phone app will. Never part of LUDYN; it lives under tests/ only.
//
//   const phone = new FakePhone('Test phone');
//   await phone.scan(qrText);                       Noise XXpsk2 through the mailbox; then 'waiting'
//   await phone.type(mailboxUrl, 'ABCD-EFGH-…');    the same with a typed code (no computer key to check)
//   await phone.until('paired');                    after the user said yes on the computer
//   const answer = await phone.ask('POST', '/phone/notes', body);
//   phone.goOffline(); phone.queue(...); phone.goOnline();
//   phone.sentLetters                               every letter it dropped (tests replay or change one)
//   await phone.stop();

import { randomBytes, randomUUID } from 'node:crypto';
import { API_REVISION } from '../../src/shared/api-types.ts';
import { LETTER_KIND, normalizePairCode, PAIR_SLOT_LENGTH, REPLAY_WINDOW, type PairingHello, type SealedMessage } from '../../src/shared/phone.ts';
import { openLetter, readLetter, sealLetter, writeLetter, type Letter } from '../../src/core/phone/letter.ts';
import { mailboxAt, type MailboxClient } from '../../src/core/phone/mailbox.ts';
import { generateKeyPair, HandshakeState, type KeyPair } from '../../src/core/phone/noise.ts';
import { helloBody, pairingPrologue, pairingPsk, pairingWords, readTicket } from '../../src/core/phone/pairing.ts';

export type FakePhoneState = 'new' | 'greeted' | 'waiting' | 'paired' | 'declined' | 'removed' | 'failed';

export interface Answer {
  status: number;
  body?: any;
}

interface Waiting {
  message: Extract<SealedMessage, { kind: 'ask' }>;
  resolve(answer: Answer): void;
  sent: boolean;
}

export class FakePhone {
  /** A string the code keeps: scripts/check-formal-build.mjs fails a formal build that carries this file. */
  static readonly marker = 'LUDYN_FAKE_PHONE';
  readonly name: string;
  readonly keys: KeyPair = generateKeyPair();
  state: FakePhoneState = 'new';
  /** Why the computer said this phone is no longer paired (the removed letter's why). */
  removedWhy: 'unpaired' | 'reset' | null = null;
  /** The computer's name from its welcome, or null when the welcome had none. */
  deskName: string | null = null;
  /** Why pairing failed, when it did. */
  failure = '';
  words = '';
  /** Every letter this phone dropped, in order. */
  readonly sentLetters: Buffer[] = [];
  /** Sealed letters from the computer that did not open or were seen before. */
  refused = 0;
  /** Why dropping a letter failed (the mailbox refused this phone's key, or could not be reached). */
  readonly dropFailures: string[] = [];
  /** Tests only: ask while still waiting for the computer's yes (a real phone waits). */
  sendBeforeWelcome = false;
  /** Tests only: drop this phone's letters with another phone's drop key (to reach core past the mailbox's check). */
  relay: FakePhone | null = null;

  #mailbox: MailboxClient | null = null;
  /** The computer's public key from the QR code (Base64url); null when the code was typed. */
  #deskPin: string | null = null;
  #deskBox = '';
  #box = '';
  #readKey = '';
  #replyKey = '';
  #thread = '';
  #handshake: HandshakeState | null = null;
  #keyIn: Buffer | null = null;
  #keyOut: Buffer | null = null;
  #nextOut = 1n;
  #deskDropKey = '';
  #seen = new Set<bigint>();
  #highestIn = 0n;
  #online = true;
  #stop = new AbortController();
  #listening: Promise<void> | null = null;
  #waiting = new Map<string, Waiting>();
  #stateWaiters: Array<() => void> = [];

  constructor(name = 'Test phone') {
    this.name = name;
  }

  get device(): string {
    return this.#thread;
  }

  /** Scans a QR code and starts the handshake. `code` and `desk` replace what the QR code says (negative tests). */
  async scan(qr: string, change: { code?: string; desk?: string } = {}): Promise<void> {
    const ticket = readTicket(qr);
    await this.#start(ticket.mailbox, change.code ?? ticket.code, change.desk ?? ticket.desk);
  }

  /** Types a pairing code (any case, with or without hyphens) and starts the handshake. */
  async type(mailbox: string, typed: string): Promise<void> {
    const code = normalizePairCode(typed);
    if (code === null) {
      this.#setState('failed', 'not a pairing code');
      return;
    }
    await this.#start(mailbox, code, null);
  }

  async #start(mailbox: string, code: string, deskPin: string | null): Promise<void> {
    this.#mailbox = mailboxAt(mailbox);
    this.#deskPin = deskPin;
    let card;
    try {
      card = await this.#mailbox.lookSlot(code.slice(0, PAIR_SLOT_LENGTH));
    } catch (error) {
      this.#setState('failed', `slot: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.#deskBox = card.box;
    this.#deskDropKey = card.dropKey;
    const box = await this.#mailbox.openBox();
    this.#box = box.box;
    this.#readKey = box.readKey;
    const reply = await this.#mailbox.addDropKey(this.#box, this.#readKey);
    this.#replyKey = reply.dropKey;
    this.#thread = randomBytes(16).toString('hex');
    const hello: PairingHello = { slot: code.slice(0, PAIR_SLOT_LENGTH), replyBox: this.#box, replyKey: this.#replyKey };
    const helloBytes = Buffer.from(JSON.stringify(hello), 'utf8');
    this.#handshake = new HandshakeState({ initiator: true, prologue: pairingPrologue(card.box, helloBytes), psk: pairingPsk(code), s: this.keys });
    const message = this.#handshake.writeMessage(Buffer.alloc(0));
    this.#listen();
    await this.#drop(writeLetter({ kind: LETTER_KIND.hello, thread: this.#thread, counter: 0n, body: helloBody(helloBytes, message) }));
  }

  /** Resolves once the phone is in `state` (or throws after `ms`). */
  async until(state: FakePhoneState, ms = 8000): Promise<void> {
    const deadline = Date.now() + ms;
    while (this.state !== state) {
      if (Date.now() > deadline) throw new Error(`The fake phone is ${this.state} (${this.failure}), not ${state}.`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50);
        this.#stateWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** One API call through the mailbox; sent now when online, else when the phone is online again. */
  ask(method: string, path: string, body?: unknown, revision = API_REVISION): Promise<Answer> {
    const message: Extract<SealedMessage, { kind: 'ask' }> = { kind: 'ask', ask: randomUUID(), revision, method, path, ...(body === undefined ? {} : { body }) };
    return new Promise<Answer>((resolve) => {
      this.#waiting.set(message.ask, { message, resolve, sent: false });
      void this.#flush();
    });
  }

  /** Sends a note: a new one (base 0), or its changed text on the computer's revision `base`. */
  writeNote(text: string, id: string = randomUUID(), base = 0): Promise<Answer> {
    return this.ask('POST', '/phone/notes', { id, text, writtenAt: new Date().toISOString(), base });
  }

  /** When the computer last came for its letters, as the mailbox tells a paired phone (rounded down to 5 minutes). */
  lastTake(): Promise<string | null> {
    return this.#mailbox!.lastTake(this.#deskBox, this.#deskDropKey);
  }

  /** Asks that were made but not answered yet. */
  get unanswered(): number {
    return this.#waiting.size;
  }

  goOffline(): void {
    this.#online = false;
  }

  goOnline(): void {
    this.#online = true;
    void this.#flush();
  }

  /** Seals a message with this phone's key as the next letter, without sending it (tests drop it themselves). */
  sealNext(message: unknown): Buffer {
    if (!this.#keyOut) throw new Error('Not paired.');
    const letter = sealLetter(this.#keyOut, this.#thread, this.#nextOut, message);
    this.#nextOut++;
    return letter;
  }

  /** The phone's 取消配對: a sealed leave, as the next letter. A real phone forgets its keys right after. */
  async leave(): Promise<void> {
    await this.dropRaw(this.sealNext({ kind: 'leave' }));
  }

  /** Drops raw bytes into the computer's box with this phone's drop key. */
  async dropRaw(bytes: Buffer): Promise<void> {
    await this.#mailbox!.drop(this.#deskBox, this.#deskDropKey, bytes);
  }

  get deskBox(): string {
    return this.#deskBox;
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#listening?.catch(() => undefined);
  }

  #setState(state: FakePhoneState, failure = ''): void {
    this.state = state;
    if (failure) this.failure = failure;
    for (const wake of this.#stateWaiters.splice(0)) wake();
  }

  async #drop(bytes: Buffer): Promise<void> {
    this.sentLetters.push(bytes);
    if (this.relay) await this.relay.dropRaw(bytes);
    else await this.#mailbox!.drop(this.#deskBox, this.#deskDropKey, bytes);
  }

  async #flush(): Promise<void> {
    const mayAsk = this.state === 'paired' || (this.sendBeforeWelcome && this.state === 'waiting');
    if (!this.#online || !mayAsk) return;
    for (const waiting of this.#waiting.values()) {
      if (waiting.sent) continue;
      waiting.sent = true;
      try {
        await this.#drop(this.sealNext(waiting.message));
      } catch (error) {
        waiting.sent = false;
        this.dropFailures.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  #listen(): void {
    this.#listening ??= (async () => {
      while (!this.#stop.signal.aborted) {
        if (!this.#online) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          continue;
        }
        try {
          const letters = await this.#mailbox!.take(this.#box, this.#readKey, 2, this.#stop.signal);
          for (const one of letters) {
            await this.#handle(readLetter(one.body));
            await this.#mailbox!.delivered(this.#box, this.#readKey, one.id);
          }
        } catch {
          if (this.#stop.signal.aborted) return;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
    })();
  }

  async #handle(letter: Letter): Promise<void> {
    if (letter.kind === LETTER_KIND.greet && this.state === 'new' && letter.thread === this.#thread) {
      try {
        this.#handshake!.readMessage(letter.body);
      } catch {
        // A wrong code (another psk), or someone in the middle who does not know it.
        this.#setState('failed', 'greet did not open');
        return;
      }
      // By QR code: the static key the computer sent must be the one in the QR code.
      if (this.#deskPin !== null && this.#handshake!.remoteStatic!.toString('base64url') !== this.#deskPin) {
        this.#setState('failed', 'not the computer of the QR code');
        return;
      }
      this.#setState('greeted');
      const intro = this.#handshake!.writeMessage(Buffer.from(JSON.stringify({ name: this.name }), 'utf8'));
      const keys = this.#handshake!.transportKeys();
      this.#keyIn = keys.receive;
      this.#keyOut = keys.send;
      this.words = pairingWords(this.#handshake!.handshakeHash);
      await this.#drop(writeLetter({ kind: LETTER_KIND.intro, thread: this.#thread, counter: 0n, body: intro }));
      this.#setState('waiting');
      return;
    }
    if (letter.kind !== LETTER_KIND.sealed || !this.#keyIn || letter.thread !== this.#thread) {
      this.refused++;
      return;
    }
    let message: SealedMessage;
    try {
      message = openLetter(this.#keyIn, letter) as SealedMessage;
    } catch {
      this.refused++;
      return;
    }
    if (this.#seen.has(letter.counter) || letter.counter <= this.#highestIn - BigInt(REPLAY_WINDOW)) {
      this.refused++;
      return;
    }
    this.#seen.add(letter.counter);
    if (letter.counter > this.#highestIn) this.#highestIn = letter.counter;
    if (message.kind === 'welcome') {
      this.#deskDropKey = message.dropKey;
      this.deskName = typeof message.name === 'string' ? message.name : null;
      this.#setState('paired');
      await this.#flush();
    } else if (message.kind === 'declined') {
      this.#setState('declined');
    } else if (message.kind === 'removed') {
      this.removedWhy = message.why ?? null;
      this.#setState('removed');
    } else if (message.kind === 'answer') {
      const waiting = this.#waiting.get(message.ask);
      if (waiting) {
        this.#waiting.delete(message.ask);
        waiting.resolve({ status: message.status, ...(message.body === undefined ? {} : { body: message.body }) });
      }
    }
  }
}
