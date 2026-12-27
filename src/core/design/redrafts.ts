import type { DatabaseSync } from 'node:sqlite';
import { ApiError, conflict, notFound } from '../errors.ts';
import { newId } from '../ids.ts';
import { findSecret } from '../people/secrets.ts';
import { looksLikeInstruction } from '../knowledge/shelf.ts';
import { endsInsideOpenBlock, inCodeOrComment, normalize, parseChapter, readableText, styleOf } from './format.ts';
import { checkMath, hasFigure, type RunLookup } from './questions.ts';
import { DELETED_CHAPTER, EDIT_REFUSAL, EDIT_REFUSAL_MORE, fill, OPEN_REFUSAL, QUESTION_REFUSAL, RUN_NOT_FOUND, TERMINAL, type Language } from './say.ts';
import { diffLines, type DesignStore, type DiffLine } from './store.ts';
import type { SourceProblem } from '../market/check.ts';
import { REFUSAL as SOURCE_REFUSAL } from '../market/say.ts';

// A member's redraft of one chapter, and the user's decision on it. The redraft is applied to the accepted version
// and kept in the database only; the file on disk changes only when the user accepts it. Changes are applied to the
// file's own text, after the front matter: a passage to find may span lines whatever their newlines, inserted lines
// use the file's first newline, and every other character stays (text before the title, unusual front matter, mixed
// newlines).

export const CHAPTER_MAX = 40_000;
export const WHY_MAX = 500;

export type EditCode = keyof typeof EDIT_REFUSAL;
type Change = { find: string; replace: string } | { under_heading: string; add: string };

/** Where the user's text starts: after the front matter block (raw offsets, BOM included). */
function bodyStart(raw: string): number {
  const bom = raw.startsWith('﻿') ? 1 : 0;
  const rest = raw.slice(bom);
  const open = /^---(\r?\n)/.exec(rest);
  if (!open) return bom;
  const close = /\r?\n---(\r?\n|$)/.exec(rest.slice(open[0].length - open[1]!.length));
  return close ? bom + open[0].length - open[1]!.length + close.index + close[0].length : bom;
}

/** Every place `needle` (written with LF) occurs in `raw` from `from`, any newline matching CRLF or LF. */
function occurrences(raw: string, needle: string, from: number): Array<{ start: number; end: number }> {
  const pattern = normalize(needle).split('\n').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\r?\\n');
  if (pattern === '') return [];
  const found: Array<{ start: number; end: number }> = [];
  const re = new RegExp(pattern, 'g');
  re.lastIndex = from;
  for (let match = re.exec(raw); match; match = re.exec(raw)) {
    found.push({ start: match.index, end: match.index + match[0].length });
    re.lastIndex = match.index + 1;
  }
  return found;
}

