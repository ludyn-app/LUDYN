import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CliId } from '../../shared/api-types.ts';
import { INTAKE_KINDS, type Handover, type IntakeAnswer, type IntakeCard, type IntakeKind, type IntakeQuestion, type IntakeRun, type IntakeSplitResult, type IntakeSuggestions, type IntakeTag, type QuestionType } from '../../shared/intake.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import type { Bench } from './bench.ts';
import { kindOf, splitPoints, tagsOf } from './intake-rules.ts';
import type { JsonSchema, SideSeat, SideSeatRun } from './side-seat.ts';
import type { Sentence } from './text.ts';

// Brain dump (一口氣收件). The core promise: every point of what was said has a place, or is marked as background. The
// rules split without AI; a side seat, when asked, splits and adds stickers, suggestions and questions, all of
// which wait for the user (dashed).

export const MAX_DUMP = 20_000;
/** At most 3 questions a card and 12 in all. */
export const QUESTIONS_PER_CARD = 3;
export const QUESTIONS_IN_ALL = 12;
/** A choice needs 2 options; the window shows 5 and folds the rest. */
export const FEWEST_OPTIONS = 2;
export const OPTIONS_SHOWN = 5;
/** Scraps the side seat is shown as maybe alike (the 10 nearest). */
const SIMILAR = 10;
const SIMILAR_BODY = 400;
/** Without a side seat, "much like" comes from a score: 0.60 by meaning, 0.6 by words. */
const ALIKE_SCORE = 0.6;
const SEAT_TIMEOUT_MS = 5 * 60_000;

export type Destination =
  | { kind: 'pile'; pileId: string }
  /** A pile the side seat named that does not exist yet: made only when put away. */
  | { kind: 'new-pile'; name: string }
  | { kind: 'drawer'; memberId: string }
  | { kind: 'quest'; memberId: string }
  | { kind: 'common-ground' }
  | { kind: 'discard' };

export interface IntakeItem {
  title: string;
  body: string;
  sentences: number[];
  openQuestions: string[];
  destination: Destination;
  /** The kind sticker as the user left it (null: torn off). Kept in the intake record only. */
  kind: IntakeKind | null;
  tags: IntakeTag[];
  answers: IntakeAnswer[];
  /** Applied suggestions. */
  alikeScrapId: string | null;
  conflict: { entryId: string; title: string } | null;
}

export interface ScrapCandidate {
  scrapId: string;
  title: string;
  pile: string;
  body: string;
  /** How alike to the asked text, 0..1, and how that was told. */
  score: number;
  by: 'meaning' | 'words';
}

export interface IntakeOptions {
  db: DatabaseSync;
  bench: Bench;
  member(memberId: string): { id: string; name: string; project_id: string } | undefined;
  assignQuest(memberId: string, title: string, text: string): { id: string };
  dropInDrawer(memberId: string, text: string): { id: string };
  /** A common-ground draft in the team board's outbox; throws when this LUDYN is not on a team. */
  commonGroundDraft(projectId: string, title: string, text: string): void;
  projectExists(projectId: string): boolean;
  // The second half: all optional, so the rules work without them.
  events?: EventHub;
  sideSeat?: SideSeat;
  projectFolder?(projectId: string): string | undefined;
  defaultCli?(): CliId;
  cliAvailable?(cli: CliId): boolean;
  commonGround?(projectId: string): Array<{ entryId: string; title: string; text: string }>;
  /** Scraps on the bench most like a text, best first. */
  scrapCandidates?(projectId: string, text: string, limit: number): Promise<ScrapCandidate[]>;
  now?(): number;
}

const newId = () => `itk_${randomBytes(8).toString('hex')}`;
const newRunId = () => `itr_${randomBytes(8).toString('hex')}`;
const emptySuggestions = (): IntakeSuggestions => ({ kind: null, pile: null, alike: null, conflict: null, tags: [] });
const trimComma = (text: string) => text.replace(/[，,]\s*$/, '');
const shorten = (text: string, max: number) => ([...text].length > max ? `${[...text].slice(0, max).join('')}…` : text);

