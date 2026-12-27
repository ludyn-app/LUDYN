import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { unprocessable } from '../errors.ts';

// Checking one batch of a member's questions (five rules). Each question is taken or refused on its own, with a
// code from the table; the numbers are the design's (provisional). LUDYN checks that the math is there, never
// that it is right. Pure apart from looking at simulation files.

export const QUOTE_MAX = 300;
export const LINE_MAX = 200;
export const RESULT_MAX = 2000;
export const PER_CHAPTER_MAX = 6;
export const PER_ROUND_MAX = 15;

export type QuestionKind = 'unclear' | 'missing' | 'conflict';
export type AnswerType = 'choice' | 'number' | 'yes_no' | 'free';
export type QuestionCode =
  | 'quote_not_found' | 'over_limit' | 'no_player_moment' | 'no_question' | 'too_few_options' | 'no_for_the_player'
  | 'no_other_quote' | 'needs_math' | 'run_not_found' | 'file_outside' | 'too_long' | 'not_in_round';

export interface Math {
  target: string;
  formula?: string;
  /** `run`: a run LUDYN made itself; its words are LUDYN's then, not the member's. */
  simulation?: { command: string; result: string; files: string[]; run?: string };
}

/** What a run LUDYN made came to; null when the project has no such run. */
export type RunLookup = (runId: string) => { command: string; result: string; files: string[] } | null;

export interface CheckedQuestion {
  chapter: string;
  quote: string;
  kind: QuestionKind;
  otherQuote: { chapter: string; quote: string } | null;
  playerMoment: string;
  question: string;
  answerType: AnswerType;
  /** In the member's order, with no mark on any (rule 2: the view is a paragraph under them, not an option). */
  options: Array<{ answer: string; forThePlayer: string }>;
  view: string;
  math: Math | null;
}

export interface RoundContext {
  /** The round's chapters: id → the accepted text the member read, and whether it is a numbers chapter. */
  chapters: Map<string, { text: string; numbers: boolean }>;
  /** Questions this round already holds per chapter (a round's limits count them too). */
  alreadyAsked: Map<string, number>;
  projectFolder: string;
  simulationOf?: RunLookup;
}

const chars = (text: string) => [...text].length;
const squash = (text: string) => text.replace(/\s+/g, '');
/** Found in the text, ignoring white space differences. */
export const quoteFound = (text: string, quote: string) => squash(quote) !== '' && squash(text).includes(squash(quote));

/**
 * A figure: Arabic digits, or Chinese numerals followed by a measure word. The measure words are a list
 * LUDYN chose.
 */
