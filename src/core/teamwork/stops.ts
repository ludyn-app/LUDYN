import type { MemberNow } from '../../shared/api-types.ts';
import { conflict, unprocessable } from '../errors.ts';
import type { Teamwork } from './teamwork.ts';

// "Stopped on a question" on the user's desk, of two kinds:
//   confirm              the CLI said it needs an answer (a permission prompt, an approval):
//                        answered with keys, so "say it plainly" does not apply;
//   looks-like-question  a turn ended and the last line on screen ends with a question mark:
//                        a guess, made without any AI, that the member asked something in words.
// Nothing here makes a member work. Only what the user presses on the desk does.

export const TAIL_LINES = 15;
/** The screen is read this long after the member stopped, so the question has been drawn. */
const SETTLE_MS = 700;

export const RESTATE_TEXT = {
  'zh-TW': '請用三行以內重講：你要我決定什麼、選了各會怎樣、我不回的話你打算怎麼做。',
  en: 'Say it again in three lines or fewer: what you need me to decide, what happens with each choice, and what you will do if I do not answer.',
} as const;

export interface StopsOptions {
  teamwork: Teamwork;
  /** The last lines of a member's terminal as text; empty when it has no terminal. */
  tail(memberId: string, lines: number): Promise<string>;
  /** Whether a finished turn whose last line ends with a question mark is put on the desk. */
  guessQuestions(): boolean;
  /** Puts a whole message into the member's terminal and submits it. */
  deliver(memberId: string, text: string): void;
  /** Types keys into the member's terminal exactly as given. */
  type(memberId: string, keys: string): void;
  running(memberId: string): boolean;
  /** How things stand with the member at this moment. */
  now(memberId: string): MemberNow;
  clock?(): number;
}

/** Whether this change is the end of a turn. */
export const endedTurn = (now: MemberNow, before: MemberNow): boolean => now.finished !== null && now.finished.at !== before.finished?.at;

/** When the turn that just ended began, as well as it is known. */
export function turnStart(now: MemberNow, before: MemberNow): number {
  if (before.turn) return Date.parse(before.turn.startedAt);
  const end = Date.parse(now.finished!.at);
  return now.finished!.tookMs === null ? end : end - now.finished!.tookMs;
}

const endsWithQuestion = (tail: string): boolean => /[?？]\s*$/.test(tail.split('\n').at(-1) ?? '');

export class Stops {
  #options: StopsOptions;
  /** Members asked to say it plainly: the desk item that waits for their answer. */
  #restating = new Map<string, string>();
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** When each member's current turn began handing things over, so a turn that ended in a hand-over is not also a question. */
  #handedOverAt = new Map<string, number>();

  constructor(options: StopsOptions) {
    this.#options = options;
  }

  /** A member handed something over with a tool: the turn that ends next is not a question to the user. */
  handedOver(memberId: string): void {
    this.#handedOverAt.set(memberId, (this.#options.clock ?? Date.now)());
  }

