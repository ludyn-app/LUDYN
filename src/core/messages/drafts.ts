import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Draft, MessageImage } from '../../shared/api-types.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';

// What the user writes for a member in the message box.
//
// There is one draft per member: text and pictures. Normally it is sent the moment the user
// says so. While the member is in the middle of a turn, sending now would interrupt it (or be
// read as the answer to a question), so instead the draft can be set to go out by itself when
// that turn ends. Until then it stays an ordinary draft the user keeps writing in: several
// afterthoughts become one message, sent once.
//
// Opening LUDYN never sends anything: on start, every draft is back to "not set to send".

const TEXT_LIMIT = 100_000;
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
/**
 * A short pause after a turn ends before the draft goes: the CLI has redrawn its prompt by
 * then, and the last keys the user pressed have been saved.
 */
const SEND_AFTER_TURN_MS = 400;

export interface DraftsOptions {
  db: DatabaseSync;
  events: EventHub;
  /**
   * The folders with pictures of this member's messages: `known` are all they may be in, `to` is where a new one goes,
   * for its CLI to read (it may refuse). Undefined when the member does not exist.
   */
  pictureFolders(memberId: string): { known: string[]; to(): string } | undefined;
  /** A CLI is running for the member. */
  isRunning(memberId: string): boolean;
  /** The member's CLI is running and not in the middle of a turn. */
  canTake(memberId: string): boolean;
  /**
   * LUDYN may put text into the member's CLI right now without meeting any question: at its prompt, no turn, no
   * question, screen still, nobody typing there, nothing else being put in, and at least one turn since it started.
   */
  canReceive(memberId: string): boolean;
  /**
   * The member's CLI is past the questions it may ask at its start. Until then what the user sends waits in the box, and
   * goes once the CLI has begun (turnFinished is called then).
   */
  begun?(memberId: string): boolean;
  /** Its CLI runs and has begun nothing yet. */
  unbegun?(memberId: string): boolean;
  /** The CLI is on its own list of conversations: an Enter there would choose one, so nothing at all is sent. */
  onList?(memberId: string): boolean;
  /** Hands a message to the member's CLI. */
  deliver(memberId: string, text: string, imagePaths: string[]): void;
  /**
   * What the user sent from the box: the boss's words to that member, without what LUDYN put in the box itself (a run
   * sheet's output is someone else's words, not the boss's). Not called when nothing is left.
   */
  bossSaid?(memberId: string, text: string): void;
  /** A carry-over note is being written or waits for the user: what is queued waits. */
  held?(memberId: string): boolean;
}

const EMPTY: Draft = { text: '', images: [], sendAfterTurn: false };

export class Drafts {
  #options: DraftsOptions;
  #db: DatabaseSync;
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** LUDYN is closing: nothing is sent any more; a waiting draft stays for the restart. */
  #closed = false;

  constructor(options: DraftsOptions) {
    this.#options = options;
    this.#db = options.db;
    // Whatever was set to send when LUDYN last closed must not go out because LUDYN opened.
    this.#db.prepare('UPDATE drafts SET send_after_turn = 0').run();
  }

