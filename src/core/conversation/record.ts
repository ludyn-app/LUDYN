import { open, stat, type FileHandle } from 'node:fs/promises';
import type { CliId } from '../../shared/api-types.ts';
import { estimateTokens } from '../../shared/conversation.ts';
import { lastLines } from '../worksheet/worksheet.ts';
import { coverKeys } from './cover.ts';
import { whoSaid, type Said } from './said.ts';
import { readLine, Unreadable, type Call, type Note } from './notes.ts';

// One conversation's record, read from the CLI's own file and never written to.
//
// Only where things are is kept, in memory: the words themselves are read from the file each time they are shown or
// searched, so nothing of them is copied, and what the CLI has cleared is gone here too. The file only grows, so what was
// read once is not read again; a file that was replaced is read anew.

/** Where a text is: the bytes of its line, and which of the line's notes it is. */
interface Spot {
  from: number;
  to: number;
  note: number;
}
interface Placed {
  /** The order in the record, over all its turns. */
  seq: number;
  at: string;
  tokens: number;
}
export interface Words extends Placed {
  is: 'words';
  spot: Spot;
  /** Its first line, keys covered: the name of it on the on-hand page. */
  first: string;
  cut: boolean;
}
export interface Prompt extends Words {
  who: Said['who'];
}
export interface Step extends Placed {
  is: 'step';
  /** Keys covered. */
  call: Call;
  given: Spot;
  got: Spot | null;
  doneAt: string | null;
  failed: boolean;
  /** A failed command's last lines, keys covered. */
  tail: string;
  cut: boolean;
}
export interface PutIn extends Placed {
  is: 'file' | 'summary';
  spot: Spot;
  first: string;
}
export type Part = Words | Step | PutIn;
export interface RecordTurn {
  n: number;
  at: string;
  lastAt: string;
  /** Null: the record goes on from before its first prompt. */
  prompt: Prompt | null;
  parts: Part[];
  /** The user went back to before this turn and took another way: said, but no longer in the context. */
  left: boolean;
}

/** Nothing was said or done in it: only what the CLI put in by itself before the first message. */
export const onlyPutIn = (turn: RecordTurn): boolean => turn.prompt === null && turn.parts.every((part) => part.is === 'file' || part.is === 'summary');