  /** Called with every change of what a member is doing. */
  changed(memberId: string, now: MemberNow, before: MemberNow): void {
    const { teamwork } = this.#options;
    const later = (run: () => Promise<void>) => {
      clearTimeout(this.#timers.get(memberId));
      this.#timers.set(
        memberId,
        setTimeout(() => {
          this.#timers.delete(memberId);
          void run().catch(() => {});
        }, SETTLE_MS),
      );
    };

    // Before its first turn (whether to trust the folder, whether to update): only the terminal can answer that, so the
    // crew list says it and there is no card to type into.
    if (now.question?.atStart) return;
    // The CLI stopped to be answered.
    if (now.question !== null && (before.question === null || before.question.atStart)) {
      const since = now.question.since;
      later(async () => {
        const tail = await this.#options.tail(memberId, TAIL_LINES);
        // Answered meanwhile (by the user, or by the plan they agreed to): there is nothing to put on the desk, and
        // nothing would take it off again.
        if (this.#options.now(memberId).question?.since === since) teamwork.putStopped(memberId, tail, 'confirm');
      });
      return;
    }

    // The question was answered where it was asked, or the CLI went on by itself, or it ended.
    if (before.question !== null && now.question === null) {
      teamwork.closeStopped(memberId, 'in-terminal', 'terminal', null, 'confirm');
    }

    // A new turn began: whatever looked like a question is being dealt with (unless that turn is the restating itself).
    if (now.turn !== null && before.turn === null) {
      teamwork.closeStopped(memberId, 'in-terminal', 'terminal', this.#restating.get(memberId) ?? null, 'looks-like-question');
    }
    if (!now.running && before.running) {
      this.#restating.delete(memberId);
      teamwork.closeStopped(memberId, 'in-terminal', 'system', null, null);
    }

    // A turn ended: a new "finished". (A CLI that does not report when a turn starts can finish
    // a short one before LUDYN noticed it begin, so the turn itself may never have been seen.)
    if (endedTurn(now, before) && now.running && now.question === null) {
      const startedAt = turnStart(now, before);
      const restating = this.#restating.get(memberId);
      // Another turn has run since the question: it is dealt with. Said here as well as at the
      // start of a turn, because a short turn of a CLI that does not report starts can be over
      // before LUDYN guessed that it began. (If this turn also ends in a question, it comes back.)
      if (!restating) teamwork.closeStopped(memberId, 'in-terminal', 'terminal', null, 'looks-like-question');
      later(async () => {
        const tail = await this.#options.tail(memberId, TAIL_LINES);
        if (restating) {
          this.#restating.delete(memberId);
          teamwork.restated(restating, tail);
          return;
        }
        if (!this.#options.guessQuestions() || (this.#handedOverAt.get(memberId) ?? 0) >= startedAt) return;
        if (endsWithQuestion(tail)) teamwork.putStopped(memberId, tail, 'looks-like-question');
      });
    }
  }

  /** "Say it plainly": asks the member to say again, in a few lines, what it needs. One more turn of theirs. */
  restate(itemId: string, input: Record<string, unknown>): void {
    const { teamwork } = this.#options;
    const item = teamwork.stoppedItem(itemId);
    if (item.reason === 'confirm') throw conflict('needs_keys', 'This member stopped on something that is answered with keys. Answer it in the terminal.');
    if (!item.memberId || !this.#options.running(item.memberId)) throw conflict('member_not_running', "This member's CLI is not running.");
    this.#restating.set(item.memberId, item.id);
    try {
      this.#options.deliver(item.memberId, RESTATE_TEXT[input['language'] === 'en' ? 'en' : 'zh-TW']);
    } catch (error) {
      this.#restating.delete(item.memberId);
      throw error;
    }
  }

  /** Answers from the desk: the text goes into the member's terminal, and the item is done. */
  reply(itemId: string, input: Record<string, unknown>): void {
    const { teamwork } = this.#options;
    const item = teamwork.stoppedItem(itemId);
    const text = typeof input['text'] === 'string' ? input['text'] : '';
    if (text.trim() === '') throw unprocessable('empty_message', 'There is nothing to send.');
    if (!item.memberId || !this.#options.running(item.memberId)) throw conflict('member_not_running', "This member's CLI is not running.");
    // Keys go only into the question they were meant for: the member may have gone on since the card was put there.
    if (item.reason === 'confirm' && this.#options.now(item.memberId).question === null) {
      teamwork.closeItem(item.id, 'in-terminal', 'system');
      throw conflict('question_gone', 'This member is not waiting at that question any more. Nothing was typed.');
    }
    // A confirmation is answered with keys, as typed; a question in words gets a whole message.
    if (item.reason === 'confirm') this.#options.type(item.memberId, `${text}\r`);
    else this.#options.deliver(item.memberId, text);
    this.#restating.delete(item.memberId);
    teamwork.closeItem(item.id, 'replied', input['via'] === 'phone' ? 'phone' : 'desktop');
  }

  /** "This was not a question": takes a guessed item off the desk. */
  dismiss(itemId: string): void {
    const { teamwork } = this.#options;
    const item = teamwork.stoppedItem(itemId);
    if (item.reason === 'confirm') throw conflict('needs_keys', 'This member is waiting for an answer in the terminal.');
    if (item.memberId) this.#restating.delete(item.memberId);
    teamwork.closeItem(item.id, 'dismissed', 'desktop');
  }

  close(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}
