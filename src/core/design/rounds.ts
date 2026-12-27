import type { DatabaseSync } from 'node:sqlite';
import { ApiError, conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { hasConflictMarkers, parseChapter, readableText } from './format.ts';
import { checkBatch, LINE_MAX, QUOTE_MAX, quoteFound, type CheckedQuestion, type RunLookup } from './questions.ts';
import { DELETED_CHAPTER, fill, OPEN_REFUSAL, OTHER, QUESTION_REFUSAL, questText, RUN_NOT_FOUND, TERMINAL, type Language } from './say.ts';
import type { DesignStore } from './store.ts';

// Rounds of questions on the design doc. A round is an ordinary quest given with Teamwork.assign; sending the
// questions is the member handing the quest to the boss (hand_over kind "ask"), so the desk, the trail and who holds
// the quest work as for any quest; sending the answers back is the user's reply on that desk item. Answers never go
// into the terminal: one fixed line says they are ready, the member reads them with open_design_doc. Members'
// sentences are the reviewed ones (say.ts).

/** What a round needs from teamwork (Teamwork satisfies it). */
export interface RoundTeamwork {
  assign(memberId: string, input: { title: string; text: string }): { id: string };
  get(questId: string): { holderMemberId: string | null; acceptedAt: string | null };
  handOver(callerId: string, input: Record<string, unknown>): { result: string; reason: string };
  desk(): Array<{ id: string; kind: string; questId: string | null }>;
  reply(itemId: string, input: { text: string }): unknown;
}

export interface RoundOptions {
  teamwork: RoundTeamwork;
  languageOf(memberId: string): Language;
  nameOf(memberId: string): string;
  /** The book's target play time now (README.md), or null. */
  targetOf(projectId: string): string | null;
  /** The project a member belongs to (a round's member must be one of this project's). */
  memberProject?(memberId: string): string | undefined;
  /** The project's members in their order, with role and CLI, for the "請隊員追問" dialog. */
  membersOf?(projectId: string): Array<{ id: string; name: string; roleId: string; cli: string; hasTools?: boolean; rolePreset?: string | null }>;
  /** A "differs" report becomes a "built differently" item on the chapter (DesignLinks.builtDifferently). */
  builtDifferently?(linkId: string, note: string, memberId: string): void;
  /** A run LUDYN made, given as a question's math. */
  simulationOf?(projectId: string, runId: string): ReturnType<RunLookup>;
  clock?: () => number;
}

/** The quest title. */
export const QUEST_TITLE = { 'zh-TW': { one: '追問企劃書：〈章〉', whole: '追問企劃書：整份' }, en: { one: 'Question the design doc: {chapter}', whole: 'Question the design doc: whole doc' } } as const;

/**
 * The CLIs that reach LUDYN's tools. Antigravity CLI does not yet (note, still waiting for the hands-on check),
 * so it is offered disabled in the dialog and a round cannot be started with it.
 */
const CLIS_WITH_LUDYN_TOOLS: readonly string[] = ['claude-code', 'codex'];

/** Whether a member can use LUDYN's tools: what is known about it now, else by its CLI. */
export const hasLudynTools = (member: { cli: string; hasTools?: boolean }): boolean => member.hasTools ?? CLIS_WITH_LUDYN_TOOLS.includes(member.cli);

/** Why a chapter cannot be picked in the dialog (existing codes, and git_conflict). */
export type ChapterNotPickable = 'changed_outside' | 'git_conflict' | 'chapter_in_round';

export interface RoundDialog {
  members: Array<{ memberId: string; name: string; roleId: string; cli: string; usable: boolean; reason?: 'no_ludyn_tools' }>;
  /** The member picked by default: the numbers designer when the scope has a numbers chapter and there is one, else the designer, else the first usable member. Null when no member can be used. */
  defaultMemberId: string | null;
  /** No member with the designer (or numbers designer) role: the dialog says so beside the default. */
  noDesignerRole: boolean;
  chapters: Array<{ chapterId: string; pickable: boolean; reason?: ChapterNotPickable; by?: string }>;
  /** The scope has a numbers chapter and the target play time is not filled in: the reminder line. */
  targetMissingForNumbers: boolean;
}

export type AnswerInput = { answer: string } | { leftOpen: true } | { skip: true; reason?: string } | { open: true };

/** An error members read, in their language, with the sentence; the code is the table's. */
function refusal(status: number, code: string, sentence: string): ApiError {
  return new ApiError(status, code, sentence);
}

export class DesignRounds {
  #db: DatabaseSync;
  #store: DesignStore;
  #o: RoundOptions;

  constructor(db: DatabaseSync, store: DesignStore, options: RoundOptions) {
    this.#db = db;
    this.#store = store;
    this.#o = options;
  }

  #now(): string {
    return new Date((this.#o.clock ?? Date.now)()).toISOString();
  }

  #titleOf(projectId: string, chapterId: string): string {
    const accepted = this.#store.accepted(projectId, chapterId);
    return accepted ? parseChapter(accepted.text).title || accepted.file.replace(/\.md$/i, '') : chapterId;
  }

  /** Rounds whose quest is not finished, with their chapters. */
  /**
   * What the "請隊員追問" dialog offers for a scope (chapter ids; the whole doc when empty): the members (a CLI that
   * does not reach LUDYN's tools is offered disabled), the default member (the numbers designer `balancer` when the
   * scope has a numbers chapter and the project has one, else the designer `designer`, else the first usable
   * member, with noDesignerRole), each chapter and why it cannot be picked (changed outside, a git conflict on
   * disk, already in a round), and whether to remind that the target play time is missing.
   */
  dialog(projectId: string, chapterIds: string[]): RoundDialog {
    const all = this.#store.chapters(projectId).map((one) => one.chapterId);
    const scope = chapterIds.length > 0 ? chapterIds : all;
    // Who is questioning a chapter already (its name goes with the reason: "〈隊員〉正在追問這一章").
    const busyBy = new Map(this.#openRounds(projectId).flatMap((round) => round.chapters.map((c) => [c.chapter, round.memberId] as const)));
    let numbers = false;
    const chapters = scope.map((chapterId) => {
      const accepted = this.#store.accepted(projectId, chapterId);
      if (!accepted) throw notFound('chapter_not_found', `No such chapter: ${chapterId}`);
      if (parseChapter(accepted.text).numbers) numbers = true;
      const disk = this.#store.diskState(projectId, chapterId);
      if (disk.state === 'changed' && hasConflictMarkers(disk.text)) return { chapterId, pickable: false, reason: 'git_conflict' as const };
      if (disk.state !== 'same') return { chapterId, pickable: false, reason: 'changed_outside' as const };
      if (busyBy.has(chapterId)) return { chapterId, pickable: false, reason: 'chapter_in_round' as const, by: this.#o.nameOf(busyBy.get(chapterId)!) };
      return { chapterId, pickable: true };
    });
    const members = (this.#o.membersOf?.(projectId) ?? []).map((member) => {
      const usable = hasLudynTools(member);
      return { memberId: member.id, name: member.name, roleId: member.roleId, cli: member.cli, usable, ...(usable ? {} : { reason: 'no_ludyn_tools' as const }) };
    });
    // The preset a member's role is or was adjusted from (a custom role's based_on); null when not known. Given
    // without rolePreset, the role id itself is taken as the preset.
    const presets = new Map((this.#o.membersOf?.(projectId) ?? []).map((member) => [member.id, member.rolePreset === undefined ? member.roleId : member.rolePreset]));
    const isRole = (memberId: string, preset: string) => presets.get(memberId) === preset;
    const usable = members.filter((member) => member.usable);
    const pick = (numbers ? usable.find((member) => isRole(member.memberId, 'balancer')) : undefined) ?? usable.find((member) => isRole(member.memberId, 'designer'));
    return {
      members,
      defaultMemberId: (pick ?? usable[0])?.memberId ?? null,
      // "這個專案沒有企劃角色的隊員" is said only when it is sure: no member's role is or comes from the designer or the
      // numbers designer, and no member has a custom role of unknown origin (it may be a designer the user wrote
      // from nothing). One on a CLI without the tools still has the role; it is shown disabled with its own reason.
      noDesignerRole: !members.some((member) => {
        const preset = presets.get(member.memberId);
        return preset === null || preset === 'designer' || preset === 'balancer';
      }),
      chapters,
      targetMissingForNumbers: numbers && this.#o.targetOf(projectId) === null,
    };
  }

  #openRounds(projectId: string): Array<{ id: string; questId: string | null; memberId: string; chapters: Array<{ chapter: string; revision: number }> }> {
    const rows = this.#db.prepare("SELECT id, quest_id, member_id, chapters FROM design_rounds WHERE project_id = ? AND kind = 'question'").all(projectId) as Array<{ id: string; quest_id: string | null; member_id: string; chapters: string }>;
    return rows
      .filter((row) => row.quest_id !== null && this.#o.teamwork.get(row.quest_id).acceptedAt === null)
      .map((row) => ({ id: row.id, questId: row.quest_id, memberId: row.member_id, chapters: JSON.parse(row.chapters) as Array<{ chapter: string; revision: number }> }));
  }

  /**
   * "請隊員追問" → 開始: only chapters that are accepted, not changed outside, and not in another open round. Opens the
   * quest (title and fixed text in the member's language) and records the round with each chapter's accepted version
   * at the start. `whole` picks the title for the whole doc.
   */
  start(projectId: string, input: { memberId: string; chapters: string[]; whole?: boolean }): { roundId: string; questId: string } {
    const doc = this.#store.doc(projectId);
    if (!doc) throw notFound('no_design_doc', 'This project has no design doc.');
    if (!doc.confirmedAt) throw conflict('not_confirmed_yet', 'The design doc is not confirmed on this computer yet.');
    if (input.chapters.length === 0) throw unprocessable('invalid_chapters', 'Pick at least one chapter.');
    if (this.#o.memberProject && this.#o.memberProject(input.memberId) !== projectId) throw notFound('member_not_found', 'No such member in this project.');
    // A member whose CLI does not reach LUDYN's tools could not read the doc or send questions.
    const asked = this.#o.membersOf?.(projectId).find((member) => member.id === input.memberId);
    if (asked && !hasLudynTools(asked)) throw unprocessable('member_has_no_tools', "This member's CLI cannot use LUDYN's tools.");
    const busy = new Set(this.#openRounds(projectId).flatMap((round) => round.chapters.map((c) => c.chapter)));
    const chapters = input.chapters.map((chapter) => {
      const accepted = this.#store.accepted(projectId, chapter);
      if (!accepted) throw notFound('chapter_not_found', `No such chapter: ${chapter}`);
      if (this.#store.diskState(projectId, chapter).state !== 'same') throw conflict('changed_outside', `The chapter ${chapter} was changed outside LUDYN.`);
      if (busy.has(chapter)) throw conflict('chapter_in_round', `The chapter ${chapter} is already being questioned.`);
      return { chapter, revision: accepted.revision };
    });
    const language = this.#o.languageOf(input.memberId);
    const names = chapters.map((c) => this.#titleOf(projectId, c.chapter)).join(language === 'en' ? ', ' : '、');
    const title = input.whole ? QUEST_TITLE[language].whole : fill(QUEST_TITLE[language].one, { chapter: names });
    const roundId = newId('rnd');
    const text = questText(language, { chapters: names, round: roundId, target: this.#o.targetOf(projectId), folder: doc.folder });
    const quest = this.#o.teamwork.assign(input.memberId, { title, text });
    // asks_target: started while the target play time is not filled in, so the text asks for it as the first question
    // (the offer is about that question only, decided now, not guessed later).
    const asksTarget = this.#o.targetOf(projectId) === null ? 1 : 0;
    this.#db.prepare("INSERT INTO design_rounds (id, project_id, kind, member_id, quest_id, chapters, created_at, asks_target) VALUES (?, ?, 'question', ?, ?, ?, ?, ?)").run(roundId, projectId, input.memberId, quest.id, JSON.stringify(chapters), this.#now(), asksTarget);
    return { roundId, questId: quest.id };
  }

  #round(roundId: unknown): { id: string; projectId: string; memberId: string; questId: string | null; chapters: Array<{ chapter: string; revision: number }> } | undefined {
    if (typeof roundId !== 'string') return undefined;
    const row = this.#db.prepare('SELECT * FROM design_rounds WHERE id = ?').get(roundId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return { id: row['id'] as string, projectId: row['project_id'] as string, memberId: row['member_id'] as string, questId: row['quest_id'] as string | null, chapters: JSON.parse(row['chapters'] as string) };
  }

  /**
   * question_design_doc: each question checked on its own; at least one taken (or none, with a reason) hands the
   * quest to the boss with the desk line; none taken leaves it with the member.
   */
  submit(callerId: string, input: Record<string, unknown>): { taken: number; refused: Array<{ index: number; reason: string }>; result: 'on_boss_desk' | 'refused' } {
    const language = this.#o.languageOf(callerId);
    const round = this.#round(input['round_id']);
    if (!round) throw refusal(404, 'round_not_found', fill(OPEN_REFUSAL.round_not_found[language], { round: String(input['round_id'] ?? '') }));
    const quest = round.questId ? this.#o.teamwork.get(round.questId) : null;
    if (!quest || quest.holderMemberId !== callerId || quest.acceptedAt !== null) throw refusal(409, 'not_holder', QUESTION_REFUSAL.not_holder[language]);

    const questions = Array.isArray(input['questions']) ? input['questions'] : [];
    const chapterNames = (ids: string[]) => [...new Set(ids)].map((id) => this.#titleOf(round.projectId, id)).join(language === 'en' ? ', ' : '、');
    if (questions.length === 0) {
      const because = typeof input['none_because'] === 'string' ? input['none_because'].trim() : '';
      if (!because) throw refusal(422, 'none_because_needed', QUESTION_REFUSAL.none_because_needed[language]);
      // "Nothing to ask" means the target question was not asked: no later question becomes it. No further condition
      // is needed: the offer reads only target_question_id, which a later batch can set only while the round has no
      // question yet, and asks_target = 0 stops that; once it is set, asks_target no longer matters.
      this.#db.prepare('UPDATE design_rounds SET asks_target = 0 WHERE id = ?').run(round.id);
      const note = fill(OTHER.deskNothingToAsk[language], { member: this.#o.nameOf(callerId), chapter: chapterNames(round.chapters.map((c) => c.chapter)), reason: because });
      this.#o.teamwork.handOver(callerId, { quest_id: round.questId, kind: 'ask', to: 'boss', note });
      return { taken: 0, refused: [], result: 'on_boss_desk' };
    }

    const chapters = new Map<string, { text: string; numbers: boolean }>();
    for (const { chapter } of round.chapters) {
      const accepted = this.#store.accepted(round.projectId, chapter);
      if (accepted) chapters.set(chapter, { text: readableText(accepted.text), numbers: parseChapter(accepted.text).numbers });
    }
    const counted = this.#db.prepare('SELECT chapter_id, COUNT(*) AS n FROM design_questions WHERE round_id = ? GROUP BY chapter_id').all(round.id) as Array<{ chapter_id: string; n: number }>;
    const checked = checkBatch(questions, { chapters, alreadyAsked: new Map(counted.map((row) => [row.chapter_id, Number(row.n)])), projectFolder: this.#store.projectFolder(round.projectId), simulationOf: (runId) => this.#o.simulationOf?.(round.projectId, runId) ?? null });
    // A question on a chapter of this round that has since been deleted gets the "no such chapter" sentence, not "not
    // part of this round" (which would be untrue).
    const deleted = new Set(round.chapters.map((c) => c.chapter).filter((id) => !chapters.has(id)));
    const refused = checked.refused.map((one) => {
      const asked = (questions[one.index] as Record<string, unknown> | undefined)?.['chapter'];
      if (one.code === 'not_in_round' && typeof asked === 'string' && deleted.has(asked)) return { index: one.index, reason: fill(DELETED_CHAPTER[language], { chapter: this.#store.deletedTitle(round.projectId, asked) ?? asked }) };
      if (one.code === 'run_not_found') return { index: one.index, reason: fill(RUN_NOT_FOUND[language], { run: one.path ?? '' }) };
      return { index: one.index, reason: fill(QUESTION_REFUSAL[one.code][language], one.path ? { path: one.path } : {}) };
    });
    if (checked.taken.length === 0) return { taken: 0, refused, result: 'refused' };

    const kept = checked.taken.map((question) => this.#keep(round, callerId, question));
    // The question asked for the target play time: the first question of the first batch, when the round asked for it
    // and that question (index 0) was taken. Recorded once; a later batch never becomes it.
    if (counted.length === 0 && !checked.refused.some((one) => one.index === 0)) this.#db.prepare("UPDATE design_rounds SET target_question_id = ? WHERE id = ? AND asks_target = 1 AND target_question_id IS NULL").run(kept[0]!, round.id);
    const note = fill(OTHER.deskQuestions[language], { n: checked.taken.length, chapter: chapterNames(checked.taken.map((q) => q.chapter)) });
    this.#o.teamwork.handOver(callerId, { quest_id: round.questId, kind: 'ask', to: 'boss', note });
    return { taken: checked.taken.length, refused, result: 'on_boss_desk' };
  }

  #keep(round: { id: string; projectId: string }, memberId: string, q: CheckedQuestion): string {
    const id = newId('dq');
    this.#db
      .prepare("INSERT INTO design_questions (id, project_id, chapter_id, round_id, kind, quote, other_quote, player_moment, question, answer_type, options, view, math, asked_by, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)")
      .run(id, round.projectId, q.chapter, round.id, q.kind, q.quote, q.otherQuote ? JSON.stringify(q.otherQuote) : null, q.playerMoment, q.question, q.answerType, JSON.stringify(q.options.map((o) => ({ answer: o.answer, for_the_player: o.forThePlayer }))), q.view, q.math ? JSON.stringify(q.math) : null, memberId, this.#now());
    return id;
  }

  /** The questions of a round, oldest first. */
  questions(roundId: string): Array<{ id: string; chapter: string; question: string; state: string; answer: string | null; reason: string | null }> {
    return (this.#db.prepare('SELECT id, chapter_id, question, state, answer, reason FROM design_questions WHERE round_id = ? ORDER BY created_at, rowid').all(roundId) as Array<Record<string, unknown>>).map((row) => ({
      id: row['id'] as string, chapter: row['chapter_id'] as string, question: row['question'] as string, state: row['state'] as string, answer: row['answer'] as string | null, reason: row['reason'] as string | null,
    }));
  }

  /**
   * hand_over's design_doc_report: one entry per design-doc link of this quest. An entry whose link is not one of this
   * quest's start links, with an unknown outcome, or "differs" without a note, is skipped; nothing is refused. Returns
   * how many were kept.
   */
  report(questId: string, reports: unknown, memberId?: string): number {
    if (!Array.isArray(reports)) return 0;
    let kept = 0;
    for (const entry of reports as Array<Record<string, unknown>>) {
      if (!entry || typeof entry !== 'object') continue;
      const link = entry['link'];
      const outcome = entry['outcome'];
      const note = typeof entry['note'] === 'string' ? entry['note'].trim() : '';
      if (typeof link !== 'string' || (outcome !== 'as_written' && outcome !== 'differs' && outcome !== 'not_used')) continue;
      if (outcome === 'differs' && note === '') continue;
      if (!this.#db.prepare('SELECT 1 FROM design_links WHERE id = ? AND quest_id = ?').get(link, questId)) continue;
      this.#db.prepare('INSERT INTO design_reports (link_id, quest_id, outcome, note, at) VALUES (?, ?, ?, ?, ?)').run(link, questId, outcome, note, this.#now());
      // "differs" leaves an item on the chapter that does not go away until the user deals with it.
      if (outcome === 'differs') this.#o.builtDifferently?.(link, note, memberId ?? 'ludyn');
      kept += 1;
    }
    return kept;
  }

  /** A round with all its questions, for open_design_doc with round_id. */
  roundView(roundId: string): { id: string; projectId: string; chapters: Array<{ chapter: string; revision: number }>; questions: Array<{ id: string; chapter: string; kind: string; quote: string; question: string; state: string; answer: string | null; reason: string | null }> } | undefined {
    const round = this.#round(roundId);
    if (!round) return undefined;
    const questions = (this.#db.prepare('SELECT id, chapter_id, kind, quote, question, state, answer, reason FROM design_questions WHERE round_id = ? ORDER BY created_at, rowid').all(roundId) as Array<Record<string, unknown>>).map((row) => ({
      id: row['id'] as string, chapter: row['chapter_id'] as string, kind: row['kind'] as string, quote: row['quote'] as string, question: row['question'] as string, state: row['state'] as string, answer: row['answer'] as string | null, reason: row['reason'] as string | null,
    }));
    return { id: round.id, projectId: round.projectId, chapters: round.chapters, questions };
  }

  /** The chapter's questions still open (not answered or left open), oldest first. */
  openQuestions(projectId: string, chapterId: string): Array<{ id: string; kind: string; quote: string; question: string; askedBy: string }> {
    return (this.#db.prepare("SELECT id, kind, quote, question, asked_by FROM design_questions WHERE project_id = ? AND chapter_id = ? AND state IN ('open', 'left_open') ORDER BY created_at, rowid").all(projectId, chapterId) as Array<Record<string, unknown>>).map((row) => ({
      id: row['id'] as string, kind: row['kind'] as string, quote: row['quote'] as string, question: row['question'] as string, askedBy: row['asked_by'] as string,
    }));
  }

  /**
   * The question cards of a chapter for the window's right column: every question still open or left open, and those
   * answered or skipped but not sent yet, oldest first, with what a card shows. A member's round sends its own
   * answers (roundId); the user's own questions have none.
   */
  cards(projectId: string, chapterId: string): Array<{
    id: string; roundId: string | null; kind: string; quote: string; otherQuote: { chapter: string; quote: string } | null; playerMoment: string; question: string;
    answerType: string; options: Array<{ answer: string; forThePlayer: string }>; view: string; math: unknown; askedBy: string; askedByName: string; state: string; answer: string | null; reason: string | null;
  }> {
    const rows = this.#db
      .prepare("SELECT * FROM design_questions WHERE project_id = ? AND chapter_id = ? AND kind != 'built_differently' AND (state IN ('open', 'left_open') OR (state IN ('answered', 'skipped') AND sent_at IS NULL)) ORDER BY created_at, rowid")
      .all(projectId, chapterId) as Array<Record<string, unknown>>;
    const json = <T>(value: unknown, fallback: T): T => {
      if (typeof value !== 'string' || value === '') return fallback;
      try {
        return JSON.parse(value) as T;
      } catch {
        return fallback;
      }
    };
    return rows.map((row) => {
      const askedBy = row['asked_by'] as string;
      const options = json<Array<Record<string, unknown>>>(row['options'], []).map((option) => ({ answer: String(option['answer'] ?? ''), forThePlayer: String(option['for_the_player'] ?? option['forThePlayer'] ?? '') }));
      return {
        id: row['id'] as string,
        roundId: (row['round_id'] as string | null) ?? null,
        kind: row['kind'] as string,
        quote: row['quote'] as string,
        otherQuote: json<{ chapter: string; quote: string } | null>(row['other_quote'], null),
        playerMoment: row['player_moment'] as string,
        question: row['question'] as string,
        answerType: row['answer_type'] as string,
        options,
        view: row['view'] as string,
        math: json<unknown>(row['math'], null),
        askedBy,
        askedByName: askedBy === 'user' || askedBy === 'ludyn' ? '' : this.#o.nameOf(askedBy),
        state: row['state'] as string,
        answer: (row['answer'] as string | null) ?? null,
        reason: (row['reason'] as string | null) ?? null,
      };
    });
  }

  /** A member's name as the cards show it ('' for the user and LUDYN). */
  memberName(memberId: string | null): string {
    return memberId === null || memberId === 'user' || memberId === 'ludyn' ? '' : this.#o.nameOf(memberId);
  }

  /** The chapter's most recently answered questions, newest first (at most 20). */
  answeredRecent(projectId: string, chapterId: string, limit: number): Array<{ id: string; question: string; answer: string }> {
    return (this.#db.prepare("SELECT id, question, answer FROM design_questions WHERE project_id = ? AND chapter_id = ? AND state = 'answered' ORDER BY answered_at DESC, rowid DESC LIMIT ?").all(projectId, chapterId, limit) as Array<Record<string, unknown>>).map((row) => ({ id: row['id'] as string, question: row['question'] as string, answer: row['answer'] as string }));
  }

  /** Open items of a chapter: questions not answered, left open, and "built differently" reminders. */
  openItems(projectId: string, chapterId: string): number {
    return Number((this.#db.prepare("SELECT COUNT(*) AS n FROM design_questions WHERE project_id = ? AND chapter_id = ? AND state IN ('open', 'left_open')").get(projectId, chapterId) as { n: number }).n);
  }

  /** The user answers one question in the chapter: an answer, "還沒想好", or "這題不用問". */
  answer(questionId: string, input: AnswerInput): void {
    const row = this.#db.prepare('SELECT state, kind FROM design_questions WHERE id = ?').get(questionId) as { state: string; kind: string } | undefined;
    if (!row) throw notFound('question_not_found', 'No such question.');
    if (row.state === 'closed') throw conflict('question_closed', 'This question is closed.');
    // A "built differently" item closes only its own two ways (doc_fixed, or doc_is_right with a reason): answering or
    // skipping it here would get round the reason (b). Refused with the existing code.
    if (row.kind === 'built_differently') throw unprocessable('invalid_answer', 'A built-differently item is closed with /design-questions/:questionId/close, not answered.');
    if ('answer' in input) {
      const text = input.answer.trim();
      if (!text) throw unprocessable('empty_answer', 'An answer cannot be empty.');
      this.#db.prepare("UPDATE design_questions SET state = 'answered', answer = ?, reason = NULL, answered_at = ?, sent_at = NULL WHERE id = ?").run(text, this.#now(), questionId);
    } else if ('open' in input) {
      // Taken back (pressing 還沒想好 or 這題不用問 again): open again, nothing to send.
      this.#db.prepare("UPDATE design_questions SET state = 'open', answer = NULL, reason = NULL, answered_at = NULL, sent_at = NULL WHERE id = ?").run(questionId);
    } else if ('leftOpen' in input) {
      this.#db.prepare("UPDATE design_questions SET state = 'left_open', answer = NULL, answered_at = ?, sent_at = NULL WHERE id = ?").run(this.#now(), questionId);
    } else {
      this.#db.prepare("UPDATE design_questions SET state = 'skipped', answer = NULL, reason = ?, answered_at = ?, sent_at = NULL WHERE id = ?").run(input.reason?.trim() || null, this.#now(), questionId);
    }
  }

  /**
   * After the user answers, whether to offer "要寫進企劃書的目標遊玩時長嗎？" with that answer. Offered when the book's target
   * play time is still not filled in and this is the question the round asked for it (asks_target and
   * target_question_id, recorded when the round started and when its first batch came in). LUDYN cannot tell that
   * the member really asked that; the user reads the offer and decides, and only their button writes README.md (the
   * existing PATCH). Null when there is nothing to offer.
   */
  targetOffer(questionId: string): string | null {
    const row = this.#db.prepare('SELECT project_id, round_id, state, answer FROM design_questions WHERE id = ?').get(questionId) as { project_id: string; round_id: string | null; state: string; answer: string | null } | undefined;
    if (!row || row.state !== 'answered' || !row.answer || !row.round_id) return null;
    if (this.#o.targetOf(row.project_id) !== null) return null;
    // Only the question LUDYN asked the member to put first, recorded when the round started without a target: not "the
    // first question" guessed now, which may ask something else.
    const round = this.#db.prepare('SELECT target_question_id FROM design_rounds WHERE id = ?').get(row.round_id) as { target_question_id: string | null } | undefined;
    return round?.target_question_id === questionId ? row.answer : null;
  }

  /**
   * The user's own question on a passage of a chapter ("這段有疑問"). No options; it is an open item the user can
   * answer or leave for the next round's member (open items are in what the member reads). The quote, when
   * given, must be in the chapter's accepted version (ignoring white space), as a member's must.
   */
  addUserQuestion(projectId: string, chapterId: string, input: { quote?: string; question: string }): string {
    const accepted = this.#store.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    const question = input.question.trim();
    const quote = input.quote?.trim() ?? '';
    if (question === '') throw unprocessable('no_question', QUESTION_REFUSAL.no_question.en);
    if ([...question].length > LINE_MAX || [...quote].length > QUOTE_MAX) throw unprocessable('too_long', QUESTION_REFUSAL.too_long.en);
    if (quote !== '' && !quoteFound(readableText(accepted.text), quote)) throw unprocessable('quote_not_found', QUESTION_REFUSAL.quote_not_found.en);
    const id = newId('dq');
    this.#db
      .prepare("INSERT INTO design_questions (id, project_id, chapter_id, round_id, kind, quote, question, answer_type, asked_by, state, created_at) VALUES (?, ?, ?, NULL, 'user', ?, ?, 'free', 'user', 'open', ?)")
      .run(id, projectId, chapterId, quote, question, this.#now());
    return id;
  }

  /**
   * "把回答送回給〈隊員〉": at least one question answered or skipped; the quest goes back to the member as a reply on the
   * desk item, with the one line in the terminal. Answers are not in that line.
   */
  sendAnswers(roundId: string): { answered: number } {
    const round = this.#round(roundId);
    if (!round || !round.questId) throw notFound('round_not_found', 'No such round.');
    // Only what was answered or skipped since the last send counts (sent_at), so the number the member reads is right.
    const answered = this.#db
      .prepare("SELECT id, chapter_id AS chapter FROM design_questions WHERE round_id = ? AND state IN ('answered', 'skipped') AND sent_at IS NULL ORDER BY created_at, rowid")
      .all(roundId) as Array<{ id: string; chapter: string }>;
    if (answered.length === 0) throw conflict('nothing_answered', 'Answer or skip at least one question first.');
    const item = this.#o.teamwork.desk().find((one) => one.questId === round.questId && one.kind === 'reply');
    if (!item) throw conflict('not_on_desk', 'This round is not waiting on the desk.');
    const language = this.#o.languageOf(round.memberId);
    const doc = this.#store.doc(round.projectId)!;
    const chapters = [...new Set(answered.map((q) => q.chapter))].map((id) => this.#titleOf(round.projectId, id)).join(language === 'en' ? ', ' : '、');
    this.#o.teamwork.reply(item.id, { text: fill(TERMINAL.answersReady[language], { chapter: chapters, n: answered.length, folder: doc.folder }) });
    const now = this.#now();
    for (const question of answered) this.#db.prepare('UPDATE design_questions SET sent_at = ? WHERE id = ?').run(now, question.id);
    return { answered: answered.length };
  }
}