const CHUNK = 4 * 1024 * 1024;
/** Lines no further apart than this are read in one go; what lies between them is read for nothing. */
const NEAR = 64 * 1024;
/** How much before the place read up to is compared, to tell a file that grew from one that was replaced. */
const GUARD = 64;
export const firstLine = (text: string) => coverKeys(text.trimStart().split('\n', 1)[0]!.slice(0, 400)).replace(/^#+\s*/, '').slice(0, 80);
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

export class ConversationRecord {
  readonly cli: CliId;
  readonly file: string;
  turns: RecordTurn[] = [];
  /** What was put in before this is no longer in the context; -1: it was never compacted. */
  compactedAt = -1;
  /** The last compaction left its summary in the record. */
  summaryRead = false;
  state: 'reading' | 'read' | 'missing' | 'broken' = 'reading';
  #size = 0;
  #changed = 0;
  #upTo = 0;
  #guard = Buffer.alloc(0);
  #seq = 0;
  /** Calls with no result yet, in order. */
  #waiting: Array<{ id: string | null; step: Step }> = [];
  /** Which turn each entry is in, for a record whose entries name the one before (Claude Code). */
  #turnOf = new Map<string, number>();
  #busy: Promise<void> = Promise.resolve();

  constructor(cli: CliId, file: string) {
    this.cli = cli;
    this.file = file;
  }

  #reset(): void {
    this.turns = [];
    this.compactedAt = -1;
    this.summaryRead = false;
    this.#upTo = 0;
    this.#guard = Buffer.alloc(0);
    this.#seq = 0;
    this.#waiting = [];
    this.#turnOf.clear();
  }

  /** Reads what is new. Never throws: a file that cannot be read is `missing`, one that cannot be understood `broken`. */
  update(): Promise<void> {
    this.#busy = this.#busy.then(() => this.#update());
    return this.#busy;
  }

  async #update(): Promise<void> {
    let file: FileHandle | null = null;
    try {
      const now = await stat(this.file);
      if (this.state !== 'reading' && this.state !== 'missing' && now.size === this.#size && now.mtimeMs === this.#changed) return;
      file = await open(this.file, 'r');
      if (now.size < this.#upTo || !(await this.#same(file))) this.#reset();
      // A line that could not be understood is tried again: what was read stops before it.
      this.state = 'reading';
      await this.#read(file, now.size);
      this.#size = now.size;
      this.#changed = now.mtimeMs;
      this.state = 'read';
    } catch (error) {
      this.state = error instanceof Unreadable ? 'broken' : 'missing';
      if (this.state === 'missing') this.#reset();
      else
        await stat(this.file).then(
          (now) => {
            this.#size = now.size;
            this.#changed = now.mtimeMs;
          },
          () => undefined,
        );
    } finally {
      await file?.close();
    }
  }

  async #same(file: FileHandle): Promise<boolean> {
    if (this.#guard.length === 0) return true;
    const now = Buffer.alloc(this.#guard.length);
    await file.read(now, 0, now.length, this.#upTo - now.length);
    return now.equals(this.#guard);
  }

  async #read(file: FileHandle, size: number): Promise<void> {
    let rest = Buffer.alloc(0);
    let at = this.#upTo;
    while (at < size) {
      const chunk = Buffer.alloc(Math.min(CHUNK, size - at));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, at);
      if (bytesRead === 0) break;
      at += bytesRead;
      const all = rest.length === 0 ? chunk.subarray(0, bytesRead) : Buffer.concat([rest, chunk.subarray(0, bytesRead)]);
      let from = 0;
      for (let end = all.indexOf(10); end >= 0; end = all.indexOf(10, from)) {
        const line = all.toString('utf8', from, end).trim();
        if (line !== '') this.#take(line, this.#upTo, this.#upTo + (end - from));
        this.#upTo += end + 1 - from;
        this.#guard = Buffer.from(all.subarray(Math.max(0, end + 1 - GUARD), end + 1));
        from = end + 1;
      }
      // The last line may still be on its way: it counts once its end is there.
      rest = Buffer.from(all.subarray(from));
      await pause();
    }
  }

  #take(line: string, from: number, to: number): void {
    const { notes, link } = readLine(this.cli, line);
    if (link?.parent) {
      const back = this.#turnOf.get(link.parent);
      // Hung on an earlier turn than the last: the user went back, and what came after it is left behind.
      if (back !== undefined && back < this.turns.length - 1 && notes.some((note) => note.is === 'prompt')) for (const turn of this.turns.slice(back + 1)) turn.left = true;
    }
    notes.forEach((note, n) => this.#add(note, { from, to, note: n }));
    if (link) this.#turnOf.set(link.id, Math.max(0, this.turns.length - 1));
  }

  #turn(at: string, prompt: Prompt | null): RecordTurn {
    const turn: RecordTurn = { n: this.turns.length, at, lastAt: at, prompt, parts: [], left: false };
    this.turns.push(turn);
    return turn;
  }

  #add(note: Note, spot: Spot): void {
    const seq = this.#seq++;
    const { at } = note;
    if (note.is === 'compacted') {
      this.compactedAt = seq;
      this.summaryRead = false;
      return;
    }
    if (note.is === 'prompt') {
      // A turn that was stopped leaves calls with no result.
      this.#waiting = [];
      const said = whoSaid(note.text);
      const prompt: Prompt = { is: 'words', seq, at, tokens: estimateTokens(note.text), spot, first: firstLine(said.title ?? said.text), cut: note.cut, who: said.who };
      const last = this.turns.at(-1);
      // What the CLI put in before anything was said belongs to the first thing said.
      if (last && onlyPutIn(last)) Object.assign(last, { prompt, at, lastAt: at });
      else this.#turn(at, prompt);
      return;
    }
    if (note.is === 'result') {
      const which = note.id === null ? 0 : this.#waiting.findIndex((one) => one.id === note.id);
      const step = this.#waiting[which]?.step;
      if (!step) return;
      this.#waiting.splice(which, 1);
      step.got = spot;
      step.doneAt = at;
      step.failed = note.failed;
      step.cut ||= note.cut;
      step.tokens += estimateTokens(note.text);
      if (note.failed && note.text.trim() !== '') step.tail = lastLines(coverKeys(note.text.slice(-20_000)));
      const only = step.call.files?.length === 1 ? step.call.files[0]! : null;
      if (only && note.lines) Object.assign(only, note.lines);
      const turn = this.turns.at(-1);
      if (turn) turn.lastAt = at;
      return;
    }
    const turn = this.turns.at(-1) ?? this.#turn(at, null);
    turn.lastAt = at;
    const tokens = estimateTokens(note.text);
    if (note.is === 'words') turn.parts.push({ is: 'words', seq, at, tokens, spot, first: firstLine(note.text), cut: note.cut });
    else if (note.is === 'call') {
      const call: Call = { ...note.call, summary: coverKeys(note.call.summary), ...(note.call.files ? { files: note.call.files.map((file) => ({ ...file, path: coverKeys(file.path) })) } : {}) };
      const step: Step = { is: 'step', seq, at, tokens, call, given: spot, got: null, doneAt: null, failed: false, tail: '', cut: false };
      turn.parts.push(step);
      this.#waiting.push({ id: note.id, step });
    } else {
      if (note.is === 'summary') this.summaryRead = true;
      turn.parts.push({ is: note.is, seq, at, tokens, spot, first: note.is === 'file' ? coverKeys(note.name) : firstLine(note.text) });
    }
  }

  /** The step under way: called, with no result yet. */
  underWay(): Step | null {
    return this.#waiting[0]?.step ?? null;
  }

  /** The texts at these places, as they stand in the file now and not covered; null for one that is no longer there. */
  async texts(spots: Array<Spot | null>): Promise<Array<string | null>> {
    let file: FileHandle | null = null;
    try {
      file = await open(this.file, 'r');
      const out: Array<string | null> = spots.map(() => null);
      // In the file's order: lines near each other are read in one go, and a line several are from is read once.
      const wanted = spots.flatMap((spot, at) => (spot ? [{ spot, at }] : [])).sort((a, b) => a.spot.from - b.spot.from);
      for (let first = 0; first < wanted.length; ) {
        const from = wanted[first]!.spot.from;
        let to = wanted[first]!.spot.to;
        let after = first + 1;
        for (; after < wanted.length; after++) {
          const { spot } = wanted[after]!;
          if (spot.from - to > NEAR || spot.to - from > CHUNK) break;
          to = Math.max(to, spot.to);
        }
        const bytes = Buffer.allocUnsafe(to - from);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, from);
        let line = -1;
        let notes: Note[] = [];
        for (; first < after; first++) {
          const { spot, at } = wanted[first]!;
          if (spot.from !== line) {
            line = spot.from;
            notes = spot.to - from <= bytesRead ? notesOf(this.cli, bytes.toString('utf8', spot.from - from, spot.to - from)) : [];
          }
          const note = notes[spot.note];
          out[at] = note && 'text' in note ? note.text : null;
        }
        await pause();
      }
      return out;
    } catch {
      return spots.map(() => null);
    } finally {
      await file?.close();
    }
  }
}

function notesOf(cli: CliId, line: string): Note[] {
  try {
    return readLine(cli, line).notes;
  } catch {
    return [];
  }
}