  #pictures(memberId: string): { known: string[]; to(): string } {
    const folders = this.#options.pictureFolders(memberId);
    if (folders === undefined) throw notFound('member_not_found', 'No member has this ID.');
    return folders;
  }

  /** Checks text and pictures. Pictures must be files LUDYN saved for this member's project. */
  #content(memberId: string, input: Record<string, unknown>): { text: string; images: MessageImage[] } {
    const text = input['text'] ?? '';
    if (typeof text !== 'string' || text.length > TEXT_LIMIT) {
      throw unprocessable('invalid_text', `text must be a string of at most ${TEXT_LIMIT} characters.`);
    }
    const list = input['images'] ?? [];
    if (!Array.isArray(list) || list.length > MAX_IMAGES) {
      throw unprocessable('invalid_images', `images must be a list of at most ${MAX_IMAGES} pictures.`);
    }
    const known = new Set(this.#pictures(memberId).known.map((folder) => path.resolve(folder).toLowerCase()));
    const images = list.map((item): MessageImage => {
      const candidate = item as Partial<MessageImage> | null;
      if (
        typeof candidate !== 'object' ||
        candidate === null ||
        typeof candidate.path !== 'string' ||
        typeof candidate.name !== 'string' ||
        !known.has(path.dirname(path.resolve(candidate.path)).toLowerCase()) ||
        !existsSync(candidate.path)
      ) {
        throw unprocessable('invalid_images', 'Each picture must have been saved through this API.');
      }
      return { path: path.resolve(candidate.path), name: candidate.name.slice(0, 200) };
    });
    return { text, images };
  }

  get(memberId: string): Draft {
    this.#pictures(memberId); // 404 for a member that does not exist
    const row = this.#db.prepare('SELECT text, send_after_turn FROM drafts WHERE member_id = ?').get(memberId) as
      | { text: string; send_after_turn: number }
      | undefined;
    if (!row) return { ...EMPTY, images: [] };
    const images = this.#db
      .prepare('SELECT path, name FROM draft_pictures WHERE member_id = ? ORDER BY position')
      .all(memberId) as unknown as MessageImage[];
    return { text: row.text, images, sendAfterTurn: row.send_after_turn === 1 };
  }

  #store(memberId: string, draft: Draft): void {
    this.#db.prepare('DELETE FROM draft_pictures WHERE member_id = ?').run(memberId);
    if (draft.text === '' && draft.images.length === 0) {
      this.#db.prepare('DELETE FROM drafts WHERE member_id = ?').run(memberId);
      return;
    }
    this.#db
      .prepare(
        `INSERT INTO drafts (member_id, text, send_after_turn, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (member_id) DO UPDATE SET text = excluded.text, send_after_turn = excluded.send_after_turn, updated_at = excluded.updated_at`,
      )
      .run(memberId, draft.text, draft.sendAfterTurn ? 1 : 0, new Date().toISOString());
    const insert = this.#db.prepare('INSERT INTO draft_pictures (member_id, position, path, name) VALUES (?, ?, ?, ?)');
    draft.images.forEach((image, position) => insert.run(memberId, position, image.path, image.name));
  }

  /**
   * Stores what is in the message box. With `sendAfterTurn`, it goes out when the member's
   * current turn ends; if no turn is open any more by the time this arrives, it goes out now.
   */
  save(memberId: string, input: Record<string, unknown>): Draft {
    const content = this.#content(memberId, input);
    const wanted = input['sendAfterTurn'] ?? false;
    if (typeof wanted !== 'boolean') throw unprocessable('invalid_send_after_turn', 'sendAfterTurn must be true or false.');
    const empty = content.text.trim() === '' && content.images.length === 0;
    const draft: Draft = { ...content, sendAfterTurn: wanted && !empty && !this.#onList(memberId) };
    this.#store(memberId, draft);
    if (draft.sendAfterTurn && this.#canSend(memberId) && !this.#held(memberId)) this.#sendSoon(memberId);
    return draft;
  }

  /** Sends a message now. Refused while the member is in the middle of a turn. */
  send(memberId: string, input: Record<string, unknown>): void {
    const content = this.#content(memberId, input);
    if (content.text.trim() === '' && content.images.length === 0) {
      throw unprocessable('empty_message', 'A message needs text or a picture.');
    }
    if (!this.#options.isRunning(memberId)) throw conflict('member_not_running', "This member's CLI is not running.");
    if (this.#onList(memberId)) throw conflict('member_on_list', "The member's CLI is on its own list of conversations. Choose one in the terminal first.");
    if (!this.#canSend(memberId)) {
      throw conflict('member_working', 'The member is in the middle of a turn. Set the draft to send after the turn instead.');
    }
    if (this.#held(memberId)) throw conflict('carry_over_open', 'A carry-over note is being written or waits to be read: set the draft to send after it instead.');
    this.#options.deliver(memberId, content.text, content.images.map((image) => image.path));
    this.#bossSaid(memberId, content.text);
    // What was sent is no longer a draft.
    this.#store(memberId, { ...EMPTY, images: [] });
  }

  /**
   * Text that LUDYN hands to a member on the user's behalf (a run sheet entry's output). Sent into the CLI only when
   * the member can certainly take it (`canReceive`: at its prompt, no turn, no question, screen still, nobody typing
   * there, and at least one turn since it started, as a CLI just started may be on a trust or update screen LUDYN
   * cannot see). Otherwise no key at all goes to the CLI: in the middle of a turn (asking included) it is added under
   * what is in the box and set to send after the turn; outside a turn it only goes into the box, for the user to send.
   * The box is told (draft.updated), so it shows it and can take it back.
   */
  handOver(memberId: string, text: string): 'sent' | 'after-turn' | 'in-box' {
    if (!this.#options.isRunning(memberId)) throw conflict('member_not_running', "This member's CLI is not running.");
    if (this.#options.canReceive(memberId)) {
      this.#options.deliver(memberId, text, []);
      return 'sent';
    }
    return this.#underBox(memberId, text, !this.#options.canTake(memberId) && !this.#onList(memberId)) ? 'after-turn' : 'in-box';
  }

  /** The same, for a member whose CLI is not running: added under what is in the box, for the user to send. */
  leaveInBox(memberId: string, text: string): void {
    this.#underBox(memberId, text, false);
  }

  /** Adds text under what is in the box and tells the box; whether it is to be sent after the turn. */
  #underBox(memberId: string, text: string, inTurn: boolean): boolean {
    const before = this.get(memberId);
    const joined = before.text.trim() === '' ? text : [before.text.replace(/\n+$/, ''), text].join('\n\n');
    if (joined.length > TEXT_LIMIT) throw unprocessable('invalid_text', `text must be a string of at most ${TEXT_LIMIT} characters.`);
    const draft: Draft = { text: joined, images: before.images, sendAfterTurn: (inTurn || before.sendAfterTurn) && !this.#onList(memberId) };
    this.#store(memberId, draft);
    // Kept with the draft (through a restart too): this piece is LUDYN's, not the boss's.
    this.#db.prepare('UPDATE drafts SET ludyn_parts = ? WHERE member_id = ?').run(JSON.stringify([...this.#ludynParts(memberId), text]), memberId);
    this.#options.events.publish('draft.updated', memberId, draft);
    return draft.sendAfterTurn;
  }

  /** The pieces of the member's draft LUDYN put there. */
  #ludynParts(memberId: string): string[] {
    const row = this.#db.prepare('SELECT ludyn_parts FROM drafts WHERE member_id = ?').get(memberId) as { ludyn_parts: string } | undefined;
    if (!row) return [];
    try {
      const parts = JSON.parse(row.ludyn_parts) as unknown;
      return Array.isArray(parts) ? parts.filter((part): part is string => typeof part === 'string') : [];
    } catch {
      return [];
    }
  }

  /**
   * The boss's words in a message sent from the box: the text without each piece LUDYN put there, as it was put. A
   * piece the user changed is the user's now and stays. Read before the sent draft is cleared.
   */
  #bossSaid(memberId: string, text: string): void {
    let left = text;
    for (const part of this.#ludynParts(memberId)) {
      const at = left.indexOf(part);
      if (part !== '' && at >= 0) left = left.slice(0, at) + left.slice(at + part.length);
    }
    left = left.trim();
    if (left !== '') this.#options.bossSaid?.(memberId, left);
  }

  #onList(memberId: string): boolean {
    return this.#options.onList?.(memberId) === true;
  }

  /** The user goes to the CLI's own list of conversations: a draft set to send stays in the box, no longer set to. */
  stopWaiting(memberId: string): void {
    const before = this.get(memberId);
    if (!before.sendAfterTurn) return;
    const draft = { ...before, sendAfterTurn: false };
    this.#store(memberId, draft);
    this.#options.events.publish('draft.updated', memberId, draft);
  }

  /** Called when a member's turn ends: a draft that was set to send goes out shortly after. */
  turnFinished(memberId: string): void {
    if (this.get(memberId).sendAfterTurn && !this.#held(memberId)) this.#sendSoon(memberId);
  }

  /** Called with the queue: a draft set to send, for a CLI that has begun nothing (index.ts, begun: says that it waits). */
  pumpStarts(): void {
    for (const { member_id: memberId } of this.#db.prepare('SELECT member_id FROM drafts WHERE send_after_turn = 1').all() as Array<{ member_id: string }>) if (this.#options.unbegun?.(memberId) && this.#canSend(memberId) && !this.#held(memberId)) this.#sendSoon(memberId);
  }

  /** The user starts the member again with what waits for it: a draft set to send goes along, and is sent then. */
  goAlong(memberId: string, begin: (text: string) => boolean): boolean {
    const draft = this.get(memberId);
    const own = draft.sendAfterTurn ? [draft.text, ...draft.images.map((image) => image.path)].filter((one) => one !== '').join('\n') : '';
    if (!begin(own)) return false;
    if (own !== '') {
      this.#bossSaid(memberId, draft.text);
      this.#store(memberId, { ...EMPTY, images: [] });
      this.#options.events.publish('draft.sent', memberId, { memberId, text: draft.text, images: draft.images });
    }
    return true;
  }

  /** What waited for a carry-over note may go now (the user stopped waiting for it): as when a turn ends. */
  release(memberId: string): void {
    if (this.#options.canTake(memberId)) this.turnFinished(memberId);
  }

  #canSend(memberId: string): boolean {
    return this.#options.canTake(memberId) && this.#options.begun?.(memberId) !== false;
  }

  #held(memberId: string): boolean {
    return this.#options.held?.(memberId) === true;
  }

  #sendSoon(memberId: string): void {
    // While closing, the CLI is about to be ended: what reached it would be lost. The draft stays in the box.
    if (this.#closed || this.#timers.has(memberId)) return;
    this.#timers.set(
      memberId,
      setTimeout(() => {
        this.#timers.delete(memberId);
        if (this.#closed) return;
        let draft: Draft;
        try {
          draft = this.get(memberId);
        } catch {
          return; // the member was removed meanwhile
        }
        // Still set to send, and the member can still take it (no new turn began meanwhile).
        if (!draft.sendAfterTurn || this.#onList(memberId) || !this.#canSend(memberId) || this.#held(memberId)) return;
        // Diagnostic: when a waiting draft went out, so a lost draft can be traced.
        console.log(`[drafts] the waiting draft of ${memberId} went out after its turn ended (${draft.text.length} characters)`);
        try {
          this.#options.deliver(memberId, draft.text, draft.images.map((image) => image.path));
        } catch {
          return; // it cannot take it after all: the draft stays, still set to send
        }
        this.#bossSaid(memberId, draft.text);
        this.#store(memberId, { ...EMPTY, images: [] });
        this.#options.events.publish('draft.sent', memberId, { memberId, text: draft.text, images: draft.images });
      }, SEND_AFTER_TURN_MS),
    );
  }

  /** The first thing LUDYN does when it closes: from now on no draft is sent (each stays for the restart). */
  close(): void {
    this.#closed = true;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  /** Saves a picture where the member's CLI can read it and returns where it is. */
  saveImage(memberId: string, input: Record<string, unknown>): MessageImage {
    const extension = IMAGE_TYPES[String(input['mediaType'])];
    if (!extension) throw unprocessable('invalid_image', 'mediaType must be PNG, JPEG, WebP or GIF.');
    const encoded = input['data'];
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(encoded)) {
      throw unprocessable('invalid_image', 'data must be the picture, base64-encoded.');
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
      throw unprocessable('invalid_image', 'The picture must be between 1 byte and 10 MB.');
    }

    const dir = this.#pictures(memberId).to();
    mkdirSync(dir, { recursive: true });

    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const file = path.join(dir, `${stamp}-${randomBytes(3).toString('hex')}.${extension}`);
    writeFileSync(file, bytes);
    const given = typeof input['name'] === 'string' && input['name'].trim() !== '' ? input['name'].trim() : path.basename(file);
    return { path: file, name: given.slice(0, 200) };
  }

  /** Reads back a picture saved for this member's project, for showing it small. */
  readImage(memberId: string, fileName: string): { contentType: string; bytes: Buffer } {
    const extension = path.extname(fileName).slice(1).toLowerCase();
    const contentType = Object.entries(IMAGE_TYPES).find(([, known]) => known === extension)?.[0];
    const file = this.#pictures(memberId).known.map((folder) => path.join(folder, path.basename(fileName))).find((one) => existsSync(one));
    if (!contentType || fileName !== path.basename(fileName) || file === undefined) {
      throw notFound('image_not_found', 'No such picture.');
    }
    return { contentType, bytes: readFileSync(file) };
  }
}