/** The answer shape asked of the side seat. Strict (every field present, null when not used). */
export const INTAKE_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'body', 'sentences', 'kind', 'kind_why', 'tags', 'pile', 'pile_why', 'alike_scrap', 'alike_why', 'conflict_entry', 'conflict_why', 'questions'],
        additionalProperties: false,
        properties: {
          title: { type: 'string' },
          body: { type: 'string' },
          sentences: { type: 'array', items: { type: 'integer' } },
          kind: { type: ['string', 'null'] },
          kind_why: { type: ['string', 'null'] },
          tags: {
            type: 'array',
            items: { type: 'object', required: ['kind', 'text'], additionalProperties: false, properties: { kind: { type: 'string' }, text: { type: 'string' } } },
          },
          pile: { type: ['string', 'null'] },
          pile_why: { type: ['string', 'null'] },
          alike_scrap: { type: ['string', 'null'] },
          alike_why: { type: ['string', 'null'] },
          conflict_entry: { type: ['string', 'null'] },
          conflict_why: { type: ['string', 'null'] },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['text', 'why', 'type', 'options'],
              additionalProperties: false,
              properties: { text: { type: 'string' }, why: { type: 'string' }, type: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
            },
          },
        },
      },
    },
  },
};

interface RawSeatItem {
  title: string;
  body: string;
  sentences: number[];
  kind: string | null;
  kind_why: string | null;
  tags: Array<{ kind: string; text: string }>;
  pile: string | null;
  pile_why: string | null;
  alike_scrap: string | null;
  alike_why: string | null;
  conflict_entry: string | null;
  conflict_why: string | null;
  questions: Array<{ text: string; why: string; type: string; options: string[] }>;
}

/** The prompt for the side seat (listed word for word in the verification record). */
export function intakePrompt(input: unknown): string {
  return [
    "You are helping the user sort a brain dump in LUDYN: a long piece of text they wrote in one go. You only answer; you change nothing yourself and you must not edit any file.",
    'The text is given as numbered points ("points": n and text). Group the points into items: each item is one thing the user wants, noticed or asks. Every point should belong to exactly one item unless it is only background. "sentences" lists the numbers of the points the item comes from, as given; never invent a number. "title" is a short first line in the user\'s words (at most 40 characters); "body" is the item in the user\'s own words, not rewritten or summarised.',
    'For each item you may add, when you have a reason:',
    '- "kind": one of problem, request, change, question, only if it differs from "rule_kind" given for its first point; with "kind_why".',
    '- "tags": a work the user refers to (kind "reference", text = the work\'s name) or a number goal (kind "number", text = the words that say it).',
    '- "pile": the name of one of "piles" where it belongs, or a short new pile name; with "pile_why".',
    '- "alike_scrap": the id of one of "scraps" that says much the same thing; with "alike_why". Only when it really is the same thing.',
    '- "conflict_entry": the id of one of "common_ground" that the item goes against; with "conflict_why".',
    '- "questions": only questions whose answer changes what would be done next; none when the item is clear. At most 3 for an item and 12 in all. Each has "why" (why it matters). "type" is free, number, yes-no or choice; a choice has 2 to 5 short "options", all of them suggested answers in no particular order, and none of them marked as recommended or best. Other types have empty "options". Besides the options, the user may write an answer or leave the question open.',
    'Fields you do not use are null (or an empty list). Every "why" is one short sentence for the user. Write in the language of the text.',
    '[[LUDYN side seat: intake]]',
    '<<<INPUT',
    JSON.stringify(input),
    'INPUT>>>',
  ].join('\n\n');
}

export class Intake {
  #o: IntakeOptions;
  #runs = new Map<string, IntakeRun & { stop: AbortController }>();

