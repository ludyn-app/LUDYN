import type { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { newId } from '../ids.ts';
import { hasLudynTools } from '../design/rounds.ts';
import { ART_FOLDER, type ArtReferences, type ArtRef } from './art.ts';
import { checkContent, diffContent, type StyleContent, type StyleDiff } from './style-content.ts';
import { looksLikeInstruction } from '../knowledge/shelf.ts';
import { markLines, MARK_SAY } from '../../shared/art-marks.ts';

// The style book (art references, third version).
//
// One a board. The user asks a member (by default one whose role is or comes from art or technical art) once a
// direction is chosen: that is a quest, and the same act waives its picture (C1: a draft is words). The member gives
// back a draft with style_book_draft; LUDYN turns the quest in for it. The draft takes effect only where its difference
// is seen: 收下，放上書架 on the style book page (the desk cannot accept it); 退回再做 from either place voids the draft and the
// member drafts it again. Taken, it is the version in effect, written in full to art-reference/style-books/{board}.md,
// and the Shelf has one lesson for it (A), made only from its fields (B). Members cannot change the version in effect:
// only a new draft the user takes replaces it.

export type VersionState = 'drafting' | 'draft' | 'live' | 'old' | 'sent_back';

/** What the member was given: the direction's references not marked as no AI use, and the colours worked out. */
export interface StyleGiven {
  direction: string;
  refs: Array<{ id: string; name: string; take: string }>;
  noAi: number;
  colours: string[];
}

export interface StyleVersion {
  id: string;
  number: number;
  state: VersionState;
  memberId: string | null;
  memberName: string;
  questId: string | null;
  createdAt: string;
  draftedAt: string | null;
  takenAt: string | null;
  given: StyleGiven;
  content: StyleContent | null;
  /** Against the version in effect before it (a draft: the one in effect now); null for a first version. */
  counts: StyleDiff['counts'] | null;
  /**
   * Fourth version: which mark a do or don't's reference is cited at, by the user, keyed "do:0", "dont:2" (the
   * item's place in the version); absent for the whole picture.
   */
  citeMarks: Record<string, number>;
}

export interface StyleBookView {
  boardId: string;
  live: StyleVersion | null;
  /**
   * The draft waiting to be seen, with its difference from the version in effect, and the sentences in it that read
   * like instructions (shown to the user before taking it; not blocked).
   */
  draft: (StyleVersion & { diff: StyleDiff; against: number | null; flagged: string[]; citing: number }) | null;
  /** A version being drafted (asked, or sent back), not given back yet. */
  drafting: StyleVersion | null;
  /** Every version taken, newest first (one line a version). */
  versions: StyleVersion[];
  /** The Shelf lesson for it, once one version is taken. */
  lessonId: string | null;
}

export interface StyleBookDeps {
  art: ArtReferences;
  /** The folder art-reference is in (places.ts). */
  projectFolder(projectId: string): string | undefined;
  /**
   * The folder this member reads these pictures in. For a CLI that may not read outside the project they are copied
   * into it, once the user agreed; until then it refuses.
   */
  picturesFor?(projectId: string, memberId: string, files: string[]): string;
  /** Where this member reads the style book's file; null when it cannot. */
  bookFor?(projectId: string, memberId: string, file: string): string | null;
  teamwork: {
    assign(memberId: string, input: { title: string; text: string }): { id: string };
    waivePicture(questId: string, input: { reason: string }): unknown;
    handOver(callerId: string, input: Record<string, unknown>): { result: string; reason?: string };
    desk(): Array<{ id: string; kind: string; questId: string | null }>;
    accept(itemId: string, via: 'desktop', seen: boolean): unknown;
    sendBack(itemId: string, input: { text: string }): unknown;
  };
  shelf: {
    put(projectId: string, input: Record<string, unknown>, author: { kind: 'user'; id: string }, options: { styleBook: true }): Promise<{ result: string; lessonId?: string }>;
    edit(lessonId: string, input: Record<string, unknown>): Promise<void>;
  };
  membersOf(projectId: string): Array<{ id: string; name: string; roleId: string; rolePreset: string | null; cli: string; hasTools?: boolean }>;
  nameOf(memberId: string): string;
  /** A member's role's name in each language (the source lines: 霧荊（技術美術）, 霧荊 (Technical Artist)); '' when not known. */
  roleOf?(memberId: string): { zh: string; en: string };
  languageOf(memberId: string): 'zh-TW' | 'en';
  publish(boardId: string): void;
  /** Whether a quest is still open (not accepted); a finished quest no longer shows a newer version. */
  questOpen?(questId: string): boolean;
  /** A quest's project and who holds it. */
  questOf?(questId: string): { projectId: string; holderMemberId: string | null } | null;
  /** The quest a member is working on now. */
  currentQuestOf?(memberId: string): string | null;
  clock?: () => number;
}

/** The roles a style book goes to by default (requirement 2.3.1: art or technical art). */
const ART_ROLES = ['artist', 'tech-artist'];

/** Member-facing words. */
const SAY = {
  'zh-TW': {
    title: '整理風格書：{board}',
    turnIn: '風格書第 {v} 版草稿：到企劃室的美術參考看差異。',
    intro: '請整理「{board}」的風格書草稿（第 {v} 版）。',
    direction: '選定的方向：{direction}',
    refs: '交給你的參考（只看這些；圖在 {folder}）：',
    ref: '- {id}｜{name}｜取它的哪一點：{take}',
    noTake: '（還沒寫）',
    noAiRefs: '不同意 AI 使用的參考（不給圖，只有出處和使用者寫的筆記；不能在草稿裡引用）：',
    noAiRef: '- {name}｜出處：{url}',
    noAiTake: '取它的哪一點：{take}',
    colours: '主色（LUDYN 在使用者的電腦上從這些圖算出來）：{colours}',
    live: '目前生效的是第 {w} 版，全文在 {file}。這一版只改需要改的。',
    how: '整理好後用 style_book_draft 交回：主色（色碼與名稱）、關鍵字、要、不要、每張取哪一點。只有這些欄位會收；使用者逐條看過和上一版的差異才收下。',
    follows: '照風格書：{board} 第 {v} 版（{file}）',
    followsShelf: '照風格書：{board} 第 {v} 版（內容在書架的「風格書：{board}」）',
  },
  en: {
    title: 'Draft a style book: {board}',
    turnIn: 'Style book version {v} draft: see the difference in art references, in the planning room.',
    intro: 'Please draft the style book for "{board}" (version {v}).',
    direction: 'Chosen direction: {direction}',
    refs: 'The references you are given (only these; the pictures are in {folder}):',
    ref: '- {id} | {name} | taken for: {take}',
    noTake: '(not written yet)',
    noAiRefs: 'References that do not agree to AI use (no picture, only the source and the user\'s notes; not to be cited in the draft):',
    noAiRef: '- {name} | source: {url}',
    noAiTake: 'taken for: {take}',
    colours: 'Main colours (worked out by LUDYN on the user\'s computer from these pictures): {colours}',
    live: 'Version {w} is in effect; its full text is in {file}. Change only what needs changing.',
    how: 'When it is ready, give it back with style_book_draft: main colours (hex and name), keywords, do, don\'t, what each reference is taken for. Only these fields are kept; the user takes it after seeing its difference from the version before, item by item.',
    follows: 'Follow the style book: {board}, version {v} ({file})',
    followsShelf: 'Follow the style book: {board}, version {v} (what it says is on the Shelf, "風格書：{board}")',
  },
} as const;

/** The picture waiver's fixed reason (C1). */
export const WAIVER_REASON = '風格書草稿是文字，沒有圖';

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? `{${key}}`));
const safeName = (name: string) => name.replace(/[<>:"/\\|?*]/g, '_').replace(/[\u0000-\u001f]/g, '').trim() || 'style-book';

interface VersionRow {
  id: string;
  book_id: string;
  number: number;
  state: VersionState;
  member_id: string | null;
  quest_id: string | null;
  direction_id: string | null;
  given: string;
  content: string | null;
  created_at: string;
  drafted_at: string | null;
  taken_at: string | null;
  /** Who drafted it, kept as they were: { name, roleZh, roleEn }. */
  drafter: string | null;
  cite_marks?: string;
}

export class StyleBooks {
  #db: DatabaseSync;
  #deps: StyleBookDeps;
  /** Set while the style book assigns its own quest (that quest does not cite a version). */
  #asking = false;

  constructor(db: DatabaseSync, deps: StyleBookDeps) {
    this.#db = db;
    this.#deps = deps;
  }

  #now(): string {
    return new Date((this.#deps.clock ?? Date.now)()).toISOString();
  }

  #book(boardId: string): { id: string; lesson_id: string | null; file: string | null } | undefined {
    return this.#db.prepare('SELECT id, lesson_id, file FROM style_books WHERE board_id = ?').get(boardId) as { id: string; lesson_id: string | null; file: string | null } | undefined;
  }

  /** Who a member is now, to keep on a version (name and role in both languages). */
  #drafterNow(memberId: string): Drafter {
    const role = this.#deps.roleOf?.(memberId) ?? { zh: '', en: '' };
    return { name: this.#deps.nameOf(memberId), roleZh: role.zh, roleEn: role.en };
  }

  /**
   * The file a book is written to, relative to the project: kept the first time it is taken, never changed after (the
   * lesson's source points at it). Two boards whose names come out the same (A/B and A_B; Hero and hero on Windows,
   * which does not tell case apart) get the board's short ID added.
   */
  #fileOf(book: { id: string; file: string | null }, board: { id: string; projectId: string; name: string }): string {
    if (book.file) return book.file;
    const base = this.fileOf(board.name);
    const taken = (this.#db.prepare('SELECT b.file, b.board_id FROM style_books b WHERE b.file IS NOT NULL AND b.id <> ?').all(book.id) as Array<{ file: string; board_id: string }>)
      .filter((one) => this.#deps.art.view(one.board_id).board.projectId === board.projectId)
      .map((one) => one.file.toLowerCase());
    const file = taken.includes(base.toLowerCase()) ? `${ART_FOLDER}/style-books/${safeName(board.name)} ${board.id.slice(-6)}.md` : base;
    this.#db.prepare('UPDATE style_books SET file = ? WHERE id = ?').run(file, book.id);
    return file;
  }

  #rows(bookId: string): VersionRow[] {
    return this.#db.prepare('SELECT * FROM style_book_versions WHERE book_id = ? ORDER BY number').all(bookId) as unknown as VersionRow[];
  }

  #present(row: VersionRow, before: StyleContent | null): StyleVersion {
    const content = row.content ? (JSON.parse(row.content) as StyleContent) : null;
    return {
      id: row.id,
      number: row.number,
      state: row.state,
      memberId: row.member_id,
      memberName: drafterOf(row)?.name ?? (row.member_id ? this.#deps.nameOf(row.member_id) : ''),
      questId: row.quest_id,
      createdAt: row.created_at,
      draftedAt: row.drafted_at,
      takenAt: row.taken_at,
      given: JSON.parse(row.given) as StyleGiven,
      content,
      counts: content && before ? diffContent(before, content).counts : null,
      citeMarks: readCiteMarks(row.cite_marks ?? '{}'),
    };
  }

  /**
   * 引用哪裡: the user cites one mark of a do or don't's reference, or the whole picture (null). Only a version taken;
   * only an item that cites a reference; only a mark that reference has now. Window only (the route).
   */
  citeMark(versionId: string, input: { item: string; mark: number | null }): StyleVersion {
    const row = this.#row(versionId);
    if (row.state !== 'live' && row.state !== 'old') throw conflict('not_taken', 'Only a version taken can cite a mark.');
    const content = row.content ? (JSON.parse(row.content) as StyleContent) : null;
    const match = /^(do|dont):(\d+)$/.exec(input.item);
    const item = match && content ? (match[1] === 'do' ? content.dos : content.donts)[Number(match[2])] : undefined;
    if (!item || !item.refId) throw unprocessable('invalid_item', 'item must be a do or don\'t of this version that cites a reference, like "do:0".');
    const marks = readCiteMarks(row.cite_marks ?? '{}');
    if (input.mark === null) delete marks[input.item];
    else {
      const ref = this.#deps.art.view(this.#boardOfVersion(row)).refs.find((one) => one.id === item.refId);
      if (!ref || !ref.marks.some((mark) => mark.n === input.mark)) throw unprocessable('mark_not_found', 'That reference has no mark with this number.');
      marks[input.item] = input.mark;
    }
    this.#db.prepare('UPDATE style_book_versions SET cite_marks = ? WHERE id = ?').run(JSON.stringify(marks), versionId);
    this.#deps.publish(this.#boardOfVersion(row));
    return this.#present(this.#row(versionId), null);
  }

  #boardOfVersion(row: VersionRow): string {
    return (this.#db.prepare('SELECT board_id FROM style_books WHERE id = ?').get(row.book_id) as { board_id: string }).board_id;
  }

  view(boardId: string): StyleBookView {
    this.#deps.art.view(boardId);
    const book = this.#book(boardId);
    if (!book) return { boardId, live: null, draft: null, drafting: null, versions: [], lessonId: null };
    const rows = this.#rows(book.id);
    // Taken versions in order; each compared with the one taken before it.
    const taken = rows.filter((row) => row.state === 'live' || row.state === 'old');
    const versions: StyleVersion[] = taken.map((row, index) => this.#present(row, index > 0 ? (JSON.parse(taken[index - 1]!.content!) as StyleContent) : null));
    const live = versions.find((one) => one.state === 'live') ?? null;
    const draftRow = rows.find((row) => row.state === 'draft');
    const draft = draftRow ? this.#present(draftRow, live?.content ?? null) : null;
    const draftingRow = rows.find((row) => row.state === 'drafting');
    return {
      boardId,
      live,
      draft: draft ? { ...draft, diff: diffContent(live?.content ?? null, draft.content!), against: live?.number ?? null, flagged: flaggedIn(draft.content!), citing: live ? this.#citing(book.id, live.number) : 0 } : null,
      drafting: draftingRow ? this.#present(draftingRow, null) : null,
      versions: [...versions].reverse(),
      lessonId: book.lesson_id,
    };
  }

  /** "請隊員整理風格書": the chosen direction, what the member would get, who by default, or why not. */
  askOptions(boardId: string): { direction: string | null; given: Omit<StyleGiven, 'colours'>; members: Array<{ id: string; name: string; usable: boolean }>; defaultMemberId: string | null; busy: boolean } {
    const { board, directions, refs } = this.#deps.art.view(boardId);
    const direction = directions.find((one) => one.id === board.chosen) ?? null;
    const inDirection = direction ? refs.filter((ref) => ref.directionId === direction.id) : [];
    const given = { direction: direction?.letter ?? '', refs: inDirection.filter((ref) => !ref.noAi).map((ref) => ({ id: ref.id, name: refName(ref), take: ref.take })), noAi: inDirection.filter((ref) => ref.noAi).length };
    const members = this.#deps.membersOf(board.projectId).map((member) => ({ ...member, usable: hasLudynTools(member) }));
    const pick = members.find((member) => member.usable && ART_ROLES.includes(member.rolePreset ?? member.roleId)) ?? members.find((member) => member.usable);
    const book = this.#book(boardId);
    const busy = book ? this.#rows(book.id).some((row) => row.state === 'drafting' || row.state === 'draft') : false;
    return { direction: direction?.letter ?? null, given, members: members.map((member) => ({ id: member.id, name: member.name, usable: member.usable })), defaultMemberId: pick?.id ?? null, busy };
  }

  /**
   * "交給{name}": a quest for the member, its picture waived in the same act (C1), with what it is given. The
   * colours are worked out in the window (on this computer) from the given pictures.
   */
  ask(boardId: string, input: { memberId: string; colours: string[] }): StyleVersion {
    const { board } = this.#deps.art.view(boardId);
    const options = this.askOptions(boardId);
    if (options.direction === null) throw conflict('no_direction_chosen', 'Choose a direction first.');
    if (options.given.refs.length === 0) throw conflict('nothing_to_give', 'Every reference in this direction is marked as no AI use.');
    if (options.busy) throw conflict('style_book_busy', 'A draft of this style book is already being drafted or waits to be seen.');
    const member = options.members.find((one) => one.id === input.memberId);
    if (!member) throw notFound('member_not_found', 'No such member in this project.');
    if (!member.usable) throw unprocessable('member_has_no_tools', "This member's CLI cannot use LUDYN's tools.");
    const colours = (Array.isArray(input.colours) ? input.colours : []).filter((one) => typeof one === 'string' && /^#[0-9A-F]{6}$/i.test(one)).slice(0, 12).map((one) => one.toUpperCase());
    const givenIds = new Set(options.given.refs.map((one) => one.id));
    const files = this.#deps.art.view(boardId).refs.flatMap((ref) => (givenIds.has(ref.id) && ref.file ? [ref.file] : []));
    const pictures = this.#deps.picturesFor?.(board.projectId, member.id, files) ?? ART_FOLDER;
    const book = this.#book(boardId) ?? (() => {
      const id = newId('sbk');
      this.#db.prepare('INSERT INTO style_books (id, board_id, created_at) VALUES (?, ?, ?)').run(id, boardId, this.#now());
      return { id, lesson_id: null, file: null };
    })();
    const rows = this.#rows(book.id);
    const number = (rows.at(-1)?.number ?? 0) + 1;
    const live = rows.find((row) => row.state === 'live');
    const given: StyleGiven = { ...options.given, direction: options.direction, colours };
    const language = this.#deps.languageOf(member.id);
    const say = SAY[language];
    const { refs: allRefs } = this.#deps.art.view(boardId);
    const marksOf = (id: string) => allRefs.find((ref) => ref.id === id)?.marks ?? [];
    const noAiRefs = allRefs.filter((ref) => ref.noAi && ref.directionId === board.chosen);
    const text = [
      fill(say.intro, { board: board.name, v: number }),
      fill(say.direction, { direction: options.direction }),
      say.refs.replace('{folder}', () => pictures),
      // Fourth version: each reference's numbered notes and where they point, as the user wrote them.
      ...given.refs.flatMap((ref) => [fill(say.ref, { id: ref.id, name: ref.name, take: ref.take || say.noTake }), ...markLines(marksOf(ref.id), language, '    ')]),
      // Choice 3: a reference that does not agree to AI use gives its source and the user's own notes, never the picture.
      ...(noAiRefs.length > 0 ? [say.noAiRefs, ...noAiRefs.flatMap((ref) => [fill(say.noAiRef, { name: refName(ref), url: ref.url || '-' }), `  ${ref.noAiPage ? MARK_SAY[language].noAiPage : MARK_SAY[language].noAiSite}`, ...(ref.take ? [`  ${fill(say.noAiTake, { take: ref.take })}`] : []), ...markLines(ref.marks, language, '    ')])] : []),
      // The folder still holds those pictures; a member is told not to open them.
      ...(allRefs.some((ref) => ref.noAi) ? [MARK_SAY[language].noAiFolder] : []),
      ...(colours.length > 0 ? [fill(say.colours, { colours: colours.join(' ') })] : []),
      ...(live ? [fill(say.live, { w: live.number, file: this.#fileOf(book, board) })] : []),
      say.how,
    ].join('\n');
    // The style book's own quest is not an art quest that follows it (its text already says what is in effect).
    this.#asking = true;
    let quest: { id: string };
    try {
      quest = this.#deps.teamwork.assign(member.id, { title: fill(say.title, { board: board.name }), text });
    } finally {
      this.#asking = false;
    }
    this.#deps.teamwork.waivePicture(quest.id, { reason: WAIVER_REASON });
    const id = newId('sbv');
    this.#db
      .prepare('INSERT INTO style_book_versions (id, book_id, number, state, member_id, quest_id, direction_id, given, created_at, drafter) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, book.id, number, 'drafting', member.id, quest.id, board.chosen, JSON.stringify(given), this.#now(), JSON.stringify(this.#drafterNow(member.id)));
    this.#deps.publish(boardId);
    return this.#present(this.#row(id), null);
  }

  #row(versionId: string): VersionRow {
    const row = this.#db.prepare('SELECT * FROM style_book_versions WHERE id = ?').get(versionId) as VersionRow | undefined;
    if (!row) throw notFound('style_book_version_not_found', 'No such style book version.');
    return row;
  }

  #boardOf(row: VersionRow): string {
    return (this.#db.prepare('SELECT board_id FROM style_books WHERE id = ?').get(row.book_id) as { board_id: string }).board_id;
  }

  /**
   * style_book_draft (member tool): the member drafting a version gives it back. Only the fields are kept (B); every
   * reference named must be one it was given. LUDYN then turns the quest in for it.
   */
  draft(memberId: string, input: Record<string, unknown>): StyleVersion {
    const row = this.#db.prepare("SELECT * FROM style_book_versions WHERE member_id = ? AND state = 'drafting' ORDER BY created_at DESC LIMIT 1").get(memberId) as VersionRow | undefined;
    if (!row) throw conflict('no_style_book_to_draft', 'You are not drafting a style book now.');
    const given = JSON.parse(row.given) as StyleGiven;
    const content = checkContent(input, new Set(given.refs.map((ref) => ref.id)));
    this.#db.prepare("UPDATE style_book_versions SET state = 'draft', content = ?, drafted_at = ? WHERE id = ?").run(JSON.stringify(content), this.#now(), row.id);
    const turned = this.#deps.teamwork.handOver(memberId, { quest_id: row.quest_id, kind: 'done', note: fill(SAY[this.#deps.languageOf(memberId)].turnIn, { v: row.number }) });
    if (turned.result === 'refused') {
      this.#db.prepare("UPDATE style_book_versions SET state = 'drafting', content = NULL, drafted_at = NULL WHERE id = ?").run(row.id);
      throw conflict('style_book_not_turned_in', turned.reason ?? 'The quest could not be turned in.');
    }
    this.#deps.publish(this.#boardOf(row));
    return this.#present(this.#row(row.id), null);
  }

  /** The desk item of a draft's turn-in. */
  #turnIn(row: VersionRow): string {
    const item = this.#deps.teamwork.desk().find((one) => one.kind === 'turned-in' && one.questId === row.quest_id);
    if (!item) throw conflict('style_book_not_turned_in', 'This draft is not waiting to be taken.');
    return item.id;
  }

  /** Whether a quest is a style book draft's (the desk then shows 到美術參考看差異 instead of 收下). */
  boardOfQuest(questId: string): string | null {
    const row = this.#db.prepare('SELECT * FROM style_book_versions WHERE quest_id = ? ORDER BY number DESC LIMIT 1').get(questId) as VersionRow | undefined;
    return row ? this.#boardOf(row) : null;
  }

  /** teamwork's accept guard: a style book draft is not accepted from the desk. */
  guardAccept(questId: string): void {
    if (this.boardOfQuest(questId) !== null) throw conflict('style_book_take_in_planning', 'A style book draft takes effect only on its own page, after its difference is seen.');
  }

  /** A turn-in sent back (from the desk or the style book page): the draft is void; the member drafts it again. */
  sentBack(questId: string): void {
    const row = this.#db.prepare("SELECT * FROM style_book_versions WHERE quest_id = ? AND state = 'draft'").get(questId) as VersionRow | undefined;
    if (!row) return;
    this.#db.prepare("UPDATE style_book_versions SET state = 'drafting', content = NULL, drafted_at = NULL WHERE id = ?").run(row.id);
    this.#deps.publish(this.#boardOf(row));
  }

  /** "退回再做" on the style book page: the turn-in sent back with the user's line. */
  sendBack(versionId: string, text: string): StyleBookView {
    const row = this.#row(versionId);
    if (row.state !== 'draft') throw conflict('style_book_not_a_draft', 'Only a draft waiting to be seen can be sent back.');
    this.#deps.teamwork.sendBack(this.#turnIn(row), { text });
    this.sentBack(row.quest_id!);
    return this.view(this.#boardOf(row));
  }

  /** The file a board's style book is written to, relative to the project folder. */
  fileOf(boardName: string): string {
    return `${ART_FOLDER}/style-books/${safeName(boardName)}.md`;
  }

  /**
   * "收下，放上書架", on the page where the difference was seen: the turn-in accepted (seen), the draft in effect, the
   * one before it old, the file written, the Shelf's lesson put or changed (A, B).
   */
  async take(versionId: string): Promise<StyleBookView> {
    const row = this.#row(versionId);
    if (row.state !== 'draft' || !row.content) throw conflict('style_book_not_a_draft', 'Only a draft waiting to be seen can be taken.');
    const boardId = this.#boardOf(row);
    const { board, refs } = this.#deps.art.view(boardId);
    const folder = this.#deps.projectFolder(board.projectId);
    if (!folder) throw notFound('project_not_found', 'No such project.');
    this.#deps.teamwork.accept(this.#turnIn(row), 'desktop', true);
    // Who drafted it: as they are now if still in the team (kept again), else as kept when it was asked.
    const stillHere = row.member_id !== null && this.#deps.membersOf(board.projectId).some((one) => one.id === row.member_id);
    const kept = stillHere ? this.#drafterNow(row.member_id!) : drafterOf(row);
    if (stillHere) this.#db.prepare('UPDATE style_book_versions SET drafter = ? WHERE id = ?').run(JSON.stringify(kept), row.id);
    await this.#putLive(boardId, row, JSON.parse(row.content) as StyleContent, kept, folder, board, refs);
    return this.view(boardId);
  }

  /** The references of a board by the name the style book file gives them (reading a style book back from the GDD). */
  refNames(boardId: string): Array<{ id: string; name: string }> {
    return this.#deps.art.view(boardId).refs.map((ref) => ({ id: ref.id, name: refName(ref) }));
  }

  /**
   * The style book as the boss changed it in the GDD folder and confirmed (記成新的一版，作者是你): checked like a member's draft
   * against every reference of the board, then in effect as a new version of the boss's, the one before it old; the
   * file and the Shelf's lesson follow, and quests citing the old one see "風格書改版了" as usual.
   */
  async fromGdd(boardId: string, fields: Record<string, unknown>): Promise<StyleBookView> {
    const { board, refs } = this.#deps.art.view(boardId);
    const folder = this.#deps.projectFolder(board.projectId);
    const book = this.#book(boardId);
    if (!folder || !book) throw notFound('style_book_not_found', 'This board has no style book.');
    const content = checkContent(fields, new Set(refs.map((ref) => ref.id)));
    const number = ((this.#db.prepare('SELECT MAX(number) AS n FROM style_book_versions WHERE book_id = ?').get(book.id) as { n: number | null }).n ?? 0) + 1;
    const id = newId('sbv');
    const boss: Drafter = { name: '你', roleZh: '', roleEn: '' };
    this.#db
      .prepare("INSERT INTO style_book_versions (id, book_id, number, state, member_id, quest_id, direction_id, given, content, created_at, drafted_at, drafter) VALUES (?, ?, ?, 'draft', NULL, NULL, NULL, '{}', ?, ?, ?, ?)")
      .run(id, book.id, number, JSON.stringify(content), this.#now(), this.#now(), JSON.stringify(boss));
    await this.#putLive(boardId, this.#row(id), content, boss, folder, board, refs, { zh: '你', en: 'you' });
    return this.view(boardId);
  }

  /** A version in effect: the one before it old, the file written, the Shelf's lesson put or changed (A, B). */
  async #putLive(boardId: string, row: VersionRow, content: StyleContent, kept: Drafter | null, folder: string, board: { id: string; projectId: string; name: string }, refs: ArtRef[], who?: { zh: string; en: string }): Promise<void> {
    const now = this.#now();
    this.#db.prepare("UPDATE style_book_versions SET state = 'old' WHERE book_id = ? AND state = 'live'").run(row.book_id);
    this.#db.prepare("UPDATE style_book_versions SET state = 'live', taken_at = ? WHERE id = ?").run(now, row.id);
    const names = new Map(refs.map((ref) => [ref.id, refName(ref)]));
    const file = this.#fileOf(this.#book(boardId)!, board);
    mkdirSync(path.join(folder, ART_FOLDER, 'style-books'), { recursive: true });
    const source: StyleSource = who ? { drafterZh: who.zh, drafterEn: who.en, number: row.number, taken: monthDay(now), file } : { drafterZh: kept ? `${kept.name}${kept.roleZh ? `（${kept.roleZh}）` : ''}` : '', drafterEn: kept ? `${kept.name}${kept.roleEn ? ` (${kept.roleEn})` : ''}` : '', number: row.number, taken: monthDay(now), file };
    writeFileSync(path.join(folder, file), styleBookText(board.name, row.number, content, names, source), 'utf8');
    const lesson = lessonOf(board.name, row.number, content, names, source);
    const book = this.#book(boardId)!;
    if (book.lesson_id) {
      await this.#deps.shelf.edit(book.lesson_id, { ...lesson, reason: `第 ${row.number} 版` });
    } else {
      const made = await this.#deps.shelf.put(board.projectId, lesson, { kind: 'user', id: '' }, { styleBook: true });
      if (made.lessonId) this.#db.prepare('UPDATE style_books SET lesson_id = ? WHERE id = ?').run(made.lessonId, book.id);
    }
    this.#deps.publish(boardId);
  }

  // ---- batch 2: art quests cite the version in effect ----

  /** Open quests citing this version of this book. */
  #citing(bookId: string, number: number): number {
    const rows = this.#db.prepare('SELECT quest_id FROM quest_style_refs WHERE book_id = ? AND version = ?').all(bookId, number) as Array<{ quest_id: string }>;
    return rows.filter((row) => this.#deps.questOpen?.(row.quest_id) ?? true).length;
  }

  /**
   * teamwork's onAssign: an art-related quest records the version in effect of each of the project's style books, and
   * the member is told which. Art-related is what the user ticked; with no tick of theirs, a member whose role is or
   * comes from art or technical art. Nothing when none is in effect.
   */
  citeOnAssign(quest: { questId: string; memberId: string; projectId: string; artRelated?: boolean }): string[] {
    if (this.#asking) return [];
    const member = this.#deps.membersOf(quest.projectId).find((one) => one.id === quest.memberId);
    if (!member || !(quest.artRelated ?? ART_ROLES.includes(member.rolePreset ?? member.roleId))) return [];
    const live = this.#db
      .prepare("SELECT v.book_id, v.number, b.board_id FROM style_book_versions v JOIN style_books b ON b.id = v.book_id WHERE v.state = 'live'")
      .all() as Array<{ book_id: string; number: number; board_id: string }>;
    const say = SAY[this.#deps.languageOf(quest.memberId)];
    const lines: string[] = [];
    for (const one of live) {
      const { board } = this.#deps.art.view(one.board_id);
      if (board.projectId !== quest.projectId) continue;
      this.#db.prepare('INSERT OR REPLACE INTO quest_style_refs (quest_id, book_id, version, created_at) VALUES (?, ?, ?, ?)').run(quest.questId, one.book_id, one.number, this.#now());
      const file = this.#fileOf(this.#book(one.board_id)!, board);
      const read = this.#deps.bookFor ? this.#deps.bookFor(quest.projectId, quest.memberId, file) : file;
      lines.push(read === null ? fill(say.followsShelf, { board: board.name, v: one.number }) : fill(say.follows, { board: board.name, v: one.number, file: read }));
    }
    return lines;
  }

  /** For the window's 美術相關 row: the project's style books in effect, and which members it is ticked for by role. */
  forAssign(projectId: string): { books: Array<{ boardName: string; version: number }>; members: Array<{ id: string; art: boolean; role: { zh: string; en: string } }> } {
    const live = this.#db
      .prepare("SELECT v.number, b.board_id FROM style_book_versions v JOIN style_books b ON b.id = v.book_id WHERE v.state = 'live' ORDER BY b.rowid")
      .all() as Array<{ number: number; board_id: string }>;
    const books = live.flatMap((one) => {
      const { board } = this.#deps.art.view(one.board_id);
      return board.projectId === projectId ? [{ boardName: board.name, version: one.number }] : [];
    });
    return { books, members: this.#deps.membersOf(projectId).map((one) => ({ id: one.id, art: ART_ROLES.includes(one.rolePreset ?? one.roleId), role: this.#deps.roleOf?.(one.id) ?? { zh: '', en: '' } })) };
  }

  /**
   * The project's open quests citing a version older than the one in effect ("風格書改版了"), with what changed
   * since (the parts of the book that differ, in order). The quest stays on its version.
   */
  outdated(projectId: string): Array<{ questId: string; boardId: string; boardName: string; cited: number; live: number; changed: Array<'colours' | 'keywords' | 'dos' | 'donts' | 'takes'> }> {
    const rows = this.#db
      .prepare("SELECT r.quest_id, r.version, b.id AS book_id, b.board_id FROM quest_style_refs r JOIN style_books b ON b.id = r.book_id")
      .all() as Array<{ quest_id: string; version: number; book_id: string; board_id: string }>;
    const out: ReturnType<StyleBooks['outdated']> = [];
    for (const row of rows) {
      if (!(this.#deps.questOpen?.(row.quest_id) ?? true)) continue;
      const { board } = this.#deps.art.view(row.board_id);
      if (board.projectId !== projectId) continue;
      const versions = this.#rows(row.book_id);
      const live = versions.find((one) => one.state === 'live');
      const cited = versions.find((one) => one.number === row.version);
      if (!live || !cited || live.number <= row.version || !live.content || !cited.content) continue;
      const diff = diffContent(JSON.parse(cited.content) as StyleContent, JSON.parse(live.content) as StyleContent);
      const changed = (['colours', 'keywords', 'dos', 'donts', 'takes'] as const).filter((part) => diff[part].some((item) => item.mark !== 'same'));
      out.push({ questId: row.quest_id, boardId: row.board_id, boardName: board.name, cited: row.version, live: live.number, changed });
    }
    return out;
  }

  // ---- batch 3: an art delivery against the style book ----

  /**
   * The style books a quest is held against: the ones it cites (its member's role is art or technical art). A picture
   * or 3D file in the turn-in is no sign of an art quest: every turn-in carries a picture, so it would hold every quest
   * against the style book. The user's own tick decides what is cited (citeOnAssign). Nothing when the project has no
   * style book in effect.
   */
  #booksOf(questId: string): Array<{ bookId: string; boardId: string; version: number }> {
    const quest = this.#deps.questOf?.(questId);
    if (!quest) return [];
    const live = (this.#db
      .prepare("SELECT v.book_id, v.number, b.board_id FROM style_book_versions v JOIN style_books b ON b.id = v.book_id WHERE v.state = 'live'")
      .all() as Array<{ book_id: string; number: number; board_id: string }>).filter((one) => this.#deps.art.view(one.board_id).board.projectId === quest.projectId);
    if (live.length === 0) return [];
    const cited = this.#db.prepare('SELECT r.book_id, r.version, b.board_id FROM quest_style_refs r JOIN style_books b ON b.id = r.book_id WHERE r.quest_id = ?').all(questId) as Array<{ book_id: string; version: number; board_id: string }>;
    return cited.map((one) => ({ bookId: one.book_id, boardId: one.board_id, version: one.version }));
  }

  /**
   * style_book_check (member tool): for the quest it is working on, the member names the (at most two) references it
   * compared with, from the style book version the quest is held against (not marked as no AI use), and ticks each do
   * and don't yes or no (its own word, shown as such). `board` picks the book when there are more than one.
   */
  check(memberId: string, input: Record<string, unknown>): { board: string; version: number } {
    // The quest named (it must be in the member's hands), else the one it is working on now.
    const named = typeof input['quest_id'] === 'string' ? input['quest_id'] : null;
    if (named && this.#deps.questOf?.(named)?.holderMemberId !== memberId) throw conflict('quest_not_in_hand', 'This quest is not in your hands.');
    const questId = named ?? this.#deps.currentQuestOf?.(memberId) ?? null;
    if (!questId) throw conflict('no_quest_in_hand', 'You have no quest in hand.');
    const books = this.#booksOf(questId);
    if (books.length === 0) throw conflict('no_style_book', 'This quest is not held against a style book.');
    const wanted = typeof input['board'] === 'string' ? input['board'] : null;
    const picked = wanted ? books.find((one) => one.boardId === wanted || this.#deps.art.view(one.boardId).board.name === wanted) : books.length === 1 ? books[0] : undefined;
    if (!picked) throw unprocessable('board_not_found', 'Say which style book (board name or ID).');
    const version = (this.#db.prepare('SELECT * FROM style_book_versions WHERE book_id = ? AND number = ?').get(picked.bookId, picked.version) as VersionRow | undefined)!;
    const content = JSON.parse(version.content!) as StyleContent;
    const given = new Set((JSON.parse(version.given) as StyleGiven).refs.map((ref) => ref.id));
    const refs = Array.isArray(input['refs']) ? input['refs'] : [];
    if (refs.length > 2 || !refs.every((one) => typeof one === 'string' && given.has(one))) throw unprocessable('invalid_style_check', 'refs: at most two references of this style book (not marked as no AI use).');
    const items = [...content.dos.map((one) => ({ text: one.text, dont: false })), ...content.donts.map((one) => ({ text: one.text, dont: true }))];
    const ticks = (Array.isArray(input['ticks']) ? input['ticks'] : []).map((one, index) => {
      const entry = (one ?? {}) as Record<string, unknown>;
      const item = items.find((candidate) => candidate.text === entry['item']);
      if (!item || typeof entry['has'] !== 'boolean') throw unprocessable('invalid_style_check', `ticks[${index}]: item must be one of this style book's do / don't, has true or false.`);
      return { text: item.text, dont: item.dont, has: entry['has'] };
    });
    if (new Set(ticks.map((one) => one.text)).size !== ticks.length) throw unprocessable('invalid_style_check', 'Tick each item once.');
    this.#db
      .prepare('INSERT OR REPLACE INTO quest_style_checks (quest_id, book_id, version, member_id, member_name, refs, ticks, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(questId, picked.bookId, picked.version, memberId, this.#deps.nameOf(memberId), JSON.stringify(refs), JSON.stringify(ticks), this.#now());
    return { board: this.#deps.art.view(picked.boardId).board.name, version: picked.version };
  }

  /**
   * "和風格書的對照" for a turn-in: for each style book the quest is held against, which version, its main colours (the window
   * compares the delivered picture's colours with them, on this computer), the references the member compared with, and
   * its do / don't ticks. Empty when the quest is not art-related. LUDYN gives no verdict.
   */
  comparison(questId: string): Array<{ boardId: string; boardName: string; version: number; colours: StyleContent['colours']; refs: Array<{ id: string; name: string }>; ticks: Array<{ text: string; dont: boolean; has: boolean }>; by: string | null }> {
    return this.#booksOf(questId).map((one) => {
      const { board, refs } = this.#deps.art.view(one.boardId);
      const version = this.#db.prepare('SELECT content FROM style_book_versions WHERE book_id = ? AND number = ?').get(one.bookId, one.version) as { content: string } | undefined;
      const content = JSON.parse(version?.content ?? '{"colours":[]}') as StyleContent;
      const check = this.#db.prepare('SELECT * FROM quest_style_checks WHERE quest_id = ? AND book_id = ?').get(questId, one.bookId) as { refs: string; ticks: string; member_name: string } | undefined;
      const picked = check ? (JSON.parse(check.refs) as string[]) : [];
      return {
        boardId: one.boardId,
        boardName: board.name,
        version: one.version,
        colours: content.colours,
        refs: picked.map((id) => ({ id, name: refName(refs.find((ref) => ref.id === id) ?? ({ id, file: null, url: id } as ArtRef)) })),
        ticks: check ? (JSON.parse(check.ticks) as Array<{ text: string; dont: boolean; has: boolean }>) : [],
        by: check?.member_name ?? null,
      };
    });
  }

  /** Whether a Shelf lesson is a style book's (the Shelf's isStyleReference). */
  isStyleLesson(lessonId: string): boolean {
    return this.#db.prepare('SELECT 1 FROM style_books WHERE lesson_id = ?').get(lessonId) !== undefined;
  }
}

/** A reference's name for people: its file, else its address. */
export function refName(ref: ArtRef): string {
  return ref.file ?? ref.url;
}

/** Who drafted which version, when it was taken, and where its full text is (a path inside the project). */
export interface StyleSource {
  /** 霧荊（技術美術）: the name, the role in Chinese in full-width brackets. */
  drafterZh: string;
  /** 霧荊 (Technical Artist): the name, the role in English in half-width brackets. */
  drafterEn: string;
  number: number;
  /** MM/DD, on this computer's clock. */
  taken: string;
  file: string;
}

/**
 * The source lines, Chinese and English: the member's name with its role, the version, the day it was taken, the
 * file relative to the project (never a path with the user's name). A lesson is read by members in either language,
 * so both are written.
 */
export function sourceLines(source: StyleSource): string[] {
  return [
    `出處：${source.drafterZh}整理的第 ${source.number} 版，${source.taken} 收下（${source.file}）`,
    `Source: version ${source.number}, drafted by ${source.drafterEn}, taken ${source.taken} (${source.file})`,
  ];
}

interface Drafter {
  name: string;
  roleZh: string;
  roleEn: string;
}

/** The drafter kept on a version, if any. */
function drafterOf(row: { drafter: string | null }): Drafter | null {
  return row.drafter ? (JSON.parse(row.drafter) as Drafter) : null;
}

const monthDay = (iso: string) => {
  const date = new Date(iso);
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
};

/** The sentences of a draft that read like instructions (the Shelf's own check), each once, in reading order. */
export function flaggedIn(content: StyleContent): string[] {
  const texts = [...content.colours.map((one) => one.label), ...content.keywords, ...content.dos.map((one) => one.text), ...content.donts.map((one) => one.text), ...content.takes.map((one) => one.text)];
  return [...new Set(texts.filter((text) => looksLikeInstruction(text)))];
}

/**
 * The full text of this one style book, written next to the board's pictures (not a copy of the Shelf). Only its
 * fields, and who drafted which version; nothing else from the draft.
 */
export function styleBookText(board: string, number: number, content: StyleContent, names: Map<string, string>, source: StyleSource): string {
  const name = (refId: string | null) => (refId ? `（${names.get(refId) ?? refId}）` : '');
  return [
    `# 風格書：${board}（第 ${number} 版）`,
    '',
    ...sourceLines(source),
    '',
    '## 主色',
    ...content.colours.map((one) => `- ${one.hex} ${one.label}`),
    '',
    '## 關鍵字',
    ...content.keywords.map((one) => `- ${one}`),
    '',
    '## 要',
    ...(content.dos.length > 0 ? content.dos.map((one) => `- ${one.text}${name(one.refId)}`) : ['-']),
    '',
    '## 不要',
    ...(content.donts.length > 0 ? content.donts.map((one) => `- ${one.text}${name(one.refId)}`) : ['-']),
    '',
    '## 每張取哪一點',
    ...(content.takes.length > 0 ? content.takes.map((one) => `- ${names.get(one.refId) ?? one.refId}：${one.text}`) : ['-']),
    '',
  ].join('\n');
}

/**
 * The Shelf lesson: assembled only from the fields (B), with who drafted which version, its full text the file (its
 * source), for art roles (A). One version of the style book is one version of this lesson.
 */
export function lessonOf(board: string, number: number, content: StyleContent, names: Map<string, string>, source: StyleSource): Record<string, unknown> {
  const file = source.file;
  const detail = [
    ...sourceLines(source),
    `主色：${content.colours.map((one) => `${one.hex} ${one.label}`).join('、')}`,
    `關鍵字：${content.keywords.join('、')}`,
    ...(content.dos.length > 0 ? [`要：${content.dos.map((one) => one.text).join('；')}`] : []),
    ...(content.donts.length > 0 ? [`不要：${content.donts.map((one) => one.text).join('；')}`] : []),
    ...(content.takes.length > 0 ? [`每張取哪一點：${content.takes.map((one) => `${names.get(one.refId) ?? one.refId}：${one.text}`).join('；')}`] : []),
  ].join('\n');
  return {
    claim: `風格書：${board}（第 ${number} 版）`.slice(0, 200),
    detail: detail.slice(0, 1500),
    anchors: [...ART_ROLES.map((value) => ({ type: 'role', value })), { type: 'topic', value: board }],
    sources: [{ kind: 'doc', ref: file }],
  };
}

/** The citations of marks kept on a version; anything broken reads as none. */
function readCiteMarks(raw: string): Record<string, number> {
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([key, n]) => /^(do|dont):\d+$/.test(key) && Number.isInteger(n) && (n as number) > 0)) as Record<string, number>;
  } catch {
    return {};
  }
}
