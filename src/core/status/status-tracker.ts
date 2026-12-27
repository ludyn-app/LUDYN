import type { MemberNow } from '../../shared/api-types.ts';

// How things stand with a member right now. There is no state field: a member's situation is
// worked out from what is known. A member has a few facts that are independent of each other,
// all of them points in time LUDYN really knows:
//
//   running     a CLI process exists; if it does not, whether it ended badly, and when
//   turn        a turn is in progress, since when
//   question    that turn has stopped on a question, since when (a turn can be asking and going on)
//   finished    the last turn ended, when; no new one has begun
//   onBreak     the user (or the idle timer) sent the member on a break
//
// and one thing derived from them: `stoppedSince`, since when the member has been standing still
// because of the user. It runs from the earliest of "stopped on a question", "turn finished"
// and "ended badly" that still holds; a member on a break is not idle because of its finished turn.
//
// Looking at a member changes nothing. Only facts changing, or an explicit action, do.
//
// The CLI's own events decide. Where a CLI sends no event for something, the tracker watches
// the terminal instead (Enter followed by output: a turn began; a long silence: it ended) and
// marks the fact as guessed.

/** What a CLI tells LUDYN, reduced to four meanings. Each adapter maps its CLI's events onto these. */
export type SignalKind = 'turn-started' | 'activity' | 'needs-answer' | 'turn-finished';
export const SIGNAL_KINDS: readonly SignalKind[] = ['turn-started', 'activity', 'needs-answer', 'turn-finished'];

/** How long after Enter to wait for a "turn-started" signal before guessing from output. */
export const GUESS_START_AFTER_MS = 800;
/**
 * For a CLI that reports turn starts itself, a guess is made only when the whole session has
 * been silent on signals, and only if it is still printing this long after Enter.
 */
export const GUESS_START_WITHOUT_SIGNALS_AFTER_MS = 6000;
const STILL_PRINTING_WITHIN_MS = 1500;
/**
 * What comes this soon after the terminal changed size is the same screen drawn again, not work (measured 26 to 72
 * ms). It never begins a guessed turn.
 */
export const REDRAW_AFTER_RESIZE_MS = 1000;
/** A CLI that has said nothing this long after it was started, with its screen still for that long, asks something. */
export const ASKS_AT_START_AFTER_MS = 6000;
export const ASKS_AT_START_STILL_MS = 2500;
const WORDS_WAIT_SAID_MS = 3000;
/** A guessed turn counts as finished once the terminal has been quiet this long. */
export const GUESS_FINISH_AFTER_QUIET_MS = 4000;
/** LUDYN does not put text into a terminal this soon after the user pressed a key there. */
export const KEEP_CLEAR_OF_TYPING_MS = 3000;
/** …nor while the screen is still changing: a CLI that has just started is still drawing itself. */
export const STILL_BEFORE_RECEIVING_MS = 1200;
const FORGET_UNANSWERED_ENTER_AFTER_MS = 10_000;

interface Entry {
  running: boolean;
  crashedAt: number | null;
  /** The running CLI has not had a turn yet. */
  fresh: boolean;
  turn: { startedAt: number; guessed: boolean } | null;
  /** Since when the turn has been waiting for an answer. */
  question: number | null;
  finished: { at: number; tookMs: number | null; guessed: boolean } | null;
  onBreak: boolean;
  lastOutputAt: number;
  /** The last output that was not the screen drawn again after a change of size. */
  lastPrintAt: number;
  /** When the terminal last changed size. */
  resizedAt: number | null;
  /** When the user last pressed a key in this member's terminal. */
  lastKeyAt: number;
  /** The user has typed something there and not pressed Enter yet. */
  typing: boolean;
  /** Enter was pressed while no turn was running; we are waiting to see what happens. */
  enterAt: number | null;
  /** The current turn's start was guessed, so its end may have to be guessed too. */
  endMayBeGuessed: boolean;
  /** The running CLI sends a signal when a turn starts (see CliAdapter.reportsTurnStart). */
  reportsTurnStart: boolean;
  /** Any signal has arrived since the CLI started. */
  signalSeen: boolean;
  /** Its CLI may still ask something before the first turn (see CliAdapter.reportsAtPrompt); since when it runs. */
  startingSince: number | null;
  /** `question` is one of those, or words wait for it (MemberNow.question). */
  atStart: 'asks' | 'words' | null;
  /** When it was last said that words wait for it. */
  wordsAt: number;
  /** What was last announced, to announce only real changes. */
  announced: string;
}