/** The file's lines with their offsets and own newlines. */
function linesWithOffsets(raw: string): Array<{ start: number; text: string; ending: string }> {
  const lines: Array<{ start: number; text: string; ending: string }> = [];
  const re = /([^\r\n]*)(\r\n|\n|$)/g;
  for (let match = re.exec(raw); match && match.index < raw.length; match = re.exec(raw)) {
    lines.push({ start: match.index, text: match[1]!, ending: match[2]! });
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return lines;
}

/**
 * Where text added under a heading goes, in the accepted version: right after the last line of that heading's section
 * that is not blank (the heading line itself when the section is empty). The section ends at the next heading of the
 * same or a higher level. Blank lines before the next heading stay where they are. `heading` "" means the end of the
 * chapter. Returns the offset and whether that line has a newline.
 */
function insertionPoint(raw: string, from: number, heading: string): { at: number; lineHasNewline: boolean; headingLine?: { start: number; end: number } } | null | 'not_unique' {
  const lines = linesWithOffsets(raw).filter((line) => line.start >= from);
  // A # line in a code block or an HTML comment is not a heading.
  const code = inCodeOrComment(lines.map((line) => line.text));
  const level = (line: { text: string }) => (code[lines.indexOf(line as (typeof lines)[number])] ? 0 : (/^(#{1,6}) \S/.exec(line.text)?.[1]!.length ?? 0));
  let first = 0;
  let last = lines.length;
  let headingLine: { start: number; end: number } | undefined;
  if (heading !== '') {
    const named = (line: { text: string }) => level(line) > 0 && line.text.replace(/^#{1,6} /, '').trim() === heading;
    const at = lines.findIndex(named);
    if (at < 0) return null;
    // Two headings with this name: ambiguous, not guessed (like a passage that must be there once).
    if (lines.filter(named).length > 1) return 'not_unique';
    const own = level(lines[at]!);
    const next = lines.findIndex((line, index) => index > at && level(line) > 0 && level(line) <= own);
    first = at;
    headingLine = { start: lines[at]!.start, end: lines[at]!.start + lines[at]!.text.length + lines[at]!.ending.length };
    last = next < 0 ? lines.length : next;
  }
  let k = last - 1;
  while (k > first && lines[k]!.text.trim() === '') k -= 1;
  if (k < 0) return { at: from, lineHasNewline: true, ...(headingLine ? { headingLine } : {}) };
  const line = lines[k]!;
  return { at: line.start + line.text.length + line.ending.length, lineHasNewline: line.ending !== '', ...(headingLine ? { headingLine } : {}) };
}

/**
 * Applies the changes to the chapter's raw text, every one located in the accepted version first: each passage to
 * find is there exactly once, each addition's place is found there, and only then are they all applied together, so
 * no change can find or move the text another change put in. Two changes whose ranges overlap (or an addition inside
 * a replaced passage) are refused.
 */
export function applyChanges(raw: string, changes: unknown): { text: string; added: string[] } | { code: EditCode | 'changes_overlap' | 'heading_not_unique' | 'open_code_block'; n: number } {
  const nl = styleOf(raw).newline;
  const restyle = (text: string) => normalize(text).replace(/\n/g, nl);
  const start = bodyStart(raw);
  const edits: Array<{ index: number; from: number; to: number; insert: string; added: string; headingLine?: { start: number; end: number } }> = [];
  for (const [index, change] of (changes as Change[]).entries()) {
    if ('find' in change) {
      const found = occurrences(raw, String(change.find ?? ''), start);
      if (found.length === 0) return { code: 'find_not_found', n: index + 1 };
      if (found.length > 1) return { code: 'find_not_unique', n: index + 1 };
      const replace = restyle(String(change.replace ?? ''));
      edits.push({ index, from: found[0]!.start, to: found[0]!.end, insert: replace, added: replace });
    } else {
      // The heading as written first; only when that is not found, one given with its # marks ("## 採集": # marks
      // followed by white space) is tried without them. A name that itself starts with # ("#1 優先") is found as is.
      const asWritten = String(change.under_heading ?? '').trim();
      let place = insertionPoint(raw, start, asWritten);
      const unmarked = asWritten.replace(/^#{1,6}\s+/, '').trim();
      if (place === null && unmarked !== asWritten) place = insertionPoint(raw, start, unmarked);
      if (!place) return { code: 'heading_not_found', n: index + 1 };
      if (place === 'not_unique') return { code: 'heading_not_unique', n: index + 1 };
      // The section ends inside a code block or comment left open: the addition would become part of it.
      if (endsInsideOpenBlock(raw.slice(0, place.at))) return { code: 'open_code_block', n: index + 1 };
      const addition = restyle(String(change.add ?? '')).replace(/(\r?\n)+$/, '');
      // One blank line before the new paragraph; a line that ended the file without a newline gets one first, and the
      // file still ends without one.
      const insert = place.lineHasNewline ? nl + addition + nl : nl + nl + addition;
      edits.push({ index, from: place.at, to: place.at, insert, added: addition, ...(place.headingLine ? { headingLine: place.headingLine } : {}) });
    }
  }
  for (const a of edits) {
    for (const b of edits) {
      if (a.index >= b.index) continue;
      const overlap = a.from === a.to || b.from === b.to
        ? (a.from === a.to ? b.from < a.from && a.from < b.to : a.from < b.from && b.from < a.to)
        : a.from < b.to && b.from < a.to;
      // Adding under a heading whose own line another change replaces: the heading would no longer be there, so it is
      // an overlap too (D).
      const hits = (insertion: typeof a, other: typeof a) => insertion.headingLine !== undefined && other.from !== other.to && other.from < insertion.headingLine.end && insertion.headingLine.start < other.to;
      if (overlap || hits(a, b) || hits(b, a)) return { code: 'changes_overlap', n: b.index + 1 };
    }
  }
  const ordered = [...edits].sort((a, b) => a.from - b.from || a.index - b.index);
  let text = '';
  let cursor = 0;
  for (const edit of ordered) {
    text += raw.slice(cursor, edit.from) + edit.insert;
    cursor = Math.max(cursor, edit.to);
  }
  text += raw.slice(cursor);
  return { text, added: edits.map((edit) => edit.added) };
}

/** The shape of `changes` (the tool's schema says the same): a list of `{ find, replace }` or `{ under_heading, add }`. */
export function changesShapeOk(changes: unknown): changes is Change[] {
  const filled = (value: unknown) => typeof value === 'string' && value.trim() !== '';
  return (
    Array.isArray(changes) &&
    changes.length > 0 &&
    changes.every((change) => {
      if (!change || typeof change !== 'object') return false;
      const item = change as Record<string, unknown>;
      const isFind = 'find' in item;
      const isAdd = 'under_heading' in item;
      // Exactly one kind per item; a find needs text to find and a replace (an empty replace deletes, on purpose, but a
      // missing one is not taken as a deletion); an addition needs text to add (H).
      if (isFind === isAdd) return false;
      if (isFind) return filled(item['find']) && typeof item['replace'] === 'string';
      return typeof item['under_heading'] === 'string' && filled(item['add']);
    })
  );
}

export interface RedraftDeps {
  /** A figure of a market data chapter that a redraft adds without its source. */
  sourceProblem?(projectId: string, before: string, after: string): SourceProblem | null;
  languageOf(memberId: string): Language;
  /** Who holds a quest now, and whether it is finished. */
  questOf(questId: string): { holderMemberId: string | null; acceptedAt: string | null };
  /** Puts one line in a member's terminal (Teamwork.notice). */
  notice?(memberId: string, text: string): void;
  /** A member's name for the window; the id when not given. */
  nameOf?(memberId: string): string;
  /** Tells the window something changed (EventHub.publish). */
  publish?(topic: string, id: string, data: unknown): void;
  /** A run LUDYN made, given as a redraft's math. */
  simulationOf?(projectId: string, runId: string): ReturnType<RunLookup>;
  clock?: () => number;
}

/** What the redraft page shows besides the texts. */
export interface RedraftView {
  chapterId: string;
  memberId: string;
  memberName: string;
  state: string;
  why: string;
  math: unknown;
  /** The questions the member said the redraft answers, with their number in that round's questions of the chapter. */
  basedOn: Array<{ questionId: string; number: number; question: string; state: string; answer: string | null }>;
  /** The member's changes in order: a replacement, or an addition under a heading. */
  changes: Array<{ kind: 'replace' | 'add'; heading: string | null }>;
  /** Line by line from the base to the redraft, both without the front matter; null when the base moved. */
  diff: DiffLine[] | null;
  /**
   * When the base moved: the three texts as the page shows them (no front matter, LF, as a member reads a chapter), and
   * which lines of the chapter now and of the redraft differ from the base (0-based). threeWay keeps the whole files.
   */
  threeWayShown: { base: string; current: string; redraft: string; changedInCurrent: number[]; changedInRedraft: number[] } | null;
}

export class DesignRedrafts {
  #db: DatabaseSync;
  #store: DesignStore;
  #deps: RedraftDeps;

  constructor(db: DatabaseSync, store: DesignStore, deps: RedraftDeps) {
    this.#db = db;
    this.#store = store;
    this.#deps = deps;
  }

  #now(): string {
    return new Date((this.#deps.clock ?? Date.now)()).toISOString();
  }

  /** propose_design_edit. Refusals carry the table's code and the member's sentence. */
  propose(callerId: string, input: Record<string, unknown>): { proposal_id: string; status: 'waiting'; added_lines: number; removed_lines: number } {
    const language = this.#deps.languageOf(callerId);
    const refuse = (code: EditCode, values: Record<string, string | number> = {}, extra: Record<string, string | number> = {}) => new ApiError(code === 'base_moved' ? 409 : 422, code, fill(EDIT_REFUSAL[code][language], values), extra);
    const roundId = typeof input['round_id'] === 'string' ? input['round_id'] : '';
    const round = this.#db.prepare('SELECT * FROM design_rounds WHERE id = ?').get(roundId) as Record<string, unknown> | undefined;
    if (!round) throw new ApiError(404, 'round_not_found', fill(OPEN_REFUSAL.round_not_found[language], { round: roundId }));
    const quest = round['quest_id'] ? this.#deps.questOf(round['quest_id'] as string) : null;
    if (!quest || quest.holderMemberId !== callerId || quest.acceptedAt !== null) throw refuse('not_holder');
    const projectId = round['project_id'] as string;
    const chapterId = typeof input['chapter'] === 'string' ? input['chapter'] : '';
    const inRound = (JSON.parse(round['chapters'] as string) as Array<{ chapter: string }>).some((c) => c.chapter === chapterId);
    if (!inRound) throw refuse('not_in_round');
    const accepted = this.#store.accepted(projectId, chapterId);
    // In the round but deleted since: the "no such chapter" sentence, not "not part of this round".
    if (!accepted) throw new ApiError(404, 'chapter_not_found', fill(DELETED_CHAPTER[language], { chapter: this.#store.deletedTitle(projectId, chapterId) ?? chapterId }));
    if (input['base_revision'] !== accepted.revision) throw refuse('base_moved', { revision: accepted.revision }, { revision: accepted.revision });

    const why = typeof input['why'] === 'string' ? input['why'].trim() : '';
    if ([...why].length > WHY_MAX) throw refuse('too_long');
    // A list that is not the schema's shape is a plain argument error, not a reason from the table (it used to say
    // "not found", which was not the reason).
    if (!changesShapeOk(input['changes'])) throw new ApiError(422, 'invalid_argument', 'changes must be a non-empty list of { find, replace } or { under_heading, add }.');
    const applied = applyChanges(accepted.text, input['changes']);
    if ('code' in applied) {
      // Overlapping changes, and two headings of one name, each have a sentence of their own.
      if (applied.code === 'changes_overlap' || applied.code === 'heading_not_unique') throw new ApiError(422, applied.code, fill(EDIT_REFUSAL_MORE[applied.code][language], { n: applied.n }), { n: applied.n });
      // An addition under a heading whose section ends inside an unclosed code block or comment: the code alone, no
      // sentence.
      if (applied.code === 'open_code_block') throw new ApiError(422, 'open_code_block', 'open_code_block', { n: applied.n });
      throw refuse(applied.code, { n: applied.n }, { n: applied.n });
    }
    if ([...readableText(applied.text)].length > CHAPTER_MAX) throw refuse('too_long');
    if (findSecret(applied.added.join('\n')) || findSecret(why)) throw refuse('secret_like');
    // A numbers chapter: any figure added or changed needs the math. The math's own problem comes first, each with
    // its own reason: the edit table has none for a file outside the project or a result too long, so the question
    // table's sentences are used (for confirmation).
    const math = checkMath(input['math'], this.#store.projectFolder(projectId), (runId) => this.#deps.simulationOf?.(projectId, runId) ?? null);
    if ('code' in math) {
      if (math.code === 'file_outside') throw new ApiError(422, 'file_outside', fill(QUESTION_REFUSAL.file_outside[language], { path: math.path ?? '' }));
      if (math.code === 'run_not_found') throw new ApiError(422, 'run_not_found', fill(RUN_NOT_FOUND[language], { run: math.path ?? '' }));
      if (math.code === 'too_long') throw new ApiError(422, 'too_long', QUESTION_REFUSAL.too_long[language]);
      throw refuse('needs_math');
    }
    if (parseChapter(accepted.text).numbers && applied.added.some(hasFigure) && !('math' in math)) throw refuse('needs_math');
    // A market data chapter: every figure added or changed needs its source.
    const unsourced = parseChapter(accepted.text).market ? this.#deps.sourceProblem?.(projectId, readableText(accepted.text), readableText(applied.text)) : null;
    if (unsourced) throw new ApiError(422, unsourced.code, fill(SOURCE_REFUSAL[unsourced.code][language], { number: unsourced.number }), { number: unsourced.number });

    // One waiting redraft per chapter: this member's earlier one is replaced (kept in the record).
    this.#db.prepare("UPDATE design_redrafts SET state = 'replaced', decided_at = ? WHERE project_id = ? AND chapter_id = ? AND state = 'waiting'").run(this.#now(), projectId, chapterId);
    const id = newId('rd');
    const basedOn = Array.isArray(input['based_on']) ? (input['based_on'] as unknown[]).filter((one): one is string => typeof one === 'string') : [];
    this.#db
      .prepare("INSERT INTO design_redrafts (id, project_id, round_id, chapter_id, member_id, base_revision, changes, text, based_on, why, math, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)")
      .run(id, projectId, roundId, chapterId, callerId, accepted.revision, JSON.stringify(input['changes']), applied.text, JSON.stringify(basedOn), why, 'math' in math ? JSON.stringify(math.math) : null, this.#now());
    // The window learns a redraft waits (new event): nothing else moves when it comes in.
    this.#deps.publish?.('design.redraft', projectId, { projectId, chapterId, redraftId: id });
    const diff = diffLines(accepted.text, applied.text);
    return { proposal_id: id, status: 'waiting', added_lines: diff.filter((d) => d.op === 'add').length, removed_lines: diff.filter((d) => d.op === 'del').length };
  }

  /**
   * A member's change written straight into the GDD folder: kept as a redraft of the whole chapter on the accepted
   * version, waiting in the tray like one sent with propose_design_edit. Its round is `gdd` (it came from no round) and
   * it lists no changes or questions.
   */
  fromGdd(projectId: string, chapterId: string, memberId: string, text: string): string {
    const accepted = this.#store.accepted(projectId, chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'No such chapter.');
    this.#db.prepare("UPDATE design_redrafts SET state = 'replaced', decided_at = ? WHERE project_id = ? AND chapter_id = ? AND state = 'waiting'").run(this.#now(), projectId, chapterId);
    const id = newId('rd');
    this.#db
      .prepare("INSERT INTO design_redrafts (id, project_id, round_id, chapter_id, member_id, base_revision, changes, text, based_on, why, math, state, created_at) VALUES (?, ?, 'gdd', ?, ?, ?, '[]', ?, '[]', '', NULL, 'waiting', ?)")
      .run(id, projectId, chapterId, memberId, accepted.revision, text, this.#now());
    this.#deps.publish?.('design.redraft', projectId, { projectId, chapterId, redraftId: id });
    return id;
  }

  /** The redraft still waits in the tray. */
  isWaiting(redraftId: string): boolean {
    const row = this.#db.prepare('SELECT state FROM design_redrafts WHERE id = ?').get(redraftId) as { state: string } | undefined;
    return row?.state === 'waiting';
  }

  #redraft(id: string): { projectId: string; chapterId: string; memberId: string; baseRevision: number; text: string; state: string } {
    const row = this.#db.prepare('SELECT * FROM design_redrafts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) throw notFound('redraft_not_found', 'No such redraft.');
    return { projectId: row['project_id'] as string, chapterId: row['chapter_id'] as string, memberId: row['member_id'] as string, baseRevision: Number(row['base_revision']), text: row['text'] as string, state: row['state'] as string };
  }

  /**
   * "用這份改稿": only while the chapter is still at the redraft's base (otherwise the three-way view) and the disk
   * still holds the accepted version (otherwise "changed outside" comes first). Returns the new revision.
   */
  accept(redraftId: string): { revision: number } | { outside: true } {
    const redraft = this.#redraft(redraftId);
    if (redraft.state !== 'waiting') throw conflict('redraft_decided', 'This redraft was already decided.');
    const accepted = this.#store.accepted(redraft.projectId, redraft.chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'The chapter of this redraft was deleted.');
    if (accepted.revision !== redraft.baseRevision) throw conflict('base_moved', 'The chapter changed after this redraft was written.');
    const wrote = this.#store.write(redraft.projectId, redraft.chapterId, accepted.file, redraft.text, 'member_redraft', { kind: 'member', id: redraft.memberId });
    if (!wrote.written) return { outside: true };
    this.#db.prepare("UPDATE design_redrafts SET state = 'accepted', decided_at = ? WHERE id = ?").run(this.#now(), redraftId);
    return { revision: wrote.revision };
  }

  /**
   * "不用": the chapter stays; the redraft stays in the record. With a reason (the user ticked "tell the member"), the
   * line with the user's own words goes into the member's terminal.
   */
  notTaken(redraftId: string, reason?: string): void {
    const redraft = this.#redraft(redraftId);
    if (redraft.state !== 'waiting') throw conflict('redraft_decided', 'This redraft was already decided.');
    // The chapter's accepted version now, so "重新打開" can tell whether it changed since.
    const current = this.#store.accepted(redraft.projectId, redraft.chapterId)?.revision ?? null;
    this.#db.prepare("UPDATE design_redrafts SET state = 'not_taken', decided_at = ?, decided_revision = ? WHERE id = ?").run(this.#now(), current, redraftId);
    const said = reason?.trim();
    if (said && this.#deps.notice) {
      const accepted = this.#store.accepted(redraft.projectId, redraft.chapterId);
      const title = accepted ? parseChapter(accepted.text).title || accepted.file.replace(/\.md$/i, '') : redraft.chapterId;
      this.#deps.notice(redraft.memberId, fill(TERMINAL.notTaken[this.#deps.languageOf(redraft.memberId)], { chapter: title, reason: said }));
    }
  }

  /**
   * The lines a redraft adds that read like an instruction to an AI (n's screening): shown beside the diff, never
   * blocking, since the user reads the redraft before it counts.
   */
  instructionLike(redraftId: string): string[] {
    const row = this.#db.prepare('SELECT changes FROM design_redrafts WHERE id = ?').get(redraftId) as { changes: string } | undefined;
    if (!row) throw notFound('redraft_not_found', 'No such redraft.');
    const changes = JSON.parse(row.changes) as Array<Record<string, unknown>>;
    const added = changes.map((change) => String(change['replace'] ?? change['add'] ?? ''));
    return added.flatMap((text) => normalize(text).split('\n')).filter((line) => line.trim() !== '' && looksLikeInstruction(line));
  }

  /** Whether a redraft is one of this project's chapter's (the save route names one when the user edited it first). */
  belongsTo(redraftId: string, projectId: string, chapterId: string): boolean {
    return this.#db.prepare('SELECT 1 FROM design_redrafts WHERE id = ? AND project_id = ? AND chapter_id = ?').get(redraftId, projectId, chapterId) !== undefined;
  }

  /**
   * "請〈隊員〉照新版重寫": only for a waiting redraft whose base moved (the chapter changed while the member wrote it). The
   * line goes into the member's terminal (one round of use, like "tell the member why"); the redraft stays waiting,
   * and the member's new one replaces it as usual. LUDYN never merges by itself.
   */
  redoOnNew(redraftId: string): void {
    const redraft = this.#redraft(redraftId);
    if (redraft.state !== 'waiting') throw conflict('redraft_decided', 'This redraft was already decided.');
    const accepted = this.#store.accepted(redraft.projectId, redraft.chapterId);
    if (!accepted) throw notFound('chapter_not_found', 'The chapter of this redraft was deleted.');
    if (accepted.revision === redraft.baseRevision) throw conflict('base_not_moved', 'The chapter has not changed since this redraft was written; use it, edit it, or leave it.');
    // Once per redraft and new version: pressing again sends nothing until the chapter moves on.
    const sent = (this.#db.prepare('SELECT redo_sent_revision FROM design_redrafts WHERE id = ?').get(redraftId) as { redo_sent_revision: number | null }).redo_sent_revision;
    if (sent !== null && Number(sent) === accepted.revision) throw conflict('already_sent', 'The member was already asked to redo this redraft on this version.');
    const title = parseChapter(accepted.text).title || accepted.file.replace(/\.md$/i, '');
    this.#deps.notice?.(redraft.memberId, fill(TERMINAL.redoOnNew[this.#deps.languageOf(redraft.memberId)], { chapter: title, revision: accepted.revision }));
    this.#db.prepare('UPDATE design_redrafts SET redo_sent_revision = ? WHERE id = ?').run(accepted.revision, redraftId);
  }

  /**
   * "重新打開": a redraft not taken comes back to waiting, while the chapter has not changed since it was not taken (no
   * accepted version after that; a version only kept when going back does not count). Refused while another redraft of
   * the chapter is waiting: one waiting redraft per chapter, and that one is not replaced silently.
   */
  reopen(redraftId: string): void {
    const problem = this.reopenBlocked(redraftId);
    if (problem === 'not_reopenable') throw conflict(problem, 'Only a redraft that was not taken can be reopened.');
    if (problem === 'chapter_not_found') throw notFound(problem, 'The chapter of this redraft was deleted.');
    if (problem === 'chapter_changed_since') throw conflict(problem, 'The chapter changed after this redraft was not taken.');
    if (problem === 'another_redraft_waiting') throw conflict(problem, 'Another redraft of this chapter is waiting.');
    this.#db.prepare("UPDATE design_redrafts SET state = 'waiting', decided_at = NULL, decided_revision = NULL WHERE id = ?").run(redraftId);
  }

  /**
   * Why "重新打開" would be refused now, as the code reopen answers with, or null when it can be done (one judgement for
   * the button on the redraft page and the action).
   */
  reopenBlocked(redraftId: string): 'not_reopenable' | 'chapter_not_found' | 'chapter_changed_since' | 'another_redraft_waiting' | null {
    const redraft = this.#redraft(redraftId);
    if (redraft.state !== 'not_taken') return 'not_reopenable';
    const accepted = this.#store.accepted(redraft.projectId, redraft.chapterId);
    if (!accepted) return 'chapter_not_found';
    // By version number: the accepted version is still the one it was when the redraft was not taken (a redraft not
    // taken before this was recorded has none, and is treated as changed: refusing is the safe side).
    const decided = (this.#db.prepare('SELECT decided_revision FROM design_redrafts WHERE id = ?').get(redraftId) as { decided_revision: number | null }).decided_revision;
    if (decided === null || accepted.revision !== Number(decided)) return 'chapter_changed_since';
    const waiting = this.#db.prepare("SELECT 1 FROM design_redrafts WHERE project_id = ? AND chapter_id = ? AND state = 'waiting'").get(redraft.projectId, redraft.chapterId);
    return waiting ? 'another_redraft_waiting' : null;
  }

  /**
   * Whether "請〈隊員〉照新版重寫" was already sent for this redraft on the chapter's current version (pressing again
   * would answer already_sent); false when the chapter is gone.
   */
  redoSentForCurrent(redraftId: string): boolean {
    const redraft = this.#redraft(redraftId);
    const accepted = this.#store.accepted(redraft.projectId, redraft.chapterId);
    if (!accepted) return false;
    const sent = (this.#db.prepare('SELECT redo_sent_revision FROM design_redrafts WHERE id = ?').get(redraftId) as { redo_sent_revision: number | null }).redo_sent_revision;
    return sent !== null && Number(sent) === accepted.revision;
  }

  /**
   * The three texts for the three-way view, when the chapter changed after the redraft was written: the redraft's
   * base, the chapter now, the redraft. Null while the base has not moved (the ordinary diff is enough).
   */
  threeWay(redraftId: string): { baseRevision: number; currentRevision: number; base: string; current: string; redraft: string } | null {
    const redraft = this.#redraft(redraftId);
    const accepted = this.#store.accepted(redraft.projectId, redraft.chapterId);
    if (!accepted || accepted.revision === redraft.baseRevision) return null;
    const base = this.#store.history(redraft.projectId, redraft.chapterId).find((one) => one.revision === redraft.baseRevision);
    return { baseRevision: redraft.baseRevision, currentRevision: accepted.revision, base: base?.text ?? '', current: accepted.text, redraft: redraft.text };
  }

  /** The waiting redraft's text, for "我來改" (the editor is filled with it; saving is the user's own change). */
  text(redraftId: string): string {
    return this.#redraft(redraftId).text;
  }

  /** The chapter's redraft waiting for the user, or null (the card and the list's mark). */
  waitingFor(projectId: string, chapterId: string): { redraftId: string; memberId: string; memberName: string } | null {
    const row = this.#db.prepare("SELECT id, member_id FROM design_redrafts WHERE project_id = ? AND chapter_id = ? AND state = 'waiting' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(projectId, chapterId) as { id: string; member_id: string } | undefined;
    return row ? { redraftId: row.id, memberId: row.member_id, memberName: this.#deps.nameOf?.(row.member_id) ?? row.member_id } : null;
  }

  /** What the redraft page shows besides the texts. Unclean JSON in the record gives empty values. */
  view(redraftId: string): RedraftView {
    const row = this.#db.prepare('SELECT * FROM design_redrafts WHERE id = ?').get(redraftId) as Record<string, unknown> | undefined;
    if (!row) throw notFound('redraft_not_found', 'No such redraft.');
    const json = <T>(value: unknown, fallback: T): T => {
      if (typeof value !== 'string' || value === '') return fallback;
      try {
        return (JSON.parse(value) as T) ?? fallback;
      } catch {
        return fallback;
      }
    };
    const projectId = row['project_id'] as string;
    const chapterId = row['chapter_id'] as string;
    const memberId = row['member_id'] as string;
    const ids = json<unknown[]>(row['based_on'], []);
    const basedOn = (Array.isArray(ids) ? ids : []).flatMap((id) => {
      if (typeof id !== 'string') return [];
      const q = this.#db.prepare('SELECT id, round_id, chapter_id, question, state, answer FROM design_questions WHERE id = ? AND project_id = ?').get(id, projectId) as Record<string, unknown> | undefined;
      if (!q) return [];
      const order = this.#db.prepare('SELECT id FROM design_questions WHERE round_id IS ? AND chapter_id = ? ORDER BY created_at, rowid').all(q['round_id'] as string | null, q['chapter_id'] as string) as Array<{ id: string }>;
      return [{ questionId: id, number: order.findIndex((one) => one.id === id) + 1, question: q['question'] as string, state: q['state'] as string, answer: (q['answer'] as string | null) ?? null }];
    });
    const sent = json<unknown[]>(row['changes'], []);
    const changes = (Array.isArray(sent) ? sent : []).map((change) => {
      const item = (change !== null && typeof change === 'object' ? change : {}) as Record<string, unknown>;
      return 'under_heading' in item ? { kind: 'add' as const, heading: String(item['under_heading'] ?? '') } : { kind: 'replace' as const, heading: null };
    });
    const accepted = this.#store.accepted(projectId, chapterId);
    const baseRevision = Number(row['base_revision']);
    const moved = !accepted || accepted.revision !== baseRevision;
    const base = moved ? this.#store.history(projectId, chapterId).find((one) => one.revision === baseRevision)?.text ?? '' : accepted.text;
    const changedLines = (from: string, to: string) => {
      const out: number[] = [];
      let index = 0;
      for (const line of diffLines(from, to)) {
        if (line.op === 'del') continue;
        if (line.op === 'add') out.push(index);
        index += 1;
      }
      return out;
    };
    return {
      chapterId,
      memberId,
      memberName: this.#deps.nameOf?.(memberId) ?? memberId,
      state: row['state'] as string,
      why: (row['why'] as string | null) ?? '',
      math: json<unknown>(row['math'], null),
      basedOn,
      changes,
      diff: moved ? null : diffLines(readableText(base), readableText(row['text'] as string)),
      threeWayShown: moved && accepted ? shown(readableText(base), readableText(accepted.text), readableText(row['text'] as string)) : null,
    };
    function shown(baseText: string, current: string, redraft: string) {
      return { base: baseText, current, redraft, changedInCurrent: changedLines(baseText, current), changedInRedraft: changedLines(baseText, redraft) };
    }
  }

  /** After "我來改" was saved: the redraft is marked as accepted after the user's edit. */
  markEditedThenAccepted(redraftId: string): void {
    this.#db.prepare("UPDATE design_redrafts SET state = 'edited_then_accepted', decided_at = ? WHERE id = ? AND state = 'waiting'").run(this.#now(), redraftId);
  }
}