  constructor(options: IntakeOptions) {
    this.#o = options;
  }

  #now(): string {
    return new Date(this.#o.now ? this.#o.now() : Date.now()).toISOString();
  }

  #text(input: unknown): string {
    const text = String(input ?? '');
    if (text.trim() === '') throw unprocessable('empty_dump', 'Paste or type something first.');
    if ([...text].length > MAX_DUMP) throw unprocessable('dump_too_long', `At most ${MAX_DUMP} characters at a time; split it into parts.`);
    return text;
  }

  #requireProject(projectId: string): void {
    if (!this.#o.projectExists(projectId)) throw notFound('project_not_found', 'No such project.');
  }

  /** "Split it up" without AI: one card per point, a kind sticker and tags by the rules, "much like" by score, no questions. */
  async split(projectId: string, input: Record<string, unknown>): Promise<IntakeSplitResult> {
    this.#requireProject(projectId);
    return this.#byRules(projectId, this.#text(input['text']), null);
  }

  async #byRules(projectId: string, text: string, fellBack: string | null): Promise<IntakeSplitResult> {
    const sentences = splitPoints(text);
    const items: IntakeCard[] = [];
    for (const [index, sentence] of sentences.entries()) {
      // A point cut at 「，且…」 keeps its comma in the text (so the coverage is whole), but not on the card.
      const words = trimComma(text.slice(sentence.start, sentence.end));
      const suggestions = emptySuggestions();
      const alike = await this.#alikeByScore(projectId, words);
      if (alike) suggestions.alike = alike;
      items.push({ title: shorten(words, 80), body: words, sentences: [index], kind: kindOf(words), tags: tagsOf(words), questions: [], suggestions, badSentences: false });
    }
    return { mode: 'rules', text, sentences, items, fellBack, notes: [] };
  }

  async #alikeByScore(projectId: string, words: string): Promise<IntakeSuggestions['alike']> {
    if (!this.#o.scrapCandidates) return null;
    const [best] = await this.#o.scrapCandidates(projectId, words, 1).catch(() => [] as ScrapCandidate[]);
    if (!best || best.score < ALIKE_SCORE) return null;
    return { scrapId: best.scrapId, title: best.title, why: best.by === 'meaning' ? 'similar-meaning' : 'similar-words' };
  }

  // ---- with a side seat ----------------------------------------------------------

  /** Starts a split on a side seat in the background; the window follows it by its id. */
  startSeat(projectId: string, input: Record<string, unknown>): IntakeRun {
    this.#requireProject(projectId);
    const text = this.#text(input['text']);
    const { sideSeat, projectFolder, defaultCli, cliAvailable } = this.#o;
    const folder = projectFolder?.(projectId);
    if (!sideSeat || !folder || !defaultCli) throw unprocessable('no_side_seat', 'Splitting with a side seat is not available here.');
    const cli = (input['cli'] === 'claude-code' || input['cli'] === 'codex' || input['cli'] === 'antigravity' ? input['cli'] : defaultCli()) as CliId;
    if (cliAvailable && !cliAvailable(cli)) throw unprocessable('cli_not_found', `${cli} is not installed on this computer.`);
    if ([...this.#runs.values()].some((run) => run.projectId === projectId && run.state === 'running')) throw conflict('intake_under_way', 'A split is already being made for this project.');
    const run = { id: newRunId(), projectId, state: 'running' as const, cli, startedAt: this.#now(), result: null, stop: new AbortController() };
    this.#runs.set(run.id, run);
    this.#announce(run);
    void this.#runSeat(run, text, folder, sideSeat);
    return this.#view(run);
  }

  run(runId: string): IntakeRun {
    const run = this.#runs.get(runId);
    if (!run) throw notFound('intake_run_not_found', 'No such split.');
    return this.#view(run);
  }

  /** Stops a split under way: the rules split it instead and say why (no error). */
  stopRun(runId: string): IntakeRun {
    const run = this.#runs.get(runId);
    if (!run) throw notFound('intake_run_not_found', 'No such split.');
    if (run.state === 'running') run.stop.abort();
    return this.#view(run);
  }

  #view(run: IntakeRun & { stop?: AbortController }): IntakeRun {
    return { id: run.id, projectId: run.projectId, state: run.state, cli: run.cli, startedAt: run.startedAt, result: run.result };
  }

  #announce(run: IntakeRun): void {
    this.#o.events?.publish('intake.changed', run.id, { projectId: run.projectId, runId: run.id, state: run.state });
  }

  /** What the side seat is given: the numbered points, piles, common ground, the most alike scraps. */
  async seatInput(projectId: string, text: string, sentences: Sentence[]) {
    const points = sentences.map((sentence, n) => {
      const words = text.slice(sentence.start, sentence.end);
      return { n, text: words, rule_kind: kindOf(words) };
    });
    const piles = this.#o.bench.board(projectId).piles.map((pile) => pile.name);
    const commonGround = (this.#o.commonGround?.(projectId) ?? []).map((entry) => ({ id: entry.entryId, title: entry.title, text: shorten(entry.text, SIMILAR_BODY) }));
    const scraps = this.#o.scrapCandidates ? await this.#o.scrapCandidates(projectId, text, SIMILAR).catch(() => [] as ScrapCandidate[]) : [];
    return { points, piles, common_ground: commonGround, scraps: scraps.map((scrap) => ({ id: scrap.scrapId, pile: scrap.pile, text: shorten(scrap.body, SIMILAR_BODY) })) };
  }

  async #runSeat(run: IntakeRun & { stop: AbortController }, text: string, folder: string, sideSeat: SideSeat): Promise<void> {
    const sentences = splitPoints(text);
    let result: IntakeSplitResult;
    try {
      const input = await this.seatInput(run.projectId, text, sentences);
      const prompt = intakePrompt(input);
      const answer = await sideSeat
        .run({ cli: run.cli as CliId, folder, prompt, schema: INTAKE_SCHEMA, timeoutMs: SEAT_TIMEOUT_MS, signal: run.stop.signal })
        .catch((error): SideSeatRun => ({ ok: false, output: null, prompts: [prompt], attempts: 1, error: error instanceof Error ? error.message : String(error), touchedProject: false, engine: run.cli as CliId, ms: 0 }));
      if (run.stop.signal.aborted) result = await this.#byRules(run.projectId, text, 'stopped');
      else if (!answer.ok) result = await this.#byRules(run.projectId, text, `failed: ${answer.error ?? 'no answer'}`);
      else if (answer.touchedProject) result = await this.#byRules(run.projectId, text, 'touched-project');
      else result = this.checkAnswer(run.projectId, text, sentences, (answer.output as { items: RawSeatItem[] }).items, input);
    } catch (error) {
      result = await this.#byRules(run.projectId, text, `failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    run.result = result;
    run.state = result.fellBack === 'stopped' ? 'stopped' : 'done';
    this.#announce(run);
  }

  /**
   * The side seat's answer, checked against what it was given (design: a position that does not fit the text marks
   * the card red). Ids it did not get are dropped; questions over the limits are dropped and said so; a choice with
   * fewer than 2 options becomes a free question; more than 5 options are kept (the window folds them).
   */
  checkAnswer(projectId: string, text: string, sentences: Sentence[], raw: RawSeatItem[], input: Awaited<ReturnType<Intake['seatInput']>>): IntakeSplitResult {
    const notes: string[] = [];
    const scraps = new Map(input.scraps.map((scrap) => [scrap.id, scrap]));
    const entries = new Map(input.common_ground.map((entry) => [entry.id, entry]));
    const piles = this.#o.bench.board(projectId).piles;
    let asked = 0;
    const items = raw.map((item, index): IntakeCard => {
      const valid = item.sentences.filter((n) => Number.isInteger(n) && n >= 0 && n < sentences.length);
      const unique = [...new Set(valid)].sort((a, b) => a - b);
      const badSentences = unique.length === 0 || valid.length !== item.sentences.length;
      const firstWords = unique.length > 0 ? text.slice(sentences[unique[0]!]!.start, sentences[unique[0]!]!.end) : item.body;
      const words = unique.map((n) => text.slice(sentences[n]!.start, sentences[n]!.end)).join('');
      const ruleKind = kindOf(firstWords);
      const suggestions = emptySuggestions();
      if (item.kind && (INTAKE_KINDS as readonly string[]).includes(item.kind) && item.kind !== ruleKind) suggestions.kind = { kind: item.kind as IntakeKind, why: item.kind_why ?? '' };
      if (item.pile && item.pile.trim() !== '') {
        const name = item.pile.trim().slice(0, 40);
        const pile = piles.find((candidate) => candidate.name === name);
        suggestions.pile = { pileId: pile?.id ?? null, name, why: item.pile_why ?? '' };
      }
      if (item.alike_scrap) {
        const scrap = scraps.get(item.alike_scrap);
        if (scrap) suggestions.alike = { scrapId: scrap.id, title: shorten(scrap.text.split('\n')[0] ?? '', 20), why: item.alike_why ?? '' };
        else notes.push(`unknown-scrap:${index}`);
      }
      if (item.conflict_entry) {
        const entry = entries.get(item.conflict_entry);
        if (entry) suggestions.conflict = { entryId: entry.id, title: entry.title, why: item.conflict_why ?? '' };
        else notes.push(`unknown-entry:${index}`);
      }
      const ruleTags = tagsOf(words);
      suggestions.tags = (item.tags ?? [])
        .filter((tag) => (tag.kind === 'reference' || tag.kind === 'number') && tag.text.trim() !== '' && !ruleTags.some((known) => known.kind === tag.kind && known.text === tag.text.trim()))
        .map((tag) => ({ kind: tag.kind as IntakeTag['kind'], text: tag.text.trim().slice(0, 60) }));
      const questions: IntakeQuestion[] = [];
      for (const question of item.questions ?? []) {
        if (question.text.trim() === '') continue;
        if (questions.length >= QUESTIONS_PER_CARD || asked >= QUESTIONS_IN_ALL) {
          notes.push(`question-dropped:${index}`);
          continue;
        }
        let type = (['free', 'number', 'yes-no', 'choice'] as const).includes(question.type as QuestionType) ? (question.type as QuestionType) : 'free';
        const options = type === 'choice' ? [...new Set((question.options ?? []).map((option) => option.trim()).filter(Boolean))].map((option) => option.slice(0, 80)) : [];
        if (type === 'choice' && options.length < FEWEST_OPTIONS) type = 'free';
        if (type === 'choice' && options.length > OPTIONS_SHOWN) notes.push(`many-options:${index}`);
        questions.push({ text: question.text.trim().slice(0, 300), why: (question.why ?? '').trim().slice(0, 300), type, options: type === 'choice' ? options : [] });
        asked++;
      }
      const title = item.title.trim() || shorten(words || item.body, 40);
      return { title: shorten(trimComma(title), 80), body: trimComma(item.body.trim() || words), sentences: badSentences ? [] : unique, kind: ruleKind, tags: ruleTags, questions, suggestions, badSentences };
    });
    return { mode: 'seat', text, sentences, items, fellBack: null, notes };
  }

  // ---- put away ---------------------------------------------------------------------------------

  #destination(projectId: string, raw: unknown): Destination {
    const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const memberOf = (id: unknown) => {
      const member = this.#o.member(String(id ?? ''));
      if (!member || member.project_id !== projectId) throw unprocessable('invalid_member', 'Choose a member of this project.');
      return member.id;
    };
    switch (value['kind']) {
      case 'pile':
        return { kind: 'pile', pileId: String(value['pileId'] ?? '') };
      case 'new-pile': {
        const name = String(value['name'] ?? '').trim();
        if (name === '') throw unprocessable('invalid_pile', 'A new pile needs a name.');
        return { kind: 'new-pile', name };
      }
      case 'drawer':
        return { kind: 'drawer', memberId: memberOf(value['memberId']) };
      case 'quest':
        return { kind: 'quest', memberId: memberOf(value['memberId']) };
      case 'common-ground':
        return { kind: 'common-ground' };
      case 'discard':
        return { kind: 'discard' };
      default:
        throw unprocessable('invalid_destination', 'Each item needs a place: a pile, a drawer, a quest, a common-ground draft or discard.');
    }
  }

  /**
   * "Put away": writes everything at once. Every point must belong to an item or be marked background; the whole text
   * is kept as the intake record the scraps point back to. A card with answers (or a conflict the user kept) carries a
   * hand-over slip to its scrap; a card the user said is much like a scrap is merged into it. The kind sticker and
   * tags stay in the intake record only.
   */
  putAway(projectId: string, input: Record<string, unknown>) {
    this.#requireProject(projectId);
    const text = this.#text(input['text']);
    const sentences = splitPoints(text);
    const rawItems = Array.isArray(input['items']) ? (input['items'] as Array<Record<string, unknown>>) : [];
    const background = new Set(Array.isArray(input['background']) ? (input['background'] as unknown[]).map(Number) : []);
    const items: IntakeItem[] = rawItems.map((raw) => {
      const kind = typeof raw['kind'] === 'string' && (INTAKE_KINDS as readonly string[]).includes(raw['kind']) ? (raw['kind'] as IntakeKind) : null;
      const tags = (Array.isArray(raw['tags']) ? (raw['tags'] as Array<Record<string, unknown>>) : [])
        .filter((tag) => tag['kind'] === 'reference' || tag['kind'] === 'number')
        .map((tag) => ({ kind: tag['kind'] as IntakeTag['kind'], text: String(tag['text'] ?? '').slice(0, 60) }));
      const answers = (Array.isArray(raw['answers']) ? (raw['answers'] as Array<Record<string, unknown>>) : []).slice(0, QUESTIONS_PER_CARD).map((answer) => ({
        question: String(answer['question'] ?? '').slice(0, 300),
        why: String(answer['why'] ?? '').slice(0, 300),
        answer: answer['answer'] === null || answer['answer'] === undefined ? null : String(answer['answer']).slice(0, 2000),
      }));
      const conflictRaw = raw['conflict'] as Record<string, unknown> | null | undefined;
      return {
        title: String(raw['title'] ?? '').trim(),
        body: String(raw['body'] ?? '').trim(),
        sentences: Array.isArray(raw['sentences']) ? [...new Set((raw['sentences'] as unknown[]).map(Number))].filter((index) => Number.isInteger(index) && index >= 0 && index < sentences.length).sort((a, b) => a - b) : [],
        openQuestions: Array.isArray(raw['openQuestions']) ? (raw['openQuestions'] as unknown[]).map(String).filter(Boolean) : [],
        destination: this.#destination(projectId, raw['destination']),
        kind,
        tags,
        answers,
        alikeScrapId: typeof raw['alikeScrapId'] === 'string' && raw['alikeScrapId'] !== '' ? raw['alikeScrapId'] : null,
        conflict: conflictRaw && typeof conflictRaw === 'object' ? { entryId: String(conflictRaw['entryId'] ?? ''), title: String(conflictRaw['title'] ?? '').slice(0, 200) } : null,
      };
    });
    const placed = new Set(items.flatMap((item) => item.sentences));
    const unplaced = sentences.map((_, index) => index).filter((index) => !placed.has(index) && !background.has(index));
    if (unplaced.length > 0) throw unprocessable('not_all_placed', `${unplaced.length} sentence(s) have no place yet; give them one or mark them as background.`);
    for (const item of items) if (item.destination.kind !== 'discard' && item.body === '' && item.title === '') throw unprocessable('empty_item', 'An item needs a title or some text.');

    const intakeId = newId();
    const at = this.#now();
    const results: Array<{ item: number; kind: string; id: string; mergedInto?: string }> = [];
    items.forEach((item, index) => {
      const ref = `${intakeId}#${item.sentences.join(',')}`;
      const words = item.body === '' ? item.title : item.title !== '' && !item.body.startsWith(item.title) ? `${item.title}\n${item.body}` : item.body;
      // The words exactly as said: the item's points from the text.
      const said = item.sentences.map((n) => text.slice(sentences[n]!.start, sentences[n]!.end)).join('\n');
      const handover: Handover | null = item.answers.length > 0 || item.conflict ? { words: said, answers: item.answers, conflict: item.conflict, at } : null;
      // Questions left open are kept on the scrap too.
      const openQuestions = [...item.openQuestions, ...item.answers.filter((answer) => answer.answer === null).map((answer) => answer.question)];
      // A new pile is made now, after every check passed (two cards naming the same new pile share it).
      if (item.destination.kind === 'new-pile') {
        const name = item.destination.name;
        const pileId = this.#o.bench.board(projectId).piles.find((pile) => pile.name === name)?.id ?? this.#o.bench.createPile(projectId, { name }).id;
        item.destination = { kind: 'pile', pileId };
      }
      switch (item.destination.kind) {
        case 'pile': {
          const scrapId = this.#o.bench.createScrap(projectId, { pileId: item.destination.pileId, body: words, openQuestions, handovers: handover ? [handover] : [] }, { kind: 'user', id: '' }, { kind: 'dump', ref });
          if (item.alikeScrapId) {
            this.#o.bench.merge(item.alikeScrapId, [scrapId], { kind: 'user', id: '' }, 'brain dump: much like this scrap');
            results.push({ item: index, kind: 'scrap', id: scrapId, mergedInto: item.alikeScrapId });
          } else results.push({ item: index, kind: 'scrap', id: scrapId });
          break;
        }
        case 'drawer':
          results.push({ item: index, kind: 'drawer', id: this.#o.dropInDrawer(item.destination.memberId, words).id });
          break;
        case 'quest':
          results.push({ item: index, kind: 'quest', id: this.#o.assignQuest(item.destination.memberId, item.title || words.slice(0, 80), item.body).id });
          break;
        case 'common-ground':
          this.#o.commonGroundDraft(projectId, item.title || words.slice(0, 80), item.body);
          results.push({ item: index, kind: 'common-ground', id: '' });
          break;
        case 'discard':
          results.push({ item: index, kind: 'discard', id: '' });
          break;
      }
    });
    this.#o.db
      .prepare('INSERT INTO intakes (id, project_id, text, sentences, result, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        intakeId,
        projectId,
        text,
        JSON.stringify(sentences),
        JSON.stringify({ items: items.map(({ title, sentences: of, destination, kind, tags, answers }) => ({ title, sentences: of, destination, kind, tags, answers })), background: [...background], results }),
        at,
      );
    return { intakeId, results };
  }

  /** The intake record, for "where it came from": the text and its points. */
  record(intakeId: string): { id: string; projectId: string; text: string; sentences: Sentence[]; createdAt: string } {
    const row = this.#o.db.prepare('SELECT * FROM intakes WHERE id = ?').get(intakeId) as { id: string; project_id: string; text: string; sentences: string; created_at: string } | undefined;
    if (!row) throw notFound('intake_not_found', 'No such intake record.');
    return { id: row.id, projectId: row.project_id, text: row.text, sentences: JSON.parse(row.sentences) as Sentence[], createdAt: row.created_at };
  }
}