const iso = (time: number) => new Date(time).toISOString();

export interface StatusTrackerOptions {
  onChange(memberId: string, now: MemberNow, before: MemberNow): void;
  clock?(): number;
}

export class StatusTracker {
  #entries = new Map<string, Entry>();
  #options: StatusTrackerOptions;
  #clock: () => number;

  constructor(options: StatusTrackerOptions) {
    this.#options = options;
    this.#clock = options.clock ?? Date.now;
  }

  get(memberId: string): MemberNow {
    return this.#snapshot(this.#entry(memberId));
  }

  /** A message can be handed to the member's CLI: it is running and not in the middle of a turn. */
  canTake(memberId: string): boolean {
    const entry = this.#entry(memberId);
    return entry.running && entry.turn === null;
  }

  /**
   * Text may be put into the member's terminal by LUDYN right now without colliding with
   * anything (assumptions 1 and 2): the CLI is at its prompt, not in a turn, not stopped on a
   * question, the user is not typing there, and the screen has been still for a moment. A CLI
   * that does not report when a turn starts has to have been still for as long as it takes to
   * guess that a turn ended.
   */
  canReceive(memberId: string): boolean {
    const entry = this.#entry(memberId);
    const now = this.#clock();
    return (
      entry.running &&
      entry.turn === null &&
      entry.question === null &&
      entry.enterAt === null &&
      !entry.typing &&
      now - entry.lastKeyAt >= KEEP_CLEAR_OF_TYPING_MS &&
      now - entry.lastOutputAt >= (entry.reportsTurnStart ? STILL_BEFORE_RECEIVING_MS : GUESS_FINISH_AFTER_QUIET_MS)
    );
  }

