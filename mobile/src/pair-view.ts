// What the pairing screens show for each state, kept apart from React so the Node tests can check
// it: the code boxes as the user types or pastes, the time left to say yes, and which words a failure gets.
import { PAIR_CODE_ALPHABET, PAIR_CODE_LENGTH } from '../../src/shared/phone.ts';
import type { PairFailure } from './link/link.ts';
import type { Lang, WordKey } from './words';

export const BOXES = 5;
export const BOX = 4;

/** As the user types: upper case, I and L as 1, O as 0, anything else outside the alphabet dropped. */
export function cleanCode(text: string): string {
  return [...text.toUpperCase().replace(/[IL]/g, '1').replace(/O/g, '0')].filter((c) => PAIR_CODE_ALPHABET.includes(c)).join('');
}

/**
 * Box `box` now holds `value` (typed or pasted). The whole code is rebuilt: what was before the box, the cleaned value,
 * what was after it; at most 20 symbols. A paste of the whole code from the first box fills all five. `focus` is the box
 * the cursor goes to: the next one once this one is full.
 */
export function typeIntoBox(code: string, box: number, value: string): { code: string; focus: number } {
  const before = code.slice(0, box * BOX);
  const after = code.slice((box + 1) * BOX);
  const typed = cleanCode(value);
  const next = (before + typed + (typed.length > BOX ? '' : after)).slice(0, PAIR_CODE_LENGTH);
  const end = before.length + typed.length;
  return { code: next, focus: typed.length >= BOX ? Math.min(BOXES - 1, Math.floor(end / BOX)) : box };
}

export function boxes(code: string): string[] {
  return Array.from({ length: BOXES }, (_, i) => code.slice(i * BOX, (i + 1) * BOX));
}

/** 「9 分 10 秒」 / 「9 min 10 s」: the time left to say yes on the computer (ph.wait.left). */
export function timeLeft(lang: Lang, ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return lang === 'zh' ? (m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`) : m > 0 ? `${m} min ${s} s` : `${s} s`;
}

/** The check code in two groups of three (the waiting screen). */
export function wordsShown(words: string): string {
  return `${words.slice(0, 3)} ${words.slice(3)}`;
}

/**
 * Where a failure is shown and how. Under the typed code: the words, whether the five boxes get the warning frame, and
 * whether Connect stays off until the code is changed. A screen of its own for an ending after the handshake.
 */
export type FailureView = { screen: 'code'; word: WordKey; red: boolean; blocked: boolean } | { screen: 'fail'; word: WordKey };

export function failureView(why: PairFailure): FailureView {
  switch (why) {
    case 'bad_code':
      return { screen: 'code', word: 'ph.code.bad', red: true, blocked: false };
    case 'not_found':
      return { screen: 'code', word: 'ph.code.unknown', red: true, blocked: false };
    case 'expired':
      return { screen: 'code', word: 'ph.code.dead', red: true, blocked: true };
    case 'no_mailbox':
      return { screen: 'code', word: 'ph.code.nobox', red: false, blocked: false };
    case 'no_answer':
      return { screen: 'code', word: 'ph.code.noanswer', red: false, blocked: false };
    case 'too_many':
      return { screen: 'code', word: 'ph.code.slow', red: false, blocked: false };
    case 'declined':
      return { screen: 'fail', word: 'ph.fail.refused' };
    case 'timed_out':
      return { screen: 'fail', word: 'ph.fail.timeout' };
    case 'scan_expired':
      return { screen: 'fail', word: 'ph.fail.expired' };
    case 'scan_notours':
      return { screen: 'fail', word: 'ph.fail.notours' };
  }
}
