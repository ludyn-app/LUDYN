import { printedPieces, type SizeFrom } from '../shared/terminal-sizes.ts';

/** As much of a terminal as showing something in it takes. */
export interface Shown {
  readonly cols: number;
  readonly rows: number;
  resize(columns: number, rows: number): void;
  write(data: string, done?: () => void): void;
}

/** What waits: text printed at one size, or (size null) what came without one, put together. */
interface Waiting {
  size: { columns: number; rows: number } | null;
  parts: string[];
}

/**
 * Puts what programs print into a terminal. What was printed before comes with the sizes it was printed at and is shown
 * at those, one piece after the other; what comes meanwhile waits. Nothing in the text itself is ever read as a size.
 *
 * What waits without a size is put together, never across a size, so a program that keeps printing costs one more write
 * and not one for each thing it says. From that last write on, what comes goes straight to the terminal, which keeps
 * the order itself: a program that never stops cannot keep the terminal from being itself again.
 */
export class Printer {
  #terminal: Shown;
  #after: () => void;
  #waiting: Waiting[] = [];
  #showing = false;
  /** What waited without a size is on its way into the terminal, and nothing else waits. */
  #last = false;
  /** Something went straight in, so there may be text the terminal has not taken in yet. */
  #sent = false;
  #gone = false;

  /** `after`: once everything that was printed before is shown. */
  constructor(terminal: Shown, after: () => void) {
    this.#terminal = terminal;
    this.#after = after;
  }

  /** The terminal has a size of the past just now. */
  get busy(): boolean {
    return this.#showing;
  }

  stop(): void {
    this.#gone = true;
  }

  show(data: string, sizes: readonly SizeFrom[] = []): void {
    if (this.#gone) return;
    const straight = !this.#showing || (this.#last && this.#waiting.length === 0);
    if (straight && sizes.length === 0) {
      this.#sent = true;
      return this.#terminal.write(data);
    }
    for (const { size, data: piece } of printedPieces(data, sizes)) {
      const before = this.#waiting.at(-1);
      if (size === null && before?.size === null) before.parts.push(piece);
      else this.#waiting.push({ size, parts: [piece] });
    }
    if (!this.#showing) void this.#showAll();
  }

  async #showAll(): Promise<void> {
    this.#showing = true;
    // What went straight in before this is taken in first: a size must not overtake it.
    if (this.#sent) await this.#taken('');
    for (let next = this.#waiting.shift(); next && !this.#gone; next = this.#waiting.shift()) {
      const { size, parts } = next;
      if (size && (size.columns !== this.#terminal.cols || size.rows !== this.#terminal.rows)) this.#terminal.resize(size.columns, size.rows);
      this.#last = size === null && this.#waiting.length === 0;
      await this.#taken(parts.join(''));
      // Sizes came meanwhile, after text that went straight in: that is taken in first as well.
      if (this.#last && this.#waiting.length > 0) await this.#taken('');
      this.#last = false;
    }
    this.#showing = false;
    if (!this.#gone) this.#after();
  }

  #taken(data: string): Promise<void> {
    return new Promise((done) => (this.#gone ? done() : this.#terminal.write(data, done)));
  }
}