  /** A CLI was started for the member. */
  cliStarted(memberId: string, options: { reportsTurnStart: boolean; asksAtStart?: boolean }): void {
    this.#change(memberId, (entry) => {
      entry.running = true;
      entry.crashedAt = null;
      entry.fresh = true;
      entry.turn = null;
      entry.question = null;
      entry.finished = null;
      entry.onBreak = false;
      entry.reportsTurnStart = options.reportsTurnStart;
      entry.startingSince = options.asksAtStart ? this.#clock() : null;
      entry.atStart = null;
      entry.lastPrintAt = this.#clock();
      entry.typing = false;
      entry.lastOutputAt = this.#clock();
      entry.signalSeen = false;
      entry.enterAt = null;
      entry.endMayBeGuessed = false;
    });
  }

  /** Words wait for a CLI that has begun nothing and that only the user can bring past its start. */
  waitsAtStart(memberId: string): void {
    this.#entry(memberId).wordsAt = this.#clock();
    this.#change(memberId, (entry) => {
      if (!entry.running || entry.turn !== null || entry.question !== null) return;
      entry.question = this.#clock();
      entry.atStart = 'words';
      entry.enterAt = null;
    });
  }

  /** The CLI said something it says only once it is past the questions of its start. */
  pastItsStart(memberId: string): void {
    this.#change(memberId, (entry) => {
      entry.startingSince = null;
      if (entry.atStart) entry.question = null;
      entry.atStart = null;
    });
  }

  /** The member's CLI ended. `badly`: by itself, with an error, not because the user ended it. */
  cliEnded(memberId: string, how: { badly: boolean } = { badly: false }): void {
    const now = this.#clock();
    this.#change(memberId, (entry) => {
      entry.running = false;
      entry.crashedAt = how.badly ? now : null;
      entry.startingSince = null;
      entry.atStart = null;
      entry.fresh = false;
      entry.turn = null;
      entry.question = null;
      entry.finished = null;
      entry.onBreak = false;
      entry.enterAt = null;
      entry.endMayBeGuessed = false;
    });
  }

  /** The user has taken note of a CLI that ended badly: the seat is simply empty from now on. */
  clearSeat(memberId: string): void {
    this.#change(memberId, (entry) => {
      entry.crashedAt = null;
    });
  }

  /**
   * Sends the member on a break: its finished turn no longer counts as waiting for the user.
   * Only a member whose turn has finished can go. Returns whether it went.
   */
  takeBreak(memberId: string): boolean {
    const entry = this.#entry(memberId);
    if (!entry.running || entry.finished === null) return false;
    this.#change(memberId, (changing) => {
      changing.onBreak = true;
    });
    return true;
  }

  signal(memberId: string, kind: SignalKind): void {
    const now = this.#clock();
    this.#change(memberId, (entry) => {
      entry.signalSeen = true;
      entry.atStart = null;
      if (kind !== 'needs-answer') entry.startingSince = null;
      switch (kind) {
        case 'turn-started':
          if (entry.turn === null) this.#begin(entry, now, false);
          else entry.turn.guessed = false;
          entry.question = null;
          entry.enterAt = null;
          entry.endMayBeGuessed = false;
          break;
        case 'activity':
          if (entry.turn === null) {
            this.#begin(entry, now, false);
            entry.enterAt = null;
            entry.endMayBeGuessed = false;
          } else {
            entry.turn.guessed = false;
          }
          entry.question = null;
          break;
        case 'needs-answer':
          // A question can come before any start was noticed; the turn then began at the last Enter.
          if (entry.turn === null) this.#begin(entry, entry.enterAt ?? now, false);
          entry.question = now;
          entry.enterAt = null;
          break;
        case 'turn-finished': {
          // A turn can be over before its start was ever noticed (a one-second answer from a
          // CLI that does not report starts). Then it began at the last Enter, if there was one;
          // otherwise how long it took is unknown, which is better than a wrong number.
          const startedAt = entry.turn?.startedAt ?? entry.enterAt;
          entry.finished = { at: now, tookMs: startedAt === null ? null : Math.max(0, now - startedAt), guessed: false };
          entry.fresh = false;
          entry.turn = null;
          entry.question = null;
          entry.onBreak = false;
          entry.enterAt = null;
          entry.endMayBeGuessed = false;
          break;
        }
      }
    });
  }

  /** The user typed into the member's terminal. */
  input(memberId: string, data: string, from: { byLudyn?: boolean } = {}): void {
    const now = this.#clock();
    const typed = this.#entry(memberId);
    // Control sequences are not typing: the terminal sends some by itself (focus in and out,
    // replies to the program's questions), and an arrow key puts nothing in the prompt.
    // LUDYN pressing Enter to submit what it put in is not the user typing either.
    if (!data.startsWith('\x1b') && !from.byLudyn) {
      typed.lastKeyAt = now;
      typed.typing = !data.includes('\r');
    }
    this.#change(memberId, (entry) => {
      // Answered at the start: what comes next shows whether there is another question.
      if (entry.atStart) {
        if (!data.startsWith('\x1b[') && !from.byLudyn) {
          entry.question = null;
          entry.atStart = null;
          entry.lastPrintAt = now;
        }
        return;
      }
      if (entry.question !== null) {
        // Control sequences are not answers: arrow keys only move the highlight, and the
        // terminal itself sends some (focus in/out, replies to the program's queries).
        if (!data.startsWith('\x1b[') && entry.turn) {
          entry.question = null;
          // That the turn goes on is our reading of the key press, not something the CLI said.
          entry.turn.guessed = true;
        }
        return;
      }
      if (entry.turn === null && data.includes('\r')) entry.enterAt = now;
    });
  }

  /** The CLI printed something. */
  output(memberId: string): void {
    const entry = this.#entry(memberId);
    const now = this.#clock();
    entry.lastOutputAt = now;
    // What comes after an Enter pressed since then is the answer to it, not the old screen again.
    const redraw = entry.resizedAt !== null && now - entry.resizedAt < REDRAW_AFTER_RESIZE_MS && (entry.enterAt === null || entry.enterAt < entry.resizedAt);
    if (!redraw) entry.lastPrintAt = now;
  }

  /** The terminal is about to change size. */
  resized(memberId: string): void {
    this.#entry(memberId).resizedAt = this.#clock();
  }

  forget(memberId: string): void {
    this.#entries.delete(memberId);
  }

  /** Call a few times a second: this is where the guesses are made. */
  tick(): void {
    const now = this.#clock();
    for (const memberId of [...this.#entries.keys()]) {
      this.#change(memberId, (entry) => {
        // Said again as long as they wait; no more once they were taken back.
        if (entry.atStart === 'words' && now - entry.wordsAt >= WORDS_WAIT_SAID_MS) {
          entry.question = null;
          entry.atStart = null;
        }
        // Started a while ago, not a word from it, and its screen stands still: it asks something before it begins.
        if (entry.running && entry.startingSince !== null && entry.question === null && entry.turn === null && now - entry.startingSince >= ASKS_AT_START_AFTER_MS && now - entry.lastPrintAt >= ASKS_AT_START_STILL_MS) {
          entry.question = now;
          entry.atStart = 'asks';
          entry.enterAt = null;
          return;
        }
        if (entry.enterAt !== null && entry.turn === null) {
          const waited = now - entry.enterAt;
          const printedSince = entry.lastPrintAt > entry.enterAt;
          // Enter also confirms menus and dialogs. A CLI that reports its own turn starts is
          // only second-guessed when it has never sent a signal and is visibly still busy.
          const guess = entry.reportsTurnStart
            ? !entry.signalSeen &&
              waited >= GUESS_START_WITHOUT_SIGNALS_AFTER_MS &&
              printedSince &&
              now - entry.lastPrintAt < STILL_PRINTING_WITHIN_MS
            : waited >= GUESS_START_AFTER_MS && printedSince;
          if (guess) {
            this.#begin(entry, entry.enterAt, true);
            entry.enterAt = null;
            entry.endMayBeGuessed = true;
          } else if (waited >= FORGET_UNANSWERED_ENTER_AFTER_MS) {
            entry.enterAt = null;
          }
          return;
        }

        if (entry.turn && entry.question === null && entry.endMayBeGuessed && now - entry.lastOutputAt >= GUESS_FINISH_AFTER_QUIET_MS) {
          entry.finished = { at: entry.lastOutputAt, tookMs: Math.max(0, entry.lastOutputAt - entry.turn.startedAt), guessed: true };
          entry.turn = null;
          entry.endMayBeGuessed = false;
        }
        // A finished turn stays finished however long nobody does anything about it: only the
        // user sends a member on a break.
      });
    }
  }

  /** A turn begins: whatever was finished or on a break before is over. */
  #begin(entry: Entry, startedAt: number, guessed: boolean): void {
    entry.turn = { startedAt, guessed };
    entry.fresh = false;
    entry.finished = null;
    entry.onBreak = false;
  }

  #entry(memberId: string): Entry {
    let entry = this.#entries.get(memberId);
    if (!entry) {
      entry = {
        running: false,
        crashedAt: null,
        fresh: false,
        turn: null,
        question: null,
        finished: null,
        onBreak: false,
        lastOutputAt: 0,
        lastPrintAt: 0,
        resizedAt: null,
        lastKeyAt: 0,
        typing: false,
        enterAt: null,
        endMayBeGuessed: false,
        reportsTurnStart: false,
        signalSeen: false,
        startingSince: null,
        atStart: null,
        wordsAt: 0,
        announced: '',
      };
      entry.announced = JSON.stringify(this.#snapshot(entry));
      this.#entries.set(memberId, entry);
    }
    return entry;
  }

  #snapshot(entry: Entry): MemberNow {
    // Since when the member has been standing still because of the user: the earliest of the
    // reasons that still hold.
    const reasons = [entry.question, entry.finished && !entry.onBreak ? entry.finished.at : null, entry.crashedAt].filter(
      (time): time is number => time !== null,
    );
    return {
      running: entry.running,
      crashedAt: entry.crashedAt === null ? null : iso(entry.crashedAt),
      fresh: entry.fresh,
      turn: entry.turn ? { startedAt: iso(entry.turn.startedAt), guessed: entry.turn.guessed } : null,
      question: entry.question === null ? null : { since: iso(entry.question), ...(entry.atStart ? { atStart: entry.atStart } : {}) },
      finished: entry.finished ? { at: iso(entry.finished.at), tookMs: entry.finished.tookMs, guessed: entry.finished.guessed } : null,
      onBreak: entry.onBreak,
      stoppedSince: reasons.length === 0 ? null : iso(Math.min(...reasons)),
    };
  }

  /** Applies a change and announces it when what others can see is different afterwards. */
  #change(memberId: string, apply: (entry: Entry) => void): void {
    const entry = this.#entry(memberId);
    apply(entry);
    const snapshot = this.#snapshot(entry);
    const text = JSON.stringify(snapshot);
    if (text === entry.announced) return;
    const before = JSON.parse(entry.announced) as MemberNow;
    entry.announced = text;
    this.#options.onChange(memberId, snapshot, before);
  }
}