// Words that also mean something else after 一 or 十 (一點 'a bit', 十分 'very', 一成不變, 一回事) are left out.
const MEASURE = '個|次|分鐘|秒|小時|天|週|月|年|關|顆|倍|級|張|隻|把|條|枚|元|塊|局|層|%|％';
const FIGURE = new RegExp(`[0-9０-９]|[零一二兩三四五六七八九十百千萬]+\\s*(?:${MEASURE})`);
export const hasFigure = (text: string) => FIGURE.test(text);

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Inside the project after resolving the real place, and existing (as for pictures). */
function insideProject(projectFolder: string, file: string): boolean {
  if (!file || path.isAbsolute(file) || /^[a-zA-Z]:/.test(file) || file.startsWith('\\\\')) return false;
  const full = path.join(projectFolder, file);
  if (!existsSync(full)) return false;
  try {
    const real = realpathSync.native(full);
    const root = realpathSync.native(projectFolder);
    const relative = path.relative(root, real);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

export function checkMath(raw: unknown, projectFolder: string, simulationOf?: RunLookup): { math: Math } | { code: QuestionCode; path?: string } | { none: true } {
  if (raw === undefined || raw === null) return { none: true };
  if (typeof raw !== 'object') return { code: 'needs_math' };
  const given = raw as Record<string, unknown>;
  const target = text(given['target']);
  const formula = text(given['formula']);
  const sim = given['simulation'] as Record<string, unknown> | undefined;
  if (!target || (!formula && !sim)) return { code: 'needs_math' };
  const math: Math = { target };
  if (formula) math.formula = formula;
  const runId = sim ? text(sim['run']) : '';
  if (runId) {
    const found = simulationOf?.(runId);
    if (!found) return { code: 'run_not_found', path: runId };
    math.simulation = { ...found, run: runId };
  } else if (sim) {
    const result = text(sim['result']);
    const command = text(sim['command']);
    const files = Array.isArray(sim['files']) ? (sim['files'] as unknown[]).filter((file): file is string => typeof file === 'string') : [];
    if (!command || !result) return { code: 'needs_math' };
    if (chars(result) > RESULT_MAX) return { code: 'too_long' };
    for (const file of files) if (!insideProject(projectFolder, file)) return { code: 'file_outside', path: file };
    math.simulation = { command, result, files };
  }
  return { math };
}

/**
 * Checks a batch. Shape errors that the tool's schema already forbids (an unknown kind or answer type, a question that
 * is not an object) are a 422 for the whole call; everything in the table refuses that one question. After that, the
 * limits keep the first questions in the member's order (6 per chapter, 15 per round, counting what the round already
 * holds) and refuse the rest with over_limit.
 */
export function checkBatch(raw: unknown, round: RoundContext): { taken: CheckedQuestion[]; refused: Array<{ index: number; code: QuestionCode; path?: string }> } {
  if (!Array.isArray(raw)) throw unprocessable('invalid_argument', 'questions must be a list.');
  const taken: Array<{ index: number; question: CheckedQuestion }> = [];
  const refused: Array<{ index: number; code: QuestionCode; path?: string }> = [];
  raw.forEach((item, index) => {
    if (!item || typeof item !== 'object') throw unprocessable('invalid_argument', `Question ${index + 1} is not an object.`);
    const q = item as Record<string, unknown>;
    const kind = q['kind'];
    const answerType = q['answer_type'];
    if (kind !== 'unclear' && kind !== 'missing' && kind !== 'conflict') throw unprocessable('invalid_argument', `Question ${index + 1}: kind must be unclear, missing or conflict.`);
    if (answerType !== 'choice' && answerType !== 'number' && answerType !== 'yes_no' && answerType !== 'free') throw unprocessable('invalid_argument', `Question ${index + 1}: answer_type must be choice, number, yes_no or free.`);
    const refuse = (code: QuestionCode, extra: { path?: string } = {}) => refused.push({ index, code, ...extra });

    const chapter = text(q['chapter']);
    const inRound = round.chapters.get(chapter);
    if (!inRound) return refuse('not_in_round');
    const quote = text(q['quote']);
    if (chars(quote) > QUOTE_MAX) return refuse('too_long');
    if (!quoteFound(inRound.text, quote)) return refuse('quote_not_found');

    let otherQuote: CheckedQuestion['otherQuote'] = null;
    if (kind === 'conflict') {
      const other = q['other_quote'] as Record<string, unknown> | undefined;
      const otherChapter = other && typeof other === 'object' ? text(other['chapter']) : '';
      const otherText = other && typeof other === 'object' ? text(other['quote']) : '';
      const where = round.chapters.get(otherChapter);
      if (!where || chars(otherText) > QUOTE_MAX || !quoteFound(where.text, otherText)) return refuse('no_other_quote');
      otherQuote = { chapter: otherChapter, quote: otherText };
    }

    const playerMoment = text(q['player_moment']);
    if (!playerMoment) return refuse('no_player_moment');
    const question = text(q['question']);
    if (!question) return refuse('no_question');
    if (chars(playerMoment) > LINE_MAX || chars(question) > LINE_MAX) return refuse('too_long');

    const options: CheckedQuestion['options'] = [];
    if (answerType === 'choice') {
      const given = Array.isArray(q['options']) ? (q['options'] as unknown[]) : [];
      if (given.length < 2) return refuse('too_few_options');
      for (const option of given) {
        const answer = option && typeof option === 'object' ? text((option as Record<string, unknown>)['answer']) : '';
        const forThePlayer = option && typeof option === 'object' ? text((option as Record<string, unknown>)['for_the_player']) : '';
        if (!answer || !forThePlayer) return refuse('no_for_the_player');
        options.push({ answer, forThePlayer });
      }
    }
    const view = text(q['view']);

    // Numbers chapter: options or the view carrying a figure need the math.
    const math = checkMath(q['math'], round.projectFolder, round.simulationOf);
    if ('code' in math) return refuse(math.code, math.path ? { path: math.path } : {});
    const figures = inRound.numbers && (hasFigure(view) || options.some((option) => hasFigure(option.answer) || hasFigure(option.forThePlayer)));
    if (figures && !('math' in math)) return refuse('needs_math');

    taken.push({ index, question: { chapter, quote, kind, otherQuote, playerMoment, question, answerType, options, view, math: 'math' in math ? math.math : null } });
  });

  // The limits, in the member's order.
  const perChapter = new Map(round.alreadyAsked);
  let total = [...round.alreadyAsked.values()].reduce((sum, n) => sum + n, 0);
  const kept: CheckedQuestion[] = [];
  for (const { index, question } of taken) {
    const inChapter = perChapter.get(question.chapter) ?? 0;
    if (inChapter >= PER_CHAPTER_MAX || total >= PER_ROUND_MAX) {
      refused.push({ index, code: 'over_limit' });
      continue;
    }
    perChapter.set(question.chapter, inChapter + 1);
    total += 1;
    kept.push(question);
  }
  refused.sort((a, b) => a.index - b.index);
  return { taken: kept, refused };
}
